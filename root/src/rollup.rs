//! Slice 6b: context roll-up for marathon sessions (LIFE.md pattern 1: a 148k-token
//! history can't go upstream raw every turn).
//!
//! Two mechanisms, both keyed on `YGG_ROLLUP_TOKENS` (estimated tokens, 0 = off):
//! - **Roll-up** (after the reply; one extra upstream call per part of at most `REQUEST_TOKENS`, one call at a
//!   time over all sessions, behind the owner's turns: rollup_gate.rs): the older part of the history is
//!   summarized and the summary is stored opencode-style — a user message with a
//!   `{"type":"compaction","auto":true}` part, then an assistant message with
//!   `info.summary: true` carrying the summary text. Upstream history starts at the latest
//!   compaction; the recent tail (`YGG_ROLLUP_KEEP_TOKENS`) stays verbatim.
//! - **Prune** (inside one run, no extra call): when a single run's tool outputs push the
//!   conversation over the limit, older tool results are replaced by a stub in the upstream
//!   view only. The stored parts keep the full output.
//!
//! Token counts are estimates (bytes of the JSON request / 4). There's no tokenizer for
//! every upstream, and the limit only needs to be in the right range.

use serde_json::{Value, json};

/// What the compaction user message says upstream (opencode's wording).
pub const COMPACTION_ASK: &str = "What did we do so far?";
/// Replaces an old tool result in the upstream view.
pub const PRUNED: &str = "[result pruned; its findings are in your later messages; do not repeat the call]";
/// R1219-8 (12-18 #7674 wrote "MAIN engine runs omlx/qwen4" while MAIN ran glm-5.3-flash): the
/// summarizer only reads one-line digests, so it cannot know which engine or release is live — and
/// a fact it states is frozen into the summary for days. The brain injects those facts itself
/// (`facts_line`); the summarizer is told to leave them out.
pub const FACTS_NOTE: &str = "Do not state which engine or model runs this session, or which release or build is live: \
the system adds those facts itself and they change without a line in the conversation. Do not copy such a fact from an old line either.";

/// Max chars of one tool result inside the summary transcript.
const TRANSCRIPT_TOOL_CHARS: usize = 2_000;

pub const PROMPT: &str = "[yggdrasil roll-up] You are compressing an agent conversation so it can continue \
in a fresh context. Write a dense summary that a coding agent can resume from: the user's goals and \
preferences, decisions made, files and commands touched (exact paths), results of tool runs that still \
matter, errors and how they were resolved, the current state, and open tasks. Plain text, no preamble.";

/// R1222-47/48 (evaluation 12-22): the summarizer turned a lead's "Building it now." into the owner's
/// words (#8362) and MAIN's guess "giniah=sigyn" into a fact (#8284). Every transcript line now says
/// who wrote it (`transcript`); this tells the summarizer what the labels mean.
pub const SENDERS_NOTE: &str = "Each line below says who wrote it. OWNER: is the owner's own words — the only lines that \
say what the owner said, asked, decided, approved or ruled. SESSION: (with the session's name) is a report or message \
from one of the agent's sessions, a script or another root — write it as that session's words, never as the owner's. \
ASSISTANT: is the agent itself — its plans, guesses and claims are not facts and not the owner's word: keep a guess as \
the agent's guess, unconfirmed, or drop it. EARLIER ROLL-UP: is an older summary, and it can be wrong: where a SESSION report, \
an OWNER line or a stored correction says otherwise, write what they say and drop the old claim — never copy it on. In a one-line digest \
`[earlier turn] OWNER: X => Y` (or SESSION …), X is what that sender wrote and Y the first line of the agent's answer. \
Write \"the owner said / asked / decided\" only for what an OWNER: line holds.";

/// R1224-15 (evaluation 12-24): heads the corrections the agent stored (`corrections_note`).
pub const CORRECTIONS_LABEL: &str = "Corrections the agent stored (librarian_remember), oldest first — they override the EARLIER ROLL-UP \
and the lines below: where one says otherwise, write what the correction says and drop the old claim, never copy it on:";

