//! Does the owner's message ask to close THIS session (R1228-1)? 12-27 10:58 (#9943) MAIN closed "Release integrator
//! 12-24" to free a slot, with a train in its tests, in the turn that answered his comments on a plan page: any message
//! of his opened the way to a lead. In MAIN's record 26 messages of his closed a lead or a pinned session, and most of
//! them spoke of something else. A lead, a pinned session or one that holds a question for him closes when:
//! - his message says close / drop / cancel / stop … and names it (its title's own words, or its id), or says "all";
//! - it says so of "it" / "that lead", and his message, or else MAIN's last reply before it, names that one session;
//! - it is a yes to MAIN's own "Close <title>?", or to its "Close all four?" under the four titles;
//! - it is "close them" under a reply that was just refused those closes.
//!
//! The last two, and "it" for a session that only MAIN named, take a message from a closed list (`listed`): what such a
//! message may contain, whole, and nothing else. Anything beside it ("yes, the oldest", "yes, tell me more") closes
//! nothing, and MAIN asks once more: a question too many costs less than a closed session.
//!
//! "Keep it" and "don't close it" win over an earlier ask, and a question ("why did you close …"), a condition ("once it
//! is done, close …") or a past tense orders nothing. When in doubt it is no ask: the refusal has MAIN ask him in one line.

use crate::ask_turn::{bare, clauses, sentences, words, FILLERS};
use crate::tree::{is_archived, owner_wrote_it, title_of};
use crate::{message_text, one_edit, Session};
use serde_json::Value;
use std::collections::HashMap;

const CLOSE: &[&str] = &["close", "drop", "cancel", "stop", "kill", "delete", "archive", "remove", "end", "terminate", "abandon", "scrap", "ditch", "shut", "rid"];
const CLOSED: &[&str] = &["closed", "dropped", "cancelled", "canceled", "stopped", "killed", "deleted", "archived", "removed", "ended", "terminated", "abandoned", "scrapped", "shut", "gone"];
/// One letter away from a word above, and a word of its own.
const NO_TYPO: &[&str] = &["lose", "loose", "chose", "clone", "closer", "closes", "cancels", "deletes", "deleted", "archives", "archived", "removes", "removed", "remote", "closed"];
const NOT: &[&str] = &["not", "dont", "never", "without", "cant", "cannot", "wont", "shouldnt", "nothing"];
/// The sentence orders nothing now ("I should be able to remove them").
const IF: &[&str] = &["if", "able", "when", "once", "unless", "until", "till", "after", "before", "whether", "while", "maybe"];
const WH: &[&str] = &["why", "what", "how", "who", "which", "where"];
/// What a close may be about instead of the session it names ("cancel the voice lead's deploy").
const OTHER: &[&str] = &[
    "question", "questions", "page", "artifact", "artifacts", "file", "files", "message", "messages", "branch", "deploy", "deployment", "release", "tab", "panel", "window", "button", "door", "link", "links", "comment",
    "comments", "item", "items", "issue", "ticket", "timer", "test", "tests", "build", "job", "talking", "telling", "asking", "sending", "report", "reports", "reporting", "updates", "news",
];
/// Words that name no session.
const STOP: &[&str] = &[
    "the", "a", "an", "it", "its", "this", "that", "these", "those", "them", "they", "both", "all", "every", "everything", "one", "ones", "of", "on", "in", "for", "to", "at", "with", "and", "or", "is", "are", "be", "as", "well", "too",
    "you", "u", "your", "i", "id", "we", "us", "me", "my", "our", "he", "she", "can", "could", "will", "shall", "would", "should", "must", "may", "want", "need", "needs", "needed", "like", "have", "has", "let", "lets", "down", "get", "do", "go",
    "longer", "anymore", "any", "more", "right", "away", "today", "tonight", "immediately", "completely", "entirely", "ses", "lead", "leads", "session", "sessions", "agent", "agents", "lots", "lot", "ot", "old", "other", "there", "here",
    "by", "way", "from", "tree", "list", "mind", "never", "not", "dont", "thing", "things", "whole", "work", "done", "finished", "stay", "open", "running", "alive", "keep", "leave", "going", "still", "really", "actually", "thanks", "thank",
];

