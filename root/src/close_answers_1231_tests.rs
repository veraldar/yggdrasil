//! 12-31 evaluation (R1231-9, -10, -11, -13): the owner agreed twice to close four old sessions and every close was
//! refused. The repo is public: the sentences are made up and keep the shape of the real ones.
//! Every case goes through `session_close` itself: what it closes, and what it still refuses.

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;

/// Six protected sessions: five leads and a pinned one.
const KIDS: &[(&str, &str)] = &[
    ("ses_bread12", "Oven train 12-22"),
    ("ses_bread11", "Oven train 12-21"),
    ("ses_sourdough", "Rye starter prep lead"),
    ("ses_shelf", "Shelf sim lead"),
    ("ses_garden", "Garden watering lead"),
    ("ses_lamp", "Lamp"),
];
const FOUR: &[&str] = &["ses_bread12", "ses_bread11", "ses_sourdough", "ses_shelf"];
const LIST: &str = "\"Oven train 12-22\", \"Oven train 12-21\" and \"Shelf sim lead\" are pinned, and \"Rye starter prep lead\" has no branch. The garden one has ten sub-sessions, so it stays.";

fn user(id: &str, text: &str) -> Value {
    json!({ "info": { "id": id, "role": "user", "meta": {}, "time": { "created": now_ms() } }, "parts": [{ "type": "text", "text": text }] })
}

fn main_said(of: &str, text: &str, tools: Vec<Value>) -> Value {
    let mut parts = vec![json!({ "type": "text", "text": text })];
    parts.extend(tools);
    json!({ "info": { "id": format!("a-{of}"), "role": "assistant", "parentID": of, "meta": {}, "time": { "created": 1, "completed": 2 } }, "parts": parts })
}

/// A close on record that only his word would have let through (the text `session_close` itself gives).
fn refused(st: &AppState, id: &str) -> Value {
    let why = close_refusal(st, "main", id).expect("protected");
    json!({ "type": "tool", "tool": "session_close", "state": { "status": "error", "input": { "id": id, "reason": "old" }, "error": why, "output": why } })
}

/// MAIN answers `text`, after `before`.
fn world(tag: &str, before: impl FnOnce(&AppState) -> Vec<Value>, text: &str) -> AppState {
    let st = tree_state(&format!("closeans-{tag}"));
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        m.insert(k, main);
        for (id, title) in KIDS {
            let (k, mut s) = sess(id, title, Some("main"), json!({ "status": "done" }));
            s.info["agent"] = json!("lead");
            s.info["pinned"] = json!(*id == "ses_bread12");
            m.insert(k, s);
        }
    }
    let mut ms = before(&st);
    ms.push(user("now", text));
    ms.push(json!({ "info": { "id": "a-now", "role": "assistant", "parentID": "now", "meta": {}, "time": { "created": now_ms() } }, "parts": [] }));
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages = ms;
    st
}

/// MAIN tries to close all six, one after the other: which ones close.
fn closed(st: &AppState) -> Vec<&'static str> {
    KIDS.iter().map(|k| k.0).filter(|id| close(st, "main", &json!({ "id": id, "reason": "old", "cancel": true })).ok).collect()
}

fn after_reply(tag: &str, reply: &str, text: &str) -> Vec<&'static str> {
    closed(&world(tag, |_| vec![user("u1", "how do we tidy this up"), main_said("u1", reply, vec![])], text))
}

/// The turn before this one: MAIN tried to close `ids` and was refused.
fn after_refusals(tag: &str, ids: &[&str], reply: &str, text: &str) -> Vec<&'static str> {
    closed(&world(tag, |st| vec![user("u1", "tidy the tree"), main_said("u1", reply, ids.iter().map(|i| refused(st, i)).collect())], text))
}

const NONE: &[&str] = &[];

#[test]
fn r1231_9_a_yes_to_close_all_four_closes_the_four_it_names() {
    for (i, ask) in ["Close all four?", "Shall I close these four?", "Archive the 4?", "Close all four sessions?"].iter().enumerate() {
        assert_eq!(after_reply(&format!("9a{i}"), &format!("{LIST} {ask}"), "yes"), FOUR, "{ask}");
    }
    assert_eq!(after_reply("9both", "**Lamp** and Garden watering lead are done. Close both?", "yes"), ["ses_garden", "ses_lamp"]);
    assert_eq!(after_reply("9all", &format!("{LIST} Close them all?"), "yes"), FOUR);
    assert_eq!(after_reply("9own", LIST, "ok, close all four"), FOUR, "his own words count the same way");
}

/// Leads and pinned sessions close on his own words only: a yes that names none of them, to a question that names none
/// (or not clearly which), closes nothing.
#[test]
fn r1231_9_a_yes_that_names_nobody_still_closes_nobody() {
    for (i, reply) in [
        "Four old sessions hold nothing. Close all four?",
        "The tree is full. Close them all?",
        "Everything is done. Close everything?",
        "The oven trains, the starter and the shelf are done. Close all four?",
        &format!("{LIST} Close all three?"),
        &format!("{LIST} \"Lamp\" goes on. Close all four?"),
        &format!("{LIST} Ship all four?"),
        "The lamp is lit and the garden watering lead is done. Close both?",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(after_reply(&format!("9n{i}"), reply, "yes"), NONE, "{reply}");
    }
    for (i, text) in ["no", "close 4", "not all four", "what are the four?"].iter().enumerate() {
        assert_eq!(after_reply(&format!("9t{i}"), &format!("{LIST} Close all four?"), text), NONE, "{text}");
    }
}