/// R1224-15 (evaluation 12-24, #8532 → #8590 → #8642): every roll-up reads the one before it, so "hub
/// brain.env restored from .bak" — written once from a cut digest, while the fixer said "I didn't put
/// the backup back" — was copied on by every later roll-up, and the correction MAIN stored (librarian
/// #513) never reached a summarizer. The corrections go into the roll-up's system text, above the
/// lines (`main::stored_corrections`). Empty list: no note.
pub fn corrections_note(corrections: &[String]) -> Option<String> {
    if corrections.is_empty() {
        return None;
    }
    let mut n = String::from(CORRECTIONS_LABEL);
    for c in corrections {
        n.push_str("\n- ");
        n.push_str(c);
    }
    Some(n)
}

/// `prompt` with the corrections note at its end (none stored: `prompt` as it was).
pub fn with_corrections(mut prompt: String, corrections: &[String]) -> String {
    if let Some(n) = corrections_note(corrections) {
        prompt.push('\n');
        prompt.push_str(&n);
    }
    prompt
}

/// R1223-18: heads the reports under a station digest in the transcript (`main::add_wake_reports`).
pub const REPORTS_LABEL: &str = "SESSION reports as written (the line above cuts each to a sentence; where they differ, these are right):";

/// Added to `PROMPT` when the roll-up covers one-line digests of past exchanges (a long-lived door).
pub const DIGEST_NOTE: &str = "The conversation below is a long stretch of days: older exchanges are one line each \
(oldest first), newer facts override older ones. Keep, with their date and time as written, every fact \
about what is up, moved, shipped, done, broken or still open (which computer, which build, which \
session), what the owner decided, and the owner's standing rules. Drop chit-chat.";

pub fn est_tokens(convo: &[Value]) -> usize {
    // an image block costs what a model charges for it (~1.6k tokens), never its base64 bytes
    // (one phone photo would otherwise read as ~50k tokens and force a roll-up every turn)
    const IMAGE_TOKENS: usize = 1600;
    let mut images = 0usize;
    let light: Vec<Value> = convo
        .iter()
        .map(|m| match m["content"].as_array() {
            Some(parts) => {
                let mut m = m.clone();
                m["content"] = Value::Array(
                    parts.iter().filter(|p| if p["type"] == "image_url" { images += 1; false } else { true }).cloned().collect(),
                );
                m
            }
            None => m.clone(),
        })
        .collect();
    serde_json::to_string(&light).map_or(0, |s| s.len()) / 4 + images * IMAGE_TOKENS
}

/// Prunes old tool results (oldest first, never the latest step's) until the estimate
/// fits `limit`. Returns how many were pruned.
pub fn prune(convo: &mut Vec<Value>, limit: usize) -> usize {
    let mut est = est_tokens(convo);
    if est <= limit {
        return 0;
    }
    let limit = limit * 3 / 4; // headroom: don't re-cross the limit every step
    let latest_step = convo.iter().rposition(|m| m["role"] == "assistant" && m.get("tool_calls").is_some());
    let end = latest_step.unwrap_or(convo.len());
    let mut n = 0;
    for m in convo[..end].iter_mut() {
        if est <= limit {
            break;
        }
        if m["role"] != "tool" || m["content"] == PRUNED {
            continue;
        }
        let old = m["content"].as_str().map_or(0, str::len);
        m["content"] = json!(PRUNED);
        est = est.saturating_sub(old.saturating_sub(PRUNED.len()) / 4);
        n += 1;
    }
    // F1 (12-17): a resumed run whose ONE stored assistant message holds thousands of tool parts
    // is one giant "latest step": nothing above can touch it. Cut it down to its last K calls.
    if est > limit {
        if let Some(step) = latest_step {
            for keep in [LATEST_KEEP, LATEST_KEEP / 4, 2] {
                n += trim_step(convo, step, keep);
                est = est_tokens(convo);
                if est <= limit {
                    break;
                }
            }
        }
    }
    n
}

/// 12-26 (loki's MAIN): a door's last two owner turns stay word for word, whatever their size. One was a run of 1303
/// tool calls from 12-17: ~190k estimated tokens, under the roll-up limit, so every later prompt carried it. Each
/// finished run (what stands between two user messages) is pruned to `keep` by itself; the newest turn's own run is
/// not touched. A pure function of the stored history: the bytes change once, when the next user message comes.
pub fn prune_past_runs(convo: &mut Vec<Value>, keep: usize) -> usize {
    let users: Vec<usize> = (0..convo.len()).filter(|&i| convo[i]["role"] == "user").collect();
    let mut n = 0;
    for w in users.windows(2).rev() {
        let (a, b) = (w[0] + 1, w[1]);
        if est_tokens(&convo[a..b]) > keep {
            let mut past = convo[a..b].to_vec();
            n += prune(&mut past, keep);
            convo.splice(a..b, past);
        }
    }
    n
}

