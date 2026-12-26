//! `net.get` — reading one named public site for an app (spec §11.4.1). The sealed page has no
//! network; bifrost asks, the grant is checked (mods.rs), and home fetches here, only from the public
//! internet:
//!
//! - https on 443, GET only; the site is an exact lowercase host name the app's card lists;
//! - the brain looks the name up itself over IPv4 only and refuses if **any** address is not public,
//!   then connects to exactly the addresses it checked (no second lookup, no proxy);
//! - its own redirect handling: same site only, each hop through all of that again, 3 at most;
//! - fixed headers only, nothing of the owner's is sent; the answer is text, 1 MB, 8 s;
//! - 20 fetches a minute and 500 a day per app; the same address within 5 minutes comes from memory.

use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    pin::Pin,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use futures::StreamExt;
use reqwest::{Url, header};
use serde_json::{Value, json};

use crate::now_ms;

pub const MAX_BODY: usize = 1024 * 1024;
pub const MAX_PATH: usize = 2048;
pub const PER_MINUTE: usize = 20;
pub const PER_DAY: usize = 500;
pub const CACHE_MS: u64 = 5 * 60_000;
pub const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_REDIRECTS: usize = 3;
const USER_AGENT: &str = "bifrost-app/1";
const ACCEPT: &str = "application/json, application/rss+xml, application/atom+xml, application/xml, text/*;q=0.9";
const CACHE_BYTES: usize = 32 * 1024 * 1024;

pub type Lookup = Pin<Box<dyn Future<Output = std::io::Result<Vec<IpAddr>>> + Send>>;

/// How a fetch reaches the net. The real one asks the system resolver and dials what it checked; a
/// test hands in its own of both, so no test touches the real network.
#[derive(Clone)]
pub struct Wire {
    pub lookup: Arc<dyn Fn(String) -> Lookup + Send + Sync>,
    /// the socket a checked address is dialled at (the real one: itself)
    pub dial: Arc<dyn Fn(SocketAddr) -> SocketAddr + Send + Sync>,
    /// certificate authorities beside the system's (a test's own)
    pub roots: Vec<reqwest::Certificate>,
    pub timeout: Duration,
}

