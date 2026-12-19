//! B19 R1219-8 (evaluation 12-19): the 12-18 08:42 roll-up (#7674) wrote "MAIN engine runs
//! omlx/qwen4-35b-uncensored" while MAIN ran glm-5.3-flash, kept the duplex build "HELD" with no date,
//! and #7675–#7730 sat in neither the context nor a roll-up. Facts the brain knows are injected next
//! to the roll-up, the summarizer is told to leave them out and to date its cutoff, and a door that
//! dropped a fold's worth of lines rolls up (24, not 200).

use super::*;
use crate::switch::tests::{brain, mock_upstream};

fn main_of(st: &AppState) -> String {
    crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string()
}

fn digest_msg(id: &str, n: usize) -> Value {
    let mut m = make_message(id, "user", vec![text_part(&format!("question {n}"))]);
    m["info"]["time"]["created"] = json!(1_700_000_000_000i64 + n as i64 * 60_000);
    m["info"]["meta"]["digest"] = json!(format!("[earlier turn] item {n} => answer {n}"));
    m
}

fn door_with(st: &AppState, lines: usize) -> String {
    let id = main_of(st);
    with_session(st, &id, |s| {
        for n in 0..lines {
            s.messages.push(digest_msg(&id, n));
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    id
}

/// The replay at the size of the real gap: 36 lines (24 dropped) roll up now; before, 200 were needed
/// and #7675–#7730 sat in neither the context nor a summary for days. The summarizer's instructions
/// carry the cutoff date-time and the "no engine / model / release" rule; the stored summary opens
/// with its cutoff.
#[tokio::test]
async fn a_roll_up_over_two_folds_states_its_cutoff_and_leaves_engine_facts_out() {
    let (url, mock) = mock_upstream("Open: duplex build held. MAIN engine runs omlx/qwen4-35b-uncensored (since 12-09).").await;
    let st = brain("rollup-facts", "omarchy", &url);
    let id = door_with(&st, 36); // 24 dropped, 12 kept
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let seen = mock.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1, "24 dropped lines roll up (base: 200 needed): {seen:?}");
    let sys = seen[0]["messages"][0]["content"].as_str().unwrap();
    // item 23 is the newest covered line (the cut is the oldest kept one, item 24)
    let cutoff = crate::provider::local_time(1_700_000_000_000 + 23 * 60_000);
    let cutoff = &cutoff[5..];
    assert!(sys.contains(&format!("Open as of {cutoff}")), "the summarizer is given the cutoff: {sys}");
    assert!(sys.contains("Do not state which engine or model runs this session, or which release"), "{sys}");
    // the stored summary states what it covers
    let msgs = st.sessions.lock().unwrap()[&id].messages.clone();
    let sum = msgs.iter().find(|m| m["info"]["summary"] == true).expect("a roll-up was stored");
    let text = message_text(sum);
    assert!(text.starts_with(&format!("[This roll-up covers the conversation up to {cutoff}")), "{text}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// #7674 as MAIN read it: a stored roll-up that names the wrong engine. The context built now puts
/// the real engine, model and release after it, in words that override it.
#[tokio::test]
async fn the_context_carries_the_real_engine_model_and_release_next_to_the_roll_up() {
    let (url, _mock) = mock_upstream("unused").await;
    let st = brain("rollup-facts-line", "omarchy", &url);
    let id = main_of(&st);
    let wrong = "Standing rules (owner-decreed): (6) MAIN engine runs omlx/qwen4-35b-uncensored (since 12-09).";
    with_session(&st, &id, |s| {
        let ask = make_message(&id, "user", vec![json!({ "type": "compaction", "auto": true })]);
        let mut sum = make_message(&id, "assistant", vec![text_part(wrong)]);
        sum["info"]["summary"] = json!(true);
        sum["info"]["mode"] = json!("compaction");
        sum["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(ask);
        s.messages.push(sum);
        s.messages.push(make_message(&id, "user", vec![text_part("which engine do you run on?")]));
    });
    let msgs = st.sessions.lock().unwrap()[&id].messages.clone();
    let (convo, _) = assemble(&st, &id, &msgs, Mode::Live);
    let at = convo.iter().position(|m| m["role"] == "assistant" && m["content"].as_str().is_some_and(|c| c.contains("omlx/qwen4"))).expect("the roll-up is in context");
    let sum = convo[at]["content"].as_str().unwrap();
    let (model, _, _) = session_upstream(&st, &id);
    assert!(sum.find("omlx/qwen4").unwrap() < sum.find("Facts known now").expect("the facts line is there"), "{sum}");
    assert!(sum.contains(&format!("you run on root · {model}")), "{sum}");
    assert!(sum.contains(&format!("the live release is {}", rollup::live_release_id())), "{sum}");
    assert!(sum.contains("override any engine, model or release the roll-up above names"), "{sum}");
    // no roll-up, no such line
    let plain = door_with(&st, 3);
    let msgs = st.sessions.lock().unwrap()[&plain].messages.clone();
    let (convo, _) = assemble(&st, &plain, &msgs, Mode::Live);
    assert!(!convo.iter().any(|m| m["content"].as_str().is_some_and(|c| c.contains("Facts known now"))));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

#[test]
fn a_release_id_is_read_from_the_folder_the_brain_runs_in() {
    assert_eq!(rollup::release_in("/home/u/.local/share/yggdrasil/hub/releases/20261218-0832-10d70681/bin/yggdrasil").as_deref(), Some("20261218-0832-10d70681"));
    assert_eq!(rollup::release_in("/home/u/Work/tree-next/root/target/release/yggdrasil"), None);
    assert!(!rollup::live_release_id().is_empty());
}
