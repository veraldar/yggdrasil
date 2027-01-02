//! R0102-17 (evaluation 01-02): a roll-up put words on the owner that another session had written. A lead's question
//! waited on the owner; MAIN answered it itself, the request said so (`SESSION “[MAIN]”: …`), and the summary wrote
//! `OWNER: … answered "yes" — "<MAIN's sentence, word for word>"`. The next roll-up read that line and copied it on.
//!
//! The record knows who wrote a sentence, so the brain looks it up: a quote a roll-up puts on the owner, that no message
//! of the owner holds and another session (or the agent itself) wrote, gets the name of its writer. Nothing is left out of the
//! summary: such a line is often an order of MAIN's that still holds. An answer beside the quote ("yes — "…"") stays the owner's
//! where the record has it. What the record does not settle stays as it is: words without a quote, a quote nobody wrote like
//! that, and the owner's words passed on in quotes.

use serde_json::Value;
use std::ops::Range;

/// A quote of fewer words ("yes", "update roots") is found anywhere and proves nothing.
const MIN_WORDS: usize = 3;
/// Three everyday words in another session of the owner, or nearly the same ("build it now" for "building it now"), are chance.
const LOOSE_WORDS: usize = 5;
const NOT_HIS: &str = ", not the owner";

/// `summary` with the true writer on each quote it wrongly puts on the owner. `record` = the stored messages the roll-up
/// covers, back to the first one; `elsewhere` = did the owner write these words (`words`) in another session?
pub fn true_writers(summary: &str, record: &[Value], elsewhere: impl Fn(&str) -> bool) -> String {
    let found = credits(summary);
    if found.iter().all(|c| c.quotes.is_empty()) {
        return summary.to_string();
    }
    let record = Record::of(record);
    let mut out: Vec<String> = Vec::new();
    for (line, c) in summary.lines().zip(found) {
        let wrote: Vec<(&Range<usize>, Option<String>)> = c.quotes.iter().map(|q| (q, record.other_writer(&line[q.clone()], &elsewhere))).collect();
        let mut l = line.to_string();
        // "OWNER: yes — "<what the agent proposed>"": he did answer that, and only the quote is not his
        let gave = |at: &Range<usize>| claimed(&besides(line, at.end, &c.quotes)).is_some_and(|yes| c.quotes.iter().any(|q| record.answered(&line[q.clone()], yes)));
        match (&c.credit, wrote.iter().all(|(_, w)| w.is_some()) && !c.credit.as_ref().is_some_and(gave)) {
            // every quote of the line is somebody else's: the line says whose
            (Some(at), true) if !wrote.is_empty() => {
                let who = wrote[0].1.clone().unwrap_or_default();
                // ("the owner said": the sentence goes on)
                let on = if line[at.end..].starts_with(' ') { "," } else { "" };
                l.replace_range(at.clone(), &format!("{who}{NOT_HIS}{on}"));
            }
            // some are the owner's, or the answer is: only the others are marked
            _ => {
                for (q, w) in wrote.iter().rev() {
                    let after = q.end + line[q.end..].chars().next().map_or(0, char::len_utf8);
                    if let Some(w) = w {
                        l.insert_str(after, &format!(" ({w}{NOT_HIS})"));
                    }
                }
            }
        }
        out.push(l);
    }
    let end = if summary.ends_with('\n') { "\n" } else { "" };
    out.join("\n") + end
}

/// `line` from `from` on without `quotes`.
fn besides(line: &str, from: usize, quotes: &[Range<usize>]) -> String {
    let (mut out, mut at) = (String::new(), from);
    for q in quotes {
        out.push_str(&line[at..q.start]);
        at = q.end;
    }
    out + &line[at..]
}

