//! R1229-29, from the 12-28 record: a test run ended, its own wake was refused, and nobody knew for eight hours.

use super::*;
use crate::tree::tests::{sess, tree_state};

/// the usual time between two looks
const T: u64 = 30_000;

const UNIT: &str = "bread-gates.service";

fn door(tag: &str) -> AppState {
    let st = tree_state(tag);
    let (k, s) = sess("lead", "Bread lead", None, json!({ "status": "done", "headline": "the tests run, they wake me" }));
    st.sessions.lock().unwrap().insert(k, s);
    st
}

fn runs() -> Vec<(String, String, Option<String>)> {
    vec![("lead".into(), UNIT.into(), Some("/tmp/bread/gates.log".into())), ("of-another-brain".into(), UNIT.into(), None)]
}

fn turn(st: &AppState, began: u64, done: u64, text: &str, error: Value) {
    let mut r = crate::make_message("lead", "assistant", vec![crate::text_part(text)]);
    r["info"]["time"] = json!({ "created": began, "completed": done });
    if !error.is_null() {
        r["info"]["error"] = error;
    }
    crate::with_session(st, "lead", |s| s.messages.push(r));
}

fn note(st: &AppState, book: &Book) -> String {
    save(&st.data_dir, book);
    unread_note(st, "lead")
}

