//! R1226-28..30 (12-26 01:00, #9233): ten release checks reached MAIN in one wake, two of them "worse".
//! The eighth release's verdict read "told before" because of its batch-mates, two releases' lines had
//! one key, and nothing said which lines matter: MAIN wrote "Overnight releases all held".

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;
use crate::AppState;

const PASSED: &str = "no worse in its first hour (live since 12-25 21:22; 5xx per hour: 0 → 0) — report only";
const SLOWER: &str = "first byte p95 (api.roots 387 ms → 1.91 s) (live since 12-25 20:38; 5xx per hour: 0 → 0) — report only";

fn check(id: &str, at: u64, line: &str, delivered: bool) -> Value {
    json!({ "id": id, "at": at, "from": "external", "title": crate::tree::one_line(line, 60), "body": line, "status": "done", "headline": crate::tree::one_line(line, 140), "needs": "", "relevance": "worth_knowing", "delivered": delivered })
}

fn passed(id: &str, at: u64, release: &str) -> Value {
    check(id, at, &format!("[trunk] ✓ release {release}: {PASSED}"), true)
}

fn worse(id: &str, at: u64, release: &str) -> Value {
    check(id, at, &format!("[trunk] ! worse after release {release}: {SLOWER}"), true)
}

/// A door whose inbox is `inbox`; the wake carries the ones named in `ids`, marked as `wake` does.
fn marked(st: &AppState, inbox: Vec<Value>, ids: &[&str]) -> Vec<Value> {
    let mut evs: Vec<Value> = inbox.iter().filter(|e| ids.iter().any(|i| e["id"] == *i)).cloned().collect();
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        main.inbox = inbox;
        m.insert(k, main);
    }
    mark_repeat_asks(st, "main", &mut evs);
    evs
}

/// #9233 as it was: nobody in it was told before, the two worse releases come first, and the ask names both.
#[test]
fn the_wake_of_12_26_names_both_worse_releases_first() {
    let st = tree_state("r1226-9233");
    let inbox = vec![
        passed("c1", 1_000, "20261225-2147-e67092ad"),
        passed("c2", 1_001, "20261225-2309-2ff0a5ba"),
        passed("c3", 1_002, "20261225-1705-3c06effd"),
        passed("c4", 1_003, "20261225-2117-664cbb22"),
        worse("c5", 1_004, "20261225-2009-f142c4ed"),
        worse("c6", 1_005, "20261225-1931-0680046d"),
        passed("c7", 1_006, "20261225-1837-68e3ad08"),
        passed("c8", 1_007, "20261225-1815-9475684e"),
    ];
    let evs = marked(&st, inbox, &["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"]);
    let t = door_wake_text(&evs);
    assert!(!t.contains("told before"), "{t}");
    let lines: Vec<&str> = t.lines().filter(|l| l.starts_with("- \"")).collect();
    assert_eq!(lines.len(), 8, "{t}");
    assert!(lines[0].contains("20261225-2009-f142c4ed") && lines[1].contains("20261225-1931-0680046d"), "worse first: {t}");
    assert!(lines[2].contains("20261225-2147-e67092ad"), "the rest as they came: {t}");
    let ask = t.lines().last().unwrap();
    assert!(ask.contains(OUTCOME_ASK) && ask.contains("20261225-2009-f142c4ed, 20261225-1931-0680046d"), "{ask}");
    // the station digest's hint (its first three) says them too
    let hint = digest_hint_of(&evs);
    assert!(hint.contains("20261225-2009") && hint.contains("20261225-1931"), "{hint}");
    // releases that all passed: no such ask, nothing forced
    let fine = door_wake_text(&evs[..4]);
    assert!(!fine.contains("came out worse") && !fine.contains(OUTCOME_ASK), "{fine}");
}

/// R1226-29 (#8840, 12-24): the "worse" of another release, told in an earlier wake, does not hide this
/// one's; the same release's line posted again is told before and asks for nothing.
#[test]
fn a_worse_release_is_told_before_only_by_itself() {
    let st = tree_state("r1226-key");
    let inbox = vec![worse("w1", 1_000, "20261224-1443-60b23f77"), worse("w2", 2_000, "20261224-1453-c1ea154a")];
    let evs = marked(&st, inbox, &["w2"]);
    assert!(evs[0]["told_before"].is_null(), "{}", evs[0]);
    assert!(door_wake_text(&evs).contains("20261224-1453-c1ea154a."), "{}", door_wake_text(&evs));
    let inbox = vec![worse("w1", 1_000, "20261224-1453-c1ea154a"), worse("w2", 2_000, "20261224-1453-c1ea154a")];
    let evs = marked(&st, inbox, &["w2"]);
    assert_eq!(evs[0]["told_before"], json!(true), "{}", evs[0]);
    let t = door_wake_text(&evs);
    assert!(!t.contains("came out worse") && !t.contains(OUTCOME_ASK), "{t}");
    // the key keeps a release's id and still drops every other number
    assert_eq!(automation_key_of("[trunk] ! worse after release 20261225-2009-f142c4ed: first byte"), "trunk|worse after release 20261225-2009-f142c4ed");
    assert_eq!(automation_key_of("[trunk alert] the trunk is not answering since 06:09 (connect)"), "trunk alert|the trunk is not answering since");
    assert_eq!(automation_key_of("[eval] daily eval finished: 12 passed"), "eval|daily eval finished");
}

/// R1226-28 for a session: two reports of one wake do not make each other old; one told in an earlier
/// wake still does (RT), unless the state changed in between — also inside this wake.
#[test]
fn reports_of_one_wake_are_not_told_before_by_each_other() {
    let st = tree_state("r1226-batch");
    let ev = |id: &str, at: u64, status: &str| json!({ "id": id, "at": at, "from": "ses_hub", "title": "Hub", "status": status, "headline": "h", "needs": "", "relevance": "worth_knowing", "delivered": true });
    let told = |evs: &[Value]| evs.iter().map(|e| e["told_before"] == true).collect::<Vec<_>>();
    let evs = marked(&st, vec![ev("a", 100, "done"), ev("b", 200, "done")], &["a", "b"]);
    assert_eq!(told(&evs), [false, false]);
    let evs = marked(&st, vec![ev("old", 50, "done"), ev("a", 100, "done"), ev("b", 200, "done")], &["a", "b"]);
    assert_eq!(told(&evs), [true, true], "an earlier wake told it");
    let evs = marked(&st, vec![ev("old", 50, "done"), ev("a", 100, "failed"), ev("b", 200, "done")], &["a", "b"]);
    assert_eq!(told(&evs), [false, false], "failed in between: done again is news");
}

/// The trunk alerts of one wake are said by the brain, a line each (`post_alert_lines`): one outage that
/// two watcher runs reported is still one line.
#[test]
fn one_outage_in_one_wake_is_still_one_alert() {
    let st = tree_state("r1226-alert");
    let down = |id: &str, at: u64, t: &str| check(id, at, &format!("[trunk alert] the trunk is not answering since {t} (timeout, 6 test requests failed)"), true);
    let evs = marked(&st, vec![down("n1", 1_000, "03:50"), down("n2", 2_000, "03:55")], &["n1", "n2"]);
    assert!(new_trunk_alert(&evs[0]) && !new_trunk_alert(&evs[1]), "{evs:?}");
}
