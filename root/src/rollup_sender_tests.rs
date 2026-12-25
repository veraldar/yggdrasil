//! R1222-47 / R1222-48 (evaluation 12-22): the qwen4 roll-ups gave the owner a lead's words ("owner
//! said "Building it now."" in #8362 — it was the lead's report #8301), stated MAIN's own guess
//! "giniah=sigyn" as the owner's word (#8284), and carried "waiting on you" asks that were long done.
//! Causes: `collapse_stale_owner` folds a `meta.from` report like an owner turn, the digest went out
//! as a plain user line, the roll-up transcript said `USER:` for every line, and `prompt_for` had no
//! sender rule and no idea which asks were done. Every line now says who wrote it (OWNER / SESSION),
//! and the roll-up's owner list comes from the route ledger.

use super::*;
use crate::ledger;
use crate::switch::tests::{brain, mock_upstream};

fn main_of(st: &AppState) -> String {
    crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string()
}

fn at(n: usize) -> i64 {
    1_700_000_000_000i64 + n as i64 * 60_000
}

fn user(id: &str, text: &str, n: usize) -> Value {
    let mut m = make_message(id, "user", vec![text_part(text)]);
    m["info"]["time"]["created"] = json!(at(n));
    m
}

fn reply(id: &str, text: &str, n: usize) -> Value {
    let mut m = make_message(id, "assistant", vec![text_part(text)]);
    m["info"]["time"]["created"] = json!(at(n) + 1_000);
    m["info"]["time"]["completed"] = json!(at(n) + 2_000);
    m
}

fn lead() -> Value {
    json!({ "session": "ses_lead", "title": "Skins lead" })
}

/// #8301 → #8362: the lead's "Building it now." ages out among the owner's turns. Its digest and the
/// owner's are told apart in what goes upstream (base: both were `[earlier turn] …`, no sender).
#[test]
fn a_folded_session_report_keeps_its_sender_in_the_digest_line() {
    let mut msgs = vec![user("main", "is the skin pack ready?", 0), reply("main", "Asking the lead.", 0)];
    let mut rep = user("main", "Building it now.\n1. pack\n2. gate", 1);
    rep["info"]["meta"]["from"] = lead();
    msgs.extend([rep, reply("main", "The lead is building it.", 1)]);
    for n in 2..5 {
        msgs.extend([user("main", &format!("status {n}?"), n), reply("main", &format!("quiet {n}"), n)]);
    }
    collapse_stale_owner(&mut msgs);
    let h = upstream_history(&msgs);
    let lines: Vec<&str> = h.iter().filter_map(|m| m["content"].as_str()).filter(|c| c.starts_with("[earlier turn]")).collect();
    assert_eq!(lines.len(), 3, "{h:?}");
    assert_eq!(lines[0], "[earlier turn] OWNER: is the skin pack ready? => Asking the lead.");
    assert!(lines[1].starts_with("[earlier turn] SESSION “Skins lead”: Building it now."), "{}", lines[1]);
    // a session's numbered report is no "[his items: …]" answer of the owner's
    assert!(!lines[1].contains("his items"), "{}", lines[1]);
    assert_eq!(lines[2], "[earlier turn] OWNER: status 2? => quiet 2");
    // the transcript a roll-up reads: no line of the lead's is the user's or the owner's
    let t = rollup::transcript(&h);
    assert!(!t.contains("USER:"), "{t}");
    assert!(t.contains("[earlier turn] SESSION “Skins lead”: Building it now."), "{t}");
    assert!(!t.contains("OWNER: [earlier turn] SESSION"), "{t}");
    // the two verbatim turns are labelled too
    assert!(t.contains("OWNER: status 3?") && t.contains("OWNER: status 4?"), "{t}");
}

/// A digest frozen BEFORE this fix (no label in its bytes) is labelled when it is rendered, from the
/// sender frozen on the same message: an old door's history is fixed without rewriting it.
#[test]
fn an_old_unlabelled_digest_gets_its_sender_when_rendered() {
    let mut rep = user("main", "Building it now.", 1);
    rep["info"]["meta"]["from"] = lead();
    rep["info"]["meta"]["digest"] = json!("[earlier turn] Building it now. => The lead is building it.");
    let mut own = user("main", "is the skin pack ready?", 0);
    own["info"]["meta"]["digest"] = json!("[earlier turn] is the skin pack ready? => Asking the lead.");
    let mut wake = user("main", "[inbox] Reports from your sessions", 2);
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "digest": "[station turn] reports: \"Skins lead\" (done): built => Told the owner." });
    let peer = {
        let mut m = user("main", "ASK from thor", 3);
        m["info"]["meta"] = json!({ "from": { "session": "ses_t", "title": "claude-install", "root": "thor" }, "digest": "[earlier turn] ASK from thor => ok" });
        m
    };
    let input = [own, rep, wake, peer];
    let h = upstream_history(&input);
    let c: Vec<&str> = h.iter().filter_map(|m| m["content"].as_str()).collect();
    assert_eq!(c[0], "[earlier turn] OWNER: is the skin pack ready? => Asking the lead.");
    assert_eq!(c[1], "[earlier turn] SESSION “Skins lead”: Building it now. => The lead is building it.");
    assert_eq!(c[2], "[station turn] SESSION: reports: \"Skins lead\" (done): built => Told the owner.");
    assert_eq!(c[3], "[earlier turn] SESSION “claude-install” on root thor: ASK from thor => ok");
    // rendering is a pure function of the stored message (cache law): the same bytes every time
    assert_eq!(h, upstream_history(&input));
}

