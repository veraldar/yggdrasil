//! 12-31 evaluation (R1231-9, -10, -11): the owner agreed twice to close four old sessions and every close was
//! refused. The repo is public: the sentences are made up and keep the shape of the real ones.
//! Every case goes through `session_close` itself: what it closes, and what it still refuses.

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;

/// Six protected sessions: five leads and a pinned one.
const KIDS: [(&str, &str); 6] = [
    ("ses_bread12", "Oven train 12-22"),
    ("ses_bread11", "Oven train 12-21"),
    ("ses_sourdough", "Rye starter prep lead"),
    ("ses_shelf", "Shelf sim lead"),
    ("ses_garden", "Garden watering lead"),
    ("ses_lamp", "Lamp"),
];
const FOUR: &[&str] = &["ses_bread12", "ses_bread11", "ses_sourdough", "ses_shelf"];
/// The shape of the real reply: the four side by side, then what it knows of each, and one left out in plain words.
const LIST: &str = "Four hold nothing: \"Oven train 12-22\", \"Oven train 12-21\", \"Rye starter prep lead\" and \"Shelf sim lead\". Only your word closes \"Shelf sim lead\". The garden one has ten sub-sessions, so it stays.";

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
            s.info["pinned"] = json!(id == "ses_bread12");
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
const COULD_NOT: &str = "The tree refuses all of them, so they stay.";

fn all_four() -> String {
    format!("{LIST} Close all four?")
}

/// Each of `texts` under `reply` closes `want`.
fn each(tag: &str, reply: &str, texts: &[&str], want: &[&str]) {
    for (i, text) in texts.iter().enumerate() {
        assert_eq!(after_reply(&format!("{tag}{i}"), reply, text), want, "{text:?} under {reply:?}");
    }
}

/// Each of `texts` after the four were refused closes `want`.
fn each_refused(tag: &str, texts: &[&str], want: &[&str]) {
    for (i, text) in texts.iter().enumerate() {
        assert_eq!(after_refusals(&format!("{tag}{i}"), FOUR, COULD_NOT, text), want, "{text:?} after the refusals");
    }
}

/// `first`, and before any answer `then`.
fn two_messages(tag: &str, refusals: bool, first: &str, then: &str) -> Vec<&'static str> {
    closed(&world(
        tag,
        |st| {
            let tries = if refusals { FOUR.iter().map(|i| refused(st, i)).collect() } else { vec![] };
            vec![user("u1", "tidy the tree"), main_said("u1", if refusals { COULD_NOT.into() } else { all_four() }.as_str(), tries), user("u2", first)]
        },
        then,
    ))
}

// ── what closes them ──

#[test]
fn r1231_9_a_yes_to_close_all_four_closes_the_four_it_names() {
    for (i, ask) in ["Close all four?", "Shall I close these four?", "Archive these 4?", "Close all four sessions?", "Close them all?"].iter().enumerate() {
        assert_eq!(after_reply(&format!("9a{i}"), &format!("{LIST} {ask}"), "yes"), FOUR, "{ask}");
    }
    each("9y", &all_four(), &["Yes, please.", "ok", "go ahead", "Yes, all four.", "Okay, close them all now.", "close all four", "Yes, archive them, please.", "yes, clsoe them"], FOUR);
    assert_eq!(after_reply("9both", "**Lamp** and **Garden watering lead** are done. Close both?", "yes"), ["ses_garden", "ses_lamp"]);
    assert_eq!(after_reply("9own", LIST, "ok, close all four"), FOUR, "his own words count the same way");
}

#[test]
fn r1231_10_a_go_ahead_with_how_to_answer_closes_the_four() {
    let text = "Okay, just do it. And be a little more brief, because we are talking and testing the voice mode.";
    assert_eq!(after_reply("10four", &all_four(), text), FOUR);
    each("10one", "Shelf sim lead is done. Close Shelf sim lead?", &[text, "Sure, go ahead.", "Yes. No rush."], &["ses_shelf"]);
}

#[test]
fn r1231_11_close_them_means_the_closes_just_refused() {
    each_refused("11a", &["No. Should we do it? You should archive them. They should be closed.", "close them", "we should close all four", "they should be closed"], FOUR);
    assert_eq!(after_refusals("11one", &["ses_shelf"], "It was refused, so it stays.", "then close it"), ["ses_shelf"]);
}

/// "Close both?" of a lead and its own sub-session: the lead counts with what closes under it.
#[test]
fn r1231_9_a_lead_and_its_own_sub_session_are_two() {
    let st = world("9sub", |_| vec![user("u1", "tidy the tree"), main_said("u1", "\"Shelf sim lead\" and \"Shelf painter\" under it are done. Close both?", vec![])], "yes");
    let (k, s) = sess("ses_painter", "Shelf painter", Some("ses_shelf"), json!({ "status": "done" }));
    st.sessions.lock().unwrap().insert(k, s);
    assert_eq!(closed(&st), ["ses_shelf"]);
    assert!(is_archived(&st.sessions.lock().unwrap()["ses_painter"]));
}

