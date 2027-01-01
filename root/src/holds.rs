//! Holds (12-17, friction "status read as a go"): the take-back that works before a session reads
//! its mail. A message to a busy session queues behind its running turn, so a build or an
//! integrator could deploy before it read "HOLD". A hold is recorded here, at once, in
//! `<data>/holds.json`; it covers the held session and everything under it (and any session started
//! under it later), the [tree] card shows it, and the deploy path (`scripts/hub-units.sh release`
//! and `deploy`) asks `GET /holds?session=<id>` and refuses while one covers the caller.
//!
//! A tool shell learns its session from `YGGDRASIL_SESSION_ID` (harness children and the root
//! engine's bash tool set it; the brain's own `YGG_*` stay stripped). The owner's own shell has
//! none, so it is never held. A hold stops a misread order; it is not a sandbox.

use crate::Session;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The env var a session's shells carry (not `YGG_…`: those are stripped from every shell).
pub const SESSION_ENV: &str = "YGGDRASIL_SESSION_ID";
/// The env var that only says whose job a process is (R1228-3, `tree::background_jobs`): no hold is checked by it and no
/// test reads it, so it stays where a release's tests unset the session id. `scripts/heavy.sh` and `detach-job.sh` set it.
pub const JOB_ENV: &str = "YGG_JOB_SESSION";

#[derive(Clone, Debug, PartialEq)]
pub struct Hold {
    /// the held session
    pub id: String,
    /// who held it, as a label ("MAIN" for the coordinator)
    pub by: String,
    /// the session that held it: what "whose hold" is decided by, so a rename changes nothing (`None`: an older record)
    pub by_id: Option<String>,
    pub at: u64,
    pub reason: String,
}

impl Hold {
    /// The line a refused deploy prints.
    pub fn message(&self) -> String {
        format!("HELD by {} at {}: {}", self.by, crate::usage::short_time(self.at), self.reason)
    }

    pub fn to_json(&self) -> Value {
        let mut v = json!({ "id": self.id, "by": self.by, "at": self.at, "reason": self.reason });
        if let Some(b) = &self.by_id {
            v["by_id"] = json!(b);
        }
        v
    }
}

fn path(dir: &Path) -> PathBuf {
    dir.join("holds.json")
}

/// Serialises read-modify-write of the file inside this process.
static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Every hold on record (a missing or broken file holds nothing).
pub fn list(dir: &Path) -> Vec<Hold> {
    let Ok(text) = std::fs::read_to_string(path(dir)) else { return Vec::new() };
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    v["holds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|h| {
            Some(Hold {
                id: h["id"].as_str()?.to_string(),
                by: h["by"].as_str().unwrap_or("MAIN").to_string(),
                by_id: h["by_id"].as_str().map(String::from),
                at: h["at"].as_u64().unwrap_or(0),
                reason: h["reason"].as_str().unwrap_or_default().to_string(),
            })
        })
        .collect()
}

fn save(dir: &Path, holds: &[Hold]) -> std::io::Result<()> {
    let p = path(dir);
    let tmp = p.with_extension("json.tmp");
    let body = serde_json::to_vec_pretty(&json!({ "holds": holds.iter().map(Hold::to_json).collect::<Vec<_>>() })).map_err(std::io::Error::other)?;
    std::fs::write(&tmp, body)?;
    std::fs::rename(&tmp, &p)
}

/// Records a hold (a second hold on the same session replaces the first).
pub fn add(dir: &Path, hold: Hold) -> std::io::Result<()> {
    let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = list(dir);
    all.retain(|h| h.id != hold.id);
    all.push(hold);
    save(dir, &all)
}

/// Lifts the hold on `id`. Returns whether there was one.
pub fn release(dir: &Path, id: &str) -> std::io::Result<bool> {
    let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = list(dir);
    let n = all.len();
    all.retain(|h| h.id != id);
    if all.len() == n {
        return Ok(false);
    }
    save(dir, &all)?;
    Ok(true)
}

/// The hold on `id` itself.
pub fn on(dir: &Path, id: &str) -> Option<Hold> {
    list(dir).into_iter().find(|h| h.id == id)
}

/// The hold that covers `id`: one on the session itself or on any session above it.
pub fn covering(dir: &Path, sessions: &HashMap<String, Session>, id: &str) -> Option<Hold> {
    let all = list(dir);
    if all.is_empty() {
        return None;
    }
    let mut cur = id.to_string();
    let mut seen = std::collections::HashSet::new();
    loop {
        if let Some(h) = all.iter().find(|h| h.id == cur) {
            return Some(h.clone());
        }
        let parent = sessions.get(&cur).and_then(|s| s.info["parentID"].as_str().map(String::from))?;
        if !seen.insert(parent.clone()) {
            return None;
        }
        cur = parent;
    }
}

/// The body of `GET /holds[?session=<id>]`: every hold, and — with a session — whether one covers
/// it, with the line to print (`message`).
pub fn describe(dir: &Path, sessions: &HashMap<String, Session>, session: Option<&str>) -> Value {
    let mut out = json!({ "holds": list(dir).iter().map(Hold::to_json).collect::<Vec<_>>() });
    if let Some(sid) = session.filter(|s| !s.is_empty()) {
        match covering(dir, sessions, sid) {
            Some(h) => {
                out["held"] = json!(true);
                out["message"] = json!(h.message());
                out["hold"] = h.to_json();
            }
            None => out["held"] = json!(false),
        }
    }
    out
}

/// How long a deploy's marker counts (a deploy that died leaves its file behind; an hour is far
/// beyond any switch + health check).
const DEPLOYING_FRESH_MS: u64 = 30 * 60_000;

/// `<data>/deploying`: scripts/hub-units.sh deploy holds this file from the switch to the end of its
/// health check (and its rollback). A hold does not cut a turn while it stands: the deploy's own
/// auto-rollback stays in charge. Returns its content (the release id) while it is fresh.
pub fn deploying(dir: &Path) -> Option<String> {
    let p = dir.join("deploying");
    let age = std::fs::metadata(&p).ok()?.modified().ok()?.elapsed().ok()?;
    if age.as_millis() as u64 > DEPLOYING_FRESH_MS {
        return None;
    }
    Some(std::fs::read_to_string(&p).unwrap_or_default().trim().to_string())
}
