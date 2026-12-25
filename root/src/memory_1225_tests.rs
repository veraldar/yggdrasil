//! 12-25 evaluation (R1225-21, -23, -24, -25): MAIN's memory, its owner window and its run slot.
//! (21) a "MAIN itself — remember: …" item closed on its id alone (`ledger::remembered`): any fact that named
//!      the id closed it, whatever the fact said. 12-24 07:51 #514 put "R1224-21 … was asked once" on the subject
//!      R1224-31 had to record as "R1223-21 … never asked". The fact must carry the item's words — and the
//!      route ids the item names — before the item closes; when it does not, the tool's answer says so.
//! (23) `collapse_stale_owner` cut a lead's queued correction to 160 characters; (24) a roll-up held the run slot
//!      while the owner's question waited; (25) a session's send ran before the owner's later question.

use serde_json::{Value, json};

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger;

const ROUTE_1224: &str = "ROUTE — what MAIN should pass on (one line each, most urgent first):\n\
1. [R1224-31] MAIN itself — remember: R1223-21 was marked asked 12-23 07:46 by a loose word match, never asked; never answer it yourself — librarian_remember\n\
2. [R1224-32] MAIN itself — remember: early speech waits for the owner's own words (put 12-24 01:40, 07:00); the 01:33 \"owner's build go\" was MAIN's — librarian_remember\n\n\
The rest of the report.";

fn report(body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Coordinator evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false })
}

fn filed(m: &Scripted, main: &str) -> Vec<ledger::Item> {
    let ev = report(ROUTE_1224);
    with_session(&m.st, main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, main, &ev);
    ledger::items(&m.st, main)
}

fn state(m: &Scripted, main: &str, id: &str) -> String {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap().state
}

#[tokio::test]
async fn a_remember_item_closes_only_on_a_fact_that_carries_its_words() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let items = filed(&m, &main);
    let (asked, speech) = (items[0].id.clone(), items[1].id.clone());
    assert_eq!(items[0].kind, "MAIN itself");
    // #514's reading under R1224-31's id: another route id, "asked once" — not the item's fact
    let wrong = json!({ "topic": "coordinator rules 2026-12-24", "fact": format!("{asked}: R1224-21 (a deploy of new work the owner already said yes to) was put to him 12-23 07:46; do not answer it for him.") });
    let note = ledger::remembered(&m.st, &main, &wrong);
    assert_eq!(state(&m, &main, &asked), "open", "a fact that names the id but not the item's words closes nothing");
    let note = note.expect("the answer says why the item is still open");
    assert!(note.contains(&asked) && note.contains("R1223-21"), "{note}");
    // the id alone, no words
    assert!(ledger::remembered(&m.st, &main, &json!({ "topic": "x", "fact": format!("{asked}: done") })).is_some());
    assert_eq!(state(&m, &main, &asked), "open");
    // #512: the item's words and the route id it names — closed
    let right = json!({ "topic": "coordinator rules 2026-12-24", "fact": format!("{asked}: R1223-21 (deploy needs a second owner yes) was marked \"asked\" 12-23 07:46 on a loose word match and never actually asked; never answer it for the owner — ask him plainly.") });
    assert!(ledger::remembered(&m.st, &main, &right).is_none());
    assert_eq!(state(&m, &main, &asked), "closed");
    // the live #512 wording for R1224-32 (paraphrased times, "early-start") still closes its item
    let f512 = json!({ "topic": "coordinator rules 2026-12-24", "fact": format!("{speech}: early-start speech waits for the owner's own words (asked 12-24 01:40 and 07:00, no answer yet); the 01:33 \"owner's build go\" was MAIN's own words, not his.") });
    assert!(ledger::remembered(&m.st, &main, &f512).is_none());
    assert_eq!(state(&m, &main, &speech), "closed");
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1225-23: the owner fold ────────────────────────────────────────────────────────────────────────

