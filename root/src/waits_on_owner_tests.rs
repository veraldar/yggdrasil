//! R0102-11 to -14: what MAIN shows as waiting on the owner is what waits on the owner. Each fault took a question off that
//! list, or kept an answered one on it.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::{AppState, with_session};

const MIN: u64 = 60_000;
const KEYS: &str = "Shall the locksmith change the two cellar locks at the next visit? I suggest yes.";

fn reply(text: &str, at: u64) -> Value {
    let mut m = crate::make_message("s", "assistant", vec![text_part(text)]);
    m["info"]["time"] = json!({ "created": at, "completed": at });
    m
}

/// MAIN and a lead whose report `report`, an hour old, asked `q`; MAIN put it to the owner a minute later.
fn asked(tag: &str, q: &str, report: &str) -> (AppState, u64) {
    let st = tree_state(&format!("waits-{tag}"));
    let t = now_ms() - 60 * MIN;
    {
        let mut all = st.sessions.lock().unwrap();
        for (id, title, parent, agent) in [("main", "[MAIN]", None, "coordinator"), ("lead", "Cellar", Some("main"), "lead"), ("other", "Oven", Some("main"), "lead")] {
            let (k, mut s) = sess(id, title, parent, json!({ "status": "done" }));
            s.info["agent"] = json!(agent);
            all.insert(k, s);
        }
    }
    with_session(&st, "lead", |s| {
        s.messages.push(reply(report, t));
        s.info["card"] = json!({ "status": "blocked", "needs": q, "needs_at": t, "asked_at": t + MIN });
        remember_put(&mut s.info["card"]);
    });
    (st, t)
}

/// A turn of the lead's that asks nothing ends.
fn quiet_turn(st: &AppState) {
    write_card(st, "lead", &json!({ "id": "e", "from": "lead", "status": "working", "headline": "h", "summary": "s", "needs": "", "body": "Noted." }));
}

/// What the line every MAIN turn carries says of the sessions' questions.
fn waits(st: &AppState) -> String {
    let Some(line) = crate::ledger::owner_now_line(st, "main") else { return "none".into() };
    line.split_once("questions still with the owner: ").unwrap().1.to_string()
}

fn he_writes(st: &AppState, to: &str, text: &str, points: Value, at: u64) {
    let mut m = owner_msg(text, at);
    if points.is_object() {
        m["info"]["meta"]["points"] = points;
    }
    st.sessions.lock().unwrap().get_mut(to).unwrap().messages.push(m.clone());
    comments_settle(st, to, &m);
}

/// R0102-11. BASE: "none" after the first comment.
#[test]
fn r0102_11_only_an_answer_to_it_ends_a_question() {
    let (st, t) = asked("other-page", KEYS, &format!("The new lock list is on [the page](/api/artifact/oven-plan.html).\n\nQUESTION: {KEYS}"));
    for (n, said) in ["Comments on /api/artifact/oven-plan.html\n\nIt is a good start, but I do not see the second oven", "Comments on /api/artifact/oven-plan.html\n\nPoint 2: yes", "where is the oven list?"].iter().enumerate() {
        he_writes(&st, "lead", said, json!({ "2": "A second oven beside the first?" }), t + (5 + n as u64) * MIN);
        quiet_turn(&st);
        assert!(waits(&st).contains("the two cellar locks"), "{said}: {}", waits(&st));
    }
    // his answer, in plain words
    he_writes(&st, "lead", "yes change the cellar locks", Value::Null, t + 20 * MIN);
    quiet_turn(&st);
    assert!(waits(&st).starts_with("none"), "{}", waits(&st));
}

/// He answers in the session itself, in a few plain words: they count there as they do when MAIN quotes them. Words that put it
/// off or decide nothing leave it with him. BASE: "do what you suggest" left it open, and a go of MAIN's was refused.
#[test]
fn r0102_11_a_plain_answer_in_the_session_ends_it() {
    for (said, ends) in [("do what you suggest", true), ("ok, do as you suggest", true), ("yes", true), ("no", true), ("no leave them", true), ("no, leave the locks", true), ("no, I am speaking", false), ("no the oven is hot", false), ("not important", false), ("after sunday, not now", false), ("later", false)] {
        let (st, t) = asked(&format!("plain-{}", said.replace([' ', ','], "-")), KEYS, &format!("The locks are old.\n\nQUESTION: {KEYS}"));
        he_writes(&st, "lead", said, Value::Null, t + 5 * MIN);
        quiet_turn(&st);
        assert_eq!(!waits(&st).contains("the two cellar locks"), ends, "{said}: {}", waits(&st));
        // the same words, quoted to the session by MAIN (a no with more words is read there as before)
        if said.starts_with("no ") || said.starts_with("no,") {
            continue;
        }
        let (st, t) = asked(&format!("quoted-{}", said.replace([' ', ','], "-")), KEYS, &format!("QUESTION: {KEYS}"));
        with_session(&st, "main", |s| s.messages.push(reply(&format!("One question: {KEYS}"), t + MIN)));
        he_writes(&st, "main", said, Value::Null, t + 5 * MIN);
        assert_eq!(!hand_over(&st, "main", "lead", &format!("The owner, word for word: \"{said}\"")), ends, "{said}, quoted");
    }
}

