//! Home's own list of the devices and roots it trusts (R1227-37, SECURITY.md "Who says yes").
//!
//! The trunk signs access tokens and the directory of roots, on a rented server. Taken over, that
//! server could sign itself a device or a root. So home does not take its word alone: beside the
//! trunk's signature, a device must hold a key home knows, and a root must be on home's list. What
//! is new waits for a yes that is SIGNED with the key of a device already on the list. At the computer itself `trunk home-list yes CODE` does the same.
//!
//! One file, `home-list.json` beside the trunk state, 0600: the bridge and the command write it,
//! under a lock; the wg node reads it. `trunk home-list on` makes it (the bridge fills it at its next
//! start) and `off` stops the asking at once; no file, or off: the trunk's word is enough. The switch
//! is this file and not a line in the config, because a bridge from before it refuses to start on a
//! line it does not know, and a release that rolls back would stay down.
//!
//! A device's key is a P-256 key its browser made and cannot export. It proves it (`POST
//! /api/home/prove`) and gets a short pass, the `bifrost_home` cookie, for the requests that come
//! through the trunk's TLS. Inside the pinned channel only the list is asked: the channel was opened
//! with the pass (`/offer`) and may outlive it, whoever opened it.
//!
//! What this cannot stop: the trunk also delivers the app's pages and carries the pass, so a trunk
//! that was taken over can act beside a device while the owner uses it, and sign a yes with that
//! device's key: it can get a device or a root of its own on the list. Not advised to be on yet
//! (review 2027-01-01, SECURITY.md).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::proto::{self, DirRoot};
use super::state::now_ms;

