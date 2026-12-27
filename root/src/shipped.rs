//! What is live on this root, as the deploys left it (evaluation 12-27, R1227-16..18): which release each unit runs, what
//! the last day's releases held, and since when a commit runs.
//!
//! - R1227-16: a deploy never touched the card of the session that built the work, so a card said "not live yet" from
//!   09:15 on for a fix that was live at 09:40, and MAIN told the owner so five times. A card that names a live commit now
//!   says "LIVE since …" beside whatever the session last wrote.
//! - R1227-17/18: beside a roll-up the brain put one release id, its own: what a release held was lost with the lines the
//!   roll-up replaced, and an app-only deploy was invisible.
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
    /// the good deploys of the day up to the newest one, oldest first
    releases: Vec<Release>,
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

/// The words of `text` that can be a commit id: 7 to 40 hex digits, each once. One in 43 short ids is digits only
/// (12-27, a gate's own commit 85409058): such a word counts only when it is a commit that runs (`reads_as_commit`).
fn commit_words(text: &str) -> Vec<&str> {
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
fn reads_as_commit(w: &str) -> bool {
    w.bytes().any(|b| b.is_ascii_digit()) && w.bytes().any(|b| b.is_ascii_alphabetic())
}

impl Shipped {
    fn commit(&self, word: &str) -> Option<(u64, u64)> {
        self.commits.range(word.to_string()..).next().filter(|(c, _)| c.starts_with(word)).map(|(_, v)| *v)
    }

    /// `LIVE since 12-26 09:40 (commit 5a4c6954)` for the newest commit `text` names that runs now and was made after the
    /// session began (`born`): a report names the release it was cut from too, and that one was live all along. The other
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
        Some(format!("LIVE since {} (commit {}{rest}, from the deploy log)", crate::usage::short_time(since), short(word)))
    }

    /// The releases in words, for the facts beside a roll-up, right after the brain's own: that one is read from the
    /// folder this process runs in, surer than the log.
    pub fn facts(&self) -> String {
        let mut by_release: Vec<(&str, Vec<&str>)> = Vec::new();
        for (unit, id) in self.units.iter().filter(|(u, _)| *u != "brain") {
            match by_release.iter_mut().find(|(r, _)| r == id) {
                Some((_, us)) => us.push(unit),
                None => by_release.push((id, vec![unit])),
            }
        }
        by_release.sort_by(|a, b| b.0.cmp(a.0));
        let mut out = String::new();
        if !by_release.is_empty() {
            let each: Vec<String> = by_release.iter().map(|(r, us)| format!("{} {} {r}", us.join(", "), if us.len() == 1 { "runs" } else { "run" })).collect();
            out.push_str(&format!(" (that is the brain's; {})", each.join("; ")));
        }
        if !self.releases.is_empty() {
            let each: Vec<String> = self
                .releases
                .iter()
                .map(|r| {
                    let held = if r.branches.is_empty() { "nothing merged".to_string() } else { r.branches.join(" · ") };
                    let more = if r.more > 0 { format!(" · +{} more", r.more) } else { String::new() };
                    let at = crate::provider::local_time(r.at);
                    format!("{} {} ({}): {held}{more}", at.get(5..).unwrap_or(&at), r.id, r.units.join(", "))
                })
                .collect();
            out.push_str(&format!("; the last day's releases and what each merged, all live unless a later one took it back:\n{}\n", each.join("\n")));
        }
        out
    }
}

/// What the deploy log says of the work `s` reports: its card and its last answer name the commit.
pub fn note(st: &AppState, s: &Session) -> Option<String> {
    let shipped = load(&st.data_dir);
    if shipped.commits.is_empty() {
        return None;
    }
    let card = &s.info["card"];
    let mut text: String = ["headline", "summary", "needs"].iter().filter_map(|k| card[*k].as_str()).collect::<Vec<_>>().join("\n");
    if let Some(m) = s.messages.iter().rev().find(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_number()) {
        text.push('\n');
        text.push_str(&crate::message_text(m));
    }
    shipped.live_since(&text, s.info["time"]["created"].as_u64().unwrap_or(0))
}
