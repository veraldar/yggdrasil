//! Settings v2, the brain's half (design: ~/Work/settings-v2/CONTRACT.md).
//!
//! - `GET /harness` — one row per harness in ENGINES order: is it installed here, is the owner
//!   signed in inside it (evidence only: a file's presence or a usage error — never a secret),
//!   which roles start on it here, may this root use it.
//! - `PUT /harness/{name}/may-use {on}` — the owner's switch, kept with the roles (`engines_off`
//!   in the agents file). Off = not runnable here: nothing starts on it (main.rs `may_not_use`),
//!   no turn moves to it, the pickers do not offer it.
//! - "My defaults" (home only): `data/role-defaults.json`, the roles' harness / model / thinking /
//!   fallback / prompt the owner wants on every root. `GET /defaults/roles`, `PUT|DELETE
//!   /defaults/role/{name}` (PUT with `apply` writes the new value to every root whose field still
//!   equals the old default). Roles and prompts only — never a key.
//!
//! The `/root/{name}/…` forms of the first two live in roots.rs beside their siblings.

use std::sync::atomic::{AtomicI8, Ordering};

use axum::{
    Json,
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::{AppState, peers, profiles, publish};

fn err(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({ "error": msg }))).into_response()
}

// ---------------------------------------------------------------- harness status

/// What the 10-minute `agy models` read found: -1 not yet, 0 it failed (signed out), 1 it listed.
static AGY_LISTED: AtomicI8 = AtomicI8::new(-1);

/// Called by main.rs's model reader after each `agy models` run: `listed` = it answered with a
/// list; `had_list` = it has ever answered. One failed read after a good one proves nothing.
pub fn agy_listed(listed: bool, had_list: bool) {
    if listed {
        AGY_LISTED.store(1, Ordering::Relaxed);
    } else if !had_list {
        AGY_LISTED.store(0, Ordering::Relaxed);
    }
}

/// What Copilot's own server last said (`harness::copilot::probe`): -1 nothing yet, 0 signed out, 1 signed in.
static COPILOT_SIGNED_IN: AtomicI8 = AtomicI8::new(-1);

/// Called by main.rs's model reader after each answer of Copilot's server.
pub fn copilot_signed_in(yes: bool) {
    COPILOT_SIGNED_IN.store(i8::from(yes), Ordering::Relaxed);
}

fn home_dir() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

fn env_set(k: &str) -> bool {
    std::env::var_os(k).is_some_and(|v| !v.is_empty())
}

fn read_json(p: &std::path::Path) -> Result<Value, std::io::ErrorKind> {
    let raw = std::fs::read(p).map_err(|e| e.kind())?;
    serde_json::from_slice(&raw).map_err(|_| std::io::ErrorKind::InvalidData)
}

fn non_empty(v: &Value) -> bool {
    v.as_str().is_some_and(|s| !s.trim().is_empty())
}

/// A missing sign-in file: on macOS the program keeps its sign-in in the keychain, which is not
/// read here (unknown); on Linux there is nowhere else it could be (no).
fn missing_file() -> Option<bool> {
    if cfg!(target_os = "macos") { None } else { Some(false) }
}

