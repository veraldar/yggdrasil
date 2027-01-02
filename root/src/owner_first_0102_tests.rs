//! R0102-21 (01-01 16:40): an owner message waited 599 s behind a report turn that had not said a word. Such a turn gives
//! its slot to the owner's message and runs right after it: the report is told once, never lost. A turn that is
//! speaking, or has used a tool, is not cut.
//! R0102-22: a message the app held back says when it was written (`info.time.written`); the order is that of storing.

use axum::{Router, body::Body, response::IntoResponse, routing::post};
use futures::StreamExt;
use serde_json::{Value, json};
use std::time::Instant;

use super::*;

/// How long the stand-in model is silent before the first word on a report.
const SILENT_MS: u64 = 1_500;

/// A stand-in model, streamed: a report (`[inbox] …`) is answered `TOLD: <the reports it was asked about>` after
/// `silent` ms, in two pieces `between` ms apart; anything else `ANSWER: <the message>` at once. It keeps what it was sent.
#[derive(Clone, Default)]
pub(super) struct Model {
    silent: u64,
    between: u64,
    /// the first answer to a report is a tool call
    tool_first: bool,
    seen: Arc<Mutex<Vec<Vec<Value>>>>,
}

fn words(c: &Value) -> String {
    match c {
        Value::String(s) => s.clone(),
        Value::Array(ps) => ps.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// Whether the newest message of a request is a report, and the names (`R1`, `Q1` …) in the user's messages it ends with.
fn asked(messages: &[Value]) -> (bool, String) {
    let tail: Vec<String> = messages.iter().rev().skip_while(|m| m["role"] != "user").take_while(|m| m["role"] == "user").map(|m| words(&m["content"])).collect();
    let report = tail.first().is_some_and(|t| t.contains("[inbox]"));
    let names = |t: &String| t.split_whitespace().filter(|w| w.len() == 2 && (w.starts_with('R') || w.starts_with('Q'))).map(String::from).collect::<Vec<_>>();
    (report, tail.iter().rev().flat_map(names).collect::<Vec<_>>().join(" "))
}

pub(super) async fn brain(tag: &str, model: Model) -> (AppState, String, Arc<Mutex<Vec<Vec<Value>>>>) {
    let seen = model.seen.clone();
    let app = Router::new().route(
        "/chat/completions",
        post(move |Json(b): Json<Value>| {
            let m = model.clone();
            async move {
                let messages = b["messages"].as_array().cloned().unwrap_or_default();
                let (report, names) = asked(&messages);
                let nth = {
                    let mut s = m.seen.lock().unwrap();
                    s.push(messages);
                    s.len()
                };
                let sse = |delta: Value| Ok::<_, std::io::Error>(format!("data: {}\n\n", json!({ "choices": [{ "delta": delta }] })));
                if report && m.tool_first && nth == 1 {
                    let call = json!({ "tool_calls": [{ "index": 0, "id": "c1", "function": { "name": "no_such_tool", "arguments": "{}" } }] });
                    return ([(header::CONTENT_TYPE, "text/event-stream")], Body::from(sse(call).unwrap() + "data: [DONE]\n\n")).into_response();
                }
                let (word, silent, between) = if report { ("TOLD:", m.silent, m.between) } else { ("ANSWER:", 0, 0) };
                let pieces = vec![(silent, sse(json!({ "content": word }))), (between, sse(json!({ "content": format!(" {names}") }))), (0, Ok("data: [DONE]\n\n".into()))];
                let stream = futures::stream::iter(pieces).then(|(ms, p)| async move {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    p
                });
                ([(header::CONTENT_TYPE, "text/event-stream")], Body::from_stream(stream)).into_response()
            }
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let st = crate::switch::tests::brain(tag, "omarchy", &url);
    let main = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    (st, main, seen)
}

fn turn(text: &str, auto: bool) -> Turn {
    Turn { parts: vec![text_part(text)], modality: None, auto_turn: auto, internal: auto, origin: None, completes: None, from: None, digest_hint: None }
}

type Done = oneshot::Receiver<Result<Value, String>>;

fn send(st: &AppState, main: &str, t: Turn) -> (String, mpsc::Receiver<Event>, Done) {
    let Ok((m, rx, done)) = submit(st, main, t) else { panic!("submit refused") };
    (m["info"]["id"].as_str().unwrap().to_string(), rx, done)
}

async fn end(rx: Done) -> Value {
    tokio::time::timeout(Duration::from_secs(20), rx).await.expect("the turn ends").expect("a result").expect("a reply")
}

async fn calls(seen: &Arc<Mutex<Vec<Vec<Value>>>>, n: usize) {
    for _ in 0..1_000 {
        if seen.lock().unwrap().len() >= n {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("the model never got call {n}");
}

pub(super) fn record(st: &AppState, main: &str) -> Vec<Value> {
    st.sessions.lock().unwrap()[main].messages.clone()
}

/// How many replies in the record tell the report `name`.
pub(super) fn told(ms: &[Value], name: &str) -> usize {
    ms.iter().filter(|m| m["info"]["role"] == "assistant" && message_text(m).split_whitespace().any(|w| w == name)).count()
}

/// The live case, five times, with two owner messages one right behind the other and a report that comes meanwhile.
#[tokio::test]
async fn a_silent_report_turn_lets_the_owner_go_first_and_is_told_once() {
    for round in 0..5u64 {
        let (st, main, seen) = brain("r0102-first", Model { silent: SILENT_MS, ..Default::default() }).await;
        let (r1, _a, report) = send(&st, &main, turn("[inbox] R1 is done", true));
        calls(&seen, 1).await;
        let t = Instant::now();
        let (q1, mut words, first) = send(&st, &main, turn("Q1 please", false));
        let word = tokio::spawn(async move {
            let _ = words.recv().await;
            t.elapsed().as_millis() as u64
        });
        // the second one: while the first waits, while it runs, or when the report has the slot again
        tokio::time::sleep(Duration::from_millis(round * 40)).await;
        let (r2, _b, later) = send(&st, &main, turn("[inbox] R2 is done", true));
        let (q2, _c, second) = send(&st, &main, turn("Q2 as well", false));
        let (one, two) = (end(first).await, end(second).await);
        let waited = t.elapsed().as_millis() as u64;
        let (rep, rep2) = (end(report).await, end(later).await);
        let word = word.await.unwrap();
        eprintln!("round {round}: first word to the owner after {word} ms, both answered after {waited} ms, report told after {} ms", t.elapsed().as_millis());
        assert_eq!((one["info"]["parentID"].as_str(), two["info"]["parentID"].as_str()), (Some(q1.as_str()), Some(q2.as_str())));
        assert_eq!((message_text(&one).as_str(), message_text(&two).as_str()), ("ANSWER: Q1", "ANSWER: Q2"), "each his own answer, no report mixed in");
        assert!(word < SILENT_MS / 2 && waited < SILENT_MS, "his first word came after {word} ms, both answers after {waited} ms");
        // told once each, in the report's own turn, after his
        let ms = record(&st, &main);
        assert_eq!((told(&ms, "R1"), told(&ms, "R2")), (1, 1), "{ms:?}");
        assert_eq!(message_text(&rep), "TOLD: R1 R2");
        assert_eq!(rep["info"]["id"], rep2["info"]["id"], "the later report joined the one that waited");
        assert_eq!(rep["info"]["parentID"], r1.as_str());
        // nothing is left of the run that gave way
        assert_eq!(ms.iter().filter(|m| m["info"]["role"] == "assistant").count(), 3, "{ms:?}");
        assert!(ms.iter().all(|m| m["info"]["meta"]["gave_way"].is_null()));
        assert!(ms.iter().any(|m| m["info"]["id"] == r2.as_str()));
        assert!(!st.run_locks.lock().unwrap()[&main].busy());
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A session's send to MAIN is machine work too (12-24 13:19, 12-31 14:26): it runs after him, and is answered once.
#[tokio::test]
async fn a_silent_session_turn_gives_way_as_well() {
    let (st, main, seen) = brain("r0102-send", Model { silent: SILENT_MS, ..Default::default() }).await;
    let mut lead = turn("[inbox] R1 is done", false);
    lead.from = Some(json!({ "session": "ses_lead", "title": "Lead" }));
    let (_, _a, lead) = send(&st, &main, lead);
    calls(&seen, 1).await;
    let t = Instant::now();
    let (_, _b, his) = send(&st, &main, turn("Q1 please", false));
    assert_eq!(message_text(&end(his).await), "ANSWER: Q1");
    assert!((t.elapsed().as_millis() as u64) < SILENT_MS / 2, "{:?}", t.elapsed());
    assert_eq!(message_text(&end(lead).await), "TOLD: R1");
    assert_eq!(told(&record(&st, &main), "R1"), 1);
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// Once its first word is out, or a tool has run, the report turn goes on to its end.
#[tokio::test]
async fn a_report_turn_that_speaks_or_has_acted_is_not_cut() {
    let speaks = Model { silent: 0, between: 700, ..Default::default() };
    let acted = Model { silent: 700, tool_first: true, ..Default::default() };
    for (model, runs) in [(speaks, 1), (acted, 2)] {
        let (st, main, seen) = brain("r0102-speaks+tools", model).await;
        let (_, mut words, report) = send(&st, &main, turn("[inbox] R1 is done", true));
        calls(&seen, runs).await;
        if runs == 1 {
            let _ = words.recv().await.expect("the first word");
        }
        let (_, _b, his) = send(&st, &main, turn("Q1 please", false));
        let (report, his) = (end(report).await, end(his).await);
        assert!(message_text(&report).ends_with("TOLD: R1"), "{report}");
        assert!(report["info"]["error"].is_null(), "{report}");
        assert!(report["info"]["time"]["completed"].as_u64() <= his["info"]["time"]["created"].as_u64(), "his turn came after it");
        assert_eq!(seen.lock().unwrap().len(), runs + 1, "nothing ran twice");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A deploy while a report waits behind two owner messages, the second one cut. Four records:
/// - `marked`: the first ran ahead of the report and left it out. Its wake is built anew, its report goes back to the inbox.
/// - `before`: written by the version before, no mark. The first had the report in its view: its bytes stay, in the
///   next turns too, and it is not told again.
/// - `after`: no mark, and the report came after the first message: that turn (of either version) never had it.
/// - `completion`: as `marked`, but no wake: it gets no new turn, so the next turn reads it.
#[tokio::test]
async fn a_restart_goes_by_what_was_read() {
    for case in ["marked", "before", "after", "completion"] {
        let (st, main, _) = brain(&format!("r0102-restart-{case}"), Model::default()).await;
        let msg = |id: &str, role: &str, text: &str, at: u64, parent: &str, meta: Value| {
            let mut m = make_message(&main, role, vec![text_part(text)]);
            m["info"]["id"] = json!(id);
            m["info"]["time"]["created"] = json!(at);
            m["info"]["meta"] = meta;
            if role == "assistant" {
                m["info"]["time"]["completed"] = json!(at + 1);
                m["info"]["parentID"] = json!(parent);
            }
            m
        };
        let mut cut = msg("a2", "assistant", "", 5_000, "q2", json!({}));
        cut["info"]["error"] = json!({ "name": "UnknownError", "data": { "message": CUT } });
        let report_at = if case == "after" { 2_500 } else { 1_000 };
        let mut report = msg("r1", "user", "[inbox] R1 is done", report_at, "", json!({ "auto": true, "internal": true, "events": ["evt1"] }));
        if case == "completion" {
            report = msg("r1", "user", "ASYNC-DONE R1 is done", report_at, "", json!({ "auto": true, "async": { "turn_id": "t" } }));
        }
        if case == "marked" || case == "completion" {
            report["info"]["meta"]["gave_way"] = json!(true);
        }
        let mut ms = vec![report, msg("q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" })), msg("a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({})), msg("q2", "user", "Q2 as well", 4_000, "", json!({ "key": "k2" })), cut];
        if case == "after" {
            ms.swap(0, 1);
        }
        // (had it before the restart; its wake stays in the record; the next turn has it)
        let (read, stays) = (case == "before", case == "before" || case == "completion");
        let sent = |ms: &[Value], turn: &str| serde_json::to_string(&upstream_history(&turn_view(ms, turn, false))).unwrap();
        assert_eq!(sent(&ms, "q2").contains("R1 is done"), read, "{case}: the view of his next turn");
        with_session(&st, &main, |s| {
            s.inbox.push(json!({ "id": "evt1", "at": 900, "from": "external", "title": "a check", "status": "done", "headline": "R1", "relevance": "worth_knowing", "delivered": true }));
            s.messages = ms.clone();
        });
        resume_interrupted(&st, &[(main.clone(), vec!["a2".into()])]);
        let now = record(&st, &main);
        let wake = now.iter().find(|m| m["info"]["id"] == "r1").unwrap();
        let back = st.sessions.lock().unwrap()[&main].inbox.iter().any(|e| e["id"] == "evt1" && e["delivered"] == false);
        // (his message, sent again, takes what is in the inbox with it)
        let carried = now.iter().any(|m| m["info"]["meta"]["inbox_lines"].to_string().contains("R1"));
        let again = now.iter().find(|m| m["info"]["meta"]["resent_of"] == "q2").expect("his cut message goes out again")["info"]["id"].as_str().unwrap().to_string();
        assert_eq!(wake["info"]["meta"]["retired"].is_null(), stays, "{case}: {wake}");
        assert_eq!(back || carried, !stays, "{case}: lost, or told twice");
        assert_eq!(sent(&now, &again).contains("R1 is done"), stays, "{case}: the view of the message sent again");
        if read {
            assert_eq!(serde_json::to_string(wake).unwrap(), serde_json::to_string(&ms[0]).unwrap(), "{case}: its bytes stay");
            assert!(!st.wakes.lock().unwrap().contains(&main), "{case}: nothing left to tell");
        }
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// The mark is there while the report waits (what a restart in that moment finds), and gone once it is told.
#[tokio::test]
async fn an_owner_turn_marks_the_report_it_runs_ahead_of() {
    let (st, main, seen) = brain("r0102-mark", Model { silent: SILENT_MS, ..Default::default() }).await;
    let (_, _a, first) = send(&st, &main, turn("[inbox] R1 is done", true));
    calls(&seen, 1).await;
    let (_, _b, his) = send(&st, &main, turn("Q1 please", false));
    end(his).await;
    calls(&seen, 3).await; // the report runs again
    let (r2, _c, later) = send(&st, &main, turn("[inbox] R2 is done", true));
    let (_, _d, his) = send(&st, &main, turn("Q2 as well", false));
    assert_eq!(message_text(&end(his).await), "ANSWER: Q2");
    let ms = record(&st, &main);
    assert_eq!(ms.iter().find(|m| m["info"]["id"] == r2.as_str()).unwrap()["info"]["meta"]["gave_way"], true, "never started, run ahead of: {ms:?}");
    (end(first).await, end(later).await);
    let ms = record(&st, &main);
    assert!(ms.iter().all(|m| m["info"]["meta"]["gave_way"].is_null()), "{ms:?}");
    assert_eq!((told(&ms, "R1"), told(&ms, "R2")), (1, 1));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
