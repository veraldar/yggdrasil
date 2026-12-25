//! B19 (evaluation 12-19, R1219-7): LAT-DISPATCH ended a route turn after its first send. Replay of
//! the 12-18 07:40 route turn (#7723 → #7724): text + one `session_send`, and the Owner's call
//! (Wi-Fi) and the MAIN-itself line were never reached.

use super::claim_guard_tests::{Scripted, says, scripted};
use super::*;
use crate::ledger;

/// #7723's route, word for word (the six lines the 12-17 evaluation sent).
const ROUTE_7723: &str = "ROUTE — what MAIN should pass on (one line each, most urgent first):\n\
1. Broken — fixes lead cut 08:32, 5 fixes unshipped; add turn-stopping hold — re-wake ses_3c7b4435, then integrator\n\
2. Broken — QUESTION guard re-asks; eval report filed \"told before\"; \"(qiuet)\" shown — one fix session\n\
3. Broken — 12-16 route still unsent: door-header, live probes, stale state, clock, QUESTION F1–F3 — one fix session\n\
4. Owner's call — home Wi-Fi dropped 06:09 (DFS switch): move omarchy to Ethernet? — the owner, asked once\n\
5. Owner's call — move the research role off qwen4 after two search loops? — the owner, asked once\n\
6. MAIN itself — tell owner the fixes aren't live; correct #7346; store owner rulings (4th day)\n\n\
The evaluation is done.";

/// #7724's text, word for word: one text part ending on a colon, then one send.
const LINE_7724: &str = "Yesterday's self-evaluation is in — score up to 3.1/5 (from 2.5), all 11 of your messages answered same day; the failures it found (an unapproved deploy that ran 40 min, a fixes lead cut mid-work, re-asked questions) now have root causes and fixes under way:";

fn report(from: &str, body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation 2026-12-18", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false })
}

/// A model step that writes `text` and makes one tool call, in one response.
fn text_and_call(text: &str, name: &str, args: Value) -> Value {
    json!({ "choices": [{ "message": { "role": "assistant", "content": text,
        "tool_calls": [{ "id": "call_1", "type": "function", "function": { "name": name, "arguments": args.to_string() } }] } }] })
}

fn file(m: &Scripted, main: &str, ev: &Value) {
    with_session(&m.st, main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, main, ev);
}