/// The owner's own turn that carried undelivered reports in front of it: the report lines are the
/// sessions', the rest is the owner's.
#[test]
fn an_owner_turn_with_inbox_lines_splits_into_session_and_owner_lines() {
    let mut m = user("main", "ok, go on", 0);
    m["info"]["meta"]["inbox_lines"] = json!(["\"Skins lead\" (working): Building it now."]);
    m["info"]["meta"]["inbox_marked"] = json!(true);
    let h = upstream_history(&[m, reply("main", "Going on.", 0)]);
    let t = rollup::transcript(&h);
    assert!(t.contains("SESSION (inbox): [inbox since your last turn]\n- \"Skins lead\" (working): Building it now."), "{t}");
    assert!(t.contains("OWNER: ok, go on"), "{t}");
    assert!(!t.contains("OWNER: [inbox"), "the reports are not the owner's: {t}");
}

/// #8362 / #8284 end to end: the roll-up over dropped lines is told who wrote each line, that a guess
/// of MAIN's is no fact, and which asks are still open with the owner — from the route ledger, with
/// the done ones named as done.
#[tokio::test]
async fn the_roll_up_labels_senders_and_takes_the_owner_list_from_the_ledger() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-sender", "omarchy", &url);
    let id = main_of(&st);
    let route = "ROUTE — what MAIN should pass on (one line each, most urgent first):\n\
1. Broken — research the mochi speed re-run — one fix session\n\
2. Owner's call — should giniah deploy? — the owner, asked once\n\nThe rest.";
    let ev = json!({ "id": "evt_r", "at": now_ms(), "from": "ses_eval", "title": "Coordinator evaluation", "status": "done",
        "headline": "evaluation", "body": route, "needs": "", "relevance": "worth_knowing", "delivered": false });
    ledger::on_report(&st, &id, &ev);
    let items = ledger::items(&st, &id);
    assert_eq!(items.len(), 2, "{items:?}");
    ledger::skip(&st, &id, &items[0].id, "the research reported done", false).unwrap();
    with_session(&st, &id, |s| {
        for n in 0..36 {
            let mut m = user(&id, &format!("question {n}"), n);
            if n == 3 {
                m["info"]["meta"]["from"] = lead();
                m["info"]["meta"]["digest"] = json!("[earlier turn] Building it now. => noted");
            } else if n == 4 {
                m["info"]["meta"]["digest"] = json!("[earlier turn] what is giniah? => My guess: giniah=sigyn.");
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
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    let sys = seen[0]["messages"][0]["content"].as_str().unwrap();
    let text = seen[0]["messages"][1]["content"].as_str().unwrap();
    // who wrote each line
    assert!(text.contains("[earlier turn] SESSION “Skins lead”: Building it now."), "{text}");
    assert!(text.contains("[earlier turn] OWNER: what is giniah? => My guess: giniah=sigyn."), "{text}");
    assert!(!text.contains("USER:"), "{text}");
    // the rules: only OWNER lines are the owner's word; a guess stays a guess
    assert!(sys.contains(rollup::SENDERS_NOTE), "{sys}");
    // the owner's open list: from the ledger, the done item named done
    let (open, done) = (&items[1], &items[0]);
    let list = sys.split("Waiting on the owner").nth(1).unwrap_or_else(|| panic!("no ledger list: {sys}"));
    assert!(list.contains(&open.id) && list.contains("should giniah deploy?"), "{sys}");
    let done_part = sys.split("Done — never list these as open").nth(1).unwrap_or_else(|| panic!("no done list: {sys}"));
    assert!(done_part.contains(&done.id) && done_part.contains("skipped"), "{sys}");
    assert!(!list.split("Done — never").next().unwrap().contains(&done.id), "the done item is not waiting: {sys}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A session with no ledger (a lead, a fixer) gets the sender rule but no owner list.
#[test]
fn a_session_without_a_ledger_gets_no_owner_list() {
    let p = rollup::prompt_for(false, "", None);
    assert!(p.contains(rollup::SENDERS_NOTE));
    assert!(!p.contains("Waiting on the owner"), "{p}");
}