impl Wire {
    pub fn real() -> Wire {
        Wire {
            lookup: Arc::new(|host: String| Box::pin(async move { Ok(tokio::net::lookup_host((host.as_str(), 443)).await?.map(|a| a.ip()).collect()) })),
            dial: Arc::new(|a| a),
            roots: Vec::new(),
            timeout: TIMEOUT,
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum NetError {
    BadArgs(String),
    Limit(String),
    Offline(String),
    Site(String),
}

impl NetError {
    pub fn code(&self) -> &'static str {
        match self {
            NetError::BadArgs(_) => "bad_args",
            NetError::Limit(_) => "limit",
            NetError::Offline(_) => "offline",
            NetError::Site(_) => "site_error",
        }
    }
    pub fn why(&self) -> &str {
        match self {
            NetError::BadArgs(w) | NetError::Limit(w) | NetError::Offline(w) | NetError::Site(w) => w,
        }
    }
}

// ── which names and addresses ────────────────────────────────────────────────

/// The names of this house and its trunk, never a site: `YGG_TRUNK_URL` / `BIFROST_TRUNK_URL` /
/// `YGG_MOD_NET_DENY` (comma list), and the trunk's address as the home install keeps it
/// (`hub/app-public.env`, where hub-units.sh reads it too).
pub fn house_names() -> Vec<String> {
    // a test never reads this machine's own install
    if cfg!(test) {
        return names_of(&["https://trunk.example.net".into()]);
    }
    let mut raw: Vec<String> = ["YGG_TRUNK_URL", "BIFROST_TRUNK_URL", "YGG_MOD_NET_DENY"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .flat_map(|v| v.split(',').map(String::from).collect::<Vec<_>>())
        .collect();
    if let Some(home) = std::env::var_os("HOME") {
        if let Ok(env) = std::fs::read_to_string(std::path::Path::new(&home).join(".config/yggdrasil/hub/app-public.env")) {
            raw.extend(env.lines().filter_map(|l| l.strip_prefix("BIFROST_TRUNK_URL=")).map(String::from));
        }
    }
    names_of(&raw)
}

/// Host names of urls or bare names.
pub fn names_of(raw: &[String]) -> Vec<String> {
    raw.iter()
        .filter_map(|v| {
            let v = v.trim().trim_matches(['"', '\'']);
            let v = v.split_once("://").map_or(v, |(_, r)| r);
            let v = &v[..v.find(['/', '?', '#']).unwrap_or(v.len())];
            let v = v.rsplit_once('@').map_or(v, |(_, h)| h);
            let v = v.split_once(':').map_or(v, |(h, _)| h).trim_end_matches('.').to_ascii_lowercase();
            (!v.is_empty()).then_some(v)
        })
        .collect()
}

/// An exact public host name in lowercase ASCII (a name in other letters is its `xn--` form, so a
/// look-alike shows). `house`: names of this house, refused with everything under them.
pub fn check_site(site: &str, house: &[String]) -> Result<(), String> {
    let no = |why: &str| Err(format!("site {:?}: {why}", site.chars().take(80).collect::<String>()));
    if site.is_empty() || site.len() > 253 || !site.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-' || c == b'.') {
        return no("a full host name in lowercase ASCII (no wildcard, port, path or other letters)");
    }
    let labels: Vec<&str> = site.split('.').collect();
    if labels.len() < 2 {
        return no("a name without a dot is not a public site");
    }
    if labels.iter().any(|l| l.is_empty() || l.len() > 63 || l.starts_with('-') || l.ends_with('-')) {
        return no("not a host name");
    }
    // an address in any spelling ends in a number (`1.2.3.4`, `0x7f.1`): a public name's last part does not
    if !labels[labels.len() - 1].starts_with(|c: char| c.is_ascii_lowercase()) {
        return no("an address is not a site");
    }
    let under = |parent: &str| site == parent || site.strip_suffix(parent).is_some_and(|r| r.ends_with('.'));
    if ["local", "internal", "localhost", "home.arpa", "ts.net"].iter().any(|s| under(s)) {
        return no("a name of a private network");
    }
    if house.iter().any(|h| under(h)) {
        return no("the trunk's own name");
    }
    Ok(())
}

/// A public unicast IPv4 address: not this machine, not a private or shared net (the tailnet's
/// 100.64/10), not link-local, multicast or any reserved range.
pub fn public_v4(a: Ipv4Addr) -> bool {
    let n = u32::from(a);
    let within = |net: [u8; 4], bits: u32| n >> (32 - bits) == u32::from(Ipv4Addr::from(net)) >> (32 - bits);
    ![
        ([0, 0, 0, 0], 8),
        ([10, 0, 0, 0], 8),
        ([100, 64, 0, 0], 10),
        ([127, 0, 0, 0], 8),
        ([169, 254, 0, 0], 16),
        ([172, 16, 0, 0], 12),
        ([192, 0, 0, 0], 24),
        ([192, 0, 2, 0], 24),
        ([192, 88, 99, 0], 24),
        ([192, 168, 0, 0], 16),
        ([198, 18, 0, 0], 15),
        ([198, 51, 100, 0], 24),
        ([203, 0, 113, 0], 24),
        ([224, 0, 0, 0], 4),
        ([240, 0, 0, 0], 4),
    ]
    .iter()
    .any(|(net, bits)| within(*net, *bits))
}

/// `https://<site><path>`, and the host compared again after parsing.
pub fn url_of(site: &str, path: &str) -> Result<Url, NetError> {
    if !path.starts_with('/') || path.len() > MAX_PATH || path.chars().any(char::is_control) {
        return Err(NetError::BadArgs("path starts with / and is at most 2 KB".into()));
    }
    let url = Url::parse(&format!("https://{site}{path}")).map_err(|e| NetError::BadArgs(format!("not an address: {e}")))?;
    if !same_site(&url, site) {
        return Err(NetError::BadArgs("the path leads to another host".into()));
    }
    Ok(url)
}

fn same_site(url: &Url, site: &str) -> bool {
    url.scheme() == "https" && url.host_str() == Some(site) && url.port_or_known_default() == Some(443) && url.username().is_empty() && url.password().is_none()
}

/// JSON, RSS, Atom, XML or plain text.
fn text_type(t: &str) -> bool {
    let t = t.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    matches!(t.as_str(), "text/plain" | "text/xml" | "text/json" | "application/json" | "application/xml")
        || (t.starts_with("application/") && t != "application/xhtml+xml" && (t.ends_with("+json") || t.ends_with("+xml")))
}

// ── one hop ──────────────────────────────────────────────────────────────────

/// A name no hop looked up itself is never resolved by the client behind our back.
struct NoDns;

impl reqwest::dns::Resolve for NoDns {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let why = format!("{} was not checked", name.as_str());
        Box::pin(async move { Err(why.into()) })
    }
}

/// Looks `site` up over IPv4, refuses unless every address is public, and builds a client that can
/// only reach those.
async fn client_for(wire: &Wire, site: &str) -> Result<reqwest::Client, NetError> {
    let found = (wire.lookup)(site.to_string()).await.map_err(|e| NetError::Offline(format!("{site} could not be looked up: {e}")))?;
    let v4: Vec<Ipv4Addr> = found.iter().filter_map(|a| if let IpAddr::V4(a) = a { Some(*a) } else { None }).collect();
    if v4.is_empty() {
        return Err(NetError::Offline(format!("{site} has no IPv4 address")));
    }
    if let Some(a) = v4.iter().find(|a| !public_v4(**a)) {
        return Err(NetError::Site(format!("{site} answers with an address that is not public ({a})")));
    }
    let addrs: Vec<SocketAddr> = v4.iter().map(|a| (wire.dial)(SocketAddr::from((*a, 443)))).collect();
    let mut b = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .https_only(true)
        .timeout(wire.timeout)
        .dns_resolver(Arc::new(NoDns))
        .resolve_to_addrs(site, &addrs)
        .user_agent(USER_AGENT);
    for c in &wire.roots {
        b = b.add_root_certificate(c.clone());
    }
    b.build().map_err(|e| NetError::Offline(format!("no client: {e}")))
}

fn failed(e: reqwest::Error) -> NetError {
    let mut why = e.to_string();
    let mut s = std::error::Error::source(&e);
    while let Some(c) = s {
        why = format!("{why}: {c}");
        s = c.source();
    }
    let why: String = why.chars().take(300).collect();
    if why.to_ascii_lowercase().contains("certificate") {
        NetError::Site(why)
    } else {
        NetError::Offline(why)
    }
}

async fn follow(wire: &Wire, site: &str, mut url: Url) -> Result<Value, NetError> {
    for _ in 0..=MAX_REDIRECTS {
        let client = client_for(wire, site).await?;
        let resp = client.get(url.clone()).header(header::ACCEPT, ACCEPT).header(header::ACCEPT_ENCODING, "identity").send().await.map_err(failed)?;
        let status = resp.status();
        if status.is_redirection() {
            let next = resp.headers().get(header::LOCATION).and_then(|v| v.to_str().ok()).and_then(|l| url.join(l).ok());
            let Some(next) = next.filter(|n| same_site(n, site)) else {
                return Err(NetError::Site(format!("{site} redirects elsewhere")));
            };
            url = next;
            continue;
        }
        let kind = resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        if !text_type(&kind) {
            return Err(NetError::Site(format!("not text (JSON, RSS, Atom, XML or plain): {:?}", kind.chars().take(60).collect::<String>())));
        }
        if resp.headers().get(header::CONTENT_ENCODING).is_some_and(|v| v.as_bytes() != b"identity") {
            return Err(NetError::Site("the answer is compressed although it was asked not to be".into()));
        }
        let big = || NetError::Site("the answer is over 1 MB".into());
        if resp.content_length().is_some_and(|n| n > MAX_BODY as u64) {
            return Err(big());
        }
        let mut body = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(piece) = stream.next().await {
            body.extend_from_slice(&piece.map_err(failed)?);
            if body.len() > MAX_BODY {
                return Err(big());
            }
        }
        return Ok(json!({ "status": status.as_u16(), "type": kind, "text": String::from_utf8_lossy(&body), "at": now_ms() }));
    }
    Err(NetError::Site(format!("{site} redirects more than {MAX_REDIRECTS} times")))
}

// ── limits and memory, per app ───────────────────────────────────────────────

#[derive(Default)]
struct App {
    /// when each fetch of the last day went out (ms)
    went: VecDeque<u64>,
    kept: HashMap<String, (u64, Value)>,
}

static APPS: LazyLock<Mutex<HashMap<String, App>>> = LazyLock::new(Default::default);

fn size(v: &Value) -> usize {
    v["text"].as_str().map_or(0, str::len)
}

/// Counts one fetch of `key`'s app, or says which limit it is over.
fn count(app: &mut App, now: u64) -> Result<(), NetError> {
    while app.went.front().is_some_and(|t| now.saturating_sub(*t) >= 86_400_000) {
        app.went.pop_front();
    }
    if app.went.len() >= PER_DAY {
        return Err(NetError::Limit(format!("{PER_DAY} fetches a day")));
    }
    if app.went.iter().rev().take_while(|t| now.saturating_sub(**t) < 60_000).count() >= PER_MINUTE {
        return Err(NetError::Limit(format!("{PER_MINUTE} fetches a minute")));
    }
    app.went.push_back(now);
    Ok(())
}

/// `net.get {site, path}` for the app `app` (a key unique per library and app id), after its grant
/// was checked: `{status, type, text, at}`.
pub async fn get(wire: &Wire, app: &str, site: &str, path: &str, house: &[String]) -> Result<Value, NetError> {
    check_site(site, house).map_err(NetError::BadArgs)?;
    let url = url_of(site, path)?;
    let now = now_ms();
    {
        let mut apps = APPS.lock().unwrap();
        let a = apps.entry(app.to_string()).or_default();
        a.kept.retain(|_, (at, _)| now.saturating_sub(*at) < CACHE_MS);
        if let Some((_, v)) = a.kept.get(url.as_str()) {
            return Ok(v.clone());
        }
        count(a, now)?;
    }
    let got = tokio::time::timeout(wire.timeout, follow(wire, site, url.clone()))
        .await
        .unwrap_or_else(|_| Err(NetError::Offline(format!("no answer in {} s", wire.timeout.as_secs()))))?;
    if got["status"].as_u64().is_some_and(|s| (200..300).contains(&s)) {
        let mut apps = APPS.lock().unwrap();
        let a = apps.entry(app.to_string()).or_default();
        a.kept.insert(url.as_str().to_string(), (now, got.clone()));
        while a.kept.values().map(|(_, v)| size(v)).sum::<usize>() > CACHE_BYTES / 4 {
            let Some(old) = a.kept.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) else { break };
            a.kept.remove(&old);
        }
    }
    Ok(got)
}

/// Forgets what an app fetched (it was turned off everywhere, or a test starts over).
#[cfg(test)]
pub fn forget(app: &str) {
    APPS.lock().unwrap().remove(app);
}

#[cfg(test)]
mod tests {
    /// Slow enough never to meet the minute's limit, an app still stops at the day's.
    #[test]
    fn g12_five_hundred_a_day_and_the_next_day_again() {
        let mut app = super::App::default();
        for n in 0..super::PER_DAY as u64 {
            super::count(&mut app, n * 4_000).unwrap();
        }
        let e = super::count(&mut app, super::PER_DAY as u64 * 4_000).unwrap_err();
        assert!(e.why().contains("a day"), "{e:?}");
        super::count(&mut app, 86_400_000).unwrap(); // the first of yesterday has left the window
    }
}