/// 12-24 13:13–13:20, #8754–#8759, as stored. Times in ms from 13:13:22.
const LEAD_8756: &str = "On the owner's 13:13:22 line \"lead shoyld stay lomguer than other sessions\": in his log it comes right after \"where is iot lead?\" (13:08) and \"I dont see it in the sesion list\" (13:10). So my reading is about the session LIST: lead sessions should stay visible there longer than the other sessions. It is not a rule about how long a lead keeps working. Please pass that reading there.";

fn msg(id: &str, role: &str, text: &str, at: u64, parent: Option<&str>, from: Option<&str>) -> Value {
    let mut m = make_message("main", role, vec![text_part(text)]);
    m["info"]["id"] = json!(id);
    m["info"]["time"]["created"] = json!(at);
    if role == "assistant" {
        m["info"]["time"]["completed"] = json!(at + 1_000);
    }
    if let Some(p) = parent {
        m["info"]["parentID"] = json!(p);
    }
    if let Some(t) = from {
        m["info"]["meta"]["from"] = json!({ "session": format!("ses_{t}"), "title": t });
    }
    m
}

fn the_hour(t0: u64) -> Vec<Value> {
    vec![
        msg("m8752", "user", "where is iot lead?", t0 - 260_000, None, None),
        msg("m8753", "assistant", "The IoT lead is here on this root.", t0 - 250_000, Some("m8752"), None),
        msg("m8754", "user", "lead shoyld stay lomguer than other sessions", t0, None, None),
        msg("m8755", "assistant", "Recorded and on its way to both leads.", t0 + 1_000, Some("m8754"), None),
        msg("m8756", "user", LEAD_8756, t0 + 73_000, None, Some("Skin app-map")),
        msg("m8757", "user", "what consition should a leave not be in list anymore you think?", t0 + 82_000, None, None),
        msg("m8758", "user", "Session list root cause: the 50-row cap.", t0 + 153_000, None, Some("Settings storyboard redo opus")),
    ]
}

#[test]
fn an_unanswered_session_correction_is_never_cut_to_160_characters() {
    let t0 = 1_798_114_402_000u64;
    let mut msgs = the_hour(t0);
    collapse_stale_owner(&mut msgs);
    // base: #8756 froze to "[earlier turn] On the owner's 13:13:22 line … => (no reply recorded)" before its turn ran
    assert!(msgs[4]["info"]["meta"]["digest"].is_null(), "the lead's correction stays whole: {}", msgs[4]["info"]["meta"]["digest"]);
    let up = upstream_history(&msgs);
    assert!(up.iter().any(|m| m["content"].as_str().is_some_and(|c| c.contains("So my reading is about the session LIST"))), "{up:?}");
    // the owner's two newest lines are kept as well (session messages do not push them out)
    assert!(msgs[2]["info"]["meta"]["digest"].is_null() && msgs[5]["info"]["meta"]["digest"].is_null());
    // the turn for #8756 runs (its reply stored after #8758), then for #8757; two more owner lines come
    msgs.push(msg("m8759", "assistant", "Passed the lead's reading on.", t0 + 389_000, Some("m8756"), None));
    msgs.push(msg("m8760", "user", "conditions for a lead not in list ? what do you think?", t0 + 389_900, None, None));
    msgs.push(msg("m8761", "assistant", "A lead leaves the list only when you pause it.", t0 + 715_000, Some("m8757"), None));
    msgs.push(msg("m8762", "assistant", "The cap is 25 by role tier.", t0 + 889_000, Some("m8758"), None));
    msgs.push(msg("m8763", "assistant", "Same answer as above.", t0 + 917_000, Some("m8760"), None));
    msgs.push(msg("m8764", "user", "ok", t0 + 2_000_000, None, None));
    msgs.push(msg("m8765", "assistant", "Noted.", t0 + 2_001_000, Some("m8764"), None));
    collapse_stale_owner(&mut msgs);
    // answered now: it folds, with ITS reply (by parentID), not the one stored right after it
    let d = msgs[4]["info"]["meta"]["digest"].as_str().expect("answered and aged: folded").to_string();
    assert!(d.ends_with("=> Passed the lead's reading on."), "{d}");
    let d = msgs[6]["info"]["meta"]["digest"].as_str().expect("folded").to_string();
    assert!(d.ends_with("=> The cap is 25 by role tier."), "{d}");
}

