//! The skin library and the per-root skin choice (ygg-skin/1, spec §2, §7, §7.1; addendum 7).
//!
//! A skin repo has `pack/` (exactly what ships) and `PACK.sha256` beside it. `PACK.sha256` is
//! sha256sum-style text — `<hex>  <path relative to pack/>` per file, two spaces, sorted bytewise,
//! LF — and the **pack id is the sha256 of that text**. The host keeps the pack's files under the
//! id (`data/skins/<id>/…`, `data/skins/index.json`) and serves exactly the files the text lists.
//! Install (`POST /skins/install`, home only) fetches a pinned commit with the host's own git,
//! refuses an id mismatch or a `PACK.sha256` that is not the canonical list of the files, and runs
//! the static checks of the kit (§8.1) — there is no browser here, so these are text checks; the
//! run checks stay in the kit.
//!
//! The choice of a skin is per root, like the theme: `PUT /root/skin` (a root's own, home only over
//! a peer link), `PUT /root/{name}/skin` (the app, loopback), reported in `GET /root` and the
//! settings as `skin: {id, sha256, look, theme}` + `skin_rev`, kept in `root.json` beside the
//! world (`theme`, never cleared: it is the fallback). A joined root only stores the choice; the
//! bytes stay at home.

use std::{
    collections::BTreeMap,
    path::{Path as FsPath, PathBuf},
};

