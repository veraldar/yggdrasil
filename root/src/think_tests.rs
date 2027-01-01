//! think.rs: the level reaches the wire of a server that takes one, and nothing else changes. The arms differ by one
//! thing each (the level, or what the server says of itself), so a level that is not sent turns them red.

use std::sync::{Arc, Mutex};

use axum::{Json, extract::{Path, State}, http::StatusCode, routing::{get, post}};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use super::fallback_tests::fb_app;
use super::*;

pub(super) type Bodies = Arc<Mutex<Vec<Value>>>;

/// A model server that keeps what it is sent and says `replies` in turn (the last one again and again). `levels`: what
/// its status page says of model `m`; `None` = it has no such page.
pub(super) async fn server(levels: Option<Value>, replies: &'static [&'static str]) -> (String, Bodies) {
    let seen: Bodies = Arc::default();
    let keep = seen.clone();
    let mut app = axum::Router::new().route(
        "/v1/chat/completions",
        post(move |Json(b): Json<Value>| {
            let keep = keep.clone();
            async move {
                let mut k = keep.lock().unwrap();
                let text = replies.get(k.len()).or(replies.last()).copied().unwrap_or_default();
                k.push(b);
                Json(json!({ "choices": [{ "message": { "role": "assistant", "content": text }, "finish_reason": "stop" }] }))
            }
        }),
    );
    if let Some(l) = levels {
        let page = json!({ "models": [{ "id": "disk-name", "model_alias": "m", "reasoning_levels": l }, { "id": "voice", "reasoning_levels": [] }] });
        app = app.route("/v1/models/status", get(move || async move { Json(page) }));
    }
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", l.local_addr().unwrap());
    think::forget(&url);
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (url, seen)
}

pub(super) fn omlx_levels() -> Option<Value> {
    Some(json!(["off", "low", "high", "xhigh"]))
}

async fn ask(st: &AppState, sid: &str, text: &str) {
    let m = make_message(sid, "user", vec![text_part(text)]);
    let tid = m["info"]["id"].as_str().unwrap().to_string();
    with_session(st, sid, |s| s.messages.push(m));
    let (tx, _rx) = mpsc::channel(256);
    run_turn(st, sid, &tx, 0, false, &tid).await.expect("the turn runs");
}

