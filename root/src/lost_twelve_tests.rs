//! 12-31: route items the owner had said yes to (or whose report was the go) and nobody had built. One test per id; the
//! jobs (R1229-29) and the restarts (R1227-38) have theirs in jobs_tests.rs and restarts_tests.rs. The repo is public:
//! names and words are made up, the shapes are the record's.

use super::ask_turn_tests::{done, got, he_says, send_to, start_one, world};
use super::tests::sess;
use super::*;
use crate::ledger;

/// Station lines as MAIN's context holds them, then the line that reads them.
fn context_after(lines: &[String]) -> Vec<String> {
    let mut convo: Vec<Value> = lines.iter().map(|l| json!({ "role": "user", "content": l })).collect();
    crate::cap_digest_lines(&mut convo);
    convo.iter().filter_map(|m| m["content"].as_str().map(String::from)).collect()
}

fn told(title: &str, status: &str, head: &str) -> String {
    format!("[station turn] SESSION: reports: \"{title}\" ({status}): {head} => noted")
}

/// 12-28 #10249: a session's "live since 00:27" was gone before a roll-up held it. BASE: the oldest 12 of 24 go.
#[test]
fn r1229_21_a_report_stays_until_a_roll_up_holds_it() {
    let live = told("Bread lead", "done", "The rye recipe is live on the second oven since 00:27.");
    let mut lines = vec![live.clone()];
    lines.extend((0..29).map(|n| told(&format!("Shop {n}"), "done", &format!("Shelf number{n} painted"))));
    let kept = context_after(&lines);
    assert!(kept.contains(&live) && kept.len() == 30, "{} of 30 kept", kept.len());
    // roll-ups that keep failing do not let it grow without end: the oldest go
    lines.extend((29..99).map(|n| told(&format!("Shop {n}"), "done", &format!("Shelf number{n} painted"))));
    let kept = context_after(&lines);
    assert!(!kept.contains(&live) && kept.len() < 80 && kept.last() == lines.last(), "{}", kept.len());
}

/// 12-29 #10403: the numbers of the version that had failed stood beside the newer ones. BASE: all lines stay.
#[test]
fn r1229_24_a_result_its_session_replaced_is_dropped() {
    let failed = told("Oven lead", "stalled", "First oven test: crust 8.4, 12 of 12 loaves, but taste only 3");
    let first = told("Oven lead", "done", "Gate 2 is green on the tested oven branch");
    let other = told("Oven lead", "done", "The new bell rings in every kitchen");
    let sent = "[station turn] SESSION: reports: \"Oven lead\" (working): warming up => [sent → Shop lead] asked for flour".to_string();
    let both = "[station turn] SESSION: reports: \"Oven lead\" (working): half way; \"Cup lead\" (done): Cups are glazed => noted".to_string();
    let newest = told("Oven lead", "done", "Gate 6 is green on the changed oven branch, all tested again");
    let mut lines = vec![failed.clone(), first.clone(), other.clone(), sent.clone(), both.clone()];
    lines.extend((0..6).map(|n| told(&format!("Shop {n}"), "done", &format!("Shelf number{n} painted"))));
    lines.push(newest.clone());
    let kept = context_after(&lines);
    assert!(!kept.contains(&failed), "a state on the way: replaced by the outcome");
    assert!(!kept.contains(&first), "the same gate again, newer");
    // another result of the same session, a hand-off of MAIN's, and a line with another session's result stay
    assert!([&other, &sent, &both, &newest].iter().all(|l| kept.contains(l)), "{kept:#?}");
    // between two looks (every 12 lines) nothing in front changes, so the cached prefix holds
    let at_12 = kept.clone();
    lines.push(told("Shop 0", "working", "painting again"));
    lines.push(told("Shop 0", "done", "painted again"));
    assert_eq!(context_after(&lines)[..at_12.len()], at_12[..]);
}