#[test]
fn session_messages_do_not_count_in_the_owner_window_and_a_dead_ask_still_folds() {
    let t0 = 1_798_114_402_000u64;
    // owner, owner, then two answered session reports: base folded both owner lines
    let mut msgs = vec![
        msg("a", "user", "first owner line", t0, None, None),
        msg("ra", "assistant", "one", t0 + 1, Some("a"), None),
        msg("b", "user", "second owner line", t0 + 10, None, None),
        msg("rb", "assistant", "two", t0 + 11, Some("b"), None),
        msg("s1", "user", "report one", t0 + 20, None, Some("Lead A")),
        msg("rs1", "assistant", "ok one", t0 + 21, Some("s1"), None),
        msg("s2", "user", "report two", t0 + 30, None, Some("Lead B")),
        msg("rs2", "assistant", "ok two", t0 + 31, Some("s2"), None),
    ];
    collapse_stale_owner(&mut msgs);
    assert!(msgs[0]["info"]["meta"]["digest"].is_null() && msgs[2]["info"]["meta"]["digest"].is_null(), "his two newest lines stay whole");
    // the window is bounded: eight session reports after his lines — the oldest answered ones fold
    for n in 0..8u64 {
        msgs.push(msg(&format!("x{n}"), "user", &format!("report x{n}"), t0 + 100 + n * 10, None, Some("Lead C")));
        msgs.push(msg(&format!("rx{n}"), "assistant", "ok", t0 + 101 + n * 10, Some(&format!("x{n}")), None));
    }
    collapse_stale_owner(&mut msgs);
    let whole = msgs.iter().filter(|m| m["info"]["role"] == "user" && m["info"]["meta"]["digest"].is_null()).count();
    assert_eq!(whole, 6, "OWNER_CLASS_KEEP_MAX");
    // a message no turn ever answered folds once it is an hour old (a failed turn does not pin it forever)
    let mut msgs = vec![
        msg("old", "user", "lost question", t0, None, None),
        msg("n1", "user", "next", t0 + 3_700_000, None, None),
        msg("rn1", "assistant", "ok", t0 + 3_700_001, Some("n1"), None),
        msg("n2", "user", "and next", t0 + 3_800_000, None, None),
        msg("rn2", "assistant", "ok", t0 + 3_800_001, Some("n2"), None),
    ];
    collapse_stale_owner(&mut msgs);
    assert!(msgs[0]["info"]["meta"]["digest"].as_str().is_some_and(|d| d.ends_with("(no reply recorded)")));
}

/// With R1225-25 the owner's later lines run first: a lead's send still waits while his are answered, and it must
/// not fold while it waits (an answered LATER message is no sign it was skipped).
#[test]
fn a_session_send_waiting_behind_the_owner_s_turns_stays_whole() {
    let t0 = 1_798_114_402_000u64;
    let mut msgs = vec![
        msg("s", "user", LEAD_8756, t0, None, Some("Skin app-map")),
        msg("o1", "user", "what consition should a leave not be in list anymore you think?", t0 + 9_000, None, None),
        msg("r1", "assistant", "Only when you pause it.", t0 + 60_000, Some("o1"), None),
        msg("o2", "user", "ok", t0 + 120_000, None, None),
        msg("r2", "assistant", "Noted.", t0 + 121_000, Some("o2"), None),
        msg("o3", "user", "and the iot lead?", t0 + 180_000, None, None),
        msg("r3", "assistant", "It stays.", t0 + 181_000, Some("o3"), None),
    ];
    collapse_stale_owner(&mut msgs);
    assert!(msgs[0]["info"]["meta"]["digest"].is_null(), "the lead's send is still queued: {}", msgs[0]["info"]["meta"]["digest"]);
    assert!(msgs[1]["info"]["meta"]["digest"].is_string(), "his answered, aged line folds as before");
}

