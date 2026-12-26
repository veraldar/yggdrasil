//! The voice a root speaks with (skin spec §13): one voice id per language, kept on that root in `data/voice.json`.
//!
//! Nothing is spoken here. The app picks the voice of each reply (branch/lib/voice-of-root.ts) from what `GET /root` says:
//! the speaking root's own choice, else home's, else the app's own. This file is the choice's only writer.
//!
//! A file of its own, not `root.json`: a brain from before this rewrites that whole file with the fields it knows, and a
//! root rolled back to one would lose its voice at the next colour change.

use axum::{
    Json,
    extract::{ConnectInfo, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value, json};

use crate::{AppState, peers, publish, roots::update_snapshot};

/// the languages the app speaks
const LANGS: [&str; 2] = ["en", "fr"];

fn valid_voice(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn file(st: &AppState) -> std::path::PathBuf {
    st.data_dir.join("voice.json")
}

/// `{en?, fr?}` with plain ids only. Anything that is no object answers null: a brain from before voices says nothing.
pub fn clean(v: &Value) -> Value {
    let Some(o) = v.as_object() else { return Value::Null };
    let kept = LANGS.iter().filter_map(|l| o.get(*l).and_then(Value::as_str).filter(|s| valid_voice(s)).map(|s| (l.to_string(), json!(s))));
    Value::Object(kept.collect::<Map<_, _>>())
}

/// This root's own choice (`{}` = none: home's voice) and its revision.
pub fn current(st: &AppState) -> (Value, u64) {
    st.config.peers.voice.lock().unwrap().clone()
}

/// At start. A file that cannot be read counts as "none chosen"; it is left where it is.
pub fn load(st: &AppState) {
    let raw = match std::fs::read(file(st)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => return eprintln!("voice.json: could not read it ({e}) — no voice of its own"),
    };
    match serde_json::from_slice::<Value>(&raw) {
        Ok(v) if v["voice"].is_object() => *st.config.peers.voice.lock().unwrap() = (clean(&v["voice"]), v["rev"].as_u64().unwrap_or(1)),
        _ => eprintln!("voice.json: not a voice choice — no voice of its own (the file is left as it is)"),
    }
}

/// What a `PUT` asks: per language a new id, or null = none. `voice: null` clears both.
type Change = Vec<(&'static str, Option<String>)>;

fn read_change(body: &Value) -> Result<Change, String> {
    let shape = || format!("voice must be null or an object of {} (an id, or null)", LANGS.join(", "));
    match body.get("voice") {
        Some(Value::Null) => Ok(LANGS.iter().map(|l| (*l, None)).collect()),
        Some(Value::Object(o)) if !o.is_empty() => o
            .iter()
            .map(|(k, v)| {
                let lang = LANGS.iter().find(|l| *l == k).ok_or_else(shape)?;
                match v {
                    Value::Null => Ok((*lang, None)),
                    Value::String(s) if valid_voice(s) => Ok((*lang, Some(s.clone()))),
                    _ => Err(shape()),
                }
            })
            .collect(),
        _ => Err(shape()),
    }
}

/// Saves the change (file first, then memory: a choice that could not be written is not worn either).
fn set_local(st: &AppState, change: &Change) -> Result<(Value, u64), String> {
    let (voice, rev) = {
        let mut g = st.config.peers.voice.lock().unwrap();
        let mut voice = g.0.as_object().cloned().unwrap_or_default();
        for (lang, id) in change {
            match id {
                Some(id) => voice.insert(lang.to_string(), json!(id)),
                None => voice.remove(*lang),
            };
        }
        let next = (Value::Object(voice), g.1.saturating_add(1));
        let path = file(st);
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&json!({ "voice": next.0, "rev": next.1 })).unwrap_or_default())
            .and_then(|_| std::fs::rename(&tmp, &path))
            .map_err(|e| format!("could not save voice.json: {e}"))?;
        *g = next.clone();
        next
    };
    publish(st, "root.updated", json!({ "root": st.config.peers.me, "voice": voice, "voice_rev": rev }));
    Ok((voice, rev))
}

fn err(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({ "error": msg }))).into_response()
}

fn saved(root: &str, voice: &Value, rev: u64) -> Response {
    Json(json!({ "root": root, "voice": voice, "voice_rev": rev })).into_response()
}

/// `PUT /root/voice {voice: {en?, fr?} | null}` — THIS root's own voice. Over a peer link only the home root changes it, and
/// nobody changes home's. A root that joined without being told which root is home (v1: its calls come through its door as
/// `local`) takes the change, as it does for its theme and its skin.
pub async fn put_self(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Response {
    let p = &st.config.peers;
    if peers::from_peer(&headers) {
        let from = headers.get("x-ygg-from").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty());
        if p.is_home_root() || (p.home.is_some() && from.is_some_and(|f| !p.is_home(f))) {
            eprintln!("root {}: voice change from {from:?} refused — only home changes it", p.me);
            return err(StatusCode::FORBIDDEN, "only the home root may change this root's settings");
        }
    }
    match read_change(&body) {
        Err(e) => err(StatusCode::BAD_REQUEST, &e),
        Ok(change) => match set_local(&st, &change) {
            Ok((voice, rev)) => saved(&p.me, &voice, rev),
            Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e),
        },
    }
}

/// `PUT /root/{name}/voice` — from this computer only (the app): saved on `name` itself, then in home's copy of it.
/// Never queued: a root that is off answers 502 and nothing is saved.
pub async fn put_peer(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Path(name): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    if !addr.ip().is_loopback() || peers::from_peer(&headers) {
        return err(StatusCode::FORBIDDEN, "only this root changes a root's settings");
    }
    let change = match read_change(&body) {
        Ok(c) => c,
        Err(e) => return err(StatusCode::BAD_REQUEST, &e),
    };
    let name = st.config.peers.canon(&name);
    if name == st.config.peers.me {
        return match set_local(&st, &change) {
            Ok((voice, rev)) => saved(&name, &voice, rev),
            Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, &e),
        };
    }
    match peers::call(&st, &name, "PUT", "/root/voice", Some(json!({ "voice": body["voice"] })), 10).await {
        Ok(v) => {
            let (voice, rev) = (clean(&v["voice"]), v["voice_rev"].as_u64().unwrap_or(1));
            if let Some((_, seen)) = st.config.peers.seen.lock().unwrap().get_mut(&name) {
                seen["voice"] = voice.clone();
                seen["voice_rev"] = json!(rev);
            }
            update_snapshot(&st, &name, |snap| {
                snap["voice"] = voice.clone();
                snap["voice_rev"] = json!(rev);
            });
            publish(&st, "root.updated", json!({ "root": name, "voice": voice, "voice_rev": rev }));
            saved(&name, &voice, rev)
        }
        Err(e) => err(StatusCode::BAD_GATEWAY, &e),
    }
}
