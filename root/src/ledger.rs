//! The route ledger (eval 12-17, friction-eval-route-dropped): a ROUTE block in a report, and a
//! trunk alert, stay OPEN in MAIN's view until MAIN dispatches them or skips them on purpose.
//!
//! The 12-16 evaluation's route (6 items, report #7345) reached MAIN intact; MAIN answered in
//! 8 seconds with "they're queued for fixing" and started nothing; the route lived only in one
//! frozen inbox message and was gone from MAIN's view at the next turn. Third dropped route
//! (12-07, 12-14, 12-16). Nothing in the brain held "this is still owed".
//!
//! One file per data dir, `route-ledger.json`, keyed by the door's (MAIN's) session id. Items:
//! - a numbered line of a report's `ROUTE — …` block (`1. <kind> — <text> — <target>`), or its
//!   `+N more: see the report` line; `parse_route` reads both the real multi-line body and the
//!   one-line form a wake flattens it to;
//! - an external `[trunk alert] …` event (a later "answers again" alert annotates it).
//!
//! An item closes when MAIN (a) starts or sends a session whose brief carries its id or quotes its
//! text, (b) calls `route_skip <id> <reason>`, (c) for a "MAIN itself" item, keeps a fact naming it
//! with `librarian_remember` — or, when the item asks for a send (`session_send`), sends a message
//! naming its id; a remember never closes a send (R1222-55) — or (d) for an alert, answers the owner in
//! the turn that carried it. A Broken item handed to a session is not over (R1226-21): it stays in view on its
//! own line, `ROUTE in work` (`in_work_line`), until a deployed release carries its fix (`settle_live`) or MAIN
//! says where it is live (`route_skip`). An item skipped at the session cap "until a slot frees" waits, and is
//! open again once a slot is free (R1222-56, `reopen_for_slots`).
//! While anything is open every MAIN turn shows one `ROUTE open:` line (`open_line`, appended to
//! the live `[tree]` view, so history keeps its bytes), and a session whose items are open is not
//! closed (`open_ids_for`). R1227-30/31: an item in work keeps the branch its session reported (`Branch`); a session
//! whose branch nobody has on record is not closed (`unreleased`), and the release that carries the branch ends the item.
//! R1230-10/11: a New item is an idea until the owner says yes to it; his yes is kept (`Approval`) and it is work like a
//! Broken one from then on.
//! R0101-29/31: a repair nobody was handed ends too when a release carries its id, and a "tell the owner" item that is no
//! longer true ends on a reason that says so (`says_outdated`).
//! R0102-15/26/27/28: a repair made without a commit ends on its own session's report (`fixed_without_commit`); "nothing
//! to fix" counts when its own session said it; a review that names a repair does not hold it; and an Owner's call that
//! an event settled, or that is half a line and no question, can be let go (`settled_by`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AppState, now_ms};

/// How a done wake of a report that carries a ROUTE ends (instead of `tree::OUTCOME_ASK`).
pub const ROUTE_ASK: &str = "Dispatch each ROUTE item now: Broken → the topic's lead first: session_send with the item's id in the message (it takes no free slot; one message may carry several items of the topic); no lead has the topic: one session_start per item with its id in the brief (an item that names N sessions needs N); New → one `review` session_start with its id in the brief writes the pitch (only the owner's yes builds it, only his quoted no drops it — never a skip); Owner's call → put the question to the user in this reply, on a line of its own that opens `Waiting on you — `, in the item's own words with its suggestion; MAIN itself → do it now (librarian_remember naming its id; an item that asks for a send: session_send with its id in the message; an item that says \"tell the owner\": say it in this reply in the item's own words, its numbers too — that closes it; one that is no longer true: route_skip with \"outdated: \" and what changed); or route_skip it with a reason. Then tell the user.";

/// What the `ROUTE open:` line may grow to; the rest is counted.
const LINE_CHARS: usize = 1100;
/// What its items get at least, however long the ways to close them read.
const ITEMS_CHARS: usize = 600;
/// What the ids of the repairs that do not fit may take of it.
const IDS_CHARS: usize = 180;
/// How much of an item's text the line shows.
const LABEL_CHARS: usize = 56;
/// How much of an item's ending (its target: "a review pitch", "one fix session") the line shows — always shown.
const TARGET_CHARS: usize = 40;
/// Closed items older than this leave the file (open ones never do).
const KEEP_CLOSED_MS: u64 = 14 * 86_400_000;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct ClosedBy {
    /// `dispatched` | `skipped` | `answered` | `remembered` | `asked` (an Owner's call put to the
    /// owner; `answered` once the owner's own words answer it) | `live` (a Broken item: its fix runs)
    pub how: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub at: u64,
}

/// R1227-30/31: a branch a session made for an item, as its report named it ("branch `fix/x`, sha `1a2b3c4d`").
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Branch {
    pub name: String,
    pub head: String,
    pub session: String,
    /// its session said "done", named the item's id and no other branch: the release that carries it carries the fix
    #[serde(default)]
    pub whole: bool,
    /// the release that carries this head — its own, not the newest one
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
}

/// R1230-10: the owner's yes to a pitch, in his own words. It does not lapse; only his own no takes it back.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Approval {
    pub words: String,
    pub at: u64,
    /// the review sessions that wrote the pitch: `Item::sessions` holds the builders from here on
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pitched: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Item {
    pub id: String,
    /// Broken | New | Owner's call | MAIN itself | More | Alert | Other
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub target: String,
    /// its number in the route it came from (an alert: 0)
    #[serde(default)]
    pub n: usize,
    /// how many sessions it takes: a target that names N sessions needs N dispatches, each naming the id
    #[serde(default = "one")]
    pub need: u32,
    /// the sessions that were dispatched for it (distinct)
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sessions: Vec<String>,
    /// R1227-31: the branches its sessions reported, while it is in work
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub branches: Vec<Branch>,
    /// the session whose report held it (`external` for an alert)
    pub source: String,
    #[serde(default)]
    pub source_title: String,
    /// the inbox event it came from
    #[serde(default)]
    pub event: String,
    pub opened_at: u64,
    /// `open` | `dispatched` (a Broken item is still in work, `in_work`) | `skipped` | `closed`
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_by: Option<ClosedBy>,
    /// an alert: the outage ended at this time ("answers again" annotates, never closes)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovered_at: Option<u64>,
    /// an alert: the MAIN turn (message id) whose context carried it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_by: Option<String>,
    /// R1219-7: the MAIN turn (message id) that carried the report this item came from — the turn
    /// that owes its hand-off (`owed_in_turn`)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn: Option<String>,
    /// R1222-56: skipped while MAIN's sessions were at the cap, for the cap: it is open again once a
    /// slot is free (`reopen_for_slots`)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub wait_slot: bool,
    /// R1223-9: a tell-the-owner item route_skipped in this turn: the turn's reply decides — it closes
    /// `told` when the reply says it, else it is open again (`turn_ended`)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub tell_check: bool,
    /// R1230-10: a New item the owner said yes to: work to build from then on (`to_build`), no idea any more
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved: Option<Approval>,
}

fn one() -> u32 {
    1
}

impl Item {
    fn is_open(&self) -> bool {
        self.state == "open"
    }
    /// R1226-21: a Broken item its sessions have, whose fix is not live yet. A started session closed it for good, so
    /// `fix/word-guards-r1225` (R1225-4..14) was made, never released, and gone from MAIN's view. It is not `open`
    /// (nothing to hand off, the turn owes nothing) and not over. R1227-31: an item handed off before that rule carries
    /// a "dispatched" end, which hid it: 11 of 125 such items were still in no release on 12-27, R1226-20 ("…was never
    /// released") among them. A hand-off is no end, whenever it was made.
    fn in_work(&self) -> bool {
        self.to_build() && self.state == "dispatched" && self.closed_by.as_ref().is_none_or(|c| c.how == "dispatched")
    }
    /// R1225-15: a New line is a pitch. It closes only when a `review` (or an `architect`) is started with
    /// its id in the brief, or on the owner's own "no", quoted — never on a skip's reason, never by a build
    /// (12-24 07:50, #8711: R1224-23..30, eight "— a review pitch" lines, were skipped on "Owner is testing
    /// live (rule 26)" and never pitched). Once the owner said yes to it, it is work to build (R1230-10).
    fn is_pitch(&self) -> bool {
        self.kind == "New" && self.approved.is_none()
    }
    /// Work with a go: a Broken item (the report was the go), or a New one the owner said yes to.
    fn to_build(&self) -> bool {
        self.kind == "Broken" || self.approved.is_some()
    }
    /// R1230-11: the owner said yes and no builder has it (waiting for a slot of MAIN's too).
    fn awaits_builder(&self) -> bool {
        self.approved.is_some() && (self.is_open() || self.wait_slot)
    }
    fn is_alert(&self) -> bool {
        self.kind == "Alert"
    }
    /// R1225-18: an Owner's call MAIN put to the owner that he has not answered yet. It still WAITS on the
    /// owner (never "closed, NOT waiting", never aged out): it is off the `ROUTE open:` line so it is not
    /// asked again, and on every owner list as "asked HH:MM, no answer yet" until his own words answer it.
    fn is_asked(&self) -> bool {
        self.kind == "Owner's call" && self.closed_by.as_ref().is_some_and(|c| c.how == "asked")
    }
    /// R1222-55: a "MAIN itself" item whose job is a send (`session_send` / `session_start` named in it,
    /// or its words start with "send" / "relay"): it is done by the send that names its id, never by a
    /// librarian fact — #496 (a wrong fact naming R1221-9) closed the send R1221-9 asked for.
    fn asks_send(&self) -> bool {
        let all = format!("{} {}", self.text, self.target).to_lowercase();
        let first = self.text.trim_start().to_lowercase();
        self.kind == "MAIN itself" && (all.contains("session_send") || all.contains("session_start") || first.starts_with("send ") || first.starts_with("relay "))
    }
    /// R1224-13: a send whose job is to pass on the owner's own words ("send the skins lead the owner's 12-22 17:55
    /// words: \"…\""): it is done only when his words, quoted, reached the session — never by a paraphrase.
    fn asks_owner_words(&self) -> bool {
        let t = self.text.to_lowercase().replace('’', "'");
        self.asks_send() && (t.contains("owner's") || t.contains("user's")) && (t.contains("words") || t.contains("quote") || t.contains('"') || t.contains('“'))
    }
    /// The words of his that the item itself quotes, if it does.
    fn owner_quote(&self) -> Option<String> {
        crate::go_guard::quoted_spans(&self.text).into_iter().find(|q| q.split_whitespace().count() >= 2)
    }
    /// R1223-9: an item whose job is to tell the owner something ("MAIN itself — tell the owner: …"):
    /// it is done by the reply that says it, never by a skip's word or a librarian fact. 12-22 #8486:
    /// R1222-53 (the thor login) was skipped "Told to the owner directly in this reply" by a reply that
    /// said none of it, and the owner asked for it again at #8571.
    fn asks_tell(&self) -> bool {
        let first = self.text.trim_start().to_ascii_lowercase();
        let target = self.target.trim_start().to_ascii_lowercase();
        !self.is_alert()
            && matches!(self.kind.as_str(), "MAIN itself" | "Other")
            && TELL.iter().any(|t| first.starts_with(t) || target.starts_with(t))
            // one with no words to tell ("tell the owner") can only be skipped
            && !content_words(&self.tell_words()).is_empty()
    }
    /// R0101-17: an item that is words to say or a fact to store, and no work: "tell the owner: …", "remember: …",
    /// "correct #568: … — librarian_supersede". Read strictly: "remember to close the old sessions", "find out why
    /// librarian_search finds nothing" and "mend the door — tell the owner when it is done" are work.
    fn only_says(&self) -> bool {
        const STORES: [&str; 3] = ["librarian_remember", "librarian_supersede", "librarian_forget"];
        let text = self.text.trim().to_ascii_lowercase();
        let target = self.target.trim().to_ascii_lowercase();
        let stores = || text.starts_with("remember:") || STORES.iter().any(|t| target == *t || text.ends_with(&format!(" — {t}")));
        !self.asks_send() && ((self.asks_tell() && TELL.iter().any(|t| text.starts_with(t))) || (self.kind == "MAIN itself" && stores()))
    }
    /// What a tell-the-owner item says, without the "tell the owner:" around it.
    fn tell_words(&self) -> String {
        let mut t = self.text.trim().to_string();
        for p in TELL {
            if t.to_ascii_lowercase().starts_with(p) {
                t = t[p.len()..].trim_start_matches([':', '—', '–', '-', ' ']).to_string();
            }
            for sep in [" — ", " – ", " - "] {
                if let Some(i) = t.to_ascii_lowercase().rfind(&format!("{sep}{p}")) {
                    if t[i + sep.len() + p.len()..].trim().is_empty() {
                        t.truncate(i);
                    }
                }
            }
        }
        t.trim().to_string()
    }
}

/// How a tell-the-owner item starts ("MAIN itself — tell the owner: …").
const TELL: [&str; 2] = ["tell the owner", "tell the user"];

/// R1223-9: does a reply tell what a tell-the-owner item says? Naming the id is no telling.
///
/// R1227-28: it was "half of its words, anywhere in the reply". R1226-1 (the listen button) closed on a reply about the
/// slow roots page and a release, R1227-49 (the brackets) on one about brain.log dates, R1226-5 (two releases "flagged
/// slower") on "only flagged \"no worse\"". Each thing the item says (`tell_parts`) must now stand together, in one
/// sentence of the reply or two in a row: three quarters of its words, every number and time, and a "not" where it has one.
fn tells(reply: &str, words: &str) -> bool {
    let said: Vec<String> = sentences(reply).into_iter().map(|(s, _)| s).filter(|s| !s.trim().is_empty()).collect();
    let spots: Vec<TellPart> = (0..said.len()).map(|k| TellPart::of(&said[k..said.len().min(k + 2)].concat())).collect();
    let parts = tell_parts(words);
    !parts.is_empty() && parts.iter().all(|p| spots.iter().any(|s| p.is_in(s)))
}

/// One thing a tell-the-owner item says, or one spot of a reply: its content words (stemmed), its numbers, a negation.
struct TellPart {
    words: HashSet<String>,
    numbers: HashSet<String>,
    not: bool,
}

impl TellPart {
    fn of(text: &str) -> TellPart {
        const NOT: &[&str] = &[
            "not", "no", "never", "none", "neither", "nor", "nothing", "nobody", "without", "cannot", "cant", "couldnt", "didnt", "doesnt", "dont", "hadnt", "hasnt", "havent", "isnt", "arent", "wasnt", "werent", "wont", "wouldnt",
        ];
        TellPart {
            words: content_words(text).iter().filter(|w| !w.bytes().all(|b| b.is_ascii_digit())).map(|w| crate::tree::stem(w)).collect(),
            numbers: numbers(text),
            not: crate::tree::plain_words(text).split_whitespace().any(|w| NOT.contains(&w)),
        }
    }
    fn size(&self) -> usize {
        self.words.len() + self.numbers.len()
    }
    fn is_in(&self, spot: &TellPart) -> bool {
        let hit = self.words.intersection(&spot.words).count();
        hit * 4 >= self.words.len() * 3 && self.numbers.is_subset(&spot.numbers) && (spot.not || !self.not)
    }
}

/// The things a tell-the-owner item says, one per `;` or sentence. Left out, as the owner need not hear them: what is in
/// brackets, the wrong half of a correction (", not 20"), the route's own "line 21", and a rest of one word.
fn tell_parts(words: &str) -> Vec<TellPart> {
    let parts = |text: &str| -> Vec<TellPart> {
        sentences(text)
            .iter()
            .map(|(s, _)| {
                let kept: Vec<&str> = s.split(',').enumerate().filter(|(k, p)| *k == 0 || !p.trim_start().starts_with("not ") || p.trim_start().starts_with("not yet")).map(|(_, p)| p).collect();
                let mut w: Vec<&str> = Vec::new();
                let kept = kept.join(",");
                for x in kept.split_whitespace() {
                    let bare = x.trim_matches(|c: char| !c.is_alphanumeric());
                    if !bare.is_empty() && bare.bytes().all(|b| b.is_ascii_digit()) && matches!(w.last(), Some(&"line" | &"lines")) {
                        w.pop();
                    } else {
                        w.push(x);
                    }
                }
                TellPart::of(&w.join(" "))
            })
            .filter(|p| p.size() > 0)
            .collect()
    };
    let mut bare = String::new();
    let mut depth = 0usize;
    for c in words.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            c if depth == 0 => bare.push(c),
            _ => {}
        }
    }
    let mut all = parts(&bare);
    if all.is_empty() {
        all = parts(words);
    }
    if all.iter().any(|p| p.size() > 1) {
        all.retain(|p| p.size() > 1);
    }
    all
}