fn insert(st: &AppState, id: &str, title: &str, agent: &str, card: Value, more: Value) {
    let (k, mut s) = sess(id, title, Some("main"), card);
    s.info["agent"] = json!(agent);
    for (key, v) in more.as_object().into_iter().flatten() {
        s.info[key] = v.clone();
    }
    st.sessions.lock().unwrap().insert(k, s);
}

/// 12-28 #10249: the bench was measured in a session closed since; the search said "no session matches".
#[tokio::test]
async fn r1229_22_the_search_finds_closed_sessions_and_says_so() {
    let st = world("lost-22");
    insert(&st, "bench", "Flour bench on the small oven", "research", json!({ "status": "archived", "headline": "flour measured" }), json!({ "archived": true }));
    insert(&st, "mill", "Flour mill", "build", json!({ "status": "done", "headline": "it turns" }), json!({}));
    let found = run(&st, "main", "sessions_find", &json!({ "query": "flour bench" })).await.output;
    let line = |id: &str| found.lines().find(|l| l.contains(&format!("(id={id})"))).unwrap_or_default().to_string();
    assert!(line("bench").contains("CLOSED"), "{found}");
    assert!(!line("mill").is_empty() && !line("mill").contains("CLOSED"), "{found}");
    // left out on purpose: said
    let found = run(&st, "main", "sessions_find", &json!({ "query": "flour bench", "archived": false })).await.output;
    assert!(!found.contains("(id=bench)") && found.contains("1 closed session(s) match too"), "{found}");
    done(st);
}

fn report(body: &str) -> Value {
    json!({ "id": "e1", "from": "voice", "title": "Voice full-duplex lead", "status": "done", "headline": "tested", "relevance": "worth_knowing", "needs": "",
        "body": clip(body, 2500), "body_chars": body.chars().count(), "delivered": false })
}

/// 12-29 #10403: the final numbers stood between the 1,000th and the last 500 characters.
#[test]
fn r1229_23_a_report_is_read_up_to_2500_characters() {
    let part = |n: usize| "The oven was warm and the bread was fine. ".repeat(n);
    let body = format!("{}FINAL: 27 of 30 loaves right.{}", part(33), part(20));
    assert!((2200..2500).contains(&body.chars().count()));
    let wake = door_wake_text(&[report(&body)]);
    assert!(wake.contains("FINAL: 27 of 30") && !wake.contains("(cut:") && !wake.contains("[…]"), "{wake}");
    // the roll-up reads the same
    assert!(crate::wake_reports(&wake).contains("FINAL: 27 of 30"));
    // a longer one: head and end, and it says that it is cut
    let long = format!("{}{}END-OF-IT", body, part(60));
    let mut e = report(&long);
    e["body_tail"] = json!(long.chars().skip(long.chars().count() - 500).collect::<String>());
    let wake = door_wake_text(&[e]);
    assert!(wake.contains("FINAL: 27 of 30") && wake.contains("END-OF-IT") && wake.contains("(cut: first 2000 + last 500 of "), "{wake}");
    assert!(crate::wake_reports(&wake).contains("END-OF-IT"));
}