use axum::{
    Json,
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

use crate::{AppState, door, now_ms, peers, publish};

/// What this brain can do for skins and the signals a skin reads (`GET /root` → `caps`). An old
/// brain has no `caps` at all, and a skin is then told `delegating: false` etc. by the app.
pub fn caps() -> Value {
    json!({ "skins": 1, "delegating": true, "error": true, "fileIn": true, "fileOut": true, "voice": 1, "mods": 1 })
}

pub const MAX_DRAWN: usize = 300 * 1024;
pub const MAX_LIVE: usize = packs::MAX_FILE;
pub const MAX_PREVIEW: usize = 200 * 1024;
use crate::packs::MAX_SMALL_JSON;

// the half shared with apps (packs.rs): ids, sums, safe paths, the pinned fetch, the store
#[cfg_attr(not(test), allow(unused_imports))] // the tests and the kit's vectors read them here
pub use crate::packs::{check_sums, pack_id, pack_sums, safe_rel_path, sha_hex, sums_paths, valid_sha};
use crate::packs::{self, Pack, Refusal, atomic_write, err, git, git_url, semver_like, unprocessable, valid_commit, valid_repo};

const SKINS: packs::Kind = packs::Kind { dir: "skins", noun: "skin" };

/// `[a-z][a-z0-9-]{1,30}` — a skin id (§2.1).
pub fn valid_skin_id(s: &str) -> bool {
    let b = s.as_bytes();
    (2..=31).contains(&b.len()) && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// A look id: `[a-z][a-z0-9-]{0,30}`.
pub fn valid_look_id(s: &str) -> bool {
    let b = s.as_bytes();
    (1..=31).contains(&b.len()) && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

// ── the manifest ─────────────────────────────────────────────────────────────

pub struct Manifest {
    pub v: Value,
    pub id: String,
    /// `plain` (no stage), `drawn` (static markup) or `live` (one self-contained page)
    pub kind: String,
    /// `presence`, `home`, `main`: the slots the skin draws (empty for `plain`)
    pub slots: Vec<String>,
    pub looks: Vec<String>,
    /// theme ids, in the order the skin lists them; file `themes/<id>.json`
    pub themes: Vec<String>,
    pub default: String,
    /// the files the manifest names, `skin.json` included (paths relative to `pack/`), sorted
    pub files: Vec<String>,
    /// the stage file of each slot
    pub stages: Vec<String>,
    pub words: Option<String>,
    pub preview: Option<String>,
    /// `budget.bytes`: the most the stage files may weigh together (None: the kind's own cap)
    pub budget: Option<usize>,
}

pub const SLOTS: &[&str] = &["presence", "home", "main"];

/// The stage file of `slot` for a skin of `kind` (spec §2, addendum 7 ruling 3).
pub fn stage_path(kind: &str, slot: &str) -> String {
    if kind == "live" { format!("stage/{slot}.live.html") } else { format!("stage/{slot}.html") }
}

/// Reads and validates `skin.json` (§2.1): the problems it finds, or the manifest with its file list.
pub fn parse_manifest(raw: &[u8]) -> Result<Manifest, Vec<String>> {
    let mut bad: Vec<String> = Vec::new();
    if raw.len() > MAX_SMALL_JSON {
        return Err(vec!["skin.json is too big".into()]);
    }
    let v: Value = match serde_json::from_slice(raw) {
        Ok(v) => v,
        Err(e) => return Err(vec![format!("skin.json is not JSON: {e}")]),
    };
    if !v.is_object() {
        return Err(vec!["skin.json is not an object".into()]);
    }
    let id = v["id"].as_str().unwrap_or_default().to_string();
    if !valid_skin_id(&id) {
        bad.push("skin.json: id must match [a-z][a-z0-9-]{1,30}".into());
    }
    if v["name"].as_str().is_none_or(|n| n.trim().is_empty() || n.chars().count() > 40) {
        bad.push("skin.json: name required (1–40 characters)".into());
    }
    if v["version"].as_str().is_none_or(|s| !semver_like(s)) {
        bad.push("skin.json: version must be semver (1.0.0)".into());
    }
    if v["interface"].as_str().is_none_or(|s| s.trim().is_empty() || s.len() > 40) {
        bad.push("skin.json: interface required (>=1.0 <2)".into());
    }
    let kind = v["kind"].as_str().unwrap_or_default().to_string();
    if !matches!(kind.as_str(), "plain" | "drawn" | "live") {
        bad.push("skin.json: kind must be \"plain\", \"drawn\" or \"live\"".into());
    }
    let mut files: Vec<String> = vec!["skin.json".into()];
    let mut slots: Vec<String> = Vec::new();
    match v["slots"].as_array().filter(|a| a.len() <= SLOTS.len()) {
        Some(arr) => {
            for s in arr {
                match s.as_str().filter(|s| SLOTS.contains(s)) {
                    Some(s) if !slots.contains(&s.to_string()) => slots.push(s.to_string()),
                    _ => bad.push(format!("skin.json: slots are distinct names of {}", SLOTS.join(" | "))),
                }
            }
            if kind == "plain" && !slots.is_empty() {
                bad.push("skin.json: a plain skin has no slots (slots: [])".into());
            }
            if (kind == "drawn" || kind == "live") && slots.is_empty() {
                bad.push(format!("skin.json: a {kind} skin draws at least one slot"));
            }
        }
        None => bad.push("skin.json: slots must be an array (empty for a plain skin)".into()),
    }
    let stages: Vec<String> = slots.iter().map(|s| stage_path(&kind, s)).collect();
    files.extend(stages.iter().cloned());
    let mut looks = Vec::new();
    if !v["looks"].is_null() {
        match v["looks"].as_array().filter(|a| a.len() <= 24) {
            Some(arr) => {
                for l in arr {
                    // the short form is the id; an object carries `id` and a `name`
                    let id = l.as_str().or_else(|| l["id"].as_str());
                    match id.filter(|i| valid_look_id(i)) {
                        Some(i) if !looks.contains(&i.to_string()) => looks.push(i.to_string()),
                        _ => bad.push("skin.json: looks[] need distinct ids ([a-z][a-z0-9-]*)".into()),
                    }
                }
            }
            None => bad.push("skin.json: looks must be an array".into()),
        }
    }
    let mut themes = Vec::new();
    match v["themes"].as_array().filter(|a| a.len() <= 24) {
        Some(arr) => {
            for t in arr {
                match t.as_str().filter(|t| valid_look_id(t)) {
                    Some(t) if !themes.contains(&t.to_string()) => {
                        themes.push(t.to_string());
                        files.push(format!("themes/{t}.json"));
                    }
                    _ => bad.push("skin.json: themes[] are distinct theme ids ([a-z][a-z0-9-]*)".into()),
                }
            }
        }
        None => bad.push("skin.json: themes must be an array of theme ids (empty when there are none)".into()),
    }
    let default = v["default"].as_str().unwrap_or_default().to_string();
    if !themes.is_empty() && !themes.contains(&default) {
        bad.push(format!("skin.json: default {default:?} is not in themes"));
    }
    let budget = match &v["budget"] {
        Value::Null => None,
        b => match b["bytes"].as_u64().filter(|n| *n <= MAX_LIVE as u64) {
            Some(n) => Some(usize::try_from(n).unwrap_or(usize::MAX)),
            None => {
                bad.push("skin.json: budget.bytes must be a number of bytes (at most 16000000)".into());
                None
            }
        },
    };
    let mut extra = |what: &str, p: &Value, bad: &mut Vec<String>| -> Option<String> {
        if p.is_null() {
            return None;
        }
        match p.as_str() {
            Some(p) if safe_rel_path(p) && p != "skin.json" => {
                files.push(p.to_string());
                Some(p.to_string())
            }
            _ => {
                bad.push(format!("skin.json: {what} is not a safe pack path"));
                None
            }
        }
    };
    let words = extra("words", &v["words"], &mut bad);
    let preview = extra("preview", &v["preview"], &mut bad);
    if !v["voice"].is_null() && !v["voice"].is_object() {
        bad.push("skin.json: voice must be an object".into());
    }
    files.sort();
    files.dedup();
    if bad.is_empty() { Ok(Manifest { v, id, kind, slots, looks, themes, default, files, stages, words, preview, budget }) } else { Err(bad) }
}

// ── the static checks (§8.1, the text half) ──────────────────────────────────

/// One start tag found in an HTML text: lowercase name, attributes (lowercase name, value as written).
struct Tag {
    attrs: Vec<(String, String)>,
}

/// The start tags of `html`, comments and the bodies of `script`/`style`/`textarea`/`title` skipped.
fn tags(html: &[u8]) -> Vec<Tag> {
    let lc = html.to_ascii_lowercase();
    let find = |from: usize, pat: &[u8]| lc[from..].windows(pat.len()).position(|w| w == pat).map(|p| from + p);
    let mut out = Vec::new();
    let mut i = 0;
    while i < lc.len() {
        let Some(lt) = lc[i..].iter().position(|&b| b == b'<').map(|p| i + p) else { break };
        i = lt + 1;
        if lc[lt..].starts_with(b"<!--") {
            i = find(lt + 4, b"-->").map_or(lc.len(), |e| e + 3);
            continue;
        }
        if !lc.get(i).is_some_and(|b| b.is_ascii_alphabetic()) {
            i = lc[i..].iter().position(|&b| b == b'>').map_or(lc.len(), |p| i + p + 1);
            continue;
        }
        let name_end = lc[i..].iter().position(|b| b.is_ascii_whitespace() || *b == b'/' || *b == b'>').map_or(lc.len(), |p| i + p);
        let name = String::from_utf8_lossy(&lc[i..name_end]).to_string();
        i = name_end;
        let mut attrs = Vec::new();
        loop {
            while i < lc.len() && (lc[i].is_ascii_whitespace() || lc[i] == b'/') {
                i += 1;
            }
            if i >= lc.len() {
                break;
            }
            if lc[i] == b'>' {
                i += 1;
                break;
            }
            let ns = i;
            while i < lc.len() && !lc[i].is_ascii_whitespace() && !matches!(lc[i], b'=' | b'>' | b'/') {
                i += 1;
            }
            let aname = String::from_utf8_lossy(&lc[ns..i]).to_string();
            while i < lc.len() && lc[i].is_ascii_whitespace() {
                i += 1;
            }
            let mut value = String::new();
            if i < lc.len() && lc[i] == b'=' {
                i += 1;
                while i < lc.len() && lc[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < lc.len() && (lc[i] == b'"' || lc[i] == b'\'') {
                    let q = lc[i];
                    let vs = i + 1;
                    i = lc[vs..].iter().position(|&b| b == q).map_or(lc.len(), |p| vs + p);
                    value = String::from_utf8_lossy(&lc[vs..i.min(lc.len())]).to_string();
                    i = (i + 1).min(lc.len());
                } else {
                    let vs = i;
                    while i < lc.len() && !lc[i].is_ascii_whitespace() && lc[i] != b'>' {
                        i += 1;
                    }
                    value = String::from_utf8_lossy(&lc[vs..i]).to_string();
                }
            }
            if !aname.is_empty() {
                attrs.push((aname, value));
            }
        }
        if matches!(name.as_str(), "script" | "style" | "textarea" | "title") {
            let close = format!("</{name}");
            i = find(i, close.as_bytes()).unwrap_or(lc.len());
        }
        out.push(Tag { attrs });
    }
    out
}

fn contains(hay: &[u8], needle: &str) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle.as_bytes())
}

/// Every `http:`/`https:` in `lc` except an XML namespace name (`http://www.w3.org/…`, the `xmlns` of an inline svg).
fn external_urls(lc: &[u8]) -> bool {
    for pat in ["http:", "https:"] {
        let mut from = 0;
        while let Some(p) = lc[from..].windows(pat.len()).position(|w| w == pat.as_bytes()) {
            let at = from + p;
            let rest = &lc[at + pat.len()..];
            if !rest.starts_with(b"//www.w3.org/") {
                return true;
            }
            from = at + pat.len();
        }
    }
    false
}

/// `url(` that is not `data:` or `#id`.
fn bad_css_url(lc: &[u8]) -> bool {
    let mut from = 0;
    while let Some(p) = lc[from..].windows(4).position(|w| w == b"url(") {
        let at = from + p + 4;
        let rest: &[u8] = &lc[at..];
        let skip = rest.iter().take_while(|b| matches!(**b, b' ' | b'\t' | b'\n' | b'\r' | b'"' | b'\'')).count();
        let rest = &rest[skip..];
        if !(rest.starts_with(b"data:") || rest.starts_with(b"#")) {
            return true;
        }
        from = at;
    }
    false
}

/// Any `on*=` handler attribute on any tag.
pub fn has_handlers(html: &[u8]) -> bool {
    tags(html).iter().any(|t| t.attrs.iter().any(|(n, _)| n.len() > 2 && n.starts_with("on") && n[2..].bytes().all(|c| c.is_ascii_lowercase())))
}

/// A drawn stage (§1, §8.1): no script, no handlers, no external reference, ready at `load`.
pub fn check_drawn(path: &str, bytes: &[u8], limit: usize) -> Vec<String> {
    let mut bad = Vec::new();
    if bytes.len() > limit.min(MAX_DRAWN) {
        bad.push(format!("{path}: {} KB is over the {} KB budget of a drawn stage", bytes.len() / 1024, limit.min(MAX_DRAWN) / 1024));
    }
    let lc = bytes.to_ascii_lowercase();
    for (pat, what) in [("<script", "a <script>"), ("<link", "a <link>"), ("<iframe", "an <iframe>"), ("javascript:", "a javascript: URL"), ("@import", "an @import")] {
        if contains(&lc, pat) {
            bad.push(format!("{path}: drawn stages may not have {what}"));
        }
    }
    if has_handlers(bytes) {
        bad.push(format!("{path}: drawn stages may not have on*= handler attributes"));
    }
    if bad_css_url(&lc) {
        bad.push(format!("{path}: url() may only name data: or #id"));
    }
    if external_urls(&lc) {
        bad.push(format!("{path}: no http: or https: references"));
    }
    let marked = ["data-kind=\"drawn\"", "data-kind='drawn'", "data-kind=drawn"].iter().any(|m| contains(&lc, m));
    if !marked {
        bad.push(format!("{path}: a drawn stage must carry data-kind=\"drawn\""));
    }
    bad
}

/// A live stage: one file, no network, no WebRTC (§1, §8.1).
pub fn check_live(path: &str, bytes: &[u8], limit: usize) -> Vec<String> {
    let mut bad = Vec::new();
    if bytes.len() > limit.min(MAX_LIVE) {
        bad.push(format!("{path}: {} KB is over the {} KB budget of a live stage", bytes.len() / 1024, limit.min(MAX_LIVE) / 1024));
    }
    if contains(bytes, "RTCPeerConnection") {
        bad.push(format!("{path}: a live stage must not use WebRTC (RTCPeerConnection)"));
    }
    const URL_ATTRS: &[&str] = &["src", "href", "xlink:href", "poster", "data", "action", "formaction", "srcset", "background", "cite", "ping", "manifest", "codebase"];
    for t in tags(bytes) {
        for (n, v) in &t.attrs {
            let v = v.trim();
            let external = v.contains("http://") || v.contains("https://") || v.starts_with("//");
            let open = URL_ATTRS.contains(&n.as_str()) && !v.is_empty() && !(v.starts_with("data:") || v.starts_with("blob:") || v.starts_with('#'));
            if (external && !n.starts_with("xmlns")) || open {
                bad.push(format!("{path}: a live stage is one file — attribute {n}=\"{}\" points outside it", v.chars().take(60).collect::<String>()));
                return bad;
            }
        }
    }
    bad
}

/// `#rgb`…`#rrggbbaa`, or `rgb(`/`rgba(`/`hsl(`/`hsla(` of numbers (the contract's colour pattern).
fn is_color(s: &str) -> bool {
    if let Some(h) = s.strip_prefix('#') {
        return (3..=8).contains(&h.len()) && h.bytes().all(|c| c.is_ascii_hexdigit());
    }
    ["rgb(", "rgba(", "hsl(", "hsla("].iter().any(|f| s.strip_prefix(f).and_then(|r| r.strip_suffix(')')).is_some_and(|a| !a.is_empty() && a.bytes().all(|c| c.is_ascii_digit() || b"., %/-".contains(&c))))
}

pub const THEME_TOKENS: &[&str] = &["bg", "surface", "surface-hover", "border", "text", "dim", "success", "active", "danger", "info", "rule", "tick"];

/// A theme file (addendum 7 ruling 3): `{id, desc, scheme, tone, tokens}`; the app maps the tokens to
/// `--oz-*`, a pack never brings CSS. `id` is the file's name.
pub fn check_theme(path: &str, id: &str, bytes: &[u8]) -> Vec<String> {
    let mut bad = Vec::new();
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else { return vec![format!("{path}: not JSON")] };
    let Some(top) = v.as_object() else { return vec![format!("{path}: not an object")] };
    if top.keys().any(|k| !matches!(k.as_str(), "id" | "desc" | "scheme" | "tone" | "tokens")) {
        bad.push(format!("{path}: a theme file holds only id, desc, scheme, tone and tokens"));
    }
    if top.get("id").and_then(Value::as_str) != Some(id) {
        bad.push(format!("{path}: id must be {id:?}, the file's name"));
    }
    for k in ["desc", "tone"] {
        if top.get(k).and_then(Value::as_str).is_none_or(|t| t.trim().is_empty() || t.chars().count() > 80 || t.chars().any(char::is_control)) {
            bad.push(format!("{path}: {k} required (a short line)"));
        }
    }
    if !matches!(top.get("scheme").and_then(Value::as_str), Some("light" | "dark")) {
        bad.push(format!("{path}: scheme must be \"light\" or \"dark\""));
    }
    let Some(tokens) = top.get("tokens").and_then(Value::as_object) else {
        bad.push(format!("{path}: tokens is not an object"));
        return bad;
    };
    for k in THEME_TOKENS {
        if !tokens.contains_key(*k) {
            bad.push(format!("{path}: token {k} missing"));
        }
    }
    for (k, val) in tokens {
        if !THEME_TOKENS.contains(&k.as_str()) {
            bad.push(format!("{path}: unknown token {k:?}"));
            continue;
        }
        if k == "tick" {
            if !matches!(val.as_u64(), Some(0 | 1)) {
                bad.push(format!("{path}: tick is 0 or 1"));
            }
            continue;
        }
        if k == "rule" {
            if !matches!(val.as_str(), Some("solid" | "dotted" | "dashed" | "double")) {
                bad.push(format!("{path}: rule is solid, dotted, dashed or double"));
            }
            continue;
        }
        if !val.as_str().is_some_and(is_color) {
            bad.push(format!("{path}: {k} must be a colour (#hex, rgb(), rgba(), hsl(), hsla())"));
        }
    }
    bad
}

fn check_words(path: &str, bytes: &[u8]) -> Vec<String> {
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else { return vec![format!("{path}: not JSON")] };
    let Some(o) = v.as_object() else { return vec![format!("{path}: not an object")] };
    if o.len() > 600 || o.iter().any(|(k, w)| k.len() > 80 || w.as_str().is_none_or(|s| s.len() > 300 || s.chars().any(|c| c.is_control() && c != '\n'))) {
        return vec![format!("{path}: words are strings of at most 300 characters")];
    }
    Vec::new()
}

/// Extensions a pack may only carry as a stage file: markup and script run in the stage's frame,
/// anywhere else they are a way to smuggle a second page in.
const STAGE_ONLY: &[&str] = &["html", "htm", "xhtml", "svg", "js", "mjs", "cjs", "css", "wasm"];

/// All static checks of a pack: the files `skin.json` names are there, each within its budget and
/// rules, and nothing else in `pack/` could run.
pub fn check_pack(m: &Manifest, files: &BTreeMap<String, Vec<u8>>) -> Vec<String> {
    let mut bad = Vec::new();
    for f in &m.files {
        if !files.contains_key(f) {
            bad.push(format!("{f}: named by skin.json but not in pack/"));
        }
    }
    for f in files.keys() {
        if m.files.contains(f) {
            continue;
        }
        let ext = f.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        if f.starts_with("stage/") {
            bad.push(format!("{f}: a stage file no slot of skin.json names"));
        } else if STAGE_ONLY.contains(&ext.as_str()) {
            bad.push(format!("{f}: .{ext} files belong in stage/ and must be named by a slot"));
        }
    }
    if let Some(cap) = m.budget {
        let sum: usize = m.stages.iter().filter_map(|p| files.get(p)).map(Vec::len).sum();
        if sum > cap {
            bad.push(format!("stage/: {sum} bytes are over the skin's own budget of {cap}"));
        }
    }
    for p in &m.stages {
        if let Some(b) = files.get(p) {
            bad.extend(if m.kind == "live" { check_live(p, b, usize::MAX) } else { check_drawn(p, b, usize::MAX) });
        }
    }
    if files.contains_key("PACK.sha256") {
        bad.push("PACK.sha256: that name is the pack's own list, served beside its files".into());
    }
    for f in files.keys() {
        if !safe_rel_path(f) {
            bad.push(format!("{f}: a path this host keeps (letters, digits, . _ - and /)"));
        }
    }
    for t in &m.themes {
        let p = format!("themes/{t}.json");
        if let Some(b) = files.get(&p) {
            bad.extend(check_theme(&p, t, b));
        }
    }
    if let Some(b) = m.words.as_ref().and_then(|p| files.get(p).map(|b| (p, b))) {
        bad.extend(check_words(b.0, b.1));
    }
    if let Some((p, b)) = m.preview.as_ref().and_then(|p| files.get(p).map(|b| (p, b))) {
        if b.len() > MAX_PREVIEW {
            bad.push(format!("{p}: the preview is over 200 KB"));
        }
        if !p.ends_with(".webp") || b.len() < 12 || &b[..4] != b"RIFF" || &b[8..12] != b"WEBP" {
            bad.push(format!("{p}: the preview must be a webp image"));
        }
    }
    bad
}

// ── the library ──────────────────────────────────────────────────────────────

fn skins_dir(st: &AppState) -> PathBuf {
    packs::lib_dir(st, SKINS)
}

fn read_index(st: &AppState) -> serde_json::Map<String, Value> {
    packs::read_index(st, SKINS)
}

/// The stored pack `sha`'s manifest (None: not installed, or damaged).
fn stored_manifest(st: &AppState, sha: &str) -> Option<Manifest> {
    if !valid_sha(sha) {
        return None;
    }
    let raw = std::fs::read(skins_dir(st).join(sha).join("skin.json")).ok()?;
    parse_manifest(&raw).ok()
}

fn listing(m: &Manifest, sha: &str, meta: &Value) -> Value {
    // the pack's UI set, read as the app reads it (anything but the two dressed sets is plain): a card has its final shape before the
    // phone has read the manifest itself
    let ui = m.v["ui"].as_str().filter(|u| matches!(*u, "soft" | "edge")).unwrap_or("plain");
    json!({
        "id": m.id, "sha256": sha, "ui": ui, "kind": m.kind, "name": m.v["name"], "version": m.v["version"],
        "interface": m.v["interface"], "slots": m.slots, "looks": m.looks, "themes": m.themes, "default": m.default,
        "budget": m.v["budget"], "words": m.v["words"], "voice": m.v["voice"], "preview": m.v["preview"],
        "installed": meta["installed"], "source": meta["source"],
    })
}

/// `GET /skins` → the installed packs, by id then hash.
pub async fn get_skins(State(st): State<AppState>) -> Response {
    let dir = skins_dir(&st);
    let index = read_index(&st);
    let mut out: Vec<Value> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let Some(sha) = e.file_name().to_str().map(String::from).filter(|n| valid_sha(n)) else { continue };
            if let Some(m) = stored_manifest(&st, &sha) {
                out.push(listing(&m, &sha, index.get(&sha).unwrap_or(&Value::Null)));
            }
        }
    }
    out.sort_by(|a, b| (a["id"].as_str(), a["sha256"].as_str()).cmp(&(b["id"].as_str(), b["sha256"].as_str())));
    Json(Value::Array(out)).into_response()
}

