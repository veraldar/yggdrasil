//! The topic limits (topics.rs): what they must not let round, and what they must not stop. Each with the limits off
//! and on where the two differ.

use super::ask_turn_tests::{answers, done, got, he_says, send_to, start_one, world};
use super::*;
use crate::{ledger, topics};

fn limited(tag: &str) -> AppState {
    let st = world(tag);
    std::fs::write(st.data_dir.join("topic-limits.json"), r#"{"on":true,"ships":"voice"}"#).unwrap();
    st
}

fn wake(st: &AppState) {
    answers(st, "main", "[inbox] Reports from your sessions: …", json!({ "auto": true, "internal": true }));
}

/// Files a route on the door and returns the ids in its order.
fn route(st: &AppState, lines: &[&str]) -> Vec<String> {
    let body = lines.iter().enumerate().map(|(i, l)| format!("{}. {l}\n", i + 1)).collect::<String>();
    let ev = json!({ "id": "ev-topics", "from": "eval-topics", "title": "Evaluation", "status": "done", "body": format!("ROUTE — what MAIN should pass on:\n{body}") });
    ledger::on_report(st, "main", &ev).into_iter().map(|x| x.1).collect()
}

fn item(st: &AppState, id: &str) -> ledger::Item {
    ledger::items(st, "main").into_iter().find(|i| i.id == id).unwrap()
}

#[tokio::test]
async fn a_terminal_conversation_is_no_way_round() {
    let st = limited("topics-term");
    he_says(&st, "main", "the bell is quiet, have someone repair it");
    let copy = json!({ "agent": "lead", "from": "term:claude:0f0f", "title": "Copy", "brief": "Go on." });
    let typed = json!({ "id": "term:claude:0f0f", "message": "go on" });
    let no = topics::refusal(&st, "main", "session_start", &copy).expect("a copy is a worker, whatever role is named");
    assert!(no.contains("no topic lead"), "{no}");
    for who in ["main", "voice"] {
        let no = topics::refusal(&st, who, "session_send", &typed).unwrap_or_else(|| panic!("{who} reached a terminal"));
        assert!(no.contains("terminal"), "{no}");
    }
    // the person asks for their terminal: theirs to point MAIN at
    he_says(&st, "main", "type into my terminal: go on with the bell");
    assert_eq!(topics::refusal(&st, "main", "session_start", &copy), None);
    assert_eq!(topics::refusal(&st, "main", "session_send", &typed), None);
    std::fs::remove_file(st.data_dir.join("topic-limits.json")).unwrap();
    assert_eq!(topics::refusal(&st, "voice", "session_send", &typed), None, "off: as before");
    done(st);
}

#[tokio::test]
async fn the_http_door_stops_only_what_a_session_may_not_send() {
    let st = limited("topics-door");
    let post = |o: &str, to: &str| topics::post_refusal(&st, Some(&o.to_string()), to);
    assert!(post("voice", "evolution").is_some(), "a lead gives another lead work");
    assert!(post("settings", "voice").is_some(), "a worker writes to a lead that is not above it");
    assert_eq!(post("voice", "main"), None, "a report going up");
    assert_eq!(post("ship", "main"), None, "a report going up");
    assert_eq!(post("settings", "main"), None, "a worker answers the session above it");
    // not this rule's to answer: the person, a self-wake, the target itself or an unknown id (the door's own 400)
    assert_eq!(topics::post_refusal(&st, None, "voice"), None);
    for o in ["none", "", "evolution", "ses_gone"] {
        assert_eq!(post(o, "evolution"), None, "{o:?}");
    }
    done(st);
}

#[tokio::test]
async fn a_release_cut_before_the_switch_can_still_be_deployed() {
    let st = limited("topics-cut");
    let holds = |q: &[(&str, &str)]| {
        let q: std::collections::HashMap<String, String> = q.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        crate::get_holds(axum::extract::State(st.clone()), axum::extract::Query(q))
    };
    // `ship` is MAIN's integrator, not the release lead's: it deploys nothing …
    let h = holds(&[("session", "ship")]).await.0;
    assert!(h["held"] == true && h["message"].as_str().unwrap().contains("release lead"), "{h}");
    // … but a release it cut is not held for that: someone who may deploy, or the person, takes it
    let h = holds(&[("session", "ship"), ("cut", "1")]).await.0;
    assert!(h["held"] != true, "{h}");
    done(st);
}

#[tokio::test]
async fn a_pitch_goes_to_a_topic_lead_and_is_built_by_nobody() {
    for on in [false, true] {
        let tag = format!("topics-pitch-{on}");
        let st = if on { limited(&tag) } else { world(&tag) };
        let id = route(&st, &["New — a page that shows each memory with its source — a review pitch"]).remove(0);
        wake(&st);
        let out = send_to(&st, "voice", &format!("{id}: a page that shows each memory with its source.")).await;
        if !on {
            assert!(!out.ok && out.output.contains("an idea"), "{}", out.output);
            done(st);
            continue;
        }
        assert!(out.ok && out.output.starts_with("SENT"), "{}", out.output);
        let said = got(&st, "voice").unwrap()["parts"][0]["text"].as_str().unwrap().to_string();
        assert!(said.contains(&format!("[brain] {id}: New, so a pitch")), "{said}");
        assert_eq!(item(&st, &id).state, "dispatched", "MAIN owes it no more");
        // the lead has it written, and builds none of it
        let out = run(&st, "voice", "session_start", &json!({ "agent": "build", "title": "Memory page", "brief": format!("{id}: build the page.") })).await;
        assert!(!out.ok && out.output.contains("an idea"), "{}", out.output);
        let out = run(&st, "voice", "session_start", &json!({ "agent": "review", "title": "Memory pitch", "brief": format!("{id}: write the pitch.") })).await;
        assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
        done(st);
    }
}

/// An order of theirs about an idea (no "yes" the ledger keeps): the lead that gets it from MAIN may have it built.
#[tokio::test]
async fn an_order_travels_to_the_lead_with_the_message() {
    let st = limited("topics-order");
    let id = route(&st, &["New — a page that shows each memory with its source — a review pitch"]).remove(0);
    he_says(&st, "main", "build the memory page now");
    let out = send_to(&st, "voice", &format!("{id}: build the memory page.")).await;
    assert!(out.ok && out.output.starts_with("SENT"), "{}", out.output);
    assert!(!got(&st, "voice").unwrap()["parts"][0]["text"].as_str().unwrap().contains("[brain]"), "no pitch note on an order");
    let build = json!({ "agent": "build", "title": "Memory page", "brief": format!("{id}: build the page.") });
    let out = run(&st, "voice", "session_start", &build).await;
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
    // another lead got no such message
    let out = run(&st, "evolution", "session_start", &build).await;
    assert!(!out.ok && out.output.contains("an idea"), "{}", out.output);
    done(st);
}

#[tokio::test]
async fn words_of_an_idea_without_its_id_are_still_no_brief() {
    let st = limited("topics-words");
    let id = route(&st, &["New — a bell rings in the kitchen when an order has waited ten minutes — a review pitch"]).remove(0);
    wake(&st);
    let out = send_to(&st, "voice", "Build it: a bell rings in the kitchen when an order has waited ten minutes.").await;
    assert!(!out.ok && out.output.contains(&id) && out.output.contains("you start no review"), "{}", out.output);
    assert_eq!(item(&st, &id).state, "open");
    done(st);
}

#[tokio::test]
async fn a_lead_takes_an_item_that_names_several_sessions() {
    let st = limited("topics-several");
    let id = route(&st, &["Broken — the till loses the last order of the day — two fix sessions"]).remove(0);
    wake(&st);
    assert!(item(&st, &id).need > 1, "the case needs an item that names more than one");
    let out = send_to(&st, "voice", &format!("{id}: the till loses the last order of the day.")).await;
    assert!(out.ok, "{}", out.output);
    assert_eq!(item(&st, &id).state, "dispatched");
    done(st);
}

#[tokio::test]
async fn a_question_about_a_new_topic_still_gets_a_lead_that_builds_nothing() {
    let st = limited("topics-question");
    he_says(&st, "main", "how do we water the plants while we are away?");
    let out = start_one(&st, "lead", "Plant watering", "Build a pump that waters the plants.").await;
    assert!(!out.ok && out.output.starts_with("not started"), "{}", out.output);
    let out = start_one(&st, "lead", "Plant watering", "The user asks: \"how do we water the plants while we are away?\" Can a review answer that?").await;
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
    let lead = { st.sessions.lock().unwrap().values().find(|s| s.info["title"] == "Plant watering").unwrap().info["id"].as_str().unwrap().to_string() };
    let sent = got(&st, &lead).expect("its brief");
    assert_eq!(sent["info"]["meta"]["asked"], true, "its turn is held as a sent question is");
    done(st);
}

#[tokio::test]
async fn the_tool_door_serves_the_limited_roles_only() {
    let st = limited("topics-tools");
    let call = |who: &str| {
        let body = json!({ "name": "session_read", "input": { "id": "settings" } });
        topics::call_tool(axum::extract::State(st.clone()), axum::extract::Path(who.to_string()), axum::http::HeaderMap::new(), axum::Json(body))
    };
    // a session with a shell cannot act as MAIN here
    let r = call("main").await.0;
    assert!(r["ok"] == false && r["output"].as_str().unwrap().contains("no tool"), "{r}");
    assert!(topics::list_tools(axum::extract::State(st.clone()), axum::extract::Path("main".into())).await.0.as_array().unwrap().is_empty());
    let r = call("pitch").await.0;
    assert!(r["ok"] == true, "a review reads the tree: {r}");
    let names = topics::list_tools(axum::extract::State(st.clone()), axum::extract::Path("voice".into())).await.0.to_string();
    assert!(names.contains("session_start") && !names.contains("route_skip"), "{names}");
    done(st);
}
