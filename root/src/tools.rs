//! Slice 6a: the tool set the agent loop declares upstream (OpenAI function calling)
//! and executes. Shapes follow opencode's tools (camelCase `filePath`, `oldString`, ...).
//!
//! Relative paths resolve against the project dir; absolute paths are taken as-is.
//! No permission prompts and no path sandbox — single-user box (see ASSESSMENT.md) — except
//! credentials: the file tools never open one (RD, `secrets::denied`, after links and `..`), and
//! the brain masks secrets in every tool output before it is stored (`secrets::scrub`).

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use futures::StreamExt;
use serde_json::{Value, json};

/// Max chars of one tool output that is stored and sent upstream. Real outputs reach
/// hundreds of KB (LIFE.md); opencode's bash cap is 30k too.
pub const MAX_OUTPUT: usize = 30_000;
const READ_DEFAULT_LIMIT: usize = 2000;
const READ_MAX_LINE: usize = 2000;
const LIST_LIMIT: usize = 100;
const WEBFETCH_MAX_BYTES: usize = 5 * 1024 * 1024;
const RG_TIMEOUT: Duration = Duration::from_secs(30);

pub struct ToolEnv {
    pub project_dir: PathBuf,
    /// The folder `~` names at the start of a tool's path (HOME). `None`: such a path is refused.
    pub home: Option<PathBuf>,
    pub bash_timeout: Duration,
    pub http: reqwest::Client,
}

pub struct ToolResult {
    pub ok: bool,
    pub title: String,
    pub output: String,
    pub metadata: Value,
}

/// The `tools` array sent with every upstream request.
pub fn schemas() -> Value {
    fn f(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
        json!({ "type": "function", "function": {
            "name": name, "description": description,
            "parameters": { "type": "object", "properties": properties, "required": required },
        }})
    }
    let s = |d: &str| json!({ "type": "string", "description": d });
    let n = |d: &str| json!({ "type": "integer", "description": d });
    json!([
        f("bash", "Run a shell command (bash -c) in the project directory. Returns stdout, stderr and the exit code.",
          json!({ "command": s("the command"), "timeout": n("timeout in ms (default 120000, max 600000)"),
                  "description": s("5-10 word summary of what the command does") }), &["command"]),
        f("read", "Read a text file. Output lines are numbered; use offset/limit for big files.",
          json!({ "filePath": s("path to the file"), "offset": n("0-based line to start at"),
                  "limit": n("number of lines (default 2000)") }), &["filePath"]),
        f("write", "Write a file (creates parent directories, overwrites).",
          json!({ "filePath": s("path to the file"), "content": s("full file content") }), &["filePath", "content"]),
        f("edit", "Replace an exact string in a file. oldString must match exactly once unless replaceAll; an empty oldString creates the file with newString.",
          json!({ "filePath": s("path to the file"), "oldString": s("exact text to replace"),
                  "newString": s("replacement text"), "replaceAll": { "type": "boolean" } }),
          &["filePath", "oldString", "newString"]),
        f("glob", "List files matching a glob pattern, newest first (gitignore-aware; when nothing matches, hidden, gitignored and linked files are searched too).",
          json!({ "pattern": s("glob, e.g. **/*.rs"), "path": s("directory to search (default: project dir)") }), &["pattern"]),
        f("grep", "Search file contents with a regex (ripgrep). Returns path:line:text.",
          json!({ "pattern": s("regex"), "path": s("file or directory (default: project dir)"),
                  "include": s("glob filter for files, e.g. *.ts") }), &["pattern"]),
        f("webfetch", "HTTP GET a URL and return its body as text.",
          json!({ "url": s("http(s) URL"), "format": { "type": "string", "enum": ["text", "markdown", "html"] },
                  "timeout": n("seconds (default 30, max 120)") }), &["url"]),
        f("todowrite", "Replace the session's todo list.",
          json!({ "todos": { "type": "array", "items": { "type": "object", "properties": {
              "id": { "type": "string" }, "content": { "type": "string" },
              "status": { "type": "string", "enum": ["pending", "in_progress", "completed", "cancelled"] },
              "priority": { "type": "string", "enum": ["high", "medium", "low"] } },
              "required": ["content", "status"] } } }), &["todos"]),
    ])
}

/// Executes one call. Errors become `ok: false` results (fed back to the model, never fatal).
pub async fn run(env: &ToolEnv, name: &str, input: &Value) -> ToolResult {
    run_in_session(env, name, input, None).await
}

/// The same for a call made by session `session`: its shell carries the session's id
/// (`holds::SESSION_ENV`), which the deploy path's hold check reads.
pub async fn run_in_session(env: &ToolEnv, name: &str, input: &Value, session: Option<&str>) -> ToolResult {
    let res = match name {
        "bash" => bash(env, input, session).await,
        "read" => read(env, input).await,
        "write" => write(env, input).await,
        "edit" => edit(env, input).await,
        "glob" => glob(env, input).await,
        "grep" => grep(env, input).await,
        "webfetch" => webfetch(env, input).await,
        "todowrite" => todowrite(input),
        _ => Err(format!("unknown tool: {name}")),
    };
    let title = title(name, input);
    match res {
        Ok((output, mut metadata)) => {
            let (output, truncated) = truncate(output);
            if truncated {
                metadata["truncated"] = json!(true);
            }
            ToolResult { ok: true, title, output, metadata }
        }
        Err(e) => ToolResult { ok: false, title, output: truncate(e).0, metadata: json!({}) },
    }
}

