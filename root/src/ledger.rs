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
//! with `librarian_remember`, or (d) for an alert, answers the owner in the turn that carried it.
//! While anything is open every MAIN turn shows one `ROUTE open:` line (`open_line`, appended to
//! the live `[tree]` view, so history keeps its bytes), and a session whose items are open is not
//! closed (`open_ids_for`).

use std::collections::{BTreeMap, HashSet};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AppState, now_ms};

/// How a done wake of a report that carries a ROUTE ends (instead of `tree::OUTCOME_ASK`).
pub const ROUTE_ASK: &str = "Dispatch each ROUTE item now (one session_start per item with its id in the brief, or route_skip it with a reason), then tell the user.";

/// What the `ROUTE open:` line may grow to; the rest is counted.
const LINE_CHARS: usize = 700;
/// How much of an item's text the line shows.
const LABEL_CHARS: usize = 56;
/// Closed items older than this leave the file (open ones never do).
const KEEP_CLOSED_MS: u64 = 14 * 86_400_000;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct ClosedBy {
    /// `dispatched` | `skipped` | `answered` | `remembered`
    pub how: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub at: u64,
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
    /// the session whose report held it (`external` for an alert)
    pub source: String,
    #[serde(default)]
    pub source_title: String,
    /// the inbox event it came from
    #[serde(default)]
    pub event: String,
    pub opened_at: u64,
    /// `open` | `dispatched` | `skipped` | `closed`
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_by: Option<ClosedBy>,
    /// an alert: the outage ended at this time ("answers again" annotates, never closes)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovered_at: Option<u64>,
    /// an alert: the MAIN turn (message id) whose context carried it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carried_by: Option<String>,
}

