//! Topic limits (owner 12-31, "yes on test simulation first"): MAIN reaches topic leads only, a lead hands every
//! piece to a session of its own and builds nothing itself. OFF unless `<data>/topic-limits.json` says
//! `{"on": true, "ships": "<the release lead's id>"}`; the file is read at each use, so turning it off needs no restart.
//!
//! Four things change when it is on:
//! - a role's tools (`trim`): MAIN and a lead keep only the session tools, a review loses its shell;
//! - who starts and messages whom (`refusal`; the HTTP door asks the same, a session with a shell can post there);
//! - a Claude Code turn of such a role is started with those tools only, and gets the session tools from the brain
//!   (`bind`, `mcp`): until now a role's tools held on the brain's own engine alone, and a lead on Claude Code
//!   started its sub-sessions with `curl`;
//! - only the release lead's own `integrator` session builds and deploys a release (`ship_refusal`).
//!
//! It stops a habit, it is no sandbox: a session with a shell can still act as another one.

use crate::{AppState, Session, harness::Kind, profiles::{Profile, Rule}, tree};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;

pub struct Limits {
    /// the lead whose sessions may release
    ships: Option<String>,
}

pub fn limits(dir: &Path) -> Option<Limits> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("topic-limits.json")).ok()?).ok()?;
    (v["on"] == true).then(|| Limits { ships: v["ships"].as_str().filter(|s| !s.is_empty()).map(String::from) })
}

fn on(st: &AppState) -> bool {
    limits(&st.data_dir).is_some()
}

fn bound(role: &str) -> bool {
    matches!(role, "lead" | "review")
}

const LEAD_TEXT: &str = "\n\nYou have the session tools only: no shell, no files. Every part of the work, small ones too, goes to a session \
of yours (`session_start`: `review` to look or to plan, `fix` for something broken, `build` for the rest); a later step of the same \
piece goes to the session that did it (`session_send`). A New route item passed to you is a pitch: one `review` writes it, its id in \
the brief, and nothing is built from it before an order. You read their reports, have a claim checked by another session when it matters, \
and report the whole. Releasing is the release lead's: your report names the branch and the commit.";
const MAIN_TEXT: &str = "\n\nYou start and message topic leads only. Find the topic first: the open leads in the [tree] view are the topics, \
each by its plain name; a request goes to its lead with `session_send`, whatever its size (a fix, a question, a review). `session_start` \
is for a topic no open lead covers, and always with agent `lead`. Where anything else you read says to start a session of another role \
(a route item, Broken or New alike, a review, research, a release), send it to the topic's lead instead: a route item with its id in \
the message (a New one is a pitch: the lead has it written), a finished branch to the release lead. A question that needs a look goes \
the same way, your message being their words in quotes and your question, every sentence ending in \"?\".";

/// The role as the limits leave it.
pub fn trim(st: &AppState, p: &mut Profile) {
    if !on(st) {
        return;
    }
    let rule = |permission: &str, allow: bool| Rule { permission: permission.into(), pattern: "*".into(), allow };
    let text = match p.name.as_str() {
        "coordinator" => {
            p.rules = vec![rule("*", false)];
            MAIN_TEXT
        }
        "lead" => {
            p.rules = vec![rule("*", false), rule("todowrite", true)];
            LEAD_TEXT
        }
        "integrator" => return,
        "review" => {
            p.rules.push(rule("bash", false));
            return;
        }
        _ => {
            p.sessions = false;
            return;
        }
    };
    p.prompt.push_str(text);
    if let Some(lite) = p.prompt_lite.as_mut() {
        lite.push_str(text);
    }
}

/// May a session of `role` run on this harness? Only Claude Code can be held to a role's tools one turn at a time
/// (Antigravity takes its MCP servers from the owner's own settings file); elsewhere a lead would keep its shell.
pub fn runs_on(st: &AppState, role: &str, kind: Kind) -> bool {
    kind == Kind::Claude || !bound(role) || !on(st)
}

pub fn harness_refusal(st: &AppState, role: &str, kind: Kind) -> Option<String> {
    (!runs_on(st, role, kind)).then(|| format!("the topic limits are on: a {role} runs on Claude Code only, {} cannot be held to its tools", kind.name()))
}

fn role_of(st: &AppState, sessions: &HashMap<String, Session>, id: &str) -> String {
    sessions.get(id).map(|s| crate::profile_name_of(st, &s.info)).unwrap_or_default()
}

