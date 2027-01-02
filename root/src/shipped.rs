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
//! - R0101-33 (evaluation 01-01): a card whose commits run nowhere got no line at all, so MAIN's "gone from the settings page"
//!   (#11529, live 95 minutes later) had nothing against it. Such a card now says "NOT LIVE" and the commit. Only for a
//!   commit of the repository the releases are built from (`Shipped::stand`): a skin's or an app's own commit is in no
//!   deploy log and says nothing. R0101-32 (live_claims.rs) checks MAIN's replies by the same rule.
//!
//! The source is the deploy log, never a session's words: `hub-units.sh deploy` runs scripts/routes-live.py once a release
//! passed its health check, and that leaves `<data>/routes-live.json`. A root that is not deployed that way (a joined
//! root) has no such file, and nothing here says anything.

use crate::{AppState, Session};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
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
    /// full ids of the commits that run in some of their units, not in all
    part: Vec<String>,
    /// when the file was written, ms
    at: u64,
    /// the repository the releases are built from ("" in a file from before 01-01: then nothing is called NOT LIVE)
    git: String,
}

/// Where a commit stands, by the deploy log.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Stand {
    Live { since: u64, made: u64 },
    /// of this repository, and in none of the units it changes
    NotLive { made: u64 },
    /// another project's, one older than the log tells of, or no commit at all
    Unknown,
}

/// How far back `commits` goes (COMMIT_DAYS in scripts/routes-live.py): an older commit it does not have is no news.
const LOG_MS: u64 = 7 * DAY_MS;
/// The branch every other one starts from and takes in ("Merge tree-next").
const TRUNK: &str = "tree-next";
/// How long "this repository has no such commit" holds.
const MISS_MS: u64 = 10 * 60 * 1000;

/// commit → when it was made (ms), its parents
type History<'a> = HashMap<&'a str, (u64, Vec<&'a str>)>;

/// (repository, commit word) → when it was made (`None`: not there), and when that was asked.
type Made = HashMap<(String, String), (Option<u64>, u64)>;
fn made() -> &'static Mutex<Made> {
    static MADE: OnceLock<Mutex<Made>> = OnceLock::new();
    MADE.get_or_init(Mutex::default)
}

/// How long git may take for one answer. A turn waits for it: a repository on a disk that hangs answers nothing, and
/// nothing is said of its commits then.
const GIT_LIMIT: std::time::Duration = std::time::Duration::from_secs(3);

/// What git prints for `args` in `repo`, with `input` on its stdin; `None` when it fails or takes too long.
fn git(repo: &str, args: &[&str], input: &str) -> Option<Vec<u8>> {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    let mut c = Command::new("git").arg("--git-dir").arg(repo).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let (mut stdin, mut stdout) = (c.stdin.take()?, c.stdout.take()?);
    // (written beside the read: a long list would fill both pipes)
    let text = input.to_string();
    std::thread::spawn(move || stdin.write_all(text.as_bytes()));
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let read = stdout.read_to_end(&mut out);
        let _ = tx.send(read.map(|_| out));
    });
    let Ok(out) = rx.recv_timeout(GIT_LIMIT) else {
        eprintln!("shipped: git {} gave no answer in {} s: stopped", args[0], GIT_LIMIT.as_secs());
        let _ = c.kill();
        // (one stuck on its disk ends only when the disk answers: not waited for here)
        std::thread::spawn(move || c.wait());
        return None;
    };
    out.ok().filter(|_| c.wait().is_ok_and(|s| s.success()))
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

/// The head of a release id ("20261231-2230-f4d93592" → "f4d93592"), `None` for any other word.
pub(crate) fn release_head(word: &str) -> Option<&str> {
    let digits = |x: &str, n: usize| x.len() == n && x.bytes().all(|b| b.is_ascii_digit());
    match word.split('-').collect::<Vec<_>>()[..] {
        [day, time, head] if digits(day, 8) && digits(time, 4) && commit_words(head) == [head] => Some(head),
        _ => None,
    }
}

