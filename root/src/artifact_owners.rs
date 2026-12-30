//! Whose artifact is it (R1227-33): every file is listed under ONE root.
//!
//! A root lists what lies in its folders, and the same page often lies in two: a lab session puts its page in the
//! lab's folder and a copy in home's, so its link opens while the lab is off; a home page is copied to the lab that
//! works on it. The folders stay as they are — a link to a copy still opens — but a copy is not the root's own:
//!
//! - the same file (name and content) on two roots belongs to the root that had it FIRST (the earlier write; the very
//!   same time, a copy that kept it, is the joined root's). The other root's list leaves it out;
//! - `.roots.json` in an artifacts folder, `{"page.html": "<root>"}`, says whose a file there is when the times say it
//!   wrong (a lab session that wrote into home's folder first). It counts only while that root has a file of that name;
//! - the same name with other content is two files: each root keeps its own. Nothing is ever in no list.
//!
//! The other roots' lists are the snapshots' (`data/roots/<name>.json`): a root that is off still has its files.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex, atomic::Ordering};
use std::time::Duration;

use axum::{
    Json,
    extract::State,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

use crate::{AppState, files, now_ms, peers, roots};

/// The lists are asked for again: when this root's folders changed since (at most this often)…
const NEW_FILE_MS: u64 = 5_000;
/// …and otherwise this often.
const OLD_MS: u64 = 120_000;
/// How long an answer waits for the roots that are slow to give their list.
const WAIT: Duration = Duration::from_millis(2_500);

/// What lies on one root.
struct Shelf {
    root: String,
    home: bool,
    rows: Vec<Value>,
}

/// A file left out of `at`'s list: it is `owner`'s.
#[derive(Debug, PartialEq)]
struct Copy {
    at: String,
    name: String,
    owner: String,
}

fn same_content(a: &Value, b: &Value) -> bool {
    // a root from before `?sum=` gives no sha256: the same name and size, to the byte
    a["size"] == b["size"] && (a["sha256"].is_null() || b["sha256"].is_null() || a["sha256"] == b["sha256"])
}

/// Takes every copy off the shelves and names it. `said`: `me`'s `.roots.json`, file → root.
fn settle(shelves: &mut [Shelf], me: &str, said: &HashMap<String, String>) -> Vec<Copy> {
    let mut held: HashMap<&str, Vec<(usize, usize)>> = HashMap::new();
    for (s, shelf) in shelves.iter().enumerate() {
        for (r, row) in shelf.rows.iter().enumerate() {
            held.entry(row["name"].as_str().unwrap_or_default()).or_default().push((s, r));
        }
    }
    let mut copies = Vec::new();
    let mut out: Vec<HashSet<usize>> = shelves.iter().map(|_| HashSet::new()).collect();
    for (name, mut at) in held.into_iter().filter(|(_, at)| at.len() > 1) {
        let says = said.get(name);
        at.sort_by_key(|&(s, r)| {
            let shelf = &shelves[s];
            (says != Some(&shelf.root), shelf.rows[r]["mtime"].as_u64().unwrap_or(0), shelf.home, &shelf.root)
        });
        let mut own: Vec<(usize, usize)> = Vec::new();
        for (s, r) in at {
            let (root, row) = (&shelves[s].root, &shelves[s].rows[r]);
            let of = own.iter().find(|&&(o, q)| same_content(row, &shelves[o].rows[q]) || (root == me && says == Some(&shelves[o].root)));
            match of {
                Some(&(o, _)) => {
                    copies.push(Copy { at: root.clone(), name: name.to_string(), owner: shelves[o].root.clone() });
                    out[s].insert(r);
                }
                None => own.push((s, r)),
            }
        }
    }
    for (shelf, out) in shelves.iter_mut().zip(out) {
        let mut r = 0;
        shelf.rows.retain(|_| {
            r += 1;
            !out.contains(&(r - 1))
        });
    }
    copies
}

/// The `.roots.json` of this root's artifact folders.
pub(crate) fn said(st: &AppState) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for dir in files::artifact_dirs(st, None) {
        let path = dir.join(".roots.json");
        let Ok(raw) = std::fs::read(&path) else { continue };
        match serde_json::from_slice::<HashMap<String, String>>(&raw) {
            Ok(m) => out.extend(m.into_iter().map(|(file, root)| (file, st.config.peers.canon(&root)))),
            Err(e) => eprintln!("artifacts: {} is not read: {e}", path.display()),
        }
    }
    out
}

