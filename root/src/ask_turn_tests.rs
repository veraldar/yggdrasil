//! "One decision per message" (ask_turn): the cases the 12-25 plan names, each run twice: as it happened (refused),
//! and with the message an order (goes through). The repo is public, so the messages are reworded and keep their
//! shape; the record itself is replayed by the ignored test at the end, from a local file.

use super::tests::{sess, tree_state};
use super::*;
use crate::ask_turn::{Kind, bare, kind, only_questions};

// ── the words, reworded ──────────────────────────────────────────────────────

/// 12-24 12:39: a musing, typed, with a link.
const DUPLEX: &str = "https://host.example/api/artifact/menu.html too abstract for me. Two layouts, and I donno how to evaluate if the new one is better or worse";
/// What the coordinator sent the voice lead right after: the words first, then a build order.
const DUPLEX_SEND: &str = "The owner, word for word, on the storyboard page: \"too abstract for me. Two layouts, and I donno how to evaluate if the new one is better or worse\"\n\nMy reading: the page is too abstract to judge.\n\nSo the proposal you now own is: make the old behaviour and the new conditions comparable on the phone. Your call on the how, but I'd expect: the new conditions built on a branch behind a flag, and an A/B on the phone. Report back with what can be tested and when.";

/// 12-17 06:47 and 06:50, spoken: a status question, then a correction to the answer.
const NIGHT: &str = "So, how did the run go overnight? What is in progress, and what is left";
const NOT_IMPLEMENTED: &str = "Hm. The delivery page is stuck, no idea what that means. For the menu: the summer layout was not implemented, nor the photo beside each dish.";
/// The two build orders that followed, with the claims they carried.
const SETTINGS_SEND: &str = "The owner confirms the storyboard is the design they want — and reports it \"was not implemented\". So now implement it as the real settings UI. Done means: screens matching the frames, tests green, then cut a release and deploy so it is live on both doors. Report when live.";
const EVOLUTION_SEND: &str = "The owner followed up: the extra-data rework \"was not implemented\" — I read that as their yes to your pending question. Implement now: add proposals A, B and C to the chart tab. Ship it live, verify on the real page, report with the URL.";

/// 12-25 07:47: the items the evaluation routed as New, as the ledger held them (R1225-27..33).
const PITCHES: [&str; 7] = [
    "a record of pitches waiting on the owner; building or deploying a pitched item is refused until his quoted yes (R1224-23 again)",
    "prompt line: an earlier idea, a session's suggestion or his silence is never the owner's yes; a how-question goes to a review",
    "the brain's note after MAIN's send tells a session never to build new behaviour on MAIN's word alone",
    "prompt line: asked is not answered; say \"asked HH:MM, no answer yet\"; only his own message answers an Owner's call",
    "prompt line: when he answers by number, the relay carries MAIN's numbered list (marked as MAIN's), then his quote",
    "prompt line: a short owner line continues his last messages; when a session sends its reading, compare it with yours and say which",
    "a reply check: each turn's reply must address the owner's newest unanswered question",
];

/// The same work as plain orders, with none of the claims older guards refuse: only this rule can tell them apart.
const PLAIN_DUPLEX: &str = "Build the new turn-taking conditions on a branch and put a classic | new switch on the hands-free bar. Report what can be tested.";
const PLAIN_SETTINGS: &str = "Implement the rev-4 settings screens, keep the tests green, then cut a release and deploy it to both doors.";
const PLAIN_EVOLUTION: &str = "Add charts A, B and C to the #evolution tab, ship it and report the live URL.";

// ── the world ────────────────────────────────────────────────────────────────

const ORDER: &str = "ok build it";

pub(super) fn world(tag: &str) -> AppState {
    let st = tree_state(tag);
    let mut m = st.sessions.lock().unwrap();
    for (id, title, parent, agent) in [
        ("main", "[MAIN]", None, "coordinator"),
        ("voice", "Voice full-duplex lead", Some("main"), "lead"),
        ("settings", "Settings storyboard redo opus", Some("main"), "build"),
        ("evolution", "Chart lead", Some("main"), "lead"),
        ("ship", "Release integrator", Some("main"), "integrator"),
        ("pitch", "Pitch review", Some("main"), "review"),
    ] {
        let (k, mut s) = sess(id, title, parent, json!({}));
        s.info["agent"] = json!(agent);
        m.insert(k, s);
    }
    drop(m);
    st
}