/// `GET /skin/{pack id}/{path}` → one file of an installed pack (only files its `PACK.sha256` lists).
pub async fn get_skin_file(State(st): State<AppState>, Path((sha, path)): Path<(String, String)>, headers: HeaderMap) -> Response {
    packs::serve_file(&st, SKINS, &sha, &path, &headers, true).await
}

// ── install ──────────────────────────────────────────────────────────────────

/// Id, check, store. Returns the pack's listing row and whether it was already there.
fn finish_install(st: &AppState, pack: Pack, expect_sha: Option<&str>, expect_id: Option<&str>, expect_kind: Option<&str>, source: Value) -> Result<(Value, bool), Refusal> {
    let (files, sums) = (&pack.files, &pack.sums);
    let sha = pack_id(sums);
    if let Some(want) = expect_sha {
        if want != sha {
            return Err(unprocessable(format!("pack id mismatch: the registry line says {want}, PACK.sha256 of the commit hashes to {sha}"), vec![]));
        }
    }
    let problems = check_sums(files, sums);
    if !problems.is_empty() {
        return Err(unprocessable("PACK.sha256 does not describe pack/", problems));
    }
    let m = parse_manifest(files.get("skin.json").map(Vec::as_slice).unwrap_or_default()).map_err(|p| unprocessable("skin.json is not valid", p))?;
    if expect_id.is_some_and(|i| i != m.id) {
        return Err(unprocessable(format!("the pack's id is {:?}, the line says {:?}", m.id, expect_id.unwrap_or_default()), vec![]));
    }
    if expect_kind.is_some_and(|k| k != m.kind) {
        return Err(unprocessable(format!("the pack's kind is {:?}, the line says {:?}", m.kind, expect_kind.unwrap_or_default()), vec![]));
    }
    let problems = check_pack(&m, files);
    if !problems.is_empty() {
        return Err(unprocessable("the pack fails the static checks", problems));
    }
    let _g = packs::lock();
    let io = |e: std::io::Error| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, format!("could not store the pack: {e}"));
    let already = packs::store(st, SKINS, &sha, &pack).map_err(io)?;
    let mut index = read_index(st);
    let meta = index.get(&sha).cloned().filter(|_| already).unwrap_or_else(|| json!({ "installed": now_ms(), "source": source }));
    index.insert(sha.clone(), meta.clone());
    packs::write_index(st, SKINS, index).map_err(io)?;
    Ok((listing(&m, &sha, &meta), already))
}

