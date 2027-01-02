//! One decision per message (owner 12-27, point 3 of the 12-25 plan: agents go to build too fast and work too
//! little on the pitch, the vision, the wireframes and the specs). A message of his that asks or muses
//! and orders nothing gets an answer, never a build. The rule was in MAIN's prompt and did not hold: 12-17 06:50 a
//! status correction became two build orders and a deploy, 12-24 12:39 "I donno how to evaluate" became a build,
//! 12-25 07:48 seven pitches went into a fix brief with no message of his at all. So the brain checks it.
//!
//! - **Question turn**: a session is answering such a message (his own, or one sent on to it from such a turn —
//!   `meta.asked`). It starts no building session, a building session gets only a question from it, and it
//!   releases and deploys nothing (`held`). Reading roles (`READERS`) stay open: the pitch, the wireframes, the spec.
//! - **An idea is not an order** (on any turn): a `New` route item goes into a building brief only on his order.
//!
//! What still goes on a question turn, because it does not come from his message: a Broken route item (by its id),
//! and a release of a commit that a report carried by the same turn names.

use crate::{AppState, Session};
use serde_json::Value;
use std::collections::HashMap;

/// The roles that read, pitch and specify. Every other role can change what runs.
pub(crate) const READERS: &[&str] = &["review", "research", "architect"];

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    /// it orders something: the guard is off
    Order,
    /// it asks, muses or asks where something stands, and orders nothing: the guard is on
    Question,
    /// it says something (a bug report, feedback, an answer): the guard is off
    Statement,
}

/// Verbs that order something when a clause opens with them.
const VERBS: &[&str] = &[
    "add", "apply", "ask", "build", "cancel", "change", "clean", "cleanup", "clear", "commit", "complete", "continue", "craft", "create", "define", "delegate", "delete", "deploy", "design", "disable", "do", "drop",
    "enable", "finish", "find", "fix", "give", "go", "handle", "implement", "improve", "include", "install", "keep", "make", "merge", "move", "need", "pass", "pause", "plan", "prepare", "proceed", "propose", "publish",
    "push", "put", "release", "remove", "rename", "replace", "rerun", "restart", "rework", "redo", "resume", "run", "send", "set", "ship", "simplify", "start", "stop", "take", "tell", "try", "unmount", "update", "use",
    "wait", "want", "write",
];

/// Words that open a clause without saying what it does ("ok do during the night", "also put the tree").
pub(crate) const FILLERS: &[&str] = &["ok", "okay", "also", "now", "please", "pls", "plz", "uh", "uhm", "um", "well", "just", "first", "good", "great", "nice", "hey", "hello", "no", "and", "but", "so", "then", "maybe", "yes", "yeah", "yep"];

/// He doubts, muses or asks where it stands — with or without a "?".
const DOUBTS: &[&str] = &[
    "i donno", "i dont know", "dont know", "donno", "i dunno", "not sure", "i wonder", "wondering", "what if", "should we", "shpuld we", "could we", "maybe we", "maybe should", "maybe shpuld", "or maybe",
    "is it possible", "where is it at", "wheres it at", "where it is at", "where its at", "not implemented", "what is the status", "status on", "status of",
];

/// The sentences of `t`, each with whether it ends in "?". A "." inside a word (a file name, a host) ends none.
pub(crate) fn sentences(t: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = t.chars().peekable();
    while let Some(c) = chars.next() {
        let ends = c == '\n' || (matches!(c, '.' | '!' | '?') && !chars.peek().is_some_and(|n| n.is_alphanumeric()));
        if !ends {
            cur.push(c);
            continue;
        }
        let asks = c == '?';
        if cur.chars().any(char::is_alphanumeric) {
            out.push((std::mem::take(&mut cur), asks));
        } else {
            // "what ??" or a line that is only "?": it belongs to the sentence before it
            if asks && let Some(last) = out.last_mut() {
                let last: &mut (String, bool) = last;
                last.1 = true;
            }
            cur.clear();
        }
    }
    if cur.chars().any(char::is_alphanumeric) {
        out.push((cur, false));
    }
    out
}