/// Calls of the latest step kept verbatim when that step alone is over the limit.
const LATEST_KEEP: usize = 24;

/// Cuts the assistant step at `at` down to its last `keep` tool calls: the older calls and their
/// results leave the upstream view (one line in the step's text says how many). Returns how many
/// calls were cut. The stored parts are untouched.
fn trim_step(convo: &mut Vec<Value>, at: usize, keep: usize) -> usize {
    let Some(calls) = convo[at]["tool_calls"].as_array().cloned() else { return 0 };
    if calls.len() <= keep {
        return 0;
    }
    let cut: Vec<Value> = calls[..calls.len() - keep].iter().filter_map(|c| c.get("id").cloned()).collect();
    let cut_n = calls.len() - keep;
    let text = convo[at]["content"].as_str().unwrap_or_default().to_string();
    let note = format!("[{cut_n} earlier tool calls of this run left out to fit the context; their findings are in your later messages; do not repeat them]");
    convo[at]["content"] = json!(if text.is_empty() { note } else { format!("{text}\n{note}") });
    convo[at]["tool_calls"] = json!(calls[calls.len() - keep..]);
    let mut i = at + 1;
    while i < convo.len() && convo[i]["role"] == "tool" {
        if cut.contains(&convo[i]["tool_call_id"]) {
            convo.remove(i);
        } else {
            i += 1;
        }
    }
    cut_n
}

/// The system text of a roll-up call: the base prompt, the digest note for a long stretch of days,
/// the facts rule, and the cutoff the summary covers (the open-items list is headed with it).
pub fn prompt_for(digests: bool, cutoff: &str, owner_list: Option<&str>) -> String {
    let mut p = String::from(PROMPT);
    if digests {
        p.push('\n');
        p.push_str(DIGEST_NOTE);
    }
    p.push('\n');
    p.push_str(SENDERS_NOTE);
    p.push('\n');
    p.push_str(FACTS_NOTE);
    if !cutoff.is_empty() {
        p.push_str(&format!(" The conversation below ends at {cutoff}: head the list of open items \"Open as of {cutoff}\"."));
    }
    if let Some(l) = owner_list.filter(|l| !l.is_empty()) {
        p.push('\n');
        p.push_str(l);
    }
    p
}

/// R1222-48 (evaluation 12-22): the owner's open list of a door's roll-up, from the route ledger
/// (`ledger::rollup_lists`), never from the lines (#8284 copied MAIN's 08:58 list, done research asks
/// and all, and the boards said "waiting on you" for days). `waiting` = open Owner's calls and alerts,
/// and calls put to the owner with no answer yet; `owed` = other open items (the agent's to hand off),
/// `done` = handed off, skipped, answered or closed. Each entry is one line `<id> <kind> (<text>)…`.
/// It says in words that nothing waits when the waiting list is empty (R1223-19).
///
/// R1225-18 (evaluation 12-25): R1223-19 listed asked calls apart as "NOT waiting on the owner", and every
/// roll-up wrote "Waiting on the owner: nothing" while two calls were asked and never answered. An ask is
/// no answer: an asked call waits, marked "asked …, no answer yet", and is never asked again.
pub fn owner_list_note(waiting: &[String], owed: &[String], done: &[String]) -> String {
    let list = |v: &[String]| if v.is_empty() { "none".to_string() } else { v.join("; ") };
    let waits = if waiting.is_empty() {
        "nothing. Nothing waits on the owner now: if the summary has an owner's list, it says \"Waiting on the owner: nothing\"".to_string()
    } else {
        list(waiting)
    };
    format!(
        "The owner's open list comes from the route ledger (the brain's record, as it stands now), not from the lines below \
or an earlier roll-up: list as waiting on the owner ONLY these, never another item.\n\
Waiting on the owner: {waits}.\n\
An item marked \"asked …, no answer yet\" was put to the owner and is still waiting on him: list it under \"Waiting on \
the owner\" as asked <when>, no answer yet — never as answered or settled (only his own words answer it), and never ask it again.\n\
Owed by the agent (to hand off, or in work and not live yet; not the owner's): {}.\n\
Done — never list these as open or waiting on anyone: {}.\n\
An ask, a \"waiting on you\" or an open item in the lines or an earlier roll-up that is not in this ledger is never listed as waiting on the owner. \
If it is a question to the owner that no later line answers, drops or withdraws, keep it as an open point under its own topic, with its page; else leave it out.",
        list(owed),
        list(done)
    )
}

