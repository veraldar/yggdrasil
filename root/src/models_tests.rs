//! `GET /root/models` (models.rs): what each kind of model server says, and that no key leaves.

use axum::{Json, http::HeaderMap, response::IntoResponse, routing::get};
use serde_json::{Value, json};

use crate::{models, provider};

const KEY: &str = "made-up-key-for-this-test";
const G: u64 = 1 << 30;

async fn serve(app: axum::Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    url
}

fn keyed(h: &HeaderMap, v: Value) -> axum::response::Response {
    let ok = h.get("authorization").is_some_and(|a| a == format!("Bearer {KEY}").as_str());
    if ok { Json(v).into_response() } else { axum::http::StatusCode::UNAUTHORIZED.into_response() }
}

/// The fields of oMLX 0.8.5's own answers (server.py, engine_pool.py `get_status`).
fn omlx_status() -> Value {
    let m = |id: &str, gb: u64, loaded: bool| json!({ "id": id, "loaded": loaded, "is_loading": false, "estimated_size": gb * G, "actual_size": if loaded { (gb + 1) * G } else { 0 },
        "engine_type": "batched", "model_type": "llm", "max_context_window": 262144, "last_access": if loaded { json!(1798359000.5) } else { Value::Null }, "is_helper": false, "model_path": "/Users/hub/models/x" });
    let mut q = m("qwen4-35b-4bit", 20, true);
    q["model_alias"] = json!("qwen4-35b-uncensored");
    let mut helper = m("draft", 1, false);
    helper["is_helper"] = json!(true);
    json!({ "final_ceiling": 78 * G, "current_model_memory": 34 * G, "load_seconds_per_gb_estimate": 0.5, "load_time_observations": 3,
        "models": [m("big-120b", 90, false), m("glm-air", 60, false), m("small-9b", 6, false), q, helper] })
}

async fn omlx() -> String {
    let app = axum::Router::new()
        .route("/v1/models/status", get(|h: HeaderMap| async move { keyed(&h, omlx_status()) }))
        .route("/api/status", get(|h: HeaderMap| async move { keyed(&h, json!({ "avg_prefill_tps": 912.4, "avg_generation_tps": 43.2, "total_requests": 120, "uptime_seconds": 7200.0, "active_requests": 1, "waiting_requests": 0 })) }));
    serve(app).await
}

fn registry(file: Value, tag: &str) -> provider::Registry {
    let p = std::env::temp_dir().join(format!("ygg-models-{tag}-{}.json", std::process::id()));
    std::fs::write(&p, file.to_string()).unwrap();
    let r = provider::Registry::load(&|_| None, &p).unwrap().unwrap();
    let _ = std::fs::remove_file(&p);
    r
}

async fn rows(file: Value, tag: &str) -> Vec<Value> {
    let r = models::servers(&reqwest::Client::new(), &registry(file, tag)).await;
    assert!(!json!(r).to_string().contains(KEY), "a key left: {r:?}");
    r
}

fn prov(base: &str, key: &str, models: Value) -> Value {
    json!({ "options": { "baseURL": base, "apiKey": key }, "models": models })
}

fn of<'a>(row: &'a Value, id: &str) -> &'a Value {
    row["models"].as_array().unwrap().iter().find(|m| m["id"] == id).unwrap_or_else(|| panic!("no {id} in {row}"))
}