/// In MAIN's question: some are left out, and here the ones to close end;
const BUT: &[&str] = &["but", "except", "excluding", "besides", "apart", "minus", "keep", "keeps", "keeping", "leave", "leaves", "leaving", "stay", "stays", "staying"];
/// or they are not simply the ones it listed.
const OTHERS: &[&str] = &["other", "others", "rest", "remaining", "else", "only"];
const COUNTS: &[&str] = &["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/// The close only his word gives (`tree::close_refusal` says it, `refused_before` reads it back).
pub(crate) const OWNER_ONLY: &str = "It closes only when the user's message in this turn asks for that close";

/// The closed list. A yes;
pub(crate) const YES: &[&str] = &["yes", "yeah", "yep", "yup", "ok", "okay", "sure", "of course", "approved", "please", "go", "go ahead", "go for it", "do it", "do that", "go do it", "just do it", "yes thanks", "yes thank you", "yep thanks"];
/// what may stand around it ("N": how many they are);
const AROUND: &[&str] = &[
    "and", "then", "now", "no rush", "no hurry", "keep it short", "keep it brief", "tell me when it is done", "tell me when its done", "let me know when it is done", "let me know when its done",
    "i ask you to do it", "i asked you to do it", "so it should be possible", "so it should work",
];
/// "close" in front of one session, or of several;
const ASK: &[&str] = &["", "please ", "just ", "we should ", "you should ", "you can ", "can you ", "lets ", "i think we should ", "i want you to "];
const ONE: &[&str] = &["", " it", " that", " this", " that one", " that lead", " this lead", " that session", " this session"];
const MANY: &[&str] = &["", " them", " all", " them all", " all of them", " all N", " the N", " these N", " those N", " all N of them", " all the leads", " all leads", " all sessions", " all N leads", " all N sessions"];
/// and how to answer: "be" and only these words, one of the first five among them.
const BRIEF: &[&str] = &[
    "short", "shorter", "brief", "briefer", "concise", "a", "bit", "little", "more", "answer", "answers", "in", "your", "because", "were", "we", "are", "im", "i", "am", "speaking", "talking", "listening", "to", "each", "other", "and", "testing", "the", "hands",
    "free", "voice", "mode",
];

fn is(w: &str, list: &[&str]) -> bool {
    list.contains(&w)
}

/// "close", or "clsoe" as he types it.
fn close_verb(w: &str) -> bool {
    is(w, CLOSE) || (w.len() >= 5 && !is(w, NO_TYPO) && ["close", "cancel", "delete", "archive", "remove"].iter().any(|v| one_edit(w, v)))
}

/// A session as his words may name it.
struct Named<'a> {
    id: &'a str,
    title: String,
    /// every word of the title
    all: Vec<String>,
    /// the ones that tell it from other sessions
    own: Vec<String>,
    /// the titles of the sessions under it, which close with it
    subs: Vec<String>,
}

impl<'a> Named<'a> {
    fn new(id: &'a str, title: &str) -> Self {
        let all = words(title);
        let mixed = |w: &str| w.chars().any(|c| c.is_ascii_digit()) && w.chars().any(char::is_alphabetic);
        let own = all.iter().filter(|w| !is(w, crate::claims::GENERIC_TITLE_WORDS) && !is(w, STOP)).filter(|w| mixed(w) || (w.chars().count() >= 3 && !w.chars().all(|c| c.is_ascii_digit()))).cloned().collect();
        Named { id, title: title.to_lowercase(), all, own, subs: Vec::new() }
    }
    fn hit(list: &[String], w: &str) -> bool {
        list.iter().any(|t| t == w || (t.len() >= 5 && w.len() >= 5 && one_edit(t, w)))
    }
    /// `w` is a piece of its id ("17cc3e5e").
    fn by_id(&self, w: &str) -> bool {
        w.len() >= 8 && w.bytes().all(|b| b.is_ascii_hexdigit()) && self.id.contains(w)
    }
    fn hits(&self, c: &[String]) -> Vec<String> {
        c.iter().filter(|w| (!is(w, STOP) || matches!(w.as_str(), "lead" | "session")) && (Self::hit(&self.all, w) || self.by_id(w))).cloned().collect()
    }
    /// A longer text is about it: its id, its whole title, or two of its own words in one sentence (one when it has one).
    fn in_text(&self, text: &str) -> bool {
        // a title of role words and numbers only ("Release integrator 12-24") is named by all its words
        let tells: Vec<&String> = if self.own.is_empty() { self.all.iter().filter(|w| w.chars().any(char::is_alphabetic)).collect() } else { self.own.iter().collect() };
        // ("r2" is part of a name, and he leaves it out)
        let need = if self.own.is_empty() { tells.len() } else { tells.iter().filter(|w| w.chars().count() >= 3).count().clamp(1, 2) };
        text.contains(self.id)
            || sentences(text).iter().any(|(s, _)| {
                let w = words(s);
                let n = tells.iter().filter(|t| Self::hit(&w, t)).count();
                (self.title.chars().count() >= 5 && s.to_lowercase().contains(&self.title)) || (n > 0 && n >= need)
            })
    }
}

