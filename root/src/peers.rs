//! Roots (root-coord, 11-12): several yggdrasil roots — on one machine or many — work as one
//! tree. A peer is just another root's HTTP API, reached over whatever private line carries it
//! (the trunk: tailnet today, an SSH or `trunk` line to the VPS). Nothing here knows the
//! transport; a peer is `name=url`.
//!
//! - A session started on a peer is a PROXY here (`info.remote = {root, id}`) under the asking
//!   session; the real one lives on the peer with `info.report_to = {root, session}`.
//! - The peer digests its own turns (it has the facts) and POSTs the event to `/tree/report` on
//!   the asking root, which cards the proxy and delivers to its parent like any local report.
//! - Talking to a proxy (tree tools or the phone) forwards to the peer; reading it reads there.
//! - `GET /root` describes a root (models + tiers, profiles, hardware, load, note), so the
//!   coordinator can place work where the hardware fits; peers are polled every 30 s.
//!
//! Env: YGG_ROOT_NAME (default: hostname) · YGG_PEERS `name=url,…` · YGG_PEER_TOKEN shared
//! secret (sent as `x-ygg-peer`, required on `/tree/report` when set) · YGG_ROOT_NOTE free text.
//!
//! Per-root peer tokens (trunk v1, spec §3.5 X9 — P6 changes only where the accepted token set
//! comes from): each root's YGG_PEER_TOKEN is its OWN token, and the YGG_PEERS_FROM list (the
//! local WireGuard node's `/_wg/_roots`, filled from the trunk's signed directory) names every
//! other root's `peer_token_sha256`. A call is accepted when sha256(`x-ygg-peer`) equals the hash
//! of the root its WireGuard door names (`x-ygg-from`); the shared-token rule stays for a tree that
//! has none (v0.9). A root the list stops naming loses its hash at once.
//!
//! Learned peers (roots-learn, 11-13): with YGG_PEERS_FROM=<url> (the hub's bridge:
//! `http://127.0.0.1:<bridge http>/_roots`, answering `[{"id","since"}]` for the roots linked to
//! the trunk right now), the watch loop reads that list every few seconds and adds a peer per
//! linked root: name = its id, url = YGG_PEERS_VIA with `{id}` replaced (default
//! `<scheme://host:port of YGG_PEERS_FROM>/_root/{id}`, the switchboard). Static YGG_PEERS win a
//! name clash; this root's own name is never added. A root the list stops naming (revoked, removed)
//! is dropped from the peers; its proxies stay. A call naming a root not known yet reads the list
//! once first.
//!
//! The whole tree (p3, 11-19): every root has its own MAIN (YGG_ROOT_MAIN=1 makes it at start on a
//! root that runs no app); `GET /root` names it, and every root keeps one proxy of each peer's MAIN
//! (roots.rs). YGG_HOME_ROOT names the root the phone enters through: work placed between two other
//! roots is told there. Work passed between roots carries a hop count; past MAX_HOPS it is refused.

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::Duration,
};

use serde_json::{Value, json};

use crate::{AppState, now_ms};

pub struct Peers {
    pub me: String,
    /// the static peers (YGG_PEERS); they win a name clash with a learned one
    pub list: Vec<(String, String)>,
    /// peers learned from YGG_PEERS_FROM, in the order they were first seen; never forgotten
    pub learned: Mutex<Vec<(String, String)>>,
    /// YGG_PEERS_FROM: where the linked roots are listed (`[{"id":…}]`); None = learn nothing
    pub from: Option<String>,
    /// YGG_PEERS_VIA: a learned root's url, `{id}` = its id
    pub via: String,
    pub token: Option<String>,
    pub note: String,
    /// name → (fetched ms, GET /root body)
    pub seen: Mutex<HashMap<String, (u64, Value)>>,
    /// YGG_HOME_ROOT: the root the phone enters through (None = this one, or unknown)
    pub home: Option<String>,
    /// YGG_ROOT_MAIN=1: this brain makes its own `[MAIN]` at start (a joined root runs no app)
    pub own_main: bool,
    /// roots removed on purpose (`DELETE /root/peers/{name}`): never a peer again in this process
    pub removed: Mutex<HashSet<String>>,
    /// name → when a call to it last failed to reach it: off at once, not 3 minutes later
    pub failed: Mutex<HashMap<String, u64>>,
    /// name → lists in a row the learned root was missing from (`forget_unlisted`)
    pub absent: Mutex<HashMap<String, u32>>,
    /// the roots the owner approved with "Same as the home root": they may ask this root for its
    /// model settings (roots.rs `get_model`; kept in the data dir)
    pub shares: Mutex<HashSet<String>>,
    /// this root's own visual world and revision (kept in `data/root.json`)
    pub look: Mutex<(String, u64)>,
    /// this root's own skin choice `{id, sha256, look}` (null = none) and revision (`data/skin.json`)
    pub skin: Mutex<(Value, u64)>,
    /// the theme each skin keeps on this root, `{"<skin id>": "<theme id>" | null}` (`data/root.json` `skin_themes`); yggdrasil's is the world (`look`)
    pub skin_themes: Mutex<Value>,
    /// the voice this root speaks with, `{en?, fr?}` (`{}` = home's) and its revision (`data/voice.json`, voice.rs)
    pub voice: Mutex<(Value, u64)>,
    /// last-known snapshot of each peer (loaded from & persisted to `data/roots/<name>.json`)
    pub snapshots: Mutex<HashMap<String, Value>>,
    /// when every root's artifact list was last asked for (artifact_owners.rs)
    pub artifacts_at: std::sync::atomic::AtomicU64,
    /// this root's artifact folders as they were then
    pub artifacts_mark: std::sync::atomic::AtomicU64,
    /// trunk v1: root id → sha256 hex of that root's own peer token (from YGG_PEERS_FROM)
    pub root_tokens: Mutex<HashMap<String, String>>,
    /// root id → the name the owner sees and types (the trunk directory's `name`, read from
    /// YGG_PEERS_FROM); only roots whose name differs from their id. The id stays the key everywhere.
    pub labels: Mutex<HashMap<String, String>>,
    /// this brain's look at its machine, and how long each root has not answered (load.rs)
    pub load: crate::load::Watch,
    /// (root, sha256): stored files a call of ours named to that root — it may fetch them however
    /// closed this root is (a report's attachments still arrive: perms.rs)
    /// Oldest first, at most SENT_KEPT; kept in `sent_path` over a restart.
    pub sent: Mutex<Vec<(String, String)>>,
    /// `data/sent-files.json` (roots.rs `load_snapshots`; unset in a test without a data folder)
    pub sent_path: std::sync::OnceLock<std::path::PathBuf>,
    /// refusals already in the log (perms::log_again)
    pub refused: crate::perms::Refused,
    /// refusals already said to MAIN (perms::tell)
    pub told: crate::perms::Told,
    /// a joined root told no home (no YGG_HOME_ROOT): the first one it learnt (`data/home-root`, roots.rs)
    pub learnt_home: Mutex<Option<String>>,
    /// home by the trunk's signed directory (`home: true` in the YGG_PEERS_FROM list; None: an older node)
    pub named_home: Mutex<Option<String>>,
    /// removed roots, as they last said they were closed: what is left of them here stays as hidden
    /// (`data/removed-hidden.json`, roots.rs)
    pub gone: Mutex<HashMap<String, Value>>,
}

/// Work passed from root to root more often than this is refused (L6): two MAINs can never hand
/// the same job back and forth.
pub const MAX_HOPS: u64 = 2;

/// `name=url,…` → pairs (names and urls trimmed, a trailing `/` dropped, empty halves skipped).
pub fn parse_peers(s: &str) -> Vec<(String, String)> {
    s.split(',')
        .filter_map(|p| p.split_once('=').map(|(n, u)| (n.trim().to_string(), u.trim().trim_end_matches('/').to_string())))
        .filter(|(n, u)| !n.is_empty() && !u.is_empty())
        .collect()
}

/// `scheme://host[:port]` of a URL (None when it is not one).
pub fn origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.trim().split_once("://")?;
    let host = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    (!scheme.is_empty() && scheme.bytes().all(|b| b.is_ascii_alphabetic()) && !host.is_empty()).then(|| format!("{scheme}://{host}"))
}

