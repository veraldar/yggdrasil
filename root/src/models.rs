//! The models a root runs on (owner 12-27: "list what model is loaded now, which models could be loaded, and perf").
//!
//! `GET /root/models` — every model server this root's providers name, asked now: which models it holds, which are in
//! memory, what it uses and how fast it is. Reading only: nothing is loaded, unloaded or changed, and no key is in the
//! answer. `thinking`: how long the coordinator's model may think (think.rs). `GET /root/{name}/models` (roots.rs) is the same of another root, asked by home.
//!
//! What a server says depends on what it is:
//! - oMLX (`GET {base}/models/status`, `GET /api/status`): everything. Both take the key the root already calls it with.
//! - Ollama (`GET /api/tags`, `GET /api/ps`): the models, their size, which are loaded.
//! - another OpenAI-wire server on this network: the list of its models.
//! - a service on the internet: nothing to load there, so only the models this root names are listed, and it is not asked.

use std::{collections::BTreeMap, time::Duration};

use axum::{Json, extract::State, http::StatusCode, response::{IntoResponse, Response}};
use serde_json::{Value, json};

use crate::{AppState, provider};

const WAIT: Duration = Duration::from_secs(4);
const GB: f64 = 1_073_741_824.0;

/// `GET /root/models`
pub async fn get_self(State(st): State<AppState>) -> Response {
    let Some(ps) = crate::providers() else {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": "no provider registry on this root" }))).into_response();
    };
    let reg = ps.current();
    let (servers, thinking) = tokio::join!(servers(&st.http, &reg), crate::coordinator_level(&st));
    Json(json!({ "root": st.config.peers.me, "model": reg.default.model, "servers": servers, "thinking": thinking })).into_response()
}

/// One row per address: a root often names the same server twice (its own upstream, and a provider).
pub(crate) async fn servers(http: &reqwest::Client, reg: &provider::Registry) -> Vec<Value> {
    let mut by_url: BTreeMap<String, Vec<&provider::Provider>> = BTreeMap::new();
    for p in &reg.providers {
        by_url.entry(p.base_url.trim_end_matches('/').to_string()).or_default().push(p);
    }
    let mut rows = futures::future::join_all(by_url.iter().map(|(base, ps)| one(http, reg, base, ps))).await;
    // the server of the root's own model first
    rows.sort_by_key(|r| r["default"] != true);
    rows
}

async fn one(http: &reqwest::Client, reg: &provider::Registry, base: &str, ps: &[&provider::Provider]) -> Value {
    let place = provider::locality(base);
    let mut named: Vec<String> = ps.iter().flat_map(|p| p.model_ids()).collect();
    named.sort();
    named.dedup();
    let key = ps.iter().find_map(|p| p.key.as_deref());
    let said = if place == "remote" { Ok(json!({ "kind": "hosted", "models": [] })) } else { ask(http, base, key).await };
    let (mut row, error) = match said {
        Ok(v) => (v, Value::Null),
        Err(e) => (json!({ "kind": null, "models": [] }), json!(e)),
    };
    // the root's own models: marked in the server's list, and added when it does not list them (hosted, or not answering)
    let mut uses = named.clone();
    for m in row["models"].as_array_mut().into_iter().flatten() {
        let is = |n: &String| m["id"] == n.as_str() || m["alias"] == n.as_str();
        let used = uses.iter().any(is);
        uses.retain(|n| !is(n));
        m["used"] = json!(used);
    }
    let missing = uses.into_iter().map(|id| json!({ "id": id, "used": true, "loaded": null, "listed": false }));
    if let Some(l) = row["models"].as_array_mut() {
        l.extend(missing);
        // what is used, then what is loaded, then by name
        l.sort_by_key(|m| (m["used"] != true, m["loaded"] != true, m["id"].as_str().unwrap_or_default().to_lowercase()));
    }
    let host = provider::host_port(base).map(|(h, p)| if p == 80 || p == 443 { h } else { format!("{h}:{p}") }).unwrap_or_default();
    row["host"] = json!(host);
    row["place"] = json!(place);
    row["names"] = json!(ps.iter().map(|p| &p.name).collect::<Vec<_>>());
    row["default"] = json!(ps.iter().any(|p| p.id == reg.default.provider));
    row["error"] = error;
    row
}

/// `Ok(None)`: the server has no such route.
async fn read(http: &reqwest::Client, url: &str, key: Option<&str>) -> Result<Option<Value>, String> {
    let mut r = http.get(url).timeout(WAIT);
    if let Some(k) = key.filter(|k| !k.is_empty()) {
        r = r.bearer_auth(k);
    }
    let resp = r.send().await.map_err(|e| if e.is_timeout() { "did not answer in time".to_string() } else { "is not answering".to_string() })?;
    match resp.status().as_u16() {
        200..=299 => Ok(resp.json().await.ok()),
        401 | 403 => Err("refused this root's key".into()),
        404 | 405 | 501 => Ok(None),
        c => Err(format!("answered {c}")),
    }
}