fn number(w: &str) -> Option<usize> {
    COUNTS.iter().position(|x| *x == w).map(|i| i + 2).or_else(|| w.parse().ok().filter(|n| (2..=20).contains(n)))
}

/// What a message from the closed list says.
struct Listed {
    /// a yes or a close stands in it
    yes: bool,
    /// "close …" stands in it, not only a yes
    close: bool,
    /// how many they are stands in it
    count: bool,
}

/// Is the whole message on the closed list, said of `n` sessions (0: of all there are)? `refused`: MAIN just could not
/// close them, so a "no" that opens it speaks of that, and he may put the question to himself first. With a link it is
/// about that page; only a link to a message of MAIN's says which question he answers.
fn listed(text: &str, n: usize, refused: bool) -> Option<Listed> {
    if text.contains(['"', '“', '”', '«', '»', '`', '>', '👎']) || text.split_whitespace().any(|w| w.contains("://") && !w.contains("msg_")) {
        return None;
    }
    let own = text.lines().map(|l| l.split_whitespace().filter(|w| !w.contains("://") && !w.starts_with("msg_")).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>().join("\n");
    let (mut yes, mut close, mut count) = (false, false, false);
    let both = [" both", " both of them", " them both"];
    let which: Vec<&str> = match n {
        0 => vec![" everything", " all leads", " all the leads", " all sessions", " all the sessions"],
        1 => ONE.to_vec(),
        2 => MANY.iter().chain(&both).copied().collect(),
        _ => MANY.to_vec(),
    };
    // (a yes, a close, the words)
    let mut forms: Vec<(bool, bool, String)> = AROUND.iter().map(|f| (false, false, f.to_string())).chain(YES.iter().map(|f| (true, false, f.to_string()))).collect();
    for w in &which {
        forms.extend(ASK.iter().map(|a| (false, true, format!("{a}close{w}"))));
        if n > 1 && (w.contains("all") || w.contains('N') || w.contains("both")) {
            forms.push((true, false, w.trim().to_string()));
        }
    }
    forms.push((false, n == 1, "it should be closed".into()));
    forms.push((false, n > 1, "they should be closed".into()));
    if n == 0 {
        forms.push((false, true, "stop everything".into()));
    }
    for (i, (s, asks)) in sentences(&own).iter().enumerate() {
        // "archive" and "clsoe" are "close"; "all closed" reports, and only "they should be closed" asks
        let word = |w: &String| match w.as_str() {
            "archive" => "close".to_string(),
            "archived" => "closed".to_string(),
            w if w.len() >= 5 && !is(w, NO_TYPO) && one_edit(w, "close") => "close".to_string(),
            w if n > 1 && is(w, COUNTS) && number(w) == Some(n) => "N".to_string(),
            w => w.to_string(),
        };
        // ("close the 4" may be line 4 of a list)
        let line = words(s).iter().map(word).collect::<Vec<_>>().join(" ").replace(&format!("all {n}"), "all N");
        if *asks {
            if refused && matches!(line.as_str(), "should we do it" | "should we do that" | "should we do them" | "should we close them") {
                continue;
            }
            return None;
        }
        let mut rest = line.as_str();
        if refused && i == 0 {
            rest = rest.strip_prefix("no").filter(|r| r.is_empty() || r.starts_with(' ')).unwrap_or(rest).trim_start();
        }
        while !rest.is_empty() {
            if let Some(how) = rest.strip_prefix("just be ").or(rest.strip_prefix("be ")) {
                let how: Vec<&str> = how.split(' ').collect();
                let other = how.iter().enumerate().all(|(k, w)| *w != "other" || (k > 0 && how[k - 1] == "each"));
                if other && how.iter().all(|w| is(w, BRIEF)) && how.iter().any(|w| is(w, &BRIEF[..5])) {
                    break;
                }
                return None;
            }
            let (y, c, form) = forms.iter().filter(|(_, _, f)| rest.strip_prefix(f.as_str()).is_some_and(|r| r.is_empty() || r.starts_with(' '))).max_by_key(|(_, _, f)| f.len())?;
            (yes, close, count) = (yes || *y, close || *c, count || form.contains('N') || form.contains("both"));
            rest = rest[form.len()..].trim_start();
        }
    }
    Some(Listed { yes: yes || close, close, count })
}

/// The sessions a question of MAIN's for several is about: the titles the reply has in quotes or bold, when they stand
/// side by side in one list and no other title is marked like that in it ("\"A\" and the other one are done, \"B\" still
/// runs" is no list). How many, if `target` is one of them.
fn side_by_side(reply: &str, target: &Named, others: &[Named]) -> Option<usize> {
    let low = reply.to_lowercase();
    let mut spots: Vec<(usize, usize, &str)> = Vec::new();
    for t in others.iter().map(|o| o.title.as_str()).chain(target.subs.iter().map(String::as_str)).chain([target.title.as_str()]).filter(|t| !t.trim().is_empty()) {
        for (a, b) in [("\"", "\""), ("“", "”"), ("**", "**"), ("`", "`")] {
            let marked = format!("{a}{t}{b}");
            spots.extend(low.match_indices(&marked).map(|(i, _)| (i, i + marked.len(), t)));
        }
    }
    spots.sort_unstable();
    let distinct = |l: &[(usize, usize, &str)]| l.iter().map(|s| s.2).collect::<std::collections::BTreeSet<_>>().len();
    let next_to = |a: &(usize, usize, &str), b: &(usize, usize, &str)| b.0 >= a.1 && low[a.1..b.0].split_whitespace().all(|w| w == "and" || w.chars().all(|c| matches!(c, ',' | '&' | '-' | '•' | '*' | '"')));
    let n = distinct(&spots);
    (spots.iter().any(|s| s.2 == target.title) && spots.chunk_by(next_to).any(|l| distinct(l) == n)).then_some(n)
}

/// The same for a question that leaves some out or speaks of "the other two": only the titles in the question itself
/// count, right behind its "close" and before its "but" ("Close only \"A\" and \"B\", but keep \"C\"?").
fn in_question(q: &str, target: &Named, others: &[Named]) -> Option<usize> {
    let low = q.to_lowercase();
    let at = |hit: &dyn Fn(&str) -> bool| low.split(|c: char| !c.is_alphanumeric()).find(|w| hit(w)).map(|w| w.as_ptr() as usize - low.as_ptr() as usize);
    let part = low.get(at(&close_verb)?..at(&|w| is(w, BUT)).unwrap_or(low.len()))?;
    let marks = ['"', '“', '”', '*', '`'];
    let (before, after) = (words(&part[..part.find(marks)?]), words(&part[part.rfind(marks)?..]));
    let plain = before.iter().skip(1).all(|w| is(w, OTHERS) || is(w, &["the", "all", "both", "these", "those", "just", "lead", "leads", "session", "sessions"]) || number(w).is_some());
    let n = side_by_side(part, target, others)?;
    (plain && after.iter().all(|w| is(w, &["and", "only"])) && before.iter().filter_map(|w| number(w)).all(|k| k == n)).then_some(n)
}

/// What MAIN's reply asks him to close.
enum Asked {
    /// no question of its speaks of closing
    Nothing,
    /// `target`, as one of so many; `true` = it asks nothing else
    These(usize, bool),
    /// something else, or it is not clear which
    Unclear,
}

fn asked_him(reply: &str, target: &Named, others: &[Named]) -> Asked {
    let all: Vec<(Vec<String>, String)> = sentences(reply).into_iter().filter(|(_, asks)| *asks).map(|(s, _)| (words(&s), s)).collect();
    let mut closing = all.iter().filter(|(w, _)| w.iter().any(|w| close_verb(w)));
    let Some((q, raw)) = closing.next() else { return Asked::Nothing };
    // "close it or keep it?", "which one …?", "close it once the card is flashed?": a yes says too little
    if closing.next().is_some() || q.iter().any(|w| w == "or" || is(w, WH) || is(w, IF) || is(w, NOT)) {
        return Asked::Unclear;
    }
    let sole = all.len() == 1;
    if q.iter().any(|w| is(w, BUT) || is(w, OTHERS)) {
        return in_question(raw, target, others).map_or(Asked::Unclear, |n| Asked::These(n, sole));
    }
    // ("Waiting on you, World tree: close Hub settings?" is about the second)
    let n = clauses(&raw.replace(['→', '|'], ",").replace(" - ", ", ")).iter().filter(|c| c.iter().any(|w| close_verb(w))).find_map(|c| {
        let counts: Vec<usize> = c.iter().filter_map(|w| number(w)).chain(c.iter().any(|w| w == "both").then_some(2)).collect();
        let bare: Vec<String> = c.iter().filter(|w| number(w).is_none()).cloned().collect();
        match (about(&bare, target, others), counts.as_slice()) {
            (About::All, []) => side_by_side(reply, target, others),
            (About::All | About::Pronoun(_), [k]) => side_by_side(reply, target, others).filter(|n| n == k),
            (About::Pronoun(_), []) => (target.in_text(reply) && !others.iter().any(|o| o.in_text(reply))).then_some(1),
            _ => matches!(about(c, target, others), About::Target).then_some(1),
        }
    });
    n.map_or(Asked::Unclear, |n| Asked::These(n, sole))
}

/// Does a message from the closed list close `target`, by what MAIN's replies say?
fn answers(text: &str, replies: &[String], refused: &[String], target: &Named, others: &[Named]) -> bool {
    let newest = replies.first().map_or(Asked::Nothing, |r| asked_him(r, target, others));
    // R1231-11: "we should close them" under a reply that could not
    let tried = replies.first().is_some_and(|r| words(r).iter().any(|w| ["clos", "archiv", "refus"].iter().any(|v| w.starts_with(v))));
    if matches!(newest, Asked::Nothing) && !refused.is_empty() {
        return tried && refused.iter().any(|r| r == target.id) && listed(text, refused.len(), true).is_some_and(|l| l.close);
    }
    let (at, asked) = match replies.iter().position(|r| r.contains('?')) {
        Some(0) => (0, newest),
        Some(i) => (i, asked_him(&replies[i], target, others)),
        None => (0, Asked::Nothing),
    };
    match asked {
        // two questions: a yes that says neither answers neither. Several sessions: only right under the question
        Asked::These(n, sole) => (n == 1 || at == 0) && listed(text, n, false).is_some_and(|l| l.close || (sole && l.yes)),
        Asked::Unclear => false,
        // no question: "close it" is the one session that the newest reply with a name in it names, "close both" the two
        Asked::Nothing => replies.iter().find_map(|r| {
            let mine = target.in_text(r);
            let n = others.iter().filter(|o| o.in_text(r)).count() + mine as usize;
            (n > 0).then(|| mine && listed(text, n, false).is_some_and(|l| l.close && (n == 1 || l.count)))
        }) == Some(true),
    }
}

/// Who a clause that closes (or keeps) is about.
enum About {
    /// it names the session
    Target,
    /// "all leads", "everything"
    All,
    /// "it", "that lead": `true` when it speaks of several ("them")
    Pronoun(bool),
    Else,
}

fn about(c: &[String], target: &Named, others: &[Named]) -> About {
    let rest: Vec<&String> = c.iter().filter(|w| !is(w, STOP) && !is(w, FILLERS) && !close_verb(w) && !is(w, CLOSED)).collect();
    if rest.is_empty() {
        if c.iter().any(|w| matches!(w.as_str(), "all" | "every" | "everything")) {
            return About::All;
        }
        return About::Pronoun(c.iter().any(|w| matches!(w.as_str(), "them" | "both" | "these" | "those" | "leads" | "sessions")));
    }
    let named = rest.iter().any(|w| Named::hit(&target.own, w) || target.by_id(w)) || rest.iter().all(|w| Named::hit(&target.all, w));
    if !named || rest.iter().any(|w| is(w, OTHER) && !(Named::hit(&target.all, w) && rest.len() > 1)) {
        return About::Else;
    }
    // "close all four except the iot lead" is about any but that one
    if c.iter().position(|w| matches!(w.as_str(), "except" | "without" | "besides")).is_some_and(|k| c[k..].iter().any(|w| Named::hit(&target.own, w))) {
        return About::Else;
    }
    // "close the vanta clips lead" is not about "Vanta 3D build"
    let mine = target.hits(c);
    let better = |o: &Named| {
        let theirs = o.hits(c);
        theirs.len() > mine.len() && mine.iter().all(|w| theirs.contains(w))
    };
    if others.iter().any(better) { About::Else } else { About::Target }
}

/// What a clause does: `Some(true)` asks for a close, `Some(false)` for none. `asks` = its sentence is a question.
fn decides(c: &[String], asks: bool, question: bool) -> Option<bool> {
    let at = |i: usize| c.get(i).map(String::as_str).unwrap_or_default();
    let has = |list: &[&str]| c.iter().any(|w| is(w, list));
    let first = c.iter().position(|w| !is(w, FILLERS))?;
    if !asks && ((matches!(at(first), "keep" | "leave") && !matches!(at(first + 1), "me" | "us")) || c.windows(2).any(|p| p[0] == "to" && p[1] == "keep")) {
        return Some(false);
    }
    // a session that only holds a question: "never mind" drops the question, and the session with it
    if question && !asks && c.windows(2).any(|p| (p[0] == "never" && p[1] == "mind") || p[0] == "forget" || p[1] == "nevermind") {
        return Some(true);
    }
    let wh = has(WH);
    for k in 0..c.len() {
        if !close_verb(at(k)) {
            continue;
        }
        if c[..k].iter().any(|w| is(w, NOT)) || (k > 1 && at(k - 1) == "to" && matches!(at(k - 2), "need" | "reason") && c[..k].contains(&"no".to_string())) {
            return Some(false);
        }
        // "close to the goal" is near
        if wh || (at(k) == "close" && at(k + 1) == "to") {
            continue;
        }
        if k == first {
            if !asks {
                return Some(true);
            }
            continue;
        }
        let j = (0..k).rev().find(|&j| !matches!(at(j), "just" | "also" | "please" | "now" | "go" | "then" | "get")).unwrap_or(0);
        let (p, pp) = (at(j), if j > 0 { at(j - 1) } else { "" });
        let you = matches!(p, "you" | "u" | "your");
        if you && matches!(pp, "can" | "could" | "will" | "would") {
            return Some(true);
        }
        if !asks && (matches!(p, "can" | "should" | "must" | "may" | "could" | "lets" | "us") || (p == "to" && c[..j].iter().any(|w| matches!(w.as_str(), "want" | "need" | "needs" | "like" | "have" | "ok" | "okay" | "fine" | "free" | "time")))) {
            return Some(true);
        }
    }
    let no = c.iter().any(|w| is(w, NOT)) || c.windows(2).any(|p| p[0] == "no" && p[1] == "longer");
    if asks || wh {
        return None;
    }
    let modal = |upto: usize| c[..upto].iter().any(|w| matches!(w.as_str(), "can" | "should" | "must" | "may" | "needs" | "need" | "want"));
    if let Some(k) = c.iter().position(|w| is(w, CLOSED)) {
        // "should be closed", "I want it gone"
        return modal(k).then_some(!no);
    }
    // "the iot lead can go", "it has to go"
    if c.len() > 1 && at(c.len() - 1) == "go" && !no && (modal(c.len() - 1) || c.contains(&"has".to_string())) && at(first) != "go" {
        return Some(true);
    }
    // "I don't want the vanta clips", "we no longer need it", "it is not needed anymore" — not "I don't want it to stop"
    let k = c.iter().position(|w| matches!(w.as_str(), "want" | "need" | "needed"))?;
    let refused = c[..k].iter().rev().find(|w| !matches!(w.as_str(), "really" | "even" | "ever")).is_some_and(|w| matches!(w.as_str(), "dont" | "not" | "longer" | "never" | "isnt" | "arent"));
    (refused && !c[k..].iter().any(|w| matches!(w.as_str(), "to" | "you"))).then_some(true)
}

/// What one message of his says of closing `target`. `replies`: MAIN's replies he may be answering, newest first;
/// `refused`: the closes the newest one was refused for want of his word.
fn says(text: &str, replies: &[String], refused: &[String], target: &Named, others: &[Named], question: bool) -> Option<bool> {
    if answers(text, replies, refused, target, others) {
        return Some(true);
    }
    let mut said = None;
    let parts = sentences(&bare(text));
    // comments on a page speak of the page: only a name of his closes a session there
    let page = text.trim_start().starts_with("Comments on /api/");
    // what "it" is: the nearest sentence of his up to there that names a session, then his whole message (a quote, a link
    // to a session; the words in a page's address name none)
    let whole = text.lines().map(|l| l.split_whitespace().filter(|w| !w.contains("://") || w.contains("/session/") || w.contains("ses_")).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>().join("\n");
    let it = |n: usize| {
        parts[..=n].iter().rev().map(|(s, _)| s.as_str()).chain([whole.as_str()]).find_map(|t| {
            let (mine, more) = (target.in_text(t), others.iter().any(|o| o.in_text(t)));
            (mine || more).then_some(mine && !more)
        }) == Some(true)
    };
    for (n, (s, q)) in parts.iter().enumerate() {
        let asks = *q && !crate::tree::ends_in_tag_question(&format!("{s}?"));
        let conditional = words(s).iter().any(|w| is(w, IF));
        // "close the iot lead, the voice lab and vanta": the names after it are closed too (not "close them, all but the
        // iot lead", nor "close the iot lead, not the voice lab")
        let mut carried = None;
        for c in clauses(s) {
            let who = about(&c, target, others);
            let names_only = !c.iter().any(|w| close_verb(w) || is(w, NOT)) && matches!(who, About::Target) && c.iter().all(|w| is(w, STOP) || Named::hit(&target.all, w));
            let Some(d) = decides(&c, asks, question).or(carried.filter(|_| names_only)) else { continue };
            carried = matches!(who, About::Target | About::Else).then_some(d).filter(|_| !c.iter().any(|w| number(w).is_some()));
            if d && conditional {
                continue;
            }
            let hit = match who {
                About::Target => true,
                // every session there is: that alone, and not as an answer to a question about some
                About::All => !d || (!page && refused.is_empty() && !replies.iter().any(|r| !matches!(asked_him(r, target, others), Asked::Nothing)) && listed(text, 0, false).is_some_and(|l| l.close)),
                About::Pronoun(many) => !many && !page && it(n),
                About::Else => false,
            };
            if hit {
                said = Some(d);
            }
        }
    }
    said
}

/// `s` is under `top` (it closes with it, so its name is no other session's).
fn under(sessions: &HashMap<String, Session>, s: &Session, top: &str) -> bool {
    let mut up = s.info["parentID"].as_str();
    for _ in 0..64 {
        match up {
            Some(p) if p == top => return true,
            Some(p) => up = sessions.get(p).and_then(|s| s.info["parentID"].as_str()),
            None => return false,
        }
    }
    false
}

/// Does the turn `caller` is answering carry the owner's ask to close `target`? His messages that got no answer before it
/// count too (a second one cuts the turn of the first), the newest first: the last word on this session decides.
/// `question`: only a question for him protects it.
pub(crate) fn asked(sessions: &HashMap<String, Session>, caller: &str, target: &str, question: bool) -> bool {
    let (Some(s), Some(t)) = (sessions.get(caller), sessions.get(target)) else { return false };
    let Some(turn) = s.messages.iter().rev().find(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_null()).and_then(|m| m["info"]["parentID"].as_str()) else { return false };
    let Some(n) = s.messages.iter().position(|m| m["info"]["id"] == turn) else { return false };
    let mut target_name = Named::new(target, &title_of(t));
    // one closed since MAIN's reply still counts: the second of "all four" is read like the first
    let since = s.messages[..n].iter().rev().find(|m| is_reply(m) && m["info"]["error"].is_null()).and_then(|m| m["info"]["time"]["completed"].as_u64()).unwrap_or(u64::MAX);
    let open = |o: &Session| !is_archived(o) || o.info["time"]["archived"].as_u64().is_some_and(|at| at >= since);
    let others: Vec<Named> = sessions
        .iter()
        .filter(|(id, o)| id.as_str() != caller && id.as_str() != target && open(o) && !crate::is_main_title(&title_of(o)) && !under(sessions, o, target))
        .map(|(id, o)| Named::new(id, &title_of(o)))
        .collect();
    target_name.subs = sessions.values().filter(|o| open(o) && under(sessions, o, target)).map(|o| title_of(o).to_lowercase()).collect();
    let answered = |m: &Value| {
        s.messages.iter().any(|r| r["info"]["role"] == "assistant" && r["info"]["parentID"] == m["info"]["id"] && r["info"]["time"]["completed"].is_number() && r["info"]["error"].is_null() && !message_text(r).trim().is_empty())
    };
    // what he sent after the message looked at, before any answer, is not all on the closed list
    let mut more = false;
    for (i, m) in s.messages[..=n].iter().enumerate().rev().filter(|(_, m)| owner_wrote_it(m)) {
        if i != n && answered(m) {
            return false;
        }
        // sent again after a restart: the message it repeats
        let original = m["info"]["meta"]["resent_of"].as_str().and_then(|id| s.messages.iter().find(|x| x["info"]["id"] == id)).unwrap_or(m);
        let text = message_text(original);
        // then only a name of his in the earlier one still counts ("yes", and a second later "the iot lead stays")
        // (a link to a message that is not MAIN's is a link like any other)
        let elsewhere = text.contains("msg_") && cited(&s.messages[..i], &text).is_none();
        let (replies, refused) = if more || elsewhere { (Vec::new(), Vec::new()) } else { (replies_before(&s.messages[..i], &text), refused_before(&s.messages[..i], &text)) };
        if let Some(asks) = says(&text, &replies, &refused, &target_name, &others, question) {
            return asks;
        }
        more |= text.contains("://") || !(1..=2).any(|n| listed(&text, n, false).is_some());
    }
    false
}

/// A reply of MAIN's that he sees.
fn is_reply(m: &Value) -> bool {
    m["info"]["role"] == "assistant" && m["info"]["meta"]["internal"] != true && !message_text(m).trim().is_empty()
}

/// The one he cites (`msg_…`, the app's link).
fn cited<'a>(before: &'a [Value], text: &str) -> Option<&'a Value> {
    before.iter().rev().filter(|m| is_reply(m)).find(|m| m["info"]["id"].as_str().is_some_and(|id| id.len() >= 12 && text.contains(id)))
}