/// The open topics, as MAIN reads them in a refusal.
fn topics(st: &AppState, sessions: &HashMap<String, Session>, main: &str) -> String {
    let mut t: Vec<String> = sessions
        .values()
        .filter(|s| s.info["parentID"] == main && !tree::is_archived(s) && !tree::is_test(s) && crate::profile_name_of(st, &s.info) == "lead")
        .map(|s| s.info["title"].as_str().unwrap_or_default().to_string())
        .collect();
    t.sort();
    if t.is_empty() { "none yet".into() } else { t.join(", ") }
}

/// Why `caller` may not start or message this. `None` = it may (or the limits are off).
pub fn refusal(st: &AppState, caller: &str, tool: &str, input: &Value) -> Option<String> {
    let lim = limits(&st.data_dir)?;
    // (read before the lock below: it takes it itself)
    let terminal = crate::tree::user_asked_for_terminal(st, caller);
    let sessions = st.sessions.lock().unwrap();
    let role = role_of(st, &sessions, caller);
    let manages = matches!(role.as_str(), "coordinator" | "lead" | "integrator");
    match tool {
        // a copy of a terminal's conversation (`from`) is a worker with a shell, whatever role is named
        // (tree.rs start_from): MAIN makes one only when the person's own message is about their terminal
        "session_start" if role == "coordinator" && input["from"].as_str().is_some_and(|f| !f.trim().is_empty()) => (!terminal).then(|| {
            format!("not started: a copy of a conversation is no topic lead. Send the work to the lead of its topic with session_send (open topics: {}).", topics(st, &sessions, caller))
        }),
        "session_start" => {
            let asked = crate::profiles::Profiles::resolve(input["agent"].as_str().unwrap_or("build"));
            match role.as_str() {
                "coordinator" if asked != "lead" => Some(format!(
                    "not started: you start topic leads only, never a {asked}. Send this to the lead of its topic with session_send (open topics: {}); only when none fits, session_start with agent \"lead\".",
                    topics(st, &sessions, caller)
                )),
                "coordinator" => None,
                "lead" | "integrator" if asked == "lead" => Some("not started: a lead starts review, fix and build sessions, no other lead. New topics are MAIN's to open: name it in your report.".into()),
                "lead" | "integrator" if asked == "integrator" && lim.ships.as_deref() != Some(caller) => {
                    Some("not started: only the release lead starts an integrator. Report the branch and the commit; the release lead takes it from there.".into())
                }
                "lead" | "integrator" => None,
                _ => Some(format!("not started: a {role} starts no sessions. Name the work in your report; the lead above you hands it out.")),
            }
        }
        "session_send" => {
            let key = input["id"].as_str().unwrap_or_default();
            // typed into the person's terminal, or (open nowhere) continued here as a session under the caller
            if key.trim().starts_with("term:") {
                return (manages && !terminal).then(|| "not sent: a terminal conversation is the person's own. It gets a message only when their message is about their terminal.".into());
            }
            let target = tree::resolve(&sessions, key)?;
            let s = sessions.get(&target)?;
            match role.as_str() {
                // a lead, another root's MAIN, and a session whose question the owner answers
                "coordinator" => {
                    let lead = role_of(st, &sessions, &target) == "lead" && s.info["parentID"] == caller;
                    // (a session here that holds a terminal's conversation: theirs too)
                    if lead || crate::roots::is_root_main(s) || tree::holds_question(s) || (terminal && s.info["harness"]["attached"] == true) {
                        return None;
                    }
                    let above = s.info["parentID"].as_str().filter(|p| role_of(st, &sessions, p) == "lead").and_then(|p| sessions.get(p));
                    let to = above.map(|l| format!("its lead is \"{}\"", l.info["title"].as_str().unwrap_or_default())).unwrap_or_else(|| format!("open topics: {}", topics(st, &sessions, caller)));
                    Some(format!("not sent: you message topic leads only. Send it to the lead of its topic ({to})."))
                }
                "lead" | "integrator" if tree::descendants(&sessions, caller).contains(&target) => None,
                // its report going up (the session tool itself reaches no parent; the HTTP door does)
                "lead" | "integrator" if sessions.get(caller).is_some_and(|c| c.info["parentID"] == target.as_str()) => None,
                "lead" | "integrator" => Some("not sent: a lead messages its own sessions only. Put it in your report: MAIN passes it to the other topic.".into()),
                // a worker answers the session above it, nobody else
                _ if sessions.get(caller).is_some_and(|c| c.info["parentID"] == target.as_str()) => None,
                _ => Some(format!("not sent: a {role} reports to the lead above it and messages no other session.")),
            }
        }
        _ => None,
    }
}

