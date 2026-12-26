//! 12-26 evaluation, route items R1226-9..14: the brain's own roll-ups filled the Mac's memory and cost the
//! owner a voice reply (#9112), the refusal was final, and the server's error text was stored as MAIN's words.
//! The upstream here is scripted per request and counts the roll-up calls that are open at the same time.

use std::sync::atomic::{AtomicUsize, Ordering};

use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::*;
use crate::switch::tests::brain;

/// The refusal as the Mac sent it on 12-25 at 16:45:02 (brain.log 185652).
const REFUSED: &str = r#"{"error":{"message":"oMLX prefill memory guard rejected this prompt: Prefill would require ~71.85 GB peak (current 70.99 GB + KV+SDPA 882.95 MB) but the prefill limit is 70.65 GB (dynamic ceiling 76.80 GB - safety margin 6.14 GB). Close other apps to free RAM, raise memory_guard_tier (safe → balanced → aggressive), or reduce context length.","type":"invalid_request_error","param":null,"code":"prefill_memory_exceeded","omlx_code":"prefill_memory_exceeded","estimated_bytes":77152304374,"limit_bytes":75862601453},"type":"error"}"#;
const ABORTED: &str = "Request aborted during generation: process memory limit exceeded (usage 81.2 GB, ceiling 76.8 GB). reduce context length.";

/// No roll-up request may be larger: 60k estimated tokens (bytes / 4).
const CAP_BYTES: usize = 240_000;

type Script = Arc<dyn Fn(&Value, usize) -> Response + Send + Sync>;

#[derive(Clone, Default)]
struct Rig {
    seen: Arc<Mutex<Vec<Value>>>,
    /// roll-up calls open now / the most at once
    open: Arc<AtomicUsize>,
    most: Arc<AtomicUsize>,
    /// roll-up calls open when a chat call came in
    beside_chat: Arc<Mutex<Vec<usize>>>,
    rollup_ms: Arc<AtomicUsize>,
}

