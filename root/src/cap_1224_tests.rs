//! R1224-18 / R1224-19 / R1224-20 (evaluation 12-24, friction-cap-closes, turn #8602): MAIN's failed
//! closes and cap bounces.
//! - R1224-18: a mistyped id got a bare "no such session" (25 times in MAIN's record).
//! - R1224-19: the cap refusal listed 5 sessions, then pointed at [tree], where leads look closable;
//!   MAIN closed leads first.
//! - R1224-20: the cap offered a session with open ROUTE items, which session_close then refused.

use super::tests::{sess, tree_state};
use super::*;

const IOT: &str = "ses_7ef0446599b34c01a4fd9379d26bc52a";
const TYPO: &str = "ses_7ef0446599b34c01a4fd9376d92a4";

/// MAIN, the IoT fleet lead (done), a done fix, and a lead with a sub-session of its own.
fn fleet(tag: &str) -> AppState {
    let st = tree_state(tag);
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
    let (k, mut iot) = sess(IOT, "IoT fleet lead", Some("main"), json!({"status": "done"}));
    iot.info["agent"] = json!("lead");
    m.insert(k, iot);
    let (k, mut fix) = sess("ses_7ef0446599b3aaaa", "Fix the probe", Some("main"), json!({"status": "done"}));
    fix.info["agent"] = json!("fix");
    m.insert(k, fix);
    let (k, mut lead) = sess("ses_lead", "Other lead", Some("main"), json!({"status": "working"}));
    lead.info["agent"] = json!("lead");
    m.insert(k, lead);
    let (k, sub) = sess("ses_lead_sub_1", "Lead's part", Some("ses_lead"), json!({"status": "done"}));
    m.insert(k, sub);
    drop(m);
    st
}

/// R1224-18. MAIN's truncated id for "IoT fleet lead" names the lead and why it would be refused, and
/// nothing is closed or read; a key that shares little with any id stays a plain miss; a lead never
/// gets a session outside its own subtree suggested. A broken brain answers "no such session — use
/// sessions_find" to the typo.
#[test]
fn a_mistyped_id_names_the_nearest_session_and_does_nothing() {
    let st = fleet("near-id");
    let out = close(&st, "main", &json!({ "id": TYPO }));
    assert!(!out.ok, "{}", out.output);
    assert!(out.output.contains(&format!("did you mean \"IoT fleet lead\" (id={IOT}) (lead — owner's word only)?")), "{}", out.output);
    assert!(out.output.contains("Nothing was done"), "{}", out.output);
    assert!(!is_archived(&st.sessions.lock().unwrap()[IOT]), "never acted on the nearest match");
    // the nearest by shared start, not merely any id with the same first 12 characters
    let out = close(&st, "main", &json!({ "id": "ses_7ef0446599b3aaab" }));
    assert!(out.output.contains("(id=ses_7ef0446599b3aaaa)") && !out.output.contains("(lead"), "{}", out.output);
    assert!(!is_archived(&st.sessions.lock().unwrap()["ses_7ef0446599b3aaaa"]));
    let out = read(&st, "main", &json!({ "id": TYPO }));
    assert!(!out.ok && out.output.starts_with("no such session \""), "read acts on nothing either: {}", out.output);
    // too little in common: a plain miss
    let out = close(&st, "main", &json!({ "id": "ses_7ef0aaaa" }));
    assert_eq!(out.output, "no such session — use sessions_find");
    // a lead sees only its own subtree: MAIN's other sessions are never suggested to it
    let out = close(&st, "ses_lead", &json!({ "id": TYPO }));
    assert_eq!(out.output, "no such session — use sessions_find");
    let out = close(&st, "ses_lead", &json!({ "id": "ses_lead_sub_9" }));
    assert!(out.output.contains("did you mean \"Lead's part\" (id=ses_lead_sub_1)"), "{}", out.output);
}

const HOUR: u64 = 3_600_000;

