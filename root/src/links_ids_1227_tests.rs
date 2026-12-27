//! Coordinator evaluation 12-27, the second "Nova" install of 12-26 17:07.
//! R1227-26: MAIN read the first install by its id without the `ses_`, got "no such session", and started another
//! one beside it. R1227-27: a session asked the owner to run a script with sudo, took the question back a minute
//! later (the script was wrong), and the question came back in MAIN's reply at 17:16 and in the 18:18 roll-up.
//! (R1227-25, the dropped link, is tested in `relay.rs`.)

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;
use crate::claim_guard_tests::{says, scripted};
use crate::{AppState, door_asks, message_text, with_session};

const NOVA: &str = "ses_0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const BARE: &str = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";

fn board(tag: &str) -> AppState {
    let st = tree_state(&format!("links-ids-{tag}"));
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
    for (id, title) in [(NOVA, "New root on the Mac"), ("lab", "Fix: lab model"), ("lead", "Release lead")] {
        let (k, s) = sess(id, title, Some("main"), json!({ "status": "working" }));
        m.insert(k, s);
    }
    drop(m);
    st
}

/// R1227-26. BASE: "no such session — use sessions_find".
#[test]
fn an_id_without_its_prefix_is_that_session() {
    let st = board("bare");
    let out = read(&st, "main", &json!({ "id": BARE }));
    assert!(out.ok && out.output.contains(&format!("\"New root on the Mac\" (id={NOVA})")), "{}", out.output);
    for key in [BARE.to_uppercase(), format!("  {BARE} "), NOVA.to_string()] {
        assert_eq!(resolve(&st.sessions.lock().unwrap(), &key).as_deref(), Some(NOVA), "{key}");
    }
    // every tool that takes an id asks the same function; one that changes something:
    let out = close(&st, "main", &json!({ "id": BARE }));
    assert!(out.ok && is_archived(&st.sessions.lock().unwrap()[NOVA]), "{}", out.output);
    // what it may not touch stays out of reach without the prefix too
    let out = read(&st, "lead", &json!({ "id": BARE }));
    assert!(!out.ok && out.output == "not in your subtree", "{}", out.output);
}

/// A mistyped id without its prefix is still never acted on; the refusal names the one it is near to, as with it.
#[test]
fn a_mistyped_id_without_its_prefix_names_the_nearest_and_does_nothing() {
    let st = board("bare-typo");
    let out = close(&st, "main", &json!({ "id": "0a1b2c3d4e5f60718293a4b5c6d7" }));
    assert!(!out.ok && out.output.contains(&format!("did you mean \"New root on the Mac\" (id={NOVA})")), "{}", out.output);
    assert!(!is_archived(&st.sessions.lock().unwrap()[NOVA]));
    assert_eq!(close(&st, "main", &json!({ "id": "0a1b" })).output, "no such session — use sessions_find");
}

const SUDO: &str = "Can you run `ssh -t mac-host 'sudo bash ~/nova-root-setup.sh'` (or `sudo bash ~/nova-root-setup.sh` on the Mac Studio) and reply when done — and should `nova`'s other roles run on `root` until you log in as `nova`? I suggest running it now.";
/// The session's own words a minute later (shortened).
const TAKEN_BACK: &str = "I stopped before installing `nova`: another session is already installing it the right way.\n\n**Please withdraw my earlier question.** A fallback run of this session asked the owner to run `sudo bash ~/nova-root-setup.sh`. That should not be run: it creates a separate user. I deleted the script.";
/// MAIN's line at 17:16 (#9514): the question taken back, and in the same line one that is open.
const REVIVED: &str = "- **Nova on the Mac** — waiting on you: the install script is ready (`nova-root-setup.sh`, run with sudo on the Mac Studio) and the session asks you to approve Nova at https://home.example/add-root with code **123456**, before 17:34 CET. I suggest yes, on a signed-in admin device.";

fn ev(id: &str, from: &str, status: &str, needs: &str, body: &str) -> Value {
    json!({ "id": id, "at": now_ms(), "from": from, "title": "Fix: lab model", "status": status, "headline": "the Mac install", "summary": "", "needs": needs,
            "relevance": if needs.is_empty() { "worth_knowing" } else { "needs_you" }, "body": body, "delivered": false })
}

/// The report `accept_report` files (the session ran on another root), as the next wake reads it.
fn file(st: &AppState, sid: &str, e: Value) -> Value {
    with_session(st, sid, |s| s.info["remote"] = json!({ "root": "omarchy-lab", "id": "ses_there" }));
    let id = e["id"].clone();
    assert!(accept_report(st, sid, e));
    let mut one = vec![st.sessions.lock().unwrap()["main"].inbox.iter().find(|x| x["id"] == id).cloned().unwrap()];
    mark_repeat_asks(st, "main", &mut one);
    one.remove(0)
}

fn given(st: &AppState) {
    with_session(st, "main", |s| s.inbox.iter_mut().for_each(|e| e["delivered"] = json!(true)));
}

