//! R1226-7 / R1226-8 (friction-live-news-dropped-2026-12-26): four voice changes went live on 12-25 and the owner
//! was told of none. The voice lead reported each one while a sub-session of its own still ran, so the report was
//! `working` / `routine` and never reached MAIN's inbox; and the skins release of 17:16, in one report with a
//! question, was lost when the question went out alone. The texts below are those leads' own.

use serde_json::{Value, json};

use super::*;
use crate::claim_guard_tests::{Scripted, says, scripted};
use crate::{message_text, with_session};

const LISTEN: &str = "**The listen button fix went live on the phone at 18:18.** Both apps run the new version (`20261225-1815-9475684e`), their pages answer normally, and skins are still there. The brain wasn't restarted.";
const MUTE: &str = "**The mute key is live since 19:35.** It's running on the phone app and the voice helper, all release tests passed, and the pages load.";
const SKINS: &str = "**Skins are live** since 17:16, and every health check passed. You'll see square root tiles, root names in capitals and the new header row. Your theme hasn't changed.";
const ASK: &str = "May I install Mochi on the home root, so you can try her? I suggest yes.";

/// MAIN, a lead under it, and (`kid`) a sub-session of the lead still at work.
async fn rig(kid: bool) -> (Scripted, String, String) {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("Voice full-duplex lead", "lead", Some(&main));
    if kid {
        let k = m.session("mute key build", "build", Some(&lead));
        with_session(&m.st, &k, |s| s.info["card"] = json!({ "status": "working" }));
    }
    (m, main, lead)
}

/// The lead's turn ends with `text`: returns once its report is carded (and filed, if it is), and MAIN is calm.
async fn lead_says(m: &Scripted, main: &str, lead: &str, text: &str) {
    let runs = |st: &AppState| st.sessions.lock().unwrap()[lead].info["card"]["runs"].as_u64().unwrap_or(0);
    let before = runs(&m.st);
    let mut msg = crate::make_message(lead, "assistant", vec![text_part(text)]);
    msg["info"]["time"]["completed"] = json!(now_ms());
    on_turn_end(&m.st, lead, Target::Local(main.into()), Ok(msg));
    let mut calm = 0;
    for _ in 0..400 {
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        let idle = runs(&m.st) > before
            && !crate::door_asks::turn_waits(&m.st, main)
            && !m.st.wakes.lock().unwrap().contains(main)
            && inbox(m, main).iter().all(|e| e["delivered"] == true || e["relevance"] == "routine");
        calm = if idle { calm + 1 } else { 0 };
        if calm == 6 {
            return;
        }
    }
    panic!("never settled: {:?}", inbox(m, main));
}

fn inbox(m: &Scripted, main: &str) -> Vec<Value> {
    m.st.sessions.lock().unwrap()[main].inbox.iter().cloned().collect()
}

/// What the owner's chat shows.
fn chat(m: &Scripted, main: &str) -> Vec<String> {
    let s = m.st.sessions.lock().unwrap();
    s[main].messages.iter().filter(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_number() && m["info"]["meta"]["internal"] != true).map(message_text).collect()
}

