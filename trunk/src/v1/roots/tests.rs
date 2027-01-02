//! The roots API through the real v1 server (the skeleton's listener and router, an in-memory
//! trunk.db): the installer enrolls, an admin device approves on the desktop card (fresh, same
//! origin), the poll hands the result over once, the root links with it, a device's request goes
//! to it, the headless code and its lockouts, `/t/me/roots`, the door, and the revoke.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::params;
use serde_json::{json, Value};

use crate::v1::crypto::Kek;
use crate::v1::db::{now_ms, Db};
use crate::v1::link::{Link, LinkConfig};
use crate::v1::paseto::{self, Claims};
use crate::v1::proto::{self, SignKey};
use crate::v1::server::{self, State};
use crate::v1::state::{StateFile, TrunkState};

const ORIGIN: &str = "https://trunk.test";

fn tmpdir() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("v1-roots-{}-{}", std::process::id(), proto::b64u(&proto::random_bytes::<6>())));
    std::fs::create_dir_all(&d).unwrap();
    d
}

struct T {
    st: Arc<State>,
    addr: SocketAddr,
    dir: std::path::PathBuf,
}

fn trunk() -> T {
    trunk_with(tmpdir(), "").0
}

/// The same trunk with more config lines (`extra`, e.g. listen_tls); also the bound TLS address.
fn trunk_with(dir: std::path::PathBuf, extra: &str) -> (T, Option<SocketAddr>) {
    let cfg = crate::v1::config::Config::parse(&format!(
        r#"public_url = "{ORIGIN}"
listen_http = "127.0.0.1:0"
db = "{d}/trunk.db"
state_dir = "{d}"
cred_dir = "{d}"
ctl_socket = "{d}/ctl.sock"
rp_id = "trunk.test"
origins = ["{ORIGIN}"]
{extra}
"#,
        d = dir.display()
    ))
    .unwrap();
    let st = Arc::new(State::with(cfg, Db::memory(), Kek::from_bytes([9u8; 32])).unwrap());
    st.db.meta_set("claimed_at", &now_ms().to_string()).unwrap();
    st.db
        .with(|c| {
            c.execute("INSERT INTO accounts (id, email, role, created_at) VALUES ('acc_1', 'o@x', 'admin', ?1)", [now_ms()])?;
            for (id, role, fresh) in [("dev_admin", "admin", Some(now_ms())), ("dev_stale", "admin", None), ("dev_member", "member", None)] {
                c.execute(
                    "INSERT INTO devices (id, account_id, role, name, created_via, created_at, last_seen, first_region, last_region, last_2fa_at)
                     VALUES (?1, 'acc_1', ?2, ?1, 'login', ?3, ?3, 'loopback', 'loopback', ?4)",
                    params![id, role, now_ms(), fresh],
                )?;
            }
            Ok(())
        })
        .unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    let s2 = st.clone();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        rt.block_on(async move {
            let b = server::start(s2).await.unwrap();
            tx.send((b.http.unwrap(), b.tls)).unwrap();
            std::future::pending::<()>().await;
        });
    });
    let (addr, tls) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    (T { st, addr, dir }, tls)
}

impl T {
    fn token(&self, did: &str, role: &str) -> String {
        let now = now_ms() / 1000;
        let c = Claims {
            iss: ORIGIN.into(),
            sub: "acc_1".into(),
            did: did.into(),
            role: role.into(),
            rgn: "loopback".into(),
            kep: 0,
            iat: paseto::fmt_time(now),
            exp: paseto::fmt_time(now + 900),
            jti: proto::b64u(&proto::random_bytes::<16>()),
        };
        paseto::mint(&self.st.signing_key(), &c)
    }

    fn call(&self, method: &str, path: &str, body: Option<&Value>, tok: Option<&str>, origin: bool) -> (u16, Value) {
        let mut s = TcpStream::connect(self.addr).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        let b = body.map(|v| v.to_string()).unwrap_or_default();
        let mut h = format!("{method} {path} HTTP/1.1\r\nHost: trunk.test\r\nContent-Length: {}\r\nContent-Type: application/json\r\n", b.len());
        if let Some(t) = tok {
            h.push_str(&format!("Cookie: bifrost_device={t}\r\n"));
        }
        if origin {
            h.push_str(&format!("Origin: {ORIGIN}\r\n"));
        }
        h.push_str("\r\n");
        s.write_all(h.as_bytes()).unwrap();
        s.write_all(b.as_bytes()).unwrap();
        let mut out = vec![];
        let _ = s.read_to_end(&mut out);
        let text = String::from_utf8_lossy(&out).to_string();
        let st = text.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
        let body = text.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default();
        (st, serde_json::from_str(&body).unwrap_or(Value::String(body)))
    }
}

struct Installer {
    root_key: Arc<SignKey>,
    wg_pub: String,
}

fn installer() -> Installer {
    let k = Arc::new(SignKey::generate());
    let wg: [u8; 32] = proto::random_bytes();
    let secret = boringtun::x25519::StaticSecret::from(wg);
    let public = boringtun::x25519::PublicKey::from(&secret);
    Installer { root_key: k, wg_pub: base64::Engine::encode(&base64::engine::general_purpose::STANDARD, public.as_bytes()) }
}

fn enroll_body(i: &Installer, host: &str, has_app: bool) -> Value {
    json!({ "hostname": host, "os": "linux", "arch": "x86_64", "version": "1.0.0", "root_pub": i.root_key.public_b64u(), "wg_pub": i.wg_pub,
            "dtls_fp": "sha-256 AB:CD", "has_app": has_app, "has_voice": false })
}

fn raw_get(addr: SocketAddr, path: &str, tok: Option<&str>) -> String {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let c = tok.map(|t| format!("Cookie: bifrost_device={t}\r\n")).unwrap_or_default();
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: trunk.test\r\nAccept: text/html\r\n{c}\r\n").as_bytes()).unwrap();
    let mut out = vec![];
    let _ = s.read_to_end(&mut out);
    String::from_utf8_lossy(&out).to_string()
}

fn fake_app(name: &'static str) -> SocketAddr {
    let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = srv.server_addr().to_ip().unwrap();
    std::thread::spawn(move || {
        for rq in srv.incoming_requests() {
            let body = json!({ "app": name, "path": rq.url() }).to_string();
            let _ = rq.respond(tiny_http::Response::from_string(body));
        }
    });
    addr
}

fn link(t: &T, result: &Value, key: &Arc<SignKey>, app: SocketAddr) -> (Arc<Link>, std::path::PathBuf) {
    link_via(t, &format!("http://{}", t.addr), None, result, key, app, HashMap::new())
}

/// The root's link to `url` (`pin`: the trunk's TLS key), its raw forwards `tcp` (name → address).
fn link_via(t: &T, url: &str, pin: Option<String>, result: &Value, key: &Arc<SignKey>, app: SocketAddr, tcp: HashMap<String, String>) -> (Arc<Link>, std::path::PathBuf) {
    let id = result["root_id"].as_str().unwrap();
    let trunk_key = result["trunk"]["trunk_key"].as_str().unwrap();
    let state_path = t.dir.join(format!("{id}-state.json"));
    let url = url.to_string();
    let state = TrunkState::open(Some(state_path.clone()), &url, trunk_key, id);
    let tokens = Arc::new(crate::tokens::TokenStore::open_trunk(state.clone()));
    let dial = Arc::new(crate::ap::DialConfig {
        url: url.clone(),
        pin: String::new(),
        token: String::new(),
        upstream: app.to_string(),
        livekit: None,
        tcp,
        rootlink: None,
        branch: None,
        tokens,
        ice_demux: None,
        trunk_link: None,
    });
    let l = Link::spawn(LinkConfig { url, pin, trunk_key: trunk_key.into(), root_id: id.into(), root_key: key.clone(), state, dial, wg: None, ufrags: Arc::default() })
        .unwrap();
    (l, state_path)
}