struct Open(Arc<AtomicUsize>);
impl Drop for Open {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn is_rollup(b: &Value) -> bool {
    b["messages"][0]["content"].as_str().is_some_and(|c| c.starts_with("[yggdrasil roll-up]"))
}

impl Rig {
    fn rollups(&self) -> Vec<Value> {
        self.seen.lock().unwrap().iter().filter(|b| is_rollup(b)).cloned().collect()
    }
    fn chats(&self) -> Vec<Value> {
        self.seen.lock().unwrap().iter().filter(|b| b["stream"] == true).cloned().collect()
    }
}

/// `script(body, n)`: the answer to the n-th request (0-based).
async fn rig(script: impl Fn(&Value, usize) -> Response + Send + Sync + 'static) -> (String, Rig) {
    let r = Rig::default();
    let (r2, script): (Rig, Script) = (r.clone(), Arc::new(script));
    let app = axum::Router::new().route(
        "/chat/completions",
        axum::routing::post(move |axum::Json(b): axum::Json<Value>| {
            let (r, script) = (r2.clone(), script.clone());
            async move {
                let n = {
                    let mut s = r.seen.lock().unwrap();
                    s.push(b.clone());
                    s.len() - 1
                };
                if is_rollup(&b) {
                    let now = r.open.fetch_add(1, Ordering::SeqCst) + 1;
                    let _open = Open(r.open.clone()); // dropped with the call when the client hangs up
                    r.most.fetch_max(now, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(r.rollup_ms.load(Ordering::SeqCst) as u64)).await;
                    return script(&b, n);
                }
                if b["stream"] == true {
                    // a hang-up a moment earlier reaches this side first
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    r.beside_chat.lock().unwrap().push(r.open.load(Ordering::SeqCst));
                }
                script(&b, n)
            }
        }),
    ).layer(axum::extract::DefaultBodyLimit::disable());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (url, r)
}

fn say(text: &str) -> Response {
    axum::Json(json!({ "choices": [{ "message": { "role": "assistant", "content": text } }] })).into_response()
}

fn refused(status: u16, body: &str) -> Response {
    (StatusCode::from_u16(status).unwrap(), [("content-type", "application/json")], body.to_string()).into_response()
}

/// An event stream: each text a content piece, then `end` frames as they are.
fn sse(pieces: &[&str], end: &[Value]) -> Response {
    let mut s = String::new();
    for p in pieces {
        s.push_str(&format!("data: {}\n\n", json!({ "choices": [{ "delta": { "content": p } }] })));
    }
    for v in end {
        s.push_str(&format!("data: {v}\n\n"));
    }
    s.push_str("data: [DONE]\n\n");
    ([("content-type", "text/event-stream")], s).into_response()
}

fn finish(reason: &str) -> Value {
    json!({ "choices": [{ "delta": {}, "finish_reason": reason }] })
}

fn session(st: &AppState, title: &str, agent: &str) -> String {
    crate::new_session(st, title, None, Some(agent), None, None)["id"].as_str().unwrap().to_string()
}

/// `n` exchanges of ~`kb` KB each, every one with its own mark (`mark-7-`).
fn fill(st: &AppState, id: &str, n: usize, kb: usize) {
    with_session(st, id, |s| {
        for i in 0..n {
            for (role, tag) in [("user", "ask"), ("assistant", "mark")] {
                let line = format!("{tag}-{i}- the file src/{tag}_{i}.rs was read and changed again. ");
                let mut m = make_message(id, role, vec![text_part(&line.repeat(kb * 512 / line.len()))]);
                m["info"]["time"]["created"] = json!(1_798_000_000_000u64 + (i as u64) * 60_000);
                m["info"]["time"]["completed"] = json!(1_798_000_000_001u64 + (i as u64) * 60_000);
                s.messages.push(m);
            }
        }
    });
}

fn summaries(st: &AppState, id: &str) -> Vec<String> {
    st.sessions.lock().unwrap()[id].messages.iter().filter(|m| m["info"]["summary"] == true).map(message_text).collect()
}

fn owner(text: &str) -> Turn {
    Turn { parts: vec![text_part(text)], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: None, digest_hint: None }
}

async fn ask(st: &AppState, id: &str, text: &str) -> Result<Value, String> {
    let Ok((_, _, done)) = submit(st, id, owner(text)) else { panic!("submit refused") };
    tokio::time::timeout(Duration::from_secs(30), done).await.expect("the turn ends").unwrap()
}

async fn until(what: &str, f: impl Fn() -> bool) {
    for _ in 0..500 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never: {what}");
}

fn done(st: &AppState) {
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

// ── R1226-9 ─────────────────────────────────────────────────────────────────────────────────────────

/// 12-25: one prompt of 126,000 to 320,000 tokens per roll-up. Here 1.2 MB of history.
#[tokio::test]
async fn a_long_history_is_summarized_in_capped_parts() {
    let (url, rig) = rig(|_, n| say(&format!("SUM-{n}-"))).await;
    let st = brain("r1226-parts", "omarchy", &url);
    let id = session(&st, "Skins lead", "build");
    fill(&st, &id, 60, 20);
    let (tx, _rx) = mpsc::channel(64);
    rollup_after_reply(&st, &id, &tx).await;
    let calls = rig.rollups();
    for (i, b) in calls.iter().enumerate() {
        let size: usize = b["messages"].as_array().unwrap().iter().map(|m| m["content"].as_str().unwrap().len()).sum();
        assert!(size <= CAP_BYTES, "request {i} of {} carries {size} bytes", calls.len());
        assert!(b["max_tokens"].as_u64().is_some(), "a roll-up's answer has a length limit too");
    }
    assert!(calls.len() > 1 && calls.len() < 10, "{} parts", calls.len());
    // each part builds on the summary of the parts before it, and nothing is left out
    for i in 1..calls.len() {
        let text = calls[i]["messages"][1]["content"].as_str().unwrap();
        assert!(text.starts_with(&format!("EARLIER ROLL-UP: SUM-{}-", i - 1)), "part {i}: {}", &text[..60]);
        assert!(text.contains("\n\nUSER: ") || text.contains("\n\nOWNER: ") || text.contains("\n\nASSISTANT: "), "labelled lines");
    }
    let all: String = calls.iter().map(|b| b["messages"][1]["content"].as_str().unwrap()).collect();
    let covered = 60 - 5; // the kept tail (25k tokens) holds the newest exchanges
    for i in 0..covered {
        assert!(all.contains(&format!("mark-{i}- ")), "exchange {i} reached no summary");
    }
    let sums = summaries(&st, &id);
    assert_eq!(sums.len(), 1);
    assert!(sums[0].contains(&format!("SUM-{}-", calls.len() - 1)), "the last part's summary is the stored one: {}", sums[0]);
    done(&st);
}

/// One message larger than a part is cut, and each piece still says who wrote it.
#[tokio::test]
async fn one_huge_message_is_cut_and_keeps_its_sender() {
    let (url, rig) = rig(|_, n| say(&format!("SUM-{n}-"))).await;
    let st = brain("r1226-huge", "omarchy", &url);
    let id = session(&st, "Skins lead", "build");
    fill(&st, &id, 1, 1200);
    fill(&st, &id, 8, 20);
    let (tx, _rx) = mpsc::channel(64);
    rollup_after_reply(&st, &id, &tx).await;
    let calls = rig.rollups();
    assert!(calls.len() > 1, "{} parts", calls.len());
    for b in &calls {
        let text = b["messages"][1]["content"].as_str().unwrap();
        assert!(b["messages"][0]["content"].as_str().unwrap().len() + text.len() <= CAP_BYTES);
        for l in text.split("\n\n").filter(|l| !l.is_empty()) {
            assert!(["OWNER", "USER", "ASSISTANT", "EARLIER ROLL-UP"].iter().any(|w| l.starts_with(w)), "no sender: {}", &l[..l.len().min(80)]);
        }
    }
    done(&st);
}

// ── R1226-10 ────────────────────────────────────────────────────────────────────────────────────────

/// 12-25 16:44:05 and 16:44:12: the voice lead's and the layer's roll-ups (184,211 + 144,888 tokens) together.
#[tokio::test]
async fn two_sessions_never_roll_up_at_the_same_time() {
    let (url, rig) = rig(|_, n| say(&format!("SUM-{n}-"))).await;
    rig.rollup_ms.store(200, Ordering::SeqCst);
    let st = brain("r1226-single", "omarchy", &url);
    let (a, b) = (session(&st, "Voice lead", "build"), session(&st, "Layer", "build"));
    fill(&st, &a, 30, 20);
    fill(&st, &b, 30, 20);
    let (tx, _rx) = mpsc::channel(64);
    tokio::join!(rollup_after_reply(&st, &a, &tx), rollup_after_reply(&st, &b, &tx));
    assert_eq!((summaries(&st, &a).len(), summaries(&st, &b).len()), (1, 1), "both are rolled up");
    assert_eq!(rig.most.load(Ordering::SeqCst), 1, "summary calls open at the same time");
    done(&st);
}

/// 12-25 16:45: MAIN's 25k-token turn was refused while two leads' roll-ups held the Mac. The owner's turn in
/// ANY session stops the running summary call; the roll-up goes on by itself once his reply is out.
#[tokio::test]
async fn an_owner_turn_stops_the_roll_up_of_another_session() {
    let (url, rig) = rig(|b, n| if is_rollup(b) { say(&format!("SUM-{n}-")) } else { say("Here.") }).await;
    rig.rollup_ms.store(1_500, Ordering::SeqCst);
    let st = brain("r1226-owner", "omarchy", &url);
    let (main, lead) = (session(&st, "[MAIN]", "coordinator"), session(&st, "Voice lead", "build"));
    fill(&st, &lead, 30, 20);
    let (st2, lead2) = (st.clone(), lead.clone());
    let rolling = tokio::spawn(async move {
        let (tx, _rx) = mpsc::channel(64);
        rollup_after_reply(&st2, &lead2, &tx).await;
    });
    until("the roll-up's call is open", || rig.open.load(Ordering::SeqCst) == 1).await;
    ask(&st, &main, "the synthesization didn't work again").await.expect("his reply");
    assert_eq!(*rig.beside_chat.lock().unwrap(), vec![0], "a summary call was open beside the owner's turn");
    tokio::time::timeout(Duration::from_secs(20), rolling).await.expect("the roll-up ends").unwrap();
    assert_eq!(summaries(&st, &lead).len(), 1, "the lead is rolled up after his turn");
    done(&st);
}

/// The fold inside a run: the owner's own run never waits for itself, any other run's fold waits for him.
#[tokio::test]
async fn a_fold_inside_the_owner_s_own_run_does_not_wait_for_him() {
    use crate::rollup_gate::{Caller, RollGate};
    let g: Arc<RollGate> = Arc::default();
    let his = g.owner_turn("main");
    let own = Caller::InRun("main".into());
    let r = tokio::time::timeout(Duration::from_secs(2), g.run(&own, || async { 1 })).await.expect("no wait for itself");
    assert_eq!(r, Some(1));
    let other = Caller::InRun("lead".into());
    assert!(tokio::time::timeout(Duration::from_millis(200), g.run(&other, || async { 2 })).await.is_err(), "his turn goes first");
    drop(his);
    assert_eq!(tokio::time::timeout(Duration::from_secs(2), g.run(&other, || async { 2 })).await.expect("he is done"), Some(2));
}

/// A roll-up stopped halfway goes on from the parts it has: a busy session still gets its summary.
#[tokio::test]
async fn a_stopped_roll_up_goes_on_where_it_was() {
    let (url, rig) = rig(|_, n| say(&format!("SUM-{n}-"))).await;
    rig.rollup_ms.store(300, Ordering::SeqCst);
    let st = brain("r1226-resume", "omarchy", &url);
    let id = session(&st, "Voice lead", "build");
    fill(&st, &id, 60, 20);
    let (tx, _rx) = mpsc::channel(64);
    {
        let cut = rollup_after_reply(&st, &id, &tx);
        tokio::pin!(cut);
        tokio::select! {
            _ = &mut cut => panic!("it was to be stopped in its second part"),
            _ = until("the second part is open", || rig.rollups().len() == 2) => {}
        }
    }
    rollup_after_reply(&st, &id, &tx).await;
    let first = rig.rollups()[0]["messages"][1]["content"].clone();
    assert_eq!(rig.rollups().iter().filter(|b| b["messages"][1]["content"] == first).count(), 1, "the finished part is not summarized again");
    assert_eq!(summaries(&st, &id).len(), 1);
    done(&st);
}

// ── R1226-11 ────────────────────────────────────────────────────────────────────────────────────────

/// The skins lead (ses_892c…): "empty summary, keeping full history", 17 times, once after each turn.
#[tokio::test]
async fn a_failed_roll_up_waits_longer_each_time() {
    let (url, rig) = rig(|_, _| say("")).await;
    let st = brain("r1226-backoff", "omarchy", &url);
    let id = session(&st, "Skins lead", "build");
    fill(&st, &id, 30, 20);
    let (tx, _rx) = mpsc::channel(64);
    for _ in 0..5 {
        rollup_after_reply(&st, &id, &tx).await;
    }
    assert_eq!(rig.rollups().len(), 1, "five turns after a failure send it once");
    // the wait survives a restart (16 deploys on 12-25) and doubles
    let file = st.data_dir.join("rollup-backoff.json");
    let wait = || serde_json::from_slice::<Value>(&std::fs::read(&file).expect("the wait is on disk")).unwrap()[&id].clone();
    let (first, now) = (wait(), now_ms());
    let left = first["until"].as_u64().unwrap().saturating_sub(now);
    assert!(first["fails"] == 1 && left > 5 * 60_000, "{first}");
    std::fs::write(&file, json!({ &id: { "fails": 1, "until": now - 1 } }).to_string()).unwrap();
    for _ in 0..3 {
        rollup_after_reply(&st, &id, &tx).await;
    }
    assert_eq!(rig.rollups().len(), 2, "its wait is over: one more try");
    let second = wait()["until"].as_u64().unwrap().saturating_sub(now_ms());
    assert!(wait()["fails"] == 2 && second > left + 5 * 60_000, "{left} then {second}");
    done(&st);
}

// ── R1226-12 ────────────────────────────────────────────────────────────────────────────────────────

/// #9111/#9112: the exact refusal once, room again a moment later. The owner gets the reply.
#[tokio::test]
async fn a_memory_refusal_is_tried_again() {
    for (status, body) in [(400, REFUSED.to_string()), (409, json!({ "error": { "message": "Cannot start work while unload is pending for model 'qwen4'", "type": "server_error" } }).to_string())] {
        let (url, rig) = rig(move |_, n| if n == 0 { refused(status, &body) } else { sse(&["Here ", "again."], &[finish("stop")]) }).await;
        let st = brain("r1226-memory", "omarchy", &url);
        let main = session(&st, "[MAIN]", "coordinator");
        let reply = ask(&st, &main, "it didn't work again").await.expect("the turn ends with the reply");
        assert_eq!(message_text(&reply), "Here again.");
        assert_eq!(rig.chats().len(), 2);
        done(&st);
    }
}

/// Still no room after the last try: one plain sentence, no server text. Another 400 is not tried again.
#[tokio::test]
async fn a_lasting_memory_refusal_is_one_plain_sentence() {
    let (url, rig1) = rig(|_, _| refused(400, REFUSED)).await;
    let st = brain("r1226-full", "omarchy", &url);
    let main = session(&st, "[MAIN]", "coordinator");
    let e = ask(&st, &main, "hello").await.expect_err("no room");
    assert!(rig1.chats().len() > 2 && rig1.chats().len() < 8, "{} tries", rig1.chats().len());
    assert!(e.contains("memory") && !e.contains(['{', '}']) && e.len() < 160, "{e}");
    done(&st);
    let (url, rig2) = rig(|_, _| refused(400, r#"{"error":{"message":"messages: bad role","type":"invalid_request_error"}}"#)).await;
    let st = brain("r1226-400", "omarchy", &url);
    let main = session(&st, "[MAIN]", "coordinator");
    assert!(ask(&st, &main, "hello").await.is_err());
    assert_eq!(rig2.chats().len(), 1, "a bad request stays final");
    done(&st);
}

// ── R1226-13 ────────────────────────────────────────────────────────────────────────────────────────

/// 12-25 22:08 (#9196): the Mac aborted the reply, wrote "[Error: …]" as text and then sent an error frame.
#[tokio::test]
async fn server_error_text_never_becomes_main_s_words() {
    let err = json!({ "error": { "message": ABORTED, "type": "invalid_request_error", "code": "prefill_memory_aborted" }, "type": "error" });
    for end in [vec![err.clone()], vec![finish("error")], vec![]] {
        let (e2, tail) = (end.clone(), format!("\n\n[Error: {ABORTED}]"));
        let (url, _rig) = rig(move |_, _| sse(&["The layer ", "is live", &tail], &e2)).await;
        let st = brain("r1226-errtext", "omarchy", &url);
        let main = session(&st, "[MAIN]", "coordinator");
        let mut bus = st.bus.subscribe();
        let r = ask(&st, &main, "where is it at?").await;
        assert!(r.is_err(), "a cut reply is no finished reply ({end:?})");
        let msgs = st.sessions.lock().unwrap()[&main].messages.clone();
        let last = msgs.iter().rev().find(|m| m["info"]["role"] == "assistant").unwrap();
        assert_eq!(message_text(last), "The layer is live", "{end:?}");
        assert!(last["info"]["error"].is_object());
        let mut said = String::new();
        while let Ok(ev) = bus.try_recv() {
            if ev["type"] == "message.part.delta" {
                said.push_str(ev["properties"]["text"].as_str().unwrap_or_default());
            }
        }
        assert_eq!(said, "The layer is live", "what was streamed to the phone ({end:?})");
        done(&st);
    }
}

/// Aborted before a word of the reply was out: tried again, like the refusal.
#[tokio::test]
async fn a_reply_aborted_before_its_first_word_is_tried_again() {
    let (url, _rig) = rig(|_, n| if n == 0 { sse(&[&format!("\n\n[Error: {ABORTED}]")], &[]) } else { sse(&["All good."], &[finish("stop")]) }).await;
    let st = brain("r1226-abort0", "omarchy", &url);
    let main = session(&st, "[MAIN]", "coordinator");
    assert_eq!(message_text(&ask(&st, &main, "hello").await.expect("a reply")), "All good.");
    done(&st);
}

/// MAIN may quote such a line itself: its own words stay whole.
#[tokio::test]
async fn a_reply_that_quotes_an_error_line_stays_whole() {
    for (pieces, want) in [
        (vec!["The log says", "\n\n[Error: disk full]", "\n\nI freed it."], "The log says\n\n[Error: disk full]\n\nI freed it."),
        (vec!["The log says", "\n\n[Error: disk full]"], "The log says\n\n[Error: disk full]"),
    ] {
        let (url, _rig) = rig(move |_, _| sse(&pieces, &[finish("stop")])).await;
        let st = brain("r1226-quote", "omarchy", &url);
        let main = session(&st, "[MAIN]", "coordinator");
        assert_eq!(message_text(&ask(&st, &main, "what does the log say?").await.expect("a reply")), want);
        done(&st);
    }
}

/// A side call answered 200 with an error body was an empty string ("empty summary" at 22:08).
#[tokio::test]
async fn an_error_body_is_no_empty_summary() {
    let (url, _rig) = rig(|_, _| refused(200, r#"  {"error":{"message":"Engine crashed","type":"server_error"}}"#)).await;
    let st = brain("r1226-side", "omarchy", &url);
    let e = upstream_once(&st, "glm-5.3-flash", "sys", "user", 50).await.expect_err("an error, not \"\"");
    assert!(e.contains("Engine crashed"), "{e}");
    done(&st);
}

// ── R1226-14 ────────────────────────────────────────────────────────────────────────────────────────

/// #9212: one reply of 31,407 tokens, 12 minutes. MAIN's calls carry a limit; a build session's do not change.
#[tokio::test]
async fn main_s_replies_have_a_length_limit() {
    let (url, rig) = rig(|_, _| sse(&["Fine."], &[finish("stop")])).await;
    let mut st = brain("r1226-length", "omarchy", &url);
    Arc::get_mut(&mut st.config).unwrap().max_tokens = 16_384;
    let main = session(&st, "[MAIN]", "coordinator");
    ask(&st, &main, "hello").await.expect("a reply");
    assert_eq!(rig.chats()[0]["max_tokens"], 8192);
    done(&st);
}

// ── 12-26 20:24–20:38: the Mac's GPU ran out of memory in the middle of the work ─────────────────────

/// What the Mac sent every open reply at 20:24:05, 20:29:33, 20:35:30 and 20:38:57 (brain.log 197025).
const CRASHED: &str = "[METAL] Command buffer execution failed: Insufficient Memory (00000008:kIOGPUCommandBufferCallbackErrorOutOfMemory).";

fn crash() -> Response {
    sse(&[], &[json!({ "error": { "message": CRASHED, "type": "server_error" } })])
}

/// MAIN's 29k-token turn died with everyone else's when loki's 274k-token prompt filled the Mac. The memory was
/// free again 0.2 s later (76.7 -> 31.4 GB): the same call goes out again, and the owner gets the reply.
#[tokio::test]
async fn a_reply_lost_to_a_gpu_memory_crash_is_tried_again() {
    let body = json!({ "error": { "message": CRASHED, "type": "server_error" } }).to_string();
    for frame in [true, false] {
        let body = body.clone();
        let (url, rig) = rig(move |_, n| match n {
            0 if frame => crash(),
            0 => refused(500, &body),
            _ => sse(&["Here ", "again."], &[finish("stop")]),
        })
        .await;
        let st = brain("metal-again", "omarchy", &url);
        let main = session(&st, "[MAIN]", "coordinator");
        let reply = ask(&st, &main, "what's the status?").await.expect("the turn ends with the reply");
        assert_eq!(message_text(&reply), "Here again.");
        assert_eq!(rig.chats().len(), 2);
        done(&st);
    }
}

/// It never works: one plain sentence, not the driver's text.
#[tokio::test]
async fn a_lasting_gpu_memory_crash_is_one_plain_sentence() {
    let (url, rig) = rig(|_, _| crash()).await;
    let st = brain("metal-full", "omarchy", &url);
    let main = session(&st, "[MAIN]", "coordinator");
    let e = ask(&st, &main, "hello").await.expect_err("no room");
    assert_eq!(e, provider::MEMORY_FULL);
    assert!(rig.chats().len() < 8, "{} tries", rig.chats().len());
    done(&st);
}

/// A large prompt is the likely cause of the crash, and a crash ends every reply on that computer: it never goes
/// out a second time as it was. The run is folded, then tried once.
#[tokio::test]
async fn a_large_prompt_is_folded_before_it_goes_out_again() {
    let big = |b: &Value| b.to_string().len() > CAP_BYTES + 60_000;
    let (url, rig) = rig(move |b, _| if is_rollup(b) { say("SUM") } else if big(b) { crash() } else { sse(&["Done."], &[finish("stop")]) }).await;
    let mut st = brain("metal-large", "omarchy", &url);
    Arc::get_mut(&mut st.config).unwrap().rollup_tokens = 200_000;
    let id = session(&st, "[MAIN]", "coordinator");
    fill(&st, &id, 2, 300); // ~600 KB of text, under the roll-up limit of 200k estimated tokens
    let reply = ask(&st, &id, "go on").await.expect("the reply, after the fold");
    assert_eq!(message_text(&reply), "Done.");
    assert_eq!(rig.chats().iter().filter(|b| big(b)).count(), 1, "the large prompt went out again");
    done(&st);
}

/// loki's MAIN: a run of 12-17 with 1303 tool calls was one of the last two owner turns, which stay word for word.
/// ~190k estimated tokens, under the 200k limit: nothing cut it, and every wake sent it (274k tokens on the Mac).
#[tokio::test]
async fn an_old_run_of_a_main_does_not_fill_every_later_prompt() {
    let (url, rig) = rig(|_, _| sse(&["Fine."], &[finish("stop")])).await;
    let mut st = brain("metal-oldrun", "loki", &url);
    let cfg = Arc::get_mut(&mut st.config).unwrap();
    (cfg.rollup_tokens, cfg.rollup_keep_tokens) = (200_000, 50_000);
    let main = session(&st, "[MAIN]", "coordinator");
    let call = |i: usize| {
        json!({ "type": "tool", "callID": format!("call_{i}"), "tool": "librarian_search",
            "state": { "status": "completed", "input": { "query": "shared folder loki SFTP" }, "output": format!("hit-{i}- {}", "x".repeat(300)) } })
    };
    with_session(&st, &main, |s| {
        s.messages.push(make_message(&main, "user", vec![text_part("open the shared folder")]));
        s.messages.push(make_message(&main, "assistant", std::iter::once(text_part("I'll look.")).chain((0..1303).map(call)).collect()));
    });
    ask(&st, &main, "and now?").await.expect("a reply");
    let sent = &rig.chats()[0];
    let est = rollup::est_tokens(sent["messages"].as_array().unwrap());
    assert!(est < 60_000, "~{est} tokens went out");
    // the newest calls of that run are still there, each with its result
    let msgs = sent["messages"].as_array().unwrap();
    let calls: Vec<&str> = msgs.iter().flat_map(|m| m["tool_calls"].as_array().into_iter().flatten()).filter_map(|c| c["id"].as_str()).collect();
    let results: Vec<&str> = msgs.iter().filter(|m| m["role"] == "tool").filter_map(|m| m["tool_call_id"].as_str()).collect();
    assert!(calls == results && calls.last() == Some(&"call_1302"), "{calls:?} / {results:?}");
    assert!(sent.to_string().contains("hit-1302-") && sent.to_string().contains("I'll look."));
    // the stored run is whole
    assert_eq!(st.sessions.lock().unwrap()[&main].messages[1]["parts"].as_array().unwrap().len(), 1304);
    done(&st);
}