pub const COOKIE: &str = "bifrost_home";
/// a pass lives as long as an access token
const PASS_MS: u64 = 15 * 60_000;
const NONCE_MS: u64 = 2 * 60_000;
/// a device that stopped asking is off the list of questions after this
const ASK_MS: u64 = 10 * 60_000;
/// after a no: the same key is not asked about again for this long
const NO_MS: u64 = 60 * 60_000;
/// a device taken over at the start brings its key within this; later it asks like a new one
const KEYLESS_MS: u64 = 14 * 86_400_000;
/// devices waiting at the same time (more are told to come back)
const MAX_ASKS: usize = 5;
pub const MAX_BODY: usize = 4096;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Device {
    pub did: String,
    #[serde(default)]
    pub name: String,
    /// b64url of the uncompressed P-256 point; none = taken over at the start, no key yet
    #[serde(default)]
    pub key: Option<String>,
    pub added: u64,
    /// who said yes: a device id, `console`, `start` (in use when the list began), `first`
    pub by: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Root {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub wg_pub: String,
    #[serde(default)]
    pub peer_token_sha256: String,
    pub added: u64,
    pub by: String,
}

impl Root {
    fn is(&self, r: &DirRoot) -> bool {
        self.id == r.id && self.wg_pub == r.wg_pub && self.peer_token_sha256 == r.peer_token_sha256
    }
}

/// Something new that waits for a yes. Exactly one of `device`, `root`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Ask {
    /// what both screens show: four digits, unique among the open ones
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<Device>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<Root>,
    /// the last time it asked
    pub at: u64,
    /// when the owner said no
    #[serde(default)]
    pub no: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct List {
    /// 0 = switched on, and no bridge has filled it yet
    pub version: u64,
    /// the switch; it holds for the bridge and the wg node alike
    pub on: bool,
    pub since: u64,
    /// signs passes and nonces; never leaves this computer
    pub secret: String,
    pub devices: Vec<Device>,
    pub roots: Vec<Root>,
    #[serde(default)]
    pub asks: Vec<Ask>,
}

type Stamp = (SystemTime, u64);

fn stamp(p: &Path) -> Option<Stamp> {
    let m = std::fs::metadata(p).ok()?;
    Some((m.modified().ok()?, m.len()))
}

impl List {
    pub fn read(p: &Path) -> Result<Option<List>, String> {
        match std::fs::read_to_string(p) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("{}: {e}", p.display())),
            Ok(t) => serde_json::from_str(&t).map(Some).map_err(|e| format!("{}: {e}", p.display())),
        }
    }

    /// Is it asked at all?
    pub fn holds(&self) -> bool {
        self.on && self.version > 0
    }

    pub fn allows(&self, r: &DirRoot) -> bool {
        self.roots.iter().any(|k| k.is(r))
    }

    /// Asks that ran out go; a no is kept for an hour, so the same key does not ask at once again.
    fn tidy(&mut self, now: u64) {
        self.asks.retain(|a| match a.no {
            Some(t) => now < t + NO_MS || a.root.is_some(),
            None => a.root.is_some() || now < a.at + ASK_MS,
        });
    }

    fn code(&self) -> String {
        loop {
            let n = u32::from_le_bytes(proto::random_bytes::<4>()) % 10_000;
            let c = format!("{n:04}");
            if !self.asks.iter().any(|a| a.code == c) {
                return c;
            }
        }
    }

    /// The owner's answer to the open ask with this code. Err = there is none.
    pub fn answer(&mut self, code: &str, yes: bool, by: &str, now: u64) -> Result<String, String> {
        self.tidy(now);
        let i = self.asks.iter().position(|a| a.code == code && (a.no.is_none() || yes)).ok_or("nothing waits with this code")?;
        let name = {
            let a = &self.asks[i];
            a.device.as_ref().map(|d| d.name.clone()).or(a.root.as_ref().map(|r| r.name.clone())).unwrap_or_default()
        };
        if !yes {
            self.asks[i].no = Some(now);
            return Ok(name);
        }
        let a = self.asks.remove(i);
        if let Some(d) = a.device {
            self.devices.retain(|k| k.did != d.did);
            self.devices.push(Device { added: now, by: by.into(), ..d });
        }
        if let Some(r) = a.root {
            self.roots.retain(|k| k.id != r.id);
            self.roots.push(Root { added: now, by: by.into(), ..r });
        }
        Ok(name)
    }

    /// Take a device or a root off the list. A device's own way back is a new yes.
    pub fn forget(&mut self, id: &str) -> bool {
        let n = self.devices.len() + self.roots.len();
        self.devices.retain(|d| d.did != id);
        self.roots.retain(|r| r.id != id);
        n != self.devices.len() + self.roots.len()
    }

    /// The roots of the trunk's directory that are not on the list: asked once each (again when the
    /// key changes). Returns the names newly asked about.
    fn ask_roots(&mut self, dir: &[DirRoot], me: &str, now: u64) -> Vec<String> {
        let mut new = vec![];
        self.asks.retain(|a| a.root.as_ref().is_none_or(|r| dir.iter().any(|d| r.is(d)))); // gone from the directory
        for d in dir {
            if d.id == me || self.allows(d) || self.asks.iter().any(|a| a.root.as_ref().is_some_and(|r| r.is(d))) {
                continue;
            }
            let root = Root { id: d.id.clone(), name: clean(&d.name), wg_pub: d.wg_pub.clone(), peer_token_sha256: d.peer_token_sha256.clone(), ..Root::default() };
            new.push(root.name.clone());
            let code = self.code();
            self.asks.push(Ask { code, root: Some(root), at: now, ..Ask::default() });
        }
        new
    }
}

/// A name another machine chose, for a screen: plain characters, at most 40.
fn clean(s: &str) -> String {
    let t: String = s.chars().filter(|c| c.is_alphanumeric() || " .-_()".contains(*c)).take(40).collect();
    let t = t.trim().to_string();
    if t.is_empty() { "unnamed".into() } else { t }
}

/// Where the list lives, given the trunk state file (the bridge's and the wg node's configs name that one).
pub fn beside(state_file: &Path) -> PathBuf {
    state_file.with_file_name("home-list.json")
}

/// The bridge's start: the list, when there is one (switched off or not: the switch works while it runs).
pub fn from_config(t: &crate::config::TrunkDialSection, st: &super::state::TrunkState) -> Result<Option<Arc<Home>>, String> {
    let file = Path::new(&t.state_file);
    if !beside(file).exists() {
        return Ok(None);
    }
    let dir = proto::public_from_b64u(&t.trunk_key).and_then(|k| st.with(|s| s.directory_roots(&k))).map(|(_, r)| r).unwrap_or_default();
    let obs = crate::meter::dir_from_env(crate::meter::dir_beside(file));
    let seen = || {
        let d = obs.as_deref().map(seen_devices).unwrap_or_default();
        d.into_iter().filter(|d| st.with(|s| !s.denied(d, now_ms()))).collect()
    };
    Home::open(file, &t.root_id, seen, &dir).map(Some)
}

