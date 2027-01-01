//! Evaluation of 01-01, route items R0101-21 … R0101-26: the owner's answers were not recognised, and the same questions were
//! put to them again all night. One test per id, each red on 6a877a4a. The repo is public: his messages are made up and
//! keep the shape of the real ones.

use axum::extract::{Path, Query, State};
use serde_json::{Value, json};

use super::ask_turn_tests::{done, got, he_says, send_to, world};
use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::claim_guard_tests::{says, scripted};

const MIN: u64 = 60_000;
const HOUR: u64 = 60 * MIN;

/// What the app sends when he answers under the points of a page.
const COMMENTS: &str = "Comments on /api/artifact/bakery-questions.html\n\nPoint 1 (changed): can not before sunday, not at the shop\n\nPoint 2 (changed): yes\n\nPoint 3: old oven goes once the new one works\n\nPoint 4: yes\n\nPoint 5: still too many lamps for me, I donno\n\nPoint 6: yes\n\nPoint 7: no keep it simple\n\nPoint 8: yes";
const POINTS: [&str; 8] = [
    "Will you carry the old mixer to the cellar?",
    "Shall the menu show the prices of last season?",
    "Do you still want the old oven?",
    "May a cake that sold out come back by itself the next day?",
    "Is this the lamp plan for the front window?",
    "Shall the baker&#39;s bell ring after ten minutes?",
    "Shall every drawer get a label of its own?",
    "Shall we turn on the <a href=\"/api/artifact/lock.html\">night lock</a> at the flour store?",
];
const LOCK: &str = "May I turn on the night lock for the flour store's back door? I suggest yes.";

fn page() -> String {
    let points: String = POINTS.iter().enumerate().map(|(n, q)| format!("<section class=\"q\" data-comment=\"{0}\" data-comment-to=\"main\"><b>{0}</b><p>{q}</p><p>[yes] It is off now.</p></section>\n", n + 1)).collect();
    format!("<!doctype html><main>{points}</main>")
}

/// MAIN and one lead with `card`; `his` = the owner's messages in MAIN's record.
fn pair(tag: &str, his: &[(&str, u64)], card: Value) -> AppState {
    let st = tree_state(tag);
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        main.messages = his.iter().map(|(t, at)| owner_msg(t, *at)).collect();
        m.insert(k, main);
        let (k, mut kid) = sess("kid", "Shop keys lead", Some("main"), card);
        kid.info["agent"] = json!("lead");
        m.insert(k, kid);
    }
    st
}

fn card(st: &AppState) -> Value {
    st.sessions.lock().unwrap()["kid"].info["card"].clone()
}

fn to_kid(st: &AppState, message: &str) -> Out {
    send(st, "main", &json!({ "id": "kid", "message": message }))
}

/// A report of the lead's, as it is filed.
fn report(st: &AppState, needs: &str) {
    write_card(st, "kid", &json!({ "status": if needs.is_empty() { "done" } else { "blocked" }, "headline": "h", "summary": "s", "needs": needs }));
}

fn said(role: &str, text: &str, at: u64, meta: Value) -> Value {
    let mut m = crate::make_message("main", role, vec![text_part(text)]);
    m["info"]["time"] = json!({ "created": at, "completed": at });
    m["info"]["meta"] = meta;
    m
}