/// The sudo question, asked and put to the owner.
fn asked(st: &AppState) {
    let e = file(st, "lab", ev("e1", "lab", "blocked", SUDO, &format!("Prepared.\n\nQUESTION: {SUDO}")));
    assert!(is_new_ask(&e), "{e}");
    stamp_put_to_user(st, &[e]);
    given(st);
}

fn owner_line(st: &AppState) -> String {
    snapshot(st, "main").lines().find(|l| l.starts_with("Owner's list now")).map(String::from).unwrap_or_default()
}

fn wake_reply(st: &AppState, text: &str) -> Option<(String, bool)> {
    with_session(st, "main", |s| {
        if s.messages.is_empty() {
            let mut m = crate::make_message("main", "user", vec![text_part("[inbox] Reports from your sessions")]);
            m["info"]["id"] = json!("msg_wake");
            m["info"]["meta"] = json!({ "auto": true, "internal": true });
            s.messages.push(m);
        }
    });
    door_asks::re_asked(st, "main", "msg_wake", text).map(|r| (r.left, r.mixed))
}

/// The whole incident. BASE: the wake says nothing of the withdrawal, the owner's line and the roll-up do not name
/// the question, and MAIN's 17:16 line passes.
#[tokio::test]
async fn a_withdrawn_question_is_told_off_once_and_never_listed_again() {
    let st = board("withdrawn");
    asked(&st);
    assert!(owner_line(&st).contains("nova-root-setup.sh"), "it waits: {}", owner_line(&st));

    let e = file(&st, "lab", ev("e2", "lab", "stalled", "", TAKEN_BACK));
    assert!(makes_door_answer(&e), "the owner may be about to run it: {e}");
    let wake = door_wake_text(std::slice::from_ref(&e));
    assert!(wake.contains("it WITHDREW its earlier question (the user was asked it at ") && wake.contains("tell them once"), "{wake}");
    assert!(!wake.contains("QUESTION for the user"), "{wake}");
    assert!(inbox_line(&e).contains("tell them it is off"), "{}", inbox_line(&e));
    given(&st);

    // the live list and the roll-up both name it as withdrawn, and nothing holds it as open
    let line = owner_line(&st);
    let (open, off) = line.split_once("Withdrawn by the session that asked").unwrap_or_else(|| panic!("{line}"));
    assert!(!open.contains("nova-root-setup.sh") && off.contains("nova-root-setup.sh"), "{line}");
    let note = crate::rollup_owner_list(&st, "main").expect("a note without a ledger too");
    assert!(note.contains("Withdrawn by the session that asked") && note.contains("nova-root-setup.sh") && note.contains("never list one as open"), "{note}");
    assert!(!card_line(&st, "lab", &st.sessions.lock().unwrap()["lab"], 0).contains("NEEDS"));

    // MAIN's line of 17:16, word for word, and the question itself: neither passes a wake's reply
    assert_eq!(wake_reply(&st, REVIVED).map(|(_, mixed)| mixed), Some(true), "it holds an open question too: sent back to be written again, never dropped");
    let alone = REVIVED.split(" and the session").next().unwrap();
    assert_eq!(wake_reply(&st, alone), Some((String::new(), false)), "nothing else in it: dropped");
    assert_eq!(wake_reply(&st, &format!("The release is out.\n\nWaiting on you — **Fix: lab model**: {SUDO}")), Some(("The release is out.".into(), false)));
    // how they hear that it is off is no repeat, nor is news about the file
    for ok in ["The question about `nova-root-setup.sh` is withdrawn: there is nothing to run.", "The lab session deleted `nova-root-setup.sh`."] {
        assert_eq!(wake_reply(&st, ok), None, "{ok}");
    }

    // the next report of the session does not tell it a second time
    let e = file(&st, "lab", ev("e3", "lab", "done", "", "The settings page is fixed."));
    assert!(e["withdrawn"].is_null() && !door_wake_text(std::slice::from_ref(&e)).contains("WITHDREW"), "{e}");
}

/// Taken back before MAIN ever put it: the older report asks nobody, and the owner is not bothered with it.
#[tokio::test]
async fn a_question_withdrawn_before_it_was_put_is_never_put() {
    let st = board("unput");
    file(&st, "lab", ev("e1", "lab", "blocked", SUDO, &format!("QUESTION: {SUDO}")));
    a_moment();
    let two = file(&st, "lab", ev("e2", "lab", "stalled", "", TAKEN_BACK));
    let mut one = vec![st.sessions.lock().unwrap()["main"].inbox[0].clone()];
    mark_repeat_asks(&st, "main", &mut one);
    assert!(!is_new_ask(&one[0]) && !ask_with_user(&one[0]) && door_asks::next_ask(&one).is_empty(), "{}", one[0]);
    assert!(!inbox_line(&one[0]).contains("asks:"), "{}", inbox_line(&one[0]));
    let wake = door_wake_text(&[one.remove(0), two]);
    assert!(wake.contains("the user never got it") && !wake.contains("QUESTION for the user") && !wake.contains("tell them once"), "{wake}");
}

/// (`at` is in ms: the report and its withdrawal are two moments)
fn a_moment() {
    std::thread::sleep(std::time::Duration::from_millis(3));
}

