//! Access point — the public edge the phone dials (no tailscale, no port).
//!
//! `bifrost-net ap -c ap.toml` terminates TLS on 443 (rustls, TLS1.2+, HSTS
//! stamped on every response) and serves NOTHING itself: every browser
//! connection becomes one stream over the bridge's registered channel.
//!
//! The bridge (the box at home) dials OUT — the box never accepts inbound
//! internet. It opens `wss://<ap>/ap`, pins the ap's TLS public key (SPKI
//! sha-256, so a certbot renewal with --reuse-key keeps the pin), presents a
//! pairing-scoped Bearer the ap only knows by its sha-256, and is then the
//! ap's one upstream. Channel = RFC 6455 binary frames, each one mux message:
//!   [kind u8][stream id u32 BE][payload]   OPEN = "ip\n" + request head,
//!   DATA = raw bytes either way, CLOSE = the stream is over.
//!
//! Policy lives on the bridge, never the ap: the S1 gate (a live, unexpired,
//! region-bound device token on /api/* — /api/pair mints them) is checked
//! against the bridge's device registry, with the region of the REAL client
//! address the ap saw on its socket. The bridge then stamps X-Forwarded-For
//! (client-sent copies deleted — server.mjs BIFROST_TRUST_PROXY=1 reads it),
//! forces one request per connection (Connection: close; no pipelined
//! smuggling past the gate: only the declared body is forwarded) and passes
//! websocket upgrades through once the upstream answered 101.

use std::collections::{HashMap, HashSet};
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use rand_core::{OsRng, RngCore};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, SignatureScheme};
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio::time::timeout;
use tokio_rustls::{TlsAcceptor, TlsConnector};

use crate::meter::{self, C as MC, H as MH, L as ML, P as MP};
use crate::region::region_of;
use crate::tokens::{bearer, hash_token, Deny, TokenStore};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_HEAD: usize = 32 * 1024;
const MAX_FRAME: u64 = 1 << 20;
const OP_BIN: u8 = 0x2;
const OP_CLOSE: u8 = 0x8;
const OP_PING: u8 = 0x9;
const OP_PONG: u8 = 0xA;
pub(crate) const OPEN: u8 = 1;
pub(crate) const DATA: u8 = 2;
pub(crate) const CLOSE: u8 = 3;
const OPEN_RAW: u8 = 4;
/// the ap's minute lines, home over the channel (meter.rs): {"proc":"ap","lines":[…]}
pub(crate) const STATS: u8 = 16;
/// the 5-minute test request: the ap asks, the bridge answers itself (same id, same payload)
pub(crate) const PROBE: u8 = 17;
/// how often the test request goes (± PROBE_JITTER), and how long it may take
const PROBE_EVERY_DEFAULT: u64 = 300;
const PROBE_JITTER: u64 = 30;
pub(crate) const PROBE_WAIT: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(15);
const SILENT: Duration = Duration::from_secs(45);

// ---- config ------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApConfig {
    /// public TLS listen, e.g. "0.0.0.0:443" (or "127.0.0.1:8443" behind nginx SNI passthrough)
    pub listen: String,
    /// PEM chain + key — the site's certbot maintains them
    pub cert_path: String,
    pub key_path: String,
    /// sha-256 hex of the pairing token the bridge presents (`bifrost-net ap-token`)
    pub bridge_token_sha256: String,
    /// the bridge's channel path
    #[serde(default = "default_channel")]
    pub channel_path: String,
    #[serde(default = "default_hsts")]
    pub hsts: String,
    /// nginx `stream { proxy_protocol on; }` in front (SNI passthrough): read the
    /// real client address from the PROXY v1 line. Listen on loopback ONLY then.
    #[serde(default)]
    pub proxy_protocol: bool,
    /// raw TCP forwards (no TLS, no HTTP — e.g. LiveKit ICE-TCP :7881): the ap
    /// only NAMES the stream; the bridge maps names to targets in its own config
    #[serde(default)]
    pub tcp: Vec<TcpForward>,
    /// ICE over TCP on THIS listener (the ap owns :443 itself): a connection
    /// whose first bytes are an RFC 4571 frame holding a STUN message is not
    /// TLS — it becomes a raw stream with this name (the bridge maps it, e.g.
    /// `livekit-ice`). Behind sni-443.py its `ice` route does this instead.
    #[serde(default)]
    pub ice: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TcpForward {
    pub name: String,
    pub listen: String,
}

fn default_channel() -> String { "/ap".into() }
fn default_hsts() -> String { "max-age=31536000".into() }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApFile {
    ap: ApConfig,
}

pub fn load(path: &str) -> Result<ApConfig, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("cannot read config {path}: {e}"))?;
    let f: ApFile = toml::from_str(&raw).map_err(|e| format!("config {path} invalid: {e}"))?;
    let h = f.ap.bridge_token_sha256.trim().to_ascii_lowercase();
    if h.len() != 64 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("ap.bridge_token_sha256 must be 64 hex chars (bifrost-net ap-token)".into());
    }
    if f.ap.proxy_protocol && !f.ap.listen.starts_with("127.") && !f.ap.listen.starts_with("[::1]") {
        return Err("ap.proxy_protocol trusts the PROXY line: listen on loopback (behind nginx) only".into());
    }
    Ok(ApConfig { bridge_token_sha256: h, ..f.ap })
}

/// Bridge side of the channel (bridge.toml `[ap]` + the bridge's registry).
pub struct DialConfig {
    pub url: String,
    pub pin: String,
    pub token: String,
    pub upstream: String,
    pub livekit: Option<String>,
    /// raw forward name → local target (anything else the ap names is refused)
    pub tcp: HashMap<String, String>,
    /// `/rootlink` streams (a remote root dialing in through the edge) go
    /// here — the root-link listener; None = not routed
    pub rootlink: Option<String>,
    /// `/branch` streams (a paired phone naming a root — POST /branch, the
    /// data channel's dispatch law over HTTPS) go here — the bridge's own
    /// http listener; None = not routed. The client's real address rides
    /// X-Forwarded-For next to [`edge_key`], so `/branch` checks the device
    /// token against the region the ap saw, never the loopback hop.
    pub branch: Option<String>,
    pub tokens: Arc<TokenStore>,
    /// ICE-TCP streams of the raw forward `name` belong either to this
    /// bridge's own WebRTC peers (the pinned channel) or to LiveKit: the
    /// first STUN binding request's USERNAME names the receiver's ufrag, and
    /// the bridge's peers register theirs at /offer
    pub ice_demux: Option<IceDemux>,
    /// trunk v1 (spec §5.7): when set, `/rtc` LiveKit signaling frames are scanned for
    /// `a=ice-ufrag:` and registered with the trunk (ack ≤ 500 ms before forwarding the SDP),
    /// both on the plain trunk path and over the pinned channel's `tun` mux.
    pub trunk_link: Option<Arc<std::sync::OnceLock<Arc<crate::v1::link::Link>>>>,
}

pub struct IceDemux {
    pub name: String,
    /// the bridge's own ICE-TCP listener (loopback)
    pub bridge: SocketAddr,
    pub ufrags: Arc<Mutex<HashSet<String>>>,
}

/// The receiver's ufrag in an ICE binding request: USERNAME = "<receiver>:<sender>".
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

/// A per-process secret the ap dial-out stamps (`X-Bifrost-Edge`) on the
/// streams it hands to this bridge's own http listener: it vouches for the
/// X-Forwarded-For beside it. It never leaves the process; a client-sent
/// copy is dropped at the edge (rewrite_head).
pub fn edge_key() -> &'static str {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let mut b = [0u8; 32];
        OsRng.fill_bytes(&mut b);
        b.iter().map(|x| format!("{x:02x}")).collect()
    })
}

// ---- identity ------------------------------------------------------------------

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn der_tlv(b: &[u8]) -> Option<(u8, usize, usize)> {
    let tag = *b.first()?;
    let l0 = *b.get(1)? as usize;
    if l0 < 0x80 {
        return Some((tag, 2, l0));
    }
    let n = l0 & 0x7f;
    if n == 0 || n > 4 {
        return None;
    }
    let mut len = 0usize;
    for i in 0..n {
        len = (len << 8) | *b.get(2 + i)? as usize;
    }
    Some((tag, 2 + n, len))
}

/// The SubjectPublicKeyInfo inside an X.509 certificate (DER walk, no crypto).
fn spki_of(cert: &[u8]) -> Option<&[u8]> {
    let (t, h, l) = der_tlv(cert)?;
    if t != 0x30 {
        return None;
    }
    let tbs = cert.get(h..h + l)?;
    let (t, h, l) = der_tlv(tbs)?;
    if t != 0x30 {
        return None;
    }
    let mut rest = tbs.get(h..h + l)?;
    let skip = |rest: &mut &[u8]| -> Option<()> {
        let (_, h, l) = der_tlv(rest)?;
        *rest = rest.get(h + l..)?;
        Some(())
    };
    if rest.first() == Some(&0xa0) {
        skip(&mut rest)?; // [0] version
    }
    for _ in 0..5 {
        skip(&mut rest)?; // serial, signature alg, issuer, validity, subject
    }
    let (t, h, l) = der_tlv(rest)?;
    if t != 0x30 {
        return None;
    }
    rest.get(..h + l)
}

/// "sha-256 AA:BB:…" of the certificate's public key — what the bridge pins.
pub fn pin_of(cert_der: &[u8]) -> Result<String, String> {
    use sha2::Digest as _;
    let spki = spki_of(cert_der).ok_or("certificate has no parsable SubjectPublicKeyInfo")?;
    let d = sha2::Sha256::digest(spki);
    let hex: Vec<String> = d.iter().map(|b| format!("{b:02X}")).collect();
    Ok(format!("sha-256 {}", hex.join(":")))
}

pub fn pin_of_pem(path: &str) -> Result<String, String> {
    let first = CertificateDer::pem_file_iter(path)
        .map_err(|e| format!("{path}: {e}"))?
        .next()
        .ok_or(format!("{path}: no certificate"))?
        .map_err(|e| format!("{path}: {e}"))?;
    pin_of(&first)
}

/// Accept exactly the pinned public key; the handshake signature is still
/// verified against it (possession of the key, not just the certificate).
#[derive(Debug)]
struct PinVerifier {
    pin: String,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let got = pin_of(end_entity).map_err(rustls::Error::General)?;
        // comma-separated = rotation window (old key, new key)
        if self.pin.split(',').any(|p| got.eq_ignore_ascii_case(p.trim())) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::General(format!("ap identity mismatch: pinned {} got {got}", self.pin)))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

pub(crate) fn pinned_client(pin: &str) -> Result<TlsConnector, String> {
    let p = provider();
    let cc = rustls::ClientConfig::builder_with_provider(p.clone())
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(PinVerifier { pin: pin.to_string(), provider: p }))
        .with_no_client_auth();
    Ok(TlsConnector::from(Arc::new(cc)))
}

/// A fresh pairing credential: the raw token (bridge.toml) + its hash (ap.toml).
pub fn new_token() -> (String, String) {
    let mut b = [0u8; 32];
    OsRng.fill_bytes(&mut b);
    let raw: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let h = hash_token(&raw);
    (raw, h)
}

/// Self-signed cert+key for local runs (the VPS uses the site's LE files).
#[cfg(feature = "bridge")]
pub fn self_signed(dir: &str, names: Vec<String>) -> Result<(String, String, String), String> {
    let ck = rcgen::generate_simple_self_signed(names).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let cert = format!("{dir}/cert.pem");
    let key = format!("{dir}/key.pem");
    std::fs::write(&cert, ck.cert.pem()).map_err(|e| e.to_string())?;
    std::fs::write(&key, ck.signing_key.serialize_pem()).map_err(|e| e.to_string())?;
    Ok((cert, key, pin_of(ck.cert.der())?))
}

// ---- wire: http heads, websocket frames, mux -------------------------------------

struct Req {
    method: String,
    path: String,
    version: String,
    headers: Vec<(String, String)>,
}

impl Req {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
    fn cookie(&self, name: &str) -> Option<String> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("cookie"))
            .flat_map(|(_, v)| v.split(';'))
            .filter_map(|c| c.trim().split_once('='))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.to_string())
    }
}

fn parse_head(head: &[u8]) -> Result<Req, String> {
    let text = std::str::from_utf8(head).map_err(|_| "non-utf8 request head")?;
    let mut lines = text.split("\r\n");
    let first = lines.next().unwrap_or("");
    let mut parts = first.split(' ');
    let (Some(method), Some(path), Some(version), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err("bad request line".into());
    };
    if method.is_empty() || !method.bytes().all(|b| b.is_ascii_uppercase()) || !path.starts_with('/') || !version.starts_with("HTTP/1.") {
        return Err("bad request line".into());
    }
    let mut headers = vec![];
    for line in lines {
        if line.is_empty() {
            break;
        }
        let (k, v) = line.split_once(':').ok_or("bad header")?;
        if k.is_empty() || k.bytes().any(|b| b <= b' ' || b == 0x7f) {
            return Err("bad header name".into());
        }
        headers.push((k.to_string(), v.trim().to_string()));
    }
    Ok(Req { method: method.into(), path: path.into(), version: version.into(), headers })
}

/// Read up to the end of the HTTP head; returns (head, bytes already read past it).
async fn read_head<R: AsyncRead + Unpin>(r: &mut R) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let rest = buf.split_off(p + 4);
            return Ok(Some((buf, rest)));
        }
        if buf.len() > MAX_HEAD {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "request head too large"));
        }
        let n = r.read(&mut chunk).await?;
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn ws_accept(key: &str) -> String {
    use sha1::Digest as _;
    B64.encode(sha1::Sha1::digest(format!("{}{WS_GUID}", key.trim()).as_bytes()))
}

async fn ws_send<W: AsyncWrite + Unpin>(w: &mut W, op: u8, payload: &[u8], masked: bool) -> io::Result<()> {
    let n = payload.len();
    let mut f = Vec::with_capacity(n + 14);
    f.push(0x80 | op);
    let m = if masked { 0x80 } else { 0 };
    if n < 126 {
        f.push(m | n as u8);
    } else if n < 65536 {
        f.push(m | 126);
        f.extend_from_slice(&(n as u16).to_be_bytes());
    } else {
        f.push(m | 127);
        f.extend_from_slice(&(n as u64).to_be_bytes());
    }
    if masked {
        let mut key = [0u8; 4];
        OsRng.fill_bytes(&mut key);
        f.extend_from_slice(&key);
        f.extend(payload.iter().enumerate().map(|(i, b)| b ^ key[i % 4]));
    } else {
        f.extend_from_slice(payload);
    }
    w.write_all(&f).await?;
    w.flush().await
}

