//! 12-18 (friction: the QUESTION guard re-asks answered questions; "(qiuet)" on the phone) and the
//! 12-16 research F1–F3: quote matching that ignores quote marks, a send that leaves an already
//! asked question as "already put", the board's latest fact, a re-worded question, the quiet
//! marker, an owner question never relayed as his answer, a fix's deploy never the owner's.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::AppState;

const HOUR: u64 = 3_600_000;

/// MAIN (the door) + a child with an open question; `owner` = the owner's messages in MAIN's record.
fn setup(st: &AppState, question: &str, owner: &[(&str, u64)], card_extra: Value) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    main.messages = owner.iter().map(|(t, at)| owner_msg(t, *at)).collect();
    m.insert(k, main);
    let mut card = json!({ "status": "blocked", "needs": question, "needs_at": now_ms() - 20 * HOUR, "updated": now_ms() - 20 * HOUR });
    for (k, v) in card_extra.as_object().into_iter().flatten() {
        card[k] = v.clone();
    }
    let (k, mut child) = sess("kid", "Vanta Astra prep lead", Some("main"), card);
    child.info["agent"] = json!("lead");
    m.insert(k, child);
}

fn card(st: &AppState) -> Value {
    st.sessions.lock().unwrap()["kid"].info["card"].clone()
}

// ── B1 (+F2): quote marks carry no words ────────────────────────────────────────────────────────

/// #7693 (the owner) and #7694 (MAIN's relay, the owner's inner `"` turned into `'` because the
/// whole sits in quotes): the guard said "quotes no answer" and the wake brought the question back.
const OWNER_7693: &str = "For vanta I think we should asj the lead to do what was asked by a designer \"make it as good as possible with latest movies must go for it\" and see if he can do it if he doens t woek we wait mondey for the oracle";
const MAIN_7694: &str = "The owner's answer, word for word: \"For vanta I think we should asj the lead to do what was asked by a designer 'make it as good as possible with latest movies must go for it' and see if he can do it if he doens t woek we wait mondey for the oracle\".\n\nRead: you take the video pass yourself now.";

#[test]
fn a_quote_with_its_inner_quote_marks_changed_is_still_the_owners_words() {
    let st = tree_state("qg-b1");
    let asked = now_ms() - 20 * HOUR;
    setup(&st, "Take the video pass yourself, or wait for the oracle? I suggest wait", &[(OWNER_7693, asked + 10 * HOUR)], json!({ "asked_at": asked + 1000 }));
    let owner = st.sessions.lock().unwrap()["main"].messages.clone();
    assert!(quotes_owner(&owner, MAIN_7694, asked), "#7694 quotes #7693");
    assert!(quotes_owner(&owner, &MAIN_7694.replace('\'', "’"), asked), "curly apostrophes too");
    // so the send settles the question: no keep, no stamp, the question leaves the card
    assert!(!hand_over(&st, "main", "kid", MAIN_7694));
    let c = card(&st);
    assert!(c["needs"] == "" && c["answered_without_owner"].is_null() && c["deferred"].is_null(), "{c}");
    // a paraphrase quotes nobody
    let st = tree_state("qg-b1b");
    setup(&st, "Take the video pass yourself, or wait for the oracle? I suggest wait", &[(OWNER_7693, asked + 10 * HOUR)], json!({}));
    assert!(hand_over(&st, "main", "kid", "Owner's answer: go for it with the latest movies, else wait for the oracle on Monday."));
}

#[test]
fn a_faithful_quote_with_typo_fixes_and_editorial_brackets_counts() {
    // 12-15 #7281: MAIN fixed his typos and put "[run 2's code]" for "scn pass"
    let owner = vec![owner_msg("let it finish the old run it is independant of the other one and scn pass promtp to run 2 only", 5_000)];
    let said = "The owner's answer: \"let it finish the old run it is independent of the other one and [run 2's code] pass the prompt to run 2 only\"";
    assert!(quotes_owner(&owner, said, 1_000));
    // an ellipsis cut, each piece his
    assert!(quotes_owner(&owner, "\"let it finish the old run it is ... pass promtp to run 2 only\"", 1_000));
    // five of his words in a row inside a long span of MAIN's own
    assert!(quotes_owner(&owner, "\"let it finish the old run — and then we will see what the oracle says tomorrow\"", 1_000));
    // four of them and the rest MAIN's: no
    assert!(!quotes_owner(&owner, "\"it is independant of everything the oracle says tomorrow and then more words follow here\"", 1_000));
    // words from before the question do not count, as before
    assert!(!quotes_owner(&owner, said, 6_000));
    // short answers still need the whole message
    let yes = vec![owner_msg("yes", 5_000)];
    assert!(quotes_owner(&yes, "the owner said \"Yes\"", 1_000));
    assert!(!quotes_owner(&owner, "\"it\"", 1_000));
}

