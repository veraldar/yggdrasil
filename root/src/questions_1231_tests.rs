//! Evaluation of 12-31, route items R1231-14 … R1231-20 (18 is not in this batch): questions put to the owner that were
//! answered, settled or already told, and that the brain read as open or as new. One test per id, each red on 6a877a4a
//! but R1231-16, which R1230-3 had mended before. The repo is public: the sentences are made up and keep the shape.

use serde_json::{Value, json};

use super::ask_turn_tests::{done, got, he_says, send_to, world};
use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::ask_turn::{Kind, kind};

const HOUR: u64 = 3_600_000;
const PAGE: &str = "May I take https://bakery.example/old-menu.html off the site? It is a public page from the spring that still shows the door code. I suggest yes, and I keep a copy.";

fn pair(tag: &str, his: &[&str], card: Value) -> AppState {
    let st = tree_state(tag);
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        main.messages = his.iter().enumerate().map(|(n, t)| owner_msg(t, now_ms() - HOUR + n as u64)).collect();
        m.insert(k, main);
        let (k, mut kid) = sess("kid", "Bakery site lead", Some("main"), card);
        kid.info["agent"] = json!("lead");
        m.insert(k, kid);
    }
    st
}

/// A session that asked `q` two hours ago, and was put to him then.
fn asked(q: &str) -> Value {
    let at = now_ms() - 2 * HOUR;
    json!({ "status": "blocked", "needs": q, "needs_at": at, "asked_at": at, "updated": at, "put": { "at": at, "needs": [q] } })
}

fn to_kid(st: &AppState, message: &str) -> Out {
    send(st, "main", &json!({ "id": "kid", "message": message }))
}

fn needs(st: &AppState) -> String {
    st.sessions.lock().unwrap()["kid"].info["card"]["needs"].as_str().unwrap_or_default().to_string()
}

/// "<link> can go" answers the question about that page; a remark on the page, or another page, does not.
#[tokio::test]
async fn r1231_14_an_answer_that_holds_a_link_matches_its_question() {
    for (his, settles) in [
        ("https://bakery.example/old-menu.html can go", true),
        ("old-menu.html can be removed", false), // (which site's? the address is not the one asked about)
        ("please delete https://bakery.example/old-menu.html?v=2", true),
        ("https://bakery.example/new-menu.html can go", false),
        ("https://bakery.example/old-menu.html the letters are too small", false),
        ("https://bakery.example/old-menu.html", false),
    ] {
        let st = pair("q-14", &[his], asked(PAGE));
        let out = to_kid(&st, &format!("The owner's answer, word for word: \"{his}\" — keep the copy."));
        assert_eq!(out.ok && needs(&st).is_empty(), settles, "{his}: {}", out.output);
        done(st);
    }
}

/// The session's own question, quoted back to it beside his answer, is not put on him; made-up words still are.
#[tokio::test]
async fn r1231_15_a_question_quoted_back_is_not_his_words() {
    let q = "When the big oven is full, should the second shop bake the rolls? I suggest no.";
    for m in [
        "The owner's answer to your question (\"When the big oven is full, should the second shop bake the rolls?\"), word for word: \"no need the second shop rests then\".",
        "The owner's answer, word for word: \"no need the second shop rests then\" — to your question \"When the big oven is full, should the second shop bake the rolls?\"",
        "The owner said \"no need the second shop rests then\" to your open question: “When the big oven is full, should the second shop bake the rolls?”",
    ] {
        let st = pair("q-15", &["no need the second shop rests then"], asked(q));
        let out = to_kid(&st, m);
        assert!(out.ok && needs(&st).is_empty(), "{m}: {}", out.output);
        done(st);
    }
    for (m, put_on_him) in [
        ("The owner's answer to your question (\"When the big oven is full, should the second shop bake the rolls?\"), word for word: \"yes the second shop bakes them all\".", "yes the second shop bakes them all"),
        ("The owner's answer to your question: \"why not let both shops bake them?\"", "why not let both shops bake them?"),
        ("The owner's answer to your question: \"why not let both shops bake them?\" Set the timer to \"auto\".", "why not let both shops bake them?"),
        ("The owner asked you this question: \"should both shops bake the rolls at night?\" He said \"no need the second shop rests then\".", "should both shops bake the rolls at night?"),
    ] {
        let st = pair("q-15b", &["no need the second shop rests then"], asked(q));
        assert!(owner_attributed_spans(&without_their_question(&st, "kid", m)).iter().any(|s| s == put_on_him), "{m}");
        let out = to_kid(&st, m);
        assert!(!out.ok && out.output.starts_with("not sent"), "{m}: {}", out.output);
        done(st);
    }
}

/// A fault he reports goes to a building session, with or without "why ?" at its end; a mere question does not.
#[tokio::test]
async fn r1231_16_a_bug_report_that_ends_in_why_is_a_report() {
    let report = "I stand at the second till now and each drawer I try to open gives me \"{\"error\":\"key-refused\",\"why\":\"the till key did not match the code\"}\" why ?";
    assert_ne!(kind(report), Kind::Question);
    let st = world("q-16");
    he_says(&st, "main", report);
    let out = send_to(&st, "voice", "Report from the owner, at the second till: every drawer he tries says key-refused. Find the root cause, fix it and prove it with a test.").await;
    assert!(out.ok && got(&st, "voice").is_some(), "{}", out.output);
    he_says(&st, "main", "the till has two drawers, why ?");
    let out = send_to(&st, "voice", "Take one drawer out of the till and ship it.").await;
    assert!(!out.ok && out.output.starts_with("not sent: the user asked or wondered"), "{}", out.output);
    done(st);
}