/// Lower-cased words; an apostrophe (typed or not: "don t", "don't", "dont") joins its word.
pub(crate) fn words(s: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in s.to_lowercase().replace(['\'', '’'], "").split(|c: char| !c.is_alphanumeric()) {
        if w.is_empty() {
            continue;
        }
        if w == "t" && out.last().is_some_and(|p| matches!(p.as_str(), "don" | "doesn" | "didn" | "isn" | "wasn" | "can" | "won")) {
            out.last_mut().unwrap().push('t');
        } else {
            out.push(w.to_string());
        }
    }
    out
}

/// The clauses of a sentence: cut at commas, colons, dashes, brackets and at "and / then / but / so".
pub(crate) fn clauses(s: &str) -> Vec<Vec<String>> {
    s.split([',', ';', ':', '(', ')', '—', '–'])
        .flat_map(|p| words(p).split(|w| matches!(w.as_str(), "and" | "or" | "then" | "but" | "so")).map(<[String]>::to_vec).collect::<Vec<_>>())
        .filter(|c| !c.is_empty())
        .collect()
}

fn verb(w: &str) -> bool {
    VERBS.contains(&w)
}

/// Does the clause order something? `asked` = its sentence is a question: only a request for work counts there
/// ("can you ask the lead to …"). `opens` = it is the first clause of its sentence.
fn clause_orders(c: &[String], asked: bool, opens: bool) -> bool {
    let at = |i: usize| c.get(i).map(String::as_str).unwrap_or_default();
    let number = |w: &str| !w.is_empty() && w.bytes().all(|b| b.is_ascii_digit());
    // "… can you fix it", "can your … it" (as typed) — anywhere in the clause; "what can you do" asks
    if (0..c.len()).any(|i| {
        matches!(at(i), "can" | "could" | "will" | "would")
            && matches!(at(i + 1), "you" | "u" | "your")
            && !(i > 0 && matches!(at(i - 1), "what" | "how" | "why" | "when" | "where"))
            && (i + 2..i + 5).any(|k| verb(at(k)) && !matches!(at(k), "go" | "need" | "want" | "use" | "take" | "run" | "do") || at(k) == "check")
    }) {
        return true;
    }
    // "can the lead propose 3", "can he check" — never "can it run in a browser"; "can I have the artifact"
    if matches!(at(0), "can" | "could" | "will" | "would") {
        let person = matches!(at(1), "he" | "she" | "they" | "the" | "someone");
        if (person && (2..6).any(|i| (verb(at(i)) && !matches!(at(i), "go" | "need" | "want" | "use" | "take" | "run" | "do")) || at(i) == "check"))
            || (at(1) == "it" && (2..5).any(|i| matches!(at(i), "propose" | "add" | "make" | "change")))
            || (at(1) == "i" && matches!(at(2), "have" | "get"))
        {
            return true;
        }
    }
    // a numbered answer ("5 ok set research to …", "3 yes") and the fillers ("good go"), unless the clause is nothing else
    let mut i = 0;
    while i < c.len() && (FILLERS.contains(&at(i)) || number(at(i))) {
        if i > 0 && number(at(0)) && matches!(at(i), "yes" | "yep") {
            return true;
        }
        i += 1;
    }
    if number(at(0)) && matches!(c.last().map(String::as_str), Some("yes" | "yep")) && c.len() == 2 {
        return true;
    }
    let (w0, w1, w2) = (at(i), at(i + 1), at(i + 2));
    // "ask the lead on it … can it propose 3?": who he names to do it is an order, question mark or not
    if opens && matches!(w0, "ask" | "tell" | "send") && !matches!(w1, "me" | "") {
        return true;
    }
    // "lead need to …", "the lead can …", "he can fix it"
    if (w0 == "lead" && matches!(w1, "need" | "needs" | "can" | "should" | "must")) || (w0 == "the" && w1 == "lead" && matches!(w2, "can" | "should" | "must" | "need" | "needs")) || (matches!(w0, "he" | "they") && w1 == "can" && verb(w2)) {
        return !asked;
    }
    // "who baked this? (would like a darker one possible?": a wish, whatever stands around it (R1230-3)
    if w0 == "would" && w1 == "like" && !(w2 == "to" && matches!(at(i + 3), "know" | "see" | "understand")) {
        return true;
    }
    if asked {
        return false;
    }
    // "… on omarchy need to check the layout" — not "no need to", "dont need to"
    if (0..c.len()).any(|k| matches!(at(k), "need" | "needs") && at(k + 1) == "to" && !(k > 0 && matches!(at(k - 1), "no" | "not" | "dont" | "doesnt" | "why"))) {
        return true;
    }
    // "need …", "we need …", "i want …", "you should …", "you can ask him", "lets …"
    if matches!(w0, "lets" | "must" | "needs") || (w0 == "let" && w1 == "us") || (w0 == "have" && w1 == "to") {
        return true;
    }
    if matches!(w0, "i" | "we") && (matches!(w1, "want" | "need" | "wnat") || (w1 == "would" && w2 == "like")) {
        return true;
    }
    if w0 == "id" && w1 == "like" {
        return true;
    }
    if w0 == "you" && matches!(w1, "can" | "should" | "need" | "must" | "have") && (i + 2..i + 6).any(|k| verb(at(k)) && at(k) != "have") {
        return true;
    }
    if !verb(w0) {
        return false;
    }
    // "do you …" asks, "make sense" judges, "use to work" is "used to"
    !(w0 == "do" && matches!(w1, "you" | "we" | "i" | "they" | "he" | "she")) && !(matches!(w0, "make" | "makes") && matches!(w1, "sense" | "senss")) && !(w0 == "use" && w1 == "to")
}