#[test]
fn r1231_10_the_first_sentence_is_the_answer() {
    let ask = "Shelf sim lead is done. Close Shelf sim lead?";
    for (i, yes) in [
        "Okay, go do it. And leave the kitchen light on, I am still in the kitchen for an hour.",
        "Sure, go ahead. No rush, the oven is still warming up.",
        "Do it. Is the bread list ready for tomorrow morning?",
        "Yes. I'll do the bread list tomorrow.",
        "Okay, close it. When you are done, tell me how many are left.",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(after_reply(&format!("10y{i}"), ask, yes), ["ses_shelf"], "{yes}");
    }
    assert_eq!(after_reply("10four", &format!("{LIST} Close all four?"), "Okay, go do it. And leave the kitchen light on, please."), FOUR);
}

#[test]
fn r1231_10_what_follows_can_take_it_back() {
    let ask = "Shelf sim lead is done. Close Shelf sim lead?";
    for (i, no) in [
        "Okay. No, wait, let us look at the bread first.",
        "Okay, go. But not before the bread is out of the oven.",
        "Ok. After the bread is out of the oven tonight.",
        "Okay. I will do it myself from the list later today.",
        "Okay. The bread list is still wrong, I do not know why.",
        "Okay. What is the oven doing at the moment, is it warm?",
        "Please check the oven. It has been cold since this morning.",
        "Go to the bread page. The second picture is missing there.",
        "Okay, go do it. On second thought, keep the shelf lead open.",
        "Okay and what about the bread list for tomorrow morning",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(after_reply(&format!("10n{i}"), ask, no), NONE, "{no}");
    }
}

#[test]
fn r1231_11_close_them_means_the_closes_just_refused() {
    let could_not = "The tree refuses all of them, so they stay.";
    for (i, text) in ["Hm. Is that the plan? I think we should close them, they are finished. It was my request, after all.", "close them", "we should close all four", "they should be closed"].iter().enumerate() {
        assert_eq!(after_refusals(&format!("11a{i}"), FOUR, could_not, text), FOUR, "{text}");
    }
    assert_eq!(after_refusals("11one", &["ses_shelf"], "It was refused, so it stays.", "then close it"), ["ses_shelf"]);
}

#[test]
fn r1231_11_but_not_when_he_does_it_himself_or_speaks_of_something_else() {
    let could_not = "The tree refuses all of them, so they stay.";
    for (i, text) in [
        "We should close them. I will do it myself.",
        "You mark the ones we should close, and then I'll go in the list and close them",
        "I can close them",
        "stop it",
        "remove the (flour) from the list",
        "I don't want. I don't want to have to name them",
        "close it",
        "close them both",
        "why can't we close them?",
        "don't close them",
        "we should close all three",
        "close them once the bread is out",
        "we should close the window",
        "the oven is cold again",
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(after_refusals(&format!("11n{i}"), FOUR, could_not, text), NONE, "{text}");
    }
    assert_eq!(after_reply("11none", could_not, "we should close them"), NONE, "nothing was refused before it");
    // MAIN's own tries in the running turn make no ask of his
    let st = world("11own", |_| vec![user("u1", "hello"), main_said("u1", "Good morning.", vec![])], "we should close them");
    let tries: Vec<Value> = FOUR.iter().map(|i| refused(&st, i)).collect();
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.last_mut().unwrap()["parts"] = json!(tries);
    assert_eq!(closed(&st), NONE);
}

#[test]
fn r1231_13_a_session_opened_again_has_no_closing_time() {
    let st = world("13", |_| vec![], "hello");
    let (k, s) = sess("ses_helper", "helper", Some("ses_shelf"), json!({ "status": "done" }));
    st.sessions.lock().unwrap().insert(k, s);
    archive_family(&st, "ses_shelf", "old");
    let at = |id: &str| st.sessions.lock().unwrap()[id].info["time"]["archived"].clone();
    assert!(at("ses_shelf").is_number() && at("ses_helper").is_number());
    assert!(reopen_family(&st, "ses_shelf"));
    assert_eq!((at("ses_shelf"), at("ses_helper")), (Value::Null, Value::Null));
    assert!(st.sessions.lock().unwrap()["ses_shelf"].info["time"]["created"].is_number());
    // closed again, it has the new one
    archive_family(&st, "ses_shelf", "old");
    assert!(at("ses_shelf").is_number() && at("ses_helper").is_number());
}

/// The ones opened again before this fix lose the old time when the brain starts; a closed one keeps its own.
#[test]
fn r1231_13_an_old_closing_time_goes_at_the_start() {
    let dir = std::env::temp_dir().join(format!("ygg-close-time-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("session")).unwrap();
    for (id, archived) in [("ses_open", json!(false)), ("ses_shut", json!(true))] {
        let s = json!({ "info": { "id": id, "title": id, "archived": archived, "time": { "created": 1, "updated": 3, "archived": 2 } }, "messages": [], "todo": [], "inbox": [] });
        std::fs::write(dir.join("session").join(format!("{id}.json")), s.to_string()).unwrap();
    }
    for start in ["first", "second"] {
        let m = crate::load_sessions(&dir);
        assert_eq!(m["ses_open"].info["time"], json!({ "created": 1, "updated": 3 }), "{start}");
        assert_eq!(m["ses_shut"].info["time"]["archived"], 2, "{start}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}
