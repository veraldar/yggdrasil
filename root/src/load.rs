//! "why slow?" and "why stale?" (the root tiles).
//!
//! Every brain looks at its machine each half minute: how long programs wait for a processor (`Waiting`), whether that
//! is over this machine's own limit (`next_limit`, `Gate`), and which job is the biggest (`groups`, `top_of`). When the
//! limit is passed, the biggest job is one of this brain's sessions and others want the processor too, that job is moved into a slice that only gets
//! the processor when nothing else wants it (`give_way`); the claim "it now waits" is made only after reading it back
//! (`reads_back`). What a brain found is its `load.top` in `GET /root`.
//!
//! A slow machine is a thing to show only when there is something to tell (`tells`): a job made to wait, or one that cannot be.
//!
//! The home brain turns these reports, and the silence of roots that stopped answering (`stale_limit_ms`), into one
//! `why {kind, line, since}` per tile (`compose`). No model writes a line.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Digest;

use crate::{AppState, now_ms};

const DAY_MS: u64 = 86_400_000;
/// over the limit this many looks in a row (5 min): the machine is slow. Shorter than that is a build that ends by itself.
const ON_LOOKS: u32 = 10;
/// under `OFF_AT` × the limit this many looks (5 min): it goes
const OFF_LOOKS: u32 = 10;
const OFF_AT: f64 = 0.8;
/// days of readings the limit is taken from, and that the gaps between a root's answers are kept
const KEPT_DAYS: u64 = 14;
/// the tunnel needs up to 3 min to say a root is gone (trunk/src/wg.rs)
const STALE_FLOOR_MS: u64 = 240_000;
const STALE_CEIL_MS: u64 = 12 * 3_600_000;
/// how many failed polls in a row, besides the age: a computer that just woke has old answers and no failures
const STALE_POLLS: u32 = 4;
/// a root's report older than this is not used
const FRESH_MS: u64 = 180_000;

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}
fn env_num(key: &str) -> Option<f64> {
    env(key).and_then(|v| v.trim().parse().ok()).filter(|n: &f64| *n > 0.0)
}

/// Where a job that gives way goes. No dash in the name: `a-b.slice` sits inside `a.slice`, which keeps the normal
/// weight, so "idle" on the inner one would lose to nothing. This one stands beside app.slice (`YGG_LOAD_SLICE`: a rig
/// uses its own, never this one).
fn bg_slice() -> String {
    env("YGG_LOAD_SLICE").unwrap_or_else(|| "yggbackground.slice".into())
}

// ── which computer ───────────────────────────────────────────────────────────

/// 12 hex of what the computer calls itself. Two brains on one machine, whatever their logins, say the same
/// (`settings_v2::host_id` is per login).
pub fn machine_of(raw: &[u8]) -> Option<String> {
    let raw = raw.trim_ascii();
    if raw.is_empty() {
        return None;
    }
    let mut h = sha2::Sha256::new();
    h.update(b"ygg-machine\n");
    h.update(raw);
    Some(h.finalize().iter().take(6).map(|b| format!("{b:02x}")).collect())
}

#[cfg(target_os = "macos")]
fn machine_raw() -> Option<Vec<u8>> {
    let mut id = [0u8; 16];
    let wait = libc::timespec { tv_sec: 1, tv_nsec: 0 };
    // SAFETY: `id` holds the 16 bytes a uuid_t has; `wait` outlives the call
    (unsafe { libc::gethostuuid(id.as_mut_ptr(), &wait) } == 0).then(|| id.to_vec())
}
#[cfg(not(target_os = "macos"))]
fn machine_raw() -> Option<Vec<u8>> {
    std::fs::read("/etc/machine-id").ok()
}

pub fn machine_id() -> Option<&'static str> {
    static ID: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    ID.get_or_init(|| machine_of(&env("YGG_MACHINE_ID").map(String::into_bytes).or_else(machine_raw)?)).as_deref()
}

fn cores() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1)
}

// ── how long programs wait ───────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Measure {
    /// Linux: the share of time a program waited for a processor (`cpu.pressure some avg60`), in percent
    Pressure,
    /// elsewhere: 1-minute load ÷ cores
    Load,
}

fn some_avg60(file: &Path) -> Option<f64> {
    let text = std::fs::read_to_string(file).ok()?;
    let some = text.lines().find(|l| l.starts_with("some "))?;
    some.split(' ').find_map(|w| w.strip_prefix("avg60=")).and_then(|v| v.parse().ok())
}

/// A slice's waiting. Once one of its parts gave way (`cpu.idle`), that part waits on purpose and the slice's own
/// number stays high: the highest of the other parts then.
fn slice_waiting(dir: &Path) -> Option<f64> {
    let parts: Vec<PathBuf> = std::fs::read_dir(dir).ok()?.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect();
    let idle = |p: &Path| std::fs::read_to_string(p.join("cpu.idle")).is_ok_and(|v| v.trim() == "1");
    if !parts.iter().any(|p| idle(p)) {
        return some_avg60(&dir.join("cpu.pressure"));
    }
    Some(parts.iter().filter(|p| !idle(p)).filter_map(|p| some_avg60(&p.join("cpu.pressure"))).fold(0.0, f64::max))
}

/// The work in front: the login's own slices under the user manager (`base`). Not the machine's total, which also
/// counts the job that already waits.
pub fn front_waiting(base: &Path) -> Option<f64> {
    ["hub.slice", "session.slice", "app.slice"].iter().filter_map(|s| slice_waiting(&base.join(s))).reduce(f64::max)
}

fn pressure_base() -> PathBuf {
    if let Some(d) = env("YGG_LOAD_PRESSURE_DIR") {
        return d.into();
    }
    // SAFETY: getuid cannot fail
    let uid = unsafe { libc::getuid() };
    PathBuf::from(format!("/sys/fs/cgroup/user.slice/user-{uid}.slice/user@{uid}.service"))
}

fn read_waiting() -> (Measure, f64) {
    if cfg!(target_os = "linux") {
        if let Some(w) = front_waiting(&pressure_base()) {
            return (Measure::Pressure, w);
        }
    }
    let mut one = [0f64; 1];
    // SAFETY: one element asked for, one element given
    let got = unsafe { libc::getloadavg(one.as_mut_ptr(), 1) };
    (Measure::Load, if got == 1 { one[0] / cores() as f64 } else { 0.0 })
}

// ── the limit ────────────────────────────────────────────────────────────────

pub fn start_limit(m: Measure, cores: usize) -> f64 {
    match m {
        Measure::Pressure => (400.0 / cores.max(1) as f64).clamp(20.0, 50.0),
        Measure::Load => 1.0,
    }
}

