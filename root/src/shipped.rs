//! What is live on this root, as the deploys left it (evaluation 12-27, R1227-16..18): which release each unit runs, what
//! the last day's releases held, and since when a commit runs.
//!
//! - R1227-16: a deploy never touched the card of the session that built the work, so a card said "not live yet" from
//!   09:15 on for a fix that was live at 09:40, and MAIN told the owner so five times. A card that names a live commit now
//!   says "LIVE since …" beside whatever the session last wrote.
//! - R1227-17/18: beside a roll-up the brain put one release id, its own: what a release held was lost with the lines the
//!   roll-up replaced, and an app-only deploy was invisible. The releases now stand in MAIN's stored roll-up (`kept`),
//!   the newer ones beside it (`facts`), and each unit's release in its [tree] (`units_line`).
//!
//! The source is the deploy log, never a session's words: `hub-units.sh deploy` runs scripts/routes-live.py once a release
//! passed its health check, and that leaves `<data>/routes-live.json`. A root that is not deployed that way (a joined
//! root) has no such file, and nothing here says anything.

use crate::{AppState, Session};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Shipped {
    /// unit (`brain`, `app`, …) → the release it runs
    units: BTreeMap<String, String>,
    /// the good deploys of the last three days up to the newest one, oldest first
    releases: Vec<Release>,
    /// when a deploy went live (ms) → its release: the `live since` of a commit names it
    deploys: BTreeMap<String, String>,
    /// full commit id → (live since, committed), ms; sorted, so a short id is a range
    commits: BTreeMap<String, (u64, u64)>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Release {
    id: String,
    at: u64,
    units: Vec<String>,
    branches: Vec<String>,
    more: usize,
}

/// The file as it stands. Read again only when it changed: MAIN's [tree] asks once per card, every turn.
pub fn load(data_dir: &Path) -> Arc<Shipped> {
    type Seen = HashMap<PathBuf, (SystemTime, u64, Arc<Shipped>)>;
    static SEEN: OnceLock<Mutex<Seen>> = OnceLock::new();
    let path = data_dir.join("routes-live.json");
    let Some((at, len)) = std::fs::metadata(&path).ok().and_then(|m| Some((m.modified().ok()?, m.len()))) else { return Arc::default() };
    let mut seen = SEEN.get_or_init(Mutex::default).lock().unwrap();
    if let Some((_, _, s)) = seen.get(&path).filter(|(t, l, _)| (*t, *l) == (at, len)) {
        return s.clone();
    }
    // (a file from before 12-27 has only the route ids: every field empty)
    let s: Arc<Shipped> = Arc::new(std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default());
    seen.insert(path, (at, len, s.clone()));
    s
}

/// How far back a release is told in full, and what is kept of an older one.
const DAY_MS: u64 = 24 * 3600 * 1000;
const OLD_PIECES: usize = 2;

/// Opens the releases the brain writes under MAIN's stored roll-up (`Shipped::kept`).
pub(crate) const KEPT: &str = "[Releases, written by the brain from the deploy log, oldest first; each with what it merged:]";

/// A stored roll-up without the releases under it.
pub fn without_kept(summary: &str) -> &str {
    summary.split_once(KEPT).map_or(summary, |(s, _)| s.trim_end())
}

impl Release {
    /// `12-26 09:40 CET 20261226-0929-569cf86d (app, app-tailnet): feat/x · fix/y · +2 more`
    fn line(&self, pieces: usize) -> String {
        let named = &self.branches[..self.branches.len().min(pieces)];
        let held = if named.is_empty() { "nothing merged".to_string() } else { named.join(" · ") };
        let left = self.more + self.branches.len() - named.len();
        let more = if left > 0 { format!(" · +{left} more") } else { String::new() };
        let at = crate::provider::local_time(self.at);
        format!("{} {} ({}): {held}{more}", at.get(5..).unwrap_or(&at), self.id, self.units.join(", "))
    }
}

/// The words of `text` that can be a commit id: 7 to 40 hex digits, each once. One in 43 short ids is digits only
/// (12-27, a gate's own commit 85409058): such a word counts only when it is a commit that runs (`reads_as_commit`).
pub(crate) fn commit_words(text: &str) -> Vec<&str> {
    let mut out: Vec<&str> = Vec::new();
    for w in text.split(|c: char| !c.is_ascii_alphanumeric()) {
        let hex = (7..=40).contains(&w.len()) && w.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
        if hex && !out.contains(&w) {
            out.push(w);
        }
    }
    out
}

/// Letters and digits both: not a date, a count or a word ("facade").
pub(crate) fn reads_as_commit(w: &str) -> bool {
    w.bytes().any(|b| b.is_ascii_digit()) && w.bytes().any(|b| b.is_ascii_alphabetic())
}

impl Shipped {
    fn commit(&self, word: &str) -> Option<(u64, u64)> {
        self.commits.range(word.to_string()..).next().filter(|(c, _)| c.starts_with(word)).map(|(_, v)| *v)
    }

    /// `LIVE since 12-26 09:40 in 20261226-0929-569cf86d (commit 5a4c6954)` for the newest commit `text` names that runs
    /// now and was made after the session began (`born`): a report names the release it was cut from too, and that one was live all along. The other
    /// commit ids in `text` that are not known to run are named, so one live half never reads as all of it.
    fn live_since(&self, text: &str, born: u64) -> Option<String> {
        let (mut live, mut rest): (Vec<(u64, u64, &str)>, Vec<&str>) = (Vec::new(), Vec::new());
        for w in commit_words(text) {
            match self.commit(w) {
                Some((since, made)) if made >= born => live.push((made, since, w)),
                Some(_) => {}
                None if reads_as_commit(w) => rest.push(w),
                None => {}
            }
        }
        let (_, since, word) = live.into_iter().max()?;
        let short = |w: &str| w[..w.len().min(8)].to_string();
        let rest = if rest.is_empty() { String::new() } else { format!("; not seen live: {}", rest.iter().take(3).map(|w| short(w)).collect::<Vec<_>>().join(", ")) };
        let release = self.deploys.get(&since.to_string()).map(|r| format!(" in {r}")).unwrap_or_default();
        Some(format!("LIVE since {}{release} (commit {}{rest}, from the deploy log)", crate::usage::short_time(since), short(word)))
    }

    /// The other units' releases, newest first: `app, app-tailnet run 2026…`, `bridge runs 2026…`.
    fn others(&self) -> Vec<String> {
        let mut by_release: Vec<(&str, Vec<&str>)> = Vec::new();
        for (unit, id) in self.units.iter().filter(|(u, _)| *u != "brain") {
            match by_release.iter_mut().find(|(r, _)| r == id) {
                Some((_, us)) => us.push(unit),
                None => by_release.push((id, vec![unit])),
            }
        }
        by_release.sort_by(|a, b| b.0.cmp(a.0));
        by_release.iter().map(|(r, us)| format!("{} {} {r}", us.join(", "), if us.len() == 1 { "runs" } else { "run" })).collect()
    }

    /// MAIN's [tree] line (R1227-18). `brain` = the release this process runs, surer than the log.
    pub fn units_line(&self, brain: &str) -> Option<String> {
        let others = self.others();
        (!others.is_empty()).then(|| format!("LIVE NOW on this root, unit by unit (they can differ: never one release for all): brain runs {brain}; {}", others.join("; ")))
    }

    /// The releases of the last day before the newest one.
    fn day(&self) -> impl Iterator<Item = &Release> {
        let from = self.releases.last().map_or(0, |r| r.at.saturating_sub(DAY_MS));
        self.releases.iter().filter(move |r| r.at >= from)
    }

    /// The releases in words, for the facts beside a roll-up, right after the brain's own: that one is read from the
    /// folder this process runs in, surer than the log. One that `summary` already lists (`kept`) is left out.
    pub fn facts(&self, summary: &str) -> String {
        let mut out = String::new();
        let others = self.others();
        if !others.is_empty() {
            out.push_str(&format!(" (that is the brain's; {})", others.join("; ")));
        }
        let each: Vec<String> = self.day().map(|r| r.line(usize::MAX)).filter(|l| !summary.contains(l)).collect();
        if !each.is_empty() {
            out.push_str(&format!("; the last day's releases and what each merged, all live unless a later one took it back:\n{}\n", each.join("\n")));
        }
        out
    }

    /// The releases of the last three days, for the end of MAIN's stored roll-up (R1227-17): the summary kept a release's
    /// id and lost what it held, or lost both. The last day's in full, an older one with its first pieces.
    pub fn kept(&self) -> String {
        if self.releases.is_empty() {
            return String::new();
        }
        let old = self.releases.len() - self.day().count();
        let each: Vec<String> = self.releases.iter().enumerate().map(|(i, r)| r.line(if i < old { OLD_PIECES } else { usize::MAX })).collect();
        format!("\n\n{KEPT}\n{}", each.join("\n"))
    }
}

/// What the deploy log says of the work `s` reports: its card and its last answer name the commit.
pub fn note(st: &AppState, s: &Session) -> Option<String> {
    let shipped = load(&st.data_dir);
    if shipped.commits.is_empty() {
        return None;
    }
    let text = last_words(s);
    shipped.live_since(&text, s.info["time"]["created"].as_u64().unwrap_or(0))
}

/// What a session last said of its work: its card and its last answer.
pub(crate) fn last_words(s: &Session) -> String {
    let card = &s.info["card"];
    let mut text: String = ["headline", "summary", "needs"].iter().filter_map(|k| card[*k].as_str()).collect::<Vec<_>>().join("\n");
    if let Some(m) = s.messages.iter().rev().find(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_number()) {
        text.push('\n');
        text.push_str(&crate::message_text(m));
    }
    text
}