/// A send of MAIN's that went through, as it stands in MAIN's record.
fn main_sends(st: &AppState, text: &str, at: u64) {
    let mut m = reply("On its way.", at);
    m["parts"].as_array_mut().unwrap().push(json!({ "type": "tool", "tool": "session_send", "state": { "input": { "id": "lead", "message": text }, "output": "SENT, NOT DONE YET: \"Cellar\" (id=lead) has your instruction" } }));
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.push(m);
}

/// A send that speaks of the question, and quotes him on something else. BASE: "none" after the first one.
#[test]
fn r0102_11_his_words_on_something_else_passed_on_end_no_question() {
    let (st, t) = asked("passed", KEYS, &format!("QUESTION: {KEYS}"));
    quiet_turn(&st);
    for (n, (said, send)) in [
        ("the oven plan is hard to read", "The question about the two cellar locks is still open: the owner has not answered. Change nothing at the next visit.\n\nA new order of the owner's, word for word: \"the oven plan is hard to read\". Draw it again."),
        ("Comments on /api/artifact/oven-plan.html\n\nPoint 1: yes\n\nPoint 2: a visit from the locksmith first", "He answered the oven plan, point by point:\n- Point 1: \"yes\"\n- Point 2: \"a visit from the locksmith first\""),
        ("the oven door can not close", "Look at the oven (the owner's report was \"the oven door can not close\"), then go on with the cellar locks at the next visit."),
        ("is the oven still hot?", "The owner wrote, word for word: \"is the oven still hot?\" Tell him, and leave the two cellar locks as they are."),
    ].into_iter().enumerate() {
        he_writes(&st, "main", said, Value::Null, t + (5 + 2 * n as u64) * MIN);
        main_sends(&st, send, t + (6 + 2 * n as u64) * MIN);
        assert!(waits(&st).contains("the two cellar locks"), "{send}: {}", waits(&st));
    }
    // said of that question, his words end it, whatever they are; also with the quote on a line of its own
    for (tag, send) in [("same", "His words on the two cellar locks: \"not important\". Go on without it."), ("own-line", "The owner on the two cellar locks:\n\"not important\"\nGo on without it."), ("first", "\"not important\" is his word on the two cellar locks."), ("after", "New words of the owner's: \"not important\" \u{2014} this is about the two cellar locks."), ("answer", "The owner's answer, word for word: \"not important\" Read it as: no new cellar locks.")] {
        let (st, t) = asked(&format!("passed-{tag}"), KEYS, &format!("QUESTION: {KEYS}"));
        quiet_turn(&st);
        he_writes(&st, "main", "not important", Value::Null, t + 20 * MIN);
        main_sends(&st, send, t + 21 * MIN);
        assert!(waits(&st).starts_with("none"), "{tag}: {}", waits(&st));
    }
}

/// Two questions in one report, and a comment that answers one of them: the other is still his. BASE: both gone.
#[test]
fn r0102_11_the_other_question_of_a_report_stays() {
    let q = format!("{KEYS} QUESTION: Should the baker's shelf be painted blue? I suggest yes.");
    let (st, t) = asked("two", &q, &format!("QUESTION: {KEYS}\n\nQUESTION: Should the baker's shelf be painted blue? I suggest yes."));
    he_writes(&st, "lead", "Comments on /api/artifact/cellar.html\n\nPoint 1: yes", json!({ "1": "New locks for the cellar, both changed by the locksmith?", "2": "The colour of the shelf" }), t + 5 * MIN);
    quiet_turn(&st);
    let w = waits(&st);
    assert!(w.contains("painted blue") && !w.contains("locksmith"), "{w}");
}

