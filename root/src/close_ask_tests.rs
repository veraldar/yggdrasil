//! R1228-1: the owner's words that close a lead, and the ones that do not. The repo is public: the messages are reworded
//! and keep their shape; MAIN's own record is replayed by the ignored test at the end, from a local file.

use super::*;
use serde_json::json;

const TITLES: &[(&str, &str)] = &[
    ("ses_iot00000", "Iot lead r2"),
    ("ses_voice000", "Voice full-duplex lead"),
    ("ses_clips000", "Vanta clips lead"),
    ("ses_build3d0", "Vanta 3D build"),
    ("ses_17cc3e5ed408", "Release integrator 12-24"),
    ("ses_site0000", "veraldar.org revamp lead"),
];

fn verdict(id: &str, text: &str, replies: &[&str], question: bool) -> Option<bool> {
    let named = |i: &'static str, t: &str| Named::new(i, t);
    let target = TITLES.iter().find(|t| t.0 == id).map(|t| named(t.0, t.1)).unwrap();
    let others: Vec<Named> = TITLES.iter().filter(|t| t.0 != id).map(|t| named(t.0, t.1)).collect();
    says(text, &replies.iter().map(|r| r.to_string()).collect::<Vec<_>>(), &[], &target, &others, question)
}

/// Which of the six his message closes.
fn closes(text: &str, replies: &[&str]) -> Vec<&'static str> {
    TITLES.iter().filter(|t| verdict(t.0, text, replies, false) == Some(true)).map(|t| t.0).collect()
}

#[test]
fn a_message_that_names_the_session_closes_it_and_no_other() {
    for (text, want) in [
        ("close the iot lead", &["ses_iot00000"][..]),
        ("Close Iot lead r2.", &["ses_iot00000"]),
        ("ok now clsoe the iot lead pls", &["ses_iot00000"]),
        ("can you close the voice lead?", &["ses_voice000"]),
        ("the iot lead should be closed", &["ses_iot00000"]),
        ("the iot lead can go", &["ses_iot00000"]),
        ("I want the voice lead gone", &["ses_voice000"]),
        ("I don't want the vanta clips", &["ses_clips000"]),
        ("we no longer need the iot lead", &["ses_iot00000"]),
        ("cancel the vanta clips lead", &["ses_clips000"]),
        ("cancel vamta", &["ses_clips000", "ses_build3d0"]),
        ("close the iot lead, the voice lead and the vanta clips", &["ses_iot00000", "ses_voice000", "ses_clips000"]),
        ("don't close the voice lead, close the iot lead", &["ses_iot00000"]),
        ("close the integrator", &["ses_17cc3e5ed408"]),
        ("close ses_17cc3e5ed408", &["ses_17cc3e5ed408"]),
        ("lots of leads you can close, no?", &[]),
        ("drop the veraldar.org revamp", &["ses_site0000"]),
        ("Thanks. The clips are nice. The iot lead is finished, close it.", &["ses_iot00000"]),
        ("this https://host.example/session/x?id=ses_voice000 is dead, close it", &["ses_voice000"]),
        ("\"Iot lead r2 waits for the stick\" close it", &["ses_iot00000"]),
    ] {
        assert_eq!(closes(text, &[]), want, "{text}");
    }
    assert_eq!(closes("close all leads", &[]).len(), TITLES.len());
    assert_eq!(closes("stop everything", &[]).len(), TITLES.len());
}

/// The shapes of the messages on which MAIN did close a lead (11-21 … 12-27), and the ones that come near an ask.
#[test]
fn any_other_message_closes_nothing() {
    for text in [
        "Comments on /api/artifact/plan.html  Point 1: not sure it is still the case, the voice was slow this morning, maybe the release. Point 2: could work, maybe too strict. Point 3: yes, they go to build too quickly",
        "is all of it live and is veraldar.org aligned with it? run a lead to check",
        "https://host.example/api/artifact/concept.html was the closest to the goal, some bugs with the mouse. How was it made?",
        "I have not tested the full duplex voice yet and I feel it has some issues. How should we test that?",
        "it should not be on that model",
        "ask a lead to build the model picker in the role settings",
        "two brain bugs go into the next release, go",
        "why did you close the iot lead?",
        "you closed the iot lead too early",
        "did the voice lead stop?",
        "should we close the iot lead?",
        "once the voice lead is done, close it",
        "close the iot lead when the card is flashed",
        "don't close the iot lead",
        "never close the voice lead",
        "keep the iot lead open",
        "I don't want the iot lead to stop",
        "the voice is close to the goal",
        "cancel the voice lead's deploy",
        "stop asking me about the iot lead",
        "nothing on the iot lead must need my approval",
        "close the window",
        "delete the vanta clips page",
        "the voice lead stopped",
        "close it",
    ] {
        assert_eq!(closes(text, &[]), Vec::<&str>::new(), "{text}");
    }
}

