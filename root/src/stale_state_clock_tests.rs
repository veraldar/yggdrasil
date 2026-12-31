//! 12-18 (route items 3 and 4 of the 12-16 evaluation, never dispatched): the switch line must not
//! turn a title into news, the roll-up must move forward when digest lines fall out of MAIN's
//! context at low tokens, a blocked card goes stale in 12 h, and the clock speaks the owner's zone.
//! A file of its own so the branches that edit main.rs / tree.rs at the same time do not meet here.

use super::*;
use crate::switch::tests::{brain, call, mock_upstream};
use crate::tree::tests::{sess, tree_state};

// ── 1. the switch line: a title is a task name ──────────────────────────────────────────────────

const TITLE: &str = "Fix loki transcript-poll stall";

fn main_of(st: &AppState) -> String {
    crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string()
}

fn running_child(st: &AppState, main: &str, title: &str) {
    let child = crate::new_session(st, title, Some(main), None, None, None)["id"].as_str().unwrap().to_string();
    with_session(st, &child, |s| s.info["card"] = json!({ "status": "working", "headline": "fitting" }));
}

#[test]
fn the_facts_call_a_title_a_task_name_and_the_rules_say_it_is_not_news() {
    let f = switch::Facts { root: "omarchy".into(), running: vec![TITLE.into(), "Vanta face".into()], role: "coordinator".into(), ..Default::default() };
    let ask = switch::Ask::parse(&json!({}));
    let t = switch::facts_text(&f, &ask);
    assert!(t.contains(&format!("Sub-sessions running: 2 (task names, not news: “{TITLE}”, “Vanta face”)")), "{t}");
    let rules = switch::SYSTEM;
    assert!(rules.contains("Sub-session titles are task names, never news"), "{rules}");
    assert!(rules.contains("name at most how many are running"), "{rules}");
}

#[test]
fn a_line_that_says_a_titles_words_is_caught_and_a_status_line_is_not() {
    let titles = vec![TITLE.to_string(), "Vanta face".to_string()];
    for bad in [
        "[happy] Omarchy here, idle — three subs running, nothing waiting. Shall we check the loki stall?",
        "Omarchy here — the transcript job is running. Want a summary?",
        "Omarchy again, vanta is running. Back to it?",
    ] {
        assert!(switch::names_a_title(bad, &titles, "omarchy"), "{bad}");
    }
    for good in [
        "[calm] Omarchy here, idle — three subs running, nothing waiting. Want a summary?",
        "Omarchy again — two replies waiting. Catch up?",
    ] {
        assert!(!switch::names_a_title(good, &titles, "omarchy"), "{good}");
    }
    // the root's own name in a title is not a finding
    assert!(!switch::names_a_title("Omarchy here, one sub running. Want a summary?", &["Omarchy mirror".to_string()], "omarchy"));
}

/// The 12-16 07:13 line, word for word: the model's "Shall we check the loki stall?" over the title
/// "Fix loki transcript-poll stall" is never said — the fixed line is — and a plain status line is.
#[tokio::test]
async fn a_title_is_never_said_as_news_on_the_switch_line() {
    let (url, mock) = mock_upstream("[happy] Omarchy here, idle — three subs running, nothing waiting. Shall we check the loki stall?").await;
    let st = brain("stale-title", "omarchy", &url);
    let main = main_of(&st);
    running_child(&st, &main, TITLE);
    let (code, v) = call(&st, &main, json!({ "lang": "en", "budget_ms": 2000 })).await;
    assert_eq!(code, 200, "{v}");
    assert_eq!(v["fallback"], true, "{v}");
    assert!(!v["line"].as_str().unwrap().to_lowercase().contains("stall"), "{v}");
    // the model was told what a title is
    let sent = mock.seen.lock().unwrap()[0].clone();
    let facts = sent["messages"][1]["content"].as_str().unwrap();
    assert!(facts.contains(&format!("Sub-sessions running: 1 (task names, not news: “{TITLE}”)")), "{facts}");
    assert!(sent["messages"][0]["content"].as_str().unwrap().contains("name at most how many are running"));
    // a line that keeps to the count passes
    *mock.line.lock().unwrap() = "[calm] Omarchy here, idle — one sub running, nothing waiting. Want a summary?".into();
    let (_, v) = call(&st, &main, json!({ "lang": "en", "budget_ms": 2000 })).await;
    assert_eq!(v["fallback"], false, "{v}");
    assert!(v["line"].as_str().unwrap().contains("one sub running"), "{v}");
}

// ── 2. the roll-up moves forward when digest lines fall out ─────────────────────────────────────

fn digest_msg(id: &str, n: usize) -> Value {
    let mut m = make_message(id, "user", vec![text_part(&format!("question {n}"))]);
    m["info"]["time"]["created"] = json!(1_700_000_000_000i64 + n as i64 * 60_000);
    m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
    m
}

