//! R1227-10..15 (evaluation 12-27, friction-owner-trunk-slow-unanswered). The owner's 20:49 message to MAIN:
//! its run waited 651 s in the Mac's queue, the app's watchdog cut it, and the brain filed the empty cut reply
//! as the answer: not sent again, folded to "… is very slow … => ". A build cut after 95 calls was reported as
//! "0 tools used".
use super::*;
use axum::{Router, routing::post};

/// The root's model: a request whose newest message has "WAIT" is held until `go` (the Mac's queue), one with
/// "EMPTY" and no "sent again" is answered with nothing, any other with `ANSWER <n>`.
struct Rig {
    st: AppState,
    dir: PathBuf,
    main: String,
    go: Arc<tokio::sync::Semaphore>,
    asked: Arc<Mutex<Vec<String>>>,
}

async fn rig() -> Rig {
    let (go, asked) = (Arc::new(tokio::sync::Semaphore::new(0)), Arc::new(Mutex::new(Vec::<String>::new())));
    let (g2, a2) = (go.clone(), asked.clone());
    let app = Router::new().route(
        "/chat/completions",
        post(move |Json(body): Json<Value>| {
            let (go, asked) = (g2.clone(), a2.clone());
            async move {
                let all = body["messages"].as_array().cloned().unwrap_or_default();
                let last = all.iter().rev().find(|m| m["role"] == "user").map(|m| m["content"].to_string()).unwrap_or_default();
                let n = {
                    let mut a = asked.lock().unwrap();
                    a.push(last.clone());
                    a.len()
                };
                if last.contains("WAIT") && !last.contains("sent again") {
                    go.acquire().await.unwrap().forget();
                }
                let empty = last.contains("came back empty") || (last.contains("EMPTY") && !last.contains("sent again"));
                let text = if empty { String::new() } else { format!("ANSWER {n}") };
                Json(json!({ "choices": [{ "message": { "role": "assistant", "content": text } }] }))
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let (st, dir) = super::fallback_tests::fb_app(format!("http://{addr}"), profiles::Profiles::load(None), vec!["glm-5.3-flash".into()]);
    let main = new_session_on(&st, "[MAIN]", None, Some("coordinator"), None, None, None)["id"].as_str().unwrap().to_string();
    Rig { st, dir, main, go, asked }
}

impl Rig {
    fn say(&self, text: &str, from: Option<Value>) -> (String, oneshot::Receiver<Result<Value, String>>) {
        let turn = Turn { parts: vec![text_part(text)], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from, digest_hint: None };
        let Ok((m, _, done)) = submit(&self.st, &self.main, turn) else { panic!("submit refused") };
        (m["info"]["id"].as_str().unwrap().to_string(), done)
    }
    fn msgs(&self) -> Vec<Value> {
        self.st.sessions.lock().unwrap().get(&self.main).unwrap().messages.clone()
    }
    fn copies(&self) -> Vec<Value> {
        self.msgs().into_iter().filter(|m| m["info"]["meta"]["resent_of"].is_string()).collect()
    }
    fn reply_to(&self, id: &str) -> Option<Value> {
        self.msgs().into_iter().find(|m| m["info"]["role"] == "assistant" && m["info"]["parentID"] == id && m["info"]["time"]["completed"].is_number())
    }
    async fn asked(&self, n: usize) {
        until("the model is asked", || self.asked.lock().unwrap().len() >= n).await;
    }
    async fn abort(&self, body: &str) {
        let r = abort_session(State(self.st.clone()), Path(self.main.clone()), axum::body::Bytes::from(body.to_string())).await;
        assert_eq!(r.status(), StatusCode::OK);
    }
    async fn idle(&self) {
        until("nothing runs", || self.st.running.lock().unwrap().is_empty() && !door_asks::turn_waits(&self.st, &self.main)).await;
    }
}

async fn until(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..1000 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out: {what}");
}

const WATCHDOG: &str = r#"{"by":"watchdog","reason":"no events for 606s"}"#;

/// THE LIVE CASE, live half (R1227-12, -14).
#[tokio::test]
async fn the_owner_s_message_cut_by_the_watchdog_goes_out_again_once() {
    let r = rig().await;
    let (id, done) = r.say("WAIT the trunk is very slow", None);
    r.asked(1).await;
    r.abort(WATCHDOG).await;
    let cut = done.await.unwrap().unwrap();
    let e = &cut["info"]["error"];
    assert_eq!((e["name"].as_str(), e["data"]["by"].as_str(), e["data"]["reason"].as_str()), (Some("MessageAbortedError"), Some("watchdog"), Some("no events for 606s")), "{e}");
    assert!(e["data"]["at"].is_number(), "{e}");
    until("the copy is answered", || r.copies().first().and_then(|c| r.reply_to(c["info"]["id"].as_str().unwrap())).is_some()).await;
    let copies = r.copies();
    assert_eq!(copies.len(), 1);
    assert_eq!(copies[0]["info"]["meta"]["resent_of"], id.as_str());
    assert!(copies[0]["info"]["meta"]["from"].is_null() && speaker_of(&copies[0]) == "OWNER");
    assert!(message_text(&copies[0]).starts_with(CUT_MARKER) && message_text(&copies[0]).ends_with("the trunk is very slow"));
    assert!(cuts::answers(&r.reply_to(copies[0]["info"]["id"].as_str().unwrap()).unwrap()));
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// Once: a copy that is cut as well stays cut, and says why in session_read.
#[tokio::test]
async fn a_copy_cut_again_is_not_sent_a_third_time() {
    let r = rig().await;
    let (id, _done) = r.say("hello", None);
    r.idle().await;
    with_session(&r.st, &r.main, |s| s.messages.iter_mut().find(|m| m["info"]["id"] == id.as_str()).unwrap()["info"]["meta"]["resent_of"] = json!("msg_first"));
    let mut cut = r.reply_to(&id).unwrap();
    cut["info"]["error"] = cuts::error_of(Some(json!({ "by": "watchdog", "reason": "no events for 606s", "at": now_ms() })));
    assert!(!resend_unanswered(&r.st, &r.main, &id, &Ok(cut)));
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// A Stop is final, whatever the watchdog says in the same moment; so is a cut of another session's message
/// (its sender hears of it).
#[tokio::test]
async fn a_stop_and_a_session_s_message_are_not_sent_again() {
    let r = rig().await;
    for bodies in [vec![""], vec![WATCHDOG, ""], vec![r#"{"by":"page","reason":"no events for 600s"}"#]] {
        let n = r.asked.lock().unwrap().len();
        let (_, done) = r.say("WAIT stop this", None);
        r.asked(n + 1).await;
        // (one lock of the record: both land on the run before its cancel point is polled)
        for b in &bodies {
            let (by, why) = cuts::of_body(b.as_bytes());
            assert!(abort_running(&r.st, &r.main, by, &why));
        }
        let cut = done.await.unwrap().unwrap();
        assert!(cuts::is_final(&cut), "{bodies:?}: {}", cut["info"]["error"]);
        r.idle().await;
        assert!(r.copies().is_empty(), "{bodies:?}");
    }
    let n = r.asked.lock().unwrap().len();
    let (_, done) = r.say("WAIT a brief", Some(json!({ "session": "ses_lead", "title": "Lead" })));
    r.asked(n + 1).await;
    r.abort(WATCHDOG).await;
    assert!(cuts::by_watchdog(&done.await.unwrap().unwrap()));
    r.idle().await;
    assert!(r.copies().is_empty());
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// #5790 (12-10): "I should be the judge of happy." ended in an empty reply after the empty-step retry.
#[tokio::test]
async fn an_empty_reply_is_no_answer_and_the_message_goes_out_again_once() {
    let r = rig().await;
    let (id, done) = r.say("EMPTY I should be the judge", None);
    assert_eq!(message_text(&done.await.unwrap().unwrap()), "");
    until("the copy is answered", || r.copies().first().and_then(|c| r.reply_to(c["info"]["id"].as_str().unwrap())).is_some()).await;
    assert_eq!(r.copies().len(), 1);
    assert_eq!(r.copies()[0]["info"]["meta"]["resent_of"], id.as_str());
    assert!(message_text(&r.copies()[0]).starts_with(EMPTY_MARKER));
    let _ = std::fs::remove_dir_all(&r.dir);
}

fn at(id: &str, role: &str, text: &str, t: u64, parent: Option<&str>) -> Value {
    let mut m = make_message("s", role, vec![text_part(text)]);
    m["info"]["id"] = json!(id);
    m["info"]["time"]["created"] = json!(t);
    if role == "assistant" {
        m["info"]["time"]["completed"] = json!(t + 1);
        m["info"]["parentID"] = json!(parent);
    }
    m
}

fn cut_by(mut m: Value, by: &str) -> Value {
    m["info"]["error"] = cuts::error_of(Some(json!({ "by": by, "reason": "no events for 606s", "at": m["info"]["time"]["completed"] })));
    m
}

/// R1227-10, and the 21:30:17 restart: 5 s after the watchdog's cut a deploy took the brain down, with the
/// copy still waiting behind the next turn. It never ran, so it goes out; a copy that ran does not.
#[tokio::test]
async fn a_restart_sends_what_was_never_answered() {
    let r = rig().await;
    let restart = |id: &str, p: &str, t: u64| {
        let mut m = at(id, "assistant", "", t, Some(p));
        m["info"]["error"] = json!({ "name": "UnknownError", "data": { "message": CUT } });
        m
    };
    let base = |copy_ran: bool| {
        let mut copy = at("m46b", "user", "[sent again] the trunk is slow", 40, None);
        copy["info"]["meta"]["resent_of"] = json!("m46");
        let mut v = vec![
            at("m46", "user", "the trunk is slow", 10, None),
            at("m56", "user", "and the lab?", 11, None),
            cut_by(at("r46", "assistant", "", 12, Some("m46")), "watchdog"),
            copy,
            restart("r56", "m56", 41),
        ];
        if copy_ran {
            v.push(cut_by(at("r46b", "assistant", "", 42, Some("m46b")), "watchdog"));
        }
        v
    };
    let sent = |v: Vec<Value>| {
        with_session(&r.st, &r.main, |s| s.messages = v);
        resume_interrupted(&r.st, &[(r.main.clone(), vec!["r56".into()])]);
        let mut of: Vec<String> = r.copies().iter().filter_map(|m| m["info"]["meta"]["resent_of"].as_str().map(String::from)).filter(|o| o != "m46").collect();
        of.sort();
        of
    };
    assert_eq!(sent(base(false)), ["m46b", "m56"], "the waiting copy goes out, its original does not");
    r.idle().await;
    assert_eq!(sent(base(true)), ["m56"], "a copy that ran and was cut too: once is once");
    r.idle().await;
    // a message newer than the cut turn whose own run was cut or empty, or stopped, or answered
    let tail = |reply: Value| vec![at("m56", "user", "and the lab?", 11, None), at("m57", "user", "one more", 12, None), reply, restart("r56", "m56", 41)];
    assert_eq!(sent(tail(at("r57", "assistant", "", 13, Some("m57")))), ["m56", "m57"], "an empty reply is no answer");
    r.idle().await;
    assert_eq!(sent(tail(cut_by(at("r57", "assistant", "half a", 13, Some("m57")), "watchdog"))), ["m56", "m57"], "nor is a cut one");
    r.idle().await;
    assert_eq!(sent(tail(cut_by(at("r57", "assistant", "", 13, Some("m57")), "stop"))), ["m56"], "a Stop is final");
    r.idle().await;
    assert_eq!(sent(tail(at("r57", "assistant", "yes", 13, Some("m57")))), ["m56"], "answered");
    r.idle().await;
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// R1227-11: the fold.
#[test]
fn the_fold_never_shows_a_cut_message_as_handled() {
    let t0 = 1_798_314_569_000u64;
    let later = |v: &mut Vec<Value>, t: u64| {
        for n in 0..4u64 {
            v.push(at(&format!("n{n}"), "user", "next", t + n * 10, None));
            v.push(at(&format!("rn{n}"), "assistant", "ok", t + n * 10 + 1, Some(&format!("n{n}"))));
        }
    };
    let ask = || at("m46", "user", "The trunk is very slow", t0, None);
    let digest = |v: &mut Vec<Value>| {
        collapse_stale_owner(v);
        v[0]["info"]["meta"]["digest"].as_str().map(String::from)
    };
    // cut, nothing sent again: it stays whole for the hour an unanswered message has
    let mut v = vec![ask(), cut_by(at("r46", "assistant", "", t0 + 1, Some("m46")), "watchdog")];
    later(&mut v, t0 + 1000);
    assert_eq!(digest(&mut v), None, "still open");
    // an hour on, its line says what happened
    let mut v = vec![ask(), cut_by(at("r46", "assistant", "", t0 + 1, Some("m46")), "watchdog")];
    later(&mut v, t0 + 3_700_000);
    let d = digest(&mut v).expect("folded");
    assert!(d.contains("=> (cut at ") && d.contains("not answered: aborted: the app's watchdog stopped the run — no events for 606s)"), "{d}");
    // sent again: folds at once, and points on
    let mut copy = at("m46b", "user", "[sent again] The trunk is very slow", t0 + 2, None);
    copy["info"]["meta"]["resent_of"] = json!("m46");
    let mut v = vec![ask(), cut_by(at("r46", "assistant", "", t0 + 1, Some("m46")), "watchdog"), copy, at("r46b", "assistant", "It was the Mac.", t0 + 3, Some("m46b"))];
    later(&mut v, t0 + 1000);
    let d = digest(&mut v).expect("folded");
    assert!(d.ends_with("; sent again as a later message)"), "{d}");
    assert!(v[2]["info"]["meta"]["digest"].as_str().is_some_and(|d| d.ends_with("=> It was the Mac.")));
    // a Stop is final: folds at once, not as an answer; what was said stays
    let mut v = vec![ask(), cut_by(at("r46", "assistant", "I am looking", t0 + 1, Some("m46")), "stop")];
    later(&mut v, t0 + 1000);
    let d = digest(&mut v).expect("folded");
    assert!(d.contains("not answered: aborted: stopped by hand") && d.ends_with("It had said: I am looking"), "{d}");
    // an answer after a cut one is the answer
    let mut v = vec![ask(), cut_by(at("r46", "assistant", "", t0 + 1, Some("m46")), "watchdog"), at("r46c", "assistant", "Fixed.", t0 + 2, Some("m46"))];
    later(&mut v, t0 + 1000);
    assert!(digest(&mut v).expect("folded").ends_with("=> Fixed."));
}

/// R1227-13: a turn whose request waits at the model says so; the clock is the env's (YGG_BEAT_MS).
#[tokio::test]
async fn a_turn_waiting_at_the_model_gives_a_sign_of_life() {
    // SAFETY: only this test reads or sets it, and a shorter beat changes no other test's result
    unsafe { std::env::set_var("YGG_BEAT_MS", "50") };
    let r = rig().await;
    let mut bus = r.st.bus.subscribe();
    let (_, done) = r.say("WAIT in the queue", None);
    r.asked(1).await;
    let busy = |ev: &Value| ev["type"] == "session.status" && ev["properties"]["sessionID"] == r.main.as_str() && ev["properties"]["status"]["type"] == "busy";
    let mut n = 0;
    let _ = tokio::time::timeout(Duration::from_secs(5), async {
        while n < 5 {
            if let Ok(ev) = bus.recv().await {
                n += busy(&ev) as usize;
            }
        }
    })
    .await;
    r.go.add_permits(1);
    done.await.unwrap().unwrap();
    assert!(n >= 5, "one busy at the start, then nothing while it waited: {n}");
    let _ = std::fs::remove_dir_all(&r.dir);
}

/// R1227-14, -15: what the manager reads of a build a cut ended.
#[tokio::test]
async fn a_cut_build_says_why_when_and_how_much_it_did() {
    let r = rig().await;
    let kid = new_session(&r.st, "Second-head build", Some(&r.main), None, None, None)["id"].as_str().unwrap().to_string();
    let build = |error: Value, calls: usize| {
        let mut m = at("r1", "assistant", "", 1_798_314_569_000, Some("m1"));
        for _ in 0..calls {
            m["parts"].as_array_mut().unwrap().push(json!({ "type": "tool", "tool": "bash", "state": { "status": "completed", "input": { "command": "ls" }, "output": "" } }));
        }
        m["info"]["error"] = error;
        m
    };
    let read = |m: &Value| {
        with_session(&r.st, &kid, |s| s.messages = vec![at("m1", "user", "build it", 1_798_314_568_000, None), m.clone()]);
        tree::read(&r.st, &r.main, &json!({ "id": kid, "turns": 1 })).output
    };
    // the watchdog's cut
    let m = build(cuts::error_of(Some(json!({ "by": "watchdog", "reason": "no events for 606s", "at": 1_798_314_569_000u64 }))), 43);
    let out = read(&m);
    let when = usage::short_time(1_798_314_569_000);
    assert!(out.contains(&format!("last run: cut at {when}, not answered: aborted: the app's watchdog stopped the run — no events for 606s — ran 0s, 43 tool call(s)")), "{out}");
    assert!(out.contains(&format!("[run cut at {when}")), "in its exchange too: {out}");
    // a restart's: `tree::recover` hands over the error alone
    let m = build(json!({ "name": "UnknownError", "data": { "message": CUT, "by": cuts::RESTART, "at": 1_798_314_569_000u64 } }), 95);
    assert!(read(&m).contains(&format!("last run: cut at {when}, not answered: interrupted by a brain restart — ran 0s, 95 tool call(s)")));
    tree::recover(&r.st, vec![kid.clone()]);
    until("the report is filed", || !r.st.sessions.lock().unwrap()[&r.main].inbox.is_empty()).await;
    let ev = r.st.sessions.lock().unwrap()[&r.main].inbox[0].clone();
    assert!(ev["body"].as_str().unwrap().contains("(95 tool calls made before it ended)"), "{ev}");
    let digest = r.asked.lock().unwrap().iter().find(|a| a.contains("Second-head build")).cloned().unwrap();
    assert!(digest.contains("Tools used this turn: 95 (bash"), "{digest}");
    // a run that answered has no such line
    let mut ok = build(Value::Null, 2);
    ok["parts"][0]["text"] = json!("done");
    assert!(!read(&ok).contains("last run:"));
    let _ = std::fs::remove_dir_all(&r.dir);
}