/// The numbers and times of a text: `18:18`, `45`, `13.4` (`08:26` = `8:26`, a range is its two ends). A date (`12-25`)
/// is none — the reply may say "yesterday" — nor is a number inside a name (`qwen4`, `R1227-5`).
fn numbers(text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut before = ' ';
    let mut run = String::new();
    for c in text.chars().chain([' ']) {
        if c.is_ascii_digit() || (!run.is_empty() && matches!(c, ':' | '.' | '-')) {
            run.push(c);
            continue;
        }
        let r = run.trim_end_matches([':', '.', '-']);
        let ends: Vec<&str> = r.split('-').collect();
        let date = matches!(ends[..], [m, d] if m.len() == 2 && d.len() == 2 && m <= "12" && d <= "31") || matches!(ends[..], [y, m, d] if y.len() == 4 && m.len() == 2 && d.len() == 2);
        if !r.is_empty() && !before.is_alphanumeric() && !date {
            out.extend(ends.iter().filter(|e| !e.is_empty()).map(|e| if e.len() > 1 { e.trim_start_matches('0') } else { e }.to_string()));
        }
        run.clear();
        before = c;
    }
    out
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
struct Door {
    /// next free number per date (`1217` → 6)
    #[serde(default)]
    seq: BTreeMap<String, u32>,
    #[serde(default)]
    items: Vec<Item>,
    /// R1230-10: his messages from before his yes was kept were read once (`read_past_yes`)
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    past_yes_read: bool,
}

type Book = BTreeMap<String, Door>;

fn path(st: &AppState) -> std::path::PathBuf {
    st.data_dir.join("route-ledger.json")
}

fn load(st: &AppState) -> Book {
    std::fs::read_to_string(path(st)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(st: &AppState, book: &Book) {
    let Ok(text) = serde_json::to_string_pretty(book) else { return };
    let (p, tmp) = (path(st), st.data_dir.join("route-ledger.json.tmp"));
    if std::fs::write(&tmp, text).is_ok() && std::fs::rename(&tmp, &p).is_err() {
        eprintln!("LEDGER could not write {}", p.display());
    }
}

/// Runs `f` on the door's part of the file under the process lock and writes it back when `f`
/// says it changed something.
fn edit<R>(st: &AppState, door: &str, f: impl FnOnce(&mut Door) -> (R, bool)) -> R {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut book = load(st);
    let d = book.entry(door.to_string()).or_default();
    let (out, changed) = f(d);
    if changed {
        let cut = now_ms().saturating_sub(KEEP_CLOSED_MS);
        d.items.retain(|i| i.is_open() || i.wait_slot || i.is_asked() || i.in_work() || i.closed_by.as_ref().is_none_or(|c| c.at >= cut));
        save(st, &book);
    }
    out
}

fn read<R>(st: &AppState, door: &str, f: impl FnOnce(&Door) -> R) -> R {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let book = load(st);
    f(&book.get(door).cloned().unwrap_or_default())
}

// ── reading a ROUTE block ──────────────────────────────────────────────────────────────────

/// One numbered line of a route.
#[derive(Clone, Debug, PartialEq)]
pub struct RouteLine {
    /// its number in the route (the split-off "MAIN itself" part of a line counts 100 more)
    pub n: usize,
    pub kind: String,
    pub text: String,
    pub target: String,
    /// sessions the line asks for (counted from its whole text, before it is clipped)
    pub need: u32,
}

/// Every place a `ROUTE —` header ends (a report may hold several: the LAST one that has items is the route).
fn headers(body: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = body[from..].find("ROUTE") {
        let at = from + i;
        let before_ok = body[..at].chars().next_back().is_none_or(|c| !c.is_alphanumeric());
        let rest = body[at + 5..].trim_start_matches(' ');
        if before_ok && (rest.starts_with('—') || rest.starts_with('–') || rest.starts_with("- ") || rest.starts_with(':')) {
            out.push(at + 5);
        }
        from = at + 5;
    }
    out
}

/// Does this report carry a `ROUTE —` block (a header and at least a first numbered item)?
pub fn has_route(body: &str) -> bool {
    !parse_route(body).is_empty()
}

/// Where `n. ` starts an item in `s` at or after `from` (a number at the start or after
/// whitespace, then `.` or `)` and a space).
fn marker(s: &str, n: usize, from: usize) -> Option<(usize, usize)> {
    let pat = n.to_string();
    let mut at = from;
    while let Some(i) = s[at..].find(&pat) {
        let i = at + i;
        let before_ok = i == 0 || s[..i].chars().next_back().is_some_and(|c| c.is_whitespace());
        let after = &s[i + pat.len()..];
        if before_ok && (after.starts_with(". ") || after.starts_with(") ")) {
            return Some((i, i + pat.len() + 2));
        }
        at = i + pat.len();
    }
    None
}

/// The items of the first `ROUTE —` block in a report body: its numbered lines in order, and a
/// `+N more` line as an item of its own. Reads the real multi-line body and the flattened one-line
/// form alike.
pub fn parse_route(body: &str) -> Vec<RouteLine> {
    parse_route_full(body).map(|(l, _)| l).unwrap_or_default()
}

/// How many characters of a report's body the event keeps (R1221-4): `base`, or more when a
/// `ROUTE —` block ends further on — the ledger reads the event's body, so the block must be
/// in it whole (a 36-line route cut at 2500 chars opened 19 items). Bounded by `cap`.
pub fn keep_chars(reply: &str, base: usize, cap: usize) -> usize {
    let t = reply.trim();
    match parse_route_full(t) {
        Some((_, end)) => t.get(..end).map_or(base, |h| h.chars().count()).clamp(base, cap.max(base)),
        None => base,
    }
}

/// How many characters of the one-line form of `body` the ROUTE block reaches (header to its last
/// line): the wake shows at least that much, whatever the usual cut is (eval 12-18).
pub fn route_head_chars(body: &str) -> usize {
    parse_route_full(body).map(|(_, end)| body[..end].split_whitespace().collect::<Vec<_>>().join(" ").chars().count()).unwrap_or(0)
}

/// The items of the last ROUTE block that has any, and the byte where that block ends.
fn parse_route_full(body: &str) -> Option<(Vec<RouteLine>, usize)> {
    headers(body).into_iter().rev().find_map(|h| parse_block(body, h))
}

fn parse_block(body: &str, h: usize) -> Option<(Vec<RouteLine>, usize)> {
    let rest = &body[h..];
    // the number 1 must come soon after the header line's own words
    let (_, mut pos) = marker(rest, 1, 0).filter(|(i, _)| *i < 400)?;
    let mut block_end = rest.len();
    let mut raws: Vec<(usize, String)> = Vec::new();
    let mut n = 1;
    loop {
        let next = marker(rest, n + 1, pos);
        let end = next.map(|(i, _)| i).unwrap_or(rest.len());
        let mut raw = rest[pos..end].to_string();
        if next.is_none() {
            // the last item ends at its line, and a `+N more` line may follow it
            if let Some(cut) = raw.find("\n\n") {
                raw.truncate(cut);
            }
            let mut lines = raw.split('\n');
            let first = lines.next().unwrap_or_default().to_string();
            let mut used = first.len();
            let mut tail: Vec<String> = Vec::new();
            for l in lines {
                if !l.trim().starts_with('+') {
                    break;
                }
                used += 1 + l.len();
                tail.push(l.trim().to_string());
            }
            block_end = pos + used;
            raws.push((n, first));
            raws.extend(tail.into_iter().map(|s| (n + 1, s)));
            break;
        }
        raws.push((n, raw));
        n += 1;
        pos = next.map(|(_, p)| p).unwrap_or(rest.len());
    }
    let mut out = Vec::new();
    for (n, raw) in raws {
        let raw = strip_ids(raw.trim().trim_matches('*').trim());
        // `+2 more: …` inside a flattened last item starts an item of its own
        let (main, more) = match find_more(raw) {
            Some(i) => (raw[..i].trim(), Some(raw[i..].trim())),
            None => (raw, None),
        };
        if !main.is_empty() {
            out.extend(lines_of(main, n));
        }
        if let Some(m) = more.filter(|m| !m.is_empty()) {
            out.push(RouteLine { n: n + 1, kind: "More".into(), text: clip(m, 200), target: String::new(), need: 1 });
        }
    }
    Some((out, h + block_end))
}

/// One route line (any embedded "Owner's call:" / "MAIN itself:" split off) as items.
fn lines_of(text: &str, n: usize) -> Vec<RouteLine> {
    split_embedded(text)
        .into_iter()
        .enumerate()
        .map(|(k, part)| {
            let mut l = line_of(&part);
            l.n = n + 100 * k;
            l.need = if matches!(l.kind.as_str(), "Broken" | "New" | "Other") { sessions_needed(&part) } else { 1 };
            l.text = clip(&l.text, 300);
            l
        })
        .collect()
}

/// The sessions a line asks for: every "N fix session(s)" in it ("5 fix sessions", "one more fix
/// session", "one fix session"), at least one. "(5 fixes)" is the same sessions said twice: not counted.
fn sessions_needed(text: &str) -> u32 {
    let w = tokens(text);
    let num = |t: &str| -> Option<u32> {
        t.parse::<u32>().ok().or(match t {
            "a" | "an" | "one" => Some(1),
            "two" => Some(2),
            "three" => Some(3),
            "four" => Some(4),
            "five" => Some(5),
            "six" => Some(6),
            "seven" => Some(7),
            "eight" => Some(8),
            "nine" => Some(9),
            "ten" => Some(10),
            _ => None,
        })
    };
    let mut total = 0;
    for i in 0..w.len() {
        if !matches!(w[i].as_str(), "session" | "sessions") || i == 0 || !matches!(w[i - 1].as_str(), "fix" | "build" | "research" | "lead") {
            continue;
        }
        // "<n> [more] fix session(s)"
        let mut j = i.saturating_sub(2);
        if i >= 3 && w[i - 2] == "more" {
            j = i - 3;
        }
        total += if i >= 2 { num(&w[j]).unwrap_or(1) } else { 1 };
    }
    total.max(1)
}

/// A line that already carries its ids (`[R1223-5] Broken — …`, `tag_route`) reads as the line itself.
fn strip_ids(s: &str) -> &str {
    let Some(rest) = s.strip_prefix('[') else { return s };
    let Some(end) = rest.find(']') else { return s };
    let inner = &rest[..end];
    let is_id = |w: &str| w.len() > 3 && (w.starts_with('R') || w.starts_with('r')) && w[1..].split_once('-').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && a.chars().chain(b.chars()).all(|c| c.is_ascii_digit()));
    if !inner.is_empty() && inner.split_whitespace().all(is_id) { rest[end + 1..].trim_start() } else { s }
}

/// R1223-8: the route a report carries, with each line's ledger id written into it (`8. [R1223-8]
/// Broken — …`; a `+N more` line names the ids it hides). `ids` = (the line's number, its id), from
/// `on_report`. 12-22 #8486: the route reached MAIN as plain lines 1–29, the `ROUTE open:` line showed
/// only the first ten ids, and MAIN numbered the rest by guess — its skips and its librarian facts
/// landed on the wrong items (R1222-52/53 swapped, 59–68 shifted). Lines already tagged stay as they are.
pub fn tag_route(body: &str, ids: &[(usize, String)]) -> String {
    let Some(h) = headers(body).into_iter().rev().find(|h| parse_block(body, *h).is_some()) else { return body.to_string() };
    let rest = &body[h..];
    let Some((_, mut pos)) = marker(rest, 1, 0) else { return body.to_string() };
    let ids_of = |pick: &dyn Fn(usize) -> bool| -> Vec<&str> {
        let mut v: Vec<(usize, &str)> = ids.iter().filter(|(k, _)| pick(*k % 100)).map(|(k, id)| (*k, id.as_str())).collect();
        v.sort_by_key(|(k, _)| (*k % 100, *k));
        v.dedup_by(|a, b| a.1 == b.1);
        v.into_iter().map(|(_, id)| id).collect()
    };
    let mut inserts: Vec<(usize, String)> = Vec::new();
    let mut n = 1;
    loop {
        // a numbered `6. +2 more: …` line is tagged with what it hides (below), not with one id
        let more_line = find_more(rest[pos..].trim_start()) == Some(0);
        let here = ids_of(&|k| k == n);
        if !more_line && !here.is_empty() && strip_ids(&rest[pos..]).len() == rest[pos..].len() {
            inserts.push((h + pos, format!("[{}] ", here.join(" "))));
        }
        match marker(rest, n + 1, pos) {
            Some((_, p)) => {
                n += 1;
                pos = p;
            }
            None => break,
        }
    }
    // the last line's `+N more`: the ids of the lines it hides
    let last = &rest[pos..];
    let last = last.find("\n\n").map_or(last, |c| &last[..c]);
    // (a `+N more` on a line of its own after the last item: `\n` → ` `, same bytes)
    if let Some(i) = find_more(&last.replace('\n', " ")) {
        let digits = last[i + 1..].bytes().take_while(u8::is_ascii_digit).count();
        let after = &last[i + 1 + digits..];
        let at = i + 1 + digits + (after.len() - after.trim_start().len()) + "more".len();
        let first_hidden = if last[..i].trim().is_empty() { n } else { n + 1 };
        let hidden = ids_of(&|k| k >= first_hidden);
        if !hidden.is_empty() && !last[at..].trim_start().starts_with("[R") {
            inserts.push((h + pos + at, format!(" [{}]", hidden.join(" "))));
        }
    }
    let mut out = body.to_string();
    for (at, s) in inserts.into_iter().rev() {
        out.insert_str(at, &s);
    }
    out
}

fn find_more(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'+' && (i == 0 || b[i - 1] == b' ') {
            let digits = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
            if digits > 0 && s[i + 1 + digits..].trim_start().starts_with("more") {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

/// "New — one pitch …; MAIN itself: store the owner rulings" and "Broken — … one fix session.
/// Owner's call: Wi-Fi or Ethernet" are two items each (a part may hold both).
fn split_embedded(s: &str) -> Vec<String> {
    const MARKS: [&str; 4] = ["MAIN itself:", "MAIN itself —", "Owner's call:", "Owner’s call:"];
    // R1230-22: a label the line quotes ("treat \"Owner's call: …?\" lines as questions") starts no item of its own
    let quoted = |i: usize| s[..i].matches('"').count() % 2 == 1 || s[..i].matches('“').count() > s[..i].matches('”').count();
    let at = MARKS.iter().flat_map(|m| s.match_indices(m)).map(|(i, _)| i).filter(|i| *i > 0 && !quoted(*i)).min();
    match at {
        Some(i) => {
            let head = s[..i].trim().trim_end_matches(['-', ';', ' ', '.']).trim();
            let head = if head.is_empty() { s[..i].trim() } else { head };
            let mut out = vec![head.to_string()];
            out.extend(split_embedded(s[i..].trim()));
            out
        }
        None => vec![s.to_string()],
    }
}

fn line_of(s: &str) -> RouteLine {
    let s = s.trim();
    let low = s.to_lowercase();
    let kind_of = |head: &str| -> Option<&'static str> {
        let h = head.trim().trim_matches('*').to_lowercase();
        if h.starts_with("broken") {
            Some("Broken")
        } else if h.starts_with("new") {
            Some("New")
        } else if h.starts_with("owner") {
            Some("Owner's call")
        } else if h.starts_with("main itself") || h == "main" {
            Some("MAIN itself")
        } else {
            None
        }
    };
    // "MAIN itself: store …" / "Owner's call: Wi-Fi or Ethernet" (a colon, no dash)
    if low.starts_with("main itself") {
        let text = s["main itself".len()..].trim_start_matches([':', '—', '–', '-', ' ']).trim();
        return RouteLine { n: 0, kind: "MAIN itself".into(), text: text.to_string(), target: String::new(), need: 1 };
    }
    for pre in ["owner's call:", "owner’s call:"] {
        if low.starts_with(pre) {
            let text = s[pre.len()..].trim();
            return RouteLine { n: 0, kind: "Owner's call".into(), text: text.to_string(), target: "the owner".into(), need: 1 };
        }
    }
    let seps = [" — ", " – ", " - "];
    let first = seps.iter().filter_map(|p| s.find(p).map(|i| (i, p.len()))).min_by_key(|(i, _)| *i);
    let Some((i, l)) = first else { return RouteLine { n: 0, kind: "Other".into(), text: s.to_string(), target: String::new(), need: 1 } };
    let Some(kind) = kind_of(&s[..i]) else { return RouteLine { n: 0, kind: "Other".into(), text: s.to_string(), target: String::new(), need: 1 } };
    let rest = s[i + l..].trim();
    // the target is what follows the LAST dash ("… — one fix session")
    let last = seps.iter().filter_map(|p| rest.rfind(p).map(|i| (i, p.len()))).max_by_key(|(i, _)| *i);
    match last {
        Some((j, l)) => RouteLine { n: 0, kind: kind.into(), text: rest[..j].trim().to_string(), target: rest[j + l..].trim().to_string(), need: 1 },
        None => RouteLine { n: 0, kind: kind.into(), text: rest.to_string(), target: String::new(), need: 1 },
    }
}

// ── words ──────────────────────────────────────────────────────────────────────────────────

fn tokens(s: &str) -> Vec<String> {
    s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect()
}

fn norm(s: &str) -> String {
    tokens(s).join(" ")
}

/// Nearly the same words (Jaccard ≥ 0.8).
fn same_text(a: &str, b: &str) -> bool {
    let (x, y): (HashSet<String>, HashSet<String>) = (tokens(a).into_iter().collect(), tokens(b).into_iter().collect());
    if x.is_empty() || y.is_empty() {
        return false;
    }
    let both = x.intersection(&y).count() as f64;
    both / (x.union(&y).count() as f64) >= 0.8
}

/// A brief or message that carries the item's own words: at least 4 words, 80 % of them present.
fn quotes(brief: &str, text: &str) -> bool {
    let want = tokens(text);
    if want.len() < 4 {
        return false;
    }
    let have: HashSet<String> = tokens(brief).into_iter().collect();
    let hit = want.iter().filter(|w| have.contains(*w)).count();
    hit as f64 >= 0.8 * want.len() as f64
}

/// R1229-8: how many words in a row make a text carry an idea's own words.
const IDEA_RUN: usize = 6;

/// R1229-8/10: the idea's words that `brief` carries: the first run of `IDEA_RUN` of them in a row (all of them, four
/// at least, for a shorter idea), as far as it goes. `quotes` counted words strewn over the brief: R1228-27, twenty
/// words of which 17 are "main", "session", "report" and the like, matched 123 of 596 briefs that were not about it.
/// Two of the run must tell something (four letters at least, no filler): "only on the owner's own" and "to the session that made it" stand in any brief.
fn idea_run(brief: &str, text: &str) -> Option<String> {
    let (want, have) = (tokens(text), tokens(brief));
    let n = want.len().min(IDEA_RUN);
    if n < 4 {
        return None;
    }
    (0..=want.len() - n).find_map(|a| {
        let b = have.windows(n).position(|w| w == &want[a..a + n]).filter(|_| content_words(&want[a..a + n].join(" ")).iter().filter(|w| w.chars().count() > 3).count() >= 2)?;
        let more = want[a + n..].iter().zip(&have[b + n..]).take_while(|(x, y)| x == y).count();
        Some(want[a..a + n + more].join(" "))
    })
}

/// `R1217-2` named in `text` (not a prefix of `R1217-21`).
fn mentions_id(text: &str, id: &str) -> bool {
    let (low, id) = (text.to_lowercase(), id.to_lowercase());
    let mut from = 0;
    while let Some(i) = low[from..].find(&id) {
        let at = from + i;
        let end = at + id.len();
        let before_ok = low[..at].chars().next_back().is_none_or(|c| !c.is_alphanumeric());
        let after_ok = low[end..].chars().next().is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        from = end;
    }
    false
}

fn mmdd(ms: u64) -> String {
    // `2026-12-17 07:45 CET`
    let t = crate::provider::local_time(ms);
    match (t.get(5..7), t.get(8..10)) {
        (Some(m), Some(d)) => format!("{m}{d}"),
        _ => "0000".into(),
    }
}

fn next_id(d: &mut Door, ms: u64) -> String {
    let day = mmdd(ms);
    let n = d.seq.entry(day.clone()).or_insert(0);
    *n += 1;
    format!("R{day}-{n}")
}

// ── the linked report's own list ───────────────────────────────────────────────────────

/// The last "What MAIN should pass on" list of a report file (an evaluation's .md): its top-level
/// numbered items, each with its sub-bullets, as route lines. A `+N more` line in the wake points
/// here; the lines it hides are these.
pub fn parse_md_route(md: &str) -> Vec<RouteLine> {
    let low = md.to_lowercase();
    let key = "what main should pass on";
    let mut ends: Vec<usize> = low.match_indices(key).map(|(i, _)| i + key.len()).collect();
    ends.reverse();
    for from in ends {
        let items = md_items(&md[from..]);
        if !items.is_empty() {
            let mut out = Vec::new();
            for (n, text) in items {
                out.extend(lines_of(&text, n));
            }
            return out;
        }
    }
    Vec::new()
}

/// Top-level numbered items (`1. …` at column 0) after a heading, up to the first prose line or `#` heading.
fn md_items(after: &str) -> Vec<(usize, String)> {
    let mut items: Vec<(usize, String)> = Vec::new();
    let mut started = false;
    let mut lines = after.lines().skip(1).peekable(); // the rest of the heading's own line is no item
    while let Some(line) = lines.next() {
        let top = line.trim_end();
        let num = top.split_once(". ").filter(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())).map(|(n, r)| (n.parse::<usize>().unwrap_or(0), r));
        if let Some((n, rest)) = num {
            started = true;
            items.push((n, rest.to_string()));
            continue;
        }
        if top.trim().is_empty() {
            // a blank line inside an item: the next line decides (indented = still the item)
            if started && lines.peek().is_some_and(|l| l.starts_with(' ') || l.starts_with('\t')) {
                continue;
            }
            if started && lines.peek().is_some_and(|l| l.split_once(". ").is_some_and(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))) {
                continue;
            }
            if started {
                break;
            }
            continue;
        }
        if !started {
            if top.starts_with('#') {
                break;
            }
            continue; // the lead-in line ("Final … (all research in):")
        }
        if top.starts_with('#') || !(top.starts_with(' ') || top.starts_with('\t')) {
            break;
        }
        if let Some(last) = items.last_mut() {
            last.1.push(' ');
            last.1.push_str(top.trim().trim_start_matches(['-', '*']).trim());
        }
    }
    for (_, t) in items.iter_mut() {
        *t = t.replace("**", "").replace('`', "");
    }
    items
}

/// The report file an event links (`/api/artifact/<name>.md`), read from this root's artifact folders.
fn linked_md(st: &AppState, ev: &Value) -> Option<String> {
    let link = ev["links"].as_array()?.iter().filter_map(Value::as_str).find(|l| l.split('?').next().is_some_and(|p| p.ends_with(".md")))?;
    let name = link.split('?').next()?.rsplit('/').next()?;
    if !crate::files::safe_artifact_name(name) {
        return None;
    }
    crate::files::artifact_dirs(st, ev["from"].as_str()).into_iter().find_map(|d| std::fs::read_to_string(d.join(name)).ok())
}

// ── filing ─────────────────────────────────────────────────────────────────────────────────

fn is_alert_text(t: &str) -> bool {
    t.trim_start().to_lowercase().starts_with("[trunk alert]")
}

/// How long a repeat of an alert still joins it (an alert whose recovery was never posted must
/// not swallow next week's outage).
pub(crate) const ALERT_MERGE_MS: u64 = 24 * 3_600_000;

/// R1222-45: the alert `later` repeats the alert `earlier` — the same words, or, for a line about a
/// state that still holds (its subject ends in "since": "… the trunk is not answering since 03:50
/// (…)"), the same automation key whatever its numbers. 12-22 night: one VPS outage, each 5-minute
/// watcher run said a later "since", and each opened a tell-the-owner item (R1222-1…40).
pub(crate) fn alert_repeats(earlier: &str, later: &str) -> bool {
    let (a, b) = (earlier.trim(), later.trim());
    if a == b {
        return true;
    }
    let key = crate::tree::automation_key_of(a);
    key.ends_with(" since") && key == crate::tree::automation_key_of(b)
}

/// The line says an outage is over ("[trunk alert] the trunk answers again (…)").
pub(crate) fn is_recovery_text(t: &str) -> bool {
    is_alert_text(t) && t.to_lowercase().contains("answers again")
}

/// A report reached the door: its ROUTE block opens items, a trunk alert opens an alert.
/// Called from `tree::deliver` for a coordinator. Returns each route line's number with its id
/// (`tag_route` writes them into the body MAIN reads, R1223-8); an alert: none.
///
/// Every report with a ROUTE is read, and it REPLACES its session's open items (eval 12-18: a
/// later, fuller route from the same session is the route; the earlier draft's open items are
/// closed as replaced). A `+N more` line is read from the linked .md's last list.
pub fn on_report(st: &AppState, door: &str, ev: &Value) -> Vec<(usize, String)> {
    let from = ev["from"].as_str().unwrap_or_default();
    let body = ev["body"].as_str().filter(|b| !b.is_empty()).or(ev["title"].as_str()).unwrap_or_default();
    let event = ev["id"].as_str().unwrap_or_default().to_string();
    let now = now_ms();
    if from == "external" {
        if !is_alert_text(body) {
            return Vec::new();
        }
        if is_recovery_text(body) {
            // the outage the alert told of is over: annotate it, never close it. A told (closed)
            // alert is annotated too: a repeat after the recovery is a new outage (R1222-45)
            edit(st, door, |d| {
                let mut any = false;
                for i in d.items.iter_mut().filter(|i| i.is_alert() && i.recovered_at.is_none()) {
                    let l = i.text.to_lowercase();
                    if l.contains("not answering") || l.contains("went down") || l.contains("stayed down") {
                        i.recovered_at = Some(now);
                        any = true;
                    }
                }
                ((), any)
            });
            return Vec::new();
        }
        let text = clip(body.trim(), 300);
        edit(st, door, |d| {
            // R1222-45: a repeat of an alert that has not recovered is that alert — open, told or
            // skipped, it is one item; never a second tell-the-owner
            if d.items.iter().any(|i| i.is_alert() && i.recovered_at.is_none() && now.saturating_sub(i.opened_at) < ALERT_MERGE_MS && alert_repeats(&i.text, &text)) {
                return ((), false);
            }
            let id = next_id(d, now);
            d.items.push(Item {
                id,
                kind: "Alert".into(),
                text,
                target: "tell the owner".into(),
                source: "external".into(),
                source_title: "trunk alert".into(),
                event,
                opened_at: now,
                state: "open".into(),
                need: 1,
                ..Default::default()
            });
            ((), true)
        });
        return Vec::new();
    }
    let mut lines = parse_route(body);
    if lines.is_empty() {
        return Vec::new();
    }
    // "+N more: see the report": the hidden lines are the linked report's own last list
    if lines.iter().any(|l| l.kind == "More") {
        let full = linked_md(st, ev).map(|md| parse_md_route(&md)).unwrap_or_default();
        if !full.is_empty() {
            lines = full;
        }
    }
    let title = ev["title"].as_str().unwrap_or_default().to_string();
    let report = ev["links"].as_array().and_then(|l| l.first()).and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("session_read id={from}"));
    edit(st, door, |d| {
        let mut changed = false;
        let mut kept: Vec<String> = Vec::new();
        let mut tags: Vec<(usize, String)> = Vec::new();
        for l in lines {
            // the same item said again: update it while open, never open it twice. The same words,
            // or nearly the same words at the same place in the route
            let same = |i: &Item| i.source == from && !i.is_alert() && (norm(&i.text) == norm(&l.text) || (i.n == l.n && same_text(&i.text, &l.text)));
            if let Some(i) = d.items.iter_mut().find(|i| same(i)) {
                if i.is_open() && (i.text != l.text || i.kind != l.kind || i.target != l.target || i.need != l.need.max(1)) {
                    (i.text, i.kind, i.target, i.need) = (l.text.clone(), l.kind.clone(), l.target.clone(), l.need.max(1));
                    changed = true;
                }
                kept.push(i.id.clone());
                tags.push((l.n, i.id.clone()));
                continue;
            }
            let id = next_id(d, now);
            let target = if l.kind == "More" { report.clone() } else { l.target.clone() };
            kept.push(id.clone());
            tags.push((l.n, id.clone()));
            d.items.push(Item {
                id,
                kind: l.kind,
                text: l.text,
                n: l.n,
                need: l.need.max(1),
                target,
                source: from.to_string(),
                source_title: title.clone(),
                event: event.clone(),
                opened_at: now,
                state: "open".into(),
                ..Default::default()
            });
            changed = true;
        }
        // the route replaces what the same session left open before
        for i in d.items.iter_mut().filter(|i| i.is_open() && i.source == from && !i.is_alert() && !kept.contains(&i.id)) {
            i.state = "closed".into();
            i.closed_by = Some(ClosedBy { how: "replaced".into(), reason: Some(format!("the route of {event} replaces it")), at: now, ..Default::default() });
            changed = true;
        }
        (tags, changed)
    })
}

/// The events a MAIN turn (message `msg_id`) carried: an alert among them is told in that turn.
/// An alert an earlier turn carried and did not answer (it replied `(quiet)`) is in front of MAIN
/// again in this turn's ROUTE line: this turn carries it too. So is every open Owner's call: the
/// line puts it in front of MAIN in every turn, and a reply that asks it closes it.
pub fn carried(st: &AppState, door: &str, event_ids: &[String], msg_id: &str) {
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.is_open()) {
            if (i.is_alert() && (event_ids.contains(&i.event) || i.carried_by.is_some())) || i.kind == "Owner's call" || i.asks_tell() {
                i.carried_by = Some(msg_id.to_string());
                any = true;
            }
            // R1219-7: the turn that carries a route's report owes its items
            if !i.is_alert() && !i.event.is_empty() && event_ids.contains(&i.event) && i.turn.as_deref() != Some(msg_id) {
                i.turn = Some(msg_id.to_string());
                any = true;
            }
        }
        ((), any)
    });
}

