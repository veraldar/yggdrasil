//! Evaluation 12-27, R1227-19: a link to one message puts that message's words, writer and time in front of the turn, on
//! the brain's own engine and on a harness, and the turn's bytes stay the same from then on.

use super::claim_guard_tests::{Scripted, scripted};
use super::*;

fn put(m: &Scripted, id: &str, role: &str, text: &str) -> String {
    let mut a = make_message(id, role, vec![text_part(text)]);
    a["info"]["time"]["completed"] = json!(now_ms());
    a["info"]["time"]["created"] = json!(1_798_272_660_000u64);
    let mid = a["info"]["id"].as_str().unwrap().to_string();
    with_session(&m.st, id, |s| s.messages.push(a));
    mid
}

/// Sends `text` to `id` through the door every message takes, and gives the stored message back.
async fn send(m: &Scripted, id: &str, text: &str, from: Option<Value>) -> Value {
    let turn = Turn { parts: vec![text_part(text)], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from, digest_hint: None };
    let Ok(sub) = submit(&m.st, id, turn) else { panic!("refused") };
    sub.0
}

fn last_user(m: &Scripted, id: &str) -> String {
    let msgs = m.st.sessions.lock().unwrap()[id].messages.clone();
    let h = upstream_history(&msgs);
    h.iter().rev().find(|x| x["role"] == "user").unwrap()["content"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn a_linked_message_stands_in_front_of_the_owners_words() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kid = m.session("Skin page", "junior", Some(&main));
    let old = put(&m, &main, "assistant", "The build is waiting for your yes.");
    let theirs = put(&m, &kid, "assistant", "The wireframe is /api/artifact/w.html");
    for link in [format!("https://ap.example/session/main?id={main}&msg={old}"), format!("https://ap.example/session/main?id={main} {old}")] {
        let u = send(&m, &main, &format!("{link} what does this wait for?"), None).await;
        let view = vec![u.clone()];
        let c = upstream_history(&view)[0]["content"].as_str().unwrap().to_string();
        let (before, his) = c.split_once(USER_MESSAGE_LINE).expect("his words come last, under their own line");
        assert!(before.contains("The build is waiting for your yes.") && before.contains(&old) && before.contains("written by you, 2026-12-26 "), "{c}");
        assert!(his.ends_with("what does this wait for?") && !his.contains("waiting for your yes"), "{c}");
        // a harness gets the same words
        let h = harness_prompt(&view, u["info"]["id"].as_str().unwrap(), false);
        assert!(h.contains("The build is waiting for your yes.") && h.ends_with("what does this wait for?"), "{h}");
        // the transcript a roll-up reads never takes the linked words for his
        let e = rollup::entries(&upstream_history(&view)).concat();
        let said = e.split("\n\n").find(|l| l.contains("what does this wait for?")).unwrap();
        assert!(!said.contains("waiting for your yes"), "{e}");
        // what is stored of his message is his alone
        assert_eq!(message_text(&u), format!("{link} what does this wait for?"));
    }
    // a session's message: which session, and that it wrote it
    send(&m, &main, &format!("/session/skin-page?id={kid}&msg={theirs} is this the one?"), None).await;
    let c = last_user(&m, &main);
    assert!(c.contains("The wireframe is /api/artifact/w.html") && c.contains(&format!("written by that session, 2026-12-26 ")) && c.contains(&format!("in \"Skin page\" (id={kid})")), "{c}");
    // frozen: the linked message changes later, the turn's bytes do not
    with_session(&m.st, &kid, |s| s.messages.iter_mut().find(|x| x["info"]["id"] == theirs.as_str()).unwrap()["parts"] = json!([text_part("changed")]));
    let asked = |c: &str| c.contains("The wireframe is /api/artifact/w.html");
    assert!(asked(&last_user(&m, &main)));
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_link_that_opens_nothing_says_so_and_none_leaks() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let (a, b) = (m.session("a", "junior", Some(&main)), m.session("b", "junior", Some(&main)));
    let secret = put(&m, &b, "assistant", "words of b");
    send(&m, &main, &format!("https://ap.example/session/main?id={main}&msg=msg_000 what is it?"), None).await;
    let c = last_user(&m, &main);
    assert!(c.contains("that session has no such message") && c.contains("never guess"), "{c}");
    let u = send(&m, &main, "no link here", None).await;
    assert!(u["info"]["meta"]["linked"].is_null() && !last_user(&m, &main).contains("linked message"));
    // another session's words with a link: only what the reader may read; the owner's own link opens anywhere
    let link = format!("/session/b?id={b}&msg={secret}");
    let from = json!({ "session": main, "title": "[MAIN]" });
    let u = send(&m, &a, &format!("read {link}"), Some(from)).await;
    let l = u["info"]["meta"]["linked"].as_str().unwrap_or_default().to_string();
    assert!(l.contains("not one of your sessions") && !l.contains("words of b"), "{l}");
    // its words are never called the user's, on either engine
    let view = vec![u.clone()];
    for t in [upstream_history(&view)[0]["content"].as_str().unwrap().to_string(), harness_prompt(&view, u["info"]["id"].as_str().unwrap(), false)] {
        assert!(!t.contains(USER_MESSAGE_LINE) && t.contains(linked::MESSAGE_LINE), "{t}");
    }
    // another root's session never has one of ours read out
    let u = send(&m, &main, &format!("read {link}"), Some(json!({ "session": "ses_far", "title": "far", "root": "thor" }))).await;
    assert!(u["info"]["meta"]["linked"].is_null(), "{u}");
    let _ = std::fs::remove_dir_all(&m.dir);
}
