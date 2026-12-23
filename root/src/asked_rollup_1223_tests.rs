//! R1223-17 / R1223-18 / R1223-19 (evaluation 12-23, research ses_ecbb867e): the 12-22 08:40 roll-up
//! (#8532) said hub's brain.env was "restored from `.bak-20261221-200318`" — the fixer wrote "I didn't
//! put the backup back" (#8495) — and its "Waiting on the owner" list held R1220-1 (the z.ai plan, which
//! the owner settled 12-20 20:19: "remove z ai from roles …") and R1219-2 (Wi-Fi, asked 12-19).
//! - R1223-17: an Owner's call closed "asked" never closed again: no answer of the owner's reached it,
//!   and no age took it off the roll-up's list.
//! - R1223-18: a station turn reaches the roll-up as its digest, where a done report keeps ~90 chars.
//! - R1223-19: the asked list was "open until an OWNER: line answers it" beside "Waiting on the owner:
//!   none", and the roll-up headed those asks "Waiting on the owner".

use super::claim_guard_tests::{says, scripted};
use super::*;
use crate::ledger;
use crate::switch::tests::{brain, mock_upstream};

const R1220_1: &str = "z.ai has no coding plan since 12-19 ~20:30; MAIN and 5 joined roots are down: renew the plan, or put in another key?";
const R1219_2: &str = "Wi-Fi dropped 12-17 06:09 (DFS switch): move omarchy to Ethernet, or the router's 5 GHz to channels 36–48?";

fn route_report(from: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing",
        "body": format!("ROUTE — final:\n1. Owner's call — {R1220_1} — the owner, asked once\n2. Owner's call — {R1219_2} — the owner, asked once\n"),
        "delivered": false })
}

fn by_text(st: &AppState, main: &str, text: &str) -> ledger::Item {
    ledger::items(st, main).into_iter().find(|i| i.text == text).unwrap_or_else(|| panic!("no item {text}"))
}

fn how(i: &ledger::Item) -> (String, String) {
    (i.state.clone(), i.closed_by.as_ref().map(|c| c.how.clone()).unwrap_or_default())
}

/// Moves an item's close back in time, in the ledger file (the brain reads it fresh each time).
fn age_close(st: &AppState, main: &str, id: &str, ms: u64) {
    let p = st.data_dir.join("route-ledger.json");
    let mut book: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
    for i in book[main]["items"].as_array_mut().unwrap() {
        if i["id"] == id {
            let at = i["closed_by"]["at"].as_u64().unwrap();
            i["closed_by"]["at"] = json!(at - ms);
        }
    }
    std::fs::write(&p, serde_json::to_string_pretty(&book).unwrap()).unwrap();
}

/// The part of the roll-up's owner list that starts at `head` and ends at the next list.
fn part<'a>(note: &'a str, head: &str) -> &'a str {
    let from = note.find(head).unwrap_or_else(|| panic!("no {head:?} in {note}"));
    note[from..].split('\n').next().unwrap()
}