fn title(name: &str, input: &Value) -> String {
    let key = match name {
        "bash" if input["description"].is_string() => "description",
        "bash" => "command",
        "read" | "write" | "edit" => "filePath",
        "glob" | "grep" => "pattern",
        "webfetch" => "url",
        _ => return name.to_string(),
    };
    input[key].as_str().unwrap_or(name).to_string()
}

/// Keeps head and tail (build errors and test summaries live at the end).
pub fn truncate(s: String) -> (String, bool) {
    if s.len() <= MAX_OUTPUT {
        return (s, false);
    }
    let half = MAX_OUTPUT / 2;
    let mut head = half;
    while !s.is_char_boundary(head) {
        head -= 1;
    }
    let mut tail = s.len() - half;
    while !s.is_char_boundary(tail) {
        tail += 1;
    }
    let dropped = tail - head;
    (format!("{}\n\n[... {dropped} bytes truncated ...]\n\n{}", &s[..head], &s[tail..]), true)
}

fn str_arg<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key].as_str().ok_or_else(|| format!("missing string argument `{key}`"))
}

/// A tool's path as the file system knows it: `~` and `~/…` are the home folder, `~user/…` that
/// user's, a relative path lies under the project folder. RU (eval 12-07): `~` was taken as a
/// folder name, so MAIN's `~/Work/…` read, grep and glob looked under the work folder — where a
/// write had made a real folder named `~` with a stale copy in it — and answered "not found" or
/// from the copy. A `~` that names no home is said, never taken literally.
fn resolve(env: &ToolEnv, p: &str) -> Result<PathBuf, String> {
    let Some(rest) = p.strip_prefix('~') else {
        let p = Path::new(p);
        return Ok(if p.is_absolute() { p.to_path_buf() } else { env.project_dir.join(p) });
    };
    let (user, tail) = rest.split_once('/').unwrap_or((rest, ""));
    let home = if user.is_empty() {
        env.home.clone().ok_or_else(|| format!("{p}: ~ is the home folder and HOME is not set here — give the full path"))?
    } else {
        user_home(user).ok_or_else(|| format!("{p}: no user named {user} on this machine — give the full path (a file named ~… under the work folder: ./{p})"))?
    };
    let tail = tail.trim_start_matches('/');
    Ok(if tail.is_empty() { home } else { home.join(tail) })
}

/// The home folder of the user named `user` (the password database).
fn user_home(user: &str) -> Option<PathBuf> {
    use std::ffi::{CStr, CString};
    let name = CString::new(user).ok()?;
    let mut pw: libc::passwd = unsafe { std::mem::zeroed() };
    let mut buf = vec![0 as libc::c_char; 16 * 1024];
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    let rc = unsafe { libc::getpwnam_r(name.as_ptr(), &mut pw, buf.as_mut_ptr(), buf.len(), &mut found) };
    if rc != 0 || found.is_null() || pw.pw_dir.is_null() {
        return None;
    }
    let dir = unsafe { CStr::from_ptr(pw.pw_dir) }.to_str().ok()?;
    (!dir.is_empty()).then(|| PathBuf::from(dir))
}

/// RU: a write never goes through a folder named `~` — `~` is a home folder only at the start of
/// a path. The one under the work folder (11-29) answered for the home folder for a week.
fn no_tilde_folder(path: PathBuf) -> Result<PathBuf, String> {
    if path.parent().is_some_and(|d| d.components().any(|c| c.as_os_str() == "~")) {
        return Err(format!("refused: {} goes through a folder named ~ — ~ is the home folder only at the start of a path (~/…)", path.display()));
    }
    Ok(path)
}

/// The folder a glob or grep searches: its `path`, or the project folder.
fn search_dir(env: &ToolEnv, input: &Value) -> Result<PathBuf, String> {
    match input["path"].as_str() {
        Some(p) => resolve(env, p),
        None => Ok(env.project_dir.clone()),
    }
}

/// RD: a path the file tools may open — never a credential's.
fn denied_for(env: &ToolEnv, path: &Path) -> Option<String> {
    match env.home.as_deref() {
        Some(h) => crate::secrets::denied_in(path, Some(h)),
        None => crate::secrets::denied(path),
    }
}

fn allowed(env: &ToolEnv, path: PathBuf) -> Result<PathBuf, String> {
    match denied_for(env, &path) {
        Some(why) => Err(crate::secrets::refusal(&why)),
        None => Ok(path),
    }
}

/// The file a `path:line:text` match line names (rg's form for a folder search).
fn match_path(line: &str) -> Option<&str> {
    line.match_indices(':').map(|(i, _)| i).find(|&i| {
        let rest = &line[i + 1..];
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        digits > 0 && rest.as_bytes().get(digits) == Some(&b':')
    })
    .map(|i| &line[..i])
}

/// SIGKILLs the command's whole process group on drop unless disarmed — covers timeouts
/// and aborts (the run future is dropped mid-tool), including grandchildren.
struct GroupKill(Option<u32>);

impl Drop for GroupKill {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
    }
}

