//! lead_tools.rs: who gets the session tools, what a run may do with them, and what is gone when it ends.

use serde_json::{Value, json};

use super::*;
use crate::profiles::{LEAD_LITE, LEAD_PROMPT, LEAD_TOOLS_LITE, LEAD_TOOLS_PROMPT};
use crate::roots::tests::{bind, peers_of, state};

fn switch(st: &AppState, on: bool) {
    std::fs::write(st.data_dir.join("lead-tools.json"), json!({ "on": on }).to_string()).unwrap();
}

fn make(st: &AppState, title: &str, role: &str, parent: Option<&str>) -> String {
    crate::new_session(st, title, parent, Some(role), None, None)["id"].as_str().unwrap().to_string()
}

/// A served brain with the run's two routes, MAIN and one lead under it.
async fn home(tag: &str) -> (AppState, String, String, String) {
    let (l, url) = bind().await;
    let st = state(tag, peers_of("home", "", None));
    let app = axum::Router::new().route("/run-tools", axum::routing::get(list).post(call)).with_state(st.clone());
    tokio::spawn(async move { axum::serve(l, app).await });
    let main = make(&st, "[MAIN]", "coordinator", None);
    let lead = make(&st, "Skins", "lead", Some(&main));
    (st, url, main, lead)
}

fn token_of(run: &Run) -> String {
    let v: Value = serde_json::from_slice(&std::fs::read(&run.config).unwrap()).unwrap();
    v["mcpServers"][SERVER]["env"][TOKEN_ENV].as_str().unwrap().to_string()
}

async fn tools(url: &str, token: &str) -> Vec<Value> {
    let r = reqwest::Client::new().get(format!("{url}/run-tools")).header(HEADER, token).send().await.unwrap();
    r.json::<Value>().await.unwrap().as_array().cloned().unwrap()
}

async fn does(url: &str, token: &str, name: &str, input: Value) -> (bool, String) {
    let r = reqwest::Client::new().post(format!("{url}/run-tools")).header(HEADER, token).json(&json!({ "name": name, "input": input })).send().await.unwrap();
    let v: Value = r.json().await.unwrap();
    (v["ok"] == true, v["output"].as_str().unwrap().to_string())
}

fn children(st: &AppState, of: &str) -> Vec<String> {
    let s = st.sessions.lock().unwrap();
    s.values().filter(|x| x.info["parentID"] == of).map(|x| tree::title_of(x)).collect()
}

#[tokio::test]
async fn only_a_claude_run_of_a_role_that_manages_gets_tools_and_only_when_on() {
    let (st, _, main, lead) = home("lt-who").await;
    let build = make(&st, "Pin fix", "fix", Some(&lead));
    let integ = make(&st, "Ship it", "integrator", Some(&lead));
    assert!(open(&st, &lead, Kind::Claude).is_none(), "no setting file: off");
    switch(&st, false);
    assert!(open(&st, &lead, Kind::Claude).is_none(), "off");
    switch(&st, true);
    assert!(open(&st, &lead, Kind::Claude).is_some());
    assert!(open(&st, &integ, Kind::Claude).is_some(), "a release window manages sessions");
    for k in [Kind::Antigravity, Kind::Codex, Kind::Opencode, Kind::Copilot] {
        assert!(open(&st, &lead, k).is_none(), "{}", k.name());
    }
    assert!(open(&st, &build, Kind::Claude).is_none(), "a worker starts nothing");
    assert!(open(&st, &main, Kind::Claude).is_none(), "MAIN runs on the brain's own engine");
    // a conversation that keeps the instructions it was started with has no sessions to manage
    crate::with_session(&st, &lead, |s| s.info["instructions"] = json!("shared"));
    assert!(open(&st, &lead, Kind::Claude).is_none());
}

#[tokio::test]
async fn the_config_carries_the_token_to_the_server_alone_and_goes_with_the_run() {
    let (st, url, _, lead) = home("lt-config").await;
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);
    let v: Value = serde_json::from_slice(&std::fs::read(&run.config).unwrap()).unwrap();
    let srv = &v["mcpServers"][SERVER];
    assert_eq!(srv["alwaysLoad"], true, "not behind ToolSearch");
    assert_eq!(srv["args"][0], "mcp-tree");
    let args = run.args();
    assert_eq!(args[0], "--mcp-config");
    assert!(Path::new(&args[1]).is_absolute() && !args.iter().any(|a| a.contains(&token)), "the token is in no argv");
    assert!(!args.iter().any(|a| a == "--strict-mcp-config" || a == "--tools"), "nothing is taken away");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&run.config).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert_eq!(tools(&url, &token).await.len(), 6);
    let path = run.config.clone();
    drop(run);
    assert!(!path.exists());
    assert!(tools(&url, &token).await.is_empty(), "the token ends with the run");
    assert_eq!(does(&url, &token, "session_start", json!({ "title": "late", "agent": "fix", "brief": "x" })).await, (false, NO_RUN.into()));
    assert!(children(&st, &lead).is_empty());
}

