//! Device credentials — the S1 auth seam, shared contract between the app
//! (mints / rotates / revokes) and the bridge (verifies). One JSON file, two
//! runtimes; the app is the only writer (atomic rename), the bridge only
//! ever reads. Both schemas the app has written are read here, in ONE file:
//!
//! v1 (camelCase, the tree's app / installer / rootlink-sim):
//!   { "devices": [ { "id", "name", "tokenHash", "created", "revoked",
//!                    "roots": ["mac-a", …] } ] }
//!   tokenHash = lowercase hex sha256 of a NON-expiring bearer token, no
//!   region. `roots` is the v4 TOKEN LAW allowlist (missing = local only).
//!
//! v2 (camelCase, pwa/lib/devices.ts — v0.9 pairing):
//!   { "version": 2, "killEpoch": n,
//!     "devices": [ { "id", "revoked",
//!                    "access": [ { "hash", "exp" (unix ms), "region" } ] } ] }
//!   Access tokens are short-lived and region-bound; the bridge also re-checks
//!   every LIVE peer (revocation / kill epoch / expiry) — see bridge.rs.
//!
//! A device may carry either credential (or, mid-migration, both). Raw tokens
//! never touch the file.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

pub fn hash_token(raw: &str) -> String {
    let d = Sha256::digest(raw.trim().as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// `exp_ms` of a v1 credential: it never expires.
pub const NO_EXPIRY: u64 = u64::MAX;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Deny {
    Missing,
    Invalid,
    Expired,
    Revoked,
    Region,
}

impl Deny {
    pub fn why(self) -> &'static str {
        match self {
            Deny::Missing => "missing",
            Deny::Invalid => "invalid",
            Deny::Expired => "expired",
            Deny::Revoked => "revoked",
            Deny::Region => "region",
        }
    }
    /// what the client must do next (same contract as the PWA middleware); a bridge in trunk
    /// mode (v1, CONTRACTS.md C3) says `login` where v0.9 says `pair`
    pub fn reauth(self) -> &'static str {
        match self {
            Deny::Expired | Deny::Region => "refresh",
            _ if V1_WORDS.load(std::sync::atomic::Ordering::Relaxed) => "login",
            _ => "pair",
        }
    }
}

/// The JSON of every edge 401 (`why` + what the client does next). In v1 words (a trunk-mode store
/// is open) it is the C3 body, `{why, reauth}` and nothing else: the app tells v1 from v0.9 by the
/// missing "error" (components/device-auth.tsx isV1) — with it, a v1 phone whose access token ran
/// out took the v0.9 path (/api/pair/refresh, refused) and landed on /pair?unpaired=1 (simulator 12-14).
pub fn deny_body(why: &str, reauth: &str) -> String {
    if V1_WORDS.load(std::sync::atomic::Ordering::Relaxed) {
        serde_json::json!({ "why": why, "reauth": reauth }).to_string()
    } else {
        serde_json::json!({ "error": "device token required", "why": why, "reauth": reauth }).to_string()
    }
}

/// Set once a trunk-mode store is opened: this process answers in v1 words.
static V1_WORDS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

