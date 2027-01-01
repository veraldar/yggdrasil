//! The requests board: every owner ask is one card.
//!
//! An *ask* is a turn the owner typed or said: a `user` message in a top-level session that
//! carries no `meta.from` (another session wrote it), `meta.auto` (a verdict request),
//! `meta.internal` (station traffic) or `meta.resent_of` (a re-send after a restart). Nothing is
//! copied: the list is read from the sessions each time, so the owner's words are exactly the
//! stored words. The only thing this module stores is what the sessions cannot say — which
//! session owns the work and which branch + commit it landed in — in `<data>/asks.json`
//! (`{ "<message id>": { session, branch, commit, note } }`, written atomically).
//!
//! `GET /asks[?limit=N]` → newest first. `POST /asks/{id}` `{session?, branch?, commit?, note?}`
//! sets the owner and/or the git ref (an empty string clears a field). No existing route changes.
//!
//! STATUS RULES (one place, `status()`; plain words for the phone):
//!   - the *owner* of an ask is the session set by POST, else the session it was typed in;
//!   - `running`  the owner is busy AND something happened in its transcript in the last 15 min
//!                (its last message/tool part, or the harness transcript file's mtime) — a session
//!                can be "busy" with nothing running, that is `stalled`;
//!   - `stalled`  the owner is busy and nothing happened for more than 15 min;
//!   - `blocked`  not busy, no landed ref, and its last report has a line that starts with
//!                `QUESTION:` or "blocked", or the owner's card `needs` is non-empty;
//!   - `done`     not busy and a branch AND a commit are recorded;
//!   - `answered` not busy, no ref, a reply came (a question, a status — nothing to land);
//!   - `asked`    not busy, no ref, no reply yet.
//!   A session typed in (MAIN) is busy for *its latest ask only*: older asks it already replied
//!   to are not "running" just because MAIN is working on a newer one.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use axum::extract::{Path as UrlPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::{Value, json};

use crate::{AppState, Session, bad_request, message_text, not_found};

/// Busy with no activity for longer than this = stalled.
pub const STALL_MS: u64 = 15 * 60 * 1000;

static WRITE: Mutex<()> = Mutex::new(());

/// One ask read from a session.
#[derive(Clone, Debug, PartialEq)]
pub struct Ask {
    pub id: String,
    pub session: String,
    pub text: String,
    pub created: u64,
    /// the text of the assistant turn that answered it (parentID = this ask, completed); empty
    /// for a folded turn, whose words were dropped — it still counts as answered
    pub reply: Option<String>,
    /// no later owner ask in the same session has been typed
    pub latest_in_session: bool,
}

/// Since the app's first keyed send (2026-11-29 11:34Z) every turn the owner sends carries the
/// door's mark (main.rs `owner_marked`, kept on the message): the app's send key (`meta.key`),
/// hands-free speech (`modality: voice`), a relaying root's `meta.person`. Before it, the app sent
/// none, so an older unmarked turn keeps its old reading (the owner's).
pub const OWNER_MARKS_SINCE: u64 = 1_795_950_000_000; // 2026-11-29T11:00:00Z

/// Does a stored user message carry the door's mark of a turn the owner sent?
pub fn owner_marked_turn(m: &Value) -> bool {
    let i = &m["info"];
    i["meta"]["key"].as_str().is_some_and(|k| !k.is_empty()) || i["modality"] == "voice" || i["meta"]["person"] == "owner"
}

/// Is this user message something the owner said? Not a turn another session wrote, the brain's
/// own, a resend — nor, since the marks came in, a bare post: a timer, a script, a session's own
/// curl to MAIN, another root's session through the root link (12-08 16:31: "ASK from thor's
/// claude-install build session…" stood on the owner's board, and in the chat as "(you)").
pub fn is_owner_turn(m: &Value) -> bool {
    let i = &m["info"];
    if i["role"] != "user" {
        return false;
    }
    let meta = &i["meta"];
    if meta["from"].is_object() || meta["auto"] == true || meta["internal"] == true || !meta["resent_of"].is_null() {
        return false;
    }
    if i["time"]["created"].as_u64().unwrap_or(0) >= OWNER_MARKS_SINCE && !owner_marked_turn(m) {
        return false;
    }
    let t = message_text(m);
    let t = t.trim();
    // the sims' probes ("Reply with exactly: …") are not asks
    !t.is_empty() && !t.starts_with("Reply with exactly:")
}

