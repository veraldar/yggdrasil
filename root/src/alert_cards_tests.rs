//! 12-17 (friction: trunk outage 06:09, stale status answers): alerts the door was never told or was
//! told "before", a wake lost to an engine error, stale NEEDS and cards, the done-guard's false
//! mark, and the `[roots]` line's missing version. The tests are a file of their own so the
//! branches that edit tree.rs at the same time do not meet here.

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;
use crate::{AppState, make_message, now_ms, text_part};

const HOUR: u64 = 3_600_000;

fn door(st: &AppState) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
}

fn external(id: &str, at: u64, line: &str, delivered: bool) -> Value {
    json!({ "id": id, "at": at, "from": "external", "title": line, "body": line, "status": "done", "headline": line, "needs": "", "relevance": "worth_knowing", "delivered": delivered })
}

// ── 1. "told before" is per automation ──────────────────────────────────────────────────────────

/// 12-17 06:15/06:20: "[trunk] ✓ release 2201 no worse" (23:17) made "[trunk alert] … not answering"
/// a "told before", and that one the "answers again". Both always make the door answer now.
#[test]
fn a_trunk_alert_is_never_told_before_and_forces_an_answer() {
    let st = tree_state("adc-alerts");
    door(&st);
    let routine = external("e0", 1_000, "[trunk] ✓ release 2201 no worse", true);
    let down = external("e1", 2_000, "[trunk alert] the trunk is not answering since 06:09 (connect, 2 test requests failed)", false);
    let back = external("e2", 3_000, "[trunk alert] the trunk answers again (06:18; it was not answering since 06:09)", false);
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![routine, down, back];
    let mut evs: Vec<Value> = {
        let s = st.sessions.lock().unwrap();
        s.get("main").unwrap().inbox[1..].to_vec()
    };
    mark_repeat_asks(&st, "main", &mut evs);
    for e in &evs {
        assert!(e["told_before"].is_null(), "an alert is not a repeat: {e}");
        assert!(makes_door_answer(e), "{e}");
    }
    let t = door_wake_text(&evs);
    // R1222-45: the answer it forces is ONE line, not the board
    assert!(t.contains(ALERT_ASK) && !t.contains(OUTCOME_ASK) && !t.contains("(quiet)"), "{t}");
    // the chain of 12-17: the 06:15 alert was delivered; the 06:20 "answers again" is still no repeat
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox[1]["delivered"] = json!(true);
    let mut again = vec![st.sessions.lock().unwrap().get("main").unwrap().inbox[2].clone()];
    mark_repeat_asks(&st, "main", &mut again);
    assert!(again[0]["told_before"].is_null() && makes_door_answer(&again[0]), "{}", again[0]);
}

/// The same automation saying the same thing twice is still one forced answer (RT), and a
/// different automation's result is no repeat of it.
#[test]
fn a_repeat_of_the_same_automation_is_told_before_another_automation_is_not() {
    let st = tree_state("adc-same");
    door(&st);
    let first = external("a1", 1_000, "[eval] daily eval finished: 12 passed", true);
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![first];
    // same tag, same subject, other numbers: a repeat
    let mut same = vec![external("a2", 2_000, "[eval] daily eval finished: 14 passed", false)];
    mark_repeat_asks(&st, "main", &mut same);
    assert_eq!(same[0]["told_before"], json!(true), "{}", same[0]);
    // another automation (tag and subject differ): new
    let mut other = vec![external("a3", 3_000, "[deploy] release 2210 landed", false)];
    mark_repeat_asks(&st, "main", &mut other);
    assert!(other[0]["told_before"].is_null(), "{}", other[0]);
    // two automations' keys differ, a session's own repeat is unchanged
    assert_ne!(automation_key(&external("x", 1, "[trunk] ✓ release 2201 no worse", true)), automation_key(&external("y", 1, "[trunk alert] the trunk is not answering since 06:09", true)));
}