async fn ws_recv<R: AsyncRead + Unpin>(r: &mut R) -> io::Result<(u8, Vec<u8>)> {
    let bad = |m: &str| io::Error::new(io::ErrorKind::InvalidData, m.to_string());
    let mut h = [0u8; 2];
    r.read_exact(&mut h).await?;
    if h[0] & 0x80 == 0 {
        return Err(bad("fragmented frames are not part of the channel"));
    }
    let mut n = (h[1] & 0x7f) as u64;
    if n == 126 {
        let mut b = [0u8; 2];
        r.read_exact(&mut b).await?;
        n = u16::from_be_bytes(b) as u64;
    } else if n == 127 {
        let mut b = [0u8; 8];
        r.read_exact(&mut b).await?;
        n = u64::from_be_bytes(b);
    }
    if n > MAX_FRAME {
        return Err(bad("frame too large"));
    }
    let mut key = [0u8; 4];
    if h[1] & 0x80 != 0 {
        r.read_exact(&mut key).await?;
    }
    let mut p = vec![0u8; n as usize];
    r.read_exact(&mut p).await?;
    if h[1] & 0x80 != 0 {
        for (i, b) in p.iter_mut().enumerate() {
            *b ^= key[i % 4];
        }
    }
    Ok((h[0] & 0x0f, p))
}

pub(crate) fn mux(kind: u8, id: u32, payload: &[u8]) -> (u8, Vec<u8>) {
    let mut m = Vec::with_capacity(5 + payload.len());
    m.push(kind);
    m.extend_from_slice(&id.to_be_bytes());
    m.extend_from_slice(payload);
    (OP_BIN, m)
}

pub(crate) fn unmux(m: &[u8]) -> Option<(u8, u32, &[u8])> {
    let id = u32::from_be_bytes(m.get(1..5)?.try_into().ok()?);
    Some((*m.first()?, id, &m[5..]))
}

fn http_response(status: u16, reason: &str, ctype: &str, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

/// Insert HSTS after the status line once the response head is complete.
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

// ---- the access point ----------------------------------------------------------------

pub(crate) type Frames = mpsc::UnboundedSender<(u8, Vec<u8>)>;
type StreamTx = mpsc::UnboundedSender<Option<Vec<u8>>>;

#[derive(Clone)]
struct Link {
    epoch: u64,
    out: Frames,
    streams: Arc<Mutex<HashMap<u32, StreamTx>>>,
}

#[derive(Default)]
struct Hub {
    link: Mutex<Option<Link>>,
    gens: AtomicU64,
    ids: AtomicU32,
    /// the ap's own test requests waiting for the bridge's answer
    probes: Mutex<HashMap<u32, tokio::sync::oneshot::Sender<()>>>,
}

/// A per-process secret on this process's own test requests (`X-Bifrost-Probe`): the
/// process that sent a probe is the one that answers it, and nobody else's `/_probe` is.
pub(crate) fn probe_key() -> &'static str {
    static KEY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let mut b = [0u8; 16];
        OsRng.fill_bytes(&mut b);
        b.iter().map(|x| format!("{x:02x}")).collect()
    })
}

pub fn run(path: &str) -> Result<(), String> {
    let cfg = load(path)?;
    println!("bifrost-net ap (config: {path})");
    // the VPS keeps nothing on disk: its minutes go home over the channel (STATS)
    meter::init("ap", meter::dir_from_env(None));
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().map_err(|e| e.to_string())?;
    rt.block_on(serve(cfg, None))
}

/// Start an ap on its own runtime thread (selftest); returns (addr, pin).
pub fn start_background(cfg: ApConfig) -> Result<(SocketAddr, String), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio");
        let tx2 = tx.clone();
        if let Err(e) = rt.block_on(serve(cfg, Some(tx))) {
            let _ = tx2.send(Err(e));
        }
    });
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "ap did not start".to_string())?
}

async fn serve(cfg: ApConfig, ready: Option<std::sync::mpsc::Sender<Result<(SocketAddr, String), String>>>) -> Result<(), String> {
    let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_file_iter(&cfg.cert_path)
        .map_err(|e| format!("ap.cert_path {}: {e}", cfg.cert_path))?
        .collect::<Result<_, _>>()
        .map_err(|e| format!("ap.cert_path {}: {e}", cfg.cert_path))?;
    let pin = pin_of(certs.first().ok_or("ap.cert_path: empty chain")?)?;
    let key = PrivateKeyDer::from_pem_file(&cfg.key_path).map_err(|e| format!("ap.key_path {}: {e}", cfg.key_path))?;
    let mut sc = rustls::ServerConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| e.to_string())?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| format!("ap cert/key: {e}"))?;
    sc.alpn_protocols = vec![b"http/1.1".to_vec()];
    let acceptor = TlsAcceptor::from(Arc::new(sc));
    let listener = TcpListener::bind(&cfg.listen).await.map_err(|e| format!("ap.listen {}: {e}", cfg.listen))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    println!("  ap: https {addr} — LIVE (TLS1.2+, HSTS '{}')", cfg.hsts);
    println!("  ap: identity {pin}  (bridge.toml [ap] pin)");
    println!("  ap: bridge channel wss://<host>{} (Bearer, sha-256 admitted)", cfg.channel_path);
    let hub = Arc::new(Hub::default());
    if meter::enabled() {
        // every minute line goes home while the channel is up (the backlog follows a reconnect)
        let h = hub.clone();
        meter::on_minute(move |line| {
            let link = h.link.lock().unwrap().clone();
            if let Some(l) = link {
                let body = serde_json::json!({ "proc": "ap", "lines": [line] }).to_string();
                let _ = l.out.send(mux(STATS, 0, body.as_bytes()));
            }
        });
        // behind the :443 dispatcher: its minute counts arrive here as one UDP datagram
        // (sni-443.py SNI443_STATS) and ride home inside this process's minute line
        if cfg.proxy_protocol {
            let at = std::env::var("BIFROST_SNI_STATS").unwrap_or_else(|_| "127.0.0.1:4481".into());
            if at != "off" {
                match std::net::UdpSocket::bind(&at) {
                    Ok(sock) => {
                        let last: Arc<Mutex<Option<serde_json::Value>>> = Arc::default();
                        let l2 = last.clone();
                        std::thread::Builder::new()
                            .name("sni-stats".into())
                            .spawn(move || {
                                let mut buf = vec![0u8; 16 * 1024];
                                while let Ok((n, from)) = sock.recv_from(&mut buf) {
                                    if !from.ip().is_loopback() {
                                        continue;
                                    }
                                    if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&buf[..n]) {
                                        if v.is_object() {
                                            *l2.lock().unwrap_or_else(|e| e.into_inner()) = Some(v);
                                        }
                                    }
                                }
                            })
                            .ok();
                        meter::add_source("sni", move || last.lock().unwrap_or_else(|e| e.into_inner()).take());
                        println!("  ap: the :443 dispatcher's minute counts on udp {at}");
                    }
                    Err(e) => println!("  ap: dispatcher counts not received (udp {at}: {e})"),
                }
            }
        }
        if !std::env::var("BIFROST_PROBE").is_ok_and(|v| v == "off") {
            match probe_target(&cfg, certs_names(&cfg.cert_path)) {
                Some((addr, name)) => {
                    println!("  ap: test request every {}s → https://{name}/_probe via {addr} (answered by the bridge)", probe_every().as_secs());
                    tokio::spawn(ap_prober(addr, name, pin.clone()));
                }
                None => println!("  ap: test request off (no DNS name in the certificate; BIFROST_PROBE_HOST=<name>)"),
            }
        }
    }
    if let Some(name) = cfg.ice.as_ref().filter(|_| !cfg.proxy_protocol) {
        println!("  ap: ICE-TCP on this listener → raw stream '{name}' (RFC 4571-framed STUN is not TLS)");
    }
    for f in &cfg.tcp {
        let l = TcpListener::bind(&f.listen).await.map_err(|e| format!("ap.tcp '{}' {}: {e}", f.name, f.listen))?;
        println!("  ap: tcp '{}' {} — LIVE (raw stream to the bridge)", f.name, l.local_addr().map_err(|e| e.to_string())?);
        let (hub, name) = (hub.clone(), f.name.clone());
        tokio::spawn(async move {
            loop {
                let Ok((tcp, peer)) = l.accept().await else {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    continue;
                };
                tokio::spawn(raw_conn(tcp, peer, name.clone(), hub.clone()));
            }
        });
    }
    if let Some(r) = ready {
        let _ = r.send(Ok((addr, pin)));
    }
    let cfg = Arc::new(cfg);
    loop {
        let (mut tcp, peer) = match listener.accept().await {
            Ok(x) => x,
            Err(e) => {
                eprintln!("  ap: accept: {e}");
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        meter::inc(&MC.edge_conns);
        let (acceptor, hub, cfg) = (acceptor.clone(), hub.clone(), cfg.clone());
        tokio::spawn(async move {
            let _ = tcp.set_nodelay(true);
            if let Some(name) = cfg.ice.as_ref().filter(|_| !cfg.proxy_protocol) {
                if peek_framed_stun(&tcp).await {
                    meter::inc(&MC.edge_ice_peek_stun);
                    return raw_conn(tcp, peer, name.clone(), hub).await;
                }
            }
            let peer = if cfg.proxy_protocol {
                match timeout(Duration::from_secs(5), read_proxy_v1(&mut tcp, peer)).await {
                    Ok(Ok(p)) => p,
                    Ok(Err(_)) => return meter::inc(&MC.edge_proxy_bad),
                    Err(_) => return meter::inc(&MC.edge_proxy_timeout),
                }
            } else {
                peer
            };
            let t0 = Instant::now();
            let tls = match timeout(Duration::from_secs(10), acceptor.accept(tcp)).await {
                Ok(Ok(tls)) => {
                    meter::inc(&MC.edge_tls_ok);
                    MH.edge_tls.since(t0);
                    tls
                }
                Ok(Err(e)) => {
                    meter::inc(&MC.edge_tls_fail);
                    meter::inc_named(&format!("edge.tls.fail.{}", tls_fail_kind(&e)));
                    return;
                }
                Err(_) => return meter::inc(&MC.edge_tls_timeout),
            };
            let _ = edge_conn(tls, peer, hub, cfg).await;
        });
    }
}

/// RFC 6544 ICE-TCP: an RFC 4571 frame (2-byte length) holding a STUN message
/// — frame length = STUN length + 20, a 4-aligned STUN length, a STUN type
/// (top two bits 0), the magic cookie at offset 6. TLS (0x16…), HTTP and the
/// unframed STUN of TURN-over-TCP never match. Same rule as sni-443.py.
pub fn is_framed_stun(b: &[u8]) -> bool {
    if b.len() < 10 || b[2] & 0xC0 != 0 || b[6..10] != [0x21, 0x12, 0xA4, 0x42] {
        return false;
    }
    let frame = u16::from_be_bytes([b[0], b[1]]) as usize;
    let size = u16::from_be_bytes([b[4], b[5]]) as usize;
    frame == size + 20 && size % 4 == 0
}

/// Peek (never consume) the first 10 bytes: is this connection ICE-TCP?
/// A TLS ClientHello is longer than 10 bytes, so only a stalled or tiny
/// client waits out the 5 s — and then goes on to the TLS handshake.
async fn peek_framed_stun(tcp: &TcpStream) -> bool {
    let mut b = [0u8; 10];
    let t0 = Instant::now();
    loop {
        match timeout(Duration::from_secs(5).saturating_sub(t0.elapsed()), tcp.peek(&mut b)).await {
            Ok(Ok(n)) if n >= 10 => return is_framed_stun(&b),
            Ok(Ok(n)) if n > 0 && (b[0] == 0x16 || b[0] >= 0x20) => return false, // TLS or text
            Ok(Ok(0)) | Ok(Err(_)) | Err(_) => return false,
            Ok(Ok(_)) => tokio::time::sleep(Duration::from_millis(5)).await,
        }
    }
}

/// A raw TCP forward: one stream, bytes both ways, nothing parsed.
async fn raw_conn(tcp: TcpStream, peer: SocketAddr, name: String, hub: Arc<Hub>) {
    let _ = tcp.set_nodelay(true);
    let link = hub.link.lock().unwrap().clone();
    let Some(link) = link else { return meter::inc(&MC.edge_raw_nolink) };
    meter::inc(&MC.edge_raw);
    let id = hub.ids.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, mut rx) = mpsc::unbounded_channel::<Option<Vec<u8>>>();
    link.streams.lock().unwrap().insert(id, tx);
    let _ = link.out.send(mux(OPEN_RAW, id, format!("{}\n{name}", peer.ip().to_canonical()).as_bytes()));
    let (mut rd, mut wr) = tcp.into_split();
    let up = link.out.clone();
    let reader = tokio::spawn(async move {
        let mut buf = vec![0u8; 16384];
        while let Ok(n) = rd.read(&mut buf).await {
            if n == 0 || up.send(mux(DATA, id, &buf[..n])).is_err() {
                break;
            }
        }
        let _ = up.send(mux(CLOSE, id, &[]));
    });
    while let Some(Some(chunk)) = rx.recv().await {
        if wr.write_all(&chunk).await.is_err() {
            break;
        }
    }
    let _ = wr.shutdown().await;
    reader.abort();
    link.streams.lock().unwrap().remove(&id);
    let _ = link.out.send(mux(CLOSE, id, &[]));
}

/// PROXY protocol v1 — nginx's `proxy_protocol on` prefix: the real client address.
async fn read_proxy_v1(tcp: &mut TcpStream, local: SocketAddr) -> io::Result<SocketAddr> {
    let bad = |m: &str| io::Error::new(io::ErrorKind::InvalidData, m.to_string());
    let mut line = Vec::with_capacity(108);
    let mut b = [0u8; 1];
    while !line.ends_with(b"\r\n") {
        if line.len() >= 107 {
            return Err(bad("PROXY line too long"));
        }
        tcp.read_exact(&mut b).await?;
        line.push(b[0]);
    }
    let text = std::str::from_utf8(&line).map_err(|_| bad("PROXY line not utf8"))?.trim_end();
    match text.split(' ').collect::<Vec<_>>().as_slice() {
        ["PROXY", "UNKNOWN", ..] => Ok(local),
        ["PROXY", "TCP4" | "TCP6", src, _dst, sport, _dport] => Ok(SocketAddr::new(
            src.parse().map_err(|_| bad("PROXY src"))?,
            sport.parse().map_err(|_| bad("PROXY port"))?,
        )),
        _ => Err(bad("not a PROXY v1 line")),
    }
}