/// Change the file under a lock (the bridge and the command may both write). `f` says whether to keep it.
pub fn edit<T>(path: &Path, f: impl FnOnce(&mut List) -> (bool, T)) -> Result<T, String> {
    let lock = path.with_extension("lock");
    let l = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&lock).map_err(|e| format!("{}: {e}", lock.display()))?;
    l.lock().map_err(|e| format!("{}: {e}", lock.display()))?;
    let mut v = List::read(path)?.unwrap_or_default();
    let (keep, out) = f(&mut v);
    if keep {
        let text = serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?;
        proto::write_private(path, &format!("{text}\n"))?;
    }
    Ok(out)
}

/* ------------------------------------------------------------------ what a device is to home */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Ok,
    /// on the list, but this request carries no pass: prove the key, then ask again
    Unproven,
    /// not on the list
    Unknown,
}

impl Verdict {
    pub fn why(self) -> &'static str {
        match self {
            Verdict::Ok => "ok",
            Verdict::Unproven => "unproven",
            Verdict::Unknown => "unknown",
        }
    }
}

pub struct Home {
    path: PathBuf,
    root_id: String,
    held: Mutex<(Option<Stamp>, Arc<List>)>,
}

/// What an `/api/home/*` call gets back.
pub struct Answer {
    pub status: u16,
    pub body: Value,
    /// a pass to set
    pub pass: Option<String>,
}

impl Answer {
    fn new(status: u16, body: Value) -> Answer {
        Answer { status, body, pass: None }
    }
}

impl Home {
    /// Open the list, or begin it: the devices home itself saw pass its gate in the last 14 days and
    /// the roots of the directory it holds now. A list that cannot be read is an error, never "empty":
    /// the bridge must not start by trusting the trunk again.
    pub fn open(state_file: &Path, root_id: &str, seen: impl FnOnce() -> Vec<String>, dir: &[DirRoot]) -> Result<Arc<Home>, String> {
        let now = now_ms();
        let path = &beside(state_file);
        edit(path, |l| {
            if l.version == 0 {
                *l = List { version: 1, on: l.on, since: now, secret: proto::b64u(&proto::random_bytes::<32>()), ..List::default() };
                l.devices = seen().into_iter().map(|did| Device { did, added: now, by: "start".into(), ..Device::default() }).collect();
                l.roots = dir
                    .iter()
                    .filter(|r| r.id != root_id)
                    .map(|r| Root { id: r.id.clone(), name: clean(&r.name), wg_pub: r.wg_pub.clone(), peer_token_sha256: r.peer_token_sha256.clone(), added: now, by: "start".into() })
                    .collect();
                println!("  home: the list begins with {} devices and {} roots — {}", l.devices.len(), l.roots.len(), path.display());
            }
            (true, ())
        })?;
        let h = Home { path: path.into(), root_id: root_id.into(), held: Mutex::new((None, Arc::default())) };
        h.list();
        Ok(Arc::new(h))
    }

    pub fn holds(&self) -> bool {
        self.list().holds()
    }

    /// The list as it stands (re-read when the file changed; unreadable = the last good one).
    pub fn list(&self) -> Arc<List> {
        let s = stamp(&self.path);
        let mut h = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if s.is_some() && s != h.0 {
            if let Ok(Some(l)) = List::read(&self.path) {
                *h = (s, Arc::new(l));
            }
        }
        h.1.clone()
    }

    fn edit<T>(&self, f: impl FnOnce(&mut List) -> (bool, T)) -> Result<T, String> {
        let r = edit(&self.path, f);
        self.held.lock().unwrap_or_else(|e| e.into_inner()).0 = None; // two writes can share a stamp
        r
    }

    /// Still on the list (the sweep over live channels and voice rooms).
    pub fn known(&self, did: &str) -> bool {
        let (l, now) = (self.list(), now_ms());
        !l.holds() || l.devices.iter().any(|d| d.did == did && (d.key.is_some() || now < l.since + KEYLESS_MS))
    }

    pub fn verdict(&self, did: &str, pass: Option<&str>) -> Verdict {
        let l = self.list();
        let now = now_ms();
        match l.devices.iter().find(|d| d.did == did) {
            None => Verdict::Unknown,
            Some(Device { key: None, .. }) if now < l.since + KEYLESS_MS => Verdict::Ok,
            Some(Device { key: None, .. }) => Verdict::Unknown,
            Some(Device { key: Some(k), .. }) => match pass {
                Some(p) if opened(&l, "pass", &format!("{did} {k}"), p, now) => Verdict::Ok,
                _ => Verdict::Unproven,
            },
        }
    }