/// R1222-45 (12-22 night, MAIN #04:30–07:40): one outage, the watcher's line every 5 minutes with a
/// later "since", and each wake ended in OUTCOME_ASK — MAIN answered each with the whole board. A
/// repeat of the outage the door was given is told before and offers (quiet); the recovery and a
/// new outage after it are new; a new alert asks for one line and no page.
#[test]
fn a_repeated_outage_alert_is_told_before_and_a_new_one_asks_one_line() {
    let st = tree_state("adc-alert-repeat");
    door(&st);
    let since = |id: &str, at: u64, t: &str, delivered: bool| external(id, at, &format!("[trunk alert] the trunk is not answering since {t} (timeout, 6 test requests failed)"), delivered);
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![since("n1", 1_000, "03:50", true)];
    // the first: a new alert — one line, no board, no (quiet), no page to open
    let mut first = vec![since("n1", 1_000, "03:50", false)];
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox.clear();
    mark_repeat_asks(&st, "main", &mut first);
    let t = door_wake_text(&first);
    assert!(first[0]["told_before"].is_null() && makes_door_answer(&first[0]), "{}", first[0]);
    assert!(t.ends_with(ALERT_ASK) && !t.contains(OUTCOME_ASK) && !t.contains(OPEN_PAGE_FIRST) && !t.contains("(quiet)"), "{t}");
    // the next run says "since 03:55": the same outage, told before → (quiet) offered, nothing forced
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![since("n1", 1_000, "03:50", true)];
    let mut again = vec![since("n2", 2_000, "03:55", false)];
    mark_repeat_asks(&st, "main", &mut again);
    assert_eq!(again[0]["told_before"], json!(true), "{}", again[0]);
    assert!(!makes_door_answer(&again[0]));
    let t = door_wake_text(&again);
    assert!(t.ends_with(ALERT_TOLD) && !t.contains(ALERT_ASK) && !t.contains(OUTCOME_ASK), "{t}");
    // the recovery is news
    let back = external("b1", 3_000, "[trunk alert] the trunk answers again (07:45; it was not answering since 03:50)", true);
    let mut b = vec![back.clone()];
    mark_repeat_asks(&st, "main", &mut b);
    assert!(b[0]["told_before"].is_null() && makes_door_answer(&b[0]), "{}", b[0]);
    // after it, the next outage is new
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox.push(back);
    let mut next = vec![since("n3", 4_000, "09:10", false)];
    mark_repeat_asks(&st, "main", &mut next);
    assert!(next[0]["told_before"].is_null() && makes_door_answer(&next[0]), "{}", next[0]);
    // a different drop of the channel is its own news
    let mut drop2 = vec![external("d2", 5_000, "[trunk alert] the channel to the VPS went down at 09:09 (None) and stayed down over 2 minutes", false)];
    mark_repeat_asks(&st, "main", &mut drop2);
    assert!(drop2[0]["told_before"].is_null(), "{}", drop2[0]);
    // with a session's finished work in the same wake: that ask, and the alert as one line of it
    let done = json!({ "id": "s1", "at": 6_000, "from": "kid", "title": "Fix", "status": "done", "headline": "fixed, a1b2c3", "needs": "" });
    let t = door_wake_text(&[next[0].clone(), done]);
    assert!(t.contains(OUTCOME_ASK) && t.contains(ALERT_ALSO) && !t.contains(ALERT_ASK), "{t}");
}

// ── 2. a wake lost to an engine error ───────────────────────────────────────────────────────────