impl Shipped {
    /// Asks the repository once which of the commit words in `texts` are its own, and when each was made: one git call
    /// for all that are not known yet (30 ms for 270 words), none when all are. Never call it with the sessions locked.
    pub(crate) fn learn<'a>(&self, texts: impl IntoIterator<Item = &'a str>) {
        if self.git.is_empty() {
            return;
        }
        let now = crate::now_ms();
        let mut ask: Vec<&str> = texts.into_iter().flat_map(commit_words).filter(|w| reads_as_commit(w) && self.commit(w).is_none()).collect();
        ask.sort_unstable();
        ask.dedup();
        {
            let known = made().lock().unwrap();
            ask.retain(|w| known.get(&(self.git.clone(), w.to_string())).is_none_or(|(m, at)| m.is_none() && now.saturating_sub(*at) > MISS_MS));
        }
        if ask.is_empty() {
            return;
        }
        let input: String = ask.iter().map(|w| format!("{w}^{{commit}}\n")).collect();
        let Some(out) = git(&self.git, &["cat-file", "--batch"], &input) else { return };
        let mut known = made().lock().unwrap();
        let mut rest = &out[..];
        for w in ask {
            let Some(end) = rest.iter().position(|b| *b == b'\n') else { break };
            let head = String::from_utf8_lossy(&rest[..end]).to_string();
            rest = &rest[end + 1..];
            // `<sha> commit <size>`, the commit, a line end; or `<word> missing` / `<word> ambiguous`
            let mut at = None;
            if let [_, "commit", size] = head.split(' ').collect::<Vec<_>>()[..] {
                let size = size.parse::<usize>().unwrap_or(0).min(rest.len());
                let body = String::from_utf8_lossy(&rest[..size]);
                at = body.lines().find_map(|l| l.strip_prefix("committer ")?.rsplit(' ').nth(1)?.parse::<u64>().ok()).map(|s| s * 1000);
                rest = &rest[(size + 1).min(rest.len())..];
            }
            known.insert((self.git.clone(), w.to_string()), (at, now));
        }
    }

    /// Does the file say which repository it was read from?
    pub(crate) fn knows_git(&self) -> bool {
        !self.git.is_empty()
    }

    /// Where a release stands, by its full id: a unit runs exactly that one, or none does (never deployed, or replaced
    /// in every unit). Unknown where the log names no units, or the id's commit is not of this repository.
    fn release(&self, id: &str, head: &str) -> Stand {
        if self.git.is_empty() || self.units.is_empty() {
            return Stand::Unknown;
        }
        let since = self.deploys.iter().filter(|(_, r)| *r == id).filter_map(|(at, _)| at.parse().ok()).max();
        if self.units.values().any(|r| r == id) {
            let since = since.unwrap_or(self.at);
            return Stand::Live { since, made: since };
        }
        let asked = || made().lock().unwrap().get(&(self.git.clone(), head.to_string())).and_then(|(m, _)| *m);
        since.or_else(|| self.commit(head).map(|c| c.1)).or_else(asked).map_or(Stand::Unknown, |made| Stand::NotLive { made })
    }

    /// Did the release `id` go live here in the last week, whatever runs now?
    pub(crate) fn was_deployed(&self, id: &str) -> bool {
        self.deploys.values().any(|r| r == id)
    }

    /// Where the commit or the release `word` stands. Reads only what `learn` asked before.
    pub(crate) fn stand(&self, word: &str) -> Stand {
        if let Some(head) = release_head(word) {
            return self.release(word, head);
        }
        if let Some((since, made)) = self.commit(word) {
            return Stand::Live { since, made };
        }
        if self.git.is_empty() || !reads_as_commit(word) || self.part.iter().any(|c| c.starts_with(word)) {
            return Stand::Unknown;
        }
        // the release a unit runs is named by its head, and that can be a commit no unit needed (a test, 01-01 6a877a4a)
        let head = |id: &str| id.rsplit('-').next().is_some_and(|h| h.len() >= 7 && (word.starts_with(h) || h.starts_with(word)));
        if let Some(since) = self.deploys.iter().filter(|(_, id)| head(id)).filter_map(|(at, _)| at.parse().ok()).max() {
            return Stand::Live { since, made: since };
        }
        self.not_live(made().lock().unwrap().get(&(self.git.clone(), word.to_string())).and_then(|(m, _)| *m))
    }

    /// A commit of this repository, made at `made`, that runs nowhere: NOT LIVE, or older than the log tells of.
    fn not_live(&self, made: Option<u64>) -> Stand {
        match made {
            Some(made) if made + LOG_MS > self.at => Stand::NotLive { made },
            _ => Stand::Unknown,
        }
    }

    /// The repository's branches of the last week, newest first: name, head, when its last commit was made (ms). Where the
    /// head is a merge that runs nowhere, the commit of its own work that decides stands for it (`own_commit`).
    pub(crate) fn branches(&self) -> Vec<(String, String, u64)> {
        if self.git.is_empty() {
            return Vec::new();
        }
        let out = git(&self.git, &["for-each-ref", "--sort=-committerdate", "--count=300", "--format=%(refname:short) %(objectname) %(committerdate:unix)", "refs/heads"], "").unwrap_or_default();
        let branches = String::from_utf8_lossy(&out)
            .lines()
            .filter_map(|l| {
                let mut f = l.split(' ');
                Some((f.next()?.to_string(), f.next()?.to_string(), f.next()?.parse::<u64>().ok()? * 1000))
            })
            .filter(|b| b.2 + LOG_MS > self.at)
            .collect();
        self.by_own_work(branches)
    }

    /// 12-31 fix/settings-no-account-row: its fix ran since 23:49, its head was a later merge of the trunk that no release
    /// took, and "it is live" was held. One git call for all branches that do not run (20 ms for 300).
    pub(crate) fn by_own_work(&self, mut branches: Vec<(String, String, u64)>) -> Vec<(String, String, u64)> {
        let ask: String = branches.iter().filter(|b| b.0 == TRUNK || self.commit(&b.1).is_none()).map(|b| format!("{}\n", b.1)).collect();
        if self.git.is_empty() || ask.is_empty() {
            return branches;
        }
        let out = git(&self.git, &["log", "--since=14.days", "--format=%H %ct %P", "--stdin"], &ask).unwrap_or_default();
        let out = String::from_utf8_lossy(&out);
        let history: History = out
            .lines()
            .filter_map(|l| {
                let mut f = l.split_whitespace();
                Some((f.next()?, (f.next()?.parse::<u64>().ok()? * 1000, f.collect())))
            })
            .collect();
        let trunk: HashSet<&str> = std::iter::successors(branches.iter().find(|b| b.0 == TRUNK).map(|b| b.1.as_str()), |c| history.get(c)?.1.first().copied()).collect();
        let own: Vec<Option<String>> = branches.iter().map(|b| self.own_commit(&b.1, &history, &trunk)).collect();
        for (b, own) in branches.iter_mut().zip(own) {
            b.1 = own.unwrap_or(std::mem::take(&mut b.1));
        }
        branches
    }

    /// The commit that says where a branch stands whose `head` is a merge that runs nowhere: its own newest one that is
    /// not live, else one that runs in part, else its newest. Its own are the first that are no merge, down every parent
    /// but the trunk's; another branch it took in counts as its own. `None`: the head says it itself.
    fn own_commit(&self, head: &str, history: &History, trunk: &HashSet<&str>) -> Option<String> {
        let merge = |c: &str| history.get(c).filter(|h| h.1.len() > 1);
        let part = |c: &str| self.part.iter().any(|p| p == c);
        if trunk.contains(head) || matches!(self.stand(head), Stand::Live { .. }) || part(head) {
            return None;
        }
        let (mut next, mut seen, mut own) = (merge(head)?.1.clone(), HashSet::new(), Vec::new());
        while let Some(c) = next.pop() {
            if trunk.contains(c) || !seen.insert(c) {
                continue;
            }
            let stand = match self.stand(c) {
                Stand::Unknown if !part(c) => self.not_live(history.get(c).map(|h| h.0)),
                known => known,
            };
            match (stand, merge(c)) {
                (Stand::Live { made, .. }, _) => own.push((0, made, c)),
                (_, Some(m)) => next.extend(&m.1),
                (Stand::NotLive { made }, _) => own.push((2, made, c)),
                _ if part(c) => own.push((1, 0, c)),
                // (older than the log tells of: no news)
                _ => {}
            }
        }
        own.into_iter().max().map(|o| o.2.to_string())
    }

    fn commit(&self, word: &str) -> Option<(u64, u64)> {
        self.commits.range(word.to_string()..).next().filter(|(c, _)| c.starts_with(word)).map(|(_, v)| *v)
    }

    /// `LIVE since 12-26 09:40 in 20261226-0929-569cf86d (commit 5a4c6954)` for the newest commit `text` names that runs
    /// now and was made after the session began (`born`): a report names the release it was cut from too, and that one was live all along. The other
    /// commit ids in `text` that are not known to run are named, so one live half never reads as all of it.
    /// None of them runs: `NOT LIVE: commit abe30f21 …` for the newest ones this repository has (R0101-33).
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
        let short = |w: &str| w[..w.len().min(8)].to_string();
        let Some((_, since, word)) = live.into_iter().max() else {
            let mut not: Vec<(u64, &str)> = rest.iter().filter_map(|w| match self.stand(w) {
                Stand::NotLive { made } if made >= born => Some((made, *w)),
                _ => None,
            }).collect();
            not.sort_by(|a, b| b.cmp(a));
            let named: Vec<String> = not.iter().take(3).map(|(_, w)| short(w)).collect();
            let (s, run) = if named.len() == 1 { ("", "runs") } else { ("s", "run") };
            return (!named.is_empty()).then(|| format!("NOT LIVE: commit{s} {} {run} nowhere on this root yet (from the deploy log)", named.join(", ")));
        };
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

/// `Shipped::learn` for the sessions of this root still open. Before the sessions are locked for a view of their cards.
pub(crate) fn learn_cards(st: &AppState) {
    let shipped = load(&st.data_dir);
    if shipped.git.is_empty() {
        return;
    }
    let said: Vec<String> = st.sessions.lock().unwrap().values().filter(|s| s.info["card"].is_object() && !crate::tree::is_archived(s)).map(last_words).collect();
    shipped.learn(said.iter().map(String::as_str));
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