async fn wait_assistant(m: &Scripted, main: &str) -> Value {
    for _ in 0..200 {
        let got = m.st.sessions.lock().unwrap().get(main).and_then(|s| s.messages.iter().rev().find(|x| x["info"]["role"] == "assistant" && x["info"]["time"]["completed"].is_number()).cloned());
        if let Some(g) = got {
            return g;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("MAIN's reply never finished");
}

fn open(m: &Scripted, main: &str) -> Vec<ledger::Item> {
    ledger::items(&m.st, main).into_iter().filter(|i| i.state == "open").collect()
}

/// The 12-18 turn: the first send does not end it while the route's items are open. BASE: one
/// upstream call, the Wi-Fi question never asked; BRANCH: the turn goes on, the nudge names what is
/// owed, and the reply asks the owner's call.
#[tokio::test]
async fn replay_7723_to_7724_the_route_turn_goes_on_after_its_first_send() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("Eval route fixes 12-17", "build", Some(&main));
    let eval = m.session("Coordinator evaluation 2026-12-18", "build", Some(&main));
    file(&m, &main, &report(&eval, ROUTE_7723));
    let ids: Vec<String> = open(&m, &main).into_iter().map(|i| i.id).collect();
    assert_eq!(ids.len(), 6, "{ids:?}");
    m.set(vec![
        text_and_call(LINE_7724, "session_send", json!({ "id": lead, "message": format!("Finish the route: {} {} {} …", ids[0], ids[1], ids[2]) })),
        says("One thing is yours: home Wi-Fi dropped at 06:09 (a DFS channel switch) — should I move omarchy to Ethernet? And should the research role move off qwen4 after two search loops?"),
        super::claim_guard_tests::calls("route_skip", json!({ "id": ids[5], "reason": "the fixes lead tells the owner itself once they are live" })),
        says("Done."),
    ]);
    tree::schedule_wake(&m.st, &main, 10);
    let reply = wait_assistant(&m, &main).await;
    // R1225-17: the end of the turn is checked too — the MAIN-itself line is still owed after the ask
    assert_eq!(m.n(), 4, "the first send does not end a turn that still owes the route (base: 1 call)");
    let end = m.last_user(2);
    assert!(end.contains("still owes") && end.contains(&ids[5]) && !end.contains(&ids[3]), "{end}");
    assert_eq!(ledger::items(&m.st, &main).into_iter().find(|i| i.id == ids[5]).unwrap().state, "skipped");
    let nudge = m.last_user(1);
    assert!(nudge.contains("do not say it again") && nudge.contains("still owes"), "{nudge}");
    assert!(nudge.contains(&ids[3]) && nudge.contains(&ids[5]), "the owner's call and the MAIN-itself line are named: {nudge}");
    assert!(!nudge.contains(&ids[0]), "{} was dispatched by the send, no longer owed: {nudge}", ids[0]);
    let text = message_text(&reply);
    assert!(text.contains("under way:") && text.contains("Ethernet"), "line first, then the owner's call: {text}");
    let calls = m.st.sessions.lock().unwrap()[&main].messages.iter().filter(|x| x["info"]["role"] == "assistant").count();
    assert_eq!(calls, 1, "one reply message");
    // the Wi-Fi owner's call was asked in the reply: closed
    let wifi = ledger::items(&m.st, &main).into_iter().find(|i| i.id == ids[3]).unwrap();
    assert_eq!(wifi.state, "closed", "{wifi:?}");
    assert_eq!(wifi.closed_by.unwrap().how, "asked");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// With nothing owed, today's fast end stays: text + one send = one upstream call.
#[tokio::test]
async fn a_turn_with_no_open_route_item_still_ends_after_its_send() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kid = m.session("Builder", "build", Some(&main));
    m.set(vec![text_and_call("Sent it to the builder.", "session_send", json!({ "id": kid, "message": "go" })), says("Sent it to the builder.")]);
    m.turn(&main, "tell the builder to go").await;
    assert_eq!(m.n(), 1, "no route item open: the line and the send are the whole turn");
    // a route whose items are all closed is the same
    let eval = m.session("Evaluation", "build", Some(&main));
    file(&m, &main, &report(&eval, ROUTE_7723));
    for i in open(&m, &main) {
        ledger::skip(&m.st, &main, &i.id, "not now", false).unwrap();
    }
    m.set(vec![text_and_call("Sent it again.", "session_send", json!({ "id": kid, "message": "go again" })), says("Sent it again.")]);
    let before = m.n();
    m.turn(&main, "again").await;
    assert_eq!(m.n() - before, 1, "all skipped: fast end");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// The bound: a model that sends again at every step is stopped at open items + 1 extra steps.
#[tokio::test]
async fn the_extra_steps_are_bounded_by_the_open_items_plus_one() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kid = m.session("Builder", "build", Some(&main));
    let eval = m.session("Evaluation", "build", Some(&main));
    file(&m, &main, &report(&eval, "ROUTE — what MAIN should pass on:\n1. MAIN itself — remember the rulings\n2. MAIN itself — tell the owner the fix is not live\n"));
    assert_eq!(open(&m, &main).len(), 2);
    // every step: a line and a send that names no item (so nothing closes)
    // (a distinct message each time: the third identical call of a run is refused by the repeat guard)
    m.set((0..8).map(|n| text_and_call(&format!("Sending more work {n}."), "session_send", json!({ "id": kid, "message": format!("go on with something else, part {n}") }))).collect());
    tree::schedule_wake(&m.st, &main, 10);
    wait_assistant(&m, &main).await;
    assert_eq!(m.n(), 1 + 3, "1 first call + (2 open + 1) extra steps, then it ends: {}", m.n());
    let _ = std::fs::remove_dir_all(&m.dir);
}
