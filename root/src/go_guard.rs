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

/// The words of `m` (runs of letters and digits, lower-cased) with their byte range in `m`, so a match can be
/// shown in the words that made it (R1225-5).
fn spans(m: &str) -> Vec<(String, usize, usize)> {
    let mut out: Vec<(String, usize, usize)> = Vec::new();
    let mut from: Option<usize> = None;
    for (i, c) in m.char_indices().chain(std::iter::once((m.len(), ' '))) {
        match (from, c.is_alphanumeric()) {
            (None, true) => from = Some(i),
            (Some(f), false) => {
                out.push((m[f..i].to_lowercase(), f, i));
                from = None;
            }
            _ => {}
        }
    }
    out
}

fn has_seq(w: &[String], seq: &[&str]) -> Vec<usize> {
    (0..w.len().saturating_sub(seq.len() - 1)).filter(|&i| seq.iter().enumerate().all(|(k, s)| w[i + k] == *s)).collect()
}

/// The interpretive grant `m` states, if any: reading words as the owner's yes/go, "the owner's own
/// go", "the owner confirms …", "no owner round-trip". R1225-5 (12-24 #8717: the refusal said "the owner's go" four
/// times, and MAIN rewrote the opening it took that for while the words that tripped it — "the owner's, say so" —
/// stayed): the words of `m` that made the grant, as written, never a fixed label.
pub(crate) fn interpretive_grant(m: &str) -> Option<String> {
    let sp = spans(m);
    let w: Vec<String> = sp.iter().map(|x| x.0.clone()).collect();
    let said = |a: usize, b: usize| m[sp[a].1..sp[b].2].to_string();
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
        let verb = (i.saturating_sub(3)..i).find(|&k| VERBS.contains(&w[k].as_str())).unwrap_or(i);
        // "as a go-between" is no go
        if matches!(next, Some("yes" | "approval" | "approved" | "authorization" | "authorisation" | "greenlight")) || (next == Some("go") && after != Some("between")) {
            return Some(said(verb, j));
        }
        if next == Some("green") && after == Some("light") {
            return Some(said(verb, j + 1));
        }
    }
    for seq in [&["owner", "s", "own", "go"][..], &["user", "s", "own", "go"], &["their", "own", "go"]] {
        if let Some(&i) = has_seq(&w, seq).first() {
            return Some(said(i, i + seq.len() - 1));
        }
    }
    if let Some(l) = possessive_grant(m) {
        return Some(l);
    }
    for seq in [&["no", "owner", "round", "trip"][..], &["no", "owner", "roundtrip"], &["no", "user", "round", "trip"], &["without", "an", "owner", "round", "trip"]] {
        if let Some(&i) = has_seq(&w, seq).first() {
            return Some(said(i, i + seq.len() - 1));
        }
    }
    for who in ["owner", "user"] {
        for i in has_seq(&w, &["the", who, "confirms"]) {
            // "<ask> the owner confirms" waits for a confirmation; it does not state one
            let before = |back: usize| if i >= back { w[i - back].as_str() } else { "" };
            if !ASKS.contains(&before(1)) {
                return Some(said(i, i + 2));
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
///
/// R1225-4 (12-24 #8717: "Where the conditions need a call that is the owner's, say so in the write-up" was refused
/// four times as "the owner's go" — the comma was dropped and "say so" joined into "sayso"): punctuation is a stop.
/// `,` `(` `)` `—` `–` are tokens of their own, like `:`: no pair joins across one, and neither the noun after the
/// possessive nor the words before it are looked for past one.
/// Returns the words that matched, as written (R1225-5).
fn possessive_grant(m: &str) -> Option<String> {
    const NOUNS: &[&str] = &["go", "yes", "approval", "ok", "okay", "greenlight", "blessing", "nod", "consent", "goahead", "signoff", "sayso"];
    const STATES: &[&str] = &["is", "s", "was", "are", "have", "has", "had", "got", "with", "per", "by", "gave", "given", "carries", "holds", "here"];
    const HEDGES: &[&str] = &[
        "wait", "waits", "waiting", "await", "awaits", "awaiting", "for", "until", "till", "without", "before", "need", "needs", "needed", "require", "requires", "ask", "asks", "asking", "get", "gets", "once", "if",
        "whether", "when", "no", "not", "never", "pending", "seek", "request", "after", "on", "unless", "lacks", "missing", "only",
    ];
    const MORE: &[&str] = &["second", "further", "other", "more", "extra", "new", "separate", "fresh", "additional", "another"];
    const MORE_NOUNS: &[&str] = &["yes", "approval", "go", "ok", "okay", "signoff", "greenlight", "goahead", "nod", "sayso"];
    // a phrase inside quote marks is mentioned, not stated (12-24 #8713: "send guards miss \"the owner's build go\"");
    // its bytes become spaces, so every word keeps its place in `m`
    let mut low = String::with_capacity(m.len());
    let mut open: Option<char> = None;
    for c in m.chars() {
        let blank = |low: &mut String| low.extend(std::iter::repeat_n(' ', c.len_utf8()));
        match (open, c) {
            (None, '"' | '“' | '«') => {
                open = Some(c);
                blank(&mut low);
            }
            (Some('"'), '"') | (Some('“'), '”') | (Some('«'), '»') => {
                open = None;
                blank(&mut low);
            }
            (Some(_), '\n') => {
                open = None;
                low.push('\n');
            }
            (Some(_), _) => blank(&mut low),
            (None, _) => low.push(c),
        }
    }
    // R1228-4 (12-27 #9869: "the day's releases and their branches go into the roll-up" refused 21 starts). A bare "s"
    // says "is" only after one of these ("that's his go"); after any other word it is a possessive ("the day's …")
    const IS_AFTER: &[&str] = &["that", "this", "it", "he", "she", "here", "there", "what", "one", "answer"];
    // … and "go" is a verb, not his go, when a plural noun before it does the going: "their branches go into …"
    const INTO: &[&str] = &["into", "onto", "through", "via", "under"];
    const DETERMINERS: &[&str] = &["the", "a", "an", "this", "that", "these", "those", "his", "her", "its", "their", "your", "our"];
    // a noun before one of these names a mechanism, not his yes ("no separate approval round-trip", "approval gates")
    const MECHANISM: &[&str] = &["gate", "gates", "step", "steps", "flow", "round", "roundtrip", "prompt", "prompts", "screen", "dialog", "button", "card", "process", "path", "stage", "policy", "check", "checks", "rule", "rules", "request", "requests", "question", "questions"];
    // R1225-13 (12-24 #8841 "Your yes is in — …"): his / their / your stand for the owner's too. MAIN's "your" also
    // gives a child its own go ("this message is your resume go", "that is your green light" — replay #3987/#4045):
    // with "your" only the words of an answer to a question (yes, approval …) are his, or a go said to have come in
    const POSSESSORS: &[&str] = &["his", "their", "your"];
    const ANSWER_NOUNS: &[&str] = &["yes", "approval", "consent", "signoff", "sayso", "blessing", "okay", "ok"];
    // "your yes is in", "his go came in": a grant stated after the noun
    const AFTER: &[&[&str]] = &[&["is", "in"], &["s", "in"], &["came"], &["has", "come"], &["has", "arrived"], &["arrived"], &["landed"], &["is", "here"], &["is", "given"], &["was", "given"], &["stands"]];
    let mut from = 0;
    for sent in low.split_inclusive(['.', '!', '?', ';', '\n']) {
        let base = from;
        from += sent.len();
        if sent.trim_end().ends_with('?') {
            continue;
        }
        // words ("owner's" = owner s) and ':' ',' '(' ')' '—' '–' as tokens of their own, with their byte range in `m`
        let mut raw: Vec<(String, usize, usize)> = Vec::new();
        let mut cur: Option<usize> = None;
        for (k, c) in sent.char_indices().chain(std::iter::once((sent.len(), ' '))) {
            if c.is_alphanumeric() {
                cur.get_or_insert(k);
                continue;
            }
            if let Some(f) = cur.take() {
                raw.push((sent[f..k].to_lowercase(), base + f, base + k));
            }
            if matches!(c, ':' | ',' | '(' | ')' | '—' | '–') {
                raw.push((c.to_string(), base + k, base + k + c.len_utf8()));
            }
        }
        let stop = |x: &str| matches!(x, ":" | "," | "(" | ")" | "—" | "–");
        // two-word nouns are one: go-ahead, sign-off, green light, say-so; "go-between" and "yes/no" are no grant
        let mut t: Vec<(String, usize, usize)> = Vec::new();
        let mut k = 0;
        while k < raw.len() {
            let pair = raw.get(k + 1).map(|n| (raw[k].0.as_str(), n.0.as_str()));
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
                    t.push((j.into(), raw[k].1, raw[k + 1].2));
                    k += 2;
                }
                None => {
                    t.push(raw[k].clone());
                    k += 1;
                }
            }
        }
        let tw = |i: usize| t.get(i).map(|x| x.0.as_str()).unwrap_or_default();
        let said = |a: usize, b: usize| m[t[a].1..t[b].2].to_string();
        let states = |b: usize| STATES.contains(&tw(b)) && (tw(b) != "s" || (b > 0 && IS_AFTER.contains(&tw(b - 1))));
        // "<possessive> branches go into …", "… go to the …": words `first..p` hold a plural noun and a place follows
        let verb_go = |first: usize, p: usize| {
            tw(p) == "go"
                && (first..p).any(|k| tw(k).len() > 2 && tw(k).ends_with('s') && !tw(k).ends_with("ss") && !tw(k).ends_with("us"))
                && (INTO.contains(&tw(p + 1)) || (tw(p + 1) == "to" && DETERMINERS.contains(&tw(p + 2))))
        };
        for i in 0..t.len() {
            // the possessive and the first word after it: "owner's" / "user's" (two tokens), "his" / "their" / "your"
            let first = match tw(i) {
                "owner" | "user" if tw(i + 1) == "s" => Some(i + 2),
                x if POSSESSORS.contains(&x) => Some(i + 1),
                _ => None,
            };
            if let Some(first) = first {
                // the words before it, back to the last stop (R1225-4)
                let lo = (i.saturating_sub(4)..i).rev().find(|&b| stop(tw(b))).map_or(i.saturating_sub(4), |b| b + 1);
                let before: Vec<(usize, &str)> = (lo..i).map(|b| (b, tw(b))).filter(|(_, w)| *w != "the").collect();
                if before.iter().any(|(_, w)| HEDGES.contains(w)) {
                    continue;
                }
                for p in first..(first + 3).min(t.len()) {
                    // the possessive's noun phrase ends at a stop or a verb: "your question is yes" is no "your yes"
                    if stop(tw(p)) || STATES.contains(&tw(p)) {
                        break;
                    }
                    if verb_go(first, p) {
                        break;
                    }
                    if NOUNS.contains(&tw(p)) {
                        // "approval gates"; "builder asks are now your approval to give" hands a call over, it grants none
                        if MECHANISM.contains(&tw(p + 1)) || (tw(p + 1) == "to" && matches!(tw(p + 2), "give" | "grant" | "make" | "decide" | "take")) {
                            break;
                        }
                        let after = AFTER.iter().find(|a| a.iter().enumerate().all(|(n, x)| tw(p + 1 + n) == *x));
                        if tw(i) == "your" && !ANSWER_NOUNS.contains(&tw(p)) && after.is_none() {
                            break;
                        }
                        if tw(p + 1) == ":" {
                            return Some(said(i, p + 1));
                        }
                        if let Some(&(b, _)) = before.iter().find(|(b, _)| states(*b)) {
                            return Some(said(b, p));
                        }
                        if let Some(a) = after {
                            return Some(said(i, p + a.len()));
                        }
                        break;
                    }
                }
            }
            if tw(i) == "no" && MORE.contains(&tw(i + 1)) {
                let noun = tw(i + 2);
                let pitch = matches!(noun, "pitch" | "pitches") && matches!(tw(i + 1), "more" | "further");
                let mechanism = MECHANISM.contains(&tw(i + 3));
                if (MORE_NOUNS.contains(&noun) || pitch) && !mechanism && !(i.saturating_sub(2)..i).any(|b| matches!(tw(b), "if" | "whether" | "unless")) {
                    return Some(said(i, i + 2));
                }
            }
        }
    }
    None
}

/// `m` with every quoted span (in "…", “…”, «…», or a `> ` line) blanked: only the sender's own words are left.
pub(crate) fn own_words(m: &str) -> String {
    let mut out = String::with_capacity(m.len());
    let mut open: Option<char> = None;
    for line in m.split_inclusive('\n') {
        if line.trim_start().starts_with('>') {
            out.push('\n');
            continue;
        }
        for c in line.chars() {
            match (open, c) {
                (None, '"' | '“' | '«') => open = Some(c),
                (Some('"'), '"') | (Some('“'), '”') | (Some('«'), '»') => {
                    open = None;
                    out.push(' ');
                }
                (Some(_), '\n') => {
                    open = None;
                    out.push('\n');
                }
                (Some(_), _) => {}
                (None, _) => out.push(c),
            }
        }
    }
    out
}

/// R1225-12 (12-24 15:55 #8841: "Your yes is in — the owner's own words, word for word: \"<his 14:56 idea>\" So: build
/// the mods …" went to the Skin app-map lead, whose "Mods … build it?" was put to the owner at 15:22 and never
/// answered; the brain kept the question open and still delivered it, and MAIN told him "Building on"): the yes or
/// go a send says in the sender's OWN words (quotes blanked), if any — a grant (`interpretive_grant`), a clause that
/// opens with yes / yep / yeah / approved / go (as "Go:", "Go —", "Go ahead"), "go ahead" / "go-ahead", or "the
/// answer is yes", "that's a yes". A yes suggested, waited for, asked about or mentioned ("you suggested yes", "wait
/// for his yes", "the yes/no") is none; so is "go ahead with <other work>" (replay #8948: "Go ahead with the header
/// … hold the two open questions" orders the work around the question, it answers nothing). The caller refuses it only to a session whose question for the owner stays
/// open after the send.
///
/// R0101-24 (12-31 14:25 #11193: "… Go ahead on that." after his words, to a lead whose question stayed open, was
/// delivered with a mere note): with "that" or "it", and nothing named after it, the go is to what was asked.
pub(crate) fn own_yes(m: &str) -> Option<String> {
    let mine = own_words(m);
    if let Some(g) = interpretive_grant(&mine.to_lowercase()) {
        return Some(g);
    }
    const HEDGES: &[&str] = &["suggest", "suggests", "suggested", "say", "says", "wait", "waiting", "for", "until", "if", "once", "whether", "no", "not", "without", "need", "needs", "ask", "asks", "asked", "put", "a", "his", "their", "your", "the", "when", "before"];
    let waits = leaves_it_to_him(&mine);
    for clause in mine.split(['.', '!', '?', ';', '\n', '—', '–', ':', ',', '(', ')']) {
        let sp = spans(clause);
        let w: Vec<&str> = sp.iter().map(|x| x.0.as_str()).collect();
        let said = |a: usize, b: usize| clause[sp[a].1..sp[b].2].to_string();
        if w.is_empty() {
            continue;
        }
        // a clause that opens with the yes: "Yes — build the mods", "Approved", "Go: build it", "Go ahead and …"
        match (w[0], w.get(1).copied()) {
            ("yes" | "yep" | "yeah" | "approved", next) if !matches!(next, Some("no" | "or")) => return Some(said(0, 0)),
            ("go", None) => return Some(said(0, 0)),
            ("go", Some("ahead")) if !other_work(&w, 2) && !(waits && of_it(&w, 2)) => return Some(said(0, 1)),
            _ => {}
        }
        for i in 0..w.len() {
            let hedged = w[i.saturating_sub(3)..i].iter().any(|x| HEDGES.contains(x));
            // "you can go ahead", "the go-ahead is given"
            if w[i] == "go" && w.get(i + 1) == Some(&"ahead") && !hedged && !other_work(&w, i + 2) && !(waits && of_it(&w, i + 2)) {
                return Some(said(i, i + 1));
            }
            // "the answer is yes", "that's a yes", "it is yes"
            if w[i] == "yes" && i >= 1 && (matches!(w[i - 1], "is" | "s") || (w[i - 1] == "a" && i >= 2 && matches!(w[i - 2], "is" | "s"))) && !matches!(w.get(i + 1), Some(&"no" | &"or")) {
                let from = if w[i - 1] == "a" { i - 2 } else { i - 1 };
                if !w[from.saturating_sub(3)..from].iter().any(|x| matches!(*x, "if" | "whether" | "once" | "until" | "when" | "no" | "not")) {
                    return Some(said(from.saturating_sub(2), i));
                }
            }
        }
    }
    None
}

/// "go ahead with it" / "on that" (`w[at..]` follows "go ahead").
fn of_it(w: &[&str], at: usize) -> bool {
    matches!(w.get(at), Some(&("with" | "on" | "for"))) && matches!(w.get(at + 1), Some(&("it" | "that" | "this")))
}

/// Does the message itself say that something waits for the owner ("Draw the sign first. Go ahead with it; the lock waits
/// for the owner.")? Then "it" is the work it orders, not the question.
pub(crate) fn leaves_it_to_him(m: &str) -> bool {
    let low = m.to_lowercase();
    ["waits for the ", "waits on the ", "stays with the ", "is still with the ", "stays open for the ", "until the "].iter().any(|p| low.match_indices(p).any(|(i, _)| low[i + p.len()..].starts_with("owner") || low[i + p.len()..].starts_with("user")))
}

/// After "go ahead" (`w[at..]` follows it): does it go to other work ("with the header", "on that second page"), not to
/// what was asked ("go ahead", "go ahead on that", "go ahead with it and report")?
fn other_work(w: &[&str], at: usize) -> bool {
    const ENDS: &[&str] = &["and", "then", "now", "please", "too", "as", "today", "tonight", "tomorrow", "right", "when", "once", "but"];
    let word = |k: usize| w.get(at + k).copied();
    matches!(word(0), Some("with" | "on" | "for")) && !(word(1) == Some("it") || (matches!(word(1), Some("that" | "this")) && word(2).is_none_or(|x| ENDS.contains(&x))))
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
