//! Does the owner's message ask to close THIS session (R1228-1)? 12-27 10:58 (#9943) MAIN closed "Release integrator
//! 12-24" to free a slot, with a train in its tests, in the turn that answered his comments on a plan page: any message
//! of his opened the way to a lead. In MAIN's record 26 messages of his closed a lead or a pinned session, and most of
//! them spoke of something else. A lead, a pinned session or one that holds a question for him closes when:
//! - his message says close / drop / cancel / stop … and names it (its title's own words, or its id), or says "all";
//! - it says so of "it" / "that lead", and his message, or else MAIN's last reply before it, names that one session;
//! - it says yes to MAIN's own "Close <title>?", or to its "Close all four?" under the four titles (R1231-9);
//! - it says so of "them" and names nobody: the closes that MAIN's last reply was just refused (R1231-11).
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
    "you", "u", "your", "i", "id", "we", "us", "me", "my", "our", "he", "she", "can", "could", "will", "would", "should", "shall", "must", "may", "want", "need", "needs", "needed", "like", "have", "has", "let", "lets", "down", "get", "do", "go",
    "longer", "anymore", "any", "more", "right", "away", "today", "tonight", "immediately", "completely", "entirely", "ses", "lead", "leads", "session", "sessions", "agent", "agents", "lots", "lot", "ot", "old", "other", "there", "here",
    "by", "way", "from", "tree", "list", "mind", "never", "not", "dont", "thing", "things", "whole", "work", "done", "finished", "stay", "open", "running", "alive", "keep", "leave", "going", "still", "really", "actually", "thanks", "thank",
];

/// A yes and the words around it: what a short "okay, go do it" is made of.
const ASSENT: &[&str] = &["ok", "okay", "sure", "y", "go", "ahead", "do", "it", "that", "them", "those", "these", "this", "all", "both", "the", "thanks", "thank", "you"];
const COUNTS: &[&str] = &["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/// The close only his word gives (`tree::close_refusal` says it, `refused_before` reads it back).
pub(crate) const OWNER_ONLY: &str = "It closes only when the user's message in this turn asks for that close";

fn is(w: &str, list: &[&str]) -> bool {
    list.contains(&w)
}

/// "close", or "clsoe" as he types it.
fn close_verb(w: &str) -> bool {
    is(w, CLOSE) || (w.len() >= 5 && !is(w, NO_TYPO) && ["close", "cancel", "delete", "archive", "remove"].iter().any(|v| one_edit(w, v)))
}

/// How many he (or MAIN) speaks of: "all four", "the 3", "four sessions" — not "close 4", which is a line of a list.
fn count(c: &[String]) -> Option<usize> {
    let n = |w: &String| COUNTS.iter().position(|x| x == w).map(|i| i + 2).or_else(|| w.parse().ok().filter(|n| (2..=20).contains(n)));
    let mut all = c.iter().filter_map(n);
    let one = all.next().filter(|_| all.next().is_none())?;
    c.iter().any(|w| matches!(w.as_str(), "all" | "the" | "these" | "those" | "them" | "leads" | "sessions")).then_some(one)
}

/// The same for a question of MAIN's and for closes just refused, where "both" is two.
fn how_many(c: &[String]) -> Option<usize> {
    count(c).or(c.iter().any(|w| w == "both").then_some(2))
}

/// He does it himself: "I'll do it", "then I'll go in the list and close them", "I close them myself".
fn himself(s: &str) -> bool {
    let mut parts: Vec<Vec<String>> = Vec::new();
    for w in s.split([',', ';', ':']).map(words).filter(|w| !w.is_empty()) {
        match parts.last_mut() {
            Some(last) if matches!(w[0].as_str(), "and" | "then") => last.extend(w),
            _ => parts.push(w),
        }
    }
    parts.iter().any(|w| {
        let at = |i: usize| w.get(i).map(String::as_str).unwrap_or_default();
        let his = |i: usize| match at(i) {
            "ill" => true,
            "i" => matches!(at(i + 1), "will" | "can" | "should" | "must") || (at(i + 1) == "am" && matches!(at(i + 2), "going" | "gonna")),
            "im" => matches!(at(i + 1), "going" | "gonna"),
            "let" => at(i + 1) == "me",
            _ => false,
        };
        w.iter().any(|x| x == "myself")
            || (0..w.len()).filter(|&i| his(i)).any(|i| {
                let end = (i..w.len()).find(|&k| matches!(at(k), "you" | "u")).unwrap_or(w.len());
                // ("I'll do the card tomorrow" is about the card)
                (i..end).any(|k| close_verb(at(k)) || (matches!(at(k), "do" | "handle") && matches!(at(k + 1), "it" | "that" | "this" | "them" | "those" | "")))
            })
    })
}

/// A session as his words may name it.
struct Named<'a> {
    id: &'a str,
    title: String,
    /// every word of the title
    all: Vec<String>,
    /// the ones that tell it from other sessions
    own: Vec<String>,
}

