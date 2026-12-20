//! 12-20 coordinator friction (route items R1220-2 … R1220-13): the engine's refused key said on the
//! phone, the usage card's two words, the door's reports that outlive failed wakes and a restart, the
//! engine-fallback line, a numbered answer that settles only its own item's question, a send that
//! says "the owner answered" with no answer behind it, MAIN's folded list keeping its items, a queued
//! send read again on delivery, and "Decision for the owner: …?" as a question. A file of its own so the
//! branches that edit tree.rs at the same time do not meet here.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::{AppState, make_message, now_ms, text_part};

const HOUR: u64 = 3_600_000;

fn door(st: &AppState) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
}

fn assistant(text: &str, created: u64, completed: u64) -> Value {
    let mut m = make_message("main", "assistant", vec![text_part(text)]);
    m["info"]["time"]["created"] = json!(created);
    m["info"]["time"]["completed"] = json!(completed);
    m
}

fn card(st: &AppState, id: &str) -> Value {
    st.sessions.lock().unwrap()[id].info["card"].clone()
}

// ── R1220-13: "Decision for the owner: …?" is a question ────────────────────────────────────────

/// 12-19 L-109: the lead's report ended with this line — no `QUESTION:`, so the card said (done), MAIN's
/// wake showed no question, and MAIN's "Yes" went out as a plain order.
const L109: &str = "Built and checked on the rig; the page renders in all 12 moods.\n\nDecision for the owner: replace the live run-4 page with this candidate? I suggest yes — it only changes the look.";

#[test]
fn a_decision_for_the_owner_line_is_a_question() {
    let q = crate::asks::question_in(L109).expect("L-109 asks");
    assert!(q.trim_start().starts_with("replace the live run-4 page"), "the question is what follows the marker: {q:?}");
    assert!(crate::asks::report_blocks(L109, ""), "the board shows it blocked, not done");
    for asks in [
        "**Decision for the owner:** ship the new gate? I suggest yes",
        "- **Decision for the owner**: ship the new gate? I suggest yes",
        "Decision for the user: ship the new gate?",
        "Owner’s call: keep the nightly timer? I suggest yes",
        "owner's call: keep the nightly timer? I suggest yes",
        "## Question for the owner: which look?",
        "Done.\nFor the owner: swap the page?",
    ] {
        assert!(crate::asks::question_in(asks).is_some(), "{asks:?}");
    }
    // the 12-03 rule stays: a marker in the middle of a line, or a header that asks nothing, asks nothing
    for quiet in [
        "The lead wrote a Decision for the owner: replace the page? in its report",
        "no `QUESTION:` line and no Decision for the owner: anything? here",
        "Decision for the owner: none — it is shipped.",
        "Owner's call: it is shipped.\nWas it hard? yes",
    ] {
        assert!(crate::asks::question_in(quiet).is_none(), "{quiet:?}");
    }
    // `QUESTION:` keeps winning when both are there, and the text after it is still the whole rest
    let both = "Decision for the owner: x?\nQUESTION: which one? I suggest a";
    assert!(crate::asks::question_in(both).unwrap().trim_start().starts_with("x?"), "the first marker line");
}

// ── R1220-9: a numbered item settles only the question it was an item of ────────────────────────

/// #7742, MAIN's list of 12-18, and #7743, the owner's numbered answer (typos kept).
const MAIN_7742: &str = "Open now, split by who's holding it:\n1. Vanta pass — the rebuilt happy: not on the computer until Monday?\n2. Simulator ideas — which to build. Suggested: yes 1 2 3 5.\n3. Hydraziel/cortex wording — is cortex = Codex? I say yes.\n4. Trunk onboarding review — a prio?\n5. Research engine — set it to Claude Code Opus 5.5?\n6. Vanta lead — try Fable if credits allow?";
const OWNER_7743: &str = "1 not on the comupter unril mondey , do what sis bet I sqe 2026 was missing ? 2 ehy? 3 yes 4 still need to review not a prio 5 ok set reserash to claude code opus 5.5 if you what to update sys promp is it for all roles or for a role? 6 was not good enough if tommorow wenhave creadti we see if we set fable to do it.";
const SIM_Q: &str = "Which ideas should I build? I suggest \"yes 1 2 3 5\", then the nightly run.";
const HYDRA_Q: &str = "Is the Hydraziel layer cortex = Codex, as the wording says? I suggest yes.";