/// Is the owner signed in inside `name`, and as what — from evidence this brain already has or a
/// cheap local file. `(None, _)` = not knowable here. Never reads out a secret: yes / no only.
fn sign_in(st: &AppState, name: &str) -> (Option<bool>, Option<&'static str>) {
    match name {
        "claude" => {
            if env_set("CLAUDE_CODE_OAUTH_TOKEN") {
                return (Some(true), Some("Claude account"));
            }
            // the usage read is the freshest word: a refused token is signed out whatever the file says
            if st.usage.last_error("claude").is_some_and(|e| e.contains("401") || e.contains("403") || e.contains("no Claude sign-in token")) {
                return (Some(false), None);
            }
            match read_json(&crate::usage::claude_creds()) {
                Ok(v) if non_empty(&v["claudeAiOauth"]["accessToken"]) || non_empty(&v["claudeAiOauth"]["refreshToken"]) => (Some(true), Some("Claude account")),
                Ok(_) => (Some(false), None),
                Err(std::io::ErrorKind::NotFound) => (missing_file(), None),
                Err(_) => (None, None),
            }
        }
        "codex" => {
            let dir = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| home_dir().join(".codex"));
            match read_json(&dir.join("auth.json")) {
                Ok(v) if non_empty(&v["OPENAI_API_KEY"]) => (Some(true), Some("its own keys")),
                Ok(v) if non_empty(&v["tokens"]["access_token"]) || non_empty(&v["tokens"]["refresh_token"]) => (Some(true), Some("ChatGPT account")),
                Ok(_) => (Some(false), None),
                Err(std::io::ErrorKind::NotFound) => (missing_file(), None),
                Err(_) => (None, None),
            }
        }
        "antigravity" => {
            if crate::harness::antigravity::api_key() {
                return (Some(true), Some("its own keys"));
            }
            match AGY_LISTED.load(Ordering::Relaxed) {
                1 => (Some(true), Some("Google account")),
                0 => (Some(false), None),
                _ => (None, None),
            }
        }
        "copilot" => match COPILOT_SIGNED_IN.load(Ordering::Relaxed) {
            1 => (Some(true), Some("GitHub account")),
            0 => (Some(false), None),
            _ => (None, None),
        },
        "opencode" => {
            let data = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| home_dir().join(".local/share"));
            match read_json(&data.join("opencode/auth.json")) {
                Ok(v) if v.as_object().is_some_and(|o| !o.is_empty()) => (Some(true), Some("its own keys")),
                // no stored key does not mean none: it also reads keys from the environment
                _ => (None, None),
            }
        }
        _ => (None, None),
    }
}

/// Where the owner signs in, said as the app shows it.
fn sign_in_hint(name: &str) -> Option<&'static str> {
    match name {
        "claude" => Some("claude → /login"),
        "codex" => Some("codex login"),
        "antigravity" => Some("agy → sign in with Google"),
        "copilot" => Some("copilot login"),
        "opencode" => Some("opencode auth login"),
        _ => None,
    }
}

fn hostname() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: gethostname writes at most buf.len() bytes into the buffer we own
    let ok = unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0;
    if !ok {
        return String::new();
    }
    let n = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..n]).to_string()
}

/// An opaque id of this machine + user: two roots that answer the same one share the sign-ins
/// inside their harnesses (the same files). Not reversible to the name.
pub fn host_id() -> String {
    // SAFETY: getuid has no preconditions
    let uid = unsafe { libc::getuid() };
    let mut h = Sha256::new();
    h.update(format!("ygg-host|{}|{uid}|{}", hostname(), home_dir().display()));
    h.finalize().iter().take(6).map(|b| format!("{b:02x}")).collect()
}

/// The roles whose sessions start on each harness here (`root` included), by harness name.
fn roles_by_harness(st: &AppState) -> std::collections::BTreeMap<String, Vec<String>> {
    let ps = st.config.profiles.read().unwrap();
    let mut by: std::collections::BTreeMap<String, Vec<String>> = Default::default();
    for p in ps.by_name.values() {
        by.entry(ps.home_harness(p).unwrap_or_else(|| "root".into())).or_default().push(p.name.clone());
    }
    by
}