/// R1223-17. Both calls are put to the owner. The owner's own words answer the Wi-Fi one: it closes as
/// answered. A session's message with the same words answers nothing. The z.ai one (the owner's real
/// 12-20 answer, "remove z aifrom roles …", shares no word with it) is still "asked" a day later — and
/// then leaves the roll-up's "put to the owner" list: it is no longer waiting for an answer.
#[tokio::test]
async fn an_asked_owners_call_closes_when_the_owner_answers_and_leaves_the_list_after_a_day() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation", "build", Some(&main));
    let ev = route_report(&eval);
    with_session(&m.st, &main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, &main, &ev);
    // MAIN puts both to the owner
    m.set(vec![says("Two calls are yours. z.ai has no coding plan: renew the plan, or put in another key? And the Wi-Fi dropped on a DFS switch: move omarchy to Ethernet, or the router to channels 36–48?")]);
    tree::schedule_wake(&m.st, &main, 10);
    for _ in 0..200 {
        if ledger::items(&m.st, &main).iter().all(|i| i.closed_by.as_ref().is_some_and(|c| c.how == "asked")) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let (zai, wifi) = (by_text(&m.st, &main, R1220_1), by_text(&m.st, &main, R1219_2));
    assert_eq!(how(&zai), ("closed".into(), "asked".into()));
    assert_eq!(how(&wifi), ("closed".into(), "asked".into()));
    // a session's message with the owner's words is not the owner's answer
    let note = Turn { parts: vec![text_part("The owner will move omarchy to Ethernet, I think.")], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: Some(json!({ "session": eval, "title": "Coordinator evaluation" })), digest_hint: None };
    m.set(vec![says("Noted.")]);
    let Ok((_, _, done)) = submit(&m.st, &main, note) else { panic!("refused") };
    done.await.unwrap().unwrap();
    assert_eq!(how(&by_text(&m.st, &main, R1219_2)).1, "asked", "a session's words answer nothing");
    // the owner answers the Wi-Fi call in their own words
    m.set(vec![says("Done: omarchy goes on the cable.")]);
    m.turn(&main, "move omarchy to ethernet, i plugged the cable").await;
    let wifi = by_text(&m.st, &main, R1219_2);
    assert_eq!(how(&wifi), ("closed".into(), "answered".into()), "{wifi:?}");
    assert!(wifi.closed_by.as_ref().unwrap().reason.as_deref().unwrap_or_default().contains("move omarchy to ethernet"), "{wifi:?}");
    // the owner's real z.ai answer shares no word with the call: it stays asked
    m.set(vec![says("Relayed: z.ai comes out of the role wiring.")]);
    m.turn(&main, "https://omarchy.tail5435b1.ts.net:8447/session/main?id=x msg_90b65c89 remove z aifrom roles and coordinator is on olmx qwen4").await;
    assert_eq!(how(&by_text(&m.st, &main, R1220_1)).1, "asked");
    // asked an hour ago: still on the "put to the owner" list; the answered one is done
    let has = |v: &[String], id: &str| v.iter().any(|l| l.starts_with(&format!("{id} ")));
    let (waiting, _, asked, done) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(has(&asked, &zai.id) && !has(&asked, &wifi.id), "{asked:?}");
    assert!(done.iter().any(|l| l.starts_with(&format!("{} ", wifi.id)) && l.contains("answered")), "{done:?}");
    assert!(waiting.is_empty(), "{waiting:?}");
    // asked 25 hours ago (R1220-1 was asked 12-20 09:57, the roll-up ran 12-22 08:40): history now
    age_close(&m.st, &main, &zai.id, 25 * 3_600_000);
    let (waiting, _, asked, done) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(!has(&asked, &zai.id), "an ask with no answer in a day is not waiting: {asked:?}");
    assert!(!has(&waiting, &zai.id), "{waiting:?}");
    assert!(done.iter().any(|l| l.starts_with(&format!("{} ", zai.id)) && l.contains("not waiting")), "{done:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// #8495, as the wake carried it to MAIN (shortened after the cut point that matters).
const WAKE_8495: &str = concat!(
    "[inbox] Reports from your sessions since the user last heard from you:\n",
    "- \"Restore hub brain.env over ssh\" (done): Fixed R1222-41: the hub brain has stayed up since 07:49 with the same PID and no restarts. One thing I did differently: I didn't put the bac… (id=ses_4239bca5643a450991499de714f9181c)\n",
    "  state: Fixed R1222-41: the hub brain has stayed up since 07:49 with the same PID and no restarts. One thing I did differently: I didn't put the backup back, because it points the brain at z.ai, which is dead. Instead I pointed the upstream lines at oMLX, which is what the fixer was trying to do. **Root cause:** on 12-21 20:03 a fixer turned all six `YGG_UPSTREAM_*` lines…\n",
    "  report (cut: first 1000 + last 500 of 2860 chars — session_read id=ses_4239bca5643a450991499de714f9181c for the rest): Fixed R1222-41: the hub brain has stayed up since 07:49 with the same PID and no restarts. One thing I did differently: I didn't put the backup back, because it points the brain at z.ai, which is dead. Instead I pointed the upstream lines at oMLX, which is what the fixer was trying to do. **Root cause:** on 12-21 20:03 a fixer turned all six `YGG_UPSTREAM_*` lines in hub's `~/.local/share/yggdrasil-root/brain.env` into comments and added `YGG_PROVIDERS=…/providers.json`. **Change (the file and the restart only):** - I saved the broken file as `brain.env.bak-20261222-crashloop`. […] I left it alone, as told.\n",
    "Finished or failed work, or a session's new question above, is what the user is waiting for: tell them now — the result and its evidence, or the question with the session's suggestion, in one to four sentences.",
);

/// #8495's digest, byte for byte as the live brain froze it.
const DIGEST_8495: &str = "[station turn] reports: \"Restore hub brain.env over ssh\" (done): Fixed R1222-41: the hub brain has stayed up since 07:49 with the same PID and no restarts.…… => → **Restore hub brain.env** is done: the hub brain had been crash-looping (launchd restarting it 4,215 times, exit code 2) because a fixer on 12-21 20:03 commen…";

fn at(n: usize) -> i64 {
    1_700_000_000_000i64 + n as i64 * 60_000
}

/// R1223-18, end to end: the roll-up over dropped lines reads the fixer's report as written, not only
/// the digest's first sentence; what goes to MAIN's own context is unchanged (no private key, the same
/// digest line).
#[tokio::test]
async fn the_roll_up_reads_a_done_report_whole_not_its_one_sentence_digest() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-report", "omarchy", &url);
    let id = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    with_session(&st, &id, |s| {
        for n in 0..36 {
            let mut m = make_message(&id, "user", vec![text_part(&format!("question {n}"))]);
            m["info"]["time"]["created"] = json!(at(n));
            if n == 5 {
                m = make_message(&id, "user", vec![text_part(WAKE_8495)]);
                m["info"]["time"]["created"] = json!(at(n));
                m["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["evt_40ed2fe7"],
                    "digest_hint": "\"Restore hub brain.env over ssh\" (done): Fixed R1222-41: the hub brain has stayed up since 07:49 with the same PID and no restarts.……",
                    "digest": DIGEST_8495 });
            } else {
                m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
            }
            s.messages.push(m);
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    // MAIN's own context: the digest line only, no private key
    let msgs = st.sessions.lock().unwrap().get(&id).unwrap().messages.clone();
    let h = upstream_history(&msgs);
    let line = h.iter().find(|u| u["content"].as_str().is_some_and(|c| c.contains("Restore hub brain.env"))).unwrap();
    assert!(line.get("_report").is_none(), "MAIN's context is unchanged: {line}");
    assert!(!line["content"].as_str().unwrap().contains("put the backup back"));
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    let text = seen[0]["messages"][1]["content"].as_str().unwrap();
    assert!(text.contains("[station turn] SESSION: reports: \"Restore hub brain.env over ssh\" (done)"), "{text}");
    // the sentence the digest cut off, in the fixer's words
    assert!(text.contains("I didn't put the backup back, because it points the brain at z.ai"), "{text}");
    assert!(text.contains("\"Restore hub brain.env over ssh\" (done): Fixed R1222-41"), "{text}");
    assert!(text.contains("SESSION reports as written"), "{text}");
    // the cut marker of the wake is not taken for the report
    assert!(!text.contains("session_read id=ses_4239bca5643a450991499de714f9181c for the rest): Fixed"), "{text}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// R1223-18: a station turn whose wake carried no report (a working note) stays its digest only, and
/// a wake's cut marker is never taken for the report.
#[test]
fn a_wake_without_a_report_adds_nothing_to_the_roll_up() {
    let mut m = make_message("s", "user", vec![text_part("[inbox] Reports from your sessions since the user last heard from you:\n- \"lead\" (working): building (id=ses_l)\n  state: building\n")]);
    m["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["e"], "digest": "[station turn] reports: \"lead\" (working): building => ok" });
    let stored = vec![m];
    let mut h = upstream_history(&stored);
    add_wake_reports(&mut h, &stored);
    assert!(h[0].get("_report").is_none(), "{h:?}");
    assert_eq!(wake_reports(WAKE_8495).lines().count(), 1);
    assert!(wake_reports(WAKE_8495).starts_with("\"Restore hub brain.env over ssh\" (done): Fixed R1222-41:"), "{}", wake_reports(WAKE_8495));
}

/// R1223-19, end to end: at 14:19 nothing waited on the owner, the ledger held only asks already put
/// to the owner, and the roll-up headed them "Waiting on the owner". The roll-up's system text now
/// says that nothing waits and that the asked ones are not waiting.
#[tokio::test]
async fn the_roll_up_never_calls_an_asked_item_waiting_when_nothing_waits() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-asked", "omarchy", &url);
    let id = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let ev = route_report("ses_eval");
    ledger::on_report(&st, &id, &ev);
    let items = ledger::items(&st, &id);
    assert_eq!(items.len(), 2);
    // MAIN's turn carried both and its reply put both to the owner
    ledger::carried(&st, &id, &[ev["id"].as_str().unwrap().to_string()], "msg_turn");
    ledger::turn_ended(&st, &id, "msg_turn", "z.ai has no coding plan: renew the plan, or put in another key? Wi-Fi dropped on a DFS switch: move omarchy to Ethernet, or the router to channels 36–48?");
    assert!(ledger::items(&st, &id).iter().all(|i| how(i) == ("closed".into(), "asked".into())), "{:?}", ledger::items(&st, &id));
    with_session(&st, &id, |s| {
        for n in 0..36 {
            let mut m = make_message(&id, "user", vec![text_part(&format!("question {n}"))]);
            m["info"]["time"]["created"] = json!(at(n));
            m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
            s.messages.push(m);
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    let sys = seen[0]["messages"][0]["content"].as_str().unwrap();
    // nothing waits, in words
    let waiting = part(sys, "Waiting on the owner:");
    assert!(waiting.contains("Nothing waits on the owner") && waiting.contains("\"Waiting on the owner: nothing\""), "{sys}");
    for i in &items {
        assert!(!waiting.contains(&i.id), "{sys}");
        // each ask sits on a list that says it is not waiting, and is never called open
        let asked = part(sys, "Already put to the owner");
        assert!(asked.contains(&i.id) && asked.contains("NOT waiting on the owner"), "{sys}");
    }
    assert!(!sys.contains("open until an OWNER: line answers it"), "an ask is not open: {sys}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