fn numbered_setup(st: &AppState, question: &str, title: &str) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    let asked = now_ms() - 20 * HOUR;
    main.messages = vec![assistant(MAIN_7742, asked + 1_000, asked + 2_000), owner_msg(OWNER_7743, asked + 3_000)];
    main.messages[1]["info"]["time"]["created"] = json!(asked + 3_000);
    m.insert(k, main);
    let (k, mut kid) = sess("kid", title, Some("main"), json!({ "status": "blocked", "needs": question, "needs_at": asked - 10 * HOUR, "updated": asked - 10 * HOUR }));
    kid.info["agent"] = json!("lead");
    m.insert(k, kid);
}

/// The regression the 12-20 review asked for: #7743's "3 yes" sent to the simulator lead (`ses_45f969db…`)
/// keeps the simulator's question; the same words sent to the Hydraziel lead settle the Hydraziel one.
#[test]
fn an_item_quote_settles_only_the_question_that_item_was_about() {
    let said = "The owner's answer, word for word: \"3 yes\" — go on.";
    // → the simulator lead: item 3 of MAIN's list was the Hydraziel wording, not the simulator
    let st = tree_state("f1220-sim");
    numbered_setup(&st, SIM_Q, "Simulator lead");
    assert!(quotes_owner(&st.sessions.lock().unwrap()["main"].messages, said, 0), "the words are his — the old guard stopped here");
    assert!(hand_over(&st, "main", "kid", said), "the simulator's question stays open");
    let c = card(&st, "kid");
    assert!(c["needs"].as_str() == Some(SIM_Q) && c["answered_without_owner"].is_object(), "{c}");
    // → the Hydraziel lead: item 3 is its item
    let st = tree_state("f1220-hydra");
    numbered_setup(&st, HYDRA_Q, "Hydraziel yggdrasil layer");
    assert!(!hand_over(&st, "main", "kid", said), "his item 3 settles the Hydraziel question");
    assert_eq!(card(&st, "kid")["needs"], json!(""));
    // item 2, the simulator's own ("2 ehy?" is a question of his: no answer), and the whole message always settles
    let st = tree_state("f1220-whole");
    numbered_setup(&st, SIM_Q, "Simulator lead");
    assert!(!hand_over(&st, "main", "kid", &format!("His whole answer: \"{OWNER_7743}\"")), "quoting the whole message settles it");
    // a list the brain cannot read (no numbered message of MAIN's before his answer) ties nothing: the question stays
    let st = tree_state("f1220-nolist");
    numbered_setup(&st, HYDRA_Q, "Hydraziel yggdrasil layer");
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.remove(0);
    assert!(hand_over(&st, "main", "kid", said), "no list, no tie");
}

// ── R1220-10: "the owner answered" with no answer behind it ─────────────────────────────────────

#[test]
fn a_send_that_says_the_owner_answered_is_checked_against_what_the_brain_received() {
    // nothing from the owner in the window: refused whatever the target holds
    let st = tree_state("f1220-claim-none");
    door(&st);
    let (k, kid) = sess("kid", "Fix lead", Some("main"), json!({ "status": "working" }));
    st.sessions.lock().unwrap().insert(k, kid);
    let none = owner_answer_claim_refusal(&st, "main", "kid", "The owner answered: yes, go ahead and merge it.").expect("no owner message at all");
    assert!(none.contains(OWNER_ANSWER_REFUSED) && none.contains("no message from the owner"), "{none}");
    let out = send(&st, "main", &json!({ "id": "kid", "message": "Answered by the owner, word for word: yes" }));
    assert!(!out.ok && out.output.contains(OWNER_ANSWER_REFUSED), "the send itself is refused: {}", out.output);
    // an old owner message (outside the 12 h window) is no answer either
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages = vec![owner_msg("yes go on", now_ms() - 14 * HOUR)];
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "The owner said yes").is_some());
    // a send that claims nothing is none of this check's business
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "Run the gates again and report.").is_none());
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "per the owner's rule, write no verdicts on GLM").is_none(), "a rule is no answer");

    // the owner wrote, and the target's question is still his: a claim with no quote is refused …
    let st = tree_state("f1220-claim-open");
    let asked = now_ms() - 3 * HOUR;
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        main.messages = vec![owner_msg("yes, replace the live page with the run-4 happy and keep the old one as a backup", asked + HOUR)];
        m.insert(k, main);
        let (k, kid) = sess("kid", "Vanta lead", Some("main"), json!({ "status": "blocked", "needs": "Replace the live run-4 page with this candidate?", "needs_at": asked, "updated": asked }));
        m.insert(k, kid);
    }
    let paraphrase = "Answered by the owner: yes, replace the page — word for word what he wants.";
    let no = owner_answer_claim_refusal(&st, "main", "kid", paraphrase).expect("question still open");
    assert!(no.contains(OWNER_ANSWER_REFUSED) && no.contains("QUESTION for the user is still open"), "{no}");
    // … and delivered when it quotes his words
    let quoted = "The owner's answer, word for word: \"yes, replace the live page with the run-4 happy and keep the old one as a backup\"";
    assert!(owner_answer_claim_refusal(&st, "main", "kid", quoted).is_none());
    // a claim that sits on a target with no open question is not refused for that
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "The owner said yes to the plan (he wrote it above).").is_some(), "…but this one's question is open");
    st.sessions.lock().unwrap().get_mut("kid").unwrap().info["card"]["needs"] = json!("");
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "The owner said yes to the plan.").is_none());
}