#[test]
fn the_go_guard_reads_quotes_the_same_way() {
    let owner = vec![owner_msg("yes go ahead and ship the \"artifact\" fix tonight please", 5_000)];
    assert!(crate::go_guard::quotes_owner_go(&owner, "Owner: \"yes go ahead and ship the 'artifact' fix tonight please\"", 1_000));
}

/// 12-15 #7275: his QUESTION relayed as "Owner's answer".
#[test]
fn an_owner_question_is_never_his_answer() {
    let owner = vec![owner_msg("what happens to the old run if you start it again from the copy?", 5_000)];
    assert!(!quotes_owner(&owner, "Owner's answer: \"what happens to the old run if you start it again from the copy?\"", 1_000));
    // a short question-shaped yes is his answer still
    let yes = vec![owner_msg("yes?", 5_000)];
    assert!(quotes_owner(&yes, "the user said \"yes?\"", 1_000));
}

// ── B2 (+F1, F3): a question already put to the owner stays "already put" ───────────────────────

const DEFERRED_7706: &str = "The 'face listens to you' question stays with the owner — no answer yet; don't start it.";
const FACE_Q: &str = "Do you want a separate storyboard for \"the face listens to you\", started once duplex is live? I suggest yes.";

#[test]
fn a_send_to_a_question_the_owner_was_already_asked_does_not_mark_it_answered() {
    let st = tree_state("qg-b2");
    let asked = now_ms() - 3 * HOUR;
    setup(&st, FACE_Q, &[], json!({ "asked_at": asked, "needs_at": asked - 1000 }));
    assert!(hand_over(&st, "main", "kid", DEFERRED_7706), "the question stays");
    let c = card(&st);
    assert_eq!((c["needs"].as_str(), c["asked_at"].as_u64()), (Some(FACE_Q), Some(asked)), "{c}");
    assert!(c["answered_without_owner"].is_null(), "no 'answered without the owner': {c}");
    assert!(c["deferred"].is_object(), "{c}");
    let note = kept_note(&st, "kid");
    assert!(note.contains("still open, put to the user at") && note.contains("don't ask again until they answer"), "{note}");
    // a question NOT yet put to him keeps the old word and the old flag
    let st = tree_state("qg-b2b");
    setup(&st, FACE_Q, &[], json!({}));
    assert!(hand_over(&st, "main", "kid", "yes, do it"));
    assert!(card(&st)["answered_without_owner"].is_object() && card(&st)["deferred"].is_null());
    assert_eq!(kept_note(&st, "kid"), KEPT_QUESTION);
}

/// F3: the child is told that its open question means MAIN's words are not the user's answer.
#[tokio::test]
async fn the_child_is_told_its_question_is_still_open() {
    let st = tree_state("qg-f3");
    setup(&st, FACE_Q, &[], json!({ "asked_at": now_ms() - HOUR }));
    let out = send(&st, "main", &json!({ "id": "kid", "message": DEFERRED_7706 }));
    let txt = out.output.clone();
    assert!(txt.contains("put to the user at") && txt.contains("don't ask again"), "{txt}");
    let s = st.sessions.lock().unwrap();
    let last = s["kid"].messages.iter().rev().find(|m| m["info"]["role"] == "user").expect("the message");
    let text = message_text(last);
    assert!(text.contains(DEFERRED_7706) && text.contains(KEPT_FOR_CHILD), "{text}");
    drop(s);
    // a send that settles it carries no such note
    let st = tree_state("qg-f3b");
    setup(&st, "Which colour? I suggest blue", &[("blue it is, go ahead please", now_ms() - HOUR)], json!({}));
    send(&st, "main", &json!({ "id": "kid", "message": "Owner: \"blue it is, go ahead please\"" }));
    let s = st.sessions.lock().unwrap();
    let last = s["kid"].messages.iter().rev().find(|m| m["info"]["role"] == "user").unwrap();
    assert!(!message_text(last).contains(KEPT_FOR_CHILD));
}

