//! The trunk's relay (CONTRACTS.md C4, spec §5.1/§5.7): many roots on one v1 trunk.
//!
//! * `WS /t/root` — each root dials out and proves its root key (proto 2 handshake); a v0.9
//!   bridge (no `X-Ygg-Proto: 2`) gets 426 `update this computer`. A newer link of the same root
//!   takes over from the older one.
//! * HTTP streams — a device's request goes to its door root as one mux stream (OPEN/DATA/CLOSE),
//!   the P12 law first (one request per connection, chunked → 411, conflicting Content-Length →
//!   400); the root's bridge applies the whole law again (ap.rs `serve_stream`).
//! * WireGuard — WG frames are relayed by address between online roots with wg.rs's shape checks;
//!   the source address is always the authenticated link's root id, never what the sender claimed.
//!   The trunk holds no WireGuard key: it moves handshakes and ciphertext only.
//! * ICE-TCP — a framed-STUN connection goes to the root that REGISTERED its receiver ufrag
//!   (`ice.register`, TTL 120 s, kept in memory only); an unknown ufrag is held up to 2 s for a
//!   late registration, then closed (`ice.unknown`). The newest registration of a ufrag wins.
//! * The directory — every root (id, name, wg_pub, wg_addr, dtls_fp, has_app, has_voice, online,
//!   peer_token_sha256), signed by the trunk key, pushed to every root on every change.
//! * Revoking a root — its link gets a signed `root.revoked` and is closed, its key is refused from
//!   then on (the registry says so), the directory without it goes to every other root: their wg
//!   nodes drop it at once (P13: ≤ 1.5 s).

use std::collections::HashMap;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, Notify};
use tokio::time::timeout;

use crate::v1::proto::{self, DirRoot, SignKey};
use crate::v1::state::{now_ms, DenyEntry, Key};
use crate::v1::wsio::{self, Io, OP_BIN, OP_CLOSE, OP_PING, OP_PONG};
use crate::meter;

/// The trunk pings every root link this often (a root answers a PING with a PONG; every root since proto 2 does),
/// and calls the link dead after `SILENT` without one frame from the root. Before 12-19 the trunk only waited for
/// the root's own ping (every 15 s) behind a 45 s limit: a door root whose home went quiet stayed "online" for up
/// to 45 s, and a request sent in that time hung until the link fell and then ended with no HTTP answer at all.
const PING_EVERY: Duration = Duration::from_secs(2);
const SILENT: Duration = Duration::from_secs(8);
/// A request finding the link quiet for longer than this checks it first (one ping, `DOOR_CHECK_WAIT` for a frame).
const DOOR_QUIET: Duration = Duration::from_secs(3);
const DOOR_CHECK_WAIT: Duration = Duration::from_millis(2500);
/// Why a root's answer was lost, in the words a person or a script reads (`lost_reply`).
const LOST_STOPPED: &str = "it stopped answering";
const LOST_REPLACED: &str = "its link was replaced";
const HANDSHAKE_WAIT: Duration = Duration::from_secs(10);
/// An unknown ufrag waits this long for a late registration (spec §5.7).
pub const ICE_HOLD: Duration = Duration::from_secs(2);
const ICE_TTL_MAX: u64 = 300;

/// One root as the trunk's registry (trunk.db `roots`) knows it.
#[derive(Debug, Clone, PartialEq)]
pub struct RootRec {
    pub id: String,
    pub name: String,
    pub root_pub: [u8; 32],
    pub wg_pub: String,
    pub wg_addr: String,
    pub dtls_fp: String,
    pub has_app: bool,
    pub has_voice: bool,
    pub peer_token_sha256: String,
    pub revoked: bool,
}

/// The roots registry (trunk.db; the tests keep one in memory).
pub trait Registry: Send + Sync {
    /// A root by id, revoked ones included (their key is refused with `revoked`).
    fn root(&self, id: &str) -> Option<RootRec>;
    /// Every root that is not revoked, in enrollment order (the directory, the door fallback).
    fn roots(&self) -> Vec<RootRec>;
    /// The root's link came up / is still up (last_seen).
    fn seen(&self, _id: &str, _now: u64) {}
    /// The root reported its current voice capability on link (from bridge.toml `livekit`).
    fn set_voice(&self, _id: &str, _has_voice: bool) {}
}

/// What the roots must know of the identity side (the IDP owns it): the token keys, the kill
/// switch, the deny-list.
pub trait Authority: Send + Sync {
    fn token_keys(&self) -> Vec<Key>;
    /// every origin a valid token's `iss` may be (the trunk's public_url + extra_names)
    fn issuers(&self) -> Vec<String>;
    fn kill(&self) -> (u64, bool);
    fn deny(&self) -> Vec<DenyEntry>;
    /// what a user branch may do on each root (roles.rs `for_roots`); None = nothing saved, no limit
    fn roles(&self) -> Option<Value> {
        None
    }
}

type StreamTx = mpsc::UnboundedSender<Option<Vec<u8>>>;
type Frames = mpsc::UnboundedSender<(u8, Vec<u8>)>;

#[derive(Clone)]
struct RootLink {
    epoch: u64,
    out: Frames,
    streams: Arc<Mutex<HashMap<u32, StreamTx>>>,
    /// which device opened each relayed stream (a revoke cuts its owner's streams)
    stream_did: Arc<Mutex<HashMap<u32, String>>>,
    since: u64,
    peer: SocketAddr,
    live: Arc<Live>,
    /// its bridge said it takes the `roles` message (its app keeps them)
    roles: bool,
}

/// What the trunk knows of one link's health: when a frame last came from the root, a way to cut the link
/// at once, and why it went down (told to the requests that were waiting on it).
struct Live {
    last_rx: AtomicU64,
    kill: Notify,
    why: Mutex<&'static str>,
}

impl Live {
    fn new() -> Arc<Live> {
        Arc::new(Live { last_rx: AtomicU64::new(now_ms()), kill: Notify::new(), why: Mutex::new("") })
    }
    fn quiet_ms(&self) -> u64 {
        now_ms().saturating_sub(self.last_rx.load(Ordering::Relaxed))
    }
}