// ── R1220-12: a queued send is read again when it is delivered ──────────────────────────────────

/// The target was mid-turn when the send arrived; that turn ended with a NEW question for the owner.
fn queued_setup(st: &AppState, reply: &str, reply_done_after_send: bool, owner: &[(&str, u64)]) -> String {
    let sent = now_ms() - 60_000;
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    main.messages = owner.iter().map(|(t, at)| owner_msg(t, *at)).collect();
    m.insert(k, main);
    let (k, mut kid) = sess("kid", "Vanta lead", Some("main"), json!({ "status": "working" }));
    kid.info["agent"] = json!("lead");
    let mut q = make_message("kid", "user", vec![text_part("Yes to your question: make the happy page the live one now.")]);
    q["info"]["time"]["created"] = json!(sent);
    q["info"]["meta"] = json!({ "origin": "main", "from": { "session": "main", "title": "[MAIN]" } });
    let qid = q["info"]["id"].as_str().unwrap().to_string();
    let done = if reply_done_after_send { sent + 20_000 } else { sent - 20_000 };
    let mut r = make_message("kid", "assistant", vec![text_part(reply)]);
    r["info"]["time"]["created"] = json!(sent - 90_000);
    r["info"]["time"]["completed"] = json!(done);
    kid.messages = vec![r, q];
    m.insert(k, kid);
    qid
}

#[test]
fn a_queued_send_is_read_again_when_the_target_asked_the_owner_meanwhile() {
    let reply = "Built it.\nQUESTION: Which page did you mean — run 4's happy version? I suggest run 4";
    let st = tree_state("f1220-queued");
    let qid = queued_setup(&st, reply, true, &[]);
    assert!(recheck_queued_send(&st, "kid", &qid, Some("main")), "tagged");
    let s = st.sessions.lock().unwrap();
    let turn = s["kid"].messages.iter().find(|m| m["info"]["id"].as_str() == Some(&qid)).unwrap();
    assert!(message_text(turn).contains(KEPT_FOR_CHILD), "the child is told it is not his answer: {turn}");
    let c = &s["kid"].info["card"];
    assert!(c["needs"].as_str().unwrap().starts_with("Which page did you mean"), "{c}");
    assert!(c["answered_without_owner"]["queued"] == true && c["needs_at"].is_u64(), "{c}");
    drop(s);
    // once only
    assert!(!recheck_queued_send(&st, "kid", &qid, Some("main")));

    // a reply from BEFORE the send (the question was there when it was sent: `hand_over` judged it then)
    let st = tree_state("f1220-queued-old");
    let qid = queued_setup(&st, reply, false, &[]);
    assert!(!recheck_queued_send(&st, "kid", &qid, Some("main")));
    // a reply with no question
    let st = tree_state("f1220-queued-none");
    let qid = queued_setup(&st, "Built it. Nothing to ask.", true, &[]);
    assert!(!recheck_queued_send(&st, "kid", &qid, Some("main")));
    assert!(card(&st, "kid")["answered_without_owner"].is_null());
    // the owner's own words, after the question and in the send, settle it
    let st = tree_state("f1220-queued-quoted");
    let qid = queued_setup(&st, reply, true, &[("run four happy version is the one I meant, make it live", now_ms() - 30_000)]);
    with_session(&st, "kid", |s| {
        let t = s.messages.iter_mut().find(|m| m["info"]["id"].as_str() == Some(&qid)).unwrap();
        t["parts"] = json!([text_part("The owner's answer: \"run four happy version is the one I meant, make it live\"")]);
    });
    assert!(!recheck_queued_send(&st, "kid", &qid, Some("main")), "his quoted answer is no blind delivery");
    // a send from a session that is not the door is left alone
    let st = tree_state("f1220-queued-peer");
    let qid = queued_setup(&st, reply, true, &[]);
    st.sessions.lock().unwrap().get_mut("main").unwrap().info["agent"] = json!("lead");
    assert!(!recheck_queued_send(&st, "kid", &qid, Some("main")));
}

