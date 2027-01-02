//! The brain's notes under MAIN's reply ("(not sent yet)", "(not started yet: …)" …) stand after the words and ahead
//! of the feeling plan that closes it, in both of its forms: the tagged `<feel>` block and the flattened tail the old
//! speech shaping left (`… feel calm "…": determined /feel`). The phone reads the flattened one only at the very end:
//! a note after it showed the whole plan in the chat (01-01). The turns run through `submit`, against a scripted model.

use serde_json::{Value, json};

use super::*;
use crate::claim_guard_tests::{Scripted, calls, says, scripted};

const WORDS: &str = "The voice path is done. I'll build 4 after 2, because both use the same cards.";
const NOTE: &str = "(not started yet: I'll build 4 after 2, because both use the same cards)";
const FLAT: &str = "feel calm \"The voice path\": focused, informative \"both use\": determined, inviting /feel";
const TAGGED: &str = "<feel>\ncalm\n\"The voice path\": focused\n\"both use\": determined\n</feel>";

async fn rig(voice: bool) -> (Scripted, String) {
    capped(voice, 300).await
}

/// `rig` with the spoken reply's word cap at `max_words`.
async fn capped(voice: bool, max_words: usize) -> (Scripted, String) {
    let mut m = scripted().await;
    if voice {
        let cfg = Arc::get_mut(&mut m.st.config).expect("nobody else holds the config yet");
        cfg.voice = true;
        cfg.voice_max_words = max_words;
    }
    let main = m.session("[MAIN]", "coordinator", None);
    (m, main)
}