/// MAIN's replies since his message before this one, newest first; the one he cites alone.
fn replies_before(before: &[Value], text: &str) -> Vec<String> {
    if let Some(m) = cited(before, text) {
        return vec![message_text(m)];
    }
    let mut out = Vec::new();
    for m in before.iter().rev() {
        if is_reply(m) {
            out.push(message_text(m));
        } else if owner_wrote_it(m) && !out.is_empty() {
            break;
        }
    }
    out
}

/// The closes that the reply he answers (the one he cites, else the newest) was refused for want of his word. Never
/// those of the running turn: MAIN's own tries make no ask of his.
fn refused_before(before: &[Value], text: &str) -> Vec<String> {
    let Some(of) = cited(before, text).or_else(|| before.iter().rev().find(|m| is_reply(m))).map(|m| &m["info"]["parentID"]).filter(|p| p.is_string()) else { return Vec::new() };
    let tries = before.iter().filter(|m| m["info"]["role"] == "assistant" && &m["info"]["parentID"] == of).flat_map(|m| m["parts"].as_array().into_iter().flatten());
    let refused = tries.filter(|p| p["tool"] == "session_close" && p["state"]["error"].as_str().is_some_and(|e| e.contains(OWNER_ONLY)));
    let ids: std::collections::BTreeSet<String> = refused.filter_map(|p| p["state"]["input"]["id"].as_str()).map(|id| format!("ses_{}", id.trim().trim_start_matches("ses_"))).collect();
    ids.into_iter().collect()
}

#[cfg(test)]
#[path = "close_ask_tests.rs"]
mod close_ask_tests;