/// Does the sentence open as a question ("how to test", "was vanta redone", "should we keep it")?
fn opens_as_question(w: &[String]) -> bool {
    let mut i = 0;
    while i < w.len() && matches!(w[i].as_str(), "ok" | "okay" | "so" | "and" | "but" | "also" | "uh" | "um" | "then" | "hey" | "hello") {
        i += 1;
    }
    let at = |k: usize| w.get(k).map(String::as_str).unwrap_or_default();
    let (a, b) = (at(i), at(i + 1));
    const SUBJECT: &[&str] = &["i", "we", "you", "u", "he", "she", "it", "they", "there", "this", "that", "these", "those", "the", "a", "an", "my", "your", "our", "their"];
    match a {
        "whats" | "hows" | "wheres" => true,
        "what" | "why" | "how" | "when" | "where" | "who" | "which" => matches!(b, "is" | "are" | "was" | "were" | "do" | "does" | "did" | "can" | "could" | "should" | "would" | "will" | "has" | "have" | "to" | "about"),
        "is" | "isnt" | "are" | "arent" | "was" | "wasnt" | "were" | "does" | "doesnt" | "did" | "didnt" | "should" | "shouldnt" | "shpuld" | "would" | "could" => SUBJECT.contains(&b),
        "can" | "has" => matches!(b, "i" | "we" | "you" | "they" | "it" | "he"),
        // "do it", "have it ready" order; "do they …", "have we …" ask
        "do" | "have" => matches!(b, "i" | "we" | "you" | "they" | "he"),
        _ => false,
    }
}

/// R1230-3: where a question starts inside a sentence he ran on ("this bread is lighter, use it from now on but why
/// was the oven off", "the crust came out burnt did it bake too long"): the words before it are a sentence of their own.
fn run_on(w: &[String]) -> Option<usize> {
    (3..w.len()).find(|&i| {
        let at = |k: usize| w.get(k).map(String::as_str).unwrap_or_default();
        match at(i) {
            "why" => true,
            "did" | "does" | "do" | "is" | "are" | "was" | "can" | "could" | "should" | "would" | "have" | "has" => {
                matches!(at(i + 1), "i" | "we" | "you" | "u" | "it" | "he" | "she" | "they") && !matches!(at(i - 1), "what" | "why" | "how" | "when" | "where" | "who" | "which" | "that" | "it" | "this" | "if")
            }
            _ => false,
        }
    })
}