fn wait(what: &str, f: impl Fn() -> bool) {
    let t0 = Instant::now();
    while !f() {
        assert!(t0.elapsed() < Duration::from_secs(10), "timed out: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn enroll_approve_poll_link_relay_revoke_through_the_server() {
    let t = trunk();
    let admin = t.token("dev_admin", "admin");
    let stale = t.token("dev_stale", "admin");
    let member = t.token("dev_member", "member");
    // signed in, no root yet: no roots, the API answers
    assert_eq!(t.call("GET", "/t/me/roots", None, Some(&admin), false), (200, json!([])));
    assert_eq!(t.call("GET", "/t/state", None, None, false).1["has_roots"], false);
    assert_eq!(t.call("GET", "/t/me/roots", None, None, false), (401, json!({ "why": "missing", "reauth": "login" })));

    // F3: the installer starts; the desktop card; the approval
    let a = installer();
    let (st, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "alpha-box", true)), None, false);
    assert_eq!(st, 200, "{start}");
    let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
    assert!(start["approve_url"].as_str().unwrap().ends_with(&format!("/auth/root?e={eid}")));
    assert_eq!(start["code"].as_str().unwrap().len(), 6);
    // the same keys again while waiting: 409 (a key enrolled once) — a fresh enrollment replaces it
    let (st, poll) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    assert_eq!((st, poll["status"].as_str()), (200, Some("pending")));
    let (st, _) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": "bfne-wrong" })), None, false);
    assert_eq!(st, 404, "the poll secret is the credential");
    let (st, card) = t.call("GET", &format!("/t/roots/enroll/{eid}"), None, Some(&admin), false);
    assert_eq!((st, card["hostname"].as_str(), card["needs_code"].as_bool()), (200, Some("alpha-box"), Some(false)), "{card}");
    assert_eq!(card["wg_fp"].as_str().unwrap().len(), 14);
    let (st, pending) = t.call("GET", "/t/roots/pending", None, Some(&member), false);
    assert_eq!((st, pending.as_array().map(Vec::len)), (200, Some(1)), "any device sees the cards");
    // what the app's roots sheet reads (branch/lib/pending-joins.ts): the seconds left, and this device's own role
    assert!(pending[0]["expires_in"].as_i64().is_some_and(|s| s > 1700 && s <= super::ENROLL_TTL_MS / 1000), "{pending}");
    assert!(pending[0].get("expires_at").is_none(), "a second clock for the same end: {pending}");
    for (token, role) in [(&admin, "admin"), (&member, "member")] {
        let (st, me) = t.call("GET", "/t/me", None, Some(token), false);
        assert_eq!((st, me["device"]["role"].as_str()), (200, Some(role)), "{me}");
    }
    // who may approve: an admin, freshly stepped up, from the trunk's own pages
    let url = format!("/t/roots/enroll/{eid}/approve");
    assert_eq!(t.call("POST", &url, Some(&json!({})), Some(&admin), false).0, 403, "no Origin");
    assert_eq!(t.call("POST", &url, Some(&json!({})), Some(&member), true).0, 403, "a member");
    let (st, r) = t.call("POST", &url, Some(&json!({})), Some(&stale), true);
    assert_eq!((st, r["step_up"].as_bool()), (403, Some(true)), "not fresh");
    let (st, ok) = t.call("POST", &url, Some(&json!({ "name": "Alpha" })), Some(&admin), true);
    assert_eq!(st, 200, "{ok}");
    let root_a = ok["root_id"].as_str().unwrap().to_string();
    assert!(root_a.starts_with("rt_"));
    assert_eq!(t.call("POST", &url, Some(&json!({})), Some(&admin), true).0, 409, "approved once");
    // the poll hands the result over once (sealed in the DB until then)
    let sealed: Option<Vec<u8>> = t.st.db.with(|c| c.query_row("SELECT result_enc FROM enrollments WHERE id = ?1", [&eid], |r| r.get(0))).unwrap();
    assert!(sealed.as_ref().is_some_and(|b| !String::from_utf8_lossy(b).contains("ygp-")), "kept sealed, never the raw token");
    let (st, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    assert_eq!((st, result["status"].as_str(), result["root_id"].as_str()), (200, Some("approved"), Some(root_a.as_str())), "{result}");
    assert!(result["peer_token"].as_str().unwrap().starts_with("ygp-"));
    assert_eq!(result["trunk"]["trunk_id"].as_str(), Some(t.st.trunk_id.as_str()));
    assert!(proto::verify_directory(&proto::public_from_b64u(result["trunk"]["trunk_key"].as_str().unwrap()).unwrap(), &result["directory"]).is_some());
    let (st, again) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    assert_eq!((st, again["status"].as_str()), (410, Some("delivered")));
    let peer_hash: String = t.st.db.with(|c| c.query_row("SELECT peer_token_hash FROM roots WHERE id = ?1", [&root_a], |r| r.get(0))).unwrap();
    assert_eq!(peer_hash, proto::sha256_hex(result["peer_token"].as_str().unwrap().as_bytes()), "only the hash is kept");
    // the keys are enrolled now: never again
    assert_eq!(t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "alpha-box", true)), None, false).0, 409);

    // the root links with what it got; a device's request reaches its app
    let (la, state_a) = link(&t, &result, &a.root_key, fake_app("alpha"));
    wait("alpha linked", || la.is_up());
    let (st, roots) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
    assert_eq!(st, 200);
    assert_eq!(roots, json!([{ "id": root_a, "name": "alpha", "online": true, "has_app": true, "has_voice": false, "dtls_fp": "sha-256 AB:CD", "door": true }]));
    let (st, hello) = t.call("GET", "/api/hello", None, Some(&admin), false);
    assert_eq!((st, hello["app"].as_str(), hello["path"].as_str()), (200, Some("alpha"), Some("/api/hello")), "{hello}");
    wait("alpha's state file: up, its name", || StateFile::read(&state_a).is_some_and(|s| s.link.state == "up" && s.root.name == "alpha"));

    // F4: headless — the code on the installer's screen, entered on an admin device
    let b = installer();
    let (_, sb) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&b, "beta-headless", false)), None, false);
    let (eb, code) = (sb["id"].as_str().unwrap().to_string(), sb["code"].as_str().unwrap().to_string());
    let wrong = if code == "000000" { "000001" } else { "000000" };
    let (st, miss) = t.call("POST", "/t/roots/enroll/by-code", Some(&json!({ "code": wrong })), Some(&admin), true);
    assert_eq!((st, miss["left"].as_i64()), (404, Some(9)));
    let (st, found) = t.call("POST", "/t/roots/enroll/by-code", Some(&json!({ "code": code })), Some(&admin), true);
    assert_eq!((st, found["id"].as_str()), (200, Some(eb.as_str())));
    // a wrong code on the card counts against the enrollment: 5 kill it
    let burn = installer();
    let (_, sc) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&burn, "gamma", false)), None, false);
    let ec = sc["id"].as_str().unwrap().to_string();
    let code_c = sc["code"].as_str().unwrap().to_string();
    let wrong_c = if code_c == "999999" { "999998" } else { "999999" };
    let url_c = format!("/t/roots/enroll/{ec}/approve");
    for i in 1..=4 {
        let (st, r) = t.call("POST", &url_c, Some(&json!({ "code": wrong_c })), Some(&admin), true);
        assert_eq!(st, 403, "wrong code #{i}: {r}");
    }
    let (st, _) = t.call("POST", &url_c, Some(&json!({ "code": wrong_c })), Some(&admin), true);
    assert_eq!(st, 410, "the 5th wrong code ends the enrollment");
    assert_eq!(t.call("POST", &url_c, Some(&json!({ "code": code_c })), Some(&admin), true).0, 409, "over, even with the right code");
    // the right code approves the headless one
    let (st, okb) = t.call("POST", &format!("/t/roots/enroll/{eb}/approve"), Some(&json!({ "code": code })), Some(&admin), true);
    assert_eq!(st, 200, "{okb}");
    let root_b = okb["root_id"].as_str().unwrap().to_string();
    // 10 wrong per account per hour lock code entry (1 wrong by-code + 5 on gamma so far = 6)
    for _ in 0..3 {
        assert_eq!(t.call("POST", "/t/roots/enroll/by-code", Some(&json!({ "code": wrong })), Some(&admin), true).0, 404);
    }
    let (st, locked) = t.call("POST", "/t/roots/enroll/by-code", Some(&json!({ "code": wrong })), Some(&admin), true);
    assert_eq!(st, 429, "the 10th wrong code this hour locks: {locked}");
    let (st, _) = t.call("POST", "/t/roots/enroll/by-code", Some(&json!({ "code": code })), Some(&admin), true);
    assert_eq!(st, 429, "locked for the hour, even the right code");

    // the door: beta runs no app — it cannot be one; alpha can
    assert_eq!(t.call("PUT", "/t/me/door", Some(&json!({ "root_id": root_b })), Some(&admin), true).0, 400);
    assert_eq!(t.call("PUT", "/t/me/door", Some(&json!({ "root_id": root_a })), Some(&admin), true).0, 200);
    assert_eq!(t.call("PUT", "/t/me/door", Some(&json!({ "root_id": root_a })), Some(&admin), false).0, 403, "a write needs the Origin");
    let (_, list) = t.call("GET", "/t/roots", None, Some(&member), false);
    assert_eq!(list.as_array().map(Vec::len), Some(2));
    // rename (admin), revoke (admin; a member cannot)
    assert_eq!(t.call("PATCH", &format!("/t/roots/{root_a}"), Some(&json!({ "name": "Alpha Main" })), Some(&admin), true).1["name"], "alpha-main");
    assert_eq!(t.call("DELETE", &format!("/t/roots/{root_a}"), None, Some(&member), true).0, 403);
    let t0 = Instant::now();
    assert_eq!(t.call("DELETE", &format!("/t/roots/{root_a}"), None, Some(&admin), true).0, 200);
    wait("alpha revoked", || StateFile::read(&state_a).is_some_and(|s| s.link.state == "revoked") && !la.is_up());
    println!("DELETE /t/roots/:id → the root's link revoked in {} ms", t0.elapsed().as_millis());
    let (_, roots) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
    assert!(roots.as_array().unwrap().iter().all(|r| r["id"] != root_a.as_str()));
    // no door left (beta runs no app, and is offline): the device lands on /offline
    let (st, off) = t.call("GET", "/api/hello", None, Some(&admin), false);
    assert_eq!((st, off["why"].as_str()), (503, Some("offline")), "{off}");
    assert_eq!(t.call("DELETE", &format!("/t/roots/{root_a}"), None, Some(&admin), true).0, 404, "once");
    // the pages: signed in → the card's page and its script (CSP, no inline script); else /login
    let page = raw_get(t.addr, &format!("/auth/root?e={eid}"), Some(&admin));
    assert!(page.starts_with("HTTP/1.1 200") && page.contains("Connect root") && page.contains("/t/roots/ui.js"), "{}", &page[..page.len().min(300)]);
    assert!(page.to_ascii_lowercase().contains("content-security-policy: default-src 'self'"), "the shell CSP");
    assert!(!page.contains("<script>"), "no inline script");
    let anon = raw_get(t.addr, "/add-root", None);
    assert!(anon.starts_with("HTTP/1.1 302") && anon.to_ascii_lowercase().contains("location: /login?next=/add-root"), "{}", &anon[..anon.len().min(300)]);
    let js = raw_get(t.addr, "/t/roots/ui.js", None);
    assert!(js.starts_with("HTTP/1.1 200") && js.contains("/t/roots/enroll/by-code"));
    // the router's question is answered only to ice_owner_from (none configured here)
    assert_eq!(t.call("GET", "/t/ice/owner?u=abcd", None, None, false).0, 403);
    // a v0.9 bridge dialing /t/root
    let (st, _) = t.call("GET", "/t/root", None, None, false);
    assert_eq!(st, 426);
    let _ = std::fs::remove_dir_all(&t.dir);
}