/// Does this session record live on another root? A proxy of a remote session carries
/// `info.remote = { root, id }`; a record placed on another root carries `info.card.root`. Either
/// naming a root other than `me` means the work (and the owner's asks) belong to that root's board.
pub fn lives_elsewhere(info: &Value, me: &str) -> bool {
    info["remote"].is_object() || info["card"]["root"].as_str().is_some_and(|r| !r.is_empty() && r != me)
}

/// Every owner ask of the sessions that belong to root `me`, newest first (top-level sessions
/// only: a sub-session's user turns are a session talking, not the owner; proxies of remote
/// roots are left to the board of the root they run on).
pub fn collect(sessions: &HashMap<String, Session>, me: &str) -> Vec<Ask> {
    let mut out = Vec::new();
    for (sid, s) in sessions {
        if lives_elsewhere(&s.info, me) {
            continue;
        }
        if !s.info["parentID"].is_null() || s.info["archived"] == true && s.messages.is_empty() {
            continue;
        }
        let first = out.len();
        for (n, m) in s.messages.iter().enumerate() {
            if !is_owner_turn(m) {
                continue;
            }
            let id = m["info"]["id"].as_str().unwrap_or_default().to_string();
            // the reply is the next assistant turns up to the next owner turn: its own text
            let reply = s.messages[n + 1..]
                .iter()
                .take_while(|r| r["info"]["role"] != "user" || !is_owner_turn(r))
                // older transcripts carry no parentID on replies: a reply is then any assistant turn up to
                // the next owner turn
                .filter(|r| r["info"]["role"] == "assistant" && r["info"]["summary"] != true && (r["info"]["parentID"] == m["info"]["id"] || r["info"]["parentID"].is_null()))
                .filter(|r| r["info"]["time"]["completed"].is_number())
                .map(message_text)
                .last();
            out.push(Ask {
                id,
                session: sid.clone(),
                text: message_text(m).trim().to_string(),
                created: m["info"]["time"]["created"].as_u64().unwrap_or(0),
                reply,
                latest_in_session: false,
            });
        }
        if let Some(last) = out[first..].iter_mut().max_by_key(|a| a.created) {
            last.latest_in_session = true;
        }
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.created));
    out
}

/// What `status()` needs to know about an ask.
#[derive(Clone, Debug, Default)]
pub struct Facts {
    pub busy: bool,
    /// the last time anything moved in the owner's transcript (ms), if known
    pub last_active: Option<u64>,
    /// the owner's last report (a reply, a final message)
    pub report: String,
    /// card `needs` of the owner session
    pub needs: String,
    pub has_ref: bool,
    pub replied: bool,
    pub now: u64,
}

/// The question a reply asks, from its first line that BEGINS with `QUESTION:` (markdown bullets
/// and bold around it allowed): the text after the marker to the end of the reply. `None` when
/// the marker only appears inside a line — a report that quotes or mentions it ("no `QUESTION:`
/// line") asks nothing (12-03: one such sentence held a finished review's card `blocked` for 16 h
/// and woke MAIN to tell the owner a live fix was "never merged"). The one rule for the tree's
/// cards (tree.rs) and the asks board.
pub fn question_in(text: &str) -> Option<&str> {
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let lead = line.len() - line.trim_start_matches([' ', '\t', '*', '_', '-', '#']).len();
        if line[lead..].starts_with("QUESTION:") {
            let rest = &text[at + lead + "QUESTION:".len()..];
            return Some(rest.trim_start_matches(['*', '_']));
        }
        // R1220-13: the owner-call headers a lead writes in its own words count too — but only a
        // line that BEGINS with one and asks (a "?" on that line)
        if let Some(n) = owner_call_marker(&line[lead..]).filter(|_| line.contains('?')) {
            let rest = &text[at + lead + n..];
            return Some(rest.trim_start_matches(['*', '_']));
        }
        at += line.len();
    }
    None
}

/// R1227-27: does a report take back a question its session asked? A line that begins with `WITHDRAWN:`, or the
/// session's own plain words: a sentence that opens "(please) withdraw / ignore / disregard my … question", says
/// "I withdraw / I'm withdrawing my / that question", or "my … question is withdrawn / no longer applies". Its own
/// question only: a finding, a suggestion or somebody else's question taken back is none, nor is a sentence that
/// tells of one ("it never said ignore my question").
pub fn withdraws(text: &str) -> bool {
    text.lines().any(|line| {
        let lead = line.trim_start_matches([' ', '\t', '*', '_', '-', '#', '>']);
        lead.strip_prefix("WITHDRAWN").is_some_and(|r| r.trim_start_matches(['*', '_']).starts_with(':')) || line.split_inclusive(['.', '!', '?', ';']).any(withdrawal_in)
    })
}

