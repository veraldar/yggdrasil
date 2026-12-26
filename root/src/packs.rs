//! Packs: what skins (skins.rs) and apps (mods.rs) share. A pack repo has `pack/` (exactly what
//! ships) and `PACK.sha256` beside it; the **pack id is the sha256 of that text**. This half fetches a
//! pinned commit with the host's own git, checks the list against the files, stores them under the id
//! (`data/<kind>/<id>/…`, `data/<kind>/index.json`) and serves exactly the files the list names. What a
//! pack may hold is each kind's own check.

use std::{
    collections::BTreeMap,
    path::{Path as FsPath, PathBuf},
    sync::{Mutex, MutexGuard},
};

use axum::{
    Json,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::AppState;

/// One sort of pack: its folder under the data dir and the word the refusals use.
#[derive(Clone, Copy)]
pub struct Kind {
    pub dir: &'static str,
    pub noun: &'static str,
}

/// One file of a pack (the stage of a live skin, the page of an app).
pub const MAX_FILE: usize = 16 * 1024 * 1024;
pub const MAX_SMALL_JSON: usize = 256 * 1024;
pub const MAX_PACK: usize = 40 * 1024 * 1024;
pub const MAX_FILES: usize = 200;

pub fn err(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({ "error": msg }))).into_response()
}

// ── hash ─────────────────────────────────────────────────────────────────────

pub fn sha_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// The canonical `PACK.sha256` of `files` (paths relative to `pack/`): `<sha256 hex>  <path>\n`
/// per file, sorted bytewise by path (a `BTreeMap<String, _>` iterates in that order).
pub fn pack_sums(files: &BTreeMap<String, Vec<u8>>) -> Vec<u8> {
    let mut text = String::new();
    for (path, bytes) in files {
        text.push_str(&sha_hex(bytes));
        text.push_str("  ");
        text.push_str(path);
        text.push('\n');
    }
    text.into_bytes()
}

/// The pack id: sha256 of the bytes of `PACK.sha256`.
pub fn pack_id(sums: &[u8]) -> String {
    sha_hex(sums)
}

/// The paths a `PACK.sha256` lists (any line that is not `<64 hex>  <path>` makes it None).
pub fn sums_paths(sums: &[u8]) -> Option<Vec<String>> {
    let text = std::str::from_utf8(sums).ok()?;
    let mut out = Vec::new();
    for line in text.strip_suffix('\n')?.split('\n') {
        let (hex, path) = line.split_once("  ")?;
        if !valid_sha(hex) || path.is_empty() {
            return None;
        }
        out.push(path.to_string());
    }
    Some(out)
}

pub fn valid_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// A path inside a pack: relative, `/`-separated, no `.`/`..`/empty/hidden segments, plain characters.
pub fn safe_rel_path(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 200
        && p.split('/').all(|seg| {
            !seg.is_empty() && !seg.starts_with('.') && seg.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
        })
}