/// One of the four closed between MAIN's question and his yes: the other three still close.
#[test]
fn r1231_9_one_closed_before_his_yes_still_counts() {
    let st = world("9gone", |_| vec![user("u1", "tidy the tree"), main_said("u1", &all_four(), vec![])], "yes");
    archive_family(&st, "ses_shelf", "the owner's swipe");
    assert_eq!(closed(&st).iter().filter(|id| **id != "ses_shelf").collect::<Vec<_>>(), [&"ses_bread12", &"ses_bread11", &"ses_sourdough"]);
}

// ── what does not: outside the closed list nothing closes, and MAIN asks once more ──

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
        &format!("{LIST} \"Lamp\" is done too. Close all four?"),
        &format!("{LIST} Ship all four?"),
        "The lamp is lit and the garden watering lead is done. Close both?",
        "\"Shelf sim lead\" and the starter one are finished. Close both?",
    ]
    .iter()
    .enumerate()
    {
        each(&format!("9n{i}-"), reply, &["yes"], NONE);
    }
}

#[test]
fn r1231_9_a_yes_with_an_exception_closes_nobody() {
    let texts = [
        "no",
        "close 4",
        "close the 4",
        "not all four",
        "what are the four?",
        "Yes, except the shelf.",
        "Yes. The shelf sim stays.",
        "Yes. Just the first two.",
        "Yes, later.",
        "Yes. Let me read them.",
        "Yes. What about the shelf?",
        "close all four, without the shelf",
        "close them, all but the shelf",
        "close all four. No, wait.",
        "close some of them",
    ];
    each("9x", &all_four(), &texts, NONE);
}

/// (A) a yes that asks for more first, with no question mark.
#[test]
fn r1231_9_a_yes_that_asks_to_hear_more_closes_nobody() {
    each("9A", &all_four(), &["Yes, tell me more about them", "Yes. Tell me why you want to close them.", "Yes, let me know which", "ok what are they", "okay why", "yes what do they do"], NONE);
}

/// (B) a part of them, a condition, or something else after the yes.
#[test]
fn r1231_9_a_yes_for_a_part_or_on_a_condition_closes_nobody() {
    let texts = ["Yes, the fourth.", "Yes, number four.", "Yes, the oldest.", "Yes, a few.", "Yes, as long as the bread is out.", "Yes. I am using them.", "Yes. Cancel that.", "Yes, these.", "close these"];
    each("9B", &all_four(), &texts, NONE);
}

/// (C) a title in quotes in his answer is a name like any other.
#[test]
fn r1231_9_a_quoted_title_in_his_yes_is_read() {
    each("9C", &all_four(), &["Yes. \"Shelf sim lead\" is for Anna.", "Yes, \"Shelf sim lead\" and \"Oven train 12-21\" please.", "Yes. “Shelf sim lead” stays."], NONE);
}

/// (D) "please …", "go …", "ok, …" that order something else.
#[test]
fn r1231_10_an_order_for_something_else_is_no_yes() {
    let texts = ["Please bake the bread.", "Go to the bread page.", "Ok, close the window.", "Please read them to me.", "Okay, do it. Actually not yet."];
    each("10D", &all_four(), &texts, NONE);
    each("10D1", "Shelf sim lead is done. Close Shelf sim lead?", &texts, NONE);
}

/// (E) a second message before the answer: only one that is on the list itself leaves the first as it was.
#[test]
fn r1231_11_a_second_message_takes_it_back() {
    for (i, then) in ["the shelf sim stays", "just the first two", "tomorrow", "I'll do it myself", "what about the shelf sim?", "forget it", "don't", "no, wait"].iter().enumerate() {
        assert_eq!(two_messages(&format!("11E{i}"), false, "yes", then), NONE, "yes, then {then:?}");
        assert_eq!(two_messages(&format!("11F{i}"), true, "close them", then), NONE, "close them, then {then:?}");
    }
    assert_eq!(two_messages("11Ey", false, "yes", "please"), FOUR);
    assert_eq!(two_messages("11Ez", true, "close them", "close them all please"), FOUR);
}

