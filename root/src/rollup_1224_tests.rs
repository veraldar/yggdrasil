//! R1224-14 / R1224-15 / R1224-16 / R1224-17 (evaluation 12-24, friction-rollup-carryover): MAIN's
//! roll-ups kept "hub brain.env restored from .bak" (#8532 → #8590 → #8642) after the fixer wrote "I
//! didn't put the backup back", and the stale owner list of a frozen roll-up was the only owner list
//! MAIN had.
//! - R1224-14: #8590 was written by the outgoing binary during the 09:02 deploy's drain.
//! - R1224-15: each roll-up reads the one before it, so a false line never dies; the correction MAIN
//!   stored (librarian #513) never reached the summarizer.
//! - R1224-16: one re-roll of MAIN from its stored messages takes the false line out of #8642.
//! - R1224-17: MAIN sees the ledger's owner list live, every turn.

use super::*;
use crate::switch::tests::{brain, mock_upstream};

fn at(n: usize) -> u64 {
    1_700_000_000_000u64 + n as u64 * 60_000
}

/// A MAIN with 36 digested exchanges and a finished last turn: over the dropped-lines threshold, so
/// `rollup_after_reply` rolls up.
fn main_with_digests(st: &AppState) -> String {
    let id = crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    with_session(st, &id, |s| {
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
    id
}

fn compactions(st: &AppState, id: &str) -> usize {
    st.sessions.lock().unwrap()[id].messages.iter().filter(|m| is_compaction(m)).count()
}

/// R1224-14. While the brain drains for a deploy, the reply's roll-up is not run (no summary call, no
/// compaction stored); once the drain is over, the same session rolls up. A broken brain calls the
/// summarizer during the drain and stores a compaction.
#[tokio::test]
async fn no_roll_up_while_the_brain_drains() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-drain", "omarchy", &url);
    let id = main_with_digests(&st);
    let (tx, _rx) = mpsc::channel::<Event>(64);
    st.draining.store(now_ms() + 60_000, std::sync::atomic::Ordering::Relaxed);
    rollup_after_reply(&st, &id, &tx).await;
    assert!(mock.seen.lock().unwrap().is_empty(), "no summary call while draining: {:?}", mock.seen.lock().unwrap());
    assert_eq!(compactions(&st, &id), 0, "no roll-up stored while draining");
    // the drain is over (a cancelled one, or the next process): the roll-up runs
    st.draining.store(0, std::sync::atomic::Ordering::Relaxed);
    rollup_after_reply(&st, &id, &tx).await;
    assert_eq!(mock.seen.lock().unwrap().len(), 1);
    assert_eq!(compactions(&st, &id), 1);
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

const FALSE_8642: &str = "Hub brain.env restored from .bak-20261221-200318 — R1222-41 done.";
const FIX_513: &str = "R1224-34: hub brain.env was NOT restored from .bak on 12-22 (the fixer said so); roll-ups #8590 and #8642 are wrong there.";

/// One of MAIN's assistant turns that stored `fact` with librarian_remember at `when`.
fn remembered(id: &str, fact: &str, when: u64) -> Value {
    let mut a = make_message(id, "assistant", vec![json!({ "type": "tool", "tool": "librarian_remember", "callID": new_id("call"),
        "state": { "status": "completed", "input": { "fact": fact, "topic": "coordinator rules" }, "output": "kept as #513",
                   "time": { "start": when, "end": when + 1000 } } })]);
    a["info"]["time"]["created"] = json!(when);
    a["info"]["time"]["completed"] = json!(when + 2000);
    a
}

/// The compaction pair a roll-up stores (ask + summary), as `rollup_if_needed` writes it.
fn compaction_pair(id: &str, summary: &str, when: u64) -> [Value; 2] {
    let mut ask = make_message(id, "user", vec![json!({ "type": "compaction", "auto": true })]);
    ask["info"]["time"]["created"] = json!(when);
    let mut sum = make_message(id, "assistant", vec![text_part(summary)]);
    sum["info"]["summary"] = json!(true);
    sum["info"]["mode"] = json!("compaction");
    sum["info"]["time"]["created"] = json!(when);
    sum["info"]["time"]["completed"] = json!(when);
    [ask, sum]
}

/// R1224-15, end to end. The correction MAIN stored sits BEFORE the earlier roll-up (folded into it long
/// ago, so no transcript line carries it), and that roll-up holds the false line. The next roll-up's
/// system text carries the stored correction, once, under a label that says it overrides the EARLIER
/// ROLL-UP; a fact that corrects nothing and a correction older than a week stay out. A broken brain
/// sends only the transcript with the false line and nothing that overrides it.
#[tokio::test]
async fn a_stored_correction_overrides_the_earlier_roll_up() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-corr", "omarchy", &url);
    let id = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let now = now_ms();
    with_session(&st, &id, |s| {
        s.messages.push(remembered(&id, "R1219-9: an old ruling from nine days ago.", now - 9 * 86_400_000));
        s.messages.push(remembered(&id, "Owner likes short replies.", now - 3_600_000 * 5));
        s.messages.push(remembered(&id, FIX_513, now - 3_600_000 * 4));
        s.messages.push(remembered(&id, FIX_513, now - 3_600_000 * 3)); // stored twice
        let pair = compaction_pair(&id, &format!("[This roll-up covers the conversation up to 12-23 09:25 CET]\n{FALSE_8642}"), now - 3_600_000 * 2);
        s.messages.extend(pair);
        for n in 0..36 {
            let mut m = make_message(&id, "user", vec![text_part(&format!("question {n}"))]);
            m["info"]["time"]["created"] = json!(now - 3_600_000 + n as u64 * 1000);
            m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
            s.messages.push(m);
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now);
        s.messages.push(a);
    });
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    let sys = seen[0]["messages"][0]["content"].as_str().unwrap();
    let text = seen[0]["messages"][1]["content"].as_str().unwrap();
    assert!(text.contains(&format!("EARLIER ROLL-UP: [This roll-up covers the conversation up to 12-23 09:25 CET]\n{FALSE_8642}")), "{text}");
    let label = sys.find(rollup::CORRECTIONS_LABEL).unwrap_or_else(|| panic!("no corrections in {sys}"));
    let corr = &sys[label..];
    assert!(corr.contains(FIX_513), "{sys}");
    assert_eq!(sys.matches(FIX_513).count(), 1, "a fact stored twice is one correction: {sys}");
    assert!(!sys.contains("Owner likes short replies"), "a fact that corrects nothing: {sys}");
    assert!(!sys.contains("R1219-9"), "older than a week: {sys}");
    // and the sender note says an earlier roll-up can be wrong and is never copied on
    assert!(sys.contains("EARLIER ROLL-UP: is an older summary, and it can be wrong"), "{sys}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// R1224-15: what counts as a correction, and nothing stored adds no note.
#[test]
fn stored_corrections_are_facts_that_name_a_route_id_or_correct_something() {
    let now = now_ms();
    let msgs = vec![
        remembered("s", "Correction to #496: the 19:03 line is the git-track go, NOT the skins line.", now - 1000),
        remembered("s", "R1223-31: the z.ai plan was settled by the owner 12-20 20:19.", now - 900),
        remembered("s", "XR1223-31 is a part number, not an id.", now - 800),
        remembered("s", "the owner's dog is called Rex", now - 700),
    ];
    let c = stored_corrections(&msgs, now);
    assert_eq!(c.len(), 2, "{c:?}");
    assert!(c[0].ends_with("Correction to #496: the 19:03 line is the git-track go, NOT the skins line.") && c[1].contains("R1223-31: the z.ai plan"), "{c:?}");
    assert!(rollup::corrections_note(&[]).is_none());
    assert_eq!(rollup::with_corrections("P".into(), &[]), "P");
}

/// R1224-16, end to end. MAIN holds a clean roll-up from before the cut, the fixer's whole report after
/// it, then two roll-ups since the cut that carry the false line (#8590, #8642). The migration takes
/// those two out (kept in a file, every other message untouched, run once), and the re-roll writes one
/// new roll-up from the stored messages: its summarizer reads the clean roll-up and the fixer's own
/// words, never the false line. A broken brain leaves the false roll-ups in, and the summarizer reads
/// #8642 as the EARLIER ROLL-UP.
#[tokio::test]
async fn main_is_rolled_up_again_once_without_the_false_roll_ups() {
    let (url, mock) = mock_upstream("summary").await;
    let st = brain("rollup-reroll", "omarchy", &url);
    let id = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let other = crate::new_session(&st, "Restore hub brain.env over ssh", None, Some("build"), None, None)["id"].as_str().unwrap().to_string();
    let from = now_ms() - 10 * 3_600_000;
    let digest = |n: u64, when: u64| {
        let mut m = make_message(&id, "user", vec![text_part(&format!("question {n}"))]);
        m["info"]["time"]["created"] = json!(when);
        m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
        m
    };
    with_session(&st, &id, |s| {
        s.messages.extend(compaction_pair(&id, "CLEAN-8462: hub brain.env is being fixed by a session.", from - 3_600_000));
        s.messages.push(remembered(&id, FIX_513, from - 1_800_000));
        for n in 0..30 {
            s.messages.push(digest(n, from - 1_700_000 + n * 1000));
        }
        s.messages.extend(compaction_pair(&id, &format!("FALSE-8590 {FALSE_8642}"), from + 1000));
        for n in 30..60 {
            s.messages.push(digest(n, from + 2000 + n * 1000));
        }
        s.messages.extend(compaction_pair(&id, &format!("FALSE-8642 {FALSE_8642}"), from + 200_000));
        for n in 60..80 {
            s.messages.push(digest(n, from + 300_000 + n * 1000));
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    // another session's roll-up since the cut is not MAIN's: left alone
    with_session(&st, &other, |s| s.messages.extend(compaction_pair(&other, "a build's own roll-up", from + 5000)));
    let before: Vec<Value> = st.sessions.lock().unwrap()[&id].messages.clone();
    let ids = {
        let mut sessions = st.sessions.lock().unwrap();
        reroll_migration(&st.data_dir, &mut sessions, from)
    };
    assert_eq!(ids, vec![id.clone()]);
    let after: Vec<Value> = st.sessions.lock().unwrap()[&id].messages.clone();
    assert_eq!(after.len(), before.len() - 4, "two pairs out");
    assert!(!after.iter().any(|m| message_text(m).contains("FALSE-")), "the false roll-ups are out");
    let kept: Vec<Value> = before.iter().filter(|m| !message_text(m).contains("FALSE-") && !(is_compaction(m) && m["info"]["time"]["created"].as_u64() > Some(from))).cloned().collect();
    assert_eq!(after, kept, "every other message stays as it was");
    let file: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(st.data_dir.join(format!("rerolled-r1224-{id}.json"))).unwrap()).unwrap();
    assert_eq!(file.len(), 4, "the old roll-ups are kept");
    assert_eq!(st.sessions.lock().unwrap()[&other].messages.iter().filter(|m| is_compaction(m)).count(), 1, "not MAIN: left alone");
    // saved: a restart reads the session without them
    let disk = load_sessions(&st.data_dir);
    assert!(!disk[&id].messages.iter().any(|m| message_text(m).contains("FALSE-")));
    // once: the mark is set, and the brain checks it before running again
    assert!(migration_done(&st.data_dir, REROLL_MARK));
    // the roll-up again, from the stored messages
    reroll_session(&st, &id).await;
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "{seen:?}");
    let sys = seen[0]["messages"][0]["content"].as_str().unwrap();
    let text = seen[0]["messages"][1]["content"].as_str().unwrap();
    assert!(text.contains("EARLIER ROLL-UP: CLEAN-8462"), "{text}");
    assert!(!text.contains("FALSE-") && !text.contains(FALSE_8642), "{text}");
    assert!(text.contains("item 0 =>") && text.contains("item 40 =>"), "the lines under both old roll-ups are read again: {text}");
    assert!(sys.contains(FIX_513), "the stored correction goes in too: {sys}");
    let msgs = st.sessions.lock().unwrap()[&id].messages.clone();
    assert_eq!(msgs.iter().filter(|m| is_compaction(m)).count(), 2, "the clean one and the new one");
    assert!(message_text(&msgs[last_compaction(&msgs) + 1]).contains("summary"));
    // and the next reply does not roll up a second time beside it
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    assert_eq!(mock.seen.lock().unwrap().len(), 1, "one re-roll, not two");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

const R1220_1: &str = "z.ai has no coding plan since 12-19 ~20:30; MAIN and 5 joined roots are down: renew the plan, or put in another key?";
const R1219_2: &str = "Wi-Fi dropped 12-17 06:09 (DFS switch): move omarchy to Ethernet, or the router's 5 GHz to channels 36–48?";

fn route_report(from: &str, body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false })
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

/// R1224-17. MAIN's turn carries the ledger's owner list live, next to the roll-up's frozen one: an
/// open Owner's call waits, and (R1225-18) so does one put to the owner and not answered, today or a
/// day later, marked "asked …, no answer yet" — and the newest turn MAIN's model gets holds that line. A broken brain shows no owner
/// list at all once the asks are closed (the `ROUTE open:` line lists open items only).
#[tokio::test]
async fn every_main_turn_carries_the_live_owner_list() {
    let (url, _mock) = mock_upstream("summary").await;
    let st = brain("owner-now", "omarchy", &url);
    let main = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let snap = |st: &AppState| tree::snapshot(st, &main);
    assert!(!snap(&st).contains("Owner's list now"), "no ledger, no line");
    let ev = route_report("ses_eval", &format!("ROUTE — final:\n1. Owner's call — {R1220_1} — the owner, asked once\n2. Owner's call — {R1219_2} — the owner, asked once\n"));
    crate::ledger::on_report(&st, &main, &ev);
    let items = crate::ledger::items(&st, &main);
    let (zai, wifi) = (items.iter().find(|i| i.text == R1220_1).unwrap().id.clone(), items.iter().find(|i| i.text == R1219_2).unwrap().id.clone());
    // both open: both wait on the owner
    let t = snap(&st);
    let line = t.lines().find(|l| l.starts_with("Owner's list now")).unwrap_or_else(|| panic!("{t}"));
    let waits = line.split("waiting on the owner:").nth(1).unwrap();
    assert!(waits.contains(&zai) && waits.contains(&wifi) && !waits.contains("no answer yet"), "{line}");
    // MAIN puts both to the owner: both still wait, asked (R1225-18: an ask is no answer)
    crate::ledger::carried(&st, &main, &[ev["id"].as_str().unwrap().to_string()], "msg_turn");
    crate::ledger::turn_ended(&st, &main, "msg_turn", "z.ai has no coding plan: renew the plan, or put in another key? Wi-Fi dropped on a DFS switch: move omarchy to Ethernet, or the router to channels 36–48?");
    let t = snap(&st);
    assert!(crate::ledger::open_line(&st, &main).is_none(), "nothing open: no ROUTE open: line");
    let line = t.lines().find(|l| l.starts_with("Owner's list now")).unwrap_or_else(|| panic!("the asks fell out of the live view: {t}"));
    assert!(!line.contains("waiting on the owner: nothing") && !line.contains("NOT waiting"), "{line}");
    let waits = line.split("waiting on the owner:").nth(1).unwrap();
    assert!(waits.contains(&zai) && waits.contains(&wifi) && waits.contains("no answer yet"), "{line}");
    assert!(line.contains("overrides any owner list in the roll-up"), "{line}");
    // the z.ai ask is a day old and still unanswered: still waiting
    age_close(&st, &main, &zai, 86_400_000 + 60_000);
    let line = snap(&st).lines().find(|l| l.starts_with("Owner's list now")).unwrap().to_string();
    assert!(line.contains(&zai) && line.contains(&wifi), "{line}");
    // and it reaches MAIN's model in the newest turn
    with_session(&st, &main, |s| s.messages.push(make_message(&main, "user", vec![text_part("What needs me?")])));
    let msgs = st.sessions.lock().unwrap()[&main].messages.clone();
    let (convo, _) = assemble(&st, &main, &msgs, Mode::Live);
    let last = convo.iter().rev().find(|m| m["role"] == "user").unwrap()["content"].to_string();
    assert!(last.contains("Owner's list now") && last.contains("What needs me?"), "{last}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
