//! Apps (`ygg-mod/1`, spec §11; the visible word is "app", ids, routes and files say `mod`).
//!
//! An app is a sealed page in its own git repo: `pack/{mod.json,page.html,icon.svg}` + `PACK.sha256`,
//! the pack id as for skins (packs.rs). Home keeps the **library** (`data/mods/<id>/…`,
//! `data/mods/index.json`); a root's **choice** — which apps are on and what each may read — is that
//! root's own `data/mods.json`, never `root.json` (an older brain rewrites that whole file).
//!
//! Who may do what:
//! - a root's session may **offer** an app (`POST /mods/offer`): kept, shown, on nowhere, reads nothing;
//! - turning on, off, granting and revoking need the app's door (door.rs); a joined root takes them
//!   from home only, and home forwards only a call that carried the door;
//! - an app that is on **updates by itself** ([`catch_up`]) to the highest later version from the same repo that asks for
//!   nothing new. One that asks for more waits for the tap, off stays off, no grant is ever added, and a version the
//!   owner said no to on that root ("not now", or a tap that went back from it, also by way of off) waits for the owner's own tap on it;
//! - **the brain is the broker's one judge** (`POST /mods/{id}/call`): the app is on for that root,
//!   its card names the permission, a stored grant or a live "allow once" ticket exists — then it
//!   reads and trims. An app reads roots or a site, never both, and an id never changes kind.

use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{LazyLock, Mutex},
    time::Duration,
};

use axum::{
    Json,
    extract::{ConnectInfo, Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value, json};

use crate::{
    AppState, door, modnet, now_ms,
    packs::{self, Pack, Refusal, err, unprocessable},
    peers, perms, publish, releases, with_session,
};

pub const KIND: packs::Kind = packs::Kind { dir: "mods", noun: "app" };

/// What an app may ask for in this house: reads, and one choice (`releases.choose`, releases.rs). A site is not one of them (`sites`, modnet.rs).
pub const WANTS: &[&str] = &["sessions.read", "sessions.read.all", "usage.read", "releases.read", "releases.choose"];
pub const MAX_SITES: usize = 5;
const MAX_ICON: usize = 32 * 1024;
/// Packs the library keeps at most (a root's session can offer without the door).
const MAX_LIBRARY: usize = 300;
const MAX_OFFERS: usize = 500;
pub const CALLS_PER_SECOND: usize = 20;
pub const MAX_ANSWER: usize = 1024 * 1024;
pub const MAX_NOTES: usize = 256 * 1024;
pub const TICKET_MS: u64 = 3_600_000;
const MAX_SESSIONS: usize = 300;
/// One root's share of `roots.sessions`.
const ROOT_WAIT: Duration = Duration::from_millis(1500);
/// Ids a route of ours already uses.
const RESERVED: &[&str] = &["offer", "offers", "ticket"];

// ── the card (mod.json) ──────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct Card {
    pub id: String,
    pub name: String,
    pub version: String,
    pub icon: String,
    pub page: String,
    pub wants: Vec<String>,
    pub sites: Vec<String>,
}

impl Card {
    /// What this app reads: `roots`, a `site`, or `none`. It never changes for an id.
    pub fn kind(&self) -> &'static str {
        match (self.wants.is_empty(), self.sites.is_empty()) {
            (false, _) => "roots",
            (true, false) => "site",
            (true, true) => "none",
        }
    }

    /// The permissions this card names.
    pub fn perms(&self) -> Vec<String> {
        self.wants.iter().cloned().chain(self.sites.iter().map(|s| format!("net.read:{s}"))).collect()
    }

    pub fn names(&self, perm: &str) -> bool {
        self.perms().iter().any(|p| p == perm)
    }
}

pub fn valid_app_id(id: &str) -> bool {
    crate::skins::valid_skin_id(id) && !RESERVED.contains(&id)
}

pub const BOTH: &str = "an app reads your roots or a site, never both (wants and sites)";

/// Reads and validates `mod.json`: the problems it finds, or the card. A field this brain does not
/// know is refused, so a typo never ships silently.
pub fn parse_card(raw: &[u8], house: &[String]) -> Result<Card, Vec<String>> {
    if raw.len() > packs::MAX_SMALL_JSON {
        return Err(vec!["mod.json is too big".into()]);
    }
    let v: Value = serde_json::from_slice(raw).map_err(|e| vec![format!("mod.json is not JSON: {e}")])?;
    let Some(o) = v.as_object() else { return Err(vec!["mod.json is not an object".into()]) };
    let mut bad = Vec::new();
    for k in o.keys() {
        if !["mod", "id", "name", "icon", "version", "page", "wants", "scope", "sites"].contains(&k.as_str()) {
            bad.push(format!("mod.json: unknown field {k:?}"));
        }
    }
    if v["mod"] != "ygg-mod/1" {
        bad.push("mod.json: \"mod\" must be \"ygg-mod/1\"".into());
    }
    let id = v["id"].as_str().unwrap_or_default().to_string();
    if !valid_app_id(&id) {
        bad.push("mod.json: id must match [a-z][a-z0-9-]{1,30} (not offer, offers or ticket)".into());
    }
    let name = v["name"].as_str().unwrap_or_default().to_string();
    if name.trim().is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        bad.push("mod.json: name required (1–40 characters)".into());
    }
    let version = v["version"].as_str().unwrap_or_default().to_string();
    if !packs::semver_like(&version) || version.len() > 40 {
        bad.push("mod.json: version must be semver (1.0.0)".into());
    }
    let mut file = |k: &str, ext: &str| -> String {
        match v[k].as_str().filter(|p| packs::safe_rel_path(p) && p.ends_with(ext)) {
            Some(p) => p.to_string(),
            None => {
                bad.push(format!("mod.json: {k} must be a {ext} file inside pack/"));
                String::new()
            }
        }
    };
    let (icon, page) = (file("icon", ".svg"), file("page", ".html"));
    if v["scope"] != "all" {
        bad.push("mod.json: scope must be \"all\" (hub apps are not in this version)".into());
    }
    let mut list = |k: &str, max: usize, need: bool| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        match v.get(k) {
            None if !need => {}
            Some(Value::Array(a)) if a.len() <= max => {
                for x in a {
                    match x.as_str().map(String::from).filter(|x| !out.contains(x)) {
                        Some(x) => out.push(x),
                        None => bad.push(format!("mod.json: {k} is a list of distinct names")),
                    }
                }
            }
            _ => bad.push(format!("mod.json: {k} must be a list of at most {max}")),
        }
        out
    };
    let wants = list("wants", WANTS.len(), true);
    let sites = list("sites", MAX_SITES, false);
    for w in &wants {
        if !WANTS.contains(&w.as_str()) {
            bad.push(format!("mod.json: unknown want {w:?} ({})", WANTS.join(" | ")));
        }
    }
    for s in &sites {
        if let Err(e) = modnet::check_site(s, house) {
            bad.push(format!("mod.json: {e}"));
        }
    }
    if !wants.is_empty() && !sites.is_empty() {
        bad.push(format!("mod.json: {BOTH}"));
    }
    if bad.is_empty() { Ok(Card { id, name, version, icon, page, wants, sites }) } else { Err(bad) }
}

/// Extensions only the page and the icon may carry.
const ACTIVE: &[&str] = &["html", "htm", "xhtml", "svg", "js", "mjs", "cjs", "css", "wasm"];

fn check_icon(path: &str, bytes: &[u8]) -> Vec<String> {
    let mut bad: Vec<String> = crate::skins::check_live(path, bytes, MAX_ICON).iter().map(|p| p.replace("a live stage", "an icon")).collect();
    let lc = bytes.to_ascii_lowercase();
    let has = |p: &str| lc.windows(p.len()).any(|w| w == p.as_bytes());
    for (pat, what) in [("<script", "a <script>"), ("javascript:", "a javascript: URL"), ("<foreignobject", "a <foreignObject>"), ("<!entity", "an entity")] {
        if has(pat) {
            bad.push(format!("{path}: an icon may not have {what}"));
        }
    }
    if crate::skins::has_handlers(bytes) {
        bad.push(format!("{path}: an icon may not have on*= handlers"));
    }
    bad
}

/// The static checks of a pack: the page and the icon are there, within budget and self-contained,
/// and nothing else in `pack/` could run.
pub fn check_pack(c: &Card, files: &std::collections::BTreeMap<String, Vec<u8>>) -> Vec<String> {
    let mut bad = Vec::new();
    match files.get(&c.page) {
        Some(b) => bad.extend(crate::skins::check_live(&c.page, b, packs::MAX_FILE).iter().map(|p| p.replace("a live stage", "an app page"))),
        None => bad.push(format!("{}: named by mod.json but not in pack/", c.page)),
    }
    match files.get(&c.icon) {
        Some(b) => bad.extend(check_icon(&c.icon, b)),
        None => bad.push(format!("{}: named by mod.json but not in pack/", c.icon)),
    }
    for f in files.keys() {
        if !packs::safe_rel_path(f) {
            bad.push(format!("{f}: a path this host keeps (letters, digits, . _ - and /)"));
        }
        if f == "PACK.sha256" {
            bad.push("PACK.sha256: that name is the pack's own list".into());
        }
        let ext = f.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        if *f != c.page && *f != c.icon && ACTIVE.contains(&ext.as_str()) {
            bad.push(format!("{f}: only the page and the icon may be .{ext}"));
        }
    }
    bad
}

// ── the library (home) ───────────────────────────────────────────────────────

fn index(st: &AppState) -> Map<String, Value> {
    packs::read_index(st, KIND)
}