async fn edge_conn(
    mut tls: tokio_rustls::server::TlsStream<TcpStream>,
    peer: SocketAddr,
    hub: Arc<Hub>,
    cfg: Arc<ApConfig>,
) -> io::Result<()> {
    let (head, rest) = match timeout(Duration::from_secs(30), read_head(&mut tls)).await {
        Ok(Ok(Some(x))) => x,
        Ok(Ok(None)) => return Ok(()),
        Ok(Err(_)) => return Ok(meter::inc(&MC.edge_head_bad)),
        Err(_) => return Ok(meter::inc(&MC.edge_head_timeout)),
    };
    let req = parse_head(&head).ok();
    let path = req.as_ref().map(|r| r.path.clone()).unwrap_or_default();
    if path == cfg.channel_path || path.starts_with(&format!("{}?", cfg.channel_path)) {
        return bridge_link(tls, peer, &head, hub, cfg).await;
    }
    // this process's own test request: the bridge answers it over the channel, nothing else does
    if path == "/_probe" && req.as_ref().and_then(|r| r.header("x-bifrost-probe")) == Some(probe_key()) {
        return own_probe(tls, hub).await;
    }
    let stamped = |b: Vec<u8>| stamp_hsts(&b, &cfg.hsts).unwrap_or(b);
    let link = hub.link.lock().unwrap().clone();
    let Some(link) = link else {
        meter::inc(&MC.edge_offline);
        tls.write_all(&stamped(http_response(503, "Service Unavailable", "text/plain", "bifrost: the bridge is offline\n"))).await?;
        return tls.shutdown().await;
    };
    let t0 = Instant::now();
    meter::inc(&MC.edge_streams);
    meter::route_inc(meter::route_class(&path));
    // open while this lives (every way out of edge_conn, `?` included)
    struct Open(Instant);
    impl Drop for Open {
        fn drop(&mut self) {
            ML.streams_now.fetch_sub(1, Ordering::Relaxed);
            MH.edge_dur.since(self.0);
        }
    }
    let open_now = ML.streams_now.fetch_add(1, Ordering::Relaxed) + 1;
    meter::peak(&MP.streams_open, open_now);
    let _open = Open(t0);
    let id = hub.ids.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, mut rx) = mpsc::unbounded_channel::<Option<Vec<u8>>>();
    link.streams.lock().unwrap().insert(id, tx);
    let mut open = format!("{}\n", peer.ip().to_canonical()).into_bytes();
    open.extend_from_slice(&head);
    let _ = link.out.send(mux(OPEN, id, &open));
    if !rest.is_empty() {
        let _ = link.out.send(mux(DATA, id, &rest));
    }
    let (mut rd, mut wr) = tokio::io::split(tls);
    let up = link.out.clone();
    let reader = tokio::spawn(async move {
        let mut buf = vec![0u8; 16384];
        loop {
            match rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    meter::add(&MC.edge_bytes_in, n as u64);
                    if up.send(mux(DATA, id, &buf[..n])).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = up.send(mux(CLOSE, id, &[]));
    });
    let mut pending: Option<Vec<u8>> = Some(vec![]);
    let mut first = true;
    while let Some(Some(chunk)) = rx.recv().await {
        if first {
            first = false;
            MH.edge_ttfb.since(t0);
        }
        meter::add(&MC.edge_bytes_out, chunk.len() as u64);
        if let Some(mut hb) = pending.take() {
            hb.extend_from_slice(&chunk);
            match stamp_hsts(&hb, &cfg.hsts) {
                Some(out) => wr.write_all(&out).await?,
                None if hb.len() > MAX_HEAD => wr.write_all(&hb).await?,
                None => pending = Some(hb),
            }
            continue;
        }
        if wr.write_all(&chunk).await.is_err() {
            break;
        }
    }
    if let Some(hb) = pending.filter(|b| !b.is_empty()) {
        let _ = wr.write_all(&hb).await;
    }
    let _ = wr.shutdown().await;
    reader.abort();
    link.streams.lock().unwrap().remove(&id);
    let _ = link.out.send(mux(CLOSE, id, &[]));
    Ok(())
}

/// The ap's own test request arrived (through the :443 dispatcher and this TLS): ask the
/// bridge over the channel and answer 204 when it answers — 503 when there is no bridge,
/// 504 when it does not answer in time. The header says how long the channel's round took.
async fn own_probe(mut tls: tokio_rustls::server::TlsStream<TcpStream>, hub: Arc<Hub>) -> io::Result<()> {
    let link = hub.link.lock().unwrap().clone();
    let Some(link) = link else {
        tls.write_all(&http_response(503, "Service Unavailable", "text/plain", "bridge offline\n")).await?;
        return tls.shutdown().await;
    };
    let id = hub.ids.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = tokio::sync::oneshot::channel();
    hub.probes.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
    let t0 = Instant::now();
    let _ = link.out.send(mux(PROBE, id, &[]));
    let answer = match timeout(PROBE_WAIT, rx).await {
        Ok(Ok(())) => {
            MH.edge_probe_link.since(t0);
            format!("HTTP/1.1 204 No Content\r\nX-Bifrost-Link-Us: {}\r\nConnection: close\r\n\r\n", t0.elapsed().as_micros())
                .into_bytes()
        }
        _ => {
            hub.probes.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            http_response(504, "Gateway Timeout", "text/plain", "the bridge did not answer\n")
        }
    };
    tls.write_all(&answer).await?;
    tls.shutdown().await
}

/// What kind of TLS failure (counted, never logged per connection).
fn tls_fail_kind(e: &io::Error) -> &'static str {
    match e.kind() {
        io::ErrorKind::UnexpectedEof | io::ErrorKind::ConnectionReset | io::ErrorKind::BrokenPipe => "gone",
        io::ErrorKind::InvalidData => "protocol",
        _ => "other",
    }
}

/// The DNS names of the ap's certificate (the test request names the first).
#[cfg(feature = "bridge")]
fn certs_names(cert_path: &str) -> Vec<String> {
    let Ok(Some(Ok(cert))) = CertificateDer::pem_file_iter(cert_path).map(|mut it| it.next()) else { return vec![] };
    match webpki::EndEntityCert::try_from(&cert) {
        Ok(ee) => ee.valid_dns_names().map(str::to_string).collect(),
        Err(_) => vec![],
    }
}

#[cfg(not(feature = "bridge"))]
fn certs_names(_cert_path: &str) -> Vec<String> {
    vec![]
}

/// Where the ap's test request goes: its own front door (the :443 dispatcher when the ap sits
/// behind it, else its own listener), naming the certificate's first DNS name.
/// BIFROST_PROBE_HOST / BIFROST_PROBE_ADDR override.
fn probe_target(cfg: &ApConfig, names: Vec<String>) -> Option<(String, String)> {
    let name = std::env::var("BIFROST_PROBE_HOST").ok().filter(|h| !h.is_empty()).or_else(|| names.into_iter().next())?;
    let addr = std::env::var("BIFROST_PROBE_ADDR").ok().filter(|a| !a.is_empty()).unwrap_or_else(|| {
        if cfg.proxy_protocol {
            "127.0.0.1:443".to_string()
        } else {
            cfg.listen.replace("0.0.0.0", "127.0.0.1").replace("[::]", "[::1]")
        }
    });
    Some((addr, name))
}

/// One test request: TCP + TLS (pinned to `pin`) to `addr` naming `host`, `GET /_probe` with
/// this process's key. Ok = 204 within PROBE_WAIT. Err = where it failed.
async fn probe_once(addr: &str, host: &str, pin: &str) -> Result<(), &'static str> {
    let tcp = match timeout(PROBE_WAIT, TcpStream::connect(addr)).await {
        Ok(Ok(t)) => t,
        Ok(Err(_)) => return Err("connect"),
        Err(_) => return Err("timeout"),
    };
    let _ = tcp.set_nodelay(true);
    let name = ServerName::try_from(host.to_string()).map_err(|_| "name")?;
    let mut tls = match timeout(PROBE_WAIT, pinned_client(pin).map_err(|_| "pin")?.connect(name, tcp)).await {
        Ok(Ok(t)) => t,
        Ok(Err(_)) => return Err("tls"),
        Err(_) => return Err("timeout"),
    };
    let req = format!("GET /_probe HTTP/1.1\r\nHost: {host}\r\nX-Bifrost-Probe: {}\r\nConnection: close\r\n\r\n", probe_key());
    tls.write_all(req.as_bytes()).await.map_err(|_| "write")?;
    let head = match timeout(PROBE_WAIT, read_head(&mut tls)).await {
        Ok(Ok(Some((h, _)))) => h,
        Ok(_) => return Err("closed"),
        Err(_) => return Err("timeout"),
    };
    let status = std::str::from_utf8(&head).ok().and_then(|t| t.split(' ').nth(1)).unwrap_or("");
    match status {
        "204" => Ok(()),
        "503" => Err("offline"),
        "504" => Err("no-answer"),
        "404" => Err("refused"),
        _ => Err("bad"),
    }
}

/// The test request's period: 5 minutes (BIFROST_PROBE_EVERY_S for the sims).
pub(crate) fn probe_every() -> Duration {
    let s = std::env::var("BIFROST_PROBE_EVERY_S").ok().and_then(|v| v.parse::<u64>().ok()).filter(|s| *s >= 1);
    Duration::from_secs(s.unwrap_or(PROBE_EVERY_DEFAULT))
}

pub(crate) fn jittered(every: Duration) -> Duration {
    let jitter = PROBE_JITTER.min(every.as_secs() / 10);
    let mut b = [0u8; 2];
    OsRng.fill_bytes(&mut b);
    let j = u16::from_be_bytes(b) as u64 % (2 * jitter + 1);
    (every + Duration::from_secs(j)).saturating_sub(Duration::from_secs(jitter))
}

/// The VPS's test request, every PROBE_EVERY: dispatcher → TLS → ap → channel → bridge → back.
async fn ap_prober(addr: String, host: String, pin: String) {
    tokio::time::sleep(Duration::from_secs(60).min(probe_every())).await;
    loop {
        let t0 = Instant::now();
        match probe_once(&addr, &host, &pin).await {
            Ok(()) => {
                meter::inc(&MC.edge_probe_ok);
                MH.edge_probe.since(t0);
            }
            Err(why) => {
                meter::inc(&MC.edge_probe_fail);
                meter::inc_named(&format!("edge.probe.fail.{why}"));
            }
        }
        tokio::time::sleep(jittered(probe_every())).await;
    }
}

async fn bridge_link(
    mut tls: tokio_rustls::server::TlsStream<TcpStream>,
    peer: SocketAddr,
    head: &[u8],
    hub: Arc<Hub>,
    cfg: Arc<ApConfig>,
) -> io::Result<()> {
    let req = parse_head(head).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let raw = req.header("authorization").and_then(bearer).unwrap_or("");
    if raw.len() < 16 || hash_token(raw) != cfg.bridge_token_sha256 {
        meter::inc(&MC.edge_link_refused);
        eprintln!("  ap: bridge registration from {peer} REFUSED (bad pairing token)");
        tls.write_all(&http_response(401, "Unauthorized", "text/plain", "bridge token required\n")).await?;
        return tls.shutdown().await;
    }
    let Some(key) = req.header("sec-websocket-key").filter(|_| {
        req.header("upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket"))
    }) else {
        tls.write_all(&http_response(400, "Bad Request", "text/plain", "websocket upgrade required\n")).await?;
        return tls.shutdown().await;
    };
    let resp = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
        ws_accept(key)
    );
    tls.write_all(resp.as_bytes()).await?;
    let (mut rd, mut wr) = tokio::io::split(tls);
    let (out, mut out_rx) = mpsc::unbounded_channel::<(u8, Vec<u8>)>();
    let streams: Arc<Mutex<HashMap<u32, StreamTx>>> = Arc::default();
    let epoch = hub.gens.fetch_add(1, Ordering::Relaxed) + 1;
    let old = hub.link.lock().unwrap().replace(Link { epoch, out: out.clone(), streams: streams.clone() });
    if let Some(old) = old {
        old.streams.lock().unwrap().clear();
        let _ = old.out.send((OP_CLOSE, vec![]));
    }
    println!("  ap: bridge registered from {peer} (link #{epoch}) — serving");
    meter::inc(&MC.edge_link_up);
    meter::set(&ML.edge_link, 1);
    let since = Instant::now();
    // the minutes the bridge has not seen yet (it drops the ones it has)
    let (backlog, _) = meter::backlog();
    if !backlog.is_empty() {
        let body = serde_json::json!({ "proc": "ap", "lines": backlog }).to_string();
        let _ = out.send(mux(STATS, 0, body.as_bytes()));
    }
    let writer = tokio::spawn(async move {
        while let Some((op, p)) = out_rx.recv().await {
            meter::peak(&MP.edge_queue_bytes, out_rx.len() as u64);
            if ws_send(&mut wr, op, &p, false).await.is_err() || op == OP_CLOSE {
                break;
            }
        }
        let _ = wr.shutdown().await;
    });
    let mut why = loop {
        let (op, p) = match timeout(SILENT, ws_recv(&mut rd)).await {
            Ok(Ok(x)) => x,
            Ok(Err(_)) => break "error",
            Err(_) => break "silent",
        };
        match op {
            OP_BIN => {
                let Some((kind, id, body)) = unmux(&p) else { continue };
                match kind {
                    PROBE => {
                        if let Some(tx) = hub.probes.lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
                            let _ = tx.send(());
                        }
                    }
                    DATA => {
                        let tx = streams.lock().unwrap().get(&id).cloned();
                        if let Some(tx) = tx {
                            let _ = tx.send(Some(body.to_vec()));
                        }
                    }
                    CLOSE => {
                        if let Some(tx) = streams.lock().unwrap().remove(&id) {
                            let _ = tx.send(None);
                        }
                    }
                    _ => {}
                }
            }
            OP_PING => {
                let _ = out.send((OP_PONG, p));
            }
            OP_CLOSE => break "closed",
            _ => {}
        }
    };
    {
        let mut l = hub.link.lock().unwrap();
        if l.as_ref().map(|x| x.epoch) == Some(epoch) {
            *l = None;
            meter::set(&ML.edge_link, 0);
        } else {
            why = "taken over"; // a newer registration replaced this one
        }
    }
    meter::inc(match why {
        "silent" => &MC.edge_link_down_silent,
        "error" => &MC.edge_link_down_error,
        "closed" => &MC.edge_link_down_closed,
        _ => &MC.edge_link_down_taken,
    });
    streams.lock().unwrap().clear();
    let _ = out.send((OP_CLOSE, vec![]));
    let _ = timeout(Duration::from_secs(2), writer).await;
    println!("  ap: bridge link #{epoch} down ({why}, up {}s)", since.elapsed().as_secs());
    Ok(())
}

// ---- the bridge's dial-out half ------------------------------------------------------------

/// Keep a channel to the ap up forever (reconnect with backoff).
pub fn spawn_dialer(cfg: DialConfig) {
    std::thread::Builder::new()
        .name("ap-dialer".into())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio");
            let cfg = Arc::new(cfg);
            if meter::enabled() && !std::env::var("BIFROST_PROBE").is_ok_and(|v| v == "off") {
                rt.spawn(home_prober(cfg.clone()));
            }
            rt.block_on(dial_forever(cfg));
        })
        .expect("ap dialer thread");
}

/// The home's test request, every PROBE_EVERY (half a period after the VPS's own): out from
/// home to the public name, through the VPS's dispatcher, TLS, the ap, the channel, to this
/// bridge, and back. It needs nothing new on the VPS: the ap passes `/_probe` like any stream,
/// and this bridge answers it (serve_stream) when it carries this process's key.
async fn home_prober(cfg: Arc<DialConfig>) {
    let Ok((host, port, _)) = parse_wss(&cfg.url) else { return };
    let addr = format!("{host}:{port}");
    println!("  ap: test request every {}s → https://{addr}/_probe (answered by this bridge)", probe_every().as_secs());
    tokio::time::sleep(Duration::from_secs(90.min(probe_every().as_secs()) + probe_every().as_secs() / 2)).await;
    loop {
        let t0 = Instant::now();
        let r = probe_once(&addr, &host, &cfg.pin).await;
        let ms = t0.elapsed().as_millis() as u64;
        match r {
            Ok(()) => {
                meter::inc(&MC.probe_home_ok);
                MH.probe_home.since(t0);
            }
            Err(why) => {
                meter::inc(&MC.probe_home_fail);
                meter::inc_named(&format!("probe.home.fail.{why}"));
            }
        }
        meter::event("probe", serde_json::json!({ "from": "home", "ok": r.is_ok(), "why": r.err(), "ms": ms }));
        tokio::time::sleep(jittered(probe_every())).await;
    }
}