#[tokio::test]
async fn a_run_calls_as_its_own_session_and_nobody_else() {
    let (st, url, main, lead) = home("lt-own").await;
    let other = make(&st, "Voice", "lead", Some(&main));
    let theirs = make(&st, "Voice fix", "fix", Some(&other));
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);

    let names: Vec<String> = tools(&url, &token).await.iter().map(|t| t["function"]["name"].as_str().unwrap().to_string()).collect();
    for t in TOOLS {
        assert!(names.contains(&t.to_string()), "{t}");
    }
    for t in tools(&url, &token).await {
        assert!(t["function"]["parameters"]["properties"]["feel"].is_null(), "no line is spoken: {t}");
    }
    for bad in ["", "run-nobody", &lead] {
        assert!(tools(&url, bad).await.is_empty(), "{bad}");
        assert_eq!(does(&url, bad, "session_start", json!({ "title": "x", "agent": "fix", "brief": "x" })).await.0, false);
    }

    let (ok, out) = does(&url, &token, "session_start", json!({ "title": "Pin fix", "agent": "fix", "brief": "Reply with exactly: DONE" })).await;
    assert!(ok && out.starts_with("STARTED"), "{out}");
    assert_eq!(children(&st, &lead), ["Pin fix"]);

    for name in ["bash", "switch_root", "route_skip", "route_answered", "librarian_remember"] {
        assert_eq!(does(&url, &token, name, json!({})).await.0, false, "{name}");
    }
    // another lead's work is outside its subtree
    let (ok, out) = does(&url, &token, "session_send", json!({ "id": theirs, "message": "do it" })).await;
    assert!(!ok && out.contains("not in your subtree"), "{out}");
    let (ok, out) = does(&url, &token, "session_read", json!({ "id": "Pin fix" })).await;
    assert!(ok, "{out}");
}

#[tokio::test]
async fn close_only_suggests_and_another_ones_hold_stays() {
    let (st, url, _, lead) = home("lt-close").await;
    let kid = make(&st, "Pin fix", "fix", Some(&lead));
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);

    let (ok, out) = does(&url, &token, "session_close", json!({ "id": kid, "reason": "finished", "cancel": true, "suggest": false })).await;
    assert!(ok && out.starts_with("NOT closed"), "{out}");
    assert!(!tree::is_archived(&st.sessions.lock().unwrap()[&kid]));

    // its own hold: placed and lifted
    let (ok, out) = does(&url, &token, "session_hold", json!({ "id": kid, "reason": "not ordered" })).await;
    assert!(ok && out.starts_with("HELD"), "{out}");
    let (ok, out) = does(&url, &token, "session_hold", json!({ "id": kid, "release": true })).await;
    assert!(ok, "{out}");
    assert!(crate::holds::list(&st.data_dir).is_empty());
    // MAIN's: neither lifted nor written over
    crate::holds::add(&st.data_dir, crate::holds::Hold { id: kid.clone(), by: "MAIN".into(), at: 1, reason: "a question only".into() }).unwrap();
    for input in [json!({ "id": kid, "release": true }), json!({ "id": "Pin fix", "reason": "mine now" })] {
        let (ok, out) = does(&url, &token, "session_hold", input).await;
        assert!(!ok && out.contains("MAIN holds"), "{out}");
    }
    assert_eq!(crate::holds::list(&st.data_dir)[0].by, "MAIN");
}

