//! B19 (evaluation 12-19): what MAIN itself put to the owner, and when a wake may be built.
//!
//! R1219-11 (friction-question-guard-own-ask, 12-18 13:16): the lead wrote `**Your call:** …` (no
//! `QUESTION:` line), MAIN asked it on its own at 13:16:18 (#7756), and 4 s later the lead's real
//! `QUESTION:` report made the wake say "tell them now" — MAIN asked the owner twice in 9 s. Only a
//! session's `QUESTION:` line was ever recorded as "already put". A question MAIN's own visible reply
//! put to the owner, about that session, in the turns before its `QUESTION:` landed counts too.
//!
//! R1219-12 (08:41, #7732 → #7733): a wake was built while MAIN's reply to the same session's note
//! was still running, so `direct_message_answered` (finished replies only) said "not told" and
//! forced the owner a second telling. The door's wake waits for MAIN to go idle.
//!
//! 12-25 ("why I had to ask? normaly lead teel you and you tell me no?"): a session's question reached the
//! owner inside a digest of everything else, was put to him again in reply after reply (the skins lead's six
//! times in two hours: the wake said "already put to them" and ended "put its question to the user in this
//! reply"), and got a framing nobody asked for ("yes both, or which one"). So a question goes out ALONE: its
//! own wake (`next_ask`, `put_back`), its own message, one line in the session's own words (`ask_line`). The
//! brain writes that line; MAIN only decides whether the question is one to settle itself (`shape_reply`), as
//! with the trunk alerts (R1223-14): a request in the prompt did not hold on the model MAIN runs on.

use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

use crate::{AppState, message_text, now_ms};

/// How far back MAIN's question about a session counts as "already put" (the owner has not written since).
const ASKED_WINDOW_MS: u64 = 60 * 60_000;
/// A wake held back for a running turn is built anyway once its oldest report waited this long (a
/// wedged turn must not keep a report from MAIN for ever).
pub const DEFER_MAX_MS: u64 = 10 * 60_000;

fn words(t: &str) -> HashSet<String> {
    t.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 4).map(String::from).collect()
}

/// 4+ letter words that say nothing about which question it is (R1222-57: "then", "that", "with"…).
const GLUE: &[&str] = &[
    "that", "this", "then", "than", "with", "from", "into", "your", "yours", "they", "them", "their", "there", "here", "what", "which", "when", "where", "will",
    "would", "should", "could", "shall", "have", "been", "were", "does", "done", "also", "only", "just", "more", "most", "some", "such", "each", "other", "else",
    "suggest", "owner", "want", "need", "needs", "like", "make", "please",
];

/// The question sentences of `text`: each piece that ends in `?`, cut at a line break or at a `.`/`!`
/// that ends a sentence (followed by a space), so "5.5" or "a.env" do not cut one.
fn questions(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\n' => cur.clear(),
            '?' => {
                cur.push(c);
                out.push(std::mem::take(&mut cur));
            }
            '.' | '!' if chars.peek().is_none_or(|n| n.is_whitespace()) => cur.clear(),
            _ => cur.push(c),
        }
    }
    out
}

/// Did MAIN's own visible reply put session `e["from"]`'s open question to the owner, before this
/// report `e` (a session's report that carries a `needs`) came in? Returns when the reply finished.
///
/// A reply counts when it is MAIN's finished answer (not quiet, not internal), the owner has written
/// nothing since it, it is no older than an hour, and it actually PUT that question to the owner: one
/// of its question sentences (ending `?`) quotes enough of the question (3 shared words), or 2 when
/// the reply answers a turn that carried that session's report or note. R1222-57: naming the session
/// (title or id) is not asking its question — #8215 (12-21 07:52) listed "Trunk-ap1 eb079400 deploy"
/// among its dispatches and asked the owner about thor and the simulator; the fixer's `QUESTION:`
/// (filed 07:58) was marked "already put to them at 07:52", and MAIN answered it itself.
pub fn asked_by_main(messages: &[Value], inbox: &[Value], e: &Value) -> Option<u64> {
    let from = e["from"].as_str().filter(|f| !f.is_empty() && *f != "external")?;
    let needs = e["needs"].as_str().filter(|n| !n.is_empty())?;
    let at = e["at"].as_u64().unwrap_or_else(now_ms);
    let q: HashSet<String> = words(needs).into_iter().filter(|w| !GLUE.contains(&w.as_str())).collect();
    for (i, m) in messages.iter().enumerate().rev() {
        if crate::asks::is_owner_turn(m) {
            return None; // the owner wrote after anything older: it was answered
        }
        let done = m["info"]["time"]["completed"].as_u64();
        if m["info"]["role"] != "assistant" || m["info"]["meta"]["internal"] == true || m["info"]["summary"] == true {
            continue;
        }
        let Some(done) = done else { continue };
        let text = message_text(m);
        if crate::is_quiet(&text) || !text.contains('?') {
            continue;
        }
        if at.saturating_sub(done) > ASKED_WINDOW_MS {
            return None;
        }
        // the words of its questions only: a `?` in one line and the session's name in another is no ask
        let shared = questions(&text).iter().map(|s| words(s).intersection(&q).count()).max().unwrap_or(0);
        // the turn this reply answered: a wake that carried the session's report, or its direct note
        let asked_of = messages[..i].iter().rev().find(|u| u["info"]["role"] == "user");
        let linked = asked_of.is_some_and(|u| {
            u["info"]["meta"]["from"]["session"] == from
                || u["info"]["meta"]["events"].as_array().is_some_and(|ids| ids.iter().filter_map(Value::as_str).any(|id| inbox.iter().any(|o| o["id"] == id && o["from"] == from)))
        });
        if shared >= 3 || (linked && shared >= 2) {
            return Some(done);
        }
    }
    None
}