// ── R1220-4: reports no wake is on the way for ──────────────────────────────────────────────────

fn event(id: &str, relevance: &str, delivered: bool) -> Value {
    json!({ "id": id, "at": now_ms() - 5_000, "from": "external", "title": "[trunk] day 12-19: 12 failed", "body": "trunk day", "status": "done", "headline": "trunk day", "needs": "", "relevance": relevance, "delivered": delivered })
}

#[tokio::test]
async fn reports_nobody_will_wake_for_are_woken_by_the_minute_sweep() {
    let st = tree_state("f1220-sweep");
    door(&st);
    // nothing waits
    assert!(door_pending_sweep(&st).is_empty());
    // the 07:00 trunk day line, filed, no wake on the way (the timer died with a restart; retries spent)
    with_session(&st, "main", |s| s.inbox = vec![event("e1", "worth_knowing", false), event("e0", "routine", false)]);
    assert_eq!(door_pending_sweep(&st), vec!["main".to_string()], "woken");
    assert!(st.wakes.lock().unwrap().contains("main"));
    // one wake at a time
    assert!(door_pending_sweep(&st).is_empty(), "a wake is on the way");
    st.wakes.lock().unwrap().clear();
    // the failed wake's own backoff is on disk and kept: not before it
    with_session(&st, "main", |s| s.info["wake_retry"] = json!({ "n": 2, "at": now_ms(), "next_at": now_ms() + 600_000 }));
    assert!(door_pending_sweep(&st).is_empty(), "inside the backoff");
    with_session(&st, "main", |s| s.info["wake_retry"]["next_at"] = json!(now_ms() - 1));
    assert_eq!(door_pending_sweep(&st).len(), 1, "past it");
    st.wakes.lock().unwrap().clear();
    // delivered, routine-only, paused and archived ones are left alone
    with_session(&st, "main", |s| s.inbox = vec![event("e1", "worth_knowing", true), event("e0", "routine", false)]);
    assert!(door_pending_sweep(&st).is_empty());
    with_session(&st, "main", |s| {
        s.inbox = vec![event("e1", "worth_knowing", false)];
        s.info["paused"] = json!({ "until": now_ms() + HOUR });
    });
    assert!(door_pending_sweep(&st).is_empty(), "paused until its engine is back");
}

