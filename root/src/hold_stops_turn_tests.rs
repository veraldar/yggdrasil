//! 12-18 "a HOLD must actually stop a misread order": session_hold ends the held family's running
//! turns (no archive, the queue stays, the HOLD note runs next), never cuts a deploy mid-switch, and
//! a send to a busy session says it is only QUEUED. Friction: friction-hold-cannot-stop-deploy-2026-12-18.

use super::*;
use axum::{Router, routing::post};
use std::time::Duration;

struct Rig {
    st: AppState,
    dir: PathBuf,
    /// the text of every request the upstream got (its user messages, joined)
    seen: Arc<Mutex<Vec<String>>>,
    main: String,
    lead: String,
    kid: String,
}

/// An upstream that never answers a turn whose text says SLOW (a long run) and answers anything else.
async fn rig() -> Rig {
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let s2 = seen.clone();
    let app = Router::new().route(
        "/chat/completions",
        post(move |Json(body): Json<Value>| {
            let seen = s2.clone();
            async move {
                let text = body["messages"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|m| m["role"] == "user")
                    .map(|m| match &m["content"] {
                        Value::String(s) => s.clone(),
                        Value::Array(ps) => ps.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
                        _ => String::new(),
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                seen.lock().unwrap().push(text.clone());
                // only the LAST user message decides (older ones stay in the history)
                let last = body["messages"].as_array().and_then(|m| m.iter().rev().find(|m| m["role"] == "user").cloned()).unwrap_or(Value::Null);
                let last = match &last["content"] {
                    Value::String(s) => s.clone(),
                    Value::Array(ps) => ps.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
                    _ => String::new(),
                };
                if last.contains("SLOW") {
                    tokio::time::sleep(Duration::from_secs(120)).await;
                }
                Json(json!({ "choices": [{ "message": { "role": "assistant", "content": "ok" } }] }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (st, dir) = fallback_tests::fb_app(format!("http://{addr}"), profiles::Profiles::load(None), vec!["glm-5.3-flash".into()]);
    let id = |i: Value| i["id"].as_str().unwrap().to_string();
    let main = id(new_session_on(&st, "[MAIN]", None, Some("coordinator"), None, None, None));
    let lead = id(new_session_on(&st, "Settings lead", Some(&main), Some("lead"), Some("root"), None, None));
    let kid = id(new_session_on(&st, "Settings build", Some(&lead), Some("build"), Some("root"), None, None));
    Rig { st, dir, seen, main, lead, kid }
}

impl Rig {
    fn post(&self, id: &str, text: &str) -> oneshot::Receiver<Result<Value, String>> {
        let turn = Turn { parts: vec![text_part(text)], modality: None, auto_turn: false, internal: false, origin: Some(self.main.clone()), completes: None, from: None, digest_hint: None };
        match submit(&self.st, id, turn) {
            Ok((_, _, done)) => done,
            Err(_) => panic!("submit refused"),
        }
    }
    async fn until(&self, what: &str, f: impl Fn(&Rig) -> bool) {
        for _ in 0..600 {
            if f(self) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never: {what}");
    }
    fn running(&self, id: &str) -> bool {
        self.st.running.lock().unwrap().contains_key(id)
    }
    fn texts(&self, id: &str) -> String {
        self.st.sessions.lock().unwrap().get(id).unwrap().messages.iter().map(message_text).collect::<Vec<_>>().join("\n---\n")
    }
}

/// (a) a busy held session's turn ends within seconds of session_hold; its sub-session's too; the
/// session stays open; what was queued before still runs; the HOLD note runs.
#[tokio::test]
async fn session_hold_ends_the_running_turns_of_the_family_and_keeps_the_queue() {
    let r = rig().await;
    let t_lead = r.post(&r.lead, "SLOW deploy the settings release");
    let t_kid = r.post(&r.kid, "SLOW build the settings screens");
    r.until("both turns running", |r| r.running(&r.lead) && r.running(&r.kid)).await;
    let queued = r.post(&r.lead, "second order, queued behind the running turn");
    let out = tree::run(&r.st, &r.main, "session_hold", &json!({ "id": r.lead, "reason": "the owner asked where it was at, not for a deploy" })).await;
    assert!(out.ok, "{}", out.output);
    assert!(out.output.contains("running turn was stopped now") && out.output.contains("Settings lead") && out.output.contains("Settings build"), "{}", out.output);
    assert!(out.output.contains("runs next"), "{}", out.output);
    // the turns end within seconds, aborted (not failed, not archived)
    let (a, b) = tokio::join!(tokio::time::timeout(Duration::from_secs(8), t_lead), tokio::time::timeout(Duration::from_secs(8), t_kid));
    assert!(a.expect("the held lead's turn ends").is_ok() && b.expect("its sub-session's turn ends").is_ok());
    // the queue stays: the order queued earlier runs, then the HOLD note
    let _ = tokio::time::timeout(Duration::from_secs(10), queued).await.expect("the queued message runs");
    r.until("the HOLD note was answered", |r| r.texts(&r.lead).contains("HOLD from MAIN") && !r.running(&r.lead)).await;
    assert!(r.seen.lock().unwrap().iter().any(|t| t.contains("HOLD from MAIN")), "the HOLD note reached the model");
    {
        let sessions = r.st.sessions.lock().unwrap();
        for id in [&r.lead, &r.kid] {
            assert!(!sessions.get(id).unwrap().info["archived"].as_bool().unwrap_or(false), "a hold never archives");
        }
    }
    // the record covers the family; a hold is not a close
    let d = holds::describe(&r.st.data_dir, &r.st.sessions.lock().unwrap(), Some(&r.kid));
    assert_eq!(d["held"], true, "{d}");
    // and it does not take a second hold's worth of anything: nothing is running for the family now
    assert!(!r.running(&r.lead) && !r.running(&r.kid));
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// A deploy mid-switch is never cut: the hold waits, the turn runs on, and the result says so.
#[tokio::test]
async fn a_hold_does_not_cut_a_deploy_mid_switch() {
    let r = rig().await;
    let t = r.post(&r.lead, "SLOW switch the release");
    r.until("the turn runs", |r| r.running(&r.lead)).await;
    std::fs::write(r.st.data_dir.join("deploying"), "20261218-0900-deadbeef\n").unwrap();
    let out = tree::run(&r.st, &r.main, "session_hold", &json!({ "id": r.lead })).await;
    assert!(out.ok && out.output.contains("mid-switch") && out.output.contains("20261218-0900-deadbeef") && out.output.contains("NOT stopped yet"), "{}", out.output);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(r.running(&r.lead), "the deploy's turn is still running");
    assert!(holds::on(&r.st.data_dir, &r.lead).is_some(), "the hold is on record anyway: the next deploy of this family is refused");
    // a stale marker (a deploy that died) does not protect anything
    let f = std::fs::OpenOptions::new().write(true).open(r.st.data_dir.join("deploying")).unwrap();
    f.set_modified(std::time::SystemTime::now() - Duration::from_secs(3 * 3600)).unwrap();
    assert!(holds::deploying(&r.st.data_dir).is_none());
    let out = tree::run(&r.st, &r.main, "session_hold", &json!({ "id": r.lead, "reason": "again" })).await;
    assert!(out.output.contains("running turn was stopped now"), "{}", out.output);
    let _ = tokio::time::timeout(Duration::from_secs(8), t).await.expect("ends once the marker is stale");
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// (4) a send to a session that is mid-turn says QUEUED and NOT stopped — never "has your instruction".
#[tokio::test]
async fn a_send_to_a_busy_session_says_it_is_only_queued() {
    let r = rig().await;
    let idle = tree::run(&r.st, &r.main, "session_send", &json!({ "id": r.lead, "message": "status?" })).await;
    assert!(idle.ok && idle.output.starts_with("SENT, NOT DONE YET") && idle.output.contains("has your instruction"), "{}", idle.output);
    r.until("the status turn ends", |r| !r.running(&r.lead)).await;
    let t = r.post(&r.lead, "SLOW long run");
    r.until("running", |r| r.running(&r.lead)).await;
    let busy = tree::run(&r.st, &r.main, "session_send", &json!({ "id": r.lead, "message": "OVERRIDE: stop, do not deploy" })).await;
    assert!(busy.ok, "{}", busy.output);
    assert!(busy.output.starts_with("QUEUED — \"Settings lead\" (id="), "{}", busy.output);
    assert!(busy.output.contains("is mid-turn") && busy.output.contains("will not read this until that turn ends; it is NOT stopped. To stop it now: session_hold."), "{}", busy.output);
    for gone in ["has your instruction", "on its way", "SENT, NOT DONE YET"] {
        assert!(!busy.output.contains(gone), "{gone}: {}", busy.output);
    }
    assert!(crate::is_dispatch("session_send", &busy.output), "a queued send still counts as handed off (the claim guard, the ledger)");
    // the same wording is what a stopped turn no longer needs
    let _ = tree::run(&r.st, &r.main, "session_hold", &json!({ "id": r.lead })).await;
    let _ = tokio::time::timeout(Duration::from_secs(8), t).await;
    let _ = std::fs::remove_dir_all(&r.dir);
}
