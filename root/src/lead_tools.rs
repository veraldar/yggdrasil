//! Session tools for a lead that runs on Claude Code. The lead's instructions say `session_start` and `session_send`, and
//! the brain's own engine gives them; a Claude Code turn had no such tools, so a lead did the work itself or posted to the
//! brain with `curl`. OFF unless `<data>/lead-tools.json` says `{"on": true}`; read at each use, so no restart either way.
//!
//! When it is on, a Claude Code turn of a role that may manage sessions (lead, integrator, a marketer that may; never MAIN)
//! is started with one MCP server of the brain's own (`<brain> mcp-tree <url>`), and a built-in lead reads the
//! instructions that fit (`role_text`). Nothing is taken away: the turn keeps every tool it had.
//!
//! Who calls is the run, not a name the caller gives: each run gets its own token, which only its MCP server's environment
//! holds, and the brain forgets it when the run ends. A call goes through `tree::run` like MAIN's (questions, the session
//! limit, related work, quotes). It stops a mix-up, it is no sandbox: a session with a shell can still read another
//! process's environment or post to the brain.

use crate::{AppState, harness::Kind, profiles, tree};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

const SERVER: &str = "tree";
const PREFIX: &str = "mcp__tree__";
const HEADER: &str = "x-ygg-run";
const TOKEN_ENV: &str = "YGG_RUN_TOKEN";
/// `session_close` only suggests here; `switch_root` and the route ledger are MAIN's. The last four are the run's own,
/// not MAIN's tree tools: a lead's title, the kept list, and the two lines a report is read by (`QUESTION:`, `RESULT:`).
const TOOLS: [&str; 10] = ["session_start", "session_send", "session_read", "sessions_find", "session_hold", "session_close", "session_rename", "todowrite", "ask_user", "report_result"];

/// session → what `report_result` and `ask_user` put on its reply when the turn ends: (results, questions)
static SAID: LazyLock<Mutex<HashMap<String, (Vec<String>, Vec<(String, String)>)>>> = LazyLock::new(Default::default);

