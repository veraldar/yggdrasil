//! 01-01 23:19: the roll-up of MAIN listed eleven questions as waiting on the owner that he had answered; the request
//! named the three that did wait, and the model copied the rest from the roll-up before. The list is the brain's to write
//! now (`rollup::waiting_block`) and the model's goes (`rollup::without_waiting`). Every sentence here is made up.

use super::*;
use crate::switch::tests::{brain, mock_upstream};

const OVEN: &str = "the small oven on the bakery floor: keep it, or sell it to the mill?";
const SIGN: &str = "the painted street sign: green letters, or blue ones on white?";

fn a_main(st: &AppState) -> String {
    let id = new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    exchanges(st, &id, 36);
    id
}

/// `n` folded exchanges and a finished last turn.
fn exchanges(st: &AppState, id: &str, n: usize) {
    with_session(st, id, |s| {
        for k in 0..n {
            let mut m = make_message(id, "user", vec![text_part(&format!("question {k}"))]);
            m["info"]["meta"] = json!({ "key": new_id("k"), "digest": format!("[earlier turn] item {k} => answer {k}") });
            s.messages.push(m);
        }
        s.messages.push(make_message(id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
}

/// Both questions in the ledger, put to the owner. Returns their ids.
fn two_questions(st: &AppState, id: &str) -> (String, String) {
    let ev = json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Bakery evaluation", "profile": "review", "status": "done",
        "headline": "delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "delivered": false,
        "body": format!("ROUTE — final:\n1. Owner's call — {OVEN} — the owner, asked once\n2. Owner's call — {SIGN} — the owner, asked once\n") });
    ledger::on_report(st, id, &ev);
    // MAIN's turn carried both, and its reply put both to the owner
    ledger::carried(st, id, &[ev["id"].as_str().unwrap().to_string()], "msg_turn");
    ledger::turn_ended(st, id, "msg_turn", &format!("Two for you: {OVEN} And {SIGN}"));
    let of = |t: &str| ledger::items(st, id).into_iter().find(|i| i.text == t).unwrap_or_else(|| panic!("no item {t}")).id;
    (of(OVEN), of(SIGN))
}

fn stored(st: &AppState, id: &str) -> String {
    st.sessions.lock().unwrap()[id].messages.iter().filter(|m| m["info"]["summary"] == true).map(message_text).next_back().expect("a roll-up")
}

/// The owner answered one of two questions; the model lists both as waiting, as the roll-up before did. What is stored
/// names the open one, once, and the rest of the summary is whole; the next request holds no list of before. When he
/// answers the other too, the next roll-up says nothing waits. BASE: the answered one is there, in both.
#[tokio::test]
async fn an_answered_question_is_not_copied_on_as_waiting() {
    let (url, mock) = mock_upstream("").await;
    let st = brain("roll-waiting", "omarchy", &url);
    let id = a_main(&st);
    let (oven, sign) = two_questions(&st, &id);
    let he_says = |t: &str| {
        let mut m = make_message(&id, "user", vec![text_part(t)]);
        m["info"]["time"]["created"] = json!(now_ms() + 1);
        m["info"]["meta"] = json!({ "key": new_id("k"), "digest": format!("[earlier turn] {t} => noted") });
        with_session(&st, &id, |s| {
            let at = s.messages.len() - 2;
            s.messages.insert(at, m)
        });
    };
    he_says("Keep the small oven please.");
    ledger::answered(&st, &id, &oven, "Keep the small oven please.").expect("recorded");
    let model = format!("## Bakery\nThe floor is dry.\n\n## Waiting on the owner (only his own words answer; never ask again)\n- Whether the cellar is to be painted.\n- {oven} (the small oven) — asked 12-20 14:15.\n- {sign} (the street sign) — asked 12-20 14:15.\n\n## Machines\n- The mixer runs.");
    *mock.line.lock().unwrap() = model;
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let first = stored(&st, &id);
    assert!(!first.contains(&oven), "{first}");
    assert_eq!(first.matches(&sign).count(), 1, "{first}");
    assert!(first.contains("no answer yet") && first.contains(rollup::WAITING), "{first}");
    assert!(first.contains(&format!("The floor is dry.\n\n{}\n- Whether the cellar is to be painted.\n\n## Machines\n- The mixer runs.", rollup::OPEN_POINTS)), "{first}");

    // one stored before this was built holds the model's own list; the next request has none of it, nor of the brain's
    with_session(&st, &id, |s| {
        let m = s.messages.iter_mut().find(|m| m["info"]["summary"] == true).unwrap();
        m["parts"] = json!([text_part(&format!("The floor is dry.\n\n**Waiting on the owner:**\n- {oven} (the small oven)\n- Whether the cellar is to be painted.\n\nThe mixer runs.{}", rollup::waiting_block("01-01 10:00 CET", &["R0101-99 (the old gate)".to_string()])))]);
    });
    exchanges(&st, &id, 36);
    he_says("Blue ones on white it is.");
    ledger::answered(&st, &id, &sign, "Blue ones on white it is.").expect("recorded");
    digest_rollup_uncool(&id);
    rollup_after_reply(&st, &id, &tx).await;
    let sent = mock.seen.lock().unwrap().last().unwrap()["messages"][1]["content"].as_str().unwrap().to_string();
    let before = sent.split("\n\n").take_while(|p| !p.starts_with("[earlier turn]")).collect::<Vec<_>>().join("\n\n");
    assert!(before.contains("EARLIER ROLL-UP: The floor is dry.") && before.contains("The mixer runs."), "{before}");
    assert!(before.contains(&format!("{}\n- Whether the cellar", rollup::OPEN_POINTS)), "{before}");
    assert!(!before.contains(&oven) && !before.contains("the old gate"), "{before}");
    let second = stored(&st, &id);
    assert!(!second.contains(&oven) && !second.contains(&sign), "{second}");
    assert!(second.contains("of each turn:]\nnothing"), "{second}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A session with no ledger has nobody to write its list: what its model wrote stays.
#[tokio::test]
async fn a_session_with_no_ledger_keeps_its_own_list() {
    let (url, _mock) = mock_upstream("The roof is on.\n\nWaiting on the owner:\n- the colour of the door").await;
    let st = brain("roll-waiting-none", "omarchy", &url);
    let id = a_main(&st);
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let s = stored(&st, &id);
    assert!(s.contains("Waiting on the owner:\n- the colour of the door") && !s.contains(rollup::WAITING), "{s}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// The shapes the list came in over the weeks, and what stands beside it. What the ledger knows by id goes with the list.
#[test]
fn only_the_waiting_list_goes() {
    for (text, left) in [
        ("A.\n\n## Waiting on the owner\n- R0101-1 x\n- R0101-2 y\n\n## B\n- z", "A.\n\n## B\n- z"),
        ("A.\n\n## Waiting on the owner\n\n### From the ledger\n- R0101-1 x\n\n### On pages\n- R0101-2 y\n\n## B\nz", "A.\n\n## B\nz"),
        ("A.\n\nWaiting on the owner (his words only):\n- R0101-1 x\n  more of x\n- R0101-2 y\n\nOwed by the agent:\n- z", "A.\n\nOwed by the agent:\n- z"),
        ("A.\n\n**Waiting on the owner:**\n1. R0101-1 x\n2. R0101-2 y\n**Owed:**\n- z", "A.\n\n**Owed:**\n- z"),
        ("A.\n\n**Waiting on the owner** (never ask again)\n- R0101-1 x\n\nB.", "A.\n\nB."),
        ("**Waiting on the owner**\nThe oven (R0101-1), and the sign (R0101-2).\n\nThe mixer runs.", "The mixer runs."),
        ("A.\nWaiting on the owner: nothing.\n- the mixer runs", "A.\n- the mixer runs"),
        ("A.\n\n## Waiting on the owner\n- **None** as it stands.\n\nB.", "A.\n\nB."),
        ("- a\n- Waiting on the owner: R0101-1 (x; or y?); R0101-2 (z)\n- b", "- a\n- b"),
        ("- a\n- **Waiting on the owner:**\n  - R0101-1 x\n  - R0101-2 y\n- b", "- a\n\n- b"),
        ("A.\n\n## Waiting on the owner\n- R0101-1 x", "A."),
        ("**Waiting on the owner**\n\nThe oven (R0101-1).\n\nThe mixer runs.", "The mixer runs."),
    ] {
        assert_eq!(rollup::without_waiting(text), left, "{text}");
    }
    for stays in [
        "**Oven lead** (waiting on the owner): the door is out.\n- x",
        "The mill waits, and the lead is waiting on the owner for the key.\n- x",
        "## Waiting on other sessions\n- the mill",
        "## Owed by the agent\n- x\n\n## Withdrawn, off for good\n- y",
    ] {
        assert_eq!(rollup::without_waiting(stays), stays);
    }
}

/// A question the ledger does not know is in no list of the brain's: it stays where it stood, as an open point, under no
/// "waiting" heading, whole, and a second pass changes nothing. BASE (1ca70a2c): it was gone.
#[test]
fn a_question_the_ledger_does_not_know_stays_as_an_open_point() {
    let o = rollup::OPEN_POINTS;
    for (text, left) in [
        ("A.\n\n## Waiting on the owner\n- R0101-1 x\n- May the mill have a key? (the mill page)\n  The miller suggests yes.\n- R0101-2 y\n\n## B\n- z", format!("A.\n\n{o}\n- May the mill have a key? (the mill page)\n  The miller suggests yes.\n\n## B\n- z")),
        ("- a\n- **Waiting on the owner:**\n  - R0101-1 x\n  - the mill key\n- b", format!("- a\n- {o}\n  - the mill key\n\n- b")),
        ("- a\n- Waiting on the owner (each asked): R0101-1 (x; or y?); the mill key (tin; or brass?)\n- b", format!("- a\n- {o}\n  - the mill key (tin; or brass?)\n- b")),
        // (a point of pages that also names one the ledger knows loses that part alone)
        ("A.\n\nWaiting on the owner:\n- On the pages: the mill key (tin; or brass?); R0101-1 again; and the lamp.\n- R0101-2 x — asked 12-20; no answer yet\n\nB.", format!("A.\n\n{o}\n- On the pages: the mill key (tin; or brass?); and the lamp.\n\nB.")),
        ("**Waiting on the owner**\nThe key of the mill,\nand its lamp.\n\nThe mixer runs.", format!("{o}\n- The key of the mill,\nand its lamp.\n\nThe mixer runs.")),
    ] {
        let now = rollup::without_waiting(text);
        assert_eq!(now, left, "{text}");
        assert_eq!(rollup::without_waiting(&now), now);
    }
    let ask = rollup::owner_list_note(&[], &[], &[]);
    assert!(ask.contains("no later line answers") && ask.contains("open point under its own topic"), "{ask}");
}

/// Not in the gate: a real record. `ROLL_DIR` = a folder with `rec.json` (a copy of a session) and `route-ledger.json`.
/// What goes from each stored roll-up is written to `ROLL_OUT`; then the newest one's own text is what a model answers,
/// and the brain writes that roll-up again over the same messages.
#[tokio::test]
#[ignore]
async fn replay_the_waiting_list_over_a_record() {
    let dir = std::path::PathBuf::from(std::env::var("ROLL_DIR").expect("ROLL_DIR"));
    let rec: Value = serde_json::from_slice(&std::fs::read(dir.join("rec.json")).unwrap()).unwrap();
    let id = rec["info"]["id"].as_str().unwrap();
    let mut all = rec["messages"].as_array().unwrap().clone();
    let (mut shown, mut n) = (Vec::new(), 0);
    for (i, m) in all.iter().enumerate().filter(|(_, m)| m["info"]["summary"] == true) {
        let (text, now) = (message_text(m), rollup::without_waiting(rollup::summary_alone(&message_text(m))));
        let gone: Vec<&str> = rollup::summary_alone(&text).lines().filter(|l| !l.trim().is_empty() && !now.lines().any(|n| n == *l)).collect();
        n += 1;
        shown.push(json!({ "at": i, "before": rollup::summary_alone(&text).len(), "after": now.len(), "gone": gone, "left": now }));
    }
    let last = all.iter().rposition(|m| m["info"]["summary"] == true).unwrap();
    let model = rollup::summary_alone(&message_text(&all[last])).lines().skip(1).collect::<Vec<_>>().join("\n");
    all.drain(last - 1..=last);
    let (url, _mock) = mock_upstream(&model).await;
    let st = brain("roll-waiting-copy", "omarchy", &url);
    std::fs::copy(dir.join("route-ledger.json"), st.data_dir.join("route-ledger.json")).unwrap();
    let made = new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    {
        let mut s = st.sessions.lock().unwrap();
        let mut one = s.remove(&made).unwrap();
        one.info["id"] = json!(id);
        one.messages = all.clone();
        s.insert(id.to_string(), one);
    }
    let r = write_roll_up(&st, id, "copy", None, &all, true, Sizes { read: usize::MAX, written: 0 }).await.expect("a roll-up");
    std::fs::write(std::env::var("ROLL_OUT").expect("ROLL_OUT"), json!({ "roll_ups": n, "each": shown, "model": model, "written": message_text(&r.pair[1]) }).to_string()).unwrap();
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