/// `refusal` at the HTTP door: a session with a shell posts a message in its own name (`origin`). The person's
/// posts and a self-wake name none; an unknown origin, or the target itself, is the door's own 400.
pub fn post_refusal(st: &AppState, origin: Option<&String>, target: &str) -> Option<String> {
    let o = origin.filter(|o| !matches!(o.as_str(), "" | "none") && o.as_str() != target)?;
    if !st.sessions.lock().unwrap().contains_key(o.as_str()) {
        return None;
    }
    refusal(st, o, "session_send", &json!({ "id": target }))
}

/// Is this MAIN handing work to a topic lead, the one way it passes anything on under the limits?
pub fn to_lead(st: &AppState, caller: &str, tool: &str, input: &Value) -> bool {
    if !on(st) {
        return false;
    }
    let sessions = st.sessions.lock().unwrap();
    if role_of(st, &sessions, caller) != "coordinator" {
        return false;
    }
    match tool {
        "session_start" => crate::profiles::Profiles::resolve(input["agent"].as_str().unwrap_or("build")) == "lead" && input["from"].as_str().is_none_or(|f| f.trim().is_empty()),
        "session_send" => tree::resolve(&sessions, input["id"].as_str().unwrap_or_default()).is_some_and(|t| role_of(st, &sessions, &t) == "lead" && sessions.get(&t).is_some_and(|s| s.info["parentID"] == caller)),
        _ => false,
    }
}

/// MAIN may start no `review`, so a pitch goes to a topic lead by its id: the same call with the brain's word to the
/// lead on what that item is. `None` = nothing to add.
pub fn with_pitch_note(st: &AppState, caller: &str, tool: &str, input: &Value) -> Option<Value> {
    if !to_lead(st, caller, tool, input) || crate::ask_turn::ordered(st, caller) {
        return None;
    }
    let key = if tool == "session_start" { "brief" } else { "message" };
    let text = input[key].as_str()?;
    let named = crate::ledger::ideas_named(st, caller, &format!("{}\n{text}", input["title"].as_str().unwrap_or_default()));
    let ids: Vec<String> = named.into_iter().filter(|(_, words)| words.is_none()).map(|(id, _)| id).collect();
    if ids.is_empty() {
        return None;
    }
    let mut out = input.clone();
    out[key] = json!(format!("{text}\n\n[brain] {}: New, so a pitch and nothing more. One `review` writes it, the id in its brief; nothing is built from it.", ids.join(", ")));
    Some(out)
}

/// The MAIN whose route ledger also binds `caller`: a lead under the limits got its pitches from there.
pub fn ledger_above(st: &AppState, caller: &str) -> Option<String> {
    if !on(st) {
        return None;
    }
    let sessions = st.sessions.lock().unwrap();
    if !matches!(role_of(st, &sessions, caller).as_str(), "lead" | "integrator") {
        return None;
    }
    let mut at = caller.to_string();
    for _ in 0..64 {
        at = sessions.get(&at)?.info["parentID"].as_str()?.to_string();
        if role_of(st, &sessions, &at) == "coordinator" {
            return Some(at);
        }
    }
    None
}

/// What a refusal of MAIN's that names a `review` or a new session has to add under the limits.
pub fn main_hint(st: &AppState, caller: &str) -> &'static str {
    let main = on(st) && role_of(st, &st.sessions.lock().unwrap(), caller) == "coordinator";
    if main { " (Topic limits: you start no review. Send it to the topic's lead with session_send: a route item with its id, a question as their words in quotes and yours ending \"?\".)" } else { "" }
}

/// Why this session may not build or deploy a release (`GET /holds`, which scripts/hub-units.sh asks first).
pub fn ship_refusal(st: &AppState, sessions: &HashMap<String, Session>, id: &str) -> Option<String> {
    let lim = limits(&st.data_dir)?;
    let s = sessions.get(id)?;
    let ok = role_of(st, sessions, id) == "integrator" && lim.ships.is_some() && s.info["parentID"].as_str() == lim.ships.as_deref();
    (!ok).then(|| "the topic limits are on: only the release lead's own integrator releases. Report the branch and the commit instead".to_string())
}

/// A Claude Code turn of a limited role: its built-in tools cut to the role's, the session tools given by the brain.
pub struct Bind {
    tools: &'static str,
    exe: String,
    api: String,
    session: String,
    /// a review writes here only
    reports: Option<String>,
}