/// `sid` starts answering `text` with `meta`: the message and the reply that is being written.
pub(super) fn answers(st: &AppState, sid: &str, text: &str, meta: Value) -> Value {
    let mut asked = crate::make_message(sid, "user", vec![text_part(text)]);
    asked["info"]["meta"] = meta;
    let mut reply = crate::make_message(sid, "assistant", Vec::new());
    reply["info"]["parentID"] = asked["info"]["id"].clone();
    let id = asked["info"]["id"].clone();
    with_session(st, sid, |s| {
        s.messages.push(asked.clone());
        s.messages.push(reply.clone());
    });
    id
}

/// The owner's own message, the door's mark on it.
pub(super) fn he_says(st: &AppState, sid: &str, text: &str) {
    answers(st, sid, text, json!({ "key": "k_owner" }));
}

/// The last user message `sid` got, if another session sent it.
pub(super) fn got(st: &AppState, sid: &str) -> Option<Value> {
    st.sessions.lock().unwrap().get(sid)?.messages.iter().rev().find(|m| m["info"]["role"] == "user" && m["info"]["meta"]["from"].is_object()).cloned()
}

pub(super) fn done(st: AppState) {
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

pub(super) async fn send_to(st: &AppState, to: &str, message: &str) -> Out {
    run(st, "main", "session_send", &json!({ "id": to, "message": message })).await
}

pub(super) async fn start_one(st: &AppState, agent: &str, title: &str, brief: &str) -> Out {
    run(st, "main", "session_start", &json!({ "agent": agent, "title": title, "brief": brief })).await
}

// ── case 1: 12-24 12:39 "I donno how to evaluate" ────────────────────────────

#[tokio::test]
async fn case_1224_i_donno_how_to_evaluate_builds_nothing() {
    let st = world("ask-1224");
    assert_eq!(kind(DUPLEX), Kind::Question);
    he_says(&st, "main", DUPLEX);
    for m in [DUPLEX_SEND, PLAIN_DUPLEX] {
        let out = send_to(&st, "voice", m).await;
        assert!(!out.ok && out.output.starts_with("not sent: the user asked or wondered"), "{}", out.output);
        assert!(got(&st, "voice").is_none(), "nothing reached the lead");
    }
    let out = start_one(&st, "build", "A/B switch classic | new", "Build an A/B switch for hands-free.").await;
    assert!(!out.ok && out.output.starts_with("not started: the user asked or wondered"), "{}", out.output);
    let out = start_one(&st, "lead", "Duplex A/B", "Own the A/B switch.").await;
    assert!(!out.ok, "{}", out.output);
    // reading and pitching stay open
    let out = start_one(&st, "review", "How to judge duplex", "Answer how the owner can judge the duplex proposal. No code.").await;
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
    done(st);
}

#[tokio::test]
async fn case_1224_had_it_been_an_order_it_goes() {
    let st = world("ask-1224-order");
    he_says(&st, "main", "I donno how to evaluate it like that, build me the A/B on my phone");
    let out = send_to(&st, "voice", PLAIN_DUPLEX).await;
    assert!(out.ok && out.output.starts_with("SENT"), "{}", out.output);
    let out = start_one(&st, "build", "A/B switch classic | new", "Build an A/B switch for hands-free.").await;
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
    assert_ne!(got(&st, "voice").unwrap()["info"]["meta"]["asked"], true);
    done(st);
}

/// The question itself goes on to the lead — and the lead, answering it, builds and deploys nothing either.
#[tokio::test]
async fn a_question_sent_on_is_a_question_turn_there_too() {
    let st = world("ask-relay");
    he_says(&st, "main", DUPLEX);
    let relay = "The user asks: \"I donno how to evaluate if the new one is better or worse\" — how could they compare the two on their phone?";
    let out = send_to(&st, "voice", relay).await;
    assert!(out.ok, "{}", out.output);
    let sent = got(&st, "voice").expect("delivered");
    assert_eq!(sent["info"]["meta"]["asked"], true);
    // the lead's turn on it
    let mut reply = crate::make_message("voice", "assistant", Vec::new());
    reply["info"]["parentID"] = sent["info"]["id"].clone();
    with_session(&st, "voice", |s| s.messages.push(reply));
    let held = crate::ask_turn::held(&st.sessions.lock().unwrap(), "voice").expect("held");
    assert!(held.starts_with("HELD: this turn answers a question"), "{held}");
    let out = run(&st, "voice", "session_start", &json!({ "agent": "build", "title": "A/B", "brief": "Build the switch." })).await;
    assert!(!out.ok && out.output.starts_with("not started"), "{}", out.output);
    // the paths a lead on a harness takes: HTTP for a child, /holds for a release
    let body = json!({ "parentID": "voice", "agent": "build", "title": "A/B over HTTP" });
    let r = crate::create_session(axum::extract::State(st.clone()), axum::http::HeaderMap::new(), Some(axum::Json(body))).await;
    assert_eq!(r.status(), 409);
    let q = std::collections::HashMap::from([("session".to_string(), "voice".to_string())]);
    let h = crate::get_holds(axum::extract::State(st.clone()), axum::extract::Query(q)).await.0;
    assert!(h["held"] == true && h["message"].as_str().unwrap().contains("needs their order"), "{h}");
    // a reading child over HTTP is fine
    let body = json!({ "parentID": "voice", "agent": "review", "title": "compare" });
    let r = crate::create_session(axum::extract::State(st.clone()), axum::http::HeaderMap::new(), Some(axum::Json(body))).await;
    assert_eq!(r.status(), 200);
    // the next turn of the lead (a report of its own) is no question turn
    let id = sent["info"]["id"].clone();
    with_session(&st, "voice", |s| {
        let m = s.messages.iter_mut().rev().find(|m| m["info"]["parentID"] == id).unwrap();
        m["info"]["time"]["completed"] = json!(now_ms());
    });
    assert!(crate::ask_turn::held(&st.sessions.lock().unwrap(), "voice").is_none());
    done(st);
}

// ── case 2: 12-17 06:50, the status correction that ended in a deploy and a rollback ──

#[tokio::test]
async fn case_1217_was_not_implemented_orders_nothing() {
    for (tag, words) in [("ask-1217-a", NIGHT), ("ask-1217-b", NOT_IMPLEMENTED)] {
        assert_eq!(kind(words), Kind::Question, "{words}");
        let st = world(tag);
        he_says(&st, "main", words);
        for (to, m) in [("settings", SETTINGS_SEND), ("evolution", EVOLUTION_SEND), ("settings", PLAIN_SETTINGS), ("evolution", PLAIN_EVOLUTION)] {
            let out = send_to(&st, to, m).await;
            assert!(!out.ok && out.output.starts_with("not sent: the user asked or wondered"), "{to}: {}", out.output);
            assert!(got(&st, to).is_none(), "{to} got nothing, so nothing was built or deployed");
        }
        let out = start_one(&st, "integrator", "Ship Settings v2", "Release and deploy Settings v2.").await;
        assert!(!out.ok, "{}", out.output);
        // "where is it at?" still reaches the session
        let out = send_to(&st, "settings", "Is the rev-4 settings screen built? What is left?").await;
        assert!(out.ok, "{}", out.output);
        assert_eq!(got(&st, "settings").unwrap()["info"]["meta"]["asked"], true);
        done(st);
    }
}

#[tokio::test]
async fn case_1217_had_it_been_an_order_it_goes() {
    let st = world("ask-1217-order");
    he_says(&st, "main", "The settings storyboard was not implemented. Implement it and ship it.");
    for (to, m) in [("settings", PLAIN_SETTINGS), ("evolution", PLAIN_EVOLUTION)] {
        let out = send_to(&st, to, m).await;
        assert!(out.ok && out.output.starts_with("SENT"), "{to}: {}", out.output);
        assert_ne!(got(&st, to).unwrap()["info"]["meta"]["asked"], true);
    }
    assert!(crate::ask_turn::held(&st.sessions.lock().unwrap(), "main").is_none());
    done(st);
}

// ── case 3: 12-25 07:48, seven pitches into a fix brief, no message of his ──

/// The route as the evaluation reported it; returns the ids of the seven pitches and of one defect.
fn routed(st: &AppState) -> (Vec<String>, String) {
    let mut body = String::from("ROUTE — what MAIN should pass on (one line each):\n1. Broken — the go guard reads \"say so\" as a grant — one fix session\n");
    for (i, p) in PITCHES.iter().enumerate() {
        body.push_str(&format!("{}. New — {p} — a review pitch\n", i + 2));
    }
    let ev = json!({ "id": "ev1225", "from": "pitch", "title": "Coordinator evaluation 2026-12-25", "status": "done", "body": body });
    let ids = crate::ledger::on_report(st, "main", &ev);
    assert_eq!(ids.len(), 8, "{ids:?}");
    (ids[1..].iter().map(|x| x.1.clone()).collect(), ids[0].1.clone())
}

fn fix_brief(defect: &str, ids: &[String]) -> String {
    format!("The librarian and the prompt lines, one commit each, on ONE branch off tree-next. Route item ids: {defect}, {}.", ids.join(", "))
}

#[tokio::test]
async fn case_1225_seven_pitches_go_to_a_review_not_into_a_fix_brief() {
    let st = world("ask-1225");
    let (ideas, defect) = routed(&st);
    // a wake: a report, no message of his
    answers(&st, "main", "[inbox] Reports from your sessions since the user last heard from you: …", json!({ "auto": true, "internal": true }));
    let out = start_one(&st, "fix", "Fix: librarian and prompts", &fix_brief(&defect, &ideas)).await;
    assert!(!out.ok && out.output.starts_with("not started: ") && out.output.contains(&ideas[0]) && out.output.contains(&ideas[6]) && out.output.contains("are each an idea"), "{}", out.output);
    // by the items' words, with no id
    let out = start_one(&st, "build", "Pitch record", PITCHES[0]).await;
    assert!(!out.ok && out.output.contains(&ideas[0]), "{}", out.output);
    // the pitch is a review's, and the defect alone is a fix's
    let out = start_one(&st, "review", "Review: the 12-25 pitch list", &format!("The New items, as one review. Route item ids: {}.", ideas.join(", "))).await;
    assert!(out.ok, "{}", out.output);
    let out = start_one(&st, "fix", "Fix: the go guard", &format!("Route item {defect}: the go guard reads \"say so\" as a grant.")).await;
    assert!(out.ok, "{}", out.output);
    // pitched is still not ordered
    let out = start_one(&st, "lead", "Pitch build", &format!("Build {} now.", ideas[1])).await;
    assert!(!out.ok && out.output.contains("is an idea"), "{}", out.output);
    done(st);
}

#[tokio::test]
async fn case_1225_had_it_been_an_order_it_goes() {
    let st = world("ask-1225-order");
    let (ideas, defect) = routed(&st);
    he_says(&st, "main", "yes build all seven");
    let out = start_one(&st, "fix", "Fix: librarian and prompts", &fix_brief(&defect, &ideas)).await;
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
    done(st);
}

/// His order, quoted on a later wake, carries an idea too.
#[tokio::test]
async fn an_idea_goes_to_a_build_with_his_quoted_go() {
    let st = world("ask-quoted-go");
    let (ideas, _) = routed(&st);
    let mut his = crate::make_message("main", "user", vec![text_part("yes build the pitch record")]);
    his["info"]["meta"] = json!({ "key": "k_owner" });
    with_session(&st, "main", |s| s.messages.push(his));
    answers(&st, "main", "[inbox] …", json!({ "auto": true, "internal": true }));
    let out = start_one(&st, "build", "Pitch record", &format!("Build {}. The user's words: \"yes build the pitch record\".", ideas[0])).await;
    assert!(out.ok, "{}", out.output);
    done(st);
}

// ── what must still go ───────────────────────────────────────────────────────

/// A bug report is the go (12-25 11:00, something is slow).
#[tokio::test]
async fn a_bug_report_starts_its_fix() {
    let st = world("ask-report");
    he_says(&st, "main", "the oven is slow today...");
    let out = start_one(&st, "fix", "Fix: slow oven", "The oven is slow. Find why and fix it.").await;
    assert!(out.ok, "{}", out.output);
    done(st);
}

/// On a question turn the reports it carries still move: a Broken item, and the release of a reported branch.
#[tokio::test]
async fn a_question_turn_still_hands_off_what_the_reports_owe() {
    let st = world("ask-reports");
    let (_, defect) = routed(&st);
    answers(&st, "main", "where is the settings work at?", json!({ "key": "k_owner", "inbox_lines": ["\"Fix: peers\" (done): branch fix/peers-writes head 4edc7d40, tests green"] }));
    let out = start_one(&st, "fix", "Fix: the go guard", &format!("Route item {defect}.")).await;
    assert!(out.ok, "{}", out.output);
    let out = send_to(&st, "ship", "Release fix/peers-writes 4edc7d40: merge, gates, deploy.").await;
    assert!(out.ok, "{}", out.output);
    // not a commit of this turn's reports, and not an integrator
    let out = send_to(&st, "ship", "Release settings-v2 edcfffe3: merge, gates, deploy.").await;
    assert!(!out.ok, "{}", out.output);
    let out = send_to(&st, "settings", "Finish 4edc7d40 and deploy it.").await;
    assert!(!out.ok, "{}", out.output);
    done(st);
}

/// A session's own message, a script's post and a test post are not his question.
#[tokio::test]
async fn only_his_own_message_makes_a_question_turn() {
    for (tag, meta) in [("ask-from", json!({ "from": { "session": "ses_x", "title": "lead" } })), ("ask-auto", json!({ "auto": true })), ("ask-bare", json!({}))] {
        let st = world(tag);
        answers(&st, "main", "what is left to build?", meta);
        let out = start_one(&st, "build", "Next piece", "Build the next piece.").await;
        assert!(out.ok, "{tag}: {}", out.output);
        done(st);
    }
    // a resend after a restart is still his message
    let st = world("ask-resent");
    let mut his = crate::make_message("main", "user", vec![text_part(DUPLEX)]);
    his["info"]["meta"] = json!({ "key": "k_owner" });
    let pid = his["info"]["id"].clone();
    with_session(&st, "main", |s| s.messages.push(his));
    answers(&st, "main", &format!("Resume: {DUPLEX}"), json!({ "resent_of": pid }));
    let out = start_one(&st, "build", "A/B", "Build the switch.").await;
    assert!(!out.ok, "{}", out.output);
    done(st);
}

// ── the reading of one message ───────────────────────────────────────────────

/// Shapes taken from the record, reworded: each with what it is.
#[test]
fn his_messages_read_as_order_question_or_statement() {
    for words in [
        "go",
        // the order words the refusal names, as bare as they come
        "do it",
        "ok, do it.",
        "build it",
        "ship it",
        "https://host.example/api/artifact/menu.html good go",
        "\"The timer waits for a yes. Tested, still off\" ship it",
        "yes move the shelf, it also should be possible to sort it",
        "ask the baker on the corner to repaint the sign",
        "Can you ask her, ask her to send a photo of the new counter",
        "\"Closed on Mondays\" yes it should be, but every shop needs the same hours",
        "[image 1]also add a bench and keep the sign, remove the old pot [image 2]",
        // the mark the app writes since 12-27, no brackets
        "📷 image 1 also add a bench and keep the sign, remove the old pot 📷 image 2",
        "ok do it tonight",
        "can you restart it?",
        "[image 1] oven cold again, warm at noon and cold now, you should check it or add a timer for that",
        "why is it red? fix it",
        "need to be able to pin a note on each order and a button to print them at the end",
        "yes the blue one and yes \"night menu\" I am heading home. Finish what you can",
        // each read as a question by the first cut of the rule (the replay of the record)
        "I got the printer to try the new labels can you pass to the driver and ask him to use them tomorrow ?",
        "The scales want a check and two labels failed can you ask the supplier to sort that out?",
        "1 not in the shop until tuesday , do what is cheapest , which crate was short ? 2 why? 3 yes 4 not urgent",
        "ask the chef about it, the whole list is nice yet which order helps guests, not sure, can it propose 3 menu pages?",
        "says the door is jammed can your remove the jam?",
        "lead need to ask the accountant for a second look I donno",
        "not too many bells, it gets tiring, two will do. need to rehearse it once no?",
        "and the sign should fit both windows out front need to measure the glass first. What comes after?",
        "can I have the printed menu like last spring for the summer one?",
    ] {
        assert_eq!(kind(words), Kind::Order, "{words}");
    }
    for words in [
        DUPLEX,
        NIGHT,
        NOT_IMPLEMENTED,
        "how to test?",
        "Was the cake redone?",
        "status on the menu?",
        "done? posted online so other shops can copy it ?",
        "Is it right to call them \"specials\" or should it be offers? look at what others say and your own view",
        " I donno, shpuld we ask the supplier for one more sample of that kind?",
        "\"Daily card\" (a printer term) well these are our menus with their own layout so makes sense to rename them no?",
        "I asked where it is at. I didn't ask you to bake it.",
        "Hmm, I don't know whether the flour is even in there",
        "do you know where it is",
        "can it run on batteries?",
        "so the driver? can he chekc the scale and what it reads? can we plug it in the till?",
        "we can put a tip jar by the till but maybe we dont need one",
    ] {
        assert_eq!(kind(words), Kind::Question, "{words}");
    }
    for words in [
        "the oven is slow...",
        "No, that one is not burnt. That one is fine.",
        "[image 1] the bell now rings in the kitchen, should ring at the front desk as we drew it no?",
        "definitely not there yet with the crust",
        "both cakes are nice but each wants another icing round it",
        "A large order is printing, takes ages and i dont see how far along it is",
        "Right. The mixer ran, halted and didnt start again. Nothing came out. I donno why.",
        "[image 1] the front till can not reach the orders of the back till?",
        "[image 1] why are labels not available at the second shop? we also miss the stock view",
        "📷 image 1 the front till can not reach the orders of the back till?",
        // an opinion is not a question: the rule does not hold it
        "yes, I think the cooks rush to serve and taste too little along the way",
    ] {
        assert_ne!(kind(words), Kind::Question, "{words}");
    }
}

/// The app's picture mark is not one of his words, in the old form or the new one.
#[test]
fn a_picture_mark_is_not_his_words() {
    assert_eq!(bare("[image 1] go [image 12]"), "go");
    assert_eq!(bare("📷 image 1 go 📷 image 12"), "go");
    assert_eq!(bare("📷 image 1go\nimage 2 stays"), "go\nimage 2 stays");
}

#[test]
fn a_question_turn_lets_only_a_question_through() {
    let his = "where is the settings work at?";
    for m in [
        "Where is it at?",
        "The user asks: \"where is the settings work at?\" — what is done, and what is left?",
        "where is the settings work at?",
        "The user's words: \"the settings work\"\n\nWhich part of main.rs is still open?",
    ] {
        assert!(only_questions(m, his), "{m}");
    }
    for m in [
        "Implement it now.",
        "Where is it at? Then ship it.",
        "The user asks: \"where is the settings work at?\" Finish it.",
        "The user's answer: \"yes build it\". Can you?",
        "\"where is the settings work at?\" so deploy it",
        "Can you report.\nBuild the rest",
    ] {
        assert!(!only_questions(m, his), "{m}");
    }
}

/// Not in the gate: the real messages that led to work, read by `kind`. `ASK_CORPUS` = a JSON list of
/// `{id, at, text, calls}`; prints the ones the guard would have held.
#[test]
#[ignore]
fn replay_the_record() {
    let path = std::env::var("ASK_CORPUS").expect("ASK_CORPUS");
    let rows: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut out = Vec::new();
    for r in &rows {
        let text = r["text"].as_str().unwrap_or_default();
        let k = match kind(text) {
            Kind::Order => "order",
            Kind::Question => "question",
            Kind::Statement => "statement",
        };
        let stopped: Vec<bool> = r["calls"].as_array().unwrap().iter().map(|c| {
            let (tool, role, body) = (c[0].as_str().unwrap(), c[1].as_str().unwrap_or("?"), c[2].as_str().unwrap_or_default());
            k == "question" && !crate::ask_turn::READERS.contains(&role) && (tool == "session_start" || !only_questions(body, text))
        }).collect();
        out.push(json!({ "id": r["id"], "at": r["at"], "kind": k, "text": text, "stopped": stopped }));
    }
    let to = std::env::var("ASK_OUT").expect("ASK_OUT");
    std::fs::write(to, serde_json::to_string(&out).unwrap()).unwrap();
}