/// The yes or no in a few words; none: neither.
fn answer(said: &str) -> Option<bool> {
    // (beside the one-word yeses of `close_ask::YES`; "please" in a sentence only asks nicely)
    const YES: &[&str] = &["approves", "agreed", "agrees", "accepted", "confirmed", "confirms", "proceed"];
    const NO: &[&str] = &["no", "nope", "not", "never", "dont", "stop", "cancel", "rejected", "declined", "refused"];
    let w = words(&said.replace(['\'', '’'], ""));
    let has = |f: &dyn Fn(&str) -> bool| w.split_whitespace().any(f);
    if has(&|w| NO.contains(&w)) {
        return Some(false);
    }
    (has(&|w| YES.contains(&w) || (w != "please" && crate::close_ask::YES.contains(&w))) || crate::go_guard::says_go(said)).then_some(true)
}

/// A yes in words that `answer` finds in no list, because inside a sentence they are none ("the bell sounds good", "si" in
/// French and Italian): a whole clause in a line that asks nothing and takes nothing back, or the whole answer.
/// (Not in `close_ask::YES`: a word there closes sessions.)
fn other_yes(text: &str) -> bool {
    const CLAUSE: &[&str] = &["ja", "oui", "daccord", "sounds good", "that sounds good", "sounds good to me"];
    const WHOLE: &[&str] = &["si", "sì", "sí"];
    const BACK: &[&str] = &["but", "not", "no", "dont", "later", "wait", "hold", "aber", "nicht", "nein", "nee", "niet", "maar", "mais", "non", "pas", "ma", "però", "pero"];
    let plain = |t: &str| words(&t.replace(['\'', '’'], "")).trim().trim_end_matches(" thanks").trim_end_matches(" please").to_string();
    let whole = |t: &str| {
        let w = plain(t);
        !t.contains('?') && (WHOLE.contains(&w.as_str()) || (w.is_empty() && t.contains('👍')))
    };
    let clauses = |l: &str| !l.contains('?') && !words(&l.replace(['\'', '’'], "")).split_whitespace().any(|w| BACK.contains(&w)) && l.split(['.', ',', ':', ';', '!']).any(|c| CLAUSE.contains(&plain(c).as_str()));
    whole(text) || crate::points::comments(text).is_some_and(|(_, p)| p.iter().any(|(_, t)| whole(t))) || text.lines().any(clauses)
}

/// What a line of a roll-up says the owner answered.
fn claimed(said: &str) -> Option<bool> {
    answer(said).or_else(|| other_yes(said).then_some(true))
}

/// What a message of the owner answers: each of its short clauses that says yes or no and asks nothing ("Point 1: yes"). A long
/// one counts when it opens with its yes and no other takes it back; "ok so …" opens a thought, a quote mark somebody's words.
fn answers(text: &str) -> Vec<bool> {
    const CLAUSE_WORDS: usize = 8;
    let (short, long): (Vec<&str>, Vec<&str>) = text.split_inclusive(['\n', '.', ',', ':', ';', '!', '?']).filter(|c| !c.ends_with('?')).partition(|c| words(c).split_whitespace().count() <= CLAUSE_WORDS);
    let long_yes = |c: &&str| {
        let w = words(c);
        let mut w = w.split_whitespace();
        c.trim_start().starts_with(char::is_alphanumeric) && matches!(w.next(), Some("yes" | "yep" | "yeah" | "approved")) && w.next() != Some("i") && crate::ledger::verdict(c) == Some(true) && answer(c) == Some(true)
    };
    let mut out: Vec<bool> = short.into_iter().filter_map(answer).collect();
    if other_yes(text) || (!out.contains(&false) && long.iter().any(long_yes)) {
        out.push(true);
    }
    out
}

/// The insides of 'single quotes' in `text`; the ' in "don't" opens and ends none.
fn single_quoted(text: &str) -> Vec<Range<usize>> {
    let c: Vec<(usize, char)> = text.char_indices().collect();
    let letter = |i: Option<usize>| i.and_then(|i| c.get(i)).is_some_and(|(_, c)| c.is_alphanumeric());
    let (mut out, mut open) = (Vec::new(), None);
    for (i, (at, ch)) in c.iter().enumerate().filter(|(_, (_, c))| matches!(c, '\'' | '‘' | '’')) {
        match open {
            None if !letter(i.checked_sub(1)) && letter(Some(i + 1)) => open = Some(at + ch.len_utf8()),
            Some(from) if !letter(Some(i + 1)) => {
                out.push(from..*at);
                open = None;
            }
            _ => {}
        }
    }
    out
}