/// token → the session whose run holds it
static RUNS: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub fn on(dir: &Path) -> bool {
    std::fs::read_to_string(dir.join("lead-tools.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|v| v["on"] == true)
}

/// The built-in lead's instructions when its session tools work (`on`, and the turn has them). A text of the owner's own
/// stays.
pub fn role_text(dir: &Path, p: &mut profiles::Profile) {
    if p.name != "lead" || !on(dir) {
        return;
    }
    if p.prompt == profiles::LEAD_PROMPT {
        p.prompt = profiles::LEAD_TOOLS_PROMPT.into();
    }
    if p.prompt_lite.as_deref() == Some(profiles::LEAD_LITE) {
        p.prompt_lite = Some(profiles::LEAD_TOOLS_LITE.into());
    }
}

/// The role of `id`, when its runs get the tools.
fn manager(st: &AppState, id: &str) -> Option<profiles::Profile> {
    if !on(&st.data_dir) {
        return None;
    }
    let p = crate::session_profile(st, id);
    (p.sessions && p.name != "coordinator").then_some(p)
}

/// One Claude Code run's tools: its token and the MCP config that carries it. Both go when this is dropped.
pub struct Run {
    token: String,
    config: PathBuf,
}

impl Drop for Run {
    fn drop(&mut self) {
        RUNS.lock().unwrap().remove(&self.token);
        let _ = std::fs::remove_file(&self.config);
    }
}

/// Folder of the runs' MCP configs; emptied at boot (a killed brain leaves files whose tokens are dead).
pub fn runs_dir(data: &Path) -> PathBuf {
    data.join("run-tools")
}

fn token() -> String {
    format!("run-{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// The tools for a turn of `id` on `kind`, cold or resumed. `None`: off, another engine, or a role that manages nothing.
pub fn open(st: &AppState, id: &str, kind: Kind) -> Option<Run> {
    if kind != Kind::Claude {
        return None;
    }
    manager(st, id)?;
    let listen = std::env::var("YGG_LISTEN").unwrap_or_else(|_| "127.0.0.1:4096".into());
    let api = format!("http://{}", listen.replace("0.0.0.0", "127.0.0.1"));
    match write_run(&st.data_dir, &api, id) {
        Ok(run) => Some(run),
        Err(e) => {
            eprintln!("lead-tools: no tools for {id}: {e}");
            None
        }
    }
}

fn write_run(data: &Path, api: &str, id: &str) -> std::io::Result<Run> {
    use std::io::Write as _;
    let exe = std::env::current_exe()?.to_string_lossy().into_owned();
    let dir = runs_dir(data);
    std::fs::create_dir_all(&dir)?;
    // the harness runs in the session's folder: the path must not be relative
    let config = std::fs::canonicalize(&dir)?.join(format!("{}.json", uuid::Uuid::new_v4().simple()));
    let token = token();
    // `alwaysLoad`: Claude Code otherwise keeps an MCP server's tools behind its ToolSearch, names only
    let mcp = json!({ "mcpServers": { SERVER: { "command": exe, "args": ["mcp-tree", api], "env": { TOKEN_ENV: token }, "alwaysLoad": true } } });
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    opts.open(&config)?.write_all(mcp.to_string().as_bytes())?;
    RUNS.lock().unwrap().insert(token.clone(), id.to_string());
    Ok(Run { token, config })
}

impl Run {
    pub fn args(&self) -> Vec<String> {
        vec!["--mcp-config".into(), self.config.to_string_lossy().into_owned()]
    }

    /// What the turn is told beside its role: a lead, its own title (what it renames when the topic outgrows it).
    /// Everything else is said by the tools themselves.
    pub fn note(st: &AppState, id: &str) -> String {
        if crate::session_profile(st, id).name != "lead" {
            return String::new();
        }
        let sessions = st.sessions.lock().unwrap();
        sessions.get(id).map(|s| format!("This session is titled \"{}\".", tree::title_of(s))).unwrap_or_default()
    }
}

/// The turn of `id` ended with `reply`: what its two report tools were given becomes the lines the brain reads a report
/// by, so the question goes up the tree and the result is passed on exactly as a written line would. The question last:
/// it runs to the end of a report.
pub fn add_said(id: &str, reply: &mut String) {
    let Some((results, asks)) = SAID.lock().unwrap().remove(id) else { return };
    let mut lines = Vec::new();
    if !results.is_empty() {
        lines.push(format!("RESULT: {}", results.join("; ")));
    }
    let written = crate::asks::questions_of(reply);
    for (q, r) in asks {
        if !written.iter().any(|w| w.starts_with(&q) || tree::same_question(w, &q)) {
            let low = r.to_lowercase();
            let lead = if low.starts_with("i suggest") || low.starts_with("i recommend") { "" } else { "I suggest " };
            lines.push(format!("QUESTION: {q} {lead}{r}"));
        }
    }
    for l in lines {
        if !reply.is_empty() {
            reply.push_str("\n\n");
        }
        reply.push_str(&l);
    }
}

/// A tool call as Claude Code names it, under the name every other engine stores: the checks, the app and the librarian
/// read `session_start`.
pub fn bare(name: String) -> String {
    match name.strip_prefix(PREFIX) {
        Some(t) if TOOLS.contains(&t) => t.to_string(),
        _ => name,
    }
}

/// The tools that are the run's own.
fn own_schemas() -> [Value; 4] {
    let tool = |name: &str, description: &str, properties: Value, required: &[&str]| {
        json!({ "type": "function", "function": { "name": name, "description": description, "parameters": { "type": "object", "properties": properties, "required": required } } })
    };
    let s = |d: &str| json!({ "type": "string", "description": d });
    [
        tool(
            "session_rename",
            "Rename this session when its topic has outgrown the title: the topic word first, then the scope.",
            json!({ "title": s("the new title, 2-6 words") }),
            &["title"],
        ),
        tool(
            "todowrite",
            "Your kept to-do list, which the user sees. Send the whole list each time, waiting parts included, one item per outcome.",
            json!({ "todos": { "type": "array", "items": { "type": "object", "properties": {
                "content": s("the outcome, short"),
                "status": { "type": "string", "enum": ["pending", "in_progress", "completed", "cancelled"], "description": "completed = you checked it" },
                "session": s("id or title of the session doing it; leave out when it is you"),
                "waiting_on": s("what it waits for") }, "required": ["content", "status"] } } }),
            &["todos"],
        ),
        tool(
            "ask_user",
            "Ask for what only the user can decide.",
            json!({ "question": s("one question"), "recommendation": s("the answer you recommend") }),
            &["question", "recommendation"],
        ),
        tool(
            "report_result",
            "Report something that can be used now while other work goes on. While something runs under you, your reply does not reach MAIN; this does.",
            json!({ "result": s("what can be used, one sentence") }),
            &["result"],
        ),
    ]
}

/// How far a list is: `{done, total, now}`, cancelled items left out. `None`: no list.
pub fn progress(todos: &[Value]) -> Option<Value> {
    let live: Vec<&Value> = todos.iter().filter(|t| t["status"] != "cancelled").collect();
    let now = ["in_progress", "pending"].iter().find_map(|st| live.iter().find(|t| t["status"] == *st)).map(|t| t["content"].clone());
    (!live.is_empty()).then(|| json!({ "done": live.iter().filter(|t| t["status"] == "completed").count(), "total": live.len(), "now": now }))
}

/// A session's list is kept where it runs, and every copy of the session on another machine gets it at each change:
/// the one that asked for the work (`report_to`) and home's, when the work was placed between two others. (The live
/// feed is followed only while a turn posted from there runs, and a lead's later turns are its own.)
pub(crate) fn share_list(st: &AppState, id: &str, list: &Value) {
    let home = st.config.peers.home.clone();
    let mut copies: Vec<(String, String)> = {
        let sessions = st.sessions.lock().unwrap();
        let Some(s) = sessions.get(id) else { return };
        let asked = s.info["report_to"]["root"].as_str().zip(s.info["report_to"]["session"].as_str());
        asked.map(|(r, p)| (r.to_string(), p.to_string())).into_iter().chain(home.zip(s.info["home_proxy"].as_str().map(String::from))).collect()
    };
    copies.dedup();
    for (root, proxy) in copies {
        let (st, mut body) = (st.clone(), list.clone());
        body["proxy"] = json!(proxy);
        tokio::spawn(async move {
            for attempt in 1..=3u64 {
                match crate::peers::call(&st, &root, "POST", "/tree/list", Some(body.clone()), 15).await {
                    Ok(_) => return,
                    // a machine from before the list: it has nowhere to keep it
                    Err(e) if e.contains(": 404 ") => return,
                    Err(e) => eprintln!("list to {root} failed ({attempt}/3): {e}"),
                }
                tokio::time::sleep(std::time::Duration::from_secs(5 * attempt)).await;
            }
        });
    }
}

/// An item's session is one of the other machine's: its copy here when there is one, else its title alone.
pub(crate) fn localize(st: &AppState, root: &str, proxy: &str, todos: &mut [Value]) {
    let sessions = st.sessions.lock().unwrap();
    for item in todos {
        let Some(there) = item["session"]["id"].as_str().filter(|id| *id != proxy).map(String::from) else { continue };
        match sessions.iter().find(|(_, s)| s.info["remote"]["root"] == root && s.info["remote"]["id"] == there.as_str()) {
            Some((here, _)) => item["session"]["id"] = json!(here),
            None => {
                item["session"].as_object_mut().map(|o| o.remove("id"));
            }
        }
    }
}

/// The copy here of another machine's session takes its list and how far it is. Each list goes out on its own and is
/// tried again after a pause, so one can arrive after a later one: `at`, set where the list is kept and passed on
/// unchanged, says which, and the older is dropped. `false`: no such copy.
pub(crate) fn keep_copy(st: &AppState, proxy: &str, list: &Value) -> bool {
    let Some((root, _)) = crate::peers::remote_of(st, proxy) else { return false };
    // held by home as well: it gets what was sent, and reads it as this machine does
    share_list(st, proxy, list);
    let mut todos = list["todos"].as_array().cloned().unwrap_or_default();
    localize(st, &root, proxy, &mut todos);
    let (summary, at) = (list["todo"].clone(), list["at"].as_u64().unwrap_or(0));
    let info = crate::with_session(st, proxy, |s| {
        if s.info["todoAt"].as_u64().is_some_and(|have| at < have) {
            return None;
        }
        s.todo = todos.clone();
        if let Some(info) = s.info.as_object_mut() {
            info.insert("todoAt".into(), json!(at));
            match summary.is_object() {
                true => info.insert("todo".into(), summary.clone()),
                false => info.remove("todo"),
            };
        }
        Some(s.info.clone())
    });
    let Some(info) = info else { return false };
    let Some(info) = info else { return true };
    crate::publish(st, "todo.updated", json!({ "sessionID": proxy, "todos": todos }));
    crate::publish(st, "session.updated", json!({ "info": info }));
    true
}

/// `POST /tree/list` — the to-do list of a session another machine runs, for the copy of it here.
pub async fn post_list(State(st): State<AppState>, headers: HeaderMap, Json(mut body): Json<Value>) -> Response {
    if !st.config.peers.authorized(&headers) {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "peer token" }))).into_response();
    }
    let Some(proxy) = body["proxy"].as_str().map(String::from) else { return (StatusCode::BAD_REQUEST, Json(json!({ "error": "proxy required" }))).into_response() };
    if let crate::peers::Caller::Root(name) = st.config.peers.caller(&headers) {
        if name.is_some_and(|n| !crate::roots::runs_or_placed(&st, &proxy, &n)) {
            return (StatusCode::FORBIDDEN, Json(json!({ "error": "that session is not yours to report on" }))).into_response();
        }
        crate::sender::defuse_all(&mut body);
    }
    match keep_copy(&st, &proxy, &body) {
        true => Json(true).into_response(),
        // (not "404": the caller reads that as a machine without this route)
        false => (StatusCode::GONE, Json(json!({ "error": "no such session here" }))).into_response(),
    }
}