pub struct Hub {
    pub trunk_id: String,
    key: Arc<SignKey>,
    reg: Arc<dyn Registry>,
    auth: Arc<dyn Authority>,
    links: Mutex<HashMap<String, RootLink>>,
    gens: AtomicU64,
    ids: AtomicU32,
    /// ufrag → (root id, expires)
    ice: Mutex<HashMap<String, (String, Instant)>>,
    ice_changed: Notify,
    /// (seq, the signed directory, its content)
    dir: Mutex<(u64, Value, Vec<DirRoot>)>,
    /// the trunk's channel probes: id → the waiting probe's sender (answered by the root's CTRL echo)
    pending_probes: Mutex<HashMap<u64, tokio::sync::oneshot::Sender<()>>>,
    /// the seq last pushed to every root
    pushed: AtomicU64,
    keys_seq: AtomicU64,
    /// tests: every WG payload the trunk relayed (to prove it only ever sees ciphertext)
    pub wg_tap: Mutex<Option<Vec<Vec<u8>>>>,
    pub wg_relayed: AtomicU64,
    pub wg_dropped: AtomicU64,
    /// the page a person gets while a root is linked but its app is not answering yet (`relay::hub` renders it
    /// once in the trunk's own frame; without it a plain fallback page)
    starting_page: std::sync::OnceLock<crate::v1::http::Resp>,
    lost_pages: std::sync::OnceLock<[crate::v1::http::Resp; 2]>,
}

fn count(name: &str) {
    meter::inc_named(name);
}

/// One relayed request for the flow log (`kind:"door"`): method, a path safe to keep (two segments),
/// the root's status (read from its first answer bytes), bytes back, ms, device, browser family.
/// Emitted on drop, so every way out of `relay_http` writes it.
struct DoorLog {
    t0: std::time::Instant,
    root: String,
    m: String,
    p: String,
    ua: String,
    did: String,
    st: u16,
    why: &'static str,
    bytes: u64,
}

impl DoorLog {
    fn new(root: &str, head: &[u8], did: &str) -> DoorLog {
        let (m, p, ua) = wsio::parse_head(head)
            .map(|h| (h.method.clone(), crate::v1::obs::route(&h.path, false), crate::v1::obs::ua(h.header("user-agent").unwrap_or(""))))
            .unwrap_or_default();
        DoorLog { t0: std::time::Instant::now(), root: root.to_string(), m, p, ua, did: did.to_string(), st: 0, why: "", bytes: 0 }
    }

    fn saw(&mut self, chunk: &[u8]) {
        if self.bytes == 0 && chunk.starts_with(b"HTTP/1.") {
            self.st = chunk.get(9..12).and_then(|c| std::str::from_utf8(c).ok()).and_then(|c| c.parse().ok()).unwrap_or(0);
        }
        self.bytes += chunk.len() as u64;
    }
}

impl Drop for DoorLog {
    fn drop(&mut self) {
        let mut f = json!({ "root": self.root, "m": self.m, "p": self.p, "st": self.st, "bytes": self.bytes,
            "ms": self.t0.elapsed().as_millis() as u64, "dev": self.did, "ua": self.ua });
        if !self.why.is_empty() {
            f["why"] = json!(self.why);
        }
        crate::v1::obs::ev("door", f);
    }
}

impl Hub {
    pub fn new(trunk_id: &str, key: Arc<SignKey>, reg: Arc<dyn Registry>, auth: Arc<dyn Authority>) -> Arc<Hub> {
        Arc::new(Hub {
            trunk_id: trunk_id.to_string(),
            key,
            reg,
            auth,
            links: Mutex::default(),
            gens: AtomicU64::new(0),
            ids: AtomicU32::new(0),
            ice: Mutex::default(),
            ice_changed: Notify::new(),
            dir: Mutex::new((0, Value::Null, vec![])),
            pending_probes: Mutex::default(),
            pushed: AtomicU64::new(0),
            keys_seq: AtomicU64::new(now_ms()),
            wg_tap: Mutex::new(None),
            wg_relayed: AtomicU64::new(0),
            wg_dropped: AtomicU64::new(0),
            starting_page: std::sync::OnceLock::new(),
            lost_pages: std::sync::OnceLock::new(),
        })
    }

    /// The "your computer is starting…" page (once; the trunk's shell frame, see `relay::hub`).
    pub fn set_starting_page(&self, page: crate::v1::http::Resp) {
        let _ = self.starting_page.set(page);
    }

    /// The "your computer is not answering" page, made once for each reason a link gives (`relay::hub`).
    pub fn set_lost_pages(&self, page: impl Fn(&str) -> crate::v1::http::Resp) {
        let _ = self.lost_pages.set([page(LOST_STOPPED), page(LOST_REPLACED)]);
    }

    /// What a client gets instead of the root bridge's bare `502 bifrost: upstream …` (its app not answering
    /// yet, the window right after the root's link comes up): a person the starting page, which asks every
    /// second and opens the app the moment it answers; anything else an honest 503 + JSON reason + Retry-After.
    fn starting_reply(&self, page: bool, head_only: bool) -> Vec<u8> {
        use crate::v1::http::Resp;
        let r = if page {
            self.starting_page.get().cloned().unwrap_or_else(|| {
                Resp::html(503, "<!doctype html><title>starting</title><p>Your computer is starting. Reload in a moment.</p>\n")
                    .header("Retry-After", "2")
            })
        } else {
            Resp::json(503, &json!({ "error": "your computer is starting: its app is not answering yet", "why": "starting", "retry_after": 2 }))
                .header("Retry-After", "2")
        };
        r.bytes(head_only)
    }

    pub fn registry(&self) -> &Arc<dyn Registry> {
        &self.reg
    }

    pub fn trunk_key_b64u(&self) -> String {
        self.key.public_b64u()
    }

    pub fn online(&self, id: &str) -> bool {
        self.links.lock().unwrap().contains_key(id)
    }

    /// (linked since, from where) of a root's live link.
    pub fn link_info(&self, id: &str) -> Option<(u64, SocketAddr)> {
        self.links.lock().unwrap().get(id).map(|l| (l.since, l.peer))
    }

    /// How many root links have been accepted since the trunk started (tests: a root that had to dial twice shows).
    pub fn links_made(&self) -> u64 {
        self.gens.load(Ordering::Relaxed)
    }

    pub fn online_ids(&self) -> Vec<String> {
        let mut v: Vec<String> = self.links.lock().unwrap().keys().cloned().collect();
        v.sort();
        v
    }

    /// Where a device's requests go: its chosen door when that root is online and runs the app,
    /// else the first online root (enrollment order) that runs the app; None = `/offline`.
    pub fn door_for(&self, preferred: Option<&str>) -> Option<String> {
        self.door_among(preferred, &|_| true)
    }

    /// The same among the roots `open` to the device.
    pub fn door_among(&self, preferred: Option<&str>, open: &(dyn Fn(&str) -> bool + Sync)) -> Option<String> {
        let roots = self.reg.roots();
        let online = |r: &RootRec| r.has_app && self.online(&r.id) && open(&r.id);
        if let Some(p) = preferred {
            if roots.iter().any(|r| r.id == p && online(r)) {
                return Some(p.to_string());
            }
        }
        roots.iter().find(|r| online(r)).map(|r| r.id.clone())
    }