#[cfg(test)]
pub fn read_dir_pack_for_test(dir: &FsPath) -> Result<(BTreeMap<String, Vec<u8>>, Vec<u8>), String> {
    packs::read_dir_pack(dir).map(|p| (p.files, p.sums)).map_err(|r| format!("{} {:?}", r.1, r.2))
}

/// `POST /skins/install {line: {id, repo, commit, sha256, kind?}}` (a registry line, spec §7; its
/// fields may also sit at the top) or `{dir, sha256?}` (a local pack directory, tests and rigs).
/// Home root only; the app's door only. Answers `{ok, sha256, id, kind, version, already, skin}`.
pub async fn post_install(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if peers::from_peer(&headers) {
        return err(StatusCode::FORBIDDEN, "only this root's own app installs skins");
    }
    if let Some(home) = &st.config.peers.home {
        return err(StatusCode::FORBIDDEN, &format!("only the home root ({home}) keeps the skin library"));
    }
    if !door::presented(&headers) {
        return err(StatusCode::FORBIDDEN, "installing a skin needs the door");
    }
    match install(&st, &body).await {
        Ok((row, already)) => Json(json!({ "ok": true, "sha256": row["sha256"], "id": row["id"], "kind": row["kind"], "version": row["version"], "already": already, "skin": row })).into_response(),
        Err(r) => r.into_response(),
    }
}