/// A phone's first ICE-TCP packet: an RFC 4571 frame around a STUN Binding request to `receiver`'s ufrag.
fn framed_stun_binding(receiver: &str) -> Vec<u8> {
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

/// 12-03 onboarding break #4, the stand-alone layout (`trunk.sh` without --behind-proxy: the trunk owns :443,
/// no sni-443 router in front). The root's /offer answer names `<trunk host>:443` as the phone's ICE-TCP
/// candidate, so the phone's ICE over TCP arrives on the trunk's TLS port. v1.1.2 handed every connection
/// there to TLS: the framed STUN died in the handshake and the pinned channel never opened. Now the first
/// bytes decide: framed STUN → the root that registered the ufrag; TLS (the root's own link here) as before.
#[test]
fn a_standalone_trunks_tls_port_carries_a_phones_ice_tcp() {
    let dir = tmpdir();
    let (cert, key_pem, pin) = crate::ap::self_signed(&dir.join("tls").to_string_lossy(), vec!["trunk.test".into()]).unwrap();
    let (t, tls) = trunk_with(dir, &format!("listen_tls = \"127.0.0.1:0\"\ncert_path = \"{cert}\"\nkey_path = \"{key_pem}\""));
    let tls = tls.expect("the TLS listener is bound");
    let admin = t.token("dev_admin", "admin");
    // a root enrolls, is approved, and links over the TLS port itself (pinned, as root.sh's bridge does)
    let a = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "ice-box", true)), None, false);
    let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
    assert_eq!(t.call("POST", &format!("/t/roots/enroll/{eid}/approve"), Some(&json!({})), Some(&admin), true).0, 200);
    let (_, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    let root = result["root_id"].as_str().unwrap().to_string();
    // the root's ICE target (its bridge's ICE listener; here an echo that marks what it got)
    let echo = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let echo_addr = echo.local_addr().unwrap();
    std::thread::spawn(move || {
        for s in echo.incoming().flatten() {
            std::thread::spawn(move || {
                let mut s = s;
                let mut buf = [0u8; 4096];
                while let Ok(n) = s.read(&mut buf) {
                    if n == 0 || s.write_all(b"ROOT-ICE:").and_then(|_| s.write_all(&buf[..n])).is_err() {
                        break;
                    }
                }
            });
        }
    });
    let fwd = HashMap::from([("livekit-ice".to_string(), echo_addr.to_string())]);
    let (la, _) = link_via(&t, &format!("https://127.0.0.1:{}", tls.port()), Some(pin), &result, &a.root_key, fake_app("ice"), fwd);
    wait("the root linked over the trunk's TLS port", || la.is_up());
    // the phone's offer made the root register its ufrag (the bridge does this on /offer)
    let uf = "ufragTLS443x".to_string();
    let _ = la.register_wait(std::slice::from_ref(&uf), crate::v1::link::ICE_ACK_WAIT);
    let hub = crate::v1::relay::hub(&t.st).clone();
    wait("the ufrag routed to the root", || hub.ice_owner_now(&uf).as_deref() == Some(root.as_str()));
    // the phone dials <trunk>:443 — the TLS port — and speaks ICE: first 3 bytes alone (a slow sender), then the rest
    for round in 0..3 {
        let mut s = TcpStream::connect(tls).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s.set_nodelay(true).unwrap();
        let pkt = framed_stun_binding(&uf);
        s.write_all(&pkt[..3]).unwrap();
        std::thread::sleep(Duration::from_millis(50));
        s.write_all(&pkt[3..]).unwrap();
        let mut got = vec![0u8; 9 + pkt.len()];
        s.read_exact(&mut got).unwrap_or_else(|e| panic!("round {round}: the trunk's TLS port did not carry the phone's ICE-TCP to the root: {e}"));
        assert_eq!(&got[..9], b"ROOT-ICE:", "round {round}");
        assert_eq!(&got[9..], &pkt[..], "round {round}: the frame reached the root unchanged");
    }
    // an ufrag nobody registered: the connection ends, the TLS port stays fine
    let mut s = TcpStream::connect(tls).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
    s.write_all(&framed_stun_binding("nobodys99")).unwrap();
    let mut b = [0u8; 16];
    assert!(matches!(s.read(&mut b), Ok(0) | Err(_)), "an unknown ufrag is dropped, never answered");
    // and TLS on the same port still works: the root's own link dialed it (pinned TLS) and is still up
    assert!(la.is_up());
    let _ = std::fs::remove_dir_all(&t.dir);
}