/// A root id the trunk could hand out (its own `valid_root_id`): it becomes a peer name and a
/// url segment, so nothing else is taken.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// id → name for the roots a YGG_PEERS_FROM answer names differently (`[{"id","name"}]`, the wg door's
/// list): a name that is empty, long, holds a control character, or only repeats the id is no label.
pub fn root_labels(v: &Value) -> HashMap<String, String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let id = r["id"].as_str().filter(|id| valid_id(id))?;
            let name = r["name"].as_str()?.trim();
            (!name.is_empty() && name.chars().count() <= 64 && !name.chars().any(char::is_control) && name != id).then(|| (id.to_string(), name.to_string()))
        })
        .collect()
}

/// The ids in a YGG_PEERS_FROM answer (`[{"id":…,"since":…}]`); anything else in it is ignored.
pub fn linked_ids(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|r| r["id"].as_str()).filter(|id| valid_id(id)).map(str::to_string).collect()
}

/// Adds every linked root not known yet to `learned` (never `me`, never a static name); returns
/// the names it added. See `forget_unlisted` for the other half.
pub fn merge(statics: &[(String, String)], learned: &mut Vec<(String, String)>, me: &str, via: &str, ids: &[String]) -> Vec<String> {
    let mut added = vec![];
    for id in ids {
        if id == me || statics.iter().any(|(n, _)| n == id) || learned.iter().any(|(n, _)| n == id) {
            continue;
        }
        learned.push((id.clone(), via.replace("{id}", id).trim_end_matches('/').to_string()));
        added.push(id.clone());
    }
    added
}

/// Lists in a row a learned root may be missing from before it is forgotten (a link that blips,
/// a trunk restarting, is not a removal).
pub const FORGET_AFTER: u32 = 3;

/// Drops the learned roots the list has stopped naming (revoked or removed on the hub: missing
/// from FORGET_AFTER lists in a row; `absent` counts) and the ones removed here; returns their
/// names. An empty list forgets nothing. Their proxies are kept: a root that comes back works again.
pub fn forget_unlisted(learned: &mut Vec<(String, String)>, ids: &[String], removed: &HashSet<String>, absent: &mut HashMap<String, u32>) -> Vec<String> {
    let mut gone = vec![];
    learned.retain(|(n, _)| {
        let keep = if removed.contains(n) {
            false
        } else if ids.is_empty() || ids.contains(n) {
            absent.remove(n);
            true
        } else {
            let k = absent.entry(n.clone()).or_insert(0);
            *k += 1;
            *k < FORGET_AFTER
        };
        if !keep {
            absent.remove(n);
            gone.push(n.clone());
        }
        keep
    });
    gone
}

/// How many (root, hash) sends are remembered: the oldest go first.
pub const SENT_KEPT: usize = 2000;

impl Peers {
    pub fn load() -> Peers {
        let host = std::fs::read_to_string("/etc/hostname").map(|h| h.trim().to_string()).unwrap_or_else(|_| "root".into());
        let env = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let me = env("YGG_ROOT_NAME").unwrap_or(host);
        let mut p = Peers::new(me, &env("YGG_PEERS").unwrap_or_default(), env("YGG_PEERS_FROM"), env("YGG_PEERS_VIA"), env("YGG_PEER_TOKEN"), env("YGG_ROOT_NOTE").unwrap_or_default());
        p.home = env("YGG_HOME_ROOT").map(|h| h.trim().to_string()).filter(|h| valid_id(h) && *h != p.me);
        p.own_main = env("YGG_ROOT_MAIN").is_some_and(|v| v.trim() == "1");
        p
    }

    pub fn new(me: String, peers: &str, from: Option<String>, via: Option<String>, token: Option<String>, note: String) -> Peers {
        let from = from.map(|f| f.trim().to_string()).filter(|f| {
            let ok = origin(f).is_some();
            if !ok {
                eprintln!("peers: YGG_PEERS_FROM={f:?} is not a URL — learning no peers");
            }
            ok
        });
        let fallback = from.as_deref().and_then(origin).map(|o| format!("{o}/_root/{{id}}")).unwrap_or_default();
        let via = match via.map(|v| v.trim().to_string()) {
            Some(v) if v.contains("{id}") && origin(&v).is_some() => v,
            Some(v) => {
                eprintln!("peers: YGG_PEERS_VIA={v:?} is not a URL holding {{id}} — using {fallback}");
                fallback
            }
            None => fallback,
        };
        let default_theme = crate::roots::default_theme_for(&me, true).to_string();
        Peers {
            me,
            list: parse_peers(peers),
            learned: Mutex::new(vec![]),
            from,
            via,
            token,
            note,
            seen: Mutex::new(HashMap::new()),
            home: None,
            own_main: false,
            removed: Mutex::new(HashSet::new()),
            failed: Mutex::new(HashMap::new()),
            absent: Mutex::new(HashMap::new()),
            shares: Mutex::new(HashSet::new()),
            look: Mutex::new((default_theme, 0)),
            skin: Mutex::new((Value::Null, 0)),
            skin_themes: Mutex::new(serde_json::json!({})),
            voice: Mutex::new((serde_json::json!({}), 0)),
            snapshots: Mutex::new(HashMap::new()),
            artifacts_at: Default::default(),
            artifacts_mark: Default::default(),
            root_tokens: Mutex::new(HashMap::new()),
            labels: Mutex::new(HashMap::new()),
            load: Default::default(),
            sent: Default::default(),
            sent_path: Default::default(),
            refused: Default::default(),
            told: Default::default(),
            learnt_home: Default::default(),
            named_home: Default::default(),
            gone: Default::default(),
        }
    }

    /// Every peer: the static ones, then the learned ones (never one removed here).
    pub fn all(&self) -> Vec<(String, String)> {
        let removed = self.removed.lock().unwrap();
        let mut v: Vec<(String, String)> = self.list.iter().filter(|(n, _)| !removed.contains(n)).cloned().collect();
        v.extend(self.learned.lock().unwrap().iter().filter(|(n, _)| !removed.contains(n)).cloned());
        v
    }

    pub fn names(&self) -> Vec<String> {
        self.all().into_iter().map(|(n, _)| n).collect()
    }

    /// What the owner sees for root `id`: its trunk name when the directory gives one, else the id.
    pub fn label(&self, id: &str) -> String {
        self.labels.lock().unwrap().get(id).cloned().unwrap_or_else(|| id.to_string())
    }

    /// The root `x` means, by id or by name: an exact id wins; else the one root whose name (or id)
    /// equals `x` ignoring case. A name two roots share, or one that is also another root's id,
    /// resolves to nothing — only the id works then.
    pub fn resolve(&self, x: &str) -> Option<String> {
        let labels = self.labels.lock().unwrap().clone();
        let removed = self.removed.lock().unwrap().clone();
        let mut ids: Vec<String> = vec![self.me.clone()];
        ids.extend(self.all().into_iter().map(|(n, _)| n));
        ids.extend(labels.keys().filter(|k| !removed.contains(*k)).cloned());
        ids.sort();
        ids.dedup();
        if ids.iter().any(|i| i == x) {
            return Some(x.to_string());
        }
        let lx = x.to_lowercase();
        let hits: Vec<&String> =
            ids.iter().filter(|i| i.to_lowercase() == lx || labels.get(*i).is_some_and(|l| l.to_lowercase() == lx)).collect();
        (hits.len() == 1).then(|| hits[0].clone())
    }

    /// `resolve`, or `x` as it came (an id no list knows yet, a root only its proxies remember).
    pub fn canon(&self, x: &str) -> String {
        self.resolve(x).unwrap_or_else(|| x.to_string())
    }

    pub fn url(&self, name: &str) -> Option<String> {
        self.all().into_iter().find(|(n, _)| n == name).map(|(_, u)| u)
    }

    pub fn authorized(&self, headers: &axum::http::HeaderMap) -> bool {
        match &self.token {
            None => true,
            Some(_) => self.token_ok(headers),
        }
    }

    /// Is `from` (a door's `x-ygg-from`) this root's home? A joined root's doors name the hub's
    /// tunnel [`HUB_DOOR_NAME`], never its root id, so that name is home as well as home's id.
    /// False when no home is set (this root is home, or the home is unknown).
    pub fn is_home(&self, from: &str) -> bool {
        self.home.as_deref().is_some_and(|h| from == h || from == HUB_DOOR_NAME)
    }

    /// Home's id, as far as this joined root knows it: the one it was told (`YGG_HOME_ROOT`), else the first one it
    /// learnt ([`Self::learn_home`]). None: this root is home, or it knows none yet.
    pub fn home_id(&self) -> Option<String> {
        if self.home.is_some() || self.is_home_root() {
            return self.home.clone();
        }
        self.learnt_home.lock().unwrap().clone()
    }