/// A coordinator whose wake was sent for `n` automation reports and ended in `error`.
fn failed_wake(st: &AppState, error_text: &str) -> (String, Vec<String>) {
    door(st);
    let ids: Vec<String> = vec!["w1".into(), "w2".into()];
    let mut wake = make_message("main", "user", vec![text_part("[inbox] Reports from your sessions since the user last heard from you:\n- trunk down\n- trunk answers")]);
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ids });
    let wid = wake["info"]["id"].as_str().unwrap().to_string();
    let mut reply = make_message("main", "assistant", vec![text_part(error_text)]);
    reply["info"]["parentID"] = json!(wid);
    reply["info"]["error"] = json!({ "name": "UnknownError", "data": { "message": "error sending request for url (https://api.z.ai/api/anthropic/v1/messages)" } });
    reply["info"]["time"]["completed"] = json!(now_ms());
    let mut s = st.sessions.lock().unwrap();
    let main = s.get_mut("main").unwrap();
    main.messages = vec![wake, reply];
    main.inbox = vec![
        external("w1", 1_000, "[trunk alert] the trunk is not answering since 06:09 (connect, 2 test requests failed)", true),
        external("w2", 2_000, "[trunk alert] the trunk answers again (06:18)", true),
    ];
    main.info["card"] = json!({ "wakes": 3 });
    (wid, ids)
}

fn delivered(st: &AppState) -> Vec<bool> {
    st.sessions.lock().unwrap().get("main").unwrap().inbox.iter().map(|e| e["delivered"] == true).collect()
}

#[tokio::test]
async fn a_wake_that_ends_in_an_engine_error_puts_its_reports_back_and_wakes_again() {
    let st = tree_state("adc-lost-wake");
    let (wid, _) = failed_wake(&st, "");
    let err: Result<Value, String> = Err("error sending request for url (https://api.z.ai/api/anthropic/v1/messages)".into());
    assert_eq!(retry_failed_wake(&st, "main", &wid, &err), 2, "both alerts go back");
    assert_eq!(delivered(&st), vec![false, false]);
    let s = st.sessions.lock().unwrap();
    let main = s.get("main").unwrap();
    assert!(main.messages[0]["info"]["meta"]["retired"].is_string(), "the failed wake leaves the model's view");
    assert_eq!(main.messages[1]["info"]["meta"]["folded"], json!(true), "so does its error reply");
    assert_eq!(main.info["card"]["wakes"], json!(2), "the wake it used is given back");
    assert_eq!(main.info["wake_retry"]["n"], json!(1));
    drop(s);
    assert!(st.wakes.lock().unwrap().contains("main"), "a new wake is scheduled");
}

#[tokio::test]
async fn failed_wakes_are_retried_a_bounded_number_of_times() {
    let st = tree_state("adc-bounded");
    let err: Result<Value, String> = Err("error sending request for url".into());
    let mut scheduled = 0;
    for _ in 0..8 {
        let (wid, _) = failed_wake(&st, "");
        // the failures are one run: the count survives the rebuilt fixture
        with_session(&st, "main", |s| s.info["wake_retry"] = json!({ "n": scheduled, "at": now_ms() }));
        st.wakes.lock().unwrap().clear();
        retry_failed_wake(&st, "main", &wid, &err);
        // the reports always go back; only the wake stops
        assert_eq!(delivered(&st), vec![false, false]);
        if st.wakes.lock().unwrap().contains("main") {
            scheduled += 1;
        } else {
            break;
        }
    }
    assert_eq!(scheduled, WAKE_RETRY_MAX, "five retries, then it waits for a wake of its own");
    assert!(WAKE_RETRY_WAIT_MS.windows(2).all(|w| w[0] < w[1]) && WAKE_RETRY_WAIT_MS[0] >= 30_000, "backoff, never a hot loop");
}