/// R1219-12: the door's wake is not built while a turn of the door is running: the flags it carries
/// (`told_before`, `asked_before`) read MAIN's replies, and a reply still running is not yet one. The
/// wake is put off, not dropped: it is scheduled again, and built once the turn ends (or once its
/// oldest report has waited `DEFER_MAX_MS`). True = put off.
///
/// A wake with a question in it, and any wake while a question's own turn is on its way, also waits while a
/// turn is only queued: waiting auto turns are folded into one, and the question must have its own.
pub fn defer_for_running_turn(st: &AppState, door: &str) -> bool {
    let running = st.running.lock().unwrap().contains_key(door);
    if !running && !turn_waits(st, door) {
        return false;
    }
    let (oldest, asks) = {
        let sessions = st.sessions.lock().unwrap();
        let Some(s) = sessions.get(door) else { return false };
        let waiting = || s.inbox.iter().filter(|e| e["delivered"] != true && e["relevance"] != "routine");
        (waiting().map(|e| e["at"].as_u64().unwrap_or(0)).min(), ask_in_flight(&s.messages) || waiting().any(|e| e["needs"].as_str().is_some_and(|n| !n.is_empty())))
    };
    let Some(oldest) = oldest else { return false };
    if (!running && !asks) || now_ms().saturating_sub(oldest) > DEFER_MAX_MS {
        return false;
    }
    eprintln!("TREE wake of {door} put off: a turn of it is running (its reply is part of what the wake reads)");
    crate::tree::schedule_wake(st, door, st.config.tree.wake_debounce_ms.clamp(200, 2000));
    true
}

/// A turn of `door` is queued or running (counted from the moment it was sent).
pub fn turn_waits(st: &AppState, door: &str) -> bool {
    st.run_locks.lock().unwrap().get(door).is_some_and(|g| g.busy())
}

/// The turn that puts a question to the owner has no finished reply yet.
fn ask_in_flight(messages: &[Value]) -> bool {
    messages.iter().rev().take(60).any(|m| {
        m["info"]["meta"]["ask"].is_object()
            && m["info"]["meta"]["retired"].is_null()
            && !messages.iter().any(|r| r["info"]["role"] == "assistant" && r["info"]["parentID"] == m["info"]["id"] && r["info"]["time"]["completed"].is_number())
    })
}

/// How the one line opens.
pub const ASK_OPENS: &str = "Waiting on you";

/// How a question's own wake ends, before the line itself.
///
/// R1229-26: it offered "or it is yours to decide (routing, a fix, a merge, a release)", and four of the twenty questions
/// from 12-25 to 12-29 were settled by MAIN with no answer of the owner's behind them.
pub const ASK_ALONE: &str = "This turn is about that question only, and only the user's own words settle it. If they already answered it in this conversation, send that answer now with session_send, as their own quoted words, and say so in one sentence. Otherwise reply with exactly this line and nothing else: no other news, no other question, no choices of your own:";

/// The same for a question that is no question for the owner: whether a finished fix is deployed or merged is MAIN's
/// (`tree::deploy_decision_question`).
pub const ASK_YOURS: &str = "This turn is about that question only. Releasing a finished fix is yours to decide: settle it now with session_send, in your own name, and say so in one sentence. If something in it is the user's after all, reply with exactly this line and nothing else:";

/// The same when MAIN already answered it without the owner: it is theirs, only the line is left.
pub const ASK_STILL_THEIRS: &str = "This turn is about that question only, and it is the user's to answer: reply with exactly this line and nothing else — no other news, no other question, no choices of your own:";

/// The questions a report asks, whole (`ask`, set when it is filed); an older or another root's report has only
/// its body or its cut `needs`.
fn ask_words(e: &Value) -> Vec<String> {
    let stored: Vec<String> = e["ask"].as_array().into_iter().flatten().filter_map(|q| q.as_str().map(String::from)).collect();
    if !stored.is_empty() {
        return stored;
    }
    let needs = e["needs"].as_str().unwrap_or_default();
    let body = e["body"].as_str().unwrap_or_default();
    if crate::asks::question_in(body).is_some_and(|q| crate::tree::one_line(q, 300) == needs) {
        return crate::asks::questions_of(body);
    }
    parts_of(needs)
}

/// The questions in a card's `needs`, one by one.
pub(crate) fn parts_of(needs: &str) -> Vec<String> {
    needs.split("QUESTION:").map(|q| q.trim_matches(|c: char| c.is_whitespace() || c == '*').to_string()).filter(|q| !q.is_empty()).collect()
}

/// The one line the owner reads: who waits, the question and its suggestion in the session's words. `asks` =
/// the same question, from one session or several.
pub fn ask_line(asks: &[Value]) -> String {
    let mut names: Vec<String> = Vec::new();
    for e in asks {
        let t = e["title"].as_str().map(str::trim).filter(|t| !t.is_empty()).unwrap_or("a session").to_string();
        if !names.contains(&t) {
            names.push(t);
        }
    }
    let names = match names.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => names.join(""),
    };
    let q = asks.first().map(ask_words).unwrap_or_default();
    let words = if q.len() > 1 { q.iter().enumerate().map(|(i, q)| format!("{}) {q}", i + 1)).collect::<Vec<_>>().join(" ") } else { q.join("") };
    format!("{ASK_OPENS} — **{names}**: {words}")
}

/// Words that carry no part of what is asked, for `same_ask`.
const SMALL: &[&str] = &["the", "a", "an", "to", "of", "is", "are", "it", "its", "in", "on", "at", "as", "we", "i", "may", "can", "do", "so", "and", "be", "for", "you", "your", "my", "our"];

/// What a question asks, as its set of words (the sentences that end in "?", else all of it).
fn asked_words(q: &str) -> HashSet<String> {
    let sentences = questions(q);
    let text = if sentences.is_empty() { q.to_string() } else { sentences.join(" ") };
    text.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty() && !SMALL.contains(w)).map(String::from).collect()
}