    /// A v1 join is told no home: the first root that says it is one (`is_home` in its `GET /root`) is remembered
    /// and kept to, so a later claim changes nothing. Two claims at once: neither. It is let go only when it says
    /// itself that it is not home, or is no longer in the tree. The root the trunk's directory names goes before
    /// any claim, also one kept earlier, unless it says itself that it is not home.
    /// Some = changed (the caller keeps it on disk).
    pub fn learn_home(&self) -> Option<Option<String>> {
        if self.home.is_some() || self.is_home_root() {
            return None;
        }
        let names = self.names();
        let seen = self.seen.lock().unwrap();
        let mut learnt = self.learnt_home.lock().unwrap();
        let says = |n: &String, v: bool| seen.get(n).is_some_and(|(_, r)| r["is_home"] == v);
        let named = self.named_home.lock().unwrap().clone().filter(|h| names.contains(h) && !says(h, false));
        if let Some(h) = named {
            if learnt.as_ref() == Some(&h) {
                return None;
            }
            *learnt = Some(h.clone());
            return Some(Some(h));
        }
        if learnt.as_ref().is_some_and(|h| !says(h, false) && (names.is_empty() || names.contains(h))) {
            return None;
        }
        let mut claims = names.iter().filter(|n| says(n, true));
        let new = claims.next().filter(|_| claims.next().is_none()).cloned();
        if new == *learnt {
            return None;
        }
        *learnt = new.clone();
        Some(new)
    }

    /// Who this call comes from. On the home root every other root is a `Root`. A joined root knows home by its
    /// tunnel (a v0.9 node's `local`) or by its id ([`Self::home_id`]) and by nothing else: a named root that is not
    /// the home it knows is another root, whatever it says, and while it knows none every named root is. A call of
    /// the days before the doors (static YGG_PEERS, one shared token) names no tunnel at all: home's.
    pub fn caller(&self, headers: &axum::http::HeaderMap) -> Caller {
        if !from_peer(headers) {
            return Caller::Here;
        }
        let joined = !self.is_home_root();
        let home = self.home_id();
        let homes = |f: &str| f == HUB_DOOR_NAME || home.as_deref() == Some(f);
        match headers.get("x-ygg-from").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty()) {
            Some(f) if joined && homes(f) => Caller::Home,
            Some(f) => Caller::Root(Some(f.to_string())),
            None if joined && !headers.contains_key("x-ygg-via") => Caller::Home,
            None => Caller::Root(None),
        }
    }

    /// This root is the home root — the one the phone enters through and the owner's MAIN lives on:
    /// it runs the app (no `YGG_ROOT_MAIN=1`) and names no other root as home.
    pub fn is_home_root(&self) -> bool {
        !self.own_main && self.home.is_none()
    }

    /// R1222-51 — ANOTHER ROOT'S MAIN IS A READ-ONLY PEER HERE. Only the home root's MAIN (the
    /// owner's coordinator) places or drives work on other roots; a joined root's MAIN may read
    /// sessions here and message this root's MAIN, never start a session here or post work to one.
    /// `from_root`: the root the sending MAIN names (`meta.from.root`, `report_to.root`); `door`:
    /// the `x-ygg-from` its call came in with (home's calls reach a joined root as `local`);
    /// `says_home`: the sender's own word (`by.home` / `meta.from.home`: its [`Self::is_home_root`]) —
    /// believed unless this root knows its home is another one; a brain before the rule says
    /// nothing, and then this root's own view decides. Some(refusal) = refuse; None = home's MAIN.
    pub fn peer_main_refusal(&self, from_root: &str, door: Option<&str>, says_home: Option<bool>) -> Option<String> {
        let known_home = self.is_home(from_root) || door.is_some_and(|d| d == HUB_DOOR_NAME || self.is_home(d));
        let home = match says_home {
            // a joined root that names its home believes no other root's claim to be it
            Some(h) => h && (self.home.is_none() || known_home),
            None => !self.is_home_root() && known_home,
        };
        (!home).then(|| {
            let (them, me) = (self.label(from_root), self.label(&self.me));
            format!(
                "refused: {them}'s MAIN is a read-only peer on root {me} — it may read sessions here and message {me}'s MAIN, but never start or drive work here (only the home root's MAIN places work on other roots). Ask {me}'s MAIN instead, or run the work on {them}."
            )
        })
    }

    /// The call carries a peer token this root accepts: the sending root's own (its hash named by
    /// the trunk's directory, the root named by the WireGuard door) — or this root's shared one
    /// (none configured = never).
    pub fn token_ok(&self, headers: &axum::http::HeaderMap) -> bool {
        let got = headers.get("x-ygg-peer").and_then(|v| v.to_str().ok());
        let from = headers.get("x-ygg-from").and_then(|v| v.to_str().ok());
        if let (Some(got), Some(from)) = (got, from) {
            if let Some(want) = self.root_tokens.lock().unwrap().get(from) {
                if ct_eq(sha256_hex(got).as_bytes(), want.as_bytes()) {
                    return true;
                }
            }
        }
        let (Some(t), Some(got)) = (&self.token, got) else { return false };
        ct_eq(t.as_bytes(), got.as_bytes())
    }

    /// Keeps what `body`, on its way to `root`, names by hash.
    pub(crate) fn note_sent(&self, root: &str, body: &Value) {
        fn hashes<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
            match v {
                Value::Array(a) => a.iter().for_each(|v| hashes(v, out)),
                Value::Object(o) => o.iter().for_each(|(k, v)| match v.as_str() {
                    Some(h) if k == "hash" && crate::files::valid_hash(h) => out.push(h),
                    _ => hashes(v, out),
                }),
                _ => {}
            }
        }
        let mut found = Vec::new();
        hashes(body, &mut found);
        if found.is_empty() {
            return;
        }
        // written under the lock: a later list is never overwritten by an earlier one
        let mut sent = self.sent.lock().unwrap();
        for h in found {
            let one = (root.to_string(), h.to_string());
            sent.retain(|x| *x != one);
            sent.push(one);
        }
        let over = sent.len().saturating_sub(SENT_KEPT);
        sent.drain(..over);
        let Some(path) = self.sent_path.get() else { return };
        if let Err(e) = crate::packs::atomic_write(path, &serde_json::to_vec(&*sent).unwrap_or_default()) {
            eprintln!("peers: what was sent is not kept on disk: {e}");
        }
    }

    /// At start: what was sent before the restart, and where it is kept from now on.
    pub fn load_sent(&self, path: std::path::PathBuf) {
        let kept = std::fs::read(&path).ok().and_then(|raw| serde_json::from_slice::<Vec<(String, String)>>(&raw).ok());
        if let Some(mut kept) = kept {
            kept.retain(|(root, h)| valid_id(root) && crate::files::valid_hash(h));
            kept.drain(..kept.len().saturating_sub(SENT_KEPT));
            *self.sent.lock().unwrap() = kept;
        }
        let _ = self.sent_path.set(path);
    }

    /// Did this root send `hash` to the root `who` is?
    pub fn sent_file(&self, who: &crate::perms::Who, hash: &str) -> bool {
        use crate::perms::Who;
        let sent = self.sent.lock().unwrap();
        sent.iter().any(|(root, h)| {
            h == hash
                && match who {
                    Who::Root(Some(n)) => n == root,
                    Who::Home(_) => self.home_id().is_none_or(|x| x == *root) || root == HUB_DOOR_NAME,
                    _ => true,
                }
        })
    }

    /// Is a per-root token hash known for `id`?
    pub fn knows_root_token(&self, id: &str) -> bool {
        self.root_tokens.lock().unwrap().contains_key(id)
    }
}

/// Length first, then every byte: no early exit on the first difference.
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn sha256_hex(s: &str) -> String {
    use sha2::Digest as _;
    sha2::Sha256::digest(s.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// The per-root peer token hashes in a YGG_PEERS_FROM answer (`[{"id","peer_token_sha256"}]`,
/// trunk v1); entries without one (v0.9) are skipped.
pub fn root_token_hashes(v: &Value) -> HashMap<String, String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let id = r["id"].as_str().filter(|id| valid_id(id))?;
            let h = r["peer_token_sha256"].as_str().filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))?;
            Some((id.to_string(), h.to_string()))
        })
        .collect()
}

/// The root a YGG_PEERS_FROM answer marks as home (trunk/src/wg.rs `home_of`); two marks are none.
pub fn marked_home(v: &Value) -> Option<String> {
    let mut marked = v.as_array()?.iter().filter(|r| r["home"] == true).filter_map(|r| r["id"].as_str().filter(|id| valid_id(id)));
    marked.next().filter(|_| marked.next().is_none()).map(String::from)
}

