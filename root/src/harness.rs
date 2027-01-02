//! Harness sessions (root-coord, 11-12): a session whose engine is another agent harness —
//! Claude Code, opencode, OpenAI's Codex CLI, Google's Antigravity CLI (`agy`) or GitHub's Copilot CLI
//! (`copilot`) — instead of the brain's own loop. Each turn runs
//! the harness non-interactively in the session's directory, RESUMING the harness's own session
//! (its id is kept on `info.harness.id`), so the conversation continues there with its full
//! context and tools. Text streams into the session like any reply; the harness's tool calls are
//! stored as completed tool parts; the turn then reports up the tree like any other.
//!
//! One adapter per harness = argv + a line parser over its JSON event stream. Nothing else.
//!
//! An ATTACHED session continues a conversation the owner started in a terminal (Claude Code,
//! opencode or Antigravity). Since 11-15 it is the SAME conversation both ways (no fork): a turn
//! here lands in the terminal's transcript, `claude --resume` / `agy --conversation` / `opencode
//! --session` there shows it. One writer at a time: the brain never runs a turn on a conversation
//! that is open in a terminal right now (main.rs `live_in_terminal`). The harness's own permission
//! guard stays on (`--permission-mode auto` for Claude Code, agy's own review for Antigravity;
//! never a skip-permissions flag).
//!
//! A FORK ("continue in a new session", 11-15) is for a conversation that is open in a terminal
//! right now: its first turn copies it (`--resume <id> --fork-session`, opencode `--session <id>
//! --fork`; agy has no fork — a new conversation that opens with the earlier one, main.rs), the
//! terminal's conversation is never written, later turns resume the copy.

use std::{future::Future, path::Path, process::Stdio, time::Duration};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Claude,
    Opencode,
    Codex,
    /// Google's Antigravity CLI (`agy`, 11-14) — it replaced Gemini CLI, which no longer serves
    /// personal accounts; an agent saved on "gemini" loads as this one
    Antigravity,
    /// GitHub's Copilot CLI (`copilot`, 12-30)
    Copilot,
}

/// How a turn continues a session that came from the owner's terminal.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Attach {
    /// the conversation came from a terminal: its permission guard stays on
    pub guarded: bool,
    /// the first turn of a copy: branch off into a new conversation, never write the original
    pub fork: bool,
    /// codex only: the reasoning effort for this turn (`-c model_reasoning_effort=…`); `None` =
    /// the engine's own default. Always one of [`CODEX_EFFORTS`] (see [`codex_effort`]).
    pub effort: Option<&'static str>,
}

/// The reasoning ladder codex models take (`model_reasoning_effort`); a session's variant on the
/// codex engine is one of these. A model may offer fewer rungs — codex itself answers for those.
pub const CODEX_EFFORTS: [&str; 7] = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];

/// A variant word as a codex effort (trimmed, any case); anything else (`off`, `"x"`) is None.
pub fn codex_effort(v: &str) -> Option<&'static str> {
    let v = v.trim().to_ascii_lowercase();
    CODEX_EFFORTS.iter().copied().find(|e| *e == v)
}

/// The think levels Claude Code's `--effort` takes; the phone picks one as `<model>-think-<level>`.
pub const CLAUDE_EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

/// `opus-think-high` -> (`opus`, Some("high")); any other id -> (id, None).
pub fn split_effort(m: &str) -> (&str, Option<&str>) {
    match m.rsplit_once("-think-") {
        Some((b, l)) if CLAUDE_EFFORTS.contains(&l) => (b, Some(l)),
        _ => (m, None),
    }
}

impl Kind {
    pub fn parse(s: &str) -> Option<Kind> {
        match s {
            "claude" | "claude-code" => Some(Kind::Claude),
            "opencode" => Some(Kind::Opencode),
            "codex" => Some(Kind::Codex),
            "antigravity" | "agy" => Some(Kind::Antigravity),
            "copilot" => Some(Kind::Copilot),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Kind::Claude => "claude",
            Kind::Opencode => "opencode",
            Kind::Codex => "codex",
            Kind::Antigravity => "antigravity",
            Kind::Copilot => "copilot",
        }
    }

    /// argv (program first) + whether the prompt goes on stdin.
    pub(crate) fn argv(self, model: Option<&str>, resume: Option<&str>, cwd: &Path, prompt: &str, system: Option<&str>, attach: Attach) -> (Vec<String>, bool) {
        let mut a: Vec<String> = Vec::new();
        let mut push = |xs: &[&str]| a.extend(xs.iter().map(|x| x.to_string()));
        match self {
            Kind::Claude => {
                push(&["claude", "-p", "--output-format", "stream-json", "--verbose"]);
                // a conversation continued from the terminal keeps the owner's safety guard on
                if attach.guarded {
                    push(&["--permission-mode", "auto"]);
                } else {
                    push(&["--dangerously-skip-permissions"]);
                }
                // A19: no kill by name — a PreToolUse hook on every Bash call (hooks run under
                // --dangerously-skip-permissions too). The hook is this release's own binary.
                if let Ok(exe) = std::env::current_exe() {
                    push(&["--settings", &crate::killguard::claude_settings(&exe)]);
                }
                if let Some(m) = model {
                    // `opus-think-high` = `--model opus --effort high`
                    let (base, effort) = split_effort(m);
                    push(&["--model", base]);
                    if let Some(e) = effort {
                        push(&["--effort", e]);
                    }
                }
                if let Some(r) = resume {
                    push(&["--resume", r]);
                    if attach.fork {
                        push(&["--fork-session"]);
                    }
                }
                // the agent's own instructions ride on top of Claude Code's (the editor's prompt)
                if let Some(sys) = system.filter(|s| !s.trim().is_empty()) {
                    push(&["--append-system-prompt", sys]);
                }
                (a, true)
            }
            Kind::Opencode => {
                push(&["opencode", "run", "--format", "json", "--dir", &cwd.to_string_lossy()]);
                if let Some(m) = model {
                    push(&["--model", m]);
                }
                if let Some(r) = resume {
                    push(&["--session", r]);
                    if attach.fork {
                        push(&["--fork"]);
                    }
                }
                push(&["--", prompt]);
                (a, false)
            }
            Kind::Codex => {
                push(&["codex", "exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-C", &cwd.to_string_lossy()]);
                if let Some(m) = model {
                    push(&["-m", m]);
                }
                // the key's value is TOML: a quoted string
                if let Some(e) = attach.effort.filter(|e| CODEX_EFFORTS.contains(e)) {
                    push(&["-c", &format!("model_reasoning_effort=\"{e}\"")]);
                }
                if let Some(r) = resume {
                    push(&["resume", r]);
                }
                push(&[prompt]);
                (a, false)
            }
            Kind::Antigravity => (antigravity::argv(model, resume, antigravity::api_key(), attach.guarded), true),
            Kind::Copilot => (copilot::argv(model, resume, attach.guarded), true),
        }
    }

    /// What goes on the harness's stdin (only for those that read the prompt there).
    fn stdin(self, prompt: &str, system: Option<&str>, resume: Option<&str>) -> String {
        match self {
            // one NDJSON user message (`--input-format stream-json`): a prompt of any length or
            // shape stays one line. agy has no system-prompt flag, so the agent's instructions
            // ride on the conversation's first message (a resumed conversation already has them)
            Kind::Antigravity => {
                format!("{}\n", json!({ "event": "user", "message": { "content": first_message(prompt, system, resume) } }))
            }
            // plain text; no system-prompt flag either
            Kind::Copilot => first_message(prompt, system, resume),
            _ => prompt.to_string(),
        }
    }
}

/// The turn's message with the agent's instructions on top when it opens the conversation.
fn first_message(prompt: &str, system: Option<&str>, resume: Option<&str>) -> String {
    match system.filter(|s| !s.trim().is_empty()) {
        Some(sys) if resume.is_none() => format!("<instructions>\n{sys}\n</instructions>\n\n{prompt}"),
        _ => prompt.to_string(),
    }
}

/// GitHub's Copilot CLI (`copilot`, verified against 1.0.129 — fixtures/copilot/).
pub mod copilot {
    use serde_json::{Value, json};
    use std::{collections::HashMap, process::Stdio, time::Duration};
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    /// A turn, headless: the prompt on stdin (Copilot reads it there when no `-p` is given), JSONL
    /// out, every tool approved (like the other harnesses) unless the conversation came from a
    /// terminal (`guarded`). Copilot's deny rules win over `--allow-all`: no kill by name (A19) and
    /// not the release key's folder (R1227-4), as on a Claude Code turn. `--sync-session=off`: the
    /// conversation is not copied to the GitHub account. A resumed conversation keeps the model it
    /// had, so "its own pick" is said each time (`auto`).
    pub fn argv(model: Option<&str>, resume: Option<&str>, guarded: bool) -> Vec<String> {
        let mut a: Vec<String> = ["copilot", "--output-format", "json", "--no-ask-user", "--no-auto-update", "--sync-session=off"].map(String::from).to_vec();
        if !guarded {
            a.push("--allow-all".into());
        }
        for name in ["pkill", "killall", "killall5", "skill"] {
            a.push(format!("--deny-tool=shell({name}:*)"));
        }
        for what in ["read", "write"] {
            a.push(format!("--deny-tool={what}(~/{}/**)", crate::secrets::RELEASE_KEY_DIR));
        }
        a.push(format!("--model={}", model.unwrap_or("auto")));
        if let Some(r) = resume {
            a.push(format!("--resume={r}"));
        }
        a
    }

    /// What Copilot's own server says about this sign-in.
    #[derive(Debug, Default, PartialEq)]
    pub struct Probe {
        pub signed_in: Option<bool>,
        pub models: Option<(Vec<String>, HashMap<String, String>)>,
    }

    /// The picker's list from `models.list`: "default" (Copilot's Auto) first, then exactly the models
    /// this sign-in's plan serves, in Copilot's order. A plan without a choice of model (Copilot Free,
    /// 12-30) lists none: Auto alone, and its label says why.
    pub fn models(answer: &Value) -> Option<(Vec<String>, HashMap<String, String>)> {
        let listed: Vec<(String, String)> = answer["models"]
            .as_array()?
            .iter()
            .filter(|m| m["policy"]["state"] != "disabled")
            .filter_map(|m| {
                let id = m["id"].as_str().map(str::trim).filter(|i| !i.is_empty() && *i != "auto" && *i != "default" && !i.contains(' '))?;
                Some((id.to_string(), m["name"].as_str().unwrap_or(id).trim().to_string()))
            })
            .collect();
        let auto = if listed.is_empty() { "Auto: Copilot picks the model (this Copilot plan offers no other choice)" } else { "Auto: Copilot picks the model" };
        let mut labels: HashMap<String, String> = listed.iter().cloned().collect();
        labels.insert("default".into(), auto.into());
        Some((std::iter::once("default".to_string()).chain(listed.into_iter().map(|(id, _)| id)).collect(), labels))
    }

    /// Asks `copilot --headless --stdio` (the server GitHub's own Copilot SDK starts: JSON-RPC with
    /// `Content-Length` frames) who is signed in and which models it may use. No model runs and no
    /// quota is spent. `None`: it did not answer, which proves nothing.
    pub async fn probe() -> Option<Probe> {
        tokio::time::timeout(Duration::from_secs(45), ask()).await.ok().flatten()
    }

