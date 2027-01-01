//! A roll-up is the brain's own note, stored as an `assistant` message with `summary: true`: no reader takes it for
//! something MAIN told the owner. Each test reads one history twice, the middle message marked and unmarked, so the
//! two answers differ.

use serde_json::{json, Value};

const T: u64 = 1_798_000_000_000;
const ASK: &str = "May I delete the old tile pages?";

fn reply(text: &str, summary: bool, at: u64, parent: &str) -> Value {
    json!({ "info": { "id": format!("msg_a{at}"), "role": "assistant", "parentID": (!parent.is_empty()).then_some(parent), "summary": summary, "time": { "created": at, "completed": at } },
            "parts": [{ "type": "text", "text": text }] })
}

fn user(text: &str, meta: Value, at: u64) -> Value {
    json!({ "info": { "id": format!("msg_u{at}"), "role": "user", "meta": meta, "time": { "created": at } }, "parts": [{ "type": "text", "text": text }] })
}

#[test]
fn a_question_that_stands_only_in_a_roll_up_was_not_asked() {
    let inbox = [json!({ "id": "ev1", "from": "ses_a" })];
    let e = json!({ "from": "ses_a", "needs": ASK, "at": T + 5000 });
    let read = |summary| crate::door_asks::asked_by_main(&[user("wake", json!({ "auto": true, "events": ["ev1"] }), T), reply(ASK, summary, T + 1000, "")], &inbox, &e);
    assert_eq!((read(true), read(false)), (None, Some(T + 1000)));
}

#[test]
fn a_roll_up_after_the_wake_has_not_given_him_the_question() {
    let o = json!({ "id": "ev1", "needs": ASK });
    let wake = format!("msg_u{T}");
    let read = |summary| {
        let msgs = [user("wake", json!({ "auto": true, "events": ["ev1"] }), T), reply("The build is green.", false, T + 1000, &wake), reply(ASK, summary, T + 2000, "")];
        crate::door_asks::carried_unsaid(&msgs, &o)
    };
    assert_eq!((read(true), read(false)), (true, false));
}

#[test]
fn a_list_in_a_roll_up_is_not_the_list_he_answered() {
    let read = |summary| {
        let msgs = [
            reply("1. delete the old tile pages\n2. paint the front door", false, T, ""),
            reply("1. paint the front door\n2. delete the old tile pages", summary, T + 1000, ""),
            user("1 yes", json!({ "person": "owner" }), T + 2000),
        ];
        crate::tree::item_is_about(&msgs, 2, 1, &crate::tree::ask_of(ASK, "Tile pages", "ses_a"))
    };
    assert_eq!((read(true), read(false)), (true, false));
}

#[test]
fn an_idea_named_only_in_a_roll_up_was_not_put_to_him() {
    let item = crate::ledger::Item { id: "R0101-1".into(), kind: "New".into(), text: "a dial for the oven heat".into(), opened_at: T, state: "dispatched".into(), ..Default::default() };
    let read = |summary| {
        let msgs = [
            reply("The build is green.", false, T + 1000, ""),
            reply("Open: R0101-1 New (a dial for the oven heat)", summary, T + 2000, ""),
            user("yes, do it", json!({ "person": "owner" }), T + 3000),
        ];
        crate::ledger::his_answer_to(&msgs, "yes, do it", &item)
    };
    assert_eq!((read(true), read(false)), (None, Some(T + 3000)));
}

#[test]
fn a_roll_up_answers_no_session() {
    let e = json!({ "from": "ses_a", "at": T + 10_000 });
    let read = |summary| crate::tree::direct_message_answered(&[user("a note", json!({ "from": { "session": "ses_a" } }), T), reply("Noted, I pass it on.", summary, T + 1000, "")], &e);
    assert_eq!((read(true), read(false)), (false, true));
}

#[test]
fn a_roll_up_is_not_the_reply_on_the_requests_board() {
    let ask = format!("msg_u{T}");
    let read = |summary| {
        // a roll-up has no parent, as a reply of an older record has none
        let messages = vec![user("is the build green?", json!({ "person": "owner" }), T), reply("The build is green.", false, T + 1000, &ask), reply("Open: nothing.", summary, T + 2000, "")];
        let s = crate::Session { info: json!({ "parentID": null, "title": "t" }), messages, todo: vec![], inbox: vec![] };
        crate::asks::collect(&std::collections::HashMap::from([("ses_a".to_string(), s)]), "home").remove(0).reply
    };
    assert_eq!((read(true).as_deref(), read(false).as_deref()), (Some("The build is green."), Some("Open: nothing.")));
}

#[test]
fn a_cited_roll_up_makes_no_question_of_his_an_answer() {
    let cites = format!("msg_a{T} which one do you mean?");
    let read = |summary| crate::tree::owner_answers(&[reply("Red or blue for the door?", summary, T, "")], &cites);
    assert_eq!((read(true), read(false)), (false, true));
}

#[test]
fn a_cited_roll_up_did_not_put_the_question_to_him() {
    let read = |summary| {
        let msgs = [reply("The tile work is open.", summary, T, ""), user(&format!("msg_a{T} that one then"), json!({ "person": "owner" }), T + 1000)];
        // `named`: a bare yes or no counts for nothing here, only what his words and the cited message say
        crate::tree::plain_is_about(&msgs, 1, "that one then", 0, true, &crate::tree::ask_of(ASK, "Tile pages", "ses_a"))
    };
    assert_eq!((read(true), read(false)), (false, true));
}

#[test]
fn a_slip_a_roll_up_quotes_is_no_word_of_mains() {
    // a roll-up holds his own answers word for word, slips included
    let read = |summary| crate::tree::typed_right(&[reply("OWNER: ship it tonigth", summary, T, "")], 1, "ship it tonigth", "May I ship the page tonight?");
    assert_eq!((read(true), read(false)), ("ship it tonight".to_string(), "ship it tonigth".to_string()));
}