// ── R1225-25: a session's send waits behind the owner ───────────────────────────────────────────────

fn owner_turn(text: &str) -> Turn {
    Turn { parts: vec![text_part(text)], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: None, digest_hint: None }
}

async fn gated(g: std::sync::Arc<gate::RunGate>, t: gate::Ticket, name: &'static str, log: Arc<Mutex<Vec<&'static str>>>, ms: u64) {
    match g.admit(&t).await {
        gate::Admit::Go(mut p) => {
            log.lock().unwrap().push(name);
            tokio::time::sleep(Duration::from_millis(ms)).await;
            p.finish(&Ok(json!({ "by": name })));
        }
        gate::Admit::Coalesced(rx) => {
            let _ = rx.await;
        }
    }
}

/// 12-24: #8755 ran (13:13:23–13:14:17); the Skin app-map lead's send #8756 came at 13:14:35, the owner's
/// question #8757 at 13:14:44. Base ran them first come first served: the lead's turn (5 m 25 s), then his.
#[tokio::test]
async fn the_owner_s_message_runs_before_a_session_s_send_that_came_first() {
    let g: std::sync::Arc<gate::RunGate> = std::sync::Arc::default();
    let log: Arc<Mutex<Vec<&'static str>>> = Arc::default();
    let t = g.ticket_as(gate::Class::Owner);
    let running = tokio::spawn(gated(g.clone(), t, "#8755", log.clone(), 120));
    tokio::time::sleep(Duration::from_millis(20)).await;
    let t = g.ticket_as(gate::Class::Auto);
    let report = tokio::spawn(gated(g.clone(), t, "report", log.clone(), 10));
    tokio::time::sleep(Duration::from_millis(20)).await;
    let t = g.ticket_as(gate::Class::Session);
    let lead = tokio::spawn(gated(g.clone(), t, "#8756 lead", log.clone(), 10));
    tokio::time::sleep(Duration::from_millis(20)).await;
    let t = g.ticket_as(gate::Class::Owner);
    let owner = tokio::spawn(gated(g.clone(), t, "#8757 owner", log.clone(), 10));
    for h in [running, report, lead, owner] {
        tokio::time::timeout(Duration::from_secs(5), h).await.expect("no deadlock").unwrap();
    }
    assert_eq!(*log.lock().unwrap(), vec!["#8755", "#8757 owner", "#8756 lead", "report"]);
}

