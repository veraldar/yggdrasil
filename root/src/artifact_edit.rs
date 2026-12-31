//! Artifacts that can be changed: add, rename, replace, delete. Who may is decided by `perms.rs`
//! (the gate, before a handler here runs); this is what each one does on disk.
//!
//! One name can lie in several of a root's artifact folders (the newest write is the one listed), so
//! every change is made to all of them: a rename or a delete that touched one only would bring the
//! older copy back under the old name. A replaced file is kept in `<data>/artifact-versions/<name>/`
//! (never listed, never served); delete removes the file, its versions and its comments for good.
//!
//! Who made a file another root added is kept in `<data>/artifact-makers.json`, with the content's
//! sha256: another file under a used name is not that root's. `.roots.json` (artifact_owners.rs)
//! counts too, for files already attributed there.

use std::{
    collections::BTreeMap,
    path::{Path as FsPath, PathBuf},
    sync::Mutex,
};

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base64::Engine as _;
use serde_json::{Value, json};

use crate::{AppState, files, now_ms, peers, perms};

/// The largest body of an add or a replace (base64 in JSON).
pub const BODY_MAX: usize = 16 << 20;

type No = (StatusCode, String);

fn no(code: StatusCode, msg: impl Into<String>) -> No {
    (code, msg.into())
}

