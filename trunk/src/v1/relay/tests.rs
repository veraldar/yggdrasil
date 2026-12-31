//! Loopback integration: one v1 trunk (this relay + a minimal server), two roots (each: the
//! bridge's `[trunk]` link, a `bifrost-net wg` node on the signed directory, a fake app, a fake
//! brain). Proves: a device token relayed to its door root (and re-checked offline there), a
//! root ↔ root call over WireGuard with only ciphertext on the trunk, the directory pushed and
//! read by the wg nodes, the brain's per-root token hashes on `/_wg/_roots`, ICE-TCP by registered
//! ufrag, the handshake refusals, and a revoked root cut within P13's 1.5 s.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream as StdTcp, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::hub::*;
use crate::v1::state::DenyEntry;
use crate::v1::proto;
use crate::v1::state::now_ms;
use crate::v1::link::{Link, LinkConfig};
use crate::v1::proto::{kid_of, paseto_v4_sign, rfc3339, SignKey};
use crate::v1::state::{Key, StateFile, TrunkState};
use crate::v1::wsio;

const MARKER: &str = "PLAINTEXT-MARKER-7f3a9c";

fn tmpdir(tag: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("v1-relay-{tag}-{}-{}", std::process::id(), proto::b64u(&proto::random_bytes::<6>())));
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn http_server(f: impl Fn(&tiny_http::Request, Vec<u8>) -> (u16, String) + Send + 'static) -> SocketAddr {
    let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = srv.server_addr().to_ip().unwrap();
    std::thread::spawn(move || {
        for mut rq in srv.incoming_requests() {
            let mut body = vec![];
            let _ = rq.as_reader().read_to_end(&mut body);
            let (st, out) = f(&rq, body);
            let h = tiny_http::Header::from_bytes(&b"content-type"[..], &b"application/json"[..]).unwrap();
            let _ = rq.respond(tiny_http::Response::from_string(out).with_status_code(st).with_header(h));
        }
    });
    addr
}

fn hdr(rq: &tiny_http::Request, name: &'static str) -> Option<String> {
    rq.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.to_string())
}

/// The app at a root: names itself and what the bridge told it.
fn fake_app(name: &'static str) -> SocketAddr {
    http_server(move |rq, _| {
        (200, json!({ "app": name, "path": rq.url(), "xff": hdr(rq, "x-forwarded-for"), "edge": hdr(rq, "x-bifrost-edge").is_some(),
                      "cookie": hdr(rq, "cookie").is_some() }).to_string())
    })
}

/// A brain behind a wg node's in-tunnel door: who called, through what — and a body the trunk must
/// never be able to read.
fn fake_brain(name: &'static str) -> String {
    let a = http_server(move |rq, _| {
        (200, json!({ "brain": name, "from": hdr(rq, "x-ygg-from"), "via": hdr(rq, "x-ygg-via"), "peer": hdr(rq, "x-ygg-peer"), "secret": MARKER }).to_string())
    });
    format!("http://{a}")
}

fn http(addr: SocketAddr, req: &str) -> (u16, String) {
    let mut s = StdTcp::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    s.write_all(req.as_bytes()).unwrap();
    let mut out = vec![];
    let _ = s.read_to_end(&mut out);
    let text = String::from_utf8_lossy(&out).to_string();
    let st = text.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let body = text.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default();
    (st, body)
}

fn get(addr: SocketAddr, path: &str, extra: &str) -> (u16, String) {
    http(addr, &format!("GET {path} HTTP/1.1\r\nHost: t\r\n{extra}\r\n"))
}

fn wait_for(what: &str, limit: Duration, mut f: impl FnMut() -> bool) -> Duration {
    let t0 = Instant::now();
    while !f() {
        assert!(t0.elapsed() < limit, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
    t0.elapsed()
}

struct Trunk {
    addr: SocketAddr,
    ice: SocketAddr,
    hub: Arc<Hub>,
    reg: Arc<MemRegistry>,
    tok: Arc<SignKey>,
    doors: Arc<Mutex<HashMap<String, String>>>,
    auth: Arc<MemAuthority>,
}

/// The minimal v1 server around the relay: `/t/root` → the relay; `/t/ice/owner`; everything else
/// needs a valid access token (C3, checked here as the IDP will) and goes to the device's door.
fn mini_trunk() -> Trunk {
    let key = Arc::new(SignKey::generate());
    let tok = Arc::new(SignKey::generate());
    let reg = Arc::new(MemRegistry::default());
    let auth = Arc::new(MemAuthority::default());
    *auth.issuers.lock().unwrap() = vec!["http://t".to_string()];
    auth.keys.lock().unwrap().push(Key { kid: kid_of(&tok.public()), alg: "ed25519".into(), public: tok.public_b64u(), retired_at: None });
    let hub = Hub::new("trk_test", key, reg.clone(), auth.clone());
    let doors: Arc<Mutex<HashMap<String, String>>> = Arc::default();
    let (tx, rx) = std::sync::mpsc::channel();
    let (h2, d2, a2) = (hub.clone(), doors.clone(), auth.clone());
    let auth_out = auth.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        rt.block_on(async move {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let ice = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            tx.send((l.local_addr().unwrap(), ice.local_addr().unwrap())).unwrap();
            let h3 = h2.clone();
            tokio::spawn(async move {
                loop {
                    let Ok((tcp, peer)) = ice.accept().await else { continue };
                    let h = h3.clone();
                    tokio::spawn(async move { h.serve_ice(tcp, peer).await });
                }
            });
            loop {
                let Ok((mut tcp, peer)) = l.accept().await else { continue };
                let (hub, doors, auth) = (h2.clone(), d2.clone(), a2.clone());
                tokio::spawn(async move {
                    let Ok(Some((head, rest))) = wsio::read_head(&mut tcp).await else { return };
                    let Ok(h) = wsio::parse_head(&head) else { return };
                    let path = h.path.split('?').next().unwrap_or("").to_string();
                    if path == "/t/root" {
                        let _ = hub.serve_root(tcp, peer, &head, rest).await;
                        return;
                    }
                    let reply = |st: u16, body: Value| wsio::http_response(st, "X", "application/json", &body.to_string());
                    use tokio::io::AsyncWriteExt;
                    if path == "/t/ice/owner" {
                        let u = h.path.split_once("u=").map(|x| x.1).unwrap_or("");
                        let r = match hub.ice_owner_now(u) {
                            Some(root) => reply(200, json!({ "root": root })),
                            None => reply(404, json!({})),
                        };
                        let _ = tcp.write_all(&r).await;
                        return;
                    }
                    let mut st = StateFile::new("http://t", "", "");
                    st.keys = auth.token_keys();
                    st.trunk.issuers = auth.issuers();
                    let raw = h.cookie("bifrost_device").or_else(|| h.header("authorization").and_then(crate::tokens::bearer).map(str::to_string)).unwrap_or_default();
                    match crate::v1::state::check_token(&st, &raw, &crate::region::region_of(peer.ip()), now_ms()) {
                        Err(w) => {
                            let _ = tcp.write_all(&reply(401, json!({ "why": w.word(), "reauth": w.reauth() }))).await;
                        }
                        Ok(c) => {
                            let pref = doors.lock().unwrap().get(&c.did).cloned();
                            match hub.live_door(pref.as_deref(), &|_| true).await {
                                Some(door) => {
                                    let _ = hub.relay_http(&door, tcp, peer.ip(), &head, rest, Some("max-age=31536000"), &c.did).await;
                                }
                                None => {
                                    let _ = tcp.write_all(&reply(503, json!({ "offline": true }))).await;
                                }
                            }
                        }
                    }
                });
            }
        });
    });
    let (addr, ice) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    Trunk { addr, ice, hub, reg, tok, doors, auth: auth_out }
}