/// "This settles my question" in a report closes the question for good, and nobody is told that it is off.
#[test]
fn r1231_17_a_report_that_settles_its_question_closes_it() {
    let after = |body: &str| {
        let mut card = asked(PAGE);
        card["deferred"] = json!({ "at": now_ms() - HOUR, "by": "[MAIN]" });
        let st = pair("q-17", &[], card);
        let mut e = json!({ "id": "e1", "at": now_ms(), "from": "kid", "title": "Bakery site lead", "status": "done", "headline": "The old menu is off the site", "summary": "", "needs": "", "relevance": "outcome", "body": body });
        take_back_question(&st, "kid", &mut e);
        keep_owner_question(&st, "kid", &mut e);
        write_card(&st, "kid", &e);
        let wake = door_wake_text(std::slice::from_ref(&e));
        let open = needs(&st);
        done(st);
        (open, wake)
    };
    for body in [
        "RESULT: the old menu is off the site.\n\nThis settles my open question about `old-menu.html`. Nothing else is waiting for the owner.",
        "The page is gone. This settles my open question.",
        "That also answers my open question about the old menu.",
        "Both pages stay. My question to the owner is answered, so nothing is waiting on them.",
    ] {
        let (open, wake) = after(body);
        assert!(open.is_empty() && !wake.contains("WITHDREW") && !wake.contains("QUESTION for the user"), "{body}: {open} {wake}");
    }
    for body in [
        "The page is ready to go.",
        "The page is gone; this settles my question.",
        "Your yes settles my question.",
        "This does not settle my question.",
        "Once the owner replies, that settles my question.",
        "My question to the oven lead is answered.",
        "The oven lead hasn't answered my question about the timer.",
        "Does this settle my question?",
        "It settles the lead's question.",
    ] {
        assert_eq!(after(body).0, PAGE, "{body}");
    }
}

/// A wake's reply that only tells again what "waits on your yes" says nothing new.
#[test]
fn r1231_19_waits_on_your_yes_is_a_repeat() {
    let st = pair("q-19", &[], asked("Shall I build the bread timer as drawn? I suggest yes."));
    let turn = |text: &str| {
        let mut m = crate::make_message("main", "user", vec![text_part("[inbox] …")]);
        m["info"]["time"] = json!({ "created": now_ms() });
        m["info"]["meta"] = json!({ "auto": true, "internal": true, "wake": true });
        let id = m["info"]["id"].as_str().unwrap().to_string();
        with_session(&st, "main", |s| s.messages.push(m));
        crate::door_asks::re_asked(&st, "main", &id, text).map(|r| r.left)
    };
    for again in [
        "Still waiting on your yes: the bread timer as drawn.",
        "It waits on your yes to build the bread timer as drawn (the old one stays either way).",
        "Two asks still wait on your word: the bread timer as drawn.",
        "Waiting for your answer — build the bread timer as drawn.",
        "Still waiting on your one-word yes: the bread timer as drawn.",
    ] {
        assert_eq!(turn(&format!("The ovens are clean.\n\n{again}")).as_deref(), Some("The ovens are clean."), "{again}");
    }
    for news in [
        "The bread timer was built on your yes of this morning.",
        "Nothing waits on your yes: the bread timer as drawn is live.",
        "Waiting on your yes: a new sign for the door of the second shop.",
        "The ovens wait for your bread timer.",
        "It waits on your yes to paint the sign of the second shop.",
    ] {
        assert_eq!(turn(&format!("The ovens are clean.\n\n{news}")), None, "{news}");
    }
    done(st);
}

/// The line a report leaves in his next message says where it stands, so a warning in it reaches MAIN.
#[test]
fn r1231_20_a_report_folded_into_his_message_keeps_its_warning() {
    let warning = "Tell the owner first: please don't wipe the board in the second shop yet, the wipe erases the orders.";
    let ev = |extra: Value| {
        let mut e = json!({ "id": "e1", "at": now_ms(), "from": "kid", "title": "Bakery site lead", "status": "blocked", "headline": "RESULT: both drawings are on one page. …", "news": "both drawings are on one page.",
            "summary": format!("RESULT: both drawings are on one page. {warning} Two orders were lost today."), "needs": PAGE, "relevance": "needs_you", "asked_apart": true, "links": ["/api/artifact/drawings.html"], "delivered": false });
        for (k, v) in extra.as_object().unwrap() {
            e[k] = v.clone();
        }
        e
    };
    let st = pair("q-20", &[], asked(PAGE));
    with_session(&st, "main", |s| s.inbox.push(ev(json!({}))));
    let peek = peek_owner_inbox_lines(&st, "main");
    let (lines, ids, _) = owner_inbox_take(&st, "main");
    assert!(lines.len() == 1 && lines[0].contains(warning) && lines[0].contains("already put to the user"), "{lines:?}");
    assert!(!lines[0].contains("result:") && !lines[0].contains('\n'), "said once, on one line: {lines:?}");
    assert_eq!((peek, ids), (lines, vec!["e1".to_string()]));
    done(st);
    // nothing to add: a state that is the headline, one he was told before
    assert!(!inbox_line(&ev(json!({ "summary": "both drawings are on one page" }))).contains("state:"));
    assert!(!inbox_line(&ev(json!({ "told_before": true }))).contains("state:"));
}
