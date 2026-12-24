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
    if let Some(l) = possessive_grant(m) {
        return Some(l);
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

/// R1224-4 (12-24 #8701: "…deploy hub-voice-agent, hub-app and hub-app-tailnet … That is the owner's build go —
/// no second yes needed." went to the voice lead with no owner message behind it; #8695 "no more pitches"):
/// only the exact "owner's own go" was a grant here, so any other word between the possessive and the go got
/// through. A grant is: the owner's / the user's, up to two words, then go / yes / approval / green light /
/// say-so / sign-off / go-ahead / okay / blessing — STATED (after "is", "that's", "you have", "with", "per" …,
/// or as a label "owner's go:"), not waited for ("wait for the owner's go", "needs the user's yes", "on the
/// owner's go I'll release") and not asked ("has the owner's yes come in?"). And "no second / further / other
/// yes / approval / go", "no more pitches": a skip of the owner's yes is a grant too.
fn possessive_grant(m: &str) -> Option<&'static str> {
    const NOUNS: &[&str] = &["go", "yes", "approval", "ok", "okay", "greenlight", "blessing", "nod", "consent", "goahead", "signoff", "sayso"];
    const STATES: &[&str] = &["is", "s", "was", "are", "have", "has", "had", "got", "with", "per", "by", "gave", "given", "carries", "holds", "here"];
    const HEDGES: &[&str] = &[
        "wait", "waits", "waiting", "await", "awaits", "awaiting", "for", "until", "till", "without", "before", "need", "needs", "needed", "require", "requires", "ask", "asks", "asking", "get", "gets", "once", "if",
        "whether", "when", "no", "not", "never", "pending", "seek", "request", "after", "on", "unless", "lacks", "missing",
    ];
    const MORE: &[&str] = &["second", "further", "other", "more", "extra", "new", "separate", "fresh", "additional", "another"];
    const MORE_NOUNS: &[&str] = &["yes", "approval", "go", "ok", "okay", "signoff", "greenlight", "goahead", "nod", "sayso"];
    // a phrase inside quote marks is mentioned, not stated (12-24 #8713: "send guards miss \"the owner's build go\"")
    let mut low = String::new();
    let mut open: Option<char> = None;
    for c in m.to_lowercase().replace('’', "'").chars() {
        match (open, c) {
            (None, '"' | '“' | '«') => open = Some(c),
            (Some('"'), '"') | (Some('“'), '”') | (Some('«'), '»') => {
                open = None;
                low.push(' ');
            }
            (Some(_), '\n') => {
                open = None;
                low.push('\n');
            }
            (Some(_), _) => {}
            (None, _) => low.push(c),
        }
    }
    // a noun before one of these names a mechanism, not his yes ("no separate approval round-trip", "approval gates")
    const MECHANISM: &[&str] = &["gate", "gates", "step", "steps", "flow", "round", "roundtrip", "prompt", "prompts", "screen", "dialog", "button", "card", "process", "path", "stage", "policy", "check", "checks", "rule", "rules", "request", "requests"];
    for sent in low.split_inclusive(['.', '!', '?', ';', '\n']) {
        if sent.trim_end().ends_with('?') {
            continue;
        }
        // words ("owner's" = owner s) and ':' as a token of its own
        let mut raw: Vec<String> = Vec::new();
        let mut cur = String::new();
        for c in sent.chars() {
            if c.is_alphanumeric() {
                cur.push(c);
                continue;
            }
            if !cur.is_empty() {
                raw.push(std::mem::take(&mut cur));
            }
            if c == ':' {
                raw.push(":".into());
            }
        }
        if !cur.is_empty() {
            raw.push(cur);
        }
        // two-word nouns are one: go-ahead, sign-off, green light, say-so; "go-between" and "yes/no" are no grant
        let mut t: Vec<String> = Vec::new();
        let mut k = 0;
        while k < raw.len() {
            let pair = raw.get(k + 1).map(|n| (raw[k].as_str(), n.as_str()));
            let joined = match pair {
                Some(("go", "ahead")) => Some("goahead"),
                Some(("sign", "off")) => Some("signoff"),
                Some(("green", "light")) => Some("greenlight"),
                Some(("say", "so")) => Some("sayso"),
                Some(("go", "between")) => Some("gobetween"),
                Some(("yes", "no" | "or")) => Some("yesno"),
                _ => None,
            };
            match joined {
                Some(j) => {
                    t.push(j.into());
                    k += 2;
                }
                None => {
                    t.push(raw[k].clone());
                    k += 1;
                }
            }
        }
        for i in 0..t.len() {
            if matches!(t[i].as_str(), "owner" | "user") && t.get(i + 1).is_some_and(|s| s == "s") {
                let before: Vec<&str> = t[i.saturating_sub(4)..i].iter().map(String::as_str).filter(|w| *w != "the").collect();
                if before.iter().any(|w| HEDGES.contains(w)) {
                    continue;
                }
                for p in i + 2..(i + 5).min(t.len()) {
                    if t[p] == ":" {
                        break;
                    }
                    if NOUNS.contains(&t[p].as_str()) {
                        if t.get(p + 1).is_some_and(|n| MECHANISM.contains(&n.as_str())) {
                            break;
                        }
                        let label = t.get(p + 1).is_some_and(|n| n == ":");
                        if label || before.iter().any(|w| STATES.contains(w)) {
                            return Some("the owner's go");
                        }
                        break;
                    }
                }
            }
            if t[i] == "no" && t.get(i + 1).is_some_and(|q| MORE.contains(&q.as_str())) {
                let noun = t.get(i + 2).map(String::as_str).unwrap_or_default();
                let pitch = matches!(noun, "pitch" | "pitches") && matches!(t[i + 1].as_str(), "more" | "further");
                let mechanism = t.get(i + 3).is_some_and(|n| MECHANISM.contains(&n.as_str()));
                if (MORE_NOUNS.contains(&noun) || pitch) && !mechanism && !t[i.saturating_sub(2)..i].iter().any(|w| matches!(w.as_str(), "if" | "whether" | "unless")) {
                    return Some("no second yes");
                }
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
