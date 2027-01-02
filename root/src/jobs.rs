//! R1229-29: a background job that ended and that nobody read.
//!
//! 12-28: three test runs of the think-level lead ended at 14:39, 15:10 and 16:04. Their own wake-ups were refused, the
//! brain showed the session as done, and MAIN told the owner for eight hours that they still waited for the Mac. On 12-22
//! a release lost three hours the same way. `scripts/self-wake.sh` is how a job brings its session back; this is for the
//! job that ends without doing so (it crashed first, it was killed, its wake was refused).
//!
//! A job is a systemd unit of its own whose processes carry a session's id (`holds::SESSION_ENV`, `holds::JOB_ENV`;
//! `scripts/detach-job.sh`, `scripts/heavy.sh`, a bare `systemd-run` with the id). It has one owner, the session its
//! `JOB_ENV` names (`owned`). Every half minute the brain looks which ones run. One that is gone is on record as ended,
//! with its result where systemd's journal has it and the log its output went to. It is read once a turn of its session
//! that began after the end — or was told of it — finished. Until then the session's line says so; when
//! no message has reached the session after `GRACE_LOOKS`, the brain wakes it, once.

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{AppState, now_ms};

/// How often the brain looks (`YGG_JOBS_MS`: a rig looks more often).
pub fn every_ms() -> u64 {
    std::env::var("YGG_JOBS_MS").ok().and_then(|v| v.parse().ok()).filter(|n| *n > 0).unwrap_or(30_000)
}
/// How long a job that ended has to wake its session by itself, in looks: two minutes (self-wake retries for ten minutes
/// only while the brain does not answer, and then this one does not run either).
const GRACE_LOOKS: u64 = 4;
/// How long an ended job is kept.
const KEEP_MS: u64 = 3 * 86_400_000;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Job {
    pub session: String,
    /// the systemd unit ("idea-guard-gates.service")
    pub unit: String,
    /// when it was seen first and last
    pub since: u64,
    pub seen: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<u64>,
    /// "exit 101", "killed for memory"; none = it ended well, or nothing says how
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<String>,
    /// the brain woke the session for it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub woke: Option<u64>,
}

/// Who the brain's own wake is from.
const WATCH: &str = "job watch";

type Book = BTreeMap<String, Job>;

static LOCK: Mutex<()> = Mutex::new(());

fn path(data: &std::path::Path) -> std::path::PathBuf {
    data.join("jobs.json")
}