/// The class comes from the turn: a `meta.from` send to MAIN (session_send) queues behind his message, end to end.
#[tokio::test]
async fn a_session_send_to_main_queues_behind_the_owner_end_to_end() {
    let (url, mock) = crate::switch::tests::mock_upstream("ok").await;
    let st = crate::switch::tests::brain("r1225-classes", "omarchy", &url);
    let main = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    *mock.delay_ms.lock().unwrap() = 400;
    let Ok((_, _, first)) = submit(&st, &main, owner_turn("lead shoyld stay lomguer than other sessions")) else { panic!() };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut lead = owner_turn("my reading is about the session LIST");
    lead.from = Some(json!({ "session": "ses_skin", "title": "Skin app-map" }));
    let Ok((_, _, from_lead)) = submit(&st, &main, lead) else { panic!() };
    tokio::time::sleep(Duration::from_millis(50)).await;
    let Ok((_, _, his)) = submit(&st, &main, owner_turn("what consition should a leave not be in list anymore you think?")) else { panic!() };
    let mut ends = Vec::new();
    for (name, rx) in [("first", first), ("lead", from_lead), ("owner", his)] {
        let r = tokio::time::timeout(Duration::from_secs(20), rx).await.expect(name).unwrap().expect(name);
        ends.push((r["info"]["time"]["completed"].as_u64().unwrap_or(0), name));
    }
    ends.sort();
    assert_eq!(ends.iter().map(|e| e.1).collect::<Vec<_>>(), vec!["first", "owner", "lead"], "{ends:?}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

// ── R1225-24: the roll-up and the run slot ──────────────────────────────────────────────────────────

/// A MAIN with 36 digested exchanges: over the dropped-lines threshold, so the reply's roll-up runs.
fn main_with_digests(st: &AppState) -> String {
    let id = crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    with_session(st, &id, |s| {
        for n in 0..36u64 {
            let mut m = make_message(&id, "user", vec![text_part(&format!("question {n}"))]);
            m["info"]["time"]["created"] = json!(1_700_000_000_000u64 + n * 60_000);
            m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
            s.messages.push(m);
        }
    });
    id
}

/// 12-24 13:14:17–13:19:50: MAIN's reply was out, then `rollup_after_reply` summarized on qwen4 for 5 m 34 s
/// inside the run slot; the owner's question #8757 (13:14:44) waited 632,867 ms. Here the summary call takes
/// 3 s: the owner's next message must not wait for it (base: queue ≈ 3 s).
#[tokio::test]
async fn a_roll_up_never_holds_the_owner_s_next_message() {
    let (url, mock) = crate::switch::tests::mock_upstream("all quiet").await;
    let st = crate::switch::tests::brain("r1225-rollup-slot", "omarchy", &url);
    let id = main_with_digests(&st);
    let Ok((_, _, first)) = submit(&st, &id, owner_turn("what is up now?")) else { panic!("submit refused") };
    tokio::time::timeout(Duration::from_secs(10), first).await.expect("first turn").unwrap().expect("first reply");
    // the reply is out; the roll-up's summary call now hangs 3 s
    *mock.delay_ms.lock().unwrap() = 3_000;
    let rolling = || mock.seen.lock().unwrap().iter().any(|b| b["messages"][0]["content"].as_str().is_some_and(|c| c.starts_with("[yggdrasil roll-up]")));
    for _ in 0..150 {
        if rolling() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(rolling(), "the roll-up's summary call started");
    let Ok((_, _, second)) = submit(&st, &id, owner_turn("conditions for a lead not in list ? what do you think?")) else { panic!("submit refused") };
    let reply = tokio::time::timeout(Duration::from_secs(15), second).await.expect("second turn").unwrap().expect("second reply");
    let queue = reply["info"]["time"]["latency"]["queue_ms"].as_u64().expect("queue_ms");
    assert!(queue < 1_000, "the owner's message waited {queue} ms behind a roll-up");
    // the stopped roll-up stored nothing; the next turn may roll up (its cooldown was not spent)
    assert!(!st.sessions.lock().unwrap()[&id].messages.iter().any(is_compaction), "a stopped roll-up leaves no half summary");
    // the stopped digest roll-up did not spend its 30 min cooldown: the second reply rolls up again
    let rollups = || mock.seen.lock().unwrap().iter().filter(|b| b["messages"][0]["content"].as_str().is_some_and(|c| c.starts_with("[yggdrasil roll-up]"))).count();
    for _ in 0..150 {
        if rollups() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(rollups(), 2, "the next turn rolled up");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

#[tokio::test]
async fn owner_waiting_wakes_for_a_waiting_message_never_for_a_report() {
    let g: std::sync::Arc<gate::RunGate> = std::sync::Arc::default();
    let running = g.ticket(false);
    let w = tokio::spawn({
        let g = g.clone();
        async move { g.owner_waiting(gate::Class::Owner).await }
    });
    tokio::time::sleep(Duration::from_millis(50)).await;
    let report = g.ticket(true);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!w.is_finished(), "a queued report does not stop the roll-up");
    let owner = g.ticket(false);
    tokio::time::timeout(Duration::from_secs(1), w).await.expect("woke").unwrap();
    drop((running, report, owner));
}