/// `todowrite` from a run: the whole list, each item with the session that does it (one of this session's own, so that
/// the app can open it, with its role, which the app names it by) and what it waits for. A session deleted since has no
/// record to read: the item keeps what the list before had of it.
fn keep_list(st: &AppState, id: &str, input: &Value) -> (bool, String) {
    let mut todos = match crate::tools::todowrite(input) {
        Ok((_, kept)) => kept["todos"].as_array().cloned().unwrap_or_default(),
        Err(no) => return (false, no),
    };
    {
        let sessions = st.sessions.lock().unwrap();
        let below = tree::descendants(&sessions, id);
        let before = sessions.get(id).map(|s| s.todo.clone()).unwrap_or_default();
        let text = |v: &Value| v.as_str().map(str::trim).filter(|v| !v.is_empty()).map(String::from);
        for (i, item) in todos.iter_mut().enumerate() {
            let given = &input["todos"][i];
            if let Some(w) = text(&given["waiting_on"]) {
                item["waiting_on"] = json!(w);
            }
            if let Some(key) = text(&given["session"]) {
                item["session"] = match tree::resolve(&sessions, &key).filter(|t| below.contains(t)) {
                    Some(t) => {
                        let worker = sessions.get(&t);
                        let mut it = json!({ "id": t, "title": worker.map(tree::title_of) });
                        if let Some(role) = worker.and_then(|w| w.info["agent"].as_str()) {
                            it["role"] = json!(role);
                        }
                        it
                    }
                    None => {
                        let had = before.iter().map(|b| &b["session"]).find(|b| b["id"] == key.as_str() || b["title"] == key.as_str());
                        had.cloned().unwrap_or_else(|| json!({ "title": key }))
                    }
                };
            }
        }
    }
    let said = match progress(&todos) {
        Some(p) => format!("kept: {} of {} done. The user sees this list.", p["done"], p["total"]),
        None => "kept: the list is empty".into(),
    };
    crate::set_todo(st, id, todos);
    (true, said)
}