/// The first words after "suggest" / "recommend": "yes", "no", "vp9".
fn suggested(q: &str) -> Option<String> {
    let low = q.to_lowercase();
    let at = ["suggest", "recommend"].iter().filter_map(|w| low.find(w).map(|i| i + w.len())).min()?;
    low[at..].split(|c: char| !c.is_alphanumeric()).find(|w| !w.is_empty() && !matches!(*w, "ed" | "ion" | "is" | "the" | "a")).map(String::from)
}

/// Do two SESSIONS ask the owner the same thing? Stricter than `same_question` (one session's own re-wording):
/// his one yes would count for both, and "deploy the trunk?" / "deploy the brain?" are 75 % alike. The same
/// words in any order, and no opposite suggestion.
pub fn same_ask(a: &str, b: &str) -> bool {
    let (wa, wb) = (asked_words(a), asked_words(b));
    wa.len() >= 3 && wa == wb && suggested(a).zip(suggested(b)).is_none_or(|(x, y)| x == y)
}

/// Does the question say what it is about, without the session that asked it? "Do you approve this design?"
/// from a second session is about another design: only a question that points at nothing, or links it, was
/// already put by the first.
pub fn stands_alone(q: &str) -> bool {
    let asked = questions(q).join(" ");
    let q = if asked.is_empty() { q } else { &asked };
    q.contains("/api/artifact/") || !q.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| matches!(w, "this" | "that" | "these" | "those" | "it"))
}

/// The question the next wake is about: the oldest report with one the owner was not given (`is_new_ask`), and
/// every other report in `events` that asks the same. Empty = no question waits.
pub fn next_ask(events: &[Value]) -> Vec<usize> {
    let new = |e: &Value| crate::tree::is_new_ask(e);
    let Some(first) = events.iter().position(new) else { return Vec::new() };
    let q = events[first]["needs"].as_str().unwrap_or_default();
    let same = |e: &Value| e["needs"].as_str().is_some_and(|n| e["from"] == events[first]["from"] || same_ask(q, n));
    (first..events.len()).filter(|i| *i == first || (new(&events[*i]) && same(&events[*i]))).collect()
}

/// Every report of `rest` goes back in the door's inbox for a wake of its own, and so does one of `asks` that
/// brings more than its question (a result, a new link, a route): `asked_apart` says its question went out.
/// Returns the ids of those.
pub fn put_back(st: &AppState, door: &str, asks: &[Value], rest: &[Value]) -> HashSet<String> {
    let id = |e: &Value| e["id"].as_str().map(String::from);
    let line = ask_line(asks);
    let apart: HashSet<String> = asks.iter().filter(|e| crate::tree::more_than_its_question(e, &line)).filter_map(id).collect();
    let back: HashSet<String> = rest.iter().filter_map(id).chain(apart.iter().cloned()).collect();
    if !back.is_empty() {
        crate::with_session(st, door, |s| {
            for e in s.inbox.iter_mut() {
                let Some(id) = e["id"].as_str().map(String::from) else { continue };
                if back.contains(&id) {
                    e["delivered"] = json!(false);
                }
                if apart.contains(&id) {
                    e["asked_apart"] = json!(true);
                }
            }
        });
    }
    apart
}

/// What a question's own wake leaves on its message (`meta.ask`): the line, and who asked.
pub fn ask_meta(asks: &[Value], line: &str) -> Value {
    json!({ "line": line, "needs": asks.first().map(|e| e["needs"].clone()), "from": asks.iter().map(|e| e["from"].clone()).collect::<Vec<_>>(), "theirs": asks.iter().any(|e| e["answered_without_owner"].is_object()) })
}

/// The turn `turn_id` of `door` puts a question to the owner.
pub fn is_ask_turn(st: &AppState, door: &str, turn_id: &str) -> bool {
    turn_meta(st, door, turn_id).is_some_and(|(ask, _)| ask.is_object())
}

/// (`meta.ask`, is it a wake) of the user message a turn answers.
fn turn_meta(st: &AppState, door: &str, turn_id: &str) -> Option<(Value, bool)> {
    let sessions = st.sessions.lock().unwrap();
    let m = sessions.get(door)?.messages.iter().rev().find(|m| m["info"]["id"].as_str() == Some(turn_id))?;
    Some((m["info"]["meta"]["ask"].clone(), crate::is_wake(m)))
}

/// The words of `t` that say something, a link's address left out (MAIN drops or shortens it).
fn said_words(t: &str) -> HashSet<String> {
    let plain: Vec<&str> = t.split_whitespace().map(|w| w.find("](").or(w.find("http")).or(w.find("/api/")).map_or(w, |i| &w[..i])).collect();
    words(&plain.join(" ")).into_iter().filter(|w| !GLUE.contains(&w.as_str())).collect()
}

/// Does `text` ask `question` — one of its question sentences holds most of what the question's own do?
pub fn asks_it(text: &str, question: &str) -> bool {
    let sentences = questions(question);
    let q = said_words(sentences.first().map_or(question, String::as_str));
    let need = (q.len() * 6).div_ceil(10).max(3);
    questions(text).iter().any(|s| said_words(s).intersection(&q).count() >= need)
}

/// Does MAIN's message `text` put `question` to the owner, and no other question? (R1226-16: a bare yes to it is
/// a yes to that one.) A `question` that holds two is never put as one.
pub fn puts_only(text: &str, question: &str) -> bool {
    questions(text).len() == 1 && questions(question).len() == 1 && asks_it(text, question)
}