/// Microseconds since this process's first call: the ping payload (the pong echoes it).
fn mono_us() -> u64 {
    static T0: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    T0.get_or_init(Instant::now).elapsed().as_micros() as u64
}

async fn dial_forever(cfg: Arc<DialConfig>) {
    let mut backoff = 1u64;
    loop {
        let t0 = Instant::now();
        let r = dial_once(&cfg).await;
        let up = meter::L.link.swap(0, Ordering::Relaxed) == 1;
        let why = match (&r, up) {
            (Ok(()), _) => "closed",
            (Err(e), true) if e.contains("silent") => "silent",
            (Err(_), true) => "error",
            (Err(e), false) if e.starts_with("connect") => "connect",
            (Err(e), false) if e.starts_with("tls") => "tls",
            (Err(_), false) => "upgrade",
        };
        meter::inc(match why {
            "closed" => &MC.link_down_closed,
            "silent" => &MC.link_down_silent,
            "error" => &MC.link_down_error,
            "connect" => &MC.link_fail_connect,
            "tls" => &MC.link_fail_tls,
            _ => &MC.link_fail_upgrade,
        });
        let kind = if up { "link.down" } else { "link.fail" };
        meter::event(kind, serde_json::json!({ "why": why, "up_s": if up { t0.elapsed().as_secs() } else { 0 } }));
        match r {
            Ok(()) => eprintln!("  ap: channel closed by the ap"),
            Err(e) => eprintln!("  ap: {e}"),
        }
        if t0.elapsed() > Duration::from_secs(30) {
            backoff = 1;
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

fn parse_wss(url: &str) -> Result<(String, u16, String), String> {
    let rest = url.strip_prefix("wss://").ok_or("ap.url must be wss://host[:port]/path")?;
    let (hostport, path) = rest.split_once('/').map(|(h, p)| (h, format!("/{p}"))).unwrap_or((rest, "/ap".into()));
    let (host, port) = match hostport.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || h.starts_with('[') => (h, p.parse().map_err(|_| "ap.url: bad port")?),
        _ => (hostport, 443),
    };
    Ok((host.trim_matches(|c| c == '[' || c == ']').to_string(), port, path))
}

async fn dial_once(cfg: &Arc<DialConfig>) -> Result<(), String> {
    let t_dial = Instant::now();
    let (host, port, path) = parse_wss(&cfg.url)?;
    let tcp = timeout(Duration::from_secs(10), TcpStream::connect((host.as_str(), port)))
        .await
        .map_err(|_| format!("connect {host}:{port}: timeout"))?
        .map_err(|e| format!("connect {host}:{port}: {e}"))?;
    let _ = tcp.set_nodelay(true);
    let name = ServerName::try_from(host.clone()).map_err(|e| format!("ap host {host}: {e}"))?;
    let mut tls = timeout(Duration::from_secs(10), pinned_client(&cfg.pin)?.connect(name, tcp))
        .await
        .map_err(|_| "tls: timeout".to_string())?
        .map_err(|e| format!("tls: {e}"))?;
    let mut k = [0u8; 16];
    OsRng.fill_bytes(&mut k);
    let key = B64.encode(k);
    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer {}\r\n\r\n",
        cfg.token.trim()
    );
    tls.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
    let (head, _) = timeout(Duration::from_secs(10), read_head(&mut tls))
        .await
        .map_err(|_| "upgrade: timeout".to_string())?
        .map_err(|e| e.to_string())?
        .ok_or("ap closed during the upgrade")?;
    let text = String::from_utf8_lossy(&head);
    if !text.starts_with("HTTP/1.1 101") {
        return Err(format!("ap refused the bridge: {}", text.lines().next().unwrap_or("")));
    }
    if !text.contains(&ws_accept(&key)) {
        return Err("ap upgrade answer has the wrong Sec-WebSocket-Accept".into());
    }
    println!("  ap: channel up — {} (pinned {})", cfg.url, cfg.pin);
    meter::inc(&MC.link_up);
    meter::set(&ML.link, 1);
    MH.link_connect.since(t_dial);
    meter::event("link.up", serde_json::json!({ "connect_ms": t_dial.elapsed().as_millis() as u64 }));
    let (mut rd, mut wr) = tokio::io::split(tls);
    let (out, mut out_rx) = mpsc::unbounded_channel::<(u8, Vec<u8>)>();
    let writer = tokio::spawn(async move {
        while let Some((op, p)) = out_rx.recv().await {
            meter::peak(&MP.link_queue_bytes, out_rx.len() as u64);
            if ws_send(&mut wr, op, &p, true).await.is_err() {
                break;
            }
        }
    });
    let ping = {
        let out = out.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(PING_EVERY).await;
                // the pong echoes the payload: the round trip, every 15 s, with or without traffic
                if out.send((OP_PING, mono_us().to_be_bytes().to_vec())).is_err() {
                    break;
                }
            }
        })
    };
    let mut streams: HashMap<u32, StreamTx> = HashMap::new();
    let res = loop {
        let (op, p) = match timeout(SILENT, ws_recv(&mut rd)).await {
            Ok(Ok(x)) => x,
            Ok(Err(e)) => break Err(format!("channel: {e}")),
            Err(_) => break Err("channel: ap silent 45s".into()),
        };
        match op {
            OP_BIN => {
                let Some((kind, id, body)) = unmux(&p) else { continue };
                match kind {
                    OPEN => {
                        let (tx, rx) = mpsc::unbounded_channel();
                        streams.insert(id, tx);
                        tokio::spawn(serve_stream(cfg.clone(), id, body.to_vec(), rx, out.clone()));
                    }
                    OPEN_RAW => {
                        let (tx, rx) = mpsc::unbounded_channel();
                        streams.insert(id, tx);
                        tokio::spawn(serve_raw(cfg.clone(), id, body.to_vec(), rx, out.clone()));
                    }
                    DATA => {
                        if let Some(tx) = streams.get(&id) {
                            let _ = tx.send(Some(body.to_vec()));
                        }
                    }
                    CLOSE => {
                        if let Some(tx) = streams.remove(&id) {
                            let _ = tx.send(None);
                        }
                    }
                    // the VPS's test request: answered here, at once, never by the app or the brain
                    PROBE => {
                        meter::inc(&MC.probe_answered);
                        let _ = out.send(mux(PROBE, id, body));
                    }
                    // the VPS's minute lines (untrusted: size-capped, strictly parsed)
                    STATS if body.len() <= 512 * 1024 => {
                        if let Ok(v) = serde_json::from_slice::<serde_json::Value>(body) {
                            // whatever the payload claims, these are the ap's lines (meter.rs ingest
                            // checks their times and writes them off this runtime)
                            for line in v["lines"].as_array().into_iter().flatten().take(meter::RING) {
                                if meter::ingest("ap", line.clone()) {
                                    meter::inc(&MC.link_stats_in);
                                }
                            }
                        }
                    }
                    _ => {}
                }
                streams.retain(|_, tx| !tx.is_closed());
            }
            OP_PING => {
                let _ = out.send((OP_PONG, p));
            }
            OP_PONG => {
                if let Ok(b) = <[u8; 8]>::try_from(p.as_slice()) {
                    let sent = u64::from_be_bytes(b);
                    MH.link_rtt.us(mono_us().saturating_sub(sent));
                }
            }
            OP_CLOSE => break Ok(()),
            _ => {}
        }
    };
    ping.abort();
    writer.abort();
    res
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// What the gate classifies: a SUPERSET of how the upstream may resolve the path
/// (repeated percent-decoding, `\` as `/`, empty and dot segments resolved,
/// case-folded) — so /x/../api, //api, /%61pi or /API can never slip past it.
fn normalize_path(raw: &str) -> String {
    let mut cur = raw.split(['?', '#']).next().unwrap_or("").to_string();
    for _ in 0..4 {
        let dec = percent_decode(&cur);
        if dec == cur {
            break;
        }
        cur = dec;
    }
    let cur = cur.replace('\\', "/").to_lowercase();
    let mut segs: Vec<&str> = vec![];
    for seg in cur.split('/') {
        match seg.trim() {
            "" | "." => {}
            ".." => {
                segs.pop();
            }
            _ => segs.push(seg),
        }
    }
    format!("/{}", segs.join("/"))
}

/// The door's tree film: the ONE artifact the gate lets through with no
/// device credential, in every mode (a name, not a prefix — nothing else of
/// /api/artifact opens). It is a built-in the box itself ships
/// (branch/artifacts-builtin/door-tree.html), the public door's film: the
/// same bytes sit on veraldar.org/onboarding/tree.html for strangers, and
/// the app's own door (components/tree-door.tsx) loads this address the
/// moment a visitor asks "why these names?" — before (or without) any
/// pairing, so it can carry no credential, and a 401 there is the door's
/// film never opening (the owner's 11-28 hang: the bridge meter's lone
/// `stream api.artifact missing … st 401 via edge` row beside happy `via
/// tunnel` rows). GET/HEAD only — a write is still a stranger.
pub fn door_artifact_exempt(method: &str, raw: &str) -> bool {
    if method != "GET" && method != "HEAD" {
        return false;
    }
    let p = normalize_path(raw);
    p == "/api/artifact/door-tree.html"
}

/// The S1 gate, on the bridge: /api/* needs a live device token issued in the
/// region of the client's REAL address (as the ap saw it). /api/pair mints.
/// Ok(true) = gated and allowed, Ok(false) = not a gated path.
/// Where a refused page load is sent upstream instead (the app gate's toPair: lib/gate.ts).
const PAIR_IN_PLACE: &str = "/pair?unpaired=1";

/// A browser loading this address as a page (a tapped link, a new tab, the address bar) — the app
/// gate's rule, word for word (branch/lib/gate.ts isNavigation), so the phone meets one law at both
/// doors: a GET whose Sec-Fetch-Dest is document or whose Sec-Fetch-Mode is navigate; with neither
/// (no Sec-Fetch-* over plain http, a destination blanked by a service worker) an Accept that opens
/// with text/html. Never a script's fetch (Accept */*: it reads the 401 line it acts on), never an
/// upgrade.
fn is_navigation(req: &Req) -> bool {
    if req.method != "GET" || req.header("upgrade").is_some() {
        return false;
    }
    let dest = req.header("sec-fetch-dest").unwrap_or("");
    if dest == "document" || req.header("sec-fetch-mode") == Some("navigate") {
        return true;
    }
    (dest.is_empty() || dest == "empty") && req.header("accept").unwrap_or("").starts_with("text/html")
}

/// The head of the /pair page served in place of a refused address: never kept under that address
/// (the app gate's toPair sends Cache-Control: no-store too). The upstream's own caching headers —
/// /pair is a static page there — are dropped.
fn no_store_head(head: &[u8]) -> Vec<u8> {
    const DROP: &[&str] = &["cache-control", "etag", "last-modified", "expires"];
    let text = String::from_utf8_lossy(head);
    let mut out = String::with_capacity(head.len() + 32);
    for (i, line) in text.split("\r\n").filter(|l| !l.is_empty()).enumerate() {
        let name = line.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
        if i > 0 && DROP.contains(&name.as_str()) {
            continue;
        }
        out.push_str(line);
        out.push_str("\r\n");
        if i == 0 {
            out.push_str("Cache-Control: no-store\r\n");
        }
    }
    out.push_str("\r\n");
    out.into_bytes()
}

fn gate(tokens: &TokenStore, req: &Req, ip: IpAddr) -> Result<bool, Deny> {
    // the door's film opens with no device credential, in every mode (tonight's fix);
    // then v1 (trunk mode): joining moved to the trunk — nothing else is exempt
    if door_artifact_exempt(&req.method, &req.path)
        || (!tokens.is_trunk() && join_exempt(&req.method, &req.path))
    {        return Ok(false);
    }
    let p = normalize_path(&req.path);
    if !(p == "/api" || p.starts_with("/api/")) || p == "/api/pair" || p.starts_with("/api/pair/") {
        return Ok(false);
    }
    let raw = credential(req).unwrap_or_default();
    tokens.check(&raw, &region_of(ip)).map(|_| true)
}

/* ---- home's own list at the gate (v1/home.rs) */

/// Proves the browser's key and loads the address again, or shows the code the owner says yes to.
const HOME_DOOR: &str = include_str!("v1/home-door.html");

enum HomeGate {
    /// …with the device it was asked for, if any
    Pass(Option<String>),
    Refuse(crate::v1::home::Verdict, String),
    Door,
    Call(HomeCall),
}

struct HomeCall {
    what: String,
    did: String,
    admin: bool,
    trusted: bool,
}

/// After the trunk's own gate: is this device on home's list, and is it that device? Only what
/// answers with the owner's data or opens a way to it is asked; the app's pages hold none. A call the
/// trunk's gate already refused (or turned to /pair) has no device here and is not asked again.
fn home_gate(home: &crate::v1::home::Home, tokens: &TokenStore, req: &Req, np: &str, ip: IpAddr, via: &str) -> HomeGate {
    use crate::v1::home::{Verdict, COOKIE};
    let under = |d: &str| np == d || np.strip_prefix(d).is_some_and(|r| r.starts_with('/'));
    let data = ["/api", "/layer", "/rtc", "/offer", "/branch"].iter().any(|d| under(d));
    if !data || req.path == PAIR_IN_PLACE || door_artifact_exempt(&req.method, &req.path) {
        return HomeGate::Pass(None);
    }
    if np == "/api/home/door" {
        return HomeGate::Door;
    }
    let Some((did, admin)) = credential(req).and_then(|raw| tokens.signed_in(&raw, &region_of(ip))) else {
        // no good token: the paths behind this gate that check one themselves refuse it there; a
        // path nobody else checks must not pass for lack of one
        return if under("/api") && !under("/api/pair") || under("/layer") { HomeGate::Refuse(Verdict::Unknown, String::new()) } else { HomeGate::Pass(None) };
    };
    // inside the pinned channel the pass was asked at /offer; the list is asked every time
    let v = match via {
        "tunnel" if home.known(&did) => Verdict::Ok,
        "tunnel" => Verdict::Unknown,
        _ => home.verdict(&did, req.cookie(COOKIE).as_deref()),
    };
    if let Some(what) = np.strip_prefix("/api/home/") {
        return HomeGate::Call(HomeCall { what: what.into(), did, admin, trusted: v == Verdict::Ok });
    }
    match v {
        Verdict::Ok => HomeGate::Pass(Some(did)),
        v => HomeGate::Refuse(v, did),
    }
}

/// An answer of the bridge itself about home's list: never kept, and the pass as a cookie no script reads.
fn home_response(status: u16, ctype: &str, body: &str, pass: Option<&str>) -> Vec<u8> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        _ => "Service Unavailable",
    };
    let cookie = pass.map(|p| format!("Set-Cookie: {}={p}; Path=/; Max-Age=900; HttpOnly; Secure; SameSite=Strict\r\n", crate::v1::home::COOKIE)).unwrap_or_default();
    format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nX-Content-Type-Options: nosniff\r\n{cookie}Connection: close\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

