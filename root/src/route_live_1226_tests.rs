//! Evaluation 12-26, R1226-21: a Broken item was closed for good the moment a session started on it
//! ("dispatched"), so a fix that was made and never released left MAIN's view: `fix/word-guards-r1225`
//! (R1225-4..14) sat unreleased while the ledger said done. A handed-off Broken item stays open until a
//! deployed release carries its fix (`<data>/routes-live.json`, written by `hub-units.sh deploy`).
//! Written against APIs the base has too, so each test runs on the base and fails there.

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger::{self, Item};

const FIX_A: &str = "the route ledger closes a Broken item when its session starts; keep it open until the fix is live (ledger.rs:1138)";
const FIX_B: &str = "every deploy restarts the 62 min wait of all release checks; use a fixed clock time (hub-units.sh:774)";
const PITCH: &str = "a weekly digest of what went live, sent on Sundays";

fn item(m: &Scripted, main: &str, id: &str) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap()
}

/// How an item ended, `None` while it has not.
fn how(m: &Scripted, main: &str, id: &str) -> Option<String> {
    item(m, main, id).closed_by.map(|c| c.how)
}

/// MAIN with a filed route of two Broken items and a New one, and their ids.
fn filed(m: &Scripted) -> (String, String, String, String) {
    let main = m.session("[MAIN]", "coordinator", None);
    let body = format!("ROUTE — what MAIN should pass on:\n1. Broken — {FIX_A} — one fix session\n2. Broken — {FIX_B} — one fix session\n3. New — {PITCH} — a review pitch\n\nThe rest.");
    let ev = json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Coordinator evaluation 2026-12-26", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false });
    ledger::on_report(&m.st, &main, &ev);
    let ids: Vec<String> = ledger::items(&m.st, &main).into_iter().map(|i| i.id).collect();
    assert_eq!(ids.len(), 3);
    (main, ids[0].clone(), ids[1].clone(), ids[2].clone())
}

fn hand(m: &Scripted, main: &str, id: &str, session: &str) {
    ledger::after_tool(&m.st, main, "session_start", &json!({ "title": "Fix", "agent": "fix", "brief": format!("Goal: fix {id}") }), &format!("STARTED \"Fix\" (id={session})"));
}

/// What `hub-units.sh deploy` leaves after a release passed its health check.
fn deployed(m: &Scripted, release: &str, routes: &[&str]) {
    std::fs::write(m.st.data_dir.join("routes-live.json"), json!({ "release": release, "at": now_ms(), "routes": routes }).to_string()).unwrap();
}

fn line_with<'a>(view: &'a str, head: &str) -> &'a str {
    view.lines().find(|l| l.starts_with(head)).unwrap_or("")
}