/// Report `o` was carried by a wake (or an owner turn) of MAIN's that ended, and no visible reply since asks its
/// question: the owner was not given it. No record of a turn that carried it = not known, so false.
pub fn carried_unsaid(messages: &[Value], o: &Value) -> bool {
    let Some(q) = o["needs"].as_str().filter(|n| !n.is_empty()) else { return false };
    let Some(i) = messages.iter().position(|m| m["info"]["meta"]["events"].as_array().is_some_and(|ids| ids.contains(&o["id"]))) else { return false };
    let done = |m: &&Value| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_number();
    messages[i..].iter().any(|m| done(&m) && m["info"]["parentID"] == messages[i]["info"]["id"])
        // (a roll-up that names the question is the brain's own note: he did not see it)
        && !messages[i..].iter().filter(done).any(|m| m["info"]["meta"]["internal"] != true && m["info"]["summary"] != true && asks_it(&message_text(m), q))
}

/// When the owner was given the question of report `o`: the first visible reply since the turn that carried it that asks
/// it. None did (the wake was cut, or its reply left it out): he was not given it.
pub fn put_time(messages: &[Value], o: &Value) -> Option<u64> {
    let q = o["needs"].as_str().filter(|n| !n.is_empty())?;
    let carried = messages.iter().position(|m| m["info"]["meta"]["events"].as_array().is_some_and(|ids| ids.contains(&o["id"])))?;
    messages[carried..]
        .iter()
        .filter(|m| m["info"]["role"] == "assistant" && m["info"]["meta"]["internal"] != true && m["info"]["summary"] != true && asks_it(&message_text(m), q))
        .find_map(|m| m["info"]["time"]["completed"].as_u64())
}

/// Does `text` ask anything?
pub fn asks_any(text: &str) -> bool {
    !questions(text).is_empty()
}

/// Does `text` ask something that has no word in common with `question`?
pub fn asks_else(text: &str, question: &str) -> bool {
    let q = said_words(question);
    questions(text).iter().map(|s| said_words(s)).any(|s| s.len() >= 2 && s.is_disjoint(&q))
}

/// The sentence of `question` that asks, else all of it.
pub fn asking(question: &str) -> String {
    questions(question).into_iter().next().unwrap_or_else(|| question.to_string())
}

/// The byte ranges of the sentences of one line: each ends at a `.`, `!` or `?` (closing quotes, brackets and
/// marks with it) before a space, or at the line's end. `5.5` cuts nothing, nor does a stop inside brackets
/// (`(renew vs. swap)`) or a quote the sentence runs on after (`"may I?" — the services …`).
pub fn sentences_of(line: &str) -> Vec<std::ops::Range<usize>> {
    let (mut out, mut from) = (Vec::new(), 0);
    let (mut ended, mut closed, mut deep) = (false, false, 0usize);
    for (i, c) in line.char_indices() {
        match c {
            '(' => deep += 1,
            ')' => deep = deep.saturating_sub(1),
            _ => {}
        }
        if ended && c.is_whitespace() {
            let next = line[i..].trim_start().chars().next();
            if !next.is_some_and(|n| matches!(n, '—' | '–' | '-') || (closed && (n.is_lowercase() || n == '('))) && !(deep > 0 && line[i..].contains(')')) {
                out.push(from..i);
                from = i + c.len_utf8();
            }
            (ended, closed) = (false, false);
        } else if ended && matches!(c, '*' | '_' | '`' | '"' | '”' | '’' | '\'' | ')' | ']') {
            closed = true;
        } else {
            (ended, closed) = (matches!(c, '.' | '!' | '?'), false);
        }
    }
    if from < line.len() {
        out.push(from..line.len());
    }
    out
}

/// A question a session of the door's holds for the owner.
pub struct Held {
    pub title: String,
    pub question: String,
    /// when it was put to him (`None`: not yet)
    pub asked_at: Option<u64>,
}

/// R1226-24: the open questions the sessions under `door` hold for the owner, the longest asked first: every one
/// that was put to him, and a direct child's that was not yet (a grandchild's goes to its own lead first). As on
/// the board (`tree::card_line`): one its done report settled is no question, and a session at work asks nothing
/// new. Work another root asked for is that root's owner's. One that was put to him and is on the card no more is still
/// here (`tree::still_put`).
pub fn held_questions(st: &AppState, door: &str) -> Vec<Held> {
    let sessions = st.sessions.lock().unwrap();
    let running = st.running.lock().unwrap();
    let mut out: Vec<Held> = crate::tree::descendants(&sessions, door)
        .into_iter()
        .filter_map(|id| {
            let s = sessions.get(&id)?;
            let card = &s.info["card"];
            let Some(q) = card["needs"].as_str().filter(|n| !n.trim().is_empty()) else {
                return left_open(&sessions, door, s).map(|(question, at)| Held { title: s.info["title"].as_str().unwrap_or("a session").to_string(), question, asked_at: Some(at) });
            };
            let asked_at = card["asked_at"].as_u64().or(card["answered_without_owner"]["told_at"].as_u64());
            let new = || s.info["parentID"] == door && !running.contains_key(&id);
            if crate::tree::is_archived(s) || s.info["report_to"]["root"].is_string() || crate::tree::question_settled(card) || !(asked_at.is_some() || new()) {
                return None;
            }
            Some(Held { title: s.info["title"].as_str().unwrap_or("a session").to_string(), question: q.to_string(), asked_at })
        })
        .collect();
    out.sort_by_key(|h| (h.asked_at.unwrap_or(u64::MAX), h.title.clone()));
    out
}

/// `tree::still_put` of an open session of this root's own work under `door`.
pub(crate) fn left_open(sessions: &HashMap<String, crate::Session>, door: &str, s: &crate::Session) -> Option<(String, u64)> {
    if !s.info["card"]["put"].is_object() || crate::tree::is_archived(s) || s.info["report_to"]["root"].is_string() {
        return None;
    }
    crate::tree::still_put(door, sessions.get(door).map_or(&[], |d| &d.messages), s)
}