/// A raw request through the trunk: the status line, the head (lowercased) and the body.
fn raw_req(addr: SocketAddr, method: &str, path: &str, tok: &str, extra: &str) -> (u16, String, String) {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    s.write_all(format!("{method} {path} HTTP/1.1\r\nHost: trunk.test\r\nCookie: bifrost_device={tok}\r\n{extra}\r\n").as_bytes()).unwrap();
    let mut out = vec![];
    let _ = s.read_to_end(&mut out);
    let text = String::from_utf8_lossy(&out).to_string();
    let st = text.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let (head, body) = text.split_once("\r\n\r\n").map(|(h, b)| (h.to_ascii_lowercase(), b.to_string())).unwrap_or_default();
    (st, head, body)
}

/// D13 (onboarding target rev 5): the 'add your phone' QR shows right after Connect root, so the phone can arrive
/// while the computer's link is up but its app is still starting (root.sh starts both and waits for the app only
/// afterwards). Until fix-trunk-ux the phone then got the root bridge's bare text `502 bifrost: upstream …`, no retry.
/// Now a person's page load gets "your computer is starting…" (503 + Retry-After, the trunk's own frame, a script
/// that asks every second and reloads the same address); a script or API client gets an honest 503 with a JSON
/// reason; a websocket upgrade and any other root answer pass unchanged; once the app answers, the door is the app.
#[test]
fn a_linked_root_whose_app_is_still_starting_shows_a_starting_page_not_a_bare_502() {
    let t = trunk();
    let admin = t.token("dev_admin", "admin");
    let a = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "slow-box", true)), None, false);
    let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
    assert_eq!(t.call("POST", &format!("/t/roots/enroll/{eid}/approve"), Some(&json!({})), Some(&admin), true).0, 200);
    let (_, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    // the app's port, with nothing listening on it yet (the app is "starting")
    let app_addr = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let (la, _) = link(&t, &result, &a.root_key, app_addr);
    wait("the root linked (its app not up)", || la.is_up());

    // a person opens the door (the phone right after the QR): the starting page, never the bridge's text 502
    let html = "Accept: text/html,application/xhtml+xml\r\nSec-Fetch-Dest: document\r\n";
    let (st, head, body) = raw_req(t.addr, "GET", "/", &admin, html);
    assert_eq!(st, 503, "{head}\n{body}");
    assert!(head.contains("content-type: text/html") && head.contains("retry-after: 2"), "{head}");
    assert!(body.contains("your computer is starting") && body.contains("data-page=\"starting\"") && body.contains("/t/s/shell.js"), "{body}");
    assert!(!body.contains("bifrost: upstream"), "the bridge's words never reach a person: {body}");
    assert!(head.contains("content-security-policy: default-src 'self'"), "the trunk's page CSP: {head}");
    let (st, head, body) = raw_req(t.addr, "HEAD", "/", &admin, html);
    assert_eq!((st, body.as_str()), (503, ""), "HEAD: the head only — {head}");

    // a script / API client (the starting page's own poll): an honest 503 with a JSON reason
    let (st, head, body) = raw_req(t.addr, "GET", "/api/build", &admin, "Accept: application/json\r\n");
    assert_eq!(st, 503, "{head}\n{body}");
    assert!(head.contains("content-type: application/json") && head.contains("retry-after: 2"), "{head}");
    let v: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((v["why"].as_str(), v["retry_after"].as_i64()), (Some("starting"), Some(2)), "{v}");

    // what the "computer offline" page asks (`HEAD /`, as a script): not yet, while the app is silent
    let poll = "Accept: application/json\r\n";
    let (st, _, _) = raw_req(t.addr, "HEAD", "/", &admin, poll);
    assert!(st == 502 || st == 503, "{st}");

    // a websocket upgrade is never rewritten: the root's own answer passes
    let (st, _, body) = raw_req(t.addr, "GET", "/somews", &admin, "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n");
    assert_eq!(st, 502, "an upgrade keeps the root's answer: {body}");

    // the app comes up: the very same requests reach it
    let srv = tiny_http::Server::http(app_addr).unwrap();
    std::thread::spawn(move || {
        for rq in srv.incoming_requests() {
            let (code, ct, b) = if rq.url() == "/bad" {
                (502, "text/plain", "the app's own 502".to_string())
            } else if rq.url().starts_with("/api/") {
                (200, "application/json", json!({ "app": "slow", "id": "b1" }).to_string())
            } else {
                (200, "text/html", "<!doctype html><p>the door</p>".to_string())
            };
            let r = tiny_http::Response::from_string(b).with_status_code(code);
            let _ = rq.respond(r.with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], ct.as_bytes()).unwrap()));
        }
    });
    let (st, _, body) = raw_req(t.addr, "GET", "/api/build", &admin, "Accept: application/json\r\n");
    assert_eq!((st, serde_json::from_str::<Value>(&body).unwrap()["app"].as_str()), (200, Some("slow")), "{body}");
    let (st, _, body) = raw_req(t.addr, "GET", "/", &admin, html);
    assert_eq!(st, 200, "{body}");
    assert!(body.contains("the door"), "{body}");
    assert_eq!(raw_req(t.addr, "HEAD", "/", &admin, poll).0, 200, "the offline page's question says: answered");
    // an app's own 502 (its business, not the bridge's) is passed on as it is
    let (st, _, body) = raw_req(t.addr, "GET", "/bad", &admin, html);
    assert_eq!((st, body.as_str()), (502, "the app's own 502"));
    let _ = std::fs::remove_dir_all(&t.dir);
}