fn long_door(st: &AppState, lines: usize) -> String {
    let id = main_of(st);
    with_session(st, &id, |s| {
        for n in 0..lines {
            s.messages.push(digest_msg(&id, n));
        }
        // the live turn
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    id
}

#[test]
fn the_drop_count_is_what_cap_digest_lines_drops() {
    for n in 0..120usize {
        let mut convo: Vec<Value> = (0..n).map(|i| json!({ "role": "user", "content": format!("[earlier turn] {i}") })).collect();
        let dropped = cap_digest_lines(&mut convo);
        // R1229-21: of the lines behind the cut the newest SESSION_LINES_KEEP wait for a roll-up, the rest go
        assert_eq!((dropped, convo.len()), (digest_drop_count(n).saturating_sub(SESSION_LINES_KEEP), n - dropped), "n={n}");
    }
    assert_eq!(digest_drop_count(1510), 1510 - 22, "the 12-16 replay: 22 kept");
}

#[tokio::test]
async fn a_door_that_dropped_200_lines_at_low_tokens_rolls_up_over_them() {
    let (url, mock) = mock_upstream("12-15 20:23 loki rebound on v1.2.0, healthy; thor stays down.").await;
    let st = brain("stale-rollup", "omarchy", &url);
    let id = long_door(&st, 260); // 260 digest lines: 240 dropped, 20 kept
    let msgs = st.sessions.lock().unwrap()[&id].messages.clone();
    assert!(rollup::est_tokens(&upstream_history(&msgs)) < st.config.rollup_tokens / 2, "low tokens: the 200k path would never fire");
    // (240 behind the cut, all the owner's: R1226-22 keeps the newest of his until the roll-up below covers them)
    assert_eq!(assemble(&st, &id, &msgs, Mode::Preview).1.fold_lines, 240 - OWNER_LINES_KEEP);
    assert!(digests_dropped_since_rollup(&msgs, 200));
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    // one summary call, over the dropped range only, with the digest note
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    let (sys, text) = (seen[0]["messages"][0]["content"].as_str().unwrap(), seen[0]["messages"][1]["content"].as_str().unwrap());
    assert!(sys.contains(rollup::DIGEST_NOTE), "{sys}");
    assert!(text.contains("[earlier turn] OWNER: item 0 =>") && text.contains("[earlier turn] OWNER: item 239 =>"), "{text}");
    assert!(!text.contains("item 240 =>"), "the kept lines stay verbatim, not in the summary");
    // stored in front of the kept lines
    let msgs = st.sessions.lock().unwrap()[&id].messages.clone();
    assert_eq!(last_compaction(&msgs), 240);
    assert!(is_compaction(&msgs[240]) && msgs[241]["info"]["summary"] == true, "the pair sits before item 240");
    assert!(message_text(&msgs[241]).contains("loki rebound on v1.2.0"));
    // the view MAIN gets now: the summary, the 20 kept lines, nothing dropped
    let (convo, dropped) = assemble(&st, &id, &msgs, Mode::Preview);
    assert_eq!(dropped.fold_lines, 0);
    assert_eq!((dropped.rollup_msgs, dropped.to), (240, 240), "the viewer counts the messages behind the roll-up");
    assert!(convo.iter().any(|m| m["content"].as_str().is_some_and(|c| c.contains("loki rebound on v1.2.0"))), "the summary is in context");
    assert!(convo.iter().any(|m| m["content"].as_str().is_some_and(|c| c.contains("[earlier turn] OWNER: item 259"))));
    assert!(!digests_dropped_since_rollup(&msgs, 200));
    // and not again right after
    rollup_after_reply(&st, &id, &tx).await;
    assert_eq!(mock.seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn few_dropped_lines_or_a_failing_summary_leave_the_history_alone() {
    // under the threshold (24 since R1219-8) dropped: nothing happens
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("stale-rollup-few", "omarchy", &url);
    let id = long_door(&st, 30); // 12 dropped
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    assert!(mock.seen.lock().unwrap().is_empty());
    assert_eq!(last_compaction(&st.sessions.lock().unwrap()[&id].messages), 0);
    // a dead upstream: the history is kept, and the next reply does not try again at once
    let dead = brain("stale-rollup-dead", "omarchy", "http://127.0.0.1:1");
    let id = long_door(&dead, 260);
    let before = dead.sessions.lock().unwrap()[&id].messages.len();
    rollup_after_reply(&dead, &id, &tx).await;
    assert_eq!(dead.sessions.lock().unwrap()[&id].messages.len(), before);
    assert!(!digest_rollup_cooled(&id), "the failed try holds the next one off");
    // a session that does not fold (a build child) is never rolled up this way
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("stale-rollup-nofold", "omarchy", &url);
    let id = crate::new_session(&st, "worker", None, Some("build"), None, None)["id"].as_str().unwrap().to_string();
    with_session(&st, &id, |s| s.messages = (0..260).map(|n| digest_msg(&id, n)).collect());
    rollup_after_reply(&st, &id, &tx).await;
    assert!(mock.seen.lock().unwrap().is_empty());
}

// ── 3. a blocked card goes stale at 12 h ────────────────────────────────────────────────────────

#[test]
fn a_blocked_card_reads_as_of_after_12_h_and_a_working_one_after_24() {
    let st = tree_state("sscl-blocked");
    let h = 3_600_000u64;
    let put = |id: &str, status: &str, age_h: u64| {
        let (k, mut s) = sess(id, id, None, json!({ "status": status, "headline": "Switch tonight impossible" }));
        s.info["time"]["updated"] = json!(now_ms() - age_h * h);
        st.sessions.lock().unwrap().insert(k, s);
    };
    put("b13", "blocked", 13);
    put("b11", "blocked", 11);
    put("w13", "working", 13);
    put("w25", "working", 25);
    let line = |id: &str| {
        let s = st.sessions.lock().unwrap();
        crate::tree::card_line(&st, id, &s[id], 0)
    };
    assert!(line("b13").contains(", blocked, as of ") && line("b13").contains(", 13h old]"), "{}", line("b13"));
    assert!(line("b11").contains(", blocked, 11h ago]"), "{}", line("b11"));
    assert!(line("w13").contains(", working, 13h ago]"), "a working card keeps 24 h: {}", line("w13"));
    assert!(line("w25").contains(", working, as of ") && line("w25").contains(", 25h old]"), "{}", line("w25"));
}

// ── 4. the clock speaks the owner's zone ────────────────────────────────────────────────────────

#[test]
fn the_clock_reads_local_time_with_its_zone_and_utc_after_it() {
    let at = civil_to_unix(2026, 12, 15, 21, 40, 0);
    // 12-15 20:40: "21:40 UTC" was a CET deadline labelled UTC — 21:40Z is 22:40 CET
    assert_eq!(clock_stamp_in(at, 3600, "CET"), "2026-12-15 22:40 CET (21:40Z)");
    assert_eq!(clock_stamp_in(civil_to_unix(2026, 7, 1, 22, 30, 0), 7200, "CEST"), "2026-07-02 00:30 CEST (22:30Z)", "past midnight, the date moves too");
    assert_eq!(clock_stamp_in(civil_to_unix(2026, 7, 1, 1, 30, 0), -5 * 3600, "EST"), "2026-06-30 20:30 EST (01:30Z)");
    assert_eq!(clock_stamp_in(at, 0, "UTC"), "2026-12-15 21:40 UTC", "in UTC the bracket would say it twice");
    assert_eq!(clock_stamp_in(at, 19_800, ""), "2026-12-16 03:10 +05:30 (21:40Z)", "a zone with no name still says its offset");
    // the header keeps its `[clock ` prefix (context.rs, station-hide.ts) and the rest of its tokens
    let h = clock_header(at, Some(at - 120), &[]);
    assert!(h.starts_with(&format!("[clock {}] [gap since last user turn 2m]", clock_stamp(at))), "{h}");
    assert!(h.contains("Z)]"), "UTC rides in the header: {h}");
}

/// The host path, under a real zone: the header and every `short_time` / `local_time` line (cards'
/// "as of", wakes, inbox) name the owner's zone. Runs in a child of this test binary with TZ set (the
/// zone is process-wide); the child is the next test, a no-op unless asked.
#[test]
fn a_host_in_europe_zurich_prints_cet_and_cest() {
    if std::env::var("YGG_TZ_PROBE").is_ok() {
        let winter = civil_to_unix(2026, 12, 15, 21, 40, 0);
        assert_eq!(clock_stamp(winter), "2026-12-15 22:40 CET (21:40Z)");
        let summer = civil_to_unix(2026, 7, 1, 12, 0, 0);
        assert_eq!(clock_stamp(summer), "2026-07-01 14:00 CEST (12:00Z)");
        assert_eq!(provider::local_time(winter as u64 * 1000), "2026-12-15 22:40 CET");
        assert!(clock_header(winter, None, &[]).starts_with("[clock 2026-12-15 22:40 CET (21:40Z)]"));
        // the zone-less "today" form of short_time keeps its zone too
        let now = now_ms();
        let s = usage::short_time(now);
        assert!(s.ends_with("CET") || s.ends_with("CEST"), "{s}");
        return;
    }
    if !std::path::Path::new("/usr/share/zoneinfo/Europe/Zurich").exists() {
        eprintln!("no tzdata on this host: the zone probe is skipped");
        return;
    }
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "stale_state_clock_tests::a_host_in_europe_zurich_prints_cet_and_cest", "--nocapture", "--test-threads=1"])
        .env("TZ", "Europe/Zurich")
        .env("YGG_TZ_PROBE", "1")
        .output()
        .unwrap();
    assert!(out.status.success(), "{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}