impl From<crate::v1::state::Why> for Deny {
    fn from(w: crate::v1::state::Why) -> Deny {
        use crate::v1::state::Why;
        match w {
            Why::Missing => Deny::Missing,
            Why::Invalid => Deny::Invalid,
            Why::Expired => Deny::Expired,
            Why::Region => Deny::Region,
            Why::Revoked => Deny::Revoked,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Grant {
    pub device: String,
    /// unix ms; NO_EXPIRY for a v1 credential
    pub exp_ms: u64,
    /// the region the grant was checked in
    pub region: String,
    /// v4 TOKEN LAW: the device's root allowlist (empty = local root only)
    pub roots: Vec<String>,
}

#[derive(Default)]
struct Snapshot {
    epoch: u64,
    /// when the kill switch last moved the epoch (unix ms; the app's `killedAt`)
    killed_at: Option<u64>,
    /// device id → revoked
    revoked: HashMap<String, bool>,
    /// device id → v4 root allowlist claim
    roots: HashMap<String, Vec<String>>,
    /// device id → when it was revoked (unix ms; the app's `revokedAt`)
    revoked_at: HashMap<String, u64>,
    /// v2 access hash → (device, exp ms, region)
    access: HashMap<String, (String, u64, String)>,
    /// v1 tokenHash → device
    v1: HashMap<String, String>,
}

pub struct TokenStore {
    path: PathBuf,
    cache: std::sync::Mutex<(Instant, Snapshot)>,
    /// trunk mode (v1): PASETO access tokens checked offline against the trunk's keys, kill epoch
    /// and deny-list (trunk-state.json, kept live by the bridge's link) — never devices.json
    trunk: Option<std::sync::Arc<crate::v1::state::TrunkState>>,
    /// trunk mode: home's own list, when the config names one
    home: Option<std::sync::Arc<crate::v1::home::Home>>,
}

const RELOAD: Duration = Duration::from_millis(300);

impl TokenStore {
    pub fn open(path: impl Into<PathBuf>) -> TokenStore {
        TokenStore {
            path: path.into(),
            cache: std::sync::Mutex::new((Instant::now() - Duration::from_secs(3600), Snapshot::default())),
            trunk: None,
            home: None,
        }
    }

    /// Trunk mode: the checks of CONTRACTS.md C3 against the live trunk state.
    pub fn open_trunk(state: std::sync::Arc<crate::v1::state::TrunkState>) -> TokenStore {
        V1_WORDS.store(true, std::sync::atomic::Ordering::Relaxed);
        TokenStore {
            path: state.path.clone().unwrap_or_default(),
            cache: std::sync::Mutex::new((Instant::now(), Snapshot::default())),
            trunk: Some(state),
            home: None,
        }
    }

    pub fn with_home(mut self, home: Option<std::sync::Arc<crate::v1::home::Home>>) -> TokenStore {
        self.home = home;
        self
    }

    pub fn home(&self) -> Option<&std::sync::Arc<crate::v1::home::Home>> {
        self.home.as_ref()
    }

    /// (device, is it an admin's) of a token the trunk signed and that is good here and now.
    pub fn signed_in(&self, raw: &str, region: &str) -> Option<(String, bool)> {
        let c = self.trunk.as_ref()?.check(raw, region).ok()?;
        Some((c.did, c.role == "admin"))
    }

    pub fn is_trunk(&self) -> bool {
        self.trunk.is_some()
    }

    /// The tree's roots registry the app keeps beside the devices file (BIFROST_ROOTS_FILE wins,
    /// as in the app's lib/roots.ts).
    pub fn roots_file(&self) -> PathBuf {
        match std::env::var("BIFROST_ROOTS_FILE") {
            Ok(f) if !f.trim().is_empty() => PathBuf::from(f.trim()),
            _ => self.path.with_file_name("roots.json"),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&Snapshot) -> T) -> T {
        self.with_fresh(false, f)
    }

    fn with_fresh<T>(&self, force: bool, f: impl FnOnce(&Snapshot) -> T) -> T {
        let mut c = self.cache.lock().unwrap();
        if force || c.0.elapsed() > RELOAD {
            c.0 = Instant::now();
            c.1 = std::fs::read_to_string(&self.path)
                .ok()
                .and_then(|t| serde_json::from_str::<RegFile>(&t).ok())
                .map(|r| r.snapshot())
                .unwrap_or_default();
        }
        f(&c.1)
    }

    /// A live credential usable from `region`: a v2 access token (unexpired,
    /// issued in this region) or a v1 device token (no expiry, no region).
    /// A token minted milliseconds ago may postdate the cache: a miss
    /// re-reads the file once.
    pub fn check(&self, raw: &str, region: &str) -> Result<Grant, Deny> {
        if let Some(t) = &self.trunk {
            return t
                .check(raw, region)
                .map(|c| Grant { device: c.did, exp_ms: c.exp_ms, region: region.to_string(), roots: vec![] })
                .map_err(Deny::from);
        }
        match self.lookup(raw, region, false) {
            Err(Deny::Invalid) => self.lookup(raw, region, true),
            other => other,
        }
    }

    fn lookup(&self, raw: &str, region: &str, force: bool) -> Result<Grant, Deny> {
        let raw = raw.trim();
        if raw.len() < 16 {
            return Err(Deny::Missing);
        }
        let hash = hash_token(raw);
        self.with_fresh(force, |s| {
            let roots = |dev: &str| s.roots.get(dev).cloned().unwrap_or_default();
            if let Some((device, exp, reg)) = s.access.get(&hash) {
                if s.revoked.get(device).copied().unwrap_or(true) {
                    return Err(Deny::Revoked);
                }
                if *exp < now_ms() {
                    return Err(Deny::Expired);
                }
                if reg != region {
                    return Err(Deny::Region);
                }
                return Ok(Grant {
                    device: device.clone(),
                    exp_ms: *exp,
                    region: region.to_string(),
                    roots: roots(device),
                });
            }
            let device = s.v1.get(&hash).ok_or(Deny::Invalid)?;
            if s.revoked.get(device).copied().unwrap_or(true) {
                return Err(Deny::Revoked);
            }
            Ok(Grant {
                device: device.clone(),
                exp_ms: NO_EXPIRY,
                region: region.to_string(),
                roots: roots(device),
            })
        })
    }

    /// The device still exists and is not revoked.
    pub fn device_live(&self, id: &str) -> bool {
        if let Some(t) = &self.trunk {
            return !id.is_empty() && t.with(|s| !s.denied(id, now_ms())) && self.home.as_ref().is_none_or(|h| h.known(id));
        }
        self.with(|s| s.revoked.get(id) == Some(&false))
    }

    /// Every device that exists and is not revoked, read from the file now (never the cache):
    /// the hub's WireGuard node takes it between two reads of roots.json (wg.rs Source::read).
    pub fn live_devices_now(&self) -> std::collections::HashSet<String> {
        self.with_fresh(true, |s| s.revoked.iter().filter(|(_, r)| !**r).map(|(id, _)| id.clone()).collect())
    }

    /// v4 root-link: the link-token `dev` claim names a device ID (never a
    /// bearer token) — it must be a known, unrevoked device. A device paired
    /// milliseconds ago may postdate the cache: a miss re-reads the file once
    /// (the same law as `check`).
    pub fn knows_dev(&self, id: &str) -> bool {
        if self.trunk.is_some() {
            return self.device_live(id);
        }
        self.device_live(id) || self.with_fresh(true, |s| s.revoked.get(id) == Some(&false))
    }

    pub fn kill_epoch(&self) -> u64 {
        if let Some(t) = &self.trunk {
            return t.with(|s| s.kill_epoch);
        }
        self.with(|s| s.epoch)
    }

    /// When the kill switch last fired (unix ms) — the meter's kill → cut time.
    pub fn killed_at(&self) -> Option<u64> {
        if let Some(t) = &self.trunk {
            return *t.killed_at.lock().unwrap_or_else(|e| e.into_inner());
        }
        self.with(|s| s.killed_at)
    }

    /// When the app revoked this device (unix ms), if it did — the meter's revoke → cut time.
    pub fn revoked_at(&self, id: &str) -> Option<u64> {
        if let Some(t) = &self.trunk {
            return t.revoked_at.lock().unwrap_or_else(|e| e.into_inner()).get(id).copied();
        }
        self.with(|s| s.revoked_at.get(id).copied())
    }

    /// The device a raw credential belongs to, whatever its state (a refused token's device,
    /// for the meter: which device a region refusal or an expiry hit). Never the token itself.
    pub fn device_of(&self, raw: &str) -> Option<String> {
        if let Some(t) = &self.trunk {
            let (c, _) = t.with(|s| crate::v1::state::signed_claims(s, raw.trim(), now_ms()))?;
            return c["did"].as_str().map(str::to_string);
        }
        let raw = raw.trim();
        if raw.len() < 16 {
            return None;
        }
        let hash = hash_token(raw);
        self.with(|s| s.access.get(&hash).map(|(d, _, _)| d.clone()).or_else(|| s.v1.get(&hash).cloned()))
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegFile {
    #[serde(default)]
    kill_epoch: u64,
    #[serde(default)]
    killed_at: Option<String>,
    #[serde(default)]
    devices: Vec<DeviceEntry>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceEntry {
    /// v2 always writes it; v1 writers (devices.ts v1) did too — a v1 entry
    /// without one is keyed by its token hash
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    revoked: bool,
    /// v1 credential: non-expiring, region-free
    #[serde(default)]
    token_hash: Option<String>,
    /// v2 credentials: expiring, region-bound
    #[serde(default)]
    access: Vec<AccessEntry>,
    /// v4 TOKEN LAW: roots this device may name. Missing = local root only.
    #[serde(default)]
    roots: Vec<String>,
    /// ISO time the app revoked it (devices.ts revokeIn)
    #[serde(default)]
    revoked_at: Option<String>,
}

#[derive(serde::Deserialize)]
struct AccessEntry {
    hash: String,
    exp: u64,
    #[serde(default)]
    region: String,
}

impl RegFile {
    fn snapshot(self) -> Snapshot {
        let mut s = Snapshot {
            epoch: self.kill_epoch,
            killed_at: self.killed_at.as_deref().and_then(parse_iso_ms),
            ..Default::default()
        };
        for d in self.devices {
            let Some(id) = d.id.or_else(|| d.token_hash.as_ref().map(|h| format!("v1:{h}"))) else {
                continue;
            };
            s.revoked.insert(id.clone(), d.revoked);
            if let Some(ms) = d.revoked_at.as_deref().and_then(parse_iso_ms) {
                s.revoked_at.insert(id.clone(), ms);
            }
            s.roots.insert(id.clone(), d.roots);
            if let Some(h) = d.token_hash {
                s.v1.insert(h.to_ascii_lowercase(), id.clone());
            }
            for a in d.access {
                s.access.insert(a.hash, (id.clone(), a.exp, a.region));
            }
        }
        s
    }
}

/// `2026-11-23T11:41:17.123Z` (JS toISOString) → unix ms. UTC only (what the app writes).
pub fn parse_iso_ms(t: &str) -> Option<u64> {
    let b = t.as_bytes();
    if !t.is_ascii() || b.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || !t.ends_with('Z') {
        return None;
    }
    let n = |r: std::ops::Range<usize>| t.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (hh, mm, ss) = (n(11..13)?, n(14..16)?, n(17..19)?);
    let frac = t[19..t.len() - 1].strip_prefix('.').unwrap_or("");
    let ms = if frac.is_empty() { 0 } else { format!("{:0<3}", &frac[..frac.len().min(3)]).parse::<i64>().ok()? };
    // days from civil (Howard Hinnant)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(((days * 86_400 + hh * 3600 + mm * 60 + ss) * 1000) + ms).ok()
}

/// Extract bearer credentials from an Authorization header value.
pub fn bearer(header_value: &str) -> Option<&str> {
    let v = header_value.trim();
    v.strip_prefix("Bearer ")
        .or_else(|| v.strip_prefix("bearer "))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The bridge in trunk mode (v1): the same gate API, answered from the trunk's state (C3).
    #[cfg(feature = "bridge")]
    #[test]
    fn trunk_mode_gate() {
        use crate::v1::proto::{kid_of, paseto_v4_sign, rfc3339, SignKey};
        let st = crate::v1::state::TrunkState::open(None, "https://t", "tk", "rt_a");
        let k = SignKey::generate();
        st.update(|s| s.keys.push(crate::v1::state::Key { kid: kid_of(&k.public()), alg: "ed25519".into(), public: k.public_b64u(), retired_at: None }));
        let store = TokenStore::open_trunk(st.clone());
        let now = now_ms();
        let claims = serde_json::json!({ "iss": "https://t", "sub": "acc_1", "did": "dev_1", "role": "member", "rgn": "loopback", "kep": 0,
                                         "iat": rfc3339(now), "exp": rfc3339(now + 600_000), "jti": "j" });
        let tok = paseto_v4_sign(&k, &claims, serde_json::json!({ "kid": kid_of(&k.public()) }).to_string().as_bytes());
        let g = store.check(&tok, "loopback").unwrap();
        assert_eq!((g.device.as_str(), g.roots.len()), ("dev_1", 0));
        assert!(g.exp_ms > now);
        assert_eq!(store.check(&tok, "net:1.2.0.0/16").unwrap_err(), Deny::Region);
        assert_eq!(store.check("", "loopback").unwrap_err(), Deny::Missing);
        assert_eq!(store.device_of(&tok).as_deref(), Some("dev_1"));
        assert!(store.device_live("dev_1") && store.is_trunk());
        // the trunk revokes the device: the 500 ms sweep (device_live) and the gate both see it
        st.update(|s| s.deny.push(crate::v1::state::DenyEntry { did: "dev_1".into(), until: now + 60_000 }));
        assert!(!store.device_live("dev_1"));
        assert_eq!(store.check(&tok, "loopback").unwrap_err(), Deny::Revoked);
        st.update(|s| {
            s.deny.clear();
            s.kill_epoch = 1;
        });
        assert_eq!(store.kill_epoch(), 1);
        assert_eq!(store.check(&tok, "loopback").unwrap_err(), Deny::Revoked);
        assert_eq!(Deny::Revoked.reauth(), "login", "v1 words");
        assert_eq!(Deny::Expired.reauth(), "refresh");
    }

    #[test]
    fn iso_times_parse() {
        assert_eq!(parse_iso_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_iso_ms("2026-11-22T19:08:52.596Z"), Some(1_795_374_532_596));
        assert_eq!(parse_iso_ms("2000-02-29T00:00:00Z"), Some(951_782_400_000));
        assert_eq!(parse_iso_ms("yesterday"), None);
        assert_eq!(parse_iso_ms("2026-11-22T19:08:52.5ééZ"), None); // never a panic on a split char
    }

    fn store(json: serde_json::Value) -> (TokenStore, PathBuf) {
        let p = std::env::temp_dir().join(format!(
            "bfn-tokens-{}-{}.json",
            std::process::id(),
            hash_token(&json.to_string())
        ));
        std::fs::write(&p, json.to_string()).unwrap();
        (TokenStore::open(&p), p)
    }

    #[test]
    fn v1_camelcase_token_hash_validates_with_roots() {
        let raw = "bfnd-v1-test-token-value";
        let (t, p) = store(serde_json::json!({ "devices": [
            { "id": "dev_a", "name": "a", "tokenHash": hash_token(raw), "created": "now",
              "revoked": false, "roots": ["mac-a"] } ] }));
        let g = t.check(raw, "lan:10.0.0.0/24").expect("v1 token must validate");
        assert_eq!(g.device, "dev_a");
        assert_eq!(g.exp_ms, NO_EXPIRY);
        assert_eq!(g.roots, vec!["mac-a".to_string()]);
        assert!(t.knows_dev("dev_a"));
        assert_eq!(t.check("bfnd-not-a-real-token-value", "loopback").unwrap_err(), Deny::Invalid);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn snake_case_token_hash_is_not_the_schema() {
        // the V9.2 scar: a selftest wrote `token_hash`; the contract is camelCase
        let raw = "bfnd-snake-test-token-value";
        let (t, p) = store(serde_json::json!({ "devices": [
            { "id": "dev_s", "token_hash": hash_token(raw), "revoked": false } ] }));
        assert_eq!(t.check(raw, "loopback").unwrap_err(), Deny::Invalid);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn freshly_paired_device_is_seen_without_waiting_for_the_cache() {
        // rootlink-sim T9: a device appended right before its root dials in
        let raw = "bfnd-v1-first-token-value";
        let (t, p) = store(serde_json::json!({ "devices": [
            { "id": "dev_a", "tokenHash": hash_token(raw), "revoked": false } ] }));
        assert!(t.knows_dev("dev_a")); // warms the cache
        std::fs::write(&p, serde_json::json!({ "devices": [
            { "id": "dev_a", "tokenHash": hash_token(raw), "revoked": false },
            { "id": "dev_new", "tokenHash": hash_token("bfnd-v1-second-token"), "revoked": false } ] })
        .to_string())
        .unwrap();
        assert!(t.knows_dev("dev_new"), "a miss must re-read the file once");
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn v1_revoked_and_v2_rules_in_one_file() {
        let v1 = "bfnd-v1-revoked-token-value";
        let v2 = "bfnd-v2-access-token-value";
        let (t, p) = store(serde_json::json!({ "version": 2, "killEpoch": 3, "devices": [
            { "id": "dev_r", "tokenHash": hash_token(v1), "revoked": true },
            { "id": "dev_2", "revoked": false,
              "access": [ { "hash": hash_token(v2), "exp": now_ms() + 60_000, "region": "loopback" } ] } ] }));
        assert_eq!(t.check(v1, "loopback").unwrap_err(), Deny::Revoked);
        assert!(!t.knows_dev("dev_r"));
        assert_eq!(t.check(v2, "loopback").unwrap().device, "dev_2");
        assert_eq!(t.check(v2, "lan:10.0.0.0/24").unwrap_err(), Deny::Region);
        assert_eq!(t.kill_epoch(), 3);
        let _ = std::fs::remove_file(p);
    }
}