/// The device credential a request carries (Bearer, else the device cookie).
fn credential(req: &Req) -> Option<String> {
    req.header("authorization").and_then(bearer).map(str::to_string).or_else(|| req.cookie("bifrost_device"))
}

/// A refusal at a gate, counted by reason and by the hint the client gets back; an event
/// carries the device (when the token is known) and the region — what the report needs to
/// follow a roam from its refusal to how it ended. Never the token.
pub(crate) fn count_deny(d: Deny, src: &str, route: &str, device: Option<&str>, region: &str) {
    meter::inc(match d {
        Deny::Missing => &MC.gate_missing,
        Deny::Invalid => &MC.gate_invalid,
        Deny::Expired => &MC.gate_expired,
        Deny::Region => &MC.gate_region,
        Deny::Revoked => &MC.gate_revoked,
    });
    meter::inc(if d.reauth() == "refresh" { &MC.gate_hint_refresh } else { &MC.gate_hint_pair });
    if d != Deny::Missing {
        meter::event(
            "deny",
            serde_json::json!({ "src": src, "why": d.why(), "hint": d.reauth(), "route": route, "device": device, "region": region }),
        );
    }
}

/// The join contract's three calls that carry their own credential (or none, for
/// the join itself) — docs/spec-join.md "Middleware": a new machine has no device
/// token, and it reaches the hub through this edge. The app's middleware lets
/// exactly these method + path shapes past its device gate; the edge mirrors it,
/// on the RAW path (canonical form only — anything encoded or dotted is gated).
///   POST ^/api/roots/join$ · GET ^/api/roots/join/[A-Za-z0-9_-]{8,64}$ ·
///   POST ^/api/roots/[a-z0-9][a-z0-9-]{0,40}/tokens$
fn join_exempt(method: &str, raw: &str) -> bool {
    let path = raw.split(['?', '#']).next().unwrap_or("");
    let Some(rest) = path.strip_prefix("/api/roots/") else { return false };
    let b64u = |s: &str| (8..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_');
    let root_id = |s: &str| {
        (1..=41).contains(&s.len())
            && !s.starts_with('-')
            && s.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    };
    match method {
        "POST" => rest == "join" || rest.strip_suffix("/tokens").is_some_and(root_id),
        "GET" => rest.strip_prefix("join/").is_some_and(b64u),
        _ => false,
    }
}

fn rewrite_head(req: &Req, ip: IpAddr, upgrade: bool, edge: bool, strip_ws_ext: bool) -> Vec<u8> {
    const DROP: &[&str] = &[
        "connection", "keep-alive", "proxy-connection", "forwarded", "x-forwarded-for",
        "x-forwarded-proto", "x-forwarded-host", "x-real-ip", "x-bifrost-peer",
        "x-middleware-subrequest", "x-bifrost-edge",
    ];
    let mut s = format!("{} {} {}\r\n", req.method, req.path, req.version);
    for (k, v) in &req.headers {
        let kl = k.to_ascii_lowercase();
        if !DROP.contains(&kl.as_str()) && !(strip_ws_ext && kl == "sec-websocket-extensions") {
            s.push_str(&format!("{k}: {v}\r\n"));
        }
    }
    s.push_str(if upgrade { "Connection: Upgrade\r\n" } else { "Connection: close\r\n" });
    s.push_str(&format!("X-Forwarded-For: {ip}\r\nX-Forwarded-Proto: https\r\n"));
    if let Some(h) = req.header("host") {
        s.push_str(&format!("X-Forwarded-Host: {h}\r\n"));
    }
    if edge {
        s.push_str(&format!("X-Bifrost-Edge: {}\r\n", edge_key()));
    }
    s.push_str("\r\n");
    s.into_bytes()
}

/// One stream's record (meter.rs): filled in as the stream goes, counted when it ends.
struct StreamRec {
    t0: Instant,
    via: &'static str,
    route: &'static str,
    target: &'static str,
    gate: &'static str,
    device: Option<String>,
    shared: Arc<StreamShared>,
}

#[derive(Default)]
struct StreamShared {
    status: std::sync::atomic::AtomicU16,
    first_us: AtomicU64,
    bytes_in: AtomicU64,
    bytes_out: AtomicU64,
}

impl StreamShared {
    /// The upstream's first bytes: its status line, and the time to them.
    fn first(&self, t0: Instant, chunk: &[u8]) {
        if self.first_us.load(Ordering::Relaxed) == 0 {
            self.first_us.store(t0.elapsed().as_micros().max(1) as u64, Ordering::Relaxed);
            if let Some(code) = status_of(chunk) {
                self.status.store(code, Ordering::Relaxed);
            }
        }
    }
}

/// The status code of an HTTP/1.x response head (`HTTP/1.1 200 …`, `HTTP/1.0 503 …`).
fn status_of(head: &[u8]) -> Option<u16> {
    let rest = head.strip_prefix(b"HTTP/1.")?;
    std::str::from_utf8(rest.get(2..5)?).ok()?.parse().ok()
}

impl StreamRec {
    fn new(via: &'static str) -> StreamRec {
        meter::inc(&MC.streams);
        if via == "tunnel" {
            meter::inc(&MC.streams_tunnel);
        }
        let n = ML.streams_now.fetch_add(1, Ordering::Relaxed) + 1;
        meter::peak(&MP.streams_open, n);
        StreamRec { t0: Instant::now(), via, route: "page", target: "app", gate: "", device: None, shared: Arc::default() }
    }

    /// An answer the bridge gave itself (refusals, 404s, the probe's 204).
    fn answered(&self, status: u16) {
        self.shared.status.store(status, Ordering::Relaxed);
        self.shared.first_us.store(self.t0.elapsed().as_micros().max(1) as u64, Ordering::Relaxed);
    }
}

impl Drop for StreamRec {
    fn drop(&mut self) {
        ML.streams_now.fetch_sub(1, Ordering::Relaxed);
        let s = &self.shared;
        let status = s.status.load(Ordering::Relaxed);
        let (bin, bout) = (s.bytes_in.load(Ordering::Relaxed), s.bytes_out.load(Ordering::Relaxed));
        let first = s.first_us.load(Ordering::Relaxed);
        meter::add(&MC.bytes_in, bin);
        meter::add(&MC.bytes_out, bout);
        meter::inc(match status {
            101 => &MC.status_101,
            200..=299 => &MC.status_2xx,
            300..=399 => &MC.status_3xx,
            400..=499 => &MC.status_4xx,
            _ => &MC.status_5xx,
        });
        if first > 0 {
            if self.via == "tunnel" { &MH.ttfb_tunnel } else { &MH.ttfb }.us(first);
        }
        let dur = self.t0.elapsed();
        if status != 101 && self.route != "api.run-events" {
            MH.dur.dur(dur); // websockets and event streams live for minutes: not a latency
        }
        if self.route == "probe" {
            return; // the test requests are their own plane
        }
        let mut ev = serde_json::json!({
            "via": self.via, "route": self.route, "target": self.target, "st": status,
            "in": bin, "out": bout, "ttfb_ms": first / 1000, "ms": dur.as_millis() as u64,
        });
        if !self.gate.is_empty() {
            ev["gate"] = self.gate.into();
        }
        if let Some(d) = &self.device {
            ev["device"] = d.clone().into();
        }
        meter::event("stream", ev);
    }
}

pub(crate) async fn serve_stream(
    cfg: Arc<DialConfig>,
    id: u32,
    open: Vec<u8>,
    rx: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    out: Frames,
) {
    serve_stream_via(cfg, id, open, rx, out, "edge").await
}

async fn serve_stream_via(
    cfg: Arc<DialConfig>,
    id: u32,
    open: Vec<u8>,
    mut rx: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    out: Frames,
    via: &'static str,
) {
    let mut rec = StreamRec::new(via);
    let reply = |rec: &StreamRec, bytes: Vec<u8>| {
        let code = status_of(&bytes).unwrap_or(0);
        rec.answered(code);
        let _ = out.send(mux(DATA, id, &bytes));
        let _ = out.send(mux(CLOSE, id, &[]));
    };
    let Some(nl) = open.iter().position(|&b| b == b'\n') else { return reply(&rec, vec![]) };
    let Some(ip) = std::str::from_utf8(&open[..nl]).ok().and_then(|s| s.parse::<IpAddr>().ok()) else {
        return reply(&rec, vec![]);
    };
    let mut req = match parse_head(&open[nl + 1..]) {
        Ok(r) => r,
        Err(e) => return reply(&rec, http_response(400, "Bad Request", "text/plain", &format!("{e}\n"))),
    };
    let p = req.path.split('?').next().unwrap_or("").to_string();
    rec.route = meter::route_class(&req.path);
    // a test request: this bridge's own (home → VPS → here) is answered at once; anyone
    // else's `/_probe` learns nothing
    if normalize_path(&req.path) == "/_probe" {
        return if req.header("x-bifrost-probe") == Some(probe_key()) {
            meter::inc(&MC.probe_answered);
            reply(&rec, b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".to_vec())
        } else {
            meter::inc(&MC.probe_refused);
            reply(&rec, http_response(404, "Not Found", "text/plain", "not here\n"))
        };
    }
    // a remote root dialing in: its stream goes to the root-link listener,
    // which authenticates by link token (first ws frame) — the /api device
    // gate is for browsers and does not apply
    let rootlink = cfg.rootlink.as_ref().filter(|_| p == "/rootlink");
    if rootlink.is_some() && req.header("upgrade").is_none_or(|u| !u.eq_ignore_ascii_case("websocket")) {
        return reply(&rec, http_response(426, "Upgrade Required", "text/plain", "/rootlink is a websocket\n"));
    }
    // the switchboard's hub end is the box's own business: never from the edge
    let np = normalize_path(&req.path);
    if np == "/_root" || np.starts_with("/_root/") || np == "/_roots" || np.starts_with("/_roots/") {
        return reply(&rec, http_response(404, "Not Found", "text/plain", "not here\n"));
    }
    // a page load the gate refuses gets the /pair page in its place (below), never a JSON line
    let mut pair_in_place = false;
    if rootlink.is_none() {
        match gate(&cfg.tokens, &req, ip) {
            Ok(true) => {
                meter::inc(&MC.gate_ok);
                rec.gate = "ok";
                rec.device = credential(&req).and_then(|raw| cfg.tokens.device_of(&raw));
            }
            Ok(false) => {}
            Err(d) => {
                rec.gate = d.why();
                let device = credential(&req).and_then(|raw| cfg.tokens.device_of(&raw));
                count_deny(d, "bridge", rec.route, device.as_deref(), &region_of(ip));
                rec.device = device;
                // a link tapped open, a new tab, the address bar: a JSON 401 there is a dead end
                // (the owner's 12-02 18:17 artifact tap read {"error":"device token required",…}
                // through this edge — the app's own rescue for it, lib/gate.ts toPair, sits behind
                // this gate and never ran). The app's rule, at this door too: the /pair page IN PLACE
                // of the address asked for — the upstream is asked for /pair, which anyone may load,
                // so nothing of the refused address reaches it or the client. /pair asks the box
                // again from inside the site (the refresh cookie rides) and loads the address again.
                if !is_navigation(&req) {
                    let body = crate::tokens::deny_body(d.why(), d.reauth());
                    return reply(&rec, http_response(401, "Unauthorized", "application/json", &body));
                }
                req.path = PAIR_IN_PLACE.to_string();
                pair_in_place = true;
            }
        }
    }
    // home's own list (v1/home.rs): the trunk's signature alone opens nothing of the owner's
    let mut home_answer = None;
    let mut home_watch = None; // a stream lives only as long as its device is on the list
    if let Some(home) = cfg.tokens.home().filter(|h| rootlink.is_none() && h.holds()) {
        match home_gate(home, &cfg.tokens, &req, &np, ip, via) {
            HomeGate::Pass(did) => home_watch = did.map(|d| (home.clone(), d)),
            HomeGate::Refuse(v, did) => {
                rec.gate = v.why();
                if is_navigation(&req) {
                    return reply(&rec, home_response(200, "text/html; charset=utf-8", HOME_DOOR, None));
                }
                let body = serde_json::json!({ "error": "home has not said yes to this device", "why": v.why(), "reauth": "home", "did": did, "nonce": home.nonce(&did) });
                return reply(&rec, home_response(401, "application/json", &body.to_string(), None));
            }
            HomeGate::Door => return reply(&rec, home_response(200, "text/html; charset=utf-8", HOME_DOOR, None)),
            HomeGate::Call(c) => home_answer = Some((home.clone(), c)),
        }
    }
    // the voice path's signaling (LiveKit /rtc): a paired device only — its
    // LiveKit JWT alone is not enough over the edge — and the stream stays
    // accountable to that device: revoked (or the kill epoch moves) = cut
    let livekit = cfg.livekit.as_ref().filter(|_| rootlink.is_none() && (p.as_str() == "/rtc" || p.starts_with("/rtc/")));
    let voice_grant = match livekit {
        None => None,
        Some(_) => {
            let raw = req.header("authorization").and_then(bearer).map(str::to_string).or_else(|| req.cookie("bifrost_device")).unwrap_or_default();
            match cfg.tokens.check(&raw, &region_of(ip)) {
                Ok(g) => Some((g, cfg.tokens.kill_epoch())),
                Err(d) => {
                    count_deny(d, "bridge", rec.route, cfg.tokens.device_of(&raw).as_deref(), &region_of(ip));
                    let body = crate::tokens::deny_body(d.why(), d.reauth());
                    return reply(&rec, http_response(401, "Unauthorized", "application/json", &body));
                }
            }
        }
    };
    // one request per connection: only the declared body passes (no pipelined
    // request can ride past the gate); chunked request bodies are refused
    if req.header("transfer-encoding").is_some() {
        return reply(&rec, http_response(411, "Length Required", "text/plain", "chunked request bodies are not proxied\n"));
    }
    let lens: Vec<&str> = req.headers.iter().filter(|(k, _)| k.eq_ignore_ascii_case("content-length")).map(|(_, v)| v.as_str()).collect();
    if lens.len() > 1 && lens.iter().any(|l| *l != lens[0]) {
        return reply(&rec, http_response(400, "Bad Request", "text/plain", "conflicting content-length\n"));
    }
    let Ok(mut budget) = lens.first().map(|l| l.parse::<u64>()).unwrap_or(Ok(0)) else {
        return reply(&rec, http_response(400, "Bad Request", "text/plain", "bad content-length\n"));
    };
    if let Some((home, c)) = home_answer {
        if budget > crate::v1::home::MAX_BODY as u64 {
            return reply(&rec, http_response(413, "Payload Too Large", "text/plain", "too much\n"));
        }
        let mut body: Vec<u8> = vec![];
        while (body.len() as u64) < budget {
            match timeout(Duration::from_secs(15), rx.recv()).await {
                Ok(Some(Some(b))) => body.extend_from_slice(&b),
                _ => return reply(&rec, http_response(400, "Bad Request", "text/plain", "the body never came\n")),
            }
        }
        body.truncate(budget as usize);
        let a = home.handle(&req.method, &c.what, &c.did, c.admin, c.trusted, &body);
        return reply(&rec, home_response(a.status, "application/json", &a.body.to_string(), a.pass.as_deref()));
    }
    let upgrade = req.header("upgrade").is_some();
    // a phone naming a root: the bridge's own /branch (it authenticates the
    // device token itself, in the region of the address the ap saw)
    // …and the pinned channel's signaling: POST /offer (its answer carries the DTLS fingerprint
    // the phone pinned from the QR — an edge that swaps it is refused by the phone) + /identity
    let branch = cfg
        .branch
        .as_ref()
        .filter(|_| rootlink.is_none() && matches!(p.as_str(), "/branch" | "/offer" | "/identity"));
    let target = match (rootlink, livekit) {
        (Some(rl), _) => rl.clone(),
        (None, _) if branch.is_some() => branch.cloned().unwrap_or_default(),
        (None, Some(lk)) => lk.clone(),
        _ => cfg.upstream.clone(),
    };
    rec.target = match (rootlink, livekit) {
        (Some(_), _) => "rootlink",
        (None, _) if branch.is_some() => "bridge",
        (None, Some(_)) => "livekit",
        _ => "app",
    };
    let t_up = Instant::now();
    let up = match TcpStream::connect(&target).await {
        Ok(s) => s,
        Err(e) => {
            meter::inc(&MC.up_connect_fail);
            return reply(&rec, http_response(502, "Bad Gateway", "text/plain", &format!("bifrost: upstream {target}: {e}\n")));
        }
    };
    MH.up_connect.since(t_up);
    let _ = up.set_nodelay(true);
    let (mut ur, mut uw) = up.into_split();
    // spec §5.7: strip Sec-WebSocket-Extensions on /rtc so LiveKit never negotiates compression
    // and every SDP `a=ice-ufrag:` is plain ASCII in the WebSocket frame payload
    if uw.write_all(&rewrite_head(&req, ip, upgrade, branch.is_some(), livekit.is_some())).await.is_err() {
        return reply(&rec, vec![]);
    }
    let (switched_tx, mut switched) = watch::channel(false);
    let out2 = out.clone();
    let (shared, t0) = (rec.shared.clone(), rec.t0);
    let rtc_link = livekit
        .and_then(|_| cfg.trunk_link.as_ref())
        .and_then(|c| c.get().cloned());
    let pump = if let Some(link) = rtc_link {
        tokio::spawn(pump_livekit_rtc(ur, out2, id, switched_tx, shared, t0, link))
    } else {
        tokio::spawn(async move {
            let mut buf = vec![0u8; 16384];
            let mut first = true;
            // the /pair page in place: its head is held until whole, then sent as never-to-keep
            let mut held: Option<Vec<u8>> = pair_in_place.then(Vec::new);
            loop {
                match ur.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        shared.first(t0, &buf[..n]);
                        shared.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                        if first && buf[..n].starts_with(b"HTTP/1.1 101") {
                            let _ = switched_tx.send(true);
                        }
                        first = false;
                        let fixed = if let Some(h) = held.as_mut() {
                            h.extend_from_slice(&buf[..n]);
                            match h.windows(4).position(|w| w == b"\r\n\r\n") {
                                Some(e) => {
                                    let mut v = no_store_head(&h[..e + 4]);
                                    v.extend_from_slice(&h[e + 4..]);
                                    Some(v)
                                }
                                None if h.len() > MAX_HEAD => Some(std::mem::take(h)),
                                None => continue,
                            }
                        } else {
                            None
                        };
                        if fixed.is_some() {
                            held = None;
                        }
                        if out2.send(mux(DATA, id, fixed.as_deref().unwrap_or(&buf[..n]))).is_err() {
                            break;
                        }
                    }
                }
            }
            if let Some(h) = held.filter(|h| !h.is_empty()) {
                let _ = out2.send(mux(DATA, id, &h));
            }
            let _ = out2.send(mux(CLOSE, id, &[]));
        })
    };
    let mut recheck = tokio::time::interval(Duration::from_millis(500));
    loop {
        let chunk = tokio::select! {
            m = rx.recv() => match m {
                Some(Some(c)) => c,
                _ => break,
            },
            _ = recheck.tick(), if voice_grant.is_some() || home_watch.is_some() => {
                if home_watch.as_ref().is_some_and(|(h, d)| !h.known(d)) {
                    let _ = out.send(mux(CLOSE, id, &[]));
                    break;
                }
                let Some((g, epoch)) = voice_grant.as_ref() else { continue };
                if !cfg.tokens.device_live(&g.device) || cfg.tokens.kill_epoch() != *epoch {
                    eprintln!("  ap: /rtc of device {} severed — revoked", g.device);
                    let _ = out.send(mux(CLOSE, id, &[]));
                    break;
                }
                continue;
            }
        };
        let mut take = chunk.len();
        if !*switched.borrow() {
            if budget == 0 && upgrade {
                // the client speaks first after an upgrade: wait for the 101
                if !matches!(timeout(Duration::from_secs(15), switched.wait_for(|v| *v)).await, Ok(Ok(_))) {
                    break;
                }
            } else {
                take = take.min(budget as usize);
                budget -= take as u64;
            }
        }
        if take > 0 && uw.write_all(&chunk[..take]).await.is_err() {
            break;
        }
        rec.shared.bytes_in.fetch_add(take as u64, Ordering::Relaxed);
    }
    let _ = uw.shutdown().await;
    pump.abort();
}

