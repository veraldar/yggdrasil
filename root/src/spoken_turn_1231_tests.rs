//! 12-31 evaluation, the spoken replies (R1231-24, R1231-25, R1231-26). Every text of a voice turn is one speech on the
//! phone: a coordinator whose calls were refused said its whole explanation again after each of them (four blocks,
//! 132 s), the 300-word cap read each block alone, and the refusal meant for the model was read out.
//! The turns run through `submit`, with the calls and the shape of the record (#10741, #10743, #10749).

use serde_json::{Value, json};

use super::*;
use crate::claim_guard_tests::{Scripted, calls, says, scripted};

const LINE: &str = "Two of the four are old leads, so I am closing them now.";
const AGAIN: &str = "The closes were refused. To say it once more, two of the four are old leads, and a lead stays open.";
const THIRD: &str = "Still refused, and the reason is the same as before, because a lead stays open.";
const CLOSING: &str = "Both leads are still open, and only you can close them.";

fn says_and_calls(text: &str, name: &str, args: Value) -> Value {
    let mut v = calls(name, args);
    v["choices"][0]["message"]["content"] = json!(text);
    v
}

/// A close of a session that does not exist: a call that fails, as the record's closes did. `n` keeps them different.
fn refused_close(text: &str, n: usize) -> Value {
    says_and_calls(text, "session_close", json!({ "id": format!("ses_none_{n}"), "reason": "done" }))
}

/// A brain that shapes speech, with MAIN on it.
async fn rig(max_words: usize) -> (Scripted, String) {
    let mut m = scripted().await;
    let cfg = Arc::get_mut(&mut m.st.config).expect("nobody else holds the config yet");
    cfg.voice = true;
    cfg.voice_max_words = max_words;
    // the test app's bus keeps 16 events and a turn sends more: the deltas counted below would be gone
    m.st.bus = tokio::sync::broadcast::channel(4096).0;
    let main = m.session("[MAIN]", "coordinator", None);
    (m, main)
}

/// One turn said (or typed) to MAIN: its reply, and what was streamed while it was written.
async fn turn(m: &Scripted, main: &str, text: &str, voice: bool) -> (Value, String) {
    let mut bus = m.st.bus.subscribe();
    let turn = Turn { parts: vec![text_part(text)], modality: voice.then(|| "voice".to_string()), auto_turn: false, internal: false, origin: None, completes: None, from: None, digest_hint: None };
    let Ok((_, _, done)) = submit(&m.st, main, turn) else { panic!("submit refused") };
    let reply = tokio::time::timeout(Duration::from_secs(20), done).await.expect("turn timed out").unwrap().expect("turn failed");
    let mut streamed = String::new();
    while let Ok(ev) = bus.try_recv() {
        if ev["type"] == "message.part.delta" && ev["properties"]["sessionID"] == main {
            streamed.push_str(ev["properties"]["text"].as_str().unwrap_or_default());
        }
    }
    (reply, streamed)
}

fn texts(reply: &Value) -> Vec<&str> {
    reply["parts"].as_array().unwrap().iter().filter(|p| p["type"] == "text").filter_map(|p| p["text"].as_str()).collect()
}

/// R1231-24: after the line, text beside further calls is neither spoken nor in the reply; one closing line ends it.
#[tokio::test]
async fn a_spoken_reply_does_not_start_over_after_each_tool_step() {
    let (m, main) = rig(300).await;
    let script = || vec![refused_close(LINE, 1), refused_close(AGAIN, 2), refused_close(THIRD, 3), says(CLOSING)];
    m.set(script());
    let (reply, streamed) = turn(&m, &main, "please take the old ones off the list", true).await;
    assert_eq!(texts(&reply), [LINE, CLOSING]);
    assert!(streamed.contains(LINE) && streamed.contains(CLOSING), "both lines reach the voice: {streamed}");
    assert!(!streamed.contains("once more") && !streamed.contains("Still refused"), "the held ones do not: {streamed}");
    assert_eq!(reply["info"]["meta"]["held"], json!([AGAIN, THIRD]), "they stay on record");
    // what the model is sent: its held words were not heard, so they are not in front of it as said
    let last = m.seen.lock().unwrap()[3].clone();
    let all = serde_json::to_string(&last).unwrap();
    assert!(!all.contains("The closes were refused") && !all.contains("Still refused"), "{all}");
    let results: Vec<&str> = last.iter().filter(|x| x["role"] == "tool").filter_map(|x| x["content"].as_str()).collect();
    assert!(results.len() == 3 && results.iter().all(|r| r.ends_with(VOICE_TOOL_NOTE)), "{results:?}");
    // a later turn renders this one with the same bytes (cache law)
    m.set(vec![says("ok")]);
    m.seen.lock().unwrap().clear();
    turn(&m, &main, "thanks", false).await;
    let later = m.seen.lock().unwrap()[0].clone();
    let from = last.iter().position(|x| x["role"] == "assistant").unwrap();
    assert_eq!(later[from..last.len()], last[from..]);

    // the other arm: a typed turn keeps every text
    let (m, main) = rig(300).await;
    m.set(script());
    let (reply, streamed) = turn(&m, &main, "please take the old ones off the list", false).await;
    assert_eq!(texts(&reply)[..3], [LINE, AGAIN, THIRD]);
    assert!(streamed.contains("once more") && reply["info"]["meta"]["held"].is_null());
}