/// The brain's tree tools are described for MAIN. A run reads them in these words: what the tool is for and what to put
/// in each argument; what it refuses or does by itself, its answer says. A description, then arguments, by tool.
fn plain(tool: &str) -> (&'static str, &'static [(&'static str, &'static str)]) {
    match tool {
        "sessions_find" => (
            "Find sessions by topic or project before starting a new one.",
            &[("archived", "false leaves closed sessions out")],
        ),
        "session_start" => (
            "Start a new session under you; it reports back. The user sees these sessions, unlike private subagents; never call the brain directly. Start independent parts together.",
            &[
                ("title", "short topic title, 2-6 words"),
                ("brief", "self-contained instructions: goal, constraints, paths, what done means, needed facts; builders working side by side each need their own git worktree and branch"),
                // (a lead places work on another machine as MAIN does: only a joined root's MAIN is refused)
                ("root", "optional: another machine to run it on"),
                ("attach", "true = send the user's attached files along"),
                ("from", "optional: a terminal session (term:…) or a session here, to start as a copy of it with its whole context"),
            ],
        ),
        "session_send" => ("Send a follow-up to a session that exists; it keeps its context.", &[("attach", "true = send the user's attached files along")]),
        "session_hold" => (
            "Hold a session and everything under it when its order was misread or the user did not ask for it. release=true lifts it, only on the user's explicit yes.",
            &[("reason", "why"), ("release", "true = lift the hold")],
        ),
        "session_close" => ("Suggest closing one of your sessions.", &[]),
        _ => ("", &[]),
    }
}