    /// Does the linked root keep the roles? None = not linked now.
    pub fn holds_roles(&self, root: &str) -> Option<bool> {
        self.links.lock().unwrap().get(root).map(|l| l.roles)
    }

    /* ---------------------------------------------------------------- signed pushes */

    fn send_all(&self, frame: &[u8]) {
        for l in self.links.lock().unwrap().values() {
            let _ = l.out.send((OP_BIN, frame.to_vec()));
        }
    }

    fn directory_content(&self) -> Vec<DirRoot> {
        self.reg
            .roots()
            .into_iter()
            .map(|r| DirRoot {
                online: self.online(&r.id),
                id: r.id,
                name: r.name,
                wg_pub: r.wg_pub,
                wg_addr: r.wg_addr,
                dtls_fp: r.dtls_fp,
                has_app: r.has_app,
                has_voice: r.has_voice,
                peer_token_sha256: r.peer_token_sha256,
            })
            .collect()
    }

    /// The current signed directory (re-signed when its content changed).
    pub fn directory(&self) -> Value {
        let content = self.directory_content();
        let mut d = self.dir.lock().unwrap();
        if d.1.is_null() || d.2 != content {
            d.0 = (d.0 + 1).max(now_ms());
            d.1 = proto::sign_directory(&self.key, d.0, now_ms(), &content);
            d.2 = content;
        }
        d.1.clone()
    }

    /// Push the directory to every root when it changed since the last push.
    pub fn push_directory(&self) {
        let dir = self.directory();
        let seq = dir["seq"].as_u64().unwrap_or(0);
        if self.pushed.swap(seq, Ordering::SeqCst) != seq {
            let msg = proto::sign_json(&self.key, json!({ "t": "directory", "directory": dir }));
            self.send_all(&proto::ctrl(&msg));
        }
    }

    fn keys_msg(&self) -> Value {
        proto::sign_json(&self.key, json!({ "t": "keys", "seq": self.keys_seq.load(Ordering::Relaxed), "keys": self.auth.token_keys(), "issuers": self.auth.issuers() }))
    }

    /// The token keys changed (a rotation, a retirement): every root hears it.
    pub fn push_keys(&self) {
        self.keys_seq.fetch_max(now_ms(), Ordering::Relaxed);
        self.keys_seq.fetch_add(1, Ordering::Relaxed);
        self.send_all(&proto::ctrl(&self.keys_msg()));
    }

    /// The rules for user branches changed (or a branch stopped being an admin): every root hears it.
    pub fn push_roles(&self) {
        if let Some(m) = self.roles_msg() {
            self.send_all(&proto::ctrl(&m));
        }
    }

    fn roles_msg(&self) -> Option<Value> {
        self.auth.roles().map(|r| proto::sign_json(&self.key, json!({ "t": "roles", "roles": r })))
    }

    /// A device was revoked (spec §5.4): every root denies `did` until its last token expires.
    /// Is any live relayed stream owned by `did`? (the revoke test watches it go false)
    pub fn relay_stream_live(&self, did: &str) -> bool {
        self.links.lock().unwrap().values().any(|l| l.stream_did.lock().unwrap().values().any(|d| d == did))
    }

    /// Is any device-owned relayed stream live? (the kill test watches it go false)
    pub fn device_streams_live(&self) -> usize {
        self.links.lock().unwrap().values().map(|l| l.stream_did.lock().unwrap().len()).sum()
    }

    /// Cut the live relayed streams whose owning device `doomed` picks (B13: ≤ 1 s): dropping the
    /// tx ends the writer loop, which shuts the client's connection down; the root is told each
    /// stream is gone so its half ends too. Streams no device owns (not in `stream_did`: ICE-TCP,
    /// raw forwards) are never touched. Returns how many were cut.
    fn cut_device_streams(&self, doomed: impl Fn(&str) -> bool) -> usize {
        let mut n = 0;
        for l in self.links.lock().unwrap().values() {
            let ids: Vec<u32> = l.stream_did.lock().unwrap().iter().filter(|(_, d)| doomed(d.as_str())).map(|(i, _)| *i).collect();
            for id in ids {
                l.streams.lock().unwrap().remove(&id);
                l.stream_did.lock().unwrap().remove(&id);
                let _ = l.out.send((OP_BIN, proto::mux(proto::CLOSE, id, &[])));
                n += 1;
            }
        }
        n
    }

    pub fn push_revoke(&self, did: &str, until: u64) {
        // this device's live relayed streams first, then every root's deny-list
        self.cut_device_streams(|d| d == did);
        let msg = proto::sign_json(&self.key, json!({ "t": "revoke", "did": did, "until": until }));
        self.send_all(&proto::ctrl(&msg));
    }

    /// The kill switch moved the epoch (and maybe lockdown): every device is revoked (spec §5.4),
    /// so every device-owned relayed stream is cut at once (B13, P14: ≤ 1 s), then every root
    /// learns the epoch (its own sweeps end the pinned channels and voice).
    pub fn push_kill(&self, epoch: u64, lockdown: bool) {
        let cut = self.cut_device_streams(|_| true);
        if cut > 0 {
            meter::event("kill.cut", json!({ "streams": cut }));
        }
        let msg = proto::sign_json(&self.key, json!({ "t": "kill", "epoch": epoch, "lockdown": lockdown }));
        self.send_all(&proto::ctrl(&msg));
    }

    /// The registry marked `id` revoked: tell it, cut its link, drop its ICE routes, and push the
    /// directory without it (the other roots' wg nodes drop its peer at once).
    pub fn root_revoked(&self, id: &str) {
        let link = self.links.lock().unwrap().remove(id);
        if let Some(l) = link {
            let msg = proto::sign_json(&self.key, json!({ "t": "root.revoked", "root_id": id }));
            let _ = l.out.send((OP_BIN, proto::ctrl(&msg)));
            let _ = l.out.send((OP_CLOSE, vec![]));
            l.streams.lock().unwrap().clear();
        }
        self.ice.lock().unwrap().retain(|_, (r, _)| r != id);
        println!("  trunk: root {id} REVOKED — link cut, key refused, directory pushed");
        meter::event("root.revoked", json!({ "root": id }));
        self.push_directory();
    }

    /* ---------------------------------------------------------------- ICE routes */

    fn ice_register(&self, root: &str, ufrags: &[String], ttl_s: u64) -> Vec<String> {
        let ttl = Duration::from_secs(ttl_s.clamp(1, ICE_TTL_MAX));
        let mut ok = vec![];
        {
            let mut m = self.ice.lock().unwrap();
            for u in ufrags.iter().filter(|u| valid_ufrag(u)).take(64) {
                if let Some((other, _)) = m.get(u).filter(|(r, _)| r != root) {
                    // the newest registration wins; both are logged
                    eprintln!("  trunk: ufrag {u} registered by {root}, was {other} — the newest wins");
                    count("ice.takeover");
                }
                m.insert(u.clone(), (root.to_string(), Instant::now() + ttl));
                ok.push(u.clone());
            }
        }
        self.ice_changed.notify_waiters();
        ok
    }