/// 12-20 07:00–08:41: five tries, then nothing — the line waited "for a wake of its own". Now the tries
/// end and an hourly heartbeat takes over (the sweep), and the backoff is on disk.
#[tokio::test]
async fn spent_wake_retries_hand_over_to_a_slow_heartbeat() {
    let st = tree_state("f1220-heartbeat");
    door(&st);
    let mut wake = make_message("main", "user", vec![text_part("[inbox] Reports from your sessions since the user last heard from you:\n- trunk day")]);
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["e1"] });
    let wid = wake["info"]["id"].as_str().unwrap().to_string();
    let mut reply = make_message("main", "assistant", vec![text_part("")]);
    reply["info"]["parentID"] = json!(wid);
    reply["info"]["time"]["completed"] = json!(now_ms());
    {
        let mut m = st.sessions.lock().unwrap();
        let main = m.get_mut("main").unwrap();
        main.messages = vec![wake, reply];
        main.inbox = vec![event("e1", "worth_knowing", true)];
        main.info["wake_retry"] = json!({ "n": WAKE_RETRY_MAX, "at": now_ms() });
    }
    let err: Result<Value, String> = Err(crate::provider::key_balance_message("z.ai"));
    assert_eq!(retry_failed_wake(&st, "main", &wid, &err), 1, "the line goes back in the inbox");
    assert!(!st.wakes.lock().unwrap().contains("main"), "no retry any more");
    let next = st.sessions.lock().unwrap()["main"].info["wake_retry"]["next_at"].as_u64().expect("the heartbeat is on disk");
    assert!(next > now_ms() + HOUR - 5_000 && next <= now_ms() + HOUR + 5_000, "one hour on: {next}");
    // before it: quiet. at it: one wake, with the line still in the inbox
    assert!(door_pending_sweep(&st).is_empty());
    with_session(&st, "main", |s| s.info["wake_retry"]["next_at"] = json!(now_ms() - 1));
    assert_eq!(door_pending_sweep(&st), vec!["main".to_string()]);
    assert!(st.sessions.lock().unwrap()["main"].inbox[0]["delivered"] == false, "still there until a wake takes it");
}

// ── R1220-2: the refused key is said on the phone ───────────────────────────────────────────────

fn failed_wake_of_main(st: &AppState) -> String {
    let mut wake = make_message("main", "user", vec![text_part("[inbox] Reports from your sessions since the user last heard from you:\n- trunk day")]);
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["e1"] });
    let wid = wake["info"]["id"].as_str().unwrap().to_string();
    let mut reply = make_message("main", "assistant", vec![text_part("")]);
    reply["info"]["parentID"] = json!(wid);
    reply["info"]["time"]["completed"] = json!(now_ms());
    let mut m = st.sessions.lock().unwrap();
    let main = m.get_mut("main").unwrap();
    main.messages.push(wake);
    main.messages.push(reply);
    main.inbox = vec![event("e1", "worth_knowing", true)];
    wid
}

fn notices(st: &AppState) -> Vec<String> {
    st.sessions.lock().unwrap()["main"]
        .messages
        .iter()
        .filter(|m| m["info"]["meta"]["engine_notice"] == true)
        .map(|m| m["parts"][0]["text"].as_str().unwrap_or_default().to_string())
        .collect()
}

#[tokio::test]
async fn a_refused_key_is_said_in_mains_chat_once_per_outage() {
    let st = tree_state("f1220-refused");
    door(&st);
    let err: Result<Value, String> = Err(crate::provider::key_balance_message("z.ai"));
    for _ in 0..4 {
        let wid = failed_wake_of_main(&st);
        retry_failed_wake(&st, "main", &wid, &err);
    }
    let said = notices(&st);
    assert_eq!(said.len(), 1, "once, not once per retry: {said:?}");
    assert!(said[0].starts_with("MAIN is not answering") && said[0].contains("z.ai refused this computer's key") && said[0].contains("Nothing is lost"), "{}", said[0]);
    assert!(said[0].contains("recharge z.ai, or give this computer another key"), "what to do: {}", said[0]);
    {
        let s = st.sessions.lock().unwrap();
        let n = s["main"].messages.iter().find(|m| m["info"]["meta"]["engine_notice"] == true).unwrap();
        assert_eq!(n["info"]["role"], json!("assistant"));
        assert_eq!(n["info"]["meta"]["folded"], json!(true), "the model never reads it back");
        assert_eq!(n["parts"][0]["notice"], json!(true), "shown as a brain line, never as MAIN's reply");
        assert!(n["info"]["time"]["completed"].is_u64(), "a finished message");
        assert!(message_text(n).is_empty(), "no reply text for a digest or the quiet check");
    }
    // another kind of failure says nothing of keys
    let st2 = tree_state("f1220-refused-other");
    door(&st2);
    let wid = failed_wake_of_main(&st2);
    retry_failed_wake(&st2, "main", &wid, &Err("error sending request for url (https://api.z.ai/api/anthropic/v1/messages)".into()));
    assert!(notices(&st2).is_empty());
    // a session that is not the door is not announced in a chat
    // the wake going through again ends the outage, and says so
    let wid = failed_wake_of_main(&st);
    retry_failed_wake(&st, "main", &wid, &Ok(json!({})));
    let said = notices(&st);
    assert_eq!(said.len(), 2, "{said:?}");
    assert!(said[1].starts_with("MAIN is answering again"), "{}", said[1]);
    assert!(st.sessions.lock().unwrap()["main"].info["engine_refused"].is_null());
    // a second outage is a new notice
    let wid = failed_wake_of_main(&st);
    retry_failed_wake(&st, "main", &wid, &err);
    assert_eq!(notices(&st).len(), 3);
}