/// R1226-7: "it is live" reaches MAIN while a sub-session of the lead runs, and the wake asks MAIN to say it.
#[tokio::test]
async fn a_live_report_is_delivered_while_a_sub_session_runs() {
    let (m, main, lead) = rig(true).await;
    m.set(vec![says("The listen button fix is on your phone since 18:18.")]);
    lead_says(&m, &main, &lead, LISTEN).await;
    let got = inbox(&m, &main);
    assert_eq!(got.len(), 1, "filed with MAIN: {got:?}");
    assert_eq!((got[0]["status"].as_str(), got[0]["relevance"].as_str()), (Some("working"), Some("worth_knowing")), "{}", got[0]);
    let wake = m.last_user(0);
    assert!(wake.contains(OUTCOME_ASK) && !wake.contains("(quiet)") && wake.contains("report: **The listen button fix went live"), "{wake}");
    assert_eq!(chat(&m, &main), vec!["The listen button fix is on your phone since 18:18."]);
    // progress is still kept from MAIN: the lead's own lines of that evening, and one about its machinery
    for noise in [
        "**The mute key is built and passed my code review, but it isn't live yet.** The bar matches the drawing.",
        "The next skins release is coming together, but nothing new is live from my side yet.",
        "**The mute key is still live.** Another session released new apps at 20:18, and I checked that the mute key is in there.",
        "**A small update to the voice app and voice helper is being tested, and goes live tonight if every check passes.**",
        "The release tests are running. Both sub-sessions are live.",
    ] {
        lead_says(&m, &main, &lead, noise).await;
        assert_eq!(inbox(&m, &main).len(), 1, "progress stays out of MAIN's inbox: {noise}");
    }
    assert_eq!(m.n(), 1, "and wakes nobody");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1226-8: a report with a result and a question: the question goes out alone, then the result.
#[tokio::test]
async fn the_result_beside_a_question_is_told_after_it() {
    let (m, main, lead) = rig(false).await;
    m.set(vec![says("(quiet)"), says("Skins are live since 17:16.")]);
    lead_says(&m, &main, &lead, &format!("{SKINS}\n\nQUESTION: {ASK}")).await;
    let said = chat(&m, &main);
    assert_eq!(said, vec![format!("Waiting on you — **Voice full-duplex lead**: {ASK}"), "Skins are live since 17:16.".to_string()]);
    let wake = m.last_user(1);
    assert!(wake.contains("Skins are live") && wake.contains("its question was put to the user on its own") && wake.contains(OUTCOME_ASK), "{wake}");
    // a question with only progress beside it stays one message
    m.set(vec![says("(quiet)")]);
    lead_says(&m, &main, &lead, "The film is cut. The caption check isn't done yet.\n\nQUESTION: Which codec should the film use, VP9 or H.264? I suggest VP9.").await;
    assert_eq!(chat(&m, &main).len(), 3, "{:#?}", chat(&m, &main));
    assert!(chat(&m, &main)[2].starts_with("Waiting on you"), "{:#?}", chat(&m, &main));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// Said once: the lead's next status opens with the same sentence, and the wake no longer orders MAIN to tell it.
/// Another result is told, though its sentence is nearly the same.
#[test]
fn the_same_news_is_asked_for_once() {
    let st = tests::tree_state("report-news-1226-once");
    {
        let mut m = st.sessions.lock().unwrap();
        for (id, title, parent, agent) in [("main", "[MAIN]", None, "coordinator"), ("lead", "Voice full-duplex lead", Some("main"), "lead")] {
            let (k, mut s) = tests::sess(id, title, parent, json!({ "status": "working" }));
            s.info["agent"] = json!(agent);
            m.insert(k, s);
        }
    }
    let mut at = now_ms();
    let mut report = |body: &str| {
        at += 1000;
        let mut e = json!({ "id": format!("e{at}"), "at": at, "from": "lead", "title": "Voice full-duplex lead", "status": "working", "headline": "3 suites still running",
            "summary": "", "needs": "", "relevance": "routine", "body": body, "delivered": false });
        settle_peer_event(&mut e, None); // (another root's report, from a brain that marks no news)
        let mut evs = vec![e];
        mark_repeat_asks(&st, "main", &mut evs);
        let e = evs.remove(0);
        with_session(&st, "main", |s| s.inbox.push({ let mut o = e.clone(); o["delivered"] = json!(true); o }));
        e
    };
    let first = report(MUTE);
    assert_eq!((first["relevance"].as_str(), first["news"].as_str()), (Some("worth_knowing"), Some("The mute key is live since 19:35.")), "{first}");
    assert!(door_wake_text(&[first.clone()]).contains(OUTCOME_ASK));
    // the owner's own turn may take the report first: the news is in its line, whatever the headline says
    assert!(inbox_line(&first).contains("3 suites still running — result: The mute key is live since 19:35."), "{}", inbox_line(&first));
    let again = report(&format!("{MUTE}\n\nThe style check runs again."));
    let t = door_wake_text(&[again.clone()]);
    assert!(!t.contains(OUTCOME_ASK) && t.contains("(quiet)") && !inbox_line(&again).contains("result:"), "{t}");
    assert!(!more_than_its_question(&again, ""), "told: it does not come back after a question either");
    let other = report("**The feeling fix went live on the phone at 18:39.** Nothing had to be rolled back.");
    assert!(door_wake_text(&[other]).contains(OUTCOME_ASK));
    let near = report(LISTEN);
    assert!(door_wake_text(&[near]).contains(OUTCOME_ASK), "18:18 and 18:39 are two results");
    // a result and a file in one report: the result is asked for, not only its link (#9125)
    let mut both = report("**The button is live since 23:10.** The drawing: /api/artifact/button.html");
    assert!(both["links"].is_array() && door_wake_text(&[both.clone()]).contains(OUTCOME_ASK), "{both}");
    both["news"] = Value::Null;
    assert!(door_wake_text(&[both]).contains(LINK_ASK), "a file alone still asks for its link");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