/// The name a joined root's doors give the hub's tunnel in `x-ygg-from`: its WireGuard node pins
/// the hub as peer `local` (wg.toml, written by join.sh; trunk/src/wg.rs), and the switchboard
/// marks the hub's calls `local` too (trunk/src/switch.rs). The trunk lets no root take that name.
pub const HUB_DOOR_NAME: &str = "local";

/// Did this call come from another root? The trunk's doors mark every call they perform
/// (`x-ygg-via`, trunk/src/switch.rs), and a peer's own call carries `x-ygg-peer`.
pub fn from_peer(headers: &axum::http::HeaderMap) -> bool {
    headers.contains_key("x-ygg-via") || headers.contains_key("x-ygg-peer")
}

/// Who a call comes from ([`Peers::caller`]).
#[derive(Clone, Debug, PartialEq)]
pub enum Caller {
    /// this computer: the app, a tool, a script
    Here,
    /// the home root, at a root that joined it (or a root it cannot tell from home): the owner's app speaks through it
    Home,
    /// any other root, by the name of the tunnel it came in (None: the call names none)
    Root(Option<String>),
}

/// The path with its %-escapes read once, as the routes' `Path` reads them (a `%` that is no escape stays). The
/// check looked `%73es_x` up as written, found no such session and let the call through to the handler, which found it.
/// None: an escaped slash (it would move the segments the check goes by) or bytes that are not UTF-8.
pub fn as_routed(path: &str) -> Option<String> {
    let b = path.as_bytes();
    let hex = |i: usize| b.get(i).and_then(|c| (*c as char).to_digit(16));
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(h), Some(l)) => {
                let c = (h * 16 + l) as u8;
                if c == b'/' {
                    return None;
                }
                out.push(c);
                i += 3;
            }
            (c, ..) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// L8: a call from another root must carry this root's peer token — on every route. A call that
/// is not from a peer (the app, a tool on this box) passes untouched.
pub async fn gate(
    axum::extract::State(st): axum::extract::State<AppState>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let h = req.headers();
    let p = &st.config.peers;
    // a root linked a moment ago (its hash not read yet): read the list once, then check again
    let fresh_root = from_peer(h)
        && !p.token_ok(h)
        && p.from.is_some()
        && h.get("x-ygg-from").and_then(|v| v.to_str().ok()).is_some_and(|f| valid_id(f) && !p.knows_root_token(f));
    if fresh_root {
        if let Err(e) = learn(&st).await {
            eprintln!("peers: {e}");
        }
    }
    let h = req.headers();
    if from_peer(h) && !st.config.peers.token_ok(h) {
        let why = if st.config.peers.token.is_none() { "this root takes no calls from other roots (no peer token)" } else { "peer token" };
        eprintln!("peers: refused {} {} from another root: {why}", req.method(), req.uri().path());
        return (axum::http::StatusCode::UNAUTHORIZED, axum::Json(json!({ "error": why }))).into_response();
    }
    // what the caller may do here: one place, perms.rs (R1227-2's list became its table)
    let who = crate::perms::who(&st.config.peers, h, req.uri().query());
    let raw = req.uri().path().to_string();
    // a HEAD is answered by the GET route: the same rule
    let method = match req.method().as_str() {
        "HEAD" => "GET".to_string(),
        m => m.to_string(),
    };
    // checked as the route will read it, whoever asks: `/session/%73es_x` is ses_x to the handler
    let Some(path) = as_routed(&raw) else {
        eprintln!("peers: refused {method} {raw}: an escaped slash or bytes that are no text");
        // another root is refused; this computer's own caller sent a bad request
        let code = if who.is_peer() { axum::http::StatusCode::FORBIDDEN } else { axum::http::StatusCode::BAD_REQUEST };
        return (code, axum::Json(json!({ "error": "a path with an escaped slash or bytes that are no text" }))).into_response();
    };
    if let Err(r) = crate::perms::admit(&st, &who, &method, &path) {
        if let Some(again) = crate::perms::log_again(&p.refused, &format!("{method} {raw} from {}: {}", r.by, r.error), crate::now_ms()) {
            eprintln!("peers: refused {method} {raw} from {}: {}{again}", r.by, r.error);
        }
        crate::perms::tell(&st, &r, &method, &path);
        return r.response();
    }
    crate::perms::scoped(who, next.run(req)).await
}

/// Reads YGG_PEERS_FROM once and learns the roots linked there; returns the names added.
pub async fn learn(st: &AppState) -> Result<Vec<String>, String> {
    let p = &st.config.peers;
    let Some(from) = &p.from else { return Ok(vec![]) };
    let resp = st.http.get(from).timeout(Duration::from_secs(5)).send().await.map_err(|e| format!("{from} unreachable: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{from}: {}", resp.status()));
    }
    let v: Value = resp.json().await.map_err(|e| format!("{from}: {e}"))?;
    if !v.is_array() {
        return Err(format!("{from}: not a list"));
    }
    // one lock at a time (all() takes removed, then learned)
    let removed = p.removed.lock().unwrap().clone();
    let ids: Vec<String> = linked_ids(&v).into_iter().filter(|id| !removed.contains(id)).collect();
    // trunk v1: the accepted per-root tokens follow the list (an empty list, a blip, changes nothing)
    if !ids.is_empty() {
        let mut hashes = root_token_hashes(&v);
        hashes.retain(|id, _| !removed.contains(id));
        *p.root_tokens.lock().unwrap() = hashes;
        let mut labels = root_labels(&v);
        labels.retain(|id, _| !removed.contains(id));
        *p.labels.lock().unwrap() = labels;
        *p.named_home.lock().unwrap() = marked_home(&v).filter(|id| !removed.contains(id));
    }
    let (added, gone) = {
        let mut learned = p.learned.lock().unwrap();
        let gone = forget_unlisted(&mut learned, &ids, &removed, &mut p.absent.lock().unwrap());
        (merge(&p.list, &mut learned, &p.me, &p.via, &ids), gone)
    };
    crate::roots::learn_home(st);
    for n in &gone {
        eprintln!("peers: {n} is no longer listed at {from} — forgotten (its sessions here stay)");
    }
    for n in &added {
        eprintln!("peers: learned root {n} = {} (linked at {from})", p.url(n).unwrap_or_default());
    }
    Ok(added)
}

/// Whether an answer came from the peer's side of the line: a gateway error (502/503/504) is the
/// trunk's switchboard saying the root is not there, so it proves nothing.
pub fn proves_line_up(status: u16) -> bool {
    !matches!(status, 502..=504)
}

/// One call to a peer root. `timeout` covers the whole exchange.
pub async fn call(st: &AppState, root: &str, method: &str, path: &str, body: Option<Value>, timeout: u64) -> Result<Value, String> {
    call_ms(st, root, method, path, body, timeout.saturating_mul(1000)).await.map_err(|e| e.msg)
}

/// A call to a peer that failed: its words, its HTTP status if one came back, and whether the
/// request certainly never reached that root's brain (C4: "that was not sent").
#[derive(Debug, Clone)]
pub struct CallErr {
    pub msg: String,
    pub status: Option<u16>,
    pub not_sent: bool,
    /// the deadline passed with no answer
    pub timed_out: bool,
}

/// Does a gateway's refusal prove the request never reached the root's brain? Only the doors'
/// refusals made BEFORE they sent anything: the switchboard's `root 'x' not linked` / `root 'x'
/// unreachable: …` (502, trunk/src/switch.rs), the WireGuard door's `no tunnel to root 'x'` (504
/// after its connect wait, trunk/src/wg.rs), a far node's `local brain unreachable` (502), and any
/// 503 (a door or brain refusing new calls: the tunnel engine, too many calls, a brain draining
/// stores nothing). A reset or a timeout after the request went out (`went away mid-call`, `did
/// not answer in`) proves nothing.
pub fn refused_unsent(status: u16, body: &str) -> bool {
    match status {
        503 => true,
        // (the switchboard's own words only: the WireGuard door's "root 'x': <reset>" can come
        // after the request went out, whatever the reset says)
        502 | 504 => ["not linked", "no tunnel to root", "' unreachable: ", "local brain unreachable"].iter().any(|w| body.contains(w)),
        _ => false,
    }
}