/// R1231-17 (12-30 14:38 #10672: "This settles my open question about `go.html`." stood in a done report, and the question
/// came back on every later one): does a report say that its session's own question for the owner is settled? "This
/// settles my question", "my question to the owner is answered". Not one that will be, and not another session's.
///
/// A statement of its own, that opens its sentence (the second reading of 01-01: "I read the plan; that answers my question
/// about the timer" took another question off the card): no side remark, no condition, no "but" or "first" in it, no
/// quoted line.
pub fn settlements(text: &str) -> Vec<String> {
    text.lines().filter(|l| !l.trim_start().starts_with('>')).flat_map(crate::ask_turn::sentences).filter(|(s, asks)| !asks && settlement_in(s).is_some()).map(|(s, _)| s).collect()
}

/// Does a report say that its session's question to the owner is settled, whichever it is?
#[allow(dead_code)] // the tests ask it this way
pub fn settles_own(text: &str) -> bool {
    settlements(text).iter().any(|s| settlement_in(s).is_some_and(|about| about.is_none()))
}

/// Is `sentence`, one of `settlements`, about `question`: it says so of "my open question" or "my question to the owner" and
/// names nothing else, or it names what the question asks?
pub fn settles_this(sentence: &str, question: &str) -> bool {
    let words = |t: &str| t.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 4).map(String::from).collect::<std::collections::HashSet<String>>();
    settlement_in(sentence).is_some_and(|about| about.is_none_or(|a| !words(&a).is_disjoint(&words(question))))
}

/// The statement "this settles my question" / "my question to the owner is settled": `Some(None)` when it is about the
/// open question, or the one to the owner, as such; `Some(Some(words))` when those words say which one it is.
fn settlement_in(sentence: &str) -> Option<Option<String>> {
    let low = sentence.to_lowercase().replace('’', "'");
    let w: Vec<&str> = low.split(|c: char| !(c.is_alphanumeric() || c == '\'')).filter(|x| !x.is_empty()).collect();
    let at = |i: usize| w.get(i).copied().unwrap_or_default();
    const NOT_YET: &[&str] = &["not", "never", "nothing", "no"];
    const PART: &[&str] = &[
        "if", "unless", "once", "when", "until", "before", "after", "would", "will", "could", "can", "may", "might", "should", "but", "except", "only", "part", "partly", "half", "almost", "nearly", "first", "second", "third", "other", "one",
        "though", "although", "however", "still",
    ];
    if w.iter().any(|x| PART.contains(x)) || w.iter().take_while(|x| **x != "so").any(|x| NOT_YET.contains(x) || x.ends_with("n't")) {
        return None;
    }
    let noun = |from: usize| (from..from + 3).find(|j| matches!(at(*j), "question" | "questions"));
    // "my question to the owner" (`true`), "my question" (`false`), "my question to the lead" (`None`): and the next word
    let whose = |q: usize| match at(q + 1) {
        "to" | "for" => {
            let k = q + 2 + usize::from(at(q + 2) == "the");
            matches!(at(k), "owner" | "user").then_some((true, k + 1))
        }
        _ => Some((false, q + 1)),
    };
    let (q, to_him, rest) = match at(0) {
        "this" | "that" | "it" => {
            let verb = 1 + usize::from(matches!(at(1), "also" | "now"));
            if !matches!(at(verb), "settles" | "settled" | "answers" | "answered" | "closes" | "closed") || at(verb + 1) != "my" {
                return None;
            }
            let q = noun(verb + 2)?;
            let (to_him, next) = whose(q)?;
            (q, to_him, next)
        }
        "my" => {
            let q = noun(1)?;
            let (to_him, k) = whose(q)?;
            let k = k + if at(k) == "about" { (k..w.len()).find(|i| matches!(at(*i), "is" | "are"))? - k } else { 0 };
            let verb = k + 1 + usize::from(matches!(at(k + 1), "now" | "already"));
            if !matches!(at(k), "is" | "are") || !matches!(at(verb), "settled" | "answered" | "closed") {
                return None;
            }
            (q, to_him, q + 1)
        }
        _ => return None,
    };
    let which = (at(rest) == "about" || at(rest) == "on").then(|| w[rest + 1..].join(" "));
    match (to_him || at(q - 1) == "open", which) {
        (_, Some(about)) => Some(Some(about)),
        (true, None) => Some(None),
        // just "my question": some question of its, so what it says has to name this one
        (false, None) => Some(Some(w.join(" "))),
    }
}