/// R1223-14: the brain wrote these alerts' lines into the door's chat itself (`tree::post_alert_lines`,
/// message `msg_id`): their items are told — answered by that message, no model turn needed.
pub fn alerts_told(st: &AppState, door: &str, event_ids: &[String], msg_id: &str) {
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.is_open() && i.is_alert() && event_ids.contains(&i.event)) {
            i.carried_by = Some(msg_id.to_string());
            i.state = "closed".into();
            i.closed_by = Some(ClosedBy { how: "answered".into(), at: now, ..Default::default() });
            any = true;
        }
        ((), any)
    });
}

/// A MAIN turn ended with `reply`. The alerts it carried are answered, and the Owner's calls it
/// carried are asked, when the reply is visible (not `(quiet)`, not empty) — an Owner's call only
/// when the reply names its id or one `?` sentence of it carries half its words (`asks_call`, R1224-6: a
/// reply about something else does not ask it).
pub fn turn_ended(st: &AppState, door: &str, turn_id: &str, reply: &str) {
    let visible = !(reply.trim().is_empty() || crate::is_quiet(reply));
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut() {
            // R1223-9: a tell-the-owner item closes from the reply's own words; one skipped in this turn
            // that the reply does not say is open again (the skip's "told in this reply" is no telling)
            if i.asks_tell() && (i.tell_check || (i.is_open() && i.carried_by.as_deref() == Some(turn_id))) {
                if visible && tells(reply, &i.tell_words()) {
                    let reason = if i.tell_check { i.closed_by.as_ref().and_then(|c| c.reason.clone()) } else { None };
                    i.state = "closed".into();
                    i.closed_by = Some(ClosedBy { how: "told".into(), reason, at: now, ..Default::default() });
                    i.tell_check = false;
                    any = true;
                } else if i.tell_check {
                    i.state = "open".into();
                    i.closed_by = None;
                    i.tell_check = false;
                    any = true;
                }
                continue;
            }
            if !visible || !i.is_open() || i.carried_by.as_deref() != Some(turn_id) {
                continue;
            }
            let how = if i.is_alert() {
                "answered"
            } else if i.kind == "Owner's call" && asks_call(reply, &i.id, &i.text) {
                "asked"
            } else {
                continue;
            };
            i.state = "closed".into();
            i.closed_by = Some(ClosedBy { how: how.into(), at: now, ..Default::default() });
            any = true;
        }
        ((), any)
    });
}

/// R1223-17: the owner's own turn at the door (not a session's, a script's or another root's). An
/// Owner's call that was put to the owner closes as answered when the owner's words name its id or
/// carry enough of its words in one sentence (`answers_call`, R1224-7: the rule that says MAIN asked it). Before, an
/// asked call stayed "put to the owner" for ever, and the roll-up listed it as waiting.
pub fn owner_said(st: &AppState, door: &str, text: &str) {
    if text.trim().is_empty() {
        return;
    }
    let now = now_ms();
    let page = |name: &str| page_text(st, door, name);
    edit(st, door, |d| {
        // R1230-10: his yes to a pitch is kept
        let mut any = d.keep_verdicts(text, now, page);
        for i in d.items.iter_mut().filter(|i| i.kind == "Owner's call" && i.closed_by.as_ref().is_some_and(|c| c.how == "asked")) {
            if answers_call(text, &i.id, &i.text) {
                i.closed_by = Some(ClosedBy { how: "answered".into(), reason: Some(format!("the owner: {}", clip(text.trim(), 80))), at: now, ..Default::default() });
                any = true;
            }
        }
        ((), any)
    });
}