/// R0101-17: what the agent has yet to tell the owner or to store (`ledger::still_to_say`), by id alone: its words are of
/// the day it was filed ("the fix is not started"), and a roll-up read them as the state of things.
pub fn to_say_note(ids: &[String]) -> String {
    if ids.is_empty() {
        return String::new();
    }
    format!(
        "\nStill to tell or store — lines the agent has yet to say to the owner or to put in the librarian; no work and not waiting on the \
owner. Keep them as one line of their own, \"Still to tell or store: <ids>\", with these ids and no words about them: {}.",
        ids.join(", ")
    )
}

/// R1227-27 (12-26 18:18: a roll-up that covered up to 17:08 listed as open a question its session had withdrawn at
/// 17:09): the questions their sessions took back, whatever the lines below say of them.
pub fn withdrawn_note(withdrawn: &[String]) -> String {
    format!(
        "Withdrawn by the session that asked, after the lines below or in them — off for good: never list one as open, asked or waiting: {}.",
        withdrawn.join("; ")
    )
}

/// `12-17 13:29 CET`: when the last message a roll-up covers was written.
pub fn cutoff_label(ms: u64) -> String {
    let t = crate::provider::local_time(ms);
    t.get(5..).unwrap_or(&t).to_string()
}

/// How every stored roll-up opens, and what the brain's facts under it do.
pub const HEADING: &str = "[This roll-up covers the conversation up to ";
pub const FACTS: &str = "[Facts known now";

/// Heads the owner's numbered answers under a roll-up (`answers_block`).
pub const ANSWERS: &str = "[The owner's numbered answers of the last week, word for word, written by the brain:]";

/// R0101-20 (01-01 00:56): his 19 answers of 12-31 23:07 were in the lines of a roll-up, and it kept none of them. Like
/// the releases they are the brain's to write, whole, each time anew from the stored messages: `said` = `(when, text)`,
/// oldest first. The newest go in first, `ANSWERS_CHARS` in all; one with no room left for it
/// is named in a line with its date and page, so that an older answer does not stand there as his last word.
pub fn answers_block(said: &[(String, String)]) -> String {
    const ANSWERS_CHARS: usize = 8_000;
    let mut left = ANSWERS_CHARS;
    let mut lines: Vec<String> = Vec::new();
    for (when, text) in said.iter().rev() {
        let n = text.chars().count();
        if n > left {
            let page = text.trim_start().strip_prefix("Comments on ").and_then(|r| r.split_whitespace().next());
            let what = page.map_or("a numbered message".to_string(), |p| format!("his comments on {p}"));
            lines.push(format!("{when} OWNER: [{what}, {n} characters, too long to show here: it may change an older answer above, read it in the conversation]"));
            continue;
        }
        left -= n;
        lines.push(format!("{when} OWNER: {text}"));
    }
    if lines.is_empty() {
        return String::new();
    }
    lines.reverse();
    format!("\n\n{ANSWERS}\n{}", lines.join("\n"))
}

/// Heads what waits on the owner under a roll-up (`waiting_block`).
pub const WAITING: &str = "[What waits on the owner, written by the brain from the route ledger at ";

/// 01-01 23:19: MAIN's roll-up listed eleven questions as waiting that the owner had answered up to a day before. The
/// request named the three that did wait and said "ONLY these"; the model copied the others from the roll-up before it.
/// So this list too is the brain's to write, each time anew from the ledger (`ledger::rollup_lists`), and the
/// model's goes (`without_waiting`). It is right as of `at`; the line every turn carries is newer (`ledger::owner_now_line`).
pub fn waiting_block(at: &str, waiting: &[String]) -> String {
    let items = if waiting.is_empty() { "nothing".to_string() } else { waiting.iter().map(|w| format!("- {w}")).collect::<Vec<_>>().join("\n") };
    format!("\n\n{WAITING}{at}; your sessions' own questions, and what was answered since, are in the line \"Owner's list now\" of each turn:]\n{items}")
}