pub(super) fn main_of(st: &AppState) -> String {
    new_session(st, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string()
}

pub(super) async fn set(st: &AppState, body: Value) {
    let r = put_agent(State(st.clone()), Path("coordinator".into()), Json(body)).await;
    assert_eq!(r.status(), StatusCode::OK);
}

fn sent(b: &Bodies) -> (Value, Value) {
    let b = b.lock().unwrap().last().cloned().unwrap();
    (b["thinking_budget"].clone(), b["reasoning_effort"].clone())
}

/// The defect: MAIN's level was in the settings and never on the wire.
#[tokio::test]
async fn each_level_reaches_the_wire_and_high_sends_nothing() {
    let (url, seen) = server(omlx_levels(), &["done"]).await;
    let (st, dir) = fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
    let main = main_of(&st);
    for (level, budget, effort) in [("high", Value::Null, Value::Null), ("low", json!(300), Value::Null), ("medium", json!(1024), Value::Null), ("off", Value::Null, json!("off"))] {
        set(&st, json!({ "variant": level })).await;
        ask(&st, &main, "where is it at?").await;
        assert_eq!(sent(&seen), (budget, effort), "{level}");
        assert_eq!(st.sessions.lock().unwrap()[&main].info["model"]["variant"], level, "MAIN's own page shows it");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A server that does not say it takes a level is never sent one: an unknown field is a 400 elsewhere.
#[tokio::test]
async fn a_server_that_takes_no_level_gets_none() {
    for says in [None, Some(json!([]))] {
        let (url, seen) = server(says.clone(), &["done"]).await;
        let (st, dir) = fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
        let main = main_of(&st);
        set(&st, json!({ "variant": "low" })).await;
        ask(&st, &main, "where is it at?").await;
        assert_eq!(sent(&seen), (Value::Null, Value::Null), "{says:?}");
        let t = coordinator_level(&st).await;
        assert_eq!((t["level"].as_str(), t["settable"].as_bool()), (Some("low"), Some(false)), "the page can say so: {t}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// The owner's ask: the level stands on its own. Another model keeps it, and it is set without naming a model.
#[tokio::test]
async fn the_level_and_the_model_change_one_without_the_other() {
    let (url, seen) = server(omlx_levels(), &["done"]).await;
    let (st, dir) = fb_app(url, profiles::Profiles::load(None), vec!["other".into(), "m".into()]);
    let main = main_of(&st);
    set(&st, json!({ "model": "other" })).await;
    set(&st, json!({ "variant": "low" })).await;
    set(&st, json!({ "model": "m" })).await;
    ask(&st, &main, "where is it at?").await;
    let b = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!((b["model"].as_str(), b["thinking_budget"].as_u64()), (Some("m"), Some(300)));
    let t = coordinator_level(&st).await;
    assert_eq!((t["level"].as_str(), t["settable"].as_bool(), t["levels"][2]["tokens"].as_u64()), (Some("low"), Some(true), Some(300)), "{t}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A level belongs to the coordinator; a sub-session keeps the one it was started with.
#[tokio::test]
async fn a_sub_session_keeps_its_own_level() {
    let (url, seen) = server(omlx_levels(), &["done"]).await;
    let ps = std::env::temp_dir().join(format!("ygg-think-kid-{}.json", std::process::id()));
    std::fs::write(&ps, r#"{"agent":{"junior":{"harness":"root","model":"m"}}}"#).unwrap();
    let (st, dir) = fb_app(url, profiles::Profiles::load(ps.to_str()), vec!["m".into()]);
    main_of(&st);
    let kid = new_session_on(&st, "kid", None, Some("junior"), Some("root"), None, Some("medium"))["id"].as_str().unwrap().to_string();
    set(&st, json!({ "variant": "low" })).await;
    ask(&st, &kid, "go").await;
    assert_eq!(sent(&seen), (json!(1024), Value::Null));
    let _ = std::fs::remove_file(&ps);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A step that comes back empty is asked once more with little thinking: a budget on the wire, not only a log line. (It
/// was `off` until R0101-15: the model then thought in the reply itself.)
#[tokio::test]
async fn the_retry_of_an_empty_step_thinks_little() {
    let (url, seen) = server(omlx_levels(), &["", "here it is"]).await;
    let (st, dir) = fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
    let main = main_of(&st);
    set(&st, json!({ "variant": "high" })).await;
    ask(&st, &main, "where is it at?").await;
    let levels: Vec<(Value, Value)> = seen.lock().unwrap().iter().map(|b| (b["thinking_budget"].clone(), b["reasoning_effort"].clone())).collect();
    assert_eq!(levels[..2], [(Value::Null, Value::Null), (json!(300), Value::Null)]);
    let _ = std::fs::remove_dir_all(&dir);
}

/// MAIN's own settings page sends `<model>-think-<level>`: the same setting, saved in the same place.
#[tokio::test]
async fn a_pick_on_mains_own_page_is_the_coordinators_setting() {
    let (url, seen) = server(omlx_levels(), &["done"]).await;
    let (mut st, dir) = fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
    Arc::get_mut(&mut st.config).expect("nobody shares it yet").catalog = models_catalog("m", &["m".into()], &HashMap::new());
    let main = main_of(&st);
    let r = switch_model(State(st.clone()), Path(main.clone()), Json(json!({ "model": { "id": "m-think-low", "providerID": "yggdrasil" } }))).await;
    assert_eq!(r.status(), StatusCode::NO_CONTENT);
    assert_eq!(coordinator_level(&st).await["level"], "low");
    ask(&st, &main, "where is it at?").await;
    assert_eq!(sent(&seen).0, json!(300));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A new root's coordinator thinks briefly. Built in was "off", which no OpenAI-wire root ever obeyed.
#[test]
fn a_new_roots_coordinator_thinks_briefly() {
    let c = profiles::builtins().into_iter().find(|p| p.name == "coordinator").unwrap();
    assert_eq!(c.variant.as_deref(), Some("low"));
    assert!(think::LEVELS.iter().all(|l| resolve_variant(l).is_ok()));
    assert!(resolve_variant("ultra").is_err());
}