fn section<'a>(ix: &'a mut Map<String, Value>, k: &str) -> &'a mut Map<String, Value> {
    let v = ix.entry(k).or_insert_with(|| json!({}));
    if !v.is_object() {
        *v = json!({});
    }
    v.as_object_mut().expect("made an object above")
}

fn save_index(st: &AppState, ix: Map<String, Value>) -> Result<(), Refusal> {
    packs::write_index(st, KIND, ix).map_err(|e| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, format!("could not keep the library: {e}")))
}

fn next_seq(ix: &mut Map<String, Value>) -> u64 {
    let n = ix.get("seq").and_then(Value::as_u64).unwrap_or(0) + 1;
    ix.insert("seq".into(), json!(n));
    n
}

/// The card of a kept pack, checked again at every use (None: not kept, damaged, or not an app this
/// brain would take — both wants and sites included).
pub fn kept_card(st: &AppState, sha: &str) -> Option<Card> {
    if !packs::valid_sha(sha) {
        return None;
    }
    let raw = std::fs::read(packs::lib_dir(st, KIND).join(sha).join("mod.json")).ok()?;
    parse_card(&raw, &[]).ok()
}

/// Checks a fetched pack and keeps it as offered by `caller`. The pack's sha.
fn keep(st: &AppState, pack: Pack, expect_sha: Option<&str>, expect_id: Option<&str>, caller: &str, source: Value) -> Result<String, Refusal> {
    let sha = packs::pack_id(&pack.sums);
    if let Some(want) = expect_sha.filter(|w| *w != sha) {
        return Err(unprocessable(format!("pack id mismatch: the line says {want}, PACK.sha256 of the commit hashes to {sha}"), vec![]));
    }
    let problems = packs::check_sums(&pack.files, &pack.sums);
    if !problems.is_empty() {
        return Err(unprocessable("PACK.sha256 does not describe pack/", problems));
    }
    let card = parse_card(pack.files.get("mod.json").map(Vec::as_slice).unwrap_or_default(), &modnet::house_names()).map_err(|p| unprocessable("mod.json is not valid", p))?;
    if expect_id.is_some_and(|i| i != card.id) {
        return Err(unprocessable(format!("the pack's id is {:?}, the line says {:?}", card.id, expect_id.unwrap_or_default()), vec![]));
    }
    let problems = check_pack(&card, &pack.files);
    if !problems.is_empty() {
        return Err(unprocessable("the pack fails the static checks", problems));
    }
    let _g = packs::lock();
    let mut ix = index(st);
    let known = section(&mut ix, "packs").contains_key(&sha) && kept_card(st, &sha).is_some();
    if let Some(was) = section(&mut ix, "ids").get(&card.id).cloned() {
        let kind = was["kind"].as_str().unwrap_or_default();
        if kind != card.kind() {
            return Err(unprocessable(format!("{} was an app that reads {kind}, this one reads {}: an app never changes kind — make it a new app", card.id, card.kind()), vec![]));
        }
        // "the root that built it offers a newer pack": another root's pack of this id would
        // otherwise arrive on the phone as that app's update, grants and all
        let by = was["built_by"].as_str().unwrap_or_default();
        if !known && by != caller {
            return Err(Refusal::new(StatusCode::CONFLICT, format!("{} was built by {by}: only that root offers a new version — make it a new app", card.id)));
        }
    }
    if !known {
        if section(&mut ix, "packs").len() >= MAX_LIBRARY {
            return Err(Refusal::new(StatusCode::CONFLICT, "the app library is full"));
        }
        packs::store(st, KIND, &sha, &pack).map_err(|e| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, format!("could not store the pack: {e}")))?;
        let seq = next_seq(&mut ix);
        section(&mut ix, "packs").insert(sha.clone(), json!({ "id": card.id, "version": card.version, "mod": serde_json::from_slice::<Value>(&pack.files["mod.json"]).unwrap_or_default(),
            "built_by": caller, "state": "offered", "seq": seq, "at": now_ms(), "source": source }));
        section(&mut ix, "ids").entry(card.id.clone()).or_insert_with(|| json!({ "kind": card.kind(), "built_by": caller }));
        save_index(st, ix)?;
    }
    Ok(sha)
}

/// `1.2.3`; None for a pre-release, which is never taken by itself.
fn plain_version(v: &Value) -> Option<[u64; 3]> {
    let parts: Vec<u64> = v.as_str()?.split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    parts.try_into().ok()
}

/// Is `a` later than `b` (`{version, seq}`)? By version; a pre-release, or the same version again, by when it came.
fn later(a: &Value, b: &Value) -> bool {
    match (plain_version(&a["version"]), plain_version(&b["version"])) {
        (Some(x), Some(y)) if x != y => x > y,
        _ => a["seq"].as_u64() > b["seq"].as_u64(),
    }
}

/// The latest of these packs: the last that came or, when that is no pre-release, the highest version.
fn latest<'a>(mut of: Vec<(&'a String, &'a Value)>) -> Option<(&'a String, &'a Value)> {
    of.sort_by_key(|(_, p)| std::cmp::Reverse(p["seq"].as_u64()));
    of.into_iter().reduce(|best, x| if later(x.1, best.1) { x } else { best })
}

/// The library row of `id`: the latest installed pack, else the latest offered one; and a later
/// offered pack than that, if any. `(sha, record, update sha)`.
fn row_of(packs_: &Map<String, Value>, id: &str) -> Option<(String, Value, Option<String>)> {
    let in_state = |state: &str| packs_.iter().filter(|(_, p)| p["id"] == id && p["state"] == state).collect::<Vec<_>>();
    let (installed, mut offered) = (latest(in_state("installed")), in_state("offered"));
    let Some((sha, rec)) = installed else { return latest(offered).map(|(s, r)| (s.clone(), r.clone(), None)) };
    offered.retain(|(_, p)| later(p, rec));
    Some((sha.clone(), rec.clone(), latest(offered).map(|(s, _)| s.clone())))
}

/// The version a root has on, in the library row: with its own words, so a root that stayed behind can be told from the
/// others and an update can name what it asks for that this one does not.
fn on_root(st: &AppState, sha: &str) -> Value {
    match kept_card(st, sha) {
        Some(c) => json!({ "sha256": sha, "version": c.version, "wants": c.wants, "sites": c.sites }),
        None => json!({ "sha256": sha }),
    }
}

/// `GET /mods` → the library: one row per app id.
pub async fn get_mods(State(st): State<AppState>) -> Response {
    let mine = read_state(&st);
    let mut ix = index(&st);
    let seen = section(&mut ix, "roots").clone();
    let all = section(&mut ix, "packs").clone();
    let removed = st.config.peers.removed.lock().unwrap().clone();
    let mut ids: Vec<String> = all.values().filter_map(|p| p["id"].as_str().map(String::from)).collect();
    ids.sort();
    ids.dedup();
    let rows: Vec<Value> = ids
        .iter()
        .filter_map(|id| {
            let (sha, rec, newer) = row_of(&all, id)?;
            let card = kept_card(&st, &sha)?;
            let mut roots = Map::new();
            for (root, apps) in &seen {
                if let Some(s) = apps[id.as_str()].as_str().filter(|_| !removed.contains(root) && *root != st.config.peers.me) {
                    roots.insert(root.clone(), on_root(&st, s));
                }
            }
            if let Some(s) = mine["mods"][id.as_str()]["sha256"].as_str() {
                roots.insert(st.config.peers.me.clone(), on_root(&st, s));
            }
            let update = newer.and_then(|s| kept_card(&st, &s).map(|c| json!({ "sha256": s, "version": c.version, "wants": c.wants, "sites": c.sites })));
            Some(json!({ "id": id, "name": card.name, "version": card.version, "sha256": sha, "state": rec["state"], "built_by": rec["built_by"], "scope": "all",
                "wants": card.wants, "sites": card.sites, "icon": card.icon, "page": card.page, "update": update, "roots": roots }))
        })
        .collect();
    Json(json!({ "mods": rows })).into_response()
}

/// `GET /mod/{pack id}/{path}` → one file of a kept pack (only files its `PACK.sha256` lists).
pub async fn get_mod_file(State(st): State<AppState>, Path((sha, path)): Path<(String, String)>, headers: HeaderMap) -> Response {
    let mut r = packs::serve_file(&st, KIND, &sha, &path, &headers, false).await;
    // whoever opens a file of an app straight from here runs nothing with any origin
    r.headers_mut().insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("sandbox; default-src 'none'; style-src 'unsafe-inline'"));
    r
}

// ── offers ───────────────────────────────────────────────────────────────────

/// Where home answers, from a joined root: the home it was told or learned (`Peers::home_id`), else the
/// hub's tunnel as a v0.9 WireGuard node calls it (`local`; a v1 node has no such name).
async fn home_url(st: &AppState) -> Option<String> {
    let p = &st.config.peers;
    if let Some(h) = p.home_id() {
        if p.url(&h).is_none() {
            let _ = peers::learn(st).await;
        }
        if let Some(u) = p.url(&h) {
            return Some(u);
        }
    }
    if p.from.is_some() {
        return Some(p.via.replace("{id}", peers::HUB_DOOR_NAME));
    }
    p.all().into_iter().map(|(_, u)| u).find(|u| u.ends_with("/local"))
}