async fn install(st: &AppState, body: &Value) -> Result<(Value, bool), Refusal> {
    let bad = |m: &str| Refusal::new(StatusCode::BAD_REQUEST, m);
    let line = if body["line"].is_object() { &body["line"] } else { body };
    let expect_sha = match line["sha256"].as_str() {
        Some(s) if valid_sha(s) => Some(s.to_string()),
        Some(_) => return Err(bad("sha256 must be 64 lowercase hex digits")),
        None => None,
    };
    let expect_id = line["id"].as_str().map(String::from);
    if expect_id.as_deref().is_some_and(|i| !valid_skin_id(i)) {
        return Err(bad("id is not a skin id"));
    }
    let expect_kind = line["kind"].as_str().map(String::from);
    if let Some(dir) = body["dir"].as_str() {
        if !packs::dir_installs_allowed() {
            return Err(Refusal::new(StatusCode::FORBIDDEN, "installing from a directory is off on this root"));
        }
        let dir = PathBuf::from(dir);
        let pack = tokio::task::spawn_blocking({
            let dir = dir.clone();
            move || packs::read_dir_pack(&dir)
        })
        .await
        .map_err(|_| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, "reading the directory failed"))??;
        let source = json!({ "dir": dir.display().to_string() });
        return finish_blocking(st, pack, expect_sha, expect_id, expect_kind, source).await;
    }
    let repo = line["repo"].as_str().unwrap_or_default();
    let commit = line["commit"].as_str().unwrap_or_default();
    if !valid_repo(repo) {
        return Err(bad("repo must be <owner>/<name>"));
    }
    if !valid_commit(commit) {
        return Err(bad("commit must be 40 hex digits — a branch name is not installed"));
    }
    if expect_sha.is_none() {
        return Err(bad("sha256 (the pack id) is required"));
    }
    let pack = packs::fetch(st, SKINS, repo, commit).await;
    let source = json!({ "repo": repo, "commit": commit });
    finish_blocking(st, pack?, expect_sha, expect_id, expect_kind, source).await
}

async fn finish_blocking(st: &AppState, pack: Pack, sha: Option<String>, id: Option<String>, kind: Option<String>, source: Value) -> Result<(Value, bool), Refusal> {
    let st = st.clone();
    tokio::task::spawn_blocking(move || finish_install(&st, pack, sha.as_deref(), id.as_deref(), kind.as_deref(), source))
        .await
        .map_err(|_| Refusal::new(StatusCode::INTERNAL_SERVER_ERROR, "the install task died"))?
}

// ── the registry ─────────────────────────────────────────────────────────────

/// The repo whose `registry.json` (on its main branch) lists the released skins (spec §7).
const REGISTRY_REPO: &str = "dweeb-xyz/ygg-skin";
/// A good copy is served this long before the list is read again.
const REGISTRY_KEEP_MS: u64 = 10 * 60_000;
/// After a failed read, the next one waits this long (a page opened again and again does not hammer the net).
const REGISTRY_RETRY_MS: u64 = 30_000;
/// The whole read, git included: a settings page is waiting for the picks.
const REGISTRY_READ: std::time::Duration = std::time::Duration::from_secs(10);
const MAX_REGISTRY_LINES: usize = 60;
pub const REGISTRY_UNREACHED: &str = "the skin list on GitHub could not be read just now";
pub const REGISTRY_INVALID: &str = "the skin list on GitHub is not valid";

/// One reader at a time: the pages that ask meanwhile get what it brought.
static REGISTRY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// One line of the registry with only the fields that are used, or None when it could not be installed
/// anyway (a bad id, repo, commit, pack id or kind) or is the built-in skin. `name` and `version` are
/// words for the pick: one that is not usable is left out, the line stays.
fn registry_line(l: &Value) -> Option<Value> {
    let id = l["id"].as_str().filter(|i| valid_skin_id(i) && *i != BUILTIN)?;
    let repo = l["repo"].as_str().filter(|r| valid_repo(r))?;
    let commit = l["commit"].as_str().filter(|c| valid_commit(c))?;
    let sha = l["sha256"].as_str().filter(|s| valid_sha(s))?;
    let kind = l["kind"].as_str().filter(|k| matches!(*k, "plain" | "drawn" | "live"))?;
    let mut out = json!({ "id": id, "repo": repo, "commit": commit, "sha256": sha, "kind": kind });
    if let Some(n) = l["name"].as_str().map(str::trim).filter(|n| !n.is_empty() && n.chars().count() <= 40 && !n.chars().any(char::is_control)) {
        out["name"] = json!(n);
    }
    if let Some(v) = l["version"].as_str().filter(|v| !v.is_empty() && v.len() <= 40 && v.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'+'))) {
        out["version"] = json!(v);
    }
    Some(out)
}

/// The usable lines of a `registry.json`, each pack once, and how many were dropped (the built-in is
/// left out, not dropped). None: not a list at all.
pub fn registry_lines(raw: &[u8]) -> Option<(Vec<Value>, usize)> {
    let all = serde_json::from_slice::<Value>(raw).ok()?;
    let all = all.as_array()?;
    let mut out: Vec<Value> = Vec::new();
    let mut dropped = 0;
    for l in all.iter().filter(|l| l["id"] != BUILTIN) {
        match registry_line(l) {
            Some(l) if out.len() < MAX_REGISTRY_LINES && !out.iter().any(|o| o["sha256"] == l["sha256"]) => out.push(l),
            _ => dropped += 1,
        }
    }
    Some((out, dropped))
}