/// MAIN answers every call of the turn with the next of `script` (the last one again after that): the reply's text
/// as the app joins it.
async fn answer(m: &Scripted, main: &str, voice: bool, script: Vec<Value>) -> String {
    let mut all: Vec<Value> = (0..m.n()).map(|_| says("-")).collect();
    all.extend(script);
    m.set(all);
    let turn = Turn { parts: vec![text_part("how is it going?")], modality: voice.then(|| "voice".to_string()), auto_turn: false, internal: false, origin: None, completes: None, from: None, digest_hint: None };
    let Ok((_, _, done)) = submit(&m.st, main, turn) else { panic!("submit refused") };
    let reply = tokio::time::timeout(Duration::from_secs(20), done).await.expect("turn timed out").unwrap().expect("turn failed");
    reply["parts"].as_array().unwrap().iter().filter(|p| p["type"] == "text").filter_map(|p| p["text"].as_str()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n")
}

#[tokio::test]
async fn a_typed_reply_keeps_the_flat_plan_last() {
    let (m, main) = rig(false).await;
    let said = format!("{WORDS} {FLAT}");
    assert_eq!(answer(&m, &main, false, vec![says(&said)]).await, format!("{WORDS}\n\n{NOTE} {FLAT}"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_typed_reply_keeps_the_tagged_plan_last() {
    let (m, main) = rig(false).await;
    let said = format!("{WORDS}\n\n{TAGGED}");
    assert_eq!(answer(&m, &main, false, vec![says(&said)]).await, format!("{WORDS}\n\n{NOTE}\n\n{TAGGED}"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_spoken_reply_keeps_the_flat_plan_last() {
    let (m, main) = rig(true).await;
    let said = format!("{WORDS} {FLAT}");
    assert_eq!(answer(&m, &main, true, vec![says(&said)]).await, format!("{WORDS} {NOTE} {FLAT}"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_spoken_reply_keeps_the_tagged_plan_last() {
    let (m, main) = rig(true).await;
    let said = format!("{WORDS}\n\n{TAGGED}");
    assert_eq!(answer(&m, &main, true, vec![says(&said)]).await, format!("{WORDS} {NOTE}\n\n{TAGGED}"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_reply_without_a_plan_ends_with_the_note_as_before() {
    for (voice, sep) in [(false, "\n\n"), (true, " ")] {
        let (m, main) = rig(voice).await;
        assert_eq!(answer(&m, &main, voice, vec![says(WORDS)]).await, format!("{WORDS}{sep}{NOTE}"), "voice={voice}");
        let _ = std::fs::remove_dir_all(&m.dir);
    }
}

/// Words that only hold "feel" or "/feel" are no plan: the note stays at the end.
#[tokio::test]
async fn prose_that_says_feel_is_not_a_plan() {
    let prose = [
        "I'll build 4 after 2, because both use the same cards. I feel calm about it, and the block closes with /feel",
        "I'll build 4 after 2, because both use the same cards. How do you feel about the \"both use\": line today?",
        "I'll build 4 after 2, because both use the same cards. Type feel calm \"one\": happy /feel and then read on.",
    ];
    for (voice, sep) in [(false, "\n\n"), (true, " ")] {
        for words in prose {
            let (m, main) = rig(voice).await;
            assert_eq!(answer(&m, &main, voice, vec![says(words)]).await, format!("{words}{sep}{NOTE}"), "voice={voice}");
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }
}

/// The other notes of the same check, each under a reply that ends with a flat plan: "(not sent yet)",
/// "(not published yet: …)", a session not reported done and a session that is still open.
#[tokio::test]
async fn every_note_of_the_claim_check_stands_ahead_of_the_plan() {
    for (words, note) in [
        ("I've sent the painter the page.", "(not sent yet)"),
        ("The page is at /api/artifact/no-such-page now.", "(not published yet: no-such-page)"),
        ("The Card painter work is done.", "(\"Card painter\" has not said it is finished)"),
        ("Card painter is closed.", "(not closed: \"Card painter\" is still open"),
    ] {
        for voice in [false, true] {
            let (m, main) = rig(voice).await;
            m.session("Card painter", "junior", Some(&main));
            let reply = answer(&m, &main, voice, vec![says(&format!("{words} {FLAT}"))]).await;
            assert!(reply.starts_with(words) && reply.ends_with(&format!(" {FLAT}")) && reply.contains(note), "voice={voice}: {reply:?}");
            assert_eq!(reply.matches("feel calm").count(), 1, "{reply:?}");
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }
}

/// "(not started: …)" (a start the tree refused and nobody made again), typed and said.
#[tokio::test]
async fn a_refused_start_is_noted_ahead_of_the_plan() {
    let words = "It waits for a free slot.";
    for voice in [false, true] {
        for plan in [FLAT, TAGGED] {
            let (m, main) = rig(voice).await;
            for i in 0..m.st.config.tree.max_children + 1 {
                m.session(&format!("old {i}"), "build", Some(&main));
            }
            let start = calls("session_start", json!({ "title": "Old list", "agent": "junior", "brief": "Mark the old ones on the list." }));
            let reply = answer(&m, &main, voice, vec![start, says(&format!("{words}\n\n{plan}"))]).await;
            assert!(reply.contains("not started") && reply.ends_with(plan), "voice={voice}: {reply:?}");
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }
}

/// The line with the plan is said beside a start the tree refuses and the turn then ends without words: the note would
/// be a text of its own after that line, and the app reads the reply's texts as one. (The claim check's notes need
/// words in the closing step, so only this one can come without any.)
#[tokio::test]
async fn a_note_for_an_earlier_line_goes_ahead_of_its_plan() {
    for (voice, note) in [(false, "(not started: \"Old list\" — session cap of 24 full)"), (true, "\"Old list\" has not started, because I read your message as a question, not as an order.")] {
        let (mut m, main) = rig(voice).await;
        m.st.bus = tokio::sync::broadcast::channel(4096).0; // the test app's own keeps 16 events: the deltas would be gone
        let mut bus = m.st.bus.subscribe();
        for i in 0..m.st.config.tree.max_children + 1 {
            m.session(&format!("old {i}"), "build", Some(&main));
        }
        let mut start = calls("session_start", json!({ "title": "Old list", "agent": "junior", "brief": "Mark the old ones on the list." }));
        start["choices"][0]["message"]["content"] = json!(format!("{WORDS} {FLAT}"));
        assert_eq!(answer(&m, &main, voice, vec![start, says("")]).await, format!("{WORDS} {note} {FLAT}"), "voice={voice}");
        let mut streamed = String::new();
        while let Ok(ev) = bus.try_recv() {
            if ev["type"] == "message.part.delta" && ev["properties"]["sessionID"] == main.as_str() {
                streamed.push_str(ev["properties"]["text"].as_str().unwrap_or_default());
            }
        }
        // a spoken note is streamed, once (it is said from the stream); a written one is only stored
        assert_eq!(streamed.matches(note).count(), usize::from(voice), "voice={voice}: {streamed:?}");
        let _ = std::fs::remove_dir_all(&m.dir);
    }
}

/// R1231-25: a spoken reply's note is said after the word cap and never cut by it, with a plan or without one. The cap
/// here leaves room for the first sentence only.
#[tokio::test]
async fn a_spoken_note_is_said_whole_past_the_word_cap() {
    let first = "The voice path is done.";
    for plan in ["".to_string(), format!("\n\n{TAGGED}")] {
        let (m, main) = capped(true, 12).await;
        let reply = answer(&m, &main, true, vec![says(&format!("{WORDS}{plan}"))]).await;
        assert_eq!(reply, format!("{first} {NOTE}{plan}"));
        let _ = std::fs::remove_dir_all(&m.dir);
    }
}

/// A call's own `feel` is no second plan beside a flat one: a `<feel>` block after it would show it the same way.
#[test]
fn a_flat_plan_is_a_plan_for_the_calls_own_feeling() {
    let mut text = format!("{WORDS} {FLAT}");
    add_call_feel(&mut text, &json!([]), Some("proud"));
    assert_eq!(text, format!("{WORDS} {FLAT}"));
    let mut text = WORDS.to_string();
    add_call_feel(&mut text, &json!([{ "type": "text", "text": format!("{WORDS} {FLAT}") }]), Some("proud"));
    assert_eq!(text, WORDS);
}