/// F1: a Broken fix's deploy is the coordinator's call — the guard does not hold it; keys, access
/// and money stay the owner's, and a send that credits him with unquoted words is still held.
#[test]
fn a_fix_deploy_question_is_not_held_by_the_guard() {
    let deploy_q = "Deploy the fix for the artifact 401 now? I suggest yes";
    let st = tree_state("qg-f1");
    setup(&st, deploy_q, &[], json!({}));
    assert!(!hand_over(&st, "main", "kid", "Yes — deploy it, that is my call as coordinator."));
    assert_eq!(card(&st)["needs"], "", "answered, not nagged: {}", card(&st));
    // credited to the owner without a quote: held
    let st = tree_state("qg-f1b");
    setup(&st, deploy_q, &[], json!({}));
    assert!(hand_over(&st, "main", "kid", "The owner said yes, deploy it."));
    // keys and access stay his
    let st = tree_state("qg-f1c");
    setup(&st, "Release the fix with the new API key? Which key should I use?", &[], json!({}));
    assert!(hand_over(&st, "main", "kid", "Use the old one."));
    // a question that is not a deploy of a fix is held as before (RY)
    let st = tree_state("qg-f1d");
    setup(&st, "Re-pin the preregistration? I suggest yes", &[], json!({}));
    assert!(hand_over(&st, "main", "kid", "YES — re-pin it."));
}

// ── B3 + B4: the board and the wake say what is true ───────────────────────────────────────────

fn line(st: &AppState) -> String {
    let s = st.sessions.lock().unwrap();
    card_line(st, "kid", &s["kid"], 0)
}

#[test]
fn the_board_says_already_put_once_the_owner_was_given_the_question() {
    let st = tree_state("qg-b3");
    let t = now_ms() - 2 * HOUR;
    // MAIN answered it without him and he was not told yet: still theirs
    setup(&st, FACE_Q, &[], json!({ "answered_without_owner": { "at": t, "by": "[MAIN]" } }));
    assert!(line(&st).contains("still theirs"), "{}", line(&st));
    // told on a wake: already put (told_at)
    with_session(&st, "kid", |s| s.info["card"]["answered_without_owner"]["told_at"] = json!(t + 1000));
    let l = line(&st);
    assert!(l.contains("already put to the user at") && !l.contains("still theirs"), "{l}");
    // asked earlier than MAIN's answer (12-17 18:37): already put, never "still theirs"
    let st = tree_state("qg-b3b");
    setup(&st, FACE_Q, &[], json!({ "asked_at": t - 1000, "answered_without_owner": { "at": t, "by": "[MAIN]" } }));
    let l = line(&st);
    assert!(l.contains("already put to the user at") && !l.contains("still theirs"), "{l}");
}

#[test]
fn a_report_after_a_deferral_carries_the_question_as_already_put() {
    let st = tree_state("qg-b4");
    let asked = now_ms() - 3 * HOUR;
    setup(&st, FACE_Q, &[], json!({ "asked_at": asked, "needs_at": asked - 1000 }));
    assert!(hand_over(&st, "main", "kid", DEFERRED_7706));
    // the child runs on and files a report with no question of its own (#7708's 18:58 report)
    with_session(&st, "kid", |s| {
        let mut ran = crate::make_message("kid", "assistant", vec![text_part("rebuilt, matches")]);
        ran["info"]["time"]["created"] = json!(now_ms() + 1);
        s.messages.push(ran);
    });
    let mut ev = json!({ "id": "e1", "at": now_ms() + 5, "from": "kid", "title": "Voice full-duplex lead", "status": "done", "headline": "provenance flag was my own error", "needs": "", "relevance": "worth_knowing", "delivered": false });
    keep_owner_question(&st, "kid", &mut ev);
    assert_eq!(ev["needs"], FACE_Q, "the deferred question does not vanish on a done report: {ev}");
    assert_eq!(ev["asked_at"].as_u64(), Some(asked));
    assert!(!answered_untold(&ev), "{ev}");
    let t = door_wake_text(&[ev.clone()]);
    assert!(t.contains("already put to them at") && !t.contains("still theirs"), "{t}");
    write_card(&st, "kid", &ev);
    let l = line(&st);
    assert!(l.contains("NEEDS:") && l.contains("already put to the user at"), "the board keeps it visible: {l}");
    // and it is no new ask: a report that only carries it makes MAIN answer for its result, not for the question
    let mut q_only = ev.clone();
    q_only["status"] = json!("working");
    assert!(!makes_door_answer(&q_only), "{q_only}");
    // the owner's quoted answer settles it for good
    let owner = vec![owner_msg("yes build the storyboard for the face please", now_ms() + 10)];
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages = owner;
    assert!(!hand_over(&st, "main", "kid", "The owner's answer: \"yes build the storyboard for the face please\""));
    assert!(card(&st)["needs"] == "" && card(&st)["deferred"].is_null(), "{}", card(&st));
}