pub fn bind(st: &AppState, session: &str, role: &str) -> Option<Bind> {
    if !on(st) || !bound(role) {
        return None;
    }
    let listen = std::env::var("YGG_LISTEN").unwrap_or_else(|_| "127.0.0.1:4096".into());
    Some(Bind {
        tools: if role == "lead" { "TodoWrite" } else { "Read,Glob,Grep,WebFetch,Write,Edit,TodoWrite" },
        exe: std::env::current_exe().ok()?.to_string_lossy().into_owned(),
        api: format!("http://{}", listen.replace("0.0.0.0", "127.0.0.1")),
        session: session.to_string(),
        reports: (role == "review").then(|| std::env::var("YGG_ARTIFACTS_DIR").unwrap_or_default()),
    })
}

impl Bind {
    pub fn apply(&self, argv: &mut Vec<String>) {
        let mcp = json!({ "mcpServers": { "sessions": { "command": self.exe, "args": ["mcp", self.api, self.session] } } });
        argv.extend(["--tools".into(), self.tools.into(), "--strict-mcp-config".into(), "--mcp-config".into(), mcp.to_string()]);
        let Some(dir) = &self.reports else { return };
        if let Some(v) = argv.iter().position(|a| a == "--settings").and_then(|i| argv.get_mut(i + 1)) {
            if let Ok(mut s) = serde_json::from_str::<Value>(v) {
                let q = |t: &str| format!("'{}'", t.replace('\'', r"'\''"));
                let hook = json!({ "matcher": "Write|Edit", "hooks": [{ "type": "command", "command": format!("{} hook write-only {}", q(&self.exe), q(dir)) }] });
                if let Some(l) = s["hooks"]["PreToolUse"].as_array_mut() {
                    l.push(hook);
                }
                *v = s.to_string();
            }
        }
    }
}

/// `<brain> hook write-only DIR`: a Claude Code PreToolUse hook. Exit 2 blocks the call.
pub fn write_hook(dir: &str) -> i32 {
    use std::io::Read;
    let mut raw = String::new();
    let _ = std::io::stdin().read_to_string(&mut raw);
    let v: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    // YGG_ARTIFACTS_DIR may name several folders
    if dir.split(':').any(|d| writes_inside(d, v["tool_input"]["file_path"].as_str().unwrap_or_default())) {
        return 0;
    }
    eprintln!("refused: a review writes its report only, in {}", if dir.is_empty() { "the artifacts folder (none is set here)" } else { dir });
    2
}

fn writes_inside(dir: &str, file: &str) -> bool {
    let dir = dir.trim_end_matches('/');
    !dir.is_empty() && !file.split('/').any(|p| p == "..") && file.strip_prefix(dir).is_some_and(|r| r.len() > 1 && r.starts_with('/'))
}

/// The tools the brain itself gives this session: the session tools and the extensions' of its role. Only a lead's
/// and a review's turns are given any (`bind`): no other session is driven through this door (MAIN runs on the root).
fn given(st: &AppState, id: &str) -> Vec<Value> {
    let prof = crate::session_profile(st, id);
    if !on(st) || !bound(&prof.name) {
        return Vec::new();
    }
    let mut list: Vec<Value> = tree::schemas(&st.config.profiles.read().unwrap()).into_iter().filter(|t| prof.check(t["function"]["name"].as_str().unwrap_or_default(), &Value::Null).is_ok()).collect();
    list.extend(st.config.ext.schemas(&prof));
    list
}

/// `GET /session/:id/tool` — those tools. `POST {name, input}` runs one as this session.
pub async fn list_tools(axum::extract::State(st): axum::extract::State<AppState>, axum::extract::Path(id): axum::extract::Path<String>) -> axum::Json<Value> {
    axum::Json(Value::Array(given(&st, &id)))
}

pub async fn call_tool(
    axum::extract::State(st): axum::extract::State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    headers: axum::http::HeaderMap,
    axum::Json(body): axum::Json<Value>,
) -> axum::Json<Value> {
    let (name, input) = (body["name"].as_str().unwrap_or_default(), &body["input"]);
    let no = |why: String| axum::Json(json!({ "ok": false, "output": why }));
    // this root's own turns only: another root has the routes of peers.rs
    if matches!(st.config.peers.caller(&headers), crate::peers::Caller::Root(_)) {
        return no("only a turn on this root calls its tools".into());
    }
    if !given(&st, &id).iter().any(|t| t["function"]["name"] == name) {
        return no(format!("permission denied: this session has no tool {name:?}"));
    }
    let (ok, output) = if st.config.ext.owns(name) {
        let r = crate::ext::call(&st, &id, name, input).await;
        (r.ok, r.output)
    } else {
        let r = tree::run(&st, &id, name, input).await;
        (r.ok, r.output)
    };
    axum::Json(json!({ "ok": ok, "output": crate::secrets::scrub(&output) }))
}