/// R1230-3: does this part of his message, which asks nothing, say something about the work: a fault, a verdict, what must
/// be (`TELLS`)? Not praise, not "look at …", and not what a status question tells beside it ("And the job that was
/// updating the tills. Where is it at?", "I feel like everything was shipped. What was done?"): that orders nothing.
fn says(w: &[String]) -> bool {
    const LOOK: &[&str] = &["look", "check", "see", "explain", "compare", "show", "tell", "status", "maybe", "so"];
    const PRAISE: &[&str] = &["good", "great", "nice", "cool", "thanks", "love", "perfect"];
    const TELLS: &[&str] = &[
        "better", "worse", "wrong", "bad", "ugly", "shit", "broken", "missing", "too", "not", "no", "never", "cannot", "cant", "dont", "doesnt", "didnt", "isnt", "wont", "arent", "wasnt", "nothing", "should",
        "shouldnt", "must", "needs", "need", "replace", "instead", "keep", "keeps", "still", "error", "errors", "fails", "failed", "stuck", "slow", "try", "tried", "lost", "gone",
    ];
    let w: Vec<&str> = w.iter().map(String::as_str).skip_while(|x| matches!(*x, "and" | "but" | "also" | "ok" | "okay" | "well")).collect();
    w.len() >= 4 && !LOOK.contains(&w[0]) && !PRAISE.contains(&w[0]) && w.iter().any(|x| TELLS.contains(x))
}