/// The words of `t`, small, one space apart and around them: `contains` finds whole words.
pub fn words(t: &str) -> String {
    format!(" {} ", t.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" "))
}

/// What a line of the summary puts on the owner.
#[derive(Default)]
struct Credit {
    /// the words that do it ("OWNER", "the owner's word via MAIN"); none under a heading that does
    credit: Option<Range<usize>>,
    quotes: Vec<Range<usize>>,
}

/// One per line of `summary`.
fn credits(summary: &str) -> Vec<Credit> {
    let mut out = Vec::new();
    // under "Owner's own words:", the points of its list
    let mut listed = false;
    for line in summary.lines() {
        let quotes = quotes(line);
        let start = line.len() - line.trim_start_matches(|c: char| c.is_whitespace() || "#*_>-•".contains(c)).len();
        let point = ["- ", "* ", "• "].iter().any(|b| line.trim_start().starts_with(b));
        let mut c = Credit::default();
        if let Some((credit, end)) = label(line, start) {
            listed = line[end..].trim_matches(|c: char| c.is_whitespace() || "*_:".contains(c)).is_empty();
            c.quotes = said(line, end, &quotes);
            c.credit = Some(credit);
        } else if listed && point {
            // "- 21:10 "…"": a quote with more in front of it than its time is part of a sentence about something else
            c.quotes = said(line, start, &quotes);
        } else {
            listed &= line.trim().is_empty();
            if let Some((credit, q)) = quotes.iter().find_map(|q| Some((says(&line[..q.start])?, q))) {
                c = Credit { credit: Some(credit), quotes: vec![q.clone()] };
            }
        }
        // (the roll-up before may have marked it: `" (<writer>, not the owner)`)
        let marked = |q: &Range<usize>| line[q.end..].split_once(NOT_HIS).is_some_and(|(m, _)| m.chars().skip(1).collect::<String>().starts_with(" (") && !m.contains(')'));
        c.quotes.retain(|q| words(&line[q.clone()]).split_whitespace().count() >= MIN_WORDS && !line[q.clone()].trim_end().ends_with('?') && !marked(q));
        out.push(c);
    }
    out
}

/// The insides of the quotes of a line.
fn quotes(line: &str) -> Vec<Range<usize>> {
    let (mut out, mut from) = (Vec::new(), 0);
    while let Some((i, open)) = line[from..].char_indices().find(|(_, c)| "\"“«".contains(*c)) {
        let start = from + i + open.len_utf8();
        let close = match open {
            '“' => '”',
            '«' => '»',
            _ => '"',
        };
        let Some(n) = line[start..].find(close) else { break };
        out.push(start..start + n);
        from = start + n + close.len_utf8();
    }
    out
}

/// The label a line opens with, if it says "the owner's words follow": what to replace, and where it ends.
/// `OWNER:`, `Owner 12-24 13:48:`, `**Owner's word via MAIN (09:36):**`, `RULES IN FORCE (owner's own words):`. One with any
/// other word in it ("Owner decision still open:", "the owner's and MAIN's words:") is none.
fn label(line: &str, start: usize) -> Option<(Range<usize>, usize)> {
    const MORE: &[&str] = &[
        "s", "own", "exact", "literal", "verbatim", "standing", "later", "single", "word", "words", "order", "orders", "ask", "asks", "ruling", "rulings", "rule", "rules",
        "goal", "request", "message", "messages", "answer", "answers", "note", "comment", "via", "relayed", "by", "main", "quoted", "in", "this", "session", "on", "at", "cet", "earlier", "turns",
    ];
    let b = line.as_bytes();
    let digit = |i: usize| b.get(i).is_some_and(u8::is_ascii_digit);
    // (the colon of "21:10" ends nothing)
    let end = (start..b.len()).find(|&i| b[i] == b'"' || (b[i] == b':' && !(i > 0 && digit(i - 1) && digit(i + 1)))).unwrap_or(b.len());
    if b.get(end) == Some(&b'"') {
        return None;
    }
    let head = &line[start..end];
    let owners = |t: &str| {
        let w = words(t);
        let mut w = w.split_whitespace().skip_while(|w| *w == "the");
        w.next() == Some("owner") && w.all(|w| MORE.contains(&w) || w.bytes().all(|c| c.is_ascii_digit()))
    };
    let (out, inside) = match head.split_once('(') {
        Some((out, inside)) => (out, Some(inside)),
        None => (head, None),
    };
    if owners(out) {
        return Some((start..start + head.trim_end_matches(['*', '_', ' ']).len(), end));
    }
    let inside = inside?.split(')').next()?;
    owners(inside).then(|| (start + out.len() + 1..start + out.len() + 1 + inside.len(), end))
}