impl Trunk {
    fn token(&self, did: &str, rgn: &str, kep: u64, ttl_ms: u64) -> String {
        let footer = json!({ "kid": kid_of(&self.tok.public()) }).to_string();
        let now = now_ms();
        let claims = json!({ "iss": "http://t", "sub": "acc_1", "did": did, "role": "admin", "rgn": rgn, "kep": kep,
                             "iat": rfc3339(now), "exp": rfc3339(now + ttl_ms), "jti": proto::b64u(&proto::random_bytes::<16>()) });
        paseto_v4_sign(&self.tok, &claims, footer.as_bytes())
    }
}

struct Root {
    id: String,
    link: Arc<Link>,
    state_path: std::path::PathBuf,
    wg: crate::wg::NodeHandle,
    token: String,
    key: Arc<SignKey>,
}

/// A UDP port nobody holds, handed out of a range the OS never uses for its own `:0` binds (an ephemeral port freed
/// here was often taken by a sibling test's `:0` socket before the root bound it: "wg_relay bind … in use", 12-19,
/// worst with many roots linking at once). Each port is handed out once per run.
fn free_udp_port() -> SocketAddr {
    static NEXT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);
    let base = 20_000 + (std::process::id() % 40) as u16 * 300;
    loop {
        let port = base + NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 300;
        let addr: SocketAddr = ([127, 0, 0, 1], port).into();
        if UdpSocket::bind(addr).is_ok() {
            return addr;
        }
    }
}

/// Enroll a root into the registry (what F3/F4 end in) and start its side.
fn root(t: &Trunk, dir: &std::path::Path, id: &str, name: &'static str, addr: &str, has_app: bool) -> Root {
    root_with_app(t, dir, id, name, addr, has_app, fake_app(name))
}

/// The same, with the root's app at `app`.
fn root_with_app(t: &Trunk, dir: &std::path::Path, id: &str, name: &'static str, addr: &str, has_app: bool, app: SocketAddr) -> Root {
    root_full(t, dir, id, name, addr, has_app, app, None)
}

/// The same; `via`: the root dials the trunk's link through this address (a `CableProxy`) instead of directly.
fn root_full(t: &Trunk, dir: &std::path::Path, id: &str, name: &'static str, addr: &str, has_app: bool, app: SocketAddr, via: Option<SocketAddr>) -> Root {
    let d = dir.join(id);
    std::fs::create_dir_all(&d).unwrap();
    let key = Arc::new(SignKey::generate());
    let (_, wg_pub) = crate::wg::load_or_create_key(&d.join("wg.key").to_string_lossy()).unwrap();
    let token = format!("ygg-peer-{}", proto::b64u(&proto::random_bytes::<24>()));
    t.reg.roots.lock().unwrap().push(RootRec {
        id: id.into(),
        name: name.into(),
        root_pub: key.public(),
        wg_pub: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, wg_pub.as_bytes()),
        wg_addr: addr.into(),
        dtls_fp: format!("sha-256 {name}"),
        has_app,
        has_voice: false,
        peer_token_sha256: proto::sha256_hex(token.as_bytes()),
        revoked: false,
    });
    let state_path = d.join("trunk-state.json");
    let url = format!("http://{}", t.addr);
    let state = TrunkState::open(Some(state_path.clone()), &url, &t.hub.trunk_key_b64u(), id);
    let tokens = Arc::new(crate::tokens::TokenStore::open_trunk(state.clone()));
    let relay = free_udp_port();
    let wg = crate::wg::start(crate::wg::NodeConfig {
        key_file: d.join("wg.key").to_string_lossy().into(),
        udp: "127.0.0.1:0".into(),
        relay: relay.to_string(),
        http: "127.0.0.1:0".into(),
        brain: Some(fake_brain(name)),
        address: None,
        roots_file: None,
        devices_file: None,
        peer: vec![],
        trunk_state: Some(state_path.to_string_lossy().into()),
        trunk_key: Some(t.hub.trunk_key_b64u()),
    })
    .unwrap();
    let echo = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let echo_addr = echo.local_addr().unwrap();
    std::thread::spawn(move || {
        for s in echo.incoming().flatten() {
            std::thread::spawn(move || {
                let mut s = s;
                let mut buf = [0u8; 4096];
                while let Ok(n) = s.read(&mut buf) {
                    if n == 0 || s.write_all(b"LIVEKIT:").and_then(|_| s.write_all(&buf[..n])).is_err() {
                        break;
                    }
                }
            });
        }
    });
    let dial = Arc::new(crate::ap::DialConfig {
        url: url.clone(),
        pin: String::new(),
        token: String::new(),
        upstream: app.to_string(),
        livekit: None,
        tcp: HashMap::from([("livekit-ice".to_string(), echo_addr.to_string())]),
        rootlink: None,
        branch: None,
        tokens,
        ice_demux: None,
        trunk_link: None,
    });
    let link = Link::spawn(LinkConfig {
        url: via.map(|a| format!("http://{a}")).unwrap_or(url),
        pin: None,
        trunk_key: t.hub.trunk_key_b64u(),
        root_id: id.into(),
        root_key: key.clone(),
        state,
        dial,
        wg: Some((relay, wg.udp)),
        ufrags: Arc::default(),
    })
    .unwrap();
    Root { id: id.into(), link, state_path, wg, token, key }
}