#[tokio::test]
async fn a_wake_that_said_something_a_pause_or_a_success_puts_nothing_back() {
    let st = tree_state("adc-no-retry");
    let err: Result<Value, String> = Err("upstream 500".into());
    // the turn said something before it failed: the owner may have read it
    let (wid, _) = failed_wake(&st, "The trunk is down, I am looking at it.");
    assert_eq!(retry_failed_wake(&st, "main", &wid, &err), 0);
    assert_eq!(delivered(&st), vec![true, true]);
    // a quota pause is resumed by itself (resume_paused)
    let (wid, _) = failed_wake(&st, "");
    assert_eq!(retry_failed_wake(&st, "main", &wid, &Err("paused until 14:00".into())), 0);
    assert_eq!(delivered(&st), vec![true, true]);
    // a turn that went through: nothing back, and the retry count is forgotten
    let (wid, _) = failed_wake(&st, "");
    with_session(&st, "main", |s| s.info["wake_retry"] = json!({ "n": 3, "at": now_ms() }));
    assert_eq!(retry_failed_wake(&st, "main", &wid, &Ok(json!({}))), 0);
    assert!(st.sessions.lock().unwrap().get("main").unwrap().info["wake_retry"].is_null());
    // a message that is no wake is none of its business
    let (_, _) = failed_wake(&st, "");
    let plain = make_message("main", "user", vec![text_part("hello")]);
    let pid = plain["info"]["id"].as_str().unwrap().to_string();
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.push(plain);
    assert_eq!(retry_failed_wake(&st, "main", &pid, &err), 0);
}

// ── 3. stale NEEDS ──────────────────────────────────────────────────────────────────────────────

/// ses_a13f13de (12-16): the loki fixer asked "Should I build the offline marker?" at 07:31, MAIN
/// answered it without the owner at 07:32, the fixer ran on and reported done "built, 30ffe3ee" at
/// 07:52. The question was copied onto that report and #7463 said the fixer still waited.
fn loki_fixer(st: &AppState) -> Value {
    let (asked, answered, done) = (now_ms() - 11 * HOUR, now_ms() - 11 * HOUR + 60_000, now_ms() - 10 * HOUR);
    let q = "Should I build the offline marker for loki? I suggest yes";
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
    let (k, mut fixer) = sess("a13f13de", "loki transcript poll fix", Some("main"), json!({
        "status": "blocked", "needs": q, "needs_at": asked, "updated": asked, "answered_without_owner": { "at": answered, "by": "[MAIN]" }
    }));
    fixer.info["agent"] = json!("fix");
    // MAIN's answer reached it, and it ran
    let mut ans = make_message("a13f13de", "user", vec![text_part("YES — build it")]);
    ans["info"]["time"]["created"] = json!(answered + 1_000);
    let mut ran = make_message("a13f13de", "assistant", vec![text_part("built, 30ffe3ee")]);
    ran["info"]["time"]["created"] = json!(done - 60_000);
    fixer.messages = vec![ans, ran];
    m.insert(k, fixer);
    json!({ "q": q, "done": done })
}

#[test]
fn a_done_report_after_the_answer_does_not_carry_the_question_on() {
    let st = tree_state("adc-stale-needs");
    let f = loki_fixer(&st);
    let mut ev = json!({ "id": "e1", "at": now_ms(), "from": "a13f13de", "title": "loki transcript poll fix", "status": "done", "headline": "built, 30ffe3ee", "needs": "", "relevance": "worth_knowing", "delivered": false });
    keep_owner_question(&st, "a13f13de", &mut ev);
    assert_eq!(ev["needs"], "", "settled by the work that followed: {ev}");
    assert!(ev["answered_without_owner"].is_null());
    write_card(&st, "a13f13de", &ev);
    let card = st.sessions.lock().unwrap()["a13f13de"].info["card"].clone();
    assert!(card["needs"] == "" && card["answered_without_owner"].is_null(), "the card is clear: {card}");
    // a report that is not done (still working, or blocked again) keeps the question, as before (RY)
    let st = tree_state("adc-stale-needs2");
    loki_fixer(&st);
    let mut ev = json!({ "id": "e2", "at": now_ms(), "from": "a13f13de", "title": "x", "status": "working", "headline": "building", "needs": "", "relevance": "routine", "delivered": false });
    keep_owner_question(&st, "a13f13de", &mut ev);
    assert_eq!(ev["needs"], f["q"], "{ev}");
}