// ── R1220-5: the engine-fallback line says why ──────────────────────────────────────────────────

#[test]
fn a_move_off_a_refused_key_says_so_and_names_the_way_back() {
    let from = crate::Target { engine: None, model: "glm-5.3-flash".into(), variant: None };
    let to = crate::Target { engine: Some(crate::harness::Kind::Claude), model: "sonnet".into(), variant: None };
    let refused = crate::usage::Avail::Out { why: format!("hit its limit ({})", crate::provider::key_balance_message("z.ai")), resets_at: None };
    let line = crate::move_line(&from, &to, &refused);
    assert!(
        line.starts_with("↪ z.ai refused this computer's key (no balance or plan)") && line.contains("continues on claude/sonnet") && line.contains("takes over again by itself once its key works"),
        "{line}"
    );
    assert!(!line.contains("is out"), "no reset is named: {line}");
    // a quota stop keeps its own wording
    let quota = crate::usage::Avail::Out { why: "hit its limit (5-hour window)".into(), resets_at: Some(now_ms() + HOUR) };
    assert!(crate::move_line(&from, &to, &quota).contains("is out until"));
    assert_eq!(crate::provider::key_refusal_provider(&crate::provider::key_balance_message("Anthropic")), Some("Anthropic"));
    assert_eq!(crate::provider::key_refusal_provider("error sending request"), None);
}

// ── R1220-11: a folded list keeps its items ─────────────────────────────────────────────────────

fn turn(id: &str, role: &str, text: &str, at: u64) -> Value {
    let mut m = make_message("main", role, vec![text_part(text)]);
    m["info"]["id"] = json!(id);
    m["info"]["time"]["created"] = json!(at);
    if role == "assistant" {
        m["info"]["time"]["completed"] = json!(at + 1);
    }
    m
}

#[test]
fn folding_an_owner_exchange_keeps_every_item_of_a_numbered_list() {
    // MAIN's #7742 list, the owner's #7743 numbered answer, then enough turns to age both out
    let mut msgs = vec![
        turn("u1", "user", "what is open?", 1_000),
        turn("a1", "assistant", MAIN_7742, 1_100),
        turn("u2", "user", OWNER_7743, 2_000),
        turn("a2", "assistant", "Sent 3 to Hydraziel, 6 to the Vanta lead.", 2_100),
        turn("u3", "user", "and the nightly?", 3_000),
        turn("a3", "assistant", "On.", 3_100),
        turn("u4", "user", "status?", 4_000),
        turn("a4", "assistant", "All quiet.", 4_100),
    ];
    crate::collapse_stale_owner(&mut msgs);
    let d1 = msgs[0]["info"]["meta"]["digest"].as_str().expect("folded").to_string();
    // before: "[earlier turn] what is open? => Open now, split by who's holding it:" — the list was gone
    assert!(d1.starts_with("[earlier turn] what is open? => Open now, split by who's holding it:"), "{d1}");
    for n in 1..=6 {
        assert!(d1.contains(&format!("{n} ")), "item {n} is in the digest: {d1}");
    }
    assert!(d1.contains("Simulator ideas") && d1.contains("Hydraziel/cortex wording") && d1.contains("Vanta lead"), "{d1}");
    assert_eq!(msgs[1]["info"]["meta"]["folded"], json!(true), "the stored reply is folded out of the model's view only");
    let d2 = msgs[2]["info"]["meta"]["digest"].as_str().expect("folded").to_string();
    // the owner's answer: every item's head, not only the first 160 characters
    for head in ["1 not on the comupter", "2 ehy", "3 yes", "4 still need to review", "5 ok set reserash", "6 was not good enough"] {
        assert!(d2.contains(head), "{head:?} in {d2}");
    }
    // an exchange without a list folds as before
    assert!(msgs[4]["info"]["meta"]["digest"].is_null(), "the two newest stay whole");
}