fn withdrawal_in(sentence: &str) -> bool {
    let low = sentence.to_lowercase().replace('’', "'");
    let w: Vec<&str> = low.split(|c: char| !(c.is_alphanumeric() || c == '\'')).filter(|x| !x.is_empty()).collect();
    let at = |i: usize| w.get(i).copied().unwrap_or_default();
    if w.iter().any(|x| matches!(*x, "if" | "unless")) {
        return false;
    }
    let denied = |i: usize| w[..i].iter().any(|x| matches!(*x, "not" | "never") || x.ends_with("n't"));
    // "my earlier question": the noun within three words after "my" / "that" / "this"
    let own = |i: usize, that: bool| (at(i) == "my" || (that && matches!(at(i), "that" | "this"))) && (i + 1..i + 5).any(|j| matches!(at(j), "question" | "questions"));
    let from = usize::from(at(0) == "please");
    if matches!(at(from), "withdraw" | "ignore" | "disregard") && own(from + 1, false) {
        return true;
    }
    for i in (0..w.len()).filter(|i| !denied(*i)) {
        let verb = match (at(i), at(i + 1), at(i + 2)) {
            ("i", "withdraw" | "withdrew", _) | ("i'm", "withdrawing", _) | ("i've", "withdrawn", _) => Some(i + 2),
            ("i", "am", "withdrawing") | ("i", "have", "withdrawn") => Some(i + 3),
            _ => None,
        };
        if verb.is_some_and(|j| own(j, true)) {
            return true;
        }
        if at(i) == "my" {
            let Some(q) = (i + 1..i + 4).find(|j| matches!(at(*j), "question" | "questions")) else { continue };
            if matches!((at(q + 1), at(q + 2)), ("is" | "are", "withdrawn") | ("no", "longer")) || (at(q + 1) == "is" && at(q + 2) == "no" && at(q + 3) == "longer") {
                return true;
            }
        }
    }
    false
}

/// What one question of a report may hold (a card's `needs` is cut at 300 — see `questions_of`).
const QUESTION_CHARS: usize = 1200;

/// Every question of a report whole, in the session's own words: each one from its marker (`question_in`'s rule)
/// to the end of its paragraph, plus the next paragraph when that one is its suggestion. 12-25: 33 of the 75
/// questions in MAIN's inbox were cut at 300 characters, and the suggestion comes last; and the rest of the report
/// ("**Root causes and changes:** …") rode along as if it were asked.
pub fn questions_of(text: &str) -> Vec<String> {
    let suggests = |l: &str| {
        let l = l.trim_start_matches(['*', '_', '-', ' ']).to_lowercase();
        ["i suggest", "i recommend", "i'd ", "i’d ", "my suggestion", "suggestion", "suggested", "recommendation", "recommended"].iter().any(|w| l.starts_with(w))
    };
    let mut out: Vec<String> = Vec::new();
    // inside a question's paragraph; `gap` = a blank line since its last words
    let (mut open, mut gap) = (false, false);
    for line in text.lines() {
        if let Some(rest) = question_in(line) {
            out.push(rest.to_string());
            (open, gap) = (true, false);
        } else if line.trim().is_empty() {
            gap = true;
        } else if open && (!gap || suggests(line) || out.last().is_some_and(|q| q.trim().is_empty())) {
            let q = out.last_mut().unwrap();
            q.push(' ');
            q.push_str(line);
            gap = false;
        } else {
            open = false;
        }
    }
    out.iter().map(|q| crate::tree::one_line(q, QUESTION_CHARS)).filter(|q| !q.is_empty()).collect()
}

