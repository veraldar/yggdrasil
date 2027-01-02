//! The order of the roll-ups' summary calls (R1226-10, -11). The home brain's model runs on one Mac that also
//! serves the owner's own turns and voice: on 12-25 two summaries (184,211 and 144,888 tokens) ran at once and
//! the Mac refused MAIN's 25k-token turn on memory (#9112).
//! - one summary call at a time, over all sessions;
//! - an owner turn on the root's model stops the running call; it is sent again once his reply is out;
//! - a roll-up that failed waits longer after each failure (kept on disk: 16 deploys on one day must not
//!   start the count again);
//! - a roll-up stopped halfway keeps the parts it has (memory only).

use std::{
    collections::HashMap,
    future::Future,
    hash::{DefaultHasher, Hash, Hasher},
    path::Path,
    sync::{Arc, Mutex},
};

use serde_json::{Value, json};
use tokio::sync::watch;

use crate::gate::RunGate;

/// The wait after the first failure; it doubles with each one after it, up to `BACKOFF_MAX_MS`.
const BACKOFF_MS: u64 = 10 * 60_000;
const BACKOFF_MAX_MS: u64 = 3 * 3_600_000;
const BACKOFF_FILE: &str = "rollup-backoff.json";

/// Whose summary call this is: what stops it.
pub enum Caller {
    /// After a reply: every owner turn goes first. While it only waits for its turn it also gives up for
    /// anything queued behind this session's own run slot.
    AfterReply(Option<Arc<RunGate>>),
    /// Inside a run of this session: that run cannot go on without it, so only an owner turn of
    /// ANOTHER session goes first, and none when the run (or one behind it) is the owner's.
    InRun(String),
}

/// The parts of a roll-up done so far.
struct Progress {
    parts: usize,
    /// over the text of those parts
    hash: u64,
    summary: String,
}

#[derive(Default)]
pub struct RollGate {
    slot: tokio::sync::Mutex<()>,
    /// owner turns on the root's model, queued or running, by session
    owners: watch::Sender<HashMap<String, usize>>,
    progress: Mutex<HashMap<String, Progress>>,
    /// serializes the backoff file
    disk: Mutex<()>,
}

/// An owner turn on the root's model, from the moment it is sent until its reply is out.
pub struct OwnerTurn {
    gate: Arc<RollGate>,
    id: String,
}

impl Drop for OwnerTurn {
    fn drop(&mut self) {
        self.gate.owners.send_modify(|o| {
            if let Some(n) = o.get_mut(&self.id) {
                *n -= 1;
                if *n == 0 {
                    o.remove(&self.id);
                }
            }
        });
    }
}

fn hash_of(parts: &[String]) -> u64 {
    let mut h = DefaultHasher::new();
    parts.hash(&mut h);
    h.finish()
}

impl RollGate {
    pub fn owner_turn(self: &Arc<Self>, id: &str) -> OwnerTurn {
        self.owners.send_modify(|o| *o.entry(id.to_string()).or_default() += 1);
        OwnerTurn { gate: self.clone(), id: id.to_string() }
    }

    /// Runs one summary call. `None`: it gave up before the call, something waits for its session.
    pub async fn run<T, F: Future<Output = T>>(&self, caller: &Caller, call: impl Fn() -> F) -> Option<T> {
        let owner_first = |o: &HashMap<String, usize>| match caller {
            Caller::AfterReply(_) => !o.is_empty(),
            Caller::InRun(id) => !o.is_empty() && !o.contains_key(id),
        };
        loop {
            let turn = async {
                let _ = self.owners.subscribe().wait_for(|o| !owner_first(o)).await;
                self.slot.lock().await
            };
            let _slot = match caller {
                Caller::AfterReply(Some(g)) => tokio::select! {
                    biased;
                    s = turn => s,
                    _ = g.others_waiting() => return None,
                },
                _ => turn.await,
            };
            let mut owners = self.owners.subscribe();
            if owner_first(&owners.borrow_and_update()) {
                continue; // he wrote while this waited for the slot
            }
            tokio::select! {
                r = call() => return Some(r),
                _ = owners.wait_for(|o| owner_first(o)) => eprintln!("roll-up: a summary call stopped for an owner turn, it is sent again after it"),
            }
        }
    }

    /// The parts of `parts` already summarized by a roll-up of `key` that was stopped: how many, and their summary.
    pub fn resume(&self, key: &str, parts: &[String]) -> (usize, String) {
        let all = self.progress.lock().unwrap();
        match all.get(key) {
            Some(p) if p.parts <= parts.len() && p.hash == hash_of(&parts[..p.parts]) => (p.parts, p.summary.clone()),
            _ => (0, String::new()),
        }
    }

    pub fn keep(&self, key: &str, done: &[String], summary: &str) {
        let p = Progress { parts: done.len(), hash: hash_of(done), summary: summary.to_string() };
        self.progress.lock().unwrap().insert(key.to_string(), p);
    }

    /// A roll-up of `key` went through: its parts and its failures are forgotten.
    pub fn succeeded(&self, dir: &Path, key: &str) {
        self.progress.lock().unwrap().remove(key);
        self.edit(dir, |m| m.remove(key).is_some());
    }

    /// It failed: returns how many times in a row, and until when it waits.
    pub fn failed(&self, dir: &Path, key: &str, now: u64) -> (u64, u64) {
        let mut out = (1, now + BACKOFF_MS);
        self.edit(dir, |m| {
            let fails = m.get(key).and_then(|e| e["fails"].as_u64()).unwrap_or(0) + 1;
            out = (fails, now + (BACKOFF_MS << (fails - 1).min(10)).min(BACKOFF_MAX_MS));
            m.retain(|_, e| e["until"].as_u64().unwrap_or(0) + 7 * 86_400_000 > now); // sessions long gone
            m.insert(key.to_string(), json!({ "fails": fails, "until": out.1 }));
            true
        });
        out
    }

    /// `Some((failures, until))` while `key` still waits after a failure.
    pub fn waits(&self, dir: &Path, key: &str, now: u64) -> Option<(u64, u64)> {
        let _disk = self.disk.lock().unwrap();
        let e = &read(dir)[key];
        let until = e["until"].as_u64()?;
        (until > now).then(|| (e["fails"].as_u64().unwrap_or(1), until))
    }

    /// How many times in a row `key` has failed.
    pub fn fails(&self, dir: &Path, key: &str) -> u64 {
        let _disk = self.disk.lock().unwrap();
        read(dir)[key]["fails"].as_u64().unwrap_or(0)
    }

    fn edit(&self, dir: &Path, f: impl FnOnce(&mut serde_json::Map<String, Value>) -> bool) {
        let _disk = self.disk.lock().unwrap();
        let mut v = read(dir);
        if f(v.as_object_mut().unwrap())
            && let Err(e) = std::fs::write(dir.join(BACKOFF_FILE), v.to_string())
        {
            eprintln!("roll-up: could not write {BACKOFF_FILE}: {e}");
        }
    }
}

/// The backoff file; always an object (missing or broken: empty).
fn read(dir: &Path) -> Value {
    std::fs::read(dir.join(BACKOFF_FILE)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}))
}