pub fn semver_like(v: &str) -> bool {
    let core = v.split(['-', '+']).next().unwrap_or("");
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// `PACK.sha256` must be the canonical list of exactly the files (§2.2, addendum 7 ruling 1).
pub fn check_sums(files: &BTreeMap<String, Vec<u8>>, sums: &[u8]) -> Vec<String> {
    let want = pack_sums(files);
    if want == sums {
        return Vec::new();
    }
    let Some(listed) = sums_paths(sums) else {
        return vec!["PACK.sha256 is not `<sha256>  <path>` lines (two spaces, LF)".into()];
    };
    let mut bad = Vec::new();
    for p in files.keys() {
        if !listed.contains(p) {
            bad.push(format!("{p}: in pack/ but not in PACK.sha256"));
        }
    }
    for p in &listed {
        if !files.contains_key(p) {
            bad.push(format!("{p}: in PACK.sha256 but not in pack/"));
        }
    }
    if bad.is_empty() {
        bad.push("PACK.sha256 is not the canonical list (sorted bytewise by path, hashes of the bytes in pack/)".into());
    }
    bad
}

// ── refusals ─────────────────────────────────────────────────────────────────

/// What an install or an offer refused: HTTP code, words, and the problems found.
#[derive(Debug)]
pub struct Refusal(pub StatusCode, pub String, pub Vec<String>);

impl Refusal {
    pub fn new(code: StatusCode, msg: impl Into<String>) -> Self {
        Refusal(code, msg.into(), vec![])
    }
    pub fn into_response(self) -> Response {
        let mut body = json!({ "ok": false, "error": self.1 });
        if !self.2.is_empty() {
            body["problems"] = json!(self.2);
        }
        (self.0, Json(body)).into_response()
    }
}

pub fn unprocessable(msg: impl Into<String>, problems: Vec<String>) -> Refusal {
    Refusal(StatusCode::UNPROCESSABLE_ENTITY, msg.into(), problems)
}

// ── fetch ────────────────────────────────────────────────────────────────────

pub fn valid_repo(r: &str) -> bool {
    let Some((owner, name)) = r.split_once('/') else { return false };
    let ok = |s: &str, dots: bool| !s.is_empty() && s.len() <= 100 && !s.starts_with(['.', '-']) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_' || (dots && c == b'.'));
    ok(owner, false) && ok(name, true) && !name.ends_with(".git") && name != ".." && !name.contains("..")
}

pub fn valid_commit(c: &str) -> bool {
    c.len() == 40 && c.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Tests: a repo's url without touching the process environment (other tests run beside).
#[cfg(test)]
pub static TEST_REPOS: std::sync::LazyLock<Mutex<std::collections::HashMap<String, String>>> = std::sync::LazyLock::new(Default::default);

/// Where `https://github.com/<repo>.git` points; `YGG_SKIN_GIT_BASE` (an operator's setting, e.g. a
/// `file://` directory of repos in a rig) replaces `https://github.com`.
pub fn git_url(repo: &str) -> (String, bool) {
    #[cfg(test)]
    if let Some(u) = TEST_REPOS.lock().unwrap().get(repo) {
        return (u.clone(), true);
    }
    match std::env::var("YGG_SKIN_GIT_BASE").ok().filter(|b| !b.trim().is_empty()) {
        Some(b) => (format!("{}/{repo}.git", b.trim_end_matches('/')), true),
        None => (format!("https://github.com/{repo}.git"), false),
    }
}

pub async fn git(dir: &FsPath, args: &[&str], allow_file: bool) -> Result<Vec<u8>, String> {
    let mut c = tokio::process::Command::new("git");
    c.arg("-C").arg(dir).args(args).kill_on_drop(true);
    c.env("GIT_TERMINAL_PROMPT", "0").env("GIT_ALLOW_PROTOCOL", if allow_file { "file:https" } else { "https" });
    c.stdin(std::process::Stdio::null());
    let out = tokio::time::timeout(std::time::Duration::from_secs(120), c.output())
        .await
        .map_err(|_| "git did not answer in 120 s".to_string())?
        .map_err(|e| format!("git could not run: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        let e = String::from_utf8_lossy(&out.stderr);
        Err(format!("git {}: {}", args.first().unwrap_or(&""), e.lines().last().unwrap_or("failed").chars().take(200).collect::<String>()))
    }
}

/// A pack as it sits in its repo: the files of `pack/` (paths relative to it) and the bytes of
/// `PACK.sha256` beside it.
pub struct Pack {
    pub files: BTreeMap<String, Vec<u8>>,
    pub sums: Vec<u8>,
}

/// The pack of a pinned commit: fetched into a throwaway repo, `pack/` + `PACK.sha256` read from the
/// object store (no checkout: no hooks; a symlink or a submodule in pack/ is refused).
pub async fn read_git_pack(tmp: &FsPath, repo: &str, commit: &str) -> Result<Pack, Refusal> {
    let (url, allow_file) = git_url(repo);
    std::fs::create_dir_all(tmp).map_err(|e| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, format!("no scratch dir: {e}")))?;
    let fail = |e: String| Refusal::new(StatusCode::BAD_GATEWAY, e);
    git(tmp, &["init", "-q"], allow_file).await.map_err(fail)?;
    git(tmp, &["fetch", "-q", "--depth", "1", "--no-tags", "--no-recurse-submodules", "--", &url, commit], allow_file).await.map_err(fail)?;
    let head = String::from_utf8_lossy(&git(tmp, &["rev-parse", "FETCH_HEAD"], allow_file).await.map_err(fail)?).trim().to_string();
    if head != commit {
        return Err(unprocessable(format!("fetched {head}, not the pinned commit"), vec![]));
    }
    // path → (oid, size)
    let tree = git(tmp, &["ls-tree", "-r", "-l", "-z", "FETCH_HEAD", "--", "pack", "PACK.sha256"], allow_file).await.map_err(fail)?;
    let mut entries: BTreeMap<String, (String, usize)> = BTreeMap::new();
    let mut odd = Vec::new();
    for rec in tree.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        let s = String::from_utf8_lossy(rec);
        let Some((meta, path)) = s.split_once('\t') else { continue };
        let mut f = meta.split_whitespace();
        let (mode, kind, oid, size) = (f.next().unwrap_or(""), f.next().unwrap_or(""), f.next().unwrap_or(""), f.next().unwrap_or("0"));
        if kind == "blob" && (mode == "100644" || mode == "100755") {
            entries.insert(path.to_string(), (oid.to_string(), size.parse().unwrap_or(usize::MAX)));
        } else {
            odd.push(format!("{path}: not a regular file (mode {mode})"));
        }
    }
    if !odd.is_empty() {
        return Err(unprocessable("pack/ holds something that is not a regular file", odd));
    }
    let Some((sums_oid, sums_size)) = entries.remove("PACK.sha256") else { return Err(unprocessable("no PACK.sha256 at the root of the repo", vec![])) };
    if sums_size > MAX_SMALL_JSON {
        return Err(unprocessable("PACK.sha256 is too big", vec![]));
    }
    if entries.len() > MAX_FILES {
        return Err(unprocessable("too many files in pack/", vec![]));
    }
    let mut total = 0usize;
    for (path, (_, size)) in &entries {
        total = total.saturating_add(*size);
        if *size > MAX_FILE || total > MAX_PACK {
            return Err(unprocessable(format!("{path}: the pack is too big"), vec![]));
        }
    }
    let sums = git(tmp, &["cat-file", "blob", &sums_oid], allow_file).await.map_err(fail)?;
    let mut files = BTreeMap::new();
    for (path, (oid, _)) in entries {
        let Some(rel) = path.strip_prefix("pack/").map(String::from) else { continue };
        files.insert(rel, git(tmp, &["cat-file", "blob", &oid], allow_file).await.map_err(fail)?);
    }
    Ok(Pack { files, sums })
}

/// The pinned pack of `repo`, fetched in a scratch folder of this kind's library that is gone after.
pub async fn fetch(st: &AppState, kind: Kind, repo: &str, commit: &str) -> Result<Pack, Refusal> {
    let tmp = lib_dir(st, kind).join(format!(".fetch-{}", uuid::Uuid::new_v4().simple()));
    let pack = read_git_pack(&tmp, repo, commit).await;
    let _ = std::fs::remove_dir_all(&tmp);
    pack
}

/// The pack of a directory (tests, rigs): `<dir>/pack/**` + `<dir>/PACK.sha256`, regular files only.
pub fn read_dir_pack(dir: &FsPath) -> Result<Pack, Refusal> {
    let regular = |p: &FsPath| std::fs::symlink_metadata(p).ok().filter(|m| m.is_file());
    let sums_path = dir.join("PACK.sha256");
    let md = regular(&sums_path).ok_or_else(|| unprocessable("no PACK.sha256 in the directory", vec![]))?;
    if md.len() as usize > MAX_SMALL_JSON {
        return Err(unprocessable("PACK.sha256 is too big", vec![]));
    }
    let sums = std::fs::read(&sums_path).map_err(|e| unprocessable(format!("PACK.sha256: {e}"), vec![]))?;
    let mut files = BTreeMap::new();
    let mut total = 0usize;
    let mut stack = vec![(dir.join("pack"), String::new())];
    if std::fs::symlink_metadata(dir.join("pack")).ok().is_none_or(|m| !m.is_dir()) {
        return Err(unprocessable("no pack/ directory", vec![]));
    }
    while let Some((d, prefix)) = stack.pop() {
        let rd = std::fs::read_dir(&d).map_err(|e| unprocessable(format!("{prefix}: {e}"), vec![]))?;
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let rel = format!("{prefix}{name}");
            let md = std::fs::symlink_metadata(e.path()).map_err(|e| unprocessable(format!("{rel}: {e}"), vec![]))?;
            if md.is_dir() {
                stack.push((e.path(), format!("{rel}/")));
            } else if md.is_file() {
                total = total.saturating_add(md.len() as usize);
                if md.len() as usize > MAX_FILE || total > MAX_PACK || files.len() >= MAX_FILES {
                    return Err(unprocessable(format!("{rel}: the pack is too big"), vec![]));
                }
                files.insert(rel.clone(), std::fs::read(e.path()).map_err(|e| unprocessable(format!("{rel}: {e}"), vec![]))?);
            } else {
                return Err(unprocessable(format!("{rel}: pack/ holds something that is not a regular file"), vec![]));
            }
        }
    }
    Ok(Pack { files, sums })
}

