//! A19 / R1219-17: a failed Claude Code tool call is stored as failed (it was stored "completed",
//! output "", start == end — the real result, exit 144, lived only in Claude's own transcript).
//! Plus R1219-5 through the brain's own dispatch: its bash tool refuses kill by name.
use super::*;

const STREAM: &str = include_str!("../fixtures/claude/tool-result-stream.jsonl");

fn rig(tag: &str) -> (AppState, std::path::PathBuf, String, Run) {
    let (st, dir) = super::fallback_tests::fb_app("http://127.0.0.1:1".into(), profiles::Profiles::load(None), vec!["glm-5.3-flash".into()]);
    let sid = new_session(&st, tag, None, Some("build"), None, None)["id"].as_str().unwrap().to_string();
    let run = Run {
        dropped: context::Dropped::default(),
        served: None,
        msg: make_message(&sid, "assistant", vec![]),
        text: String::new(),
        hold: false,
        held: None,
        opens_step: false,
        tail: String::new(),
        started: std::time::Instant::now(),
        first_delta_ms: None,
        upstream_calls: 0,
        retries: 0,
        first_token_seen: false,
        voice_note: false,
        reasoning_chars: 0,
        session: sid.clone(),
        queue_ms: 0,
        think: 0,
        think_less: false, retry_held: false, heard: Default::default(), begun: Default::default(),
        vision: false,
    };
    (st, dir, sid, run)
}

fn tool_parts(run: &Run) -> Vec<Value> {
    run.msg["parts"].as_array().unwrap().iter().filter(|p| p["type"] == "tool").cloned().collect()
}

/// The recorded stream (real `claude -p --output-format stream-json` lines: one call that
/// succeeded, one that failed with exit 144) → events.
#[test]
fn the_stream_says_which_call_failed() {
    let evs: Vec<harness::Ev> = STREAM.lines().flat_map(|l| harness::parse(harness::Kind::Claude, &serde_json::from_str(l).unwrap())).collect();
    let results: Vec<_> = evs.iter().filter_map(|e| if let harness::Ev::ToolResult { id, output, error, at } = e { Some((id.as_str(), output.as_str(), *error, *at)) } else { None }).collect();
    assert_eq!(results.len(), 2, "{evs:?}");
    assert_eq!(results[0], ("toolu_012e8ViExKu1wi56eWTLocD5", "hello-from-tool", false, harness::iso_ms(&json!("2026-12-19T07:03:35.152Z"))));
    assert_eq!((results[1].0, results[1].1, results[1].2), ("toolu_01NgG7puj89VME2QWR75FjL6", "Exit code 144", true));
    assert!(evs.iter().any(|e| matches!(e, harness::Ev::Tool { id, name, .. } if id == "toolu_01NgG7puj89VME2QWR75FjL6" && name == "Bash")));
    // the stream's own clock, to the millisecond
    assert_eq!(harness::iso_ms(&json!("2026-12-19T07:03:35.152Z")), Some(1_797_663_815_152));
    assert_eq!(harness::iso_ms(&json!("1970-01-01T00:00:01Z")), Some(1000));
    assert_eq!(harness::iso_ms(&json!("nope")), None);
}

/// The same stream through the brain's own event handler → the stored parts.
#[tokio::test]
async fn a_failed_harness_call_is_stored_failed_with_its_output_and_times() {
    let (st, dir, sid, mut run) = rig("tool results");
    let (tx, _rx) = mpsc::channel(256);
    for l in STREAM.lines() {
        for ev in harness::parse(harness::Kind::Claude, &serde_json::from_str(l).unwrap()) {
            harness_event(&st, &sid, &tx, &mut run, ev).await;
        }
    }
    let parts = tool_parts(&run);
    assert_eq!(parts.len(), 2);
    let (ok, bad) = (&parts[0]["state"], &parts[1]["state"]);
    assert_eq!(parts[0]["callID"], "toolu_012e8ViExKu1wi56eWTLocD5");
    assert_eq!((ok["status"].as_str(), ok["output"].as_str()), (Some("completed"), Some("hello-from-tool")));
    assert_eq!(ok["time"]["end"].as_u64().unwrap() - ok["time"]["start"].as_u64().unwrap(), 1300, "from the stream's stamps: {ok}");
    assert_eq!(bad["status"], "error", "{bad}");
    assert_eq!(bad["output"], "Exit code 144");
    assert_eq!(bad["error"], "Exit code 144");
    assert_eq!(bad["input"]["command"], "pkill -f ygg-victim-857311574");
    assert_eq!(bad["time"]["end"].as_u64().unwrap() - bad["time"]["start"].as_u64().unwrap(), 584, "start != end: {bad}");
    // the stored message reads back the same
    let stored = st.sessions.lock().unwrap().get(&sid).unwrap().messages.iter().find(|m| m["info"]["id"] == run.msg["info"]["id"]).cloned();
    assert_eq!(stored.map(|m| m["parts"][1]["state"]["status"].clone()), Some(json!("error")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_result_is_always_stored_cut_scrubbed_and_never_orphaned() {
    let (st, dir, sid, mut run) = rig("tool results 2");
    let (tx, _rx) = mpsc::channel(256);
    let mut feed = |v: Value| harness::parse(harness::Kind::Claude, &v);
    let key = ["sk-", "ant-api03-FAKEfake0123456789abcdefXYZ"].concat();
    let evs = [
        feed(json!({"type":"assistant","timestamp":"2026-12-19T07:00:00.000Z","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cat big"}}]}})),
        // content as blocks, long, with a key in it
        feed(json!({"type":"user","timestamp":"2026-12-19T07:00:02.500Z","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":format!("ANTHROPIC_API_KEY={key}\n{}", "x".repeat(9000))},{"type":"image"}]}]}})),
        // a result for a call that never started: ignored, nothing invented
        feed(json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"ghost","content":"boo","is_error":true}]}})),
        // a call whose turn is cut before its result
        feed(json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"sleep 999"}}]}})),
    ];
    for ev in evs.into_iter().flatten() {
        harness_event(&st, &sid, &tx, &mut run, ev).await;
    }
    let parts = tool_parts(&run);
    assert_eq!(parts.len(), 2, "no part for the orphan result");
    let out = parts[0]["state"]["output"].as_str().unwrap();
    assert!(out.chars().count() <= 4000 && out.contains("ANTHROPIC_API_KEY=[secret]") && !out.contains(key.as_str()), "{}", &out[..80.min(out.len())]);
    assert_eq!(parts[0]["state"]["status"], "completed");
    assert_eq!(parts[0]["state"]["time"]["end"].as_u64().unwrap() - parts[0]["state"]["time"]["start"].as_u64().unwrap(), 2500);
    assert_eq!(parts[1]["state"]["status"], "running", "open until its result");
    run.finish("the turn was cut");
    let parts = tool_parts(&run);
    assert_eq!(parts[1]["state"]["status"], "error");
    assert_eq!(parts[1]["state"]["output"], "the turn was cut");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Calls that come whole (opencode, Codex, agy) keep their shape: completed at once.