/// R0102-12. BASE: the question stays on the card and on the list.
#[test]
fn r0102_12_an_answer_on_the_page_settles_the_question_of_the_session_that_wrote_it() {
    let named = "Do you want this shelf built? [Pitch: a shelf](/api/artifact/shelf-pitch.html)";
    let points = || json!({ "1": "Do you want this shelf built?", "2": "Is this the problem you mean?", "3": "Is something missing?" });
    for (tag, q, report) in [("named", named, format!("For the owner: {named}")), ("linked", "Do you want this shelf built? I suggest yes.", "The pitch: /api/artifact/shelf-pitch.html\n\nQUESTION: Do you want this shelf built? I suggest yes.".to_string())] {
        // it came to MAIN
        let (st, t) = asked(tag, q, &report);
        he_writes(&st, "main", "Comments on /api/artifact/shelf-pitch.html\n\nPoint 1: yes\n\nPoint 3: yes but paint it", points(), t + 5 * MIN);
        let card = st.sessions.lock().unwrap()["lead"].info["card"].clone();
        assert!(waits(&st).starts_with("none"), "{tag}: {}", waits(&st));
        assert!(question_on(&card).is_none() && !holds_question(&st.sessions.lock().unwrap()["lead"]), "{tag}: {card}");
        // the same when a later turn had taken it off the card
        let (st, t) = asked(&format!("{tag}-off"), q, &report);
        quiet_turn(&st);
        assert!(waits(&st).contains("Cellar"), "{tag}: {}", waits(&st));
        he_writes(&st, "main", "Comments on /api/artifact/shelf-pitch.html\n\ngo", points(), t + 5 * MIN);
        assert!(waits(&st).starts_with("none"), "{tag}: {}", waits(&st));
    }
    // no answer: a wish, a question back, another page, a question that is not about the page it came with
    // (a yes to another point of the page; and one to the point that asks, when nothing was kept of it)
    for (n, (said, kept)) in [("shelf-pitch.html\n\nPoint 2: yes\n\nPoint 3: yes but paint it", points()), ("shelf-pitch.html\n\nPoint 1: the shelf is too low", points()), ("shelf-pitch.html\n\nPoint 1: why?", points()), ("shelf-pitch.html\n\nPoint 1: yes", Value::Null), ("oven.html\n\nPoint 1: yes", json!({ "1": "A second oven?" }))].into_iter().enumerate() {
        let said = format!("Comments on /api/artifact/{said}");
        let (st, t) = asked(&format!("no-{n}"), named, &format!("For the owner: {named}"));
        he_writes(&st, "main", &said, kept, t + 5 * MIN);
        assert!(waits(&st).contains("this shelf built"), "{said}: {}", waits(&st));
    }
    let (st, t) = asked("beside", KEYS, &format!("The pitch: /api/artifact/shelf-pitch.html\n\nQUESTION: {KEYS}"));
    he_writes(&st, "main", "Comments on /api/artifact/shelf-pitch.html\n\nPoint 2: yes", points(), t + 5 * MIN);
    assert!(waits(&st).contains("the two cellar locks"), "{}", waits(&st));
}

/// A yes to the point about one step of what is asked is no yes to all of it; a go at the end of the words on the point that
/// asks it is one. BASE: the yes to the first step ends the question, and MAIN's own go for all three passes; so does a wish
/// on the point that asks it.
#[test]
fn r0102_12_only_the_point_that_asks_it_answers_it() {
    let q = "Shall I build this, in this order: the drawer closes softly, then the new bread counter, then the keys for the bakers? I suggest yes.";
    let points = || json!({ "1": "The drawer closes softly. You can try it now: push the drawer and it closes.", "2": "Build all three, in this order: the soft drawer, the bread counter, the keys for the bakers?", "3": "The keys. Every baker has one." });
    // the question word for word on one point; under each part of the page, it is asked in none of them
    let short = "Should I build it? I suggest yes.";
    for (n, (kept, ends)) in [(json!({ "1": "The drawer is soft.", "2": "Should I build it? yes no" }), true), (json!({ "1": "The drawer. Should I build it?", "2": "The counter. Should I build it?" }), false)].into_iter().enumerate() {
        let (st, t) = asked(&format!("short-{n}"), short, &format!("It is drawn on [the page](/api/artifact/counter.html).\n\nQUESTION: {short}"));
        he_writes(&st, "main", "Comments on /api/artifact/counter.html\n\nPoint 2: yes", kept, t + 5 * MIN);
        assert_eq!(!waits(&st).contains("Should I build it"), ends, "{n}: {}", waits(&st));
    }
    for (n, (said, ends)) in [
        ("Point 1: yes and keep the handle\n\nPoint 3: why one each?", false),
        ("Point 1: ok to build", false),
        ("Point 3: no", false),
        ("Point 2: the counter is too long", false),
        ("Point 2: a fine plan, ok to build once the counter is shorter", false),
        ("Point 2: is it ok to build?", false),
        ("Point 2: a fine plan with two keys only (no spare), ok to build", true),
        ("Point 2: yes", true),
        ("Point 2: no", true),
    ]
    .into_iter()
    .enumerate()
    {
        for to in ["main", "lead"] {
            let (st, t) = asked(&format!("step-{n}-{to}"), q, &format!("It is drawn on [the page](/api/artifact/counter.html).\n\nQUESTION: {q}"));
            he_writes(&st, to, &format!("Comments on /api/artifact/counter.html\n\n{said}"), points(), t + 5 * MIN);
            quiet_turn(&st);
            assert_eq!(!waits(&st).contains("Shall I build this"), ends, "{said}, in {to}: {}", waits(&st));
            if !ends {
                assert!(own_yes_refusal(&st, "main", "lead", "Yes, go ahead and build it: the drawer, the bread counter, the keys.").is_some(), "{said}, in {to}");
            }
        }
    }
}