/// Whether `{dir}` installs are open: tests, and a rig that sets `YGG_SKIN_ALLOW_DIR=1`.
pub fn dir_installs_allowed() -> bool {
    cfg!(test) || std::env::var("YGG_SKIN_ALLOW_DIR").is_ok_and(|v| v.trim() == "1")
}

// ── the library ──────────────────────────────────────────────────────────────

/// The stored `PACK.sha256` of a kept pack (hidden: no pack path starts with a dot).
pub const SUMS_FILE: &str = ".pack.sha256";

static INDEX_LOCK: Mutex<()> = Mutex::new(());

/// Held over a read-change-write of any library's index.
pub fn lock() -> MutexGuard<'static, ()> {
    INDEX_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn lib_dir(st: &AppState, kind: Kind) -> PathBuf {
    st.data_dir.join(kind.dir)
}

pub fn index_file(st: &AppState, kind: Kind) -> PathBuf {
    lib_dir(st, kind).join("index.json")
}

pub fn read_index(st: &AppState, kind: Kind) -> serde_json::Map<String, Value> {
    std::fs::read(index_file(st, kind)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

pub fn write_index(st: &AppState, kind: Kind, index: serde_json::Map<String, Value>) -> std::io::Result<()> {
    std::fs::create_dir_all(lib_dir(st, kind))?;
    atomic_write(&index_file(st, kind), &serde_json::to_vec_pretty(&Value::Object(index)).unwrap_or_default())
}

pub fn atomic_write(path: &FsPath, body: &[u8]) -> std::io::Result<()> {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}.{n}.tmp", std::process::id()));
    std::fs::write(&tmp, body).and_then(|_| std::fs::rename(&tmp, path)).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Keeps the pack's files under its id (whole or not at all). True when it was there already.
/// Call with [`lock`] held.
pub fn store(st: &AppState, kind: Kind, sha: &str, pack: &Pack) -> std::io::Result<bool> {
    let dir = lib_dir(st, kind);
    let target = dir.join(sha);
    if target.join(SUMS_FILE).is_file() {
        return Ok(true);
    }
    let scratch = dir.join(format!(".store-{}", uuid::Uuid::new_v4().simple()));
    let write = || -> std::io::Result<()> {
        for (path, bytes) in &pack.files {
            let p = scratch.join(path);
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&p, bytes)?;
        }
        std::fs::write(scratch.join(SUMS_FILE), &pack.sums)?;
        let _ = std::fs::remove_dir_all(&target);
        std::fs::rename(&scratch, &target)
    };
    if let Err(e) = write() {
        let _ = std::fs::remove_dir_all(&scratch);
        return Err(e);
    }
    Ok(false)
}

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "json" => "application/json",
        "webp" => "image/webp",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "css" => "text/css; charset=utf-8",
        "md" | "txt" | "sha256" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// One file of a kept pack: only files its `PACK.sha256` lists, and with `sums_too` that list itself
/// (the exact bytes whose sha256 is the pack id, contract §7.1, so a client can verify the pack; it is
/// not a file of pack/, and no pack may have one of that name).
pub async fn serve_file(st: &AppState, kind: Kind, sha: &str, path: &str, headers: &HeaderMap, sums_too: bool) -> Response {
    let noun = kind.noun;
    if !valid_sha(sha) || !safe_rel_path(path) {
        return err(StatusCode::NOT_FOUND, &format!("no such {noun} file"));
    }
    let Some(listed) = std::fs::read(lib_dir(st, kind).join(sha).join(SUMS_FILE)).ok().and_then(|b| sums_paths(&b)) else {
        return err(StatusCode::NOT_FOUND, &format!("no such {noun}"));
    };
    let sums = sums_too && path == "PACK.sha256";
    if !sums && !listed.iter().any(|l| l == path) {
        return err(StatusCode::NOT_FOUND, &format!("no such {noun} file"));
    }
    let etag = format!("\"{sha}\"");
    let cache = [(header::CACHE_CONTROL, "private, max-age=31536000, immutable"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")];
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|t| t.trim().trim_start_matches("W/") == etag)) {
        let mut r = (StatusCode::NOT_MODIFIED, cache).into_response();
        r.headers_mut().insert(header::ETAG, HeaderValue::from_str(&etag).unwrap());
        return r;
    }
    let file = lib_dir(st, kind).join(sha).join(if sums { SUMS_FILE } else { path });
    // a symlink in the store would be a way out of the pack: never followed
    match tokio::fs::symlink_metadata(&file).await {
        Ok(md) if md.is_file() => {}
        _ => return err(StatusCode::NOT_FOUND, &format!("no such {noun} file")),
    }
    match tokio::fs::read(&file).await {
        Ok(bytes) => {
            let mut r = (StatusCode::OK, cache, bytes).into_response();
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type(path)));
            r.headers_mut().insert(header::ETAG, HeaderValue::from_str(&etag).unwrap());
            r
        }
        Err(_) => err(StatusCode::NOT_FOUND, &format!("no such {noun} file")),
    }
}