async fn bash(env: &ToolEnv, input: &Value, session: Option<&str>) -> Result<(String, Value), String> {
    let command = str_arg(input, "command")?;
    // A19: the workspace rule "stop only what you started, by PID" is enforced, not just written
    if let Some(why) = crate::killguard::kill_by_name(command) {
        return Err(why);
    }
    // R1227-4: nor does a shell command open the release signing key's folder
    if let Some(why) = crate::secrets::names_release_key(command) {
        return Err(why);
    }
    let timeout = input["timeout"]
        .as_u64()
        .map(|ms| Duration::from_millis(ms.min(600_000)))
        .unwrap_or(env.bash_timeout);
    let mut cmd = tokio::process::Command::new("bash");
    cmd.arg("-c")
        .arg(command)
        .current_dir(&env.project_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .kill_on_drop(true);
    // Keep the upstream key out of the agent's shell.
    for (k, _) in std::env::vars() {
        if k.starts_with("YGG_") {
            cmd.env_remove(k);
        }
    }
    if let Some(s) = session {
        cmd.env(crate::holds::SESSION_ENV, s);
    }
    let child = cmd.spawn().map_err(|e| format!("spawn bash: {e}"))?;
    crate::oom::first_to_go(child.id());
    let mut guard = GroupKill(child.id());
    let out = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(r) => r.map_err(|e| format!("bash: {e}"))?,
        Err(_) => return Err(format!("command timed out after {} ms (process group killed)", timeout.as_millis())),
    };
    guard.0 = None; // exited normally: leave intentional background jobs alone
    let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
    if !out.stderr.is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&String::from_utf8_lossy(&out.stderr));
    }
    let exit = out.status.code();
    if exit != Some(0) {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&match exit {
            Some(c) => format!("[exit code {c}]"),
            None => "[killed by signal]".into(),
        });
    }
    Ok((text, json!({ "exit": exit })))
}

async fn read(env: &ToolEnv, input: &Value) -> Result<(String, Value), String> {
    let path = allowed(env, resolve(env, str_arg(input, "filePath")?)?)?;
    let bytes = tokio::fs::read(&path).await.map_err(|e| format!("read {}: {e}", path.display()))?;
    if bytes[..bytes.len().min(8192)].contains(&0) {
        return Err(format!("{} looks binary; not reading", path.display()));
    }
    let text = String::from_utf8_lossy(&bytes);
    let offset = input["offset"].as_u64().unwrap_or(0) as usize;
    let limit = input["limit"].as_u64().map(|l| l as usize).unwrap_or(READ_DEFAULT_LIMIT);
    let total = text.lines().count();
    let mut out = String::new();
    for (i, line) in text.lines().enumerate().skip(offset).take(limit) {
        let line = match line.char_indices().nth(READ_MAX_LINE) {
            Some((cut, _)) => format!("{}...", &line[..cut]),
            None => line.to_string(),
        };
        out.push_str(&format!("{:>6}\t{line}\n", i + 1));
    }
    if offset + limit < total {
        out.push_str(&format!("\n(file has {total} lines; use offset={} to read more)\n", offset + limit));
    }
    Ok((out, json!({ "lines": total })))
}

async fn write(env: &ToolEnv, input: &Value) -> Result<(String, Value), String> {
    let path = allowed(env, no_tilde_folder(resolve(env, str_arg(input, "filePath")?)?)?)?;
    let content = str_arg(input, "content")?;
    let existed = path.exists();
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    }
    tokio::fs::write(&path, content).await.map_err(|e| format!("write {}: {e}", path.display()))?;
    Ok((format!("Wrote {} bytes to {}", content.len(), path.display()), json!({ "created": !existed })))
}

async fn edit(env: &ToolEnv, input: &Value) -> Result<(String, Value), String> {
    let path = allowed(env, no_tilde_folder(resolve(env, str_arg(input, "filePath")?)?)?)?;
    let old = str_arg(input, "oldString")?;
    let new = str_arg(input, "newString")?;
    if old.is_empty() {
        if let Some(dir) = path.parent() {
            tokio::fs::create_dir_all(dir).await.map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
        }
        tokio::fs::write(&path, new).await.map_err(|e| format!("write {}: {e}", path.display()))?;
        return Ok((format!("Created {}", path.display()), json!({ "replacements": 0, "created": true })));
    }
    if old == new {
        return Err("oldString and newString are identical".into());
    }
    let text = tokio::fs::read_to_string(&path).await.map_err(|e| format!("read {}: {e}", path.display()))?;
    let count = text.matches(old).count();
    let all = input["replaceAll"].as_bool().unwrap_or(false);
    if count == 0 {
        return Err(format!("oldString not found in {}", path.display()));
    }
    if count > 1 && !all {
        return Err(format!("oldString found {count} times in {}; add context or set replaceAll", path.display()));
    }
    let edited = if all { text.replace(old, new) } else { text.replacen(old, new, 1) };
    tokio::fs::write(&path, edited).await.map_err(|e| format!("write {}: {e}", path.display()))?;
    let n = if all { count } else { 1 };
    Ok((format!("Edited {}: {n} replacement(s)", path.display()), json!({ "replacements": n })))
}

/// Runs ripgrep with a timeout; returns (exit code, stdout, stderr).
async fn rg(dir: &Path, args: &[&str]) -> Result<(Option<i32>, String, String), String> {
    let child = tokio::process::Command::new("rg")
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("spawn rg (ripgrep required): {e}"))?;
    let out = tokio::time::timeout(RG_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "ripgrep timed out".to_string())?
        .map_err(|e| format!("rg: {e}"))?;
    Ok((
        out.status.code(),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    ))
}