/// From how many cores a job is a big one.
pub fn big_job(cores: usize) -> f64 {
    (cores as f64 / 2.0).max(2.0)
}

/// The day's step of a machine's limit: the 95th percentile of the last days' minutes, those over the limit left out
/// (a machine that is always overloaded would learn to call that normal). From the start value to 1.6 × it: the quiet
/// minutes of a machine are under its limit by definition, so without that floor the limit would sink day after day. At
/// most a tenth of change a day; fewer than 3 days of readings: the start value.
pub fn next_limit(prev: f64, start: f64, minutes: &[(f64, bool)], days: usize) -> f64 {
    if days < 3 {
        return start;
    }
    let mut calm: Vec<f64> = minutes.iter().filter(|(_, over)| !over).map(|(w, _)| *w).collect();
    if calm.is_empty() {
        return prev;
    }
    calm.sort_by(f64::total_cmp);
    let p95 = calm[((calm.len() as f64 * 0.95).ceil() as usize).clamp(1, calm.len()) - 1];
    p95.clamp(0.9 * prev, 1.1 * prev).clamp(start, 1.6 * start)
}

/// Is the pill on? It takes a while to come and longer to go, so it does not flicker at the limit.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct Gate {
    pub on: bool,
    pub since: u64,
    above: u32,
    below: u32,
}

impl Gate {
    pub fn look(&mut self, waiting: f64, limit: f64, now: u64) {
        if !self.on {
            self.above = if waiting > limit { self.above + 1 } else { 0 };
            if self.above >= ON_LOOKS {
                *self = Gate { on: true, since: now, above: 0, below: 0 };
            }
        } else {
            self.below = if waiting < OFF_AT * limit { self.below + 1 } else { 0 };
            if self.below >= OFF_LOOKS {
                *self = Gate::default();
            }
        }
    }
}

// ── processes, and whose they are ────────────────────────────────────────────

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    /// its start as the system gives it: tells a reused pid
    pub start: u64,
    /// processor time used so far, in seconds
    pub cpu_s: f64,
    pub comm: String,
}

/// Every process under a `/proc`.
pub fn read_procs(root: &Path) -> Vec<Proc> {
    // SAFETY: a plain sysconf read
    let tick = (unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).max(1) as f64;
    let mut out = Vec::new();
    for e in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let Ok(stat) = std::fs::read_to_string(e.path().join("stat")) else { continue };
        let Some((head, rest)) = stat.rsplit_once(") ") else { continue };
        let f: Vec<&str> = rest.split(' ').collect();
        let num = |i: usize| f.get(i).and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
        if f.first() == Some(&"Z") {
            continue;
        }
        // proc_pid_stat(5): `rest` begins at field 3; ppid 4, utime 14, stime 15, starttime 22
        let comm = head.split_once('(').map(|(_, c)| c.to_string()).unwrap_or_default();
        out.push(Proc { pid, ppid: num(1) as u32, start: num(19), cpu_s: (num(11) + num(12)) as f64 / tick, comm });
    }
    out
}

/// `ps -axo pid,ppid,uid,time,comm` (the Mac). Time is `[[d-]h:]m:s.ss`.
pub fn parse_ps(text: &str) -> Vec<Proc> {
    let seconds = |t: &str| -> Option<f64> {
        let (days, clock) = t.split_once('-').map_or((0.0, t), |(d, c)| (d.parse().unwrap_or(0.0), c));
        let mut s = 0.0;
        for part in clock.split(':') {
            s = s * 60.0 + part.replace(',', ".").parse::<f64>().ok()?;
        }
        Some(days * 86_400.0 + s)
    };
    text.lines()
        .filter_map(|l| {
            let mut rest = l.trim_start();
            let mut word = || {
                let (w, after) = rest.split_once(char::is_whitespace)?;
                rest = after.trim_start();
                Some(w)
            };
            let (pid, ppid, _uid, time) = (word()?.parse().ok()?, word()?.parse().ok()?, word()?, seconds(word()?)?);
            let comm = rest.trim().rsplit('/').next().unwrap_or_default().to_string();
            Some(Proc { pid, ppid, start: 0, cpu_s: time, comm })
        })
        .collect()
}

/// The processor times of one look.
#[derive(Default)]
pub struct Sample {
    at: u64,
    cpu: HashMap<u32, (u64, f64)>,
}

impl Sample {
    pub fn of(procs: &[Proc], at: u64) -> Sample {
        Sample { at, cpu: procs.iter().map(|p| (p.pid, (p.start, p.cpu_s))).collect() }
    }
}