#[tokio::test]
async fn whole_calls_from_other_harnesses_are_unchanged() {
    let (st, dir, sid, mut run) = rig("tool results 3");
    let (tx, _rx) = mpsc::channel(256);
    let c = json!({"type":"item.completed","item":{"type":"command_execution","command":"ls","aggregated_output":"a\n"}});
    for ev in harness::parse(harness::Kind::Codex, &c) {
        harness_event(&st, &sid, &tx, &mut run, ev).await;
    }
    let p = &tool_parts(&run)[0];
    assert_eq!((p["state"]["status"].as_str(), p["state"]["output"].as_str()), (Some("completed"), Some("a\n")));
    let _ = std::fs::remove_dir_all(&dir);
}

/// R1219-5 through the brain's own dispatch (the glm/root engine's `bash` tool): the call is
/// refused with the reason, stored as an error — and the victim, a process of this test, lives.
#[tokio::test]
async fn the_brains_bash_tool_refuses_kill_by_name_and_the_victim_lives() {
    let _path_guard = harness::TEST_PATH_LOCK.lock().await;
    let (st, dir, sid, mut run) = rig("bash kill");
    let (tx, _rx) = mpsc::channel(256);
    let tag = format!("ygg-victim-{}-{}", std::process::id(), now_ms());
    let mut victim = std::process::Command::new("bash").args(["-c", &format!("exec -a {tag} sleep 600")]).spawn().unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let alive = |v: &mut std::process::Child| v.try_wait().unwrap().is_none();
    let c = ToolCall { id: new_id("call"), name: "bash".into(), arguments: json!({ "command": format!("pkill -f {tag}") }).to_string() };
    let (reply, ok) = run_tool_with(&st, &sid, &tx, &mut run, &c, None).await;
    let part = tool_parts(&run).pop().unwrap();
    let survived = alive(&mut victim);
    // a command that only talks about it still runs; killing by PID works
    let talk = ToolCall { id: new_id("call"), name: "bash".into(), arguments: json!({ "command": "echo \"never pkill -f x\"" }).to_string() };
    let (talked, talk_ok) = run_tool_with(&st, &sid, &tx, &mut run, &talk, None).await;
    let by_pid = ToolCall { id: new_id("call"), name: "bash".into(), arguments: json!({ "command": format!("kill {}", victim.id()) }).to_string() };
    let (_, pid_ok) = run_tool_with(&st, &sid, &tx, &mut run, &by_pid, None).await;
    let _ = victim.wait();
    let _ = std::fs::remove_dir_all(&dir);
    assert!(survived, "the victim must survive a kill by name");
    assert!(!ok && reply.contains("kill by name") && reply.contains("by their PID"), "{reply}");
    assert_eq!(part["state"]["status"], "error");
    assert!(talk_ok && talked.contains("never pkill"), "{talked}");
    assert!(pid_ok, "kill <pid> is allowed");
}

/// The argv of every Claude turn carries the hook, guarded or not, and keeps the rest.
#[test]
fn every_claude_turn_gets_the_kill_guard_hook() {
    for guarded in [false, true] {
        let (a, _) = harness::Kind::Claude.argv(Some("sonnet"), Some("s1"), std::path::Path::new("/w"), "p", Some("sys"), harness::Attach { guarded, fork: false, ..harness::Attach::default() });
        let i = a.iter().position(|x| x == "--settings").expect("--settings");
        let s: Value = serde_json::from_str(&a[i + 1]).unwrap();
        let cmd = s["hooks"]["PreToolUse"][0]["hooks"][0]["command"].as_str().unwrap();
        let exe = std::env::current_exe().unwrap();
        assert_eq!(s["hooks"]["PreToolUse"][0]["matcher"], "Bash");
        assert_eq!(cmd, format!("'{}' hook kill-guard", exe.display()), "the binary that runs, not a PATH lookup");
        assert_eq!(a.iter().filter(|x| *x == "--settings").count(), 1);
        assert_eq!(a.contains(&"--dangerously-skip-permissions".to_string()), !guarded);
    }
    // other engines are untouched (agy has its own --settings only with a key)
    let (a, _) = harness::Kind::Codex.argv(None, None, std::path::Path::new("/w"), "p", None, harness::Attach::default());
    assert!(!a.iter().any(|x| x.contains("kill-guard")));
}