#[tokio::test]
async fn the_checks_of_mains_calls_hold_here_too() {
    let (st, url, _, lead) = home("lt-checks").await;
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);
    // a question turn starts no build; a review still reads
    crate::with_session(&st, &lead, |s| {
        s.messages.push(json!({ "info": { "id": "msg_q", "role": "user", "meta": { "key": "k" } }, "parts": [{ "type": "text", "text": "how far is the pin?" }] }));
        s.messages.push(json!({ "info": { "id": "msg_a", "role": "assistant", "parentID": "msg_q", "time": { "created": 1 } }, "parts": [] }));
    });
    let (ok, out) = does(&url, &token, "session_start", json!({ "title": "Pin fix", "agent": "fix", "brief": "fix the pin" })).await;
    assert!(!ok && out.starts_with("not started: the user asked"), "{out}");
    assert!(children(&st, &lead).is_empty());
    let (ok, out) = does(&url, &token, "session_start", json!({ "title": "Pin look", "agent": "review", "brief": "Reply with exactly: LOOKED" })).await;
    assert!(ok, "{out}");
    // the session limit (a lead of its own: the review above cannot run in a test and marks its caller's engine dead)
    let full = make(&st, "Full", "lead", None);
    for n in 0..24 {
        make(&st, &format!("old {n}"), "review", Some(&full));
    }
    let run = open(&st, &full, Kind::Claude).unwrap();
    let token = token_of(&run);
    let (ok, out) = does(&url, &token, "session_start", json!({ "title": "one too many", "agent": "fix", "brief": "a new thing" })).await;
    assert!(!ok && out.contains("session limit"), "{out}");
    assert_eq!(children(&st, &full).len(), 24);
    // switched off while the run goes on
    switch(&st, false);
    assert!(tools(&url, &token).await.is_empty());
    assert_eq!(does(&url, &token, "session_read", json!({ "id": "old 1" })).await.0, false);
}

#[test]
fn a_built_in_lead_reads_the_delegating_text_when_on_and_an_owners_text_stays() {
    let dir = std::env::temp_dir().join(format!("ygg-lt-text-{}", crate::new_id("t")));
    std::fs::create_dir_all(&dir).unwrap();
    let all = profiles::builtins();
    let get = |n: &str| all.iter().find(|p| p.name == n).unwrap().clone();
    let mut lead = get("lead");
    role_text(&dir, &mut lead);
    assert_eq!((lead.prompt.as_str(), lead.prompt_lite.as_deref()), (LEAD_PROMPT, Some(LEAD_LITE)), "off: today's");
    std::fs::write(dir.join("lead-tools.json"), r#"{"on":true}"#).unwrap();
    role_text(&dir, &mut lead);
    assert_eq!((lead.prompt.as_str(), lead.prompt_lite.as_deref()), (LEAD_TOOLS_PROMPT, Some(LEAD_TOOLS_LITE)));
    let mut own = get("lead");
    own.prompt = "My own lead.".into();
    role_text(&dir, &mut own);
    assert_eq!(own.prompt, "My own lead.");
    for other in ["build", "fix", "integrator", "coordinator"] {
        let mut p = get(other);
        role_text(&dir, &mut p);
        assert_eq!(p.prompt, get(other).prompt, "{other}");
    }
    // both texts count as built-in: a saved copy never pins the role to one of them
    assert!(profiles::is_builtin_text("lead", "prompt", LEAD_TOOLS_PROMPT) && profiles::is_builtin_text("lead", "prompt_lite", LEAD_TOOLS_LITE));
    // what the contradiction was made of is gone, what faults taught stays
    for gone in ["Do small parts yourself", "doing each yourself", "run the tests yourself"] {
        assert!(LEAD_PROMPT.contains(gone) && !LEAD_TOOLS_PROMPT.contains(gone), "{gone}");
    }
    for kept in ["RESULT:", "QUESTION:", "I suggest", "scripts/detach-job.sh", "scripts/self-wake.sh", "never post into MAIN", "sim/acceptance/twin-up.sh", "x-ygg-test: 1", "arms can differ", "stalled"] {
        assert!(LEAD_TOOLS_PROMPT.contains(kept), "{kept}");
    }
    // size first, then sessions; side by side in worktrees; proof in proportion
    for rule in ["about five minutes in all, you do yourself", "Anything longer goes to sub-sessions", "git worktree", "one test per behaviour", "only where timing or chance is really involved"] {
        assert!(LEAD_TOOLS_PROMPT.contains(rule), "{rule}");
    }
    assert!(!LEAD_TOOLS_PROMPT.contains("Every change goes to one") && !LEAD_TOOLS_LITE.contains("a small one too"), "small work is no longer handed off");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn claude_codes_names_are_stored_as_every_engine_stores_them() {
    assert_eq!(bare("mcp__tree__session_start".into()), "session_start");
    assert_eq!(bare("mcp__tree__sessions_find".into()), "sessions_find");
    for other in ["Bash", "mcp__tree__other", "mcp__elsewhere__session_start", "Task"] {
        assert_eq!(bare(other.into()), other);
    }
    let line = json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": "t1", "name": "mcp__tree__session_send", "input": {} }] } });
    let evs = crate::harness::parse(Kind::Claude, &line);
    assert!(evs.iter().any(|e| matches!(e, crate::harness::Ev::Tool { name, .. } if name == "session_send")), "{evs:?}");
}
