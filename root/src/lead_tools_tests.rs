//! lead_tools.rs: who gets the session tools, what a run may do with them, and what is gone when it ends.

use serde_json::{Value, json};

use super::*;
use crate::profiles::{LEAD_LITE, LEAD_PROMPT, LEAD_TOOLS_LITE, LEAD_TOOLS_PROMPT};
use crate::roots::tests::{bind, peers_of, state};

async fn until(done: impl Fn() -> bool) {
    for _ in 0..200 {
        if done() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("never happened");
}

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
    assert_eq!(tools(&url, &token).await.len(), 10);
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
    crate::holds::add(&st.data_dir, crate::holds::Hold { id: kid.clone(), by: "MAIN".into(), by_id: None, at: 1, reason: "a question only".into() }).unwrap();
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
    // one text for both: about how a lead acts, with no time, path, command or tool in it
    assert!(LEAD_TOOLS_PROMPT.split_whitespace().count() <= 183, "a third of the text it replaces");
    for specific in ["minute", "scripts/", "sim/", "x-ygg", "session_", "todowrite", "RESULT:", "QUESTION:", "`"] {
        assert!(!LEAD_TOOLS_PROMPT.contains(specific), "{specific}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

/// What surrounds the text is short too: no argument a lead cannot use, no word on what a tool refuses by itself.
#[tokio::test]
async fn a_leads_tools_are_described_for_a_lead() {
    let (st, url, _, lead) = home("lt-words").await;
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);
    let all = tools(&url, &token).await;
    // the one place that names who is above: without it a lead takes its own reply for a report
    let above = " While something runs under you, your reply does not reach MAIN; this does.";
    let report = all.iter().find(|t| t["function"]["name"] == "report_result").unwrap();
    assert!(report["function"]["description"].as_str().unwrap().ends_with(above), "{report}");
    let said = serde_json::to_string(&all).unwrap().replace(above, "");
    for gone in ["related", "MAIN", "[tree]", "refuse", "Refused", "never you", "Nothing is closed", "marked CLOSED", "unedited", "integration"] {
        assert!(!said.contains(gone), "{gone}: {said}");
    }
    let start = all.iter().find(|t| t["function"]["name"] == "session_start").unwrap();
    let args = &start["function"]["parameters"]["properties"];
    assert!(args["related_ok"].is_null() && args["feel"].is_null());
    assert!(args["root"]["type"] == "string", "a lead places work on another machine: the argument stays");
    let roles = args["agent"]["description"].as_str().unwrap();
    for short in ["build: does one concrete task fully ·", "fix: repairs something broken ·", "lead: owns a project end to end ·", "review: read-only: analyses and reviews"] {
        assert!(roles.contains(short), "{short}: {roles}");
    }
    let (ok, out) = does(&url, &token, "session_start", json!({ "title": "Pin fix", "agent": "fix", "brief": "Reply with exactly: DONE" })).await;
    assert!(ok && out.starts_with("STARTED") && out.ends_with("Do not wait or poll: its report wakes you."), "{out}");
    assert!(!out.contains("Tell the user") && !out.contains("never say it is done"), "a lead does not speak: {out}");
}

/// The lead's text is kept as a file too, as it was written: neither constant drifts from it.
#[test]
fn both_lead_texts_are_the_file_word_for_word() {
    let file: Vec<&str> = include_str!("lead_tools_text.txt").split_whitespace().collect();
    for (which, text) in [("long", LEAD_TOOLS_PROMPT), ("short", LEAD_TOOLS_LITE)] {
        assert_eq!(text.split_whitespace().collect::<Vec<_>>(), file, "the {which} text");
    }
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

fn info(st: &AppState, id: &str) -> Value {
    st.sessions.lock().unwrap()[id].info.clone()
}

#[tokio::test]
async fn the_kept_list_is_stored_with_its_sessions_and_the_row_says_how_far() {
    let (st, url, main, lead) = home("lt-list").await;
    let worker = make(&st, "Config", "build", Some(&lead));
    let elsewhere = make(&st, "Voice", "lead", Some(&main));
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);
    let items = json!({ "todos": [
        { "content": "arguments", "status": "completed" },
        { "content": "config", "status": "in_progress", "session": "Config" },
        { "content": "app", "status": "pending", "waiting_on": "config and arguments" },
        { "content": "export", "status": "pending", "session": "Voice" },
        { "content": "old idea", "status": "cancelled" } ] });
    let (ok, out) = does(&url, &token, "todowrite", items.clone()).await;
    assert!(ok && out.starts_with("kept: 1 of 4 done"), "{out}");
    let kept = st.sessions.lock().unwrap()[&lead].todo.clone();
    assert_eq!(kept.len(), 5);
    let config = json!({ "id": worker, "title": "Config", "role": "build" });
    assert_eq!(kept[1]["session"], config, "one of its own: the app can open it, and says what it is");
    assert_eq!(kept[2]["waiting_on"], "config and arguments");
    assert_eq!(kept[3]["session"], json!({ "title": "Voice" }), "{elsewhere} is not below the lead: named only");
    assert_eq!(info(&st, &lead)["todo"], json!({ "done": 1, "total": 4, "now": "config" }));

    // a worker deleted since has no record to read: the list keeps what it had of it, asked by name or by id
    st.sessions.lock().unwrap().remove(&worker);
    for key in ["Config", worker.as_str()] {
        let mut again = items.clone();
        again["todos"][1]["session"] = json!(key);
        assert!(does(&url, &token, "todowrite", again).await.0);
        assert_eq!(st.sessions.lock().unwrap()[&lead].todo[1]["session"], config, "asked as {key}");
    }

    let (ok, out) = does(&url, &token, "todowrite", json!({ "todos": [{ "content": "x", "status": "done" }] })).await;
    assert!(!ok && out.contains("bad status"), "{out}");
    assert_eq!(st.sessions.lock().unwrap()[&lead].todo.len(), 5, "a refused list changes nothing");
    assert!(does(&url, &token, "todowrite", json!({ "todos": [] })).await.0);
    assert!(info(&st, &lead)["todo"].is_null());

    let integ = make(&st, "Ship it", "integrator", Some(&main));
    let run = open(&st, &integ, Kind::Claude).unwrap();
    let names: Vec<String> = tools(&url, &token_of(&run)).await.iter().map(|t| t["function"]["name"].as_str().unwrap().to_string()).collect();
    assert!(names.contains(&"todowrite".to_string()) && !names.contains(&"session_rename".to_string()), "{names:?}");
    assert_eq!(does(&url, &token_of(&run), "session_rename", json!({ "title": "Mine" })).await.0, false);
}

#[tokio::test]
async fn a_lead_renames_itself_and_is_still_found_by_the_old_name() {
    let (st, url, _, lead) = home("lt-rename").await;
    let worker = make(&st, "Pin fix", "fix", Some(&lead));
    crate::with_session(&st, &lead, |s| s.info["card"] = json!({ "topic": "Skins", "status": "working" }));
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);
    assert!(Run::note(&st, &lead).contains("This session is titled \"Skins\""));
    assert!(does(&url, &token, "session_hold", json!({ "id": worker, "reason": "wait" })).await.0);

    let (ok, out) = does(&url, &token, "session_rename", json!({ "title": "Skins · phone, desktop and voice" })).await;
    assert!(ok && out.starts_with("renamed:"), "{out}");
    let i = info(&st, &lead);
    assert_eq!((i["title"].as_str(), i["formerTitles"].clone()), (Some("Skins · phone, desktop and voice"), json!(["Skins"])));
    assert_eq!(i["card"]["topic"], "Skins · phone, desktop and voice");
    {
        let sessions = st.sessions.lock().unwrap();
        assert_eq!(tree::resolve(&sessions, "skins").as_deref(), Some(lead.as_str()), "the old name");
        assert_eq!(tree::unique_title(&sessions, "Skins"), "Skins 2", "no newcomer takes it");
        assert!(tree::score("skins", &sessions[&lead]) > 0.0);
    }
    assert!(Run::note(&st, &lead).contains("This session is titled \"Skins · phone, desktop and voice\""));
    // the hold it placed under its old name is still its own to lift
    let (ok, out) = does(&url, &token, "session_hold", json!({ "id": worker, "release": true })).await;
    assert!(ok && out.contains("lifted"), "{out}");
    // back to a name it had: its own, so no number
    assert!(does(&url, &token, "session_rename", json!({ "title": "Skins" })).await.0);
    assert_eq!(info(&st, &lead)["title"], "Skins");
    for bad in ["[MAIN]", "main", "   "] {
        assert!(!does(&url, &token, "session_rename", json!({ "title": bad })).await.0, "{bad:?}");
    }
    crate::with_session(&st, &lead, |s| s.info["nameByUser"] = json!(true));
    let (ok, out) = does(&url, &token, "session_rename", json!({ "title": "Skins and more" })).await;
    assert!(!ok && out.contains("the user named this session"), "{out}");
    assert_eq!(info(&st, &lead)["title"], "Skins");
    assert!(!Run::note(&st, &lead).contains("keep that name"), "the tool refuses: not said twice");
}

#[tokio::test]
async fn a_lead_started_by_a_lead_is_told_to_start_no_further_one() {
    let (st, url, _, lead) = home("lt-sub").await;
    let sub = make(&st, "Theme", "lead", Some(&lead));
    switch(&st, true);
    for (id, told) in [(&sub, true), (&lead, false)] {
        let run = open(&st, id, Kind::Claude).unwrap();
        let start = tools(&url, &token_of(&run)).await.into_iter().find(|t| t["function"]["name"] == "session_start").unwrap();
        let said = start["function"]["description"].as_str().unwrap();
        assert_eq!(said.contains("You are a sub-lead"), told, "{said}");
        for at_the_tool in ["private subagents", "Start independent parts together"] {
            assert!(said.contains(at_the_tool), "{at_the_tool}");
        }
        assert!(start["function"]["parameters"]["properties"]["brief"]["description"].as_str().unwrap().contains("own git worktree"));
    }
}

#[tokio::test]
async fn the_two_report_tools_end_the_reply_with_the_lines_the_brain_reads() {
    let (st, url, _, lead) = home("lt-lines").await;
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    let token = token_of(&run);
    let unsaid = |reply: &str| {
        let mut r = reply.to_string();
        add_said(&lead, &mut r);
        r
    };
    assert_eq!(unsaid("Two parts are out."), "Two parts are out.", "nothing called: nothing added");
    assert!(!does(&url, &token, "ask_user", json!({ "question": "which colour?" })).await.0, "no recommendation, no question");
    assert!(!does(&url, &token, "ask_user", json!({ "question": " ", "recommendation": "blue" })).await.0);
    assert!(does(&url, &token, "ask_user", json!({ "question": "Which accent colour?", "recommendation": "blue" })).await.0);
    assert!(does(&url, &token, "report_result", json!({ "result": "the export command works on main" })).await.0);
    let said = unsaid("Two parts are out.");
    assert_eq!(said, "Two parts are out.\n\nRESULT: the export command works on main\n\nQUESTION: Which accent colour? I suggest blue");
    assert_eq!(crate::asks::questions_of(&said), ["Which accent colour? I suggest blue"]);
    assert_eq!(crate::news::news_in(&said).as_deref(), Some("the export command works on main"));
    assert_eq!(unsaid("Done."), "Done.", "given once");
    // written by hand as well: asked once, and the written line keeps working
    assert!(does(&url, &token, "ask_user", json!({ "question": "Which accent colour?", "recommendation": "I suggest blue" })).await.0);
    assert_eq!(unsaid("QUESTION: Which accent colour? I suggest blue"), "QUESTION: Which accent colour? I suggest blue");
}

async fn reports_to(st: &AppState, from: &str, to: &str, reply: &str) -> Value {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let id = format!("msg_{}", N.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    let had = st.sessions.lock().unwrap()[to].inbox.len();
    let m = json!({ "info": { "id": id, "role": "assistant", "time": { "created": 1, "completed": 2 } }, "parts": [{ "type": "text", "text": reply }] });
    tree::on_turn_end(st, from, tree::Target::Local(to.into()), Ok(m));
    for _ in 0..1000 {
        if let Some(e) = st.sessions.lock().unwrap()[to].inbox.get(had) {
            return e.clone();
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("no report");
}

#[tokio::test]
async fn a_question_two_levels_down_rides_the_report_above_it() {
    let (st, _, _, lead) = home("lt-open").await;
    let sub = make(&st, "Theme", "lead", Some(&lead));
    let worker = make(&st, "Colour", "build", Some(&sub));
    let asked = "which accent colour? I suggest blue";
    crate::with_session(&st, &worker, |s| s.info["card"] = json!({ "status": "blocked", "needs": asked, "ask": [asked] }));

    assert!(reports_to(&st, &sub, &lead, "All done.").await["open_below"].is_null(), "off: as today");
    switch(&st, true);
    let e = reports_to(&st, &sub, &lead, "All done, really.").await;
    assert_eq!(e["status"], "done");
    assert_eq!(e["open_below"], json!([{ "id": worker, "title": "Colour", "asks": [asked] }]));
    assert!(e["needs"].as_str().unwrap().is_empty(), "information, not the sender's own question: {e}");
    let line = format!("Still unanswered under it: \"Colour\" (id={worker}) asks QUESTION: {asked}");
    assert!(tree::inbox_line(&e).contains(&line), "{}", tree::inbox_line(&e));
    assert!(tree::door_wake_text(std::slice::from_ref(&e)).contains(&line));
    // said again by the sender itself: once is enough
    let e = reports_to(&st, &sub, &lead, &format!("One thing is open.\nQUESTION: {asked}")).await;
    assert!(e["open_below"].is_null(), "{e}");
    // answered: the asker is at work again, and its card asks nothing
    crate::with_session(&st, &worker, |s| s.info["card"]["needs"] = json!(""));
    assert!(reports_to(&st, &sub, &lead, "Finished.").await["open_below"].is_null());
}

#[tokio::test]
async fn the_home_copy_of_another_roots_session_follows_its_rename() {
    let (st, _, _, lead) = home("lt-proxy").await;
    let proxy = make(&st, "Skins", "lead", Some(&lead));
    crate::with_session(&st, &proxy, |s| s.info["remote"] = json!({ "root": "lab", "id": "ses_there" }));
    let report = |title: &str, former: Value| json!({ "id": "evt_x", "title": title, "former": former, "status": "done", "relevance": "worth_knowing", "headline": "ok", "summary": "ok", "needs": "", "body": "ok" });
    let title = |st: &AppState| st.sessions.lock().unwrap()[&proxy].info["title"].as_str().unwrap().to_string();

    assert!(tree::accept_report(&st, &proxy, report("Something", json!(["Another name"]))));
    assert_eq!(title(&st), "Skins", "not a name of this one");
    assert!(tree::accept_report(&st, &proxy, report("Skins everywhere", json!(["Skins"]))));
    assert_eq!(title(&st), "Skins everywhere");
    assert_eq!(st.sessions.lock().unwrap()[&proxy].info["formerTitles"], json!(["Skins"]));
    crate::with_session(&st, &proxy, |s| s.info["nameByUser"] = json!(true));
    assert!(tree::accept_report(&st, &proxy, report("Skins 9", json!(["Skins everywhere"]))));
    assert_eq!(title(&st), "Skins everywhere", "the user's name for it stays");
}

#[tokio::test]
async fn the_home_copy_of_another_roots_session_keeps_its_list() {
    let (home, lab) = crate::roots::tests::two_roots().await;
    switch(&lab, true);
    let proxy = make(&home, "Skins", "lead", None);
    let lead = make(&lab, "Skins", "lead", None);
    let (known, unknown) = (make(&lab, "Pin fix", "fix", Some(&lead)), make(&lab, "Colour part", "build", Some(&lead)));
    let known_here = make(&home, "Pin fix", "fix", None);
    crate::with_session(&home, &proxy, |s| s.info["remote"] = json!({ "root": "lab", "id": lead }));
    crate::with_session(&home, &known_here, |s| s.info["remote"] = json!({ "root": "lab", "id": known }));
    crate::with_session(&lab, &lead, |s| s.info["report_to"] = json!({ "root": "home", "session": proxy }));
    let row = || home.sessions.lock().unwrap()[&proxy].info["todo"].clone();
    let kept = || home.sessions.lock().unwrap()[&proxy].todo.clone();

    let list = json!({ "todos": [{ "content": "arguments", "status": "completed", "session": known }, { "content": "config", "status": "in_progress", "session": unknown }] });
    assert!(keep_list(&lab, &lead, &list).0);
    until(|| row().is_object()).await;
    assert_eq!(row(), json!({ "done": 1, "total": 2, "now": "config" }));
    let items = kept();
    assert_eq!(items[0]["session"]["id"], known_here.as_str(), "the copy of that session here");
    assert!(items[1]["session"]["id"].is_null() && items[1]["session"]["title"] == "Colour part", "no copy here: no id — {items:?}");
    assert_eq!((items[0]["session"]["role"].as_str(), items[1]["session"]["role"].as_str()), (Some("fix"), Some("build")), "the role is read where the list is kept");

    assert!(keep_list(&lab, &lead, &json!({ "todos": [] })).0);
    until(|| row().is_null()).await;
    assert!(kept().is_empty());

    // the stamp is the one set where the list is kept, later at each change
    let stamp = |st: &AppState, id: &str| st.sessions.lock().unwrap()[id].info["todoAt"].as_u64().unwrap();
    let first = stamp(&lab, &lead);
    until(|| stamp(&home, &proxy) == first).await;
    assert!(keep_list(&lab, &lead, &list).0);
    assert!(stamp(&lab, &lead) > first);
    until(|| stamp(&home, &proxy) == stamp(&lab, &lead)).await;

    // a try made again arrives after a later change: the later one stays
    let sent = |at: u64, done: u64| json!({ "todos": [{ "content": format!("{done} done"), "status": "completed" }], "todo": { "done": done, "total": 5 }, "at": at });
    let later = stamp(&home, &proxy) + 10;
    assert!(keep_copy(&home, &proxy, &sent(later, 3)));
    assert!(keep_copy(&home, &proxy, &sent(later - 1, 2)), "the copy is there: nothing to try again");
    assert_eq!((row()["done"].as_u64(), kept()[0]["content"].as_str()), (Some(3), Some("3 done")));
    // and a list that was cleared stays cleared
    assert!(keep_copy(&home, &proxy, &json!({ "todos": [], "todo": null, "at": later + 1 })));
    assert!(keep_copy(&home, &proxy, &sent(later, 3)));
    assert!(row().is_null() && kept().is_empty(), "{}", row());

    // placed between two other machines: the one in between passes it on to home
    let between = make(&lab, "Far work", "lead", None);
    crate::with_session(&lab, &between, |s| {
        s.info["remote"] = json!({ "root": "mac", "id": "ses_mac" });
        s.info["home_proxy"] = json!(proxy);
    });
    crate::with_session(&home, &proxy, |s| s.info["remote"] = json!({ "root": "mac", "id": "ses_mac" }));
    let far = later + 10;
    assert!(keep_copy(&lab, &between, &json!({ "todos": [{ "content": "far", "status": "pending" }], "todo": { "done": 0, "total": 1, "now": "far" }, "at": far })));
    until(|| row().is_object()).await;
    assert_eq!((row()["now"].as_str(), stamp(&home, &proxy)), (Some("far"), far), "the stamp passed on as it was");
}

#[tokio::test]
async fn a_hold_is_the_session_that_placed_it_whatever_it_is_called() {
    let (st, url, _, lead) = home("lt-holdid").await;
    let worker = make(&st, "Pin fix", "fix", Some(&lead));
    switch(&st, true);
    let run = open(&st, &lead, Kind::Claude).unwrap();
    crate::holds::add(&st.data_dir, crate::holds::Hold { id: worker.clone(), by: "Skins".into(), by_id: Some("ses_other".into()), at: 1, reason: "not mine".into() }).unwrap();
    let (ok, out) = does(&url, &token_of(&run), "session_hold", json!({ "id": worker, "release": true })).await;
    assert!(!ok && out.contains("holds that session"), "the same name, another session: {out}");
    assert_eq!(crate::holds::list(&st.data_dir).len(), 1);
}