async fn ask(http: &reqwest::Client, base: &str, key: Option<&str>) -> Result<Value, String> {
    let top = base.trim_end_matches("/v1").to_string();
    if let Some(s) = read(http, &format!("{base}/models/status"), key).await?.filter(|v| v["models"].is_array()) {
        // its totals are a second page: without them the list still stands
        let totals = read(http, &format!("{top}/api/status"), key).await.ok().flatten().unwrap_or(Value::Null);
        return Ok(omlx(&s, &totals));
    }
    if let Some(tags) = read(http, &format!("{top}/api/tags"), key).await?.filter(|v| v["models"].is_array()) {
        let ps = read(http, &format!("{top}/api/ps"), key).await.ok().flatten().unwrap_or(Value::Null);
        return Ok(ollama(&tags, &ps));
    }
    let list = read(http, &format!("{base}/models"), key).await?.ok_or("lists no models")?;
    let models: Vec<Value> = list["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str()).map(|id| json!({ "id": id, "loaded": null })).collect();
    Ok(json!({ "kind": "list", "models": models }))
}

/// Can a model of `size` bytes be loaded? `now`: beside what is loaded. `room`: once others have left. `no`: never.
/// Null when the server names no limit or the model no size.
fn fits(size: Option<u64>, used: Option<u64>, max: Option<u64>) -> Value {
    match (size.filter(|s| *s > 0), max.filter(|m| *m > 0)) {
        (Some(s), Some(m)) if s > m => json!("no"),
        (Some(s), Some(m)) => json!(if used.unwrap_or(0).saturating_add(s) <= m { "now" } else { "room" }),
        _ => Value::Null,
    }
}

/// oMLX's answers in this file's words. It measures its loads as seconds per GB, over every model it loaded since it
/// started, so a model's load time is worked out from its size; its speed is an average over all of them too.
pub(crate) fn omlx(s: &Value, totals: &Value) -> Value {
    let (used, max) = (s["current_model_memory"].as_u64(), s["final_ceiling"].as_u64());
    let loads = s["load_time_observations"].as_u64().unwrap_or(0);
    let per_gb = s["load_seconds_per_gb_estimate"].as_f64().filter(|_| loads > 0);
    let models: Vec<Value> = s["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["is_helper"] != true)
        .map(|m| {
            let loaded = m["loaded"] == true;
            let est = m["estimated_size"].as_u64();
            let size = m["actual_size"].as_u64().filter(|n| loaded && *n > 0).or(est);
            json!({
                "id": m["id"], "alias": m["model_alias"], "loaded": loaded, "loading": m["is_loading"] == true,
                "size": size, "type": m["model_type"].as_str().or(m["engine_type"].as_str()),
                "context": m["max_context_window"].as_u64().or(m["model_context_length"].as_u64()),
                "last_used": m["last_access"].as_f64().map(|t| (t * 1000.0) as u64),
                "load_s": per_gb.zip(est).map(|(s, b)| (s * b as f64 / GB * 10.0).round() / 10.0),
                "fits": if loaded { Value::Null } else { fits(est, used, max) },
            })
        })
        .collect();
    let speed = |k: &str| totals[k].as_f64().filter(|n| *n > 0.0);
    json!({
        "kind": "omlx", "models": models,
        "memory": { "used": used, "max": max.filter(|m| *m > 0) },
        "speed": { "read_tps": speed("avg_prefill_tps"), "write_tps": speed("avg_generation_tps"),
            "requests": totals["total_requests"], "since_s": totals["uptime_seconds"], "loads": loads },
        "busy": { "active": totals["active_requests"], "waiting": totals["waiting_requests"] },
    })
}

pub(crate) fn ollama(tags: &Value, ps: &Value) -> Value {
    let name = |m: &Value| m["name"].as_str().or(m["model"].as_str()).unwrap_or_default().to_string();
    let up: BTreeMap<String, u64> = ps["models"].as_array().into_iter().flatten().map(|m| (name(m), m["size"].as_u64().unwrap_or(0))).collect();
    let models: Vec<Value> = tags["models"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| {
            let id = name(m);
            // without /api/ps nobody knows what is loaded
            let loaded = ps["models"].is_array().then(|| up.contains_key(&id));
            json!({ "size": up.get(&id).copied().filter(|n| *n > 0).or(m["size"].as_u64()), "loaded": loaded, "type": m["details"]["family"], "id": id })
        })
        .collect();
    json!({ "kind": "ollama", "models": models, "memory": { "used": up.values().sum::<u64>(), "max": null } })
}