/// How much of another root's refusal is passed on (R1228-15). It was 200 characters: an approval refusal opens with
/// the rule (some 480) and ends with the words it matched, so the sender never learnt which words to drop.
const REFUSAL_CHARS: usize = 2_000;

/// A refusal's body as passed on: whole up to `REFUSAL_CHARS` (a gateway may answer with a page), a cut is said.
fn refusal_text(body: &str) -> String {
    match body.char_indices().nth(REFUSAL_CHARS) {
        Some((at, _)) => format!("{}… (cut)", &body[..at]),
        None => body.to_string(),
    }
}

/// [`CallErr::not_sent`], held to what is certain: a node says `local brain unreachable` also when its brain died
/// after it took the call, so those words count only with a connection that never opened.
pub fn surely_unsent(e: &CallErr) -> bool {
    let msg = e.msg.to_ascii_lowercase();
    e.not_sent && (!msg.contains("local brain unreachable") || msg.contains("connection refused") || msg.contains("connection failed"))
}

/// One exchange with a peer root: its status and body text, whatever the status.
async fn exchange(st: &AppState, root: &str, method: &str, path: &str, body: Option<Value>, timeout_ms: u64) -> Result<(u16, String), CallErr> {
    let p = &st.config.peers;
    if let Some(msg) = crate::perms::between(p, root) {
        return Err(CallErr { msg, status: Some(403), not_sent: true, timed_out: false });
    }
    let mut base = p.url(root);
    if base.is_none() && p.from.is_some() {
        // linked a moment ago, before the watch read the list: read it now
        if let Err(e) = learn(st).await {
            eprintln!("peers: {e}");
        }
        base = p.url(root);
    }
    let base = base.ok_or_else(|| CallErr { msg: unknown_root(root, &p.names()), status: None, not_sent: true, timed_out: false })?;
    // a call made for the owner says so: the other root cannot see the door's secret
    let path = crate::perms::marked(p, path).map_err(|msg| CallErr { msg, status: None, not_sent: true, timed_out: false })?;
    let mut req = match method {
        "GET" => st.http.get(format!("{base}{path}")),
        "PUT" => st.http.put(format!("{base}{path}")),
        "PATCH" => st.http.patch(format!("{base}{path}")),
        "DELETE" => st.http.delete(format!("{base}{path}")),
        _ => st.http.post(format!("{base}{path}")),
    }
    .timeout(Duration::from_millis(timeout_ms.max(1)));
    if let Some(t) = &p.token {
        req = req.header("x-ygg-peer", t);
    }
    if let Some(b) = body {
        p.note_sent(root, &b);
        req = req.json(&b);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            p.failed.lock().unwrap().insert(root.to_string(), now_ms());
            // a connection that never opened carried nothing; a timeout may have
            return Err(CallErr { msg: format!("root {root} unreachable: {e}"), status: None, not_sent: e.is_connect(), timed_out: e.is_timeout() });
        }
    };
    let status = resp.status();
    // any answer from the peer proves the line is up: keep the [roots] view fresh between polls
    if proves_line_up(status.as_u16()) {
        if let Some(e) = p.seen.lock().unwrap().get_mut(root) {
            e.0 = now_ms();
        }
    } else {
        p.failed.lock().unwrap().insert(root.to_string(), now_ms());
    }
    let text = resp.text().await.map_err(|e| CallErr { msg: e.to_string(), status: Some(status.as_u16()), not_sent: false, timed_out: e.is_timeout() })?;
    Ok((status.as_u16(), text))
}