#[tokio::test]
async fn omlx_says_what_is_loaded_what_could_be_and_how_fast() {
    let base = format!("{}/v1", omlx().await);
    // named twice, as every root does (its own upstream, and the provider): one server
    let file = json!({ "model": "omlx/qwen4-35b-uncensored", "provider": { "omlx": prov(&base, KEY, json!({ "qwen4-35b-uncensored": {} })), "again": prov(&format!("{base}/"), KEY, json!({ "small-9b": {} })) } });
    let r = rows(file, "omlx").await;
    assert_eq!(r.len(), 1, "{r:?}");
    let r = &r[0];
    assert_eq!((r["kind"].as_str(), r["place"].as_str(), r["error"].is_null(), r["default"].as_bool()), (Some("omlx"), Some("local"), true, Some(true)), "{r}");
    assert_eq!(r["memory"], json!({ "used": 34 * G, "max": 78 * G }));
    assert_eq!((r["speed"]["write_tps"].as_f64(), r["speed"]["read_tps"].as_f64(), r["busy"]["active"].as_u64()), (Some(43.2), Some(912.4), Some(1)));
    let q = of(r, "qwen4-35b-4bit");
    assert_eq!((q["loaded"].as_bool(), q["used"].as_bool(), q["size"].as_u64(), q["load_s"].as_f64(), q["last_used"].as_u64()), (Some(true), Some(true), Some(21 * G), Some(10.0), Some(1798359000500)), "{q}");
    // 44 GB are free: 6 fit beside it, 60 once it leaves, 90 never
    for (id, fits) in [("small-9b", "now"), ("glm-air", "room"), ("big-120b", "no")] {
        assert_eq!((of(r, id)["loaded"].as_bool(), of(r, id)["fits"].as_str()), (Some(false), Some(fits)), "{id}");
    }
    let ids: Vec<&str> = r["models"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["qwen4-35b-4bit", "small-9b", "big-120b", "glm-air"], "used, loaded, then by name; no helper; no second qwen4 under its alias");
}

/// A load time nobody measured is not shown as one.
#[test]
fn omlx_before_its_first_load_names_no_load_time() {
    let mut s = omlx_status();
    s["load_time_observations"] = json!(0);
    let r = models::omlx(&s, &Value::Null);
    assert!(of(&r, "small-9b")["load_s"].is_null(), "{r}");
    assert!(r["speed"]["write_tps"].is_null());
}

#[tokio::test]
async fn ollama_a_plain_list_a_service_and_a_server_that_is_off() {
    let ollama = serve(axum::Router::new()
        .route("/api/tags", get(|| async { Json(json!({ "models": [{ "name": "qwen3.8:27b", "size": 17 * G }, { "name": "tiny:1b", "size": G }] })) }))
        .route("/api/ps", get(|| async { Json(json!({ "models": [{ "name": "tiny:1b", "size": 2 * G }] })) }))).await;
    let list = serve(axum::Router::new().route("/v1/models", get(|| async { Json(json!({ "data": [{ "id": "m-b" }] })) }))).await;
    let no_key = omlx().await;
    let file = json!({ "model": "o/tiny:1b", "provider": {
        "o": prov(&format!("{ollama}/v1"), "", json!({ "tiny:1b": {} })),
        "l": prov(&format!("{list}/v1"), "", json!({ "m-b": {} })),
        "bad": prov(&format!("{no_key}/v1"), "wrong", json!({ "x": {} })),
        "off": prov("http://127.0.0.1:1/v1", KEY, json!({ "y": {} })),
        // never dialled: a name that does not exist would answer with an error
        "net": prov("https://models.invalid/v1", KEY, json!({ "z": {} })),
    } });
    let r = rows(file, "mixed").await;
    let by = |kind: &str, id: &str| r.iter().find(|s| s["models"].as_array().unwrap().iter().any(|m| m["id"] == id)).unwrap_or_else(|| panic!("{kind}: {r:?}"));
    let o = by("ollama", "tiny:1b");
    assert_eq!((o["kind"].as_str(), r[0] == *o), (Some("ollama"), true), "the root's own model's server is first");
    assert_eq!((of(o, "tiny:1b")["loaded"].as_bool(), of(o, "tiny:1b")["size"].as_u64(), of(o, "qwen3.8:27b")["loaded"].as_bool()), (Some(true), Some(2 * G), Some(false)));
    let l = by("list", "m-b");
    assert_eq!((l["kind"].as_str(), of(l, "m-b")["loaded"].is_null(), of(l, "m-b")["used"].as_bool()), (Some("list"), true, Some(true)));
    assert_eq!(by("bad key", "x")["error"], "refused this root's key");
    assert_eq!(by("off", "y")["error"], "is not answering");
    let n = by("service", "z");
    assert_eq!((n["kind"].as_str(), n["place"].as_str(), n["error"].is_null()), (Some("hosted"), Some("remote"), true), "{n}");
}