/// A joined root's session offers: home keeps the library, so the offer goes there under this
/// root's name.
async fn forward_offer(st: &AppState, mut body: Value) -> Response {
    let Some(base) = home_url(st).await else { return err(StatusCode::BAD_GATEWAY, "this root does not know where home is") };
    body["from"] = json!(st.config.peers.me);
    let mut req = st.http.post(format!("{base}/mods/offer")).timeout(Duration::from_secs(180)).json(&body);
    if let Some(t) = &st.config.peers.token {
        req = req.header("x-ygg-peer", t);
    }
    match req.send().await {
        Ok(r) => {
            let code = StatusCode::from_u16(r.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            match r.json::<Value>().await {
                Ok(v) => (code, Json(v)).into_response(),
                Err(_) if code == StatusCode::NOT_FOUND || code == StatusCode::METHOD_NOT_ALLOWED => err(StatusCode::CONFLICT, "home's brain is too old for apps"),
                Err(_) => err(StatusCode::BAD_GATEWAY, &format!("home answered {code}")),
            }
        }
        Err(e) => err(StatusCode::BAD_GATEWAY, &format!("home is not answering: {e}")),
    }
}

/// An offer record as the app reads it; `now_on` is the pack that root runs: `on` while it is this one. An open offer is
/// over, decided here at every read and never written into the record, when that root runs a later version that came into
/// the library after the offer was made, or a newer offer of a later version of this app was made for it, whatever became
/// of that one. A lower version offered since ends nothing: this one may be waiting for the tap. An older version offered
/// again is a new offer, and shows: the way back from a bad version.
fn offer_view(ix: &Map<String, Value>, o: &Value, now_on: Option<&str>) -> Value {
    let stored = o["state"].as_str().unwrap_or("open");
    let past = |x: &Value| later(x, o) && x["seq"].as_u64() > o["seq"].as_u64();
    let left = now_on.and_then(|s| ix.get("packs").map(|p| &p[s])).is_some_and(past);
    let replaced = || ix.get("offers").and_then(Value::as_object).is_some_and(|m| m.values().any(|x| x["id"] == o["id"] && x["for"] == o["for"] && past(x)));
    let state = if now_on == o["sha256"].as_str() {
        "on"
    } else if stored == "on" || left || replaced() {
        "dismissed"
    } else {
        stored
    };
    let mut v = o.clone();
    v["state"] = json!(state);
    v.as_object_mut().map(|m| m.remove("seq"));
    v
}

/// The sha `root` has `id` on at, as home knows it.
fn on_at(st: &AppState, ix: &Map<String, Value>, root: &str, id: &str) -> Option<String> {
    if root == st.config.peers.me {
        return read_state(st)["mods"][id]["sha256"].as_str().map(String::from);
    }
    ix.get("roots").and_then(|r| r[root][id].as_str()).map(String::from)
}

/// The owner's "no" to `version` of `id` on `root`, in home's index. It outlives the offer it was said to.
fn say_no(ix: &mut Map<String, Value>, root: &str, id: &str, version: &Value) {
    let no = &mut section(ix, "declined").entry(root).or_insert_with(|| json!({}))[id];
    match no.as_array_mut() {
        Some(a) if a.contains(version) => {}
        Some(a) => a.push(version.clone()),
        None => *no = json!([version]),
    }
}

/// The owner's own tap moves `id` on `root` to the pack `to`: a yes to that version and, when it goes back, a no to every
/// version passed on the way, the one it leaves included. `was`: the pack that is on; when it is off, the one that was on
/// when it was turned off.
fn tapped(st: &AppState, root: &str, id: &str, was: Option<&str>, to: &str) -> Result<(), Refusal> {
    let _g = packs::lock();
    let mut ix = index(st);
    let all = section(&mut ix, "packs").clone();
    let Some(to) = all.get(to) else { return Ok(()) };
    if let Some(no) = ix.get_mut("declined").and_then(|d| d.get_mut(root)).and_then(|r| r.get_mut(id)).and_then(Value::as_array_mut) {
        no.retain(|v| *v != to["version"]);
    }
    let was = was.or_else(|| ix.get("turned_off").and_then(|o| o[root][id].as_str()));
    if let Some(left) = was.and_then(|w| all.get(w)) {
        for p in all.values().filter(|p| p["id"] == id && p["version"] != to["version"] && later(p, to) && !later(p, left)) {
            say_no(&mut ix, root, id, &p["version"]);
        }
    }
    save_index(st, ix)
}

/// Home's memory of the pack that was on when `id` was turned off on `root`, kept while it is off.
fn note_off(ix: &mut Map<String, Value>, root: &str, id: &str, was: Option<&str>) {
    let off = section(ix, "turned_off").entry(root).or_insert_with(|| json!({}));
    match was {
        Some(sha) => off[id] = json!(sha),
        None => _ = off.as_object_mut().and_then(|o| o.remove(id)),
    }
}

/// `built_by` made the pack; `by` asked for this offer (the same root, unless it offers an app the
/// library already holds) — bifrost shows the card in that root's MAIN too.
fn record_offer(st: &AppState, sha: &str, card: &Card, built_by: &str, by: &str, for_root: &str) -> Result<Value, Refusal> {
    let oid = format!("off_{}", &packs::sha_hex(format!("{sha}\n{built_by}\n{for_root}").as_bytes())[..16]);
    let _g = packs::lock();
    let mut ix = index(st);
    let on = on_at(st, &ix, for_root, &card.id);
    let rec = match section(&mut ix, "offers").get(&oid).cloned() {
        // the same offer again is the same record; asking again brings back a dismissed one
        Some(mut o) if offer_view(&ix, &o, on.as_deref())["state"] != "dismissed" => {
            if o["by"] != by {
                o["by"] = json!(by);
                section(&mut ix, "offers").insert(oid.clone(), o.clone());
                save_index(st, ix)?;
            }
            o
        }
        old => {
            let seq = next_seq(&mut ix);
            let offers = section(&mut ix, "offers");
            let mut gone = old;
            if gone.is_none() && offers.len() >= MAX_OFFERS {
                if let Some(k) = offers.iter().min_by_key(|(_, o)| o["seq"].as_u64().unwrap_or(0)).map(|(k, _)| k.clone()) {
                    gone = offers.remove(&k);
                }
            }
            // a "not now" from before `declined` stands on its offer only: it is kept when that record goes
            if let Some(o) = gone.filter(|o| o["state"] == "dismissed") {
                say_no(&mut ix, o["for"].as_str().unwrap_or_default(), o["id"].as_str().unwrap_or_default(), &o["version"]);
            }
            let o = json!({ "oid": oid, "id": card.id, "name": card.name, "version": card.version, "sha256": sha, "built_by": built_by, "by": by, "for": for_root,
                "wants": card.wants, "sites": card.sites, "at": now_ms(), "state": "open", "seq": seq });
            section(&mut ix, "offers").insert(oid.clone(), o.clone());
            save_index(st, ix)?;
            o
        }
    };
    Ok(offer_view(&index(st), &rec, on.as_deref()))
}

/// `POST /mods/offer` — `{line: {id, kind: "mod", repo, commit, sha256}, for?}` or `{id, for}`
/// (`{dir}` in tests and rigs). No door: it turns nothing on.
pub async fn post_offer(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let p = &st.config.peers;
    let peer = peers::from_peer(&headers);
    if !p.is_home_root() {
        if peer {
            return err(StatusCode::FORBIDDEN, "only the home root keeps the app library");
        }
        return forward_offer(&st, body).await;
    }
    // who offers is taken from the call, never from the pack
    let caller = if peer {
        let door_name = headers.get("x-ygg-from").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty() && *s != peers::HUB_DOOR_NAME);
        match door_name.or_else(|| body["from"].as_str()).filter(|s| peers::valid_id(s)) {
            Some(n) if p.canon(n) != p.me => p.canon(n),
            _ => return err(StatusCode::FORBIDDEN, "an offer from another root names that root"),
        }
    } else {
        p.me.clone()
    };
    match offer(&st, &body, &caller).await {
        Ok(mut o) => {
            // the roots that have it on take it now when it asks for nothing new; one that is slow does not hold the answer
            let (one, id) = (st.clone(), o["id"].as_str().unwrap_or_default().to_string());
            let moving = tokio::spawn(async move { catch_up(&one, Some(&id)).await });
            let _ = tokio::time::timeout(Duration::from_secs(5), moving).await;
            if on_at(&st, &index(&st), o["for"].as_str().unwrap_or_default(), o["id"].as_str().unwrap_or_default()).as_deref() == o["sha256"].as_str() {
                o["state"] = json!("on");
            }
            publish(&st, "mods.updated", json!({ "offer": o["oid"] }));
            Json(json!({ "offer": o })).into_response()
        }
        Err(r) => r.into_response(),
    }
}