/// R1231-49: the link to the computer ends before one byte of the answer. A person's page load used to get a bare
/// "reload in a moment" that stayed on the screen after the computer was back. Now it is a trunk page whose script
/// asks and loads the same address again; a form and a script keep the JSON 502 (nothing is sent twice).
#[test]
fn a_page_lost_with_the_link_is_a_trunk_page_that_comes_back_by_itself() {
    let t = trunk();
    let admin = t.token("dev_admin", "admin");
    let a = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "cut-box", true)), None, false);
    let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
    assert_eq!(t.call("POST", &format!("/t/roots/enroll/{eid}/approve"), Some(&json!({})), Some(&admin), true).0, 200);
    let (_, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    // an app that takes the request and says nothing: the answer is lost with the link
    let app = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let app_addr = app.local_addr().unwrap();
    let asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = asked.clone();
    std::thread::spawn(move || {
        let mut held = vec![];
        for c in app.incoming().flatten() {
            held.push(c);
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
    });
    let (first, _) = link(&t, &result, &a.root_key, app_addr);
    wait("the root linked", || first.is_up());
    // send a request, and once the app holds it, link the same computer again: the old link is replaced
    let lost = |method: &str, extra: &str| {
        let before = asked.load(std::sync::atomic::Ordering::SeqCst);
        let (addr, tok, method, extra) = (t.addr, admin.clone(), method.to_string(), extra.to_string());
        let req = std::thread::spawn(move || raw_req(addr, &method, "/some/page?x=1", &tok, &extra));
        wait("the app holds the request", || asked.load(std::sync::atomic::Ordering::SeqCst) > before);
        let _again = link(&t, &result, &a.root_key, app_addr);
        req.join().unwrap()
    };
    let html = "Accept: text/html,application/xhtml+xml\r\nSec-Fetch-Dest: document\r\n";

    let (st, head, body) = lost("GET", html);
    assert_eq!(st, 502, "{head}\n{body}");
    assert!(head.contains("content-type: text/html") && head.contains("retry-after: 5") && head.contains("cache-control: no-store"), "{head}");
    assert!(head.contains(&format!("content-security-policy: {}", crate::v1::http::CSP_SHELL.to_ascii_lowercase())), "the trunk's page CSP, unchanged: {head}");
    assert!(body.contains("data-page=\"lost\"") && body.contains("/t/s/shell.js") && body.contains("lost its connection"), "{body}");
    assert!(body.contains("(its link was replaced)") && !body.contains("{{"), "the reason is filled in: {body}");
    // it names the computer it waits for, by the id the script finds in the list of computers
    let id = result["root_id"].as_str().unwrap();
    assert!(body.contains(&format!("data-root=\"{id}\"")), "{body}");
    let (st, mine) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
    assert!(st == 200 && mine.as_array().unwrap().iter().any(|r| r["id"] == id && r["online"].is_boolean()), "{mine}");

    // in a frame (an artifact) it is the same answer, and the browser refuses to draw it (frame-ancestors 'none')
    let (st, head, _) = lost("GET", "Accept: text/html\r\nSec-Fetch-Dest: iframe\r\n");
    assert!(st == 502 && head.contains("frame-ancestors 'none'"), "{head}");

    // a form that was sent, and a script's call: the JSON 502, never a page that would load anything again
    for (method, extra) in [("POST", "Accept: text/html\r\nSec-Fetch-Dest: document\r\nContent-Length: 0\r\n"), ("GET", "Accept: application/json\r\n")] {
        let (st, head, body) = lost(method, extra);
        assert_eq!(st, 502, "{method}: {head}\n{body}");
        assert!(head.contains("content-type: application/json") && head.contains("retry-after: 5"), "{method}: {head}");
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["why"], "root-link-down", "{method}: {body}");
    }
    let _ = std::fs::remove_dir_all(&t.dir);
}

#[test]
fn enroll_limits_and_input_cleaning() {
    let t = trunk();
    let bad = installer();
    let mut body = enroll_body(&bad, "x y", false);
    assert_eq!(t.call("POST", "/t/roots/enroll", Some(&body), None, false).0, 400, "hostname cleaned");
    body["hostname"] = json!("ok-host");
    body["wg_pub"] = json!("not-a-key");
    assert_eq!(t.call("POST", "/t/roots/enroll", Some(&body), None, false).0, 400, "wg_pub checked");
    body["wg_pub"] = json!(bad.wg_pub);
    body["root_pub"] = json!("short");
    assert_eq!(t.call("POST", "/t/roots/enroll", Some(&body), None, false).0, 400, "root_pub checked");
    // 5 per 10 minutes per address: the window counts every attempt, refused ones too (roots.ts
    // takes it first as well) — 3 above, 2 more pass, then 429
    let mut codes = vec![];
    for i in 0..3 {
        let n = installer();
        codes.push(t.call("POST", "/t/roots/enroll", Some(&enroll_body(&n, &format!("h{i}"), false)), None, false).0);
    }
    assert_eq!(codes, vec![200, 200, 429], "5 per 10 minutes per address");
    let _ = std::fs::remove_dir_all(&t.dir);
}

#[test]
fn unclaim_cuts_a_live_root_for_good_and_its_keys_stay_refused() {
    // v1.1 U1.3: a root that is online when the trunk is unclaimed gets `root.revoked`, its link stays
    // down, and its old keys are refused at enrol (409)
    let t = trunk();
    let admin = t.token("dev_admin", "admin");
    let member = t.token("dev_member", "member");
    let a = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "alpha-box", true)), None, false);
    let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
    let (st, ok) = t.call("POST", &format!("/t/roots/enroll/{eid}/approve"), Some(&json!({ "name": "Alpha" })), Some(&admin), true);
    assert_eq!(st, 200, "{ok}");
    let (_, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
    let (la, state_a) = link(&t, &result, &a.root_key, fake_app("alpha"));
    wait("alpha linked", || la.is_up());
    // v1.1 R1.6: each row of GET /t/roots carries wg_fp, the approve card's "tunnel key"
    let card_fp = start["wg_fp"].as_str().map(str::to_string).unwrap_or_default();
    let (_, rows) = t.call("GET", "/t/roots", None, Some(&member), false);
    let fp = rows[0]["wg_fp"].as_str().unwrap_or_default().to_string();
    assert!(fp.len() == 14, "{rows}");
    let wg_raw: [u8; 32] = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &a.wg_pub).unwrap().try_into().unwrap();
    assert_eq!(fp, crate::wg::fingerprint(&wg_raw));
    assert_eq!(card_fp, fp, "the same value the enrollment (and its approve card) shows");
    // the gates first: a member, a wrong name — nothing changes
    assert_eq!(t.call("POST", "/t/unclaim", Some(&json!({ "confirm": "trunk.test" })), Some(&member), true).0, 403);
    assert_eq!(t.call("POST", "/t/unclaim", Some(&json!({ "confirm": "trunk" })), Some(&admin), true).0, 400);
    assert_eq!(t.call("POST", "/t/unclaim", Some(&json!({ "confirm": "trunk.test" })), Some(&admin), false).0, 403, "a write needs the Origin");
    assert!(la.is_up());
    let t0 = Instant::now();
    let (st, r) = t.call("POST", "/t/unclaim", Some(&json!({ "confirm": "Trunk.Test" })), Some(&admin), true);
    assert_eq!((st, r["roots_revoked"].as_i64(), r["next"].as_str()), (200, Some(1), Some("/claim")), "{r}");
    wait("alpha revoked", || StateFile::read(&state_a).is_some_and(|s| s.link.state == "revoked") && !la.is_up());
    println!("POST /t/unclaim → the root's link revoked in {} ms", t0.elapsed().as_millis());
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!la.is_up(), "the link stays down");
    assert_eq!(StateFile::read(&state_a).map(|s| s.link.state), Some("revoked".to_string()));
    assert_eq!(t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "alpha-box", true)), None, false).0, 409, "its old keys are refused");
    let (_, s) = t.call("GET", "/t/state", None, None, false);
    assert_eq!((s["claimed"].as_bool(), s["has_roots"].as_bool()), (Some(false), Some(false)), "{s}");
    assert_eq!(t.call("GET", "/t/me/roots", None, Some(&admin), false).0, 401, "the old token is dead");
    let why: String = t.st.db.with(|c| c.query_row("SELECT revoked_why FROM roots", [], |r| r.get(0))).unwrap();
    assert_eq!(why, "trunk unclaimed");
    let _ = std::fs::remove_dir_all(&t.dir);
}