fn wg_roots(r: &Root) -> Vec<Value> {
    let (st, body) = get(r.wg.http, "/_wg/_roots", "");
    assert_eq!(st, 200);
    serde_json::from_str::<Value>(&body).unwrap().as_array().cloned().unwrap_or_default()
}

fn stun_binding(receiver: &str) -> Vec<u8> {
    let user = format!("{receiver}:phone");
    let mut attr = vec![0x00, 0x06];
    attr.extend_from_slice(&(user.len() as u16).to_be_bytes());
    attr.extend_from_slice(user.as_bytes());
    while attr.len() % 4 != 0 {
        attr.push(0);
    }
    let mut m = vec![0x00, 0x01];
    m.extend_from_slice(&(attr.len() as u16).to_be_bytes());
    m.extend_from_slice(&[0x21, 0x12, 0xA4, 0x42]);
    m.extend_from_slice(&proto::random_bytes::<12>());
    m.extend_from_slice(&attr);
    let mut f = (m.len() as u16).to_be_bytes().to_vec();
    f.extend_from_slice(&m);
    f
}

#[test]
fn trunk_two_roots_relay_wireguard_directory_revoke() {
    let dir = tmpdir("e2e");
    let t = mini_trunk();
    *t.hub.wg_tap.lock().unwrap() = Some(vec![]);
    let a = root(&t, &dir, "rt_a", "alpha", "10.77.9.2", true);
    let b = root(&t, &dir, "rt_b", "beta", "10.77.9.3", true);
    wait_for("both roots linked", Duration::from_secs(10), || t.hub.online("rt_a") && t.hub.online("rt_b"));

    // the state file: written, 0600, link up, the signed directory with both roots online
    wait_for("state files with both roots online", Duration::from_secs(5), || {
        [&a, &b].iter().all(|r| {
            StateFile::read(&r.state_path).is_some_and(|s| {
                s.link.state == "up" && s.directory["roots"].as_array().is_some_and(|v| v.len() == 2 && v.iter().all(|x| x["online"] == true))
            })
        })
    });
    let sa = StateFile::read(&a.state_path).unwrap();
    assert_eq!((sa.root.id.as_str(), sa.root.name.as_str(), sa.trunk.trunk_id.as_str()), ("rt_a", "alpha", "trk_test"));
    assert_eq!(sa.keys.len(), 1, "the token key came in the signed keys message");
    assert!(sa.directory_roots(&proto::public_from_b64u(&t.hub.trunk_key_b64u()).unwrap()).is_some(), "the directory verifies");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&a.state_path).unwrap().permissions().mode() & 0o777, 0o600);
    }

    // 1. a device token relayed to its door root; the trunk's word for a missing one
    t.doors.lock().unwrap().insert("dev_b".into(), "rt_b".into());
    let tok_b = t.token("dev_b", "loopback", 0, 600_000);
    let tok_x = t.token("dev_x", "loopback", 0, 600_000);
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok_b}\r\n"));
    assert_eq!(st, 200, "{body}");
    let v: Value = serde_json::from_str(&body).unwrap();
    // the app gets the real client address in X-Forwarded-For (the edge key only ever goes to the
    // bridge's own listener: /offer, /branch, /identity — ap.rs rewrite_head, unchanged)
    assert_eq!((v["app"].as_str(), v["xff"].as_str(), v["edge"].as_bool()), (Some("beta"), Some("127.0.0.1"), Some(false)), "door rt_b: {v}");
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok_x}\r\n"));
    assert_eq!((st, serde_json::from_str::<Value>(&body).unwrap()["app"].as_str()), (200, Some("alpha")), "no door: the first online root with the app");
    let (st, body) = get(t.addr, "/api/hello", "");
    assert_eq!((st, serde_json::from_str::<Value>(&body).unwrap()), (401, json!({ "why": "missing", "reauth": "login" })));
    // P12 at the trunk: chunked → 411
    let (st, _) = http(t.addr, &format!("POST /api/x HTTP/1.1\r\nHost: t\r\nCookie: bifrost_device={tok_b}\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n"));
    assert_eq!(st, 411);
    // the root re-checks offline: a revocation the roots heard (the trunk server's own copy here
    // does not deny yet) is refused AT THE ROOT, with C3's words
    t.hub.push_revoke("dev_b", now_ms() + 900_000);
    wait_for("the deny-list reached rt_b", Duration::from_secs(3), || b.link.state().with(|s| s.denied("dev_b", now_ms())));
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok_b}\r\n"));
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((st, v["why"].as_str(), v["reauth"].as_str()), (401, Some("revoked"), Some("login")), "{v}");
    // a stale kill epoch is refused at the root too
    t.hub.push_kill(1, false);
    wait_for("the kill epoch reached rt_a", Duration::from_secs(3), || a.link.state().with(|s| s.kill_epoch == 1));
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok_x}\r\n"));
    assert_eq!((st, serde_json::from_str::<Value>(&body).unwrap()["why"].as_str()), (401, Some("revoked")));
    let tok_x1 = t.token("dev_x", "loopback", 1, 600_000);
    let (st, _) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok_x1}\r\n"));
    assert_eq!(st, 200, "a token of the current epoch passes");

    // 2. the directory reached both wg nodes: each has the other as its one peer, with its token hash
    wait_for("wg peers from the directory", Duration::from_secs(5), || wg_roots(&a).len() == 1 && wg_roots(&b).len() == 1);
    let ra = wg_roots(&a);
    assert_eq!(ra[0]["id"], "rt_b");
    assert_eq!(ra[0]["name"], "beta");
    assert_eq!(ra[0]["peer_token_sha256"].as_str(), Some(proto::sha256_hex(b.token.as_bytes()).as_str()));
    // both run the app; the one enrolled first is this tree's home, and the brain is told so
    assert_eq!((&ra[0]["home"], &wg_roots(&b)[0]["home"]), (&json!(false), &json!(true)));

    // 3. root ↔ root over WireGuard through the trunk: the brain answers, the trunk saw only ciphertext
    let (st, body) = get(a.wg.http, "/_wg/rt_b/root", &format!("x-ygg-peer: {}\r\n", a.token));
    assert_eq!(st, 200, "{body}");
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((v["brain"].as_str(), v["from"].as_str(), v["via"].as_str()), (Some("beta"), Some("rt_a"), Some("wg")), "{v}");
    assert_eq!(v["peer"].as_str(), Some(a.token.as_str()), "the caller's own peer token crosses inside the tunnel");
    assert_eq!(v["secret"], MARKER);
    let (st, body) = get(b.wg.http, "/_wg/rt_a/root", "");
    assert_eq!((st, serde_json::from_str::<Value>(&body).unwrap()["brain"].as_str()), (200, Some("alpha")));
    {
        let tap = t.hub.wg_tap.lock().unwrap();
        let frames = tap.as_ref().unwrap();
        assert!(frames.len() >= 4, "the trunk relayed the WireGuard exchange ({} frames)", frames.len());
        for f in frames {
            let (_, d) = crate::wg::unframe(f).expect("a relay frame");
            assert!(crate::wg::wg_kind(d).is_some(), "only WireGuard messages");
            for needle in [MARKER.as_bytes(), b"x-ygg-peer", b"HTTP/1.1", a.token.as_bytes()] {
                assert!(!f.windows(needle.len()).any(|w| w == needle), "plaintext on the trunk");
            }
        }
    }

    // 4. ICE-TCP by registered ufrag: rt_a registers, a framed STUN connection reaches rt_a's
    // `livekit-ice` target; the router's ask answers 200 for it, 404 for an unknown one
    assert!(a.link.register_wait(&["ufragAAAA".to_string()], crate::v1::link::ICE_ACK_WAIT), "ack within 500 ms");
    assert_eq!(t.hub.ice_owner_now("ufragAAAA").as_deref(), Some("rt_a"));
    assert_eq!(get(t.addr, "/t/ice/owner?u=ufragAAAA", "").0, 200);
    assert_eq!(get(t.addr, "/t/ice/owner?u=nobodys1", "").0, 404);
    let mut s = StdTcp::connect(t.ice).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let pkt = stun_binding("ufragAAAA");
    s.write_all(&pkt).unwrap();
    let mut got = vec![0u8; 8 + pkt.len()];
    s.read_exact(&mut got).unwrap();
    assert_eq!(&got[..8], b"LIVEKIT:");
    assert_eq!(&got[8..], &pkt[..]);
    drop(s);
    // a late registration within the 2 s hold is still routed
    let mut s = StdTcp::connect(t.ice).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let pkt = stun_binding("ufragLATE");
    s.write_all(&pkt).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(b.link.register_wait(&["ufragLATE".to_string()], crate::v1::link::ICE_ACK_WAIT));
    let mut got = vec![0u8; 8];
    s.read_exact(&mut got).unwrap();
    assert_eq!(&got, b"LIVEKIT:");
    drop(s);

    // 5. revoke root B: link cut, key refused, directory pushed, A's tunnel to B gone ≤ 1.5 s, with a disk
    //    that takes 2 s to sync A's state file (12-31: the tunnel stayed up until the sync was done)
    crate::v1::proto::slow_sync::set(a.state_path.parent().unwrap(), Duration::from_secs(2));
    let t0 = Instant::now();
    t.reg.roots.lock().unwrap().iter_mut().find(|r| r.id == "rt_b").unwrap().revoked = true;
    t.hub.root_revoked("rt_b");
    let cut = wait_for("rt_b cut from rt_a's tunnel", Duration::from_millis(1500), || {
        wg_roots(&a).is_empty() && get(a.wg.http, "/_wg/rt_b/root", "").0 != 200
    });
    println!("ROOT REVOKE → WireGuard cut: {} ms", cut.as_millis());
    assert!(t0.elapsed() <= Duration::from_millis(1500), "P13: cut within 1.5 s ({} ms)", t0.elapsed().as_millis());
    assert!(!t.hub.online("rt_b"));
    wait_for("rt_b knows it was revoked", Duration::from_secs(3), || StateFile::read(&b.state_path).is_some_and(|s| s.link.state == "revoked"));
    // its key is refused from then on (a fresh link gets a signed `revoked`)
    std::thread::sleep(Duration::from_millis(1200));
    assert!(!t.hub.online("rt_b"), "a revoked root never links again");
    // the directory the trunk pushed no longer names rt_b
    let sa = StateFile::read(&a.state_path).unwrap();
    assert!(sa.directory["roots"].as_array().unwrap().iter().all(|r| r["id"] != "rt_b"));
    // B's requests no longer go anywhere; A still serves
    let (st, _) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok_x1}\r\n"));
    assert_eq!(st, 200);
    let _ = std::fs::remove_dir_all(&dir);
    let _ = (a.id, b.id, a.key, b.key);
}