/// [`call`] as it answers: the status and the JSON body (Null when it is not JSON), for a route that
/// passes another root's answer on.
pub async fn call_raw(st: &AppState, root: &str, method: &str, path: &str, body: Option<Value>, timeout_ms: u64) -> Result<(u16, Value), CallErr> {
    let (status, text) = exchange(st, root, method, path, body, timeout_ms).await?;
    // a gateway that refused before sending is not the root's answer
    if refused_unsent(status, &text) {
        return Err(CallErr { msg: format!("root {root}: {status} {}", refusal_text(&text)), status: Some(status), not_sent: true, timed_out: false });
    }
    Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

/// [`call`] with a deadline in milliseconds and a typed error.
pub async fn call_ms(st: &AppState, root: &str, method: &str, path: &str, body: Option<Value>, timeout_ms: u64) -> Result<Value, CallErr> {
    let (status, text) = exchange(st, root, method, path, body, timeout_ms).await?;
    if !(200..300).contains(&status) {
        let shown = reqwest::StatusCode::from_u16(status).map(|s| s.to_string()).unwrap_or_else(|_| status.to_string());
        return Err(CallErr {
            msg: format!("root {root}: {shown} {}", refusal_text(&text)),
            status: Some(status),
            not_sent: refused_unsent(status, &text),
            timed_out: false,
        });
    }
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// This computer's memory in GB (0 = unknown). A Mac has no /proc: it read 0 there (hub and thor, 12-27).
pub(crate) fn mem_gb() -> u64 {
    if cfg!(target_os = "macos") {
        static MAC: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
        return *MAC.get_or_init(|| {
            let out = std::process::Command::new("/usr/sbin/sysctl").args(["-n", "hw.memsize"]).output().ok();
            out.and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<u64>().ok()).map_or(0, |b| b >> 30)
        });
    }
    std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|m| m.lines().find(|l| l.starts_with("MemTotal:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|k| k.parse::<u64>().ok()))
        .map(|kb| kb / 1_048_576)
        .unwrap_or(0)
}

/// `GET /root` — what this root is and can do right now.
/// Which build this brain is, as build.rs stamped it (src/build_id.rs): `id` the root-part id
/// (12 hex; `dirty-…` for a tree with changes; "dev" unknown), the commit and its time (s), git
/// describe, and the platform (linux-x86_64, macos-aarch64 …) a bundle for it must be built for.
pub fn build_info() -> Value {
    json!({
        "id": BUILD_ID,
        "commit": env!("YGG_STAMP_COMMIT"),
        "epoch": env!("YGG_STAMP_EPOCH").parse::<u64>().unwrap_or(0),
        "describe": env!("YGG_STAMP_DESCRIBE"),
        "plat": format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
    })
}

/// This brain's root-part id: a peer reporting another one (or none: an older brain) is behind.
pub const BUILD_ID: &str = env!("YGG_STAMP_ID");

pub fn describe(st: &AppState) -> Value {
    let mut d = describe_bare(st);
    // `load.top`, and at home the tiles' `why`
    crate::load::annotate(st, &mut d);
    d
}

fn describe_bare(st: &AppState) -> Value {
    let running = st.running.lock().unwrap().len();
    let sessions = st.sessions.lock().unwrap().len();
    let models: Vec<Value> = crate::root_models_listed(st).iter().map(|m| json!({ "id": m, "tier": crate::model_tier(st, m) })).collect();
    let profiles: Vec<Value> = st.config.profiles.read().unwrap().by_name.values().map(|p| json!({ "name": p.name, "description": p.description, "harness": p.harness })).collect();
    let (theme, theme_rev) = crate::roots::current_look(st);
    let (skin, skin_rev) = crate::skins::current_skin(st);
    let (voice, voice_rev) = crate::voice::current(st);
    json!({
        "name": st.config.peers.me, "label": st.config.peers.label(&st.config.peers.me), "note": st.config.peers.note, "models": models, "profiles": profiles,
        "theme": theme, "theme_rev": theme_rev,
        "skin": skin, "skin_rev": skin_rev,
        "skin_themes": crate::skins::current_skin_themes(st),
        "voice": voice, "voice_rev": voice_rev,
        "caps": crate::skins::caps(),
        "counts": crate::run_lines::main_counts(st),
        "build": build_info(),
        "hardware": { "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
            "cpus": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1), "mem_gb": mem_gb(), "machine": crate::load::machine_id() },
        "load": { "running": running, "sessions": sessions },
        "peers": st.config.peers.names(),
        // the whole tree (p3): this root's own MAIN, the home root, each peer's health
        "main": crate::roots::local_main(st),
        "home": st.config.peers.home,
        // is this root the home root? A v1 join is not told which one is: its roots learn it here (`Peers::home_id`)
        "is_home": st.config.peers.is_home_root(),
        "roots": crate::roots::health(st),
    })
}

/// The names the app shows for roots, by id: `roots.json` (the hub's registry: `roots[{id, name}]`)
/// and the trunk's directory in `trunk-state.json` (`directory.roots[{id, name}]`, a v1 root's own
/// id is a random string there). Files named by `YGG_ROOT_NAMES` (`:`-separated), else the hub's
/// state dir beside this user's data (`~/.local/share/yggdrasil/hub/state`). Unreadable = no names.
fn display_names() -> HashMap<String, String> {
    let files: Vec<std::path::PathBuf> = match std::env::var("YGG_ROOT_NAMES").ok().filter(|v| !v.trim().is_empty()) {
        Some(v) => v.split(':').filter(|p| !p.is_empty()).map(Into::into).collect(),
        None => {
            let Some(home) = std::env::var_os("HOME") else { return HashMap::new() };
            let dir = std::path::Path::new(&home).join(".local/share/yggdrasil/hub/state");
            vec![dir.join("roots.json"), dir.join("trunk-state.json")]
        }
    };
    names_in(&files)
}

/// `display_names` over these files.
pub(crate) fn names_in(files: &[std::path::PathBuf]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for f in files {
        let Some(v) = std::fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
        for list in [&v["roots"], &v["directory"]["roots"]] {
            for r in list.as_array().into_iter().flatten().filter(|r| r["revoked"] != true) {
                if let (Some(id), Some(name)) = (r["id"].as_str(), r["name"].as_str().filter(|n| !n.is_empty())) {
                    out.entry(id.to_string()).or_insert_with(|| name.to_string());
                }
            }
        }
    }
    out
}

/// How a peer's build compares with home's, as words: "behind home" when it runs an older build
/// (or none: a brain from before the stamp), "ahead of home" when newer, nothing when equal.
fn build_note(build: &Value, mine: &Value) -> &'static str {
    if build["id"].as_str().is_some_and(|b| b == mine["id"].as_str().unwrap_or_default()) {
        return "";
    }
    match (build["epoch"].as_u64(), mine["epoch"].as_u64()) {
        (Some(b), Some(m)) if b > m => " · ahead of home",
        _ => " · behind home",
    }
}

fn summary(r: &Value) -> String {
    summary_with(r, &display_names(), &build_info())
}

pub(crate) fn summary_with(r: &Value, names: &HashMap<String, String>, mine: &Value) -> String {
    let models: Vec<String> = r["models"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| format!("{}{}", m["id"].as_str().unwrap_or("?"), if m["tier"] == "lite" { " (lite)" } else { "" }))
        .collect();
    // the roles that run on another engine there by default (a root before the roles rework also
    // lists its claude / agy agents this way)
    let harness: Vec<String> =
        r["profiles"].as_array().into_iter().flatten().filter_map(|p| Some(format!("{} on {}", p["name"].as_str()?, p["harness"].as_str()?))).collect();
    let hw = &r["hardware"];
    let id = r["name"].as_str().unwrap_or("?");
    // the id, and the name the app shows for it when that differs ("rt_mNHY… (sigyn)", "thor-2 (thor)")
    let shown = match names.get(id).filter(|n| n.as_str() != id) {
        Some(n) => format!("{id} ({n})"),
        None => id.to_string(),
    };
    // the version it runs; a brain from before the build stamp says so
    let version = match r["build"]["describe"].as_str().filter(|d| !d.is_empty()) {
        Some(d) => format!(" · {d}{}", build_note(&r["build"], mine)),
        None => " · build unknown (older brain)".to_string(),
    };
    format!(
        "{}: {}{} · {} cpu / {} GB {} · {} running · models {}{}{version}",
        shown,
        r["note"].as_str().filter(|n| !n.is_empty()).unwrap_or("no note"),
        "",
        hw["cpus"],
        hw["mem_gb"],
        hw["os"].as_str().unwrap_or("?"),
        r["load"]["running"],
        models.join(", "),
        if harness.is_empty() { String::new() } else { format!(" · by default {}", harness.join(", ")) }
    )
}

/// The roots part of the [tree] view: this root and every peer seen in the last 3 minutes.
pub fn roots_view(st: &AppState) -> String {
    let p = &st.config.peers;
    let peers = p.all();
    if peers.is_empty() {
        return String::new();
    }
    let me = summary(&describe(st));
    let labels = p.labels.lock().unwrap().clone();
    view(&me, &peers, &p.seen.lock().unwrap(), now_ms(), &labels)
}

fn view(me: &str, peers: &[(String, String)], seen: &HashMap<String, (u64, Value)>, now: u64, labels: &HashMap<String, String>) -> String {
    let mut out = format!("[roots] where sessions can run (session_start root=<name>; default = this one):\n- {me} (this root)\n");
    for (name, _) in peers {
        // the owner's name for it (the trunk's), never the trunk id; session_start takes either
        let shown = labels.get(name).map(String::as_str).unwrap_or(name);
        match seen.get(name) {
            // closed to this root, or incognito (perms.rs): nothing of what it runs is told on
            Some((at, r)) if now.saturating_sub(*at) < 180_000 && (r["incognito"] == true || r["closed"] == true) => {
                let why = if r["incognito"] == true { "incognito" } else { "closed to this root" };
                out.push_str(&format!("- {shown}: {why} — nothing can be read or started there (work already running there still reports)\n"))
            }
            Some((at, r)) if now.saturating_sub(*at) < 180_000 => {
                let mut r = r.clone();
                r["name"] = json!(shown);
                out.push_str(&format!("- {}\n", summary(&r)))
            }
            _ => out.push_str(&format!("- {shown}: unreachable right now\n")),
        }
    }
    out
}

/// How often a root that answered once is asked (`YGG_PEERS_POLL_MS`: a rig asks more often).
pub(crate) fn poll_ms() -> u64 {
    std::env::var("YGG_PEERS_POLL_MS").ok().and_then(|v| v.parse().ok()).filter(|n| *n > 0).unwrap_or(30_000)
}

/// When a peer's `/root` is read next: 30 s after it answered (or once it has ever answered: the
/// phone's roots sheet says "off" within that), 15 s while it never has.
fn next_poll(now: u64, answered: bool, ever_seen: bool) -> u64 {
    now + if answered || ever_seen { poll_ms() } else { poll_ms().min(15_000) }
}

/// Polls every peer's `/root` — every 15 s until it has answered, then once a minute (the view
/// never waits on the network). With YGG_PEERS_FROM it also reads the linked roots every 5 s, so
/// a root that just joined the trunk shows up within seconds.
pub fn spawn_watch(st: &AppState) {
    if st.config.peers.list.is_empty() && st.config.peers.from.is_none() {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        let p = &st.config.peers;
        let mut due: HashMap<String, u64> = HashMap::new();
        let mut last_err = String::new();
        loop {
            if p.from.is_some() {
                match learn(&st).await {
                    Ok(_) => last_err.clear(),
                    Err(e) if e != last_err => {
                        eprintln!("peers: {e}");
                        last_err = e;
                    }
                    Err(_) => {}
                }
            }
            for (name, _) in p.all() {
                if due.get(&name).is_some_and(|t| *t > now_ms()) {
                    continue;
                }
                let answered = match crate::perms::as_owner(call(&st, &name, "GET", "/root", None, 5)).await {
                    Ok(v) => {
                        let main = v["main"].as_str().map(String::from);
                        crate::roots::record_peer_root(&st, &name, now_ms(), &v);
                        // its MAIN gets one proxy here (roots.rs): MAIN can talk to it, the phone open it
                        crate::roots::ensure_main_proxy(&st, &name, main.as_deref());
                        crate::load::answered(&st, &name);
                        true
                    }
                    Err(e) => {
                        eprintln!("peer {e}");
                        crate::load::missed(&st, &name);
                        false
                    }
                };
                let ever = p.seen.lock().unwrap().contains_key(&name);
                due.insert(name, next_poll(now_ms(), answered, ever));
            }
            crate::load::tunnels(&st).await;
            tokio::time::sleep(Duration::from_millis(poll_ms().min(5_000))).await;
        }
    });
}

/// The remote half of a proxy (`info.remote`), if `sid` is one.
pub fn remote_of(st: &AppState, sid: &str) -> Option<(String, String)> {
    let sessions = st.sessions.lock().unwrap();
    let r = &sessions.get(sid)?.info["remote"];
    Some((r["root"].as_str()?.to_string(), r["id"].as_str()?.to_string()))
}

