//! B19 (evaluation 12-19): R1219-11 a question MAIN itself put to the owner counts as "already put"
//! (12-18 13:16, #7753–#7758); R1219-12 a wake waits for MAIN's running turn (08:41, #7731–#7733);
//! R1219-13 an automation's line is shown as written, not summarized by a model (07:00, #7765–#7768);
//! R1219-14 its wake, and the forced retry, tell MAIN to open the linked page before giving a cause.
//! Written against APIs the base has too, so each test can be run on the base and fail there.

use super::claim_guard_tests::{Scripted, says, scripted};
use super::*;
use std::sync::Arc;

const NEEDS_7757: &str = "Should I install Claude Code on loki, net and sigyn so their research also moves to Opus 5.5? I suggest yes, loki first, through a short proposal, since it runs the most research.";
/// #7756, word for word: MAIN asked the owner itself, before the lead's `QUESTION:` report came in.
const ASK_7756: &str = "One small choice is still open from that work: loki, net and sigyn don't have Claude Code installed — want it put on those Pis too, so their research also runs Opus instead of their local models? I'd start with loki, it does the most research.";
const NOTE_7753: &str = "Eval route fixes — round 3 DONE, one batch, all three items live. Not possible: loki, net and sigyn have no Claude Code installed → research stays on their root engines. Putting Claude Code on them is a separate job if wanted.";
const BODY_7755: &str = "All three approved changes from your \"5 ok\" message are now live. **Your call:** do you want Claude Code installed on loki, net and sigyn so their research moves off the local models too? I'd do it for loki first, since it runs the most research.";

fn user(sid: &str, text: &str, at: u64, meta: Value) -> Value {
    let mut m = make_message(sid, "user", vec![text_part(text)]);
    m["info"]["time"]["created"] = json!(at);
    m["info"]["meta"] = meta;
    m
}

fn reply(sid: &str, text: &str, created: u64, done: Option<u64>) -> Value {
    let mut m = make_message(sid, "assistant", vec![text_part(text)]);
    m["info"]["time"]["created"] = json!(created);
    if let Some(d) = done {
        m["info"]["time"]["completed"] = json!(d);
    }
    m
}

fn event(id: &str, from: &str, status: &str, needs: &str, body: &str, at: u64, delivered: bool) -> Value {
    json!({ "id": id, "at": at, "from": from, "title": "Eval route fixes 12-17", "profile": "build", "status": status,
        "headline": "All 3 approved changes live", "summary": "", "needs": needs, "relevance": "worth_knowing", "body": body,
        "body_chars": body.chars().count(), "delivered": delivered })
}

async fn wait_for(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..300 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never happened: {what}");
}

fn wake_texts(m: &Scripted, main: &str) -> Vec<String> {
    m.st.sessions.lock().unwrap()[main].messages.iter().filter(|x| x["info"]["role"] == "user" && x["info"]["meta"]["auto"] == true).map(message_text).filter(|t| t.starts_with("[inbox] Reports from your sessions since the user last heard from you:\n- \"Eval") && !t.contains("…")).collect()
}

/// 12-18 13:16 as MAIN's record has it: the lead's direct note (#7753) answered (#7754); a done
/// report with its `**Your call:**` prose (no `needs`) wakes MAIN (#7755), which asks the owner
/// (#7756); 4 s later the lead's `QUESTION:` report lands and its wake must say "already put".
/// Returns the harness with MAIN's record up to #7756 and the late report in the inbox.
async fn at_1316(owner_wrote_since: bool, ask: &str) -> (Scripted, String, String) {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("Eval route fixes 12-17", "build", Some(&main));
    let t = now_ms() - 60_000;
    with_session(&m.st, &lead, |s| s.info["card"] = json!({ "status": "blocked", "headline": "All 3 approved changes live", "needs": NEEDS_7757 }));
    with_session(&m.st, &main, |s| {
        s.inbox.push(event("evt_c42c", &lead, "done", "", BODY_7755, t + 19_000, true));
        s.messages.push(user(&main, NOTE_7753, t, json!({ "from": { "session": lead, "title": "Eval route fixes 12-17" } })));
        s.messages.push(reply(&main, "Your research setup is done. loki, net and sigyn don't have Claude Code installed.", t + 1, Some(t + 8_000)));
        s.messages.push(user(&main, "[inbox] Reports from your sessions … (done, told before) …", t + 24_000, json!({ "auto": true, "events": ["evt_c42c"] })));
        let mut a = reply(&main, ask, t + 24_300, Some(t + 31_700));
        a["info"]["meta"] = json!({ "autoReply": true, "engine": "root", "folded": true });
        s.messages.push(a);
        if owner_wrote_since {
            s.messages.push(user(&main, "yes, do loki first", t + 33_000, json!({ "person": "owner" })));
            let mut a = reply(&main, "On it.", t + 33_100, Some(t + 34_000));
            a["info"]["meta"] = json!({});
            s.messages.push(a);
        }
        s.inbox.push(event("evt_24c1", &lead, "blocked", NEEDS_7757, "late report ... QUESTION: Should I install Claude Code on loki, net and sigyn?", now_ms(), false));
    });
    (m, main, lead)
}