/// One harness's row (`GET /harness`).
fn row(st: &AppState, name: &str, roles: &std::collections::BTreeMap<String, Vec<String>>) -> Value {
    let (_, label, more) = profiles::ENGINES.iter().find(|(n, _, _)| *n == name).copied().unwrap_or((name, name, true));
    let eng = crate::engine_row(st, name);
    let mine = roles.get(name).cloned().unwrap_or_default();
    if name == "root" {
        let n = crate::providers().map_or(usize::from(!st.config.base_url.trim().is_empty()), |ps| ps.current().providers.len());
        return json!({
            "name": "root", "label": label, "installed": true, "signed_in": null, "account": null, "sign_in_hint": null,
            "models": eng["models"], "default_model": eng["model"], "may_use": true, "roles": mine, "host": host_id(),
            "providers": n, "more": false,
        });
    }
    let installed = crate::engine_installed(name);
    let (signed_in, account) = if installed { sign_in(st, name) } else { (None, None) };
    json!({
        "name": name, "label": label, "installed": installed, "signed_in": signed_in, "account": account,
        "sign_in_hint": sign_in_hint(name),
        "models": if installed { eng["models"].clone() } else { json!([]) },
        "default_model": eng["model"], "runs": eng["runs"], "may_use": !crate::engine_off(st, name), "roles": mine, "host": host_id(), "more": more,
    })
}

/// Every harness's row, in ENGINES order.
pub fn rows(st: &AppState) -> Vec<Value> {
    let roles = roles_by_harness(st);
    profiles::ENGINES.iter().map(|(n, _, _)| row(st, n, &roles)).collect()
}

/// `GET /harness` — see the module docs.
pub async fn get_harness(State(st): State<AppState>) -> Json<Value> {
    Json(Value::Array(rows(&st)))
}