/// The trunk's refusals at `/t/root`: a v0.9 bridge (426), an unknown root, a wrong key.
#[test]
fn root_link_refusals() {
    let dir = tmpdir("refuse");
    let t = mini_trunk();
    // a v0.9 bridge: no proto header, a Bearer → 426 update this computer
    let (st, body) = http(t.addr, "GET /t/root HTTP/1.1\r\nHost: t\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer abcdefghijklmnopqrstuvwxyz\r\n\r\n");
    assert_eq!(st, 426);
    assert!(body.contains("update this computer"), "{body}");
    let (st, _) = http(t.addr, "GET /t/root HTTP/1.1\r\nHost: t\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nX-Ygg-Proto: 3\r\n\r\n");
    assert_eq!(st, 426, "another proto");
    // an enrolled root dialing with the wrong key stays down; the right key links
    let good = root(&t, &dir, "rt_k", "kappa", "10.77.9.5", false);
    wait_for("rt_k linked", Duration::from_secs(10), || t.hub.online("rt_k"));
    let fake_state = TrunkState::open(Some(dir.join("fake-state.json")), &format!("http://{}", t.addr), &t.hub.trunk_key_b64u(), "rt_k");
    let fake = Link::spawn(LinkConfig {
        url: format!("http://{}", t.addr),
        pin: None,
        trunk_key: t.hub.trunk_key_b64u(),
        root_id: "rt_k".into(),
        root_key: Arc::new(SignKey::generate()),
        state: fake_state.clone(),
        dial: good.link_dial(),
        wg: None,
        ufrags: Arc::default(),
    })
    .unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!fake.is_up(), "a wrong root key never links");
    assert_ne!(fake_state.snapshot().link.state, "up");
    assert!(good.link.is_up(), "the genuine root keeps its link");
    // a link to a trunk with another key (a front impersonating the trunk) is refused by the root
    let other = mini_trunk();
    let st2 = TrunkState::open(None, &format!("http://{}", other.addr), &t.hub.trunk_key_b64u(), "rt_k");
    let wrong_trunk = Link::spawn(LinkConfig {
        url: format!("http://{}", other.addr),
        pin: None,
        trunk_key: t.hub.trunk_key_b64u(),
        root_id: "rt_k".into(),
        root_key: good.key.clone(),
        state: st2,
        dial: good.link_dial(),
        wg: None,
        ufrags: Arc::default(),
    })
    .unwrap();
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!wrong_trunk.is_up(), "the root refuses a trunk whose key is not the enrolled one");
    let _ = std::fs::remove_dir_all(&dir);
}