fn server(e: std::io::Error) -> No {
    no(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

/// One change at a time (name checks and the writes that follow them).
static LOCK: Mutex<()> = Mutex::new(());

/// This root's artifact folders, each once.
fn dirs(st: &AppState) -> Vec<PathBuf> {
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for d in files::artifact_dirs(st, None) {
        let real = std::fs::canonicalize(&d).unwrap_or_else(|_| d.clone());
        if !seen.contains(&real) {
            seen.push(real);
            out.push(d);
        }
    }
    out
}

/// The regular files under `name`, the listed one (newest) first. A link is never followed.
fn copies(st: &AppState, name: &str) -> Vec<PathBuf> {
    if !files::safe_artifact_name(name) {
        return vec![];
    }
    let mut v: Vec<(std::time::SystemTime, PathBuf)> = dirs(st)
        .into_iter()
        .filter_map(|d| {
            let p = d.join(name);
            let m = std::fs::symlink_metadata(&p).ok().filter(|m| m.is_file())?;
            Some((m.modified().unwrap_or(std::time::UNIX_EPOCH), p))
        })
        .collect();
    v.sort_by(|a, b| b.0.cmp(&a.0));
    v.into_iter().map(|(_, p)| p).collect()
}

/// Anything at all stands under `name` (a file, a link, a folder).
fn taken(st: &AppState, name: &str) -> bool {
    dirs(st).iter().any(|d| std::fs::symlink_metadata(d.join(name)).is_ok())
}

pub fn exists(st: &AppState, name: &str) -> bool {
    !copies(st, name).is_empty()
}

/// A name the gallery lists: the app's name rule and a served extension, not one of its own.
fn listable(name: &str) -> Result<(), No> {
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if !files::safe_artifact_name(name) || !files::ARTIFACT_EXTS.contains(&ext.as_str()) {
        return Err(no(StatusCode::BAD_REQUEST, format!("not an artifact name: {name:?}")));
    }
    if files::APP_BUILTIN_ARTIFACTS.iter().any(|b| b.eq_ignore_ascii_case(name)) {
        return Err(no(StatusCode::CONFLICT, format!("{name} is the app's own")));
    }
    Ok(())
}

// ── who made it ──────────────────────────────────────────────────────────────

fn makers_file(st: &AppState) -> PathBuf {
    st.data_dir.join("artifact-makers.json")
}

/// name → (maker, sha256 of the content it made). Unreadable = empty: then no other root owns anything.
fn makers(st: &AppState) -> BTreeMap<String, (String, String)> {
    std::fs::read(makers_file(st)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_makers(st: &AppState, m: &BTreeMap<String, (String, String)>) {
    let path = makers_file(st);
    let body = serde_json::to_vec_pretty(m).unwrap_or_default();
    if let Err(e) = crate::packs::atomic_write(&path, &body) {
        eprintln!("artifacts: who made what was not saved ({}): {e}", path.display());
    }
}

fn record(st: &AppState, name: &str, maker: Option<(String, String)>) {
    let mut m = makers(st);
    let had = match maker {
        Some(v) => {
            m.insert(name.to_string(), v);
            true
        }
        None => m.remove(name).is_some(),
    };
    if had {
        save_makers(st, &m);
    }
}

fn sha_of(path: &FsPath) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    let mut row = json!({ "mtime": mtime, "size": meta.len() });
    files::add_sha(path, &mut row);
    row["sha256"].as_str().map(String::from)
}

/// The root that made the file now listed under `name`; None: this root (or nobody said).
pub fn maker_of(st: &AppState, name: &str) -> Option<String> {
    let listed = copies(st, name).into_iter().next()?;
    if let Some((by, sha)) = makers(st).get(name) {
        if sha_of(&listed).as_deref() == Some(sha.as_str()) {
            return Some(by.clone());
        }
    }
    crate::artifact_owners::said(st).get(name).cloned()
}

/// `by` on the rows whose file another root made (the list's "made by").
pub fn mark_makers(st: &AppState, rows: &mut [Value]) {
    let (m, said) = (makers(st), crate::artifact_owners::said(st));
    if m.is_empty() && said.is_empty() {
        return;
    }
    for r in rows {
        let Some(name) = r["name"].as_str().map(String::from) else { continue };
        if m.contains_key(&name) || said.contains_key(&name) {
            if let Some(by) = maker_of(st, &name) {
                r["by"] = json!(by);
            }
        }
    }
}

/// `.roots.json` follows a rename or a delete: an entry left behind would claim the next file of that name.
fn move_said(st: &AppState, from: &str, to: Option<&str>) {
    for d in dirs(st) {
        let path = d.join(".roots.json");
        let Some(mut m) = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<serde_json::Map<String, Value>>(&b).ok()) else { continue };
        let Some(v) = m.remove(from) else { continue };
        if let Some(to) = to {
            m.insert(to.to_string(), v);
        }
        if let Err(e) = crate::packs::atomic_write(&path, &serde_json::to_vec_pretty(&m).unwrap_or_default()) {
            eprintln!("artifacts: {} was not updated: {e}", path.display());
        }
    }
}

/// `text` links this root's file `name` (`/api/artifact/<name>`): not a longer name, not another root's file.
fn links(text: &str, name: &str) -> bool {
    let link = format!("/api/artifact/{name}");
    text.match_indices(&link).any(|(at, _)| {
        let rest = &text[at + link.len()..];
        let mut c = rest.chars();
        match c.next() {
            Some('?') => !rest.split(|c: char| c.is_whitespace() || ")\"'`<>".contains(c)).next().unwrap_or_default().contains("root="),
            // `x.html` in `x.html.bak` and `x.html-2` is another name; a full stop after the link is not
            Some('.' | '-') => !c.next().is_some_and(|c| c.is_ascii_alphanumeric()),
            Some(c) => !(c.is_ascii_alphanumeric() || c == '_'),
            None => true,
        }
    })
}

/// The session that made a page: no write is recorded with its session, so it is the one that gave the owner the link
/// first, in a reply of its own. Never MAIN: it passes on what others made. One session is looked at a time, so a long
/// history holds nobody up.
pub fn session_of(st: &AppState, name: &str) -> Option<(String, String)> {
    let ids: Vec<String> = st.sessions.lock().unwrap().keys().cloned().collect();
    let mut first: Option<(u64, String, String)> = None;
    for id in ids {
        let sessions = st.sessions.lock().unwrap();
        let Some(s) = sessions.get(&id) else { continue };
        let title = s.info["title"].as_str().unwrap_or_default();
        if crate::is_main_title(title) {
            continue;
        }
        let at = s
            .messages
            .iter()
            .filter(|m| m["info"]["role"] == "assistant" && links(&crate::message_text(m), name))
            .filter_map(|m| m["info"]["time"]["created"].as_u64())
            .min();
        if let Some(at) = at.filter(|at| first.as_ref().is_none_or(|(b, ..)| at < b)) {
            first = Some((at, id.clone(), title.to_string()));
        }
    }
    first.map(|(_, id, title)| (id, title))
}

/// `GET /artifacts/maker?name=` → `{session, title}`, both null when no session here gave its link.
pub async fn maker(State(st): State<AppState>, axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>) -> Response {
    let name = q.get("name").cloned().unwrap_or_default();
    if !files::safe_artifact_name(&name) {
        return no(StatusCode::BAD_REQUEST, "not an artifact name").into_response();
    }
    let found = tokio::task::spawn_blocking(move || session_of(&st, &name)).await.ok().flatten();
    let (session, title) = found.unzip();
    Json(json!({ "session": session, "title": title })).into_response()
}

// ── versions ─────────────────────────────────────────────────────────────────

pub fn versions_dir(st: &AppState, name: &str) -> PathBuf {
    st.data_dir.join("artifact-versions").join(name)
}

/// Keeps the content of `path` as an earlier version of `name` (once per content).
fn keep_version(st: &AppState, name: &str, path: &FsPath) -> std::io::Result<()> {
    let sha = sha_of(path).ok_or_else(|| std::io::Error::other("the earlier version could not be read"))?;
    let dir = versions_dir(st, name);
    std::fs::create_dir_all(&dir)?;
    let tail = format!("-{}", &sha[..16.min(sha.len())]);
    if std::fs::read_dir(&dir)?.flatten().any(|e| e.file_name().to_string_lossy().ends_with(&tail)) {
        return Ok(());
    }
    std::fs::copy(path, dir.join(format!("{}{tail}", now_ms()))).map(|_| ())
}

fn move_versions(st: &AppState, from: &str, to: &str) {
    let (a, b) = (versions_dir(st, from), versions_dir(st, to));
    let Ok(entries) = std::fs::read_dir(&a) else { return };
    let _ = std::fs::create_dir_all(&b);
    for e in entries.flatten() {
        let _ = std::fs::rename(e.path(), b.join(e.file_name()));
    }
    let _ = std::fs::remove_dir(&a);
}

// ── the changes ──────────────────────────────────────────────────────────────

/// A temporary file beside `dest` holding `bytes` (hidden from every list by its name).
fn beside(dest: &FsPath, bytes: &[u8]) -> std::io::Result<PathBuf> {
    let tmp = dest.with_file_name(format!(".up-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, bytes).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })?;
    Ok(tmp)
}

/// Moves `from` to `to` and never over another file.
fn move_new(from: &FsPath, to: &FsPath) -> std::io::Result<()> {
    match std::fs::hard_link(from, to) {
        Ok(()) => std::fs::remove_file(from),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(e),
        // a folder without hard links: looked, then moved (under the lock)
        Err(_) if std::fs::symlink_metadata(to).is_err() => std::fs::rename(from, to),
        Err(e) => Err(e),
    }
}

fn row(st: &AppState, name: &str) -> Value {
    files::artifact_files(st).into_iter().map(|(_, r)| r).find(|r| r["name"] == name).unwrap_or_else(|| json!({ "name": name }))
}

/// A new file; `maker`: the other root that adds it.
pub fn create(st: &AppState, name: &str, bytes: &[u8], maker: Option<String>) -> Result<Value, No> {
    listable(name)?;
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if taken(st, name) {
        return Err(no(StatusCode::CONFLICT, format!("{name} is taken")));
    }
    let dir = dirs(st).into_iter().next().ok_or_else(|| no(StatusCode::INTERNAL_SERVER_ERROR, "no artifacts folder"))?;
    std::fs::create_dir_all(&dir).map_err(server)?;
    let dest = dir.join(name);
    let tmp = beside(&dest, bytes).map_err(server)?;
    let moved = move_new(&tmp, &dest);
    let _ = std::fs::remove_file(&tmp);
    moved.map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { no(StatusCode::CONFLICT, format!("{name} is taken")) } else { server(e) })?;
    // a name used before: what was said of the old file is not said of this one
    move_said(st, name, None);
    record(st, name, maker.and_then(|m| sha_of(&dest).map(|s| (m, s))));
    Ok(row(st, name))
}

/// New content; the earlier one is kept. The maker stays when the maker itself replaces it.
pub fn replace(st: &AppState, name: &str, bytes: &[u8], by: Option<String>) -> Result<Value, No> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let all = copies(st, name);
    let Some(listed) = all.first().cloned() else { return Err(no(StatusCode::NOT_FOUND, format!("no artifact {name}"))) };
    let was = maker_of(st, name);
    for p in &all {
        keep_version(st, name, p).map_err(server)?;
    }
    // the listed one last, so it stays the newest
    for p in all.iter().rev() {
        let tmp = beside(p, bytes).map_err(server)?;
        std::fs::rename(&tmp, p).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            server(e)
        })?;
    }
    // another root that changes its own file stays its maker; anybody else's change makes it this root's
    let maker = was.filter(|w| by.as_deref() == Some(w.as_str()));
    move_said(st, name, None);
    record(st, name, maker.and_then(|m| sha_of(&listed).map(|s| (m, s))));
    Ok(row(st, name))
}