    /// The trunk sent a directory: what is new in it waits for a yes.
    pub fn saw_roots(&self, dir: &[DirRoot]) {
        let l = self.list();
        let known = |d: &DirRoot| d.id == self.root_id || l.allows(d) || l.asks.iter().any(|a| a.root.as_ref().is_some_and(|r| r.is(d)));
        let stale = l.asks.iter().any(|a| a.root.as_ref().is_some_and(|r| !dir.iter().any(|d| r.is(d))));
        if dir.iter().all(known) && !stale {
            return;
        }
        match self.edit(|l| (true, l.ask_roots(dir, &self.root_id, now_ms()))) {
            Ok(new) => new.iter().for_each(|n| println!("  home: a new root '{n}' waits for a yes — it reaches nothing until then")),
            Err(e) => eprintln!("  home: {e}"),
        }
    }

    pub fn nonce(&self, did: &str) -> String {
        seal(&self.list(), "nonce", did, now_ms() + NONCE_MS)
    }

    /// `/api/home/<what>` for a device whose token the trunk signed and home checked.
    pub fn handle(&self, method: &str, what: &str, did: &str, admin: bool, trusted: bool, body: &[u8]) -> Answer {
        let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        match (method, what) {
            ("POST", "prove") => self.prove(did, &v),
            _ if !trusted => Answer::new(401, json!({ "why": "unknown", "reauth": "home" })),
            ("GET", "list") => self.shown(did),
            ("POST", "answer") => self.answered(did, admin, &v),
            _ => Answer::new(404, json!({ "error": "not here" })),
        }
    }

    /// `{key, name, nonce, sig}`: sig over "ygg-home prove\n<did>\n<nonce>\n<key>".
    fn prove(&self, did: &str, v: &Value) -> Answer {
        let nonce = || self.nonce(did);
        let s = |k: &str| v[k].as_str().unwrap_or_default();
        let (key, now) = (s("key"), now_ms());
        if !opened(&self.list(), "nonce", did, s("nonce"), now) {
            return Answer::new(400, json!({ "state": "again", "did": did, "nonce": nonce() }));
        }
        if !signed(key, &["ygg-home prove", did, s("nonce"), key], s("sig")) {
            return Answer::new(400, json!({ "state": "bad", "error": "the key does not prove itself", "did": did, "nonce": nonce() }));
        }
        let name = clean(s("name"));
        let r = self.edit(|l| {
            l.tidy(now);
            let fresh = now < l.since + KEYLESS_MS;
            let first = fresh && l.devices.is_empty();
            if let Some(d) = l.devices.iter_mut().find(|d| d.did == did) {
                if d.key.as_deref() == Some(key) {
                    return (false, Ok("ok"));
                }
                if d.key.is_none() && fresh {
                    d.key = Some(key.into());
                    d.name = name.clone();
                    return (true, Ok("ok"));
                }
            } else if first {
                l.devices.push(Device { did: did.into(), name: name.clone(), key: Some(key.into()), added: now, by: "first".into() });
                return (true, Ok("ok"));
            }
            if let Some(a) = l.asks.iter_mut().find(|a| a.device.as_ref().is_some_and(|d| d.did == did && d.key.as_deref() == Some(key))) {
                if a.no.is_some() {
                    return (false, Ok("no"));
                }
                // once a minute is enough to say it is still there
                let write = now > a.at + 60_000;
                a.at = now;
                return (write, Err(a.code.clone()));
            }
            l.asks.retain(|a| a.device.as_ref().is_none_or(|d| d.did != did) || a.no.is_some()); // its last key
            if l.asks.iter().filter(|a| a.device.is_some() && a.no.is_none()).count() >= MAX_ASKS {
                return (true, Ok("full"));
            }
            let code = l.code();
            l.asks.push(Ask { code: code.clone(), device: Some(Device { did: did.into(), name: name.clone(), key: Some(key.into()), ..Device::default() }), at: now, ..Ask::default() });
            println!("  home: a new device '{name}' waits for a yes (code {code})");
            (true, Err(code))
        });
        match r {
            Err(e) => {
                eprintln!("  home: {e}");
                Answer::new(503, json!({ "state": "again", "did": did, "nonce": nonce() }))
            }
            Ok(Err(code)) => Answer::new(200, json!({ "state": "waiting", "code": code, "did": did, "nonce": nonce() })),
            Ok(Ok("ok")) => {
                let pass = seal(&self.list(), "pass", &format!("{did} {key}"), now + PASS_MS);
                Answer { status: 200, body: json!({ "state": "ok" }), pass: Some(pass) }
            }
            Ok(Ok(state)) => Answer::new(200, json!({ "state": state, "did": did, "nonce": nonce() })),
        }
    }