/// Heads the points of a dropped waiting list that the ledger does not know (`without_waiting`).
pub const OPEN_POINTS: &str = "**Open points the route ledger does not hold (gone once a later line answers one):**";

/// What the ledger does not know of one point of a waiting list: nothing of one that opens with a route id or says
/// "nothing"; of one that names an id further on, the parts (`points_of`) that name none.
fn not_in_ledger(point: &str) -> Option<String> {
    let said = point.trim_start_matches(|c: char| !c.is_alphabetic());
    let id_first = crate::names_route_id(said.split_whitespace().next().unwrap_or_default());
    if id_first || ["", "nothing", "none"].contains(&said.split(|c: char| !c.is_alphanumeric()).next().unwrap_or_default().to_lowercase().as_str()) {
        return None;
    }
    let left: Vec<&str> = points_of(said).into_iter().filter(|p| !crate::names_route_id(p)).collect();
    (!left.is_empty()).then(|| format!("{}{}", &point[..point.len() - said.len()], left.join("; ")))
}

/// `line` cut at each `; ` that stands in no bracket.
fn points_of(line: &str) -> Vec<&str> {
    let (mut out, mut from, mut depth) = (Vec::new(), 0, 0i32);
    for (i, c) in line.char_indices() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            ';' if depth <= 0 => {
                out.push(line[from..i].trim());
                from = i + 1;
            }
            _ => {}
        }
    }
    out.push(line[from..].trim());
    out
}

/// `summary` without the list of what waits on the owner that the model wrote: the line that opens it ("Waiting on the
/// owner …", as a heading, a bold line or a line with a colon) and the list under it. A line that says it all by itself
/// ("Waiting on the owner: nothing.") goes alone. Everything else stays as it is.
/// A point of it that names no route id is a question the ledger does not know, and no list of the brain's has it (01-01:
/// two such were open, and their sessions' cards held them no more): it stays where it stood, as an open point.
pub fn without_waiting(summary: &str) -> String {
    let bare = |l: &str| l.trim_start_matches(|c: char| c.is_whitespace() || "#*_->•\"".contains(c)).to_lowercase();
    let opens = |l: &str| ["waiting on the owner", "waiting on the user", "waiting for the owner", "waits on the owner"].iter().any(|w| bare(l).starts_with(w));
    // `## …` = its depth, `**…**` alone on its line = below them all
    let heading = |l: &str| {
        let t = l.trim();
        let depth = t.chars().take_while(|c| *c == '#').count();
        if depth > 0 { Some(depth) } else { (t.len() > 4 && t.starts_with("**") && t.trim_end_matches(':').ends_with("**")).then_some(7) }
    };
    let item = |l: &str| {
        let t = l.trim_start();
        t.len() < l.len() || ["- ", "* ", "• "].iter().any(|b| t.starts_with(b)) || t.split_once(['.', ')']).is_some_and(|(n, r)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) && r.starts_with(' '))
    };
    let indent = |l: &str| l.len() - l.trim_start().len();
    let lines: Vec<&str> = summary.lines().collect();
    let (mut out, mut i): (Vec<String>, usize) = (Vec::new(), 0);
    while i < lines.len() {
        let l = lines[i];
        i += 1;
        if !opens(l) {
            out.push(l.to_string());
            continue;
        }
        let (depth, point) = (heading(l), item(l));
        let mut points: Vec<String> = Vec::new();
        // not a heading, and it goes on after its colon (or has none and is a point of a list): the line is the whole list
        let end = l.trim_end().trim_end_matches(['*', '_']);
        let alone = depth.is_none() && !end.ends_with(':') && (point || end.contains(": ") || end.contains(":** "));
        if alone {
            let said = l.split_once(":** ").or_else(|| l.split_once(": ")).map_or("", |(_, said)| said);
            points = points_of(said).into_iter().map(|p| format!("{}{}- {p}", &l[..indent(l)], if point { "  " } else { "" })).collect();
        }
        // `held`: a line of it was read; `listed`: one of them was a point
        let (mut held, mut listed, mut gap) = (false, false, false);
        while !alone && i < lines.len() {
            let n = lines[i];
            if n.trim().is_empty() {
                gap = held;
                i += 1;
                continue;
            }
            // a deeper heading belongs to it; after a list or a gap only more of the list does
            let on = match (heading(n), depth) {
                (Some(h), Some(d)) => h > d,
                (Some(_), None) => false,
                // (a point of a list holds only what is set under it)
                (None, _) if point => indent(n) > indent(l),
                (None, _) => item(n) || !(listed || gap),
            };
            if !on {
                break;
            }
            let sub = heading(n).is_some();
            if !sub {
                // what is set under a point, and a line that runs on, is that point's
                match points.last_mut() {
                    Some(p) if held && !gap && (!item(n) || indent(n) > indent(p)) => *p += &format!("\n{n}"),
                    _ => points.push(if item(n) { n.to_string() } else { format!("- {n}") }),
                }
            }
            (held, listed, gap) = (!sub, !sub && (listed || item(n)), false);
            i += 1;
        }
        let open: Vec<String> = points.iter().filter_map(|p| not_in_ledger(p)).collect();
        if !open.is_empty() {
            out.push(format!("{}{}{OPEN_POINTS}", &l[..indent(l)], if point { "- " } else { "" }));
            out.extend(open);
        }
        // what follows stands apart, as it did
        if !alone && i < lines.len() && out.last().is_some_and(|o| !o.trim().is_empty()) {
            out.push(String::new());
        }
    }
    out.join("\n").trim_end().to_string()
}

