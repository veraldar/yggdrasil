//! The relay guard's interpretive grants (12-17, friction "status read as a go").
//!
//! `tree::relays_unquoted_approval` / `labels_unquoted_approval` refuse a message that GRANTS on the
//! owner's behalf. The first lists named labels ("owner-approved", "standing directive"); MAIN then
//! worded its own reading instead: "I read that as their yes" (#7594), "That is the owner's own go"
//! (#7408), "Read it as yes" (#7447), "The owner confirms the storyboard is the design" (#7594) —
//! and each carried a quote of the owner that grants nothing ("was not implemented"). These
//! phrases are grants too, and the quoted-words exception holds for them only when the quote itself
//! says go.

use crate::{AppState, Session};
use serde_json::Value;

/// Words that open a hedge: "if the owner confirms", "until the user confirms" ask, they do not state.
const ASKS: &[&str] = &["has", "have", "if", "whether", "once", "until", "unless", "before", "when", "after", "who", "moment", "as", "soon"];

fn words(m: &str) -> Vec<String> {
    m.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect()
}

fn has_seq(w: &[String], seq: &[&str]) -> Vec<usize> {
    (0..w.len().saturating_sub(seq.len() - 1)).filter(|&i| seq.iter().enumerate().all(|(k, s)| w[i + k] == *s)).collect()
}

/// The interpretive grant `m` states, if any: reading words as the owner's yes/go, "the owner's own
/// go", "the owner confirms …", "no owner round-trip". A label, never the text.
pub(crate) fn interpretive_grant(m: &str) -> Option<&'static str> {
    let w = words(m);
    // "read/treat/take … as (their/the owner's) yes|go|green light|approval"
    const VERBS: &[&str] = &["read", "reads", "reading", "treat", "treating", "take", "taking", "count", "consider", "understand", "log", "record", "mark", "hear", "see", "interpret"];
    const DETS: &[&str] = &["a", "an", "the", "their", "his", "her", "its", "owner", "owners", "user", "users", "s", "own"];
    for (i, t) in w.iter().enumerate() {
        let lead = &w[i.saturating_sub(3)..i];
        // "treat nothing as approved", "do not read it as a go" refuse a reading; they make none
        if t != "as" || !lead.iter().any(|v| VERBS.contains(&v.as_str())) || lead.iter().any(|v| matches!(v.as_str(), "nothing" | "not" | "never" | "no" | "t" | "dont" | "cannot")) {
            continue;
        }
        let mut j = i + 1;
        while j < w.len() && DETS.contains(&w[j].as_str()) {
            j += 1;
        }
        let next = w.get(j).map(String::as_str);
        let after = w.get(j + 1).map(String::as_str);
        // "as a go-between" is no go
        if matches!(next, Some("yes" | "approval" | "approved" | "authorization" | "authorisation" | "greenlight"))
            || (next == Some("go") && after != Some("between"))
            || (next == Some("green") && after == Some("light"))
        {
            return Some("reading a message as the owner's yes/go");
        }
    }
    for seq in [&["owner", "s", "own", "go"][..], &["user", "s", "own", "go"], &["their", "own", "go"]] {
        if !has_seq(&w, seq).is_empty() {
            return Some("the owner's own go");
        }
    }
    for seq in [&["no", "owner", "round", "trip"][..], &["no", "owner", "roundtrip"], &["no", "user", "round", "trip"], &["without", "an", "owner", "round", "trip"]] {
        if !has_seq(&w, seq).is_empty() {
            return Some("no owner round-trip");
        }
    }
    for who in ["owner", "user"] {
        for i in has_seq(&w, &["the", who, "confirms"]) {
            // "<ask> the owner confirms" waits for a confirmation; it does not state one
            let before = |back: usize| if i >= back { w[i - back].as_str() } else { "" };
            if !ASKS.contains(&before(1)) {
                return Some("the owner confirms");
            }
        }
    }
    None
}

/// Does `span` — words of the owner — itself say go? "yes", "go", "go ahead", "proceed", "approved",
/// or a verb on an object ("do it", "build it", "ship it", "implement it", "deploy that"). A negation
/// ("not", "don't", "wait", "hold") anywhere in it says no: "was not implemented" grants nothing.
pub(crate) fn says_go(span: &str) -> bool {
    let low = span.to_lowercase().replace('’', "'");
    let w: Vec<&str> = low.split(|c: char| !c.is_alphanumeric() && c != '\'').filter(|x| !x.is_empty()).collect();
    const NEG: &[&str] = &["not", "no", "never", "wait", "hold", "stop", "cancel", "don't", "dont", "didn't", "wasn't", "isn't", "aren't", "won't", "can't", "cannot", "shouldn't", "without", "nothing"];
    if w.iter().any(|t| NEG.contains(t) || t.ends_with("n't")) {
        return false;
    }
    const VERBS: &[&str] = &["do", "build", "ship", "implement", "deploy", "fix", "finish", "release", "merge"];
    const OBJS: &[&str] = &["it", "that", "this", "them", "all"];
    w.iter().any(|t| matches!(*t, "yes" | "go" | "proceed" | "approved"))
        || w.windows(2).any(|p| VERBS.contains(&p[0]) && OBJS.contains(&p[1]))
}

/// The spans of `message` that are quoted: in "…", “…”, «…», or on a `> ` line.
pub(crate) fn quoted_spans(message: &str) -> Vec<String> {
    let mut spans: Vec<String> = Vec::new();
    for (open, close) in [('"', '"'), ('“', '”'), ('«', '»')] {
        let mut rest = message;
        while let Some(i) = rest.find(open) {
            let after = &rest[i + open.len_utf8()..];
            let Some(j) = after.find(close) else { break };
            spans.push(after[..j].to_string());
            rest = &after[j + close.len_utf8()..];
        }
    }
    spans.extend(message.lines().filter_map(|l| l.trim_start().strip_prefix('>')).map(String::from));
    spans
}

/// Does `message` quote the owner (`door_messages`, written after `since`) in words that themselves
/// say go?
pub(crate) fn quotes_owner_go(door_messages: &[Value], message: &str, since: u64) -> bool {
    quoted_spans(message)
        .iter()
        .filter(|sp| says_go(sp))
        .any(|sp| crate::tree::quotes_owner(door_messages, &format!("\"{}\"", sp.replace('"', "")), since))
}

/// The sender's check: `m` states an interpretive grant and the caller's own record holds no owner
/// words, recent, that say go and that `m` quotes.
pub(crate) fn unquoted_interpretive(st: &AppState, caller: &str, m: &str) -> bool {
    if interpretive_grant(m).is_none() {
        return false;
    }
    let since = crate::now_ms().saturating_sub(crate::tree::OWNER_QUOTE_MS);
    !st.sessions.lock().unwrap().get(caller).is_some_and(|s: &Session| quotes_owner_go(&s.messages, m, since))
}

/// The receiving root's check on another root's message: only a quote's presence can be seen there.
pub(crate) fn unquoted_interpretive_from_peer(m: &str) -> bool {
    interpretive_grant(m).is_some() && !quoted_spans(m).iter().any(|sp| says_go(sp))
}