    fn shown(&self, did: &str) -> Answer {
        let l = self.list();
        let now = now_ms();
        let asks: Vec<Value> = l
            .asks
            .iter()
            .filter(|a| a.no.is_none() && (a.root.is_some() || now < a.at + ASK_MS))
            .map(|a| {
                let (kind, name, id) = match (&a.device, &a.root) {
                    (Some(d), _) => ("device", &d.name, &d.did),
                    (_, Some(r)) => ("root", &r.name, &r.id),
                    _ => ("", &a.code, &a.code),
                };
                let again = l.devices.iter().any(|d| d.did == *id) || l.roots.iter().any(|r| r.id == *id);
                json!({ "code": a.code, "kind": kind, "name": name, "at": a.at, "again": again })
            })
            .collect();
        let devices: Vec<Value> = l.devices.iter().map(|d| json!({ "id": d.did, "name": d.name, "added": d.added, "by": d.by, "key": d.key.is_some() })).collect();
        let roots: Vec<Value> = l.roots.iter().map(|r| json!({ "id": r.id, "name": r.name, "added": r.added, "by": r.by })).collect();
        Answer::new(200, json!({ "me": did, "asks": asks, "devices": devices, "roots": roots, "nonce": self.nonce(did) }))
    }

    /// `{what: "yes"|"no"|"forget", id, nonce, sig}`: sig over "ygg-home answer\n<did>\n<nonce>\n<what>\n<id>",
    /// with the key of the device that answers. The pass is not enough: it crossed the trunk's TLS.
    fn answered(&self, did: &str, admin: bool, v: &Value) -> Answer {
        let s = |k: &str| v[k].as_str().unwrap_or_default();
        let (what, id, now) = (s("what"), s("id"), now_ms());
        let no = |status, e: &str| Answer::new(status, json!({ "error": e, "nonce": self.nonce(did) }));
        let l = self.list();
        let Some(key) = l.devices.iter().find(|d| d.did == did).and_then(|d| d.key.clone()) else {
            return no(403, "this device has no key at home yet");
        };
        if !admin {
            return no(403, "only an admin device says yes");
        }
        if !opened(&l, "nonce", did, s("nonce"), now) {
            return no(409, "too old, once more");
        }
        if !signed(&key, &["ygg-home answer", did, s("nonce"), what, id], s("sig")) {
            return no(403, "not signed by this device");
        }
        let r = self.edit(|l| match what {
            "yes" | "no" => match l.answer(id, what == "yes", did, now) {
                Ok(n) => (true, Ok(n)),
                Err(e) => (false, Err(e)),
            },
            "forget" if id == did => (false, Err("a device does not take itself off".to_string())),
            "forget" => {
                let gone = l.forget(id);
                (gone, gone.then(|| id.to_string()).ok_or("not on the list".to_string()))
            }
            _ => (false, Err("yes, no or forget".to_string())),
        });
        match r {
            Ok(Ok(name)) => {
                println!("  home: {what} — {name} (by {did})");
                self.shown(did)
            }
            Ok(Err(e)) => no(404, &e),
            Err(e) => {
                eprintln!("  home: {e}");
                no(503, "home could not write its list")
            }
        }
    }
}

/* ------------------------------------------------------------------ passes, nonces, signatures */

fn mac(l: &List, kind: &str, who: &str, until: u64) -> String {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, l.secret.as_bytes());
    proto::b64u(ring::hmac::sign(&key, format!("{kind}\n{who}\n{until}").as_bytes()).as_ref())
}

fn seal(l: &List, kind: &str, who: &str, until: u64) -> String {
    format!("{until}.{}", mac(l, kind, who, until))
}

fn opened(l: &List, kind: &str, who: &str, sealed: &str, now: u64) -> bool {
    let Some((until, m)) = sealed.split_once('.') else { return false };
    let Ok(until) = until.parse::<u64>() else { return false };
    !l.secret.is_empty() && until > now && proto::ct_eq(m.as_bytes(), mac(l, kind, who, until).as_bytes())
}