    async fn ask() -> Option<Probe> {
        let mut cmd = tokio::process::Command::new("copilot");
        cmd.args(["--headless", "--stdio", "--no-auto-update", "--log-level", "none"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        super::strip_brain_env(&mut cmd);
        let mut child = cmd.spawn().ok()?;
        let (mut sin, mut out) = (child.stdin.take()?, BufReader::new(child.stdout.take()?));
        for (id, method) in [(1, "auth.getStatus"), (2, "models.list")] {
            let body = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": {} }).to_string();
            sin.write_all(format!("Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).await.ok()?;
        }
        sin.flush().await.ok()?;
        let (mut p, mut left) = (Probe::default(), 2);
        while left > 0 {
            let v = frame(&mut out).await?;
            match v["id"].as_i64() {
                Some(1) => {
                    p.signed_in = v["result"]["isAuthenticated"].as_bool();
                    left -= 1;
                }
                Some(2) => {
                    p.models = models(&v["result"]);
                    left -= 1;
                }
                _ => {}
            }
        }
        let _ = child.start_kill();
        let _ = child.wait().await;
        Some(p)
    }

    /// One `Content-Length` frame (`None`: the stream ended, or it is not one).
    async fn frame<R: tokio::io::AsyncBufRead + Unpin>(r: &mut R) -> Option<Value> {
        let mut len = 0usize;
        loop {
            let mut line = String::new();
            if r.read_line(&mut line).await.ok()? == 0 {
                return None;
            }
            let line = line.trim();
            if line.is_empty() {
                break;
            }
            if let Some((_, n)) = line.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("content-length")) {
                len = n.trim().parse().ok()?;
            }
        }
        if len == 0 || len > 16 << 20 {
            return None;
        }
        let mut body = vec![0; len];
        r.read_exact(&mut body).await.ok()?;
        serde_json::from_slice(&body).ok()
    }
}

/// Google's Antigravity CLI (`agy`, verified against 1.5.9 — fixtures/antigravity/).
pub mod antigravity {
    use std::collections::HashMap;

    /// The brain runs agy on the Gemini API when GEMINI_API_KEY is in its environment: agy reads
    /// the key only with `modelProvider: "gemini"` (its changelog; seen against a fake API 11-14),
    /// so that setting rides on each turn (`--settings`, never saved). Else: the Google sign-in.
    pub fn api_key() -> bool {
        std::env::var_os("GEMINI_API_KEY").is_some_and(|k| !k.is_empty())
    }

    /// A turn, headless: the prompt as stream-json on stdin, stream-json out, every tool approved
    /// (like the other harnesses) — unless the conversation came from a terminal (`guarded`): then
    /// agy's own review decides, as it does there — the session's folder as the process cwd (agy's
    /// workspace).
    pub fn argv(model: Option<&str>, resume: Option<&str>, api_key: bool, guarded: bool) -> Vec<String> {
        let mut a: Vec<String> = ["agy", "--input-format", "stream-json", "--output-format", "stream-json"].map(String::from).to_vec();
        if !guarded {
            a.push("--dangerously-skip-permissions".into());
        }
        if let Some(m) = model {
            a.extend(["--model".into(), m.into()]);
        }
        if let Some(r) = resume {
            a.extend(["--conversation".into(), r.into()]);
        }
        if api_key {
            a.extend(["--settings".into(), r#"{"modelProvider":"gemini"}"#.into()]);
        }
        a
    }

    /// Google's current text models (aistudio.google.com/docs/models, read 11-14), strongest →
    /// fastest, with Google's own one-liners: the picker's floor, shown even when `agy models` is
    /// short or unreadable. Only base slugs agy 1.5.9 accepts as `--model` (it picks the effort):
    /// gemini-3.5-flash-lite and the gemini-flash-latest alias are refused by agy, so not here.
    pub const FLOOR: &[(&str, &str)] = &[
        ("gemini-4-carbon", "Gemini 4 Carbon — strongest reasoning, complex software engineering"),
        ("gemini-4-argon", "Gemini 4 Argon — efficient frontier reasoning, faster than Carbon"),
        ("gemini-4-hydrogen", "Gemini 4 Hydrogen — speed for everyday coding and agentic work"),
        ("gemini-3.8-flash", "Gemini 3.8 Flash — software engineering, autonomous agents"),
        ("gemini-3.6-flash", "Gemini 3.6 Flash — speed for general agentic and everyday tasks"),
    ];

    /// A model this sign-in does not serve (agy refused it): Gemini 4 comes with a key.
    pub const NEEDS_KEY: &str = "needs GEMINI_API_KEY";

    /// The picker's list: "default" (agy's own pick) first, then exactly what `agy models` printed
    /// (`slug<TAB>label` lines, agy's order and labels) — it is what this sign-in serves today, and
    /// it changes as Google ships models. The floor (Google's models strongest → fastest) is the
    /// list only when agy can't say: signed out, unreadable, or on the API key (where `agy models`
    /// does not describe what runs).
    pub fn models(agy: Option<&str>, api_key: bool) -> (Vec<String>, HashMap<String, String>) {
        let listed: Vec<(String, String)> = if api_key {
            Vec::new()
        } else {
            agy.unwrap_or_default()
                .lines()
                .filter_map(|l| {
                    let (slug, label) = l.split_once('\t')?;
                    let slug = slug.trim();
                    (!slug.is_empty() && !slug.contains(' ')).then(|| (slug.to_string(), label.trim().to_string()))
                })
                .collect()
        };
        if !listed.is_empty() {
            let mut labels: HashMap<String, String> = listed.iter().cloned().collect();
            labels.insert("default".into(), "Antigravity's own pick (its /model setting)".into());
            let list = std::iter::once("default".to_string()).chain(listed.into_iter().map(|(s, _)| s)).collect();
            return (list, labels);
        }
        let all: Vec<(String, String)> = FLOOR.iter().map(|(id, label)| (id.to_string(), label.to_string())).collect();
        let mut labels: HashMap<String, String> = all.iter().cloned().collect();
        labels.insert("default".into(), "Antigravity's own pick (its /model setting)".into());
        let list = std::iter::once("default".to_string()).chain(all.into_iter().map(|(s, _)| s)).collect();
        (list, labels)
    }

    /// An agent or session saved on Gemini CLI keeps its model only when agy runs it too.
    pub fn carry_model(m: &str) -> bool {
        FLOOR.iter().any(|(id, _)| *id == m)
    }
}

/// A session saved while Gemini CLI was a harness (≤ 11-13) moves to Antigravity at load: its
/// Gemini CLI session id is dropped (agy cannot resume it — a new conversation starts), and its
/// model is kept only when agy runs it. `true` = changed.
pub fn migrate_session(info: &mut Value) -> bool {
    let mut changed = false;
    if info["harness"]["kind"] == "gemini" {
        info["harness"] = json!({ "kind": Kind::Antigravity.name() });
        changed = true;
    }
    if info["model"]["providerID"] == "gemini" {
        let id = info["model"]["id"].as_str().filter(|m| antigravity::carry_model(m)).unwrap_or("default").to_string();
        info["model"] = json!({ "id": id, "providerID": Kind::Antigravity.name() });
        changed = true;
    }
    changed
}

/// What one event line meant. `at`: the stream's own time (ms since the epoch) when it says one.
#[derive(Clone, Debug, PartialEq)]
pub enum Ev {
    Session(String),
    /// the exact model id at work, as Claude Code names it (its `init` line and each reply of the
    /// session itself — never a sub-agent's): `--model opus` is asked, `claude-opus-5-6` answers
    Model(String),
    /// a whole block of text (Claude Code, opencode, Codex)
    Text(String),
    /// a streamed chunk of text, joined as is (Antigravity's `text_delta` chunks)
    Delta(String),
    /// `id` is set when the result arrives later as an `Ev::ToolResult` (Claude Code); empty when
    /// the call comes whole (opencode, Codex, agy).
    Tool { id: String, name: String, input: Value, output: String, at: Option<u64> },
    /// Claude Code's `tool_result` for the call `id`: what it printed, and whether it failed
    ToolResult { id: String, output: String, error: bool, at: Option<u64> },
    Final(String),
    Error(String),
}

/// `2026-12-19T07:03:35.152Z` → ms since the epoch (the form Claude Code stamps its stream lines with).
pub fn iso_ms(v: &Value) -> Option<u64> {
    let t = v.as_str()?;
    let (date, time) = t.split_once('T')?;
    let time = time.strip_suffix('Z')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let (hms, frac) = time.split_once('.').unwrap_or((time, "0"));
    let mut h = hms.split(':').map(|x| x.parse::<i64>().ok());
    let (hh, mm, ss) = (h.next()??, h.next()??, h.next()??);
    let ms: i64 = format!("{frac:0<3}")[..3].parse().ok()?;
    // days from civil (Howard Hinnant)
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    u64::try_from(((days * 24 + hh) * 60 + mm) * 60_000 + ss * 1000 + ms).ok()
}

/// A Claude Code `tool_result`'s content (a string, or blocks of text/images) as text, cut like
/// every other stored tool output.
fn tool_result_text(c: &Value) -> String {
    let t = match c {
        Value::String(t) => t.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .map(|b| match b["type"].as_str() {
                Some("text") => b["text"].as_str().unwrap_or_default().to_string(),
                Some(other) => format!("[{other}]"),
                None => String::new(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    };
    t.chars().take(4000).collect()
}

/// What went wrong, in Claude Code's own words. R0102-32: a run that fails before its first step has no
/// `result`, its reason is in `errors`; with neither, the kind of stop it names.
fn claude_error(v: &Value) -> String {
    let said = v["result"].as_str().unwrap_or_default().trim();
    if !said.is_empty() {
        return said.into();
    }
    let listed: Vec<&str> = v["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::trim).filter(|e| !e.is_empty()).collect();
    if listed.is_empty() { format!("it stopped without a reason ({})", v["subtype"].as_str().unwrap_or("no kind given")) } else { listed.join("; ") }
}

/// R0102-32: the error (as `run` gives it) says the conversation to resume no longer exists. Claude Code
/// deletes its transcripts after 30 days (`cleanupPeriodDays`).
pub fn conversation_gone(kind: Kind, error: &str) -> bool {
    kind == Kind::Claude && error.starts_with("claude: No conversation found with session ID")
}

/// One JSON line of a harness's event stream → zero or more events.
pub fn parse(kind: Kind, v: &Value) -> Vec<Ev> {
    let s = |x: &Value| x.as_str().unwrap_or_default().to_string();
    let mut out = Vec::new();
    match kind {
        Kind::Claude => {
            if let Some(id) = v["session_id"].as_str() {
                out.push(Ev::Session(id.into()));
            }
            let model = match v["type"].as_str() {
                Some("system") if v["subtype"] == "init" => v["model"].as_str(),
                Some("assistant") if v["parent_tool_use_id"].is_null() => v["message"]["model"].as_str(),
                _ => None,
            };
            // (`<synthetic>`: a line the CLI wrote itself, no model behind it)
            if let Some(m) = model.filter(|m| m.starts_with("claude-")) {
                out.push(Ev::Model(m.into()));
            }
            match v["type"].as_str() {
                Some("assistant") => {
                    for b in v["message"]["content"].as_array().into_iter().flatten() {
                        match b["type"].as_str() {
                            Some("text") if !s(&b["text"]).is_empty() => out.push(Ev::Text(s(&b["text"]))),
                            Some("tool_use") => out.push(Ev::Tool { id: s(&b["id"]), name: s(&b["name"]), input: b["input"].clone(), output: String::new(), at: iso_ms(&v["timestamp"]) }),
                            _ => {}
                        }
                    }
                }
                // a tool's result comes back as a user message (is_error: it failed — exit 144 …)
                Some("user") => {
                    for b in v["message"]["content"].as_array().into_iter().flatten() {
                        if b["type"] == "tool_result" {
                            out.push(Ev::ToolResult { id: s(&b["tool_use_id"]), output: tool_result_text(&b["content"]), error: b["is_error"] == true, at: iso_ms(&v["timestamp"]) });
                        }
                    }
                }
                Some("result") => {
                    if v["is_error"] == true {
                        out.push(Ev::Error(claude_error(v)));
                    } else {
                        out.push(Ev::Final(s(&v["result"])));
                    }
                }
                _ => {}
            }
        }
        Kind::Opencode => {
            if let Some(id) = v["sessionID"].as_str() {
                out.push(Ev::Session(id.into()));
            }
            let p = &v["part"];
            match v["type"].as_str() {
                Some("text") if !s(&p["text"]).is_empty() => out.push(Ev::Text(s(&p["text"]))),
                Some("tool_use") | Some("tool") => out.push(Ev::Tool {
                    id: String::new(),
                    at: None,
                    name: s(&p["tool"]),
                    input: p["state"]["input"].clone(),
                    output: s(&p["state"]["output"]).chars().take(4000).collect(),
                }),
                Some("error") => out.push(Ev::Error(v["error"]["data"]["message"].as_str().or(v["error"]["message"].as_str()).unwrap_or("opencode error").into())),
                _ => {}
            }
        }
        Kind::Codex => match v["type"].as_str() {
            Some("thread.started") => out.push(Ev::Session(s(&v["thread_id"]))),
            Some("item.completed") => {
                let it = &v["item"];
                match it["type"].as_str() {
                    Some("agent_message") => out.push(Ev::Text(s(&it["text"]))),
                    Some("command_execution") => out.push(Ev::Tool {
                        id: String::new(),
                        at: None,
                        name: "bash".into(),
                        input: json!({ "command": it["command"] }),
                        output: s(&it["aggregated_output"]).chars().take(4000).collect(),
                    }),
                    Some(t) if t.ends_with("_change") || t == "file_change" => out.push(Ev::Tool { id: String::new(), at: None, name: "edit".into(), input: it["changes"].clone(), output: String::new() }),
                    _ => {}
                }
            }
            Some("turn.failed") | Some("error") => out.push(Ev::Error(v["error"]["message"].as_str().or(v["message"].as_str()).unwrap_or("codex error").into())),
            _ => {}
        },
        // agy's stream-json (1.5.9, fixtures/antigravity/): {event, <event>: {...}} lines —
        // init (conversation_id) · step_update (user_input | agent_response text_delta chunks | tool
        // ACTIVE then DONE/ERROR with tool_info | system_message | error_message…) · result (status,
        // response = every text step joined, error)
        Kind::Antigravity => match v["event"].as_str() {
            Some("init") => out.push(Ev::Session(s(&v["conversation_id"]))),
            Some("step_update") => {
                let st = &v["step_update"];
                match st["step_type"].as_str() {
                    Some("agent_response") if !s(&st["text_delta"]).is_empty() => out.push(Ev::Delta(s(&st["text_delta"]))),
                    // a tool lands once, finished: its parameters, then its output or its error
                    Some("tool") if st["state"] != "ACTIVE" => {
                        let ti = &st["tool_info"];
                        let error = ti["error"]["message"].as_str().or(ti["error"].as_str()).filter(|e| !e.is_empty());
                        let output = error.map_or_else(|| s(&ti["output"]), |e| format!("error: {e}"));
                        out.push(Ev::Tool {
                            id: String::new(),
                            at: None,
                            name: ti["name"].as_str().or(st["tool_name"].as_str()).unwrap_or("tool").into(),
                            input: ti["parameters"].clone(),
                            output: output.chars().take(4000).collect(),
                        });
                    }
                    _ => {}
                }
            }
            Some("result") => {
                let r = &v["result"];
                if let Some(id) = r["conversation_id"].as_str().filter(|id| !id.is_empty()) {
                    out.push(Ev::Session(id.into()));
                }
                match r["status"].as_str() {
                    Some("SUCCESS") => out.push(Ev::Final(s(&r["response"]))),
                    status => out.push(Ev::Error(
                        r["error"].as_str().filter(|e| !e.trim().is_empty()).map(String::from).unwrap_or_else(|| format!("the turn ended {}", status.unwrap_or("without a status"))),
                    )),
                }
            }
            _ => {}
        },
        // Copilot's JSONL (1.0.129, fixtures/copilot/): {type, data, timestamp, agentId?} lines, with
        // the message as `assistant.message_delta` chunks and then whole (`assistant.message`); one
        // without tool requests ends the turn's work: the answer. `result` closes the run.
        // `agentId` = a sub-agent's line, never the session's own words.
        Kind::Copilot if v["agentId"].is_string() => {}
        Kind::Copilot => {
            let d = &v["data"];
            match v["type"].as_str() {
                Some("session.start") => out.push(Ev::Session(s(&d["sessionId"]))),
                Some("assistant.message_delta") if !s(&d["deltaContent"]).is_empty() => out.push(Ev::Delta(s(&d["deltaContent"]))),
                Some("assistant.message") => {
                    let asks = d["toolRequests"].as_array().is_some_and(|t| !t.is_empty());
                    let last = d["chunkCount"].as_u64().is_none_or(|n| d["chunkIndex"].as_u64().unwrap_or(0) + 1 >= n);
                    if !asks && last && !s(&d["content"]).trim().is_empty() {
                        out.push(Ev::Final(s(&d["content"])));
                    }
                }
                Some("tool.execution_start") => {
                    out.push(Ev::Tool { id: s(&d["toolCallId"]), name: s(&d["toolName"]), input: d["arguments"].clone(), output: String::new(), at: iso_ms(&v["timestamp"]) })
                }
                Some("tool.execution_complete") => {
                    let said = d["result"]["content"].as_str().or(d["error"]["message"].as_str()).unwrap_or_default();
                    // a command that ran and failed is `success: true` with its exit code beside it
                    let failed = d["success"] == false || d["shellExecution"]["exitCode"].as_i64().is_some_and(|c| c != 0);
                    out.push(Ev::ToolResult { id: s(&d["toolCallId"]), output: said.chars().take(4000).collect(), error: failed, at: iso_ms(&v["timestamp"]) });
                }
                Some("session.error") => {
                    let msg = d["message"].as_str().filter(|m| !m.trim().is_empty()).unwrap_or("copilot error");
                    // the kind is said beside the words: a used-up plan is one whatever they are
                    let quota = d["errorType"] == "quota" && !is_quota_error(msg);
                    out.push(Ev::Error(if quota { format!("quota: {msg}") } else { msg.into() }));
                }
                Some("result") if v["exitCode"] == 0 => out.push(Ev::Session(s(&v["sessionId"]))),
                _ => {}
            }
        }
    }
    out
}

/// What the owner reads when Copilot is not signed in (the session's error).
pub const COPILOT_SIGNED_OUT: &str = "Copilot is not signed in — run `copilot login` once in a terminal (a GitHub CLI sign-in, `gh auth login`, works too).";

/// What the owner reads when Antigravity is not signed in (the session's error).
pub const ANTIGRAVITY_SIGNED_OUT: &str = "Antigravity is not signed in — run `agy` once in a terminal and sign in with Google, or set GEMINI_API_KEY in the brain's environment.";

/// Hard quota / usage-limit exhaustion reported by a harness (Claude 5-hour/weekly limit,
/// Antigravity RESOURCE_EXHAUSTED / quota exceeded, Codex insufficient_quota, z.ai 1310/1113…).
/// Transient rate limits, auth failures, invalid models and generic crashes return `false`.
pub fn is_quota_error(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    // Claude Code: "You've hit your 5-hour limit · resets ...", "You've hit your weekly limit",
    // "You've hit your limit", "You've hit your usage limit"
    if let Some(i) = low.find("hit your ") {
        let tail: String = low[i + "hit your ".len()..].chars().take(48).collect();
        if tail.contains("limit") {
            return true;
        }
    }
    const MARKERS: &[&str] = &[
        "usage limit",
        "5-hour limit",
        "5 hour limit",
        "weekly limit",
        "daily limit",
        "monthly limit",
        "spending limit",
        "spend limit",
        "out of extra usage",
        "quota",
        "resource_exhausted",
        "resource exhausted",
        "limit exhausted",
        "exhausted your capacity",
        "capacity exhausted",
        "insufficient balance",
        "no balance or plan",
        "credit balance",
        "billing_hard_limit_reached",
        "billing limit",
        "package expired",
    ];
    MARKERS.iter().any(|m| low.contains(m))
}

#[cfg(test)]
pub static TEST_PATH_LOCK: std::sync::LazyLock<tokio::sync::Mutex<()>> = std::sync::LazyLock::new(|| tokio::sync::Mutex::new(()));

/// A harness failure, said plainly (Antigravity's, as agy 1.5.9 words them, and Copilot's): no
/// credentials, a key Google refuses, a model this sign-in does not serve.
fn explain(kind: Kind, msg: &str) -> Option<String> {
    if kind == Kind::Copilot {
        if msg.contains("No authentication information found") {
            return Some(COPILOT_SIGNED_OUT.into());
        }
        let model = msg.split_once("Model \"")?.1.split_once("\" is not available")?.0;
        return Some(format!("Copilot does not offer {model} on this sign-in — pick one its list shows, or its own pick (default)"));
    }
    if kind != Kind::Antigravity {
        return None;
    }
    if ["API_KEY_INVALID", "API key not valid"].iter().any(|n| msg.contains(n)) {
        return Some("Antigravity: Google refused the GEMINI_API_KEY in the brain's environment — set a valid key, or remove it and sign in by running `agy` once in a terminal.".into());
    }
    if ["authentication required", "authentication failed", "Please sign in", "not logged into Antigravity"].iter().any(|n| msg.contains(n)) {
        return Some(ANTIGRAVITY_SIGNED_OUT.into());
    }
    // `invalid model selection (…): model X is not recognized as a known model … Available models:\n  A\n  B`
    let (head, tail) = msg.split_once(" is not recognized as a known model")?;
    let model = head.rsplit("model ").next()?.trim();
    let offered: Vec<&str> = tail.split_once("Available models:").map(|(_, l)| l.lines().map(str::trim).filter(|l| !l.is_empty()).collect()).unwrap_or_default();
    let list = if offered.is_empty() { String::new() } else { format!(": {}", offered.join(", ")) };
    // a model of Google's list that the Google sign-in does not serve: a key unlocks it
    let key = if antigravity::carry_model(model) && !antigravity::api_key() { " (Google's newer models run with GEMINI_API_KEY in the brain's environment)" } else { "" };
    Some(format!("Antigravity does not offer {model} on this sign-in{key} — pick one it does{list}"))
}

/// Claude Code's own sessions on this box (11-13: "continue a Claude Code session from the phone").
/// Its transcripts live in `~/.claude/projects/<cwd, every non-alphanumeric char → '-'>/<id>.jsonl`.
/// Only metadata is read: the `cwd` field, the title lines (custom-title, ai-title, summary) and,
/// when there is no title, the first line the owner typed — never tool output, never more.
pub mod claude {
    use serde_json::{Value, json};
    use std::{
        io::{BufRead, BufReader, Read, Seek, SeekFrom},
        path::{Path, PathBuf},
        time::UNIX_EPOCH,
    };

    /// `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`.
    pub fn projects_dir() -> PathBuf {
        let base = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".claude"));
        base.join("projects")
    }

    /// The folder Claude Code files a cwd's sessions under.
    pub fn mangle(cwd: &str) -> String {
        cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
    }

    /// 8-4-4-4-12 hex: a Claude Code session id.
    pub fn is_uuid(s: &str) -> bool {
        let parts: Vec<&str> = s.split('-').collect();
        parts.len() == 5
            && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| p.len() == n && p.chars().all(|c| c.is_ascii_hexdigit()))
    }

    /// Where the transcript of session `id` started in `cwd` lives.
    pub fn transcript(cwd: &str, id: &str) -> PathBuf {
        projects_dir().join(mangle(cwd)).join(format!("{id}.jsonl"))
    }

    /// One line of what the owner typed: no tool results, no command echoes, no injected context.
    fn typed(v: &Value) -> Option<String> {
        if v["type"] != "user" || v["isMeta"] == true || v["isSidechain"] == true || v["isCompactSummary"] == true {
            return None;
        }
        let c = &v["message"]["content"];
        let text = match c {
            Value::String(t) => t.clone(),
            Value::Array(blocks) => {
                if blocks.iter().any(|b| b["type"] == "tool_result") {
                    return None;
                }
                blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join(" ")
            }
            _ => return None,
        };
        let t = text.split_whitespace().collect::<Vec<_>>().join(" ");
        (!t.is_empty() && !t.starts_with('<') && !t.starts_with("Caveat:")).then_some(t)
    }

    fn clip(t: &str, n: usize) -> String {
        if t.chars().count() <= n { t.to_string() } else { format!("{}…", t.chars().take(n - 1).collect::<String>()) }
    }

    #[derive(Default)]
    struct Seen {
        cwd: Option<String>,
        custom: Option<String>,
        ai: Option<String>,
        summary: Option<String>,
        first: Option<String>,
    }

    impl Seen {
        /// A line worth parsing: cheap substring checks first (lines can be megabytes of tool output).
        fn line(&mut self, l: &str) {
            let titled = l.contains("\"custom-title\"") || l.contains("\"ai-title\"") || l.contains("\"summary\"");
            let wanted = titled || (self.cwd.is_none() && l.contains("\"cwd\"")) || (self.first.is_none() && l.contains("\"user\""));
            if !wanted {
                return;
            }
            let Ok(v) = serde_json::from_str::<Value>(l) else { return };
            let s = |k: &str| v[k].as_str().map(str::trim).filter(|t| !t.is_empty()).map(String::from);
            match v["type"].as_str() {
                Some("custom-title") => self.custom = s("customTitle").or(self.custom.take()),
                Some("ai-title") => self.ai = s("aiTitle").or(self.ai.take()),
                Some("summary") => self.summary = s("summary").or(self.summary.take()),
                _ => {}
            }
            if self.cwd.is_none() {
                self.cwd = s("cwd");
            }
            if self.first.is_none() {
                self.first = typed(&v);
            }
        }
    }

    const HEAD: u64 = 512 * 1024;
    const TAIL: u64 = 256 * 1024;

    /// `{id, cwd, modified, title}` of one transcript, read from its head and its tail only.
    pub fn meta(path: &Path) -> Option<Value> {
        let id = path.file_stem()?.to_str()?.to_string();
        if !is_uuid(&id) {
            return None;
        }
        let md = std::fs::metadata(path).ok()?;
        let modified = md.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
        let mut f = std::fs::File::open(path).ok()?;
        let mut seen = Seen::default();
        for l in BufReader::new((&mut f).take(HEAD)).lines().map_while(Result::ok) {
            seen.line(&l);
        }
        // the newest title sits near the end (Claude Code re-titles as the conversation goes)
        if md.len() > HEAD {
            let from = md.len().saturating_sub(TAIL).max(HEAD);
            if f.seek(SeekFrom::Start(from)).is_ok() {
                for l in BufReader::new(f).lines().skip(1).map_while(Result::ok) {
                    seen.line(&l);
                }
            }
        }
        let cwd = seen.cwd?;
        let title = seen.custom.or(seen.ai).or(seen.summary).or(seen.first).unwrap_or_else(|| "(untitled)".into());
        Some(json!({ "id": id, "cwd": cwd, "modified": modified, "title": clip(&title, 80) }))
    }

    /// The newest `n` sessions (by transcript change time) that name their folder.
    pub fn recent(n: usize) -> Vec<Value> {
        let mut files: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        for dir in std::fs::read_dir(projects_dir()).into_iter().flatten().flatten() {
            for e in std::fs::read_dir(dir.path()).into_iter().flatten().flatten() {
                let p = e.path();
                if p.extension().is_some_and(|x| x == "jsonl") {
                    if let Ok(t) = e.metadata().and_then(|m| m.modified()) {
                        files.push((t, p));
                    }
                }
            }
        }
        files.sort_by(|a, b| b.0.cmp(&a.0));
        files.iter().filter_map(|(_, p)| meta(p)).take(n).collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn mangles_like_claude_code() {
            assert_eq!(mangle("/home/user_x/.cache/root-sim/preview/work"), "-home-user-x--cache-root-sim-preview-work");
            assert_eq!(mangle("/tmp/tmp.AbC12"), "-tmp-tmp-AbC12");
            assert!(is_uuid("3b6f7db4-a74a-4425-a4dd-9f8c5b7b7e95"));
            assert!(!is_uuid("3b6f7db4-a74a-4425-a4dd-9f8c5b7b7e9") && !is_uuid("../../etc/passwd") && !is_uuid("ses_123"));
        }

        #[test]
        fn title_is_metadata_only() {
            let dir = std::env::temp_dir().join(format!("ygg-cc-meta-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let id = "0f1e2d3c-4b5a-4968-8776-655443322110";
            let p = dir.join(format!("{id}.jsonl"));
            let lines = [
                json!({"type":"queue-operation","operation":"enqueue"}),
                json!({"type":"user","cwd":"/w/proj","message":{"role":"user","content":"<command-name>/clear</command-name>"}}),
                json!({"type":"user","cwd":"/w/proj","isMeta":true,"message":{"role":"user","content":"Caveat: injected"}}),
                json!({"type":"user","cwd":"/w/proj","message":{"role":"user","content":[{"type":"tool_result","content":"SECRET TOOL OUTPUT"}]}}),
                json!({"type":"user","cwd":"/w/proj","message":{"role":"user","content":"  remember the word walrus;\n reply ok  "}}),
                json!({"type":"assistant","cwd":"/w/proj","message":{"content":[{"type":"text","text":"ok"}]}}),
            ];
            std::fs::write(&p, lines.iter().map(|l| l.to_string() + "\n").collect::<String>()).unwrap();
            let m = meta(&p).unwrap();
            assert_eq!(m["id"], id);
            assert_eq!(m["cwd"], "/w/proj");
            assert_eq!(m["title"], "remember the word walrus; reply ok");
            // a title line wins over the first typed line; the newest ai-title wins over older ones
            let more = [json!({"type":"ai-title","aiTitle":"Old title"}), json!({"type":"ai-title","aiTitle":"Walrus memory test"})];
            std::fs::write(&p, lines.iter().chain(more.iter()).map(|l| l.to_string() + "\n").collect::<String>()).unwrap();
            assert_eq!(meta(&p).unwrap()["title"], "Walrus memory test");
            let long = json!({"type":"custom-title","customTitle":"x".repeat(200)});
            std::fs::write(&p, lines.iter().chain([long].iter()).map(|l| l.to_string() + "\n").collect::<String>()).unwrap();
            assert_eq!(meta(&p).unwrap()["title"].as_str().unwrap().chars().count(), 80);
            // no cwd anywhere: not attachable, not listed
            std::fs::write(&p, json!({"type":"queue-operation"}).to_string() + "\n").unwrap();
            assert!(meta(&p).is_none());
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

pub struct Outcome {
    pub text: String,
    pub session: Option<String>,
}

/// How long a harness that has answered may wait for its own background work (see `drive`).
pub const LINGER_MAX: Duration = Duration::from_secs(50 * 60);
/// How long a harness asked to stop (SIGTERM) gets before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(5);

/// RN (eval 12-06): a harness's shells run without the brain's own `YGG_*` settings, as the
/// native bash tool's do (tools.rs). With them a build session's `yggdrasil --version` found
/// YGG_DATA_DIR + YGG_LISTEN of the live brain and booted on its data, and every harness shell
/// held the upstream key, the peer token and the helper token.
fn strip_brain_env(cmd: &mut tokio::process::Command) {
    for (k, _) in std::env::vars_os() {
        if k.to_str().is_some_and(|k| k.starts_with("YGG_")) {
            cmd.env_remove(k);
        }
    }
}

/// Test only: a turn starts a stand-in engine (under the temp folder), never the program installed on
/// this computer: that one runs on the owner's account.
#[cfg(test)]
fn only_a_stand_in(bin: &str) -> Result<(), String> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    match std::env::split_paths(&path).map(|d| d.join(bin)).find(|p| p.exists()) {
        Some(p) if !p.starts_with(std::env::temp_dir()) => Err(format!("{bin} not runnable: a test never starts the real {}", p.display())),
        _ => Ok(()),
    }
}

/// Runs one turn. `on` sees every event as it arrives (stream text, store tools). The child is
/// stopped when the returned future is dropped (an abort drops it). `wrap_up` (see `drive`) says
/// when a harness that has answered but is still running should be stopped.
#[allow(clippy::too_many_arguments)]
pub async fn run<W: Future<Output = ()>>(
    kind: Kind,
    model: Option<&str>,
    resume: Option<&str>,
    cwd: &Path,
    prompt: &str,
    system: Option<&str>,
    attach: Attach,
    session: &str,
    wrap_up: impl FnMut() -> W,
    on: impl FnMut(&Ev),
) -> Result<Outcome, String> {
    let (argv, stdin_prompt) = kind.argv(model, resume, cwd, prompt, system, attach);
    #[cfg(test)]
    only_a_stand_in(&argv[0])?;
    let mut cmd = tokio::process::Command::new(&argv[0]);
    cmd.args(&argv[1..])
        .current_dir(cwd)
        .stdin(if stdin_prompt { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    strip_brain_env(&mut cmd);
    // the session's own id, for the deploy path's hold check (holds.rs; not a `YGG_` name)
    cmd.env(crate::holds::SESSION_ENV, session);
    // the session's folder decides where a turn runs, not the one Copilot noted when it began
    if kind == Kind::Copilot {
        cmd.env("COPILOT_DISABLE_RESUME_AUTO_CD", "1");
    }
    // opencode keeps its conversations under XDG_DATA_HOME: a brain whose own XDG folders are
    // elsewhere (the preview's sandbox) shares the owner's (YGG_OPENCODE_XDG_DATA / _CONFIG), so
    // the terminal's opencode and this one see the same conversations, both ways
    if kind == Kind::Opencode {
        for (from, to) in [("YGG_OPENCODE_XDG_DATA", "XDG_DATA_HOME"), ("YGG_OPENCODE_XDG_CONFIG", "XDG_CONFIG_HOME")] {
            if let Some(v) = std::env::var_os(from).filter(|v| !v.is_empty()) {
                cmd.env(to, v).env("OPENCODE_DISABLE_AUTOUPDATE", "1");
            }
        }
    }
    let stdin = stdin_prompt.then(|| kind.stdin(prompt, system, resume));
    drive(kind, cmd, stdin, resume, wrap_up, on).await
}

/// The harness processes this brain started: when a job is made to wait (load.rs), these stay and what they run moves.
static STARTED: std::sync::Mutex<std::collections::BTreeSet<u32>> = std::sync::Mutex::new(std::collections::BTreeSet::new());

fn note_started(pid: Option<u32>) {
    let mut set = STARTED.lock().unwrap_or_else(|e| e.into_inner());
    set.retain(|p| std::path::Path::new(&format!("/proc/{p}")).exists());
    set.extend(pid);
}

pub(crate) fn started() -> std::collections::HashSet<u32> {
    STARTED.lock().unwrap_or_else(|e| e.into_inner()).iter().copied().collect()
}

/// The harness process. Dropping it (an aborted turn) stops it the way `drive` does: SIGTERM, and
/// SIGKILL only after `STOP_GRACE`. A SIGKILL alone left claude's background shells running,
/// orphaned in the brain's cgroup (12-02: its "wait for the owner" loops outlived two aborts).
struct Proc(Option<tokio::process::Child>);

impl Proc {
    fn child(&mut self) -> &mut tokio::process::Child {
        self.0.as_mut().expect("the child is only taken on drop")
    }

    /// Asks the process to stop: claude then stops the background tasks it started. The whole group is
    /// asked: what claude started in its own group (a foreground Bash call) is not left behind.
    fn terminate(&mut self) {
        if let Some(pid) = self.child().id() {
            signal_group(pid, libc::SIGTERM, true);
        }
    }
}

/// Signals the harness's process group (it leads one: `process_group(0)`), then the pid itself in case
/// the group could not be made.
fn signal_group(pid: u32, sig: libc::c_int, leader_unreaped: bool) {
    // SAFETY: kill(2) on our own child's pid / its group. The pid itself only while the child is not reaped
    // (a reaped pid may be someone else's); the group alone after, when it may be empty (ESRCH)
    unsafe {
        libc::kill(-(pid as libc::pid_t), sig);
        if leader_unreaped {
            libc::kill(pid as libc::pid_t, sig);
        }
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        let Some(mut c) = self.0.take() else { return };
        if matches!(c.try_wait(), Ok(Some(_))) {
            return;
        }
        let pid = c.id();
        if let Some(pid) = pid {
            signal_group(pid, libc::SIGTERM, true);
        }
        match tokio::runtime::Handle::try_current() {
            Ok(rt) => {
                rt.spawn(async move {
                    if tokio::time::timeout(STOP_GRACE, c.wait()).await.is_err() {
                        let _ = c.kill().await;
                    }
                    // whatever of its group ignored the TERM goes now (the leader is gone either way)
                    if let Some(pid) = pid {
                        signal_group(pid, libc::SIGKILL, false);
                    }
                });
            }
            Err(_) => {
                let _ = c.start_kill();
                if let Some(pid) = pid {
                    signal_group(pid, libc::SIGKILL, false);
                }
            }
        }
    }
}

/// Adds an answer to those a turn already gave (a background task that ends wakes claude, which
/// answers again). It takes the place of the earlier ones that are no longer than itself: "the build
/// is running" goes when the report comes. A longer one stays, and the new one goes below it.
/// R1227-32 (12-27 07:41): a research session's 5176-character report was replaced seven seconds
/// later by "The last background check has finished…"; only the last answer was kept.
fn add_answer(answers: &mut Vec<String>, t: &str) {
    let t = t.trim();
    if t.is_empty() {
        return;
    }
    let len = |a: &str| a.chars().count();
    while answers.last().is_some_and(|a| len(a) <= len(t)) {
        answers.pop();
    }
    answers.push(t.into());
}

/// Spawns `cmd` and reads its event stream to the end.
///
/// `claude -p` answers with a `result` line, but while a task it started in the background
/// (`run_in_background`) is still going it does not exit: it waits to wake the model with the
/// task's outcome, then answers again (a build that finishes, a test run). The stream is silent
/// meanwhile. 12-02 a lead started a two-hour "wait for the owner's next move" loop and answered;
/// its turns stayed open and silent until something aborted them (the phone's wedge guard behind
/// a queued message at 19:59, the app's stall watchdog an hour after the brain's beat stopped at
/// 21:30), and both written replies were lost. So once the harness has answered and is quiet,
/// the wait lasts only until `wrap_up()` resolves (the caller: another message waits for this
/// session, or `LINGER_MAX`); then it is asked to stop and the turn ends with its answer.
async fn drive<W: Future<Output = ()>>(
    kind: Kind,
    mut cmd: tokio::process::Command,
    stdin: Option<String>,
    resume: Option<&str>,
    mut wrap_up: impl FnMut() -> W,
    mut on: impl FnMut(&Ev),
) -> Result<Outcome, String> {
    cmd.kill_on_drop(false); // `Proc` stops it
    // 12-18: the harness leads its own process group, so stopping it stops what it started too (a `claude -p`
    // killed alone left its Bash tool's `sleep 600` — a deploy's stand-in — running after a hold)
    cmd.process_group(0);
    let mut child = Proc(Some(cmd.spawn().map_err(|e| format!("{} not runnable: {e}", kind.name()))?));
    crate::oom::first_to_go(child.child().id());
    note_started(child.child().id());
    if let Some(input) = stdin {
        let mut sin = child.child().stdin.take().ok_or("no stdin")?;
        sin.write_all(input.as_bytes()).await.map_err(|e| e.to_string())?;
        drop(sin);
    }
    let stderr = child.child().stderr.take();
    let err_task = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(e) = stderr {
            let mut lines = BufReader::new(e).lines();
            while let Ok(Some(l)) = lines.next_line().await {
                if buf.len() < 4000 {
                    buf.push_str(&l);
                    buf.push('\n');
                }
            }
        }
        buf
    });
    let mut lines = BufReader::new(child.child().stdout.take().ok_or("no stdout")?).lines();
    let (mut text, mut answers, mut session, mut error) = (String::new(), Vec::<String>::new(), resume.map(String::from), None::<String>);
    let mut plain_stdout = String::new();
    let mut after_tool = false;
    // Some(_) while the harness has answered and done nothing since: the wait for `wrap_up`
    let mut answered: Option<std::pin::Pin<Box<W>>> = None;
    // whether it has said or done anything in this run
    let mut did = false;
    // when it was asked to stop
    let mut stopping: Option<tokio::time::Instant> = None;
    enum Next {
        Line(std::io::Result<Option<String>>),
        WrapUp,
        Late,
    }
    loop {
        let next = match (stopping, answered.as_mut()) {
            (Some(at), _) => match tokio::time::timeout_at(at + STOP_GRACE, lines.next_line()).await {
                Ok(l) => Next::Line(l),
                Err(_) => Next::Late,
            },
            (None, Some(w)) => tokio::select! {
                l = lines.next_line() => Next::Line(l),
                _ = w.as_mut() => Next::WrapUp,
            },
            (None, None) => Next::Line(lines.next_line().await),
        };
        let line = match next {
            Next::Line(Ok(Some(l))) => l,
            Next::Line(_) => break,
            Next::WrapUp => {
                answered = None;
                stopping = Some(tokio::time::Instant::now());
                child.terminate();
                continue;
            }
            Next::Late => {
                if let Some(pid) = child.child().id() {
                    signal_group(pid, libc::SIGKILL, true);
                }
                let _ = child.child().start_kill();
                break;
            }
        };
        let trimmed = line.trim();
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            if !trimmed.is_empty() && plain_stdout.len() < 4000 {
                plain_stdout.push_str(trimmed);
                plain_stdout.push('\n');
            }
            continue;
        };
        for mut ev in parse(kind, &v) {
            match &mut ev {
                Ev::Session(id) if !id.is_empty() => session = Some(id.clone()),
                Ev::Text(t) => {
                    if !text.is_empty() {
                        text.push_str("\n\n");
                    }
                    text.push_str(t);
                }
                // chunks join as they come; text after a tool call starts a new paragraph
                Ev::Delta(t) => {
                    if after_tool && !text.is_empty() {
                        let have = text.chars().rev().take_while(|c| *c == '\n').count();
                        t.insert_str(0, &"\n".repeat(2usize.saturating_sub(have)));
                    }
                    text.push_str(t);
                }
                Ev::Final(t) => add_answer(&mut answers, t),
                // the first error is the specific one (a generic "failed" result may follow it)
                Ev::Error(e) => {
                    error.get_or_insert_with(|| e.clone());
                }
                _ => {}
            }
            after_tool = match &ev {
                Ev::Tool { .. } => true,
                Ev::Delta(_) | Ev::Text(_) => false,
                _ => after_tool,
            };
            // an answer starts the wait; the model at work again (a background task woke it) ends it
            match &ev {
                // R1231-8: claude resumed after a stop first closes the background task that stop ended, with an
                // empty result, and only then takes up the message of this turn. That is no answer.
                Ev::Final(t) if !did && t.trim().is_empty() => {}
                Ev::Final(_) | Ev::Error(_) => answered = Some(Box::pin(wrap_up())),
                Ev::Text(_) | Ev::Delta(_) | Ev::Tool { .. } => {
                    did = true;
                    answered = None;
                }
                _ => {}
            }
            on(&ev);
        }
    }
    let status = child.child().wait().await.map_err(|e| e.to_string())?;
    // stopped by us after its answer: that is how this turn ends, not an exit error (R1231-8: also when it
    // ended without words; an error moved the session to another engine)
    let status_ok = status.success() || stopping.is_some();
    let stderr = err_task.await.unwrap_or_default();
    // the harness's final answer is the reply — unless it is the streamed text itself, whose
    // paragraph breaks the phone already shows (agy joins its text steps with a bare newline)
    let words = |t: &str| t.split_whitespace().collect::<Vec<_>>().join(" ");
    let answer = answers.join("\n\n");
    let text = if answers.is_empty() || words(&answer) == words(&text) { text } else { answer };
    let text = text.trim_end().to_string();
    // a usage limit is the last thing said; a report kept above it may well name one
    let last = answers.last().unwrap_or(&text);
    // Copilot goes on by itself after some errors (a rate limit: it takes another model): a run that
    // ended well with an answer is an answer
    let recovered = kind == Kind::Copilot && status.success() && !answers.is_empty();
    if let Some(e) = error.filter(|_| !recovered) {
        return Err(explain(kind, &e).unwrap_or_else(|| format!("{}: {e}", kind.name())));
    }
    if !status_ok && (text.trim().is_empty() || is_quota_error(last)) {
        let raw = if !stderr.trim().is_empty() {
            stderr.as_str()
        } else if !text.trim().is_empty() {
            text.as_str()
        } else {
            plain_stdout.as_str()
        };
        let tail: String = raw.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
        return Err(explain(kind, raw).unwrap_or_else(|| format!("{} exited {status}: {tail}", kind.name())));
    }
    Ok(Outcome { text, session })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in for `claude -p`: it answers REPLY, then waits on a task it started in the
    /// background — detached into its own session like claude's, so a SIGKILL of the CLI leaves
    /// it running — and when that task ends the model "wakes" and answers CONTINUED. On SIGTERM
    /// it stops the task first, as claude does (unless `honour_term` is false).
    fn lingering_claude(dir: &Path, bg_secs: u32, honour_term: bool) -> tokio::process::Command {
        let _ = std::fs::remove_dir_all(dir);
        std::fs::create_dir_all(dir).unwrap();
        let on_term = if honour_term { "kill $BG; exit 143" } else { "" };
        let script = format!(
            r#"cat >/dev/null
echo '{{"type":"system","subtype":"init","session_id":"cc-1"}}'
setsid sleep {bg_secs} >/dev/null 2>&1 &
BG=$!
echo $BG > {dir}/bg
sleep 0.3
trap '{on_term}' TERM
echo '{{"type":"assistant","session_id":"cc-1","message":{{"content":[{{"type":"text","text":"REPLY"}}]}}}}'
echo '{{"type":"result","subtype":"success","is_error":false,"result":"REPLY","session_id":"cc-1"}}'
while kill -0 $BG 2>/dev/null; do wait $BG; done
echo '{{"type":"assistant","session_id":"cc-1","message":{{"content":[{{"type":"text","text":"CONTINUED"}}]}}}}'
echo '{{"type":"result","subtype":"success","is_error":false,"result":"CONTINUED","session_id":"cc-1"}}'
"#,
            dir = dir.display()
        );
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        cmd
    }

    fn bg_pid(dir: &Path) -> i32 {
        std::fs::read_to_string(dir.join("bg")).unwrap().trim().parse().unwrap()
    }

    /// running (a zombie waiting for its reaper is not)
    fn alive(pid: i32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| s.rsplit_once(") ").is_some_and(|(_, rest)| !rest.starts_with('Z')))
    }

    async fn gone_within(pid: i32, d: Duration) -> bool {
        let end = tokio::time::Instant::now() + d;
        while tokio::time::Instant::now() < end {
            if !alive(pid) {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        !alive(pid)
    }

    fn cleanup(dir: &Path) {
        if let Ok(pid) = std::fs::read_to_string(dir.join("bg")).map(|s| s.trim().parse::<i32>().unwrap_or(0)) {
            if pid > 0 && alive(pid) {
                // SAFETY: the test's own background child
                unsafe { libc::kill(pid, libc::SIGKILL) };
            }
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    fn tmp(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("ygg-linger-{tag}-{}", std::process::id()))
    }

    /// 12-02: a lead answered, then its claude waited on a two-hour background loop; the turn sat
    /// open and silent until it was aborted and the answer lost. Told to wrap up (a message waits),
    /// the brain stops the harness (SIGTERM, so claude stops its background task) and the turn
    /// ends with the answer at once.
    #[tokio::test]
    async fn an_answered_harness_waiting_on_background_work_is_stopped_with_its_answer_kept() {
        // these spawn `sh` through PATH: a test that swaps PATH must not run beside them
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let dir = tmp("wrap");
        let t0 = std::time::Instant::now();
        let out = drive(Kind::Claude, lingering_claude(&dir, 300, true), Some(String::new()), None, || async {}, |_| {}).await;
        let bg = bg_pid(&dir);
        let stopped = gone_within(bg, Duration::from_secs(3)).await;
        cleanup(&dir);
        assert_eq!(out.expect("the answer is the turn's").text, "REPLY");
        assert!(t0.elapsed() < Duration::from_secs(4), "ended at once, not after the 300 s task: {:?}", t0.elapsed());
        assert!(stopped, "the harness was asked to stop (SIGTERM) and stopped its background task");
    }

    /// Unchanged: background work that ends while the brain waits wakes the model, and its second
    /// answer is the turn's (115 such wake-ups in 10 days of the brain's claude sessions).
    #[tokio::test]
    async fn background_work_that_ends_in_time_still_wakes_the_model() {
        // these spawn `sh` through PATH: a test that swaps PATH must not run beside them
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let dir = tmp("cont");
        let out = drive(Kind::Claude, lingering_claude(&dir, 1, true), Some(String::new()), None, std::future::pending::<()>, |_| {}).await;
        cleanup(&dir);
        assert_eq!(out.expect("continued").text, "CONTINUED");
    }

    /// R1231-8: two messages wait. The first stop ends a turn that has answered; the next turn resumes the
    /// conversation, and claude first closes the task that stop ended with an empty result. The brain took that for
    /// the answer, stopped the turn before its first word, and the exit (143) moved the session to another engine.
    #[tokio::test]
    async fn an_empty_result_before_the_first_word_is_no_answer_to_stop_at() {
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let empty = r#"echo '{"type":"result","subtype":"success","is_error":false,"result":"","session_id":"cc-1"}'"#;
        let tool = r#"echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"true"}}]}}'"#;
        let reply = r#"echo '{"type":"assistant","message":{"content":[{"type":"text","text":"REPLY"}]}}'; echo '{"type":"result","subtype":"success","is_error":false,"result":"REPLY"}'"#;
        // stays alive as claude does beside a background task, in short sleeps: a SIGTERM that lands before one long
        // `sleep` has started is only acted on when that sleep ends, and the stop then takes the whole grace time
        let stay = "i=0; while [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done";
        for (script, want, bound) in [
            (format!("{empty}; sleep 0.5; {reply}; {stay}"), "REPLY", 5),
            // work done, no closing word, its own background task still running: stopped, and no error either
            (format!("{tool}; {empty}; {stay}"), "", 5),
        ] {
            let mut cmd = tokio::process::Command::new("sh");
            cmd.arg("-c").arg(format!("cat >/dev/null; trap 'exit 143' TERM; {script}")).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
            let t0 = std::time::Instant::now();
            let out = drive(Kind::Claude, cmd, Some(String::new()), None, || async {}, |_| {}).await;
            assert_eq!(out.expect("no engine failure").text, want);
            assert!(t0.elapsed() < Duration::from_secs(bound), "{want:?}: {:?}", t0.elapsed());
        }
    }

    /// A stand-in for `claude -p` that gives these answers one after the other and exits with `code`.
    async fn answers_of(answers: &[&str], code: u8) -> Result<String, String> {
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let mut script = String::from("cat >/dev/null\n");
        for a in answers {
            for l in [json!({"type": "assistant", "message": {"content": [{"type": "text", "text": a}]}}), json!({"type": "result", "subtype": "success", "is_error": false, "result": a})] {
                script.push_str(&format!("cat <<'EOF'\n{l}\nEOF\n"));
            }
        }
        script.push_str(&format!("exit {code}\n"));
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        drive(Kind::Claude, cmd, Some(String::new()), None, std::future::pending::<()>, |_| {}).await.map(|o| o.text)
    }

    /// R1227-32: a report, then a short word about a background task that ended: both are the reply,
    /// the report first. A note given before the report still goes when the report comes.
    #[tokio::test]
    async fn a_late_short_answer_never_replaces_the_report() {
        let report = format!("**Root cause: memory.**\n\n{}\n\nThe usage limit was not it.", "A finding with its evidence. ".repeat(40).trim());
        let late = "The last background check has finished. It backs up cause 1.";
        let both = format!("{report}\n\n{late}");
        assert_eq!(answers_of(&[&report, late], 0).await.unwrap(), both);
        assert_eq!(answers_of(&["The checks are running.", &report, "Wait over.", late], 0).await.unwrap(), both, "notes shorter than what follows them go");
        assert_eq!(answers_of(&["The checks are running.", &report], 0).await.unwrap(), report);
        assert_eq!(answers_of(&[&report, &report], 0).await.unwrap(), report, "said twice, kept once");
        assert_eq!(answers_of(&[&report, ""], 0).await.unwrap(), report);
        // only the last answer can be the engine's own limit line
        assert_eq!(answers_of(&[&report, late], 1).await.unwrap(), both, "a report that names a limit is no limit error");
        assert!(answers_of(&["You've hit your weekly limit"], 1).await.is_err());
    }

    /// An aborted turn (its future dropped) stops the harness with SIGTERM: claude's background
    /// tasks end with it. kill_on_drop's bare SIGKILL left them running, orphaned.
    #[tokio::test]
    async fn an_aborted_turn_leaves_no_background_work_behind() {
        // these spawn `sh` through PATH: a test that swaps PATH must not run beside them
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let dir = tmp("drop");
        let answered = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let a = answered.clone();
        let cmd = lingering_claude(&dir, 300, true);
        let h = tokio::spawn(async move {
            drive(Kind::Claude, cmd, Some(String::new()), None, std::future::pending::<()>, move |ev| {
                if matches!(ev, Ev::Final(_)) {
                    a.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            })
            .await
        });
        let t0 = std::time::Instant::now();
        while !answered.load(std::sync::atomic::Ordering::SeqCst) && t0.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let bg = bg_pid(&dir);
        let was_alive = alive(bg);
        h.abort();
        let _ = h.await;
        let stopped = gone_within(bg, Duration::from_secs(3)).await;
        cleanup(&dir);
        assert!(was_alive, "the background task ran while the turn did");
        assert!(stopped, "dropping the turn stopped the harness and its background task");
    }

    /// R1227-8: the same for a harness and everything it starts
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_harness_is_killed_before_the_brain() {
        let dir = tmp("oom-score");
        std::fs::create_dir_all(&dir).unwrap();
        let mut cmd = tokio::process::Command::new("sh");
        cmd.arg("-c").arg(format!("{}; (cat /proc/self/oom_score_adj) > {}/score", crate::oom::WAIT_MARKED, dir.display()));
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let _ = drive(Kind::Claude, cmd, None, None, std::future::pending::<()>, |_| {}).await;
        let score = |p: std::path::PathBuf| std::fs::read_to_string(p).unwrap().trim().parse::<i32>().unwrap();
        let (child, brain) = (score(dir.join("score")), score("/proc/self/oom_score_adj".into()));
        assert!(child >= brain + 200, "the harness's child has {child}, the brain {brain}");
    }

    /// 12-18 (a held claude lead): the harness's Bash tool child (`sleep 600`, a deploy's stand-in) is a
    /// plain child in its group, not a `setsid` background task. Aborting the turn used to stop `claude`
    /// and leave it running. The whole group goes: at once on SIGTERM, and a straggler that ignores it
    /// after the grace.
    #[tokio::test]
    async fn an_aborted_turn_takes_the_harnesss_bash_child_with_it() {
        // it spawns `sh` by name: hold the PATH lock like the other process tests, or a test that strips PATH
        // (nobalance drops every folder with claude/codex, /usr/bin included) leaves it with no `sh` (ENOENT at rd())
        let _path_guard = TEST_PATH_LOCK.lock().await;
        for (name, trap, bound) in [("grp-term", "", Duration::from_secs(3)), ("grp-kill", "trap '' TERM; ", STOP_GRACE + Duration::from_secs(3))] {
            let dir = tmp(name);
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let script = format!("{trap}echo '{{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"cc-1\"}}'\nsleep 600 &\necho $! > {d}/child\necho $$ > {d}/cli\nwait\n", d = dir.display());
            let mut cmd = tokio::process::Command::new("sh");
            cmd.arg("-c").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
            let h = tokio::spawn(async move { drive(Kind::Claude, cmd, Some(String::new()), None, std::future::pending::<()>, |_| {}).await });
            let t0 = std::time::Instant::now();
            while std::fs::read_to_string(dir.join("cli")).map_or(true, |t| t.trim().is_empty()) && t0.elapsed() < Duration::from_secs(10) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            let rd = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap().trim().parse::<i32>().unwrap();
            let (cli, child) = (rd("cli"), rd("child"));
            assert!(alive(cli) && alive(child), "{name}: both run while the turn does");
            h.abort();
            let _ = h.await;
            let (cli_gone, child_gone) = (gone_within(cli, bound).await, gone_within(child, bound).await);
            // never leave a straggler to later tests
            unsafe { libc::kill(child, libc::SIGKILL) };
            unsafe { libc::kill(cli, libc::SIGKILL) };
            cleanup(&dir);
            assert!(cli_gone, "{name}: the harness is gone within {bound:?}");
            assert!(child_gone, "{name}: and so is the bash child it started");
        }
    }

    /// A harness that ignores SIGTERM is killed after STOP_GRACE; the turn still ends with its answer.
    #[tokio::test]
    async fn a_harness_that_ignores_the_stop_is_killed_after_the_grace() {
        // these spawn `sh` through PATH: a test that swaps PATH must not run beside them
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let dir = tmp("deaf");
        let t0 = std::time::Instant::now();
        let out = drive(Kind::Claude, lingering_claude(&dir, 300, false), Some(String::new()), None, || async {}, |_| {}).await;
        let took = t0.elapsed();
        cleanup(&dir);
        assert_eq!(out.expect("the answer is the turn's").text, "REPLY");
        assert!(took >= STOP_GRACE && took < STOP_GRACE + Duration::from_secs(3), "{took:?}");
    }

    #[test]
    fn a_terminal_conversation_keeps_its_own_permission_check() {
        let (argv, _) = Kind::Claude.argv(None, Some("070d6b89-df88-495a-b061-1a0a80cfbea0"), Path::new("/w"), "hi", None, Attach { guarded: true, fork: false, ..Attach::default() });
        assert!(argv.windows(2).any(|w| w == ["--permission-mode", "auto"]));
    }

    #[test]
    fn claude_stream() {
        let init = json!({"type":"system","subtype":"init","session_id":"abc"});
        assert_eq!(parse(Kind::Claude, &init), vec![Ev::Session("abc".into())]);
        let a = json!({"type":"assistant","session_id":"abc","message":{"content":[{"type":"thinking","thinking":""},{"type":"text","text":"hi"},{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}});
        let evs = parse(Kind::Claude, &a);
        assert!(evs.contains(&Ev::Text("hi".into())));
        assert!(matches!(&evs[2], Ev::Tool { name, .. } if name == "Bash"));
        // the exact model: from init and the session's own replies, never a sub-agent's or the CLI's own line
        let models = |v: Value| parse(Kind::Claude, &v).into_iter().filter(|e| matches!(e, Ev::Model(_))).collect::<Vec<_>>();
        let said = |m: &str, parent: Value| json!({"type":"assistant","parent_tool_use_id":parent,"message":{"model":m,"content":[]}});
        assert_eq!(models(json!({"type":"system","subtype":"init","model":"claude-opus-5-6"})), [Ev::Model("claude-opus-5-6".into())]);
        assert_eq!(models(said("claude-sonnet-5-6", Value::Null)), [Ev::Model("claude-sonnet-5-6".into())]);
        assert!(models(said("claude-haiku-5-5", json!("toolu_1"))).is_empty());
        assert!(models(said("<synthetic>", Value::Null)).is_empty());
        let r = json!({"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"abc"});
        assert!(parse(Kind::Claude, &r).contains(&Ev::Final("done".into())));
    }

    /// R0102-32: an error is never empty. The first line is what claude 2.1.358 prints for a conversation
    /// that is gone: no `result`, the reason in `errors`.
    #[test]
    fn a_claude_error_without_a_result_says_what_happened() {
        let said = |v: Value| parse(Kind::Claude, &v).into_iter().find_map(|e| if let Ev::Error(e) = e { Some(e) } else { None }).unwrap();
        let gone = said(json!({"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0,"session_id":"c-1","errors":["No conversation found with session ID: c-1"],"startup_failure_reason":"resume_target_not_found"}));
        assert_eq!(gone, "No conversation found with session ID: c-1");
        assert!(conversation_gone(Kind::Claude, &format!("claude: {gone}")));
        assert_eq!(said(json!({"type":"result","subtype":"error_max_turns","is_error":true})), "it stopped without a reason (error_max_turns)");
        let limit = said(json!({"type":"result","subtype":"success","is_error":true,"result":"You've hit your weekly limit","errors":["other"]}));
        assert_eq!(limit, "You've hit your weekly limit", "its own words come first");
        assert!(!conversation_gone(Kind::Claude, &format!("claude: {limit}")));
    }

    #[test]
    fn opencode_stream() {
        let t = json!({"type":"text","sessionID":"ses_x","part":{"type":"text","text":"hi"}});
        assert_eq!(parse(Kind::Opencode, &t), vec![Ev::Session("ses_x".into()), Ev::Text("hi".into())]);
    }

    #[test]
    fn codex_stream() {
        assert_eq!(parse(Kind::Codex, &json!({"type":"thread.started","thread_id":"t1"})), vec![Ev::Session("t1".into())]);
        let m = json!({"type":"item.completed","item":{"type":"agent_message","text":"ok"}});
        assert_eq!(parse(Kind::Codex, &m), vec![Ev::Text("ok".into())]);
        let c = json!({"type":"item.completed","item":{"type":"command_execution","command":"ls","aggregated_output":"a\n"}});
        assert!(matches!(&parse(Kind::Codex, &c)[0], Ev::Tool { name, .. } if name == "bash"));
    }

    #[test]
    fn argv_shapes() {
        let none = Attach::default();
        let (a, stdin) = Kind::Claude.argv(Some("sonnet"), Some("s1"), Path::new("/w"), "p", Some("be terse"), none);
        assert!(stdin && a.contains(&"--resume".to_string()) && a.contains(&"sonnet".to_string()));
        assert!(a.windows(2).any(|w| w[0] == "--append-system-prompt" && w[1] == "be terse"));
        // a session the brain started itself: no guard
        assert!(a.contains(&"--dangerously-skip-permissions".to_string()) && !a.contains(&"--fork-session".to_string()));
        assert!(!a.contains(&"--permission-mode".to_string()));
        let (a, stdin) = Kind::Opencode.argv(None, Some("ses_1"), Path::new("/w"), "do it", None, none);
        assert!(!stdin && a.ends_with(&["--".to_string(), "do it".to_string()]) && a.contains(&"--session".to_string()));
        let (a, _) = Kind::Codex.argv(None, Some("t1"), Path::new("/w"), "go", None, none);
        let i = a.iter().position(|x| x == "resume").unwrap();
        assert_eq!(&a[i + 1..], &["t1".to_string(), "go".to_string()]);
    }

    #[test]
    fn codex_effort_rides_as_a_config_override() {
        let at = |e| Attach { effort: Some(e), ..Attach::default() };
        // no stamp: argv is byte-identical to before
        let (plain, _) = Kind::Codex.argv(Some("gpt-6.3-astra"), None, Path::new("/w"), "go", None, Attach::default());
        assert!(!plain.iter().any(|x| x == "-c" || x.contains("reasoning")), "{plain:?}");
        for e in CODEX_EFFORTS {
            let (a, stdin) = Kind::Codex.argv(Some("gpt-6.3-astra"), None, Path::new("/w"), "go", None, at(e));
            assert!(!stdin);
            assert!(pair(&a, "-c", &format!("model_reasoning_effort=\"{e}\"")), "{a:?}");
            // everything else is untouched, and the prompt stays last
            let i = a.iter().position(|x| x == "-c").unwrap();
            let mut without = a.clone();
            without.drain(i..i + 2);
            assert_eq!(without, plain);
            assert_eq!(a.last().map(String::as_str), Some("go"));
        }
        // a resumed turn: the override sits before the `resume` subcommand, like -m
        let (a, _) = Kind::Codex.argv(None, Some("t1"), Path::new("/w"), "go", None, at("ultra"));
        let (c, r) = (a.iter().position(|x| x == "-c").unwrap(), a.iter().position(|x| x == "resume").unwrap());
        assert!(c < r && a[c + 1] == "model_reasoning_effort=\"ultra\"" && &a[r + 1..] == ["t1".to_string(), "go".to_string()]);
        // a value off the ladder never reaches the command line
        let (a, _) = Kind::Codex.argv(None, None, Path::new("/w"), "go", None, Attach { effort: Some("off"), ..Attach::default() });
        assert!(!a.iter().any(|x| x == "-c"));
        // no other harness takes it
        for k in [Kind::Claude, Kind::Opencode, Kind::Antigravity] {
            let (with, _) = k.argv(Some("m"), Some("c1"), Path::new("/w"), "go", None, at("ultra"));
            let (without, _) = k.argv(Some("m"), Some("c1"), Path::new("/w"), "go", None, Attach::default());
            assert_eq!(with, without, "{k:?}");
        }
    }

    #[test]
    fn codex_effort_words() {
        for e in CODEX_EFFORTS {
            assert_eq!(codex_effort(e), Some(e));
        }
        assert_eq!(codex_effort(" ULTRA "), Some("ultra"));
        for bad in ["", "off", "none", "extreme", "xhigh-plus"] {
            assert_eq!(codex_effort(bad), None, "{bad}");
        }
    }

    fn pair(a: &[String], k: &str, v: &str) -> bool {
        a.windows(2).any(|w| w[0] == k && w[1] == v)
    }

    #[test]
    fn attached_turns_continue_the_same_conversation_with_the_guard_on() {
        let t = "3f2a9c1e-0b4d-4e8f-9a6b-1c2d3e4f5a6b";
        let g = Attach { guarded: true, fork: false, ..Attach::default() };
        let (a, stdin) = Kind::Claude.argv(Some("opus"), Some(t), Path::new("/w"), "p", None, g);
        assert!(stdin && pair(&a, "--resume", t), "{a:?}");
        assert!(!a.iter().any(|x| x.contains("fork")), "the same conversation both ways, never a fork: {a:?}");
        assert!(pair(&a, "--permission-mode", "auto") && !a.iter().any(|x| x.contains("dangerously")), "the guard stays on: {a:?}");
        let (a, _) = Kind::Antigravity.argv(None, Some(t), Path::new("/w"), "p", None, g);
        assert!(pair(&a, "--conversation", t) && !a.iter().any(|x| x.contains("dangerously")), "agy's own review decides: {a:?}");
        let (a, _) = Kind::Opencode.argv(None, Some("ses_1"), Path::new("/w"), "p", None, g);
        assert!(pair(&a, "--session", "ses_1") && !a.iter().any(|x| x.contains("fork") || x == "--auto"), "{a:?}");
    }

    #[test]
    fn a_copy_branches_off_and_never_writes_the_original() {
        let t = "3f2a9c1e-0b4d-4e8f-9a6b-1c2d3e4f5a6b";
        let f = Attach { guarded: true, fork: true, ..Attach::default() };
        let (a, _) = Kind::Claude.argv(None, Some(t), Path::new("/w"), "p", None, f);
        assert!(pair(&a, "--resume", t) && a.contains(&"--fork-session".to_string()) && pair(&a, "--permission-mode", "auto"), "{a:?}");
        let (a, _) = Kind::Opencode.argv(None, Some("ses_1"), Path::new("/w"), "p", None, f);
        let i = a.iter().position(|x| x == "--fork").expect("opencode --fork");
        assert!(pair(&a, "--session", "ses_1") && i < a.iter().position(|x| x == "--").unwrap(), "{a:?}");
    }

    #[test]
    fn claude_think_id_becomes_model_and_effort() {
        let none = Attach::default();
        let (a, _) = Kind::Claude.argv(Some("opus-think-high"), None, Path::new("/w"), "p", None, none);
        let i = a.iter().position(|x| x == "--model").unwrap();
        assert_eq!(&a[i..i + 4], ["--model", "opus", "--effort", "high"]);
        let (a, _) = Kind::Claude.argv(Some("opus"), None, Path::new("/w"), "p", None, none);
        assert!(a.contains(&"opus".to_string()) && !a.contains(&"--effort".to_string()), "{a:?}");
        for l in CLAUDE_EFFORTS {
            assert_eq!(split_effort(&format!("sonnet-think-{l}")), ("sonnet", Some(l)));
        }
        assert_eq!(split_effort("opus-think-off"), ("opus-think-off", None));
    }

    #[test]
    fn antigravity_argv() {
        assert_eq!(Kind::parse("antigravity"), Some(Kind::Antigravity));
        assert_eq!(Kind::parse("agy"), Some(Kind::Antigravity));
        assert_eq!(Kind::parse("gemini"), None, "Gemini CLI is gone (an agent saved on it loads as antigravity)");
        assert_eq!(Kind::Antigravity.name(), "antigravity");
        let first = antigravity::argv(Some("gemini-3.8-flash-low"), None, false, false);
        assert_eq!(first[0], "agy");
        assert!(pair(&first, "--input-format", "stream-json") && pair(&first, "--output-format", "stream-json"), "{first:?}");
        assert!(first.contains(&"--dangerously-skip-permissions".to_string()) && pair(&first, "--model", "gemini-3.8-flash-low"));
        assert!(!first.iter().any(|x| x == "--conversation" || x == "-p" || x == "--settings"), "{first:?}");
        let id = "c5d319b9-22e0-46b1-a22b-d34f40028fd2";
        let again = antigravity::argv(None, Some(id), false, false);
        assert!(pair(&again, "--conversation", id) && !again.contains(&"--model".to_string()), "{again:?}");
        let keyed = antigravity::argv(None, None, true, false);
        assert!(pair(&keyed, "--settings", r#"{"modelProvider":"gemini"}"#), "with a key agy runs on the Gemini API: {keyed:?}");
        // through Kind: the prompt never rides argv (stdin), whatever the process env says about a key
        let (a, stdin) = Kind::Antigravity.argv(Some("gemini-4-carbon"), Some(id), Path::new("/w"), "secret prompt", Some("sys"), Attach::default());
        assert!(stdin && pair(&a, "--conversation", id) && !a.iter().any(|x| x.contains("secret") || x == "sys"), "{a:?}");
    }

    #[test]
    fn antigravity_stdin_is_one_user_line() {
        let long = format!("line one\n\"quoted\"\n{}", "x".repeat(200_000));
        let first = Kind::Antigravity.stdin(&long, Some("be terse"), None);
        assert_eq!(first.matches('\n').count(), 1, "one NDJSON line, however long the prompt");
        let v: Value = serde_json::from_str(first.trim_end()).unwrap();
        assert_eq!(v["event"], "user");
        let text = v["message"]["content"].as_str().unwrap();
        assert!(text.starts_with("<instructions>\nbe terse\n</instructions>\n\n") && text.ends_with(&long), "the agent's instructions open the conversation");
        let later: Value = serde_json::from_str(Kind::Antigravity.stdin("hi", Some("be terse"), Some("c1")).trim_end()).unwrap();
        assert_eq!(later["message"]["content"], "hi", "a resumed conversation already has them");
        assert_eq!(Kind::Claude.stdin("hi", Some("x"), None), "hi");
    }

    fn agy(f: &str) -> Vec<Ev> {
        f.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).flat_map(|v| parse(Kind::Antigravity, &v)).collect()
    }

    /// REAL (11-14, agy 1.5.9 signed in): a one-word turn.
    #[test]
    fn antigravity_real_turn() {
        let id = "c5d319b9-22e0-46b1-a22b-d34f40028fd2";
        assert_eq!(
            agy(include_str!("../fixtures/antigravity/pong.stream.jsonl")),
            vec![Ev::Session(id.into()), Ev::Delta("pong".into()), Ev::Delta("\n".into()), Ev::Session(id.into()), Ev::Final("pong\n".into())]
        );
        // resumed with --conversation: the same conversation goes on
        let evs = agy(include_str!("../fixtures/antigravity/resume.stream.jsonl"));
        assert_eq!(evs[0], Ev::Session(id.into()));
        assert_eq!(evs.last(), Some(&Ev::Final("pong\n".into())), "it remembered its last word: {evs:?}");
    }

    /// REAL: tool steps arrive ACTIVE then DONE — one tool part each, with its output.
    #[test]
    fn antigravity_real_tools() {
        let evs = agy(include_str!("../fixtures/antigravity/tools.stream.jsonl"));
        let tools: Vec<&Ev> = evs.iter().filter(|e| matches!(e, Ev::Tool { .. })).collect();
        assert_eq!(tools.len(), 2, "{evs:?}");
        assert!(matches!(tools[0], Ev::Tool { name, input, output, .. } if name == "run_command" && input["CommandLine"] == "ls" && output.contains("a.txt  b.txt")), "{:?}", tools[0]);
        assert!(matches!(tools[1], Ev::Tool { name, input, .. } if name == "read_file" && input["Path"].as_str().unwrap().ends_with("tooldir/a.txt")));
        let text: String = evs.iter().filter_map(|e| if let Ev::Delta(t) = e { Some(t.as_str()) } else { None }).collect();
        assert!(text.starts_with("File count: 2") && text.contains("`hello`"), "{text:?}");
        assert!(matches!(evs.last(), Some(Ev::Final(f)) if f.starts_with("File count: 2")));
        // a failing tool: state ERROR, tool_info.error {type, message}
        let evs = agy(include_str!("../fixtures/antigravity/tool-error.stream.jsonl"));
        assert!(evs.iter().any(|e| matches!(e, Ev::Tool { name, output, .. } if name == "read_file" && output == "error: file does not exist")), "{evs:?}");
        assert!(!evs.iter().any(|e| matches!(e, Ev::Error(_))), "a failed tool is not a failed turn");
    }

    /// REAL failures, said plainly: signed out, a key Google refuses, a model this sign-in lacks.
    #[test]
    fn antigravity_real_failures() {
        let out = agy(include_str!("../fixtures/antigravity/signed-out.stream.jsonl"));
        assert_eq!(out, vec![Ev::Error("authentication failed or timed out".into())], "no conversation id: none kept");
        assert_eq!(explain(Kind::Antigravity, "authentication failed or timed out").as_deref(), Some(ANTIGRAVITY_SIGNED_OUT));
        assert_eq!(explain(Kind::Antigravity, include_str!("../fixtures/antigravity/signed-out.stderr.txt")).as_deref(), Some(ANTIGRAVITY_SIGNED_OUT));
        assert_eq!(explain(Kind::Antigravity, include_str!("../fixtures/antigravity/models.signed-out.stderr.txt")).as_deref(), Some(ANTIGRAVITY_SIGNED_OUT));
        assert!(ANTIGRAVITY_SIGNED_OUT.starts_with("Antigravity is not signed in — run `agy` once in a terminal and sign in with Google, or set GEMINI_API_KEY"));

        let bad = agy(include_str!("../fixtures/antigravity/bad-key.stream.jsonl"));
        let Some(Ev::Error(e)) = bad.iter().find(|e| matches!(e, Ev::Error(_))) else { panic!("{bad:?}") };
        assert!(explain(Kind::Antigravity, e).unwrap().contains("refused the GEMINI_API_KEY"));

        let unknown = agy(include_str!("../fixtures/antigravity/unknown-model.stream.jsonl"));
        let [Ev::Error(e)] = unknown.as_slice() else { panic!("{unknown:?}") };
        let said = explain(Kind::Antigravity, e).unwrap();
        assert!(said.starts_with("Antigravity does not offer no-such-model on this sign-in — pick one it does: Gemini 3.8 Flash (High), "), "{said}");
        assert!(said.contains("GPT-OSS 120B (Medium)") && !said.contains("GEMINI_API_KEY"), "{said}");
        if !antigravity::api_key() {
            let carbon = e.replace("no-such-model", "gemini-4-carbon");
            let said = explain(Kind::Antigravity, &carbon).unwrap();
            assert!(said.starts_with("Antigravity does not offer gemini-4-carbon on this sign-in (Google's newer models run with GEMINI_API_KEY in the brain's environment) — pick one it does: Gemini 3.8 Flash (High)"), "{said}");
        }
        assert_eq!(explain(Kind::Antigravity, "boom"), None);
        assert_eq!(explain(Kind::Claude, "authentication required"), None);
        // statuses other than SUCCESS fail the turn, with the status when there is no error text
        let canceled = json!({"event":"result","result":{"conversation_id":"","status":"CANCELED","response":""}});
        assert_eq!(parse(Kind::Antigravity, &canceled), vec![Ev::Error("the turn ended CANCELED".into())]);
    }

    /// The picker's list from REAL `agy models` output (Google sign-in, 11-14).
    #[test]
    fn antigravity_models() {
        // signed in: exactly what agy lists today (agy 1.5.9, 11-14), its order and labels
        let fixture = include_str!("../fixtures/antigravity/models.signed-in.txt");
        let (list, labels) = antigravity::models(Some(fixture), false);
        let agy: Vec<&str> = fixture.lines().filter_map(|l| l.split('\t').next()).collect();
        assert_eq!(list[0], "default");
        assert_eq!(&list[1..], &agy[..]);
        assert_eq!(list[1], "gemini-4-argon-medium");
        assert!(list.contains(&"claude-opus-5-5-high".to_string()) && list.contains(&"gemini-pro-orchestrator-g1-pro".to_string()));
        assert!(!list.contains(&"gemini-4-carbon".to_string()), "no floor entries when agy answers");
        assert_eq!(labels["gemini-4-hydrogen-xhigh"], "Gemini 4 Hydrogen (XHigh)");
        assert_eq!(labels["gemini-pro-orchestrator-g1-pro"], "Orchestrator (Argon)");
        assert!(!labels.values().any(|l| l.contains(antigravity::NEEDS_KEY)));
        assert!(labels["default"].starts_with("Antigravity's own pick"));
        // signed out / not installed: the floor, plain
        let (floor, labels) = antigravity::models(None, false);
        assert_eq!(floor, ["default", "gemini-4-carbon", "gemini-4-argon", "gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash"]);
        assert!(!labels.values().any(|l| l.contains(antigravity::NEEDS_KEY)));
        assert_eq!(antigravity::models(Some("Fetching available models...\n"), false).0, floor);
        // on the API key: the floor (all accepted by agy there — models.api-key.txt), nothing marked
        let (keyed, labels) = antigravity::models(Some(include_str!("../fixtures/antigravity/models.signed-in.txt")), true);
        assert_eq!(keyed, floor);
        assert!(!labels.values().any(|l| l.contains(antigravity::NEEDS_KEY)));
        let api: Vec<&str> = include_str!("../fixtures/antigravity/models.api-key.txt").lines().filter_map(|l| l.split('\t').next()).collect();
        for (id, _) in antigravity::FLOOR {
            assert!(api.iter().any(|s| s.starts_with(id)), "agy offers {id} on the API key");
        }
    }

    #[test]
    fn copilot_argv_and_stdin() {
        assert_eq!(Kind::parse("copilot"), Some(Kind::Copilot));
        assert_eq!(Kind::Copilot.name(), "copilot");
        let has = |a: &[String], x: &str| a.iter().any(|y| y == x);
        let (first, stdin) = Kind::Copilot.argv(Some("gpt-6-astra"), None, Path::new("/w"), "secret prompt", Some("sys"), Attach::default());
        assert_eq!((first[0].as_str(), stdin), ("copilot", true), "the prompt goes on stdin");
        assert!(has(&first, "--model=gpt-6-astra") && has(&first, "--allow-all") && has(&first, "--no-ask-user"), "{first:?}");
        assert!(has(&first, "--sync-session=off"), "the conversation stays on this computer: {first:?}");
        assert!(!first.iter().any(|x| x.contains("secret prompt") || x == "sys" || x.starts_with("--resume")), "{first:?}");
        let key = crate::secrets::RELEASE_KEY_DIR;
        for rule in ["--deny-tool=shell(pkill:*)".to_string(), "--deny-tool=shell(killall:*)".into(), format!("--deny-tool=read(~/{key}/**)"), format!("--deny-tool=write(~/{key}/**)")] {
            assert!(has(&first, &rule), "{rule} in {first:?}");
        }
        // a resumed conversation keeps its model: its own pick is said, or a session could never go back to it
        let (again, _) = Kind::Copilot.argv(None, Some("c-1"), Path::new("/w"), "p", None, Attach::default());
        assert!(has(&again, "--resume=c-1") && has(&again, "--model=auto"), "{again:?}");
        let (guarded, _) = Kind::Copilot.argv(None, Some("c-1"), Path::new("/w"), "p", None, Attach { guarded: true, ..Attach::default() });
        assert!(!has(&guarded, "--allow-all"), "{guarded:?}");
        // the role's instructions open a conversation, once
        assert_eq!(Kind::Copilot.stdin("hi", Some("be terse"), None), "<instructions>\nbe terse\n</instructions>\n\nhi");
        assert_eq!(Kind::Copilot.stdin("hi", Some("be terse"), Some("c-1")), "hi");
    }

    fn cop(f: &str) -> Vec<Ev> {
        f.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).flat_map(|v| parse(Kind::Copilot, &v)).collect()
    }

    /// REAL (12-30, copilot 1.0.129): a one-word turn, the same conversation resumed, tools, a refused tool.
    #[test]
    fn copilot_real_turns() {
        let id = "0c4d8783-1f69-40c9-bdfe-e2592728cb98".to_string();
        let pong = [Ev::Delta("pong".into()), Ev::Final("pong".into()), Ev::Session(id.clone())];
        let evs = cop(include_str!("../fixtures/copilot/pong.stream.jsonl"));
        assert_eq!((&evs[0], &evs[1..]), (&Ev::Session(id), &pong[..]));
        assert_eq!(cop(include_str!("../fixtures/copilot/resume.stream.jsonl")), pong, "the same id, and it remembered");
        let evs = cop(include_str!("../fixtures/copilot/tools.stream.jsonl"));
        let call = evs.iter().find_map(|e| if let Ev::Tool { id, name, input, at, .. } = e { Some((id.clone(), name.clone(), input["command"].clone(), at.is_some())) } else { None }).unwrap();
        assert_eq!((call.1.as_str(), &call.2, call.3), ("bash", &json!("echo hello-tool; cat missing.txt"), true));
        let res = evs.iter().find_map(|e| if let Ev::ToolResult { id, output, error, .. } = e { Some((id.clone(), output.clone(), *error)) } else { None }).unwrap();
        assert_eq!((res.0, res.2), (call.0, true), "exit code 1 is a failed call");
        assert!(res.1.starts_with("hello-tool\ncat: missing.txt: No such file"), "{}", res.1);
        assert_eq!(evs.iter().filter(|e| matches!(e, Ev::Final(_))).collect::<Vec<_>>(), [&Ev::Final("I ran both commands.".into())]);
        let evs = cop(include_str!("../fixtures/copilot/denied.stream.jsonl"));
        assert!(evs.iter().any(|e| matches!(e, Ev::ToolResult { output, error: true, .. } if output.contains("denied due to the following rules: `shell(pkill:*)`"))), "{evs:?}");
    }

    /// What the captures do not hold: a sub-agent's lines, a message that goes on to a tool, a used-up plan.
    #[test]
    fn copilot_lines_that_are_not_the_answer() {
        let m = |extra: Value| {
            let mut v = json!({ "type": "assistant.message", "data": { "content": "I look first", "toolRequests": [] } });
            v["data"].as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            v
        };
        assert_eq!(parse(Kind::Copilot, &m(json!({}))), vec![Ev::Final("I look first".into())]);
        assert!(parse(Kind::Copilot, &m(json!({ "toolRequests": [{ "name": "bash" }] }))).is_empty());
        assert!(parse(Kind::Copilot, &m(json!({ "chunkIndex": 0, "chunkCount": 2 }))).is_empty());
        assert_eq!(parse(Kind::Copilot, &m(json!({ "chunkIndex": 1, "chunkCount": 2 }))).len(), 1);
        let mut sub = m(json!({}));
        sub["agentId"] = json!("explore-1");
        assert!(parse(Kind::Copilot, &sub).is_empty(), "a sub-agent's words are not the session's");
        let err = |kind: &str, msg: &str| match &parse(Kind::Copilot, &json!({ "type": "session.error", "data": { "errorType": kind, "message": msg } }))[..] {
            [Ev::Error(e)] => e.clone(),
            other => panic!("{other:?}"),
        };
        assert!(is_quota_error(&err("quota", "You have no requests left this month")), "a used-up plan moves the session on, whatever its words");
        assert!(!is_quota_error(&err("rate_limit", "Too many requests, slow down")));
    }

    #[test]
    fn copilot_real_failures() {
        let evs = cop(include_str!("../fixtures/copilot/unknown-model.stream.jsonl"));
        let e = evs.iter().find_map(|e| if let Ev::Error(m) = e { Some(m.clone()) } else { None }).unwrap();
        assert_eq!(explain(Kind::Copilot, &e).unwrap(), "Copilot does not offer no-such-model on this sign-in — pick one its list shows, or its own pick (default)");
        assert!(cop(include_str!("../fixtures/copilot/signed-out.stream.jsonl")).is_empty(), "a failed run names no conversation");
        assert_eq!(explain(Kind::Copilot, include_str!("../fixtures/copilot/signed-out.stderr.txt")).as_deref(), Some(COPILOT_SIGNED_OUT));
        assert_eq!(explain(Kind::Copilot, "boom"), None);
    }

    #[test]
    fn copilot_models() {
        // REAL (12-30): Copilot Free lists no model, only its Auto
        let (list, labels) = copilot::models(&json!({ "models": [], "auto": { "defaultTier": "balance" } })).unwrap();
        assert_eq!(list, ["default"]);
        assert!(labels["default"].contains("offers no other choice"), "{labels:?}");
        // a plan with models: in Copilot's order, one its policy turned off left out
        let v = json!({ "models": [
            { "id": "auto", "name": "Auto" }, { "id": "gpt-6-astra", "name": "GPT-6 Astra", "policy": { "state": "enabled" } },
            { "id": "off-model", "name": "Off", "policy": { "state": "disabled" } }, { "id": "claude-haiku-4.5", "name": "Claude Haiku 4.5" }] });
        let (list, labels) = copilot::models(&v).unwrap();
        assert_eq!(list, ["default", "gpt-6-astra", "claude-haiku-4.5"]);
        assert_eq!((labels["gpt-6-astra"].as_str(), labels["default"].as_str()), ("GPT-6 Astra", "Auto: Copilot picks the model"));
        assert!(copilot::models(&json!({ "error": "x" })).is_none());
    }

    /// probe() and run() end to end on a stand-in `copilot` replaying REAL output.
    #[tokio::test]
    async fn copilot_run() {
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let dir = std::env::temp_dir().join(format!("ygg-copilot-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fx = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/copilot");
        let script = dir.join("copilot");
        let body = r#"#!/bin/sh
case "$*" in
*--headless*)
  say() { printf 'Content-Length: %s\r\n\r\n%s' "${#1}" "$1"; }
  say '{"jsonrpc":"2.0","method":"note","params":{}}'
  say '{"jsonrpc":"2.0","id":1,"result":{"isAuthenticated":true,"login":"me"}}'
  say '{"jsonrpc":"2.0","id":2,"result":{"models":[{"id":"gpt-6-astra","name":"GPT-6 Astra"}]}}'
  exec sleep 30 ;;
*--resume=recovered*) cat >/dev/null
  echo '{"type":"session.error","data":{"errorType":"rate_limit","message":"slow down"}}'
  cat FX/pong.stream.jsonl ;;
*--resume=*) cat >/dev/null; cat FX/signed-out.stream.jsonl; cat FX/signed-out.stderr.txt >&2; exit 1 ;;
*) cat > DIR/stdin; cat FX/tools.stream.jsonl ;;
esac
"#;
        std::fs::write(&script, body.replace("FX", &fx.to_string_lossy()).replace("DIR", &dir.to_string_lossy())).unwrap();
        std::fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let old = std::env::var_os("PATH").unwrap_or_default();
        // SAFETY: every test that swaps PATH holds TEST_PATH_LOCK
        unsafe { std::env::set_var("PATH", std::env::join_paths(std::iter::once(dir.clone()).chain(std::env::split_paths(&old))).unwrap()) };
        let probe = copilot::probe().await;
        let go = |resume: Option<&'static str>| run(Kind::Copilot, None, resume, &dir, "do it", Some("be terse"), Attach::default(), "ses_test", std::future::pending::<()>, |_| {});
        let first = go(None).await;
        let recovered = go(Some("recovered")).await;
        let out = go(Some("c1")).await;
        // SAFETY: as above
        unsafe { std::env::set_var("PATH", &old) };
        let stdin = std::fs::read_to_string(dir.join("stdin")).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let probe = probe.expect("it answered");
        assert_eq!((probe.signed_in, probe.models.unwrap().0), (Some(true), vec!["default".to_string(), "gpt-6-astra".to_string()]));
        let first = first.unwrap();
        assert_eq!((first.text.as_str(), first.session.as_deref()), ("I ran both commands.", Some("fd2333cb-3fc3-4dce-b431-2767053e926f")));
        assert_eq!(stdin, "<instructions>\nbe terse\n</instructions>\n\ndo it");
        assert_eq!(recovered.unwrap().text, "pong", "an error it got over by itself is not the turn's");
        assert_eq!(out.err().as_deref(), Some(COPILOT_SIGNED_OUT));
    }

    #[test]
    fn gemini_sessions_move_to_antigravity() {
        let mut s = json!({"id":"ses_1","harness":{"kind":"gemini","id":"5a0c1f9e-2b7d-4c55-9e0a-7f3b2d1c4e5f"},"model":{"id":"gemini-3.5-flash","providerID":"gemini"}});
        assert!(migrate_session(&mut s));
        assert_eq!(s["harness"], json!({"kind":"antigravity"}), "a Gemini CLI session id is not agy's: a new conversation starts");
        assert_eq!(s["model"], json!({"id":"default","providerID":"antigravity"}), "a model agy does not run falls back to its own pick");
        let mut s = json!({"harness":{"kind":"gemini"},"model":{"id":"gemini-3.8-flash","providerID":"gemini"}});
        assert!(migrate_session(&mut s));
        assert_eq!(s["model"]["id"], "gemini-3.8-flash");
        let mut c = json!({"harness":{"kind":"claude","id":"x"},"model":{"id":"opus","providerID":"claude"}});
        assert!(!migrate_session(&mut c));
        assert_eq!(c["harness"]["id"], "x");
    }

    /// 12-25: five tests ran turns on the owner's own `agy`. A program outside the temp folder is refused
    /// before it starts; a stand-in, or none at all (the spawn says so itself), goes through.
    #[tokio::test]
    async fn a_test_never_starts_an_installed_engine() {
        let _path_guard = TEST_PATH_LOCK.lock().await;
        assert!(only_a_stand_in("sh").unwrap_err().contains("a test never starts the real"));
        assert_eq!(only_a_stand_in("ygg-no-such-engine"), Ok(()));
        let dir = tmp("standin");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ygg-stand-in"), "").unwrap();
        let orig = std::env::var("PATH").unwrap_or_default();
        // SAFETY: serialized by TEST_PATH_LOCK
        unsafe { std::env::set_var("PATH", format!("{}:{orig}", dir.display())) };
        let ok = only_a_stand_in("ygg-stand-in");
        unsafe { std::env::set_var("PATH", orig) };
        cleanup(&dir);
        assert_eq!(ok, Ok(()));
    }

    /// run() end to end on a stand-in `agy` (a script replaying REAL output): the stdin line, the
    /// text joined with a paragraph after the tool, the conversation id kept; a signed-out run says so.
    #[tokio::test]
    async fn antigravity_run() {
        let dir = std::env::temp_dir().join(format!("ygg-agy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fx = Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/antigravity");
        let script = dir.join("agy");
        let put = |body: String| {
            std::fs::write(&script, body).unwrap();
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        let stdin_file = dir.join("stdin.json");
        put(format!("#!/bin/sh\necho \"$@\" > '{}/argv'\ncat > '{}'\ncat '{}'\n", dir.display(), stdin_file.display(), fx.join("tool-error.stream.jsonl").display()));
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let orig_path = std::env::var("PATH").unwrap_or_default();
        let path = format!("{}:{}", dir.display(), orig_path);
        // SAFETY: serialized by TEST_PATH_LOCK
        unsafe { std::env::set_var("PATH", path) };
        let mut seen = Vec::new();
        let out = run(Kind::Antigravity, Some("gemini-3.8-flash-low"), None, &dir, "check missing.txt", Some("be terse"), Attach::default(), "ses_test", std::future::pending::<()>, |e| seen.push(e.clone())).await.unwrap();
        assert_eq!(
            out.text,
            "I will check for the file in this directory.\n\nThe file [missing.txt](file:///home/user/.cache/tmp/agy-try/tooldir/missing.txt) could not be read because it does not exist."
        );
        assert_eq!(out.session.as_deref(), Some("e420cd9c-2b8b-4d5c-9b3a-80ab383516f3"));
        assert!(seen.contains(&Ev::Delta("\nThe file".into())), "the phone's stream gets the same paragraph break: {seen:?}");
        let sent: Value = serde_json::from_str(std::fs::read_to_string(&stdin_file).unwrap().trim_end()).unwrap();
        assert!(sent["event"] == "user" && sent["message"]["content"].as_str().unwrap().ends_with("</instructions>\n\ncheck missing.txt"));
        let argv = std::fs::read_to_string(dir.join("argv")).unwrap();
        assert!(argv.contains("--model gemini-3.8-flash-low") && !argv.contains("check missing"), "{argv}");

        put(format!("#!/bin/sh\ncat >/dev/null\ncat '{}'\ncat '{}' >&2\nexit 1\n", fx.join("signed-out.stream.jsonl").display(), fx.join("signed-out.stderr.txt").display()));
        let err = run(Kind::Antigravity, None, Some("c1"), &dir, "hi", None, Attach::default(), "ses_test", std::future::pending::<()>, |_| {}).await.err();
        assert_eq!(err.as_deref(), Some(ANTIGRAVITY_SIGNED_OUT));
        unsafe { std::env::set_var("PATH", orig_path) };
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// RN (eval 12-06): a harness's shell carried the live brain's YGG_DATA_DIR and YGG_LISTEN (a
    /// build session's `yggdrasil --version` booted on the live data) and its upstream key and
    /// tokens. run() starts the harness without any `YGG_*`; the rest of the env goes through.
    #[tokio::test]
    async fn a_harness_runs_without_the_brains_own_settings() {
        let dir = std::env::temp_dir().join(format!("ygg-harness-env-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("claude");
        std::fs::write(
            &script,
            format!("#!/bin/sh\ncat >/dev/null\nenv > '{}/env'\necho '{{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"OK\",\"session_id\":\"cc-env\"}}'\n", dir.display()),
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let _path_guard = TEST_PATH_LOCK.lock().await;
        let orig_path = std::env::var("PATH").unwrap_or_default();
        // SAFETY: serialized by TEST_PATH_LOCK; the probe names are this test's own
        unsafe {
            std::env::set_var("PATH", format!("{}:{}", dir.display(), orig_path));
            std::env::set_var("YGG_ENV_PROBE_DATA_DIR", "/live/data");
            std::env::set_var("YGG_ENV_PROBE_API_KEY", "sk-probe-secret");
            std::env::set_var("ENV_PROBE_PLAIN", "kept");
        }
        let out = run(Kind::Claude, None, None, &dir, "hi", None, Attach::default(), "ses_test", std::future::pending::<()>, |_| {}).await;
        unsafe {
            std::env::set_var("PATH", orig_path);
            for k in ["YGG_ENV_PROBE_DATA_DIR", "YGG_ENV_PROBE_API_KEY", "ENV_PROBE_PLAIN"] {
                std::env::remove_var(k);
            }
        }
        assert_eq!(out.unwrap().text, "OK");
        let env = std::fs::read_to_string(dir.join("env")).unwrap();
        let leaked: Vec<&str> = env.lines().filter(|l| l.starts_with("YGG_")).map(|l| l.split('=').next().unwrap_or(l)).collect();
        assert!(leaked.is_empty(), "the brain's settings reached the harness: {leaked:?}");
        assert!(env.lines().any(|l| l == "YGGDRASIL_SESSION_ID=ses_test"), "the shell knows its session (the deploy path's hold check): {env}");
        assert!(env.lines().any(|l| l == "ENV_PROBE_PLAIN=kept") && env.lines().any(|l| l.starts_with("PATH=")), "the rest goes through: {env}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quota_error_detection() {
        for yes in [
            "claude: You've hit your 5-hour limit · resets 11:30pm (Europe/Paris)",
            "claude: You've hit your weekly limit · resets Sun 9pm",
            "claude: You've hit your limit",
            "claude: Claude usage limit reached",
            "claude: Out of extra usage",
            "claude: Credit balance is too low",
            "antigravity: RESOURCE_EXHAUSTED: You have exhausted your capacity on this model.",
            "antigravity: quota exceeded for gemini-4-neon-high",
            "codex: insufficient_quota: You exceeded your current quota",
            "opencode: [1310][Weekly/Monthly Limit Exhausted.]",
            "claude exited exit status: 1: You've hit your 5-hour limit",
        ] {
            assert!(is_quota_error(yes), "expected quota error: {yes}");
        }
        for no in [
            "",
            ANTIGRAVITY_SIGNED_OUT,
            "Antigravity does not offer bad-model on this sign-in",
            "claude not runnable: No such file or directory",
            "claude exited exit status: 1: unknown flag --bogus",
            "this Claude Code conversation is open in a terminal right now",
            "claude: rate limit exceeded, retry in 2s",
            "antigravity: authentication failed or timed out",
        ] {
            assert!(!is_quota_error(no), "should not be quota error: {no}");
        }
    }
}