impl Item {
    fn is_open(&self) -> bool {
        self.state == "open"
    }
    fn is_alert(&self) -> bool {
        self.kind == "Alert"
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
struct Door {
    /// next free number per date (`1217` → 6)
    #[serde(default)]
    seq: BTreeMap<String, u32>,
    #[serde(default)]
    items: Vec<Item>,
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
        d.items.retain(|i| i.is_open() || i.closed_by.as_ref().is_none_or(|c| c.at >= cut));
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
}

fn header_at(body: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(i) = body[from..].find("ROUTE") {
        let at = from + i;
        let before_ok = body[..at].chars().next_back().is_none_or(|c| !c.is_alphanumeric());
        let rest = body[at + 5..].trim_start_matches(' ');
        if before_ok && (rest.starts_with('—') || rest.starts_with('–') || rest.starts_with("- ") || rest.starts_with(':')) {
            return Some(at + 5);
        }
        from = at + 5;
    }
    None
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
    let Some(h) = header_at(body) else { return Vec::new() };
    let rest = &body[h..];
    // the number 1 must come soon after the header line's own words
    let Some((_, mut pos)) = marker(rest, 1, 0).filter(|(i, _)| *i < 400) else { return Vec::new() };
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
            let tail: Vec<&str> = lines.map(str::trim).take_while(|l| l.starts_with('+')).collect();
            raws.push((n, first));
            raws.extend(tail.iter().map(|s| (n + 1, s.to_string())));
            break;
        }
        raws.push((n, raw));
        n += 1;
        pos = next.map(|(_, p)| p).unwrap_or(rest.len());
    }
    let mut out = Vec::new();
    for (n, raw) in raws {
        let raw = raw.trim().trim_matches('*').trim();
        // `+2 more: …` inside a flattened last item starts an item of its own
        let (main, more) = match find_more(raw) {
            Some(i) => (raw[..i].trim(), Some(raw[i..].trim())),
            None => (raw, None),
        };
        if !main.is_empty() {
            for (k, line) in split_main_itself(main).into_iter().enumerate() {
                let mut l = line_of(&line);
                l.n = n + 100 * k;
                l.text = clip(&l.text, 300);
                out.push(l);
            }
        }
        if let Some(m) = more.filter(|m| !m.is_empty()) {
            out.push(RouteLine { n: n + 1, kind: "More".into(), text: clip(m, 200), target: String::new() });
        }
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

/// "New — one pitch …; MAIN itself: store the owner rulings" is two items.
fn split_main_itself(s: &str) -> Vec<String> {
    for sep in ["; MAIN itself:", ". MAIN itself:", " MAIN itself:"] {
        if let Some(i) = s.find(sep) {
            if i > 0 && !s.starts_with("MAIN itself") {
                let (a, b) = (s[..i].trim(), s[i + sep.len() - "MAIN itself:".len()..].trim());
                return vec![a.to_string(), b.to_string()];
            }
        }
    }
    vec![s.to_string()]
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
    // "MAIN itself: store …" (a colon, no dash)
    if low.starts_with("main itself") {
        let text = s["main itself".len()..].trim_start_matches([':', '—', '–', '-', ' ']).trim();
        return RouteLine { n: 0, kind: "MAIN itself".into(), text: text.to_string(), target: String::new() };
    }
    let seps = [" — ", " – ", " - "];
    let first = seps.iter().filter_map(|p| s.find(p).map(|i| (i, p.len()))).min_by_key(|(i, _)| *i);
    let Some((i, l)) = first else { return RouteLine { n: 0, kind: "Other".into(), text: s.to_string(), target: String::new() } };
    let Some(kind) = kind_of(&s[..i]) else { return RouteLine { n: 0, kind: "Other".into(), text: s.to_string(), target: String::new() } };
    let rest = s[i + l..].trim();
    // the target is what follows the LAST dash ("… — one fix session")
    let last = seps.iter().filter_map(|p| rest.rfind(p).map(|i| (i, p.len()))).max_by_key(|(i, _)| *i);
    match last {
        Some((j, l)) => RouteLine { n: 0, kind: kind.into(), text: rest[..j].trim().to_string(), target: rest[j + l..].trim().to_string() },
        None => RouteLine { n: 0, kind: kind.into(), text: rest.to_string(), target: String::new() },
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

// ── filing ─────────────────────────────────────────────────────────────────────────────────

fn is_alert_text(t: &str) -> bool {
    t.trim_start().to_lowercase().starts_with("[trunk alert]")
}

/// A report reached the door: its ROUTE block opens items, a trunk alert opens an alert.
/// Called from `tree::deliver` for a coordinator.
pub fn on_report(st: &AppState, door: &str, ev: &Value) {
    let from = ev["from"].as_str().unwrap_or_default();
    let body = ev["body"].as_str().filter(|b| !b.is_empty()).or(ev["title"].as_str()).unwrap_or_default();
    let event = ev["id"].as_str().unwrap_or_default().to_string();
    let now = now_ms();
    if from == "external" {
        if !is_alert_text(body) {
            return;
        }
        let low = body.to_lowercase();
        if low.contains("answers again") {
            // the outage the alert told of is over: annotate what is still open, never close it
            edit(st, door, |d| {
                let mut any = false;
                for i in d.items.iter_mut().filter(|i| i.is_open() && i.is_alert() && i.recovered_at.is_none()) {
                    let l = i.text.to_lowercase();
                    if l.contains("not answering") || l.contains("went down") || l.contains("stayed down") {
                        i.recovered_at = Some(now);
                        any = true;
                    }
                }
                ((), any)
            });
            return;
        }
        let text = clip(body.trim(), 300);
        edit(st, door, |d| {
            if d.items.iter().any(|i| i.is_open() && i.is_alert() && i.text == text) {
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
                ..Default::default()
            });
            ((), true)
        });
        return;
    }
    let lines = parse_route(body);
    if lines.is_empty() {
        return;
    }
    let title = ev["title"].as_str().unwrap_or_default().to_string();
    let report = ev["links"].as_array().and_then(|l| l.first()).and_then(Value::as_str).map(String::from).unwrap_or_else(|| format!("session_read id={from}"));
    edit(st, door, |d| {
        let mut changed = false;
        for l in lines {
            // the same item said again: update it while open, never open it twice. The same words,
            // or nearly the same words at the same place in the route
            let same = |i: &Item| i.source == from && !i.is_alert() && (norm(&i.text) == norm(&l.text) || (i.n == l.n && same_text(&i.text, &l.text)));
            if let Some(i) = d.items.iter_mut().find(|i| same(i)) {
                if i.is_open() && (i.text != l.text || i.kind != l.kind || i.target != l.target) {
                    (i.text, i.kind, i.target) = (l.text.clone(), l.kind.clone(), l.target.clone());
                    changed = true;
                }
                continue;
            }
            let id = next_id(d, now);
            let target = if l.kind == "More" { report.clone() } else { l.target.clone() };
            d.items.push(Item {
                id,
                kind: l.kind,
                text: l.text,
                n: l.n,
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
        ((), changed)
    });
}

/// The events a MAIN turn (message `msg_id`) carried: an alert among them is told in that turn.
/// An alert an earlier turn carried and did not answer (it replied `(quiet)`) is in front of MAIN
/// again in this turn's ROUTE line: this turn carries it too.
pub fn carried(st: &AppState, door: &str, event_ids: &[String], msg_id: &str) {
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.is_open() && i.is_alert()) {
            if event_ids.contains(&i.event) || i.carried_by.is_some() {
                i.carried_by = Some(msg_id.to_string());
                any = true;
            }
        }
        ((), any)
    });
}

/// A MAIN turn ended with `reply`: the alerts it carried are answered, unless the reply is
/// `(quiet)` or empty.
pub fn turn_ended(st: &AppState, door: &str, turn_id: &str, reply: &str) {
    if reply.trim().is_empty() || crate::is_quiet(reply) {
        return;
    }
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.is_open() && i.is_alert() && i.carried_by.as_deref() == Some(turn_id)) {
            i.state = "closed".into();
            i.closed_by = Some(ClosedBy { how: "answered".into(), at: now, ..Default::default() });
            any = true;
        }
        ((), any)
    });
}