/// A stored roll-up without what the brain wrote under it: what waits on the owner, his answers, the releases.
pub fn summary_alone(stored: &str) -> &str {
    let s = crate::shipped::without_kept(stored);
    let s = s.split_once(ANSWERS).map_or(s, |(s, _)| s.trim_end());
    s.split_once(WAITING).map_or(s, |(s, _)| s.trim_end())
}

/// The stored summary: its cutoff first, so the reader knows where it stops.
pub fn stamped(cutoff: &str, summary: &str) -> String {
    if cutoff.is_empty() {
        summary.to_string()
    } else {
        format!("{HEADING}{cutoff}; what came after it, and is not in the lines below, is not here.]\n{}", summary.trim_start())
    }
}

/// What the brain knows now, put next to the roll-up each time the context is built (never frozen
/// in the stored summary, which says nothing about them).
///
/// R1227-17/18: the release is the brain's own; the other units' releases and what the last day's releases merged come
/// from the deploy log (`shipped`). They change only with a deploy, so the cached prefix holds between two. A release the
/// roll-up itself (`summary`) lists in the same words is not said twice.
pub fn facts_line(engine: &str, model: &str, release: &str, shipped: &crate::shipped::Shipped, summary: &str) -> String {
    let rel = if release.is_empty() { String::new() } else { format!("; the live release is {release}") } + &shipped.facts(summary);
    format!("{FACTS} — they override any engine, model or release the roll-up above names: you run on {engine} · {model}{rel}.]")
}

/// Puts `line(summary)` at the end of the roll-up summary in `convo` (the assistant message right after the
/// compaction ask). No roll-up, nothing to do.
pub fn add_facts(convo: &mut [Value], line: impl Fn(&str) -> String) {
    let Some(at) = convo.iter().position(|m| m["role"] == "user" && m["content"].as_str() == Some(COMPACTION_ASK)) else { return };
    let Some(sum) = convo.get_mut(at + 1).filter(|m| m["role"] == "assistant") else { return };
    if let Some(t) = sum["content"].as_str() {
        sum["content"] = json!(format!("{t}\n\n{}", line(t)));
    }
}

/// The release the brain runs: `YGG_RELEASE_ID`, else the `releases/<id>` folder its own binary sits
/// in, else the folder `hub/current` points at, else its build id. Never a guess from the model.
pub fn live_release_id() -> String {
    if let Some(v) = std::env::var("YGG_RELEASE_ID").ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
        return v;
    }
    if let Some(id) = std::env::current_exe().ok().and_then(|p| std::fs::canonicalize(p).ok()).and_then(|p| release_in(&p.to_string_lossy())) {
        return id;
    }
    if let Some(id) = std::env::var("HOME")
        .ok()
        .and_then(|h| std::fs::canonicalize(std::path::Path::new(&h).join(".local/share/yggdrasil/hub/current")).ok())
        .and_then(|p| release_in(&p.to_string_lossy()))
    {
        return id;
    }
    crate::peers::BUILD_ID.to_string()
}