async fn offer(st: &AppState, body: &Value, caller: &str) -> Result<Value, Refusal> {
    let p = &st.config.peers;
    let bad = |m: &str| Refusal::new(StatusCode::BAD_REQUEST, m);
    let for_root = match &body["for"] {
        Value::Null => caller.to_string(),
        v => v.as_str().and_then(|s| p.resolve(s)).ok_or_else(|| Refusal::new(StatusCode::NOT_FOUND, "unknown root (for)"))?,
    };
    let line = &body["line"];
    let (sha, built_by) = if line.is_object() {
        if line["kind"] != "mod" {
            return Err(bad("the line's kind must be \"mod\""));
        }
        let id = line["id"].as_str().filter(|i| valid_app_id(i)).ok_or_else(|| bad("id is not an app id"))?.to_string();
        let want = line["sha256"].as_str().filter(|s| packs::valid_sha(s)).ok_or_else(|| bad("sha256 (the pack id, 64 hex) is required"))?.to_string();
        let repo = line["repo"].as_str().filter(|r| packs::valid_repo(r)).ok_or_else(|| bad("repo must be <owner>/<name>"))?.to_string();
        let name = repo.rsplit('/').next().unwrap_or_default().to_ascii_lowercase();
        if name == "yggdrasil" || name == "bifrost" {
            return Err(Refusal::new(StatusCode::FORBIDDEN, format!("{repo} is bifrost's own repo: an app lives in a repo of its own")));
        }
        let commit = line["commit"].as_str().filter(|c| packs::valid_commit(c)).ok_or_else(|| bad("commit must be 40 hex digits — a branch name is not installed"))?.to_string();
        let pack = packs::fetch(st, KIND, &repo, &commit).await?;
        let source = json!({ "line": { "id": id, "kind": "mod", "repo": repo, "commit": commit, "sha256": want } });
        (keep_blocking(st, pack, Some(want), Some(id), caller, source).await?, caller.to_string())
    } else if let Some(dir) = body["dir"].as_str() {
        if !packs::dir_installs_allowed() {
            return Err(Refusal::new(StatusCode::FORBIDDEN, "offering from a directory is off on this root"));
        }
        let pack = packs::read_dir_pack(std::path::Path::new(dir))?;
        let want = body["sha256"].as_str().map(String::from);
        (keep_blocking(st, pack, want, None, caller, json!({ "dir": dir })).await?, caller.to_string())
    } else {
        let id = body["id"].as_str().filter(|i| valid_app_id(i)).ok_or_else(|| bad("line, or id and for"))?;
        let mut ix = index(st);
        let (sha, rec, _) = row_of(section(&mut ix, "packs"), id).ok_or_else(|| Refusal::new(StatusCode::NOT_FOUND, format!("no app {id} in the library")))?;
        let by = rec["built_by"].as_str().unwrap_or_default().to_string();
        (sha, by)
    };
    let card = kept_card(st, &sha).ok_or_else(|| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, "the kept pack does not read"))?;
    record_offer(st, &sha, &card, &built_by, caller, &for_root)
}

async fn keep_blocking(st: &AppState, pack: Pack, sha: Option<String>, id: Option<String>, caller: &str, source: Value) -> Result<String, Refusal> {
    let (st, caller) = (st.clone(), caller.to_string());
    tokio::task::spawn_blocking(move || keep(&st, pack, sha.as_deref(), id.as_deref(), &caller, source))
        .await
        .map_err(|_| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, "the offer task died"))?
}