/// Posts a turn to the peer side of proxy `proxy`, asynchronously (it reports back by itself; its
/// events come home through relay.rs, so the phone sees it live). `caller`: the session here that
/// speaks — the peer stores it as the message's sender (`meta.from`), with `proxy` (the proxy here
/// it spoke through: the answer comes back to it) and `hops` (how often this work has passed
/// between roots). File parts go as references.
pub async fn send(st: &AppState, proxy: &str, root: &str, rid: &str, parts: Vec<Value>, caller: &str, hops: u64) -> Result<(), String> {
    let title = st.sessions.lock().unwrap().get(caller).map(|s| s.info["title"].as_str().unwrap_or_default().to_string()).unwrap_or_default();
    // `home`: whether this root is the home one (R1222-51: only home's MAIN drives work elsewhere)
    let from = json!({ "session": caller, "title": title, "root": st.config.peers.me, "proxy": proxy, "hops": hops, "home": st.config.peers.is_home_root() });
    crate::relay::forward(st, proxy, root, rid, parts, None, json!({ "from": from }), crate::relay::Wants::Async).await.map(|_| ()).map_err(|e| e.msg)
}

/// Who asks another root for a session (`POST /session` `by`): the asking session, whether it is
/// this root's MAIN and whether this root is home — a joined root's MAIN is refused there
/// (R1222-51, `Peers::peer_main_refusal`).
fn by(st: &AppState, parent: Option<&str>) -> Value {
    let Some(p) = parent else { return Value::Null };
    let title = st.sessions.lock().unwrap().get(p).map(|s| s.info["title"].as_str().unwrap_or_default().to_string()).unwrap_or_default();
    json!({ "session": p, "title": title, "main": crate::is_main_title(&title), "home": st.config.peers.is_home_root() })
}

/// Makes the real session on `root` and its proxy here (`parent`: the asking session; None = a
/// top-level session the owner started from the phone). Returns (proxy id here, id there).
pub async fn open(st: &AppState, parent: Option<&str>, root: &str, title: &str, profile: Option<&str>, engine: Option<&str>, model: Option<&str>, variant: Option<&str>, hops: u64) -> Result<(String, String), String> {
    let proxy = crate::new_session(st, title, parent, profile, None, None);
    let pid = proxy["id"].as_str().unwrap_or_default().to_string();
    // the engine asked for rides along (a root before the roles rework does not read it: there the
    // session runs on that root's own default for the role)
    let body = json!({ "title": title, "agent": profile, "engine": engine, "model": model, "variant": variant,
        "report_to": { "root": st.config.peers.me, "session": pid }, "hops": hops, "by": by(st, parent) });
    let made = call(st, root, "POST", "/session", Some(body), 20).await;
    let rid = match made.as_ref().ok().and_then(|v| v["id"].as_str()) {
        Some(r) => r.to_string(),
        None => {
            crate::drop_session(st, &pid);
            return Err(made.err().unwrap_or_else(|| "peer returned no session".into()));
        }
    };
    let made = made.unwrap_or_default();
    crate::with_session(st, &pid, |s| {
        // made: this root started it there (removing the proxy closes it there too)
        s.info["remote"] = json!({ "root": root, "id": rid, "made": true });
        // what runs it there, as that root stamped it (a root before the roles rework names no
        // engine: unknown here, so the proxy shows none)
        for k in ["engine", "model", "harness"] {
            match made.get(k).filter(|v| !v.is_null()) {
                Some(v) => s.info[k] = v.clone(),
                None => {
                    if let Some(o) = s.info.as_object_mut() {
                        o.remove(k);
                    }
                }
            }
        }
        if hops > 0 {
            s.info["hops"] = json!(hops);
        }
    });
    Ok((pid, rid))
}

/// Creates the real session on `root` and the proxy here; posts the brief there (`parts`: the
/// brief with its files, built by tree::with_files). `hops`: how often this work has passed
/// between roots once it is there (1 = placed from here directly).
pub async fn start(st: &AppState, caller: &str, root: &str, title: &str, profile: &str, engine: Option<&str>, brief: &str, parts: Vec<Value>, model: Option<&str>, variant: Option<&str>, hops: u64) -> Result<String, String> {
    let (pid, rid) = open(st, Some(caller), root, title, Some(profile), engine, model, variant, hops).await?;
    crate::with_session(st, &pid, |s| {
        s.info["card"] = json!({ "topic": title, "brief": brief.chars().take(600).collect::<String>(), "status": "working",
            "by": caller, "root": root, "created": now_ms(), "updated": now_ms() });
    });
    // placed between two roots that are not home: home is told first, so the phone lists it and
    // no report outruns it (L6)
    crate::roots::tell_home(st, &pid, root, &rid, title, profile, caller, hops).await;
    send(st, &pid, root, &rid, parts, caller, hops).await?;
    Ok(pid)
}

/// The peer side: a finished turn's event goes home to the root that asked for this session.
pub async fn report(st: &AppState, root: &str, proxy: &str, ev: Value) {
    let body = json!({ "proxy": proxy, "event": ev });
    for attempt in 0..3u64 {
        match call(st, root, "POST", "/tree/report", Some(body.clone()), 15).await {
            Ok(_) => return,
            Err(e) => {
                eprintln!("report to {root} failed ({}/3): {e}", attempt + 1);
                tokio::time::sleep(Duration::from_secs(5 * (attempt + 1))).await;
            }
        }
    }
}