    fn ice_release(&self, root: &str, ufrags: &[String]) {
        let mut m = self.ice.lock().unwrap();
        for u in ufrags {
            if m.get(u).is_some_and(|(r, _)| r == root) {
                m.remove(u);
            }
        }
    }

    /// The root that registered `ufrag` (an expired route is gone).
    pub fn ice_owner_now(&self, ufrag: &str) -> Option<String> {
        let mut m = self.ice.lock().unwrap();
        match m.get(ufrag) {
            Some((r, exp)) if *exp > Instant::now() && self.links.lock().unwrap().contains_key(r) => Some(r.clone()),
            Some(_) => {
                m.remove(ufrag);
                None
            }
            None => None,
        }
    }

    /// The owner, waiting up to `hold` for a late registration.
    pub async fn ice_owner(&self, ufrag: &str, hold: Duration) -> Option<String> {
        let deadline = tokio::time::Instant::now() + hold;
        loop {
            let notified = self.ice_changed.notified();
            if let Some(r) = self.ice_owner_now(ufrag) {
                return Some(r);
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return self.ice_owner_now(ufrag);
            }
        }
    }

    /// An ICE-TCP connection (RFC 4571 framed STUN, the trunk's `listen_ice` or the shared :443):
    /// to the root that registered the first binding request's receiver ufrag, as the raw stream
    /// `livekit-ice` (the root splits its own peers from LiveKit, ap.rs `serve_raw`).
    pub async fn serve_ice(self: &Arc<Self>, tcp: tokio::net::TcpStream, peer: SocketAddr) {
        let _ = tcp.set_nodelay(true);
        let mut first = vec![0u8; 2 + 1500];
        let t0 = Instant::now();
        let frame = loop {
            let n = match timeout(Duration::from_secs(5).saturating_sub(t0.elapsed()), tcp.peek(&mut first)).await {
                Ok(Ok(n)) if n > 0 => n,
                _ => return count("ice.bad"),
            };
            if n >= 2 {
                let len = u16::from_be_bytes([first[0], first[1]]) as usize;
                if len > 1500 || (n >= 10 && !is_framed_stun(&first[..10])) {
                    return count("ice.bad");
                }
                if n >= 2 + len {
                    break first[2..2 + len].to_vec();
                }
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        };
        let Some(ufrag) = stun_receiver_ufrag(&frame) else { return count("ice.bad") };
        let Some(root) = self.ice_owner(&ufrag, ICE_HOLD).await else {
            return count("ice.unknown");
        };
        count("ice.routed");
        let _ = self.relay_raw(&root, tcp, peer.ip(), "livekit-ice").await;
    }

    /* ---------------------------------------------------------------- streams */

    fn link_of(&self, root: &str) -> Option<RootLink> {
        self.links.lock().unwrap().get(root).cloned()
    }

    /// A raw stream to `root` (nothing parsed): ICE-TCP.
    pub async fn relay_raw<S: Io + 'static>(self: &Arc<Self>, root: &str, io: S, client: IpAddr, name: &str) -> io::Result<()> {
        let Some(link) = self.link_of(root) else { return Ok(count("relay.raw.nolink")) };
        let id = self.ids.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, mut rx) = mpsc::unbounded_channel::<Option<Vec<u8>>>();
        link.streams.lock().unwrap().insert(id, tx);
        let _ = link.out.send((OP_BIN, proto::mux(proto::OPEN_RAW, id, format!("{}\n{name}", client.to_canonical()).as_bytes())));
        let (mut rd, mut wr) = tokio::io::split(io);
        let up = link.out.clone();
        let reader = tokio::spawn(async move {
            let mut buf = vec![0u8; 16384];
            while let Ok(n) = rd.read(&mut buf).await {
                if n == 0 || up.send((OP_BIN, proto::mux(proto::DATA, id, &buf[..n]))).is_err() {
                    break;
                }
            }
            let _ = up.send((OP_BIN, proto::mux(proto::CLOSE, id, &[])));
        });
        while let Some(Some(chunk)) = rx.recv().await {
            if wr.write_all(&chunk).await.is_err() {
                break;
            }
        }
        let _ = wr.shutdown().await;
        reader.abort();
        link.streams.lock().unwrap().remove(&id);
        let _ = link.out.send((OP_BIN, proto::mux(proto::CLOSE, id, &[])));
        Ok(())
    }

    /// One HTTP request to `root` (its whole exchange, then the connection ends). `head` is the
    /// request head as the client sent it (the root rewrites it), `rest` the bytes read past it.
    /// `hsts`: stamped on the answer (a trunk serving TLS itself; behind Caddy, None).
    pub async fn relay_http<S: Io + 'static>(
        self: &Arc<Self>,
        root: &str,
        mut io: S,
        client: IpAddr,
        head: &[u8],
        rest: Vec<u8>,
        hsts: Option<&str>,
        did: &str,
    ) -> io::Result<()> {
        // P12 at the trunk too: no chunked bodies, one Content-Length
        if let Ok(h) = wsio::parse_head(head) {
            if h.header("transfer-encoding").is_some() {
                io.write_all(&wsio::http_response(411, "Length Required", "text/plain", "chunked request bodies are not proxied\n")).await?;
                return io.shutdown().await;
            }
            let lens: Vec<&str> = h.headers_all("content-length").collect();
            if lens.len() > 1 && lens.iter().any(|l| *l != lens[0]) {
                io.write_all(&wsio::http_response(400, "Bad Request", "text/plain", "conflicting content-length\n")).await?;
                return io.shutdown().await;
            }
        }
        // who is asking: a person's page load, or a script / an API client / a websocket (the starting window)
        let (wants_page, head_only, upgrade) = match wsio::parse_head(head) {
            Ok(h) => (
                matches!(h.method.as_str(), "GET" | "HEAD")
                    && (h.header("sec-fetch-dest").is_some_and(|d| d == "document")
                        || h.header("accept").is_some_and(|a| a.contains("text/html"))),
                h.method == "HEAD",
                h.header("upgrade").is_some(),
            ),
            Err(_) => (false, false, false),
        };
        // the flow log's `door` line (super::super::obs), written when the exchange ends — any return
        let mut door = DoorLog::new(root, head, did);
        let Some(link) = self.link_of(root) else {
            door.st = 503;
            door.why = "nolink";
            count("relay.nolink");
            io.write_all(&wsio::http_response(503, "Service Unavailable", "text/plain", "bifrost: that root is offline\n")).await?;
            return io.shutdown().await;
        };
        count("relay.streams");
        let id = self.ids.fetch_add(1, Ordering::Relaxed) + 1;
        let (tx, mut rx) = mpsc::unbounded_channel::<Option<Vec<u8>>>();
        link.streams.lock().unwrap().insert(id, tx);
        link.stream_did.lock().unwrap().insert(id, did.to_string());
        let mut open = format!("{}\n", client.to_canonical()).into_bytes();
        open.extend_from_slice(head);
        let _ = link.out.send((OP_BIN, proto::mux(proto::OPEN, id, &open)));
        if !rest.is_empty() {
            let _ = link.out.send((OP_BIN, proto::mux(proto::DATA, id, &rest)));
        }
        let (mut rd, mut wr) = tokio::io::split(io);
        let up = link.out.clone();
        let reader = tokio::spawn(async move {
            let mut buf = vec![0u8; 16384];
            loop {
                match rd.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if up.send((OP_BIN, proto::mux(proto::DATA, id, &buf[..n]))).is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = up.send((OP_BIN, proto::mux(proto::CLOSE, id, &[])));
        });
        let mut pending: Option<Vec<u8>> = hsts.map(|_| vec![]);
        // The root's first answer bytes are held until its status line + the start of its body are in: the
        // bridge's own "app not answering" (502 `bifrost: upstream …`, the app starting right after the link) is
        // replaced; everything else goes on unchanged. A websocket upgrade is never touched.
        let mut probe: Option<Vec<u8>> = (!upgrade).then(Vec::new);
        loop {
            // While nothing has come back, look at the link every second: a root that went dark is cut by the check
            // (`door_alive`, ≤ ~6 s) and this stream ends with the reason, instead of waiting out the silence limit.
            let got = if door.bytes == 0 && !upgrade {
                match timeout(Duration::from_secs(1), rx.recv()).await {
                    Ok(x) => x,
                    Err(_) => {
                        self.door_alive(root).await;
                        continue;
                    }
                }
            } else {
                rx.recv().await
            };
            let (chunk, ended) = match got {
                Some(Some(c)) => (c, false),
                _ => (vec![], true),
            };
            if !chunk.is_empty() {
                door.saw(&chunk);
            }
            let chunk = match probe.take() {
                Some(mut pb) => {
                    pb.extend_from_slice(&chunk);
                    match bridge_app_down(&pb, ended) {
                        None => {
                            probe = Some(pb);
                            continue;
                        }
                        Some(true) => {
                            count("relay.starting");
                            door.st = 503;
                            door.why = "starting";
                            let _ = wr.write_all(&self.starting_reply(wants_page, head_only)).await;
                            break;
                        }
                        Some(false) => pb,
                    }
                }
                None => chunk,
            };
            if !chunk.is_empty() {
                if let (Some(mut hb), Some(h)) = (pending.take(), hsts) {
                    hb.extend_from_slice(&chunk);
                    match stamp_hsts(&hb, h) {
                        Some(out) => wr.write_all(&out).await?,
                        None if hb.len() > wsio::MAX_HEAD => wr.write_all(&hb).await?,
                        None => pending = Some(hb),
                    }
                } else if wr.write_all(&chunk).await.is_err() {
                    break;
                }
            }
            if ended {
                break;
            }
        }
        if let Some(hb) = pending.filter(|b| !b.is_empty()) {
            let _ = wr.write_all(&hb).await;
        }
        if door.bytes == 0 && door.why.is_empty() && !upgrade {
            // the root's link (or its stream) ended before one byte came back: say so, with the reason
            let why = *link.live.why.lock().unwrap();
            let why = if why.is_empty() { "closed" } else { why };
            count("relay.lost");
            door.st = 502;
            door.why = "lost";
            let _ = wr.write_all(&self.lost_reply(root, wants_page, head_only, why)).await;
        }
        let _ = wr.shutdown().await;
        reader.abort();
        link.streams.lock().unwrap().remove(&id);
        link.stream_did.lock().unwrap().remove(&id);
        let _ = link.out.send((OP_BIN, proto::mux(proto::CLOSE, id, &[])));
        Ok(())
    }

    /* ---------------------------------------------------------------- WireGuard */

    /// A WG frame from `src`'s link: `[n][dest][dgram]` → dest's link as `[n][src][dgram]`.
    fn wg_from(&self, src: &str, payload: &[u8]) {
        let drop = |why: &str| {
            let n = self.wg_dropped.fetch_add(1, Ordering::Relaxed);
            if n < 20 || n % 1000 == 0 {
                eprintln!("  trunk: dropped a WireGuard frame from {src}: {why}");
            }
        };
        let Some((to, dgram)) = crate::wg::unframe(payload) else { return drop("not a relay frame") };
        if crate::wg::wg_kind(dgram).is_none() {
            return drop("not a WireGuard message");
        }
        if to == src {
            return drop("addressed to itself");
        }
        let Some(link) = self.link_of(to) else { return drop("destination offline") };
        let out = crate::wg::frame(src, dgram);
        if let Some(t) = self.wg_tap.lock().unwrap().as_mut() {
            t.push(out.clone());
        }
        if link.out.send((OP_BIN, proto::mux(proto::WG, 0, &out))).is_ok() {
            self.wg_relayed.fetch_add(1, Ordering::Relaxed);
        }
    }

    /* ---------------------------------------------------------------- the trunk's probes (A13) */

    /// One channel probe to a root: a CTRL `probe` it must echo; the round trip over the whole
    /// link (this is the v1 `own_probe` — the round trip includes the trunk's websocket writer).
    pub async fn probe_root(&self, id: &str) -> Option<Duration> {
        let link = self.link_of(id)?;
        let pid = self.ids.fetch_add(1, Ordering::Relaxed) as u64 + 1;
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.pending_probes.lock().unwrap().insert(pid, tx);
        let t0 = Instant::now();
        if link.out.send((OP_BIN, proto::ctrl(&json!({ "t": "probe", "id": pid })))).is_err() {
            self.pending_probes.lock().unwrap().remove(&pid);
            return None;
        }
        let ok = tokio::time::timeout(Duration::from_secs(2), rx).await.is_ok_and(|r| r.is_ok());
        self.pending_probes.lock().unwrap().remove(&pid);
        ok.then(|| t0.elapsed())
    }

    /// The root echoed a probe: wake its waiter.
    fn probe_answered(&self, id: u64) {
        if let Some(tx) = self.pending_probes.lock().unwrap().remove(&id) {
            let _ = tx.send(());
        }
    }

    /// The trunk's minute lines, to the obs sink root (the first online root with the app) as a
    /// `stats` CTRL (the root's bridge ingests them into its own obs folder — the v0.9 STATS home).
    pub fn push_stats_line(&self, line: &Value) {
        let Some(root) = self.door_for(None) else { return };
        if let Some(l) = self.link_of(&root) {
            let _ = l.out.send((OP_BIN, proto::ctrl(&json!({ "t": "stats", "lines": [line] }))));
        }
    }

    /// Take link `epoch` of `root` out of the table (once): the directory goes out without it, its ICE routes go.
    /// False when it was not the live link any more (taken over, or already out).
    fn link_gone(&self, root: &str, epoch: u64, why: &str) -> bool {
        let mine = {
            let mut l = self.links.lock().unwrap();
            if l.get(root).map(|x| x.epoch) == Some(epoch) {
                l.remove(root);
                true
            } else {
                false
            }
        };
        if mine {
            self.ice.lock().unwrap().retain(|_, (r, _)| r != root);
            println!("  trunk: root {root} link #{epoch} down ({why})");
            crate::meter::event("root.link_down", json!({ "root": root, "link": epoch, "why": why }));
            self.push_directory();
        }
        mine
    }

    /// Is `root`'s link really answering? A link that has been quiet for more than `DOOR_QUIET` gets one ping and
    /// `DOOR_CHECK_WAIT` to show any frame; no frame → it is cut here and now (out of the table, its waiting streams
    /// ended with the reason), so the caller picks another door instead of sending a request into a dead link.
    pub async fn door_alive(&self, root: &str) -> bool {
        let Some(link) = self.link_of(root) else { return false };
        if link.live.quiet_ms() <= DOOR_QUIET.as_millis() as u64 {
            return true;
        }
        let before = link.live.last_rx.load(Ordering::Relaxed);
        let _ = link.out.send((OP_PING, now_ms().to_be_bytes().to_vec()));
        let t0 = Instant::now();
        while t0.elapsed() < DOOR_CHECK_WAIT {
            if link.live.last_rx.load(Ordering::Relaxed) != before {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        count("relay.door.dead");
        {
            let mut w = link.live.why.lock().unwrap();
            if w.is_empty() {
                *w = "silent";
            }
        }
        self.link_gone(root, link.epoch, "silent (checked by a request)");
        link.streams.lock().unwrap().clear();
        link.live.kill.notify_one();
        false
    }

    /// `door_for`, but a door whose link has been quiet is checked first (`door_alive`): a dead one is cut and the
    /// next online root is tried (at most one try per online root).
    pub async fn live_door(&self, preferred: Option<&str>, open: &(dyn Fn(&str) -> bool + Sync)) -> Option<String> {
        let tries = self.links.lock().unwrap().len() + 1;
        for _ in 0..tries {
            let d = self.door_among(preferred, open)?;
            if self.door_alive(&d).await {
                return Some(d);
            }
        }
        None
    }

    /// What a person (or a script) gets when the root's link ended before one byte of its answer came back.
    fn lost_reply(&self, root: &str, page: bool, head_only: bool, why: &str) -> Vec<u8> {
        use crate::v1::http::Resp;
        let replaced = why == "taken over";
        let reason = if replaced { LOST_REPLACED } else { LOST_STOPPED };
        let r = if page {
            let made = self.lost_pages.get().map(|p| {
                // the page names the computer it waits for
                let mut r = p[usize::from(replaced)].clone();
                r.body = String::from_utf8_lossy(&r.body).replace("{{ROOT}}", &crate::v1::shell::esc(root)).into_bytes();
                r
            });
            made.unwrap_or_else(|| {
                Resp::html(502, format!("<!doctype html><title>computer offline</title><p>Your computer lost its connection to the trunk ({reason}). It will reconnect by itself; reload in a moment.</p>\n"))
                    .header("Retry-After", "5")
            })
        } else {
            Resp::json(502, &json!({ "error": format!("your computer lost its connection: {reason}"), "why": "root-link-down", "detail": why, "retry_after": 5 }))
                .header("Retry-After", "5")
        };
        r.bytes(head_only)
    }

    /* ---------------------------------------------------------------- WS /t/root */

    /// `GET /t/root` after the server read its head: the upgrade, the proto-2 handshake, then the
    /// link until it ends. 426 for a v0.9 bridge or another proto.
    pub async fn serve_root<S: Io + 'static>(self: &Arc<Self>, mut io: S, peer: SocketAddr, head: &[u8], rest: Vec<u8>) -> io::Result<()> {
        let h = match wsio::parse_head(head) {
            Ok(h) => h,
            Err(e) => {
                io.write_all(&wsio::http_response(400, "Bad Request", "text/plain", &format!("{e}\n"))).await?;
                return io.shutdown().await;
            }
        };
        let proto_ok = h.header(proto::PROTO_HEADER).map(str::trim) == Some("2");
        if !proto_ok {
            count("root.refused.proto");
            let body = if h.header("authorization").is_some() {
                "update this computer: this is a v1 trunk (proto 2); a v0.9 bridge cannot link here\n"
            } else {
                "update this computer: this trunk speaks proto 2\n"
            };
            io.write_all(&wsio::http_response(426, "Upgrade Required", "text/plain", body)).await?;
            return io.shutdown().await;
        }
        let Some(answer) = wsio::upgrade_answer(&h) else {
            io.write_all(&wsio::http_response(400, "Bad Request", "text/plain", "websocket upgrade required\n")).await?;
            return io.shutdown().await;
        };
        if !rest.is_empty() {
            return io.shutdown().await;
        }
        io.write_all(answer.as_bytes()).await?;
        let (mut rd, mut wr) = tokio::io::split(io);
        // 1. hello
        let trunk_nonce = proto::nonce();
        let hello = proto::hello(&self.trunk_id, &self.key.public_b64u(), &trunk_nonce);
        wsio::ws_send(&mut wr, OP_BIN, &proto::ctrl(&hello), false).await?;
        // 2. auth
        let auth = match timeout(HANDSHAKE_WAIT, recv_ctrl(&mut rd)).await {
            Ok(Ok(v)) => v,
            _ => {
                count("root.refused.handshake");
                return Ok(());
            }
        };
        let reg = self.reg.clone();
        let checked = proto::check_auth(&auth, &self.trunk_id, &trunk_nonce, |id| match reg.root(id) {
            None => Err(proto::Refusal::UnknownRoot),
            Some(r) if r.revoked => Err(proto::Refusal::Revoked),
            Some(r) => Ok(r.root_pub),
        });
        let (root_id, root_nonce) = match checked {
            Ok(x) => x,
            Err(why) => {
                let word = match why {
                    proto::Refusal::Revoked => "revoked",
                    proto::Refusal::UnknownRoot => "unknown",
                    proto::Refusal::BadSig => "bad-signature",
                    _ => "protocol",
                };
                count(&format!("root.refused.{word}"));
                // which root it claimed to be: an old, revoked install still dialing shows here by id
                let claimed: String = auth["root_id"].as_str().unwrap_or("?").chars().take(40).collect();
                eprintln!("  trunk: root link from {peer} REFUSED ({why}) — claims root {claimed}");
                crate::meter::event("root.link_refused", json!({ "root": claimed, "why": word }));
                // signed, bound to the root's nonce: the root can trust a `revoked`
                let msg = proto::sign_json(
                    &self.key,
                    json!({ "t": "refused", "why": word, "root_id": auth["root_id"], "nonce": auth["nonce"] }),
                );
                let _ = wsio::ws_send(&mut wr, OP_BIN, &proto::ctrl(&msg), false).await;
                let _ = wsio::ws_send(&mut wr, OP_CLOSE, &[], false).await;
                return Ok(());
            }
        };
        if let Some(hv) = auth["has_voice"].as_bool() {
            self.reg.set_voice(&root_id, hv);
        }
        let rec = self.reg.root(&root_id).expect("checked above");
        // 3. welcome — then the signed authority messages (the welcome's own copies only tighten)
        let (epoch_k, lockdown) = self.auth.kill();
        let deny = self.auth.deny();
        let (out, mut out_rx) = mpsc::unbounded_channel::<(u8, Vec<u8>)>();
        let streams: Arc<Mutex<HashMap<u32, StreamTx>>> = Arc::default();
        let stream_did: Arc<Mutex<HashMap<u32, String>>> = Arc::default();
        let epoch = self.gens.fetch_add(1, Ordering::Relaxed) + 1;
        let live = Live::new();
        let welcome = json!({
            "t": "welcome",
            "sig": proto::welcome_sig(&self.key, &root_id, &root_nonce, &trunk_nonce),
            "root": { "id": rec.id, "name": rec.name, "wg_addr": rec.wg_addr, "has_app": rec.has_app, "has_voice": rec.has_voice },
            "directory": self.directory(),
            "keys": self.auth.token_keys(),
            "kill_epoch": epoch_k,
            "deny": deny,
        });
        let _ = out.send((OP_BIN, proto::ctrl(&welcome)));
        let _ = out.send((OP_BIN, proto::ctrl(&self.keys_msg())));
        let _ = out.send((OP_BIN, proto::ctrl(&proto::sign_json(&self.key, json!({ "t": "kill", "epoch": epoch_k, "lockdown": lockdown })))));
        for d in &deny {
            let _ = out.send((OP_BIN, proto::ctrl(&proto::sign_json(&self.key, json!({ "t": "revoke", "did": d.did, "until": d.until })))));
        }
        // The link joins the table only AFTER its welcome (and the signed authority messages) are queued: a push to
        // "every root" (the directory another root's arrival triggers, a kill, a revoke) used to be able to reach the
        // new link first, and the root refused the handshake ("expected welcome, got directory") and dialed again.
        // What was pushed in the gap is sent right after: the authority messages only tighten, so a repeat is harmless.
        let old = self.links.lock().unwrap().insert(
            root_id.clone(),
            RootLink { epoch, out: out.clone(), streams: streams.clone(), stream_did: stream_did.clone(), since: now_ms(), peer, live: live.clone(), roles: auth["roles"] == true },
        );
        if let Some(old) = old {
            *old.live.why.lock().unwrap() = "taken over";
            old.streams.lock().unwrap().clear();
            let _ = old.out.send((OP_CLOSE, vec![]));
        }
        // after the link is in the table: a save in between is in this copy or in its own push, never in neither
        if let Some(m) = self.roles_msg() {
            let _ = out.send((OP_BIN, proto::ctrl(&m)));
        }
        let (epoch_k2, lockdown2) = self.auth.kill();
        let deny2 = self.auth.deny();
        if (epoch_k2, lockdown2) != (epoch_k, lockdown) {
            let _ = out.send((OP_BIN, proto::ctrl(&proto::sign_json(&self.key, json!({ "t": "kill", "epoch": epoch_k2, "lockdown": lockdown2 })))));
        }
        for d in deny2.iter().filter(|d| !deny.iter().any(|o| o.did == d.did && o.until == d.until)) {
            let _ = out.send((OP_BIN, proto::ctrl(&proto::sign_json(&self.key, json!({ "t": "revoke", "did": d.did, "until": d.until })))));
        }
        let writer = tokio::spawn(async move {
            while let Some((op, p)) = out_rx.recv().await {
                if wsio::ws_send(&mut wr, op, &p, false).await.is_err() || op == OP_CLOSE {
                    break;
                }
            }
            let _ = wr.shutdown().await;
        });
        self.reg.seen(&root_id, now_ms());
        println!("  trunk: root {root_id} ({}) linked from {peer} (link #{epoch})", rec.name);
        count("root.link.up");
        crate::meter::event("root.link_up", json!({ "root": root_id, "name": rec.name, "link": epoch }));
        self.push_directory();
        let pinger = {
            let out = out.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(PING_EVERY).await;
                    if out.send((OP_PING, now_ms().to_be_bytes().to_vec())).is_err() {
                        break;
                    }
                }
            })
        };
        let why = loop {
            let (op, p) = tokio::select! {
                r = timeout(SILENT, wsio::ws_recv(&mut rd, Some(true))) => match r {
                    Ok(Ok(x)) => x,
                    Ok(Err(_)) => break "error",
                    Err(_) => break "silent",
                },
                // a request found the link dead (`door_alive`): the link is already out of the table
                _ = live.kill.notified() => break "silent",
            };
            live.last_rx.store(now_ms(), Ordering::Relaxed);
            if self.links.lock().unwrap().get(&root_id).map(|l| l.epoch) != Some(epoch) {
                break "taken over";
            }
            match op {
                OP_BIN => {
                    let Some((kind, id, body)) = proto::unmux(&p) else { continue };
                    match kind {
                        proto::DATA => {
                            let tx = streams.lock().unwrap().get(&id).cloned();
                            if let Some(tx) = tx {
                                let _ = tx.send(Some(body.to_vec()));
                            }
                        }
                        proto::CLOSE => {
                            if let Some(tx) = streams.lock().unwrap().remove(&id) {
                                let _ = tx.send(None);
                            }
                        }
                        proto::WG => self.wg_from(&root_id, body),
                        proto::CTRL => {
                            let Some(m) = proto::parse_ctrl(body) else { continue };
                            match m["t"].as_str().unwrap_or_default() {
                                "ice.register" => {
                                    let ufrags: Vec<String> = m["ufrags"].as_array().into_iter().flatten().filter_map(|u| u.as_str().map(str::to_string)).collect();
                                    let ok = self.ice_register(&root_id, &ufrags, m["ttl_s"].as_u64().unwrap_or(proto::ICE_TTL_S));
                                    let _ = out.send((OP_BIN, proto::ctrl(&json!({ "t": "ice.ack", "ufrags": ok }))));
                                }
                                "ice.release" => {
                                    let ufrags: Vec<String> = m["ufrags"].as_array().into_iter().flatten().filter_map(|u| u.as_str().map(str::to_string)).collect();
                                    self.ice_release(&root_id, &ufrags);
                                }
                                "probe" => {
                                    // the trunk's channel probe, echoed by the root (link.rs)
                                    if let Some(pid) = m["id"].as_u64() {
                                        self.probe_answered(pid);
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }
                }
                OP_PING => {
                    let _ = out.send((OP_PONG, p));
                    self.reg.seen(&root_id, now_ms());
                }
                OP_CLOSE => break "closed",
                _ => {}
            }
        };
        pinger.abort();
        // the requests waiting on this link read why it went down before their streams end
        {
            let mut w = live.why.lock().unwrap();
            if w.is_empty() {
                *w = why;
            }
        }
        self.link_gone(&root_id, epoch, why);
        streams.lock().unwrap().clear();
        let _ = out.send((OP_CLOSE, vec![]));
        let _ = timeout(Duration::from_secs(2), writer).await;
        Ok(())
    }
}

async fn recv_ctrl<R: tokio::io::AsyncRead + Unpin>(rd: &mut R) -> io::Result<Value> {
    loop {
        let (op, p) = wsio::ws_recv(rd, Some(true)).await?;
        match op {
            OP_BIN => {
                let bad = || io::Error::new(io::ErrorKind::InvalidData, "not a CTRL message");
                let (kind, _, body) = proto::unmux(&p).ok_or_else(bad)?;
                if kind != proto::CTRL {
                    return Err(bad());
                }
                return proto::parse_ctrl(body).ok_or_else(bad);
            }
            OP_PING | OP_PONG => continue,
            _ => return Err(io::Error::new(io::ErrorKind::ConnectionAborted, "closed in the handshake")),
        }
    }
}

/// An ICE ufrag as RFC 8445 allows (ice-char: ALPHA / DIGIT / "+" / "/"), 4–256 chars.
fn valid_ufrag(u: &str) -> bool {
    (4..=256).contains(&u.len()) && u.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

/// RFC 6544 framed STUN (the same rule as ap.rs / sni-443.py).
pub fn is_framed_stun(b: &[u8]) -> bool {
    if b.len() < 10 || b[2] & 0xC0 != 0 || b[6..10] != [0x21, 0x12, 0xA4, 0x42] {
        return false;
    }
    let frame = u16::from_be_bytes([b[0], b[1]]) as usize;
    let size = u16::from_be_bytes([b[4], b[5]]) as usize;
    frame == size + 20 && size % 4 == 0
}

/// The receiver's ufrag in a binding request: USERNAME = "<receiver>:<sender>" (ap.rs:168).
pub fn stun_receiver_ufrag(msg: &[u8]) -> Option<String> {
    if msg.len() < 20 || msg[4..8] != [0x21, 0x12, 0xA4, 0x42] {
        return None;
    }
    let end = (20 + u16::from_be_bytes([msg[2], msg[3]]) as usize).min(msg.len());
    let mut p = 20;
    while p + 4 <= end {
        let (t, l) = (u16::from_be_bytes([msg[p], msg[p + 1]]), u16::from_be_bytes([msg[p + 2], msg[p + 3]]) as usize);
        let v = msg.get(p + 4..p + 4 + l)?;
        if t == 0x0006 {
            let user = std::str::from_utf8(v).ok()?;
            return Some(user.split(':').next()?.to_string());
        }
        p += 4 + l.div_ceil(4) * 4;
    }
    None
}

/// Insert HSTS after the status line once the response head is complete.
/// Is this the root bridge's own answer for "the app does not answer" (ap.rs: `502 Bad Gateway`, body
/// `bifrost: upstream <addr>: <error>`)? `None` = not enough bytes yet to tell (and the stream goes on).
fn bridge_app_down(buf: &[u8], ended: bool) -> Option<bool> {
    const MARK: &[u8] = b"bifrost: upstream ";
    let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
        return (ended || buf.len() > wsio::MAX_HEAD).then_some(false);
    };
    if !(buf.starts_with(b"HTTP/1.") && buf.get(8..13) == Some(b" 502 ")) {
        return Some(false);
    }
    let body = &buf[end + 4..];
    if body.len() >= MARK.len() {
        Some(body.starts_with(MARK))
    } else if ended {
        Some(false)
    } else {
        None
    }
}

fn stamp_hsts(head: &[u8], hsts: &str) -> Option<Vec<u8>> {
    let end = head.windows(4).position(|w| w == b"\r\n\r\n")?;
    let line = head.windows(2).position(|w| w == b"\r\n")?;
    let lower = String::from_utf8_lossy(&head[..end]).to_ascii_lowercase();
    if lower.contains("\r\nstrict-transport-security:") {
        return Some(head.to_vec());
    }
    let mut out = Vec::with_capacity(head.len() + 64);
    out.extend_from_slice(&head[..line + 2]);
    out.extend_from_slice(format!("Strict-Transport-Security: {hsts}\r\n").as_bytes());
    out.extend_from_slice(&head[line + 2..]);
    Some(out)
}

/// A registry kept in memory (tests, rigs).
#[derive(Default)]
pub struct MemRegistry {
    pub roots: Mutex<Vec<RootRec>>,
}

impl Registry for MemRegistry {
    fn root(&self, id: &str) -> Option<RootRec> {
        self.roots.lock().unwrap().iter().find(|r| r.id == id).cloned()
    }
    fn roots(&self) -> Vec<RootRec> {
        self.roots.lock().unwrap().iter().filter(|r| !r.revoked).cloned().collect()
    }
}

/// An authority kept in memory (tests, rigs).
#[derive(Default)]
pub struct MemAuthority {
    pub keys: Mutex<Vec<Key>>,
    pub issuers: Mutex<Vec<String>>,
    pub kill: Mutex<(u64, bool)>,
    pub deny: Mutex<Vec<DenyEntry>>,
}

impl Authority for MemAuthority {
    fn token_keys(&self) -> Vec<Key> {
        self.keys.lock().unwrap().clone()
    }
    fn issuers(&self) -> Vec<String> {
        self.issuers.lock().unwrap().clone()
    }
    fn kill(&self) -> (u64, bool) {
        *self.kill.lock().unwrap()
    }
    fn deny(&self) -> Vec<DenyEntry> {
        let now = now_ms();
        self.deny.lock().unwrap().iter().filter(|d| d.until > now).cloned().collect()
    }
}