pub fn rename(st: &AppState, name: &str, new: &str) -> Result<Value, No> {
    listable(new)?;
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let all = copies(st, name);
    if all.is_empty() {
        return Err(no(StatusCode::NOT_FOUND, format!("no artifact {name}")));
    }
    if new == name {
        return Ok(row(st, name));
    }
    if taken(st, new) {
        return Err(no(StatusCode::CONFLICT, format!("{new} is taken")));
    }
    for p in &all {
        move_new(p, &p.with_file_name(new)).map_err(server)?;
    }
    for d in dirs(st) {
        let from = d.join("comments").join(format!("{name}.json"));
        if from.is_file() {
            let _ = std::fs::rename(&from, d.join("comments").join(format!("{new}.json")));
        }
    }
    move_versions(st, name, new);
    move_said(st, name, Some(new));
    let mut m = makers(st);
    if let Some(v) = m.remove(name) {
        m.insert(new.to_string(), v);
        save_makers(st, &m);
    }
    Ok(row(st, new))
}

pub fn delete(st: &AppState, name: &str) -> Result<Value, No> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let all = copies(st, name);
    if all.is_empty() {
        return Err(no(StatusCode::NOT_FOUND, format!("no artifact {name}")));
    }
    for p in &all {
        std::fs::remove_file(p).map_err(server)?;
    }
    for d in dirs(st) {
        let _ = std::fs::remove_file(d.join("comments").join(format!("{name}.json")));
    }
    let _ = std::fs::remove_dir_all(versions_dir(st, name));
    move_said(st, name, None);
    record(st, name, None);
    Ok(json!({ "deleted": name }))
}