/// A root this one does not know, said plainly: `no root named "lab" is known here (known roots:
/// mac-studio, debian-box)`.
pub fn unknown_root(root: &str, known: &[String]) -> String {
    let known = if known.is_empty() { "none".to_string() } else { known.join(", ") };
    format!("no root named {root:?} is known here (known roots: {known})")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(n, u)| (n.to_string(), u.to_string())).collect()
    }

    fn hm(v: &[(&str, &str)]) -> axum::http::HeaderMap {
        let mut h = axum::http::HeaderMap::new();
        for (k, x) in v {
            h.insert(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), x.parse().unwrap());
        }
        h
    }

    #[test]
    fn per_root_tokens_from_the_directory() {
        let p = Peers::new("me".into(), "", Some("http://127.0.0.1:9/_wg/_roots".into()), None, Some("mine".into()), String::new());
        let ha = sha256_hex("token-of-a");
        let list = json!([{ "id": "rt_a", "peer_token_sha256": ha }, { "id": "rt_b" }, { "id": "bad id", "peer_token_sha256": ha },
                          { "id": "rt_c", "peer_token_sha256": "XYZ" }]);
        let got = root_token_hashes(&list);
        assert_eq!(got.len(), 1, "only a valid id with a 64-hex hash: {got:?}");
        *p.root_tokens.lock().unwrap() = got;
        // the sender's own token, for the root its WireGuard door names
        assert!(p.token_ok(&hm(&[("x-ygg-via", "wg"), ("x-ygg-from", "rt_a"), ("x-ygg-peer", "token-of-a")])));
        // another root's token, or the right token claimed for another root: refused
        assert!(!p.token_ok(&hm(&[("x-ygg-via", "wg"), ("x-ygg-from", "rt_b"), ("x-ygg-peer", "token-of-a")])));
        assert!(!p.token_ok(&hm(&[("x-ygg-via", "wg"), ("x-ygg-from", "rt_a"), ("x-ygg-peer", "token-of-b")])));
        assert!(!p.token_ok(&hm(&[("x-ygg-via", "wg"), ("x-ygg-peer", "token-of-a")])), "no door-named sender: no per-root match");
        // this root's own (shared, v0.9) token still passes; nothing else does
        assert!(p.token_ok(&hm(&[("x-ygg-peer", "mine")])));
        assert!(!p.token_ok(&hm(&[("x-ygg-peer", "nope")])));
        assert!(p.knows_root_token("rt_a") && !p.knows_root_token("rt_b"));
    }

    /// C4: only a door's refusal made before it sent anything proves the message never got there.
    #[test]
    fn only_a_refusal_before_sending_proves_nothing_was_sent() {
        assert!(refused_unsent(502, r#"{"error":"root 'thor' not linked"}"#));
        assert!(refused_unsent(502, r#"{"error":"root 'thor' unreachable: broken pipe"}"#));
        assert!(refused_unsent(502, r#"{"error":"local brain unreachable: connection refused"}"#));
        assert!(refused_unsent(504, r#"{"error":"no tunnel to root 'thor' (no answer inside WireGuard in 10s: not linked, or its key is not approved)"}"#));
        assert!(refused_unsent(503, r#"{"draining":true,"retry_after":5}"#));
        assert!(!refused_unsent(502, r#"{"error":"root 'thor' went away mid-call"}"#));
        assert!(!refused_unsent(504, r#"{"error":"root 'thor' did not answer in 120s"}"#));
        assert!(!refused_unsent(502, r#"{"error":"root 'thor': connection reset"}"#));
        assert!(!refused_unsent(502, r#"{"error":"root 'thor': network unreachable"}"#));
        assert!(!refused_unsent(404, ""));
        assert!(!refused_unsent(500, "unreachable"));
    }

    #[test]
    fn static_peers_parse() {
        assert_eq!(parse_peers(" mac = http://a:1/_root/mac/ ,, =x, y= ,lab=http://b:2"), pairs(&[("mac", "http://a:1/_root/mac"), ("lab", "http://b:2")]));
        assert!(parse_peers("").is_empty());
    }

    #[test]
    fn via_defaults_to_the_switchboard_of_from() {
        assert_eq!(origin("http://127.0.0.1:18398/_roots").as_deref(), Some("http://127.0.0.1:18398"));
        assert_eq!(origin("https://box.local?x").as_deref(), Some("https://box.local"));
        assert_eq!(origin("127.0.0.1:1/_roots"), None);
        assert_eq!(origin("http:///x"), None);
        let p = Peers::new("home".into(), "", Some("http://127.0.0.1:18398/_roots".into()), None, None, String::new());
        assert_eq!(p.via, "http://127.0.0.1:18398/_root/{id}");
        let p = Peers::new("home".into(), "", Some("http://127.0.0.1:1/_roots".into()), Some("http://10.0.0.2:9/r/{id}/".into()), None, String::new());
        assert_eq!(p.via, "http://10.0.0.2:9/r/{id}/");
        // a VIA without {id} would send every root to one place: the default instead
        let p = Peers::new("home".into(), "", Some("http://127.0.0.1:1/_roots".into()), Some("http://10.0.0.2:9/r".into()), None, String::new());
        assert_eq!(p.via, "http://127.0.0.1:1/_root/{id}");
        // a FROM that is not a URL learns nothing
        let p = Peers::new("home".into(), "", Some("/_roots".into()), None, None, String::new());
        assert!(p.from.is_none());
    }

    #[test]
    fn linked_list_parses_only_root_ids() {
        let v = json!([{ "id": "mac", "since": 1 }, { "id": "lab-2.x" }, { "id": "a/b" }, { "id": "" }, { "id": 7 }, "mac", { "name": "x" }]);
        assert_eq!(linked_ids(&v), vec!["mac".to_string(), "lab-2.x".to_string()]);
        assert!(linked_ids(&json!({ "error": "x" })).is_empty());
        assert!(!valid_id(&"a".repeat(65)) && valid_id(&"a".repeat(64)));
    }

    #[test]
    fn merge_learns_new_roots_static_wins_never_me_never_forgets() {
        let statics = pairs(&[("lab", "http://10.0.0.5:4100")]);
        let via = "http://127.0.0.1:18398/_root/{id}";
        let mut learned = vec![];
        let ids = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(merge(&statics, &mut learned, "home", via, &ids(&["mac", "home", "lab"])), ids(&["mac"]));
        assert_eq!(learned, pairs(&[("mac", "http://127.0.0.1:18398/_root/mac")]));
        // the same list again adds nothing; a new root is added after the first
        assert!(merge(&statics, &mut learned, "home", via, &ids(&["mac"])).is_empty());
        assert_eq!(merge(&statics, &mut learned, "home", via, &ids(&["pi", "mac"])), ids(&["pi"]));
        // mac unlinked: it stays known
        assert!(merge(&statics, &mut learned, "home", via, &[]).is_empty());
        assert_eq!(learned.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), vec!["mac", "pi"]);
    }

    #[test]
    fn the_trunk_names_label_roots_and_resolve_by_name_or_id() {
        let p = Peers::new("home".into(), "", Some("http://127.0.0.1:18398/_wg/_roots".into()), None, None, String::new());
        let ids: Vec<String> = ["thor-2", "rt_mNHY_KilD2NGfq0F", "loki", "net", "twin-a", "twin-b", "clash", "Other"].iter().map(|s| s.to_string()).collect();
        merge(&p.list, &mut p.learned.lock().unwrap(), &p.me, &p.via, &ids);
        let dir = json!([
            { "id": "thor-2", "name": "thor" }, { "id": "rt_mNHY_KilD2NGfq0F", "name": "sigyn" }, { "id": "loki", "name": "Loki" },
            { "id": "net", "name": "net" }, { "id": "twin-a", "name": "Twin" }, { "id": "twin-b", "name": "twin" },
            { "id": "clash", "name": "net" }, { "id": "Other", "name": "bad\nname" }
        ]);
        let labels = root_labels(&dir);
        assert_eq!(labels.len(), 6, "{labels:?}: name == id and a name with a control character are no labels");
        *p.labels.lock().unwrap() = labels;
        assert_eq!((p.label("thor-2"), p.label("rt_mNHY_KilD2NGfq0F"), p.label("loki"), p.label("net"), p.label("zzz")), ("thor".into(), "sigyn".into(), "Loki".into(), "net".into(), "zzz".into()));
        // an id always works, a name works in any case
        for (x, want) in [("thor-2", "thor-2"), ("thor", "thor-2"), ("Thor", "thor-2"), ("sigyn", "rt_mNHY_KilD2NGfq0F"), ("rt_mNHY_KilD2NGfq0F", "rt_mNHY_KilD2NGfq0F"), ("loki", "loki"), ("LOKI", "loki"), ("home", "home")] {
            assert_eq!(p.resolve(x).as_deref(), Some(want), "{x}");
        }
        // a name two roots share resolves to neither: only the ids work
        assert_eq!(p.resolve("twin"), None, "Twin and twin");
        assert_eq!(p.resolve("twin-a").as_deref(), Some("twin-a"));
        // a name that is also another root's id: the id wins, the name never reaches the other root
        assert_eq!(p.resolve("net").as_deref(), Some("net"), "net is an id first");
        assert_eq!(p.resolve("NET"), None, "net is one root's id and two roots' name: ambiguous");
        assert_eq!(p.resolve("nobody"), None);
        assert_eq!(p.canon("nobody"), "nobody");
        // a removed root is not a name anyone can type any more
        p.removed.lock().unwrap().insert("thor-2".into());
        assert_eq!(p.resolve("thor"), None);
    }

    #[test]
    fn learned_peers_resolve_like_static_ones() {
        let p = Peers::new("home".into(), "lab=http://10.0.0.5:4100", Some("http://127.0.0.1:18398/_roots".into()), None, None, String::new());
        merge(&p.list, &mut p.learned.lock().unwrap(), &p.me, &p.via, &["mac".to_string(), "lab".to_string()]);
        assert_eq!(p.names(), vec!["lab".to_string(), "mac".to_string()]);
        assert_eq!(p.url("mac").as_deref(), Some("http://127.0.0.1:18398/_root/mac"));
        assert_eq!(p.url("lab").as_deref(), Some("http://10.0.0.5:4100"));
        assert_eq!(p.url("home"), None);
    }

    #[test]
    fn view_lists_learned_roots_and_shows_a_gone_one_unreachable() {
        let peers = pairs(&[("lab", "http://10.0.0.5:4100"), ("mac", "http://127.0.0.1:1/_root/mac")]);
        let mac = json!({ "name": "mac", "note": "", "models": [{ "id": "m1", "tier": "full" }], "profiles": [],
            "hardware": { "os": "macos", "cpus": 10, "mem_gb": 32 }, "load": { "running": 0 } });
        let mut seen = HashMap::new();
        seen.insert("mac".to_string(), (1_000_000u64, mac));
        let v = view("home: no note", &peers, &seen, 1_000_000 + 60_000, &HashMap::new());
        assert!(v.starts_with("[roots] where sessions can run"), "{v}");
        assert!(v.contains("- home: no note (this root)\n"), "{v}");
        assert!(v.contains("- mac: no note · 10 cpu / 32 GB macos · 0 running · models m1 · build unknown (older brain)\n"), "{v}");
        assert!(v.contains("- lab: unreachable right now\n"), "{v}");
        // 3 minutes without an answer: unreachable, still listed
        let v = view("home: no note", &peers, &seen, 1_000_000 + 180_000, &HashMap::new());
        assert!(v.contains("- mac: unreachable right now\n"), "{v}");
    }

    #[test]
    fn polling_cadence_and_gateway_errors() {
        assert_eq!(next_poll(0, false, false), 15_000);
        assert_eq!(next_poll(0, true, true), 30_000);
        assert_eq!(next_poll(0, false, true), 30_000);
        assert!(proves_line_up(200) && proves_line_up(404) && proves_line_up(500));
        assert!(!proves_line_up(502) && !proves_line_up(503) && !proves_line_up(504));
    }
}