/// `registry.json` of `url`'s main branch, with the same git as an install (its credentials, no
/// checkout). Err: words for the page; git's own words go to the log.
async fn read_registry(tmp: &FsPath, url: &str, allow_file: bool) -> Result<Vec<u8>, &'static str> {
    let read = async {
        std::fs::create_dir_all(tmp).map_err(|e| format!("no scratch dir: {e}"))?;
        git(tmp, &["init", "-q"], allow_file).await?;
        git(tmp, &["fetch", "-q", "--depth", "1", "--no-tags", "--no-recurse-submodules", "--", url, "refs/heads/main"], allow_file).await?;
        let size = git(tmp, &["cat-file", "-s", "FETCH_HEAD:registry.json"], allow_file).await?;
        if String::from_utf8_lossy(&size).trim().parse::<usize>().unwrap_or(usize::MAX) > MAX_SMALL_JSON {
            return Err("registry.json is too big".to_string());
        }
        git(tmp, &["cat-file", "blob", "FETCH_HEAD:registry.json"], allow_file).await
    };
    let r = tokio::time::timeout(REGISTRY_READ, read).await.unwrap_or_else(|_| Err(format!("no answer in {} s", REGISTRY_READ.as_secs())));
    let _ = std::fs::remove_dir_all(tmp);
    r.map_err(|e| {
        eprintln!("skins: the registry was not read: {e}");
        REGISTRY_UNREACHED
    })
}

/// The registry as the look page gets it: `{lines, dropped, at, reason}`. A good copy is kept for ten
/// minutes in `data/skins/registry.json`; when the next read fails, the last good copy is served with
/// the reason, and with no copy yet the list is empty.
pub async fn registry(st: &AppState, url: &str, allow_file: bool, now: u64) -> Value {
    let _g = REGISTRY_LOCK.lock().await;
    let file = skins_dir(st).join("registry.json");
    let mut kept = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).filter(|v| v["lines"].is_array()).unwrap_or_else(|| json!({ "lines": [], "dropped": 0, "at": null, "reason": null }));
    let within = |t: &Value, ms: u64| t.as_u64().is_some_and(|t| now.saturating_sub(t) < ms);
    if !within(&kept["at"], REGISTRY_KEEP_MS) && !within(&kept["failed"], REGISTRY_RETRY_MS) {
        let tmp = skins_dir(st).join(format!(".registry-{}", uuid::Uuid::new_v4().simple()));
        let got = read_registry(&tmp, url, allow_file).await.and_then(|raw| registry_lines(&raw).ok_or(REGISTRY_INVALID));
        match got {
            Ok((lines, dropped)) => {
                if dropped > 0 {
                    eprintln!("skins: {dropped} line(s) of the registry are not usable and were left out");
                }
                kept = json!({ "lines": lines, "dropped": dropped, "at": now, "reason": null });
            }
            Err(reason) => {
                kept["reason"] = json!(reason);
                kept["failed"] = json!(now);
            }
        }
        let _ = std::fs::create_dir_all(skins_dir(st)).and_then(|_| atomic_write(&file, kept.to_string().as_bytes()));
    }
    json!({ "lines": kept["lines"], "dropped": kept["dropped"], "at": kept["at"], "reason": kept["reason"] })
}

/// `GET /skins/registry` → the released skins the home root can install, read by this brain from
/// GitHub (the phone never fetches them). Home root and its own app only. Always 200 with a list; a
/// read that failed is `reason`, in plain words. Installing one is `POST /skins/install {line}`.
pub async fn get_registry(State(st): State<AppState>, headers: HeaderMap) -> Response {
    if peers::from_peer(&headers) {
        return err(StatusCode::FORBIDDEN, "only this root's own app reads the skin registry");
    }
    if let Some(home) = &st.config.peers.home {
        return err(StatusCode::FORBIDDEN, &format!("only the home root ({home}) keeps the skin library"));
    }
    let (url, allow_file) = git_url(REGISTRY_REPO);
    // a task of its own: a page that goes away meanwhile does not cut the read (and leave its scratch)
    match tokio::spawn(async move { registry(&st, &url, allow_file, now_ms()).await }).await {
        Ok(v) => Json(v).into_response(),
        Err(_) => err(StatusCode::INTERNAL_SERVER_ERROR, "reading the skin registry died"),
    }
}

// ── the choice per root ──────────────────────────────────────────────────────

/// Today's look is a skin of its own, with no stage and the eight worlds as its themes. The app
/// ships its pack built in (`skins/yggdrasil/`, pinned by `scripts/skin-pin.sh`); the brain knows
/// only its pack id and its theme ids (`skin_builtin.rs`, generated from the same pack).
pub const BUILTIN: &str = "yggdrasil";

/// One skin choice: `look` is a face option of the skin (null = its first), `theme` one of its
/// `themes`. For `yggdrasil` the theme is the root's world (`roots::current_look`).
#[derive(Clone, Debug, PartialEq)]
pub struct Choice {
    pub id: String,
    pub sha256: Option<String>,
    pub look: Option<String>,
    pub theme: Option<String>,
    /// the body named `theme` (a null one is "as the phone" for a pack skin): absent = keep the one this skin already had on the root
    pub theme_given: bool,
}

impl Choice {
    fn json(&self) -> Value {
        let mut v = json!({ "id": self.id, "sha256": self.sha256, "look": self.look });
        if self.theme_given || self.theme.is_some() {
            v["theme"] = json!(self.theme);
        }
        v
    }
}

/// What a root wears when nobody picked another skin: yggdrasil, in its current world.
pub fn default_skin(theme: &str) -> Value {
    json!({ "id": BUILTIN, "sha256": crate::skin_builtin::PACK_ID, "look": null, "theme": theme })
}

/// `skin` as a peer reported it, or yggdrasil in its world when it reported none (a brain from
/// before skins, or one still on the default).
pub fn skin_or_default(skin: &Value, theme: &str) -> Value {
    if skin["id"].as_str().is_some_and(|i| i != BUILTIN) { skin.clone() } else { default_skin(theme) }
}

/// This root's skin as reported (`GET /root`): never null. The stored choice when it is another
/// skin; else yggdrasil in the root's current world. With the revision of the choice.
pub fn current_skin(st: &AppState) -> (Value, u64) {
    let (v, rev) = st.config.peers.skin.lock().unwrap().clone();
    if v["id"].as_str().is_some_and(|i| i != BUILTIN) {
        let mut v = v;
        if v.get("look").is_none() {
            v["look"] = Value::Null;
        }
        return (v, rev);
    }
    (default_skin(&crate::roots::current_look(st).0), rev)
}

/// A stored choice, checked (`{id, sha256, look?, theme}`); null for none or for yggdrasil, which
/// has no skin field.
fn parse_stored(v: &Value) -> Value {
    let id = v["id"].as_str().filter(|i| valid_skin_id(i) && *i != BUILTIN);
    let sha = v["sha256"].as_str().filter(|s| valid_sha(s));
    let look = v["look"].as_str().filter(|l| valid_look_id(l));
    let theme = v["theme"].as_str().filter(|l| valid_look_id(l));
    match (id, sha) {
        (Some(i), Some(_)) => json!({ "id": i, "sha256": sha, "look": look, "theme": theme }),
        _ => Value::Null,
    }
}