/// A path component `YYYYMMDD-HHMM-<hex>` (a hub release folder).
pub fn release_in(path: &str) -> Option<String> {
    path.split('/').find(|c| {
        let b = c.as_bytes();
        b.len() >= 15 && b[..8].iter().all(u8::is_ascii_digit) && b[8] == b'-' && b[9..13].iter().all(u8::is_ascii_digit) && b[13] == b'-' && b[14..].iter().all(u8::is_ascii_hexdigit)
    }).map(String::from)
}

/// Renders upstream messages as a plain transcript for the summarizer. R1222-47: every user line says
/// who wrote it — `OWNER:`, `SESSION “title”:`, `SESSION (inbox):` for the reports frozen in front of an
/// owner turn (`_who`, `_inbox_len` from `upstream_history`); a digest line carries its sender inside
/// (`[earlier turn] OWNER: …`) and is written as it is; the summary after a compaction ask is an
/// `EARLIER ROLL-UP:`. A user line without a mark (the in-run fold, whose convo is already stripped)
/// is `SESSION` when its header names one, else `USER`.
///
/// One entry per line of the transcript (`parts` packs them into requests).
pub fn entries(convo: &[Value]) -> Vec<String> {
    let mut out = Vec::new();
    let mut after_ask = false;
    for m in convo {
        let role = m["role"].as_str().unwrap_or("?");
        let summary = std::mem::take(&mut after_ask) && role == "assistant";
        if let Some(c) = m["content"].as_str().filter(|c| !c.is_empty()) {
            if role == "user" && c == COMPACTION_ASK {
                after_ask = true;
                continue;
            }
            if role == "user" {
                out.push(user_line(m, c));
                continue;
            }
            // (the releases and answers under an earlier roll-up are the brain's lines: written anew, never summarized)
            let c = if role == "tool" { clip(c, TRANSCRIPT_TOOL_CHARS) } else if summary { summary_alone(c).to_string() } else { c.to_string() };
            let label = if summary { "EARLIER ROLL-UP".to_string() } else { role.to_uppercase() };
            out.push(format!("{label}: {c}\n\n"));
        }
        for tc in m["tool_calls"].as_array().into_iter().flatten() {
            let f = &tc["function"];
            out.push(format!("ASSISTANT called {}({})\n\n", f["name"].as_str().unwrap_or("?"),
                clip(f["arguments"].as_str().unwrap_or(""), TRANSCRIPT_TOOL_CHARS)));
        }
    }
    out
}

/// R1226-9 (12-25): the largest roll-up request, in estimated tokens. One prompt held a session's whole history
/// (126,000 to 320,000 tokens); all 5 memory refusals of that day came within 7 minutes of a prompt over 100,000.
pub const REQUEST_TOKENS: usize = 60_000;
const REQUEST_BYTES: usize = REQUEST_TOKENS * 4;
/// Of one request: the transcript lines; the rest is shared by the system text and the summary of the parts before.
const PART_BYTES: usize = REQUEST_BYTES * 2 / 3;
const SIDE_BYTES: usize = REQUEST_BYTES / 6 - 64;