#[tokio::test]
async fn a_broken_item_stays_open_until_its_fix_is_live() {
    let m = scripted().await;
    let (main, a, b, _) = filed(&m);
    hand(&m, &main, &a, "ses_fixer");
    // the session started: the item is not over, and every MAIN turn says so
    assert_eq!(how(&m, &main, &a), None, "a started session is no live fix");
    let view = tree::snapshot(&m.st, &main);
    let work = line_with(&view, "ROUTE in work");
    assert!(work.contains(&a) && work.contains("ses_fixer") && !work.contains(&b), "{view}");
    // it is not asked for again: the line of what still needs a session names only the other one
    let open = line_with(&view, "ROUTE open:");
    assert!(open.contains(&b) && !open.contains(&a), "{view}");
    // a release that carries other fixes does not close it (an id is not a prefix: R…-1 is not R…-10)
    deployed(&m, "20261226-0900-aaaaaaaa", &[&format!("{a}0"), "R1225-4"]);
    assert!(line_with(&tree::snapshot(&m.st, &main), "ROUTE in work").contains(&a));
    assert_eq!(how(&m, &main, &a), None);
    // the release that carries it does — and only what was handed off
    deployed(&m, "20261226-1000-bbbbbbbb", &["R1225-4", &a]);
    let view = tree::snapshot(&m.st, &main);
    assert!(!view.contains("ROUTE in work"), "{view}");
    let i = item(&m, &main, &a);
    let c = i.closed_by.clone().unwrap();
    assert_eq!((i.state.as_str(), c.how.as_str()), ("closed", "live"), "{i:?}");
    assert!(c.reason.as_deref().unwrap_or_default().contains("20261226-1000-bbbbbbbb"), "{c:?}");
    assert_eq!(item(&m, &main, &b).state, "open");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// The roll-up's owner list: an item in work is owed, never "done".
#[tokio::test]
async fn a_roll_up_does_not_call_an_unreleased_fix_done() {
    let m = scripted().await;
    let (main, a, _, _) = filed(&m);
    hand(&m, &main, &a, "ses_fixer");
    let (_, owed, done) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(!done.iter().any(|l| l.starts_with(&a)), "{done:?}");
    assert!(owed.iter().any(|l| l.starts_with(&a) && l.contains("not live yet")), "{owed:?}");
    deployed(&m, "20261226-1000-bbbbbbbb", &[&a]);
    tree::snapshot(&m.st, &main);
    let (_, owed, done) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(!owed.iter().any(|l| l.starts_with(&a)) && done.iter().any(|l| l.starts_with(&a)), "{owed:?} {done:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A fix that no release carries (another machine's config) is closed by hand, but only on a reason that says it
/// is live or that there was nothing to fix: "dispatched" / "pushed" / "not live yet" is the old bug by hand.
#[tokio::test]
async fn a_skip_of_an_item_in_work_must_say_it_is_live() {
    let m = scripted().await;
    let (main, a, b, _) = filed(&m);
    hand(&m, &main, &a, "ses_fixer");
    hand(&m, &main, &b, "ses_fixer");
    for no in ["handed to ses_fixer", "done, branch pushed at 1a2b3c4d", "green, not live yet", "will be live after the next release", "waits until it is live"] {
        let r = ledger::skip(&m.st, &main, &a, no, false);
        assert!(r.as_ref().is_err_and(|e| e.contains("live")), "{no}: {r:?}");
        assert_eq!(how(&m, &main, &a), None, "{no}");
    }
    let r = ledger::skip(&m.st, &main, &a, "live on hub since 08:10, brain.env restored", false);
    assert!(r.is_ok(), "{r:?}");
    assert_eq!(how(&m, &main, &a).as_deref(), Some("live"));
    // changed on purpose by R0102-28: that there is nothing to fix is what its own session reported
    let fixer = m.session("Fix", "fix", Some(&main));
    hand(&m, &main, &b, &fixer);
    assert!(ledger::skip(&m.st, &main, &b, "nothing to fix: the timer was right", false).is_err());
    with_session(&m.st, &fixer, |s| s.messages.push(make_message(&fixer, "assistant", vec![text_part("Nothing to fix: the timer was right.")])));
    assert!(ledger::skip(&m.st, &main, &b, "nothing to fix: the timer was right", false).is_ok());
    assert!(!tree::snapshot(&m.st, &main).contains("ROUTE in work"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// Unchanged: a New item is done when its pitch is handed to a review; a second session on an item in work is noted.
/// Changed on purpose by R1227-31: an item handed off before this rule (it has its "dispatched" end in the file) was
/// left closed; it waits for its release like any other.
#[tokio::test]
async fn every_broken_hand_off_waits_for_a_release() {
    let m = scripted().await;
    let (main, a, b, pitch) = filed(&m);
    ledger::after_tool(&m.st, &main, "session_start", &json!({ "title": "Pitch", "agent": "review", "brief": format!("{pitch}: write the pitch") }), "STARTED \"Pitch\" (id=ses_r)");
    assert_eq!(how(&m, &main, &pitch).as_deref(), Some("dispatched"));
    let p = m.st.data_dir.join("route-ledger.json");
    let mut book: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
    for i in book[&main]["items"].as_array_mut().unwrap().iter_mut().filter(|i| i["id"] == json!(b)) {
        i["state"] = json!("dispatched");
        i["sessions"] = json!(["ses_old"]);
        i["closed_by"] = json!({ "how": "dispatched", "session": "ses_old", "at": now_ms() });
    }
    std::fs::write(&p, book.to_string()).unwrap();
    hand(&m, &main, &a, "ses_one");
    hand(&m, &main, &a, "ses_two");
    let view = tree::snapshot(&m.st, &main);
    let work = line_with(&view, "ROUTE in work");
    assert!(work.contains("ses_one") && work.contains("ses_two") && work.contains(&b) && !work.contains(&pitch), "{view}");
    let _ = std::fs::remove_dir_all(&m.dir);
}