/// The folders the owner's pages are published in: YGG_ARTIFACTS_DIR (`:`-separated) and the
/// project's `artifacts/` — existing ones, resolved.
fn artifact_roots(project_dir: &Path, artifacts_env: Option<&str>) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = artifacts_env.unwrap_or_default().split(':').map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from).collect();
    v.push(project_dir.join("artifacts"));
    let mut out: Vec<PathBuf> = Vec::new();
    for p in v.into_iter().filter_map(|p| p.canonicalize().ok()).filter(|p| p.is_dir()) {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// RO (eval 12-06): published artifacts are always listed. The glob is gitignore-aware, and the
/// owner's artifacts folder is gitignored (root-coord-pwa's `.gitignore`: `/artifacts/`), so a
/// glob from above it answered "No files found" for pages that were there (12-05 23:14, 22 calls).
/// An artifacts folder below the searched folder is listed again with `--no-ignore`, the same
/// pattern from the same folder (rg matches globs relative to it).
async fn glob(env: &ToolEnv, input: &Value) -> Result<(String, Value), String> {
    let pattern = str_arg(input, "pattern")?;
    let dir = allowed(env, search_dir(env, input)?)?;
    // a missing folder is said as such: rg spawned in it failed as "ripgrep required" (12-06)
    if !dir.is_dir() {
        return Err(format!("{}: no such folder", dir.display()));
    }
    let (code, out, err) = rg(&dir, &["--files", "--glob", pattern]).await?;
    if code == Some(2) {
        return Err(format!("rg: {err}"));
    }
    let mut files: Vec<String> = out.lines().map(|l| dir.join(l).display().to_string()).collect();
    let base = dir.canonicalize().unwrap_or_else(|_| dir.clone());
    let hidden: Vec<String> = artifact_roots(&env.project_dir, std::env::var("YGG_ARTIFACTS_DIR").ok().as_deref())
        .into_iter()
        .filter(|r| *r != base)
        .filter_map(|r| r.strip_prefix(&base).ok().map(|rel| rel.display().to_string()))
        .collect();
    if !hidden.is_empty() {
        let mut args = vec!["--files", "--no-ignore", "--glob", pattern, "--"];
        args.extend(hidden.iter().map(String::as_str));
        if let Ok((Some(0), out, _)) = rg(&dir, &args).await {
            for l in out.lines() {
                let f = dir.join(l).display().to_string();
                if !files.contains(&f) {
                    files.push(f);
                }
            }
        }
    }
    // RD: a credential file is not listed either
    files.retain(|f| denied_for(env, Path::new(f)).is_none());
    if files.is_empty() {
        files = glob_everything(&dir, pattern).await?;
        files.retain(|f| denied_for(env, Path::new(f)).is_none());
    }
    // newest first (modification time; ties by name), so "what is the latest" is answered by the
    // first lines — a listing sorted by name could not say it without bash (friction 12-17)
    files.sort();
    let mtime = |f: &String| std::fs::metadata(f).and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
    files.sort_by_cached_key(|f| std::cmp::Reverse(mtime(f)));
    let count = files.len();
    if count == 0 {
        return Ok(("No files found".into(), json!({ "count": 0 })));
    }
    let mut text = files.iter().take(LIST_LIMIT).cloned().collect::<Vec<_>>().join("\n");
    if count > LIST_LIMIT {
        text.push_str(&format!("\n\n({count} files, first {LIST_LIMIT} shown; narrow the pattern)"));
    }
    Ok((text, json!({ "count": count })))
}

/// Where a glob pattern can match: the folder its leading plain segments name (never the last
/// segment), and how many levels below it a match lies (`None`: any depth — `**`, or a pattern
/// with no `/`, which matches a name in any folder).
fn glob_reach(pattern: &str) -> (Option<String>, Option<usize>) {
    let wild = |s: &str| s.contains(['*', '?', '[', ']', '{', '}', '\\', '!']) || s == "..";
    let segs: Vec<&str> = pattern.split('/').filter(|s| !s.is_empty() && *s != ".").collect();
    let plain = segs.iter().take(segs.len().saturating_sub(1)).take_while(|s| !wild(s)).count();
    let base = (plain > 0).then(|| segs[..plain].join("/"));
    let rest = &segs[plain..];
    let depth = if !pattern.trim_start_matches('/').contains('/') || rest.iter().any(|s| s.contains("**")) { None } else { Some(rest.len()) };
    (base, depth)
}

/// RO, second half (12-06 evening, live 0923): the gitignore-aware listing skips hidden folders
/// and linked files, so MAIN still got "No files found" for files that were there —
/// `.cache/vanta-3d-lead/at2105/*` from home (hidden), `*/.git/HEAD` from ~/Work (hidden),
/// `**/*.mp4` in owner-vid2 (every video a symlink). When that listing finds nothing, the same
/// pattern is listed again with hidden, gitignored and linked files, walking only the folder the
/// pattern names, no deeper than it can match — a blind walk of home with `--no-ignore` does not
/// finish in 30 s. "No files found" then means none exist; a walk that cannot finish says so.
async fn glob_everything(dir: &Path, pattern: &str) -> Result<Vec<String>, String> {
    let (base, depth) = glob_reach(pattern);
    if base.as_ref().is_some_and(|b| !dir.join(b).is_dir()) {
        return Ok(Vec::new());
    }
    let depth_s = depth.map(|d| d.to_string());
    let mut args = vec!["--files", "--hidden", "--no-ignore", "--follow", "--glob", pattern];
    if let Some(d) = depth_s.as_deref() {
        args.extend(["--max-depth", d]);
    }
    if let Some(b) = base.as_deref() {
        args.extend(["--", b]);
    }
    match rg(dir, &args).await {
        // 1: no match; 2: some folder could not be read (a dead link, no permission) — keep what was listed
        Ok((Some(0 | 1 | 2), out, _)) => Ok(out.lines().map(|l| dir.join(l).display().to_string()).collect()),
        Ok((_, _, err)) => Err(format!("rg: {}", err.trim())),
        Err(e) if e.contains("timed out") => Err(format!(
            "No files found by the gitignore-aware listing, and the full listing (hidden, gitignored and linked files too) of {} did not finish in {} s — not proof that none exist: give a narrower path or pattern.",
            dir.display(),
            RG_TIMEOUT.as_secs()
        )),
        Err(e) => Err(e),
    }
}

async fn grep(env: &ToolEnv, input: &Value) -> Result<(String, Value), String> {
    let pattern = str_arg(input, "pattern")?;
    let path = allowed(env, search_dir(env, input)?)?;
    let path_s = path.display().to_string();
    let mut args = vec!["-n", "--no-heading", "--color", "never", "--max-columns", "2000"];
    if let Some(inc) = input["include"].as_str() {
        args.extend(["--glob", inc]);
    }
    args.extend(["-e", pattern, "--", &path_s]);
    let (code, out, err) = rg(&env.project_dir, &args).await?;
    // RD: no match from a credential file (a folder search names the file on every line)
    let kept: Vec<&str> = out.lines().filter(|l| match_path(l).is_none_or(|f| denied_for(env, Path::new(f)).is_none())).collect();
    match code {
        Some(0) if !kept.is_empty() => Ok((kept.join("\n"), json!({ "matches": kept.len() }))),
        Some(0 | 1) => Ok(("No matches found".into(), json!({ "matches": 0 }))),
        _ => Err(format!("rg: {}", err.trim())),
    }
}

async fn webfetch(env: &ToolEnv, input: &Value) -> Result<(String, Value), String> {
    let url = str_arg(input, "url")?;
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("url must start with http:// or https://".into());
    }
    let secs = input["timeout"].as_u64().unwrap_or(30).min(120);
    let fetch = async {
        let resp = env.http.get(url).send().await.map_err(|e| format!("fetch {url}: {e}"))?;
        let status = resp.status();
        let ctype = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let mut body = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            body.extend_from_slice(&chunk.map_err(|e| format!("fetch {url}: {e}"))?);
            if body.len() > WEBFETCH_MAX_BYTES {
                return Err(format!("response exceeds {WEBFETCH_MAX_BYTES} bytes"));
            }
        }
        Ok::<_, String>((status, ctype, body))
    };
    let (status, ctype, body) = tokio::time::timeout(Duration::from_secs(secs), fetch)
        .await
        .map_err(|_| format!("fetch {url}: timed out after {secs}s"))??;
    if !status.is_success() {
        return Err(format!("fetch {url}: HTTP {status}"));
    }
    let text = String::from_utf8_lossy(&body).into_owned();
    let want_html = input["format"].as_str() == Some("html");
    let text = if ctype.contains("html") && !want_html { strip_html(&text) } else { text };
    Ok((text, json!({ "status": status.as_u16(), "contentType": ctype })))
}