impl Root {
    fn link_dial(&self) -> Arc<crate::ap::DialConfig> {
        self.link.dial()
    }
}

// ---- M3: a device revoke reaches the root and cuts the live channel (B13, timing) ------------

/// One round: a device with a live relayed channel, then a revoke pushed the way
/// idp::devices::revoke_http sends it (deny until the token's exp + a signed `revoke` to every
/// root). The root's next call must be refused with 401 `login`, and the live relayed stream must
/// be cut. Prints each round's times (the ×5 bounds: push ≤ 200 ms, cut ≤ 1 s).
fn revoke_round(round: usize) -> (u128, u128) {
    let t = mini_trunk();
    let dir = tmpdir(&format!("revoke-x5-{round}"));
    let _b = root(&t, &dir, "rt_a", "a", "10.66.0.1", true);
    wait_for("root linked", Duration::from_secs(10), || t.hub.online("rt_a"));
    let did = format!("dev_revoke_{round}");
    let tok = t.token(&did, "loopback", 0, 120_000);
    let hdr = format!("Host: t\r\nCookie: bifrost_device={tok}\r\nContent-Length: 2\r\n\r\n{{}}");
    // a live relayed call (the device's app talking through its door root)
    let (st, body) = http(t.addr, &format!("POST /api/session HTTP/1.1\r\n{hdr}"));
    assert_eq!(st, 200, "the live call must be relayed: {body}");
    // the revoke, exactly as idp::devices::revoke_http sends it
    let t0 = std::time::Instant::now();
    *t.auth.deny.lock().unwrap() = vec![DenyEntry { did: did.clone(), until: now_ms() + 120_000 }];
    t.hub.push_revoke(&did, now_ms() + 120_000);
    let push_ms = t0.elapsed().as_millis();
    assert!(push_ms < 200, "push_revoke took {push_ms} ms (bound: 200 ms)");
    // the root refuses the device's next call (401 → the app signs in again)
    let mut refuse_ms = None;
    for _ in 0..300 {
        let (st, body) = http(t.addr, &format!("POST /api/session HTTP/1.1\r\n{hdr}"));
        if st == 401 && body.contains("reauth") {
            refuse_ms = Some(t0.elapsed().as_millis());
            break;
        }
        assert!(t0.elapsed() < Duration::from_secs(3), "round {round}: never refused: {st} {body}");
        std::thread::sleep(Duration::from_millis(5));
    }
    // the live channel is severed: the trunk no longer holds a relayed stream for the device
    let mut sever_ms = None;
    for _ in 0..300 {
        let live = t.hub.relay_stream_live(&did);
        if !live {
            sever_ms = Some(t0.elapsed().as_millis());
            break;
        }
        assert!(t0.elapsed() < Duration::from_secs(3), "round {round}: not severed in 3 s");
        std::thread::sleep(Duration::from_millis(2));
    }
    (refuse_ms.unwrap_or(u128::MAX), sever_ms.unwrap_or(u128::MAX))
}