/// An ECDSA P-256 / SHA-256 signature as WebCrypto writes it (r || s) over the lines.
fn signed(key: &str, lines: &[&str], sig: &str) -> bool {
    let (Some(k), Some(s)) = (proto::unb64u(key), proto::unb64u(sig)) else { return false };
    // a line cannot smuggle another line in
    k.len() == 65
        && lines.iter().all(|l| !l.contains('\n'))
        && ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_FIXED, k).verify(lines.join("\n").as_bytes(), &s).is_ok()
}

/// The devices this home let through its own gate (its meter's `stream` lines; the meter keeps 14 days).
pub fn seen_devices(obs: &Path) -> Vec<String> {
    let oldest = SystemTime::now() - std::time::Duration::from_secs(crate::meter::KEEP_DAYS * 86_400);
    let mut out = std::collections::BTreeSet::new();
    for e in std::fs::read_dir(obs).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.starts_with("bridge-events-") || e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t < oldest) {
            continue;
        }
        for line in std::fs::read_to_string(e.path()).unwrap_or_default().lines().filter(|l| l.contains("\"gate\":\"ok\"")) {
            if let Some(d) = serde_json::from_str::<Value>(line).ok().and_then(|v| v["device"].as_str().map(str::to_string)) {
                out.insert(d);
            }
        }
    }
    out.into_iter().filter(|d| d.starts_with("dev_")).collect()
}

/* ------------------------------------------------------------------ at the computer itself */