/// What a few words of the owner say to a pitch: yes, no, or neither ("not yet", a question, a thought).
/// "ok" is a yes, and so are his typos of it; "yes, I think …" is an opinion and "yes but what is new?" a question,
/// as `ask_turn::kind` reads them.
pub(crate) fn verdict(said: &str) -> Option<bool> {
    let w = crate::ask_turn::words(said);
    let first = w.iter().map(String::as_str).find(|x| !matches!(*x, "and" | "also" | "then" | "so" | "to"))?;
    if said.trim_end().ends_with('?') || w.windows(2).any(|p| p[0] == "not" && matches!(p[1].as_str(), "yet" | "now" | "sure")) || w.iter().any(|x| matches!(x.as_str(), "later" | "wait" | "hold")) {
        return None;
    }
    if matches!(first, "no" | "nope" | "drop" | "skip" | "cancel" | "never" | "dont") {
        // "dont know", "no idea", "no problem" take nothing back
        if w.windows(2).any(|p| matches!((p[0].as_str(), p[1].as_str()), ("dont", "know" | "understand" | "remember") | ("no", "idea" | "problem" | "worries"))) {
            return None;
        }
        return Some(false);
    }
    if matches!(first, "yes" | "yep" | "yeah" | "yea" | "ok" | "okay" | "approved" | "ysa" | "yse" | "ues") {
        let rest: Vec<&str> = w.iter().map(String::as_str).skip_while(|x| *x != first).skip(1).collect();
        return (crate::ask_turn::kind(&format!("yes {}", rest.join(" "))) == crate::ask_turn::Kind::Order).then_some(true);
    }
    None
}

/// The route ids in the section of a pitch page that stands under point `n` (`data-comment="n"`).
fn point_ids(page: &str, n: &str) -> Vec<String> {
    let Some(part) = crate::points::section(page, n) else { return Vec::new() };
    let mut ids: Vec<String> = Vec::new();
    for w in part.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-')) {
        if w.strip_prefix('R').and_then(|r| r.split_once('-')).is_some_and(|(d, k)| d.len() == 4 && !k.is_empty() && d.bytes().chain(k.bytes()).all(|b| b.is_ascii_digit())) {
            ids.push(w.to_string());
        }
    }
    ids
}

/// R1230-10: the pitches a message of the owner says yes or no to, as `(id, yes, his words)`. Two forms, both his own
/// words on one idea, so nothing is guessed:
/// - the comments he sends back from a pitch page ("Comments on /api/artifact/<page>", "Point 1: yes", "Point 12: ok"):
///   the idea is the last New item its point names (a point may mention others before it);
/// - a clause that names the id ("R1229-26 ok, R1229-31 no"). Ids with no verdict of their own take the one before
///   ("yes to R1229-26 and R1229-29").
fn verdicts(said: &str, page: impl Fn(&str) -> Option<String>, is_new: impl Fn(&str) -> bool) -> Vec<(String, bool, String)> {
    let mut out: Vec<(String, bool, String)> = Vec::new();
    if let Some((name, points)) = crate::points::comments(said) {
        let html = page(name).unwrap_or_default();
        for (n, words) in points {
            if let (Some(yes), Some(id)) = (verdict(&words), point_ids(&html, &n).into_iter().rfind(|i| is_new(i))) {
                out.push((id, yes, words));
            }
        }
        return out;
    }
    for (s, asks) in sentences(&crate::ask_turn::bare(said)) {
        if asks {
            continue;
        }
        let mut last: Option<bool> = None;
        for c in s.split([',', ';']).flat_map(|c| c.split(" but ")) {
            let ids: Vec<String> = ids_in(c).into_iter().filter(|i| is_new(i)).collect();
            // his words without the ids: "R1229-26 ok", "yes to R1229-26"
            let rest = c.split_whitespace().filter(|w| ids_in(w).is_empty()).collect::<Vec<_>>().join(" ");
            last = verdict(&rest).or(if crate::ask_turn::words(&rest).iter().all(|w| w == "and") { last } else { None });
            if let Some(yes) = last {
                out.extend(ids.into_iter().map(|i| (i, yes, s.trim().to_string())));
            }
        }
    }
    out
}

impl Door {
    /// Keeps what a message of his, sent at `at`, says yes or no to.
    fn keep_verdicts(&mut self, said: &str, at: u64, page: impl Fn(&str) -> Option<String>) -> bool {
        let is_new = |id: &str| self.items.iter().any(|i| i.kind == "New" && i.id.eq_ignore_ascii_case(id) && i.opened_at <= at);
        let mut any = false;
        for (id, yes, words) in verdicts(said, page, is_new) {
            let Some(i) = self.items.iter_mut().find(|i| i.id.eq_ignore_ascii_case(&id)) else { continue };
            if yes {
                any |= i.approve(&words, at);
            } else if i.awaits_builder() {
                // his no takes his yes back
                i.approved = None;
                i.wait_slot = false;
                i.state = "skipped".into();
                i.closed_by = Some(ClosedBy { how: "skipped".into(), reason: Some(format!("the owner: {}", clip(&words, 80))), at, ..Default::default() });
                any = true;
            }
        }
        any
    }
}

impl Item {
    /// The owner said yes: it waits for a builder, whatever its pitch was (handed to a review, skipped at the cap).
    /// One that is over ("live") or approved already stays as it is.
    fn approve(&mut self, words: &str, at: u64) -> bool {
        if self.approved.is_some() || self.state == "closed" {
            return false;
        }
        self.approved = Some(Approval { words: clip(words, 200), at, pitched: std::mem::take(&mut self.sessions) });
        self.state = "open".into();
        self.closed_by = None;
        self.wait_slot = false;
        self.turn = None;
        true
    }
    /// " — the owner said yes 12-29 08:03 (\"ok\")", for a line that lists it.
    fn yes_note(&self) -> String {
        self.approved.as_ref().map(|a| format!(" — the owner said yes {} (\"{}\")", crate::usage::short_time(a.at), clip(&a.words, 40))).unwrap_or_default()
    }
}

/// When the owner wrote `quote` as an answer to the idea `i`: his message holds the quote and names the idea (its id or
/// its words), or it follows a reply of MAIN that does.
pub(crate) fn his_answer_to(messages: &[Value], quote: &str, i: &Item) -> Option<u64> {
    let mut reply = String::new();
    for m in messages {
        if m["info"]["role"] == "assistant" && m["info"]["summary"] != true {
            let t = crate::message_text(m);
            if !t.trim().is_empty() && !crate::is_quiet(&t) {
                reply = t;
            }
        } else if crate::asks::is_owner_turn(m) && crate::tree::owner_said_exactly(std::slice::from_ref(m), quote, i.opened_at) {
            if names_call(&crate::message_text(m), &i.id, &i.text) || names_call(&reply, &i.id, &i.text) {
                return m["info"]["time"]["created"].as_u64();
            }
        }
    }
    None
}

/// A page of the owner's artifacts, by its name.
pub(crate) fn page_text(st: &AppState, door: &str, name: &str) -> Option<String> {
    if !crate::files::safe_artifact_name(name) {
        return None;
    }
    crate::files::artifact_dirs(st, Some(door)).iter().find_map(|d| std::fs::read_to_string(d.join(name)).ok())
}

/// R1230-10: his yes from before it was kept (12-29 08:03: nine points approved on a page, none of them stored). Read
/// once per door, from the messages it still holds, oldest first.
pub fn read_past_yes(st: &AppState, door: &str) {
    if read(st, door, |d| d.past_yes_read || d.items.is_empty()) {
        return;
    }
    let his: Vec<(u64, String)> = st
        .sessions
        .lock()
        .unwrap()
        .get(door)
        .map(|s| s.messages.iter().filter(|m| crate::asks::is_owner_turn(m)).map(|m| (m["info"]["time"]["created"].as_u64().unwrap_or(0), crate::message_text(m))).collect())
        .unwrap_or_default();
    let dirs = |name: &str| page_text(st, door, name);
    edit(st, door, |d| {
        for (at, said) in &his {
            d.keep_verdicts(said, *at, dirs);
        }
        d.past_yes_read = true;
        ((), true)
    });
}

/// R1225-19: `route_answered <id> <quote>` — MAIN records the owner's answer to an Owner's call, which no word
/// rule can link (12-24 09:58, #8716: "I never said duplex was ready and should be deployed" answered R1224-1
/// in meaning, 0 of its 2 content words). The quote must be his own words, word for word, from a message he
/// wrote after the call was put to him (after it was opened, if it never was) — a session's report, a relay
/// or MAIN's own paraphrase answers nothing (`tree::owner_wrote`: owner turns only).
pub fn answered(st: &AppState, door: &str, id: &str, quote: &str) -> Result<String, String> {
    let id = id.trim();
    let quote = quote.trim().trim_matches(['"', '“', '”', '«', '»', '\'']).trim();
    if id.is_empty() || quote.is_empty() {
        return Err("route_answered needs the Owner's call's id (R1224-1) and the owner's own words that answer it, quoted word for word".into());
    }
    let his: Vec<Value> = st.sessions.lock().unwrap().get(door).map(|s| s.messages.clone()).unwrap_or_default();
    let now = now_ms();
    edit(st, door, |d| {
        let Some(i) = d.items.iter_mut().find(|i| i.id.eq_ignore_ascii_case(id)) else {
            let calls: Vec<String> = d.items.iter().filter(|i| i.is_asked() || (i.is_open() && i.kind == "Owner's call")).map(|i| i.id.clone()).collect();
            return (Err(format!("no ledger item {id}; Owner's calls waiting: {}", if calls.is_empty() { "none".into() } else { calls.join(", ") })), false);
        };
        // R1230-10: his yes to a pitch, said in the chat: the quote must be his, say yes, and answer this very idea
        if i.is_pitch() {
            let yes = verdict(quote) == Some(true) || crate::go_guard::says_go(quote);
            let Some(at) = his_answer_to(&his, quote, i).filter(|_| yes) else {
                return (
                    Err(format!(
                        "not recorded: {} is an idea, and \"{}\" is not the owner's own yes to it. route_answered needs his words, word for word, from a message he wrote after {} that names {} or answers your message about it.",
                        i.id,
                        clip(quote, 120),
                        crate::usage::short_time(i.opened_at),
                        i.id
                    )),
                    false,
                );
            };
            i.approve(quote, at);
            return (Ok(format!("recorded: the owner said yes to {}: \"{}\" — start a building session with {} in the brief", i.id, clip(quote, 120), i.id)), true);
        }
        if i.kind != "Owner's call" {
            return (Err(format!("{} is a {} item, not an Owner's call: route_answered records the owner's answer to a question put to him", i.id, i.kind)), false);
        }
        let since = if i.is_asked() {
            i.closed_by.as_ref().map_or(0, |c| c.at)
        } else if i.is_open() {
            i.opened_at
        } else {
            let how = i.closed_by.as_ref().map_or(i.state.as_str(), |c| c.how.as_str());
            return (Err(format!("{} is already {how} — nothing to record", i.id)), false);
        };
        let q = quote.replace('"', "'");
        // R1227-28: `owner_wrote` takes any five of his words in a row as his; an answer is his from its first word to its last
        if !crate::tree::owner_wrote(&his, &format!("\"{q}\""), since) || !crate::tree::owner_said_exactly(&his, &q, since) {
            return (
                Err(format!(
                    "not recorded: \"{}\" is not the owner's own words from a message he wrote after {} ({}). route_answered needs a quote, word for word (three words or more, or a whole short message), of the owner himself, from a sentence that answers — never one that asks, a session's report, a relay or your paraphrase. If he has not answered, it keeps waiting: never ask it again.",
                    clip(quote, 120),
                    if i.is_asked() { "it was put to him" } else { "it was opened" },
                    crate::usage::short_time(since)
                )),
                false,
            );
        }
        i.state = "closed".into();
        i.closed_by = Some(ClosedBy { how: "answered".into(), reason: Some(format!("the owner: {}", clip(quote, 80))), at: now, ..Default::default() });
        (Ok(format!("recorded: {} is answered by the owner: \"{}\"", i.id, clip(quote, 120))), true)
    })
}

/// Words that say nothing about WHICH question it is: grammar words and the route's own
/// vocabulary. R1221-5: R1220-1 was closed as "asked" on `has, and, are, the` — two shared
/// filler words are no question asked.
const FILLER: &[&str] = &[
    "the", "and", "are", "has", "had", "have", "was", "were", "been", "being", "its", "his", "her", "our", "your", "you", "they", "them", "their", "this", "that", "these", "those",
    "with", "without", "from", "into", "onto", "for", "but", "not", "nor", "yet", "all", "any", "can", "could", "would", "should", "will", "shall", "may", "might", "must", "does", "did",
    "done", "get", "got", "let", "who", "whom", "what", "which", "when", "where", "why", "how", "than", "then", "there", "here", "also", "only", "just", "more", "most", "some", "such",
    "each", "every", "other", "else", "now", "off", "out", "over", "under", "about", "after", "before", "again", "still", "very", "too", "one", "two", "per", "via", "see", "say", "said",
    "since", "owner", "owners", "main", "session", "sessions", "route", "item", "items", "ask", "asked", "once", "call", "calls", "need", "needs", "want", "wants", "like", "make", "made",
];

/// The words of `text` that tell one question from another: 3+ letters, not filler.
fn content_words(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    tokens(text).into_iter().filter(|w| w.chars().count() >= 3 && !FILLER.contains(&w.as_str()) && seen.insert(w.clone())).collect()
}

/// Words in every deploy / build question: they tell no Owner's call from another (R1224-6: R1223-21, "a deploy
/// of new work you already said yes to: does it need a second yes from you, or ship on your build go?", was
/// closed as asked by #8600 on `deploy, new, work, yes` — "merge and deploy", "four new coordinator rules", a
/// quoted "thor work session", "your one yes").
const GENERIC: &[&str] = &["yes", "new", "deploy", "work", "build", "ship", "release", "merge", "fix", "now"];

/// A real match: half the item's CONTENT words (not filler, not `GENERIC`) are in `have` — three at least,
/// or all of them when it has fewer, and never fewer than two (a one-word item is asked by its id).
fn shares_words(have: &HashSet<String>, text: &str) -> bool {
    let words: Vec<String> = content_words(text).into_iter().filter(|w| !GENERIC.contains(&w.as_str())).collect();
    let hit = words.iter().filter(|w| have.contains(*w)).count();
    hit >= 2 && hit >= words.len().min(3) && hit * 2 >= words.len()
}

/// The sentences of `text`, each with whether it ends in `?` (a `.` ends a sentence only before a space or the
/// end: "z.ai" is one word).
fn sentences(text: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        cur.push(c);
        let ends = match c {
            '?' | '!' | '\n' | ';' => true,
            '.' => chars.peek().is_none_or(|n| n.is_whitespace()),
            _ => false,
        };
        if ends {
            out.push((std::mem::take(&mut cur), c == '?'));
        }
    }
    if !cur.trim().is_empty() {
        out.push((cur, false));
    }
    out
}

/// R1224-6: does `reply` ASK the Owner's call `id` / `text`? It names the id, or one sentence of it that ends
/// in `?` carries the call's words (`shares_words`). Words strewn over a reply that asks nothing are no ask.
fn asks_call(reply: &str, id: &str, text: &str) -> bool {
    mentions_id(reply, id) || sentences(reply).iter().any(|(q, ask)| *ask && shares_words(&tokens(q).into_iter().collect(), text))
}

/// R1224-7: do the owner's words ANSWER the Owner's call `id` / `text`? The same rule as `asks_call` — its id,
/// or one sentence that carries the call's own words (`GENERIC` ones count for nothing) — but an answer
/// names ONE of the options the call offered ("move omarchy to Ethernet" for "…move omarchy to Ethernet, or
/// the router's 5 GHz to channels 36–48?"), so a third of the call's words do, three at least (all when it
/// has fewer), and it needs no `?`. "yes … deploy … new work" answers nothing.
///
/// R1227-28: a third of its words, strewn, closed R1221-10 (thor's login) on his order for a new root, which
/// happened to speak of a login, claude and the mac. The sentence must also carry the call word for word: three of its words in a row, one of
/// them a word that tells it from another call. A question of his answers nothing.
fn answers_call(said: &str, id: &str, text: &str) -> bool {
    let words: Vec<String> = content_words(text).into_iter().filter(|w| !GENERIC.contains(&w.as_str())).collect();
    let call = format!(" {} ", norm(text));
    // a link in front of his words is the app's ("https://ap.veraldar.org/…" named the VPS call's machine)
    mentions_id(said, id)
        || sentences(&crate::tree::strip_links(said)).iter().any(|(s, asks)| {
            let said = tokens(s);
            let have: HashSet<&String> = said.iter().collect();
            let hit = words.iter().filter(|w| have.contains(*w)).count();
            let run = said.windows(3).any(|r| r.iter().any(|w| words.contains(w)) && call.contains(&format!(" {} ", r.join(" "))));
            !asks && run && hit >= 2 && hit >= words.len().min(3) && hit * 3 >= words.len()
        })
}