/// Every digest goes out with thinking off on the wire the Mac speaks. BASE: the field is not sent. (The roll-up did
/// too until R0101-14: it thinks within a budget, rollup_memory_tests.rs.)
#[tokio::test]
async fn r1229_25_a_digest_does_not_think() {
    for (levels, effort) in [(crate::think_tests::omlx_levels(), json!("off")), (None, Value::Null)] {
        let (url, seen) = crate::think_tests::server(levels, &["a summary"]).await;
        let (st, dir) = crate::fallback_tests::fb_app(url, crate::profiles::Profiles::load(None), vec!["m".into()]);
        let text = crate::side_call(&st, "m", &[json!({ "role": "user", "content": "sum it up" })], Some(700), "off").await.unwrap();
        assert_eq!(text, "a summary");
        // a server that names no level is sent none: elsewhere an unknown field is a 400
        assert_eq!(seen.lock().unwrap()[0]["reasoning_effort"], effort);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// 12-28 #10311, 12-29 #10397: the wake for a question offered MAIN to settle it "or it is yours to decide".
#[test]
fn r1229_26_a_question_is_settled_by_the_users_words_alone() {
    let ask = |q: &str| {
        let mut e = report("");
        e["needs"] = json!(q);
        ask_wake_text(&[e], "Waiting on you — **Oven lead**: the line")
    };
    let wake = ask("Put the new bell in every kitchen and set it to loud? I suggest yes.");
    assert!(wake.contains("only the user's own words settle it") && !wake.contains("yours to decide"), "{wake}");
    // whether a finished fix goes out stays MAIN's
    let wake = ask("Deploy the fix for the broken bell now? I suggest yes.");
    assert!(wake.contains("yours to decide"), "{wake}");
    // the coordinator's standing text says the same
    let p = crate::profiles::COORDINATOR_PROMPT;
    assert!(p.contains("is settled only by the user's own words") && !p.contains("instead of bothering the user"));
}

fn route(st: &AppState, from: &str, lines: &[&str]) -> Vec<String> {
    let body = format!("ROUTE:\n{}", lines.iter().enumerate().map(|(n, l)| format!("{}. {l}", n + 1)).collect::<Vec<_>>().join("\n"));
    ledger::on_report(st, "main", &json!({ "id": format!("ev-{from}"), "at": now_ms(), "from": from, "title": "Evaluation", "status": "done", "body": body, "needs": "" })).into_iter().map(|x| x.1).collect()
}

/// 12-28: thirty items were skipped with one reason to free the evaluator's slot.
#[tokio::test]
async fn r1229_28_a_finished_review_closes_and_its_items_stay_open() {
    let st = world("lost-28");
    with_session(&st, "pitch", |s| s.info["card"] = json!({ "status": "done", "headline": "reviewed" }));
    let ids = route(&st, "pitch", &["Broken — the bell rings twice — one fix session", "New — a second bell — a review pitch"]);
    assert_eq!(ids.len(), 2);
    let out = run(&st, "main", "session_close", &json!({ "id": "pitch", "reason": "finished" })).await;
    assert!(out.ok && ids.iter().all(|i| out.output.contains(i)), "{}", out.output);
    let line = ledger::open_line(&st, "main").unwrap();
    assert!(ids.iter().all(|i| line.contains(i.as_str())), "{line}");
    // one that is not finished holds its slot, as before
    with_session(&st, "ship", |s| s.info["card"] = json!({ "status": "stalled", "headline": "half way" }));
    route(&st, "ship", &["Broken — the door is stuck — one fix session"]);
    let out = run(&st, "main", "session_close", &json!({ "id": "ship", "reason": "tidy" })).await;
    assert!(!out.ok && out.output.contains("open ROUTE items"), "{}", out.output);
    done(st);
}

/// The four roles that run long jobs know both scripts, and the scripts are there.
#[test]
fn r1229_30_the_four_roles_name_the_two_scripts() {
    use crate::profiles::*;
    for (role, p) in [("lead", LEAD_PROMPT), ("build", BUILD_PROMPT), ("fix", FIX_PROMPT), ("integrator", INTEGRATOR_PROMPT)] {
        for script in ["scripts/detach-job.sh", "scripts/self-wake.sh"] {
            assert!(p.contains(script), "{role}: {script}");
            assert!(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join(script).exists(), "{script}");
        }
    }
}

const DEAD: &str = "opencode exited exit status: 1: \nERROR\n  Unrecognized flag: --dir in command opencode run";

fn replied(sid: &str, text: &str, error: Value) -> Value {
    let parts = if text.is_empty() { Vec::new() } else { vec![text_part(text)] };
    let mut r = crate::make_message(sid, "assistant", parts);
    r["info"]["time"]["completed"] = json!(now_ms());
    if !error.is_null() {
        r["info"]["error"] = error;
    }
    r
}

/// 12-28 22:06: four sends and starts on an engine that could not start.
#[tokio::test]
async fn r1229_32_no_second_try_on_an_engine_that_died_at_the_launch() {
    let st = world("lost-32");
    let died = || json!({ "name": "UnknownError", "data": { "message": DEAD } });
    insert(&st, "kawaii", "A soft voice", "build", json!({ "status": "failed" }), json!({ "engine": "opencode" }));
    with_session(&st, "kawaii", |s| s.messages.push(replied("kawaii", "", died())));
    let out = send_to(&st, "kawaii", "Try it again, the whole brief is above.").await;
    assert!(!out.ok && out.output.contains("Unrecognized flag") && out.output.contains("session_start with agent \"build\""), "{}", out.output);
    assert!(got(&st, "kawaii").is_none(), "nothing went out");
    // one that worked before it failed, one stopped by hand and one cut by a restart are not dead at the launch
    for (id, replies) in [
        ("worked", vec![replied("worked", "half of it is done", Value::Null), replied("worked", "", died())]),
        ("stopped", vec![replied("stopped", "", json!({ "name": "MessageAbortedError", "data": { "message": "aborted", "by": "stop" } }))]),
        ("cut", vec![replied("cut", "", json!({ "name": "UnknownError", "data": { "message": "interrupted", "by": "restart" } }))]),
    ] {
        insert(&st, id, &format!("Session {id}"), "build", json!({ "status": "failed" }), json!({ "engine": "codex" }));
        with_session(&st, id, |s| s.messages.extend(replies.clone()));
        let out = send_to(&st, id, "Go on with it.").await;
        assert!(out.ok, "{id}: {}", out.output);
    }
    // a new session of a role whose own engine just died the same way is not started; once it answers again, it is
    let own = crate::role_engine(&st, "build");
    insert(&st, "first", "First oven", "build", json!({ "status": "failed" }), json!({ "engine": own }));
    with_session(&st, "first", |s| s.messages.push(replied("first", "", died())));
    let out = start_one(&st, "build", "Second oven", "Build the second oven.").await;
    assert!(!out.ok && out.output.starts_with("not started") && out.output.contains("First oven"), "{}", out.output);
    insert(&st, "ok", "Third oven", "build", json!({ "status": "done" }), json!({ "engine": own }));
    with_session(&st, "ok", |s| {
        let mut r = replied("ok", "it is warm", Value::Null);
        r["info"]["time"]["completed"] = json!(now_ms() + 1000);
        s.messages.push(r);
    });
    let out = start_one(&st, "build", "Second oven", "Build the second oven.").await;
    assert!(out.ok, "{}", out.output);
    done(st);
}

/// 12-27 #10156: "on your order" in the integrator's report was MAIN's own order, told to the owner as theirs.
#[tokio::test]
async fn r1228_27_your_order_in_a_report_is_mains() {
    let st = world("lost-27");
    let body = "The bell is live on your order, with two red checks. I wait for your go on the rest.";
    let wake_of = |sid: &str| {
        let mut e = report(body);
        e["from"] = json!(sid);
        e["headline"] = json!("Shipped as you asked");
        deliver(&st, "main", e);
        let ev = st.sessions.lock().unwrap()["main"].inbox.last().cloned().unwrap();
        (door_wake_text(std::slice::from_ref(&ev)), inbox_line(&ev), digest_hint_of(&[ev]))
    };
    // MAIN told it: "you" is MAIN — in the wake, in an owner turn's inbox line, and in the line a roll-up reads
    let from = json!({ "from": { "session": "main", "title": "[MAIN]" } });
    super::ask_turn_tests::answers(&st, "ship", "Ship it even if a check is red.", from);
    let (wake, line, hint) = wake_of("ship");
    assert!(wake.contains("on your order [you = MAIN, not the user], with two red checks"), "{wake}");
    assert!(wake.contains("wait for your go on the rest"), "what is to come is left alone: {wake}");
    assert!(line.contains("as you asked [you = MAIN, not the user]") && hint.contains("[you = MAIN"), "{line} / {hint}");
    // the owner wrote to that session himself: it is his order
    he_says(&st, "evolution", "ship the bell");
    let (wake, line, _) = wake_of("evolution");
    assert!(!wake.contains("[you =") && !line.contains("[you ="), "{wake}");
    done(st);
}