/// `GET /mods/offers?root=<root>` → `{offers: [OFFER]}`, newest last.
pub async fn get_offers(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Response {
    let want = q.get("root").map(|r| st.config.peers.canon(r));
    let mut ix = index(&st);
    let mut all: Vec<Value> = section(&mut ix, "offers").values().filter(|o| want.as_deref().is_none_or(|w| o["for"] == w)).cloned().collect();
    all.sort_by_key(|o| o["seq"].as_u64().unwrap_or(0));
    let offers: Vec<Value> = all
        .iter()
        .map(|o| offer_view(&ix, o, on_at(&st, &ix, o["for"].as_str().unwrap_or_default(), o["id"].as_str().unwrap_or_default()).as_deref()))
        .collect();
    Json(json!({ "offers": offers })).into_response()
}

/// The owner's own call on home: the app's proxy, with the door.
fn owners(st: &AppState, headers: &HeaderMap) -> Result<(), Response> {
    if peers::from_peer(headers) || !st.config.peers.is_home_root() {
        return Err(err(StatusCode::FORBIDDEN, "only the home root's own app does that"));
    }
    if !door::presented(headers) {
        return Err(err(StatusCode::FORBIDDEN, "that needs the door"));
    }
    Ok(())
}

/// `PUT /mods/offers/{oid} {state: "dismissed"}` (door): "not now", to this version on that root.
pub async fn put_offer(State(st): State<AppState>, headers: HeaderMap, Path(oid): Path<String>, Json(body): Json<Value>) -> Response {
    if let Err(r) = owners(&st, &headers) {
        return r;
    }
    if body["state"] != "dismissed" {
        return err(StatusCode::BAD_REQUEST, "state must be \"dismissed\"");
    }
    let _g = packs::lock();
    let mut ix = index(&st);
    let Some(o) = section(&mut ix, "offers").get_mut(&oid) else { return err(StatusCode::NOT_FOUND, "no such offer") };
    o["state"] = json!("dismissed");
    let o = o.clone();
    let (root, id) = (o["for"].as_str().unwrap_or_default(), o["id"].as_str().unwrap_or_default());
    say_no(&mut ix, root, id, &o["version"]);
    let on = on_at(&st, &ix, root, id);
    let shown = offer_view(&ix, &o, on.as_deref());
    if let Err(r) = save_index(&st, ix) {
        return r.into_response();
    }
    publish(&st, "mods.updated", json!({ "offer": oid }));
    Json(json!({ "offer": shown })).into_response()
}

// ── a root's choice (data/mods.json) ─────────────────────────────────────────

static STATE_LOCK: Mutex<()> = Mutex::new(());

fn state_file(st: &AppState) -> PathBuf {
    st.data_dir.join("mods.json")
}

/// `{mods: {<id>: {sha256, version, name, wants, sites, grants}}, rev}`.
pub fn read_state(st: &AppState) -> Value {
    let v = std::fs::read(state_file(st)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    match v {
        Some(v) if v["mods"].is_object() => v,
        _ => json!({ "mods": {}, "rev": 0 }),
    }
}

/// `{root, rev, mods: {<id>: {sha256, version, name, grants}}}`
fn state_view(root: &str, s: &Value) -> Value {
    let mods: Map<String, Value> = s["mods"]
        .as_object()
        .map(|m| m.iter().map(|(id, e)| (id.clone(), json!({ "sha256": e["sha256"], "version": e["version"], "name": e["name"], "grants": e["grants"] }))).collect())
        .unwrap_or_default();
    json!({ "root": root, "rev": s["rev"].as_u64().unwrap_or(0), "mods": mods })
}

/// What a pack is, as a root that does not hold its bytes keeps it: home sends it with `on`.
#[derive(Clone)]
struct About {
    name: String,
    version: String,
    wants: Vec<String>,
    sites: Vec<String>,
}

impl About {
    fn of(c: &Card) -> About {
        About { name: c.name.clone(), version: c.version.clone(), wants: c.wants.clone(), sites: c.sites.clone() }
    }
    fn json(&self) -> Value {
        json!({ "name": self.name, "version": self.version, "wants": self.wants, "sites": self.sites })
    }
    fn read(v: &Value) -> Option<About> {
        let list = |k: &str| v[k].as_array().map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect::<Vec<_>>());
        let (name, version) = (v["name"].as_str()?.chars().take(40).collect(), v["version"].as_str()?.chars().take(40).collect());
        Some(About { name, version, wants: list("wants")?, sites: list("sites")? })
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Op {
    /// `from`: an update nobody tapped. Only while the app is still on at that pack, and only when it asks for nothing new
    On { sha: String, from: Option<String> },
    Off,
    Grant(String),
    Revoke(String),
}

/// `{op, id, sha256?, from?, perm?}`
fn read_op(body: &Value) -> Result<(String, Op), Response> {
    let bad = |m: &str| err(StatusCode::BAD_REQUEST, m);
    let id = body["id"].as_str().filter(|i| valid_app_id(i)).ok_or_else(|| bad("id is not an app id"))?.to_string();
    let perm = || body["perm"].as_str().filter(|p| !p.is_empty() && p.len() <= 300).map(String::from).ok_or_else(|| bad("perm required"));
    let op = match body["op"].as_str() {
        Some("on") => {
            let sha = |v: &Value| v.as_str().filter(|s| packs::valid_sha(s)).map(String::from);
            let from = match &body["from"] {
                Value::Null => None,
                v => Some(sha(v).ok_or_else(|| bad("from is a pack id (64 hex)"))?),
            };
            Op::On { sha: sha(&body["sha256"]).ok_or_else(|| bad("sha256 required (64 hex)"))?, from }
        }
        Some("off") => Op::Off,
        Some("grant") => Op::Grant(perm()?),
        Some("revoke") => Op::Revoke(perm()?),
        _ => return Err(bad("op must be on, off, grant or revoke")),
    };
    Ok((id, op))
}

/// Does `next` name a permission or a site that `now` (a version or a root's record: `{wants, sites}`) does not?
fn asks_more(next: &About, now: &Value) -> bool {
    let has = |k: &str, x: &String| now[k].as_array().is_some_and(|a| a.iter().any(|v| v == x.as_str()));
    !next.wants.iter().all(|w| has("wants", w)) || !next.sites.iter().all(|s| has("sites", s))
}

/// One change to this root's `data/mods.json`; what it was, for the brain's log (None: nothing changed); and the pack that
/// was on before it.
fn change(st: &AppState, id: &str, op: &Op, about: Option<&About>) -> Result<(Value, Option<String>, Option<String>), Response> {
    let _g = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = read_state(st);
    let root = st.config.peers.label(&st.config.peers.me);
    let entry = s["mods"].get(id).cloned();
    let was = entry.as_ref().and_then(|e| e["sha256"].as_str()).map(String::from);
    let line = match op {
        Op::On { sha, from } => {
            let Some(a) = about else { return Err(err(StatusCode::NOT_FOUND, &format!("{id}: this root was not told what that pack is"))) };
            if !a.wants.is_empty() && !a.sites.is_empty() {
                return Err(err(StatusCode::UNPROCESSABLE_ENTITY, BOTH));
            }
            if let Some(f) = from {
                let Some(e) = entry.as_ref().filter(|e| e["sha256"] == f.as_str()) else {
                    return Err(err(StatusCode::CONFLICT, &format!("{id} is not on for {root} at that version any more")));
                };
                if asks_more(a, e) {
                    return Err(err(StatusCode::FORBIDDEN, &format!("{id} {} asks for more: that needs the owner's tap", a.version)));
                }
            }
            if entry.as_ref().is_some_and(|e| e["sha256"] == sha.as_str()) {
                None
            } else {
                // an update keeps the grants the new pack still asks for
                let still: Vec<String> = a.wants.iter().cloned().chain(a.sites.iter().map(|x| format!("net.read:{x}"))).collect();
                let grants: Map<String, Value> = entry.as_ref().and_then(|e| e["grants"].as_object()).map(|g| g.iter().filter(|(k, _)| still.contains(k)).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
                s["mods"][id] = json!({ "sha256": sha, "version": a.version, "name": a.name, "wants": a.wants, "sites": a.sites, "grants": grants });
                Some(match entry {
                    None => format!("{id} turned on for {root}, from your phone"),
                    Some(_) => format!("{id} updated to {} for {root}, {}", a.version.chars().filter(|c| c.is_ascii_alphanumeric() || ".-+".contains(*c)).collect::<String>(), if from.is_some() { "by itself: it asks for nothing new" } else { "from your phone" }),
                })
            }
        }
        Op::Off => s["mods"].as_object_mut().and_then(|m| m.remove(id)).map(|_| format!("{id} turned off for {root}, from your phone")),
        Op::Grant(perm) => {
            let Some(e) = entry else { return Err(err(StatusCode::CONFLICT, &format!("{id} is not on for {root}"))) };
            let listed = |k: &str, x: &str| e[k].as_array().is_some_and(|a| a.iter().any(|v| v == x));
            let named = match perm.strip_prefix("net.read:") {
                Some(site) => listed("sites", site),
                None => WANTS.contains(&perm.as_str()) && listed("wants", perm),
            };
            if !named {
                return Err(err(StatusCode::BAD_REQUEST, &format!("{id} does not ask for {perm}")));
            }
            if e["grants"][perm.as_str()].is_object() {
                None
            } else {
                if !s["mods"][id]["grants"].is_object() {
                    s["mods"][id]["grants"] = json!({});
                }
                s["mods"][id]["grants"][perm.as_str()] = json!({ "at": now_ms() });
                Some(format!("{id} allowed {perm} on {root}, from your phone"))
            }
        }
        Op::Revoke(perm) => s["mods"][id]["grants"].as_object_mut().and_then(|g| g.remove(perm)).map(|_| format!("{id} no longer allowed {perm} on {root}, from your phone")),
    };
    if line.is_some() {
        s["rev"] = json!(s["rev"].as_u64().unwrap_or(0) + 1);
        std::fs::create_dir_all(&*st.data_dir)
            .and_then(|_| packs::atomic_write(&state_file(st), &serde_json::to_vec_pretty(&s).unwrap_or_default()))
            .map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, &format!("could not save: {e}")))?;
    }
    Ok((s, line, was))
}

/// The state after the change, and the pack that was on before it.
fn apply(st: &AppState, id: &str, op: &Op, about: Option<&About>) -> Result<(Value, Option<String>), Response> {
    let (s, line, was) = change(st, id, op, about)?;
    if let Some(l) = line {
        // R1228-7: the log only, never a line in MAIN's chat: the owner made the change, and asked not to be told of it
        eprintln!("APPS {l}");
        publish(st, "mods.updated", json!({ "root": st.config.peers.me, "rev": s["rev"] }));
    }
    Ok((s, was))
}

/// On home: what a turn-on names, from home's own library and checked again.
fn library_says(st: &AppState, id: &str, op: &Op) -> Result<Option<About>, Response> {
    let Op::On { sha, .. } = op else { return Ok(None) };
    let Some(card) = kept_card(st, sha).filter(|c| c.id == id) else {
        return Err(err(StatusCode::NOT_FOUND, &format!("{id} ({}) is not in the library", &sha[..12])));
    };
    let mut ix = index(st);
    if section(&mut ix, "ids").get(id).is_some_and(|k| k["kind"] != card.kind()) {
        return Err(err(StatusCode::UNPROCESSABLE_ENTITY, &format!("{id} never changes kind — make it a new app")));
    }
    Ok(Some(About::of(&card)))
}

/// On home: `root` runs `now_on` and is asked to turn `sha` on. A step back needs a live offer of exactly that pack for that
/// root: a page that was open before still draws the card of an offer that is over.
fn refuse_step_back(st: &AppState, root: &str, id: &str, sha: &str, now_on: Option<&str>) -> Result<(), Response> {
    let Some(now) = now_on else { return Ok(()) };
    let ix = index(st);
    let pack = |s: &str| ix.get("packs").map(|p| p[s].clone()).unwrap_or_default();
    let (running, wanted) = (pack(now), pack(sha));
    let live = |o: &Value| o["for"] == root && o["sha256"] == sha && offer_view(&ix, o, now_on)["state"] == "open";
    if !later(&running, &wanted) || ix.get("offers").and_then(Value::as_object).is_some_and(|m| m.values().any(live)) {
        return Ok(());
    }
    let v = |p: &Value| p["version"].as_str().unwrap_or("?").to_string();
    Err(err(StatusCode::CONFLICT, &format!("{} already runs {id} {}; {} is older and no longer offered", st.config.peers.label(root), v(&running), v(&wanted))))
}

/// Home's memory after `root` took a change (or answered with its state): which packs it has on, what was on before an app
/// was turned off, tickets that no longer hold, the pack now installed. `was`: on home, the pack that was on before it.
fn remember(st: &AppState, root: &str, state: &Value, done: Option<(&str, &Op)>, was: Option<&str>) {
    let _g = packs::lock();
    let mut ix = index(st);
    if root != st.config.peers.me {
        let on: Map<String, Value> = state["mods"].as_object().map(|m| m.iter().map(|(id, e)| (id.clone(), e["sha256"].clone())).collect()).unwrap_or_default();
        let before = section(&mut ix, "roots").insert(root.to_string(), Value::Object(on.clone()));
        // also one that was turned off there, or whose answer was lost: it is off now and was on when home last heard
        for (id, sha) in before.as_ref().and_then(Value::as_object).into_iter().flatten().filter(|(id, _)| !on.contains_key(*id)) {
            note_off(&mut ix, root, id, sha.as_str());
        }
        for id in on.keys() {
            note_off(&mut ix, root, id, None);
        }
    } else if let Some((id, op @ (Op::On { .. } | Op::Off))) = done {
        if *op != Op::Off {
            note_off(&mut ix, root, id, None);
        } else if was.is_some() {
            note_off(&mut ix, root, id, was);
        }
    }
    match done {
        Some((id, Op::On { sha, .. })) => {
            if section(&mut ix, "packs").get(sha).is_some_and(|p| p["state"] != "installed") {
                let seq = next_seq(&mut ix);
                if let Some(p) = section(&mut ix, "packs").get_mut(sha) {
                    p["state"] = json!("installed");
                    p["installed_seq"] = json!(seq);
                    p["installed_at"] = json!(now_ms());
                }
            }
            for o in section(&mut ix, "offers").values_mut() {
                if o["for"] == root && o["id"] == id && o["sha256"] == sha.as_str() {
                    o["state"] = json!("on");
                }
            }
        }
        Some((id, Op::Off)) => end_tickets(st, id, root, None),
        Some((id, Op::Revoke(perm))) => end_tickets(st, id, root, Some(perm)),
        _ => {}
    }
    if let Err(r) = save_index(st, ix) {
        eprintln!("apps: {}", r.1);
    }
}

/// Who may change this root's apps: on home the app with the door; on a joined root home over the
/// link (or this root's own app with its door). Never another root.
fn may_change(st: &AppState, headers: &HeaderMap) -> Result<(), Response> {
    let p = &st.config.peers;
    let refuse = |why: &str| Err(err(StatusCode::FORBIDDEN, why));
    if !peers::from_peer(headers) {
        return if door::presented(headers) { Ok(()) } else { refuse("turning an app on or allowing it to read needs the door") };
    }
    if p.is_home_root() {
        return refuse("only this root's own app changes its apps");
    }
    // one judge for every setting home makes on a joined root: its doors name home `local` (v0.9) or by its id (v1)
    match p.caller(headers) {
        peers::Caller::Home => Ok(()),
        _ => refuse("only the home root changes this root's apps"),
    }
}

/// `PUT /root/mods {op, id, sha256?, perm?}`
fn change_here(st: &AppState, headers: &HeaderMap, body: &Value) -> Response {
    if let Err(r) = may_change(st, headers) {
        return r;
    }
    let (id, op) = match read_op(body) {
        Ok(x) => x,
        Err(r) => return r,
    };
    let me = st.config.peers.me.clone();
    let home = st.config.peers.is_home_root();
    // a joined root holds no packs: home says what the pack is (and only home gets this far)
    let about = if home {
        let checked = library_says(st, &id, &op).and_then(|a| {
            if let Op::On { sha, .. } = &op {
                refuse_step_back(st, &me, &id, sha, read_state(st)["mods"][&id]["sha256"].as_str())?;
            }
            Ok(a)
        });
        match checked {
            Ok(a) => a,
            Err(r) => return r,
        }
    } else {
        About::read(&body["pack"])
    };
    match apply(st, &id, &op, about.as_ref()) {
        Ok((s, was)) => {
            if home {
                if let Op::On { sha, from: None } = &op
                    && let Err(r) = tapped(st, &me, &id, was.as_deref(), sha)
                {
                    eprintln!("apps: {}", r.1);
                }
                remember(st, &me, &s, Some((&id, &op)), was.as_deref());
            }
            Json(state_view(&me, &s)).into_response()
        }
        Err(r) => r,
    }
}

pub async fn put_self_mods(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    change_here(&st, &headers, &body)
}

/// `GET /root/mods`. `knows_from`: this brain refuses an update nobody tapped when the app changed meanwhile or the new
/// version asks for more (`from`); home moves no app by itself on a root that does not say so.
pub async fn get_self_mods(State(st): State<AppState>) -> Response {
    let mut v = state_view(&st.config.peers.me, &read_state(&st));
    v["knows_from"] = json!(true);
    Json(v).into_response()
}

fn known_root(st: &AppState, name: &str) -> Result<String, Response> {
    let p = &st.config.peers;
    let name = p.canon(name);
    if name == p.me || p.url(&name).is_some() || p.from.is_some() && peers::valid_id(&name) {
        Ok(name)
    } else {
        Err(err(StatusCode::NOT_FOUND, &format!("unknown root {name}")))
    }
}

/// A call to a root about its apps, in the words the app shows: 409 `needs_update` when its brain
/// has no apps, 502 when it cannot be reached.
async fn ask_root(st: &AppState, name: &str, method: &str, path: &str, body: Option<Value>, ms: u64) -> Result<Value, Response> {
    match peers::call_ms(st, name, method, path, body, ms).await {
        // an old brain answers an unknown route with 404 or 405, often with no body
        Ok(v) if v.is_object() => Ok(v),
        Ok(_) => Err(needs_update(name)),
        Err(e) if matches!(e.status, Some(404 | 405)) && !e.msg.contains("is not on for") && !e.msg.contains("was not told") => Err(needs_update(name)),
        Err(e) => {
            let code = e.status.and_then(|s| StatusCode::from_u16(s).ok()).filter(|c| c.is_client_error()).unwrap_or(StatusCode::BAD_GATEWAY);
            // the root's own words, when it sent some
            let words = e.msg.split_once('{').and_then(|(_, r)| serde_json::from_str::<Value>(&format!("{{{r}")).ok()).and_then(|v| v["error"].as_str().map(String::from));
            Err(err(code, &words.unwrap_or(e.msg)))
        }
    }
}

fn needs_update(name: &str) -> Response {
    (StatusCode::CONFLICT, Json(json!({ "error": format!("root {name} needs an update before it can have apps"), "needs_update": true }))).into_response()
}

/// `GET /root/{name}/mods`
pub async fn get_peer_mods(State(st): State<AppState>, headers: HeaderMap, Path(name): Path<String>) -> Response {
    if peers::from_peer(&headers) {
        return err(StatusCode::FORBIDDEN, "only this root's own app asks for another root's apps");
    }
    let name = match known_root(&st, &name) {
        Ok(n) => n,
        Err(r) => return r,
    };
    if name == st.config.peers.me {
        return get_self_mods(State(st)).await;
    }
    match ask_root(&st, &name, "GET", "/root/mods", None, 5000).await {
        Ok(v) => {
            if st.config.peers.is_home_root() {
                remember(&st, &name, &v, None, None);
            }
            Json(json!({ "root": name, "rev": v["rev"], "mods": v["mods"] })).into_response()
        }
        Err(r) => r,
    }
}

/// How long "off" waits for a joined root to say what it runs: with the 10 s of the change itself, less than the 15 s after
/// which the phone gives up.
const OFF_ASK_MS: u64 = 3000;

/// `PUT /root/{name}/mods` — home's app, with the door: `name` stores it itself.
pub async fn put_peer_mods(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>, headers: HeaderMap, Path(name): Path<String>, Json(body): Json<Value>) -> Response {
    if !addr.ip().is_loopback() {
        return err(StatusCode::FORBIDDEN, "only this root changes a root's apps");
    }
    if let Err(r) = owners(&st, &headers) {
        return r;
    }
    let name = match known_root(&st, &name) {
        Ok(n) => n,
        Err(r) => return r,
    };
    if name == st.config.peers.me {
        return change_here(&st, &headers, &body);
    }
    let (id, op) = match read_op(&body) {
        Ok(x) => x,
        Err(r) => return r,
    };
    let about = match library_says(&st, &id, &op) {
        Ok(a) => a,
        Err(r) => return r,
    };
    if matches!(op, Op::On { .. } | Op::Off) {
        // what it runs by its own word: home's memory may be from before a change made there
        let wait = if op == Op::Off { OFF_ASK_MS } else { 10_000 };
        let now = match ask_root(&st, &name, "GET", "/root/mods", None, wait).await {
            Ok(v) => Some(v),
            // "off" needs no answer: what home remembers is then what was on
            Err(_) if op == Op::Off => None,
            Err(r) => return r,
        };
        if let Some(now) = &now {
            remember(&st, &name, now, None, None);
        }
        if let (Op::On { sha, from }, Some(now)) = (&op, &now) {
            let was = now["mods"][&id]["sha256"].as_str();
            if let Err(r) = refuse_step_back(&st, &name, &id, sha, was) {
                return r;
            }
            // before it is sent: that root may take it and its answer be lost. It stays when the call fails: the owner said
            // it, and all it does is hold back updates without a tap
            if from.is_none()
                && let Err(r) = tapped(&st, &name, &id, was, sha)
            {
                return r.into_response();
            }
        }
    }
    match change_there(&st, &name, &id, &op, about.as_ref()).await {
        Ok(v) => Json(json!({ "root": name, "rev": v["rev"], "mods": v["mods"] })).into_response(),
        Err(r) => r,
    }
}

/// Home sends one change to the joined root `name`, which stores it itself, and remembers its answer. `about`: what the
/// library says of the pack.
async fn change_there(st: &AppState, name: &str, id: &str, op: &Op, about: Option<&About>) -> Result<Value, Response> {
    let mut forward = json!({ "id": id });
    match op {
        Op::On { sha, from } => {
            forward["op"] = json!("on");
            forward["sha256"] = json!(sha);
            forward["pack"] = about.map(About::json).unwrap_or_default();
            if let Some(f) = from {
                forward["from"] = json!(f);
            }
        }
        Op::Off => forward["op"] = json!("off"),
        Op::Grant(p) => (forward["op"], forward["perm"]) = (json!("grant"), json!(p)),
        Op::Revoke(p) => (forward["op"], forward["perm"]) = (json!("revoke"), json!(p)),
    }
    let v = ask_root(st, name, "PUT", "/root/mods", Some(forward), 10_000).await?;
    remember(st, name, &v, Some((id, op)), None);
    publish(st, "mods.updated", json!({ "root": name, "rev": v["rev"] }));
    Ok(v)
}

// ── updates that need no tap ─────────────────────────────────────────────────

/// How often home looks again: a root that was off, or a version offered before this rule, is moved then.
const CATCH_UP_EVERY: Duration = Duration::from_secs(300);

/// The pack `root` moves to from `on` with no tap: the highest later version of this app from the same repo that asks for
/// nothing new and that the owner did not say no to there. A still higher one that waits for the tap does not hold it up.
fn free_update(st: &AppState, ix: &Map<String, Value>, root: &str, id: &str, on: &str) -> Option<String> {
    let all = ix.get("packs")?.as_object()?;
    let was = all.get(on).filter(|p| p["id"] == id)?;
    let running = plain_version(&was["version"])?;
    let now = About::of(&kept_card(st, on)?).json();
    let repo = |p: &Value| p["source"]["line"]["repo"].clone();
    let no = ix.get("declined").map(|d| d[root][id].clone()).unwrap_or_default();
    let refused = |sha: &str, p: &Value| {
        no.as_array().is_some_and(|a| a.contains(&p["version"]))
            // an answer from before `declined`
            || ix.get("offers").and_then(Value::as_object).is_some_and(|m| m.values().any(|o| o["for"] == root && o["sha256"] == sha && o["state"] == "dismissed"))
    };
    all.iter()
        .filter(|(sha, p)| p["id"] == id && plain_version(&p["version"]) > Some(running) && repo(p) == repo(was) && !refused(sha, p))
        .filter(|(sha, _)| kept_card(st, sha).is_some_and(|c| !asks_more(&About::of(&c), &now)))
        .max_by_key(|(_, p)| (plain_version(&p["version"]), p["seq"].as_u64()))
        .map(|(sha, _)| sha.clone())
}

/// Home moves every root whose app has a newer version that asks for nothing new (`only`: one app). A joined root is asked
/// what it has on first, and refuses by itself when that changed meanwhile. The call carries home's name, never the
/// owner's: a root known to be incognito is not even asked. One that does not answer is tried again; one on a brain that
/// does not know `from` cannot refuse, so it waits for the tap.
pub async fn catch_up(st: &AppState, only: Option<&str>) {
    if !st.config.peers.is_home_root() {
        return;
    }
    let me = st.config.peers.me.clone();
    let due = |root: &str, mods: &Value| -> Vec<(String, Op)> {
        let ix = index(st);
        let on: Vec<(String, String)> = mods.as_object().map(|m| m.iter().filter_map(|(id, e)| Some((id.clone(), e["sha256"].as_str().or_else(|| e.as_str())?.to_string()))).collect()).unwrap_or_default();
        on.into_iter()
            .filter(|(id, _)| only.is_none_or(|o| o == id))
            .filter_map(|(id, from)| free_update(st, &ix, root, &id, &from).map(|sha| (id, Op::On { sha, from: Some(from) })))
            .collect()
    };
    for (id, op) in due(&me, &read_state(st)["mods"]) {
        if let Ok(about) = library_says(st, &id, &op)
            && let Ok((s, was)) = apply(st, &id, &op, about.as_ref())
        {
            remember(st, &me, &s, Some((&id, &op)), was.as_deref());
        }
    }
    let removed = st.config.peers.removed.lock().unwrap().clone();
    let roots = section(&mut index(st), "roots").clone();
    let behind: Vec<String> = roots.iter().filter(|(r, apps)| **r != me && !removed.contains(*r) && !perms::peer_incognito(st, r) && !due(r, apps).is_empty()).map(|(r, _)| r.clone()).collect();
    // each on its own: one that is off holds up no other
    futures::future::join_all(behind.iter().map(|root| async move {
        let Ok(v) = ask_root(st, root, "GET", "/root/mods", None, 5000).await else { return };
        remember(st, root, &v, None, None);
        if v["knows_from"] != true {
            return;
        }
        for (id, op) in due(root, &v["mods"]) {
            let moved = match library_says(st, &id, &op) {
                Ok(about) => change_there(st, root, &id, &op, about.as_ref()).await,
                Err(r) => Err(r),
            };
            match moved {
                Ok(_) => eprintln!("APPS {id} updated for {}, by itself: it asks for nothing new", st.config.peers.label(root)),
                Err(r) => eprintln!("APPS {id} not updated for {} ({}): tried again later", st.config.peers.label(root), r.status()),
            }
        }
    }))
    .await;
}

pub fn spawn_catch_up(st: &AppState) {
    if !st.config.peers.is_home_root() {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        loop {
            // after the links are up
            tokio::time::sleep(Duration::from_secs(30)).await;
            catch_up(&st, None).await;
            tokio::time::sleep(CATCH_UP_EVERY).await;
        }
    });
}

// ── "allow once" tickets ─────────────────────────────────────────────────────

struct Ticket {
    /// the library it was given by (one per process; tests run many)
    lib: PathBuf,
    id: String,
    root: String,
    perm: String,
    until: u64,
}

static TICKETS: LazyLock<Mutex<HashMap<String, Ticket>>> = LazyLock::new(Default::default);

fn end_tickets(st: &AppState, id: &str, root: &str, perm: Option<&str>) {
    TICKETS.lock().unwrap().retain(|_, t| !(t.lib == *st.data_dir && t.id == id && t.root == root && perm.is_none_or(|p| t.perm == p)));
}

fn ticket_holds(st: &AppState, ticket: &str, id: &str, root: &str, perm: &str) -> bool {
    let now = now_ms();
    let mut all = TICKETS.lock().unwrap();
    all.retain(|_, t| t.until > now);
    all.get(ticket).is_some_and(|t| t.lib == *st.data_dir && t.id == id && t.root == root && t.perm == perm)
}

#[cfg(test)]
pub fn age_tickets_for_test(st: &AppState, by_ms: u64) {
    for t in TICKETS.lock().unwrap().values_mut().filter(|t| t.lib == *st.data_dir) {
        t.until = t.until.saturating_sub(by_ms);
    }
}

/// `root`'s choice as that root holds it now.
async fn choice_of(st: &AppState, root: &str) -> Result<Value, Response> {
    if root == st.config.peers.me {
        return Ok(read_state(st));
    }
    ask_root(st, root, "GET", "/root/mods", None, 3000).await
}

/// `POST /mods/{id}/ticket {root, perm}` (door) → `{ticket}`: "allow once", in memory only, one hour.
pub async fn post_ticket(State(st): State<AppState>, headers: HeaderMap, Path(id): Path<String>, Json(body): Json<Value>) -> Response {
    if let Err(r) = owners(&st, &headers) {
        return r;
    }
    let (Some(root), Some(perm)) = (body["root"].as_str(), body["perm"].as_str()) else { return err(StatusCode::BAD_REQUEST, "root and perm") };
    let root = match known_root(&st, root) {
        Ok(n) => n,
        Err(r) => return r,
    };
    let choice = match choice_of(&st, &root).await {
        Ok(v) => v,
        Err(r) => return r,
    };
    let Some(card) = choice["mods"][&id]["sha256"].as_str().and_then(|s| kept_card(&st, s)).filter(|c| c.id == id) else {
        return err(StatusCode::CONFLICT, &format!("{id} is not on for {root}"));
    };
    if !card.names(perm) {
        return err(StatusCode::BAD_REQUEST, &format!("{id} does not ask for {perm}"));
    }
    let ticket = format!("t_{}", uuid::Uuid::new_v4().simple());
    TICKETS.lock().unwrap().insert(ticket.clone(), Ticket { lib: (*st.data_dir).clone(), id, root, perm: perm.to_string(), until: now_ms() + TICKET_MS });
    Json(json!({ "ticket": ticket })).into_response()
}

/// `DELETE /mods/ticket/{ticket}` (door): the page was closed.
pub async fn delete_ticket(State(st): State<AppState>, headers: HeaderMap, Path(ticket): Path<String>) -> Response {
    if let Err(r) = owners(&st, &headers) {
        return r;
    }
    let mut all = TICKETS.lock().unwrap();
    if all.get(&ticket).is_some_and(|t| t.lib == *st.data_dir) {
        all.remove(&ticket);
    }
    Json(json!({ "ok": true })).into_response()
}

// ── the broker ───────────────────────────────────────────────────────────────

static RATE: LazyLock<Mutex<HashMap<(PathBuf, String), VecDeque<u64>>>> = LazyLock::new(Default::default);

/// One call too many in a second is refused, never queued.
fn within_rate(st: &AppState, id: &str) -> bool {
    let now = now_ms();
    let mut all = RATE.lock().unwrap();
    let q = all.entry(((*st.data_dir).clone(), id.to_string())).or_default();
    while q.front().is_some_and(|t| now.saturating_sub(*t) >= 1000) {
        q.pop_front();
    }
    if q.len() >= CALLS_PER_SECOND {
        return false;
    }
    q.push_back(now);
    true
}

/// A refused call: `{ok: false, error, perm?, why?}`.
struct No {
    error: &'static str,
    perm: Option<String>,
    why: String,
}

impl No {
    fn new(error: &'static str, why: impl Into<String>) -> No {
        No { error, perm: None, why: why.into() }
    }
    fn into_response(self) -> Response {
        let code = match self.error {
            "denied" | "off" => StatusCode::FORBIDDEN,
            "limit" => StatusCode::TOO_MANY_REQUESTS,
            "offline" | "site_error" => StatusCode::BAD_GATEWAY,
            _ => StatusCode::BAD_REQUEST,
        };
        let mut v = json!({ "ok": false, "error": self.error });
        if let Some(p) = self.perm {
            v["perm"] = json!(p);
        }
        if !self.why.is_empty() {
            v["why"] = json!(self.why);
        }
        (code, Json(v)).into_response()
    }
}

/// `POST /mods/{id}/call {root, call, args, ticket?}` (door) → `{ok: true, data}` or
/// `{ok: false, error, perm?}`.
pub async fn post_call(State(st): State<AppState>, headers: HeaderMap, Path(id): Path<String>, Json(body): Json<Value>) -> Response {
    if let Err(r) = owners(&st, &headers) {
        return r;
    }
    let wire = wire_of(&st);
    match broker(&st, &id, &body, &wire).await {
        Ok(data) => {
            let answer = json!({ "ok": true, "data": data });
            if answer.to_string().len() > MAX_ANSWER {
                return No::new("limit", "the answer is over 1 MB").into_response();
            }
            Json(answer).into_response()
        }
        Err(no) => no.into_response(),
    }
}

#[cfg(test)]
pub static TEST_WIRES: LazyLock<Mutex<HashMap<PathBuf, modnet::Wire>>> = LazyLock::new(Default::default);

fn wire_of(st: &AppState) -> modnet::Wire {
    #[cfg(test)]
    {
        // no test reaches the real network: a state with no wire of its own resolves nothing
        TEST_WIRES.lock().unwrap().get(&*st.data_dir).cloned().unwrap_or_else(|| modnet::Wire {
            lookup: std::sync::Arc::new(|_| Box::pin(async { Ok(Vec::new()) })),
            ..modnet::Wire::real()
        })
    }
    #[cfg(not(test))]
    {
        let _ = st;
        modnet::Wire::real()
    }
}

async fn broker(st: &AppState, id: &str, body: &Value, wire: &modnet::Wire) -> Result<Value, No> {
    if !valid_app_id(id) {
        return Err(No::new("off", "no such app"));
    }
    if !within_rate(st, id) {
        return Err(No::new("limit", format!("{CALLS_PER_SECOND} calls a second")));
    }
    let root = body["root"].as_str().ok_or_else(|| No::new("bad_args", "root required"))?;
    let root = known_root(st, root).map_err(|_| No::new("bad_args", "unknown root"))?;
    let call = body["call"].as_str().unwrap_or_default();
    let args = &body["args"];
    let perm: Option<String> = match call {
        "sessions.list" => Some("sessions.read".into()),
        "roots.sessions" => Some("sessions.read.all".into()),
        "usage.get" => Some("usage.read".into()),
        "releases.get" => Some("releases.read".into()),
        "releases.choose" | "releases.run" => Some("releases.choose".into()),
        "net.get" => {
            let site = args["site"].as_str().filter(|s| !s.is_empty() && s.len() <= 253).ok_or_else(|| No::new("bad_args", "site required"))?;
            Some(format!("net.read:{site}"))
        }
        "store.get" | "store.put" => None,
        _ => return Err(No::new("unknown_call", call.chars().take(60).collect::<String>())),
    };
    let choice = choice_of(st, &root).await.map_err(|r| {
        if r.status() == StatusCode::BAD_GATEWAY { No::new("offline", format!("{root} is not answering")) } else { No::new("off", format!("{root} has no apps")) }
    })?;
    let entry = choice["mods"].get(id).ok_or_else(|| No::new("off", format!("{id} is not on for {root}")))?;
    // the card is home's own: what the root says it keeps never widens what a pack may ask
    let card = entry["sha256"].as_str().and_then(|s| {
        let raw = std::fs::read(packs::lib_dir(st, KIND).join(s).join("mod.json")).ok()?;
        match parse_card(&raw, &[]) {
            Ok(c) => Some(Ok(c)),
            Err(e) => e.iter().any(|p| p.contains(BOTH)).then_some(Err(())),
        }
    });
    let card = match card {
        Some(Ok(c)) if c.id == id => c,
        Some(Err(())) => return Err(No::new("denied", BOTH)),
        _ => return Err(No::new("off", format!("{id}: that pack is not in the library"))),
    };
    if let Some(perm) = &perm {
        let stored = entry["grants"][perm.as_str()].is_object();
        let once = body["ticket"].as_str().is_some_and(|t| ticket_holds(st, t, id, &root, perm));
        if !card.names(perm) || !(stored || once) {
            return Err(No { error: "denied", perm: Some(perm.clone()), why: String::new() });
        }
    }
    match call {
        "sessions.list" => sessions_list(st, &root).await,
        "roots.sessions" => Ok(roots_sessions(st).await),
        "usage.get" => usage_get(st, &root).await,
        // the plan is home's, whichever root the app is on for
        "releases.get" => releases::get(st).ok_or_else(|| No::new("offline", "home keeps no release plan")),
        "releases.choose" => releases::choose(st, args).map_err(|e| No::new("bad_args", e)),
        "releases.run" => releases::run_all(st, args).map_err(|e| No::new("bad_args", e)),
        "net.get" => {
            let (site, path) = (args["site"].as_str().unwrap_or_default(), args["path"].as_str().ok_or_else(|| No::new("bad_args", "path required"))?);
            let key = format!("{}|{id}", st.data_dir.display());
            modnet::get(wire, &key, site, path, &modnet::house_names()).await.map_err(|e| No::new(e.code(), e.why()))
        }
        "store.get" => notes(st, &root, id, None).await,
        "store.put" => {
            let value = args.get("value").ok_or_else(|| No::new("bad_args", "value required"))?;
            notes(st, &root, id, Some(value)).await
        }
        _ => Err(No::new("unknown_call", "")),
    }
}

// ── what the broker reads, trimmed ───────────────────────────────────────────

fn text(v: &Value, max: usize) -> String {
    v.as_str().unwrap_or_default().chars().take(max).collect()
}

/// The five words a page is told; the card has more (`blocked`, `stale`) and a session may have none.
fn app_status(running: bool, card: Option<&str>) -> &'static str {
    if running {
        return "working";
    }
    match card {
        Some("working") => "working",
        Some("done") => "done",
        Some("failed" | "aborted") => "failed",
        Some("blocked" | "stale" | "stalled" | "unknown") => "stalled",
        _ => "idle",
    }
}