/// MAIN at the cap (24): 15 leads (done or stalled, days old — they read like the oldest idle ones),
/// 7 finished fixes, 2 at work. The #8602 shape.
fn capped(tag: &str) -> AppState {
    let st = tree_state(tag);
    let now = now_ms();
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
    let mut put = |id: String, agent: &str, card: Value, age_h: u64| {
        let (k, mut s) = sess(&id, &id, Some("main"), card);
        s.info["agent"] = json!(agent);
        s.info["time"]["updated"] = json!(now - age_h * HOUR);
        m.insert(k, s);
    };
    for i in 0..15 {
        put(format!("lead{i}"), "lead", json!({"status": "done"}), 24 * 6 + i);
    }
    for i in 0..7 {
        put(format!("fix{i}"), "fix", json!({"status": "done"}), 2 + i);
    }
    put("work0".into(), "build", json!({"status": "working"}), 0);
    put("work1".into(), "build", json!({"status": "working"}), 0);
    drop(m);
    st
}

/// R1224-19. The refusal names all 7 closable sessions — not 5 and a pointer to the [tree] view, where
/// the 15 leads sit beside them looking like the oldest idle ones — and says nothing else there may be
/// closed. A broken brain names 5 and ends "(+2 more in your [tree] view)".
#[test]
fn the_cap_refusal_names_every_closable_session_and_sends_nobody_to_the_tree() {
    let st = capped("cap-all");
    let out = start(&st, "main", &json!({"brief": "write the thing", "agent": "build", "title": "The thing"}));
    assert!(!out.ok, "{}", out.output);
    let t = &out.output;
    assert!(t.contains("24 open sessions directly under you (limit 24)"), "{t}");
    for i in 0..7 {
        assert!(t.contains(&format!("(id=fix{i})")), "fix{i} not offered: {t}");
    }
    for i in 0..15 {
        assert!(!t.contains(&format!("(id=lead{i})")), "a lead offered: {t}");
    }
    assert!(!t.contains("more in your [tree] view"), "{t}");
    assert!(t.contains("Only these may be closed: every other session in your [tree] view is at work, a lead, pinned or waiting on the owner"), "{t}");
}

/// R1224-20. A finished fix whose report's ROUTE items are still open is not offered — session_close
/// would refuse it — and the refusal says why; once its items are let go it is offered again. A broken
/// brain offers fix0, and closing it is refused.
#[test]
fn the_cap_never_offers_a_session_whose_route_items_are_open() {
    let st = capped("cap-route");
    let ev = json!({ "id": new_id("evt"), "at": now_ms(), "from": "fix0", "title": "fix0", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing",
        "body": "ROUTE — final:\n1. Broken — the probe reads the wrong port — fix session\n", "delivered": false });
    crate::ledger::on_report(&st, "main", &ev);
    let open = crate::ledger::open_ids_for(&st, "main", &["fix0".to_string()]);
    assert_eq!(open.len(), 1, "{:?}", crate::ledger::items(&st, "main"));
    // close refuses it…
    let c = close(&st, "main", &json!({ "id": "fix0" }));
    assert!(!c.ok && c.output.contains("still has open ROUTE items"), "{}", c.output);
    // …so the cap does not offer it, and says why
    let t = start(&st, "main", &json!({"brief": "write the thing", "agent": "build", "title": "The thing"})).output;
    assert!(!t.contains("- \"fix0\""), "offered a session close refuses: {t}");
    assert!(t.contains(&format!("Not offered, its ROUTE items are still open (session_close refuses it until each is dispatched or route_skip'd): \"fix0\" (id=fix0) owes {}.", open[0])), "{t}");
    for i in 1..7 {
        assert!(t.contains(&format!("(id=fix{i})")), "fix{i}: {t}");
    }
    // let go: offered again
    crate::ledger::skip(&st, "main", &open[0], "done by hand", false).unwrap();
    let t = start(&st, "main", &json!({"brief": "write the thing", "agent": "build", "title": "The thing"})).output;
    assert!(t.contains("- \"fix0\"") && !t.contains("Not offered"), "{t}");
}