/// (F) "close them" about something else, after the refusals.
#[test]
fn r1231_11_close_them_about_something_else_closes_nobody() {
    let texts = [
        "There are too many browser tabs open. Close them.",
        "The comments on that page are answered. Close them.",
        "The button should say: close them",
        "We should close them. I will do it myself.",
        "I can close them",
        "remove the (flour) from the list",
        "I don't want to have to name them",
        "close it",
        "close them both",
        "close these",
        "why can't we close them?",
        "Should I close them?",
        "don't close them",
        "we should close all three",
        "close them once the bread is out",
        "We should close them. Not now.",
        "close them. I mean the browser tabs.",
        "close one of them",
        "close them tomorrow",
    ];
    each_refused("11n", &texts, NONE);
    assert_eq!(after_reply("11none", COULD_NOT, "we should close them"), NONE, "nothing was refused before it");
    // MAIN's last message is about something else
    assert_eq!(after_refusals("11other", FOUR, "The bread is in the oven, and both windows are open.", "close them"), NONE);
    // MAIN's own tries in the running turn make no ask of his
    let st = world("11own", |_| vec![user("u1", "hello"), main_said("u1", "Good morning.", vec![])], "we should close them");
    let tries: Vec<Value> = FOUR.iter().map(|i| refused(&st, i)).collect();
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.last_mut().unwrap()["parts"] = json!(tries);
    assert_eq!(closed(&st), NONE);
}

/// (F) a comment on a page speaks of the page.
#[test]
fn r1231_11_a_page_comment_closes_only_a_session_it_names() {
    let page = |text: &str| format!("Comments on /api/artifact/shelf-sim-v2.html\n\n{text}");
    each_refused("11P", &[&page("Close them."), &page("Point 2: close all"), &page("Point 4: close it")], NONE);
    each("11Q", &all_four(), &[&page("Close them."), &page("Point 2: close all"), &page("Point 4: close it"), &page("Point 1: yes")], NONE);
    each("11R", LIST, &[&page("Point 4: close the shelf sim lead")], &["ses_shelf"]);
}

/// (G) the titles it asks about stand side by side; with another title marked elsewhere it is not clear which it means.
#[test]
fn r1231_9_a_count_takes_no_session_named_apart_from_the_others() {
    for (i, reply) in [
        "\"Shelf sim lead\" and the starter one are finished. \"Garden watering lead\" is in its tests. Close both?",
        "\"Shelf sim lead\" and the starter one are finished. \"Garden watering lead\" is busy. Close both?",
        "\"Shelf sim lead\" and the starter one are finished. \"Garden watering lead\" is running. Close both?",
        "\"Shelf sim lead\" and the starter one are finished. \"Garden watering lead\" has ten sub-sessions. It stays. Close both?",
        "\"Shelf sim lead\" is finished, \"Lamp\" is not. Close both?",
    ]
    .iter()
    .enumerate()
    {
        each(&format!("9G{i}-"), reply, &["yes"], NONE);
    }
}

/// (H, I) "close them" and "close all" as the answer: the ones the question is about, not every session the reply
/// mentions, nor all there are.
#[test]
fn r1231_9_close_them_and_close_all_mean_the_ones_it_asked_about() {
    let reply = "Garden watering lead has ten sub-sessions and Lamp is on. \"Oven train 12-22\", \"Oven train 12-21\", \"Rye starter prep lead\" and \"Shelf sim lead\" hold nothing. Close all four?";
    each("9H", reply, &["Yes, close them.", "Yes, close all of them.", "Yes, close all.", "close all", "Yes, close all leads."], FOUR);
    each("9I", "Shelf sim lead is done. Close Shelf sim lead?", &["Yes, close all.", "close everything", "Yes, close them."], NONE);
    each("9J", "Good morning.", &["close all leads"], &KIDS.map(|k| k.0));
}

/// (J) two questions in one reply: a yes that says neither answers neither.
#[test]
fn r1231_10_a_yes_under_two_questions_closes_nobody() {
    for (r, two) in ["Bake the bread tonight? Close Shelf sim lead?", "Close Shelf sim lead? And shall I bake the bread tonight?"].iter().enumerate() {
        each(&format!("10J{r}-"), two, &["Yes, bake it now.", "Yes, do it.", "yes", "Go ahead."], NONE);
        each(&format!("10K{r}-"), two, &["close the shelf sim", "Yes, close it."], &["ses_shelf"]);
    }
    each("10L", &format!("{LIST} Close all four? And shall I bake the bread?"), &["yes"], NONE);
}

/// (K) the same list for one session, and a name in his answer is the only one it closes.
#[test]
fn r1231_10_an_answer_about_one_is_read_whole() {
    each("10M", "Shelf sim lead is done. Close Shelf sim lead?", &["Yes. I am working in it.", "ok what is it", "Okay. No, wait, the bread first.", "Yes. Hmm, wait."], NONE);
    each("10N", "\"Shelf sim lead\" and \"Lamp\" are done. Close both?", &["Yes, close Lamp."], &["ses_lamp"]);
}

// ── the third reading ──