fn load(data: &std::path::Path) -> Book {
    std::fs::read(path(data)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save(data: &std::path::Path, book: &Book) {
    let tmp = data.join("jobs.json.tmp");
    let done = serde_json::to_vec_pretty(book).map_err(std::io::Error::other).and_then(|b| std::fs::write(&tmp, b)).and_then(|()| std::fs::rename(&tmp, path(data)));
    if let Err(e) = done {
        eprintln!("JOBS not saved: {e}");
    }
}

/// The unit of a cgroup path when it is one of its own: "…/app.slice/gates.service" → "gates.service". A slice, the
/// login's own scopes, a desktop app's ("app-org.x-12.scope", "app-x@autostart.service"), the brain's unit (`mine`) and the
/// scope a job waits in (load.rs: its processes are still their session's own, and a scope that ends is no job that
/// ended) hold no job. 01-01: "app-auto-gate.service" read as a desktop app's, so a gate that waited six hours was on no
/// list.
pub(crate) fn unit_of(cgroup: &str, mine: &str) -> Option<String> {
    let line = cgroup.lines().find_map(|l| l.strip_prefix("0::"))?;
    if line == mine {
        return None;
    }
    let unit = line.rsplit('/').find(|p| p.ends_with(".service") || p.ends_with(".scope"))?;
    let shared = unit.starts_with("session-") || unit.starts_with("user@") || (unit.starts_with("app-") && (unit.ends_with(".scope") || unit.contains('@'))) || unit.starts_with("tmux") || unit.starts_with("ygg-bg-");
    (!shared && !mine.ends_with(unit)).then(|| unit.to_string())
}

/// A live process that carries a session's id (`tree::background_jobs`).
#[derive(Default)]
pub(crate) struct Marked {
    pub pid: u32,
    pub comm: String,
    /// the ids it carries (`SESSION_ENV`, `JOB_ENV`)
    pub sids: Vec<String>,
    /// whose job it says it is (`JOB_ENV`)
    pub claim: Option<String>,
    /// its start, in ticks since the boot
    pub started: u64,
    /// the job's unit it runs in; none = the brain's own unit, a login's scope
    pub unit: Option<String>,
}

/// The brain's own cgroup, and the unit of a process when that is a job's.
pub(crate) fn own_cgroup() -> String {
    std::fs::read_to_string("/proc/self/cgroup").unwrap_or_default().lines().find_map(|l| l.strip_prefix("0::").map(String::from)).unwrap_or_default()
}
pub(crate) fn unit_of_pid(pid: u32, mine: &str) -> Option<String> {
    unit_of(&std::fs::read_to_string(format!("/proc/{pid}/cgroup")).ok()?, mine)
}

/// Leaves each process only the ids whose job it is. A unit has one owner: the session its `JOB_ENV` names, by the oldest
/// process that has one ("none" = nobody). Any other id in there belongs to what the job works on: 12-31 a replay ran
/// copies of real sessions in a brain of its own, and each copy that came and went read as a job of the real session that
/// ended; five were woken for a job that was not theirs. Such a copy need not carry a `JOB_ENV` (`YGG_*` is stripped from a
/// harness), so the unit decides, not the process. A unit without the marker is a job of every id in it, and a process
/// in no job's unit is its session's own shell. `known` = the owners of the last look: while a unit winds down, what is
/// left of it may not say whose it was.
pub(crate) fn owned(found: &mut [Marked], known: &mut BTreeMap<String, String>) {
    known.retain(|unit, _| found.iter().any(|p| p.unit.as_ref() == Some(unit)));
    let mut claims: Vec<(u64, u32, String, String)> = found.iter().filter_map(|p| Some((p.started, p.pid, p.unit.clone()?, p.claim.clone()?))).collect();
    // the oldest last: it has the word
    claims.sort_by(|a, b| b.cmp(a));
    known.extend(claims.into_iter().map(|(_, _, unit, sid)| (unit, sid)));
    for p in found {
        if let Some(owner) = p.unit.as_ref().and_then(|u| known.get(u)) {
            p.sids.retain(|s| s == owner);
        }
    }
}

/// The jobs that run now, as (session, unit, log).
fn running() -> Vec<(String, String, Option<String>)> {
    let mine = own_cgroup();
    let mut out: Vec<(String, String, Option<String>)> = Vec::new();
    for (sid, procs) in crate::tree::background_jobs(true) {
        for (pid, _) in procs {
            let Some(unit) = unit_of_pid(pid, &mine) else { continue };
            if out.iter().any(|(s, u, l)| *s == sid && *u == unit && l.is_some()) {
                continue;
            }
            // where its output goes, when that is a file
            let log = std::fs::read_link(format!("/proc/{pid}/fd/1")).ok().filter(|p| p.is_file()).map(|p| p.display().to_string());
            out.retain(|(s, u, _)| !(*s == sid && *u == unit));
            out.push((sid.clone(), unit, log));
        }
    }
    out
}

/// What systemd's journal says of how `unit` ended, when that was no good end.
fn how_it_failed(unit: &str, since: u64) -> Option<String> {
    let lines = crate::restarts::journal(&["--user", "-o", "cat", "-n", "40", "--since", &format!("@{}", since / 1000), &format!("USER_UNIT={unit}")])?;
    crate::restarts::end_of_unit(&lines)
}

/// One look: `now_running` = the jobs that run (`running`). Returns the sessions to wake, each with its message.
fn look(st: &AppState, book: &mut Book, now_running: &[(String, String, Option<String>)], now: u64, failed: impl Fn(&str, u64) -> Option<String>) -> Vec<(String, String)> {
    for (sid, unit, log) in now_running {
        if !st.sessions.lock().unwrap().contains_key(sid) {
            continue; // another brain's session on this machine
        }
        // one that is only seen while its session's turn runs is that turn's own (a test in the foreground)
        let key = format!("{sid} {unit}");
        if !book.contains_key(&key) && st.running.lock().unwrap().contains_key(sid) {
            continue;
        }
        let j = book.entry(key).or_default();
        // the same unit started again
        if j.ended.is_some() || j.since == 0 {
            *j = Job { session: sid.clone(), unit: unit.clone(), since: now, ..Default::default() };
        }
        j.seen = now;
        if log.is_some() {
            j.log = log.clone();
        }
    }
    let runs = |j: &Job| now_running.iter().any(|(s, u, _)| *s == j.session && *u == j.unit);
    // the unit still runs, as the job of a session that had it while this one was seen in it: this one was a guest (the
    // brain before `owned` booked those), and nothing of its own ended. A name used again is no such case: the next
    // session's `ygg-heavy.scope` begins after this one was last seen
    let guests: Vec<String> = book
        .iter()
        .filter(|(_, j)| !runs(j) && now_running.iter().any(|(s, u, _)| *u == j.unit && book.get(&format!("{s} {u}")).is_some_and(|holder| holder.since <= j.seen)))
        .map(|(key, _)| key.clone())
        .collect();
    book.retain(|key, _| !guests.contains(key));
    for j in book.values_mut().filter(|j| j.ended.is_none()) {
        if !runs(j) {
            j.ended = Some(now);
            j.failed = failed(&j.unit, j.since);
            eprintln!("JOBS {} of {} ended{}", j.unit, j.session, j.failed.as_ref().map(|f| format!(": {f}")).unwrap_or_default());
        }
    }
    // a session with one job: a wake it sent itself is that job's
    let mut jobs_of: BTreeMap<String, usize> = BTreeMap::new();
    for j in book.values() {
        *jobs_of.entry(j.session.clone()).or_default() += 1;
    }
    // read, closed, or old: off the record
    book.retain(|_, j| {
        let Some(ended) = j.ended else { return true };
        let sessions = st.sessions.lock().unwrap();
        now.saturating_sub(ended) < KEEP_MS && sessions.get(&j.session).is_some_and(|s| s.info["archived"] != true && !was_read(&s.messages, j, jobs_of[&j.session] == 1))
    });
    let mut wake: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for j in book.values_mut().filter(|j| j.woke.is_none() && j.ended.is_some_and(|e| now.saturating_sub(e) >= GRACE_LOOKS * every_ms())) {
        // a turn runs or waits: it may be about the job; the next look sees how it ended
        if crate::door_asks::turn_waits(st, &j.session) || st.running.lock().unwrap().contains_key(&j.session) {
            continue;
        }
        // another job of the session still runs, and its end wakes it — unless this one failed
        if j.failed.is_none() && now_running.iter().any(|(s, _, _)| *s == j.session) {
            continue;
        }
        j.woke = Some(now);
        wake.entry(j.session.clone()).or_default().push(j.said());
    }
    wake.into_iter()
        .map(|(sid, said)| (sid, format!("[brain note] {} Nothing has told you, so the result is unread. Read it now, then go on with what waited for it, or report.", said.join(" "))))
        .collect()
}

impl Job {
    fn said(&self) -> String {
        let how = self.failed.as_ref().map_or("ended".to_string(), |f| format!("FAILED ({f})"));
        let log = self.log.as_ref().map(|l| format!(" (log: {l})")).unwrap_or_default();
        format!("Your job {} {how} at about {}{log}.", self.unit, crate::usage::short_time(self.ended.unwrap_or(self.seen)))
    }
}

/// Did a turn of the session take the end in? One that began after the job was last seen running and finished without an
/// error (a job wakes its session as its last step, so its message may stand just before the end), or one that was
/// running then and whose words or calls name the job or its log. Or one that answered the job's own wake
/// (`scripts/self-wake.sh`) while the job still ran its last steps: a wake sent in the `GRACE_LOOKS` before the end that
/// names the job or its log, or any such wake when it is the session's only job (`only`).
fn was_read(messages: &[Value], j: &Job, only: bool) -> bool {
    let names: Vec<&str> = [Some(j.unit.trim_end_matches(".service").trim_end_matches(".scope")), j.log.as_deref().and_then(|l| l.rsplit('/').next())].into_iter().flatten().collect();
    let names_it = |m: &Value| names.iter().any(|n| m["parts"].to_string().contains(n));
    let last_steps = j.seen.saturating_sub(GRACE_LOOKS * every_ms()).max(j.since);
    let wakes: Vec<&str> = messages
        .iter()
        .rev()
        .take(400)
        .filter(|m| m["info"]["role"] == "user" && m["info"]["meta"]["from"]["session"] == j.session.as_str() && m["info"]["meta"]["from"]["title"] != WATCH)
        .filter(|m| m["info"]["time"]["created"].as_u64().is_some_and(|c| c >= last_steps) && (only || names_it(m)))
        .filter_map(|m| m["info"]["id"].as_str())
        .collect();
    messages.iter().rev().take(400).filter(|m| m["info"]["role"] == "assistant" && m["info"]["error"].is_null()).any(|m| {
        let t = &m["info"]["time"];
        let Some(done) = t["completed"].as_u64() else { return false };
        if m["info"]["parentID"].as_str().is_some_and(|p| wakes.contains(&p)) {
            return true;
        }
        if done <= j.seen {
            return false;
        }
        t["created"].as_u64().is_some_and(|c| c >= j.seen) || (done > j.ended.unwrap_or(u64::MAX) && names_it(m))
    })
}

/// The half-minute look.
pub fn sweep(st: &AppState) {
    let now = now_ms();
    let wake = {
        let _one = LOCK.lock().unwrap();
        let before = load(&st.data_dir);
        let mut book = before.clone();
        let wake = look(st, &mut book, &running(), now, how_it_failed);
        if book != before {
            save(&st.data_dir, &book);
        }
        wake
    };
    for (sid, text) in wake {
        let from = json!({ "session": sid, "title": WATCH });
        let turn = crate::Turn { parts: vec![crate::text_part(&text)], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: Some(from), digest_hint: None };
        match crate::submit(st, &sid, turn) {
            Ok(_) => eprintln!("JOBS woke {sid}: {text}"),
            Err(_) => eprintln!("JOBS could not wake {sid}"),
        }
    }
}

/// For a session's line: " — its job gates.service ended 12-28 14:39, result UNREAD".
pub fn unread_note(st: &AppState, sid: &str) -> String {
    let said: Vec<String> = load(&st.data_dir)
        .values()
        .filter(|j| j.session == sid)
        .filter_map(|j| Some(format!("its job {} {} {}, result UNREAD", j.unit, if j.failed.is_some() { "FAILED" } else { "ended" }, crate::usage::short_time(j.ended?))))
        .collect();
    if said.is_empty() { String::new() } else { format!(" — {}", said.join("; ")) }
}

#[cfg(test)]
#[path = "jobs_tests.rs"]
mod tests;