/// Every root's shelf as last known, this root's first; the copies are off them, and named.
fn settled(st: &AppState) -> (Vec<Shelf>, Vec<Copy>) {
    let p = &st.config.peers;
    let home = p.home_id();
    let mut shelves = vec![Shelf { root: p.me.clone(), home: p.is_home_root(), rows: vec![] }];
    for (name, snap) in p.snapshots.lock().unwrap().iter() {
        if let Some(rows) = snap["artifacts"].as_array().filter(|_| *name != p.me) {
            shelves.push(Shelf { root: name.clone(), home: home.as_ref() == Some(name) || p.is_home(name), rows: rows.clone() });
        }
    }
    let elsewhere: HashSet<(&str, u64)> = shelves.iter().flat_map(|s| &s.rows).map(|r| name_size(r)).collect();
    let mut mine = files::artifact_files(st);
    for (path, row) in mine.iter_mut() {
        if elsewhere.contains(&name_size(row)) {
            files::add_sha(path, row);
        }
    }
    drop(elsewhere);
    shelves[0].rows = mine.into_iter().map(|(_, row)| row).collect();
    let copies = settle(&mut shelves, &p.me, &said(st));
    (shelves, copies)
}

/// The names that are a `roots` root's own and in no other shelf: what an incognito root's copies
/// here must not be named by (perms.rs).
pub(crate) fn only_of(st: &AppState, roots: &HashSet<String>) -> HashSet<String> {
    let (shelves, _) = settled(st);
    let elsewhere: HashSet<&str> = shelves.iter().filter(|s| !roots.contains(&s.root)).flat_map(|s| &s.rows).filter_map(|r| r["name"].as_str()).collect();
    shelves.iter().filter(|s| roots.contains(&s.root)).flat_map(|s| &s.rows).filter_map(|r| r["name"].as_str()).filter(|n| !elsewhere.contains(n)).map(str::to_string).collect()
}

fn name_size(row: &Value) -> (&str, u64) {
    (row["name"].as_str().unwrap_or_default(), row["size"].as_u64().unwrap_or(0))
}

async fn blocking<T: Send + Default + 'static>(st: &AppState, f: impl FnOnce(&AppState) -> T + Send + 'static) -> T {
    let st = st.clone();
    tokio::task::spawn_blocking(move || f(&st)).await.unwrap_or_default()
}

/// The files of `root` as last known, newest first, without the copies.
pub async fn of_root(st: &AppState, root: &str) -> Vec<Value> {
    let root = root.to_string();
    blocking(st, move |st| settled(st).0.into_iter().find(|s| s.root == root).map(|s| s.rows).unwrap_or_default()).await
}