/// MAIN called a tree tool: a `session_start` / `session_send` that went through closes the items
/// its brief names or quotes.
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
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.is_open()) {
            let by_id = mentions_id(brief, &i.id) || mentions_id(title, &i.id);
            // alerts, "more" lines and MAIN's own items close by id only
            let by_text = !matches!(i.kind.as_str(), "Alert" | "More" | "MAIN itself") && quotes(brief, &i.text);
            if by_id || by_text {
                i.state = "dispatched".into();
                i.closed_by = Some(ClosedBy { how: "dispatched".into(), session: session.clone(), at: now, ..Default::default() });
                any = true;
            }
        }
        ((), any)
    });
}

/// MAIN kept a fact with `librarian_remember`: a "MAIN itself" item the fact names (its id, or
/// most of its words) is done.
pub fn remembered(st: &AppState, door: &str, input: &Value) {
    let fact = format!("{} {}", input["topic"].as_str().unwrap_or_default(), input["fact"].as_str().unwrap_or_default());
    let have: HashSet<String> = tokens(&fact).into_iter().collect();
    let now = now_ms();
    edit(st, door, |d| {
        let mut any = false;
        for i in d.items.iter_mut().filter(|i| i.is_open() && i.kind == "MAIN itself") {
            let words: Vec<String> = tokens(&i.text).into_iter().filter(|w| w.chars().count() >= 4).collect();
            let hit = words.iter().filter(|w| have.contains(*w)).count();
            if mentions_id(&fact, &i.id) || (hit >= 2 && hit as f64 >= 0.4 * words.len() as f64) {
                i.state = "closed".into();
                i.closed_by = Some(ClosedBy { how: "remembered".into(), at: now, ..Default::default() });
                any = true;
            }
        }
        ((), any)
    });
}