/// `<brain> mcp <brain url> <session>`: those tools as an MCP server on stdio, one JSON-RPC message a line.
pub async fn mcp(api: &str, session: &str) -> i32 {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (http, url) = (reqwest::Client::new(), format!("{}/session/{session}/tool", api.trim_end_matches('/')));
    let (mut lines, mut out) = (BufReader::new(tokio::io::stdin()).lines(), tokio::io::stdout());
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(q) = serde_json::from_str::<Value>(&line) else { continue };
        if q["id"].is_null() {
            continue; // a notification
        }
        let ask = |r: reqwest::RequestBuilder| async move { r.send().await.map_err(|e| e.to_string())?.json::<Value>().await.map_err(|e| e.to_string()) };
        let result = match q["method"].as_str().unwrap_or_default() {
            "initialize" => json!({ "protocolVersion": q["params"]["protocolVersion"], "capabilities": { "tools": {} }, "serverInfo": { "name": "sessions", "version": "1" } }),
            "ping" => json!({}),
            "tools/list" => {
                let list = ask(http.get(&url)).await.unwrap_or_default();
                json!({ "tools": list.as_array().into_iter().flatten().map(|t| json!({ "name": t["function"]["name"], "description": t["function"]["description"], "inputSchema": t["function"]["parameters"] })).collect::<Vec<_>>() })
            }
            "tools/call" => {
                let (ok, text) = match ask(http.post(&url).json(&json!({ "name": q["params"]["name"], "input": q["params"]["arguments"] }))).await {
                    Ok(r) => (r["ok"] == true, r["output"].as_str().unwrap_or("no answer").to_string()),
                    Err(e) => (false, format!("the brain did not answer: {e}")),
                };
                json!({ "content": [{ "type": "text", "text": text }], "isError": !ok })
            }
            m => {
                let e = json!({ "jsonrpc": "2.0", "id": q["id"], "error": { "code": -32601, "message": format!("no method {m}") } });
                let _ = out.write_all(format!("{e}\n").as_bytes()).await;
                let _ = out.flush().await;
                continue;
            }
        };
        let a = json!({ "jsonrpc": "2.0", "id": q["id"], "result": result });
        if out.write_all(format!("{a}\n").as_bytes()).await.is_err() || out.flush().await.is_err() {
            break;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn off_without_the_file_and_when_it_says_so() {
        let d = std::env::temp_dir().join(format!("topics-{}", crate::new_id("t")));
        std::fs::create_dir_all(&d).unwrap();
        assert!(limits(&d).is_none());
        for (text, want) in [(r#"{"on":false}"#, false), ("not json", false), (r#"{"on":true}"#, true), (r#"{"on":true,"ships":"ses_r"}"#, true)] {
            std::fs::write(d.join("topic-limits.json"), text).unwrap();
            assert_eq!(limits(&d).is_some(), want, "{text}");
        }
        assert_eq!(limits(&d).unwrap().ships.as_deref(), Some("ses_r"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_review_writes_in_its_folder_only() {
        assert!(writes_inside("/a/reports/", "/a/reports/x.md"));
        for f in ["/a/reports", "/a/reports/", "/a/reports-2/x.md", "/a/reports/../src/x.rs", "/a/src/x.rs", "x.md", ""] {
            assert!(!writes_inside("/a/reports", f), "{f}");
        }
        assert!(!writes_inside("", "/a/x.md"), "no folder set: nowhere");
    }

    #[test]
    fn a_limited_turn_names_its_tools_and_keeps_the_kill_guard() {
        let b = |tools, reports: Option<&str>| Bind { tools, exe: "/r/ygg".into(), api: "http://127.0.0.1:1".into(), session: "ses_x".into(), reports: reports.map(String::from) };
        let base = || vec!["claude".to_string(), "--settings".into(), crate::killguard::claude_settings(Path::new("/r/ygg"))];
        let mut a = base();
        b("TodoWrite", None).apply(&mut a);
        assert!(a.windows(2).any(|w| w == ["--tools", "TodoWrite"]) && a.contains(&"--strict-mcp-config".to_string()));
        assert_eq!(a[2], base()[2], "a lead's settings stay as they were");
        let mut a = base();
        b("Read,Write", Some("/a/reports")).apply(&mut a);
        let s: Value = serde_json::from_str(&a[2]).unwrap();
        let hooks = s["hooks"]["PreToolUse"].as_array().unwrap();
        assert!(hooks[0]["hooks"][0]["command"].as_str().unwrap().ends_with("hook kill-guard"));
        assert_eq!(hooks[1]["hooks"][0]["command"], "'/r/ygg' hook write-only '/a/reports'");
    }
}