#[test]
fn revoke_reaches_the_root_and_cuts_the_live_channel_x5() {
    let mut refuse: Vec<u128> = vec![];
    let mut sever: Vec<u128> = vec![];
    for round in 0..5 {
        let (a, b) = revoke_round(round);
        refuse.push(a);
        sever.push(b);
    }
    println!("revoke → root refuses next call (401 login): ×5 {:?}", refuse);
    println!("revoke → live channel severed:            ×5 {:?}", sever);
    assert!(sever.iter().all(|ms| *ms < 1_000), "the 1 s sever bound is broken: {sever:?}");
    assert!(refuse.iter().all(|ms| *ms < 1_000), "the 1 s refuse bound is broken: {refuse:?}");
}


/// An app whose every answer is a held server-sent-event stream (like `/api/run-events`): a tick
/// every 50 ms until its connection goes. `live` counts the streams it is still writing.
fn sse_app(live: Arc<std::sync::atomic::AtomicUsize>) -> SocketAddr {
    use std::sync::atomic::Ordering;
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let a = l.local_addr().unwrap();
    std::thread::spawn(move || {
        for s in l.incoming().flatten() {
            let live = live.clone();
            std::thread::spawn(move || {
                let mut s = s;
                let mut buf = [0u8; 8192];
                let mut got = vec![];
                while !got.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut buf) {
                        Ok(0) | Err(_) => return,
                        Ok(n) => got.extend_from_slice(&buf[..n]),
                    }
                }
                live.fetch_add(1, Ordering::SeqCst);
                let head = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
                let mut ok = s.write_all(head).is_ok();
                let mut i = 0u64;
                while ok {
                    i += 1;
                    ok = s.write_all(format!("data: tick {i}\n\n").as_bytes()).is_ok();
                    std::thread::sleep(Duration::from_millis(50));
                }
                live.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    a
}

/// A device's held event stream through the trunk: returns once the first tick arrived, plus a
/// thread that reports (on `done`) when the stream ended for the client.
fn hold_events(t: &Trunk, tok: &str, done: std::sync::mpsc::Sender<Instant>) -> std::thread::JoinHandle<()> {
    let mut s = StdTcp::connect(t.addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    s.write_all(format!("GET /api/run-events HTTP/1.1\r\nHost: t\r\nCookie: bifrost_device={tok}\r\nAccept: text/event-stream\r\n\r\n").as_bytes()).unwrap();
    let mut got = vec![];
    let mut buf = [0u8; 4096];
    while !String::from_utf8_lossy(&got).contains("data: tick") {
        let n = s.read(&mut buf).unwrap();
        assert!(n > 0, "the event stream ended before its first tick: {}", String::from_utf8_lossy(&got));
        got.extend_from_slice(&buf[..n]);
    }
    assert!(got.starts_with(b"HTTP/1.1 200"), "{}", String::from_utf8_lossy(&got));
    std::thread::spawn(move || {
        loop {
            match s.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
        }
        let _ = done.send(Instant::now());
    })
}

/// One kill round: an admin and a member device each hold a live relayed event stream, and a raw
/// ICE-TCP stream (owned by no device) is open. → (both device streams ended for the client, the
/// root's halves ended at its app, the root refuses the next call), each in ms after the kill.
fn kill_round(round: usize) -> (u128, u128, u128) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let t = mini_trunk();
    let dir = tmpdir(&format!("kill-x5-{round}"));
    let live = Arc::new(AtomicUsize::new(0));
    let a = root_with_app(&t, &dir, "rt_a", "a", "10.66.0.1", true, sse_app(live.clone()));
    // both ends: the trunk lists the link before the root's writer is in place, and a register
    // sent in that gap goes nowhere (1 run in 5 alone, 12-14: "timed out waiting for the ufrag")
    wait_for("root linked", Duration::from_secs(10), || t.hub.online("rt_a") && a.link.is_up());
    // a raw stream no device owns (LiveKit's ICE-TCP by registered ufrag)
    let uf = format!("ufragK{round}xx");
    // (setup, not what this test measures: the 500 ms ack bound is trunk_two_roots_…'s; under the
    // whole suite's load the ack can be late, so wait for the route itself)
    let _ = a.link.register_wait(std::slice::from_ref(&uf), crate::v1::link::ICE_ACK_WAIT);
    wait_for("the ufrag routed to rt_a", Duration::from_secs(5), || t.hub.ice_owner_now(&uf).as_deref() == Some("rt_a"));
    let mut ice = StdTcp::connect(t.ice).unwrap();
    ice.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let pkt = stun_binding(&uf);
    ice.write_all(&pkt).unwrap();
    let mut got = vec![0u8; 8 + pkt.len()];
    ice.read_exact(&mut got).unwrap();
    assert_eq!(&got[..8], b"LIVEKIT:");
    // an admin's and a member's device, each holding a live event stream
    let (tx, rx) = std::sync::mpsc::channel();
    let admin = t.token(&format!("dev_admin_{round}"), "loopback", 0, 120_000);
    let member = t.token(&format!("dev_member_{round}"), "loopback", 0, 120_000);
    let ha = hold_events(&t, &admin, tx.clone());
    let hm = hold_events(&t, &member, tx);
    assert_eq!(t.hub.device_streams_live(), 2);
    assert_eq!(live.load(Ordering::SeqCst), 2);
    // the kill, exactly as idp::devices::kill_all sends it (the epoch is in the db first)
    let t0 = Instant::now();
    *t.auth.kill.lock().unwrap() = (1, false);
    t.hub.push_kill(1, false);
    let push_ms = t0.elapsed().as_millis();
    assert!(push_ms < 200, "push_kill took {push_ms} ms (bound: 200 ms)");
    // both client streams end
    let mut ended = vec![];
    for _ in 0..2 {
        let at = rx.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| panic!("round {round}: a device stream was not cut in 3 s"));
        ended.push(at.duration_since(t0).as_millis());
    }
    let _ = (ha.join(), hm.join());
    assert_eq!(t.hub.device_streams_live(), 0, "the trunk still holds a device stream");
    // the root ended its halves too (its app's connections closed)
    // (an upper bound: measured when the wait returns, polled every 10 ms)
    wait_for("the root's halves end", Duration::from_secs(3), || live.load(Ordering::SeqCst) == 0);
    let root_ms = t0.elapsed().as_millis();
    // the stream no device owns was not touched
    ice.write_all(&pkt).unwrap();
    let mut again = vec![0u8; 8 + pkt.len()];
    ice.read_exact(&mut again).unwrap();
    assert_eq!(&again[..8], b"LIVEKIT:", "the raw ICE stream survived the kill");
    // the root refuses a pre-kill token (kep 0 < its kill epoch 1)
    let mut refuse_ms = u128::MAX;
    let hdr = format!("Host: t\r\nCookie: bifrost_device={admin}\r\nContent-Length: 2\r\n\r\n{{}}");
    for _ in 0..300 {
        let (st, body) = http(t.addr, &format!("POST /api/session HTTP/1.1\r\n{hdr}"));
        if st == 401 && body.contains("reauth") {
            refuse_ms = t0.elapsed().as_millis();
            break;
        }
        assert!(t0.elapsed() < Duration::from_secs(3), "round {round}: never refused: {st} {body}");
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(ice);
    let _ = std::fs::remove_dir_all(&dir);
    (*ended.iter().max().unwrap(), root_ms, refuse_ms)
}

#[test]
fn kill_cuts_every_live_device_stream_and_reaches_the_root_x5() {
    let (mut cut, mut root, mut refuse) = (vec![], vec![], vec![]);
    for round in 0..5 {
        let (c, r, f) = kill_round(round);
        cut.push(c);
        root.push(r);
        refuse.push(f);
    }
    println!("kill → both device streams cut (client side): ×5 {cut:?}");
    println!("kill → the root's halves ended (app side):    ×5 {root:?}");
    println!("kill → root refuses a pre-kill token (401):   ×5 {refuse:?}");
    assert!(cut.iter().all(|ms| *ms < 1_000), "the 1 s cut bound is broken: {cut:?}");
    assert!(root.iter().all(|ms| *ms < 1_000), "the root's halves outlived 1 s: {root:?}");
    assert!(refuse.iter().all(|ms| *ms < 1_000), "the 1 s refuse bound is broken: {refuse:?}");
}

/* ---------------------------------------------------------------- the blind window (12-19) */

/// A cable between a root and the trunk: bytes pass until `freeze()`, then nothing moves either way and the
/// sockets stay open (a pulled cable, a dead Wi-Fi: no FIN, no RST — the trunk sees only silence).
struct CableProxy {
    addr: SocketAddr,
    /// held while a chunk is written across; `freeze()` takes it, so once it returns no byte crosses any more and
    /// every byte that did is already written (a flag alone let a chunk read just before the freeze through)
    gate: Arc<Mutex<bool>>,
}

impl CableProxy {
    fn to(trunk: SocketAddr) -> CableProxy {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let gate = Arc::new(Mutex::new(false));
        let g = gate.clone();
        std::thread::spawn(move || {
            for c in l.incoming().flatten() {
                let Ok(u) = StdTcp::connect(trunk) else { continue };
                for (mut from, mut to) in [(c.try_clone().unwrap(), u.try_clone().unwrap()), (u, c)] {
                    let g = g.clone();
                    std::thread::spawn(move || {
                        let mut buf = [0u8; 8192];
                        from.set_read_timeout(Some(Duration::from_millis(50))).ok();
                        loop {
                            match from.read(&mut buf) {
                                Ok(0) => break,
                                Ok(n) => {
                                    let frozen = g.lock().unwrap();
                                    if *frozen {
                                        // a pulled cable: what was read is lost, nothing moves, no FIN
                                        drop(frozen);
                                        loop {
                                            std::thread::sleep(Duration::from_secs(1));
                                        }
                                    }
                                    if to.write_all(&buf[..n]).is_err() {
                                        break;
                                    }
                                }
                                Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
                                Err(_) => break,
                            }
                        }
                    });
                }
            }
        });
        CableProxy { addr, gate }
    }
    fn freeze(&self) {
        *self.gate.lock().unwrap() = true;
    }
}

/// Two roots with the app; alpha (the door of `dev_a`) dials through a cable that can be pulled.
fn two_roots_alpha_on_a_cable(tag: &str) -> (Trunk, CableProxy, Root, Root, String, std::path::PathBuf) {
    let dir = tmpdir(tag);
    let t = mini_trunk();
    let cable = CableProxy::to(t.addr);
    let a = root_full(&t, &dir, "rt_a", "alpha", "10.77.9.2", true, fake_app("alpha"), Some(cable.addr));
    let b = root(&t, &dir, "rt_b", "beta", "10.77.9.3", true);
    wait_for("both roots linked", Duration::from_secs(10), || t.hub.online("rt_a") && t.hub.online("rt_b"));
    t.doors.lock().unwrap().insert("dev_a".into(), "rt_a".into());
    let tok = t.token("dev_a", "loopback", 0, 600_000);
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok}\r\n"));
    assert_eq!((st, serde_json::from_str::<Value>(&body).unwrap()["app"].as_str().map(str::to_string)), (200, Some("alpha".to_string())), "{body}");
    (t, cable, a, b, tok, dir)
}

/// Root cause of the 35 s blind window: the trunk waited for the root's own ping (every 15 s) behind a 45 s
/// silence limit, so a root whose home had gone dark stayed "online" for up to 45 s. The trunk now pings itself:
/// a silent link is down in ≤ ~9 s, while a healthy idle link (answering) is never dropped.
#[test]
fn a_silent_root_link_is_down_in_seconds_and_a_healthy_one_stays() {
    let (t, cable, _a, _b, _tok, dir) = two_roots_alpha_on_a_cable("blind-down");
    let t0 = Instant::now();
    cable.freeze();
    let took = wait_for("the trunk to drop the silent link of rt_a", Duration::from_secs(14), || !t.hub.online("rt_a"));
    println!("silent link → down in {took:?}");
    assert!(took < Duration::from_secs(12), "{took:?}");
    assert!(t.hub.online("rt_b"), "the healthy idle root stays linked (its pongs count)");
    assert!(t0.elapsed() < Duration::from_secs(14));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A request sent at once, into the quiet link (the first seconds look like any idle link): it must end with an
/// honest 502 that says why — never a connection closed with no answer — and not after 35–45 s.
#[test]
fn a_request_waiting_on_a_dying_root_link_gets_a_502_with_the_reason() {
    let (t, cable, _a, _b, tok, dir) = two_roots_alpha_on_a_cable("blind-502");
    cable.freeze();
    let t0 = Instant::now();
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok}\r\n"));
    let took = t0.elapsed();
    println!("request into the dying link → {st} in {took:?}: {body}");
    assert_eq!(st, 502, "an answer, not a closed connection: {body}");
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(v["why"], "root-link-down", "{v}");
    assert!(v["error"].as_str().unwrap().contains("lost its connection"), "{v}");
    assert!(took < Duration::from_secs(8), "{took:?}");
    // a person's page load gets a page saying the same
    let (st, body) = get(t.addr, "/", &format!("Accept: text/html\r\nCookie: bifrost_device={tok}\r\n"));
    assert_eq!(st, 200, "alpha is gone: the next request goes to beta: {body}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Quiet for more than 3 s → the door is checked before the request goes in: no frame within 2.5 s and the link
/// is cut and the request goes to the next online root, answered at once.
#[test]
fn a_quiet_door_is_checked_before_use_and_the_next_root_answers() {
    let (t, cable, _a, _b, tok, dir) = two_roots_alpha_on_a_cable("blind-check");
    cable.freeze();
    std::thread::sleep(Duration::from_millis(3300));
    assert!(t.hub.online("rt_a"), "still in the table: the trunk's own limit has not run out");
    let t0 = Instant::now();
    let (st, body) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok}\r\n"));
    let took = t0.elapsed();
    println!("request to a quiet dead door → {st} from {body} in {took:?}");
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((st, v["app"].as_str()), (200, Some("beta")), "{body}");
    assert!(took < Duration::from_secs(4), "{took:?}");
    assert!(!t.hub.online("rt_a"), "the dead link was cut by the check");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The 502 for a page load is a page (it says the computer lost its connection and to reload).
#[test]
fn a_page_load_on_a_dying_root_link_gets_a_page_with_the_reason() {
    let dir = tmpdir("blind-page");
    let t = mini_trunk();
    let cable = CableProxy::to(t.addr);
    let _a = root_full(&t, &dir, "rt_a", "alpha", "10.77.9.2", true, fake_app("alpha"), Some(cable.addr));
    wait_for("alpha linked", Duration::from_secs(10), || t.hub.online("rt_a"));
    let tok = t.token("dev_a", "loopback", 0, 600_000);
    let (st, _) = get(t.addr, "/api/hello", &format!("Cookie: bifrost_device={tok}\r\n"));
    assert_eq!(st, 200);
    cable.freeze();
    let (st, body) = get(t.addr, "/", &format!("Accept: text/html\r\nCookie: bifrost_device={tok}\r\n"));
    println!("page into the dying link → {st}: {body}");
    assert_eq!(st, 502, "{body}");
    assert!(body.contains("lost its connection") && body.contains("<p>"), "{body}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// 12-19 integrator RED (`a_request_waiting_on_a_dying_root_link…` failed 2 of 17 beside other tests): the helper's
/// first request got a 502 because rt_a's link had broken in its first 0.3 s and was already link #2. Cause (older than
/// the ping work): `serve_root` put a new link into the table BEFORE queueing its welcome, so a push to "every root"
/// (the directory another root's arrival triggers) could reach the new link ahead of the welcome, and the root refused
/// it ("expected welcome, got directory") and dialed again. Many roots arriving at once: every link must be #1.
#[test]
fn roots_arriving_together_each_link_once() {
    let dir = tmpdir("arrive");
    let t = mini_trunk();
    const N: usize = 24;
    let roots: Vec<Root> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..N)
            .map(|i| {
                let (t, dir) = (&t, &dir);
                sc.spawn(move || root(t, dir, &format!("rt_{i}"), "arrival", &format!("10.77.{}.{}", 20 + i / 200, 2 + i % 200), true))
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    wait_for("every root linked", Duration::from_secs(20), || t.hub.online_ids().len() == N);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(t.hub.online_ids().len(), N);
    assert_eq!(t.hub.links_made(), N as u64, "a root had to dial again: a frame reached its link before the welcome");
    drop(roots);
    let _ = std::fs::remove_dir_all(&dir);
}