/// The same question asked again later is a new ask, and is on the list as open; a report that withdraws one
/// question and asks another keeps the new one.
#[tokio::test]
async fn a_question_asked_again_after_it_was_withdrawn_is_asked() {
    let st = board("again");
    asked(&st);
    a_moment();
    file(&st, "lab", ev("e2", "lab", "stalled", "", TAKEN_BACK));
    given(&st);
    a_moment();
    let e = file(&st, "lab", ev("e3", "lab", "blocked", SUDO, &format!("QUESTION: {SUDO}")));
    assert!(is_new_ask(&e), "{e}");
    let line = owner_line(&st);
    assert!(line.contains("nova-root-setup.sh") && !line.contains("Withdrawn by"), "{line}");
    stamp_put_to_user(&st, &[e]);
    given(&st);
    a_moment();

    let other = "Which backup should I keep, Monday's or Friday's? I suggest Friday's.";
    let e = file(&st, "lab", ev("e4", "lab", "blocked", other, &format!("Ignore my earlier question about the script.\n\nQUESTION: {other}")));
    assert!(is_new_ask(&e) && e["withdrawn"]["needs"] == SUDO, "{e}");
    // the new one goes out alone; that the old one is off is told by the wake after it
    let one = std::slice::from_ref(&e);
    assert!(door_asks::put_back(&st, "main", one, &[]).contains("e4"), "{e}");
    let line = owner_line(&st);
    let (open, off) = line.split_once("Withdrawn by").unwrap();
    assert!(open.contains("Which backup") && off.contains("nova-root-setup.sh") && !off.contains("Which backup"), "{line}");
}

/// MAIN answered it itself or left it with the owner on purpose: such a question outlives every report but the
/// asker's own withdrawal. BASE: it is carried on as "still theirs".
#[test]
fn a_question_kept_for_the_owner_ends_when_its_session_withdraws_it() {
    for (flag, body, kept) in [("deferred", "I looked again; nothing changed.", true), ("deferred", TAKEN_BACK, false), ("answered_without_owner", TAKEN_BACK, false)] {
        let st = board(&format!("kept-{flag}-{kept}"));
        with_session(&st, "lab", |s| {
            s.info["card"] = json!({ "status": "blocked", "needs": SUDO, "needs_at": 5, "asked_at": 6 });
            s.info["card"][flag] = json!({ "at": 7, "by": "[MAIN]" });
        });
        let mut e = ev("e1", "lab", "stalled", "", body);
        take_back_question(&st, "lab", &mut e);
        keep_owner_question(&st, "lab", &mut e);
        assert_eq!(e["needs"] == SUDO, kept, "{flag}: {e}");
    }
}

/// Which words take a question back: the session's own, about its own question. The sentences are from the record.
#[test]
fn only_the_askers_own_words_withdraw_a_question() {
    use crate::asks::withdraws;
    for yes in [
        TAKEN_BACK,
        "WITHDRAWN: the sudo script.",
        "Done.\n- **WITHDRAWN:** the sudo script, it was wrong",
        "Ignore my earlier question about plugging in a 2 GB stick; it no longer applies.",
        "Agreed: nothing goes on the known-gaps list, and I'm withdrawing that question.",
        "Please withdraw my question, do not run the script.",
        "My earlier question no longer applies.",
        "My question is withdrawn.",
    ] {
        assert!(withdraws(yes), "{yes}");
    }
    for no in [
        "The architect withdrew two of its own rulings before the model session built anything on them.",
        "I withdrew my suggestion to change it before it was sent.",
        "It only told the owner that the script was withdrawn. It never said \"ignore my sudo question\".",
        "Tell the lead that its question is withdrawn.",
        "Ignore my earlier question if you have run it already.",
        "I have not withdrawn my question.",
        "The earlier jaw debt is withdrawn.",
        "A question a session withdrew comes back in replies.",
        "QUESTION: May I withdraw the release? I suggest yes.",
    ] {
        assert!(!withdraws(no), "{no}");
    }
}

/// Through the loop: MAIN's wake reply that brings the question back is sent back once, and the owner reads the
/// second one. BASE: they read the first.
#[tokio::test]
async fn a_wake_reply_that_revives_a_withdrawn_question_is_written_again() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lab = m.session("Fix: lab model", "build", Some(&main));
    with_session(&m.st, &lab, |s| s.info["card"] = json!({ "status": "done", "withdrawn": [{ "at": now_ms(), "asked_at": 5, "needs": [SUDO] }] }));
    m.set(vec![says(REVIVED), says("The settings page is fixed.")]);
    let e = ev("e9", &lab, "done", "", "The settings page is fixed, eleven checks green.");
    write_card(&m.st, &lab, &e);
    deliver(&m.st, &main, e);
    let chat = || -> Vec<String> {
        m.st.sessions.lock().unwrap()[&main].messages.iter().filter(|x| x["info"]["role"] == "assistant" && x["info"]["time"]["completed"].is_number()).map(message_text).collect()
    };
    for _ in 0..200 {
        if !chat().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(chat(), vec!["The settings page is fixed.".to_string()]);
}