/// Asks `root` for its list and keeps it in its snapshot; false: no answer. A row whose name and size another root has
/// too gets its content's sha256: kept from the last time, else asked for.
pub async fn refresh(st: &AppState, root: &str) -> bool {
    // the app's own list: asked for the owner (perms.rs), and filtered for anybody else at the answer
    let Ok(Value::Array(mut rows)) = crate::perms::as_owner(peers::call(st, root, "GET", "/file/artifacts", None, 8)).await else { return false };
    let mut known: HashMap<(String, u64, u64), Value> = HashMap::new();
    let mut elsewhere: HashSet<(String, u64)> = HashSet::new();
    let key = |r: &Value| (r["name"].as_str().unwrap_or_default().to_string(), r["size"].as_u64().unwrap_or(0));
    for (name, snap) in st.config.peers.snapshots.lock().unwrap().iter() {
        for r in snap["artifacts"].as_array().into_iter().flatten() {
            let (n, size) = key(r);
            if name != root {
                elsewhere.insert((n, size));
            } else if r["sha256"].is_string() {
                known.insert((n, size, r["mtime"].as_u64().unwrap_or(0)), r["sha256"].clone());
            }
        }
    }
    elsewhere.extend(blocking(st, |st| files::artifact_files(st)).await.iter().map(|(_, r)| key(r)));
    let mut ask = Vec::new();
    for r in rows.iter_mut() {
        let (n, size) = key(r);
        if let Some(sha) = known.get(&(n.clone(), size, r["mtime"].as_u64().unwrap_or(0))) {
            r["sha256"] = sha.clone();
        } else if elsewhere.contains(&(n.clone(), size)) && files::safe_artifact_name(&n) {
            ask.push(n);
        }
    }
    // names are [A-Za-z0-9._-]: they need no escaping. In parts, so the address stays short
    for part in ask.chunks(100) {
        let path = format!("/file/artifacts?sum={}", part.join(","));
        let Ok(Value::Array(summed)) = crate::perms::as_owner(peers::call(st, root, "GET", &path, None, 8)).await else { break };
        for s in summed.iter().filter(|s| s["sha256"].is_string()) {
            if let Some(r) = rows.iter_mut().find(|r| r["name"] == s["name"] && r["size"] == s["size"] && r["mtime"] == s["mtime"]) {
                r["sha256"] = s["sha256"].clone();
            }
        }
    }
    roots::update_snapshot(st, root, |snap| snap["artifacts"] = Value::Array(rows));
    true
}

/// Asks every root for its list, waiting [`WAIT`] at most; the slow ones' answers still land in their snapshots.
/// The roots that answered in time.
async fn refresh_all(st: &AppState) -> HashSet<String> {
    st.config.peers.artifacts_at.store(now_ms(), Ordering::Relaxed);
    let answered: Arc<Mutex<HashSet<String>>> = Arc::default();
    let (st, out) = (st.clone(), answered.clone());
    let all = tokio::spawn(async move {
        let names = st.config.peers.names();
        futures::future::join_all(names.iter().map(async |n| {
            if refresh(&st, n).await {
                out.lock().unwrap().insert(n.clone());
            }
        }))
        .await;
    });
    let _ = tokio::time::timeout(WAIT, all).await;
    answered.lock().unwrap().clone()
}

/// `GET /artifacts` — every root's artifacts, this root's first, each file under the one root it belongs to:
/// `{root, roots: [{root, label, reachable, artifacts}], copies}` (`copies`: as `GET /artifacts/copies`).
pub async fn get_all(State(st): State<AppState>) -> Response {
    // another root gets this one's own files: no other root is asked for it (nor read from the copy
    // here, taken with the owner's rights)
    let peer = crate::perms::current().is_peer();
    let answered = if peer { Default::default() } else { refresh_all(&st).await };
    let (mut shelves, copies) = blocking(&st, |st| {
        let (s, c) = settled(st);
        (s, copies_here(st, c))
    })
    .await;
    let health: HashMap<String, bool> =
        roots::health(&st).iter().filter_map(|h| Some((h["name"].as_str()?.to_string(), h["reachable"] == true))).collect();
    let p = &st.config.peers;
    if peer {
        shelves.retain(|s| s.root == p.me);
    }
    // an incognito root's files are not shown to anybody but the owner from the copy kept here
    let who = crate::perms::current();
    let hidden = if who.is_owner() { Default::default() } else { crate::perms::hidden_roots(&st, crate::perms::Kind::Artifacts) };
    let copies: HashMap<String, String> = copies.into_iter().filter(|(_, owner)| !hidden.contains(owner)).collect();
    let list: Vec<Value> = shelves
        .into_iter()
        .map(|mut s| {
            if hidden.contains(&s.root) {
                s.rows.clear();
            }
            let inc = if s.root == p.me { crate::perms::incognito(&st) } else { crate::perms::peer_incognito(&st, &s.root) };
            // the health poll may not have met a root yet that has just answered here
            let reachable = s.root == p.me || answered.contains(&s.root) || health.get(&s.root) == Some(&true);
            json!({ "root": s.root, "label": p.label(&s.root), "reachable": reachable, "incognito": inc, "artifacts": s.rows })
        })
        .collect();
    Json(json!({ "root": p.me, "roots": list, "copies": copies })).into_response()
}