/// `trunk home-list [--file F] [on | off | yes CODE | no CODE | forget ID]`
pub fn cmd(args: &[String]) -> i32 {
    let mut file = std::env::var("HOME").map(|h| PathBuf::from(h).join(".local/share/yggdrasil/hub/state/home-list.json")).unwrap_or_default();
    let mut rest = vec![];
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match (a.as_str(), it.as_slice().first()) {
            ("--file", Some(f)) => {
                file = f.into();
                it.next();
            }
            _ => rest.push(a.as_str()),
        }
    }
    let now = now_ms();
    let r: Result<(), String> = match rest[..] {
        [] => List::read(&file).and_then(|l| l.ok_or(format!("{}: no list here", file.display()))).map(|l| {
            println!("{}", if l.holds() { "on" } else if l.on { "on from the bridge's next start" } else { "off: the trunk's word is enough" });
            for a in l.asks.iter().filter(|a| a.no.is_none() && (a.root.is_some() || now < a.at + ASK_MS)) {
                let (kind, name) = a.device.as_ref().map(|d| ("device", &d.name)).or(a.root.as_ref().map(|r| ("root", &r.name))).unwrap_or(("", &a.code));
                println!("waits    {}  {kind} '{name}'", a.code);
            }
            l.devices.iter().for_each(|d| println!("device   {}  {}  {}{}", d.did, d.name, proto::rfc3339(d.added), if d.key.is_some() { "" } else { "  (no key yet)" }));
            l.roots.iter().for_each(|r| println!("root     {}  {}  {}", r.id, r.name, proto::rfc3339(r.added)));
        }),
        [what @ ("on" | "off")] => match file.parent().is_some_and(|d| d.is_dir()) {
            true => edit(&file, |l| {
                l.on = what == "on";
                (true, l.holds() || !l.on)
            })
            .map(|now| println!("{what}{}", if now { "" } else { ": from the bridge's next start" })),
            false => Err(format!("{}: no such folder", file.display())),
        },
        [what @ ("yes" | "no" | "forget"), id] if file.exists() => edit(&file, |l| {
            let r = match what {
                "forget" => l.forget(id).then(|| id.to_string()).ok_or("not on the list".to_string()),
                _ => l.answer(id, what == "yes", "console", now),
            };
            (r.is_ok(), r)
        })
        .and_then(|r| r)
        .map(|n| println!("{what}: {n}")),
        [_, _] => Err(format!("{}: no list here", file.display())),
        _ => Err("usage: home-list [--file F] [on | off | yes CODE | no CODE | forget ID]".into()),
    };
    match r {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("home-list: {e}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING as ALG};

    struct Key(EcdsaKeyPair, String);
    impl Key {
        fn new() -> Key {
            let rng = ring::rand::SystemRandom::new();
            let k = EcdsaKeyPair::from_pkcs8(&ALG, EcdsaKeyPair::generate_pkcs8(&ALG, &rng).unwrap().as_ref(), &rng).unwrap();
            let public = proto::b64u(k.public_key().as_ref());
            Key(k, public)
        }
        fn sign(&self, lines: &[&str]) -> String {
            proto::b64u(self.0.sign(&ring::rand::SystemRandom::new(), lines.join("\n").as_bytes()).unwrap().as_ref())
        }
        fn prove(&self, h: &Home, did: &str) -> Answer {
            let n = h.nonce(did);
            let b = json!({ "key": self.1, "name": "Pixel <b>", "nonce": n, "sig": self.sign(&["ygg-home prove", did, &n, &self.1]) });
            h.handle("POST", "prove", did, true, false, b.to_string().as_bytes())
        }
        fn say(&self, h: &Home, did: &str, what: &str, id: &str) -> Answer {
            let n = h.nonce(did);
            let b = json!({ "what": what, "id": id, "nonce": n, "sig": self.sign(&["ygg-home answer", did, &n, what, id]) });
            h.handle("POST", "answer", did, true, true, b.to_string().as_bytes())
        }
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ygg-home-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("trunk-state.json");
        assert_eq!(cmd(&["--file".into(), beside(&f).display().to_string(), "on".into()]), 0);
        f
    }

    fn root(id: &str, wg: &str) -> DirRoot {
        DirRoot {
            id: id.into(),
            name: id.into(),
            wg_pub: wg.into(),
            wg_addr: "10.0.0.2".into(),
            dtls_fp: String::new(),
            has_app: false,
            has_voice: false,
            online: true,
            peer_token_sha256: "t".into(),
        }
    }

    #[test]
    fn a_new_device_waits_for_a_signed_yes() {
        let f = dir("device");
        let h = Home::open(&f, "rt_me", || vec!["dev_a".into()], &[]).unwrap();
        // in use when the list began: passes, then brings its key and needs the pass
        assert_eq!(h.verdict("dev_a", None), Verdict::Ok);
        let a = Key::new();
        let pass = a.prove(&h, "dev_a").pass.unwrap();
        assert_eq!(h.verdict("dev_a", None), Verdict::Unproven);
        assert_eq!(h.verdict("dev_a", Some(&pass)), Verdict::Ok);
        assert_eq!(h.verdict("dev_b", Some(&pass)), Verdict::Unknown, "a pass is one device's");
        // the trunk signs itself a device: it only gets to ask
        let b = Key::new();
        let r = b.prove(&h, "dev_b");
        assert!(r.pass.is_none());
        let code = r.body["code"].as_str().unwrap().to_string();
        assert_eq!(b.prove(&h, "dev_b").body["code"], code.as_str(), "asking on keeps the number");
        assert_eq!(h.verdict("dev_b", None), Verdict::Unknown);
        assert_eq!(h.list().asks[0].device.as_ref().unwrap().name, "Pixel b");
        // a yes signed with any other key is no yes, even with dev_a's pass
        assert_eq!(b.say(&h, "dev_a", "yes", &code).status, 403);
        assert_eq!(b.say(&h, "dev_b", "yes", &code).status, 403);
        assert!(b.prove(&h, "dev_b").pass.is_none());
        assert_eq!(a.say(&h, "dev_a", "yes", &code).status, 200);
        assert!(b.prove(&h, "dev_b").pass.is_some());
        // taken off: out at once, and it asks again
        assert_eq!(a.say(&h, "dev_a", "forget", "dev_b").status, 200);
        assert!(!h.known("dev_b"));
        assert_eq!(b.prove(&h, "dev_b").body["state"], "waiting");
    }

    #[test]
    fn a_known_device_with_another_key_asks_and_the_old_key_stays() {
        let h = Home::open(&dir("rekey"), "rt_me", || vec!["dev_a".into()], &[]).unwrap();
        let (a, thief) = (Key::new(), Key::new());
        let pass = a.prove(&h, "dev_a").pass.unwrap();
        let r = thief.prove(&h, "dev_a");
        assert_eq!(r.body["state"], "waiting");
        assert_eq!(h.verdict("dev_a", Some(&pass)), Verdict::Ok);
        let code = r.body["code"].as_str().unwrap();
        assert_eq!(a.say(&h, "dev_a", "no", code).status, 200);
        assert_eq!(thief.prove(&h, "dev_a").body["state"], "no");
        assert!(a.prove(&h, "dev_a").pass.is_some());
    }

    #[test]
    fn an_answer_needs_a_fresh_nonce_an_admin_and_its_own_words() {
        let h = Home::open(&dir("answer"), "rt_me", || vec!["dev_a".into()], &[]).unwrap();
        let (a, b) = (Key::new(), Key::new());
        a.prove(&h, "dev_a");
        let code = b.prove(&h, "dev_b").body["code"].as_str().unwrap().to_string();
        let n = h.nonce("dev_a");
        let sig = a.sign(&["ygg-home answer", "dev_a", &n, "no", &code]);
        let send = |admin: bool, trusted: bool, what: &str, n: &str| {
            let b = json!({ "what": what, "id": code, "nonce": n, "sig": sig });
            h.handle("POST", "answer", "dev_a", admin, trusted, b.to_string().as_bytes()).status
        };
        assert_eq!(send(true, true, "yes", &n), 403, "a no cannot be turned into a yes");
        assert_eq!(send(false, true, "no", &n), 403);
        assert_eq!(send(true, false, "no", &n), 401);
        assert_eq!(send(true, true, "no", &seal(&h.list(), "nonce", "dev_a", now_ms() - 1)), 409);
        assert_eq!(send(true, true, "no", &n), 200);
        assert_eq!(a.say(&h, "dev_a", "forget", "dev_a").status, 404, "not itself");
    }

    #[test]
    fn a_new_root_or_a_changed_key_waits_and_home_starts_with_what_it_has() {
        let f = dir("roots");
        let (thor, evil) = (root("thor", "k1"), root("evil", "k9"));
        let h = Home::open(&f, "rt_me", Vec::new, &[thor.clone(), root("rt_me", "k0")]).unwrap();
        h.saw_roots(&[thor.clone()]);
        assert!(h.list().asks.is_empty());
        h.saw_roots(&[thor.clone(), evil.clone()]);
        h.saw_roots(&[thor.clone(), evil.clone()]);
        assert_eq!(h.list().asks.len(), 1);
        assert!(!h.list().allows(&evil));
        let swapped = root("thor", "k2");
        h.saw_roots(&[swapped.clone(), evil.clone()]);
        assert!(!h.list().allows(&swapped));
        assert_eq!(h.list().asks.len(), 2);
        let code = h.list().asks.iter().find(|a| a.root.as_ref().unwrap().id == "thor").unwrap().code.clone();
        assert_eq!(cmd(&["--file".into(), beside(&f).display().to_string(), "yes".into(), code]), 0);
        assert!(h.list().allows(&swapped) && !h.list().allows(&thor));
        // a later start does not take the directory's word again
        drop(h);
        let h = Home::open(&f, "rt_me", || vec!["dev_x".into()], &[evil.clone()]).unwrap();
        assert!(!h.list().allows(&evil) && !h.known("dev_x"));
        // a list that cannot be read never means "trust everyone"
        std::fs::write(beside(&f), "{").unwrap();
        assert!(Home::open(&f, "rt_me", || vec!["dev_x".into()], &[evil]).is_err());
    }

    #[test]
    fn the_switch_works_while_the_bridge_runs() {
        let f = dir("switch");
        let sw = |w: &str| assert_eq!(cmd(&["--file".into(), beside(&f).display().to_string(), w.into()]), 0);
        assert!(!List::read(&beside(&f)).unwrap().unwrap().holds(), "not before a bridge filled it");
        let h = Home::open(&f, "rt_me", || vec!["dev_a".into()], &[]).unwrap();
        assert!(h.holds() && !h.known("dev_b"));
        sw("off");
        assert!(!h.holds() && h.known("dev_b"));
        drop(h);
        let h = Home::open(&f, "rt_me", Vec::new, &[]).unwrap();
        assert!(!h.holds(), "a start does not switch it on");
        sw("on");
        assert!(h.holds() && h.known("dev_a") && !h.known("dev_b"));
    }

    #[test]
    fn an_empty_list_takes_the_first_device_and_only_that_one() {
        let h = Home::open(&dir("first"), "rt_me", Vec::new, &[]).unwrap();
        assert!(Key::new().prove(&h, "dev_a").pass.is_some());
        assert_eq!(Key::new().prove(&h, "dev_b").body["state"], "waiting");
    }
}