/// His message without what is not his own words here: the line that says he wrote under the release plan, links, message ids, "📷 image 1" (until 12-27 "[image 1]") and what it quotes.
pub(crate) fn bare(text: &str) -> String {
    let mut quoted = crate::go_guard::own_words(crate::releases::own_words(text));
    while let Some((from, to)) = quoted.find("[image").and_then(|i| quoted[i..].find(']').map(|j| (i, i + j + 1))) {
        quoted.replace_range(from..to, " ");
    }
    // the app's mark for a pasted picture (branch/lib/paste-marker.ts): the sign, "image", the number
    const PICTURE: &str = "📷 image ";
    while let Some(from) = quoted.find(PICTURE) {
        let rest = &quoted[from + PICTURE.len()..];
        let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        quoted.replace_range(from..from + PICTURE.len() + digits, " ");
    }
    quoted
        .lines()
        .map(|l| l.split_whitespace().filter(|w| !w.contains("://") && !w.starts_with("www.") && !w.starts_with("msg_")).collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>()
        .join("\n")
}

/// What one message of his is: an order, a question (or an open idea), or a statement.
pub(crate) fn kind(text: &str) -> Kind {
    let t = bare(text);
    let all = sentences(&t);
    let joined = format!(" {} ", all.iter().map(|(s, _)| words(s).join(" ")).collect::<Vec<_>>().join(" "));
    // "yes" / "approved" answers for him — never "yes, I think …", "yeah, I don't know", "yes … but what is new?"
    let first = words(&t);
    let said_yes = matches!(first.first().map(String::as_str), Some("yes" | "yep" | "approved"))
        && !matches!((first.get(1).map(String::as_str), first.get(2).map(String::as_str)), (Some("i"), Some(x)) if x.starts_with("thin") || matches!(x, "guess" | "dont" | "donno"))
        && !joined.contains(" but what ");
    let orders = all.iter().any(|(s, asks)| {
        // "need to have agents simulate it no?" tags what it says: it is no question to him
        let tagged = *asks && crate::tree::ends_in_tag_question(&format!("{s}?"));
        let asked = (*asks && !tagged) || opens_as_question(&words(s));
        clauses(s).iter().enumerate().any(|(n, c)| clause_orders(c, asked, n == 0))
    });
    if said_yes || orders {
        return Kind::Order;
    }
    // he reports something broken: the report is the go, a "?" or "I don't know why" beside it or not
    const REPORTS: &[&str] = &[" cant ", " cannot ", " can not ", " not work", " doesnt work", " dont work", " didnt work", " didnt start", " dont see ", " is a bug ", " not available ", " not avilable ", " miss ", " missing ", " broken "];
    // R0102-18 (01-01 21:28: he tapped a key and "nothing happens?"): what he did had no effect. "I" stands before it, in a
    // sentence that opens as no question; "why keep a flag that does nothing?" asks about a thing
    let no_effect = |s: &str| {
        let w = words(s);
        let t = format!(" {} ", w.join(" "));
        !opens_as_question(&w) && [" nothing happens ", " it does nothing "].iter().any(|b| t.find(b).is_some_and(|k| t[..=k].contains(" i ")))
    };
    if REPORTS.iter().any(|b| joined.contains(b)) || all.iter().any(|(s, _)| no_effect(s)) {
        return Kind::Statement;
    }
    // "… should open the other screen, no?" reports something broken: the report is the go
    const BROKEN: &[&str] = &[" should ", " shpuld ", " not work", " doesnt ", " dont work", " cant ", " cannot ", " miss", " broken ", " bug ", " slow", " still ", " fail", " wrong "];
    let tagged_report = crate::tree::ends_in_tag_question(t.trim()) && BROKEN.iter().any(|b| joined.contains(b));
    let asks = !tagged_report && all.iter().any(|(s, q)| *q || opens_as_question(&words(s)));
    // "I don't know why" reports a failure, a trailing "if you understand" closes a spoken request
    let doubts = joined.replace(" dont know why ", " ").replace(" donno why ", " ").replace(" dont know if you understand", " ");
    if DOUBTS.iter().any(|d| doubts.contains(&format!(" {d} "))) {
        return Kind::Question;
    }
    // R1230-3: one "?" is not the whole message. A sentence of his that says something about the work (a report, a
    // verdict, a correction) is passed on and worked on, whatever he asks beside it.
    let told = all.iter().any(|(s, q)| {
        let w = words(s);
        match run_on(&w) {
            _ if !*q && !opens_as_question(&w) => says(&w),
            Some(at) if !opens_as_question(&w) => says(&w[..at]),
            _ => false,
        }
    });
    if asks && !told { Kind::Question } else { Kind::Statement }
}

/// The user message the running turn of `s` answers.
fn answering(s: &Session) -> Option<&Value> {
    let parent = s.messages.iter().rev().find(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_null()).and_then(|m| m["info"]["parentID"].as_str())?;
    s.messages.iter().find(|m| m["info"]["id"] == parent)
}

/// A resend after a restart is the message it repeats.
fn original<'a>(s: &'a Session, m: &'a Value) -> &'a Value {
    m["info"]["meta"]["resent_of"].as_str().and_then(|id| s.messages.iter().find(|x| x["info"]["id"] == id)).unwrap_or(m)
}

/// A question turn: what was asked.
pub(crate) struct Asked {
    /// the message being answered, as stored
    pub words: String,
    /// the report lines the same turn carries
    pub reports: String,
}

/// The report lines without the state each one adds (`inbox_line`): a commit named only there is not the report's result.
fn result_lines(lines: &Value) -> String {
    let cut = |l: &str| match l.split_once(" — state: ") {
        Some((head, rest)) => format!("{head}{}", [" — asked, already", " — asks: ", " — withdrew its", " — links: "].iter().filter_map(|m| rest.find(m)).min().map_or("", |i| &rest[i..])),
        None => l.to_string(),
    };
    serde_json::json!(lines.as_array().into_iter().flatten().filter_map(Value::as_str).map(cut).collect::<Vec<_>>()).to_string()
}

fn asked_in(s: &Session) -> Option<Asked> {
    let m = answering(s)?;
    let meta = &m["info"]["meta"];
    let original = original(s, m);
    let relayed = meta["asked"] == true || original["info"]["meta"]["asked"] == true;
    if !relayed && !(crate::asks::is_owner_turn(original) && kind(&crate::message_text(original)) == Kind::Question) {
        return None;
    }
    Some(Asked { words: crate::message_text(original), reports: result_lines(&meta["inbox_lines"]) })
}

/// Is `sid`'s running turn a question turn?
pub(crate) fn asked(sessions: &HashMap<String, Session>, sid: &str) -> Option<Asked> {
    sessions.get(sid).and_then(asked_in)
}

fn said(words: &str) -> String {
    let one = crate::tree::strip_links(words);
    let mut c: String = one.chars().take(90).collect();
    if c.len() < one.len() {
        c.push('…');
    }
    c
}

/// Why `sid` releases and deploys nothing now (`GET /holds`, asked by scripts/hub-units.sh).
pub(crate) fn held(sessions: &HashMap<String, Session>, sid: &str) -> Option<String> {
    asked(sessions, sid).map(|a| format!("HELD: this turn answers a question of the user (\"{}\") — a release or a deploy needs their order (build, do it, ship, go)", said(&a.words)))
}

/// The refusal of a building session on a question turn.
pub(crate) fn no_build(words: &str) -> String {
    format!(
        "not started: the user asked or wondered (\"{}\") and ordered nothing, so this turn gets an answer, not a build. Reading stays open: answer them, or start a `review` (the pitch, the wireframes, the spec). A build starts on their order (build, do it, ship, go).",
        said(words)
    )
}

fn no_send(words: &str) -> String {
    format!(
        "not sent: the user asked or wondered (\"{}\") and ordered nothing. A building session gets only a question from this turn: their words in quotes and your question, every sentence ending in \"?\". To see where it stands, session_read it. A build starts on their order (build, do it, ship, go).",
        said(words)
    )
}

/// Is `message` only a question: their words as they wrote them (`words`, the message being answered), and every
/// sentence of the sender's own ending in "?"? A lead-in to the quote ("The user asks: …") is no sentence.
pub(crate) fn only_questions(message: &str, words: &str) -> bool {
    const Q: char = '\u{1}';
    let his = words.trim();
    let norm = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    // as stored, and as a sender quotes it: without the link the app put in front of it
    let mut t = message.to_string();
    for form in [his.to_string(), crate::tree::strip_links(his)] {
        if form.len() >= 4 {
            t = t.replace(&form, "\u{1}");
        }
    }
    // a part of his message, quoted
    for span in crate::go_guard::quoted_spans(&t) {
        if span.split_whitespace().count() >= 2 && norm(his).contains(&norm(&span)) {
            for (a, b) in [('"', '"'), ('“', '”'), ('«', '»')] {
                t = t.replace(&format!("{a}{span}{b}"), "\u{1}");
            }
        }
    }
    let t = t.lines().map(|l| l.split_whitespace().filter(|w| !w.contains("://") && !w.starts_with("www.") && !w.starts_with("msg_")).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>().join("\n");
    let marks: &[char] = &['"', '“', '”', '«', '»', ' ', '—', '–', '-', Q];
    // his words hold their own "." and "?": they are one mark now, so the split sees only the sender's
    sentences(&t).iter().all(|(s, asks)| {
        if *asks || asks_back(s) {
            return true;
        }
        match (s.find(Q), s.rfind(Q)) {
            (Some(first), Some(last)) => {
                let lead = s[..first].trim_end_matches(marks);
                let rest = &s[last + Q.len_utf8()..];
                (lead.is_empty() || lead.ends_with(':')) && !rest.chars().any(char::is_alphanumeric)
            }
            _ => false,
        }
    })
}

/// R0101-26 (12-29 #10411: his question, passed on whole with "Report back to the owner through me.", was refused as an
/// order): a sentence that only says where the answer goes ("Report back.", "Please tell me the answer in one line.").
/// "Report the result when the job ends" names work, and is none.
fn asks_back(s: &str) -> bool {
    const PLAIN: &[&str] = &[
        "please", "pls", "then", "and", "just", "report", "reply", "answer", "answers", "tell", "let", "know", "back", "to", "me", "him", "them", "the", "owner", "user", "through", "via", "with", "your", "an", "a", "it",
        "here", "in", "one", "two", "few", "short", "plain", "line", "lines", "sentence", "sentences", "words",
    ];
    let w = words(s);
    let first = w.iter().map(String::as_str).find(|x| !matches!(*x, "please" | "pls" | "then" | "and" | "just"));
    matches!(first, Some("report" | "reply" | "answer" | "tell" | "let")) && w.iter().all(|x| PLAIN.contains(&x.as_str()))
}

/// The role a hand-off would run: `session_start`'s `agent`, or the role of the session a `session_send` names.
pub(crate) fn role_of(st: &AppState, name: &str, input: &Value) -> Option<String> {
    if name == "session_start" {
        let asked = input["agent"].as_str().or(input["profile"].as_str()).map(str::trim).filter(|a| !a.is_empty())?;
        return Some(crate::profiles::Profiles::resolve(asked).to_string());
    }
    let key = input["id"].as_str().unwrap_or_default();
    let info = {
        let sessions = st.sessions.lock().unwrap();
        crate::tree::resolve(&sessions, key).and_then(|sid| sessions.get(&sid)).map(|s| s.info.clone())
    };
    // a terminal, or a session this record does not name: it can build
    Some(info.map_or_else(|| "?".to_string(), |i| crate::profile_name_of(st, &i)))
}

/// A commit named in `text` (7 hex with a digit and a letter, the start of a longer one too) that `reports` names.
fn reported_commit(text: &str, reports: &str) -> bool {
    crate::tree::brief_anchors(text).iter().any(|a| a.len() == 7 && a.bytes().all(|b| b.is_ascii_hexdigit()) && reports.contains(a.as_str()))
}

/// The check on a tree tool call of `caller`: the refusal, or `None`.
pub(crate) fn refusal(st: &AppState, caller: &str, name: &str, input: &Value) -> Option<String> {
    let missing = st.sessions.lock().unwrap().get(caller).and_then(|s| {
        let m = answering(s)?;
        crate::first_pass::refusal(name, Some(original(s, m)))
    });
    if missing.is_some() || !matches!(name, "session_start" | "session_send") {
        return missing;
    }
    let role = role_of(st, name, input)?;
    if READERS.contains(&role.as_str()) {
        return None;
    }
    let text = input[if name == "session_start" { "brief" } else { "message" }].as_str().unwrap_or_default();
    let title = input["title"].as_str().unwrap_or_default();
    let (turn, ordered) = {
        let sessions = st.sessions.lock().unwrap();
        let s = sessions.get(caller)?;
        let ordered = answering(s).is_some_and(|m| crate::asks::is_owner_turn(m) && kind(&crate::message_text(m)) == Kind::Order);
        (asked_in(s), ordered)
    };
    // an idea is not an order, whatever the turn
    let ideas = if ordered { Vec::new() } else { crate::ledger::ideas_named(st, caller, &format!("{title}\n{text}")) };
    if !ideas.is_empty() {
        let quoted = {
            let sessions = st.sessions.lock().unwrap();
            let since = crate::now_ms().saturating_sub(crate::tree::OWNER_QUOTE_MS);
            sessions.get(caller).is_some_and(|s| crate::go_guard::quotes_owner_go(&s.messages, text, since))
        };
        if !quoted {
            // R1229-10: what matched, so a text about something else can be put right in one go
            let by_words = ideas.iter().any(|(_, w)| w.is_some());
            let named: Vec<String> = ideas.iter().map(|(id, w)| w.as_ref().map_or_else(|| format!("{id} (named by its id)"), |w| format!("{id} (its words in your text: \"{w}\")"))).collect();
            return Some(format!(
                "not {}: {} {} an idea (a New route item) the user has not ordered — no building brief carries it. Start a `review` with the id for the pitch; build when they say build / do it / go, or quote the words in which they did.{}",
                if name == "session_start" { "started" } else { "sent" },
                named.join(", "),
                if named.len() > 1 { "are each" } else { "is" },
                if by_words { " If your text is about something else, take those words out and send it again." } else { " If your text is about something else, take the id out and send it again." }
            ));
        }
    }
    let turn = turn?;
    // not from their message: a Broken item (their report was the go), an idea they said yes to, a release of what a
    // report of this turn names
    if crate::ledger::names_ordered(st, caller, &format!("{title}\n{text}")) || (role == "integrator" && reported_commit(text, &turn.reports)) {
        return None;
    }
    if name == "session_start" {
        return Some(no_build(&turn.words));
    }
    (!only_questions(text, &turn.words)).then(|| no_send(&turn.words))
}

/// A message `caller` sent on from a question turn is one too: the receiver answers it and builds nothing.
pub(crate) fn mark_sent(st: &AppState, caller: &str, target: &str, turn_id: &Value) {
    let mut sessions = st.sessions.lock().unwrap();
    if asked(&sessions, caller).is_none() {
        return;
    }
    if let Some(m) = sessions.get_mut(target).and_then(|s| s.messages.iter_mut().rev().find(|m| &m["info"]["id"] == turn_id)) {
        // not part of what the model reads (cache law holds)
        m["info"]["meta"]["asked"] = Value::Bool(true);
    }
}