#[test]
fn an_answered_untold_question_never_beats_an_earlier_ask() {
    let e = json!({ "answered_without_owner": { "at": 5 }, "asked_at": 3 });
    assert!(!answered_untold(&e));
    assert!(answered_untold(&json!({ "answered_without_owner": { "at": 5 } })));
    // the wake: asked at 3, so stamping puts nothing new to the user
    let mut told = e.clone();
    told["needs"] = json!("Q? I suggest y");
    told["status"] = json!("blocked");
    assert!(!makes_door_answer(&told));
}

// ── B5: a re-worded question is the same ask ────────────────────────────────────────────────────

#[test]
fn a_reworded_question_keeps_its_stamps() {
    let st = tree_state("qg-b5");
    let asked = now_ms() - 3 * HOUR;
    setup(&st, FACE_Q, &[], json!({ "asked_at": asked, "needs_at": asked - 1000 }));
    // the duplex lead's #11: the same ask with the artifact link and another tail
    let q11 = "Do you want a separate storyboard for \"the face listens to you\" (/api/artifact/voice-sense-answer.html), now that duplex is live? I suggest yes.";
    assert!(same_question(FACE_Q, q11));
    let ev = json!({ "id": "e", "from": "kid", "status": "blocked", "headline": "waits", "needs": q11, "relevance": "needs_you" });
    write_card(&st, "kid", &ev);
    let c = card(&st);
    assert_eq!((c["needs"].as_str(), c["asked_at"].as_u64(), c["needs_at"].as_u64()), (Some(q11), Some(asked), Some(asked - 1000)), "{c}");
    // the wake sees it as put before (the same question in an earlier delivered report)
    let a = json!({ "id": "a", "at": 1, "from": "kid", "status": "blocked", "needs": FACE_Q, "delivered": true });
    let b = json!({ "id": "b", "at": 2, "from": "kid", "status": "blocked", "needs": q11, "delivered": false });
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox = vec![a, b.clone()];
    let mut evs = vec![b];
    mark_repeat_asks(&st, "main", &mut evs);
    assert_eq!(evs[0]["asked_before"], json!(true), "{}", evs[0]);
    // another question is a new one: the stamps go
    let other = json!({ "id": "e2", "from": "kid", "status": "blocked", "headline": "waits", "needs": "Which codec should the film use, VP9 or H.264? I suggest VP9", "relevance": "needs_you" });
    write_card(&st, "kid", &other);
    assert!(card(&st)["asked_at"].is_null(), "{}", card(&st));
    assert!(!same_question("Ship it?", "Ship it now?"), "too short to call the same");
    assert!(same_question("Should I build the offline marker for loki? I suggest yes", "Should I build the offline marker for loki? I suggest yes — it is small"));
    assert!(!same_question("Which codec should the film use? I suggest VP9", "Do you want a separate storyboard for the face? I suggest yes"));
}

// ── B6 ──────────────────────────────────────────────────────────────────────────────────────────

#[test]
fn a_mistyped_quiet_marker_is_quiet() {
    for t in ["(quiet)", "(qiuet)", "(quite)", "(queit)", "(quet)", "(quiett)", "(quiat)", " (Qiuet). ", "**(qiuet)**", "(quit)", "quiet", "Quiet."] {
        assert!(crate::is_quiet(t), "{t:?}");
    }
    for t in ["(quiz)", "(quote)", "(suite)", "(qiuet) but done", "Saved. (qiuet)", "(qiueet)", "(yes)", "(quietly)", "( qiuet )", "(qu1et)", "()", ""] {
        assert!(!crate::is_quiet(t), "{t:?}");
    }
    // #7692: the reply is stamped internal like a (quiet) one
    let mut m = crate::make_message("main", "assistant", vec![text_part("(qiuet)")]);
    crate::stamp_quiet(&mut m);
    assert_eq!(m["info"]["meta"]["internal"], json!(true));
}

// ── F5: the children's prompts ─────────────────────────────────────────────────────────────────

#[test]
fn a_fixs_deploy_is_never_the_users_question_in_the_role_prompts() {
    for p in [crate::profiles::FIX_PROMPT, crate::profiles::BUILD_PROMPT] {
        assert!(p.contains("never the user's question") && p.contains("deploy"), "{p}");
    }
    assert!(crate::profiles::INTEGRATOR_PROMPT.contains("never the user's question"));
}