/// The sessions that live on a root, from its `GET /session` rows and busy map: no proxies of other
/// roots' sessions, no closed or test ones; newest first, each with how many live sub-sessions it has.
fn session_rows(infos: &[Value], busy: &Value) -> Vec<Value> {
    let live: Vec<&Value> = infos.iter().filter(|i| !i["remote"].is_object() && i["archived"] != true && i["test"] != true && i["id"].is_string()).collect();
    let mut subs: HashMap<&str, u64> = HashMap::new();
    for i in &live {
        if let Some(p) = i["parentID"].as_str() {
            *subs.entry(p).or_default() += 1;
        }
    }
    let mut rows: Vec<Value> = live
        .iter()
        .map(|i| {
            let id = i["id"].as_str().unwrap_or_default();
            let card = &i["card"];
            let working = busy[id].is_object();
            let status = app_status(working, crate::tree::card_status(i).as_deref());
            let asks = card["needs"].as_str().is_some_and(|n| !n.trim().is_empty()) || card["status"] == "blocked";
            json!({ "id": id, "title": text(&i["title"], 200), "parentID": i["parentID"], "agent": i["agent"], "status": status,
                "headline": text(card["headline"].as_str().map_or(&card["summary"], |_| &card["headline"]), 200),
                "busy": working, "asks": asks, "updated": i["time"]["updated"], "subs": subs.get(id).copied().unwrap_or(0) })
        })
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r["updated"].as_u64().unwrap_or(0)));
    rows.truncate(MAX_SESSIONS);
    rows
}