/// R1231-24: nothing is lost by the hold: an end without words, and a hand-off that ends the turn, both say the held line.
#[tokio::test]
async fn a_held_line_is_said_when_nothing_follows_it() {
    let (m, main) = rig(300).await;
    m.set(vec![refused_close(LINE, 1), refused_close(THIRD, 2), says("")]);
    let (reply, streamed) = turn(&m, &main, "please take the old ones off the list", true).await;
    assert_eq!(texts(&reply), [LINE, THIRD]);
    assert!(streamed.contains(THIRD), "{streamed}");

    let (m, main) = rig(300).await;
    let kid = m.session("Notes app", "build", Some(&main));
    const SENT: &str = "The notes app gets it instead.";
    m.set(vec![refused_close(LINE, 1), says_and_calls(SENT, "session_send", json!({ "id": kid, "message": "Take the old ones off the list.", "feel": "calm" })), says("never asked")]);
    let (reply, streamed) = turn(&m, &main, "please take the old ones off the list", true).await;
    let said = texts(&reply);
    assert!(said.len() == 2 && said[0] == LINE && said[1].starts_with(SENT), "{said:?}");
    // (not counted by requests: the sub-session's own end may have woken MAIN by now)
    assert!(streamed.contains(SENT), "{streamed}");

    // an old held line does not end a turn whose hand-off came without a word: the model says what came of it
    let (m, main) = rig(300).await;
    let kid = m.session("Notes app", "build", Some(&main));
    m.set(vec![refused_close(LINE, 1), refused_close(THIRD, 2), calls("session_send", json!({ "id": kid, "message": "Take the old ones off the list." })), says(CLOSING)]);
    let (reply, _) = turn(&m, &main, "please take the old ones off the list", true).await;
    assert_eq!(texts(&reply), [LINE, CLOSING]);
}

/// `n` sentences of ten words.
fn sentences(tag: &str, n: usize) -> String {
    (1..=n).map(|i| format!("{tag} sentence number {i} has ten words in it, exactly.")).collect::<Vec<_>>().join(" ")
}

fn words(reply: &Value) -> usize {
    texts(reply).iter().map(|t| t.split("<feel>").next().unwrap().split_whitespace().count()).sum()
}

/// R1231-25: the cap is the whole turn's, not each text's.
#[tokio::test]
async fn the_word_cap_counts_the_whole_spoken_turn() {
    let (m, main) = rig(300).await;
    let first = format!("{}\n\n<feel>\ncalm\n</feel>", sentences("First", 20));
    m.set(vec![refused_close(&first, 1), says(&sentences("Second", 20))]);
    let (reply, _) = turn(&m, &main, "tell me about the old ones", true).await;
    assert_eq!(words(&reply), 300, "200 + the 100 that are left; the feeling plan is no words: {:?}", texts(&reply));
    assert!(texts(&reply)[1].ends_with("Second sentence number 10 has ten words in it, exactly."), "cut at a sentence");

    // spent: the closing text still gets its first sentence, and what the brain adds is never cut
    let (m, main) = rig(300).await;
    for i in 0..m.st.config.tree.max_children + 1 {
        m.session(&format!("old {i}"), "build", Some(&main));
    }
    m.set(vec![
        says_and_calls(&sentences("First", 30), "session_start", json!({ "title": "Old list", "agent": "junior", "brief": "Mark the old ones on the list." })),
        says(&sentences("Second", 5)),
    ]);
    let (reply, _) = turn(&m, &main, "mark the old ones on the list", true).await;
    let said = texts(&reply);
    assert!(said[1].starts_with("Second sentence number 1 has ten words in it, exactly. ") && !said[1].contains("number 2"), "{said:?}");
    assert!(said[1].contains("\"Old list\" has not started"), "{said:?}");
}

/// R1231-26: a refused start is one plain sentence, not the error text the model was given.
#[tokio::test]
async fn a_refused_start_is_said_in_plain_words() {
    let (m, main) = rig(300).await;
    for i in 0..m.st.config.tree.max_children + 1 {
        m.session(&format!("old {i}"), "build", Some(&main));
    }
    let start = || says_and_calls("I am starting the page for it.", "session_start", json!({ "title": "Old list", "agent": "junior", "brief": "Mark the old ones on the list." }));
    m.set(vec![start(), says("It waits for a free slot.")]);
    let (reply, _) = turn(&m, &main, "mark the old ones on the list", true).await;
    let out = reply["parts"].as_array().unwrap().iter().find(|p| p["type"] == "tool").unwrap()["state"]["output"].as_str().unwrap().to_string();
    assert!(out.contains("session limit reached"), "the start was refused: {out}");
    let said = texts(&reply).join(" ");
    assert!(said.ends_with("It waits for a free slot. \"Old list\" has not started, because all 24 session slots are taken."), "{said}");
    for raw in ["(not started", "Error", "session cap", "NOT STARTED"] {
        assert!(!said.contains(raw), "{raw}: {said}");
    }
    // the other arm: a typed reply keeps its mark
    m.seen.lock().unwrap().clear();
    m.set(vec![start(), says("It waits for a free slot.")]);
    let (reply, _) = turn(&m, &main, "mark the old ones on the list", false).await;
    assert!(texts(&reply).join(" ").contains("(not started: \"Old list\" — session cap of 24 full)"), "{:?}", texts(&reply));
}