/// The questions the owner was given and has not answered, of every open session: (question, title).
fn put_questions(st: &AppState, door: &str) -> Vec<(String, String)> {
    let sessions = st.sessions.lock().unwrap();
    sessions
        .values()
        .filter(|s| !crate::tree::is_archived(s))
        .filter_map(|s| {
            let q = match s.info["card"]["needs"].as_str().filter(|n| !n.is_empty()) {
                Some(n) => s.info["card"]["asked_at"].is_number().then(|| n.to_string())?,
                None => left_open(&sessions, door, s)?.0,
            };
            Some((q, s.info["title"].as_str().unwrap_or_default().to_string()))
        })
        .collect()
}

/// How long a question its session took back is named to MAIN as withdrawn.
const WITHDRAWN_MS: u64 = 7 * 24 * 3_600_000;

/// R1227-27: the questions the sessions under `door` took back and did not ask again, the newest first, closed
/// sessions too: (question, title).
pub fn withdrawn_questions(st: &AppState, door: &str) -> Vec<(String, String)> {
    let since = now_ms().saturating_sub(WITHDRAWN_MS);
    let sessions = st.sessions.lock().unwrap();
    let mut out: Vec<(u64, String, String)> = crate::tree::descendants(&sessions, door)
        .into_iter()
        .filter_map(|id| sessions.get(&id))
        .flat_map(|s| {
            let title = s.info["title"].as_str().unwrap_or("a session").to_string();
            s.info["card"]["withdrawn"].as_array().into_iter().flatten().filter(|w| w["again"].is_null()).filter_map(move |w| Some((w["at"].as_u64()?, w["needs"][0].as_str()?.to_string(), title.clone())))
        })
        .filter(|(at, ..)| *at >= since)
        .collect();
    out.sort_by_key(|(at, ..)| std::cmp::Reverse(*at));
    out.into_iter().map(|(_, q, t)| (q, t)).collect()
}

/// R1231-14: the pages a text names, by their whole address ("bakery.example/go.html"; a file's name alone is its own). An
/// artifact of ours is the same page on each of our hosts.
pub(crate) fn pages(t: &str) -> HashSet<String> {
    t.to_lowercase()
        .split(|c: char| c.is_whitespace() || "()[]{}<>\"'`“”‘’,;!*|".contains(c))
        .filter_map(|w| Some(w.split(['?', '#']).next()?.trim_end_matches(['.', ':', '/'])))
        .map(|w| w.split_once("://").map_or(w, |(_, a)| a))
        .map(|w| ["/roots/", "/api/artifact/"].iter().filter_map(|p| w.find(p)).min().map_or(w, |i| &w[i..]))
        .filter(|w| w.rsplit('/').next().and_then(|f| f.rsplit_once('.')).is_some_and(|(stem, ext)| stem.chars().any(char::is_alphabetic) && matches!(ext, "html" | "htm" | "md" | "pdf" | "png" | "jpg" | "svg")))
        .map(String::from)
        .collect()
}

/// Are these the pages a question names? One it names by its file name alone ("old-menu.html") is the address that ends in
/// it; whether there is but one such address, `tree::two_addresses` says.
pub(crate) fn same_pages(his: &HashSet<String>, asked: &HashSet<String>) -> bool {
    his == asked || (his.len() == 1 && asked.len() == 1 && asked.iter().all(|a| !a.contains('/') && his.iter().all(|h| h.ends_with(&format!("/{a}")))))
}

/// Does `span`, his words with a page in them, answer `question`: it asks whether that very page, and no other, goes or
/// stays, and he says which ("<page> can go", "yes delete <page>")? A remark on the page is no answer, nor is any word
/// on it to a question that only names it.
pub(crate) fn page_answer(span: &str, question: &str) -> bool {
    const SAYS: &[&str] = &["go", "gone", "remove", "removed", "delete", "deleted", "off", "down", "away", "stay", "stays", "keep", "kept", "yes", "no"];
    const ROUND: &[&str] = &["can", "cannot", "cant", "may", "should", "must", "be", "is", "it", "that", "this", "page", "the", "please", "pls", "ok", "okay", "not", "dont", "do", "take", "leave", "now", "and"];
    let (his, asked) = (pages(span), pages(question));
    // ("…/a.html?v=2" has a "?" that ends no sentence)
    let words = |t: &str| {
        let t: Vec<&str> = t.split_whitespace().filter(|w| pages(w).is_empty() && !w.contains("://")).collect();
        crate::tree::plain_words(&t.join(" ")).split_whitespace().map(String::from).collect::<Vec<_>>()
    };
    let rest = words(span);
    let asks = words(&asking(question));
    his.len() == 1
        && same_pages(&his, &asked)
        && same_pages(&his, &pages(&asking(question)))
        && asks.iter().any(|w| matches!(w.as_str(), "off" | "down" | "away" | "remove" | "delete" | "keep" | "drop" | "unpublish" | "stay" | "go"))
        && rest.iter().any(|w| SAYS.contains(&w.as_str()))
        && rest.iter().all(|w| SAYS.contains(&w.as_str()) || ROUND.contains(&w.as_str()))
}

/// The files a text names (`~/setup.sh` → `setup.sh`), links left out.
fn files_named(t: &str) -> HashSet<String> {
    t.to_lowercase()
        .split(|c: char| c.is_whitespace() || "()[]{}<>\"'`“”‘’,;!?*|=".contains(c))
        .filter(|w| !w.contains("http") && !w.contains("/api/"))
        .filter_map(|w| w.trim_end_matches(['.', ':']).rsplit('/').next())
        .filter(|w| {
            w.rsplit_once('.').is_some_and(|(stem, ext)| stem.len() >= 4 && stem.chars().any(char::is_alphabetic) && (1..=5).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) && ext.starts_with(|c: char| c.is_ascii_alphabetic()))
        })
        .map(String::from)
        .collect()
}

