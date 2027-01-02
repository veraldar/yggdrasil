//! R1231-18, and 01-01 17:48: a question put to the owner was on MAIN's list only while the card held it, and any later
//! turn of its session's without a question emptied the card (so did a restart). The list now reads what the card keeps of
//! the put (`still_put`). Each way a question ends has its test here; so has what ends none.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::{AppState, door_asks, with_session};

const MIN: u64 = 60_000;
const KEY: &str = "Should the night baker get a key for the flour store with a door code? I suggest yes.";

fn said(role: &str, text: &str, at: u64, meta: Value) -> Value {
    let mut m = crate::make_message("s", role, vec![text_part(text)]);
    m["info"]["time"] = json!({ "created": at, "completed": at });
    m["info"]["meta"] = meta;
    m
}

/// MAIN, a lead that asked `q` an hour ago, and another session; MAIN put it to the owner a minute later.
fn asked(tag: &str, q: &str) -> (AppState, u64) {
    let st = tree_state(&format!("stays-{tag}"));
    let t = now_ms() - 60 * MIN;
    {
        let mut m = st.sessions.lock().unwrap();
        for (id, title, parent, agent) in [("main", "[MAIN]", None, "coordinator"), ("lead", "Shop keys", Some("main"), "lead"), ("oracle", "Shop plan", Some("main"), "review")] {
            let (k, mut s) = sess(id, title, parent, json!({ "status": "working" }));
            s.info["agent"] = json!(agent);
            m.insert(k, s);
        }
    }
    report(&st, "blocked", q, &format!("The plan is drawn.\n\nQUESTION: {q}"));
    with_session(&st, "lead", |s| {
        s.info["card"]["needs_at"] = json!(t);
        s.info["card"]["asked_at"] = json!(t + MIN);
        remember_put(&mut s.info["card"]);
        s.messages[0]["info"]["time"] = json!({ "created": t, "completed": t });
    });
    (st, t)
}

/// A turn of the lead's ended: what `on_turn_end_to` does with its card.
fn report(st: &AppState, status: &str, needs: &str, body: &str) {
    st.sessions.lock().unwrap().get_mut("lead").unwrap().messages.push(said("assistant", body, now_ms(), json!({})));
    let mut e = json!({ "id": "e", "from": "lead", "status": status, "headline": "h", "summary": "s", "needs": needs, "body": body });
    take_back_question(st, "lead", &mut e);
    keep_owner_question(st, "lead", &mut e);
    write_card(st, "lead", &e);
}

/// The sessions' questions of the line every MAIN turn carries.
fn waits(st: &AppState) -> String {
    // (nothing at all to say: no line)
    let Some(line) = crate::ledger::owner_now_line(st, "main") else { return "none".into() };
    line.split_once("questions still with the owner: ").unwrap().1.to_string()
}

fn he_writes(st: &AppState, to: &str, text: &str, at: u64) {
    st.sessions.lock().unwrap().get_mut(to).unwrap().messages.push(owner_msg(text, at));
}

/// A send of MAIN's that went through, as it stands in MAIN's record.
fn main_sends(st: &AppState, text: &str, at: u64) -> bool {
    let kept = hand_over(st, "main", "lead", text);
    let mut m = said("assistant", "On its way.", at, json!({}));
    m["parts"].as_array_mut().unwrap().push(json!({ "type": "tool", "tool": "session_send", "state": { "input": { "id": "lead", "message": text }, "output": "SENT, NOT DONE YET: \"Shop keys\" (id=lead) has your instruction" } }));
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.push(m);
    kept
}

/// The incident. BASE: "questions still with the owner: none", and the line calls such a question answered or dropped.
#[test]
fn a_turn_without_a_question_leaves_it_on_mains_list() {
    for status in ["blocked", "stalled", "done"] {
        let (st, t) = asked(&format!("turn-{status}"), KEY);
        assert!(waits(&st).contains("the flour store"), "{}", waits(&st));
        // another session's note wakes the lead; its report asks nothing
        assert!(!hand_over(&st, "oracle", "lead", "For reference only: the plan of the shop. No reply requested."));
        report(&st, status, "", "Noted. I am still waiting for the owner's answer.");
        let w = waits(&st);
        assert!(w.contains("\"Shop keys\": Should the night baker") && w.contains(&format!("asked {}, no answer yet", crate::usage::short_time(t + MIN))), "{status}: {w}");
        assert_eq!(w.matches("the flour store").count(), 1, "{w}");
        assert!(!w.contains("is answered or dropped"), "{w}");

        // nothing is held or asked for it: the card asks nothing, and a send of MAIN's goes out as any other
        let s = st.sessions.lock().unwrap()["lead"].info["card"].clone();
        assert_eq!(s["needs"], "", "{s}");
        assert!(!holds_question(&st.sessions.lock().unwrap()["lead"]) && !would_keep(&st, "main", "lead", "Tidy the plan."));
        // asked again, it stands there once
        report(&st, "blocked", KEY, &format!("QUESTION: {KEY}"));
        assert_eq!(waits(&st).matches("the flour store").count(), 1, "{}", waits(&st));
    }
}

/// A restart takes a question off a card that MAIN had left with the owner (`deferred`). BASE: gone from the list too.
#[test]
fn a_restart_leaves_it_on_mains_list() {
    let (st, _) = asked("restart", KEY);
    assert!(hand_over(&st, "main", "lead", "While you wait, tidy the plan."));
    report(&st, "done", "", "The plan is tidy.");
    assert!(with_session(&st, "lead", drop_invented_needs).unwrap());
    assert!(waits(&st).contains("the flour store"), "{}", waits(&st));
}

