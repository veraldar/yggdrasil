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