/// Does this line of MAIN's put a question that was taken back (`q`) to the owner as still open? It asks it, or says
/// that something waits on them and names its file (12-26 17:16 #9514: "waiting on you: the install script is ready
/// (`nova-root-setup.sh`, run with sudo …)"). A line that says it is off is how they hear of it.
fn revives(line: &str, q: &str) -> bool {
    let low = line.to_lowercase();
    if ["withdr", "no longer", "taken back", "is off", "nothing to run", "need do nothing"].iter().any(|w| low.contains(w)) {
        return false;
    }
    asks_it(line, q) || (WAITS.iter().any(|w| low.contains(w)) && !files_named(line).is_disjoint(&files_named(q)))
}

/// What MAIN writes around a question it repeats, and says nothing by it.
const REPEAT_FRAME: &[&str] = &[
    "waiting", "waits", "wait", "still", "word", "question", "questions", "lead", "asks", "open", "blocked", "suggests", "suggestion", "suggested", "says", "settles", "side", "call", "calls",
    "thing", "nothing", "unanswered", "since", "asked", "once", "itself", "session", "decide", "answer",
];
/// A line that repeats a question holds other news when more than this many of its words are not the question's,
/// the session's name or `REPEAT_FRAME`. Measured on the 27 such lines in MAIN's 2132 wake replies up to 12-25: at
/// 5, #8964's line also held the owner's pick between three icons.
const REPEAT_OTHER_WORDS: usize = 4;

/// How a line says that something waits on the owner.
const WAITS: &[&str] = &["waiting on you", "waits on you", "wait on you", "waiting for you", "waits for you", "wait for you", "on your desk", "parked on your", "unanswered"];
/// What may stand before those words when they open the sentence ("What waits on you is unchanged", "Older owner
/// calls still unanswered"; R1231-19, 12-30 21:17 #10795: "It waits on your yes to …" at the end of a wake's reply, for a
/// question put to him hours before).
const WAITS_LEAD: &[&str] = &["it", "still", "also", "and", "now", "just", "what", "the", "all", "only", "older", "earlier", "same", "again", "open", "owner", "calls", "call", "questions", "question"];
/// Its own words that it was said before.
const SAID_BEFORE: &[&str] = &["still", "unchanged", "again", "same", "already", "unanswered", "earlier", "older", "before"];

/// The questions MAIN put to the owner before, answered or not: the ones still open, the ones its record holds
/// (`meta.ask`: a question's own wake) and the Owner's calls asked: (question, title).
fn known_questions(st: &AppState, door: &str, open: &[(String, String)]) -> Vec<(String, String)> {
    let mut out = open.to_vec();
    if let Some(s) = st.sessions.lock().unwrap().get(door) {
        out.extend(s.messages.iter().filter_map(|m| m["info"]["meta"]["ask"]["needs"].as_str()).map(|q| (q.to_string(), String::new())));
    }
    out.extend(crate::ledger::owner_calls(st, door, true).into_iter().map(|(_, text)| (text, String::new())));
    out
}

fn stems(w: HashSet<String>) -> HashSet<String> {
    w.iter().map(|w| crate::tree::stem(w)).collect()
}

/// Does `text`, which asks nothing itself, name `question`: 60 % of the words of what it asks, two at least?
/// ("Mute key as drawn … — suggested yes" for "Shall I build the mute key as drawn?")
fn names_it(text: &str, question: &str) -> bool {
    let asked = questions(question);
    let q = stems(said_words(asked.first().map_or(question, String::as_str)));
    let need = (q.len() * 6).div_ceil(10).max(2);
    stems(said_words(text)).intersection(&q).count() >= need
}

/// Words of `text` that belong to none of the questions `hit`, their sessions' names or the frame of a repeat.
fn other_words(text: &str, hit: &[&(String, String)]) -> usize {
    let known: HashSet<String> = hit.iter().flat_map(|(q, title)| said_words(q).into_iter().chain(said_words(title))).collect();
    let stemmed = stems(known.clone());
    said_words(text).iter().filter(|w| !known.contains(*w) && !stemmed.contains(&crate::tree::stem(w)) && !REPEAT_FRAME.contains(&w.as_str())).count()
}

enum Recap {
    /// nothing in it but what he already has
    Only,
    /// it holds something else too
    Mixed,
}