/// Crude HTML → text: drops script/style bodies and tags, decodes common entities,
/// squeezes blank lines. Good enough for a model to read docs pages.
fn strip_html(html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len() / 2);
    let mut i = 0;
    while i < html.len() {
        let rest = &lower[i..];
        if rest.starts_with("<script") || rest.starts_with("<style") {
            let close = if rest.starts_with("<script") { "</script>" } else { "</style>" };
            i += rest.find(close).map(|p| p + close.len()).unwrap_or(rest.len());
        } else if rest.starts_with('<') {
            let tag_end = rest.find('>').map(|p| p + 1).unwrap_or(rest.len());
            let tag = &rest[..tag_end];
            if ["<br", "<p", "</p", "<div", "</div", "<li", "<h", "</h", "<tr"].iter().any(|t| tag.starts_with(t)) {
                out.push('\n');
            }
            i += tag_end;
        } else {
            let next = rest.find('<').unwrap_or(rest.len());
            out.push_str(&html[i..i + next]);
            i += next;
        }
    }
    let out = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    let mut squeezed = String::new();
    let mut blank = 0;
    for line in out.lines().map(str::trim_end) {
        blank = if line.trim().is_empty() { blank + 1 } else { 0 };
        if blank <= 1 {
            squeezed.push_str(line);
            squeezed.push('\n');
        }
    }
    squeezed
}