/// The job ends without a word: the session's line says so, and it is woken once. BASE: nothing notices.
#[test]
fn r1229_29_a_job_that_ends_unread_says_so_and_wakes_its_session() {
    let st = door("jobs-unread");
    let t0 = now_ms();
    let mut book = Book::new();
    let crash = |_: &str, _: u64| Some("exit 101".to_string());
    assert!(look(&st, &mut book, &runs(), t0, crash).is_empty());
    assert_eq!(book.len(), 1, "a session of another brain is none of ours: {book:?}");
    assert_eq!(note(&st, &book), "", "it runs");
    // it is gone
    let gone = t0 + T;
    assert!(look(&st, &mut book, &[], gone, crash).is_empty(), "its own wake may be on the way");
    assert!(note(&st, &book).contains("bread-gates.service FAILED") && note(&st, &book).contains("result UNREAD"), "{}", note(&st, &book));
    let woke = look(&st, &mut book, &[], gone + (GRACE_LOOKS * T), crash);
    assert_eq!(woke.len(), 1);
    assert!(woke[0].0 == "lead" && ["bread-gates.service FAILED (exit 101)", "/tmp/bread/gates.log", "unread"].iter().all(|w| woke[0].1.contains(w)), "{woke:?}");
    assert!(look(&st, &mut book, &[], gone + 2 * (GRACE_LOOKS * T), crash).is_empty(), "once");
    // a turn that fails has read nothing; one that ends well has
    turn(&st, gone + (GRACE_LOOKS * T), gone + (GRACE_LOOKS * T) + 1, "", json!({ "name": "UnknownError" }));
    look(&st, &mut book, &[], gone + 3 * (GRACE_LOOKS * T), crash);
    assert!(note(&st, &book).contains("UNREAD"));
    turn(&st, gone + 3 * (GRACE_LOOKS * T), gone + 3 * (GRACE_LOOKS * T) + 9, "Two tests are red, I fix them.", Value::Null);
    look(&st, &mut book, &[], gone + 4 * (GRACE_LOOKS * T), crash);
    assert_eq!((note(&st, &book).as_str(), book.len()), ("", 0));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// The job that wakes its session itself, a test in the foreground of a turn, and a closed session cost nothing.
#[test]
fn r1229_29_a_job_that_was_read_wakes_nobody() {
    let st = door("jobs-read");
    let well = |_: &str, _: u64| None;
    let t0 = now_ms();
    let mut book = Book::new();
    look(&st, &mut book, &runs(), t0, well);
    // the self-wake is the job's last step: its turn begins just before the unit is gone
    turn(&st, t0 + 1000, t0 + 90_000, "All green, pushed.", Value::Null);
    assert!(look(&st, &mut book, &[], t0 + T, well).is_empty() && book.is_empty(), "{book:?}");
    // only seen while the session's own turn runs: that turn's test
    st.running.lock().unwrap().insert("lead".into(), Default::default());
    look(&st, &mut book, &runs(), t0 + 200_000, well);
    assert!(book.is_empty());
    st.running.lock().unwrap().clear();
    // closed since
    look(&st, &mut book, &runs(), t0 + 300_000, well);
    assert_eq!(book.len(), 1);
    crate::with_session(&st, "lead", |s| s.info["archived"] = json!(true));
    assert!(look(&st, &mut book, &[], t0 + 900_000, well).is_empty() && book.is_empty());
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// The job's own wake was answered while it still ran its last steps (found by sim/restart-told-e2e.py): told. A wake long
/// before the end is news on the way, and one that may be another job's counts only when it names this one.
#[test]
fn r1229_29_a_wake_answered_in_the_jobs_last_steps_counts() {
    let well = |_: &str, _: u64| None;
    let t0 = now_ms();
    // (the wake's time, its words, does a second job of the session run?) → read?
    let cases = [
        (5 * T, "all done", false, true),
        (T / 2, "half way", false, false),
        (5 * T, "all done", true, false),
        (5 * T, "all done: /tmp/bread/gates.log", true, true),
    ];
    for (n, (at, words, second, read)) in cases.into_iter().enumerate() {
        let st = door(&format!("jobs-last-{n}"));
        let mut book = Book::new();
        let other = ("lead".to_string(), "other.service".to_string(), None);
        let mut now_running = runs();
        if second {
            now_running.push(other.clone());
        }
        look(&st, &mut book, &now_running, t0, well);
        let mut ask = crate::make_message("lead", "user", vec![crate::text_part(words)]);
        ask["info"]["time"]["created"] = json!(t0 + at);
        ask["info"]["meta"]["from"] = json!({ "session": "lead", "title": "self-wake timer" });
        let id = ask["info"]["id"].clone();
        crate::with_session(&st, "lead", |s| s.messages.push(ask));
        turn(&st, t0 + at + 10, t0 + at + 900, "Read, all green.", Value::Null);
        crate::with_session(&st, "lead", |s| s.messages.last_mut().unwrap()["info"]["parentID"] = id);
        // it still ran at the next look, and is gone at the one after
        look(&st, &mut book, &now_running, t0 + 6 * T, well);
        let left = if second { vec![other] } else { vec![] };
        look(&st, &mut book, &left, t0 + 7 * T, well);
        assert_eq!(!book.values().any(|j| j.unit == UNIT), read, "case {n}: {book:?}");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

#[test]
fn r1229_29_a_unit_of_its_own_is_a_job() {
    let mine = "/user.slice/user-1000.slice/user@1000.service/hub.slice/hub-brain.service";
    let of = |p: &str| unit_of(&format!("0::/user.slice/user-1000.slice/{p}\n"), mine);
    assert_eq!(of("user@1000.service/app.slice/bread-gates.service").as_deref(), Some(UNIT));
    assert_eq!(of("user@1000.service/app.slice/app-heavy.slice/ygg-heavy.scope").as_deref(), Some("ygg-heavy.scope"));
    // 01-01: a job whose name begins like a desktop app's
    assert_eq!(of("user@1000.service/app.slice/app-auto-gate.service").as_deref(), Some("app-auto-gate.service"));
    for no in ["user@1000.service/hub.slice/hub-brain.service", "session-2.scope", "user@1000.service/app.slice/app-foot-123.scope", "user@1000.service/app.slice/app-keyring@autostart.service"] {
        assert_eq!(of(no), None, "{no}");
    }
}

/// Who owns what of `procs`: (pid, its ids, whose job it says it is, its start, its unit).
fn whose(procs: &[(u32, &[&str], Option<&str>, u64, Option<&str>)], known: &mut BTreeMap<String, String>) -> Vec<(u32, String)> {
    let mut found: Vec<Marked> = procs
        .iter()
        .map(|(pid, sids, claim, started, unit)| Marked { pid: *pid, comm: "sh".into(), sids: sids.iter().map(|s| s.to_string()).collect(), claim: claim.map(String::from), started: *started, unit: unit.map(String::from) })
        .collect();
    owned(&mut found, known);
    found.into_iter().flat_map(|p| p.sids.into_iter().map(move |s| (p.pid, s))).collect()
}

/// 12-31 23:17, 01:21 and 01:50: a replay job ran copies of real sessions, and each copy that came and went told the real
/// session "your job ended". A session whose id only shows up inside another's job owns nothing. BASE: it is an owner.
#[test]
fn r1229_29_a_job_that_runs_other_sessions_has_one_owner() {
    let unit = Some(UNIT);
    let is = |l: &[(u32, &str)]| l.iter().map(|(p, s)| (*p, s.to_string())).collect::<Vec<_>>();
    let mut known = BTreeMap::new();
    // the job's own process (pid 900: pids wrap), a copy with the session id alone (41), a script under the copy that
    // marked itself as the copy's job (42), and one with both ids (43)
    let job: &[(u32, &[&str], Option<&str>, u64, Option<&str>)] =
        &[(41, &["copied"], None, 60, unit), (42, &["copied"], Some("copied"), 70, unit), (43, &["copied", "lead"], Some("lead"), 80, unit), (900, &["lead"], Some("lead"), 10, unit)];
    assert_eq!(whose(job, &mut known), is(&[(43, "lead"), (900, "lead")]));
    // the unit winds down: its own process is gone, the copy is not
    assert!(whose(&job[..1], &mut known).is_empty());
    // gone, and the name is used again by another session
    assert!(whose(&[], &mut known).is_empty() && known.is_empty());
    assert_eq!(whose(&[(50, &["copied"], Some("copied"), 90, unit)], &mut known), is(&[(50, "copied")]));
    // nobody's: no session owns it, also not the one whose id is in there; a marker says nothing of another unit, nor of
    // the sessions' own shells in the brain's unit
    known.clear();
    let none: &[(u32, &[&str], Option<&str>, u64, Option<&str>)] =
        &[(1, &["none"], Some("none"), 5, unit), (2, &["lead"], None, 6, unit), (3, &["lead"], None, 7, Some("other.service")), (4, &["lead"], None, 8, None), (5, &["copied"], Some("copied"), 9, None)];
    assert_eq!(whose(none, &mut known), is(&[(1, "none"), (3, "lead"), (4, "lead"), (5, "copied")]));
    // no marker in the unit: every id in it, as before
    known.clear();
    assert_eq!(whose(&[(1, &["lead"], None, 1, unit), (2, &["copied"], None, 2, unit)], &mut known), is(&[(1, "lead"), (2, "copied")]));
}

/// jobs.json as the brain before wrote it: owner and guests of one running unit. The first look after the deploy finds
/// the owner alone: the guests go without a word, and nobody is woken.
#[test]
fn r1229_29_a_guest_on_record_is_dropped_not_ended() {
    let st = door("jobs-guest-record");
    for id in ["guest", "guest-ended"] {
        let (k, s) = sess(id, id, None, json!({ "status": "done" }));
        st.sessions.lock().unwrap().insert(k, s);
    }
    let well = |_: &str, _: u64| None;
    let t0 = now_ms();
    let job = |sid: &str, since: u64, ended: Option<u64>| (format!("{sid} {UNIT}"), Job { session: sid.into(), unit: UNIT.into(), since, seen: t0, ended, ..Default::default() });
    let mut book: Book = [job("lead", t0 - 9 * T, None), job("guest", t0 - T, None), job("guest-ended", t0 - 3 * T, Some(t0))].into();
    for n in 1..9 {
        assert!(look(&st, &mut book, &runs(), t0 + n * T, well).is_empty(), "look {n}");
        assert_eq!(book.values().map(|j| (j.session.as_str(), j.since, j.ended)).collect::<Vec<_>>(), [("lead", t0 - 9 * T, None)]);
    }
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// `ygg-heavy.scope` is every heavy job's unit: when one session's ends and the next one's begins between two looks, the
/// first has ended all the same and wakes its session.
#[test]
fn r1229_29_a_unit_name_used_again_ends_the_job_before() {
    let st = door("jobs-name-again");
    let (k, s) = sess("next", "Next lead", None, json!({ "status": "done" }));
    st.sessions.lock().unwrap().insert(k, s);
    let well = |_: &str, _: u64| None;
    let t0 = now_ms();
    let holds = |sid: &str| vec![(sid.to_string(), "ygg-heavy.scope".to_string(), None)];
    let mut book = Book::new();
    look(&st, &mut book, &holds("lead"), t0, well);
    look(&st, &mut book, &holds("lead"), t0 + T, well);
    assert!(look(&st, &mut book, &holds("next"), t0 + 2 * T, well).is_empty());
    assert_eq!(book.values().map(|j| (j.session.as_str(), j.ended)).collect::<Vec<_>>(), [("lead", Some(t0 + 2 * T)), ("next", None)]);
    let woke = look(&st, &mut book, &holds("next"), t0 + (2 + GRACE_LOOKS) * T, well);
    assert_eq!(woke.iter().map(|(sid, _)| sid.as_str()).collect::<Vec<_>>(), ["lead"]);
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