// ── routes ───────────────────────────────────────────────────────────────────

/// One change asked for.
#[derive(Debug)]
enum Change {
    Create(String, Vec<u8>),
    Rename(String, String),
    Replace(String, Vec<u8>),
    Delete(String),
}

fn content(v: &Value) -> Result<Vec<u8>, No> {
    let s = v.as_str().ok_or_else(|| no(StatusCode::BAD_REQUEST, "content_b64 required"))?;
    base64::engine::general_purpose::STANDARD.decode(s).map_err(|e| no(StatusCode::BAD_REQUEST, format!("content_b64 is not base64: {e}")))
}

fn patch_of(name: String, body: &Value) -> Result<Change, No> {
    match (body["name"].as_str(), body.get("content_b64")) {
        (Some(new), None) => Ok(Change::Rename(name, new.to_string())),
        (None, Some(c)) => Ok(Change::Replace(name, content(c)?)),
        _ => Err(no(StatusCode::BAD_REQUEST, "one of name (rename) or content_b64 (replace)")),
    }
}

fn answer(r: Result<Value, No>) -> Response {
    match r {
        Ok(v) => Json(v).into_response(),
        Err((code, e)) => (code, Json(json!({ "error": e }))).into_response(),
    }
}

/// Does `change` on this root; the gate has said who may.
async fn run(st: &AppState, change: Change) -> Response {
    let maker = perms::maker_name(&perms::current());
    let st2 = st.clone();
    let done = tokio::task::spawn_blocking(move || {
        let what = format!("{change:?}").chars().take(80).collect::<String>();
        let r = match change {
            Change::Create(n, b) => create(&st2, &n, &b, maker),
            Change::Rename(a, b) => rename(&st2, &a, &b),
            Change::Replace(n, b) => replace(&st2, &n, &b, maker),
            Change::Delete(n) => delete(&st2, &n),
        };
        if r.is_ok() {
            let kind = what.split('(').next().unwrap_or_default().to_lowercase();
            eprintln!("artifacts: {kind} by {}", maker_word(&perms::current()));
        }
        r
    })
    .await
    .unwrap_or_else(|e| Err(no(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())));
    if done.is_ok() {
        crate::publish(st, "artifacts.updated", json!({ "root": st.config.peers.me }));
    }
    answer(done)
}

fn maker_word(who: &perms::Who) -> String {
    perms::maker_name(who).unwrap_or_else(|| "this root".into())
}