/// How many cores each process used since `prev`: processor time ÷ time gone by. Nothing on the first look.
pub fn cores_used(prev: &Sample, procs: &[Proc], now: u64, ncpu: usize) -> HashMap<u32, f64> {
    let gone = now.saturating_sub(prev.at) as f64 / 1000.0;
    if prev.at == 0 || gone <= 0.0 {
        return HashMap::new();
    }
    procs
        .iter()
        .map(|p| {
            let used = match prev.cpu.get(&p.pid) {
                Some((start, cpu)) if *start == p.start => p.cpu_s - cpu,
                // started since: all it has used, it used in this time
                _ => p.cpu_s.min(gone * ncpu as f64),
            };
            (p.pid, (used / gone).max(0.0))
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub enum Whose {
    /// a session of this brain
    Mine(String),
    /// another brain's session on this machine: that brain names it
    Theirs(String),
    /// no session: a unit, or a program by its name
    Program(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub whose: Whose,
    /// the name of its busiest process
    pub program: String,
    pub cores: f64,
}

/// The processes by job, biggest first: by session, else by unit, else by program name.
pub fn groups(procs: &[Proc], used: &HashMap<u32, f64>, sid_of: &HashMap<u32, String>, mine: &HashMap<String, String>, unit_of: impl Fn(u32) -> Option<String>) -> Vec<Group> {
    let mut by: BTreeMap<String, (Whose, String, f64, f64)> = BTreeMap::new();
    for p in procs {
        let c = used.get(&p.pid).copied().unwrap_or(0.0);
        if c < 0.01 {
            continue;
        }
        let (key, whose) = match sid_of.get(&p.pid) {
            Some(s) if mine.contains_key(s) => (format!("s {s}"), Whose::Mine(s.clone())),
            Some(s) => (format!("s {s}"), Whose::Theirs(s.clone())),
            None => {
                let key = unit_of(p.pid).map_or_else(|| format!("c {}", p.comm), |u| format!("u {u}"));
                (key.clone(), Whose::Program(key))
            }
        };
        let g = by.entry(key).or_insert((whose, String::new(), 0.0, 0.0));
        g.2 += c;
        if c > g.3 {
            (g.1, g.3) = (p.comm.clone(), c);
        }
    }
    let mut out: Vec<Group> = by.into_values().map(|(whose, program, cores, _)| Group { whose, program, cores }).collect();
    out.sort_by(|a, b| b.cores.total_cmp(&a.cores));
    out
}

/// The job to name: a session of ours when it is nearly as big as the biggest program. Another brain's session is that
/// brain's to name.
pub fn top_of(groups: &[Group]) -> Option<&Group> {
    let mine = groups.iter().find(|g| matches!(g.whose, Whose::Mine(_)));
    let program = groups.iter().find(|g| matches!(g.whose, Whose::Program(_)));
    match (mine, program) {
        (Some(m), Some(p)) => Some(if m.cores >= 0.8 * p.cores { m } else { p }),
        (m, p) => m.or(p),
    }
}

// ── giving way ───────────────────────────────────────────────────────────────

#[derive(Debug, Default, PartialEq)]
pub struct Moves {
    /// processes of the brain's own unit, to go into the session's scope
    pub pids: Vec<u32>,
    /// jobs with a unit of their own: (unit, one of its processes)
    pub units: Vec<(String, u32)>,
}

/// An engine's own command line program: started by a harness's wrapper script, it is the harness too.
fn is_engine(comm: &str) -> bool {
    ["claude", "codex", "opencode", "agy", "antigravity", "copilot"].contains(&comm)
}

/// What of a session's processes (`session`) should wait. The harness (`harness`: what the brain started as one) stays
/// where it is; each tree under it that uses `min_tree` cores or more goes. What sits in the brain's own unit moves; a
/// job in a unit of its own is named as a whole; app-heavy.slice, hub.slice, session.slice, a login's scope and the hub's
/// or a root's own units are left alone.
#[allow(clippy::too_many_arguments)]
pub fn plan(procs: &[Proc], used: &HashMap<u32, f64>, session: &HashSet<u32>, harness: &HashSet<u32>, own: &str, cgroup_of: impl Fn(u32) -> String, slice: &str, min_tree: f64) -> Moves {
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    let mut kids: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in procs {
        kids.entry(p.ppid).or_default().push(p.pid);
    }
    let tree = |root: u32| {
        let mut all = vec![root];
        let mut i = 0;
        while i < all.len() {
            all.extend(kids.get(&all[i]).into_iter().flatten().copied());
            i += 1;
        }
        all
    };
    let mut out = Moves::default();
    let mut look: Vec<u32> = session.iter().copied().filter(|p| by_pid.get(p).is_some_and(|q| !session.contains(&q.ppid))).collect();
    look.sort();
    while let Some(pid) = look.pop() {
        let Some(p) = by_pid.get(&pid) else { continue };
        if harness.contains(&pid) || (harness.contains(&p.ppid) && is_engine(&p.comm)) {
            look.extend(kids.get(&pid).into_iter().flatten().copied());
            continue;
        }
        // only what may be made to wait makes a tree a big one: the shell that waits for a job in the heavy queue is not
        // that job
        let all: Vec<(u32, String)> = tree(pid).into_iter().map(|q| (q, cgroup_of(q))).collect();
        let may = |cg: &str| cg == own || cg.contains(&format!("/{slice}/")) || job_unit(cg, own).is_some();
        if all.iter().filter(|(_, cg)| may(cg)).map(|(q, _)| used.get(q).copied().unwrap_or(0.0)).sum::<f64>() < min_tree {
            continue;
        }
        for (q, cg) in all {
            if cg == own {
                out.pids.push(q);
            } else if cg.contains(&format!("/{slice}/")) {
                // already waits
            } else if let Some(unit) = job_unit(&cg, own) {
                if !out.units.iter().any(|(u, _)| *u == unit) {
                    out.units.push((unit, q));
                }
            }
        }
    }
    out.pids.sort();
    out.pids.dedup();
    out
}

/// The unit of a job that may be made to wait as a whole.
fn job_unit(cgroup: &str, own: &str) -> Option<String> {
    let kept = ["/hub.slice/", "/session.slice/", "/app-heavy.slice/"].iter().any(|s| cgroup.contains(s));
    let unit = crate::jobs::unit_of(&format!("0::{cgroup}"), own)?;
    (!kept && !unit.starts_with("hub-") && !unit.starts_with("yggdrasil-") && !unit.starts_with("ygg-")).then_some(unit)
}

/// The scope a session's jobs wait in.
pub fn scope_of(sid: &str) -> String {
    format!("ygg-bg-{}.scope", sid.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '-' }).collect::<String>())
}

/// Do they wait, read back from the system? Every moved process is in the scope and the slice over it is idle; every job
/// unit is idle. A process that ended since counts for nothing; none left: no.
pub fn reads_back(proc_root: &Path, cg_root: &Path, slice: &str, scope: &str, pids: &[u32], units: &[(String, u32)]) -> bool {
    let idle = |cg: &str| std::fs::read_to_string(cg_root.join(cg.trim_start_matches('/')).join("cpu.idle")).is_ok_and(|v| v.trim() == "1");
    let cgroup = |pid: u32| {
        std::fs::read_to_string(proc_root.join(pid.to_string()).join("cgroup")).ok().and_then(|t| t.lines().find_map(|l| l.strip_prefix("0::").map(String::from)))
    };
    let mut seen = 0;
    for pid in pids {
        let Some(cg) = cgroup(*pid) else { continue };
        let Some((upper, _)) = cg.split_once(&format!("/{scope}")) else { return false };
        if !upper.ends_with(slice) || !idle(upper) {
            return false;
        }
        seen += 1;
    }
    for (unit, pid) in units {
        let Some(cg) = cgroup(*pid) else { continue };
        let Some((upper, _)) = cg.split_once(&format!("/{unit}")) else { return false };
        if !idle(&format!("{upper}/{unit}")) {
            return false;
        }
        seen += 1;
    }
    seen > 0
}

fn run(program: &str, args: &[String]) -> bool {
    match std::process::Command::new(program).args(args).output() {
        Ok(o) if o.status.success() => true,
        Ok(o) => {
            eprintln!("LOAD {program} {}: {}", args.join(" "), String::from_utf8_lossy(&o.stderr).trim());
            false
        }
        Err(e) => {
            eprintln!("LOAD {program}: {e}");
            false
        }
    }
}

fn words(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Moves `pids` into `scope` under the idle slice, through the user's systemd. `part_of`: the brain's unit, so that the
/// job still ends when that stops.
fn move_into(scope: &str, slice: &str, part_of: &str, pids: &[u32]) -> bool {
    // the slice first: nothing is ever in it at the normal weight
    if !run("systemctl", &words(&["--user", "set-property", "--runtime", slice, "CPUWeight=idle", "ManagedOOMSwap=kill", "ManagedOOMMemoryPressure=kill"])) {
        return false;
    }
    let live: Vec<u32> = pids.iter().copied().filter(|p| Path::new(&format!("/proc/{p}")).exists()).collect();
    if live.is_empty() {
        return false;
    }
    let manager = ["--user", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1", "org.freedesktop.systemd1.Manager"];
    let list: Vec<String> = std::iter::once(live.len().to_string()).chain(live.iter().map(u32::to_string)).collect();
    let mut attach = words(&manager);
    attach.extend(words(&["AttachProcessesToUnit", "ssau", scope, ""]));
    attach.extend(list.clone());
    // the scope may be there from an earlier look; a scope that ended is gone and is made again
    let there = std::process::Command::new("busctl").args(&attach).output();
    if there.as_ref().is_ok_and(|o| o.status.success()) {
        return true;
    }
    // `Delegate`: systemd adds processes to a scope that runs only when it is delegated
    let mut start = words(&manager);
    start.extend(words(&["StartTransientUnit", "ssa(sv)a(sa(sv))", scope, "fail", "5", "Delegate", "b", "true", "PIDs", "au"]));
    start.extend(list);
    start.extend(words(&["Slice", "s", slice, "PartOf", "as", "1", part_of, "CollectMode", "s", "inactive-or-failed", "0"]));
    let started = run("busctl", &start);
    if !started {
        if let Ok(o) = there {
            eprintln!("LOAD {scope}: not added to it either: {}", String::from_utf8_lossy(&o.stderr).trim());
        }
    }
    started
}

/// The unit the brain itself runs in.
fn own_unit(cgroup: &str) -> Option<&str> {
    cgroup.rsplit('/').find(|p| p.ends_with(".service") || p.ends_with(".scope")).filter(|u| !u.starts_with("user@") && *u != "init.scope")
}

// ── what a brain reports ─────────────────────────────────────────────────────

/// `load.top` of `GET /root`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    /// the session's title; none: no session, `program` names it
    pub title: Option<String>,
    pub program: String,
    pub cores: f64,
    /// what it used when it was made to wait
    pub was: Option<f64>,
    /// it was made to wait, and that was read back
    pub waits: bool,
    pub over: bool,
    pub since: u64,
    pub of: usize,
}

impl Report {
    pub fn json(&self) -> Value {
        let round = |c: f64| (c * 10.0).round() / 10.0;
        json!({ "title": self.title, "program": self.program, "cores": round(self.cores), "was": self.was.map(round),
            "did": self.waits.then_some("waits"), "over": self.over, "since": self.since, "of": self.of })
    }

    pub fn read(v: &Value) -> Option<Report> {
        Some(Report {
            title: v["title"].as_str().map(String::from),
            program: v["program"].as_str().unwrap_or_default().to_string(),
            cores: v["cores"].as_f64()?,
            was: v["was"].as_f64(),
            waits: v["did"] == "waits",
            over: v["over"] == true,
            since: v["since"].as_u64().unwrap_or(0),
            of: v["of"].as_u64().unwrap_or(1) as usize,
        })
    }
}

// ── the lines ────────────────────────────────────────────────────────────────

/// A root as home sees it. The first of a list is home itself.
#[derive(Clone, Debug, Default)]
pub struct Node {
    pub label: String,
    pub machine: Option<String>,
    /// os, cores and memory: tells one computer while a root's brain is too old to say `machine`
    pub hardware: String,
    pub os: String,
    pub incognito: bool,
    /// since its last answer
    pub age_ms: u64,
    /// its last poll was answered
    pub answers: bool,
    pub stale: bool,
    /// what the tunnel says of it (none: no tunnel information)
    pub tunnel: Option<bool>,
    pub top: Option<Report>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Why {
    pub kind: &'static str,
    pub line: String,
    pub since: u64,
}

impl Why {
    fn json(&self) -> Value {
        json!({ "kind": self.kind, "line": self.line, "since": self.since })
    }
}

fn same_computer(a: &Node, b: &Node) -> bool {
    match (&a.machine, &b.machine) {
        (Some(x), Some(y)) => x == y,
        _ => !a.hardware.is_empty() && a.hardware == b.hardware,
    }
}

fn cut(title: &str) -> String {
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.chars().count() <= 40 { title } else { format!("{}…", title.chars().take(39).collect::<String>().trim_end()) }
}

fn lasted(ms: u64) -> String {
    let min = ms / 60_000;
    if min < 120 { format!("{min} min") } else { format!("{} h", min / 60) }
}

/// A slow machine gets a pill only when there is something to tell: a job was made to wait, or (the Mac, where none can
/// be yet) a session holds half the cores. Programs waiting with neither is a busy machine, not a thing to look at.
fn tells(os: &str, r: &Report) -> bool {
    r.over && (r.waits || (os == "macos" && r.title.is_some() && r.cores >= big_job(r.of)))
}

/// The line of a slow machine: `r` is the job, on root `n`; `other` = an incognito root that is not home's.
fn slow_line(n: &Node, r: &Report, other: bool) -> String {
    let (c, of) = (r.cores.round() as u64, r.of);
    let title = r.title.as_deref().map(cut).filter(|t| !t.is_empty());
    let subject = match &title {
        _ if other => "Another root's job".to_string(),
        Some(t) => format!("{}'s \"{t}\"", n.label),
        None => r.program.clone(),
    };
    if !r.waits {
        return format!("{subject} is using {c} of {of} cores. It can't be made to wait there yet.");
    }
    let used = if r.cores >= big_job(of) { format!("is using {c}") } else { format!("was using {}", r.was.unwrap_or(r.cores).round()) };
    format!("{subject} {used} of {of} cores, so it now waits behind your work.")
}

/// One `why` per root, in the order given (home first). Slow: one per computer, on home's tile if home runs there, else
/// on its first. Stale wins over slow on a tile.
pub fn compose(nodes: &[Node], now: u64) -> Vec<Option<Why>> {
    let mut out: Vec<Option<Why>> = vec![None; nodes.len()];
    let Some(home) = nodes.first() else { return out };

    // slow: computers by their id; a root that does not say one stands alone
    let mut computers: Vec<(Option<&str>, Vec<usize>)> = Vec::new();
    for (i, n) in nodes.iter().enumerate() {
        match computers.iter_mut().find(|(m, _)| m.is_some() && *m == n.machine.as_deref()) {
            Some((_, list)) => list.push(i),
            None => computers.push((n.machine.as_deref(), vec![i])),
        }
    }
    for (_, list) in &computers {
        let reports: Vec<(usize, &Report)> = list.iter().filter(|i| !nodes[**i].stale).filter_map(|&i| Some((i, nodes[i].top.as_ref().filter(|r| tells(&nodes[i].os, r))?))).collect();
        let Some(since) = reports.iter().map(|(_, r)| r.since).min() else { continue };
        // the biggest any root there reports; what was made to wait by the size that caused it
        let size = |r: &Report| if r.waits { r.cores.max(r.was.unwrap_or(0.0)) } else { r.cores };
        let Some(&(at, best)) = reports.iter().max_by(|(_, a), (_, b)| size(a).total_cmp(&size(b))) else { continue };
        let n = &nodes[at];
        out[list[0]] = Some(Why { kind: "slow", line: slow_line(n, best, at != 0 && n.incognito), since });
    }

    // stale
    let away: Vec<&Node> = nodes.iter().skip(1).filter(|n| !same_computer(n, home)).collect();
    let computers_away = away.iter().enumerate().filter(|(i, n)| !away[..*i].iter().any(|m| same_computer(m, n))).count();
    // every root on another computer is silent, two computers or more: it is home's own line that is down
    if computers_away >= 2 && away.iter().all(|n| n.stale) {
        let age = away.iter().map(|n| n.age_ms).min().unwrap_or(0);
        for (i, n) in nodes.iter().enumerate() {
            if n.stale {
                out[i] = None;
            }
        }
        out[0] = Some(Why { kind: "stale", line: format!("No root has answered for {}: {}'s own connection is down.", lasted(age), home.label), since: now.saturating_sub(age) });
        return out;
    }
    for (i, n) in nodes.iter().enumerate().skip(1).filter(|(_, n)| n.stale) {
        let reason = match n.tunnel {
            Some(true) => "its connection works, but yggdrasil there doesn't answer.".to_string(),
            Some(false) if nodes.iter().enumerate().any(|(j, m)| j != i && m.answers && same_computer(m, n)) => "its link is down; the machine itself is up.".to_string(),
            Some(false) => format!("the {} is asleep, switched off or offline.", if n.os == "macos" { "Mac" } else { "computer" }),
            None => "the reason isn't known.".to_string(),
        };
        out[i] = Some(Why { kind: "stale", line: format!("No answer for {}: {reason}", lasted(n.age_ms)), since: now.saturating_sub(n.age_ms) });
    }
    out
}

// ── how long a root may be silent ────────────────────────────────────────────

/// (when the answer came, how long nothing had) per root.
pub type Gaps = BTreeMap<String, Vec<(u64, u64)>>;

/// How long this root may be silent before its tile says so: 1.25 × the third-longest of its days' longest silences, so a
/// computer that is off every night goes quiet after three nights and one bad day changes nothing.
pub fn stale_limit_ms(gaps: &[(u64, u64)], now: u64, floor: u64) -> u64 {
    let mut worst: BTreeMap<u64, u64> = BTreeMap::new();
    for (at, len) in gaps.iter().filter(|(at, _)| now.saturating_sub(*at) <= KEPT_DAYS * DAY_MS) {
        let w = worst.entry(at / DAY_MS).or_default();
        *w = (*w).max(*len);
    }
    let mut days: Vec<u64> = worst.into_values().collect();
    days.sort_by(|a, b| b.cmp(a));
    days.get(2).map_or(floor, |third| (third + third / 4).clamp(floor, STALE_CEIL_MS.max(floor)))
}

fn load_gaps(data: &Path) -> Gaps {
    std::fs::read(data.join("load/gaps.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_json(path: &Path, v: &impl Serialize) {
    let tmp = path.with_extension("tmp");
    let done = path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| serde_json::to_vec(v).map_err(std::io::Error::other))
        .and_then(|b| std::fs::write(&tmp, b))
        .and_then(|()| std::fs::rename(&tmp, path));
    if let Err(e) = done {
        eprintln!("LOAD {} not saved: {e}", path.display());
    }
}

// ── what the brain keeps in memory ───────────────────────────────────────────

/// Part of `peers::Peers`: one brain's own, so tests with several brains keep them apart.
#[derive(Default)]
pub struct Watch {
    /// this brain's last report
    pub mine: Mutex<Option<Report>>,
    prev: Mutex<Sample>,
    /// the polls in a row that were not answered, by root
    pub fails: Mutex<HashMap<String, Silence>>,
    /// what the tunnel last said, by root
    pub tunnel: Mutex<HashMap<String, bool>>,
}

/// A root's silence as home watched it. Time home did not watch (it slept) is not the root's.
#[derive(Clone, Copy, Debug, Default)]
pub struct Silence {
    /// failed polls in a row
    pub polls: u32,
    watched_ms: u64,
    last: u64,
}

impl Silence {
    /// The time since the last failed poll, capped: a longer step is one home was not there for.
    fn step(&self, now: u64) -> u64 {
        if self.polls == 0 { 0 } else { now.saturating_sub(self.last).min(3 * crate::peers::poll_ms().max(30_000)) }
    }
}

/// A poll of `name` was not answered.
pub fn missed(st: &AppState, name: &str) {
    missed_at(st, name, now_ms());
}

fn missed_at(st: &AppState, name: &str, now: u64) {
    let mut fails = st.config.peers.load.fails.lock().unwrap();
    let s = fails.entry(name.to_string()).or_default();
    s.watched_ms += s.step(now);
    (s.polls, s.last) = (s.polls.saturating_add(1), now);
}

/// A poll of `name` was answered: any answer clears its silence. One over a minute is kept.
pub fn answered(st: &AppState, name: &str) {
    answered_at(st, name, now_ms());
}

fn answered_at(st: &AppState, name: &str, now: u64) {
    let Some(s) = st.config.peers.load.fails.lock().unwrap().remove(name) else { return };
    let gap = s.watched_ms + s.step(now);
    if gap <= 60_000 {
        return;
    }
    let mut gaps = load_gaps(&st.data_dir);
    gaps.entry(name.to_string()).or_default().push((now, gap));
    for list in gaps.values_mut() {
        list.retain(|(at, _)| now.saturating_sub(*at) <= KEPT_DAYS * DAY_MS);
    }
    save_json(&st.data_dir.join("load/gaps.json"), &gaps);
}

/// Asks the tunnel which roots it holds, once some root has gone quiet.
pub async fn tunnels(st: &AppState) {
    let names = st.config.peers.names();
    let quiet = {
        let mut fails = st.config.peers.load.fails.lock().unwrap();
        fails.retain(|n, _| names.contains(n));
        fails.values().any(|s| s.polls >= STALE_POLLS)
    };
    if !quiet {
        return;
    }
    let told = crate::roots::wg_state(st).await;
    let map: HashMap<String, bool> = told.as_ref().and_then(Value::as_array).into_iter().flatten().filter_map(|p| Some((p["id"].as_str()?.to_string(), p["up"] == true))).collect();
    *st.config.peers.load.tunnel.lock().unwrap() = map;
}

/// Adds `load.top` to this root's `GET /root` and, at home, `why` to it and to each of its `roots`.
pub fn annotate(st: &AppState, d: &mut Value) {
    let p = &st.config.peers;
    let mine = p.load.mine.lock().unwrap().clone();
    d["load"]["top"] = mine.as_ref().map_or(Value::Null, Report::json);
    d["why"] = Value::Null;
    let names: Vec<String> = d["roots"].as_array().into_iter().flatten().filter_map(|r| r["name"].as_str().map(String::from)).collect();
    for r in d["roots"].as_array_mut().into_iter().flatten() {
        r["why"] = Value::Null;
    }
    if !p.is_home_root() {
        return;
    }
    let now = now_ms();
    let hardware = |hw: &Value| hw["os"].as_str().map(|os| format!("{os} {} {}", hw["cpus"], hw["mem_gb"])).unwrap_or_default();
    let mut nodes = vec![Node {
        label: p.label(&p.me),
        machine: d["hardware"]["machine"].as_str().map(String::from),
        hardware: hardware(&d["hardware"]),
        os: std::env::consts::OS.into(),
        incognito: false,
        age_ms: 0,
        answers: true,
        stale: false,
        tunnel: None,
        top: mine,
    }];
    let floor = env_num("YGG_STALE_MS").map_or(STALE_FLOOR_MS, |v| v as u64);
    let mut gaps: Option<Gaps> = None;
    {
        let seen = p.seen.lock().unwrap();
        let snaps = p.snapshots.lock().unwrap();
        let fails = p.load.fails.lock().unwrap();
        let tunnel = p.load.tunnel.lock().unwrap();
        for name in &names {
            let (at, r) = seen.get(name).cloned().unwrap_or((0, Value::Null));
            let snap = snaps.get(name);
            let at = if at > 0 { at } else { snap.and_then(|s| s["seen"].as_u64()).unwrap_or(0) };
            let hw = if r["hardware"].is_object() { r["hardware"].clone() } else { snap.map_or(Value::Null, |s| s["hardware"].clone()) };
            let age_ms = if at > 0 { now.saturating_sub(at) } else { 0 };
            let failed = fails.get(name).map_or(0, |s| s.polls);
            let stale = at > 0 && failed >= STALE_POLLS && age_ms > floor && age_ms > stale_limit_ms(gaps.get_or_insert_with(|| load_gaps(&st.data_dir)).get(name).map_or(&[][..], Vec::as_slice), now, floor);
            nodes.push(Node {
                label: p.label(name),
                machine: hw["machine"].as_str().map(String::from),
                hardware: hardware(&hw),
                os: hw["os"].as_str().unwrap_or_default().to_string(),
                incognito: snap.is_some_and(|s| s["incognito"] == true),
                age_ms,
                answers: at > 0 && failed == 0 && age_ms < FRESH_MS,
                stale,
                tunnel: tunnel.get(name).copied(),
                top: Report::read(&r["load"]["top"]).filter(|_| age_ms < FRESH_MS),
            });
        }
    }
    let why = compose(&nodes, now);
    d["why"] = why[0].as_ref().map_or(Value::Null, Why::json);
    // `names` is in the order of `roots`, and `compose` answers in the order of `nodes`
    for (r, w) in d["roots"].as_array_mut().into_iter().flatten().zip(why.iter().skip(1)) {
        r["why"] = w.as_ref().map_or(Value::Null, Why::json);
    }
}

// ── the look ─────────────────────────────────────────────────────────────────

/// What was made to wait, by session.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
struct Moved {
    /// cores it used then
    was: f64,
    /// the slow episode (`Gate::since`) it was moved in: only that one is explained by it
    #[serde(default)]
    episode: u64,
    /// job units made idle
    #[serde(default)]
    units: Vec<String>,
}

/// `<data>/load/state.json`: a restart neither clears nor repeats a pill.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Kept {
    pub gate: Gate,
    pub limit: f64,
    /// the day the limit was last stepped
    day: u64,
    /// cores, memory, computer and the roots on it: a change starts the limit over
    key: String,
    /// readings before this are of another machine
    reset_at: u64,
    /// the minute the last reading was stored
    minute: u64,
    #[serde(default)]
    moved: BTreeMap<String, Moved>,
    /// the last report: the first look after a start has no processor times yet
    #[serde(default)]
    last: Value,
}

/// Steps the limit once a day from `history(since)` = (minutes, days with readings); a changed machine starts over.
pub fn tune(k: &mut Kept, key: &str, start: f64, now: u64, history: impl FnOnce(u64) -> (Vec<(f64, bool)>, usize)) {
    let today = now / DAY_MS;
    if k.key != key || k.limit <= 0.0 {
        (k.key, k.limit, k.reset_at, k.day) = (key.to_string(), start, now, today);
    } else if k.day != today {
        let (minutes, days) = history(k.reset_at);
        k.limit = next_limit(k.limit, start, &minutes, days);
        k.day = today;
    }
}

/// `YYYY-MM-DD` of a day number (days since 1970), UTC.
fn day_name(day: u64) -> String {
    let z = day as i64 + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    format!("{:04}-{m:02}-{d:02}", yoe + era * 400 + i64::from(m <= 2))
}

fn readings(dir: &Path, today: u64, since: u64) -> (Vec<(f64, bool)>, usize) {
    let mut out = Vec::new();
    let mut days = 0;
    for back in 1..=KEPT_DAYS {
        let Ok(text) = std::fs::read_to_string(dir.join(format!("{}.jsonl", day_name(today.saturating_sub(back))))) else { continue };
        let before = out.len();
        out.extend(text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|v| v["t"].as_u64().is_some_and(|t| t >= since)).filter_map(|v| Some((v["waiting"].as_f64()?, v["over"] == true))));
        days += usize::from(out.len() > before);
    }
    (out, days)
}

/// One line a minute; files older than 15 days go.
fn store(dir: &Path, now: u64, line: &Value) {
    use std::io::Write;
    let today = now / DAY_MS;
    let file = dir.join(format!("{}.jsonl", day_name(today)));
    let fresh = !file.exists();
    let done = std::fs::create_dir_all(dir).and_then(|()| std::fs::OpenOptions::new().create(true).append(true).open(&file)).and_then(|mut f| writeln!(f, "{line}"));
    if let Err(e) = done {
        eprintln!("LOAD reading not saved: {e}");
    }
    if fresh {
        let oldest = format!("{}.jsonl", day_name(today.saturating_sub(15)));
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name.ends_with(".jsonl") && name.len() == oldest.len() && name < oldest {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

/// (memory used, swap used) in MB.
fn memory() -> (Option<u64>, Option<u64>) {
    if cfg!(target_os = "macos") {
        let out = |cmd: &str, args: &[&str]| std::process::Command::new(cmd).args(args).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
        let swap = out("/usr/sbin/sysctl", &["-n", "vm.swapusage"]).and_then(|s| s.split("used = ").nth(1)?.split('M').next()?.trim().parse::<f64>().ok()).map(|m| m as u64);
        let used = out("/usr/bin/vm_stat", &[]).and_then(|s| {
            let page: u64 = s.split("page size of ").nth(1)?.split(' ').next()?.parse().ok()?;
            let pages = |k: &str| s.lines().find_map(|l| l.strip_prefix(k)?.trim().trim_end_matches('.').parse::<u64>().ok()).unwrap_or(0);
            Some((pages("Pages active:") + pages("Pages wired down:") + pages("Pages occupied by compressor:")) * page / 1_048_576)
        });
        return (used, swap);
    }
    let text = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let kb = |k: &str| text.lines().find_map(|l| l.strip_prefix(k)?.split_whitespace().next()?.parse::<u64>().ok());
    let less = |all: &str, free: &str| Some(kb(all)?.saturating_sub(kb(free)?) / 1024);
    (less("MemTotal:", "MemAvailable:"), less("SwapTotal:", "SwapFree:"))
}

/// The roots on this computer, by name: what they last said.
fn roots_here(st: &AppState) -> Vec<String> {
    let p = &st.config.peers;
    let Some(me) = machine_id() else { return vec![] };
    let mut here: Vec<String> = p.names().into_iter().filter(|n| p.snapshots.lock().unwrap().get(n).is_some_and(|s| s["hardware"]["machine"] == me)).collect();
    here.push(p.me.clone());
    here.sort();
    here
}

/// The processes now, and which session each belongs to (`mine`: this brain's sessions).
fn processes(mine: &HashMap<String, String>) -> (Vec<Proc>, HashMap<u32, String>) {
    let mut sid_of: HashMap<u32, String> = HashMap::new();
    if cfg!(target_os = "macos") {
        let text = std::process::Command::new("/bin/ps").args(["-axo", "pid,ppid,uid,time,comm"]).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        return (parse_ps(&text), sid_of);
    }
    let procs = read_procs(&env("YGG_LOAD_PROC").map_or_else(|| PathBuf::from("/proc"), PathBuf::from));
    let mut jobs: Vec<(String, Vec<(u32, String)>)> = crate::tree::background_jobs(false).into_iter().collect();
    // a process that carries several ids is this brain's session first
    jobs.sort_by(|a, b| (mine.contains_key(&a.0), &b.0).cmp(&(mine.contains_key(&b.0), &a.0)));
    for (sid, list) in jobs {
        sid_of.extend(list.into_iter().map(|(pid, _)| (pid, sid.clone())));
    }
    (procs, sid_of)
}

/// The Mac gives no `/proc`: the session of the busy processes, from their environment (`ps eww`, this login's own).
fn mac_sessions(used: &HashMap<u32, f64>) -> HashMap<u32, String> {
    let mut busy: Vec<(u32, f64)> = used.iter().filter(|(_, c)| **c >= 0.3).map(|(p, c)| (*p, *c)).collect();
    busy.sort_by(|a, b| b.1.total_cmp(&a.1));
    let list: Vec<String> = busy.iter().take(48).map(|(p, _)| p.to_string()).collect();
    if list.is_empty() {
        return HashMap::new();
    }
    let out = std::process::Command::new("/bin/ps").args(["eww", "-o", "pid=,command=", "-p", &list.join(",")]).output();
    out.map(|o| sessions_in_ps(&String::from_utf8_lossy(&o.stdout))).unwrap_or_default()
}

/// pid → session id from `ps eww -o pid=,command=`. The arguments are printed before the environment, and may name a
/// variable too (a script's text): the last one counts.
pub fn sessions_in_ps(text: &str) -> HashMap<u32, String> {
    text.lines()
        .filter_map(|l| {
            let pid = l.split_whitespace().next()?.parse().ok()?;
            let of = |key: &str| l.split_whitespace().rev().find_map(|w| w.strip_prefix(key)?.strip_prefix('=')).filter(|v| !v.is_empty()).map(String::from);
            Some((pid, of(crate::holds::JOB_ENV).or_else(|| of(crate::holds::SESSION_ENV))?))
        })
        .collect()
}

struct Looked {
    procs: Vec<Proc>,
    used: HashMap<u32, f64>,
    sid_of: HashMap<u32, String>,
    groups: Vec<Group>,
}

/// Makes what should wait of each moved session wait, and says which sessions verifiably do.
fn give_way(k: &mut Kept, seen: &Looked, slice: &str, min_tree: f64) -> HashSet<String> {
    let own = crate::jobs::own_cgroup();
    let mut waits = HashSet::new();
    let Some(part_of) = own_unit(&own) else { return waits };
    let cgroup_of = |pid: u32| std::fs::read_to_string(format!("/proc/{pid}/cgroup")).ok().and_then(|t| t.lines().find_map(|l| l.strip_prefix("0::").map(String::from))).unwrap_or_default();
    let on = k.gate.on;
    let harness = crate::harness::started();
    let mut ended = Vec::new();
    for (sid, moved) in k.moved.iter_mut() {
        let session: HashSet<u32> = seen.sid_of.iter().filter(|(_, s)| *s == sid).map(|(p, _)| *p).collect();
        let scope = scope_of(sid);
        if on {
            let todo = plan(&seen.procs, &seen.used, &session, &harness, &own, cgroup_of, slice, min_tree);
            if !todo.pids.is_empty() && move_into(&scope, slice, part_of, &todo.pids) {
                eprintln!("LOAD {sid}: {} processes now wait in {scope}", todo.pids.len());
            }
            for (unit, _) in todo.units {
                if run("systemctl", &words(&["--user", "set-property", "--runtime", &unit, "CPUWeight=idle"])) && !moved.units.contains(&unit) {
                    eprintln!("LOAD {sid}: its job {unit} now waits");
                    moved.units.push(unit);
                }
            }
        }
        // read back, a moment given to systemd to carry the move out
        let mut yes = false;
        let mut front = 0.0;
        for again in 0..10 {
            let now: HashMap<u32, String> = session.iter().map(|p| (*p, cgroup_of(*p))).collect();
            let pids: Vec<u32> = now.iter().filter(|(_, c)| c.ends_with(&format!("/{scope}"))).map(|(p, _)| *p).collect();
            let units: Vec<(String, u32)> = moved.units.iter().filter_map(|u| now.iter().find(|(_, c)| c.ends_with(&format!("/{u}"))).map(|(p, _)| (u.clone(), *p))).collect();
            yes = reads_back(Path::new("/proc"), Path::new("/sys/fs/cgroup"), slice, &scope, &pids, &units);
            let waiting = |c: &str| c.ends_with(&format!("/{scope}")) || moved.units.iter().any(|u| c.ends_with(&format!("/{u}")));
            front = now.iter().filter(|(p, c)| !c.is_empty() && !waiting(c) && !harness.contains(p)).filter_map(|(p, _)| seen.used.get(p)).sum::<f64>();
            let there = now.values().any(|c| waiting(c));
            if yes || !there || again == 9 {
                if !there {
                    ended.push(sid.clone());
                }
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        // no claim while the heavy part of it is still in front
        if yes && front < min_tree {
            waits.insert(sid.clone());
        }
    }
    // it ended (or was never moved): nothing is left to speak of
    for sid in ended {
        k.moved.remove(&sid);
    }
    waits
}

/// Which session's job to make wait: the biggest not yet told to, if it is one of this brain's, holds half the cores, and
/// the rest of the machine wants at least `rest` of them. A job that has the machine to itself keeps nobody waiting.
fn to_hold(groups: &[Group], moved: &BTreeMap<String, Moved>, big: f64, rest: f64) -> Option<(String, f64)> {
    let left: Vec<Group> = groups.iter().filter(|g| !matches!(&g.whose, Whose::Mine(s) if moved.contains_key(s))).cloned().collect();
    let g = top_of(&left).filter(|g| g.cores >= big)?;
    let Whose::Mine(sid) = &g.whose else { return None };
    let others: f64 = groups.iter().map(|g| g.cores).sum::<f64>() - g.cores;
    (others >= rest).then(|| (sid.clone(), g.cores))
}

/// The job that explains this slow episode: one made to wait in it, read back as waiting; the biggest of those.
fn held_job(k: &Kept, waits: &HashSet<String>) -> Option<(String, f64)> {
    let now = k.moved.iter().filter(|(s, m)| k.gate.on && m.episode == k.gate.since && waits.contains(*s));
    now.max_by(|a, b| a.1.was.total_cmp(&b.1.was)).map(|(s, m)| (s.clone(), m.was))
}

/// The first look after a start has no processor times: a pill that is on keeps saying what it said.
fn carried(k: &Kept, first: bool, now: Report) -> Report {
    match Report::read(&k.last).filter(|_| first && k.gate.on) {
        Some(before) => Report { over: true, since: k.gate.since, ..before },
        None => now,
    }
}

/// The half-minute look of one brain at its machine.
pub fn look(st: &AppState) {
    let now = now_ms();
    let dir = st.data_dir.join("load");
    let mine: HashMap<String, String> = st.sessions.lock().unwrap().iter().map(|(id, s)| (id.clone(), s.info["title"].as_str().unwrap_or_default().to_string())).collect();
    let ncpu = cores();
    let (measure, waiting) = read_waiting();
    let (procs, mut sid_of) = processes(&mine);
    let first;
    let used = {
        let mut prev = st.config.peers.load.prev.lock().unwrap();
        first = prev.at == 0;
        let used = cores_used(&prev, &procs, now, ncpu);
        *prev = Sample::of(&procs, now);
        used
    };
    if cfg!(target_os = "macos") {
        sid_of = mac_sessions(&used);
    }
    let own = crate::jobs::own_cgroup();
    let groups = groups(&procs, &used, &sid_of, &mine, |pid| crate::jobs::unit_of_pid(pid, &own));
    let seen = Looked { procs, used, sid_of, groups };

    let path = dir.join("state.json");
    let mut k: Kept = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let key = format!("{measure:?} {ncpu} {} {} {}", crate::peers::mem_gb(), machine_id().unwrap_or_default(), roots_here(st).join(","));
    tune(&mut k, &key, start_limit(measure, ncpu), now, |since| readings(&dir, now / DAY_MS, since));
    let limit = env_num("YGG_LOAD_LIMIT").unwrap_or(k.limit);
    let was_on = k.gate.on;
    k.gate.look(waiting, limit, now);
    if k.gate.on != was_on {
        eprintln!("LOAD {}: waiting {waiting:.1} against a limit of {limit:.1}", if k.gate.on { "over" } else { "back to normal" });
    }

    let big = env_num("YGG_LOAD_BIG").unwrap_or_else(|| big_job(ncpu));
    let min_tree = env_num("YGG_LOAD_TREE").unwrap_or(1.0);
    // 0 is a value here (a rig whose view of the machine holds nothing but the job)
    let rest = env("YGG_LOAD_REST").and_then(|v| v.trim().parse().ok()).unwrap_or_else(|| (ncpu as f64 / 8.0).max(1.0));
    // one job at a time
    if k.gate.on && cfg!(target_os = "linux") {
        if let Some((sid, was)) = to_hold(&seen.groups, &k.moved, big, rest) {
            k.moved.entry(sid).or_insert(Moved { was, episode: k.gate.since, units: vec![] });
        }
    }
    let waits = if k.moved.is_empty() { HashSet::new() } else { give_way(&mut k, &seen, &bg_slice(), min_tree) };

    // what to report: the job made to wait in this episode (what is in front now is the work it waits behind), else the
    // biggest
    let top = top_of(&seen.groups);
    let held = held_job(&k, &waits).map(|(sid, was)| {
        let cores = seen.groups.iter().find(|g| matches!(&g.whose, Whose::Mine(m) if *m == sid)).map_or(0.0, |g| g.cores);
        (sid, cores, was)
    });
    let mut report = Report { over: k.gate.on, since: k.gate.since, of: ncpu, ..Default::default() };
    if let Some((sid, cores, was)) = held {
        report.title = mine.get(&sid).cloned();
        (report.cores, report.was, report.waits) = (cores, Some(was), true);
    } else if let Some(g) = top {
        report.cores = g.cores;
        report.program = g.program.clone();
        if let Whose::Mine(s) = &g.whose {
            report.title = mine.get(s).cloned();
        }
    }
    report = carried(&k, first, report);
    k.last = report.json();
    *st.config.peers.load.mine.lock().unwrap() = Some(report);

    if now / 60_000 != k.minute {
        k.minute = now / 60_000;
        let (mem, swap) = memory();
        let sid = top.and_then(|g| match &g.whose {
            Whose::Mine(s) => Some(s),
            _ => None,
        });
        store(&dir, now, &json!({ "t": now, "waiting": (waiting * 100.0).round() / 100.0, "limit": (limit * 100.0).round() / 100.0,
            "over": k.gate.on, "session": sid, "cores": top.map(|g| (g.cores * 10.0).round() / 10.0), "mem_mb": mem, "swap_mb": swap }));
    }
    save_json(&path, &k);
}

#[cfg(test)]
#[path = "load_tests.rs"]
mod tests;