#[cfg(test)]
pub fn answers_call_for_test(said: &str, id: &str, text: &str) -> bool {
    answers_call(said, id, text)
}

#[cfg(test)]
pub fn asks_call_for_test(reply: &str, id: &str, text: &str) -> bool {
    asks_call(reply, id, text)
}

#[cfg(test)]
pub fn shares_words_for_test(have: &HashSet<String>, text: &str) -> bool {
    shares_words(have, text)
}

/// MAIN called a tree tool: a `session_start` / `session_send` that went through counts for the
/// Broken / New items its brief names (or, for an item that takes one session, quotes). An item
/// that takes N sessions closes at the Nth distinct session that names its id. A Broken item does not close
/// here: it is in work until its fix is live (R1226-21). An Owner's call, an
/// alert, and a MAIN-itself item never close by a dispatch — except a MAIN-itself item that asks for
/// that send (R1222-55), by its id. An item waiting for a slot (R1222-56) is dispatched like an open one.
pub fn after_tool(st: &AppState, door: &str, name: &str, input: &Value, output: &str) {
    if !matches!(name, "session_start" | "session_send") || !(output.starts_with("STARTED") || output.starts_with("SENT") || output.starts_with("QUEUED")) {
        return;
    }
    let brief = if name == "session_start" { input["brief"].as_str() } else { input["message"].as_str() }.unwrap_or_default();
    let title = input["title"].as_str().unwrap_or_default();
    let session = output
        .split("id=")
        .nth(1)
        .map(|r| r.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == ':').collect::<String>())
        .filter(|s| !s.is_empty())
        .or_else(|| input["id"].as_str().map(String::from));
    let now = now_ms();
    let his: Vec<Value> = st.sessions.lock().unwrap().get(door).map(|s| s.messages.clone()).unwrap_or_default();
    // R1230-11: a pitch or a design is no builder: it does not end the wait of an item the owner said yes to
    // R0102-26: nor does it hold a repair its brief names (an oracle asked about 12-21 held R1222-41, could not be closed
    // for it, and MAIN skipped the repair to close it)
    let builds = !crate::ask_turn::role_of(st, name, input).is_some_and(|r| r == "oracle" || crate::ask_turn::READERS.contains(&r.as_str()));
    // R1225-15: what a New item takes — a review started with its id in the brief
    let pitch_start = name == "session_start" && matches!(input["agent"].as_str().map(str::trim), Some("review" | "architect"));
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| (i.is_open() || i.wait_slot || i.in_work()) && !matches!(i.kind.as_str(), "Alert" | "Owner's call") && (i.kind != "MAIN itself" || i.asks_send())) {
            let need = i.need.max(1);
            let by_id = mentions_id(brief, &i.id) || mentions_id(title, &i.id);
            if i.is_pitch() && !(pitch_start && by_id) || i.approved.is_some() && !(builds && by_id) || i.kind == "Broken" && !builds {
                continue;
            }
            // quoting the text closes only an item that takes one session (a MAIN-itself send: its id only)
            let by_text = i.kind != "More" && i.kind != "MAIN itself" && need == 1 && quotes(brief, &i.text);
            if !(by_id || by_text) {
                continue;
            }
            // R1224-13: his words must be in it, quoted — the item's own quote of them when it has one
            if i.asks_owner_words() && !carries_owner_words(&his, brief, i.owner_quote().as_deref()) {
                continue;
            }
            let who = session.clone().unwrap_or_else(|| format!("call-{}", i.sessions.len() + 1));
            if !i.sessions.contains(&who) {
                i.sessions.push(who);
                any = true;
            }
            if i.sessions.len() as u32 >= need {
                i.state = "dispatched".into();
                i.wait_slot = false;
                i.closed_by = (!i.to_build()).then(|| ClosedBy { how: "dispatched".into(), session: session.clone(), at: now, ..Default::default() });
            }
        }
        ((), any)
    });
}

/// What `hub-units.sh deploy` leaves in the data dir once a release passed its health check (scripts/routes-live.py):
/// the route ids whose fix runs now. A root that is not deployed that way has no such file.
#[derive(Deserialize)]
struct RoutesLive {
    release: String,
    routes: HashSet<String>,
    /// R1227-31: a route id → the release that brought its fix; a commit of a merged branch → the release that brought
    /// the last of that branch (a file from before has neither)
    #[serde(default)]
    route_release: BTreeMap<String, String>,
    #[serde(default)]
    heads: BTreeMap<String, String>,
}

impl RoutesLive {
    fn of_head(&self, head: &str) -> Option<&String> {
        self.heads.range(head.to_string()..).next().filter(|(c, _)| c.starts_with(head)).map(|(_, r)| r)
    }
}

/// R1226-21: the items in work whose fix a deployed release carries are over. Called where the door's [tree] view is
/// built, every turn (`tree::snapshot`): a deploy that restarts only the app is seen too.
///
/// R0101-29: so is work with a go that no session was ever handed (or that waits for a slot): 12 of the 55 lines open on
/// 01-01 were done, R1229-21..25 since 12-31 17:32, because only a hand-off was looked at. An idea waits for its yes.
///
/// R1227-31: over, too, when a release carries every branch its sessions reported for it (`Branch::whole`, one for each
/// session the item takes), whatever the commits say. Each item and each branch names the release that brought it.
pub fn settle_live(st: &AppState, door: &str) {
    let Some(live) = std::fs::read_to_string(st.data_dir.join("routes-live.json")).ok().and_then(|t| serde_json::from_str::<RoutesLive>(&t).ok()) else { return };
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.in_work() || (i.to_build() && (i.is_open() || i.wait_slot) && live.routes.contains(&i.id))) {
            for b in i.branches.iter_mut().filter(|b| b.release.is_none()) {
                b.release = live.of_head(&b.head).cloned();
                any |= b.release.is_some();
            }
            let done: HashSet<&String> = i.branches.iter().filter(|b| b.whole).map(|b| &b.session).collect();
            let reason = if live.routes.contains(&i.id) {
                format!("in release {}", live.route_release.get(&i.id).unwrap_or(&live.release))
            } else if done.len() as u32 >= i.need.max(1) && i.branches.iter().all(|b| b.release.is_some()) {
                i.branches.iter().map(|b| format!("{} @ {} in release {}", b.name, short(&b.head), b.release.as_deref().unwrap_or_default())).collect::<Vec<_>>().join("; ")
            } else {
                continue;
            };
            i.state = "closed".into();
            i.wait_slot = false;
            i.closed_by = Some(ClosedBy { how: "live".into(), reason: Some(reason), at: now, ..Default::default() });
            any = true;
        }
        ((), any)
    });
}

fn short(sha: &str) -> &str {
    &sha[..sha.len().min(8)]
}

/// The branches a report names with their commit: "branch `fix/x`, sha `1a2b3c4d`", "`fix/x` @ 1a2b3c4d", "`fix/x`
/// (`1a2b3c4d`)" — the last commit said for each.
fn branches_in(text: &str) -> Vec<(String, String)> {
    const KINDS: &[&str] = &["fix", "feat", "feature", "build", "chore", "hotfix", "release", "test", "docs"];
    const BETWEEN: &[&str] = &["sha", "commit", "at", "head", "now", "tip", "is"];
    let w: Vec<&str> = text.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))).map(|x| x.trim_matches(['.', '/', '-'])).filter(|x| !x.is_empty()).collect();
    let mut out: Vec<(String, String)> = Vec::new();
    for (k, x) in w.iter().enumerate() {
        let name = x.strip_prefix("origin/").unwrap_or(x);
        let kind = name.split_once('/').is_some_and(|(a, b)| KINDS.contains(&a) && !b.is_empty());
        let called = k > 0 && w[k - 1].eq_ignore_ascii_case("branch") && name.contains(['-', '/']) && name != "tree-next";
        if !(kind || called) {
            continue;
        }
        let next = w[k + 1..].iter().take(4).find(|x| !BETWEEN.contains(&x.to_lowercase().as_str()));
        let Some(head) = next.filter(|x| crate::shipped::commit_words(x).len() == 1 && crate::shipped::reads_as_commit(x)) else { continue };
        out.retain(|(n, _)| n != name);
        out.push((name.to_string(), head.to_string()));
    }
    out
}

/// R1227-30/31: a session of an item in work reported: the branch it names is kept on the item — the items its words
/// name, or all of its items when they name none (kept, but no proof of a fix: it may be other work). A lead's report names other sessions' branches (the integrator's): it
/// counts only for an item that lead has alone.
fn keep_branches(d: &mut Door, session: &str, lead: bool, done: bool, text: &str) -> bool {
    let found = branches_in(text);
    let ids = ids_in(text);
    let mut any = false;
    for i in d.items.iter_mut().filter(|i| i.in_work() && i.sessions.iter().any(|s| s == session) && (ids.is_empty() || ids.contains(&i.id)) && !(lead && i.sessions.len() > 1)) {
        for (name, head) in &found {
            let was = i.branches.iter().position(|b| b.name == *name && b.session == session).map(|k| i.branches.remove(k));
            let same = was.as_ref().filter(|b| short(&b.head) == short(head));
            let new = Branch {
                name: name.clone(),
                head: head.clone(),
                session: session.to_string(),
                whole: (done && ((found.len() == 1 && !ids.is_empty()) || was.as_ref().is_some_and(|b| b.whole))) || same.is_some_and(|b| b.whole),
                release: same.and_then(|b| b.release.clone()),
            };
            any |= was.as_ref() != Some(&new);
            i.branches.push(new);
        }
    }
    any
}

/// A session's report reached the door (`tree::deliver`): the branches it names are kept, and an item of its own that it
/// says is fixed without a commit is over (R0102-27) — no release will ever carry that one.
pub fn on_branch(st: &AppState, door: &str, ev: &Value) {
    let text: String = ["headline", "summary", "body", "body_tail"].iter().filter_map(|k| ev[*k].as_str()).collect::<Vec<_>>().join("\n");
    let (branches, no_commit) = (!branches_in(&text).is_empty(), says_no_commit(&text));
    if !branches && !no_commit {
        return;
    }
    let (from, lead) = (ev["from"].as_str().unwrap_or_default(), ev["profile"] == "lead");
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = branches && keep_branches(d, from, lead, ev["status"] == "done", &text);
        for i in d.items.iter_mut().filter(|i| no_commit && i.in_work() && i.need <= 1 && i.sessions.iter().any(|s| s == from)) {
            // its fix is on a branch no release has (a lead's branches may be of its other work)
            if i.branches.iter().any(|b| b.session == from && b.release.is_none() && (b.whole || !lead)) {
                continue;
            }
            let Some(said) = fixed_without_commit(&text, &i.id) else { continue };
            i.state = "closed".into();
            i.closed_by = Some(ClosedBy { how: "fixed".into(), session: Some(from.to_string()), reason: Some(format!("its session: {}", clip(&said, 200))), at: now });
            any = true;
        }
        ((), any)
    });
}

/// R0102-27: where a report says item `id` is fixed and that there was nothing to commit ("R0101-38 is fixed. I switched
/// the service off. There was no code change"): in one line, with no other item and no commit named in between.
fn fixed_without_commit(text: &str, id: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let mut fixed = None;
        for (s, asks) in sentences(line) {
            let ids = ids_in(&s);
            if !ids.is_empty() {
                fixed = (!asks && ids.iter().any(|x| x == id) && says_fixed(&s)).then(|| s.trim().to_string());
            }
            if !crate::shipped::commit_words(&s).is_empty() {
                fixed = None;
            }
            if fixed.is_some() && says_no_commit(&s) {
                return fixed;
            }
        }
        None
    })
}

/// "… is fixed", "switched off" — not "not fixed yet", "will be fixed", "half fixed".
fn says_fixed(s: &str) -> bool {
    const NOT_YET: &[&str] = &["not", "never", "isnt", "t", "until", "till", "once", "when", "if", "after", "before", "will", "ll", "be", "half", "partly", "almost", "nearly", "nothing", "no"];
    let w = tokens(s);
    (0..w.len()).any(|k| {
        let said = matches!(w[k].as_str(), "fixed" | "repaired" | "resolved" | "solved" | "done") || (w[k] == "switched" && w.get(k + 1).is_some_and(|x| x == "off"));
        said && !w[k.saturating_sub(3)..k].iter().any(|x| NOT_YET.contains(&x.as_str()))
    })
}

/// "There was no code change", "fixed without a commit", "nothing to release" — not "no commit yet", "no code change since …".
fn says_no_commit(text: &str) -> bool {
    const SAYS: &[&str] =
        &["no code change", "no code changes", "no code changed", "no code was changed", "no commit", "no commits", "without a commit", "without any commit", "without a code change", "nothing to commit", "nothing to release", "nothing to deploy"];
    let t = format!(" {} ", norm(text));
    SAYS.iter().any(|p| t.match_indices(&format!(" {p} ")).any(|(i, m)| !t[i + m.len()..].starts_with("so far ") && !t[i + m.len()..].split(' ').next().is_some_and(|n| matches!(n, "yet" | "since" | "hash" | "message" | "in" | "on" | "from" | "names" | "of"))))
}

/// What sessions about to be closed last said, for one that reported before branches were kept: `(id, a lead, done, words)`.
type LastWords = Vec<(String, bool, bool, String)>;

fn last_words(st: &AppState, sessions: &HashMap<String, crate::Session>, family: &[String]) -> LastWords {
    let of = |id: &String| sessions.get(id).map(|s| (id.clone(), crate::profile_name_of(st, &s.info) == "lead", s.info["card"]["status"] == "done", crate::shipped::last_words(s)));
    family.iter().filter_map(of).collect()
}

impl Door {
    /// The items in work of `family`, each with the branch on record; and whether `said` put one there.
    fn unreleased(&mut self, family: &[String], said: &LastWords) -> (Vec<(String, Option<String>)>, bool) {
        let mut any = false;
        for (id, lead, done, text) in said {
            // what it reported stands: its later words may be about other work
            if !self.items.iter().any(|i| i.branches.iter().any(|b| b.session == *id)) {
                any |= keep_branches(self, id, *lead, *done, text);
            }
        }
        let mine = self.items.iter().filter(|i| i.in_work() && i.sessions.iter().any(|s| family.contains(s)));
        (mine.map(|i| (i.id.clone(), (!i.branches.is_empty()).then(|| branch_list(i)))).collect(), any)
    }
}

/// R1227-30 (12-26 08:23): MAIN closed the watchdog fixer for a free slot; its green branch was in no release and on no
/// list, and the fix came 15 hours later. The items in work of the sessions `family`, about to be closed: `(id, the
/// branch on record)`.
pub fn unreleased(st: &AppState, door: &str, family: &[String]) -> Vec<(String, Option<String>)> {
    let said = last_words(st, &st.sessions.lock().unwrap(), family);
    edit(st, door, |d| d.unreleased(family, &said))
}

/// `unreleased` for a caller that holds the sessions, and writes nothing: the ids with no branch on record.
pub fn unsaved(st: &AppState, door: &str, sessions: &HashMap<String, crate::Session>, family: &[String]) -> Vec<String> {
    let said = last_words(st, sessions, family);
    read(st, door, |d| d.clone().unreleased(family, &said).0).into_iter().filter(|(_, b)| b.is_none()).map(|(id, _)| id).collect()
}

/// `fix/x @ 1a2b3c4d (live in 2026…)`
fn branch_list(i: &Item) -> String {
    i.branches.iter().map(|b| format!("{} @ {}{}", b.name, short(&b.head), b.release.as_ref().map(|r| format!(" (live in {r})")).unwrap_or_default())).collect::<Vec<_>>().join(", ")
}

/// R1226-21: does a skip's reason say the fix runs ("live on hub since 08:10") — not "not live yet", "will be live",
/// "until it is live"?
fn says_live(reason: &str) -> bool {
    const NOT_YET: &[&str] = &["not", "never", "isnt", "t", "until", "till", "once", "when", "before", "after", "will", "ll", "goes", "go", "going", "be", "if", "almost", "nearly", "yet"];
    let w = tokens(reason);
    (0..w.len()).any(|k| w[k] == "live" && !w[k.saturating_sub(3)..k].iter().any(|x| NOT_YET.contains(&x.as_str())))
}