/// `POST /artifacts {name, content_b64}`.
pub async fn post(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    let change = content(&body["content_b64"]).map(|b| Change::Create(body["name"].as_str().unwrap_or_default().to_string(), b));
    match change {
        Ok(c) => run(&st, c).await,
        Err(e) => answer(Err(e)),
    }
}

/// `PATCH /artifacts/{name} {name}` or `{content_b64}`.
pub async fn patch(State(st): State<AppState>, Path(name): Path<String>, Json(body): Json<Value>) -> Response {
    match patch_of(name, &body) {
        Ok(c) => run(&st, c).await,
        Err(e) => answer(Err(e)),
    }
}

/// `DELETE /artifacts/{name}`.
pub async fn remove(State(st): State<AppState>, Path(name): Path<String>) -> Response {
    run(&st, Change::Delete(name)).await
}

/// The same on `name`, a root home knows: here when it is this one, else through its brain, which
/// checks. Never queued.
async fn on_root(st: &AppState, root: &str, method: &str, file: Option<&str>, body: Option<Value>) -> Response {
    let root = st.config.peers.canon(root);
    let path = match file {
        Some(f) if files::safe_artifact_name(f) => format!("/artifacts/{f}"),
        Some(_) => return answer(Err(no(StatusCode::BAD_REQUEST, "not an artifact name"))),
        None => "/artifacts".to_string(),
    };
    if root == st.config.peers.me {
        // the gate passed `/root/{me}/…`: the rule of the route it means applies
        let who = perms::current();
        if let Err(r) = perms::admit(st, &who, method, &path) {
            perms::tell(st, &r, method, &path);
            return r.response();
        }
        let name = file.unwrap_or_default().to_string();
        let body = body.unwrap_or(Value::Null);
        let change = match method {
            "POST" => content(&body["content_b64"]).map(|b| Change::Create(body["name"].as_str().unwrap_or_default().to_string(), b)),
            "PATCH" => patch_of(name, &body),
            _ => Ok(Change::Delete(name)),
        };
        return match change {
            Ok(c) => run(st, c).await,
            Err(e) => answer(Err(e)),
        };
    }
    if st.config.peers.url(&root).is_none() && !st.config.peers.snapshots.lock().unwrap().contains_key(&root) {
        return answer(Err(no(StatusCode::NOT_FOUND, format!("unknown root {root}"))));
    }
    let label = st.config.peers.label(&root);
    let off = || (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "offline": true, "error": format!("{label} is off: nothing was changed, and nothing waits to be") }))).into_response();
    match peers::call_raw(st, &root, method, &path, body, 30_000).await {
        Ok((200, v)) if !v.is_null() => {
            perms::as_owner(crate::artifact_owners::refresh(st, &root)).await;
            Json(v).into_response()
        }
        // a brain without these routes: an unknown path or method, said with no words of its own
        Ok((404 | 405, v)) if v["error"].is_null() => (StatusCode::NOT_FOUND, Json(json!({ "unsupported": true, "error": format!("{label} needs an update to change its files") }))).into_response(),
        // `off` is only for a call that certainly never left: these may have been done
        Ok((code @ (200 | 502..=504), _)) => perms::lost_answer(&label, &format!("status {code}")),
        Ok((code, v)) => (StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY), Json(v)).into_response(),
        Err(e) if peers::surely_unsent(&e) => off(),
        Err(e) => perms::lost_answer(&label, &e.msg),
    }
}

/// `POST /root/{name}/artifacts`.
pub async fn post_root(State(st): State<AppState>, Path(name): Path<String>, Json(body): Json<Value>) -> Response {
    on_root(&st, &name, "POST", None, Some(body)).await
}

/// `PATCH /root/{name}/artifacts/{file}`.
pub async fn patch_root(State(st): State<AppState>, Path((name, file)): Path<(String, String)>, Json(body): Json<Value>) -> Response {
    on_root(&st, &name, "PATCH", Some(&file), Some(body)).await
}

/// `DELETE /root/{name}/artifacts/{file}`.
pub async fn remove_root(State(st): State<AppState>, Path((name, file)): Path<(String, String)>) -> Response {
    on_root(&st, &name, "DELETE", Some(&file), None).await
}


#[cfg(test)]
#[path = "artifact_edit_tests.rs"]
mod tests;
