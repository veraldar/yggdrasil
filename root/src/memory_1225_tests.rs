//! 12-25 evaluation (R1225-21, -23, -24, -25): MAIN's memory, its owner window and its run slot.
//! (21) a "MAIN itself — remember: …" item closed on its id alone (`ledger::remembered`): any fact that named
//!      the id closed it, whatever the fact said. 12-24 07:51 #514 put "R1224-21 … was asked once" on the subject
//!      R1224-31 had to record as "R1223-21 … never asked". The fact must carry the item's words — and the
//!      route ids the item names — before the item closes; when it does not, the tool's answer says so.
//! (23) `collapse_stale_owner` cut a lead's queued correction to 160 characters; (24) a roll-up held the run slot
//!      while the owner's question waited; (25) a session's send ran before the owner's later question.

use serde_json::{Value, json};

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger;

const ROUTE_1224: &str = "ROUTE — what MAIN should pass on (one line each, most urgent first):\n\
1. [R1224-31] MAIN itself — remember: R1223-21 was marked asked 12-23 07:46 by a loose word match, never asked; never answer it yourself — librarian_remember\n\
2. [R1224-32] MAIN itself — remember: early speech waits for the owner's own words (put 12-24 01:40, 07:00); the 01:33 \"owner's build go\" was MAIN's — librarian_remember\n\n\
The rest of the report.";

fn report(body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Coordinator evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false })
}

fn filed(m: &Scripted, main: &str) -> Vec<ledger::Item> {
    let ev = report(ROUTE_1224);
    with_session(&m.st, main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, main, &ev);
    ledger::items(&m.st, main)
}

fn state(m: &Scripted, main: &str, id: &str) -> String {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap().state
}

#[tokio::test]
async fn a_remember_item_closes_only_on_a_fact_that_carries_its_words() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let items = filed(&m, &main);
    let (asked, speech) = (items[0].id.clone(), items[1].id.clone());
    assert_eq!(items[0].kind, "MAIN itself");
    // #514's reading under R1224-31's id: another route id, "asked once" — not the item's fact
    let wrong = json!({ "topic": "coordinator rules 2026-12-24", "fact": format!("{asked}: R1224-21 (a deploy of new work the owner already said yes to) was put to him 12-23 07:46; do not answer it for him.") });
    let note = ledger::remembered(&m.st, &main, &wrong);
    assert_eq!(state(&m, &main, &asked), "open", "a fact that names the id but not the item's words closes nothing");
    let note = note.expect("the answer says why the item is still open");
    assert!(note.contains(&asked) && note.contains("R1223-21"), "{note}");
    // the id alone, no words
    assert!(ledger::remembered(&m.st, &main, &json!({ "topic": "x", "fact": format!("{asked}: done") })).is_some());
    assert_eq!(state(&m, &main, &asked), "open");
    // #512: the item's words and the route id it names — closed
    let right = json!({ "topic": "coordinator rules 2026-12-24", "fact": format!("{asked}: R1223-21 (deploy needs a second owner yes) was marked \"asked\" 12-23 07:46 on a loose word match and never actually asked; never answer it for the owner — ask him plainly.") });
    assert!(ledger::remembered(&m.st, &main, &right).is_none());
    assert_eq!(state(&m, &main, &asked), "closed");
    // the live #512 wording for R1224-32 (paraphrased times, "early-start") still closes its item
    let f512 = json!({ "topic": "coordinator rules 2026-12-24", "fact": format!("{speech}: early-start speech waits for the owner's own words (asked 12-24 01:40 and 07:00, no answer yet); the 01:33 \"owner's build go\" was MAIN's own words, not his.") });
    assert!(ledger::remembered(&m.st, &main, &f512).is_none());
    assert_eq!(state(&m, &main, &speech), "closed");
    let _ = std::fs::remove_dir_all(&m.dir);
}
