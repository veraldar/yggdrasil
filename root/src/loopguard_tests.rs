//! The loop guards of friction 12-17 (qwen4 research sessions): repeat guard, step-cap text,
//! context-error detection, prune on a giant resumed step, the prune stub, glob newest first.
use crate::loopguard::RepeatGuard;
use crate::{harness, loopguard, make_message, rollup, text_part, tools, upstream_history};
use serde_json::{Value, json};

#[test]
fn the_third_identical_call_is_refused_and_a_different_input_is_not() {
    let mut g = RepeatGuard::default();
    let a = r#"{"pattern":"app/api/usage/**"}"#;
    assert!(g.before("glob", a).is_none(), "1st runs");
    assert!(g.before("glob", a).is_none(), "2nd runs");
    let why = g.before("glob", a).expect("3rd is refused");
    assert!(why.contains("already ran this exact call") && why.contains("use that result, or change the input"), "{why}");
    assert!(g.before("glob", r#"{"pattern":"app/api/token/**"}"#).is_none(), "another input runs");
    assert!(g.before("read", a).is_none(), "another tool runs");
    // key order / spacing of the JSON does not hide a repeat
    let mut g = RepeatGuard::default();
    for _ in 0..2 {
        assert!(g.before("edit", r#"{"a":1,"b":2}"#).is_none());
    }
    assert!(g.before("edit", r#"{ "b": 2, "a": 1 }"#).is_some());
}

/// R1228-5 (12-27 #9869): one refused start ran again and again with only its `feel` changed.
#[test]
fn a_new_feel_does_not_make_a_hand_off_a_new_call() {
    let call = |tool: &str, feel: &str| match tool {
        "session_start" => json!({ "agent": "fix", "title": "Fix: roll-up", "brief": "fix the roll-up", "feel": feel }).to_string(),
        _ => json!({ "id": "ses_x", "message": "go on", "feel": feel }).to_string(),
    };
    for tool in ["session_start", "session_send"] {
        let mut g = RepeatGuard::default();
        for feel in ["focused", "calm"] {
            assert!(g.before(tool, &call(tool, feel)).is_none(), "{tool}: the first two run");
            g.after(tool, &call(tool, feel), false);
        }
        assert!(g.before(tool, &call(tool, "determined")).is_some(), "{tool}: the 3rd is the same call");
        // other words are another call, and a slot freed in between lets the same start run again
        assert!(g.before(tool, &call(tool, "calm").replace("fix the roll-up", "fix the list").replace("go on", "stop")).is_none(), "{tool}: a new text runs");
        g.after("session_close", r#"{"id":"ses_y"}"#, true);
        assert!(g.before(tool, &call(tool, "curious")).is_none(), "{tool}: after a close it runs again");
    }
    // only the hand-offs carry a colour: in any other tool `feel` is input like the rest
    let mut g = RepeatGuard::default();
    for feel in ["a", "b", "c", "d"] {
        assert!(g.before("grep", &json!({ "feel": feel }).to_string()).is_none(), "{feel}");
    }
}

#[test]
fn failing_identical_calls_count_too() {
    // 12-17 manga run 2: 691 identical `edit`s, all "oldString not found"
    let mut g = RepeatGuard::default();
    let edit = r#"{"filePath":"x.html","oldString":"a","newString":"b"}"#;
    let mut refused = 0;
    for _ in 0..20 {
        if g.before("edit", edit).is_none() {
            g.after("edit", edit, false); // it failed: no world change
        } else {
            refused += 1;
        }
    }
    assert_eq!(refused, 18, "only the first two ran");
}

#[test]
fn a_successful_change_starts_the_counts_again_but_a_repeated_change_does_not() {
    let mut g = RepeatGuard::default();
    let read = r#"{"filePath":"a.rs"}"#;
    // read, edit(1), read, edit(2), read: each read follows a different edit — work, not a loop
    for n in 0..6 {
        assert!(g.before("read", read).is_none(), "read #{n} runs after a new edit");
        let e = format!(r#"{{"filePath":"a.rs","oldString":"v{n}","newString":"v{}"}}"#, n + 1);
        assert!(g.before("edit", &e).is_none());
        g.after("edit", &e, true);
    }
    // the very same bash again and again changes nothing: the loop still ends
    let mut g = RepeatGuard::default();
    let b = r#"{"command":"echo loop >> loop.txt"}"#;
    for i in 0..5 {
        let r = g.before("bash", b);
        assert_eq!(r.is_some(), i >= 2, "call #{i}");
        if r.is_none() {
            g.after("bash", b, true);
        }
    }
}

#[test]
fn eight_refused_repeats_end_the_run_as_stuck_with_the_tool_and_input() {
    let mut g = RepeatGuard::default();
    let call = r#"{"query":"Vultr"}"#;
    for _ in 0..2 {
        g.before("librarian_search", call);
    }
    for i in 0..loopguard::STUCK_AFTER {
        assert!(g.stuck().is_none(), "not yet after {i} refusals");
        assert!(g.before("librarian_search", call).is_some());
    }
    let s = g.stuck().expect("stuck");
    assert!(s.starts_with("stuck: repeating librarian_search {\"query\":\"Vultr\"}"), "{s}");
    assert!(loopguard::is_guard_stop(&s));
    // an input that happens to say "quota" is still not read as a quota stop
    assert!(!harness::is_quota_error("hello") && loopguard::is_guard_stop("stuck: repeating webfetch quota exceeded"));
}

#[test]
fn the_step_cap_text_says_how_to_go_on_and_keeps_the_phrase_the_e2e_reads() {
    let t = loopguard::step_cap_text(100);
    assert!(t.starts_with("stopped at the step cap (100 upstream calls)") && t.ends_with("send it a message to continue"), "{t}");
    assert!(loopguard::is_guard_stop(&t));
    assert!(!harness::is_quota_error(&t));
}

#[test]
fn context_length_refusals_are_recognised() {
    let real = "upstream 400 Bad Request: {\"error\":{\"message\":\"This model's maximum context length is 1048576 tokens. However, you requested 1498383 tokens\"}}";
    assert!(loopguard::is_context_error(real));
    assert!(loopguard::is_context_error("upstream 400: {\"code\":\"context_length_exceeded\"}"));
    assert!(loopguard::is_context_error("upstream 400: input tokens exceed the configured limit of 262144 tokens"));
    assert!(!loopguard::is_context_error("upstream 429 Too Many Requests: rate limit"));
    assert!(!loopguard::is_context_error("upstream 400: invalid tool schema"));
}

fn stored_run_of(n: usize, out_chars: usize) -> Vec<Value> {
    // ONE assistant message with n tool parts and no text between them (qwen: a call per step)
    let parts: Vec<Value> = (0..n)
        .map(|i| {
            json!({ "type": "tool", "callID": format!("call_{i}"), "tool": "glob",
                "state": { "status": "completed", "input": { "pattern": format!("p{i}/**") }, "output": "y".repeat(out_chars) } })
        })
        .collect();
    let mut user = make_message("ses_x", "user", vec![text_part("study it")]);
    user["info"]["time"]["created"] = json!(1_000);
    let mut asst = make_message("ses_x", "assistant", parts);
    asst["info"]["time"]["created"] = json!(1_010);
    asst["info"]["time"]["completed"] = json!(1_020);
    let mut next = make_message("ses_x", "user", vec![text_part("finish the job")]);
    next["info"]["time"]["created"] = json!(2_000);
    vec![user, asst, next]
}

#[test]
fn a_resumed_run_of_two_thousand_tool_parts_prunes_under_the_budget() {
    // the 12-17 resume: one stored assistant message, thousands of tool parts, nothing prunable
    // ("latest step") — the request was 4.5 MB / 1.5 M tokens against a 1 M window
    let msgs = stored_run_of(2_000, 2_000);
    let mut convo = upstream_history(&msgs);
    let calls = convo.iter().find(|m| m["role"] == "assistant").unwrap()["tool_calls"].as_array().unwrap().len();
    assert_eq!(calls, 2_000, "all parts rebuild as one step (the shape that blocked the prune)");
    let limit = 200_000;
    assert!(rollup::est_tokens(&convo) > limit, "the raw rebuild is over the budget");
    let n = rollup::prune(&mut convo, limit);
    assert!(n > 0);
    let est = rollup::est_tokens(&convo);
    assert!(est <= limit, "~{est} tokens after the prune");
    // the request stays valid: every kept call has its result, every result its call
    let kept: Vec<String> = convo.iter().flat_map(|m| m["tool_calls"].as_array().cloned().unwrap_or_default()).map(|c| c["id"].as_str().unwrap().to_string()).collect();
    let results: Vec<String> = convo.iter().filter(|m| m["role"] == "tool").map(|m| m["tool_call_id"].as_str().unwrap().to_string()).collect();
    assert_eq!(kept, results);
    assert!(kept.last().unwrap() == "call_1999", "the newest calls are the ones kept");
    assert_eq!(convo.last().unwrap()["content"], "finish the job");
    // an old stored run is untouched in the store: only the upstream view is cut
    assert_eq!(msgs[1]["parts"].as_array().unwrap().len(), 2_000);
}

#[test]
fn a_giant_latest_step_with_huge_results_still_fits() {
    // 24 kept calls of 30 KB each would still be over a small budget: keep fewer, never fail
    let msgs = stored_run_of(300, 30_000);
    let mut convo = upstream_history(&msgs);
    rollup::prune(&mut convo, 20_000);
    assert!(rollup::est_tokens(&convo) <= 20_000, "~{}", rollup::est_tokens(&convo));
    assert!(convo.iter().any(|m| m["role"] == "tool"), "the newest result survives");
}

#[test]
fn the_prune_stub_no_longer_says_rerun() {
    assert!(!rollup::PRUNED.contains("re-run"));
    assert!(rollup::PRUNED.contains("do not repeat the call") && rollup::PRUNED.contains("later messages"));
}

#[tokio::test]
async fn glob_lists_the_newest_file_first() {
    let root = std::env::temp_dir().join(format!("ygg-glob-newest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("artifacts")).unwrap();
    // names sort the opposite way to the dates
    let now = std::time::SystemTime::now();
    for (name, age) in [("a-oldest.html", 3000u64), ("m-middle.html", 2000), ("z-newest.html", 10), ("b-older.html", 2500)] {
        let p = root.join("artifacts").join(name);
        std::fs::write(&p, "x").unwrap();
        let f = std::fs::File::options().write(true).open(&p).unwrap();
        f.set_modified(now - std::time::Duration::from_secs(age)).unwrap();
    }
    let env = tools::ToolEnv { project_dir: root.clone(), home: None, bash_timeout: std::time::Duration::from_secs(5), http: reqwest::Client::new() };
    let r = tools::run(&env, "glob", &json!({ "pattern": "artifacts/*.html" })).await;
    assert!(r.ok, "{}", r.output);
    let names: Vec<&str> = r.output.lines().filter_map(|l| l.rsplit('/').next()).collect();
    assert_eq!(names, ["z-newest.html", "m-middle.html", "b-older.html", "a-oldest.html"]);
    let _ = std::fs::remove_dir_all(&root);
}
