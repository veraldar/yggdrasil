//! Run lines: the facts a skin draws from that the phone did not get before (ygg-skin/1 §3.1 `caps`).
//!
//! The per-session run-events stream the page reads (`/api/run-events`) is made by the APP from this
//! brain's `/event` bus (`branch/lib/oc-watchdog.ts`), so the brain says its lines on the bus:
//!
//! ```text
//! {"type":"run.line","properties":{"sid":"ses_…","line":"tree|{\"subs\":2,\"needs\":1}"}}
//! ```
//!
//! and the app writes `data: <line>` into the stream of session `sid`. The key is `sid`, never
//! `sessionID`: the watchdog reads any `"sessionID"` in an event as proof that run is alive.
//! The lines (a page that does not know one ignores it):
//! - `tree|{"subs":N,"needs":M}` to the root's own `[MAIN]` when the sub-sessions working under it, or
//!   the cards asking the owner, change (a sub-session starts, ends, asks);
//! - `file|in|<name>` to a session when an owner message with a file part is stored;
//! - `file|out|<name>` to `[MAIN]` when an artifact appears or changes in this root's artifact folders
//!   (a watch: the harness engines write their files themselves, the brain only sees the folder);
//! - `error|<one line>` to a session when its run failed (every `error` the brain publishes).

use std::{collections::HashMap, path::PathBuf, sync::Mutex, time::Duration};

use serde_json::{Value, json};

use crate::{AppState, tree};

pub const EVENT: &str = "run.line";

/// Says one line for session `sid`'s run-events stream. Not journaled: nobody follows it on another root.
pub fn say(st: &AppState, sid: &str, line: &str) {
    let _ = st.bus.send(json!({ "type": EVENT, "properties": { "sid": sid, "line": line } }));
}

fn one_line(s: &str, max: usize) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    flat.chars().take(max).collect()
}

/// `(MAIN's id, sub-sessions at work under it, cards asking the owner)`. At work = a run in flight, or a
/// card that says working (tree.rs `gather`: the same count the wake uses). Asking = a card holding a
/// question for the owner (`tree::holds_question`), on any open session of this root but MAIN itself.
pub fn counts_of(st: &AppState) -> Option<(String, usize, usize)> {
    let sessions = st.sessions.lock().unwrap();
    let main = crate::roots::main_in(&sessions)?;
    let running = st.running.lock().unwrap();
    let open = |s: &crate::Session| s.info["archived"] != true;
    let subs = tree::descendants(&sessions, &main)
        .iter()
        .filter(|d| sessions.get(d.as_str()).is_some_and(|s| open(s) && (running.contains_key(d.as_str()) || s.info["card"]["status"] == "working")))
        .count();
    let needs = sessions.iter().filter(|(id, s)| **id != main && open(s) && tree::holds_question(s)).count();
    Some((main, subs, needs))
}

/// What `GET /root` says: `{main, subs, needs}` — a page that opens now reads the counts, then follows the lines.
pub fn main_counts(st: &AppState) -> Value {
    match counts_of(st) {
        Some((main, subs, needs)) => json!({ "main": main, "subs": subs, "needs": needs }),
        None => json!({ "main": null, "subs": 0, "needs": 0 }),
    }
}

#[derive(Default)]
struct Watch {
    pending: bool,
    /// what the last `tree|` line said: (main, subs, needs)
    last: Option<(String, usize, usize)>,
}

/// One entry per brain (its data dir): tests run several brains in one process.
static WATCH: Mutex<Option<HashMap<PathBuf, Watch>>> = Mutex::new(None);

fn with_watch<R>(st: &AppState, f: impl FnOnce(&mut Watch) -> R) -> R {
    let mut g = WATCH.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new).entry(st.data_dir.as_ref().clone()).or_default())
}

/// The tree may have changed: look again shortly (one look for a burst of events), say what moved.
pub fn tree_may_have_changed(st: &AppState) {
    let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
    if with_watch(st, |w| std::mem::replace(&mut w.pending, true)) {
        return;
    }
    let st = st.clone();
    rt.spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        with_watch(&st, |w| w.pending = false);
        flush_tree(&st);
    });
}

/// Says `tree|…` to MAIN when its counts differ from the last line said.
pub fn flush_tree(st: &AppState) {
    let Some((main, subs, needs)) = counts_of(st) else { return };
    let changed = with_watch(st, |w| {
        let before = w.last.as_ref().map_or((None, 0, 0), |(m, s, n)| (Some(m.as_str()), *s, *n));
        let moved = before != (Some(main.as_str()), subs, needs) && !(before.0.is_none() && subs == 0 && needs == 0);
        if moved {
            w.last = Some((main.clone(), subs, needs));
        }
        moved
    });
    if changed {
        say(st, &main, &format!("tree|{}", json!({ "subs": subs, "needs": needs })));
    }
}

/// Called by `publish` for every bus event this brain makes.
pub fn on_publish(st: &AppState, kind: &str, props: &Value) {
    match kind {
        "error" => {
            if let Some(sid) = props["sessionID"].as_str() {
                let why = props["error"].as_str().unwrap_or("the reply failed");
                say(st, sid, &format!("error|{}", one_line(why, 300)));
            }
        }
        "tree.updated" | "session.status" | "session.idle" | "session.updated" | "session.created" | "session.deleted" => tree_may_have_changed(st),
        _ => {}
    }
}

/// `file|in|<name>` for each file an owner message carries (not a session's, a peer's, a script's or an internal turn).
pub fn file_in(st: &AppState, sid: &str, parts: &Value, from_owner: bool) {
    if !from_owner {
        return;
    }
    for p in parts.as_array().into_iter().flatten().filter(|p| p["type"] == "file") {
        let name = p["filename"].as_str().filter(|n| !n.trim().is_empty()).unwrap_or("file");
        say(st, sid, &format!("file|in|{}", one_line(name, 120)));
    }
}

/// Names of artifacts new or changed since `seen` (updated); the first call only learns the folder.
pub fn new_artifacts(list: &[Value], seen: &mut Option<HashMap<String, u64>>) -> Vec<String> {
    let now: HashMap<String, u64> = list.iter().filter_map(|a| Some((a["name"].as_str()?.to_string(), a["mtime"].as_u64().unwrap_or(0)))).collect();
    let fresh = match seen {
        Some(before) => {
            let mut names: Vec<(&String, &u64)> = now.iter().filter(|(n, m)| before.get(*n).is_none_or(|b| *m > b)).collect();
            names.sort_by_key(|(_, m)| **m);
            names.into_iter().map(|(n, _)| n.clone()).collect()
        }
        None => Vec::new(),
    };
    *seen = Some(now);
    fresh
}

/// Watches the artifact folders (every 3 s) and says `file|out|<name>` to MAIN for what appears.
pub async fn watch_artifacts(st: AppState) {
    let mut seen: Option<HashMap<String, u64>> = None;
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let st2 = st.clone();
        let Ok(list) = tokio::task::spawn_blocking(move || crate::files::local_artifacts(&st2)).await else { continue };
        let fresh = new_artifacts(&list, &mut seen);
        if fresh.is_empty() {
            continue;
        }
        let Some(main) = crate::roots::local_main(&st) else { continue };
        for name in fresh.iter().take(5) {
            say(&st, &main, &format!("file|out|{}", one_line(name, 120)));
        }
    }
}