#[test]
fn link_syncs_has_voice_when_root_enables_or_disables_voice_after_enroll() {
    // A root that enrolled with has_voice=false and later runs `root.sh --voice` (JOINED=1)
    // updates the trunk's roots.has_voice and directory as soon as its bridge connects with livekit.
    let t = trunk();
    let admin = t.token("dev_admin", "admin");
    let a = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&a, "voice-box", true)), None, false);
    let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
    assert_eq!(t.call("POST", &format!("/t/roots/enroll/{eid}/approve"), Some(&json!({ "name": "VoiceBox" })), Some(&admin), true).0, 200);
    let (_, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);

    // Enrolled with has_voice: false
    let (_, rows) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
    assert_eq!(rows[0]["has_voice"], json!(false), "{rows}");

    // Link WITH livekit configured → trunk updates has_voice to true
    let id = result["root_id"].as_str().unwrap();
    let trunk_key = result["trunk"]["trunk_key"].as_str().unwrap();
    let url = format!("http://{}", t.addr);
    let app = fake_app("voice");
    let spawn_with = |lk: Option<String>| {
        let state = TrunkState::open(Some(t.dir.join(format!("{id}-{}.json", lk.is_some()))), &url, trunk_key, id);
        let tokens = Arc::new(crate::tokens::TokenStore::open_trunk(state.clone()));
        let dial = Arc::new(crate::ap::DialConfig {
            url: url.clone(), pin: String::new(), token: String::new(), upstream: app.to_string(),
            livekit: lk, tcp: HashMap::new(), rootlink: None, branch: None, tokens, ice_demux: None, trunk_link: None,
        });
        Link::spawn(LinkConfig { url: url.clone(), pin: None, trunk_key: trunk_key.into(), root_id: id.into(), root_key: a.root_key.clone(), state, dial, wg: None, ufrags: Arc::default() }).unwrap()
    };

    let l1 = spawn_with(Some("127.0.0.1:7880".into()));
    wait("linked with livekit", || l1.is_up());
    let (_, me1) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
    let (_, all1) = t.call("GET", "/t/roots", None, Some(&admin), false);
    assert_eq!((me1[0]["has_voice"].clone(), all1[0]["has_voice"].clone()), (json!(true), json!(true)), "me={me1} all={all1}");

    // Re-link WITHOUT livekit (`root.sh --no-voice`) → trunk updates has_voice back to false
    let l2 = spawn_with(None);
    wait("re-linked without livekit", || l2.is_up());
    let (_, me2) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
    let (_, all2) = t.call("GET", "/t/roots", None, Some(&admin), false);
    assert_eq!((me2[0]["has_voice"].clone(), all2[0]["has_voice"].clone()), (json!(false), json!(false)), "me={me2} all={all2}");

    let _ = std::fs::remove_dir_all(&t.dir);
}

/// A root from before the `has_voice` field (every root older than 0d042e4b): the trunk's own
/// handshake, the auth exactly as `proto::auth` builds it — no `has_voice` — and the welcome back.
fn old_root_handshake(addr: SocketAddr, trunk_key: &str, root_id: &str, key: &SignKey) -> Value {
    old_root(addr, trunk_key, root_id, key, |welcome| welcome)
}

/// The same root, linked until the returned end is dropped.
fn old_root_link(addr: SocketAddr, trunk_key: &str, root_id: &str, key: &Arc<SignKey>) -> std::sync::mpsc::Sender<()> {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let (trunk_key, root_id, key) = (trunk_key.to_string(), root_id.to_string(), key.clone());
    std::thread::spawn(move || old_root(addr, &trunk_key, &root_id, &key, |_| drop(rx.recv())));
    tx
}

fn old_root<X>(addr: SocketAddr, trunk_key: &str, root_id: &str, key: &SignKey, linked: impl FnOnce(Value) -> X) -> X {
    use crate::v1::wsio::{self, OP_BIN};
    use tokio::io::AsyncWriteExt;
    async fn recv<R: tokio::io::AsyncRead + Unpin>(rd: &mut R) -> Value {
        loop {
            let (op, p) = tokio::time::timeout(Duration::from_secs(10), wsio::ws_recv(rd, Some(false))).await.expect("trunk answers").expect("a frame");
            if op == OP_BIN {
                let (kind, _, body) = proto::unmux(&p).expect("mux frame");
                assert_eq!(kind, proto::CTRL);
                return proto::parse_ctrl(body).expect("ctrl json");
            }
        }
    }
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let mut io = tokio::net::TcpStream::connect(addr).await.unwrap();
        let req = format!(
            "GET /t/root HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nX-Ygg-Proto: {}\r\n\r\n",
            proto::PROTO
        );
        io.write_all(req.as_bytes()).await.unwrap();
        let (head, rest) = wsio::read_head(&mut io).await.unwrap().expect("upgrade answer");
        assert!(String::from_utf8_lossy(&head).starts_with("HTTP/1.1 101"), "{}", String::from_utf8_lossy(&head));
        let (mut rd, mut wr) = tokio::io::split(wsio::Prefixed::new(rest, io));
        let hello = recv(&mut rd).await;
        let (trunk_id, trunk_nonce) = proto::check_hello(&hello, trunk_key).unwrap();
        let auth = proto::auth(key, root_id, &trunk_id, &trunk_nonce, &proto::nonce());
        assert!(auth.get("has_voice").is_none(), "an old root's auth: {auth}");
        wsio::ws_send(&mut wr, OP_BIN, &proto::ctrl(&auth), true).await.unwrap();
        linked(recv(&mut rd).await)
    })
}

#[test]
fn a_root_that_does_not_report_has_voice_keeps_what_it_enrolled_with() {
    // Roots older than the `has_voice` auth field never send it: the trunk keeps what the enrollment said
    // (true stays true, false stays false) — an absent field is not "no voice".
    let t = trunk();
    let admin = t.token("dev_admin", "admin");
    for (host, enrolled) in [("old-voice-box", true), ("old-text-box", false)] {
        let a = installer();
        let mut body = enroll_body(&a, host, true);
        body["has_voice"] = json!(enrolled);
        let (_, start) = t.call("POST", "/t/roots/enroll", Some(&body), None, false);
        let (eid, secret) = (start["id"].as_str().unwrap().to_string(), start["poll_secret"].as_str().unwrap().to_string());
        assert_eq!(t.call("POST", &format!("/t/roots/enroll/{eid}/approve"), Some(&json!({ "name": host })), Some(&admin), true).0, 200);
        let (_, result) = t.call("POST", &format!("/t/roots/enroll/{eid}/poll"), Some(&json!({ "secret": secret })), None, false);
        let id = result["root_id"].as_str().unwrap();
        let has_voice = || {
            let (_, all) = t.call("GET", "/t/roots", None, Some(&admin), false);
            let (_, me) = t.call("GET", "/t/me/roots", None, Some(&admin), false);
            let pick = |v: &Value| v.as_array().unwrap().iter().find(|r| r["id"] == id).map(|r| r["has_voice"].clone());
            (pick(&all), pick(&me))
        };
        assert_eq!(has_voice(), (Some(json!(enrolled)), Some(json!(enrolled))), "{host} as enrolled");
        let welcome = old_root_handshake(t.addr, result["trunk"]["trunk_key"].as_str().unwrap(), id, &a.root_key);
        assert_eq!(welcome["t"], "welcome", "{welcome}");
        assert_eq!(welcome["root"]["has_voice"], json!(enrolled), "{host}: the welcome's own copy");
        assert_eq!(has_voice(), (Some(json!(enrolled)), Some(json!(enrolled))), "{host}: an old root's link leaves has_voice as enrolled");
    }
    let _ = std::fs::remove_dir_all(&t.dir);
}

/* ------------------------------------------------------------------ roles.rs, through the server */

const SEED: [u8; 20] = [7; 20];

impl T {
    /// The account's authenticator, and a code it accepts now (each code works once: forget the last one).
    fn code(&self) -> String {
        let blob = self.st.kek.seal("totp:acc_1", &SEED);
        self.st
            .db
            .with(|c| {
                c.execute(
                    "INSERT INTO totp (account_id, secret_enc, enrolled_at, last_step) VALUES ('acc_1', ?1, 1, 0)
                     ON CONFLICT(account_id) DO UPDATE SET last_step = 0",
                    params![blob],
                )
            })
            .unwrap();
        crate::v1::idp::totp::code_at(&SEED, now_ms() / 1000)
    }