/// A title before the comma, colon or dash in MAIN's question is not what it asks to close.
#[test]
fn r1231_10_a_title_beside_the_question_is_not_closed() {
    for (i, reply) in [
        "Waiting on you — **Lamp**: close Shelf sim lead?",
        "Waiting on you, Lamp: close Shelf sim lead?",
        "Waiting on you - Lamp - close Shelf sim lead?",
        "The garden watering is green, close Shelf sim lead?",
        "Close Shelf sim lead, the garden watering needs its slot?",
    ]
    .iter()
    .enumerate()
    {
        each(&format!("10T{i}-"), reply, &["yes", "Yes, close it."], &["ses_shelf"]);
    }
}

/// "the other two" and "all but …": a plain yes closes only titles that stand in quotes or bold in the question itself.
#[test]
fn r1231_9_a_question_with_others_or_an_exception_closes_only_what_it_quotes() {
    let busy = "\"Garden watering lead\" and \"Lamp\" are still working.";
    for (i, reply) in [
        &format!("{busy} Close the other two?"),
        &format!("{busy} Close all the other leads?"),
        &format!("{busy} Close the others?"),
        &format!("{busy} Close all the rest?"),
        &format!("{LIST} Close all four but Shelf sim lead?"),
        &format!("{LIST} Close all four but \"Shelf sim lead\"?"),
        &format!("{LIST} Close all four but keep Shelf sim lead?"),
        &format!("{LIST} Close all four, \"Shelf sim lead\" stays?"),
        &format!("{LIST} Close all four, keeping Shelf sim lead?"),
        &format!("{LIST} Close all but \"Shelf sim lead\"?"),
        &format!("{LIST} Close all except \"Shelf sim lead\"?"),
        "Close all other than \"Lamp\"?",
        "Close \"Lamp\" and the other two?",
        "Close the others and \"Lamp\"?",
        "Close the other three, \"Lamp\" and \"Shelf sim lead\"?",
        "Keep \"Lamp\" and close the other one?",
        "Close Lamp but keep Shelf sim lead?",
    ]
    .iter()
    .enumerate()
    {
        each(&format!("9O{i}-"), reply, &["yes", "Yes, close them.", "Yes, close all."], NONE);
    }
    for (i, reply) in [
        &format!("{busy} Close the other two, \"Oven train 12-21\" and \"Shelf sim lead\"?"),
        "Close only **Oven train 12-21** and **Shelf sim lead**?",
        "Close \"Oven train 12-21\" and \"Shelf sim lead\", but keep \"Lamp\"?",
    ]
    .iter()
    .enumerate()
    {
        each(&format!("9P{i}-"), reply, &["yes"], &["ses_bread11", "ses_shelf"]);
    }
}

/// A yes with a link is about that page; a link to MAIN's own message says which question it answers.
#[test]
fn r1231_9_a_yes_with_a_link_is_about_that_page() {
    let page = "https://host.example/api/artifact/shelf-sim-v2.html";
    let lamp = "https://host.example/session/lamp?id=ses_lamp";
    let one = "Shelf sim lead is done. Close Shelf sim lead?";
    let texts = [&format!("{page} yes"), &format!("yes {page}"), &format!("{page}\nclose them"), &format!("{lamp} yes"), "https://host.example/session/main?id=main&msg=msg_0123456789abcdef yes"];
    each("9L", &all_four(), &texts.map(|t| t as &str), NONE);
    each("9M", one, &[&format!("{page} yes"), &format!("{page} close it"), &format!("{lamp} yes")], NONE);
    each("9N", one, &[&format!("{lamp} close it")], &["ses_lamp"]);
    assert_eq!(two_messages("9L2", false, "yes", page), NONE);
    assert_eq!(after_refusals("9L3", FOUR, COULD_NOT, &format!("{page} close them")), NONE);
    let st = world("9L4", |_| vec![user("u1", "tidy the tree"), main_said("u1", &all_four(), vec![])], "https://host.example/session/main?id=main&msg=msg_0123456789abcdef yes");
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages[1]["info"]["id"] = json!("msg_0123456789abcdef");
    assert_eq!(closed(&st), FOUR);
}

/// "all closed" tells or asks; only "they should be closed" orders.
#[test]
fn r1231_11_closed_is_not_close() {
    let texts = ["all closed", "just closed them", "All four closed.", "archived", "all archived", "yes closed"];
    each("11C", &all_four(), &texts, NONE);
    each_refused("11D", &texts, NONE);
    each("11G", "Shelf sim lead is done. Close Shelf sim lead?", &["closed", "just closed it"], NONE);
}

#[test]
fn r1231_9_a_yes_with_a_thumbs_down_is_no_yes() {
    each("9Z", &all_four(), &["yes 👎", "ok 👎🏽", "close them 👎"], NONE);
    assert_eq!(two_messages("9Z2", false, "yes", "👎"), NONE);
    each("9Z3", &all_four(), &["yes 👍"], FOUR);
}