/// To "which of these", he names one of them on the page. BASE: the question stays.
#[test]
fn r0102_12_naming_one_of_the_things_offered_answers_which() {
    let q = "Which sign, A (the golden loaf), B (the sleeping cat) or C (the mill by the river)? I suggest A.";
    for (n, (said, settles)) in [("use \"C \u{b7} the mill by the river\"", true), ("draw three other ones", false), ("is the mill by the river too dark?", false)].into_iter().enumerate() {
        let (st, t) = asked(&format!("which-{n}"), q, &format!("The signs are on [the page](/api/artifact/shop-signs.html).\n\nQUESTION: {q}"));
        he_writes(&st, "main", &format!("Comments on /api/artifact/shop-signs.html\n\nPoint 4: {said}"), json!({ "3": "B \u{b7} the sleeping cat", "4": "C \u{b7} the mill by the river" }), t + 5 * MIN);
        assert_eq!(!waits(&st).contains("Which sign"), settles, "{said}: {}", waits(&st));
    }
}

/// R0102-13. BASE: the card and the list hold "wake budget spent", asked at the question's time.
#[tokio::test]
async fn r0102_13_the_wake_budget_notice_takes_no_question_away() {
    let (st, t) = asked("notice", KEYS, &format!("QUESTION: {KEYS}"));
    let max = st.config.tree.max_wakes;
    with_session(&st, "lead", |s| {
        s.info["card"]["wakes"] = json!(max);
        s.info["card"]["wakes_at"] = json!(now_ms());
    });
    wake(&st, "lead");
    let card = || st.sessions.lock().unwrap()["lead"].info["card"].clone();
    assert_eq!((card()["needs"].as_str(), card()["asked_at"].as_u64(), card()["notice"].as_str()), (Some(KEYS), Some(t + MIN), Some(WAKE_BUDGET_NEEDS)), "{}", card());
    let w = waits(&st);
    assert!(w.contains("the two cellar locks") && !w.contains("wake budget"), "{w}");
    // the board still tells of it
    let board = card_line(&st, "lead", &st.sessions.lock().unwrap()["lead"].clone(), 0);
    assert!(board.contains("NEEDS: Shall the locksmith") && board.contains("wake budget spent"), "{board}");
    // and without a question of its own it asks nothing of him
    with_session(&st, "other", |s| s.info["card"] = json!({ "status": "working", "wakes": max, "wakes_at": now_ms() }));
    wake(&st, "other");
    assert!(!waits(&st).contains("Oven"), "{}", waits(&st));
    // a person looks in: the notice goes, the question stays
    assert!(refill_wakes(&st, "lead", "the door"));
    assert_eq!((card()["needs"].as_str(), card()["notice"].is_null(), card()["status"].as_str()), (Some(KEYS), true, Some("blocked")), "{}", card());
}

/// R0102-14. BASE: the first three end the wake in "waits on the user's yes", and MAIN asks him an old question again.
#[test]
fn r0102_14_say_so_in_a_report_waits_for_no_yes() {
    let report = |body: &str| json!({ "id": "e", "from": "lead", "title": "Cellar", "status": "blocked", "headline": "Counting", "body": body, "needs": "" });
    for body in ["The second count runs. If it differs, I\u{2019}ll say so next to the numbers.", "The list is old, and the page says so; the notes say so too.", "If one of them is missing, say so with the picture."] {
        assert!(!waits_on_owner_go(&report(body)), "{body}");
        assert!(!door_wake_text(&[report(body)]).contains(WAITS_ON_OWNER_GO), "{body}");
    }
    for body in ["The oven stays off until you say so.", "I start it on your say-so.", "It waits for the owner's say-so."] {
        assert!(waits_on_owner_go(&report(body)), "{body}");
    }
}