/// At start: loads the choice from `root.json` (`skin`, `skin_rev`). A root from before addendum 7
/// kept it in `data/skin.json` `{skin, rev}`: read once when `root.json` has no `skin_rev`.
pub fn load_choice(st: &AppState) {
    let from_root = std::fs::read(st.data_dir.join("root.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    let loaded = match from_root.as_ref().and_then(|v| v["skin_rev"].as_u64().map(|r| (v, r))) {
        Some((v, rev)) => (parse_stored(&v["skin"]), rev),
        None => {
            let legacy = std::fs::read(st.data_dir.join("skin.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok());
            legacy.map_or((Value::Null, 0), |v| (parse_stored(&v["skin"]), v["rev"].as_u64().unwrap_or(1)))
        }
    };
    *st.config.peers.skin.lock().unwrap() = loaded;
    *st.config.peers.skin_themes.lock().unwrap() = from_root.as_ref().map_or_else(|| json!({}), |v| clean_skin_themes(&v["skin_themes"]));
}

/// `root.json` `skin_themes`: each skin keeps its own theme on this root (`{"<skin id>": "<theme id>" | null}`; null = as the phone).
/// yggdrasil's own theme is the root's world (`theme`), never an entry here. Anything else is dropped.
pub fn clean_skin_themes(v: &Value) -> Value {
    let mut out = serde_json::Map::new();
    if let Some(o) = v.as_object() {
        for (k, t) in o.iter().filter(|(k, _)| valid_skin_id(k) && k.as_str() != BUILTIN).take(64) {
            match t {
                Value::Null => {
                    out.insert(k.clone(), Value::Null);
                }
                Value::String(s) if valid_look_id(s) => {
                    out.insert(k.clone(), t.clone());
                }
                _ => {}
            }
        }
    }
    Value::Object(out)
}

/// The themes the skins keep on this root, as reported (`GET /root`, the settings, `roots[]`): `{}` when none was ever set.
pub fn current_skin_themes(st: &AppState) -> Value {
    st.config.peers.skin_themes.lock().unwrap().clone()
}

/// Keeps `stored` (null = yggdrasil, in the stored world) as the choice, saves it in `root.json`
/// (atomic), bumps the revision and says so.
fn store(st: &AppState, stored: Value) -> Result<(Value, u64), String> {
    let rev = {
        let mut g = st.config.peers.skin.lock().unwrap();
        let rev = g.1.saturating_add(1);
        *g = (stored.clone(), rev);
        rev
    };
    crate::roots::save_root(st)?;
    let (skin, _) = current_skin(st);
    publish(st, "root.updated", json!({ "root": st.config.peers.me, "theme": crate::roots::current_look(st).0, "skin": skin, "skin_rev": rev, "skin_themes": current_skin_themes(st) }));
    Ok((skin, rev))
}

/// Saves the choice and bumps the revision. `None` clears it (the root wears yggdrasil in its
/// world again). Choosing yggdrasil with a theme sets the root's world, exactly like
/// `PUT /root/theme`; choosing another skin leaves the world stored, as the last world.
pub fn set_local_skin(st: &AppState, choice: Option<Choice>) -> Result<(Value, u64), String> {
    match choice {
        None => store(st, Value::Null),
        Some(c) if c.id == BUILTIN => {
            if let Some(t) = &c.theme {
                crate::roots::set_world(st, t)?;
            }
            store(st, Value::Null)
        }
        Some(c) => {
            // each skin keeps its own theme on this root: a body that names `theme` sets this skin's entry (null = as the phone),
            // one that does not brings back the one it had. Another skin's entry and yggdrasil's world are never touched.
            let kept = {
                let mut g = st.config.peers.skin_themes.lock().unwrap();
                if c.theme_given {
                    g[&c.id] = json!(c.theme);
                }
                g.get(&c.id).and_then(|t| t.as_str()).map(String::from)
            };
            let mut stored = c.json();
            stored["theme"] = json!(if c.theme_given { c.theme.clone() } else { kept });
            store(st, stored)
        }
    }
}

/// A world was picked (`PUT /root/theme`): the root wears yggdrasil in it.
pub fn after_theme(st: &AppState) {
    if let Err(e) = store(st, Value::Null) {
        eprintln!("root {}: {e}", st.config.peers.me);
    }
}

/// The body of a choice: `Ok(None)` = clear (`{id: null}`).
fn read_choice(body: &Value) -> Result<Option<Choice>, String> {
    match body.get("id") {
        Some(Value::Null) => return Ok(None),
        None => return Err("id required ({\"id\": null} clears the skin)".into()),
        _ => {}
    }
    let id = body["id"].as_str().filter(|i| valid_skin_id(i)).ok_or("id is not a skin id")?.to_string();
    let opt = |k: &str, ok: fn(&str) -> bool, what: &str| -> Result<Option<String>, String> {
        match &body[k] {
            Value::Null => Ok(None),
            Value::String(s) if ok(s) => Ok(Some(s.clone())),
            _ => Err(what.to_string()),
        }
    };
    let sha256 = opt("sha256", valid_sha, "sha256 must be 64 lowercase hex digits")?;
    let look = opt("look", valid_look_id, "look is not a look id")?;
    let theme = opt("theme", valid_look_id, "theme is not a theme id")?;
    if id == BUILTIN {
        if sha256.as_deref().is_some_and(|s| s != crate::skin_builtin::PACK_ID) {
            return Err("yggdrasil is built in: that is not its pack id".into());
        }
        if look.is_some() {
            return Err("yggdrasil has no looks".into());
        }
        if theme.as_deref().is_some_and(|t| !crate::roots::is_valid_theme(t)) {
            return Err(format!("unknown theme {:?} ({})", theme.unwrap_or_default(), crate::roots::THEMES.join(" | ")));
        }
    } else if sha256.is_none() {
        return Err("sha256 required (only yggdrasil is built in)".into());
    }
    let theme_given = body.get("theme").is_some();
    Ok(Some(Choice { id, sha256, look, theme, theme_given }))
}

/// How a brain refuses a pack that is not in its library (`put_peer_skin` reads it in a peer's 404).
const NOT_HELD: &str = "is not installed on the home root";

/// The home root holds the bytes: a choice of another skin must name an installed pack, one of its
/// looks (null = its first) and one of its themes (null = its default).
fn check_installed(st: &AppState, c: &Choice) -> Result<(), (StatusCode, String)> {
    let Some(sha) = c.sha256.as_deref().filter(|_| c.id != BUILTIN) else { return Ok(()) };
    let Some(m) = stored_manifest(st, sha) else {
        return Err((StatusCode::NOT_FOUND, format!("skin {} ({}) {NOT_HELD}", c.id, &sha[..12])));
    };
    if m.id != c.id {
        return Err((StatusCode::BAD_REQUEST, format!("pack {} is skin {:?}, not {:?}", &sha[..12], m.id, c.id)));
    }
    if let Some(l) = &c.look {
        if !m.looks.contains(l) {
            return Err((StatusCode::BAD_REQUEST, format!("skin {} has no look {l:?} ({})", m.id, m.looks.join(" | "))));
        }
    }
    if let Some(t) = &c.theme {
        if !m.themes.contains(t) {
            return Err((StatusCode::BAD_REQUEST, format!("skin {} has no theme {t:?}", m.id)));
        }
    }
    Ok(())
}

fn answer(root: &str, skin: &Value, rev: u64, themes: Value) -> Response {
    Json(json!({ "root": root, "skin": skin, "skin_rev": rev, "rev": rev, "skin_themes": themes })).into_response()
}

/// `PUT /root/skin {id, sha256?, look?, theme?}` — this root's own skin (`root.json`);
/// `{id: null}` clears it. `{id: "yggdrasil", theme: "<world>"}` is `PUT /root/theme`. Over a peer
/// link only the home root may change it. A joined root only stores the choice (its bytes are at
/// home); the home root refuses a pack it does not hold.
pub async fn put_self_skin(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    if peers::from_peer(&headers) {
        if let Some(home) = &st.config.peers.home {
            if let Some(from) = headers.get("x-ygg-from").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty()) {
                if !st.config.peers.is_home(from) {
                    eprintln!("root {}: skin change from {from:?} refused — only home ({home}) changes it", st.config.peers.me);
                    return err(StatusCode::FORBIDDEN, "only the home root may change this root's settings");
                }
            }
        }
    }
    let choice = match read_choice(&body) {
        Ok(c) => c,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    // a joined root is told by YGG_ROOT_MAIN, not by a home it can name: a v1 join writes no YGG_HOME_ROOT
    // (owner 12-26, sigyn: Mochi was refused there because the pack is not in sigyn's own, empty library)
    if let (Some(c), true) = (&choice, st.config.peers.is_home_root()) {
        if let Err((code, e)) = check_installed(&st, c) {
            return err(code, &e);
        }
    }
    match set_local_skin(&st, choice) {
        Ok((skin, rev)) => answer(&st.config.peers.me, &skin, rev, current_skin_themes(&st)),
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
    }
}

/// `PUT /root/{name}/skin` (also `/roots/{name}/skin`) — from this computer only (the app): sets
/// `name`'s skin on `name` itself and updates home's cached copy. A peer that answers 404 has a
/// brain older than skins: it can only wear yggdrasil, so a world is sent as `PUT /root/theme`
/// (and clearing is a no-op); any other skin answers 404 `{error, too_old: true}`. A joined root that
/// refuses a pack for not holding it answers 409 `{error, needs_update: true}`.
pub async fn put_peer_skin(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Path(name): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let name = st.config.peers.canon(&name);
    if !addr.ip().is_loopback() || peers::from_peer(&headers) {
        return err(StatusCode::FORBIDDEN, "only this root changes a root's settings");
    }
    let choice = match read_choice(&body) {
        Ok(c) => c,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    if let (Some(c), true) = (&choice, st.config.peers.is_home_root()) {
        if let Err((code, e)) = check_installed(&st, c) {
            return err(code, &e);
        }
    }
    if name == st.config.peers.me {
        return match set_local_skin(&st, choice) {
            Ok((skin, rev)) => answer(&name, &skin, rev, current_skin_themes(&st)),
            Err(e) => err(StatusCode::BAD_REQUEST, &e),
        };
    }
    let forward = choice.as_ref().map_or(json!({ "id": null }), Choice::json);
    let cached_theme = || {
        let snaps = st.config.peers.snapshots.lock().unwrap();
        snaps.get(&name).and_then(|s| s["theme"].as_str()).filter(|t| crate::roots::is_valid_theme(t)).unwrap_or(crate::roots::default_theme_for(&name, false)).to_string()
    };
    let remember = |skin: &Value, rev: u64, themes: &Value, theme: Option<(&str, Option<u64>)>| {
        if let Some((_, seen_val)) = st.config.peers.seen.lock().unwrap().get_mut(&name) {
            seen_val["skin"] = skin.clone();
            seen_val["skin_rev"] = json!(rev);
            seen_val["skin_themes"] = themes.clone();
            if let Some((t, tr)) = theme {
                seen_val["theme"] = json!(t);
                if let Some(tr) = tr {
                    seen_val["theme_rev"] = json!(tr);
                }
            }
        }
        crate::roots::update_snapshot(&st, &name, |snap| {
            snap["skin"] = skin.clone();
            snap["skin_rev"] = json!(rev);
            snap["skin_themes"] = themes.clone();
            if let Some((t, tr)) = theme {
                snap["theme"] = json!(t);
                if let Some(tr) = tr {
                    snap["theme_rev"] = json!(tr);
                }
            }
        });
        publish(&st, "root.updated", json!({ "root": name, "skin": skin, "skin_rev": rev, "skin_themes": themes }));
    };
    // what home last knew of the themes this root's skins keep (an old brain keeps none)
    let cached_themes = || clean_skin_themes(&st.config.peers.snapshots.lock().unwrap().get(&name).map_or(Value::Null, |s| s["skin_themes"].clone()));
    match peers::call_ms(&st, &name, "PUT", "/root/skin", Some(forward), 10_000).await {
        Ok(v) => {
            let rev = v["skin_rev"].as_u64().or_else(|| v["rev"].as_u64()).unwrap_or(1);
            let skin = if v["skin"].is_object() { v["skin"].clone() } else { choice.as_ref().map_or(Value::Null, Choice::json) };
            let themes = clean_skin_themes(&v["skin_themes"]);
            remember(&skin, rev, &themes, skin["theme"].as_str().filter(|t| skin["id"] == BUILTIN && crate::roots::is_valid_theme(t)).map(|t| (t, None)));
            answer(&name, &skin, rev, themes)
        }
        // a brain from before skins: no such route (404), or a door that does not pass it (405)
        Err(e) if matches!(e.status, Some(404 | 405)) && choice.as_ref().is_none_or(|c| c.id == BUILTIN) => {
            match choice.and_then(|c| c.theme) {
                Some(t) => match peers::call(&st, &name, "PUT", "/root/theme", Some(json!({ "theme": t })), 10).await {
                    Ok(v) => {
                        let tr = v["rev"].as_u64().unwrap_or(1);
                        let skin = default_skin(&t);
                        remember(&skin, 0, &json!({}), Some((&t, Some(tr))));
                        answer(&name, &skin, 0, json!({}))
                    }
                    Err(e) => err(StatusCode::BAD_GATEWAY, &e),
                },
                None => answer(&name, &default_skin(&cached_theme()), 0, cached_themes()),
            }
        }
        // the route is there, and the brain asks for the bytes: 033a3ee4 and before on a v1 joined root (no YGG_HOME_ROOT).
        // Not "too old for skins" (it wears yggdrasil's worlds); it takes a pack once it is updated
        Err(e) if e.status == Some(404) && e.msg.contains(NOT_HELD) => (
            StatusCode::CONFLICT,
            Json(json!({ "error": format!("root {name} needs an update before it can wear this skin"), "needs_update": true })),
        )
            .into_response(),
        Err(e) if matches!(e.status, Some(404 | 405)) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("root {name}'s brain is too old for skins"), "too_old": true, "peer": e.msg })),
        )
            .into_response(),
        Err(e) => err(StatusCode::BAD_GATEWAY, &e.msg),
    }
}
