//! R1224-14 / R1224-15 / R1224-16 / R1224-17 (evaluation 12-24, friction-rollup-carryover): MAIN's
//! roll-ups kept "hub brain.env restored from .bak" (#8532 → #8590 → #8642) after the fixer wrote "I
//! didn't put the backup back", and the stale owner list of a frozen roll-up was the only owner list
//! MAIN had.
//! - R1224-14: #8590 was written by the outgoing binary during the 09:02 deploy's drain.
//! - R1224-15: each roll-up reads the one before it, so a false line never dies; the correction MAIN
//!   stored (librarian #513) never reached the summarizer.
//! - R1224-16: one re-roll of MAIN from its stored messages takes the false line out of #8642.
//! - R1224-17: MAIN sees the ledger's owner list live, every turn.

use super::*;
use crate::switch::tests::{brain, mock_upstream};

fn at(n: usize) -> u64 {
    1_700_000_000_000u64 + n as u64 * 60_000
}

/// A MAIN with 36 digested exchanges and a finished last turn: over the dropped-lines threshold, so
/// `rollup_after_reply` rolls up.
fn main_with_digests(st: &AppState) -> String {
    let id = crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    with_session(st, &id, |s| {
        for n in 0..36 {
            let mut m = make_message(&id, "user", vec![text_part(&format!("question {n}"))]);
            m["info"]["time"]["created"] = json!(at(n));
            m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
            s.messages.push(m);
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    id
}

fn compactions(st: &AppState, id: &str) -> usize {
    st.sessions.lock().unwrap()[id].messages.iter().filter(|m| is_compaction(m)).count()
}

/// R1224-14. While the brain drains for a deploy, the reply's roll-up is not run (no summary call, no
/// compaction stored); once the drain is over, the same session rolls up. A broken brain calls the
/// summarizer during the drain and stores a compaction.
#[tokio::test]
async fn no_roll_up_while_the_brain_drains() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-drain", "omarchy", &url);
    let id = main_with_digests(&st);
    let (tx, _rx) = mpsc::channel::<Event>(64);
    st.draining.store(now_ms() + 60_000, std::sync::atomic::Ordering::Relaxed);
    rollup_after_reply(&st, &id, &tx).await;
    assert!(mock.seen.lock().unwrap().is_empty(), "no summary call while draining: {:?}", mock.seen.lock().unwrap());
    assert_eq!(compactions(&st, &id), 0, "no roll-up stored while draining");
    // the drain is over (a cancelled one, or the next process): the roll-up runs
    st.draining.store(0, std::sync::atomic::Ordering::Relaxed);
    rollup_after_reply(&st, &id, &tx).await;
    assert_eq!(mock.seen.lock().unwrap().len(), 1);
    assert_eq!(compactions(&st, &id), 1);
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