/// R0101-31: does a skip's reason say a tell-the-owner item is no longer true, and what changed ("outdated: the field is
/// live since 19:12")? The word alone is no reason, nor is "told in this reply": the reply itself shows that.
fn says_outdated(reason: &str) -> bool {
    const WORDS: &[&str] = &["outdated", "obsolete", "overtaken", "superseded"];
    const NEG: &[&str] = &["not", "never", "isnt", "t", "nothing", "no"];
    let w = tokens(reason);
    let called = (0..w.len()).any(|k| WORDS.contains(&w[k].as_str()) && !w[k.saturating_sub(3)..k].iter().any(|x| NEG.contains(&x.as_str())));
    let t = format!(" {} ", w.join(" "));
    let gone = [" no longer true ", " no longer holds ", " not true any more ", " not true anymore "].iter().any(|p| t.contains(p));
    let why = content_words(reason).iter().filter(|x| !WORDS.contains(&x.as_str()) && !matches!(x.as_str(), "longer" | "true" | "holds" | "any" | "anymore")).count();
    (called || gone) && why >= 2 && ![" in this reply ", " in this turn "].iter().any(|p| t.contains(p))
}

/// R1226-21: does a skip's reason say there is no fix to wait for?
fn says_no_fix(reason: &str) -> bool {
    let t = format!(" {} ", norm(reason));
    [" nothing to fix ", " no fix needed ", " not a bug ", " duplicate of "].iter().any(|p| t.contains(p))
}

/// R0102-28 (01-01 17:49): R1222-41, a crash loop, was let go on "nothing to fix: the review session's artifact is final"
/// — another session's work. That there is nothing to fix is what a session of the item itself reports: it names the item,
/// or the item is the only one it has and it names none.
/// (Asked before the ledger's lock is taken: `unsaved` is called with the sessions held.)
fn own_report_no_fix(st: &AppState, door: &str, id: &str) -> bool {
    let d = read(st, door, |d| d.clone());
    let Some(i) = d.items.iter().find(|i| i.id.eq_ignore_ascii_case(id)) else { return false };
    let sessions = st.sessions.lock().unwrap();
    i.sessions.iter().filter_map(|s| Some((s, sessions.get(s)?))).any(|(id, s)| {
        let only = d.items.iter().filter(|x| x.sessions.contains(id)).count() == 1;
        let said = s.messages.iter().filter(|m| m["info"]["role"] == "assistant").map(crate::message_text);
        said.flat_map(|t| t.lines().map(String::from).collect::<Vec<_>>()).any(|l| {
            let ids = ids_in(&l);
            says_no_fix(&l) && (ids.contains(&i.id) || (only && ids.is_empty()))
        })
    })
}

/// R0102-15: what ended an Owner's call put to him, without his words — by the brain's own record, never by what the
/// reason claims:
/// - it is no question: its words begin inside a quotation, the half of a line `split_embedded` cut in two (R1220-14);
/// - the root it asks about was in no list when it was put to him and has joined since (R1227-44: sif). `joined`: each
///   root's name with the time its MAIN first came up here. The reason names the root.
fn settled_by(i: &Item, reason: &str, joined: &[(String, u64)]) -> Option<String> {
    let t = &i.text;
    let half = match t.find(['"', '”', '“']) {
        Some(q) => t[q..].starts_with('”') || (t[q..].starts_with('"') && t.matches('"').count() % 2 == 1 && !t[..q].is_empty() && !t[..q].ends_with(char::is_whitespace)),
        None => false,
    };
    if half {
        return Some("half a line of a report, never a question".into());
    }
    let asked = i.closed_by.as_ref().map_or(i.opened_at, |c| c.at);
    joined.iter().find(|(name, at)| *at > asked && mentions_id(t, name) && mentions_id(reason, name)).map(|(name, at)| format!("{name} joined {}, after it was asked", crate::usage::short_time(*at)))
}

/// The roots that ever joined this one: each name with the first time its MAIN was here (`[MAIN] sif`).
fn joined_roots(st: &AppState) -> Vec<(String, u64)> {
    let mut first: BTreeMap<String, u64> = BTreeMap::new();
    for s in st.sessions.lock().unwrap().values() {
        let (Some(root), Some(at)) = (s.info["remote"]["root"].as_str(), s.info["time"]["created"].as_u64()) else { continue };
        let Some(name) = s.info["title"].as_str().and_then(|t| t.strip_prefix("[MAIN] ")) else { continue };
        for n in [name, root] {
            first.entry(n.to_lowercase()).and_modify(|t| *t = at.min(*t)).or_insert(at);
        }
    }
    first.into_iter().collect()
}

/// R1224-13: does `message` carry the owner's own words, quoted — a faithful quote of a message of his
/// (`tree::owner_wrote`, any age) and, when the item names them (`want`), those words?
fn carries_owner_words(his: &[Value], message: &str, want: Option<&str>) -> bool {
    crate::tree::owner_wrote(his, message, 0) && want.is_none_or(|w| crate::tree::quote_carries(message, w))
}

/// Words in a skip's reason that say the send was made (R1224-13: "Sent: … (sent twice, it acked)").
const SAYS_SENT: &[&str] = &["sent", "relayed", "delivered", "acked", "acknowledged", "passed", "forwarded", "reached", "went", "carries"];

/// Does a skip's reason say the send was made? A word of `SAYS_SENT` with no negation right before it ("not
/// sent: the session is closed" says the opposite).
fn says_sent(reason: &str) -> bool {
    const NEG: &[&str] = &["not", "never", "no", "t", "wasnt", "werent", "unsent", "nothing", "yet"];
    let w = tokens(reason);
    (0..w.len()).any(|k| SAYS_SENT.contains(&w[k].as_str()) && !w[k.saturating_sub(2)..k].iter().any(|x| NEG.contains(&x.as_str())))
}

/// MAIN kept a fact with `librarian_remember`: a "MAIN itself" item the fact names by its id is done —
/// unless the item asks for a send (R1222-55: the wrong fact #496 named R1221-9, a `session_send`, and
/// closed it; a fact is no send).
///
/// R1225-21 (12-24 07:51): the id alone closed it, whatever the fact said — #514 named R1224-21 "asked once" on
/// the subject its item recorded as R1223-21 "never asked". The fact must carry the item's own words
/// (`fact_carries`) and every route id the item names; else the item stays open and the answer says why.
///
/// R1228-13: `active` — the facts its open items call wrong and recall still shows (`wrong_facts_left`): an item that
/// names one of them stays open.
pub fn remembered_with(st: &AppState, door: &str, input: &Value, active: &[u64]) -> Option<String> {
    let fact = format!("{} {}", input["topic"].as_str().unwrap_or_default(), input["fact"].as_str().unwrap_or_default());
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = false;
        let mut open = Vec::new();
        for i in d.items.iter_mut().filter(|i| i.is_open() && i.kind == "MAIN itself" && !i.asks_send() && !i.asks_tell()) {
            if !mentions_id(&fact, &i.id) {
                continue;
            }
            let left: Vec<u64> = facts_to_retire(&i.text).into_iter().filter(|n| active.contains(n)).collect();
            match fact_carries(&i.id, &i.text, &fact) {
                Ok(()) if !left.is_empty() => {
                    open.push(format!("{} stays open: it calls {} wrong, and recall still shows it: librarian_supersede (by = the fact just kept) or librarian_forget, then route_skip {} with what you did", i.id, fact_list(&left), i.id));
                }
                Ok(()) => {
                    i.state = "closed".into();
                    i.closed_by = Some(ClosedBy { how: "remembered".into(), at: now, ..Default::default() });
                    any = true;
                }
                Err(why) => open.push(format!("{} stays open: {why}. It asks: \u{201c}{}\u{201d} — keep the item's own fact (supersede or forget this one if it is wrong)", i.id, remember_words(&i.text))),
            }
        }
        let note = (!open.is_empty()).then(|| format!("[route] {}", open.join("; ")));
        (note, any)
    })
}

#[cfg(test)]
pub fn remembered(st: &AppState, door: &str, input: &Value) -> Option<String> {
    remembered_with(st, door, input, &[])
}

/// R1227-29 (12-26 07:45): MAIN kept #530–#533, "… (R1226-1, told 12-26 07:45)", before it had told the owner anything;
/// the ledger still had the items open, and the next day's roll-up read the facts. A coordinator's fact that says an
/// item was told is kept only when the ledger agrees: not while the item is open, unless this turn's own text says it.
pub fn told_fact_refusal(st: &AppState, door: &str, input: &Value) -> Option<String> {
    let fact = format!("{} {}", input["topic"].as_str().unwrap_or_default(), input["fact"].as_str().unwrap_or_default());
    if !says_told(&fact) {
        return None;
    }
    let ids = ids_in(&fact);
    let said = {
        let sessions = st.sessions.lock().unwrap();
        let s = sessions.get(door).filter(|_| !ids.is_empty())?;
        if crate::profile_name_of(st, &s.info) != "coordinator" {
            return None;
        }
        s.messages.last().filter(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_null()).map(crate::message_text).unwrap_or_default()
    };
    let open: Vec<String> = read(st, door, |d| {
        d.items
            .iter()
            .filter(|i| i.asks_tell() && (i.is_open() || i.tell_check) && ids.contains(&i.id) && !tells(&said, &i.tell_words()))
            .map(|i| format!("{} (\u{201c}{}\u{201d})", i.id, clip(&i.tell_words(), 200)))
            .collect()
    });
    (!open.is_empty()).then(|| {
        format!(
            "not kept: the fact says the owner was told, and the ledger still has this open: {}. Say it to the owner in this reply, in the item's own words and with its numbers — that closes the item, and no fact is needed to say so. A fact about the matter itself is kept without \u{201c}told\u{201d}.",
            open.join("; ")
        )
    })
}

/// Does a fact say somebody was told ("told 12-26 07:45", "MAIN itself, told") — not "never told", "to be told"?
fn says_told(fact: &str) -> bool {
    const NOT_YET: &[&str] = &["not", "never", "nobody", "wasnt", "werent", "isnt", "arent", "hasnt", "havent", "be", "until", "once", "unless", "if", "when", "before"];
    let w = crate::tree::plain_words(fact);
    let w: Vec<&str> = w.split_whitespace().collect();
    (0..w.len()).any(|k| matches!(w[k], "told" | "informed") && !w[k.saturating_sub(3)..k].iter().any(|x| NOT_YET.contains(x)))
}

/// The route ids a text names, the short forms too: `R1227-7, -8 and -9`, `R1227-2/3`, `R1227-45 to -51`, `R1226-22..26`.
fn ids_in(text: &str) -> Vec<String> {
    let low = text.to_lowercase();
    let mut out: Vec<String> = Vec::new();
    for (at, _) in low.match_indices('r') {
        let day = low.get(at + 1..at + 5).filter(|d| d.bytes().all(|b| b.is_ascii_digit()) && low[at + 5..].starts_with('-'));
        let Some(day) = day.filter(|_| !low[..at].ends_with(char::is_alphanumeric)) else { continue };
        let mut rest = &low[at + 6..];
        let mut last: Option<u32> = None;
        let mut range = false;
        loop {
            let n = rest.bytes().take_while(u8::is_ascii_digit).count();
            let Some(k) = rest[..n].parse::<u32>().ok().filter(|k| n <= 3 && last.is_none_or(|l| *k > l) && !rest[n..].starts_with(char::is_alphabetic)) else { break };
            let from = if range && last.is_some_and(|l| k - l <= 60) { last.unwrap_or(k) + 1 } else { k };
            for id in (from..=k).map(|k| format!("R{day}-{k}")) {
                if !out.contains(&id) {
                    out.push(id);
                }
            }
            last = Some(k);
            // what stands between two of them
            let mut t = rest[n..].trim_start();
            let mut joined = false;
            range = false;
            for (sep, to) in [("..", true), ("–", true), ("to ", true), (",", false), ("/", false), ("&", false), ("and ", false)] {
                if let Some(r) = t.strip_prefix(sep) {
                    (t, joined, range) = (r.trim_start(), true, range || to);
                }
            }
            if !joined {
                break;
            }
            t = t.strip_prefix(&format!("r{day}")).unwrap_or(t);
            rest = t.strip_prefix('-').unwrap_or(t);
        }
    }
    out
}

/// What a "remember: …" item asks to keep, without "remember:" and the "— librarian_remember" ending.
fn remember_words(text: &str) -> String {
    let mut t = text.trim().trim_end_matches('…').trim_end();
    for end in ["librarian_remember", "remember"] {
        if let Some(head) = t.strip_suffix(end) {
            t = head.trim_end().trim_end_matches(['—', '–', '-']).trim_end();
        }
    }
    let low = t.to_ascii_lowercase();
    for start in ["remember:", "remember that", "remember"] {
        if low.starts_with(start) {
            t = t[start.len()..].trim_start_matches([':', ' ']);
            break;
        }
    }
    t.to_string()
}

/// The route ids (`R1223-21`) named in `text`.
fn route_ids(text: &str) -> Vec<String> {
    let w = tokens(text);
    let mut out = Vec::new();
    for k in 0..w.len().saturating_sub(1) {
        let (a, b) = (&w[k], &w[k + 1]);
        if a.len() == 5 && a.starts_with('r') && a[1..].chars().all(|c| c.is_ascii_digit()) && b.chars().all(|c| c.is_ascii_digit()) {
            let id = format!("R{}-{}", &a[1..], b);
            if mentions_id(text, &id) && !out.contains(&id) {
                out.push(id);
            }
        }
    }
    out
}

/// R1225-21: does a fact carry what item `id` asks to keep — every other route id it names, and its words
/// (`shares_words`: half its content words, three at least)?
fn fact_carries(id: &str, text: &str, fact: &str) -> Result<(), String> {
    let want = remember_words(text);
    let missing: Vec<String> = route_ids(&want).into_iter().filter(|r| !r.eq_ignore_ascii_case(id) && !mentions_id(fact, r)).collect();
    if !missing.is_empty() {
        return Err(format!("the fact does not name {}", missing.join(", ")));
    }
    let have: HashSet<String> = tokens(fact).into_iter().collect();
    if !shares_words(&have, &want) {
        return Err("the fact does not carry its words".into());
    }
    Ok(())
}

/// R1225-15: does a skip's reason carry the owner's own "no", quoted — a quote of a message of his (never a
/// session's) whose words say no ("no", "not", "don't", "drop", …)?
fn owner_no(his: &[Value], reason: &str) -> bool {
    const NO: &[&str] = &["no", "not", "never", "nope", "nah", "don", "dont", "drop", "skip", "cancel", "stop", "forget", "leave", "without"];
    crate::go_guard::quoted_spans(reason)
        .iter()
        .any(|q| tokens(q).iter().any(|w| NO.contains(&w.as_str())) && crate::tree::owner_wrote(his, &format!("\"{}\"", q.replace('"', "'")), 0))
}

/// R1228-13: the facts (`#514`) an item asks MAIN to retire: those after "retire", "supersede" or "forget" in the
/// same clause, and those it calls wrong ("#516 and #517 are wrong"). "#512 stands" is none.
fn facts_to_retire(text: &str) -> Vec<u64> {
    let mut out: Vec<u64> = Vec::new();
    for clause in text.to_lowercase().split([';', '.', ':', '(', ')', '—', '–']) {
        let w: Vec<&str> = clause.split(|c: char| c.is_whitespace() || c == ',').filter(|x| !x.is_empty()).collect();
        let fact = |x: &str| x.strip_prefix('#').and_then(|n| n.parse::<u64>().ok());
        let asks = w.iter().position(|x| matches!(*x, "retire" | "supersede" | "forget"));
        let wrong = w.windows(2).position(|p| matches!(p[0], "is" | "are") && matches!(p[1], "wrong" | "false"));
        for (k, x) in w.iter().enumerate() {
            let Some(id) = fact(x) else { continue };
            // the run of facts right before "is wrong"
            let called_wrong = wrong.is_some_and(|e| k < e && w[k..e].iter().all(|x| fact(x).is_some() || matches!(*x, "and" | "to" | "both" | "facts")));
            // "supersede #496 by #510": the newer one stays
            let newer = k > 0 && matches!(w[k - 1], "by" | "with");
            if (asks.is_some_and(|a| a < k) && !newer || called_wrong) && !out.contains(&id) {
                // "#530 to #533": the ones between them too
                if let Some(from) = (k >= 2 && w[k - 1] == "to").then(|| fact(w[k - 2])).flatten().filter(|f| id > *f && id - f <= 20) {
                    out.extend((from + 1..id).filter(|n| !out.contains(n)).collect::<Vec<_>>());
                }
                out.push(id);
            }
        }
    }
    out
}