/// The card as it stands in the store today (the question never cleared, `done_at` after `needs_at`):
/// the [tree] line prints no NEEDS; before the done report, or on a blocked card, it does.
#[test]
fn a_done_card_prints_no_needs_older_than_its_done_report() {
    let st = tree_state("adc-card-needs");
    let f = loki_fixer(&st);
    let line = |st: &AppState| {
        let s = st.sessions.lock().unwrap();
        card_line(st, "a13f13de", &s["a13f13de"], 0)
    };
    // blocked: the question is shown (with MAIN's note)
    assert!(line(&st).contains("NEEDS: Should I build the offline marker"), "{}", line(&st));
    with_session(&st, "a13f13de", |s| {
        s.info["card"]["status"] = json!("done");
        s.info["card"]["done_at"] = f["done"].clone();
    });
    let l = line(&st);
    assert!(!l.contains("NEEDS"), "#7463's line is absent: {l}");
    // a done report that itself asks something (needs_at not older than done_at) shows it
    with_session(&st, "a13f13de", |s| s.info["card"]["needs_at"] = f["done"].clone());
    assert!(line(&st).contains("NEEDS:"), "{}", line(&st));
    // and write_card keeps a question filed WITH a done report as new as the report
    let ev = json!({ "id": "e3", "at": now_ms(), "from": "a13f13de", "title": "x", "status": "done", "headline": "done, one more thing", "needs": "Ship it now? I suggest yes", "delivered": false });
    write_card(&st, "a13f13de", &ev);
    let card = st.sessions.lock().unwrap()["a13f13de"].info["card"].clone();
    assert!(card["needs_at"].as_u64() >= card["done_at"].as_u64(), "{card}");
    assert!(line(&st).contains("NEEDS: Ship it now?"), "{}", line(&st));
}

// ── 4. visibly stale cards ──────────────────────────────────────────────────────────────────────

#[test]
fn an_old_working_or_blocked_card_says_as_of_and_how_old() {
    let st = tree_state("adc-stale-card");
    door(&st);
    let put = |id: &str, status: &str, age_h: u64| {
        let (k, mut s) = sess(id, id, Some("main"), json!({ "status": status, "headline": "Switch tonight impossible" }));
        s.info["time"]["updated"] = json!(now_ms() - age_h * HOUR);
        st.sessions.lock().unwrap().insert(k, s);
    };
    put("mirror", "blocked", 50); // the 12-14 Claude Code mirror card, "[blocked, 2d ago]"
    put("old-work", "working", 30);
    put("fresh", "blocked", 2);
    put("finished", "done", 400);
    let line = |id: &str| {
        let s = st.sessions.lock().unwrap();
        card_line(&st, id, &s[id], 0)
    };
    let l = line("mirror");
    assert!(l.contains(", blocked, as of ") && l.contains(", 2d old]"), "{l}");
    assert!(!l.contains(" ago]"), "{l}");
    let l = line("old-work");
    assert!(l.contains(", working, as of ") && l.contains(", 30h old]"), "{l}");
    assert!(line("fresh").contains(", blocked, 2h ago]"), "{}", line("fresh"));
    assert!(line("finished").contains(", done, 16d ago]"), "a done card keeps its ago: {}", line("finished"));
}

// ── 5. the done guard ───────────────────────────────────────────────────────────────────────────

/// #7592: the sentence as MAIN wrote it (its spaced commas included).
const SAID_7592: &str = "The simulator got its new lead , who committed and pushed the trunk-walk work , and Vanta's four fixes , teeth, wider eyes, lashes, joy smile , are done. Right now one fixer is running on the trunk admin button host problem.";