/// R1220-13 (12-19 #7816: a lead's report ended "Decision for the owner: replace the live run-4 page
/// with this candidate? I suggest yes" — not a `QUESTION:` line, so the board showed it as (done), no
/// question was held, and MAIN's "Yes" went out as a plain order). The headers a session writes when it
/// means "the owner must call this": the byte length of the marker (colon included) when `line` (its
/// leading decoration trimmed) opens with one, any case, `'` or `’`.
pub(crate) fn owner_call_marker(line: &str) -> Option<usize> {
    const MARKERS: &[&str] = &[
        "decision for the owner:",
        "decision for the user:",
        "decision needed from the owner:",
        "decision needed from the user:",
        "owner decision:",
        "owner's call:",
        "owners call:",
        "the owner's call:",
        "user's call:",
        "for the owner:",
        "question for the owner:",
        "question for the user:",
        "owner question:",
    ];
    // lower-cased, `’` as `'`, bold/italic marks dropped (`**Decision for the owner**:`) — each kept char
    // remembers the byte offset in the original just after it
    let mut low = String::new();
    let mut ends: Vec<usize> = Vec::new();
    for (i, c) in line.char_indices().take(60) {
        if matches!(c, '*' | '_') {
            continue;
        }
        for l in c.to_lowercase() {
            low.push(if l == '’' { '\'' } else { l });
            ends.push(i + c.len_utf8());
        }
    }
    MARKERS.iter().find(|m| low.starts_with(*m)).map(|m| ends[m.chars().count() - 1])
}

/// A report that asks the owner something or says it is blocked.
pub fn report_blocks(report: &str, needs: &str) -> bool {
    if !needs.trim().is_empty() {
        return true;
    }
    if question_in(report).is_some() {
        return true;
    }
    // "says blocked" = a line that opens with it ("Blocked: rig lock"); a status that merely
    // mentions another thing being blocked is not this ask being blocked
    report.lines().any(|l| l.trim_start().trim_start_matches(['*', '#', '-', ' ']).to_lowercase().starts_with("blocked"))
}

/// (status, a plain-words reason) — see the rules at the top of the file.
pub fn status(f: &Facts) -> (&'static str, String) {
    if f.busy {
        let age = f.last_active.map(|t| f.now.saturating_sub(t));
        return match age {
            Some(a) if a <= STALL_MS => ("running", format!("working now · last activity {}", ago(a))),
            Some(a) => ("stalled", format!("busy but nothing has happened for {}", ago(a))),
            None => ("stalled", "busy but nothing has happened yet".into()),
        };
    }
    if f.has_ref {
        return ("done", "finished and landed".into());
    }
    if report_blocks(&f.report, &f.needs) {
        return ("blocked", "waiting on an answer or a fix".into());
    }
    if f.replied {
        ("answered", "answered, nothing to land".into())
    } else {
        ("asked", "not picked up yet".into())
    }
}

fn ago(ms: u64) -> String {
    let m = ms / 60_000;
    match m {
        0 => "under a minute".into(),
        1..=59 => format!("{m} min"),
        _ => format!("{} h", m / 60),
    }
}

// ───────────────────────── store ─────────────────────────

fn store_path(dir: &Path) -> PathBuf {
    dir.join("asks.json")
}

pub fn read_store(dir: &Path) -> serde_json::Map<String, Value> {
    std::fs::read_to_string(store_path(dir))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn write_store(dir: &Path, m: &serde_json::Map<String, Value>) -> std::io::Result<()> {
    let p = store_path(dir);
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(m).map_err(std::io::Error::other)?)?;
    std::fs::rename(&tmp, &p)
}