/// BASE: the wake carries no "already put" and ends with OUTCOME_ASK ("tell them now"): MAIN asks twice.
#[tokio::test]
async fn replay_7756_to_7757_a_question_main_asked_is_already_put() {
    let (m, main, lead) = at_1316(false, ASK_7756).await;
    m.set(vec![says("(quiet)")]);
    tree::schedule_wake(&m.st, &main, 10);
    wait_for("the wake", || wake_texts(&m, &main).len() == 1).await;
    let wake = wake_texts(&m, &main).remove(0);
    assert!(wake.contains("QUESTION for the user (already put to them at "), "{wake}");
    assert!(!wake.contains(tree::OUTCOME_ASK), "no \"tell them now\" for a question MAIN already asked: {wake}");
    // the card says it too (it shows as "already put" in [tree] until the owner answers)
    let card = m.st.sessions.lock().unwrap()[&lead].info["card"].clone();
    assert!(card["asked_at"].is_number(), "{card}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// The owner wrote after MAIN asked: the session's question after that is a new one, still forced.
/// And a reply that asked something else is not the session's question.
#[tokio::test]
async fn a_question_after_the_owner_answered_or_about_something_else_is_still_forced() {
    let (m, main, _lead) = at_1316(true, ASK_7756).await;
    m.set(vec![says("(quiet)")]);
    tree::schedule_wake(&m.st, &main, 10);
    wait_for("the wake", || wake_texts(&m, &main).len() == 1).await;
    let wake = wake_texts(&m, &main).remove(0);
    assert!(wake.contains("QUESTION for the user: ") && !wake.contains("already put"), "{wake}");
    // (12-25: a question is forced by its own ending, and by the line the brain writes over this "(quiet)")
    assert!(wake.contains(door_asks::ASK_ALONE), "{wake}");
    wait_for("the question in the owner's chat", || message_text(m.st.sessions.lock().unwrap()[&main].messages.last().unwrap()).starts_with(door_asks::ASK_OPENS)).await;
    let _ = std::fs::remove_dir_all(&m.dir);

    let (m, main, _lead) = at_1316(false, "Do you want the full release list for the week, or only the failed ones?").await;
    m.set(vec![says("(quiet)")]);
    tree::schedule_wake(&m.st, &main, 10);
    wait_for("the wake", || wake_texts(&m, &main).len() == 1).await;
    let wake = wake_texts(&m, &main).remove(0);
    assert!(!wake.contains("already put") && wake.contains(door_asks::ASK_ALONE), "an unrelated question of MAIN's does not count: {wake}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// 12-18 08:41 (#7731 note → #7732 reply running → #7733 wake built mid-turn): the wake is put off while
/// MAIN's turn runs and, built after it, reads "told before" — and is not dropped. The other order
/// (the reply already finished) reads the same.
async fn at_0841(reply_done: bool) -> (Scripted, String, String) {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("Eval route fixes 12-17", "build", Some(&main));
    let t = now_ms() - 20_000;
    let note: String = "The lead's direct note with the three owner's-call items in prose. ".repeat(12);
    let body = "Done. The fixes are filed; the three decisions are in my note above.";
    with_session(&m.st, &main, |s| {
        s.messages.push(user(&main, &note, t, json!({ "from": { "session": lead, "title": "Eval route fixes 12-17" } })));
        s.messages.push(reply(&main, "The three decisions are yours: …", t + 1, reply_done.then_some(t + 5_000)));
        s.inbox.push(event("evt_eea0", &lead, "done", "", body, now_ms(), false));
    });
    if !reply_done {
        m.st.running.lock().unwrap().insert(main.clone(), Arc::new(tokio::sync::Notify::new()));
    }
    (m, main, lead)
}

#[tokio::test]
async fn a_wake_built_while_main_answers_waits_for_the_reply_and_reads_told_before() {
    let (m, main, _lead) = at_0841(false).await;
    m.set(vec![says("(quiet)")]);
    tree::schedule_wake(&m.st, &main, 10);
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert!(wake_texts(&m, &main).is_empty(), "no wake is built while MAIN's turn runs (base: built at once, \"not told\")");
    let pending = m.st.sessions.lock().unwrap()[&main].inbox.iter().filter(|e| e["delivered"] != true).count();
    assert_eq!(pending, 1, "put off, not dropped: the report still waits");
    // the turn ends: its reply is finished, the door is idle
    with_session(&m.st, &main, |s| {
        let a = s.messages.iter_mut().rev().find(|x| x["info"]["role"] == "assistant").unwrap();
        a["info"]["time"]["completed"] = json!(now_ms());
    });
    m.st.running.lock().unwrap().remove(&main);
    wait_for("the wake after the turn", || wake_texts(&m, &main).len() == 1).await;
    let wake = wake_texts(&m, &main).remove(0);
    assert!(wake.contains("(done, told before)"), "{wake}");
    assert!(wake.contains("reply exactly (quiet)") && !wake.contains(tree::OUTCOME_ASK), "{wake}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_wake_after_a_finished_reply_reads_told_before_at_once() {
    let (m, main, _lead) = at_0841(true).await;
    m.set(vec![says("(quiet)")]);
    tree::schedule_wake(&m.st, &main, 10);
    wait_for("the wake", || wake_texts(&m, &main).len() == 1).await;
    let wake = wake_texts(&m, &main).remove(0);
    assert!(wake.contains("(done, told before)") && !wake.contains(tree::OUTCOME_ASK), "{wake}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

const TRUNK_LINE: &str = "[trunk] 2026-12-18: ! 1 failed: 1 client left — /api/artifact/trunk-day-2026-12-18.html";

async fn filed_automation(m: &Scripted, main: &str, line: &str) -> Value {
    tree::external_report(&m.st, main, line);
    wait_for("the automation event", || m.st.sessions.lock().unwrap()[main].inbox.iter().any(|e| e["from"] == "external")).await;
    m.st.sessions.lock().unwrap()[main].inbox.iter().find(|e| e["from"] == "external").cloned().unwrap()
}

/// 12-19 07:00: the digest model turned "1 client left" into "1 client remains on …" and added
/// "No tools used this turn; outcome ok". An automation's card is its line, no summary, no model.
#[tokio::test]
async fn an_automation_line_is_shown_as_written_with_no_model_summary() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let ev = filed_automation(&m, &main, TRUNK_LINE).await;
    assert_eq!(ev["summary"], "", "{ev}");
    assert_eq!(ev["headline"], TRUNK_LINE, "{ev}");
    assert_eq!((ev["status"].as_str(), ev["relevance"].as_str()), (Some("done"), Some("worth_knowing")), "{ev}");
    let t = tree::door_wake_text(&[ev]);
    assert!(!t.contains("state:") && !t.to_lowercase().contains("outcome ok") && !t.contains("Tools used"), "{t}");
    assert!(t.contains(&format!("report: {TRUNK_LINE}")), "the raw line rides the wake: {t}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// The wake of an automation line tells MAIN to open the page before any cause; a ✓ line and a
/// session's report do not carry the sentence.
#[tokio::test]
async fn the_wake_of_an_automation_line_says_open_the_page_first() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let ev = filed_automation(&m, &main, TRUNK_LINE).await;
    let t = tree::door_wake_text(&[ev.clone()]);
    assert!(t.contains("before you state any cause") && t.contains("open the page it links"), "{t}");
    let green = json!({ "id": "evt_g", "at": now_ms(), "from": "external", "title": "[trunk] ✓ release x", "profile": "external", "status": "done", "headline": "[trunk] ✓ release x: no worse", "summary": "", "needs": "", "relevance": "worth_knowing", "body": "[trunk] ✓ release x: no worse", "delivered": false });
    assert!(!tree::door_wake_text(&[green]).contains("open the page it links"));
    let session = event("evt_s", "ses_x", "done", "", "Built it.", now_ms(), false);
    assert!(!tree::door_wake_text(&[session]).contains("open the page it links"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// 12-19 07:00 #7767: MAIN answered the automation wake "(quiet)", the forced retry told it "tell them
/// now" with nothing about looking first. The retry carries the sentence.
#[tokio::test]
async fn the_forced_retry_of_an_automation_wake_says_open_the_page_first() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("(quiet)"), says("One request got no answer; the page lists it.")]);
    filed_automation(&m, &main, TRUNK_LINE).await;
    tree::schedule_wake(&m.st, &main, 10);
    wait_for("the retry", || m.n() >= 2).await;
    let retry = m.last_user(1);
    assert!(retry.contains("(quiet) is not an option here") && retry.contains("open the page it links"), "{retry}");
    let _ = std::fs::remove_dir_all(&m.dir);
}
