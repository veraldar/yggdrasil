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
    for no in ["user@1000.service/hub.slice/hub-brain.service", "session-2.scope", "user@1000.service/app.slice/app-foot-123.scope"] {
        assert_eq!(of(no), None, "{no}");
    }
}

/// 12-31 23:17, 01:21 and 01:50: a replay job ran copies of real sessions, and each copy that came and went told the real
/// session "your job ended". A session whose id only shows up inside another's job owns nothing. BASE: it is an owner.
#[test]
fn a_job_that_runs_other_sessions_has_one_owner() {
    let p = |sid: &str, unit: &str, pid: u32| (sid.to_string(), unit.to_string(), pid);
    let env = |said: &'static [(u32, u64, &'static str)]| move |pid: u32| said.iter().find(|(p, ..)| *p == pid).map(|(_, started, sid)| (*started, sid.to_string()));
    let mut known = BTreeMap::new();
    let whose = |found: Vec<(String, String, u32)>, said, known: &mut BTreeMap<String, String>| {
        let mut o: Vec<(String, String)> = owned(found, env(said), known).into_iter().map(|(s, u, _)| (s, u)).collect();
        o.sort();
        o.dedup();
        o
    };
    let one = |sid: &str| vec![(sid.to_string(), UNIT.to_string())];
    // the job's own process (pid 900: pids wrap), a copy's harness with the session id alone (41), and a script under the
    // copy that marked itself as the copy's job (42)
    let job = || vec![p("copied", UNIT, 41), p("copied", UNIT, 42), p("lead", UNIT, 900)];
    assert_eq!(whose(job(), &[(900, 10, "lead"), (42, 70, "copied")], &mut known), one("lead"));
    // the unit winds down: its own process is gone, the copy is not
    assert!(whose(vec![p("copied", UNIT, 41)], &[], &mut known).is_empty());
    // gone, and the name is used again by another session
    assert!(whose(vec![], &[], &mut known).is_empty() && known.is_empty());
    assert_eq!(whose(vec![p("copied", UNIT, 50)], &[(50, 90, "copied")], &mut known), one("copied"));
    // nobody's ("none"), and a marker in one unit says nothing of another
    known.clear();
    let two = vec![p("none", UNIT, 1), p("lead", UNIT, 2), p("lead", "other.service", 3)];
    assert_eq!(whose(two, &[(1, 5, "none")], &mut known), [one("none"), vec![("lead".to_string(), "other.service".to_string())]].concat().into_iter().rev().collect::<Vec<_>>());
    // no marker: every id in it, as before
    known.clear();
    assert_eq!(whose(vec![p("lead", UNIT, 1), p("copied", UNIT, 2)], &[], &mut known).len(), 2);
}

/// The marker as a real process carries it, with its start time.
#[test]
fn a_process_says_whose_job_it_is() {
    let start = |key: &str, sid: &str| std::process::Command::new("sleep").arg("30").env_remove(crate::holds::JOB_ENV).env(key, sid).spawn().expect("sleep");
    let (mut job, mut copy, mut empty) = (start(crate::holds::JOB_ENV, "lead"), start(crate::holds::SESSION_ENV, "copied"), start(crate::holds::JOB_ENV, ""));
    let said = [&job, &copy, &empty].map(|c| claim(c.id()));
    for c in [&mut job, &mut copy, &mut empty] {
        let _ = c.kill();
        let _ = c.wait();
    }
    assert!(said[0].as_ref().is_some_and(|(started, sid)| *started > 0 && sid == "lead"), "{said:?}");
    assert_eq!((&said[1], &said[2]), (&None, &None));
}