fn is_sha(s: &str) -> bool {
    (7..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Latest activity of a session's transcript as the brain keeps it (ms).
fn session_activity(s: &Session) -> u64 {
    let mut t = s.info["time"]["updated"].as_u64().unwrap_or(0);
    for m in s.messages.iter().rev().take(6) {
        let mi = &m["info"]["time"];
        t = t.max(mi["created"].as_u64().unwrap_or(0)).max(mi["completed"].as_u64().unwrap_or(0));
        for p in m["parts"].as_array().into_iter().flatten() {
            let pt = &p["state"]["time"];
            t = t.max(pt["start"].as_u64().unwrap_or(0)).max(pt["end"].as_u64().unwrap_or(0));
        }
    }
    t
}

/// A claude harness keeps its own transcript; a session can show busy while that file is
/// silent. Its mtime is the harness's real last activity (ms).
fn harness_activity(s: &Session) -> u64 {
    let Some(hid) = s.info["harness"]["id"].as_str().filter(|h| h.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')) else {
        return 0;
    };
    let Some(home) = std::env::var_os("HOME") else { return 0 };
    let root = PathBuf::from(home).join(".claude/projects");
    let mut best = 0;
    for d in std::fs::read_dir(root).into_iter().flatten().flatten() {
        if let Ok(md) = std::fs::metadata(d.path().join(format!("{hid}.jsonl")))
            && let Ok(t) = md.modified()
            && let Ok(t) = t.duration_since(std::time::UNIX_EPOCH)
        {
            best = best.max(t.as_millis() as u64);
        }
    }
    best
}

fn last_assistant_text(s: &Session) -> String {
    s.messages
        .iter()
        .rev()
        .filter(|m| m["info"]["role"] == "assistant" && !crate::is_internal(m) && !crate::switch::is_switch_line(m))
        .map(message_text)
        .find(|t| !t.trim().is_empty())
        .unwrap_or_default()
}

/// The card rows, newest first.
pub fn board(st: &AppState, limit: usize) -> Vec<Value> {
    let store = read_store(&st.data_dir);
    let now = crate::now_ms();
    let sessions = st.sessions.lock().unwrap();
    let running = st.running.lock().unwrap();
    let mut asks = collect(&sessions, &st.config.peers.me);
    asks.truncate(limit);
    let title = |id: &str| sessions.get(id).and_then(|s| s.info["title"].as_str()).unwrap_or("").to_string();
    asks.into_iter()
        .map(|a| {
            let rec = store.get(&a.id).cloned().unwrap_or(Value::Null);
            let owner = rec["session"].as_str().filter(|s| sessions.contains_key(*s)).unwrap_or(&a.session).to_string();
            let own = owner == a.session;
            let branch = rec["branch"].as_str().unwrap_or("").to_string();
            let commit = rec["commit"].as_str().unwrap_or("").to_string();
            let o = &sessions[&owner];
            let mut f = Facts { now, has_ref: !branch.is_empty() && !commit.is_empty(), ..Facts::default() };
            if own {
                // typed in the owner session: busy only for its latest ask, report = its own reply
                f.busy = running.contains_key(&owner) && a.latest_in_session && a.reply.is_none();
                f.replied = a.reply.is_some();
                f.report = a.reply.clone().unwrap_or_default();
            } else {
                f.busy = running.contains_key(&owner);
                let last = o.messages.iter().rev().find(|m| m["info"]["role"] == "assistant" && !crate::switch::is_switch_line(m));
                f.replied = last.is_some_and(|m| m["info"]["time"]["created"].as_u64().unwrap_or(0) >= a.created);
                f.report = last_assistant_text(o);
                f.needs = o.info["card"]["needs"].as_str().unwrap_or("").to_string();
            }
            let act = session_activity(o).max(if f.busy { harness_activity(o) } else { 0 });
            f.last_active = (act > 0).then_some(act);
            let (status, why) = status(&f);
            json!({
                "id": a.id, "text": a.text, "created": a.created,
                "home": { "id": a.session, "title": title(&a.session) },
                "session": { "id": owner, "title": title(&owner) },
                "status": status, "why": why,
                "branch": branch, "commit": commit,
                "note": rec["note"].as_str().unwrap_or(""),
                "updated": act,
            })
        })
        .collect()
}

// ───────────────────────── routes ─────────────────────────

/// `GET /asks[?limit=N]` — the board, newest ask first.
pub async fn get_asks(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let limit = q.get("limit").and_then(|v| v.parse::<usize>().ok()).unwrap_or(300).clamp(1, 2000);
    Json(Value::Array(board(&st, limit)))
}

/// `POST /asks/{id}` — `{session?, branch?, commit?, note?}`; "" clears. 404 when `id` is not an
/// owner ask, 400 for a session that does not exist or a commit that is not a hex sha.
pub async fn set_ask(State(st): State<AppState>, UrlPath(id): UrlPath<String>, Json(body): Json<Value>) -> Response {
    {
        let sessions = st.sessions.lock().unwrap();
        if !collect(&sessions, &st.config.peers.me).iter().any(|a| a.id == id) {
            return not_found(&id);
        }
        if let Some(s) = body["session"].as_str().filter(|s| !s.is_empty())
            && !sessions.contains_key(s)
        {
            return bad_request("unknown session");
        }
    }
    if let Some(c) = body["commit"].as_str().filter(|c| !c.is_empty())
        && !is_sha(c)
    {
        return bad_request("commit must be a hex sha");
    }
    for k in ["branch", "note"] {
        if body[k].as_str().is_some_and(|v| v.len() > 300) {
            return bad_request("too long");
        }
    }
    let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = read_store(&st.data_dir);
    let mut rec = store.get(&id).cloned().unwrap_or_else(|| json!({}));
    for k in ["session", "branch", "commit", "note"] {
        match body[k].as_str() {
            Some("") => {
                rec.as_object_mut().unwrap().remove(k);
            }
            Some(v) => rec[k] = json!(v.trim()),
            None => {}
        }
    }
    store.insert(id.clone(), rec.clone());
    if let Err(e) = write_store(&st.data_dir, &store) {
        eprintln!("asks: write: {e}");
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "could not save" }))).into_response();
    }
    Json(rec).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn umsg(id: &str, text: &str, t: u64, meta: Value) -> Value {
        json!({ "info": { "id": id, "role": "user", "time": { "created": t }, "meta": meta }, "parts": [{ "type": "text", "text": text }] })
    }
    fn amsg(id: &str, parent: &str, text: &str, t: u64) -> Value {
        json!({ "info": { "id": id, "role": "assistant", "parentID": parent, "time": { "created": t, "completed": t + 5 } }, "parts": [{ "type": "text", "text": text }] })
    }
    fn sess(parent: Value, messages: Vec<Value>) -> Session {
        Session { info: json!({ "parentID": parent, "title": "t" }), messages, todo: vec![], inbox: vec![] }
    }

    #[test]
    fn owner_turns_only() {
        let mut m = HashMap::new();
        m.insert(
            "ses_a".to_string(),
            sess(
                Value::Null,
                vec![
                    umsg("m1", "  build me a board ", 100, json!({ "digest": "x" })),
                    amsg("r1", "m1", "on it", 110),
                    umsg("m2", "from a session", 120, json!({ "from": { "session": "s" } })),
                    umsg("m3", "verdict", 130, json!({ "auto": true })),
                    umsg("m4", "station", 140, json!({ "internal": true })),
                    umsg("m5", "again", 150, json!({ "resent_of": "m1" })),
                    umsg("m6", "Reply with exactly: copy-1", 160, json!({})),
                    umsg("m7", "status?", 170, json!({})),
                ],
            ),
        );
        m.insert("ses_child".to_string(), sess(json!("ses_a"), vec![umsg("c1", "child", 200, json!({}))]));
        let asks = collect(&m, "home");
        assert_eq!(asks.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["m7", "m1"]);
        // since the owner marks came in (11-29): only a marked turn is the owner's. The live 12-08
        // record: 16:31 thor's ASK and 14:21 an integrator's report (no meta at all) are not asks
        let t = OWNER_MARKS_SINCE + 1000;
        m.insert(
            "ses_main".to_string(),
            sess(
                Value::Null,
                vec![
                    umsg("k1", "where are we?", t, json!({ "key": "5e9d1a7c0b3f4e2a8d6c9b1f0e7a3d24" })),
                    umsg("v1", "what is the lead doing", t + 1, json!({ "digest": "x" })),
                    umsg("p1", "go on", t + 2, json!({ "person": "owner" })),
                    umsg("x1", "ASK from thor's claude-install build session (raspi2).", t + 3, json!({ "digest": "x" })),
                    umsg("x2", "[integrator keeps-roots release] Correction, with evidence", t + 4, json!({})),
                    umsg("x3", "[self-wake] timer", t + 5, json!(null)),
                    umsg("x4", "relayed, no person", t + 6, json!({ "from": { "session": "", "title": "a session", "root": "thor" } })),
                ],
            ),
        );
        m.get_mut("ses_main").unwrap().messages[1]["info"]["modality"] = json!("voice");
        let main: Vec<String> = collect(&m, "home").iter().filter(|a| a.session == "ses_main").map(|a| a.id.clone()).collect();
        assert_eq!(main, ["p1", "v1", "k1"], "the phone's key, the voice, a relay's person — nothing else");
        assert_eq!(asks[1].text, "build me a board", "exact words, trimmed");
        assert_eq!(asks[1].reply.as_deref(), Some("on it"));
        assert!(asks[0].latest_in_session && !asks[1].latest_in_session);
        assert!(asks[0].reply.is_none());
    }

    #[test]
    fn remote_proxies_and_foreign_placements_excluded() {
        let mut m = HashMap::new();
        m.insert("own".to_string(), sess(Value::Null, vec![umsg("a1", "mine", 10, json!({}))]));
        let mut proxy = sess(Value::Null, vec![umsg("p1", "typed to a lab proxy", 20, json!({}))]);
        proxy.info["remote"] = json!({ "root": "omarchy-lab", "id": "ses_x" });
        m.insert("proxy".to_string(), proxy);
        let mut placed = sess(Value::Null, vec![umsg("q1", "placed elsewhere", 30, json!({}))]);
        placed.info["card"] = json!({ "root": "omarchy-lab", "topic": "t" });
        m.insert("placed".to_string(), placed);
        let mut homecard = sess(Value::Null, vec![umsg("h1", "card names this root", 40, json!({}))]);
        homecard.info["card"] = json!({ "root": "home", "topic": "t" });
        m.insert("homecard".to_string(), homecard);
        let ids = |me: &str| collect(&m, me).iter().map(|a| a.id.clone()).collect::<Vec<_>>();
        // home: no lab-originated ask
        assert_eq!(ids("home"), ["h1", "a1"]);
        // the lab brain (same code) lists a session placed on it by its own name; proxies stay out everywhere
        assert_eq!(ids("omarchy-lab"), ["q1", "a1"]);
    }

    #[test]
    fn folded_reply_still_answers() {
        let mut m = HashMap::new();
        m.insert("s".to_string(), sess(Value::Null, vec![umsg("m1", "Status?", 1, json!({})), amsg("r1", "m1", "", 2)]));
        assert_eq!(collect(&m, "home")[0].reply.as_deref(), Some(""));
    }

    #[test]
    fn old_reply_without_parent_still_answers() {
        let mut r = amsg("r1", "m1", "ok", 2);
        r["info"].as_object_mut().unwrap().remove("parentID");
        let mut m = HashMap::new();
        m.insert("s".to_string(), sess(Value::Null, vec![umsg("m1", "hi", 1, json!({})), r, umsg("m2", "again", 9, json!({}))]));
        let a = collect(&m, "home");
        assert_eq!(a[0].reply, None, "the second ask has no reply yet");
        assert_eq!(a[1].reply.as_deref(), Some("ok"));
    }

    fn f() -> Facts {
        Facts { now: 10_000_000, ..Facts::default() }
    }

    #[test]
    fn running_stalled() {
        let mut x = f();
        x.busy = true;
        x.last_active = Some(x.now - 60_000);
        assert_eq!(status(&x).0, "running");
        x.last_active = Some(x.now - STALL_MS); // exactly 15 min: still running
        assert_eq!(status(&x).0, "running");
        x.last_active = Some(x.now - STALL_MS - 1);
        assert_eq!(status(&x).0, "stalled");
        x.last_active = None;
        assert_eq!(status(&x).0, "stalled");
        // busy outranks everything: a landed ref does not stop a session that still works
        x.has_ref = true;
        x.last_active = Some(x.now);
        assert_eq!(status(&x).0, "running");
    }

    #[test]
    fn done_blocked_answered_asked() {
        let mut x = f();
        assert_eq!(status(&x).0, "asked");
        x.replied = true;
        assert_eq!(status(&x).0, "answered");
        x.report = "all fine\nQUESTION: ship it?".into();
        assert_eq!(status(&x).0, "blocked");
        x.report = "Blocked: the rig lock is stuck".into();
        assert_eq!(status(&x).0, "blocked");
        x.report = "I am blocked on the rig lock".into();
        assert_eq!(status(&x).0, "answered");
        x.report = "the lock is unblocked now".into();
        assert_eq!(status(&x).0, "answered");
        x.report.clear();
        x.needs = "your OK".into();
        assert_eq!(status(&x).0, "blocked");
        x.has_ref = true; // a landed ref wins over an old question
        assert_eq!(status(&x).0, "done");
    }

    #[test]
    fn sha_check() {
        assert!(is_sha("b024e076") && is_sha(&"a".repeat(40)));
        assert!(is_sha("b024e07") && !is_sha("zzzzzzzz") && !is_sha("abc") && !is_sha(&"a".repeat(41)));
    }

    #[test]
    fn store_roundtrip() {
        let d = std::env::temp_dir().join(format!("asks-{}", crate::new_id("t")));
        std::fs::create_dir_all(&d).unwrap();
        assert!(read_store(&d).is_empty());
        let mut m = serde_json::Map::new();
        m.insert("m1".into(), json!({ "branch": "b", "commit": "abcdef1" }));
        write_store(&d, &m).unwrap();
        assert_eq!(read_store(&d)["m1"]["commit"], "abcdef1");
        std::fs::remove_dir_all(&d).ok();
    }
}