/// Which of the facts `ids` recall still shows, as the librarian says (`active`, an internal call). `Err`: it could
/// not be asked. No librarian here, or one from before this call: nothing to hold a skip on.
async fn still_active(st: &AppState, ids: &[u64]) -> Result<Vec<u64>, String> {
    match st.config.ext.call_internal(st, "librarian", "active", &serde_json::json!({ "ids": ids })).await {
        Ok(out) => Ok(out.split(|c: char| !c.is_ascii_digit()).filter_map(|n| n.parse().ok()).filter(|n| ids.contains(n)).collect()),
        Err(e) if e.contains("is not configured") || e.contains("no tool active") => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// The facts the door's open items ask to retire that are still active (none when the librarian cannot say).
pub async fn wrong_facts_left(st: &AppState, door: &str) -> Vec<u64> {
    let ids: Vec<u64> = items(st, door).iter().filter(|i| i.is_open() && i.kind == "MAIN itself").flat_map(|i| facts_to_retire(&i.text)).collect();
    if ids.is_empty() { ids } else { still_active(st, &ids).await.unwrap_or_default() }
}

/// `#514, #516`
fn fact_list(ids: &[u64]) -> String {
    ids.iter().map(|n| format!("#{n}")).collect::<Vec<_>>().join(", ")
}

/// R1228-13 (12-28, R1228-35 "retire facts #514, #516, #517 and #534", skipped "the 24-session cap is full"; before it
/// R1222-59/60 and R1225-36/37): an item that asks to retire facts is not let go while one of them is active — it
/// takes one librarian call and no session, and every later search still reads the wrong fact. The owner's own no,
/// quoted, still drops it.
pub async fn retire_refusal(st: &AppState, door: &str, id: &str, reason: &str) -> Option<String> {
    let item = items(st, door).into_iter().find(|i| i.id.eq_ignore_ascii_case(id.trim()) && i.is_open() && i.kind == "MAIN itself")?;
    let facts = facts_to_retire(&item.text);
    if facts.is_empty() {
        return None;
    }
    let his: Vec<Value> = st.sessions.lock().unwrap().get(door).map(|s| s.messages.clone()).unwrap_or_default();
    if owner_no(&his, reason) {
        return None;
    }
    match still_active(st, &facts).await {
        Ok(on) if on.is_empty() => None,
        Ok(on) => Some(format!(
            "{} is not skipped: {} still active, and it asks to retire {} ({}). Do it now, no session is needed: librarian_supersede (id = the wrong fact, by = the one that replaces it), or librarian_forget when nothing replaces it. Then route_skip {} with what you did.",
            item.id,
            if on.len() == 1 { format!("fact {} is", fact_list(&on)) } else { format!("facts {} are", fact_list(&on)) },
            if on.len() == 1 { "it" } else { "them" },
            clip(&item.text, 120),
            item.id
        )),
        Err(e) => Some(format!("{} is not skipped: it asks to retire {}, and whether that is done cannot be checked now ({e}). Try again when the librarian answers.", item.id, fact_list(&facts))),
    }
}

/// Does a skip's reason put it down to the session cap ("cap", "slot", "limit")?
fn for_the_cap(reason: &str) -> bool {
    tokens(reason).iter().any(|w| matches!(w.as_str(), "cap" | "capped" | "slot" | "slots" | "limit"))
}

/// `route_skip <id> <reason>`: the item is let go on purpose, the reason is kept. R1222-56: a dispatch
/// item (Broken / New / Other / More) skipped while MAIN's sessions are `at_cap`, for the cap (its reason
/// says so), waits for a slot: it is open again once one is free (`reopen_for_slots`). R1221-12/13/14
/// were skipped "until a slot frees" and never came back.
pub fn skip(st: &AppState, door: &str, id: &str, reason: &str, at_cap: bool) -> Result<String, String> {
    let (id, reason) = (id.trim(), reason.trim());
    if id.is_empty() {
        return Err("route_skip needs the item's id (R1217-2)".into());
    }
    if reason.chars().count() < 4 {
        return Err("route_skip needs a reason: why this item is not dispatched".into());
    }
    let now = now_ms();
    let his: Vec<Value> = st.sessions.lock().unwrap().get(door).map(|s| s.messages.clone()).unwrap_or_default();
    let joined = joined_roots(st);
    let reported = says_no_fix(reason) && own_report_no_fix(st, door, id);
    edit(st, door, |d| {
        let Some(k) = d.items.iter().position(|i| i.id.eq_ignore_ascii_case(id)) else {
            let open: Vec<String> = d.items.iter().filter(|i| i.is_open()).map(|i| i.id.clone()).collect();
            return (Err(format!("no ledger item {id}; open: {}", if open.is_empty() { "none".into() } else { open.join(", ") })), false);
        };
        // R0102-28: of an item some session has, "nothing to fix" is that session's word, and a duplicate names the other item
        let twin = || norm(reason).contains("duplicate of") && ids_in(reason).iter().any(|x| *x != d.items[k].id && d.items.iter().any(|i| i.id == *x));
        let no_fix = says_no_fix(reason) && (reported || (d.items[k].sessions.is_empty() && !d.items[k].in_work()) || twin());
        let i = &mut d.items[k];
        if i.is_asked() {
            if let Some(why) = settled_by(i, reason, &joined) {
                i.state = "closed".into();
                i.closed_by = Some(ClosedBy { how: "settled".into(), reason: Some(format!("{why} ({})", clip(reason, 120))), at: now, ..Default::default() });
                return (Ok(format!("closed {} ({}): {why}", i.id, clip(&i.text, LABEL_CHARS))), true);
            }
            let at = i.closed_by.as_ref().map_or(0, |c| c.at);
            return (
                Err(format!(
                    "{} was put to the owner {} and waits for his answer — it is not skipped: when he answers it, route_answered {} with his own words, quoted. Never ask it again. Without him it ends only when the root it asks about has joined since (name the root in the reason).",
                    i.id,
                    crate::usage::short_time(at),
                    i.id
                )),
                false,
            );
        }
        // R1226-21: "dispatched", "pushed" or "merged" is no end: only a fix that runs, or none to make, is
        if i.in_work() {
            let live = says_live(reason);
            if !live && !no_fix && !owner_no(&his, reason) {
                return (
                    Err(format!(
                        "{} is in work with {} and stays open until its fix is live: it closes by itself when a deployed release carries its branch or a commit that names {}. A fix no release carries: route_skip it once it runs, with where as the reason (\"live on …\"); no fix to make: \"nothing to fix: …\" once its own session reported that, or \"duplicate of <id>\"; or the owner's own no, quoted.",
                        i.id,
                        i.sessions.join(", "),
                        i.id
                    )),
                    false,
                );
            }
            let (state, how) = if live { ("closed", "live") } else { ("skipped", "skipped") };
            i.state = state.into();
            i.closed_by = Some(ClosedBy { how: how.into(), reason: Some(reason.to_string()), at: now, ..Default::default() });
            return (Ok(format!("closed {} ({}): {reason}", i.id, clip(&i.text, LABEL_CHARS))), true);
        }
        // R0101-31: what is no longer true is not told: the reason is kept and the item is over, whatever the reply says
        if i.asks_tell() && (i.is_open() || i.tell_check) && says_outdated(reason) {
            i.state = "skipped".into();
            i.tell_check = false;
            i.closed_by = Some(ClosedBy { how: "skipped".into(), reason: Some(reason.to_string()), at: now, ..Default::default() });
            return (Ok(format!("closed {} ({}), not told: {reason}", i.id, clip(&i.tell_words(), LABEL_CHARS))), true);
        }
        if !i.is_open() {
            return (Err(format!("{} is already {} — nothing to skip", i.id, i.state)), false);
        }
        // R1224-13: a send of his words is not closed by saying it was sent: only the send that carried them closes it
        // (12-23: R1223-2/4 were skipped "Sent: … (sent twice, it acked)" when only paraphrases had gone out)
        if i.asks_owner_words() && says_sent(reason) {
            return (
                Err(format!(
                    "{} asks for the owner's own words, quoted, to reach the session ({}): it closes by itself when a session_send naming {} and carrying his words in quotes comes back SENT — a paraphrase is no relay, and a reason that says it was sent closes nothing. Send it so, or route_skip with why it will not be sent.",
                    i.id,
                    clip(&i.text, 120),
                    i.id
                )),
                false,
            );
        }
        // R0102-28: some of the sessions it takes have it, and MAIN says that is enough ("the lead owns it"): a hand-off is no end
        if i.to_build() && !i.sessions.is_empty() && !for_the_cap(reason) && !says_live(reason) && !no_fix && !owner_no(&his, reason) {
            i.need = i.sessions.len() as u32;
            i.state = "dispatched".into();
            return (Ok(format!("{} needs no further session: it is in work with {} and closes by itself when its fix is live", i.id, i.sessions.join(", "))), true);
        }
        // R1229-7, R0102-28: a full cap holds nothing that takes no session (12-28 and 12-30: fourteen facts to keep and
        // messages to send were let go for it, for good)
        let starts = format!("{} {}", i.text, i.target).contains("session_start");
        if i.kind == "MAIN itself" && !i.asks_tell() && !starts && at_cap && for_the_cap(reason) {
            return (Err(format!("{} is not skipped: it takes no free slot ({}). Do it now: librarian_remember naming its id, or session_send with its id in the message.", i.id, clip(&i.text, 120))), false);
        }
        // R1225-15: a pitch is not let go on a reason: at the cap it waits for a slot; else only his quoted no drops it
        if i.is_pitch() && !at_cap && !owner_no(&his, reason) {
            return (
                Err(format!(
                    "{} is a New item — a pitch ({}): a skip's reason never closes it. Start one `review` session (agent review) with {} in the brief to write the pitch — only the owner's yes builds it; or, if the owner said no to it, route_skip with his own words, quoted (\"…\"), as the reason.",
                    i.id,
                    clip(&i.text, 120),
                    i.id
                )),
                false,
            );
        }
        // R1230-10: what he said yes to is not let go on MAIN's reason
        if i.approved.is_some() && !at_cap && !says_live(reason) && !says_no_fix(reason) && !owner_no(&his, reason) {
            return (
                Err(format!(
                    "{} is approved{}: a reason does not drop it. Start a building session with {} in the brief; or route_skip it with where it is live (\"live on …\"), \"duplicate of …\", or the owner's own no, quoted.",
                    i.id,
                    i.yes_note(),
                    i.id
                )),
                false,
            );
        }
        i.state = "skipped".into();
        i.closed_by = Some(ClosedBy { how: "skipped".into(), reason: Some(reason.to_string()), at: now, ..Default::default() });
        // R1223-9: a tell-the-owner item is not let go by any other reason: this turn's reply decides
        if i.asks_tell() {
            i.tell_check = true;
            return (
                Ok(format!(
                    "{} is a tell-the-owner item ({}): your reason is not checked — it closes only if this turn's reply to the owner says it, in the item's own words and with its numbers; if the reply does not, it is open again. No longer true? route_skip it with \"outdated: \" and what changed",
                    i.id,
                    clip(&i.tell_words(), 120)
                )),
                true,
            );
        }
        i.wait_slot = at_cap && (i.is_pitch() || ((i.approved.is_some() || matches!(i.kind.as_str(), "Broken" | "Other" | "More") || (i.kind == "MAIN itself" && starts)) && for_the_cap(reason)));
        let tail = if i.wait_slot { " — it waits for a slot: it is open again once one of your sessions closes" } else { "" };
        (Ok(format!("skipped {} ({}): {reason}{tail}", i.id, clip(&i.text, LABEL_CHARS))), true)
    })
}

/// R1222-56: `free` slots are open under the door (the cap minus its counted sessions): that many items
/// skipped at the cap are open again, the longest waiting first, back in the `ROUTE open:` line. Called
/// where the door's [tree] view is built, every turn (`tree::snapshot`).
pub fn reopen_for_slots(st: &AppState, door: &str, free: usize) {
    if free == 0 {
        return;
    }
    edit(st, door, |d| {
        let mut waiting: Vec<&mut Item> = d.items.iter_mut().filter(|i| i.wait_slot && i.state == "skipped").collect();
        waiting.sort_by_key(|i| i.closed_by.as_ref().map_or(0, |c| c.at));
        let mut any = false;
        for i in waiting.into_iter().take(free) {
            i.state = "open".into();
            i.closed_by = None;
            i.wait_slot = false;
            i.turn = None;
            any = true;
        }
        ((), any)
    });
}

/// The open items whose report came from one of `sessions` — a session closed while these are
/// open drops its route (`tree::close`).
pub fn open_ids_for(st: &AppState, door: &str, sessions: &[String]) -> Vec<String> {
    read(st, door, |d| d.items.iter().filter(|i| i.is_open() && sessions.contains(&i.source)).map(|i| i.id.clone()).collect())
}

/// R1219-7: the items the turn `turn_id` carried that are still owed while that turn runs, given
/// everything the turn has said to the user so far (`said`): a Broken / New / Other / More /
/// MAIN-itself item that is open, and an Owner's call the said text does not ask yet (it closes
/// only when the turn ends, so the text decides). An alert is told at the turn's end and is not
/// counted. `LAT-DISPATCH` (main.rs) gives the turn another step while this is not empty.
pub fn owed_in_turn(st: &AppState, door: &str, turn_id: &str, said: &str) -> Vec<Item> {
    if turn_id.is_empty() {
        return Vec::new();
    }
    read(st, door, |d| {
        d.items
            .iter()
            .filter(|i| (i.is_open() || i.tell_check) && !i.is_alert() && i.turn.as_deref() == Some(turn_id))
            .filter(|i| i.kind != "Owner's call" || !asks_call(said, &i.id, &i.text))
            // R1223-9: a tell-the-owner item is owed until the turn's text says it
            .filter(|i| !i.asks_tell() || !tells(said, &i.tell_words()))
            .cloned()
            .collect()
    })
}

/// The nudge a turn gets in place of its fast end while `items` are still owed (R1219-7).
pub fn owed_nudge(items: &[Item]) -> String {
    let list: Vec<String> = items.iter().map(|i| format!("{} {} ({})", i.id, i.kind, clip(&i.text, LABEL_CHARS))).collect();
    format!(
        "(Your line above is already shown to the user — do not say it again. This turn's ROUTE still owes: {}. Do each now: Broken → session_send to the topic's lead with its id in the message (it takes no free slot), or, with no such lead, session_start with its id in the brief; New → one `review` session_start with its id in the brief (the pitch; never a skip); Owner's call → put the question to the user in your reply; MAIN itself → do it, then librarian_remember naming its id (a send: session_send with its id in the message; a tell: say it in your reply in the item's own words, or, when it is no longer true, route_skip with \"outdated: \" and what changed); or route_skip <id> <reason>. Then end with one short line.)",
        list.join("; ")
    )
}

/// A route item (not an alert) is still open: MAIN owes a hand-off.
pub fn has_open_work(st: &AppState, door: &str) -> bool {
    read(st, door, |d| d.items.iter().any(|i| i.is_open() && !i.is_alert()))
}

/// The door's Owner's calls as `(id, text)`: the ones put to the owner and not answered (`asked`), or the ones
/// MAIN has yet to put.
pub fn owner_calls(st: &AppState, door: &str, asked: bool) -> Vec<(String, String)> {
    read(st, door, |d| d.items.iter().filter(|i| if asked { i.is_asked() } else { i.kind == "Owner's call" && i.is_open() }).map(|i| (i.id.clone(), i.text.clone())).collect())
}

/// Does `said` name the Owner's call `id` / `text`: its id, or its words?
pub fn names_call(said: &str, id: &str, text: &str) -> bool {
    mentions_id(said, id) || shares_words(&tokens(said).into_iter().collect(), text)
}

/// The New items (ideas, `is_pitch`) `brief` carries, each with the words of it the brief holds (`idea_run`; `None`:
/// it names the id). A pitched one (`dispatched` to its review) is still an idea until the owner orders it (ask_turn);
/// one he said yes to is none (R1230-10), nor is one that was let go (R1229-9: skipped or closed).
pub(crate) fn ideas_named(st: &AppState, door: &str, brief: &str) -> Vec<(String, Option<String>)> {
    read(st, door, |d| {
        let on = d.items.iter().filter(|i| i.is_pitch() && matches!(i.state.as_str(), "open" | "dispatched"));
        on.filter_map(|i| if mentions_id(brief, &i.id) { Some((i.id.clone(), None)) } else { idea_run(brief, &i.text).map(|w| (i.id.clone(), Some(w))) }).collect()
    })
}

/// Does `brief` name the id of an item still to be built that has its go (`to_build`): a Broken one, its report was the
/// go, or an idea the owner said yes to (ask_turn)?
pub(crate) fn names_ordered(st: &AppState, door: &str, brief: &str) -> bool {
    read(st, door, |d| d.items.iter().any(|i| i.to_build() && (i.is_open() || i.wait_slot || i.in_work()) && mentions_id(brief, &i.id)))
}

/// Every item of the door (tests and the phone's view).
#[allow(dead_code)]
pub fn items(st: &AppState, door: &str) -> Vec<Item> {
    read(st, door, |d| d.items.clone())
}

/// R1222-48: the door's ledger as a roll-up's owner list (`rollup::owner_list_note`): `(waiting on
/// the owner, owed by MAIN, done)`, each `<id> <kind> (<text>)` with how and when it ended. `None` when
/// the door has no items (a session that is no door). Oldest first; the done list keeps the newest
/// `DONE_SHOWN`. R1225-18: an Owner's call put to the owner and not answered is WAITING — "asked HH:MM,
/// no answer yet" — however old (12-24: R1224-1/3 were asked 07:46, listed "NOT waiting", MAIN told the
/// owner "nothing waits on you", and a day later they left every list unanswered).
pub fn rollup_lists(st: &AppState, door: &str) -> Option<(Vec<String>, Vec<String>, Vec<String>)> {
    const DONE_SHOWN: usize = 40;
    let mut all = read(st, door, |d| d.items.clone());
    if all.is_empty() {
        return None;
    }
    all.sort_by_key(|i| i.opened_at);
    let label = |i: &Item| format!("{} {} ({})", i.id, if i.is_alert() { "alert" } else { i.kind.as_str() }, clip(&i.text, 120));
    let (mut waiting, mut owed, mut done) = (Vec::new(), Vec::new(), Vec::new());
    for i in &all {
        let when = |t: u64| crate::usage::short_time(t);
        match (i.state.as_str(), i.closed_by.as_ref()) {
            // R1230-11: filed as done once its pitch was handed to a review; the owner's yes makes it work nobody has
            _ if i.awaits_builder() => owed.push(format!("{}{}, waiting for a builder: nobody has begun it", label(i), i.yes_note())),
            ("open", _) if i.kind == "Owner's call" || i.is_alert() => waiting.push(label(i)),
            // R0101-17: no work; named by id in a list of its own (`still_to_say`)
            ("open", _) if i.only_says() => {}
            ("open", _) => owed.push(label(i)),
            _ if i.in_work() => owed.push(format!("{} — in work with {}, not live yet", label(i), i.sessions.join(", "))),
            (_, Some(c)) if i.is_asked() => waiting.push(format!("{} — {}", label(i), asked_note(c.at))),
            ("dispatched", _) => done.push(format!("{} — handed to {}", label(i), if i.sessions.is_empty() { "a session".to_string() } else { i.sessions.join(", ") })),
            (state, Some(c)) => {
                let why = c.reason.as_deref().map(|r| format!(": {}", clip(r, 60))).unwrap_or_default();
                done.push(format!("{} — {} {}{why}", label(i), if c.how.is_empty() { state } else { c.how.as_str() }, when(c.at)))
            }
            (state, None) => done.push(format!("{} — {state}", label(i))),
        }
    }
    let skip = done.len().saturating_sub(DONE_SHOWN);
    done.drain(..skip);
    Some((waiting, owed, done))
}

/// The ids of the door's open items that are words to say or a fact to store (`Item::only_says`), oldest first.
pub fn still_to_say(st: &AppState, door: &str) -> Vec<String> {
    let mut all = read(st, door, |d| d.items.clone());
    all.sort_by_key(|i| i.opened_at);
    all.iter().filter(|i| i.state == "open" && !i.awaits_builder() && i.only_says()).map(|i| i.id.clone()).collect()
}

/// How a waiting Owner's call that was put to the owner reads on every owner list (R1225-18).
fn asked_note(at: u64) -> String {
    format!("asked {}, no answer yet: it waits on the owner — never ask it again, only his own words answer it (route_answered)", crate::usage::short_time(at))
}

/// R1224-17 (evaluation 12-24, #8618/#8626/#8662): MAIN's only owner list was the frozen roll-up's,
/// headed "(route ledger)" — it listed z.ai (R1220-1) as waiting days after the owner settled it, and
/// the per-turn `ROUTE open:` line shows open items only, so an ask fell out of every live view. Every
/// MAIN turn now carries the ledger's owner list as it stands (`rollup_lists`): what waits on the owner,
/// asked or not yet asked (R1225-18: an ask is no answer). `None`: the door has no ledger yet and no session
/// of its holds a question.
///
/// R1226-24 (12-26 02:42): the line read the ledger alone. The voice lead's question (the mute key) lived on its
/// card, so the line said nothing of it — not that it waited, nor, after his yes, that it no longer did — while
/// the roll-up of 21:12 still listed it. The sessions' open questions (`door_asks::held_questions`) stand in the
/// same line, in a clause of their own (the ledger's items never crowd them out), and "none" is said too.
pub fn owner_now_line(st: &AppState, door: &str) -> Option<String> {
    const SHOWN: usize = 8;
    let held = crate::door_asks::held_questions(st, door);
    let ledger = rollup_lists(st, door);
    let withdrawn = crate::door_asks::withdrawn_questions(st, door);
    if ledger.is_none() && held.is_empty() && withdrawn.is_empty() {
        return None;
    }
    let waiting = ledger.map(|(w, _, _)| w).unwrap_or_default();
    let asks: Vec<String> = held
        .iter()
        .map(|h| {
            let put = h.asked_at.map_or("not put to them yet: it goes out alone, in its own message".to_string(), |t| format!("asked {}, no answer yet", crate::usage::short_time(t)));
            format!("\"{}\": {} — {put}", clip(&h.title, 60), clip(&h.question, 140))
        })
        .collect();
    let list = |v: &[String], empty: &str| {
        if v.is_empty() {
            return empty.to_string();
        }
        // an ask's "asked HH:MM, no answer yet" is kept whole however much of the item is cut (R1225-18)
        let mut l: Vec<String> = v
            .iter()
            .take(SHOWN)
            .map(|e| match e.rfind(" — asked ") {
                Some(at) => format!("{}{}", clip(&e[..at], 110), &e[at..]),
                None => clip(e, 110),
            })
            .collect();
        if v.len() > SHOWN {
            l.push(format!("+{} more", v.len() - SHOWN));
        }
        l.join("; ")
    };
    let mut held_part = if asks.is_empty() { "none".to_string() } else { asks[..asks.len().min(SHOWN)].join("; ") };
    if asks.len() > SHOWN {
        held_part.push_str(&format!("; +{} more", asks.len() - SHOWN));
    }
    // R1227-27: named, for the lines above in the chat still hold it as asked
    let off = if withdrawn.is_empty() {
        String::new()
    } else {
        let l: Vec<String> = withdrawn.iter().take(SHOWN).map(|(q, title)| format!("\"{}\": {}", clip(title, 60), clip(q, 140))).collect();
        format!(" Withdrawn by the session that asked, off for good (never say one waits, never ask it): {}.", l.join("; "))
    };
    Some(format!(
        "Owner's list now (route ledger and your sessions' cards, live — it overrides any owner list in the roll-up or in older lines): waiting on the owner: {}. Your sessions' questions still with the owner: {held_part} (one that is not here: never say it waits; say it is answered only from the user's own words).{off}",
        list(&waiting, "nothing")
    ))
}

/// Ids as short as they go: `R1231-8 to -27, R1230-4`.
fn id_ranges(ids: &[&str]) -> String {
    let mut out: Vec<(String, u32, u32)> = Vec::new();
    for id in ids {
        let Some((day, n)) = id.rsplit_once('-').and_then(|(d, n)| Some((d, n.parse::<u32>().ok()?))) else { continue };
        match out.last_mut() {
            Some((d, _, to)) if d == day && n == *to + 1 => *to = n,
            _ => out.push((day.to_string(), n, n)),
        }
    }
    let one = |(d, a, b): &(String, u32, u32)| match b - a {
        0 => format!("{d}-{a}"),
        1 => format!("{d}-{a}, {d}-{b}"),
        _ => format!("{d}-{a} to -{b}"),
    };
    out.iter().map(one).collect::<Vec<_>>().join(", ")
}

/// The one line every MAIN turn carries while anything is open, capped. R1230-12: it was oldest first, so on 12-30 the
/// 45 items it cut off held every new repair. What nobody has comes first: an alert, what the owner said yes to, the
/// repairs; then his calls, MAIN's own jobs and the pitches — each group oldest first, and the repairs that do not fit
/// are named by id. Each item says its kind (and its dispatch count when it takes several sessions); the tail names the
/// way to close each kind that is open.
pub fn open_line(st: &AppState, door: &str) -> Option<String> {
    let mut open: Vec<Item> = read(st, door, |d| d.items.iter().filter(|i| i.is_open()).cloned().collect());
    if open.is_empty() {
        return None;
    }
    let nobody_has = |i: &Item| i.sessions.is_empty() && (i.to_build() || matches!(i.kind.as_str(), "Other" | "More")) && !i.asks_tell();
    let rank = |i: &Item| match i.kind.as_str() {
        _ if i.is_alert() => 0,
        _ if i.approved.is_some() && nobody_has(i) => 1,
        _ if nobody_has(i) => 2,
        // some of the sessions it takes have it, not all
        "Broken" | "Other" | "More" if !i.asks_tell() => 3,
        "Owner's call" => 4,
        "New" => 6,
        _ => 5,
    };
    open.sort_by_key(|i| (rank(i), i.opened_at));
    let has = |k: &str| open.iter().any(|i| i.kind == k);
    let mut tail = String::from(" — ");
    let mut ways: Vec<&str> = Vec::new();
    if open.iter().any(|i| matches!(i.kind.as_str(), "Broken" | "Other" | "More")) {
        ways.push("Broken: session_send to the topic's lead (no free slot needed), else a session_start, its id in it (N sessions: N of them, each naming the id)");
    }
    if open.iter().any(|i| i.approved.is_some()) {
        ways.push("approved: the owner's yes is on record — to the topic's lead or a building session_start, with its id");
    }
    if open.iter().any(Item::is_pitch) {
        ways.push("New: one `review` session_start with its id in the brief writes the pitch — only the owner's yes builds it, only his quoted no drops it, never a skip");
    }
    if has("Owner's call") {
        ways.push("Owner's call: ask the owner in this reply");
    }
    if open.iter().any(|i| i.asks_tell()) {
        ways.push("tell: say it to the owner in this reply, in its own words and numbers (no longer true: route_skip \"outdated: \" + what changed)");
    }
    if open.iter().any(|i| i.kind == "MAIN itself" && !i.asks_tell()) {
        ways.push(if open.iter().any(|i| i.asks_send()) {
            "MAIN itself: do it now, then librarian_remember naming its id (a send: session_send with its id in the message — a fact never closes it)"
        } else {
            "MAIN itself: do it now, then librarian_remember naming its id"
        });
    }
    if open.iter().any(|i| i.is_alert()) {
        ways.push("alert: tell the owner in this reply");
    }
    tail.push_str(&ways.join("; "));
    tail.push_str("; or route_skip <id> <reason>");
    let mut line = String::from("ROUTE open: ");
    let label = |i: &Item| {
        let progress = if i.need > 1 { format!(" {}/{} sessions", i.sessions.len(), i.need) } else { String::new() };
        if i.is_alert() {
            let rec = i.recovered_at.map(|t| format!(", recovered {}", crate::usage::short_time(t))).unwrap_or_default();
            format!("{} alert ({}{rec})", i.id, clip(i.text.trim_start_matches("[trunk alert]").trim(), LABEL_CHARS))
        } else {
            let send = if i.asks_send() {
                " send"
            } else if i.asks_tell() {
                " tell"
            } else {
                ""
            };
            // R1225-16: the item's ending ("— a review pitch", "— one fix session") is kept however much of its
            // text is cut: MAIN saw `R1224-26 New (coordinator rule: while the owner tests live with you, s…)` and
            // read a pitch as a rule in force (12-24 07:50)
            let end = if i.target.trim().is_empty() { String::new() } else { format!(" — {}", clip(&i.target, TARGET_CHARS)) };
            format!("{} {}{send}{progress} ({}{end}){}", i.id, i.kind, clip(&i.text, LABEL_CHARS), i.yes_note())
        }
    };
    let labels: Vec<String> = open.iter().map(label).collect();
    // never less than ITEMS_CHARS, however long the tail; when they do not all fit, room for the ids of the rest
    let mut budget = LINE_CHARS.saturating_sub(tail.chars().count() + 24).max(ITEMS_CHARS);
    if labels.iter().map(|l| l.chars().count() + 2).sum::<usize>() + line.chars().count() > budget && open.iter().any(nobody_has) {
        budget -= IDS_CHARS;
    }
    let mut shown = 0;
    for label in &labels {
        if shown > 0 && line.chars().count() + 2 + label.chars().count() > budget {
            break;
        }
        if shown > 0 {
            line.push_str(", ");
        }
        line.push_str(label);
        shown += 1;
    }
    if shown < open.len() {
        let left: Vec<&str> = open[shown..].iter().filter(|i| nobody_has(i)).map(|i| i.id.as_str()).collect();
        let ids = if left.is_empty() { String::new() } else { format!(" (nobody has: {})", clip(&id_ranges(&left), IDS_CHARS - 20)) };
        line.push_str(&format!(", +{} more open{ids}", open.len() - shown));
    }
    line.push_str(&tail);
    Some(line)
}

/// R1226-21: the items handed to a session whose fix is not live yet, oldest first — beside `open_line`, which
/// names only what still needs a hand-off, so none of these is started twice.
///
/// R1227-31: every one is named (it was the first 12, "+N more"), those of the same sessions together, each with the
/// branch on record; a session that was closed is said to be (R1227-30).
pub fn in_work_line(st: &AppState, door: &str) -> Option<String> {
    let mut work: Vec<Item> = read(st, door, |d| d.items.iter().filter(|i| i.in_work()).cloned().collect());
    if work.is_empty() {
        return None;
    }
    work.sort_by_key(|i| i.opened_at);
    // the more there are, the less of each one's words — never fewer items
    let label = match work.len() {
        ..=12 => LABEL_CHARS,
        ..=30 => LABEL_CHARS / 2,
        _ => 0,
    };
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    {
        let sessions = st.sessions.lock().unwrap();
        for i in &work {
            let who: Vec<String> = i.sessions.iter().map(|s| if sessions.get(s).is_some_and(|x| x.info["archived"] == true) { format!("{s} (closed)") } else { s.clone() }).collect();
            let branch = if i.branches.is_empty() { String::new() } else { format!(", branch {}", branch_list(i)) };
            let with = format!("with {}{branch}", who.join(", "));
            let item = if label == 0 { i.id.clone() } else { format!("{} ({})", i.id, clip(&i.text, label)) };
            match groups.iter_mut().find(|(w, _)| *w == with) {
                Some((_, items)) => items.push(item),
                None => groups.push((with, vec![item])),
            }
        }
    }
    let list: Vec<String> = groups.into_iter().map(|(with, items)| format!("{} {with}", items.join(", "))).collect();
    Some(format!(
        "ROUTE in work (handed off, not live yet — never call one done, no second session while its own still works): {} — each closes by itself when a deployed release carries its branch or a commit that names its id; a finished branch: send it to the integrator; a fix no release carries: route_skip <id> \"live on <where>\" once it runs",
        list.join("; ")
    ))
}

fn clip(s: &str, n: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() <= n {
        return t;
    }
    let mut out: String = t.chars().take(n).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod retire_tests {
    use super::facts_to_retire;

    /// R1228-13: the route lines that asked for it, 12-22 to 12-28, and lines that only name a fact.
    #[test]
    fn the_facts_an_item_retires_are_read_from_its_words() {
        for (line, want) in [
            ("retire facts #514, #516, #517 and #534; they are wrong and still active — librarian_supersede", vec![514, 516, 517, 534]),
            ("supersede librarian #496: the 19:03 line is not the skins line — librarian_supersede", vec![496]),
            ("supersede #496 by #510", vec![496]),
            ("remember: a lead stays on the list; #516 and #517 are wrong — librarian_remember", vec![516, 517]),
            ("remember: #514 is wrong (wrong id); #512 stands — librarian_remember", vec![514]),
            ("remember: the mute key is live 19:35; fact #523 is wrong, never ask for it again", vec![523]),
            ("forget #530 to #533", vec![530, 531, 532, 533]),
            ("remember: \"never mind\" was about one question, #518 stands — librarian_remember", vec![]),
            ("remember: roll-ups of 12-22 are wrong there, see #56, #72 and #82", vec![]),
        ] {
            assert_eq!(facts_to_retire(line), want, "{line}");
        }
    }
}