/// `route_skip <id> <reason>`: the item is let go on purpose, the reason is kept.
pub fn skip(st: &AppState, door: &str, id: &str, reason: &str) -> Result<String, String> {
    let (id, reason) = (id.trim(), reason.trim());
    if id.is_empty() {
        return Err("route_skip needs the item's id (R1217-2)".into());
    }
    if reason.chars().count() < 4 {
        return Err("route_skip needs a reason: why this item is not dispatched".into());
    }
    let now = now_ms();
    edit(st, door, |d| {
        let Some(i) = d.items.iter_mut().find(|i| i.id.eq_ignore_ascii_case(id)) else {
            let open: Vec<String> = d.items.iter().filter(|i| i.is_open()).map(|i| i.id.clone()).collect();
            return (Err(format!("no ledger item {id}; open: {}", if open.is_empty() { "none".into() } else { open.join(", ") })), false);
        };
        if !i.is_open() {
            return (Err(format!("{} is already {} — nothing to skip", i.id, i.state)), false);
        }
        i.state = "skipped".into();
        i.closed_by = Some(ClosedBy { how: "skipped".into(), reason: Some(reason.to_string()), at: now, ..Default::default() });
        (Ok(format!("skipped {}: {reason}", i.id)), true)
    })
}

/// The open items whose report came from one of `sessions` — a session closed while these are
/// open drops its route (`tree::close`).
pub fn open_ids_for(st: &AppState, door: &str, sessions: &[String]) -> Vec<String> {
    read(st, door, |d| d.items.iter().filter(|i| i.is_open() && sessions.contains(&i.source)).map(|i| i.id.clone()).collect())
}

/// A route item (not an alert) is still open: MAIN owes a hand-off.
pub fn has_open_work(st: &AppState, door: &str) -> bool {
    read(st, door, |d| d.items.iter().any(|i| i.is_open() && !i.is_alert()))
}

/// Every item of the door (tests and the phone's view).
#[allow(dead_code)]
pub fn items(st: &AppState, door: &str) -> Vec<Item> {
    read(st, door, |d| d.items.clone())
}

/// The one line every MAIN turn carries while anything is open: oldest first, capped.
pub fn open_line(st: &AppState, door: &str) -> Option<String> {
    let mut open: Vec<Item> = read(st, door, |d| d.items.iter().filter(|i| i.is_open()).cloned().collect());
    if open.is_empty() {
        return None;
    }
    open.sort_by_key(|i| i.opened_at);
    let tail_for = |open: &[Item]| {
        let mut t = String::from(" — dispatch each (put its id in the brief) or route_skip <id> <reason> it");
        if open.iter().any(|i| i.kind == "MAIN itself") {
            t.push_str("; a MAIN-itself item: librarian_remember it naming its id");
        }
        if open.iter().any(|i| i.is_alert()) {
            t.push_str("; an alert: answer the owner in a turn (not (quiet))");
        }
        t
    };
    let tail = tail_for(&open);
    let mut line = String::from("ROUTE open: ");
    let budget = LINE_CHARS.saturating_sub(tail.chars().count() + 24);
    let mut shown = 0;
    for (n, i) in open.iter().enumerate() {
        let label = if i.is_alert() {
            let rec = i.recovered_at.map(|t| format!(", recovered {}", crate::usage::short_time(t))).unwrap_or_default();
            format!("{} ({}{rec})", i.id, clip(i.text.trim_start_matches("[trunk alert]").trim(), LABEL_CHARS))
        } else {
            format!("{} ({})", i.id, clip(&i.text, LABEL_CHARS))
        };
        let sep = if n == 0 { 0 } else { 2 };
        if shown > 0 && line.chars().count() + sep + label.chars().count() > budget {
            break;
        }
        if n > 0 {
            line.push_str(", ");
        }
        line.push_str(&label);
        shown += 1;
    }
    if shown < open.len() {
        line.push_str(&format!(", +{} more open", open.len() - shown));
    }
    line.push_str(&tail);
    Some(line)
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