/// Spec §5.7: LiveKit→phone `/rtc` pump for v1 trunks (used on BOTH the plain trunk path and
/// the pinned channel's `tun` mux). Reads complete RFC 6455 messages from LiveKit, extracts any
/// new `a=ice-ufrag:` values, waits up to 500 ms for the trunk's `ice.ack` BEFORE forwarding the
/// frame carrying the SDP, and releases all ufrags owned by this socket on close/abort.
async fn pump_livekit_rtc(
    mut ur: tokio::net::tcp::OwnedReadHalf,
    out: Frames,
    id: u32,
    switched_tx: watch::Sender<bool>,
    shared: Arc<StreamShared>,
    t0: Instant,
    link: Arc<crate::v1::link::Link>,
) {
    struct RtcRelease(Arc<crate::v1::link::Link>, u64);
    impl Drop for RtcRelease {
        fn drop(&mut self) {
            self.0.release_rtc(self.1);
        }
    }
    let stream_id = link.next_rtc_stream_id();
    let _guard = RtcRelease(link.clone(), stream_id);

    let send_chunked = |data: &[u8]| -> bool {
        for c in data.chunks(16384) {
            if out.send(mux(DATA, id, c)).is_err() {
                return false;
            }
        }
        true
    };

    // 1. Read HTTP response head up to \r\n\r\n
    let mut pending = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];
    let head_end = loop {
        if let Some(p) = pending.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
        if pending.len() > MAX_HEAD {
            let _ = send_chunked(&pending);
            let _ = out.send(mux(CLOSE, id, &[]));
            return;
        }
        match ur.read(&mut tmp).await {
            Ok(0) | Err(_) => {
                if !pending.is_empty() {
                    let _ = send_chunked(&pending);
                }
                let _ = out.send(mux(CLOSE, id, &[]));
                return;
            }
            Ok(n) => {
                shared.first(t0, &tmp[..n]);
                shared.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                pending.extend_from_slice(&tmp[..n]);
            }
        }
    };
    let head: Vec<u8> = pending.drain(..head_end).collect();
    let is_101 = head.starts_with(b"HTTP/1.1 101");
    if is_101 {
        let _ = switched_tx.send(true);
    }
    if !send_chunked(&head) {
        let _ = out.send(mux(CLOSE, id, &[]));
        return;
    }
    if !is_101 {
        if !pending.is_empty() && !send_chunked(&pending) {
            let _ = out.send(mux(CLOSE, id, &[]));
            return;
        }
        let mut buf = vec![0u8; 16384];
        while let Ok(n) = ur.read(&mut buf).await {
            if n == 0 {
                break;
            }
            shared.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
            if !send_chunked(&buf[..n]) {
                break;
            }
        }
        let _ = out.send(mux(CLOSE, id, &[]));
        return;
    }

    // 2. WebSocket frame mode: inspect server→phone data messages for `a=ice-ufrag:`
    const MAX_RTC_FRAME: usize = 4 << 20;
    let mut seen: HashSet<String> = HashSet::new();
    let mut msg_frames: Vec<Vec<u8>> = Vec::new();
    let mut msg_payload: Vec<u8> = Vec::new();

    'ws: loop {
        // Need at least 2 bytes for the RFC 6455 header
        while pending.len() < 2 {
            match ur.read(&mut tmp).await {
                Ok(0) | Err(_) => break 'ws,
                Ok(n) => {
                    shared.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                    pending.extend_from_slice(&tmp[..n]);
                }
            }
        }
        let b0 = pending[0];
        let b1 = pending[1];
        let fin = (b0 & 0x80) != 0;
        let op = b0 & 0x0F;
        let masked = (b1 & 0x80) != 0;
        let len7 = (b1 & 0x7F) as usize;
        let ext_len = match len7 {
            126 => 2,
            127 => 8,
            _ => 0,
        };
        let hdr_len = 2 + ext_len + if masked { 4 } else { 0 };
        while pending.len() < hdr_len {
            match ur.read(&mut tmp).await {
                Ok(0) | Err(_) => break 'ws,
                Ok(n) => {
                    shared.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                    pending.extend_from_slice(&tmp[..n]);
                }
            }
        }
        let payload_len: usize = match len7 {
            126 => u16::from_be_bytes([pending[2], pending[3]]) as usize,
            127 => {
                let n = u64::from_be_bytes(pending[2..10].try_into().unwrap());
                if n > MAX_RTC_FRAME as u64 {
                    break 'ws;
                }
                n as usize
            }
            n => n,
        };
        if payload_len > MAX_RTC_FRAME {
            break 'ws;
        }
        let total = hdr_len + payload_len;
        while pending.len() < total {
            let mut buf = vec![0u8; (total - pending.len()).min(16384)];
            match ur.read(&mut buf).await {
                Ok(0) | Err(_) => break 'ws,
                Ok(n) => {
                    shared.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                    pending.extend_from_slice(&buf[..n]);
                }
            }
        }
        let raw_frame: Vec<u8> = pending.drain(..total).collect();
        // Control frames (ping/pong/close) may interleave fragmented data frames: forward at once
        if op >= 0x8 {
            if !send_chunked(&raw_frame) {
                break 'ws;
            }
            continue;
        }
        let mut payload = raw_frame[hdr_len..].to_vec();
        if masked {
            let mask = &raw_frame[hdr_len - 4..hdr_len];
            for (i, b) in payload.iter_mut().enumerate() {
                *b ^= mask[i & 3];
            }
        }
        msg_frames.push(raw_frame);
        msg_payload.extend_from_slice(&payload);
        if fin {
            let ufrags: Vec<String> = crate::v1::link::extract_sdp_ufrags(&msg_payload)
                .into_iter()
                .filter(|u| seen.insert(u.clone()))
                .collect();
            if !ufrags.is_empty() {
                let t = Instant::now();
                let acked = link.register_rtc_wait(stream_id, &ufrags, crate::v1::link::ICE_ACK_WAIT).await;
                // one line per LiveKit SDP (join, ICE restart): what the trunk now routes to this root
                eprintln!(
                    "  rtc: LiveKit ufrag {} registered with the trunk — {} in {} ms (/rtc #{stream_id})",
                    ufrags.join(","),
                    if acked { "acked" } else { "NO ack, forwarded anyway (ice.reg_timeout)" },
                    t.elapsed().as_millis()
                );
            }
            for f in msg_frames.drain(..) {
                if !send_chunked(&f) {
                    break 'ws;
                }
            }
            msg_payload.clear();
        }
    }
    for f in msg_frames {
        let _ = send_chunked(&f);
    }
    if !pending.is_empty() {
        let _ = send_chunked(&pending);
    }
    let _ = out.send(mux(CLOSE, id, &[]));
}

/// One HTTP stream over the PINNED channel (the phone's tunnel, bridge.rs):
/// the same law as an edge stream — the device gate, one request per stream,
/// websocket upgrades passed through, LiveKit /rtc device-gated — with the
/// client address and the device credential the bridge bound at /offer
/// (the page cannot read its HttpOnly cookie; it never needs to). A request
/// that names its own Authorization keeps it (and gets no cookie).
pub(crate) async fn tunnel_stream(
    cfg: Arc<DialConfig>,
    id: u32,
    ip: IpAddr,
    head: Vec<u8>,
    bearer: String,
    rx: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    out: Frames,
) {
    let path = parse_head(&head).map(|r| r.path).unwrap_or_default();
    let np = normalize_path(&path);
    if np == "/rootlink" || np == "/offer" || np.starts_with("/_root") {
        let _ = out.send(mux(DATA, id, &http_response(404, "Not Found", "text/plain", "not over the pinned channel\n")));
        let _ = out.send(mux(CLOSE, id, &[]));
        return;
    }
    // the credential rides as the device cookie (what the edge sees from a browser): never
    // Authorization, which LiveKit's /rtc would read as its own join token
    let mut h = head;
    let lower = String::from_utf8_lossy(&h).to_ascii_lowercase();
    if !lower.contains("\r\ncookie:") && !lower.contains("\r\nauthorization:") && !bearer.is_empty() {
        if let Some(eol) = h.windows(2).position(|w| w == b"\r\n") {
            let line = format!("Cookie: bifrost_device={bearer}\r\n");
            h.splice(eol + 2..eol + 2, line.into_bytes());
        }
    }
    let mut open = format!("{ip}\n").into_bytes();
    open.extend_from_slice(&h);
    serve_stream_via(cfg, id, open, rx, out, "tunnel").await
}

/// A raw forward on the bridge: only targets named in bridge.toml [ap.tcp].
pub(crate) async fn serve_raw(
    cfg: Arc<DialConfig>,
    id: u32,
    open: Vec<u8>,
    mut rx: mpsc::UnboundedReceiver<Option<Vec<u8>>>,
    out: Frames,
) {
    let name = open.split(|&b| b == b'\n').nth(1).and_then(|n| std::str::from_utf8(n).ok()).unwrap_or("");
    let mut target = cfg.tcp.get(name).cloned();
    // ICE-TCP: the bridge's own peer, or LiveKit? The first RFC 4571 frame (a
    // binding request) names the receiver's ufrag.
    let mut first = vec![];
    if let Some(d) = cfg.ice_demux.as_ref().filter(|d| d.name == name) {
        let whole = |b: &[u8]| b.len() >= 2 && b.len() >= 2 + u16::from_be_bytes([b[0], b[1]]) as usize;
        while !whole(&first) {
            match timeout(Duration::from_secs(10), rx.recv()).await {
                Ok(Some(Some(chunk))) => first.extend_from_slice(&chunk),
                _ => {
                    let _ = out.send(mux(CLOSE, id, &[]));
                    return;
                }
            }
        }
        let n = u16::from_be_bytes([first[0], first[1]]) as usize;
        if let Some(uf) = stun_receiver_ufrag(&first[2..2 + n]) {
            if d.ufrags.lock().unwrap().contains(&uf) {
                target = Some(d.bridge.to_string());
            }
        }
    }
    let up = match target {
        Some(target) => TcpStream::connect(target).await.ok(),
        None => None,
    };
    let Some(up) = up else {
        let _ = out.send(mux(CLOSE, id, &[]));
        return;
    };
    let _ = up.set_nodelay(true);
    let (mut ur, mut uw) = up.into_split();
    if !first.is_empty() && uw.write_all(&first).await.is_err() {
        let _ = out.send(mux(CLOSE, id, &[]));
        return;
    }
    let out2 = out.clone();
    let pump = tokio::spawn(async move {
        let mut buf = vec![0u8; 16384];
        while let Ok(n) = ur.read(&mut buf).await {
            if n == 0 || out2.send(mux(DATA, id, &buf[..n])).is_err() {
                break;
            }
        }
        let _ = out2.send(mux(CLOSE, id, &[]));
    });
    while let Some(Some(chunk)) = rx.recv().await {
        if uw.write_all(&chunk).await.is_err() {
            break;
        }
    }
    let _ = uw.shutdown().await;
    pump.abort();
}