/// Validates the list; the caller stores `metadata.todos` on the session.
pub(crate) fn todowrite(input: &Value) -> Result<(String, Value), String> {
    let todos = input["todos"].as_array().ok_or("missing array argument `todos`")?;
    let mut clean = Vec::new();
    for (i, t) in todos.iter().enumerate() {
        let content = t["content"].as_str().ok_or(format!("todo {i}: missing content"))?;
        let status = t["status"].as_str().unwrap_or("pending");
        if !["pending", "in_progress", "completed", "cancelled"].contains(&status) {
            return Err(format!("todo {i}: bad status {status}"));
        }
        clean.push(json!({
            "id": t["id"].as_str().map(String::from).unwrap_or_else(|| (i + 1).to_string()),
            "content": content,
            "status": status,
            "priority": t["priority"].as_str().unwrap_or("medium"),
        }));
    }
    let open = clean.iter().filter(|t| t["status"] != "completed" && t["status"] != "cancelled").count();
    let out = format!("{open} todos\n{}", serde_json::to_string_pretty(&clean).unwrap());
    Ok((out, json!({ "todos": clean })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env_at(dir: &Path) -> ToolEnv {
        ToolEnv { project_dir: dir.to_path_buf(), home: None, bash_timeout: Duration::from_secs(5), http: reqwest::Client::new() }
    }

    /// RO (eval 12-06): MAIN globbed 22 times for the Vanta pages from above the artifacts folder
    /// and got "No files found" — root-coord-pwa's `.gitignore` hides `/artifacts/`. Published
    /// artifacts are listed whatever the ignore files say; everything else stays gitignore-aware.
    /// R1227-8: out of memory, the kernel must take what a session runs, not the brain (it takes the biggest
    /// process when the scores are equal, and children inherit the brain's).
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_sessions_command_is_killed_before_the_brain() {
        let score = |t: &str| t.trim().parse::<i32>().unwrap();
        let env = env_at(&std::env::temp_dir());
        let (out, _) = bash(&env, &json!({ "command": format!("{}; (cat /proc/self/oom_score_adj)", crate::oom::WAIT_MARKED) }), None).await.unwrap();
        let brain = score(&std::fs::read_to_string("/proc/self/oom_score_adj").unwrap());
        assert!(score(&out) >= brain + 200, "a command's child has {out}, the brain {brain}");
    }

    #[tokio::test]
    async fn glob_lists_published_artifacts_in_a_gitignored_folder() {
        let root = std::env::temp_dir().join(format!("ygg-glob-artifacts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for d in [".git", "artifacts/sub", "src", "target"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join(".gitignore"), "/artifacts/\n/target/\n").unwrap();
        for f in ["artifacts/vanta-3d-showcase.html", "artifacts/sub/vanta-rev2.html", "src/vanta.rs", "target/vanta-build.html"] {
            std::fs::write(root.join(f), "x").unwrap();
        }
        let env = env_at(&root);
        let names = |out: &str| -> Vec<String> {
            let mut v: Vec<String> = out.lines().filter_map(|l| l.strip_prefix(&format!("{}/", root.display()))).map(String::from).collect();
            v.sort(); // the listing is newest first; these files were made together
            v
        };
        // from above the artifacts folder: the pages are there
        let (out, meta) = glob(&env, &json!({ "pattern": "**/*vanta*.html" })).await.unwrap();
        assert_eq!(names(&out), vec!["artifacts/sub/vanta-rev2.html", "artifacts/vanta-3d-showcase.html"], "{out}");
        assert_eq!(meta["count"], 2);
        // a pattern naming the folder, as MAIN typed it
        let (out, _) = glob(&env, &json!({ "pattern": "artifacts/*.html" })).await.unwrap();
        assert_eq!(names(&out), vec!["artifacts/vanta-3d-showcase.html"], "{out}");
        // the rest stays gitignore-aware: target/ is not listed, src/ is
        let (out, _) = glob(&env, &json!({ "pattern": "**/*vanta*" })).await.unwrap();
        assert_eq!(names(&out), vec!["artifacts/sub/vanta-rev2.html", "artifacts/vanta-3d-showcase.html", "src/vanta.rs"], "{out}");
        // from inside the folder and from a path argument: the same pages, once each
        let (out, meta) = glob(&env, &json!({ "pattern": "**/*.html", "path": root.join("artifacts").display().to_string() })).await.unwrap();
        assert_eq!(meta["count"], 2, "{out}");
        // nothing there: still an honest "No files found"
        let (out, meta) = glob(&env, &json!({ "pattern": "**/*nothing*" })).await.unwrap();
        assert_eq!((out.as_str(), meta["count"].as_u64()), ("No files found", Some(0)));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// RO, second half (12-06 evening, live 0923): MAIN got "No files found" for files that were
    /// there — in a hidden folder (`.cache/…/at2105/*` from home, `*/.git/HEAD` from ~/Work) and
    /// behind symlinks (`owner-vid2/**/*.mp4`). When the gitignore-aware listing finds nothing,
    /// hidden, gitignored and linked files are listed too; credentials still never are.
    #[tokio::test]
    async fn glob_finds_hidden_ignored_and_linked_files_before_saying_none() {
        let root = std::env::temp_dir().join(format!("ygg-glob-hidden-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for d in [".git", ".cache/lead/at2105", "Work/repo/.git", "vid2", "store", "ignored", "src"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join(".gitignore"), "/ignored/\n/store/\n").unwrap();
        for f in [".cache/lead/at2105/1-runtime.txt", ".cache/lead/.env", "Work/repo/.git/HEAD", "store/gemini_video.mp4", "ignored/notes.md", "ignored/old.rs", "src/main.rs"] {
            std::fs::write(root.join(f), "x").unwrap();
        }
        std::os::unix::fs::symlink(root.join("store/gemini_video.mp4"), root.join("vid2/e31464f3.mp4")).unwrap();
        let env = env_at(&root);
        let at = |sub: &str| root.join(sub).display().to_string();
        let names = |out: &str, base: &str| -> Vec<String> {
            let mut v: Vec<String> = out.lines().filter_map(|l| l.strip_prefix(&format!("{base}/"))).map(String::from).collect();
            v.sort(); // the listing is newest first; these files were made together
            v
        };
        let top = root.display().to_string();
        // a hidden folder named in the pattern, from above it
        let (out, meta) = glob(&env, &json!({ "pattern": ".cache/lead/at2105/*" })).await.unwrap();
        assert_eq!((names(&out, &top), meta["count"].as_u64()), (vec![".cache/lead/at2105/1-runtime.txt".to_string()], Some(1)), "{out}");
        // hidden folders inside the pattern
        let (out, _) = glob(&env, &json!({ "pattern": "*/.git/HEAD", "path": at("Work") })).await.unwrap();
        assert_eq!(names(&out, &at("Work")), vec!["repo/.git/HEAD"], "{out}");
        // linked files
        let (out, _) = glob(&env, &json!({ "pattern": "**/*.mp4", "path": at("vid2") })).await.unwrap();
        assert_eq!(names(&out, &at("vid2")), vec!["e31464f3.mp4"], "{out}");
        // a gitignored folder
        let (out, _) = glob(&env, &json!({ "pattern": "ignored/*.md" })).await.unwrap();
        assert_eq!(names(&out, &top), vec!["ignored/notes.md"], "{out}");
        // a credential file is still not listed
        let (out, _) = glob(&env, &json!({ "pattern": ".cache/lead/**" })).await.unwrap();
        assert_eq!(names(&out, &top), vec![".cache/lead/at2105/1-runtime.txt"], "{out}");
        // when the gitignore-aware listing finds something, it stays the answer
        let (out, _) = glob(&env, &json!({ "pattern": "**/*.rs" })).await.unwrap();
        assert_eq!(names(&out, &top), vec!["src/main.rs"], "{out}");
        // nothing anywhere: an honest "No files found"; a missing folder is named
        let (out, meta) = glob(&env, &json!({ "pattern": "**/*nothing*" })).await.unwrap();
        assert_eq!((out.as_str(), meta["count"].as_u64()), ("No files found", Some(0)));
        let (out, _) = glob(&env, &json!({ "pattern": ".cache/nowhere/*" })).await.unwrap();
        assert_eq!(out, "No files found");
        let err = glob(&env, &json!({ "pattern": "*", "path": at("Users/dweeb/Work") })).await.unwrap_err();
        assert!(err.ends_with("Users/dweeb/Work: no such folder"), "{err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// RU (eval 12-07): `~` was not expanded, so MAIN's `~/Work/root-coord-pwa/artifacts/…` read,
    /// grep and glob (12-07 07:00) landed in a folder named `~` under the work folder — made by a
    /// write on 11-29, holding a stale copy — and said "not found" or answered from the copy.
    /// `~` and `~user` are home folders; a write never makes a folder named `~`.
    #[tokio::test]
    async fn tilde_is_the_home_folder_never_a_folder_named_tilde() {
        let root = std::env::temp_dir().join(format!("ygg-tilde-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("home"), root.join("work"));
        for d in ["home/Work/root-coord-pwa/artifacts", "work/~/Work/root-coord-pwa/artifacts"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(home.join("Work/root-coord-pwa/artifacts/trunk-day-2026-12-06.html"), "the real page\n").unwrap();
        std::fs::write(work.join("~/Work/root-coord-pwa/artifacts/missing-rootsh-forensics.md"), "a stale copy\n").unwrap();
        std::fs::write(home.join("Work/root-coord-pwa/artifacts/missing-rootsh-forensics.md"), "the current one\n").unwrap();
        let env = ToolEnv { home: Some(home.clone()), ..env_at(&work) };
        let arts = "~/Work/root-coord-pwa/artifacts";
        let (out, _) = read(&env, &json!({ "filePath": format!("{arts}/trunk-day-2026-12-06.html") })).await.unwrap();
        assert!(out.contains("the real page"), "{out}");
        let (out, _) = read(&env, &json!({ "filePath": format!("{arts}/missing-rootsh-forensics.md") })).await.unwrap();
        assert!(out.contains("the current one"), "the home file, never the copy under work/~: {out}");
        let (out, meta) = grep(&env, &json!({ "pattern": "real page", "path": arts })).await.unwrap();
        assert_eq!(meta["matches"], 1, "{out}");
        assert!(out.starts_with(&home.display().to_string()), "{out}");
        let (out, meta) = glob(&env, &json!({ "pattern": "trunk-day-2026-12-06*", "path": arts })).await.unwrap();
        assert_eq!((out.clone(), meta["count"].as_u64()), (home.join("Work/root-coord-pwa/artifacts/trunk-day-2026-12-06.html").display().to_string(), Some(1)));
        let (out, _) = glob(&env, &json!({ "pattern": "**/trunk-day-2026-12-06*", "path": "~" })).await.unwrap();
        assert!(out.ends_with("Work/root-coord-pwa/artifacts/trunk-day-2026-12-06.html") && out.starts_with(&home.display().to_string()), "{out}");
        // a write to ~/… lands in the home folder; no new folder named ~ appears
        write(&env, &json!({ "filePath": "~/Work/notes/new.md", "content": "x" })).await.unwrap();
        assert!(home.join("Work/notes/new.md").is_file());
        let err = write(&env, &json!({ "filePath": "notes/~/new.md", "content": "x" })).await.unwrap_err();
        assert!(err.contains("folder named ~"), "{err}");
        assert!(!work.join("notes").exists(), "nothing made under the work folder");
        let err = edit(&env, &json!({ "filePath": "./~/Work/x.md", "oldString": "", "newString": "x" })).await.unwrap_err();
        assert!(err.contains("folder named ~"), "{err}");
        // ~user: another user's home; an unknown user is said, never a folder named ~nobody
        assert_eq!(resolve(&env, "~root/x").unwrap(), PathBuf::from("/root/x"));
        let err = read(&env, &json!({ "filePath": "~no-such-user-ygg/x.md" })).await.unwrap_err();
        assert!(err.contains("no-such-user-ygg"), "{err}");
        // no home known: said, never the work folder
        let bare = env_at(&work);
        let bare = ToolEnv { home: None, ..bare };
        assert!(read(&bare, &json!({ "filePath": "~/Work/x.md" })).await.unwrap_err().contains("HOME"));
        // a name that only starts with ~ inside a folder stays a name
        assert_eq!(resolve(&env, "notes/~draft.md").unwrap(), work.join("notes/~draft.md"));
        // expanded ~ paths still pass through the credential deny list
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".config/opencode")).unwrap();
        std::fs::write(home.join(".claude/.claude.json.backup.1796624068052"), "{}").unwrap();
        std::fs::write(home.join(".config/opencode/opencode.json"), "{}").unwrap();
        let err = read(&env, &json!({ "filePath": "~/.claude/.claude.json.backup.1796624068052" })).await.unwrap_err();
        assert!(err.contains("refused:"), "{err}");
        let err = read(&env, &json!({ "filePath": "~/.config/opencode/opencode.json" })).await.unwrap_err();
        assert!(err.contains("refused:"), "{err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// R1227-4 (security review 12-26, finding 6): the key that signs every release lies in
    /// `~/.config/yggdrasil-release`, which `~/.config/yggdrasil` on the list does not cover (a
    /// folder matches whole). Every file tool refuses it, by its path and through a link.
    #[tokio::test]
    async fn no_file_tool_opens_the_release_key_folder() {
        let root = std::env::temp_dir().join(format!("ygg-relkey-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (home, work) = (root.join("home"), root.join("work"));
        let keys = home.join(".config/yggdrasil-release");
        for d in [&keys, &work, &home.join(".config/other")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(keys.join("release_ed25519"), "FAKE-RELEASE-KEY\n").unwrap();
        std::fs::write(home.join(".config/other/notes.txt"), "FAKE-RELEASE-KEY is not here\n").unwrap();
        std::os::unix::fs::symlink(&keys, work.join("dist")).unwrap();
        let env = ToolEnv { home: Some(home.clone()), ..env_at(&work) };
        for f in ["~/.config/yggdrasil-release/release_ed25519", "dist/release_ed25519", "../home/.config/yggdrasil-release/release_ed25519"] {
            for (tool, res) in [
                ("read", read(&env, &json!({ "filePath": f })).await),
                ("write", write(&env, &json!({ "filePath": f, "content": "x" })).await),
                ("edit", edit(&env, &json!({ "filePath": f, "oldString": "FAKE", "newString": "x" })).await),
            ] {
                let err = res.expect_err(&format!("{tool} {f}"));
                assert!(err.starts_with("refused:"), "{tool} {f}: {err}");
            }
        }
        for d in ["~/.config/yggdrasil-release", "dist"] {
            assert!(glob(&env, &json!({ "pattern": "*", "path": d })).await.unwrap_err().starts_with("refused:"), "glob {d}");
            assert!(grep(&env, &json!({ "pattern": "FAKE", "path": d })).await.unwrap_err().starts_with("refused:"), "grep {d}");
        }
        let err = bash(&env, &json!({ "command": format!("base64 {}/release_ed25519", keys.display()) }), None).await.unwrap_err();
        assert!(err.starts_with("refused:"), "bash: {err}");
        // the signing script itself still reads its key (release.sh finds it by its own default)
        std::fs::write(work.join("sign.sh"), format!("test -s {}/release_ed25519 && echo SIGNED", keys.display())).unwrap();
        let (out, _) = bash(&env, &json!({ "command": "bash sign.sh" }), None).await.unwrap();
        assert_eq!(out.trim(), "SIGNED");
        // searched from above: the neighbour is found, the key is neither listed nor quoted
        let (out, _) = grep(&env, &json!({ "pattern": "FAKE-RELEASE-KEY", "path": "~/.config" })).await.unwrap();
        assert!(out.contains("notes.txt") && !out.contains("release_ed25519"), "{out}");
        let (out, _) = glob(&env, &json!({ "pattern": "**/*", "path": "~/.config" })).await.unwrap();
        assert!(out.contains("notes.txt") && !out.contains("release_ed25519"), "{out}");
        assert_eq!(std::fs::read_to_string(keys.join("release_ed25519")).unwrap(), "FAKE-RELEASE-KEY\n", "untouched");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The second listing walks only the folder the pattern names, no deeper than it can match.
    #[test]
    fn glob_reach_is_the_plain_folder_and_the_depth() {
        let r = |p: &str| glob_reach(p);
        let s = |b: &str| Some(b.to_string());
        assert_eq!(r(".cache/vanta-3d-lead/at2105/*"), (s(".cache/vanta-3d-lead/at2105"), Some(1)));
        assert_eq!(r("*/.git/HEAD"), (None, Some(3)));
        assert_eq!(r("artifacts/*.html"), (s("artifacts"), Some(1)));
        assert_eq!(r("./artifacts/sub/x.md"), (s("artifacts/sub"), Some(1)));
        assert_eq!(r("a/**/b.txt"), (s("a"), None));
        assert_eq!(r("a/{b,c}/d.txt"), (s("a"), Some(2)));
        assert_eq!(r("../x/*"), (None, Some(3)));
        for any in ["**/*.mp4", "*.mp4", "notes.md", "**"] {
            assert_eq!(r(any), (None, None), "{any}");
        }
    }

    /// YGG_ARTIFACTS_DIR names the folders (`:`-separated); missing ones and repeats drop out.
    #[test]
    fn artifact_roots_are_the_env_folders_and_the_projects_own() {
        let root = std::env::temp_dir().join(format!("ygg-artifact-roots-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("pub")).unwrap();
        std::fs::create_dir_all(root.join("proj/artifacts")).unwrap();
        let env = format!("{}: /nowhere/at/all :{}", root.join("pub").display(), root.join("proj/artifacts").display());
        let got = artifact_roots(&root.join("proj"), Some(&env));
        assert_eq!(got, vec![root.join("pub").canonicalize().unwrap(), root.join("proj/artifacts").canonicalize().unwrap()]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