    /// Enroll and approve a root, link it. → (its id, the live link, its state file)
    fn join(&self, host: &'static str, has_app: bool) -> (String, Arc<Link>, std::path::PathBuf) {
        let admin = self.token("dev_admin", "admin");
        let i = installer();
        let (_, start) = self.call("POST", "/t/roots/enroll", Some(&enroll_body(&i, host, has_app)), None, false);
        let id = start["id"].as_str().unwrap().to_string();
        let (st, ok) = self.call("POST", &format!("/t/roots/enroll/{id}/approve"), Some(&json!({})), Some(&admin), true);
        assert_eq!(st, 200, "{ok}");
        let (_, result) = self.call("POST", &format!("/t/roots/enroll/{id}/poll"), Some(&json!({ "secret": start["poll_secret"] })), None, false);
        let (l, state) = link(self, &result, &i.root_key, fake_app(host));
        wait("linked", || l.is_up());
        (result["root_id"].as_str().unwrap().to_string(), l, state)
    }

    fn save(&self, user: Value) -> (u16, Value) {
        self.call("PUT", "/t/roles", Some(&json!({ "totp": self.code(), "user": user })), Some(&self.token("dev_admin", "admin")), true)
    }
}

fn user_rule(get: bool, join: bool, roots: Value) -> Value {
    json!({ "every": { "get": get, "post": get, "patch": false, "delete": false }, "roots": roots, "join": join, "branches": false })
}

fn names(v: &Value) -> Vec<&str> {
    v.as_array().unwrap().iter().filter_map(|r| r["name"].as_str()).collect()
}

/// Until an admin saves the page, a user branch does exactly what it did; then the rules hold on the trunk
/// and reach every root.
#[test]
fn a_saved_rule_holds_on_the_trunk_and_reaches_the_roots() {
    let t = trunk();
    let (admin, user) = (t.token("dev_admin", "admin"), t.token("dev_member", "member"));
    let (a, la, state_a) = t.join("alpha", true);
    let (b, _lb, state_b) = t.join("beta", true);
    let roles = |p: &std::path::Path| StateFile::read(p).map(|s| s.roles).unwrap_or_default();

    // nothing saved: the page shows the suggestion, nothing is in force, nothing was sent
    let (st, page) = t.call("GET", "/t/roles", None, Some(&admin), false);
    assert_eq!((st, page["state"].as_str(), page["user"]["join"].as_bool()), (200, Some("never"), Some(true)), "{page}");
    assert_eq!(names(&t.call("GET", "/t/me/roots", None, Some(&user), false).1), ["alpha", "beta"]);
    assert_eq!(t.call("GET", "/api/x", None, Some(&user), false).0, 200);
    let g = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&g, "gamma", false)), None, false);
    let eid = start["id"].as_str().unwrap().to_string();
    assert_eq!(t.call("GET", &format!("/t/roots/enroll/{eid}"), None, Some(&user), false).0, 403, "an update alone gives no right to join");
    assert!(roles(&state_a).is_null());

    // who may save: an admin, from the trunk's own page, with a code in the same call
    let rule = user_rule(true, true, json!({ &a: { "get": false } }));
    let put = |body: Value, tok: &str, origin: bool| t.call("PUT", "/t/roles", Some(&body), Some(tok), origin);
    assert_eq!(put(json!({ "totp": t.code(), "user": rule }), &user, true).0, 403, "a user");
    assert_eq!(put(json!({ "totp": t.code(), "user": rule }), &admin, false).0, 403, "another site");
    let (st, r) = put(json!({ "user": rule }), &admin, true);
    assert_eq!((st, r["step_up"].as_bool()), (403, Some(true)), "a 2FA of a minute ago is not enough");
    assert_eq!(put(json!({ "totp": "000000", "user": rule }), &admin, true).0, 401);
    assert_eq!(put(json!({ "totp": t.code(), "user": user_rule(true, true, json!({ "rt_none": { "get": false } })) }), &admin, true).0, 400, "no such root");
    assert_eq!(t.call("GET", "/t/roles", None, Some(&admin), false).1["state"], "never", "none of these saved anything");

    // saved: alpha is hidden from the user, for the admin nothing changed
    let (st, page) = t.save(rule.clone());
    assert_eq!((st, page["state"].as_str()), (200, Some("saved")), "{page}");
    assert_eq!(names(&t.call("GET", "/t/me/roots", None, Some(&user), false).1), ["beta"]);
    assert_eq!(names(&t.call("GET", "/t/roots", None, Some(&user), false).1), ["beta"]);
    assert_eq!(names(&t.call("GET", "/t/roots", None, Some(&admin), false).1), ["alpha", "beta"]);
    let (_, own) = t.call("GET", "/t/roles", None, Some(&user), false);
    assert_eq!((own["role"].as_str(), names(&own["roots"]), own["user"]["roots"].clone()), (Some("user"), vec!["beta"], json!({})), "a hidden root is not even named");
    // its door: alpha was the first, now beta; it cannot choose alpha
    assert_eq!(t.call("GET", "/api/x", None, Some(&admin), false).1["app"], "alpha");
    assert_eq!(t.call("GET", "/api/x", None, Some(&user), false).1["app"], "beta");
    assert_eq!(t.call("PUT", "/t/me/door", Some(&json!({ "root_id": a })), Some(&user), true).0, 403);
    assert_eq!(t.call("PUT", "/t/me/door", Some(&json!({ "root_id": b })), Some(&user), true).0, 200);
    // both roots hold it, with the id of the user branch
    for p in [&state_a, &state_b] {
        wait("the rules in the state file", || roles(p)["user"]["every"]["get"] == true);
        let r = roles(p);
        assert_eq!((r["user"]["roots"][&a]["post"].as_bool(), r["users"].clone()), (Some(false), json!(["dev_member"])), "{r}");
    }

    // the user joins a root now, with a code of its own
    assert_eq!(t.call("GET", &format!("/t/roots/enroll/{eid}"), None, Some(&user), false).0, 200);
    let approve = format!("/t/roots/enroll/{eid}/approve");
    let (st, r) = t.call("POST", &approve, Some(&json!({})), Some(&user), true);
    assert_eq!((st, r["step_up"].as_bool()), (403, Some(true)), "no code yet");
    assert_eq!(t.call("POST", "/t/auth/step-up", Some(&json!({ "totp": t.code() })), Some(&user), true).0, 200);
    // that code opens nothing else: the sign-in, other branches, roots, the rules stay an admin's
    for (m, p) in [("POST", "/t/account/totp/reset"), ("POST", "/t/account/recovery/regenerate"), ("POST", "/t/pair/qr"), ("POST", "/t/kill"), ("DELETE", "/t/devices/dev_stale")] {
        assert_eq!(t.call(m, p, Some(&json!({})), Some(&user), true).0, 403, "{m} {p}");
    }
    assert_eq!(t.call("DELETE", &format!("/t/roots/{b}"), None, Some(&user), true).0, 403);
    assert_eq!(t.call("PATCH", "/t/devices/dev_member", Some(&json!({ "role": "admin" })), Some(&user), true).0, 403, "nobody raises itself");
    assert_eq!(t.call("POST", &approve, Some(&json!({})), Some(&user), true).0, 200);

    // join off: the waiting cards are not shown either
    let d = installer();
    t.call("POST", "/t/roots/enroll", Some(&enroll_body(&d, "delta", false)), None, false);
    assert_eq!(t.call("GET", "/t/roots/pending", None, Some(&user), false).1.as_array().map(Vec::len), Some(1));
    assert_eq!(t.save(user_rule(true, false, json!({}))).0, 200);
    assert_eq!(t.call("GET", "/t/roots/pending", None, Some(&user), false).1, json!([]));
    assert_eq!(t.call("GET", "/t/roots/pending", None, Some(&admin), false).1.as_array().map(Vec::len), Some(1));

    // a row that cannot be read shuts a user out, never an admin
    t.st.db.meta_set("roles", "{").unwrap();
    assert_eq!(t.call("GET", "/t/me/roots", None, Some(&user), false).1, json!([]));
    assert_eq!(t.call("GET", "/api/x", None, Some(&user), false).0, 503);
    assert_eq!(t.call("GET", "/api/x", None, Some(&admin), false).0, 200);
    assert_eq!(t.call("GET", "/t/roles", None, Some(&admin), false).1["state"], "unreadable");
    drop(la);
}