// ---- selftest: the whole chain in one process --------------------------------------------

#[cfg(feature = "bridge")]
pub fn selftest() -> Result<String, String> {
    let dir = std::env::temp_dir().join(format!("bifrost-ap-{}", std::process::id()));
    let dir_s = dir.to_string_lossy().to_string();
    let (cert, key, pin) = self_signed(&dir_s, vec!["localhost".into(), "127.0.0.1".into()])?;
    if pin_of_pem(&cert)? != pin {
        return Err("pin of the PEM file differs from the generated cert's".into());
    }
    let (bridge_tok, bridge_hash) = new_token();
    let (ap_addr, ap_pin) = start_background(ApConfig {
        listen: "127.0.0.1:0".into(),
        cert_path: cert,
        key_path: key,
        bridge_token_sha256: bridge_hash,
        channel_path: "/ap".into(),
        hsts: "max-age=31536000".into(),
        proxy_protocol: false,
        tcp: vec![],
        ice: Some("livekit-ice".into()),
    })?;
    if ap_pin != pin {
        return Err("ap announces a different pin".into());
    }

    // the upstream stand-in: echoes what it was sent; upgrades become a raw echo
    let upstream = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let up_addr = upstream.local_addr().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        for s in upstream.incoming().flatten() {
            std::thread::spawn(move || stub_upstream(s));
        }
    });
    // the root-link listener stand-in: a marked 101, then a raw echo
    let rl = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let rl_addr = rl.local_addr().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        for s in rl.incoming().flatten() {
            std::thread::spawn(move || stub_rootlink(s));
        }
    });

    // the ICE-TCP endpoint stand-in (LiveKit's tcp port): a raw echo
    let ice = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let ice_addr = ice.local_addr().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        for mut s in ice.incoming().flatten() {
            std::thread::spawn(move || {
                use std::io::{Read, Write};
                let mut chunk = [0u8; 8192];
                while let Ok(n) = s.read(&mut chunk) {
                    if n == 0 || s.write_all(&chunk[..n]).is_err() {
                        break;
                    }
                }
            });
        }
    });

    // the bridge's own ICE-TCP listener stand-in: answers "BRIDGE" (the demux picked it)
    let bice = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let bice_addr = bice.local_addr().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        for mut s in bice.incoming().flatten() {
            use std::io::{Read, Write};
            let mut b = [0u8; 4096];
            let _ = s.read(&mut b);
            let _ = s.write_all(b"BRIDGE");
        }
    });
    let ufrags: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::from(["boxufrag".to_string()])));

    // device registry: one loopback-region token (the region curl on this box has)
    let dev_tok = "dev-token-0123456789abcdef";
    let reg = serde_json::json!({ "version": 2, "killEpoch": 0, "devices": [
        { "id": "phone-1", "revoked": false, "access": [
            { "hash": hash_token(dev_tok), "exp": crate::tokens::now_ms() + 3_600_000, "region": "loopback" } ] } ] });
    let reg_path = dir.join("devices.json");
    std::fs::write(&reg_path, reg.to_string()).map_err(|e| e.to_string())?;

    // a bridge with the WRONG token is refused; with a wrong pin it never connects
    let url = format!("wss://127.0.0.1:{}/ap", ap_addr.port());
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| e.to_string())?;
    let mk = |pin: &str, token: &str| {
        Arc::new(DialConfig {
            url: url.clone(),
            pin: pin.into(),
            token: token.into(),
            upstream: up_addr.to_string(),
            livekit: Some(up_addr.to_string()),
            tcp: HashMap::from([("livekit-ice".to_string(), ice_addr.to_string())]),
            rootlink: Some(rl_addr.to_string()),
            branch: Some(up_addr.to_string()),
            tokens: Arc::new(TokenStore::open(&reg_path)),
            ice_demux: Some(IceDemux { name: "livekit-ice".into(), bridge: bice_addr, ufrags: ufrags.clone() }),
            trunk_link: None,
        })
    };
    let bad_tok = rt.block_on(async { timeout(Duration::from_secs(5), dial_once(&mk(&pin, "not-the-pairing-token-000"))).await });
    match bad_tok {
        Ok(Err(e)) if e.contains("401") => {}
        other => return Err(format!("wrong pairing token was not refused: {other:?}")),
    }
    let wrong_pin = "sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF";
    let bad_pin = rt.block_on(async { timeout(Duration::from_secs(5), dial_once(&mk(wrong_pin, &bridge_tok))).await });
    match bad_pin {
        Ok(Err(e)) if e.contains("tls") => {}
        other => return Err(format!("wrong pin was not refused: {other:?}")),
    }

    // the real bridge
    let good = mk(&pin, &bridge_tok);
    std::thread::spawn(move || {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio");
        rt.block_on(dial_forever(good));
    });

    let client = |raw_req: Vec<u8>, follow: Option<Vec<u8>>| -> Result<Vec<u8>, String> {
        rt.block_on(async {
            let tcp = TcpStream::connect(ap_addr).await.map_err(|e| e.to_string())?;
            let mut tls = pinned_client(&pin)?
                .connect(ServerName::try_from("localhost").unwrap(), tcp)
                .await
                .map_err(|e| e.to_string())?;
            tls.write_all(&raw_req).await.map_err(|e| e.to_string())?;
            let mut got = vec![];
            if let Some(f) = follow {
                // websocket-style: wait for the 101, then speak
                let (h, rest) = read_head(&mut tls).await.map_err(|e| e.to_string())?.ok_or("closed before 101")?;
                got.extend_from_slice(&h);
                got.extend_from_slice(&rest);
                tls.write_all(&f).await.map_err(|e| e.to_string())?;
                let mut buf = vec![0u8; f.len()];
                let have = rest.len().min(f.len());
                buf[..have].copy_from_slice(&rest[..have]);
                timeout(Duration::from_secs(5), tls.read_exact(&mut buf[have..]))
                    .await
                    .map_err(|_| "echo timeout")?
                    .map_err(|e| e.to_string())?;
                got.extend_from_slice(&buf[have..]);
                return Ok(got);
            }
            timeout(Duration::from_secs(5), tls.read_to_end(&mut got))
                .await
                .map_err(|_| "response timeout".to_string())?
                .ok();
            Ok(got)
        })
    };

    // wait for the registration
    let t0 = Instant::now();
    loop {
        let r = client(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n".to_vec(), None)?;
        if !r.starts_with(b"HTTP/1.1 503") {
            break;
        }
        if t0.elapsed() > Duration::from_secs(8) {
            return Err("bridge never registered".into());
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    let text = |b: &[u8]| String::from_utf8_lossy(b).to_string();
    // 1. shell page: answered through the chain, HSTS stamped, client XFF replaced by the real peer
    let r = text(&client(b"GET /?x=1 HTTP/1.1\r\nHost: localhost\r\nX-Forwarded-For: 6.6.6.6\r\nX-Bifrost-Peer: 6.6.6.6\r\n\r\n".to_vec(), None)?);
    if !r.starts_with("HTTP/1.1 200") || !r.contains("Strict-Transport-Security: max-age=31536000") {
        return Err(format!("GET / through the chain: {r}"));
    }
    if !r.contains("xff=127.0.0.1;") || r.contains("6.6.6.6") || !r.contains("path=/?x=1;") {
        return Err(format!("forwarded-for not rewritten to the real peer: {r}"));
    }
    // 2. gate: /api without a token → 401 from the bridge (never reaches the upstream)
    let r = text(&client(b"GET /api/sessions HTTP/1.1\r\nHost: localhost\r\n\r\n".to_vec(), None)?);
    if !r.starts_with("HTTP/1.1 401") || !r.contains("\"why\":\"missing\"") {
        return Err(format!("uncredentialed /api not refused: {r}"));
    }
    for sneaky in ["/x/../api/sessions", "//api/sessions", "/%61pi/sessions", "/%2561pi/sessions", "/API/sessions",
                   "/api/pair/../sessions", "/api/pair/%2e%2e/sessions", "/api/pair/..%5csessions", "/./api"] {
        let r = text(&client(format!("GET {sneaky} HTTP/1.1\r\nHost: localhost\r\n\r\n").into_bytes(), None)?);
        if !r.starts_with("HTTP/1.1 401") {
            return Err(format!("gate bypass via {sneaky}: {}", r.lines().next().unwrap_or("")));
        }
    }
    // the join contract's own-credential calls pass (exact shapes), nothing next to them does
    for (m, p) in [("POST", "/api/roots/join"), ("GET", "/api/roots/join/AbCd_-1234xyz"), ("POST", "/api/roots/mac-studio/tokens")] {
        let r = text(&client(format!("{m} {p} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n").into_bytes(), None)?);
        if !r.starts_with("HTTP/1.1 200") || !r.contains(&format!("path={p};")) {
            return Err(format!("join contract call {m} {p} gated at the edge: {}", r.lines().next().unwrap_or("")));
        }
    }
    for (m, p) in [("GET", "/api/roots"), ("GET", "/api/roots/join"), ("POST", "/api/roots/join/AbCd_-1234xyz/approve"),
                   ("GET", "/api/roots/join/AbCd_-1234xyz/view"), ("GET", "/api/roots/join/..%2f..%2fsessions"),
                   ("POST", "/api/roots/../sessions/tokens"), ("POST", "/api/roots/%6aoin"), ("POST", "/api/roots/-x/tokens"),
                   ("DELETE", "/api/roots/join")] {
        let r = text(&client(format!("{m} {p} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n").into_bytes(), None)?);
        if !r.starts_with("HTTP/1.1 401") {
            return Err(format!("gate bypass via {m} {p}: {}", r.lines().next().unwrap_or("")));
        }
    }
    let r = text(&client(b"GET /api/sessions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer wrong-token-0123456789\r\n\r\n".to_vec(), None)?);
    if !r.starts_with("HTTP/1.1 401") || !r.contains("\"why\":\"invalid\"") {
        return Err(format!("bad token not refused: {r}"));
    }
    // 3. device token (Bearer and cookie) passes; /api/pair needs none
    let r = text(&client(format!("GET /api/sessions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {dev_tok}\r\n\r\n").into_bytes(), None)?);
    if !r.starts_with("HTTP/1.1 200") || !r.contains("path=/api/sessions;") {
        return Err(format!("device-token'd request did not pass: {r}"));
    }
    let r = text(&client(format!("GET /api/x HTTP/1.1\r\nHost: localhost\r\nCookie: a=b; bifrost_device={dev_tok}\r\n\r\n").into_bytes(), None)?);
    if !r.starts_with("HTTP/1.1 200") {
        return Err(format!("cookie device token did not pass: {r}"));
    }
    let r = text(&client(b"POST /api/pair/redeem HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n".to_vec(), None)?);
    if !r.starts_with("HTTP/1.1 200") {
        return Err(format!("/api/pair was gated: {r}"));
    }
    // 4. POST body byte-exact; a pipelined request smuggled behind it never reaches the upstream
    let body: String = (0..5000).map(|i| char::from(b'a' + (i % 26) as u8)).collect();
    let mut req = format!("POST /echo HTTP/1.1\r\nHost: localhost\r\nContent-Length: {}\r\n\r\n{body}", body.len()).into_bytes();
    req.extend_from_slice(b"GET /api/sessions HTTP/1.1\r\nHost: localhost\r\n\r\n");
    let r = text(&client(req, None)?);
    if !r.contains(&format!("body={body};")) || r.contains("smuggled") {
        return Err(format!("POST body / smuggling guard: {}", &r[..r.len().min(300)]));
    }
    // 5. websocket upgrade through the chain: 101 then bytes echo byte-exact
    let probe: Vec<u8> = (0..=255u8).cycle().take(3000).collect();
    let r = client(
        b"GET /api/run-events HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer dev-token-0123456789abcdef\r\n\r\n".to_vec(),
        Some(probe.clone()),
    )?;
    if !r.starts_with(b"HTTP/1.1 101") || !r.ends_with(&probe) {
        return Err(format!("websocket passthrough failed: {}", text(&r[..r.len().min(200)])));
    }
    // 6. /rootlink: a remote root's websocket reaches the root-link listener
    // (no device token — the link token authenticates there), never the app
    let r = client(
        b"GET /rootlink HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n".to_vec(),
        Some(probe.clone()),
    )?;
    if !r.starts_with(b"HTTP/1.1 101") || !text(&r).contains("X-Stub: rootlink") || !r.ends_with(&probe) {
        return Err(format!("/rootlink did not reach the root-link listener: {}", text(&r[..r.len().min(200)])));
    }
    let r = text(&client(b"GET /rootlink HTTP/1.1\r\nHost: localhost\r\n\r\n".to_vec(), None)?);
    if !r.starts_with("HTTP/1.1 426") {
        return Err(format!("plain GET /rootlink not refused: {}", r.lines().next().unwrap_or("")));
    }
    for p in ["/_root/mac/root", "/%5froot/mac/root", "/x/../_root/mac", "/_roots", "/_roots?x=1", "/%5froots"] {
        let r = text(&client(format!("GET {p} HTTP/1.1\r\nHost: localhost\r\n\r\n").into_bytes(), None)?);
        if !r.starts_with("HTTP/1.1 404") {
            return Err(format!("{p} reached past the edge: {}", r.lines().next().unwrap_or("")));
        }
    }
    // 7. /branch: the bridge's own listener, with the edge key vouching for the
    // real address; a client-sent X-Bifrost-Edge never crosses (anywhere)
    let r = text(&client(b"POST /branch HTTP/1.1\r\nHost: localhost\r\nX-Bifrost-Edge: forged\r\nContent-Length: 2\r\n\r\n{}".to_vec(), None)?);
    if !r.starts_with("HTTP/1.1 200") || !r.contains("path=/branch;") || !r.contains("edge=ok;") || !r.contains("xff=127.0.0.1;") {
        return Err(format!("/branch did not reach the bridge with the edge key: {r}"));
    }
    let r = text(&client(b"GET / HTTP/1.1\r\nHost: localhost\r\nX-Bifrost-Edge: forged\r\n\r\n".to_vec(), None)?);
    if !r.contains("edge=;") {
        return Err(format!("a client-sent X-Bifrost-Edge crossed the edge: {r}"));
    }
    // 8. ICE over TCP on the ap's own TLS port: an RFC 4571-framed STUN binding
    // request (then DTLS-looking bytes) is not TLS — it rides the raw
    // `livekit-ice` forward to the bridge's mapped target, byte-exact both ways
    let mut stun = vec![0x00, 0x01, 0x00, 0x08, 0x21, 0x12, 0xA4, 0x42];
    stun.extend_from_slice(&[7u8; 12]);
    stun.extend_from_slice(&[0x00, 0x06, 0x00, 0x04, b'a', b'b', b':', b'c']); // USERNAME "ab:c"
    let mut framed = (stun.len() as u16).to_be_bytes().to_vec();
    framed.extend_from_slice(&stun);
    if !is_framed_stun(&framed) || is_framed_stun(&stun) || is_framed_stun(b"\x16\x03\x01\x00\x05\x01\x00\x00\x01\x00") {
        return Err("is_framed_stun misclassifies".into());
    }
    framed.extend_from_slice(&[0x00, 0x05, 0x16, 0xfe, 0xfd, 0x00, 0x00]); // a framed DTLS-ish record
    let echoed = rt.block_on(async {
        let mut tcp = TcpStream::connect(ap_addr).await.map_err(|e| e.to_string())?;
        tcp.write_all(&framed).await.map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; framed.len()];
        timeout(Duration::from_secs(5), tcp.read_exact(&mut buf)).await.map_err(|_| "ice echo timeout".to_string())?.map_err(|e| e.to_string())?;
        Ok::<_, String>(buf)
    })?;
    if echoed != framed {
        return Err("ICE-TCP framed STUN did not ride the raw forward byte-exact".into());
    }
    // 8b. the same forward, a binding request for the BRIDGE's own peer (its ufrag registered):
    // the demux hands it to the bridge's listener instead of LiveKit's
    let mut ours = vec![0x00, 0x01, 0x00, 0x14, 0x21, 0x12, 0xA4, 0x42];
    ours.extend_from_slice(&[9u8; 12]);
    ours.extend_from_slice(&[0x00, 0x06, 0x00, 0x0e]);
    ours.extend_from_slice(b"boxufrag:phone\0\0"); // 14 bytes + 2 padding
    if stun_receiver_ufrag(&ours).as_deref() != Some("boxufrag") {
        return Err(format!("stun_receiver_ufrag: {:?}", stun_receiver_ufrag(&ours)));
    }
    let mut framed2 = (ours.len() as u16).to_be_bytes().to_vec();
    framed2.extend_from_slice(&ours);
    let got = rt.block_on(async {
        let mut tcp = TcpStream::connect(ap_addr).await.map_err(|e| e.to_string())?;
        tcp.write_all(&framed2).await.map_err(|e| e.to_string())?;
        let mut b = [0u8; 6];
        timeout(Duration::from_secs(5), tcp.read_exact(&mut b)).await.map_err(|_| "demux timeout".to_string())?.map_err(|e| e.to_string())?;
        Ok::<_, String>(b)
    })?;
    if &got != b"BRIDGE" {
        return Err("ICE-TCP for the bridge's own ufrag did not reach the bridge".into());
    }
    // 8c. the pinned channel's tunnel (bridge.rs "tun" streams): the bridge-bound credential
    // rides as the device cookie (the gate admits it), /rootlink and /offer never ride it
    let tun = |head: &str, bearer: &str| -> Result<String, String> {
        let cfg = mk(&pin, &bridge_tok);
        rt.block_on(async {
            let (_tx, rx) = mpsc::unbounded_channel::<Option<Vec<u8>>>();
            let (otx, mut orx) = mpsc::unbounded_channel::<(u8, Vec<u8>)>();
            tokio::spawn(tunnel_stream(cfg, 7, "127.0.0.1".parse().unwrap(), head.as_bytes().to_vec(), bearer.into(), rx, otx));
            let mut got = vec![];
            while let Ok(Some((_, m))) = timeout(Duration::from_secs(5), orx.recv()).await {
                let Some((kind, _, body)) = unmux(&m) else { break };
                if kind == CLOSE {
                    break;
                }
                got.extend_from_slice(body);
            }
            Ok(String::from_utf8_lossy(&got).to_string())
        })
    };
    let r = tun("GET /api/sessions HTTP/1.1\r\nHost: localhost\r\n\r\n", dev_tok)?;
    if !r.starts_with("HTTP/1.1 200") || !r.contains("path=/api/sessions;") || !r.contains("xff=127.0.0.1;") {
        return Err(format!("tunnel request with the bound credential: {r}"));
    }
    let r = tun("GET /api/sessions HTTP/1.1\r\nHost: localhost\r\n\r\n", "")?;
    if !r.starts_with("HTTP/1.1 401") {
        return Err(format!("tunnel request without a credential passed the gate: {}", r.lines().next().unwrap_or("")));
    }
    for p in ["/rootlink", "/offer", "/_roots"] {
        let r = tun(&format!("GET {p} HTTP/1.1\r\nHost: localhost\r\n\r\n"), dev_tok)?;
        if !r.starts_with("HTTP/1.1 404") {
            return Err(format!("{p} rode the pinned tunnel: {}", r.lines().next().unwrap_or("")));
        }
    }
    // 9. LiveKit signaling /rtc: a paired device only, and cut when it is revoked
    let ws = |auth: &str| format!("GET /rtc/v1?access_token=x HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n{auth}\r\n").into_bytes();
    let r = text(&client(ws(""), None)?);
    if !r.starts_with("HTTP/1.1 401") || !r.contains("\"why\":\"missing\"") {
        return Err(format!("/rtc without a device token not refused: {}", r.lines().next().unwrap_or("")));
    }
    let cut = rt.block_on(async {
        let tcp = TcpStream::connect(ap_addr).await.map_err(|e| e.to_string())?;
        let mut tls = pinned_client(&pin)?.connect(ServerName::try_from("localhost").unwrap(), tcp).await.map_err(|e| e.to_string())?;
        tls.write_all(&ws(&format!("Cookie: bifrost_device={dev_tok}\r\n"))).await.map_err(|e| e.to_string())?;
        let (h, _) = read_head(&mut tls).await.map_err(|e| e.to_string())?.ok_or("closed before 101")?;
        if !h.starts_with(b"HTTP/1.1 101") {
            return Err(format!("/rtc with the device cookie: {}", String::from_utf8_lossy(&h)));
        }
        tls.write_all(b"ping").await.map_err(|e| e.to_string())?;
        let mut b = [0u8; 4];
        timeout(Duration::from_secs(5), tls.read_exact(&mut b)).await.map_err(|_| "rtc echo timeout".to_string())?.map_err(|e| e.to_string())?;
        // revoke the device: the live signaling stream must end within ~1 s
        let revoked = reg.to_string().replace("\"revoked\":false", "\"revoked\":true");
        std::fs::write(&reg_path, revoked).map_err(|e| e.to_string())?;
        let t0 = Instant::now();
        let mut rest = vec![];
        match timeout(Duration::from_secs(4), tls.read_to_end(&mut rest)).await {
            Ok(_) => Ok(t0.elapsed()),
            Err(_) => Err("a revoked device's /rtc stream stayed open".to_string()),
        }
    })?;
    let _ = std::fs::remove_dir_all(&dir);
    Ok(format!(
        "pin {}…; wrong pairing token 401 + wrong pin refused; GET / 200 + HSTS + XFF=real peer (spoofed dropped); \
         /api 401 missing/invalid + 9 path-normalization bypasses 401, Bearer+cookie pass, /api/pair open; 5000-byte POST exact + smuggled request dropped; \
         websocket 101 + 3000 bytes echoed byte-exact; /rootlink → root-link listener (no device gate), plain GET 426, /_root + /_roots 404 at the edge; \
         /branch → the bridge with the edge key, a client-sent edge key dropped; \
         the join contract's 3 own-credential calls pass, 9 neighbours gated; \
         ICE-TCP framed STUN on :443 → raw livekit-ice forward byte-exact, the bridge's own ufrag → the bridge; \
         pinned tunnel: bound credential admitted, none 401, /rootlink + /offer + /_roots 404; \
         /rtc 401 without a device, 101 with one, cut {} ms after revoke",
        &pin[..20],
        cut.as_millis()
    ))
}

/// Root-link listener stand-in: a marked 101, then echo.
fn stub_rootlink(mut s: std::net::TcpStream) {
    use std::io::{Read, Write};
    let mut buf = vec![];
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        if let Some(p) = buf.windows(4).position(|w: &[u8]| w == b"\r\n\r\n") {
            break p + 4;
        }
        match s.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let _ = s.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Stub: rootlink\r\n\r\n");
    let _ = s.write_all(&buf[head_end..]);
    while let Ok(n) = s.read(&mut chunk) {
        if n == 0 || s.write_all(&chunk[..n]).is_err() {
            break;
        }
    }
}

/// Upstream stand-in: one request per connection (as the bridge sends them).
fn stub_upstream(mut s: std::net::TcpStream) {
    use std::io::{Read, Write};
    let mut buf = vec![];
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        if let Some(p) = buf.windows(4).position(|w: &[u8]| w == b"\r\n\r\n") {
            break p + 4;
        }
        match s.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let Ok(req) = parse_head(&buf[..head_end]) else { return };
    if req.header("upgrade").is_some() {
        let _ = s.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        let _ = s.write_all(&buf[head_end..]);
        while let Ok(n) = s.read(&mut chunk) {
            if n == 0 || s.write_all(&chunk[..n]).is_err() {
                break;
            }
        }
        return;
    }
    let want: usize = req.header("content-length").and_then(|l| l.parse().ok()).unwrap_or(0);
    while buf.len() < head_end + want {
        match s.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    // anything past the declared body would be a smuggled request
    let _ = s.set_read_timeout(Some(Duration::from_millis(300)));
    if let Ok(n) = s.read(&mut chunk) {
        buf.extend_from_slice(&chunk[..n]);
    }
    let body_end = (head_end + want).min(buf.len());
    let extra = if buf.len() > body_end { "smuggled" } else { "" };
    let edge = match req.header("x-bifrost-edge") {
        Some(k) if k == edge_key() => "ok",
        Some(_) => "forged",
        None => "",
    };
    let out = format!(
        "path={};xff={};conn={};edge={edge};body={};{extra}",
        req.path,
        req.header("x-forwarded-for").unwrap_or(""),
        req.header("connection").unwrap_or(""),
        String::from_utf8_lossy(&buf[head_end..body_end])
    );
    let _ = s.write_all(&http_response(200, "OK", "text/plain", &out));
}

#[cfg(test)]
mod door_artifact_tests {
    use super::*;

    /// The door's film passes the edge gate with no credential, exactly the
    /// one name, reads only. Everything beside it stays a stranger.
    #[test]
    fn door_tree_html_passes_without_a_credential() {
        assert!(door_artifact_exempt("GET", "/api/artifact/door-tree.html"));
        assert!(door_artifact_exempt("GET", "/api/artifact/door-tree.html?lang=fr"));
        assert!(door_artifact_exempt("GET", "/api/artifact/door-tree.html?lang=fr&at=film"));
        assert!(door_artifact_exempt("HEAD", "/api/artifact/door-tree.html"));
        // the gate's own canonical form: dot segments and case games resolve
        // to the same path — they are the film's address, never a way past it
        assert!(door_artifact_exempt("GET", "/api/artifact/./door-tree.html"));
        assert!(door_artifact_exempt("GET", "/API/ARTIFACT/DOOR-TREE.HTML"));
    }

    #[test]
    fn anything_else_stays_a_stranger() {
        // another artifact, the listing, a suffix, a subpath, a write
        assert!(!door_artifact_exempt("GET", "/api/artifact/far-vision.html"));
        assert!(!door_artifact_exempt("GET", "/api/artifact"));
        assert!(!door_artifact_exempt("GET", "/api/artifact/door-tree.html.bak"));
        assert!(!door_artifact_exempt("GET", "/api/artifact/door-tree.html/extra"));
        // a traversal resolves to another address beside the film — gated as
        // that address (the canonical form is matched, never the raw one)
        assert!(!door_artifact_exempt("GET", "/api/artifact/door-tree.html.bak/../ping"));
        assert!(!door_artifact_exempt("GET", "/api/artifact/../pair/code"));
        assert!(!door_artifact_exempt("POST", "/api/artifact/door-tree.html"));
        assert!(!door_artifact_exempt("PUT", "/api/artifact/door-tree.html"));
        assert!(!door_artifact_exempt("DELETE", "/api/artifact/door-tree.html"));
        // pages and other api paths never were the gate's business here
        assert!(!door_artifact_exempt("GET", "/api/ping"));
        assert!(!door_artifact_exempt("GET", "/"));
    }
    #[test]
    fn a_page_load_is_told_from_a_scripts_fetch() {
        fn head(lines: &[&str]) -> Req {
            parse_head(format!("{}\r\n\r\n", lines.join("\r\n")).as_bytes()).expect("a head")
        }
        let nav = |l: &[&str]| is_navigation(&head(l));
        // Chromium over https: a tapped link, a new tab, the address bar
        assert!(nav(&["GET /api/artifact/q.png HTTP/1.1", "Sec-Fetch-Dest: document", "Sec-Fetch-Mode: navigate"]));
        assert!(nav(&["GET /api/artifact/q.png HTTP/1.1", "sec-fetch-mode: navigate"]));
        // no Sec-Fetch-* (plain http, a service worker's load): the page's own Accept tells
        assert!(nav(&["GET /api/artifact/q.png HTTP/1.1", "Accept: text/html,application/xhtml+xml,*/*;q=0.8"]));
        assert!(nav(&["GET /api/artifact/q.png HTTP/1.1", "Sec-Fetch-Dest: empty", "Accept: text/html"]));
        // a script's fetch reads the 401 line it acts on: never rescued
        assert!(!nav(&["GET /api/artifact/q.png HTTP/1.1", "Sec-Fetch-Dest: empty", "Sec-Fetch-Mode: cors", "Accept: */*"]));
        assert!(!nav(&["GET /api/session HTTP/1.1", "Accept: application/json"]));
        assert!(!nav(&["GET /api/artifact/q.png HTTP/1.1"]));
        // an image or a script inside a page asks as itself
        assert!(!nav(&["GET /api/artifact/q.png HTTP/1.1", "Sec-Fetch-Dest: image", "Accept: image/avif,image/webp,*/*"]));
        // a write or an upgrade is never a page load
        assert!(!nav(&["POST /api/artifact/q.png HTTP/1.1", "Sec-Fetch-Dest: document", "Sec-Fetch-Mode: navigate"]));
        assert!(!nav(&["GET /api/x HTTP/1.1", "Upgrade: websocket", "Accept: text/html"]));
    }

    /// The /pair page served in place of a refused address is never kept under that address.
    #[test]
    fn the_page_in_place_is_never_kept() {
        let up = b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: s-maxage=31536000\r\nETag: \"abc\"\r\nlast-modified: Tue, 01 Dec 2026 10:00:00 GMT\r\nVary: RSC, Accept-Encoding\r\nContent-Length: 5\r\n\r\n";
        let out = String::from_utf8(no_store_head(up)).unwrap();
        assert_eq!(
            out,
            "HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nContent-Type: text/html; charset=utf-8\r\nVary: RSC, Accept-Encoding\r\nContent-Length: 5\r\n\r\n"
        );
        assert_eq!(status_of(out.as_bytes()), Some(200));
        assert_eq!(PAIR_IN_PLACE, "/pair?unpaired=1");
    }

}