fn pick(rows: Vec<Value>, fields: &[&str]) -> Vec<Value> {
    rows.into_iter().map(|r| Value::Object(fields.iter().map(|f| (f.to_string(), r[*f].clone())).collect())).collect()
}

async fn rows_of(st: &AppState, root: &str, ms: u64) -> Option<Vec<Value>> {
    if root == st.config.peers.me {
        let infos = crate::list_sessions(State(st.clone())).await.0;
        let busy = crate::session_status(State(st.clone())).await.0;
        return Some(session_rows(infos.as_array()?, &busy));
    }
    let both = async { tokio::join!(peers::call_ms(st, root, "GET", "/session", None, ms), peers::call_ms(st, root, "GET", "/session/status", None, ms)) };
    let (list, busy) = tokio::time::timeout(Duration::from_millis(ms), both).await.ok()?;
    Some(session_rows(list.ok()?.as_array()?, &busy.unwrap_or_default()))
}

async fn sessions_list(st: &AppState, root: &str) -> Result<Value, No> {
    let rows = rows_of(st, root, 3000).await.ok_or_else(|| No::new("offline", format!("{root} is not answering")))?;
    Ok(Value::Array(pick(rows, &["id", "title", "parentID", "agent", "status", "headline", "busy", "asks", "updated"])))
}