/// The quotes after `from` that are what is said there: the first after a dash, a colon or nothing, each next one right
/// behind the one before. One in a sentence ("yes to the lead's "…"", "→ the "…" session") names a thing.
fn said(line: &str, from: usize, quotes: &[Range<usize>]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    let mut at = from;
    for q in quotes.iter().filter(|q| q.start > from) {
        let gap = line[at..q.start].trim_end_matches(['"', '“', '«']);
        let gap = gap.rsplit_once(NOT_HIS).map_or(gap, |(_, g)| g);
        if gap.contains('→') || gap.contains("=>") {
            break;
        }
        let bare = |g: &str| words(g).split_whitespace().all(|w| ["and", "then", "later", "also", "cet"].contains(&w) || w.bytes().all(|c| c.is_ascii_digit()));
        if bare(gap) || gap.trim_end().ends_with(['—', '–', ':', ';']) {
            out.push(q.clone());
        }
        at = q.end + line[q.end..].chars().next().map_or(0, char::len_utf8);
    }
    out
}

/// `before` ends in "the owner said": where "the owner" stands.
fn says(before: &str) -> Option<Range<usize>> {
    const SAYS: &[&str] = &["said", "says", "wrote", "asked", "answered", "ordered", "confirmed", "reports", "reported"];
    let before = before.trim_end_matches(['"', '“', '«']);
    let low = before.to_ascii_lowercase();
    let at = low.rfind("owner")?;
    let tail = words(&before[at..]);
    let mut w = tail.split_whitespace();
    if w.next() != Some("owner") || !w.next().is_some_and(|v| SAYS.contains(&v)) || !w.all(|w| w == "on" || w == "at" || w == "cet" || w.bytes().all(|c| c.is_ascii_digit())) {
        return None;
    }
    let from = if low[..at].ends_with("the ") { at - 4 } else { at };
    // (marked by the roll-up before)
    if low[..from].ends_with("not ") {
        return None;
    }
    Some(from..at + "owner".len())
}

/// The stored messages, as far as they tell who wrote a sentence.
struct Record {
    owner: Vec<String>,
    /// quotes in the messages of other sessions: the owner's words passed on
    relayed: Vec<String>,
    /// the writer's name and the words, oldest first
    others: Vec<(String, String)>,
    /// per message of the owner, and per answer of theirs another session passed on: how many of `others` stand before it, and
    /// what it answers
    answers: Vec<(usize, Vec<bool>)>,
}

