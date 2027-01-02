//! "why slow?" and "why stale?": fixture folders for `/proc` and the cgroups, fixture `ps` output, made-up roots.

use super::*;
use crate::roots::tests::{peers_of, state};

const MIN: u64 = 60_000;
const HOUR: u64 = 60 * MIN;

fn dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("ygg-load-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn put(base: &Path, file: &str, text: &str) {
    let p = base.join(file);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

fn tick() -> u64 {
    (unsafe { libc::sysconf(libc::_SC_CLK_TCK) }) as u64
}

/// A `/proc/<pid>/stat` line: `cpu_s` seconds of processor time used.
fn stat(pid: u32, ppid: u32, comm: &str, cpu_s: u64) -> String {
    format!("{pid} ({comm}) R {ppid} 1 1 0 -1 0 0 0 0 0 {} 0 0 0 20 0 1 0 500 0 0\n", cpu_s * tick())
}

fn proc(pid: u32, ppid: u32, comm: &str) -> Proc {
    Proc { pid, ppid, start: 1, cpu_s: 0.0, comm: comm.into() }
}

fn report(title: Option<&str>, cores: f64) -> Report {
    Report { title: title.map(String::from), program: "python3".into(), cores, over: true, since: 7, of: 16, ..Default::default() }
}

fn node(label: &str, machine: &str, top: Option<Report>) -> Node {
    Node { label: label.into(), machine: Some(machine.into()), hardware: "linux 16 62".into(), os: "linux".into(), answers: true, top, ..Default::default() }
}

fn lines(nodes: &[Node]) -> Vec<Option<String>> {
    compose(nodes, 10 * HOUR).into_iter().map(|w| w.map(|w| w.line)).collect()
}

// ── P1: the reading ──────────────────────────────────────────────────────────

/// Two brains of one computer say the same machine in `GET /root`; `host_id` is per login, this is not.
#[test]
fn one_computer_says_one_machine() {
    let a = state("machine-a", peers_of("home", "", None));
    let b = state("machine-b", peers_of("lab", "", None));
    let of = |st: &AppState| crate::peers::describe(st)["hardware"]["machine"].clone();
    let m = of(&a);
    assert!(m.as_str().is_some_and(|s| s.len() == 12 && s.bytes().all(|c| c.is_ascii_hexdigit())), "{m}");
    assert_eq!(m, of(&b));
    assert_eq!(machine_of(b"0f3a\n"), machine_of(b"0f3a"));
    assert_ne!(machine_of(b"0f3a"), machine_of(b"0f3b"));
    assert_eq!(machine_of(b" \n"), None);
}

#[test]
fn ten_busy_processes_of_one_session_are_ten_cores_of_its_title() {
    let d = dir("ten");
    let pids: Vec<u32> = (100..110).collect();
    let write = |cpu: u64| {
        for p in &pids {
            put(&d, &format!("{p}/stat"), &stat(*p, 50, "python3", cpu));
        }
        put(&d, "7/stat", &stat(7, 1, "idle one", 900));
    };
    write(1000);
    let first = read_procs(&d);
    assert_eq!(first.len(), 11);
    let prev = Sample::of(&first, 1_000_000);
    assert!(cores_used(&Sample::default(), &first, 1_000_000, 16).is_empty(), "the first look says nothing");
    write(1030);
    let now = read_procs(&d);
    let used = cores_used(&prev, &now, 1_030_000, 16);
    let sid_of: HashMap<u32, String> = pids.iter().map(|p| (*p, "ses_a".to_string())).collect();
    let mine = HashMap::from([("ses_a".to_string(), "arm simulation".to_string())]);
    let g = groups(&now, &used, &sid_of, &mine, |_| None);
    let top = top_of(&g).unwrap();
    assert_eq!(top.whose, Whose::Mine("ses_a".into()));
    assert!((top.cores - 10.0).abs() < 0.5, "{}", top.cores);
    assert_eq!(mine["ses_a"], "arm simulation");
    // a process started since the last look: all it used, it used in this time
    put(&d, "111/stat", &stat(111, 50, "rustc", 15));
    let used = cores_used(&prev, &read_procs(&d), 1_030_000, 16);
    assert!((used[&111] - 0.5).abs() < 0.01, "{}", used[&111]);
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn another_brains_session_is_not_named_here() {
    let procs = [proc(1, 0, "python3"), proc(2, 0, "make")];
    let used = HashMap::from([(1, 9.0), (2, 1.0)]);
    let g = groups(&procs, &used, &HashMap::from([(1, "ses_lab".to_string())]), &HashMap::new(), |_| None);
    assert_eq!(g[0].whose, Whose::Theirs("ses_lab".into()));
    assert_eq!(top_of(&g).unwrap().program, "make");
}

#[test]
fn a_slice_with_a_part_that_gave_way_reads_as_its_other_parts() {
    let d = dir("slices");
    let psi = |v: &str| format!("some avg10=1.00 avg60={v} avg300=1.00 total=1\nfull avg10=0.00 avg60=99.00 avg300=0.00 total=0\n");
    put(&d, "hub.slice/cpu.pressure", &psi("3.00"));
    put(&d, "session.slice/cpu.pressure", &psi("2.00"));
    put(&d, "app.slice/cpu.pressure", &psi("35.00"));
    for (part, idle, v) in [("a.service", "0", "8.00"), ("b.service", "0", "12.50"), ("job.service", "1", "90.00")] {
        put(&d, &format!("app.slice/{part}/cpu.idle"), idle);
        put(&d, &format!("app.slice/{part}/cpu.pressure"), &psi(v));
    }
    assert_eq!(front_waiting(&d), Some(12.5));
    // nothing gave way: the slice's own number
    put(&d, "app.slice/job.service/cpu.idle", "0");
    assert_eq!(front_waiting(&d), Some(35.0));
    assert_eq!(front_waiting(&d.join("nothing")), None, "no pressure files: the load rule");
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn the_mac_is_read_from_ps() {
    let procs = parse_ps("  PID  PPID   UID      TIME COMM\n  501     1   501   2:03.50 /Applications/My Sim.app/Contents/MacOS/sim\n  502   501   501 1-02:00:00.00 python3\n");
    assert_eq!(procs.len(), 2);
    assert_eq!((procs[0].pid, procs[0].ppid, procs[0].comm.as_str(), procs[0].cpu_s), (501, 1, "sim", 123.5));
    assert_eq!(procs[1].cpu_s, 93_600.0);
    let sids = sessions_in_ps("  501 /usr/bin/sim --x YGGDRASIL_SESSION_ID=ses_a PATH=/bin\n  502 python3 YGGDRASIL_SESSION_ID=ses_a YGG_JOB_SESSION=ses_job\n  503 sh -c true\n  504 zsh -c echo YGGDRASIL_SESSION_ID=ses_other YGGDRASIL_SESSION_ID=ses_a\n");
    assert_eq!(sids, HashMap::from([(501, "ses_a".to_string()), (502, "ses_job".to_string()), (504, "ses_a".to_string())]));
}

// ── P2: the limit ────────────────────────────────────────────────────────────

#[test]
fn the_limit_starts_from_the_size() {
    assert_eq!(start_limit(Measure::Pressure, 16), 25.0);
    assert_eq!(start_limit(Measure::Pressure, 4), 50.0);
    assert_eq!(start_limit(Measure::Pressure, 64), 20.0);
    assert_eq!(start_limit(Measure::Load, 28), 1.0);
    assert_eq!((big_job(16), big_job(28), big_job(2)), (8.0, 14.0, 2.0));
}

#[test]
fn the_limit_steps_slowly_and_stays_in_bounds() {
    let calm = |v: f64| vec![(v, false); 200];
    assert_eq!(next_limit(30.0, 25.0, &calm(10.0), 2), 25.0, "too few days: the start value");
    assert_eq!(next_limit(39.0, 25.0, &calm(10.0), 5), 35.1, "a tenth a day");
    assert_eq!(next_limit(25.0, 25.0, &calm(1.0), 5), 25.0, "never under the start, however quiet the days were");
    assert_eq!(next_limit(39.0, 25.0, &calm(90.0), 5), 40.0, "not over 1.6 × the start");
    assert_eq!(next_limit(25.0, 25.0, &calm(10.0), 5), next_limit(25.0, 25.0, &calm(10.0), 5));
}

/// A machine that is always overloaded must not learn to call that normal.
#[test]
fn minutes_over_the_limit_teach_nothing() {
    let mut minutes = vec![(35.0, true); 900];
    minutes.extend(vec![(10.0, false); 500]);
    let mut limit = 25.0;
    for day in 3..17 {
        limit = next_limit(limit, 25.0, &minutes, day);
        assert!(limit <= 25.0, "day {day}: {limit}");
    }
}

#[test]
fn the_pill_takes_five_minutes_to_come_and_does_not_flicker() {
    let run = |g: &mut Gate, v: f64, looks: u32| {
        for i in 0..looks {
            g.look(v, 25.0, 1000 + u64::from(i));
        }
        g.on
    };
    let mut g = Gate::default();
    assert!(!run(&mut g, 60.0, 9), "a build of 4.5 minutes");
    assert!(!run(&mut g, 5.0, 1));
    assert!(run(&mut g, 60.0, 10), "5 minutes");
    // it hovers at the limit: on all the time
    for i in 0..40 {
        assert!(run(&mut g, if i % 2 == 0 { 26.0 } else { 23.0 }, 1));
    }
    assert!(run(&mut g, 19.0, 9), "not yet 5 minutes under 0.8 × the limit");
    assert!(!run(&mut g, 19.0, 1));
    // hovering from below: never on
    let mut g = Gate::default();
    for i in 0..40 {
        assert!(!run(&mut g, if i % 2 == 0 { 26.0 } else { 24.0 }, 1));
    }
}

#[test]
fn another_machine_starts_the_limit_over_and_a_restart_keeps_it() {
    let mut k = Kept::default();
    let day = 100 * DAY_MS;
    tune(&mut k, "16 cores", 25.0, day, |_| (vec![], 0));
    let quiet = |_| (vec![(30.0, false); 99], 5);
    tune(&mut k, "16 cores", 25.0, day + DAY_MS, quiet);
    assert!((k.limit - 27.5).abs() < 0.001, "{}", k.limit);
    tune(&mut k, "16 cores", 25.0, day + DAY_MS + HOUR, |_| panic!("once a day"));
    k.gate.look(90.0, 25.0, 1);
    let mut again: Kept = serde_json::from_str(&serde_json::to_string(&k).unwrap()).unwrap();
    assert_eq!((again.limit, again.gate), (k.limit, k.gate));
    // 16 → 28 cores
    tune(&mut again, "28 cores", 20.0, day + DAY_MS + 2 * HOUR, quiet);
    assert_eq!(again.limit, 20.0);
    // and the old machine's readings are not used the next day
    tune(&mut again, "28 cores", 20.0, day + 2 * DAY_MS + 2 * HOUR, |since| {
        assert_eq!(since, day + DAY_MS + 2 * HOUR);
        (vec![], 0)
    });
}

#[test]
fn readings_are_a_file_a_day_and_old_files_go() {
    assert_eq!(day_name(0), "1970-01-01");
    assert_eq!(day_name(20_819), "2027-01-01");
    let d = dir("readings");
    let now = 20_819 * DAY_MS + 5 * MIN;
    for old in [16, 15, 1] {
        put(&d, &format!("{}.jsonl", day_name(20_819 - old)), &format!("{{\"t\":{},\"waiting\":{old}.0,\"over\":{}}}\n", now - old * DAY_MS, old == 1));
    }
    put(&d, "state.json", "{}");
    store(&d, now, &json!({ "t": now, "waiting": 1.0, "over": false }));
    let have = |n: u64| d.join(format!("{}.jsonl", day_name(20_819 - n))).exists();
    assert_eq!((have(16), have(15), have(1), have(0), d.join("state.json").exists()), (false, true, true, true, true));
    assert_eq!(readings(&d, 20_819, 0), (vec![(1.0, true)], 1), "the last 14 days, today not yet");
    assert_eq!(readings(&d, 20_819, now), (vec![], 0), "none from before the machine changed");
    let _ = std::fs::remove_dir_all(d);
}

#[test]
fn a_restart_keeps_what_the_pill_said() {
    let said = report(Some("arm"), 10.0);
    let mut k = Kept { gate: Gate { on: true, since: 7, ..Default::default() }, last: said.json(), ..Default::default() };
    let nothing = Report { over: true, since: 7, of: 16, ..Default::default() };
    assert_eq!(carried(&k, true, nothing.clone()), said);
    assert_eq!(carried(&k, false, nothing.clone()), nothing, "from the second look on: what is seen");
    k.gate.on = false;
    assert_eq!(carried(&k, true, nothing.clone()), nothing);
}

// ── P3: giving way ───────────────────────────────────────────────────────────

const OWN: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice/brain.service";
const APP: &str = "/user.slice/user-1000.slice/user@1000.service/app.slice";

#[test]
fn the_harness_stays_and_what_it_runs_moves() {
    // brain 10 → harness 20 → shell 21 → simulation 22 (+ 23); a helper 24; a detached job 30 in its own unit; a gate 40
    // in app-heavy; an exec'd command 50 that is the brain's own child; a reparented 60
    let procs = [proc(20, 10, "claude"), proc(21, 20, "bash"), proc(22, 21, "python3"), proc(23, 22, "python3"), proc(24, 20, "mcp"),
        proc(30, 1, "python3"), proc(40, 1, "cargo"), proc(50, 10, "python3"), proc(60, 1, "ffmpeg")];
    let used = HashMap::from([(22, 4.0), (23, 4.0), (24, 0.1), (30, 5.0), (40, 6.0), (50, 3.0), (60, 2.0)]);
    let session: HashSet<u32> = [20, 21, 22, 23, 24, 30, 40, 50, 60].into();
    let cg = |pid: u32| match pid {
        30 => format!("{APP}/sim-run.service"),
        40 => format!("{APP}/app-heavy.slice/ygg-heavy.scope"),
        _ => OWN.to_string(),
    };
    let moves = plan(&procs, &used, &session, &HashSet::from([20]), OWN, cg, "yggbackground.slice", 1.0);
    assert_eq!(moves.pids, vec![21, 22, 23, 50, 60]);
    assert_eq!(moves.units, vec![("sim-run.service".to_string(), 30)]);
    // a harness started by a wrapper script stays too
    let procs = [proc(20, 10, "bash"), proc(25, 20, "claude"), proc(26, 25, "python3")];
    let moves = plan(&procs, &HashMap::from([(26, 2.0)]), &[20, 25, 26].into(), &HashSet::from([20]), OWN, |_| OWN.into(), "s.slice", 1.0);
    assert_eq!(moves.pids, vec![26]);
    // what has no session id is never looked at; a small tree stays
    let moves = plan(&procs, &HashMap::from([(26, 0.4)]), &[20, 25, 26].into(), &HashSet::from([20]), OWN, |_| OWN.into(), "s.slice", 1.0);
    assert_eq!(moves, Moves::default());
    assert_eq!(plan(&procs, &HashMap::from([(26, 9.0)]), &HashSet::new(), &HashSet::from([20]), OWN, |_| OWN.into(), "s.slice", 1.0), Moves::default());
}

#[test]
fn the_hubs_and_a_roots_own_units_are_never_made_to_wait() {
    for (cg, unit) in [(format!("{APP}/gates.service"), true), (format!("{APP}/yggdrasil-root-brain.service"), false),
        ("/user.slice/user-1000.slice/user@1000.service/hub.slice/x.service".to_string(), false),
        ("/user.slice/user-1000.slice/user@1000.service/session.slice/x.service".to_string(), false),
        ("/user.slice/user-1000.slice/session-3.scope".to_string(), false)] {
        assert_eq!(job_unit(&cg, OWN).is_some(), unit, "{cg}");
    }
}

/// `scripts/heavy.sh` runs release gates and rigs one at a time inside app-heavy.slice, under its own limits: over the
/// limit or not, neither the job nor the shell that waits for it is touched.
#[test]
fn a_job_in_the_heavy_queue_is_never_made_to_wait() {
    // brain 10 → harness 20 → shell 21 → heavy.sh 22 → cargo 23 → rustc 24, and a rig's unit 30, both in app-heavy.slice
    let procs = [proc(20, 10, "claude"), proc(21, 20, "bash"), proc(22, 21, "bash"), proc(23, 22, "cargo"), proc(24, 23, "rustc"), proc(30, 1, "python3")];
    let used = HashMap::from([(23, 6.0), (24, 6.0), (30, 5.0)]);
    let session: HashSet<u32> = [20, 21, 22, 23, 24, 30].into();
    let cg = |pid: u32| match pid {
        23 | 24 => format!("{APP}/app-heavy.slice/ygg-heavy.scope"),
        30 => format!("{APP}/app-heavy.slice/rootsim-voice.service"),
        _ => OWN.to_string(),
    };
    let harness = HashSet::from([20]);
    assert_eq!(plan(&procs, &used, &session, &harness, OWN, cg, "yggbackground.slice", 1.0), Moves::default());
    // the same job outside the queue goes
    let outside = plan(&procs, &used, &session, &harness, OWN, |_| OWN.to_string(), "yggbackground.slice", 1.0);
    assert_eq!(outside.pids, vec![21, 22, 23, 24, 30]);
}

/// A job that was moved is not a background job of its own: its session would be woken with "your job ended, UNREAD".
#[test]
fn a_moved_job_is_no_job_of_its_own() {
    let cg = format!("0::/user.slice/user-1000.slice/user@1000.service/yggbackground.slice/{}\n", scope_of("ses_ab12"));
    assert_eq!(crate::jobs::unit_of(&cg, OWN), None);
    assert_eq!(scope_of("ses_ab12"), "ygg-bg-ses_ab12.scope");
    assert_eq!(scope_of("a/b.c"), "ygg-bg-a-b-c.scope");
}

#[test]
fn only_what_reads_back_is_said_to_wait() {
    let d = dir("readback");
    let scope = scope_of("ses_a");
    let upper = "user@1000.service/bg.slice";
    put(&d, "proc/22/cgroup", &format!("0::/{upper}/{scope}\n"));
    put(&d, "proc/30/cgroup", &format!("0::{APP}/sim.service\n"));
    let idle = |dir: &str, v: &str| put(&d, &format!("cg/{}/cpu.idle", dir.trim_start_matches('/')), v);
    idle(upper, "1");
    idle(&format!("{APP}/sim.service"), "1");
    let back = |pids: &[u32], units: &[(String, u32)]| reads_back(&d.join("proc"), &d.join("cg"), "bg.slice", &scope, pids, units);
    let unit = [("sim.service".to_string(), 30)];
    assert!(back(&[22], &[]) && back(&[], &unit) && back(&[22, 99], &unit), "a process that ended counts for nothing");
    assert!(!back(&[99], &[]), "none left");
    assert!(!back(&[30], &[]), "not in the scope");
    idle(upper, "0");
    assert!(!back(&[22], &[]), "the slice is not idle");
    idle(&format!("{APP}/sim.service"), "0");
    assert!(!back(&[], &unit));
    // and there is a line only then
    for (waits, said) in [(back(&[22], &[]), false), (true, true)] {
        let r = Report { waits, ..report(Some("arm"), 10.0) };
        let line = lines(&[node("omarchy", "m", Some(r))])[0].clone();
        assert_eq!(line.is_some_and(|l| l.contains("now waits")), said);
    }
    let _ = std::fs::remove_dir_all(d);
}

/// The job that was made to wait stays the reason while that slowness lasts, and not a later one.
#[test]
fn a_moved_job_explains_only_the_slowness_it_caused() {
    let mut k = Kept { gate: Gate { on: true, since: 50, ..Default::default() }, ..Default::default() };
    k.moved.insert("ses_small".into(), Moved { was: 9.0, episode: 50, units: vec![] });
    k.moved.insert("ses_big".into(), Moved { was: 12.0, episode: 50, units: vec![] });
    k.moved.insert("ses_old".into(), Moved { was: 15.0, episode: 7, units: vec![] });
    let all: HashSet<String> = k.moved.keys().cloned().collect();
    assert_eq!(held_job(&k, &all), Some(("ses_big".to_string(), 12.0)));
    assert_eq!(held_job(&k, &HashSet::from(["ses_old".to_string()])), None, "an earlier episode's job explains nothing now");
    assert_eq!(held_job(&k, &HashSet::new()), None, "not read back");
    k.gate.on = false;
    assert_eq!(held_job(&k, &all), None);
}

// ── P4: stale ────────────────────────────────────────────────────────────────

/// A home with one root `lab` that last answered `ago` and failed `fails` polls since.
fn silent(tag: &str, ago: u64, fails: u32) -> (AppState, Value) {
    let st = state(tag, peers_of("home", "lab=http://127.0.0.1:1", None));
    let p = &st.config.peers;
    let at = now_ms() - ago;
    p.seen.lock().unwrap().insert("lab".into(), (at, json!({ "name": "lab" })));
    if fails > 0 {
        p.failed.lock().unwrap().insert("lab".into(), now_ms());
    }
    for _ in 0..fails {
        missed(&st, "lab");
    }
    let d = crate::peers::describe(&st);
    (st, d["roots"][0].clone())
}

#[test]
fn one_failed_call_is_not_stale() {
    let (st, lab) = silent("one-fail", 1_000, 1);
    assert_eq!((lab["reachable"] == true, &lab["why"]), (false, &Value::Null), "the old flag is off, and there is no pill");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

#[test]
fn a_home_that_just_woke_calls_nothing_stale() {
    let (st, lab) = silent("woke", 8 * HOUR, 1);
    assert_eq!(lab["why"], Value::Null);
    let (st2, lab) = silent("gone", 8 * HOUR, 4);
    assert_eq!(lab["why"]["kind"], "stale");
    assert_eq!(lab["why"]["line"], "No answer for 8 h: the reason isn't known.");
    for s in [st, st2] {
        let _ = std::fs::remove_dir_all(s.data_dir.as_path());
    }
}

#[test]
fn a_root_off_every_night_goes_quiet() {
    let now = 100 * DAY_MS;
    let night = |back: u64, len: u64| (now - back * DAY_MS, len);
    assert_eq!(stale_limit_ms(&[], now, STALE_FLOOR_MS), 4 * MIN);
    assert_eq!(stale_limit_ms(&[night(1, 9 * HOUR), night(2, 9 * HOUR), night(2, 9 * HOUR)], now, STALE_FLOOR_MS), 4 * MIN, "two days");
    assert_eq!(stale_limit_ms(&[night(1, 9 * HOUR), night(2, 9 * HOUR), night(3, 9 * HOUR)], now, STALE_FLOOR_MS), 9 * HOUR * 5 / 4);
    assert_eq!(stale_limit_ms(&[night(1, 30 * HOUR), night(2, MIN), night(3, MIN), night(4, MIN)], now, STALE_FLOOR_MS), 4 * MIN, "one bad day changes nothing");
    assert_eq!(stale_limit_ms(&[night(1, 20 * HOUR), night(2, 20 * HOUR), night(3, 20 * HOUR)], now, STALE_FLOOR_MS), 12 * HOUR);
    assert_eq!(stale_limit_ms(&[night(20, 9 * HOUR), night(21, 9 * HOUR), night(22, 9 * HOUR)], now, STALE_FLOOR_MS), 4 * MIN, "14 days are kept");

    for (tag, ago, pill) in [("night-8", 8 * HOUR, false), ("night-12", 12 * HOUR, true)] {
        let st = state(tag, peers_of("home", "lab=http://127.0.0.1:1", None));
        let gaps: Gaps = [("lab".to_string(), (1..4).map(|n| (now_ms() - n * DAY_MS, 9 * HOUR)).collect())].into();
        save_json(&st.data_dir.join("load/gaps.json"), &gaps);
        st.config.peers.seen.lock().unwrap().insert("lab".into(), (now_ms() - ago, json!({ "name": "lab" })));
        for _ in 0..9 {
            missed(&st, "lab");
        }
        assert_eq!(!crate::peers::describe(&st)["roots"][0]["why"].is_null(), pill, "{tag}");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

#[test]
fn a_silence_home_watched_is_kept() {
    let st = state("gaps", peers_of("home", "", None));
    let t = 100 * DAY_MS;
    // home slept 8 h: two polls failed on waking, before the tunnel was back
    missed_at(&st, "lab", t);
    missed_at(&st, "lab", t + 8 * HOUR);
    answered_at(&st, "lab", t + 8 * HOUR + MIN / 2);
    assert!(load_gaps(&st.data_dir).values().flatten().all(|(_, len)| *len <= 3 * MIN), "home's sleep is not the lab's silence: {:?}", load_gaps(&st.data_dir));
    // watched for an hour, one poll every half minute
    let t = t + DAY_MS;
    for n in 0..=120 {
        missed_at(&st, "net", t + n * MIN / 2);
    }
    answered_at(&st, "net", t + HOUR + MIN / 2);
    assert_eq!(load_gaps(&st.data_dir)["net"], vec![(t + HOUR + MIN / 2, HOUR + MIN / 2)]);
    assert!(st.config.peers.load.fails.lock().unwrap().is_empty(), "any answer clears it");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

#[test]
fn why_a_root_is_silent() {
    let home = node("omarchy", "m1", None);
    let mac = |label: &str, stale: bool, tunnel: Option<bool>| Node { os: "macos".into(), hardware: "macos 28 96".into(), stale, answers: !stale, tunnel, age_ms: 6 * MIN, ..node(label, "m2", None) };
    let linux = |label: &str| Node { stale: false, ..node(label, "m3", None) };
    let says = |nodes: &[Node], i: usize| lines(nodes)[i].clone().unwrap();
    assert_eq!(says(&[home.clone(), mac("hub", true, Some(true)), linux("net")], 1), "No answer for 6 min: its connection works, but yggdrasil there doesn't answer.");
    assert_eq!(says(&[home.clone(), mac("hub", true, Some(false)), mac("sif", false, Some(true))], 1), "No answer for 6 min: its link is down; the machine itself is up.");
    // the whole Mac is silent: each of its tiles has the pill
    let all = [home.clone(), mac("hub", true, Some(false)), mac("sif", true, Some(false)), linux("net")];
    let asleep = Some("No answer for 6 min: the Mac is asleep, switched off or offline.".to_string());
    assert_eq!(lines(&all), vec![None, asleep.clone(), asleep, None]);
    assert_eq!(says(&[home.clone(), mac("hub", true, None)], 1), "No answer for 6 min: the reason isn't known.");
    // the lab on home's computer is up while its link is down
    let lab = Node { stale: true, answers: false, tunnel: Some(false), age_ms: 6 * MIN, ..node("lab", "m1", None) };
    assert_eq!(says(&[home.clone(), lab], 1), "No answer for 6 min: its link is down; the machine itself is up.");
    // every other computer silent: home's own line, said once, also while the lab beside it answers
    let off = Node { stale: true, answers: false, age_ms: 7 * MIN, ..node("net", "m3", None) };
    let nodes = [home.clone(), node("lab", "m1", None), mac("hub", true, Some(false)), off.clone()];
    assert_eq!(lines(&nodes), vec![Some("No root has answered for 6 min: omarchy's own connection is down.".to_string()), None, None, None]);
    // one computer alone is not that
    assert_eq!(lines(&[home, off])[0], None);
}

// ── P5: the line, its place, and who may read it ─────────────────────────────

#[test]
fn the_lines_of_a_slow_machine() {
    let one = |n: Node| lines(&[node("omarchy", "m0", None), n])[1].clone().unwrap();
    let lab = |r: Report| one(node("omarchy-lab", "m1", Some(r)));
    let waiting = |title: &str, cores: f64| Report { waits: true, was: Some(10.0), ..report(Some(title), cores) };
    assert_eq!(lab(waiting("bread oven heat model", 10.0)), "omarchy-lab's \"bread oven heat model\" is using 10 of 16 cores, so it now waits behind your work.");
    assert_eq!(lab(waiting("bread oven heat model", 2.0)), "omarchy-lab's \"bread oven heat model\" was using 10 of 16 cores, so it now waits behind your work.");
    let mac = |r: Report| one(Node { os: "macos".into(), ..node("hub", "m2", Some(Report { of: 28, ..r })) });
    assert_eq!(mac(report(Some("arm"), 20.0)), "hub's \"arm\" is using 20 of 28 cores. It can't be made to wait there yet.");
    let long = lab(waiting("a very long title that goes on and on past forty characters", 10.0));
    assert_eq!(long, "omarchy-lab's \"a very long title that goes on and on p…\" is using 10 of 16 cores, so it now waits behind your work.");
    assert_eq!(long.split('"').nth(1).unwrap().chars().count(), 40);
    let secret = Node { incognito: true, ..node("omarchy-lab", "m1", Some(waiting("secret", 10.0))) };
    assert_eq!(one(secret), "Another root's job is using 10 of 16 cores, so it now waits behind your work.");
}

/// A busy machine with nothing done about it and nothing to name is not a thing to look at.
#[test]
fn no_pill_without_a_job_that_was_made_to_wait() {
    let lab = |r: Report| lines(&[node("omarchy", "m1", Some(r))]);
    assert_eq!(lab(report(Some("arm"), 10.0)), vec![None], "big, but nothing was made to wait");
    assert_eq!(lab(report(None, 14.0)), vec![None], "a bare program");
    assert_eq!(lab(report(Some("arm"), 2.0)), vec![None], "many small jobs");
    let mac = |r: Report| lines(&[Node { os: "macos".into(), ..node("hub", "m2", Some(Report { of: 28, ..r })) }]);
    assert_eq!(mac(report(Some("arm"), 13.0)), vec![None], "under half the cores");
    assert_eq!(mac(report(None, 20.0)), vec![None], "no session to name");
}

#[test]
fn a_job_that_has_the_machine_to_itself_is_left_alone() {
    let job = |whose: Whose, cores: f64| Group { whose, cores, program: "cargo".into() };
    let build = || job(Whose::Mine("ses_build".into()), 14.0);
    let none = BTreeMap::new();
    assert_eq!(to_hold(&[build(), job(Whose::Program("cargo".into()), 0.4)], &none, 8.0, 2.0), None, "nobody waits behind it");
    let busy = [build(), job(Whose::Mine("ses_other".into()), 1.5), job(Whose::Program("cargo".into()), 0.8)];
    assert_eq!(to_hold(&busy, &none, 8.0, 2.0), Some(("ses_build".to_string(), 14.0)));
    assert_eq!(to_hold(&busy, &none, 15.0, 2.0), None, "not a big one");
    let told = BTreeMap::from([("ses_build".to_string(), Moved { was: 14.0, episode: 1, units: vec![] })]);
    assert_eq!(to_hold(&busy, &told, 8.0, 2.0), None, "told once");
}

#[test]
fn one_slow_pill_per_computer_on_home_if_it_runs_there() {
    let waits = |title: &str, cores: f64| Some(Report { waits: true, ..report(Some(title), cores) });
    let nodes = [node("omarchy", "m1", waits("mine", 1.0)), node("omarchy-lab", "m1", waits("arm", 10.0)), node("hub", "m2", waits("a", 3.0)), node("sif", "m2", waits("b", 9.0))];
    let got = lines(&nodes);
    assert_eq!(got[0].as_deref(), Some("omarchy-lab's \"arm\" is using 10 of 16 cores, so it now waits behind your work."), "the biggest of the computer, on home's tile");
    assert_eq!((&got[1], &got[3]), (&None, &None));
    assert!(got[2].as_deref().unwrap().starts_with("sif's \"b\""), "else on the computer's first tile: {got:?}");
    // without a shared id the lab's job would show on the lab
    let mut apart = nodes.clone();
    apart[1].machine = None;
    assert!(lines(&apart)[1].is_some());
    // no root over: no pill; stale wins on a tile
    let calm = [node("omarchy", "m1", Some(Report { over: false, waits: true, ..report(Some("mine"), 12.0) }))];
    assert_eq!(lines(&calm), vec![None]);
    let mut gone = nodes.to_vec();
    gone[2].stale = true;
    gone[2].age_ms = 5 * MIN;
    assert_eq!(compose(&gone, 10 * HOUR)[2].as_ref().unwrap().kind, "stale");
}

/// Home's `GET /root` makes the line from what the lab reports, and nobody but the owner reads it.
#[tokio::test]
async fn session_titles_reach_only_the_owner() {
    let st = state("privacy", peers_of("home", "lab=http://127.0.0.1:1", None));
    let mine = Report { since: 5, ..report(Some("home secret"), 1.0) };
    *st.config.peers.load.mine.lock().unwrap() = Some(mine);
    let lab = json!({ "name": "lab", "hardware": { "os": "linux", "cpus": 16, "machine": machine_id() }, "load": { "top": Report { waits: true, ..report(Some("lab secret"), 10.0) }.json() } });
    st.config.peers.seen.lock().unwrap().insert("lab".into(), (now_ms(), lab));
    let answer = |who: crate::perms::Who| {
        let st = st.clone();
        async move { crate::perms::scoped(who, async { crate::perms::root_answer(&st, crate::peers::describe(&st)) }).await }
    };
    let owner = answer(crate::perms::Who::Owner).await;
    assert_eq!(owner["why"]["line"], "lab's \"lab secret\" is using 10 of 16 cores, so it now waits behind your work.", "{}", owner["why"]);
    assert_eq!(owner["load"]["top"]["title"], "home secret");
    assert_eq!(owner["roots"][0]["why"], Value::Null);
    for who in [crate::perms::Who::Root(Some("lab".into())), crate::perms::Who::Local] {
        let other = answer(who.clone()).await;
        assert!(other["hardware"]["machine"].is_string() && other["load"]["running"].is_u64(), "{who:?}: the rest is answered: {other}");
        assert!(!other.to_string().contains("secret") && other.get("why").is_none() && other["load"].get("top").is_none(), "{who:?}: {other}");
        assert!(other["roots"].as_array().unwrap().iter().all(|r| r.get("why").is_none()), "{who:?}");
    }
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