/// Roles, one by one: a branch that came by QR becomes admin with a code in the same call, one admin stays, a branch that stops being one is a
/// user at once (its 15-minute token still says admin), and a removal asks a code.
#[test]
fn roles_move_at_once_and_one_admin_stays() {
    let t = trunk();
    let (admin, user) = (t.token("dev_admin", "admin"), t.token("dev_member", "member"));
    let (a, _la, state) = t.join("alpha", true);
    assert_eq!(t.save(user_rule(true, true, json!({ &a: { "get": false } }))).0, 200);
    let put = |b: Value| t.call("PUT", "/t/roles", Some(&json!({ "totp": t.code(), "branches": b })), Some(&admin), true);
    let role = |did: &str| t.st.db.with(|c| c.query_row("SELECT role FROM devices WHERE id = ?1", [did], |r| r.get::<_, String>(0))).unwrap();

    // a branch that came by QR: an admin makes it admin with a code in that very call, and only so
    let q = |v: &str, at: Option<i64>| t.st.db.with(|c| c.execute("UPDATE devices SET created_via = ?1, last_2fa_at = ?2 WHERE id = 'dev_member'", params![v, at])).unwrap();
    for at in [None, Some(now_ms())] {
        q("qr", at);
        let raise = json!({ "branches": { "dev_member": "admin" } });
        assert_eq!(t.call("PATCH", "/t/devices/dev_member", Some(&json!({ "role": "admin" })), Some(&admin), true).0, 403, "a code of a minute ago");
        let (st, r) = t.call("PUT", "/t/roles", Some(&raise), Some(&admin), true);
        assert_eq!((st, r["step_up"].as_bool()), (403, Some(true)), "no code");
        let with = |code: &str| json!({ "totp": code, "branches": { "dev_member": "admin" } });
        assert_eq!(t.call("PUT", "/t/roles", Some(&with("000000")), Some(&admin), true).0, 401, "a wrong code");
        assert_eq!(t.call("PUT", "/t/roles", Some(&with(&t.code())), Some(&user), true).0, 403, "it cannot raise itself");
        assert_eq!(role("dev_member"), "member");
        assert_eq!(put(json!({ "dev_member": "admin" })).0, 200);
        assert_eq!(role("dev_member"), "admin");
        // an admin at once, on the token it had as a user; what needs a code still does
        t.st.db.with(|c| c.execute("UPDATE devices SET last_2fa_at = NULL WHERE id = 'dev_member'", [])).unwrap();
        assert_eq!(names(&t.call("GET", "/t/me/roots", None, Some(&user), false).1), ["alpha"], "the root hidden from users");
        for (m, p) in [("POST", "/t/pair/qr"), ("DELETE", "/t/devices/dev_stale")] {
            let (st, r) = t.call(m, p, Some(&json!({})), Some(&user), true);
            assert_eq!((st, r["step_up"].as_bool()), (403, Some(true)), "{m} {p}");
        }
        assert_eq!(put(json!({ "dev_member": "user" })).0, 200);
    }
    q("login", Some(now_ms()));
    let (st, page) = put(json!({ "dev_member": "admin", "dev_stale": "user" }));
    assert_eq!(st, 200, "{page}");
    assert_eq!((role("dev_member"), role("dev_stale")), ("admin".into(), "member".into()));
    // dev_stale's token still says admin: the trunk and the root both know better
    let was = t.token("dev_stale", "admin");
    assert_eq!(t.call("GET", "/t/me/roots", None, Some(&was), false).1, json!([]));
    wait("the root knows who is a user", || StateFile::read(&state).is_some_and(|s| s.roles["users"] == json!(["dev_stale"])));

    // the last admin stays, whichever way it is asked
    assert_eq!(put(json!({ "dev_member": "user" })).0, 200);
    let (st, r) = put(json!({ "dev_admin": "user" }));
    assert_eq!((st, r["why"].as_str()), (409, Some("last-admin")), "{r}");
    assert_eq!(t.call("PATCH", "/t/devices/dev_admin", Some(&json!({ "role": "member" })), Some(&admin), true).0, 409);
    assert_eq!(role("dev_admin"), "admin");

    // removing asks a code; signing oneself out does not
    t.st.db.with(|c| c.execute("UPDATE devices SET last_2fa_at = NULL WHERE id = 'dev_admin'", [])).unwrap();
    for p in ["/t/devices/dev_stale".to_string(), format!("/t/roots/{a}")] {
        let (st, r) = t.call("DELETE", &p, None, Some(&admin), true);
        assert_eq!((st, r["step_up"].as_bool()), (403, Some(true)), "{p}");
    }
    assert_eq!(t.call("DELETE", "/t/devices/dev_member", None, Some(&user), true).0, 200);
}

/// A root whose bridge does not know the roles would let a user do everything there: it is no door for one.
#[test]
fn a_root_from_before_the_roles_is_no_door_for_a_limited_branch() {
    let t = trunk();
    let (admin, user) = (t.token("dev_admin", "admin"), t.token("dev_member", "member"));
    let i = installer();
    let (_, start) = t.call("POST", "/t/roots/enroll", Some(&enroll_body(&i, "old", true)), None, false);
    let id = start["id"].as_str().unwrap();
    assert_eq!(t.call("POST", &format!("/t/roots/enroll/{id}/approve"), Some(&json!({})), Some(&admin), true).0, 200);
    let (_, res) = t.call("POST", &format!("/t/roots/enroll/{id}/poll"), Some(&json!({ "secret": start["poll_secret"] })), None, false);
    let root = res["root_id"].as_str().unwrap().to_string();
    let sock = old_root_link(t.addr, res["trunk"]["trunk_key"].as_str().unwrap(), &root, &i.root_key);
    let hub = crate::v1::relay::hub(&t.st).clone();
    wait("the old root is linked", || hub.holds_roles(&root) == Some(false));
    let door = |did: &str| super::door_for(&t.st, did);
    assert_eq!(door("dev_member").as_deref(), Some(root.as_str()), "nothing saved: as before");
    assert_eq!(t.save(user_rule(true, true, json!({}))).0, 200);
    assert_eq!((door("dev_member"), door("dev_admin").as_deref()), (None, Some(root.as_str())));
    let (_, page) = t.call("GET", "/t/roles", None, Some(&admin), false);
    assert_eq!(page["roots"][0]["holds"], false, "the page can say which root needs an update: {page}");
    // everything on for a user: there is nothing to keep, the old root is a door again
    let all = json!({ "get": true, "post": true, "patch": true, "delete": true });
    assert_eq!(t.save(json!({ "every": all, "roots": {}, "join": true, "branches": true })).0, 200);
    assert_eq!(door("dev_member").as_deref(), Some(root.as_str()));
    let (_, list) = t.call("GET", "/t/devices", None, Some(&user), false);
    assert_eq!(list["devices"].as_array().map(Vec::len), Some(3), "branches on: it sees them all");
    drop(sock);
}