#[test]
fn the_done_word_binds_to_the_clause_that_names_the_session() {
    let tree = [("Yggdrasil simulator lead".to_string(), "blocked".to_string(), false)];
    assert!(crate::claims::done_claim(SAID_7592, &tree).is_none(), "#7592: the done is Vanta's, no mark");
    // the same session named in the clause that says done is still caught
    assert!(crate::claims::done_claim("The simulator lead is done, and Vanta's four fixes are in.", &tree).is_some());
    assert!(crate::claims::done_claim("Vanta's four fixes are done, and the simulator lead is done too.", &tree).is_some());
}

#[test]
fn a_blocked_card_whose_last_report_says_done_has_reported() {
    let st = tree_state("adc-blocked-done");
    door(&st);
    let put = |id: &str, title: &str, headline: &str| {
        let (k, s) = sess(id, title, Some("main"), json!({ "status": "blocked", "headline": headline, "needs": "Which trunk-walk next? I suggest A" }));
        st.sessions.lock().unwrap().insert(k, s);
    };
    put("sim", "Yggdrasil simulator lead", "Takeover done — committed and pushed (471a1d9)");
    put("other", "Cache warmer lead", "Waiting for the owner; nothing is done yet");
    let open = open_sessions(&st, "main");
    let got = |t: &str| open.iter().find(|o| o.0 == t).unwrap().2;
    assert!(got("Yggdrasil simulator lead"), "blocked, but it reported done and committed");
    assert!(!got("Cache warmer lead"), "a hedged headline is no report");
    // so even a plain claim about it passes
    assert!(crate::claims::done_claim("The Yggdrasil simulator lead is done.", &open).is_none());
    assert!(crate::claims::done_claim("The cache warmer lead is done.", &open).is_some());
}

#[test]
fn the_mark_the_owner_sees_is_plain_words() {
    let m = crate::claims::mark_unreported("The simulator is done.", "Yggdrasil simulator lead", "blocked");
    assert!(m.ends_with("(\"Yggdrasil simulator lead\" is still waiting on your answer)"), "{m}");
    for status in ["blocked", "working", "running", "stalled", "idle", "held (quota) until 14:00"] {
        let m = crate::claims::mark_unreported("x is done.", "X lead", status);
        assert!(!m.contains("not confirmed") && !m.ends_with(&format!("is still {status})")), "{m}");
    }
    assert!(crate::claims::mark_unreported("x", "X lead", "working").contains("still working on it"));
}

// ── 6. the [roots] line ─────────────────────────────────────────────────────────────────────────

fn peer(name: &str, describe: Option<&str>, id: &str, epoch: u64) -> Value {
    let mut r = json!({
        "name": name, "note": "a Pi", "models": [], "profiles": [],
        "hardware": { "os": "linux", "cpus": 4, "mem_gb": 8 }, "load": { "running": 0 },
    });
    if let Some(d) = describe {
        r["build"] = json!({ "id": id, "describe": d, "epoch": epoch });
    }
    r
}