/// R1226-25 (12-26 02:42 #9242, 02:43 #9244, 03:42 #9246): the check read lines with a `?` alone, and only the
/// questions still open. "Waiting on you, unchanged: … build the mute key as drawn" has none, and that question had
/// its yes eight hours before. Is this sentence (`rest` = the list under it, when it ends in `:`) a list of what
/// waits on the owner, told again? It opens by saying so in words that say it is no news ("still", "unchanged"),
/// or it says that something waits, or was suggested, and names a question he was given before (`known`). One that
/// names an Owner's call MAIN has yet to put (`fresh`) is never one: that line is how it is put.
fn recap(sentence: &str, rest: &str, known: &[(String, String)], fresh: &[(String, String)]) -> Option<Recap> {
    let low = sentence.to_lowercase().replace('’', "'");
    let body = low.trim_start_matches(|c: char| !c.is_alphanumeric());
    let whole = format!("{sentence}\n{rest}");
    let cut = [":", " — ", " – "].iter().filter_map(|c| body.find(c)).min();
    let head = &body[..cut.unwrap_or(body.len())];
    let says = WAITS.iter().filter_map(|w| head.find(w)).min();
    let end = body.trim_end_matches(|c: char| !c.is_alphanumeric());
    let suggested = ["suggested yes", "suggested no"].iter().any(|s| end.ends_with(s));
    let list = says.is_some_and(|at| {
        let tokens = |t: &str| t.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect::<Vec<_>>();
        let nothing = |t: &str| tokens(t).iter().any(|w| matches!(w.as_str(), "nothing" | "none" | "no" | "not" | "nobody"));
        let after = cut.map_or("", |c| &body[c..]);
        !nothing(&head[..at]) && !tokens(after).first().is_some_and(|w| nothing(w))
    });
    let opens = list && head[..says.unwrap_or(0)].split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).all(|w| WAITS_LEAD.contains(&w));
    if !(opens || suggested || (list && cut.is_some())) || fresh.iter().any(|(id, text)| crate::ledger::names_call(&whole, id, text)) {
        return None;
    }
    // ("your key for the till", "your yes to delete the timer": said to wait on him, and maybe never asked: only as one he was)
    let waits_for = says.map(|at| &head[at..]).and_then(|h| h.split_once(" your ")).map(|(_, t)| t.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect::<Vec<_>>()).filter(|w| !w.is_empty());
    let word = |w: &String| matches!(w.as_str(), "yes" | "go" | "ok" | "word" | "words" | "call" | "calls" | "answer" | "answers" | "pick" | "picks" | "decision" | "decisions");
    let waits_for = waits_for.filter(|w| !w.iter().take(3).any(word) || w.iter().any(|x| x == "to"));
    if opens && waits_for.is_none() && head.split(|c: char| !c.is_alphanumeric()).any(|w| SAID_BEFORE.contains(&w)) {
        return Some(Recap::Only);
    }
    // "your yes to <do>": the question has to ask for the same
    let to_do = waits_for.as_ref().and_then(|w| w.iter().position(|x| x == "to").and_then(|i| w.get(i + 1))).filter(|v| v.chars().count() >= 3);
    let hit: Vec<&(String, String)> = known
        .iter()
        .filter(|(q, _)| names_it(&whole, q) && to_do.is_none_or(|v| crate::tree::plain_words(q).split(' ').any(|w| crate::tree::stem(w) == crate::tree::stem(v))))
        .collect();
    if hit.is_empty() {
        return None;
    }
    // "**Mute key** as drawn (red square on the right, sound bars in the middle) — suggested yes": one question told again
    let one = suggested && !list && sentences_of(sentence).len() == 1;
    Some(if one || other_words(&whole, &hit) <= REPEAT_OTHER_WORDS { Recap::Only } else { Recap::Mixed })
}

/// "I suggest yes: nothing changes until you tap it." — the suggestion of the question before it.
fn suggests(sentence: &str) -> bool {
    let low = sentence.to_lowercase();
    low.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).take(3).any(|w| matches!(w, "suggest" | "suggests" | "suggested"))
}

/// The list lines right under `lines[i]`, which ends in `:` (a blank line may stand between): where they end.
fn list_under(lines: &[&str], i: usize) -> usize {
    let item = |l: &str| {
        let l = l.trim_start();
        let digits = l.chars().take_while(char::is_ascii_digit).count();
        ["- ", "* ", "• "].iter().any(|m| l.starts_with(m)) || (digits > 0 && [". ", ") "].iter().any(|m| l[digits..].starts_with(m)))
    };
    let mut end = i + 1;
    if lines.get(end).is_some_and(|l| l.trim().is_empty()) && lines.get(end + 1).is_some_and(|l| item(l)) {
        end += 1;
    }
    let first = end;
    while lines.get(end).is_some_and(|l| item(l)) {
        end += 1;
    }
    if end == first { i + 1 } else { end }
}

/// A wake's reply that asks the owner again what he was already given.
pub struct ReAsked {
    /// the lines that do
    pub lines: Vec<String>,
    /// one of them holds other news too: it is never dropped
    pub mixed: bool,
    /// the reply without the lines that hold nothing else (and without a heading left with nothing under it)
    pub left: String,
}

/// `None` = it asks nothing again. Never on his own turn (he may ask what waits on him), never on the turn that
/// puts the question.
pub fn re_asked(st: &AppState, door: &str, turn_id: &str, text: &str) -> Option<ReAsked> {
    if text.trim().is_empty() || !turn_meta(st, door, turn_id).is_some_and(|(ask, wake)| wake && ask.is_null()) {
        return None;
    }
    let put = put_questions(st, door);
    let off = withdrawn_questions(st, door);
    let known = known_questions(st, door, &put);
    let fresh = crate::ledger::owner_calls(st, door, false);
    let (mut lines, mut mixed, mut left): (Vec<String>, bool, Vec<String>) = (Vec::new(), false, Vec::new());
    // a heading left with nothing under it goes with what stood there
    let unhead = |left: &mut Vec<String>| {
        while left.last().is_some_and(|p| p.trim().is_empty() || p.trim_end_matches(['*', ' ']).ends_with(':')) {
            left.pop();
        }
    };
    let all: Vec<&str> = text.lines().collect();
    let (mut i, mut dropped) = (0, false);
    while i < all.len() {
        let l = all[i];
        i += 1;
        let hit: Vec<&(String, String)> = put.iter().filter(|(q, _)| asks_it(l, q)).chain(off.iter().filter(|(q, _)| revives(l, q))).collect();
        if !hit.is_empty() {
            lines.push(l.to_string());
            if other_words(l, &hit) > REPEAT_OTHER_WORDS {
                mixed = true;
                left.push(l.to_string());
            } else {
                dropped = true;
                unhead(&mut left);
            }
            continue;
        }
        let under = if l.trim_end_matches(['*', ' ']).ends_with(':') { list_under(&all, i - 1) } else { i };
        let (mut kept, mut cut, mut after) = (String::new(), false, false);
        for r in sentences_of(l) {
            let s = &l[r.clone()];
            // the suggestion goes with the question it was for
            if std::mem::take(&mut after) && suggests(s) {
                continue;
            }
            let rest = if r.end == l.len() { all[i..under].join("\n") } else { String::new() };
            match recap(s, &rest, &known, &fresh) {
                Some(Recap::Only) => {
                    (cut, after) = (true, true);
                    lines.push(s.to_string());
                    if r.end == l.len() {
                        i = under; // its list goes with it
                    }
                    continue;
                }
                Some(Recap::Mixed) => {
                    mixed = true;
                    lines.push(s.to_string());
                }
                None => {}
            }
            if !kept.is_empty() {
                kept.push(' ');
            }
            kept.push_str(s);
        }
        dropped |= cut;
        if !cut {
            left.push(l.to_string());
        } else if kept.chars().any(char::is_alphanumeric) {
            left.push(kept);
        } else {
            unhead(&mut left);
        }
    }
    // the choice offered between them goes with them ("Say \"yes both\", or just which one you take")
    if dropped {
        left.retain(|l| {
            let l = l.to_lowercase();
            l.chars().count() > 160 || !["yes both", "both yes", "yes to both", "which one you", "your two yeses"].iter().any(|w| l.contains(w))
        });
    }
    (!lines.is_empty()).then(|| ReAsked { lines, mixed, left: left.join("\n").trim().to_string() })
}