impl Record {
    fn of(messages: &[Value]) -> Self {
        let mut r = Record { owner: Vec::new(), relayed: Vec::new(), others: Vec::new(), answers: Vec::new() };
        for m in messages.iter().filter(|m| m["info"]["summary"] != true && !crate::is_compaction(m)) {
            let text = crate::message_text(m);
            if m["info"]["role"] == "assistant" {
                r.others.push(("the agent".into(), words(&text)));
                continue;
            }
            match crate::speaker_of(m).as_str() {
                "OWNER" => {
                    r.owner.push(words(&text));
                    r.answers.push((r.others.len(), answers(&text)));
                }
                who => {
                    let single = single_quoted(&text);
                    r.relayed.extend(crate::go_guard::quoted_spans(&text).iter().map(|q| words(q)));
                    r.relayed.extend(single.iter().map(|q| words(&text[q.clone()])));
                    // "the owner answered: "yes"" (not in the report of a wake: that tells what sessions tried)
                    if m["info"]["meta"]["auto"] != true {
                        let spans = text.split_inclusive('\n').scan(0, |at, l| { *at += l.len(); Some((*at - l.len(), l)) }).flat_map(|(at, l)| quotes(l).into_iter().map(move |q| q.start + at..q.end + at)).chain(single);
                        let passed: Vec<bool> = spans.filter(|q| text[..q.start].rsplit(['.', '\n', ',']).next().is_some_and(|b| words(b).contains(" owner "))).flat_map(|q| answers(&text[q])).collect();
                        if !passed.is_empty() {
                            r.answers.push((r.others.len(), passed));
                        }
                    }
                    // (no quote marks in the name: the next roll-up reads quotes)
                    r.others.push((who.replace(['“', '”', '"', '«', '»', '(', ')'], ""), words(&text)));
                }
            }
        }
        r
    }

    /// Is the first thing the owner answers after somebody wrote `quote` that yes (or no)? A message of theirs that answers
    /// nothing may stand before it. Once somebody else has written again, a yes may be to that, and does not count.
    fn answered(&self, quote: &str, yes: bool) -> bool {
        let all = words(quote);
        self.others.iter().enumerate().filter(|(_, (_, t))| t.contains(&all)).any(|(i, _)| {
            let mut after = self.answers.iter().skip_while(|(before, _)| *before <= i).peekable();
            let turn = after.peek().map_or(0, |(before, _)| *before);
            after.take_while(|(before, _)| *before == turn).find(|(_, a)| !a.is_empty()).is_some_and(|(_, a)| a.contains(&yes))
        })
    }

    /// Who wrote `quote`, if it was not the owner. A quote with `…` in it: one of its pieces is enough to be the owner's.
    fn other_writer(&self, quote: &str, elsewhere: impl Fn(&str) -> bool) -> Option<String> {
        let all = words(quote);
        let mut pieces: Vec<String> = quote.split('…').flat_map(|p| p.split("...")).map(words).filter(|p| p.split_whitespace().count() >= MIN_WORDS).collect();
        if pieces.is_empty() {
            pieces.push(all.clone());
        }
        // (a sentence is whose it was first; everyday words are whoever wrote them last)
        let mut wrote = self.others.iter().filter(|(_, t)| t.contains(&all));
        let who = &(if all.split_whitespace().count() < LOOSE_WORDS { wrote.next_back() } else { wrote.next() })?.0;
        let his = pieces.iter().any(|p| {
            let long = p.split_whitespace().count() >= LOOSE_WORDS;
            self.owner.iter().chain(&self.relayed).any(|t| t.contains(p.as_str()) || (long && but_for_typos(p, t))) || (long && elsewhere(p))
        });
        (!his).then(|| who.clone())
    }
}

/// Three quarters of the words of `quote` stand in one stretch of `text` of about its length: the owner types fast, and who
/// passes the words on puts the typos right.
fn but_for_typos(quote: &str, text: &str) -> bool {
    let q: Vec<&str> = quote.split_whitespace().collect();
    let t: Vec<&str> = text.split_whitespace().collect();
    let n = (q.len() + 2).min(t.len());
    n > 0 && t.windows(n).any(|w| q.iter().filter(|a| w.iter().any(|b| crate::tree::alike(a, b))).count() * 4 >= q.len() * 3)
}

/// How many lines of `summary` put a quote on the owner, and those of them that give an answer beside it.
#[cfg(test)]
pub fn credited(summary: &str) -> (usize, Vec<&str>) {
    let found: Vec<(&str, Credit)> = summary.lines().zip(credits(summary)).filter(|(_, c)| !c.quotes.is_empty()).collect();
    (found.len(), found.iter().filter(|(l, c)| c.credit.as_ref().is_some_and(|at| claimed(&besides(l, at.end, &c.quotes)).is_some())).map(|(l, _)| *l).collect())
}