/// Packs transcript `entries` into parts of at most `PART_BYTES`, in order. An entry that is larger by itself is
/// cut, each further piece under its own sender again (R1222-47: a line without one could be read as the owner's).
/// Over `max_bytes` in all, the entries after the first `head` bytes are left out, up to the newest that fit.
pub fn parts(entries: Vec<String>, max_bytes: usize, head: usize, left_out: &str) -> Vec<String> {
    let mut pieces: Vec<String> = Vec::new();
    for e in entries {
        if e.len() <= PART_BYTES {
            pieces.push(e);
            continue;
        }
        let label = e.split_once(": ").map(|(l, _)| l).filter(|l| l.len() <= 200 && !l.contains('\n')).unwrap_or("USER").to_string();
        let mut rest = e.as_str();
        while !rest.is_empty() {
            let lead = if rest.len() == e.len() { String::new() } else { format!("{label} (continued): ") };
            let mut cut = (PART_BYTES - lead.len() - 2).min(rest.len());
            while !rest.is_char_boundary(cut) {
                cut -= 1;
            }
            let (a, b) = rest.split_at(cut);
            pieces.push(format!("{lead}{}\n\n", a.trim_end_matches('\n')));
            rest = b;
        }
    }
    let total: usize = pieces.iter().map(String::len).sum();
    if total > max_bytes {
        let (mut a, mut used) = (0, 0);
        while a < pieces.len() && used + pieces[a].len() <= head {
            used += pieces[a].len();
            a += 1;
        }
        let mut b = pieces.len();
        while b > a && used + pieces[b - 1].len() <= max_bytes {
            used += pieces[b - 1].len();
            b -= 1;
        }
        pieces.splice(a..b, [format!("{left_out}\n\n")]);
    }
    let mut out: Vec<String> = Vec::new();
    for p in pieces {
        match out.last_mut() {
            Some(last) if last.len() + p.len() <= PART_BYTES => last.push_str(&p),
            _ => out.push(p),
        }
    }
    out
}

/// The request for one part: `prior` = the summary of the parts before it (empty for the first).
pub fn request(system: &str, prior: &str, part: &str) -> Value {
    let text = if prior.is_empty() { part.to_string() } else { format!("EARLIER ROLL-UP: {}\n\n{part}", clip(prior.trim(), SIDE_BYTES)) };
    json!([
        { "role": "system", "content": clip(system, SIDE_BYTES) },
        { "role": "user", "content": text },
    ])
}

/// Added to the system text when the conversation goes out in several parts.
pub fn part_note(i: usize, n: usize) -> String {
    let carry = if i == 0 { "" } else { " The EARLIER ROLL-UP line at the top is your summary of the parts before it: keep in your summary what it holds, \
unless a line below corrects it." };
    format!("\nThe conversation is long and comes in {n} parts, oldest first. This is part {} of {n}.{carry}", i + 1)
}

#[cfg(test)]
pub fn transcript(convo: &[Value]) -> String {
    entries(convo).concat()
}

/// One user message of the transcript, labelled by its sender (see `transcript`).
fn user_line(m: &Value, c: &str) -> String {
    if c.starts_with("[earlier turn] ") || c.starts_with("[station turn] ") {
        // R1223-18: the reports a digested wake carried, whole (the digest keeps a sentence of each)
        if let Some(r) = m["_report"].as_str().filter(|r| !r.trim().is_empty()) {
            return format!("{c}\n{REPORTS_LABEL}\n{r}\n\n");
        }
        return format!("{c}\n\n");
    }
    let who = m["_who"].as_str().map(String::from).unwrap_or_else(|| {
        if c.lines().next().is_some_and(|l| l.contains("[from session ")) { "SESSION".into() } else { "USER".into() }
    });
    let cut = m["_inbox_len"].as_u64().map_or(0, |n| n as usize).min(c.len());
    if cut > 0 && c.is_char_boundary(cut) {
        let (inbox, said) = c.split_at(cut);
        let inbox = inbox.trim_end();
        let inbox = [crate::USER_MESSAGE_LINE, crate::linked::MESSAGE_LINE].iter().find_map(|l| inbox.strip_suffix(l)).unwrap_or(inbox).trim_end();
        let said = said.trim_start_matches('\n');
        let mut s = format!("SESSION (inbox): {inbox}\n\n");
        if !said.trim().is_empty() {
            s.push_str(&format!("{who}: {said}\n\n"));
        }
        return s;
    }
    format!("{who}: {c}\n\n")
}

fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut cut = max;
    while !s.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{} [... {} more bytes]", &s[..cut], s.len() - cut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prune_spares_latest_step() {
        let big = "x".repeat(4000);
        let mut c = vec![
            json!({"role":"user","content":"go"}),
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"a"}]}),
            json!({"role":"tool","tool_call_id":"a","content":big}),
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"b"}]}),
            json!({"role":"tool","tool_call_id":"b","content":big}),
        ];
        assert_eq!(prune(&mut c, 100), 1);
        assert_eq!(c[2]["content"], PRUNED);
        assert_eq!(c[4]["content"].as_str().unwrap().len(), 4000);
        assert_eq!(prune(&mut c, 100_000), 0);
    }
}