/// This root's files that are another root's: `{file: root}`.
fn copies_here(st: &AppState, copies: Vec<Copy>) -> HashMap<String, String> {
    copies.into_iter().filter(|c| c.at == st.config.peers.me).map(|c| (c.name, c.owner)).collect()
}

/// The files in this root's folders that are known to be a root's other than this one and `who` (another
/// root): a copy of a third root's page is not handed on.
pub(crate) fn thirds(st: &AppState, who: &crate::perms::Who) -> HashSet<String> {
    use crate::perms::Who;
    let p = &st.config.peers;
    let callers = |owner: &str| match who {
        Who::Root(Some(n)) => p.canon(n) == owner,
        Who::Home(id) => p.is_home(owner) || p.home_id().as_deref() == Some(owner) || id.as_deref().is_some_and(|i| p.canon(i) == owner),
        _ => false,
    };
    let copies = settled(st).1;
    copies_here(st, copies).into_iter().filter(|(_, owner)| !callers(owner)).map(|(name, _)| name).collect()
}

/// Changes with any file of this root's folders: a copy may keep an old time (`cp -p`), so the newest one says nothing.
fn folder_mark(st: &AppState) -> u64 {
    let mut rows: Vec<String> = files::artifact_files(st).into_iter().map(|(_, r)| r.to_string()).collect();
    rows.sort();
    let mut h = std::hash::DefaultHasher::new();
    rows.hash(&mut h);
    h.finish()
}

/// `GET /artifacts/copies` — `{root, label, copies: {file: root}}`: what lies in this root's folders and is another
/// root's. The app lists this root's folder itself and leaves these out. Answered from what is known; when the folder
/// changed, the roots are asked first, so a copy does not show for a moment.
pub async fn get_copies(State(st): State<AppState>) -> Response {
    let p = &st.config.peers;
    let copies = if p.names().is_empty() {
        HashMap::new()
    } else {
        let mine = blocking(&st, folder_mark).await;
        let now = now_ms();
        let ago = now.saturating_sub(p.artifacts_at.load(Ordering::Relaxed));
        if crate::perms::current().is_peer() {
            // what is known: nobody is asked for another root
        } else if mine != p.artifacts_mark.load(Ordering::Relaxed) && ago > NEW_FILE_MS {
            p.artifacts_mark.store(mine, Ordering::Relaxed);
            refresh_all(&st).await;
        } else if ago > OLD_MS {
            p.artifacts_at.store(now, Ordering::Relaxed);
            let st = st.clone();
            tokio::spawn(async move { refresh_all(&st).await; });
        }
        blocking(&st, |st| {
            let c = settled(st).1;
            copies_here(st, c)
        })
        .await
    };
    let who = crate::perms::current();
    let hidden = if who.is_owner() { Default::default() } else { crate::perms::hidden_roots(&st, crate::perms::Kind::Artifacts) };
    let copies: HashMap<String, String> = copies.into_iter().filter(|(_, owner)| !hidden.contains(owner)).collect();
    Json(json!({ "root": p.me, "label": p.label(&p.me), "copies": copies })).into_response()
}

#[cfg(test)]
#[path = "artifact_owners_1227_tests.rs"]
mod tests;