#[test]
fn the_roots_line_has_the_version_the_app_name_and_behind_home() {
    let mine = json!({ "id": "aaaaaaaaaaaa", "describe": "v1.2.1", "epoch": 2_000 });
    let names: HashMap<String, String> = [("rt_mNHY_KilD2NGfq0F", "sigyn"), ("thor-2", "thor"), ("same", "same")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
    let line = |r: &Value| crate::peers::summary_with(r, &names, &mine);
    // sigyn: random id, the app shows "sigyn"; running home's build
    let l = line(&peer("rt_mNHY_KilD2NGfq0F", Some("v1.2.1"), "aaaaaaaaaaaa", 2_000));
    assert!(l.starts_with("rt_mNHY_KilD2NGfq0F (sigyn): ") && l.contains(" · v1.2.1") && !l.contains("behind"), "{l}");
    // loki: older build than home
    let l = line(&peer("loki", Some("v1.2.0"), "bbbbbbbbbbbb", 1_000));
    assert!(l.contains(" · v1.2.0 · behind home"), "{l}");
    // thor-2 is the app's "thor"
    assert!(line(&peer("thor-2", Some("v1.2.1"), "aaaaaaaaaaaa", 2_000)).starts_with("thor-2 (thor): "));
    // a root named as the app names it shows no duplicate; a newer build is not "behind"
    let l = line(&peer("same", Some("v1.3.0"), "cccccccccccc", 3_000));
    assert!(l.starts_with("same: ") && l.contains("ahead of home") && !l.contains("behind"), "{l}");
    // a brain from before the stamp: says so
    assert!(line(&peer("old", None, "", 0)).contains("build unknown (older brain)"));
}

#[test]
fn the_names_come_from_the_roots_registry_and_the_trunk_directory() {
    let dir = std::env::temp_dir().join(format!("ygg-adc-names-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let roots = dir.join("roots.json");
    let trunk = dir.join("trunk-state.json");
    std::fs::write(&roots, r#"{"roots":[{"id":"thor-2","name":"thor"},{"id":"gone","name":"old","revoked":true},{"id":"loki","name":"Loki"}]}"#).unwrap();
    std::fs::write(&trunk, r#"{"directory":{"roots":[{"id":"rt_mNHY_KilD2NGfq0F","name":"sigyn"}]}}"#).unwrap();
    let n = crate::peers::names_in(&[roots, trunk, dir.join("missing.json")]);
    assert_eq!(n.get("rt_mNHY_KilD2NGfq0F").map(String::as_str), Some("sigyn"));
    assert_eq!(n.get("thor-2").map(String::as_str), Some("thor"));
    assert_eq!(n.get("loki").map(String::as_str), Some("Loki"));
    assert!(!n.contains_key("gone"), "a removed root has no name");
    let _ = std::fs::remove_dir_all(&dir);
}

// ── 2b. the whole path: wake → engine unreachable → reports back, wake scheduled ───────────────

/// The wake runs a real turn against an engine that refuses connections (upstream 127.0.0.1:1):
/// the reports the wake took are in the inbox again, undelivered, and a retry is scheduled.
/// (R1223-14: a trunk alert needs no engine any more — the brain says it, engine or not; the
/// automation's result beside it is what the engine error puts back.)
#[tokio::test]
async fn a_wake_against_an_unreachable_engine_is_not_lost() {
    let st = tree_state("adc-e2e-wake");
    door(&st);
    let alert = "[trunk alert] the trunk is not answering since 06:09 (connect, 2 test requests failed)";
    // an automation's result (no session to check it against: it always goes back)
    let result = external("r1", now_ms(), "[eval] daily eval finished: 3 failed", false);
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![external("d1", now_ms(), alert, false), result];
    wake(&st, "main");
    let mut back = false;
    for _ in 0..400 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let s = st.sessions.lock().unwrap();
        let main = s.get("main").unwrap();
        if main.info["wake_retry"]["n"].as_u64() == Some(1) {
            back = main.inbox.iter().all(|e| (e["id"] == "d1") == (e["delivered"] == true));
            break;
        }
    }
    assert!(back, "the report went back in the inbox: {:?}", st.sessions.lock().unwrap().get("main").unwrap().inbox);
    assert!(st.wakes.lock().unwrap().contains("main"), "and a wake is scheduled for it");
    let said = st.sessions.lock().unwrap().get("main").unwrap().messages.iter().any(|m| m["info"]["role"] == "assistant" && crate::message_text(m) == alert);
    assert!(said, "the alert was said with no engine");
}

// ── 2c. R1223-14: the brain says a new trunk alert itself ───────────────────────────────────────

fn main_messages(st: &AppState) -> Vec<Value> {
    st.sessions.lock().unwrap().get("main").unwrap().messages.clone()
}

/// 12-22 12:30 (#8551 → #8552): the wake asked MAIN for ONE line about a new alert and qwen4 wrote a
/// 15-line board around it; 19:45 (#8582) the line came out as "the Mac root thor is down". The
/// brain writes the alert's own line into MAIN's chat — no model turn — and its ledger item is told.
#[tokio::test]
async fn a_new_trunk_alert_is_said_by_the_brain_word_for_word() {
    let st = tree_state("adc-brain-says");
    door(&st);
    let line = "[trunk alert] the trunk is not answering since 19:37 (home root omarchy → ap.veraldar.org → omarchy: ap.veraldar.org answered, omarchy gave no reply (504); 2 test requests failed)";
    let ev = external("d1", now_ms(), line, false);
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![ev.clone()];
    crate::ledger::on_report(&st, "main", &ev);
    assert_eq!(crate::ledger::items(&st, "main").iter().filter(|i| i.state == "open").count(), 1, "the alert opened a tell-the-owner item");
    wake(&st, "main");
    let msgs = main_messages(&st);
    assert_eq!(msgs.len(), 1, "one message, no model turn: {msgs:?}");
    assert!(msgs[0]["info"]["role"] == "assistant" && crate::message_text(&msgs[0]) == line, "the line as the watcher wrote it: {msgs:?}");
    assert!(msgs[0]["info"]["meta"]["internal"].is_null() && msgs[0]["info"]["meta"]["folded"].is_null() && msgs[0]["info"]["meta"]["autoReply"].is_null(),
        "the owner sees it and MAIN reads it back: {}", msgs[0]["info"]);
    assert!(st.sessions.lock().unwrap().get("main").unwrap().inbox.iter().all(|e| e["delivered"] == true));
    let items = crate::ledger::items(&st, "main");
    assert!(items.iter().all(|i| i.state == "closed" && i.closed_by.as_ref().is_some_and(|c| c.how == "answered")), "told: {items:?}");
    // the next run repeats the same outage: delivered, said by nobody
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox.push(external("d2", now_ms() + 1, &line.replace("19:37", "19:42"), false));
    wake(&st, "main");
    assert_eq!(main_messages(&st).len(), 1, "a repeat is not said again: {:?}", main_messages(&st));
    // the recovery is said too
    let back = "[trunk alert] the trunk answers again (19:52; it was not answering since 19:37; home root omarchy → ap.veraldar.org → omarchy)";
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox.push(external("d3", now_ms() + 2, back, false));
    wake(&st, "main");
    let msgs = main_messages(&st);
    assert!(msgs.len() == 2 && crate::message_text(&msgs[1]) == back, "{msgs:?}");
}

/// With a session's result in the same wake, MAIN is still woken for that — and its wake carries
/// no alert to retell: the brain said it already.
#[tokio::test]
async fn an_alert_beside_other_news_is_said_by_the_brain_and_the_rest_wakes_main() {
    let st = tree_state("adc-brain-says-mixed");
    door(&st);
    let line = "[trunk alert] the trunk is not answering since 06:09 (home root omarchy → ap.veraldar.org → omarchy: omarchy could not connect to ap.veraldar.org; 2 test requests failed)";
    let done = json!({ "id": "s1", "at": now_ms(), "from": "kid", "title": "Fix", "status": "done", "headline": "fixed, a1b2c3", "needs": "", "relevance": "worth_knowing", "delivered": false });
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![external("d1", now_ms(), line, false), done];
    wake(&st, "main");
    let msgs = main_messages(&st);
    assert!(msgs.iter().any(|m| m["info"]["role"] == "assistant" && crate::message_text(m) == line), "the brain said the alert: {msgs:?}");
    let wake_text = msgs.iter().filter(|m| m["info"]["role"] == "user").map(crate::message_text).collect::<Vec<_>>().join("\n");
    assert!(wake_text.contains("fixed, a1b2c3") && wake_text.contains(OUTCOME_ASK), "the result still wakes MAIN: {wake_text}");
    assert!(!wake_text.contains("trunk alert") && !wake_text.contains(ALERT_ALSO) && !wake_text.contains(ALERT_ASK), "and no alert is left for it to retell: {wake_text}");
}