/// What the loop says, once, to a wake's reply that asks again.
pub fn re_asked_note(lines: &[String]) -> String {
    format!(
        "Your reply asks the user again what was already put to them (it is still with them, they answered it, or the session that asked withdrew it): {}. Give the reply again without it — only what is new, or exactly (quiet) when nothing else is. {}",
        lines.iter().map(|l| format!("\"{}\"", crate::tree::one_line(l, 200))).collect::<Vec<_>>().join("; "),
        crate::claims::NOT_FROM_USER
    )
}

/// The words of a finished reply become `text`; its tool steps and notices stay.
fn set_text(msg: &mut Value, text: &str) {
    let mut part = crate::text_part(text);
    part["id"] = json!(crate::new_id("prt"));
    part["messageID"] = msg["info"]["id"].clone();
    part["sessionID"] = msg["info"]["sessionID"].clone();
    if let Some(parts) = msg["parts"].as_array_mut() {
        parts.retain(|p| p["type"] != "text" || p["notice"] == true);
        parts.push(part);
    }
}

/// Did this turn send every session that asks an answer? (MAIN settled the question itself.)
fn sent_to_all(msg: &Value, from: &Value) -> bool {
    let sent: Vec<&str> = msg["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["type"] == "tool" && p["tool"].as_str().is_some_and(|t| t.ends_with("session_send")))
        .filter_map(|p| p["state"]["output"].as_str())
        .filter(|o| o.starts_with("SENT") || o.starts_with("QUEUED"))
        .collect();
    from.as_array().is_some_and(|f| !f.is_empty() && f.iter().filter_map(Value::as_str).all(|id| sent.iter().any(|o| o.contains(id))))
}

/// MAIN's finished reply, before it is stored: a question's own turn says the one line, whatever the model
/// wrote around it — unless MAIN settled the question itself (sent the session its answer, and asks nothing);
/// any other wake's reply loses the lines that only ask again what the owner was already given.
pub fn shape_reply(st: &AppState, door: &str, turn_id: &str, msg: &mut Value) {
    let Some((ask, wake)) = turn_meta(st, door, turn_id) else { return };
    let said = message_text(msg);
    if let Some(line) = ask["line"].as_str() {
        let needs = ask["needs"].as_str().unwrap_or_default();
        // one that stays the owner's is settled only by his own words (the card then holds no question)
        let open = || {
            let sessions = st.sessions.lock().unwrap();
            ask["from"].as_array().into_iter().flatten().filter_map(Value::as_str).any(|f| sessions.get(f).is_some_and(|s| s.info["card"]["needs"].as_str().is_some_and(|n| !n.is_empty())))
        };
        if sent_to_all(msg, &ask["from"]) && !asks_it(&said, needs) && !(ask["theirs"] == true && open()) {
            return;
        }
        // a page the question links that does not exist is said, as in every reply (RW)
        let text = crate::claims::mark_unbacked(line, false, &crate::files::missing_artifact_links(st, Some(door), line));
        if said.trim() != text {
            eprintln!("TREE {door}: a session's question goes out as its one line ({} chars of the model's reply dropped)", said.chars().count());
        }
        set_text(msg, &text);
    } else if wake {
        if let Some(r) = re_asked(st, door, turn_id, &said) {
            eprintln!("TREE {door}: {} line(s) ask the owner again{}", r.lines.len(), if r.mixed { " (one holds other news: kept)" } else { ": dropped" });
            set_text(msg, if r.left.is_empty() { "(quiet)" } else { &r.left });
        }
    }
}

/// R1220-16: does MAIN's finished reply to a wake (or an owner turn that carried reports) put session
/// `from`'s question to the owner? It names the session (title or id), or shares 3 words (the question's
/// own, if it has fewer) with it. A reply that is quiet, empty, or only says MAIN settled it itself carries
/// nothing: the question was not put (12-19 #7824: MAIN answered a lead's question itself, and the brain had
/// already marked it "put to the user at 10:59" when the wake was built — so MAIN later said "still waiting
/// on your word" about a question the owner never saw).
pub fn reply_carries(reply: &str, title: &str, from: &str, needs: &str) -> bool {
    if reply.trim().is_empty() || crate::is_quiet(reply) {
        return false;
    }
    let low = reply.to_lowercase();
    let title = title.trim().to_lowercase();
    if (!title.is_empty() && low.contains(&title)) || (!from.is_empty() && low.contains(&from.to_lowercase())) {
        return true;
    }
    let q = words(needs);
    let need = q.len().clamp(1, 3);
    words(reply).intersection(&q).count() >= need
}