#[test]
fn it_is_the_session_the_reply_before_names() {
    let one = "Iot lead r2 finished the card and waits for nothing.";
    let two = "Iot lead r2 finished the card. The voice full-duplex lead still runs its tests.";
    assert_eq!(closes("close it", &[one]), ["ses_iot00000"]);
    assert_eq!(closes("ok close that lead", &["Nothing new.", one, two]), ["ses_iot00000"], "the newest reply that names one");
    assert_eq!(closes("close it", &[two]), Vec::<&str>::new(), "two: which one is his to say");
    assert_eq!(closes("I should be able to move them, or remove them", &[one]), Vec::<&str>::new(), "a wish for the app");
    assert_eq!(closes("close them both", &[two]), ["ses_iot00000", "ses_voice000"]);
}

#[test]
fn a_yes_closes_what_main_asked_to_close() {
    let ask = "Close Iot lead r2? I suggest yes. The voice full-duplex lead goes on.";
    for yes in ["yes", "Yes.", "ok", "yep, thanks", "do it", "yes please"] {
        assert_eq!(closes(yes, &[ask]), ["ses_iot00000"], "{yes}");
    }
    for no in ["no", "yes but wait for the card", "ok and what is the voice lead doing now", "not yet"] {
        assert_eq!(closes(no, &[ask]), Vec::<&str>::new(), "{no}");
    }
    assert_eq!(closes("yes", &["Shall I ship the page?", ask]), Vec::<&str>::new(), "his yes answers the newest question");
    assert_eq!(closes("yes", &["Iot lead r2 is done. Deploy the voice full-duplex lead's branch?"]), Vec::<&str>::new());
}

#[test]
fn never_mind_drops_a_question_not_a_lead() {
    let text = "\"Iot lead r2 waits: can you plug the stick in?\" never mind";
    assert_eq!(verdict("ses_iot00000", text, &[], true), Some(true));
    assert_eq!(verdict("ses_iot00000", text, &[], false), None);
}

#[test]
fn keep_me_posted_is_no_keep() {
    assert_eq!(verdict("ses_iot00000", "keep me up to date on the iot lead", &[], false), None);
    assert_eq!(verdict("ses_iot00000", "keep the iot lead", &[], false), Some(false));
}

/// The last word counts, over his messages that no reply answered yet.
#[test]
fn an_unanswered_ask_before_this_message_counts_and_a_later_keep_takes_it_back() {
    let user = |id: &str, t: &str| json!({ "info": { "id": id, "role": "user", "meta": {} }, "parts": [{ "type": "text", "text": t }] });
    let bot = |id: &str, of: &str, t: &str, done: bool| json!({ "info": { "id": id, "role": "assistant", "parentID": of, "time": { "completed": if done { json!(1) } else { Value::Null } } }, "parts": [{ "type": "text", "text": t }] });
    let world = |ms: Vec<Value>| {
        let (mut m, k) = crate::tree::tests::sess("main", "[MAIN]", None, json!({}));
        let mut main = k;
        main.messages = ms;
        let (i, iot) = crate::tree::tests::sess("ses_iot00000", "Iot lead r2", Some("main"), json!({}));
        let map: HashMap<String, Session> = [(std::mem::take(&mut m), main), (i, iot)].into_iter().collect();
        asked(&map, "main", "ses_iot00000", false)
    };
    assert!(world(vec![user("u1", "close the iot lead"), user("u2", "and what is the weather"), bot("a2", "u2", "", false)]));
    assert!(!world(vec![user("u1", "close the iot lead"), bot("a1", "u1", "Closed.", true), user("u2", "and what is the weather"), bot("a2", "u2", "", false)]), "answered already");
    assert!(!world(vec![user("u1", "close the iot lead"), user("u2", "no, keep the iot lead"), bot("a2", "u2", "", false)]));
    assert!(!world(vec![user("u1", "close the iot lead")]), "no turn runs");
}

/// MAIN's record: every session_close of a protected session on an owner turn, with the verdict of today.
/// `CLOSE_RECORD=<file: [{id, title, text, replies, others: [[id, title]]}]> cargo test --release replay_closes -- --ignored --nocapture`
#[test]
#[ignore]
fn replay_closes() {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(std::env::var("CLOSE_RECORD").expect("CLOSE_RECORD")).unwrap()).unwrap();
    for c in v.as_array().unwrap() {
        let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
        let ids: Vec<(String, String)> = c["others"].as_array().unwrap().iter().map(|o| (s(&o[0]), s(&o[1]))).collect();
        let (id, title) = (s(&c["id"]), s(&c["title"]));
        let others: Vec<Named> = ids.iter().filter(|o| o.0 != id).map(|o| Named::new(&o.0, &o.1)).collect();
        let replies: Vec<String> = c["replies"].as_array().unwrap().iter().map(s).collect();
        let refused: Vec<String> = c["refused"].as_array().into_iter().flatten().map(s).collect();
        println!("{:?} | {title} | {}", says(&s(&c["text"]), &replies, &refused, &Named::new(&id, &title), &others, false), s(&c["text"]).chars().take(110).collect::<String>().replace('\n', " "));
    }
}
