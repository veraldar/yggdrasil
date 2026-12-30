//! 12-30, the sessions page: MAIN marks a session as suggested to close, the owner's swipe closes or keeps it, and
//! each of the two can be taken back. A broken brain closes on a suggestion, or loses the mark on an undo.

use super::tests::{sess, tree_state};
use super::*;

fn state(tag: &str) -> AppState {
    let st = tree_state(tag);
    let mut m = st.sessions.lock().unwrap();
    for (id, title, parent, agent, card) in [
        ("main", "[MAIN]", None, "coordinator", json!({})),
        ("lead", "Old lead", Some("main"), "lead", json!({ "status": "done", "headline": "all shipped" })),
        ("kid", "Its part", Some("lead"), "build", json!({ "status": "done" })),
        ("far", "Runs elsewhere", Some("lead"), "build", json!({ "status": "done" })),
    ] {
        let (k, mut s) = sess(id, title, parent, card);
        s.info["agent"] = json!(agent);
        m.insert(k, s);
    }
    m.get_mut("far").unwrap().info["remote"] = json!({ "root": "hub", "id": "ses_there", "made": true });
    drop(m);
    st
}

fn info(st: &AppState, id: &str) -> Value {
    st.sessions.lock().unwrap()[id].info.clone()
}

#[tokio::test]
async fn a_suggestion_closes_nothing_and_names_who_and_why() {
    let st = state("suggest-mark");
    let o = run(&st, "main", "session_close", &json!({ "id": "lead", "suggest": true, "reason": "done 8 days ago" })).await;
    assert!(o.ok && o.output.starts_with("NOT closed"), "{}", o.output);
    let i = info(&st, "lead");
    assert!(i["archived"] != true, "{i}");
    assert_eq!((i["close_suggested"]["by"].as_str(), i["close_suggested"]["why"].as_str()), (Some("MAIN"), Some("done 8 days ago")));
    // a session on another root is marked here, never closed there
    let o = run(&st, "main", "session_close", &json!({ "id": "far", "suggest": true, "reason": "idle" })).await;
    assert!(o.ok && info(&st, "far")["close_suggested"]["why"] == "idle", "{}", o.output);
    // without suggest the lead is still protected
    let o = run(&st, "main", "session_close", &json!({ "id": "lead", "reason": "tidy" })).await;
    assert!(!o.ok && info(&st, "lead")["archived"] != true, "{}", o.output);
}

#[test]
fn keep_holds_the_mark_back_and_its_undo_brings_it_back() {
    let st = state("suggest-keep");
    suggest_close(&st, "lead", "MAIN", "done").unwrap();
    assert!(keep_open(&st, "lead", false));
    assert!(info(&st, "lead")["close_suggested"].is_null());
    assert!(suggest_close(&st, "lead", "MAIN", "again").unwrap_err().contains("kept it"));
    assert!(keep_open(&st, "lead", true));
    assert_eq!(info(&st, "lead")["close_suggested"]["why"], "done");
    // 14 days later it may be suggested again
    keep_open(&st, "lead", false);
    st.sessions.lock().unwrap().get_mut("lead").unwrap().info["close_kept"]["at"] = json!(now_ms() - KEEP_MS - 1);
    suggest_close(&st, "lead", "MAIN", "later").unwrap();
}

#[test]
fn close_then_undo_is_as_before_and_a_later_reopen_drops_the_mark() {
    let st = state("suggest-undo");
    suggest_close(&st, "lead", "MAIN", "done").unwrap();
    assert_eq!(made_elsewhere(&st, "lead"), vec![("hub".to_string(), "ses_there".to_string())]);
    assert_eq!(archive_family(&st, "lead", "closed by you"), Some(3));
    assert!(suggest_close(&st, "lead", "MAIN", "x").is_err(), "a closed one is not suggested");
    assert!(made_elsewhere(&st, "lead").is_empty(), "closed ones are not closed there twice");
    assert!(reopen(&st, "lead", true));
    for id in ["lead", "kid", "far"] {
        assert!(info(&st, id)["archived"] != true, "{id}");
    }
    let i = info(&st, "lead");
    assert_eq!((&i["card"]["status"], &i["card"]["headline"], &i["close_suggested"]["why"]), (&json!("done"), &json!("all shipped"), &json!("done")));
    archive_family(&st, "lead", "closed by you");
    assert!(reopen(&st, "lead", false));
    assert!(info(&st, "lead")["close_suggested"].is_null());
    assert!(!reopen(&st, "lead", false), "an open one is not reopened");
}

#[test]
fn a_message_to_it_takes_the_mark_away_and_no_coordinator_is_marked() {
    let st = state("suggest-used");
    suggest_close(&st, "lead", "MAIN", "done").unwrap();
    used_again(&st, "lead");
    assert!(info(&st, "lead")["close_suggested"].is_null());
    assert!(suggest_close(&st, "main", "MAIN", "x").is_err());
    assert!(suggest_close(&st, "nope", "MAIN", "x").is_err());
}