/// One short description of a role: its first clause.
fn short(description: &str) -> &str {
    let d = description.split(';').next().unwrap_or_default().trim();
    // (`read-only: analyses …` is one clause; `owns a release window: merges …` is a headline and its list)
    d.split_once(':').filter(|(head, _)| head.split_whitespace().count() > 2).map_or(d, |(head, _)| head.trim())
}

/// The tools as this session gets them: the brain's own schemas, less what a lead has no use for, and the run's own.
fn given(st: &AppState, id: &str, p: &profiles::Profile) -> Vec<Value> {
    let sub_lead = {
        let sessions = st.sessions.lock().unwrap();
        let above = sessions.get(id).and_then(|s| s.info["parentID"].as_str()).and_then(|p| sessions.get(p));
        p.name == "lead" && above.is_some_and(|a| crate::profile_name_of(st, &a.info) == "lead")
    };
    let (mut list, roles) = {
        let profiles = st.config.profiles.read().unwrap();
        let roles: Vec<String> = profiles
            .by_name
            .values()
            .filter(|r| r.name != "coordinator")
            .map(|r| Some(short(&r.description)).filter(|d| !d.is_empty()).map_or_else(|| r.name.clone(), |d| format!("{}: {d}", r.name)))
            .collect();
        (tree::schemas(&profiles), roles.join(" · "))
    };
    list.extend(own_schemas());
    list.retain(|t| {
        let name = t["function"]["name"].as_str().unwrap_or_default();
        TOOLS.contains(&name) && p.check(name, &Value::Null).is_ok() && (name != "session_rename" || p.name == "lead")
    });
    for t in &mut list {
        let f = &mut t["function"];
        // `feel` colours the line MAIN says aloud with a call
        if let Some(props) = f["parameters"]["properties"].as_object_mut() {
            props.remove("feel");
        }
        if let Some(req) = f["parameters"]["required"].as_array_mut() {
            req.retain(|r| r != "feel");
        }
        let name = f["name"].as_str().unwrap_or_default().to_string();
        let (what, args) = plain(&name);
        if !what.is_empty() {
            f["description"] = json!(what);
        }
        if let Some(props) = f["parameters"]["properties"].as_object_mut() {
            for (arg, said) in args {
                if let Some(a) = props.get_mut(*arg) {
                    a["description"] = json!(said);
                }
            }
            // a lead's start is never held as related work (tree.rs): nothing to override
            props.remove("related_ok");
        }
        if name == "session_start" {
            f["parameters"]["properties"]["agent"]["description"] = json!(format!("the role, from the work — {roles}"));
            if sub_lead {
                let d = format!("{} You are a sub-lead: start no `lead`.", f["description"].as_str().unwrap_or_default());
                f["description"] = json!(d);
            }
        }
        if name == "session_close" {
            f["parameters"] = json!({ "type": "object", "properties": { "id": { "type": "string", "description": "session id (or exact title)" }, "reason": { "type": "string", "description": "why" } }, "required": ["id", "reason"] });
        }
    }
    list
}