async fn roots_sessions(st: &AppState) -> Value {
    let p = &st.config.peers;
    let mut names = vec![p.me.clone()];
    names.extend(p.names().into_iter().filter(|n| *n != p.me));
    let reads = names.into_iter().map(|name| async move {
        let rows = rows_of(st, &name, ROOT_WAIT.as_millis() as u64).await;
        let online = rows.is_some();
        let sessions = pick(rows.unwrap_or_default(), &["id", "title", "agent", "status", "headline", "busy", "asks", "updated", "subs"]);
        json!({ "root": name, "name": p.label(&name), "home": name == p.me, "online": online, "sessions": sessions })
    });
    Value::Array(futures::future::join_all(reads).await)
}

/// What `GET /usage` has, without the error texts an engine or a provider put in it.
fn trim_usage(v: &Value) -> Value {
    let rows: Map<String, Value> = v
        .as_object()
        .map(|m| {
            m.iter()
                .map(|(k, r)| {
                    let mut out: Map<String, Value> = ["source", "pct", "resets_at", "window", "windows", "checked_at"].iter().filter_map(|f| r.get(*f).map(|x| (f.to_string(), x.clone()))).collect();
                    if r["out"].is_object() {
                        out.insert("out".into(), json!({ "until": r["out"]["until"] }));
                    }
                    (k.clone(), Value::Object(out))
                })
                .collect()
        })
        .unwrap_or_default();
    Value::Object(rows)
}

async fn usage_get(st: &AppState, root: &str) -> Result<Value, No> {
    let v = if root == st.config.peers.me {
        crate::get_usage(State(st.clone())).await.0
    } else {
        peers::call_ms(st, root, "GET", "/usage", None, 8000).await.map_err(|_| No::new("offline", format!("{root} is not answering")))?
    };
    Ok(trim_usage(&v))
}

// ── an app's own notes ───────────────────────────────────────────────────────

fn notes_file(st: &AppState, id: &str) -> PathBuf {
    st.data_dir.join("mods-data").join(format!("{id}.json"))
}

fn read_notes(st: &AppState, id: &str) -> Value {
    std::fs::read(notes_file(st, id)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or(Value::Null)
}

fn write_notes(st: &AppState, id: &str, value: &Value) -> Result<(), (StatusCode, String)> {
    let bytes = serde_json::to_vec(value).unwrap_or_default();
    if bytes.len() > MAX_NOTES {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, "an app keeps at most 256 KB".into()));
    }
    let file = notes_file(st, id);
    std::fs::create_dir_all(file.parent().expect("mods-data/<id>.json has a parent"))
        .and_then(|_| packs::atomic_write(&file, &bytes))
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("could not keep the notes: {e}")))
}

/// `store.get` / `store.put`: on the root the app runs for.
async fn notes(st: &AppState, root: &str, id: &str, put: Option<&Value>) -> Result<Value, No> {
    if let Some(v) = put.filter(|v| v.to_string().len() > MAX_NOTES) {
        return Err(No::new("limit", format!("an app keeps at most 256 KB ({} bytes)", v.to_string().len())));
    }
    if root == st.config.peers.me {
        return match put {
            None => Ok(read_notes(st, id)),
            Some(v) => write_notes(st, id, v).map(|_| Value::Null).map_err(|(_, e)| No::new("limit", e)),
        };
    }
    let path = format!("/root/mods-data/{id}");
    let (method, body) = match put {
        None => ("GET", None),
        Some(v) => ("PUT", Some(json!({ "value": v }))),
    };
    let r = peers::call_ms(st, root, method, &path, body, 5000).await.map_err(|_| No::new("offline", format!("{root} is not answering")))?;
    Ok(if put.is_some() { Value::Null } else { r["value"].clone() })
}

/// `GET /root/mods-data/{id}` — home reads an app's notes on this root.
pub async fn get_self_data(State(st): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Response {
    if let Err(r) = may_change(&st, &headers) {
        return r;
    }
    if !valid_app_id(&id) {
        return err(StatusCode::NOT_FOUND, "no such app");
    }
    Json(json!({ "value": read_notes(&st, &id) })).into_response()
}

/// `PUT /root/mods-data/{id} {value}`
pub async fn put_self_data(State(st): State<AppState>, headers: HeaderMap, Path(id): Path<String>, Json(body): Json<Value>) -> Response {
    if let Err(r) = may_change(&st, &headers) {
        return r;
    }
    if !valid_app_id(&id) {
        return err(StatusCode::NOT_FOUND, "no such app");
    }
    match write_notes(&st, &id, &body["value"]) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err((code, e)) => err(code, &e),
    }
}