/// What MAIN writes about it in a wake's reply is a repeat, as it was while the card held it.
#[test]
fn a_wake_reply_that_asks_it_again_loses_that_line() {
    let (st, _) = asked("again", KEY);
    report(&st, "done", "", "Noted.");
    let wake = said("user", "[inbox] Reports from your sessions", now_ms(), json!({ "auto": true, "internal": true }));
    let id = wake["info"]["id"].as_str().unwrap().to_string();
    with_session(&st, "main", |s| s.messages.push(wake));
    let left = door_asks::re_asked(&st, "main", &id, &format!("The oven is fixed.\n\nShop keys: {KEY}")).map(|r| r.left);
    assert_eq!(left.as_deref(), Some("The oven is fixed."));
}

/// His answer ends it: quoted to the session, given in the session itself, or words of his about it that MAIN passed on and
/// the brain did not take for an answer.
#[test]
fn his_answer_ends_it() {
    let (st, t) = asked("quoted", KEY);
    he_writes(&st, "main", "yes give the night baker a key", t + 5 * MIN);
    assert!(!main_sends(&st, "The owner's answer, word for word: \"yes give the night baker a key\"", t + 6 * MIN));
    report(&st, "done", "", "The key is made.");
    assert!(waits(&st).starts_with("none"), "{}", waits(&st));

    // (also when he wrote there before MAIN put it to him)
    for at in [30_000, 5 * MIN] {
        let (st, t) = asked(&format!("there-{at}"), KEY);
        he_writes(&st, "lead", "Comments on /api/artifact/keys.html\n\nPoint 3: yes", t + at);
        // (what that point asks is kept on his message: `points::asked`)
        st.sessions.lock().unwrap().get_mut("lead").unwrap().messages.last_mut().unwrap()["info"]["meta"]["points"] = json!({ "2": "The sign of the shop.", "3": "A key for the night baker to the flour store?" });
        report(&st, "done", "", "The key is made.");
        assert!(waits(&st).starts_with("none"), "{}", waits(&st));
    }

    let (st, t) = asked("passed", KEY);
    he_writes(&st, "main", "not important", t + 5 * MIN);
    main_sends(&st, "His words on the key for the night baker: \"not important\". Carry on without it.", t + 6 * MIN);
    report(&st, "done", "", "Going on without it.");
    assert!(with_session(&st, "lead", drop_invented_needs).unwrap());
    assert!(waits(&st).starts_with("none"), "{}", waits(&st));
}

/// A send about something else ends nothing, whether it quotes him or not; nor does one about the question that quotes
/// words of his from before it was asked, or that never went out.
#[test]
fn other_words_of_his_end_nothing() {
    let (st, t) = asked("other", KEY);
    he_writes(&st, "main", "make the sign of the shop blue", t - 5 * MIN);
    he_writes(&st, "main", "the big oven is too hot", t + 5 * MIN);
    main_sends(&st, "A new order of his, word for word: \"the big oven is too hot\". Look at it.", t + 6 * MIN);
    main_sends(&st, "On the key for the night baker, his older words: \"make the sign of the shop blue\".", t + 7 * MIN);
    with_session(&st, "main", |s| {
        s.messages.push(said("assistant", "", t + 8 * MIN, json!({})));
        s.messages.last_mut().unwrap()["parts"] = json!([{ "type": "tool", "tool": "session_send", "state": { "input": { "id": "lead", "message": "On the key for the night baker: \"the big oven is too hot\"" }, "output": "not sent (id=lead)" } }]);
    });
    report(&st, "done", "", "The oven is cooler.");
    assert!(with_session(&st, "lead", drop_invented_needs).unwrap());
    assert!(waits(&st).contains("the flour store"), "{}", waits(&st));
}

/// Its session takes it back or settles it, or is closed.
#[test]
fn its_session_ends_it() {
    for (tag, body) in [("withdrawn", "WITHDRAWN: the key, the store has no lock."), ("settled", "This settles my question to the owner.")] {
        // on the card, and after a turn that left it off
        for before in [false, true] {
            let (st, _) = asked(&format!("{tag}-{before}"), KEY);
            if before {
                report(&st, "done", "", "Noted.");
            }
            report(&st, "done", "", body);
            let w = waits(&st);
            assert!(w.starts_with("none") && (tag == "settled" || w.contains("Withdrawn by the session that asked")), "{tag}: {w}");
        }
    }
    let (st, _) = asked("closed", KEY);
    report(&st, "done", "", "Noted.");
    with_session(&st, "lead", |s| s.info["archived"] = json!(true));
    assert!(!waits(&st).contains("the flour store"), "{}", waits(&st));
}

/// What MAIN may decide itself does not come back: the deploy of a fix, a question it answered and the work is done.
#[test]
fn what_main_decided_does_not_come_back() {
    let (st, t) = asked("deploy", "Should we deploy the fix for the broken oven timer now? I suggest yes.");
    main_sends(&st, "Yes — deploy it, that is my call as coordinator.", t + 5 * MIN);
    report(&st, "done", "", "It is deployed.");
    assert!(waits(&st).starts_with("none"), "{}", waits(&st));

    let (st, t) = asked("own", KEY);
    with_session(&st, "lead", |s| {
        s.info["card"]["answered_without_owner"] = json!({ "at": t + 2 * MIN, "by": "[MAIN]", "told_at": t + 3 * MIN });
    });
    report(&st, "done", "", "The key is made.");
    assert!(waits(&st).starts_with("none"), "{}", waits(&st));
}