/// The session whose run sent these headers.
fn caller(headers: &HeaderMap) -> Option<String> {
    let token = headers.get(HEADER)?.to_str().ok()?;
    RUNS.lock().unwrap().get(token).cloned()
}

const NO_RUN: &str = "permission denied: no running turn holds this token";

/// `GET /run-tools` (header `x-ygg-run`) — the run's tools.
pub async fn list(State(st): State<AppState>, headers: HeaderMap) -> Json<Value> {
    let tools = caller(&headers).and_then(|id| manager(&st, &id).map(|p| given(&st, &id, &p))).unwrap_or_default();
    Json(Value::Array(tools))
}

/// `POST /run-tools {name, input}` — one call, as the run's own session.
pub async fn call(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Json<Value> {
    let (ok, output) = match caller(&headers) {
        Some(id) => run_call(&st, &id, body["name"].as_str().unwrap_or_default(), body["input"].clone()).await,
        None => (false, NO_RUN.into()),
    };
    Json(json!({ "ok": ok, "output": crate::secrets::scrub(&output) }))
}

async fn run_call(st: &AppState, id: &str, name: &str, mut input: Value) -> (bool, String) {
    let Some(p) = manager(st, id).filter(|p| given(st, id, p).iter().any(|t| t["function"]["name"] == name)) else {
        return (false, format!("permission denied: this session has no tool {name:?}"));
    };
    if !input.is_object() {
        input = json!({});
    }
    if let Err(no) = p.check(name, &input) {
        return (false, no);
    }
    if name == "todowrite" {
        return keep_list(st, id, &input);
    }
    let text = |k: &str| input[k].as_str().map(|v| tree::one_line(v, 600)).filter(|v| !v.is_empty());
    if name == "ask_user" {
        let (Some(q), Some(r)) = (text("question"), text("recommendation")) else { return (false, "both a question and your recommendation are required".into()) };
        SAID.lock().unwrap().entry(id.to_string()).or_default().1.push((q, r));
        return (true, "noted: it goes up the tree when this turn ends. Carry on with what does not depend on the answer.".into());
    }
    if name == "report_result" {
        let Some(said) = text("result") else { return (false, "result required".into()) };
        SAID.lock().unwrap().entry(id.to_string()).or_default().0.push(said);
        return (true, "noted: it goes up when this turn ends.".into());
    }
    if name == "session_rename" {
        return match tree::rename(st, id, input["title"].as_str().unwrap_or_default()) {
            Ok(said) => (true, said),
            Err(no) => (false, no),
        };
    }
    if name == "session_close" {
        input["suggest"] = json!(true);
    }
    if name == "session_hold" {
        if let Some(no) = others_hold(st, id, &input) {
            return (false, no);
        }
    }
    let mut out = tree::run(st, id, name, &input).await;
    if name == "session_start" {
        if let Some((before, after)) = out.output.split_once(" Tell the user it is on its way") {
            let rest = after.split_once("never say it is done.").map_or("", |(_, rest)| rest);
            out.output = format!("{before}{rest}");
        }
    }
    if out.ok && matches!(name, "session_start" | "session_send") {
        out.output.push_str(" Do not wait or poll: its report wakes you.");
    }
    (out.ok, out.output)
}

/// A hold another session placed is not this one's to lift or to overwrite (a new hold replaces the old one, and its
/// writer may lift it).
fn others_hold(st: &AppState, id: &str, input: &Value) -> Option<String> {
    // a hold says which session wrote it; an older record names it by title, so a renamed lead's old names count too
    let (target, me) = {
        let sessions = st.sessions.lock().unwrap();
        let target = tree::resolve(&sessions, input["id"].as_str().unwrap_or_default())?;
        let me: Vec<String> = sessions.get(id).into_iter().flat_map(|s| std::iter::once(tree::title_of(s)).chain(tree::former_titles(s).map(String::from))).collect();
        (target, me)
    };
    let hold = crate::holds::list(&st.data_dir).into_iter().find(|h| h.id == target && h.by_id.as_deref().map_or_else(|| !me.contains(&h.by), |by| by != id))?;
    Some(format!("not changed: {} holds that session, and only they or the user lift it", hold.by))
}

/// `<brain> mcp-tree <brain url>`: the run's tools as an MCP server on stdio, one JSON-RPC message a line. The run's token
/// comes by the environment.
pub async fn mcp(api: &str) -> i32 {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let token = std::env::var(TOKEN_ENV).unwrap_or_default();
    // the brain is on this computer: never through a proxy of the environment
    let Ok(http) = reqwest::Client::builder().no_proxy().build() else { return 1 };
    let url = format!("{}/run-tools", api.trim_end_matches('/'));
    let (mut lines, mut out) = (BufReader::new(tokio::io::stdin()).lines(), tokio::io::stdout());
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(q) = serde_json::from_str::<Value>(&line) else { continue };
        if q["id"].is_null() {
            continue; // a notification
        }
        let ask = |r: reqwest::RequestBuilder| {
            let r = r.header(HEADER, &token);
            async move { r.send().await.map_err(|e| e.to_string())?.json::<Value>().await.map_err(|e| e.to_string()) }
        };
        let answer = match q["method"].as_str().unwrap_or_default() {
            "initialize" => Ok(json!({ "protocolVersion": q["params"]["protocolVersion"], "capabilities": { "tools": {} }, "serverInfo": { "name": SERVER, "version": "1" } })),
            "ping" => Ok(json!({})),
            "tools/list" => {
                let list = ask(http.get(&url)).await.unwrap_or_default();
                let tools: Vec<Value> = list.as_array().into_iter().flatten().map(|t| json!({ "name": t["function"]["name"], "description": t["function"]["description"], "inputSchema": t["function"]["parameters"] })).collect();
                Ok(json!({ "tools": tools }))
            }
            "tools/call" => {
                let (ok, text) = match ask(http.post(&url).json(&json!({ "name": q["params"]["name"], "input": q["params"]["arguments"] }))).await {
                    Ok(r) => (r["ok"] == true, r["output"].as_str().unwrap_or("no answer").to_string()),
                    Err(e) => (false, format!("the brain did not answer: {e}")),
                };
                Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": !ok }))
            }
            m => Err(json!({ "code": -32601, "message": format!("no method {m}") })),
        };
        let mut reply = json!({ "jsonrpc": "2.0", "id": q["id"] });
        match answer {
            Ok(r) => reply["result"] = r,
            Err(e) => reply["error"] = e,
        }
        if out.write_all(format!("{reply}\n").as_bytes()).await.is_err() || out.flush().await.is_err() {
            break;
        }
    }
    0
}

#[cfg(test)]
#[path = "lead_tools_tests.rs"]
mod tests;