/// "Point 8: yes" is his, and it answers what point 8 of that page asked, also after the page was written anew.
#[tokio::test]
async fn r0101_21_an_answer_by_point_number_is_his_and_settles_its_question() {
    let his = vec![owner_msg(COMMENTS, 5_000)];
    for q in ["Point 8: yes", "8: yes", "Point 7: no keep it simple", "Point 1: can not before sunday, not at the shop", "Point 2: yes"] {
        assert!(owner_wrote(&his, &format!("\"{q}\""), 1_000), "{q}");
    }
    assert!(owner_said_exactly(&his, "Point 8: yes", 1_000), "so `route_answered` takes it as well");
    for q in ["Point 8: no", "Point 7: yes", "Point 5: yes", "Point 9: yes", "8: yes, and the front door"] {
        assert!(!owner_wrote(&his, &format!("\"{q}\""), 1_000), "{q}");
    }
    // the same words under two numbers: the number named is the one meant
    let same = vec![owner_msg("1 no 2 later 3 yes do it now 4 no 5 yes do it now", 5_000), owner_msg("Point 1: no\nPoint 2: later\nPoint 3: yes do it now\nPoint 4: no\nPoint 5: yes do it now", 6_000)];
    assert_eq!(quote_hit(&same, "\"Point 5: yes do it now\"", 5_500), Some(QuoteHit::Item { owner_at: 1, n: 5 }));
    assert_eq!(numbered_texts(COMMENTS).unwrap()[7], "yes");

    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("noted")]);
    let dir = m.st.data_dir.join("artifacts");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("bakery-questions.html"), page()).unwrap();
    let asks = |title: &str| {
        let kid = m.session(title, "lead", Some(&main));
        let at = now_ms() - HOUR;
        with_session(&m.st, &kid, |s| s.info["card"] = json!({ "status": "blocked", "needs": LOCK, "needs_at": at, "asked_at": at, "updated": at }));
        kid
    };
    let post = async |text: &str| {
        let body = serde_json::from_value(json!({ "parts": [{ "type": "text", "text": text }], "meta": { "key": crate::new_id("k") } })).unwrap();
        crate::post_message(State(m.st.clone()), Path(main.clone()), Query(HashMap::new()), crate::door::test_headers(), axum::Json(body)).await
    };
    post(COMMENTS).await;
    std::fs::write(dir.join("bakery-questions.html"), "<!doctype html><main>All answered.</main>").unwrap();
    let kid = asks("Shop keys lead");
    for (quote, settles) in [("Point 6: yes", false), ("Point 7: no keep it simple", false), ("Point 8: yes", true)] {
        let out = send(&m.st, &main, &json!({ "id": kid, "message": format!("The owner's answer, word for word: \"{quote}\"") }));
        assert_eq!(out.ok && !out.output.contains("QUESTION for the user"), settles, "{quote}: {}", out.output);
    }
    // one tap on a page with lettered points (MAIN's turn on the first message is over)
    let replies = || m.st.sessions.lock().unwrap()[&main].messages.iter().filter(|x| x["info"]["role"] == "assistant" && x["info"]["time"]["completed"].is_number()).count();
    for _ in 0..200 {
        if replies() > 0 && m.st.running.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    m.set(vec![says("noted")]);
    std::fs::write(dir.join("bakery-questions.html"), page().replace("data-comment=\"8\"", "data-comment=\"A1\"")).unwrap();
    post("Comments on /api/artifact/bakery-questions.html\n\nPoint A1: yes\n\nPoint 6: yes").await;
    assert!(owner_wrote(&m.st.sessions.lock().unwrap()[&main].messages, "\"Point A1: yes\"", 0));
    let kid = asks("Shop keys lead two");
    for (quote, settles) in [("Point 6: yes", false), ("Point A1: yes", true)] {
        let out = send(&m.st, &main, &json!({ "id": kid, "message": format!("The owner's answer, word for word: \"{quote}\"") }));
        assert_eq!(out.ok && !out.output.contains("QUESTION for the user"), settles, "{quote}: {}", out.output);
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A question he was given before another one took its place on the card is "asked", with its time, on the card too.
#[tokio::test]
async fn r0101_22_a_question_already_put_has_its_time_on_the_card() {
    let t = now_ms() - 4 * HOUR;
    let ev = |id: &str, at: u64, delivered: bool| json!({ "id": id, "at": at, "from": "kid", "title": "Shop keys lead", "status": "blocked", "headline": "h", "needs": LOCK, "relevance": "needs_you", "delivered": delivered });
    let setup = |tag: &str, reply: &str| {
        let st = pair(tag, &[], json!({ "status": "blocked", "needs": LOCK, "needs_at": now_ms(), "updated": now_ms(), "put": { "at": t + HOUR, "needs": ["Is this the lamp plan for the front window? I suggest yes."] } }));
        let mut s = st.sessions.lock().unwrap();
        let main = s.get_mut("main").unwrap();
        main.messages = vec![said("user", "[inbox] …", t, json!({ "auto": true, "internal": true, "events": ["e1"] })), said("assistant", reply, t + MIN, json!({}))];
        main.messages[1]["info"]["parentID"] = main.messages[0]["info"]["id"].clone();
        main.inbox = vec![ev("e1", t, true), ev("e2", now_ms() - MIN, true)];
        drop(s);
        st
    };
    let wake = |st: &AppState| {
        let mut evs = vec![ev("e2", now_ms() - MIN, true)];
        mark_repeat_asks(st, "main", &mut evs);
        defer_put_stamps(st, &evs);
        evs.remove(0)
    };
    let line = format!("Waiting on you — **Shop keys lead**: {LOCK}");
    let st = setup("oa-22", &line);
    let e = wake(&st);
    assert_eq!((e["asked_before"].clone(), e["asked_at"].as_u64()), (json!(true), Some(t + MIN)), "{e}");
    assert_eq!(card(&st)["asked_at"].as_u64(), Some(t + MIN), "{}", card(&st));
    assert_eq!(crate::door_asks::held_questions(&st, "main")[0].asked_at, Some(t + MIN), "the line of open questions no longer says \"not put to them yet\"");
    // so a wake's reply that asks it again loses that line
    let again = said("user", "[inbox] …", now_ms(), json!({ "auto": true, "internal": true, "wake": true }));
    let id = again["info"]["id"].as_str().unwrap().to_string();
    with_session(&st, "main", |s| s.messages.push(again));
    let left = crate::door_asks::re_asked(&st, "main", &id, &line).map(|r| r.left);
    assert_eq!(left.as_deref(), Some(""));
    done(st);
    // a reply that never asked it: it was not put, and goes out now
    let st = setup("oa-22b", "The lamp plan is ready.");
    let e = wake(&st);
    assert!(is_new_ask(&e) && card(&st)["asked_at"].is_null(), "{e} {}", card(&st));
    done(st);
    // his answer reached the session since: the time he was given the older question is not this one's
    let st = setup("oa-22c", &line);
    with_session(&st, "main", |s| s.messages.push(owner_msg("yes, turn on the night lock", now_ms() - 10 * MIN)));
    with_session(&st, "kid", |s| s.info["card"]["needs_at"] = json!(t));
    assert!(to_kid(&st, "The owner's answer: \"yes, turn on the night lock\"").ok);
    report(&st, LOCK);
    wake(&st);
    assert!(card(&st)["asked_at"].is_null(), "{}", card(&st));
    done(st);
}

/// Put at 21:00, answered at 23:07, asked again at 23:21: the answer counts.
#[tokio::test]
async fn r0101_23_asked_again_an_earlier_answer_still_settles_it() {
    let put = now_ms() - 3 * HOUR;
    let asked_again = |tag: &str, answered: u64| {
        let st = pair(tag, &[("yes, turn on the night lock", answered)], json!({ "status": "blocked", "needs": LOCK, "needs_at": put - MIN, "asked_at": put, "updated": put }));
        report(&st, LOCK);
        report(&st, "");
        report(&st, LOCK);
        assert_eq!((card(&st)["needs"].as_str(), card(&st)["asked_at"].as_u64()), (Some(LOCK), Some(put)));
        st
    };
    let answer = "The owner's answer, word for word: \"yes, turn on the night lock\"";
    let st = asked_again("oa-23", put + HOUR);
    let out = to_kid(&st, answer);
    assert!(out.ok && !out.output.contains("QUESTION for the user") && card(&st)["needs"] == "", "{}", out.output);
    // that answer is spent: asked once more after it, the question is a new one
    report(&st, LOCK);
    let out = to_kid(&st, answer);
    assert!(!out.ok && out.output.contains(OWNER_ANSWER_REFUSED), "{}", out.output);
    done(st);
    // what he wrote before he was ever asked answers nothing
    let st = asked_again("oa-23b", put - HOUR);
    let out = to_kid(&st, answer);
    assert!(!out.ok && out.output.contains("before the question was put"), "{}", out.output);
    done(st);
}

/// "Go ahead on that" says yes to what was asked; "go ahead with the shelves" orders other work.
#[tokio::test]
async fn r0101_24_go_ahead_on_that_is_a_yes() {
    let at = now_ms() - HOUR;
    let st = pair("oa-24", &[("could the keys go to the other shop?", now_ms() - 2 * HOUR)], json!({ "status": "blocked", "needs": LOCK, "needs_at": at, "asked_at": at, "updated": at }));
    for m in ["Keep a spare key here. Go ahead on that.", "Go ahead with it and report.", "You can go ahead on this now."] {
        let out = to_kid(&st, m);
        assert!(!out.ok && out.output.starts_with(OWN_YES_REFUSED), "{m}: {}", out.output);
    }
    assert_eq!(card(&st)["needs"], LOCK);
    for m in ["Go ahead with the shelves; the lock waits.", "Go ahead on that second shelf first.", "Do not go ahead on that.", "Do not go ahead with it yet."] {
        let out = to_kid(&st, m);
        assert!(out.ok, "{m}: {}", out.output);
    }
    done(st);
}

/// "His answer to your question" to a session that asked nothing is refused; his words as his own message are not.
#[tokio::test]
async fn r0101_25_no_answer_for_a_session_that_asked_nothing() {
    let his = "yes route it and what was decided for the front lamps?";
    let fresh = |tag: &str, card: Value| pair(tag, &[(his, now_ms() - 5 * MIN)], card);
    let claim = format!("The owner's words, word for word: \"{his}\" My reading, act on it: the \"yes\" is his answer to your question — the lamps get the new bulbs. Carry it through.");
    let st = fresh("oa-25", json!({ "status": "done" }));
    with_session(&st, "kid", |s| s.messages.push(said("assistant", "Which bulbs do you want? I suggest the warm ones.", now_ms() - 11 * 24 * HOUR, json!({}))));
    for m in [claim.as_str(), "The owner's answer to your question: \"yes route it\"", "His reply settles your open question from this morning."] {
        let out = to_kid(&st, m);
        assert!(!out.ok && out.output.starts_with("not sent: the message calls the owner's words an answer to this session's question"), "{m}: {}", out.output);
    }
    // his words as they are, MAIN's own answer, and a question that is still to be answered
    for m in [format!("The owner's words, word for word: \"{his}\" What was decided for the lamps?"), "This answers your question: the bulbs are in the cellar.".into(), "The owner has not answered your question yet.".into()] {
        let out = to_kid(&st, &m);
        assert!(out.ok, "{m}: {}", out.output);
    }
    done(st);
    // it asked: in its own words, or a question he was given that its later report left out
    let st = fresh("oa-25b", json!({ "status": "done" }));
    with_session(&st, "kid", |s| s.messages.push(said("assistant", "The lamps hang. Which bulbs do you want?", now_ms() - HOUR, json!({}))));
    assert!(to_kid(&st, &claim).ok);
    done(st);
    let st = fresh("oa-25c", json!({ "status": "done", "put": { "at": now_ms() - HOUR, "needs": ["Which bulbs for the front lamps?"] } }));
    assert!(to_kid(&st, &claim).ok);
    done(st);
}

/// A question of his passed on with "report back" under it is still only his question.
#[tokio::test]
async fn r0101_26_report_back_is_no_order() {
    let asked = "nice menu! did it try several ovens? can it bake two breads at once?";
    let st = world("oa-26");
    he_says(&st, "main", asked);
    for (n, tail) in ["Report back to the owner through me.", "Report back.", "Please tell me the answer in one line, then report back.", "How many ovens were tried? Report back to me."].iter().enumerate() {
        let out = send_to(&st, "voice", &format!("The owner asks: \"{asked}\"\n\n{tail}")).await;
        assert!(out.ok && got(&st, "voice").is_some_and(|m| m["info"]["meta"]["asked"] == true), "{n}: {}", out.output);
    }
    for tail in ["Try a third oven and report back.", "Report the result and the commit when the job ends.", "Report back when it is built.", "Answer them, and keep the second oven on."] {
        let out = send_to(&st, "voice", &format!("The owner asks: \"{asked}\"\n\n{tail}")).await;
        assert!(!out.ok && out.output.starts_with("not sent: the user asked or wondered"), "{tail}: {}", out.output);
    }
    done(st);
}
