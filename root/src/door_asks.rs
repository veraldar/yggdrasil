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

use serde_json::Value;
use std::collections::HashSet;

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
        if m["info"]["role"] != "assistant" || m["info"]["meta"]["internal"] == true {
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
pub fn defer_for_running_turn(st: &AppState, door: &str) -> bool {
    if !st.running.lock().unwrap().contains_key(door) {
        return false;
    }
    let oldest = crate::with_session(st, door, |s| s.inbox.iter().filter(|e| e["delivered"] != true && e["relevance"] != "routine").map(|e| e["at"].as_u64().unwrap_or(0)).min()).flatten();
    let Some(oldest) = oldest else { return false };
    if now_ms().saturating_sub(oldest) > DEFER_MAX_MS {
        return false;
    }
    eprintln!("TREE wake of {door} put off: a turn of it is running (its reply is part of what the wake reads)");
    crate::tree::schedule_wake(st, door, st.config.tree.wake_debounce_ms.clamp(200, 2000));
    true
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
