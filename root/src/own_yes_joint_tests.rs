//! R0102-10 and R0102-11 together: the guard against MAIN's own yes reads the question that is still with the owner, so a
//! question he answered has to close, or MAIN's go would be refused until it quotes him. Needs both branches: the guard is
//! in `own_yes_refusal`, what ends a question in `still_put` and `comments_settle`. All sentences are made up.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::{AppState, with_session};

const MIN: u64 = 60_000;
const LOCKS: &str = "Shall the locksmith change the two cellar locks at the next visit? I suggest yes.";
/// MAIN's go, without a quote.
const GO: &str = "On the two cellar locks: yes, go ahead and change them at the next visit.";

fn reply(text: &str, at: u64) -> Value {
    let mut m = crate::make_message("s", "assistant", vec![text_part(text)]);
    m["info"]["time"] = json!({ "created": at, "completed": at });
    m
}

/// A turn of the lead's that asks nothing ends.
fn quiet_turn(st: &AppState) {
    write_card(st, "lead", &json!({ "id": "e", "from": "lead", "status": "working", "headline": "h", "summary": "s", "needs": "", "body": "Noted." }));
}

/// A lead asked `LOCKS` an hour ago and MAIN put it to the owner; `hidden`: a later turn of the lead's took it off the card.
/// Then he writes `said` in session `to`; in the lead's own session, its turn on that ends.
fn answered(tag: &str, hidden: bool, to: &str, said: &str) -> AppState {
    let st = tree_state(&format!("joint-{tag}-{hidden}"));
    let t = now_ms() - 60 * MIN;
    for (id, title, parent, agent) in [("main", "[MAIN]", None, "coordinator"), ("lead", "Cellar", Some("main"), "lead"), ("other", "Oven", Some("main"), "lead")] {
        let (k, mut s) = sess(id, title, parent, json!({ "status": "done" }));
        s.info["agent"] = json!(agent);
        st.sessions.lock().unwrap().insert(k, s);
    }
    with_session(&st, "main", |s| s.messages.push(reply(&format!("Cellar asks: {LOCKS}"), t + MIN)));
    with_session(&st, "lead", |s| {
        s.messages.push(reply(&format!("The list is on [the page](/api/artifact/cellar.html).\n\nQUESTION: {LOCKS}"), t));
        s.info["card"] = json!({ "status": "blocked", "needs": LOCKS, "needs_at": t, "asked_at": t + MIN });
        remember_put(&mut s.info["card"]);
    });
    if hidden {
        quiet_turn(&st);
    }
    let mut m = owner_msg(said, t + 5 * MIN);
    if crate::points::comments(said).is_some() {
        m["info"]["meta"]["points"] = json!({ "1": "What the locksmith found", "2": "The two cellar locks: shall the locksmith change them at the next visit?" });
    }
    with_session(&st, to, |s| s.messages.push(m.clone()));
    comments_settle(&st, to, &m);
    if to == "lead" {
        quiet_turn(&st);
    }
    st
}

fn refused(st: &AppState, message: &str) -> Option<String> {
    own_yes_refusal(st, "main", "lead", message)
}

/// He answers in the lead's session or on a page: the question closes, and MAIN's go passes without a quote.
#[test]
fn r0102_10_11_mains_go_passes_once_he_answered() {
    for hidden in [false, true] {
        for (n, (to, said)) in [
            ("lead", "yes change the cellar locks"),
            ("lead", "yes"),
            ("lead", "ok"),
            ("lead", "go"),
            ("lead", "Comments on /api/artifact/cellar.html\n\nPoint 2: yes"),
            ("main", "Comments on /api/artifact/cellar.html\n\nPoint 2: yes"),
            ("main", "Comments on /api/artifact/open-questions.html\n\nPoint 1: ok\n\nPoint 2: yes"),
        ]
        .into_iter()
        .enumerate()
        {
            let st = answered(&format!("yes-{n}"), hidden, to, said);
            assert!(refused(&st, GO).is_none(), "hidden {hidden}, in {to}: {said}: {:?}", refused(&st, GO));
            let _ = std::fs::remove_dir_all(st.data_dir.as_path());
        }
    }
}

/// His answer in MAIN's chat closes it when MAIN passes it on, quoted, one time; the refusal before that names the quote. What
/// answers nothing leaves it open.
#[test]
fn r0102_10_11_an_answer_in_mains_chat_is_quoted_once() {
    for hidden in [false, true] {
        for (n, said) in ["yes change the cellar locks", "yes"].into_iter().enumerate() {
            let st = answered(&format!("main-{n}"), hidden, "main", said);
            let no = refused(&st, GO).unwrap_or_else(|| panic!("hidden {hidden}: {said}"));
            assert!(no.contains(&format!("\"{said}\"")), "{no}");
            let relay = format!("The owner's answer on the two cellar locks: \"{said}\"");
            assert!(refused(&st, &relay).is_none());
            hand_over(&st, "main", "lead", &relay);
            quiet_turn(&st);
            assert!(refused(&st, GO).is_none(), "hidden {hidden}: {said}: {:?}", refused(&st, GO));
            let _ = std::fs::remove_dir_all(st.data_dir.as_path());
        }
        for (n, (to, said)) in [("main", "the oven plan is hard to read"), ("other", "yes change the cellar locks"), ("lead", "no the oven is hot")].into_iter().enumerate() {
            let st = answered(&format!("open-{n}"), hidden, to, said);
            assert!(refused(&st, GO).is_some(), "hidden {hidden}, in {to}: {said}");
            let _ = std::fs::remove_dir_all(st.data_dir.as_path());
        }
    }
}