impl<'a> Named<'a> {
    fn new(id: &'a str, title: &str) -> Self {
        let all = words(title);
        let mixed = |w: &str| w.chars().any(|c| c.is_ascii_digit()) && w.chars().any(char::is_alphabetic);
        let own = all.iter().filter(|w| !is(w, crate::claims::GENERIC_TITLE_WORDS) && !is(w, STOP)).filter(|w| mixed(w) || (w.chars().count() >= 3 && !w.chars().all(|c| c.is_ascii_digit()))).cloned().collect();
        Named { id, title: title.to_lowercase(), all, own }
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
    /// The text gives its whole title (a title of one word: in quotes or bold, as MAIN writes it) or its id. Not when
    /// the words are a piece of another session's longer title.
    fn in_full(&self, text: &str, others: &[Named]) -> bool {
        if text.contains(self.id) {
            return true;
        }
        if self.all.len() < 2 {
            let low = text.to_lowercase();
            return !self.title.is_empty() && [("\"", "\""), ("“", "”"), ("**", "**")].iter().any(|(a, b)| low.contains(&format!("{a}{}{b}", self.title)));
        }
        let w = words(text);
        let spots = |t: &[String]| -> Vec<(usize, usize)> { w.windows(t.len().max(1)).enumerate().filter(|(_, x)| *x == t).map(|(i, _)| (i, i + t.len())).collect() };
        let mine = spots(&self.all);
        !mine.is_empty() && {
            let longer: Vec<(usize, usize)> = others.iter().filter(|o| o.all.len() > self.all.len()).flat_map(|o| spots(&o.all)).collect();
            mine.iter().any(|m| !longer.iter().any(|l| l.0 <= m.0 && m.1 <= l.1))
        }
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

/// Who a clause that closes (or keeps) is about.
enum About {
    /// it names the session
    Target,
    /// "all", "everything"
    All,
    /// "it", "that lead": `true` when it speaks of several ("them")
    Pronoun(bool),
    Else,
}

fn about(c: &[String], target: &Named, others: &[Named]) -> About {
    let n = count(c);
    // ("I think we should close them")
    let c = if c.starts_with(&["i".to_string(), "think".to_string()]) { &c[2..] } else { c };
    let rest: Vec<&String> = c.iter().filter(|w| !is(w, STOP) && !is(w, FILLERS) && !close_verb(w) && !is(w, CLOSED)).collect();
    // (R1231-9: the "four" of "close all four" is no other subject)
    if n.is_some() && rest.len() == 1 && (is(rest[0], COUNTS) || rest[0].parse::<usize>().is_ok()) {
        return About::Pronoun(true);
    }
    if rest.is_empty() {
        if c.iter().any(|w| matches!(w.as_str(), "all" | "every" | "everything")) {
            return About::All;
        }
        return About::Pronoun(c.iter().any(|w| matches!(w.as_str(), "them" | "they" | "both" | "these" | "those" | "leads" | "sessions")));
    }
    let named = rest.iter().any(|w| Named::hit(&target.own, w) || target.by_id(w)) || rest.iter().all(|w| Named::hit(&target.all, w));
    if !named || rest.iter().any(|w| is(w, OTHER) && !(Named::hit(&target.all, w) && rest.len() > 1)) {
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

/// Is a reply that ends in his "yes" a yes: "yes", "ok", "yes please, close it" — not "yes, but wait". R1231-10: the
/// first sentence is the answer ("Okay, go do it. And keep it short."); what follows can only take it back.
fn agrees(text: &str) -> bool {
    let all = sentences(&bare(text));
    let Some((s, asks)) = all.first() else { return false };
    let w = words(s);
    let n: usize = all.iter().map(|(s, _)| words(s).len()).sum();
    let at = |i: usize| w.get(i).map(String::as_str).unwrap_or_default();
    // in a longer message a first sentence of other words is an order of its own ("Please check the rig. …"), and a
    // bare "Okay." only opens it (7 of 8 in MAIN's record went on with something else)
    let acts = || w.iter().any(|x| matches!(x.as_str(), "go" | "do") || close_verb(x));
    let short = n <= 5 || (w.len() <= 5 && acts() && w.iter().all(|x| is(x, ASSENT) || is(x, FILLERS) || is(x, COUNTS) || close_verb(x)));
    let yes = matches!(at(0), "yes" | "yep" | "yeah" | "yup" | "approved") || (short && (matches!(at(0), "ok" | "okay" | "sure" | "please" | "go" | "y") || (at(0) == "do" && matches!(at(1), "it" | "that"))));
    yes && !asks && !w.iter().any(|x| is(x, NOT) || is(x, IF) || matches!(x.as_str(), "but" | "wait" | "keep" | "hold" | "no")) && !all.iter().any(|(s, _)| himself(s)) && !all[1..].iter().any(|(s, _)| takes_back(s))
}

/// A sentence after his yes that takes it back or puts it off: "No, wait.", "Not yet.", "Only the first.", "After the card is flashed."
fn takes_back(s: &str) -> bool {
    let w = words(s);
    let at = |i: usize| w.get(i).map(String::as_str).unwrap_or_default();
    let Some(first) = w.iter().position(|x| x == "no" || !is(x, FILLERS)) else { return false };
    match at(first) {
        "no" => !matches!(at(first + 1), "need" | "rush" | "hurry" | "problem" | "worries" | "more" | "other"),
        "wait" | "hold" | "not" | "never" | "only" | "except" | "stop" => true,
        x => is(x, IF) && clauses(s).len() == 1,
    }
}

/// Is `target` one of exactly `n` sessions the text names in full?
fn one_of(text: &str, n: usize, target: &Named, others: &[Named]) -> bool {
    target.in_full(text, others) && {
        let mut titles: Vec<&str> = others.iter().filter(|o| o.in_full(text, others)).map(|o| o.title.as_str()).filter(|t| *t != target.title).collect();
        titles.sort_unstable();
        titles.dedup();
        titles.len() + 1 == n
    }
}

/// MAIN's reply asks him whether to close `target` ("Close Iot lead r2? I suggest yes."), by its title, or as one of
/// those the reply names in full ("Close all four?": four titles, no more and no less).
fn asked_him(reply: &str, target: &Named, others: &[Named]) -> bool {
    sentences(reply).iter().any(|(s, asks)| {
        *asks
            && clauses(s).iter().any(|c| {
                c.iter().any(|w| close_verb(w))
                    && match about(c, target, others) {
                        About::Target => true,
                        About::All => target.in_full(reply, others),
                        About::Pronoun(_) => match how_many(c) {
                            Some(n) => one_of(reply, n, target, others),
                            None => target.in_text(reply) && !others.iter().any(|o| o.in_text(reply)),
                        },
                        About::Else => false,
                    }
            })
    })
}

/// What one message of his says of closing `target`. `replies`: MAIN's replies he may be answering, newest first;
/// `refused`: the closes the newest one was refused for want of his word.
fn says(text: &str, replies: &[String], refused: &[String], target: &Named, others: &[Named], question: bool) -> Option<bool> {
    let mut said = None;
    let parts = sentences(&bare(text));
    // what "it" is: the nearest sentence of his up to there that names a session, then his whole message (a quote, a
    // link), then the newest reply that names one
    let it = |many: bool, n: usize| {
        parts[..=n].iter().rev().map(|(s, _)| s.as_str()).chain([text]).chain(replies.iter().map(String::as_str)).find_map(|t| {
            let (mine, more) = (target.in_text(t), others.iter().any(|o| o.in_text(t)));
            (mine || more).then_some(mine && (many || !more))
        }) == Some(true)
    };
    let named_here = target.in_text(text) || others.iter().any(|o| o.in_text(text));
    let here = || [text].into_iter().chain(replies.iter().map(String::as_str));
    // R1231-11: "we should close them" under a reply that could not
    let just_refused = |c: &[String], many: bool| {
        !named_here
            && refused.iter().any(|r| r == target.id)
            && how_many(c).is_none_or(|n| n == refused.len())
            && (many || (refused.len() == 1 && !replies.first().is_some_and(|r| others.iter().any(|o| o.in_text(r)))))
            // (the tool's own verbs: "stop it" and "drop it" speak of the trying, "remove the" of anything)
            && c.iter().any(|w| matches!(w.as_str(), "close" | "archive" | "closed" | "archived") || (close_verb(w) && (one_edit(w, "close") || one_edit(w, "archive"))))
            && c.iter().any(|w| matches!(w.as_str(), "it" | "them" | "they" | "these" | "those" | "both" | "all"))
            && !parts.iter().any(|(s, _)| himself(s))
    };
    for (n, (s, q)) in parts.iter().enumerate() {
        let asks = *q && !crate::tree::ends_in_tag_question(&format!("{s}?"));
        let conditional = words(s).iter().any(|w| is(w, IF));
        // "close the iot lead, the voice lab and vanta": the names after it are closed too
        let mut carried = None;
        for c in clauses(s) {
            let names_only = !c.iter().any(|w| close_verb(w)) && matches!(about(&c, target, others), About::Target | About::All) && c.iter().all(|w| is(w, STOP) || Named::hit(&target.all, w));
            let Some(d) = decides(&c, asks, question).or(carried.filter(|_| names_only)) else { continue };
            carried = Some(d);
            if d && (conditional || himself(s)) {
                continue;
            }
            let hit = match about(&c, target, others) {
                About::Target | About::All => true,
                About::Pronoun(many) => just_refused(&c, many) || count(&c).map_or_else(|| it(many, n), |k| here().any(|t| one_of(t, k, target, others))),
                About::Else => false,
            };
            if hit {
                said = Some(d);
            }
        }
    }
    said.or_else(|| (agrees(text) && replies.iter().find(|r| r.contains('?')).is_some_and(|r| asked_him(r, target, others))).then_some(true))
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
    let target_name = Named::new(target, &title_of(t));
    // (one that this very turn closed still counts: the second of "all four" is read like the first)
    let since = s.messages[n]["info"]["time"]["created"].as_u64().unwrap_or(u64::MAX);
    let open = |o: &Session| !is_archived(o) || o.info["time"]["archived"].as_u64().is_some_and(|at| at >= since);
    let others: Vec<Named> = sessions
        .iter()
        .filter(|(id, o)| id.as_str() != caller && id.as_str() != target && open(o) && !crate::is_main_title(&title_of(o)) && !under(sessions, o, target))
        .map(|(id, o)| Named::new(id, &title_of(o)))
        .collect();
    let answered = |m: &Value| {
        s.messages.iter().any(|r| r["info"]["role"] == "assistant" && r["info"]["parentID"] == m["info"]["id"] && r["info"]["time"]["completed"].is_number() && r["info"]["error"].is_null() && !message_text(r).trim().is_empty())
    };
    for (i, m) in s.messages[..=n].iter().enumerate().rev().filter(|(_, m)| owner_wrote_it(m)) {
        if i != n && answered(m) {
            return false;
        }
        // sent again after a restart: the message it repeats
        let original = m["info"]["meta"]["resent_of"].as_str().and_then(|id| s.messages.iter().find(|x| x["info"]["id"] == id)).unwrap_or(m);
        let text = message_text(original);
        if let Some(asks) = says(&text, &replies_before(&s.messages[..i], &text), &refused_before(&s.messages[..i], &text), &target_name, &others, question) {
            return asks;
        }
    }
    false
}

/// MAIN's replies since his message before this one, newest first; the one he cites (`msg_…`, the app's link) alone.
fn replies_before(before: &[Value], text: &str) -> Vec<String> {
    let reply = |m: &&Value| m["info"]["role"] == "assistant" && m["info"]["meta"]["internal"] != true && !message_text(m).trim().is_empty();
    if let Some(cited) = before.iter().rev().filter(reply).find(|m| m["info"]["id"].as_str().is_some_and(|id| id.len() >= 12 && text.contains(id))) {
        return vec![message_text(cited)];
    }
    let mut out = Vec::new();
    for m in before.iter().rev() {
        if reply(&m) {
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
    let reply = |m: &&Value| m["info"]["role"] == "assistant" && m["info"]["meta"]["internal"] != true && !message_text(m).trim().is_empty();
    let cited = before.iter().rev().filter(reply).find(|m| m["info"]["id"].as_str().is_some_and(|id| id.len() >= 12 && text.contains(id)));
    let Some(of) = cited.or_else(|| before.iter().rev().find(reply)).map(|m| &m["info"]["parentID"]).filter(|p| p.is_string()) else { return Vec::new() };
    let mut out: Vec<String> = before
        .iter()
        .filter(|m| m["info"]["role"] == "assistant" && &m["info"]["parentID"] == of)
        .flat_map(|m| m["parts"].as_array().into_iter().flatten())
        .filter(|p| p["tool"] == "session_close" && p["state"]["error"].as_str().is_some_and(|e| e.contains(OWNER_ONLY)))
        .filter_map(|p| p["state"]["input"]["id"].as_str())
        .map(|id| if id.trim().starts_with("ses_") { id.trim().to_string() } else { format!("ses_{}", id.trim()) })
        .collect();
    out.sort_unstable();
    out.dedup();
    out
}

#[cfg(test)]
#[path = "close_ask_tests.rs"]
mod close_ask_tests;