/// `PUT /harness/{name}/may-use {on}` — this root's owner lets it use the harness, or not; answers
/// the harness's row. The root engine cannot be turned off.
pub async fn put_may_use(State(st): State<AppState>, Path(name): Path<String>, Json(body): Json<Value>) -> Response {
    let Some(engine) = profiles::engine_name(&name) else {
        return err(StatusCode::NOT_FOUND, &format!("no harness {name}"));
    };
    let Some(on) = body["on"].as_bool() else {
        return err(StatusCode::BAD_REQUEST, "may-use needs {\"on\": true|false}");
    };
    if engine == "root" && !on {
        return err(StatusCode::BAD_REQUEST, "the root cannot be turned off: it is this brain itself");
    }
    let res = st.config.profiles.write().unwrap().set_engine_off(engine, !on);
    match res {
        Ok(()) => {
            publish(&st, "agent.updated", json!({ "name": "*", "engine": engine }));
            Json(row(&st, engine, &roles_by_harness(&st))).into_response()
        }
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

// ---------------------------------------------------------------- my defaults

/// The fields of a role a default holds.
const FIELDS: [&str; 5] = ["harness", "model", "variant", "fallback", "prompt"];

/// Read-modify-write of the defaults file is one at a time.
static FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn file(st: &AppState) -> std::path::PathBuf {
    st.data_dir.join("role-defaults.json")
}

/// A role as a default holds it: the five fields `GET /agent/{name}` shows.
fn fields_of(detail: &Value) -> Value {
    let mut o = Map::new();
    for f in FIELDS {
        o.insert(f.into(), detail.get(f).cloned().unwrap_or(Value::Null));
    }
    Value::Object(o)
}

/// The defaults file, or — the first read, no file — home's current roles (catalog + prompts),
/// written at once. The coordinator is MAIN's own role and has no default.
fn load_or_seed(st: &AppState) -> Result<Value, String> {
    let path = file(st);
    match std::fs::read(&path) {
        Ok(b) => {
            let v: Value = serde_json::from_slice(&b).map_err(|e| format!("{}: {e}", path.display()))?;
            if v["roles"].is_object() {
                return Ok(v);
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{}: {e}", path.display())),
    }
    let ps = st.config.profiles.read().unwrap();
    let roles: Map<String, Value> = ps.by_name.keys().filter(|n| *n != "coordinator").filter_map(|n| Some((n.clone(), fields_of(&ps.detail(n)?)))).collect();
    drop(ps);
    let v = json!({ "roles": roles, "seeded_from": st.config.peers.me });
    save(st, &v)?;
    Ok(v)
}

fn save(st: &AppState, v: &Value) -> Result<(), String> {
    let path = file(st);
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| format!("could not save {}: {e}", path.display()))
}

/// The defaults live at home; a joined root (it has a home it reports to) keeps none.
fn not_home(st: &AppState) -> Option<Response> {
    st.config.peers.home.is_some().then(|| err(StatusCode::NOT_FOUND, "my defaults are kept at home"))
}

fn only_this_root(st: &AppState, addr: &std::net::SocketAddr, headers: &HeaderMap) -> Option<Response> {
    if let Some(r) = not_home(st) {
        return Some(r);
    }
    (!addr.ip().is_loopback() || peers::from_peer(headers)).then(|| err(StatusCode::FORBIDDEN, "only this root changes my defaults"))
}

/// `GET /defaults/roles` → `{roles: {<role>: {harness, model, variant, fallback, prompt}}, seeded_from}`.
pub async fn get_defaults(State(st): State<AppState>) -> Response {
    if let Some(r) = not_home(&st) {
        return r;
    }
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match load_or_seed(&st) {
        Ok(v) => Json(json!({ "roles": v["roles"], "seeded_from": v["seeded_from"] })).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

/// A default as the brain would hold the role: the same checks a role edit makes (harness names,
/// thinking levels, the fallback policy — owner 12-14: a chain never names the root and stays in
/// the harness's family), by upserting it into a scratch roles file; its detail is the canonical form.
fn canonical(name: &str, merged: &Value) -> Result<Value, String> {
    let mut body = Map::new();
    for f in FIELDS {
        if let Some(v) = merged.get(f) {
            body.insert(f.into(), v.clone());
        }
    }
    if let Some(m) = body.get("model").and_then(Value::as_str) {
        if m.len() > 200 {
            return Err("model: too long".into());
        }
    }
    let mut scratch = profiles::Profiles::load(None);
    scratch.upsert(name, &Value::Object(body))?;
    Ok(fields_of(&scratch.detail(name).ok_or("no such role")?))
}

/// What a root says its role is now (`GET /agent/{name}`); `Ok(None)` = it has no such role.
async fn root_role(st: &AppState, root: &str, name: &str) -> Result<Option<Value>, String> {
    if root == st.config.peers.me {
        return Ok(st.config.profiles.read().unwrap().detail(name));
    }
    match peers::call(st, root, "GET", &format!("/agent/{name}"), None, 6).await {
        Ok(v) => Ok(Some(v)),
        Err(e) if e.contains(" 404 ") => Ok(None),
        Err(e) => Err(e),
    }
}

/// Writes `body` to `root`'s role `name`; `Err` = the words it refused with.
async fn put_root_role(st: &AppState, root: &str, name: &str, body: Value) -> Result<(), String> {
    if root == st.config.peers.me {
        let resp = crate::put_agent(State(st.clone()), Path(name.to_string()), Json(body)).await;
        if resp.status().is_success() {
            return Ok(());
        }
        let bytes = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.unwrap_or_default();
        let v: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        return Err(v["error"].as_str().unwrap_or("refused").to_string());
    }
    peers::call(st, root, "PUT", &format!("/agent/{name}"), Some(body), 10).await.map(|_| ())
}

/// Writes the new default's `changed` fields to every root whose field still equals the OLD
/// default (field by field; a root where it differs is "set here" and keeps its own). Per root:
/// `"ok"` (at least one field written, or nothing needed writing), `"set here"` (every changed
/// field differs there), `"not on this root"`, or the error. `fields` says which, per root.
async fn apply(st: &AppState, name: &str, old: Option<&Value>, new: &Value, changed: &[&str]) -> (Map<String, Value>, Map<String, Value>) {
    let mut roots = vec![st.config.peers.me.clone()];
    roots.extend(st.config.peers.names());
    let each = roots.into_iter().map(|root| async move {
        let detail = match root_role(st, &root, name).await {
            Ok(Some(d)) => d,
            Ok(None) => return (root, json!("not on this root"), json!({})),
            Err(e) => return (root, json!(e.chars().take(200).collect::<String>()), json!({})),
        };
        let (mut write, mut fields) = (Map::new(), Map::new());
        for f in changed {
            let same = old.is_some_and(|o| detail[*f] == o[*f]);
            fields.insert((*f).into(), json!(if same { "ok" } else { "set here" }));
            if same {
                write.insert((*f).into(), new[*f].clone());
            }
        }
        if write.is_empty() {
            return (root, json!(if changed.is_empty() { "ok" } else { "set here" }), Value::Object(fields));
        }
        match put_root_role(st, &root, name, Value::Object(write)).await {
            Ok(()) => (root, json!("ok"), Value::Object(fields)),
            Err(e) => {
                for v in fields.values_mut().filter(|v| *v == "ok") {
                    *v = json!(e.chars().take(200).collect::<String>());
                }
                (root, json!(e.chars().take(200).collect::<String>()), Value::Object(fields))
            }
        }
    });
    let mut applied = Map::new();
    let mut by_field = Map::new();
    for (root, verdict, fields) in futures::future::join_all(each).await {
        applied.insert(root.clone(), verdict);
        by_field.insert(root, fields);
    }
    (applied, by_field)
}

/// `PUT /defaults/role/{name}` — full or partial default (`harness model variant fallback prompt`);
/// `{"apply": true}` also writes the new value to every root whose field still equals the old one.
/// Answers `{role, default, applied: {<root>: "ok" | "set here" | <error>}, fields}`.
pub async fn put_default(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Path(name): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if let Some(r) = only_this_root(&st, &addr, &headers) {
        return r;
    }
    if name == "coordinator" {
        return err(StatusCode::BAD_REQUEST, "the coordinator is MAIN's own role: it has no default");
    }
    if !body.is_object() {
        return err(StatusCode::BAD_REQUEST, "the body is an object");
    }
    let (old, new) = {
        let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut file_v = match load_or_seed(&st) {
            Ok(v) => v,
            Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
        };
        let old = file_v["roles"].get(&name).cloned();
        let mut merged = old.clone().unwrap_or_else(|| json!({}));
        for f in FIELDS {
            if let Some(v) = body.get(f) {
                merged[f] = v.clone();
            }
        }
        let new = match canonical(&name, &merged) {
            Ok(v) => v,
            Err(e) => return err(StatusCode::BAD_REQUEST, &e),
        };
        file_v["roles"][&name] = new.clone();
        if let Err(e) = save(&st, &file_v) {
            return err(StatusCode::INTERNAL_SERVER_ERROR, &e);
        }
        (old, new)
    };
    let mut out = json!({ "role": name, "default": new, "applied": {} });
    if body["apply"] == true {
        let changed: Vec<&str> = FIELDS.iter().copied().filter(|f| old.as_ref().is_none_or(|o| o[*f] != new[*f])).collect();
        let (applied, fields) = apply(&st, &name, old.as_ref(), &new, &changed).await;
        out["applied"] = Value::Object(applied);
        out["fields"] = Value::Object(fields);
    }
    Json(out).into_response()
}

/// `DELETE /defaults/role/{name}` — the role has no default any more (roots keep what they have).
pub async fn delete_default(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Path(name): Path<String>,
) -> Response {
    if let Some(r) = only_this_root(&st, &addr, &headers) {
        return r;
    }
    let _g = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut v = match load_or_seed(&st) {
        Ok(v) => v,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };
    if v["roles"].as_object_mut().and_then(|r| r.remove(&name)).is_none() {
        return err(StatusCode::NOT_FOUND, &format!("no default for {name}"));
    }
    match save(&st, &v) {
        Ok(()) => Json(json!({ "role": name, "deleted": true })).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}
