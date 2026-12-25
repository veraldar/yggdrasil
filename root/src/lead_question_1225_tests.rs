//! 12-25 ("why I had to ask? normaly lead teel you and you tell me no?" — "no it use to work lead would work
//! and you would tell me"): a session's question for the owner goes out alone, once, as one line in the
//! session's own words. MAIN's record of that morning: #8951 / #8965 / #8989 (a question he already had, and a
//! wake that ended "put its question to the user in this reply"), #8998 (the question under a page of release
//! notes), #9006 ("yes both … or just which one you take"). The upstream here answers like the model MAIN
//! runs on: with whatever each test scripts, never with the line it was asked for.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::claim_guard_tests::{Scripted, calls, says, scripted};
use crate::door_asks::{ask_line, next_ask, same_ask, stands_alone};
use crate::{AppState, message_text, with_session};

const MODS: &str = "Are the mods right as drawn in [the mods wireframes](https://ap.veraldar.org/api/artifact/skin-wireframes-mods.html), so I can finish the spec and build them after header editing ships? I suggest yes.";
const LAYER: &str = "Do you approve this corrected design, with the five additions and the suggested yes on Q2–Q7, so a review can write the build plan for the Omarchy agent? I suggest yes.";
/// How MAIN wrote it on 12-25 (#8998, #9006), shortened.
const DIGEST: &str = "**trunk slow: the cause is found.** The bridge keeps one queue for everything.\n\nStill waiting on your word: **Skin app-map lead** asks \"Are the mods right as drawn in the mods wireframes, so I can finish the spec and build them after header editing ships?\" and **Yggdrasil layer** asks whether you approve.\n\nSay \"yes both\", or just which one you take.";

fn report(id: &str, from: &str, title: &str, status: &str, needs: &str, body: &str) -> Value {
    json!({ "id": id, "at": now_ms(), "from": from, "title": title, "profile": "lead", "status": status, "headline": "moved on", "summary": "", "needs": needs,
            "relevance": "needs_you", "body": body, "delivered": false })
}

fn asking(m: &Scripted, main: &str, id: &str, title: &str, q: &str) -> String {
    let sid = m.session(title, "lead", Some(main));
    ask_again(m, main, id, &sid, title, q);
    sid
}

fn ask_again(m: &Scripted, main: &str, id: &str, sid: &str, title: &str, q: &str) {
    let ev = report(id, sid, title, "blocked", q, &format!("PROGRESS: the voice plan is written.\n\nQUESTION: {q}"));
    write_card(&m.st, sid, &ev);
    with_session(&m.st, main, |s| s.inbox.push(ev));
}

/// What the owner's chat shows (finished, not internal).
fn chat(st: &AppState, main: &str) -> Vec<String> {
    let s = st.sessions.lock().unwrap();
    s[main].messages.iter().filter(|m| m["info"]["role"] == "assistant" && m["info"]["time"]["completed"].is_number() && m["info"]["meta"]["internal"] != true).map(message_text).collect()
}

/// Every report taken and nothing running, three looks in a row.
async fn settle(m: &Scripted, main: &str) {
    let mut calm = 0;
    for _ in 0..400 {
        let idle = !crate::door_asks::turn_waits(&m.st, main) && !m.st.wakes.lock().unwrap().contains(main) && m.st.sessions.lock().unwrap()[main].inbox.iter().all(|e| e["delivered"] == true);
        calm = if idle { calm + 1 } else { 0 };
        if calm == 3 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("MAIN never settled: {:?}", chat(&m.st, main));
}

fn card(st: &AppState, sid: &str) -> Value {
    st.sessions.lock().unwrap()[sid].info["card"].clone()
}

/// The morning itself: two leads on a question each and a finished fix, in one inbox; the model answers every
/// wake with the same digest. The owner reads three messages: a line, a line, and the rest without the questions.
#[tokio::test]
async fn each_question_goes_out_alone_whatever_the_model_writes() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let skins = asking(&m, &main, "e1", "Skin app-map lead", MODS);
    let layer = asking(&m, &main, "e2", "Yggdrasil layer", LAYER);
    let fix = m.session("fix main 11:03:11", "fix", Some(&main));
    with_session(&m.st, &main, |s| s.inbox.push(report("e3", &fix, "fix main 11:03:11", "done", "", "The bridge has a queue per answer now.")));
    m.set(vec![says(DIGEST)]);
    schedule_wake(&m.st, &main, 10);
    settle(&m, &main).await;
    let said = chat(&m.st, &main);
    assert_eq!(said.len(), 3, "{said:#?}");
    assert_eq!(said[0], format!("Waiting on you — **Skin app-map lead**: {MODS}\n\n(not published yet: skin-wireframes-mods.html)"), "the line alone (this rig has no artifacts folder with that page)");
    assert_eq!(said[1], format!("Waiting on you — **Yggdrasil layer**: {LAYER}"));
    assert!(said[2].contains("trunk slow: the cause is found") && !said[2].contains("Are the mods right") && !said[2].contains("yes both"), "the news, without the question he already has: {}", said[2]);
    let calls_before = m.n();
    assert_eq!(calls_before, 3, "one call per message: dropping a line costs no second one");
    assert!(card(&m.st, &skins)["asked_at"].is_number() && card(&m.st, &layer)["asked_at"].is_number(), "both are put");
    // the lead reports again, still waiting: nothing is asked again
    ask_again(&m, &main, "e4", &skins, "Skin app-map lead", MODS);
    m.set(vec![says("The header fits now. Its one question for you: \"Are the mods right as drawn in the mods wireframes, so I can finish the spec and build them after header editing ships?\"")]);
    schedule_wake(&m.st, &main, 10);
    settle(&m, &main).await;
    assert_eq!(chat(&m.st, &main).len(), 3, "{:#?}", chat(&m.st, &main));
    assert_eq!(m.n() - calls_before, 2, "a reply that is only the re-ask gets one retry, then (quiet)");
    // on his own turn MAIN may name what waits on him
    m.set(vec![says("One: are the mods right as drawn in the mods wireframes, so the lead can finish the spec and build them after header editing ships?")]);
    m.turn(&main, "what waits on me?").await;
    assert!(chat(&m.st, &main).last().unwrap().contains("are the mods right as drawn"), "{:#?}", chat(&m.st, &main));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// #8964: the line that asked the layer question again also held the owner's pick between three icons. It gets a
/// retry, and if the model still writes them together the line stays: a repeat is better than a lost question.
#[tokio::test]
async fn a_line_with_other_news_is_never_dropped() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let layer = asking(&m, &main, "e1", "Yggdrasil layer", LAYER);
    m.set(vec![says("(quiet)")]);
    schedule_wake(&m.st, &main, 10);
    settle(&m, &main).await;
    assert!(card(&m.st, &layer)["asked_at"].is_number());
    let icons = m.session("Icon designer", "build", Some(&main));
    with_session(&m.st, &main, |s| s.inbox.push(report("e2", &icons, "Icon designer", "done", "", "three marks")));
    let mixed = "Two calls wait on you: **which mark** (1 Fork, 2 World, 3 Crown — it recommends 2), and the layer lead's earlier question: do you approve the corrected yggdrasil-layer design, with the five additions and the suggested yes on Q2–Q7, so a review can write the Omarchy agent build plan?";
    let n = m.n();
    m.set(vec![says(mixed)]);
    schedule_wake(&m.st, &main, 10);
    settle(&m, &main).await;
    assert_eq!((m.n() - n, chat(&m.st, &main).last().unwrap().as_str()), (2, mixed));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A model that says "(quiet)" to a question does not keep it from the owner.
#[tokio::test]
async fn a_quiet_answer_does_not_swallow_a_question() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    asking(&m, &main, "e1", "Yggdrasil layer", LAYER);
    m.set(vec![says("(quiet)")]);
    schedule_wake(&m.st, &main, 10);
    settle(&m, &main).await;
    assert_eq!(chat(&m.st, &main), vec![format!("Waiting on you — **Yggdrasil layer**: {LAYER}")]);
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A question MAIN settles itself (it sends the session its answer) is not put to the owner.
#[tokio::test]
async fn a_question_main_settles_itself_is_not_put() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kid = asking(&m, &main, "e1", "Fix: librarian and prompts", "Should I merge my two commits first, or wait for the train? I suggest first.");
    m.st.running.lock().unwrap().insert(kid.clone(), std::sync::Arc::new(tokio::sync::Notify::new())); // its next turn is not this test's
    let done = "Told the librarian fix to merge its two commits first.";
    m.set(vec![calls("session_send", json!({ "id": kid, "message": "Merge the two commits first; the train follows." })), says(done)]);
    schedule_wake(&m.st, &main, 10);
    settle(&m, &main).await;
    let said = chat(&m.st, &main);
    // (the session then reads the answer, finishes, and that report is a wake of its own)
    assert!(said.first().is_some_and(|t| t.contains(done)) && !said.iter().any(|t| t.contains("Waiting on you")), "{said:#?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// The owner's own turn: a question that just came in is not mixed into the answer to something else (#8998's
/// "Still waiting on your word" under the trunk news). The preview reads the same lines, and other reports ride.
#[tokio::test]
async fn an_owner_turn_leaves_a_new_question_for_its_own_message() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    asking(&m, &main, "e1", "Yggdrasil layer", LAYER);
    let fix = m.session("wire fix", "fix", Some(&main));
    with_session(&m.st, &main, |s| s.inbox.push(report("e2", &fix, "wire fix", "done", "", "done")));
    let peek = peek_owner_inbox_lines(&m.st, &main);
    let (lines, taken, puts) = owner_inbox_take(&m.st, &main);
    assert_eq!((lines.clone(), taken, puts.len()), (peek, vec!["e2".to_string()], 0), "{lines:?}");
    m.set(vec![says("(quiet)")]);
    settle(&m, &main).await; // the wake was put on its way by the turn itself
    assert_eq!(chat(&m.st, &main), vec![format!("Waiting on you — **Yggdrasil layer**: {LAYER}")]);
    let _ = std::fs::remove_dir_all(&m.dir);
}

fn board(tag: &str) -> AppState {
    let st = tree_state(&format!("lead-question-1225-{tag}"));
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        m.insert(k, main);
        for (id, title) in [("a", "Skin app-map lead"), ("b", "Yggdrasil layer")] {
            let (k, s) = sess(id, title, Some("main"), json!({ "status": "working" }));
            m.insert(k, s);
        }
    }
    st
}

fn marked(st: &AppState, ev: &Value) -> Value {
    write_card(st, ev["from"].as_str().unwrap(), ev);
    let mut evs = vec![ev.clone()];
    mark_repeat_asks(st, "main", &mut evs);
    evs.remove(0)
}

/// #8951, #8965, #8989: the owner has the question, and the wake ordered MAIN to put it to him again.
#[test]
fn a_wake_never_orders_a_question_the_owner_has_to_be_put_again() {
    let st = board("again");
    let first = marked(&st, &report("e1", "b", "Yggdrasil layer", "blocked", LAYER, LAYER));
    assert!(is_new_ask(&first));
    stamp_put_to_user(&st, &[first.clone()]);
    with_session(&st, "main", |s| s.inbox.push({ let mut e = first; e["delivered"] = json!(true); e }));
    let again = marked(&st, &report("e2", "b", "Yggdrasil layer", "blocked", LAYER, "It waits for your approval of the design."));
    assert!(waits_on_owner_go(&again) && !is_new_ask(&again), "{again}");
    let t = door_wake_text(&[again.clone()]);
    assert!(!t.contains("put its question to the user") && !t.contains(WAITS_ON_OWNER_GO) && t.ends_with(STAYS_WITH_USER), "{t}");
    // beside other news too
    let t = door_wake_text(&[again, report("e3", "a", "Skin app-map lead", "done", "", "done")]);
    assert!(t.contains(OUTCOME_ASK) && t.ends_with(STAYS_WITH_USER_ALSO), "{t}");
}

/// The same question from a second session while the first one's is with the owner: one ask covers both. Another
/// question, or one that only makes sense beside its own session ("this design"), is asked.
#[test]
fn the_same_question_from_a_second_session_is_not_a_second_ask() {
    let st = board("twin");
    let q = "May the skins and the layer ship in one release? I suggest yes.";
    stamp_put_to_user(&st, &[marked(&st, &report("e1", "a", "Skin app-map lead", "blocked", q, q))]);
    let twin = marked(&st, &report("e2", "b", "Yggdrasil layer", "blocked", "May the layer and the skins ship in one release? I suggest yes, it saves a restart.", ""));
    assert!(!is_new_ask(&twin) && twin["asked_at"].is_number(), "{twin}");
    defer_put_stamps(&st, &[twin]);
    assert!(card(&st, "b")["asked_at"].is_number(), "its card says it is with the owner: {}", card(&st, "b"));
    assert!(is_new_ask(&marked(&st, &report("e3", "b", "Yggdrasil layer", "blocked", "Which codec should the film use? I suggest VP9.", ""))));

    assert!(!same_ask("May I deploy the trunk now? I suggest yes", "May I deploy the brain now? I suggest yes"), "his yes to one is no yes to the other");
    assert!(!same_ask("May the skins ship today? I suggest yes", "May the skins ship today? I suggest no"));
    assert!(!same_ask(MODS, LAYER), "12-25: the two leads' questions were two");
    assert!(stands_alone(MODS) && !stands_alone(LAYER));
}

/// The skins lead's card never said "put", yet every wake called its question "already put to them": the turn
/// that carried it had answered something else. Such a question is still new.
#[test]
fn a_question_the_reply_left_out_is_still_new() {
    for (said, new) in [("Online, the last few weeks landed on plugins and skills. My opinion: apps is the better name.", true), ("Are the mods right as drawn, so the lead can finish the spec and build them after header editing? It suggests yes.", false)] {
        let st = board("unsaid");
        let mut first = marked(&st, &report("e1", "a", "Skin app-map lead", "blocked", MODS, MODS));
        first["delivered"] = json!(true);
        let mut wake = owner_msg("[inbox] …", now_ms() - 5000);
        wake["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["e1"] });
        let mut reply = crate::make_message("main", "assistant", vec![crate::text_part(said)]);
        reply["info"]["parentID"] = wake["info"]["id"].clone();
        reply["info"]["time"]["completed"] = json!(now_ms() - 4000 - 2 * 3_600_000);
        with_session(&st, "main", |s| {
            s.inbox.push(first);
            s.messages.extend([wake, reply]);
        });
        std::thread::sleep(std::time::Duration::from_millis(3));
        let again = marked(&st, &report("e2", "a", "Skin app-map lead", "blocked", MODS, MODS));
        assert_eq!(is_new_ask(&again), new, "{said}: {again}");
    }
}

/// A question's wake cut by a restart asked nothing: its report comes back whole, its question with it.
#[test]
fn a_cut_question_wake_gives_the_question_back() {
    let st = board("cut");
    let mut ev = report("e1", "a", "Skin app-map lead", "done", MODS, MODS);
    ev["delivered"] = json!(true);
    with_session(&st, "main", |s| s.inbox.push(ev.clone()));
    let apart = crate::door_asks::put_back(&st, "main", &[ev.clone()], &[]);
    assert!(apart.contains("e1"), "a result comes with it: it has a wake of its own next");
    let stored = |st: &AppState| st.sessions.lock().unwrap()["main"].inbox[0].clone();
    assert!(stored(&st)["asked_apart"] == true && stored(&st)["delivered"] == false && !is_new_ask(&stored(&st)));
    assert!(!door_wake_text(&[stored(&st)]).contains("Are the mods right as drawn in [the mods wireframes](https://ap.veraldar.org/api/artifact/skin-wireframes-mods.html), so I can finish the spec and build them after header editing ships? I suggest yes. (id="));
    let mut wake = owner_msg("[inbox] …", now_ms() + 5);
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["e1"], "ask": { "line": "x" } });
    refile_cut_wake(&st, "main", &wake);
    assert!(is_new_ask(&stored(&st)), "{}", stored(&st));
}

/// The line holds the question and its suggestion whole, and nothing after them.
#[test]
fn the_line_is_the_question_and_its_suggestion_whole() {
    let long = "because the small one is nearly full and every nightly copy makes it worse, ".repeat(6);
    let body = format!("Progress: copied.\n\n**QUESTION:** May the archive move to the big disk?\n\nI suggest yes, {long}today.\n\n**Root causes and changes:** a long list.\n\nQUESTION: Which codec, VP9 or H.264? I suggest VP9.\n- it is smaller\n\nThe log is attached.");
    let asked = crate::asks::questions_of(&body);
    assert_eq!(asked, vec![format!("May the archive move to the big disk? I suggest yes, {long}today."), "Which codec, VP9 or H.264? I suggest VP9. - it is smaller".to_string()]);
    assert!(crate::asks::questions_of("no `QUESTION:` line in this report").is_empty());
    let mut a = report("e1", "a", "disk lead", "blocked", "cut…", &body);
    a["ask"] = json!([asked[0]]);
    let mut b = a.clone();
    (b["from"], b["title"]) = (json!("b"), json!("film lead"));
    assert_eq!(ask_line(&[a.clone(), b]), format!("Waiting on you — **disk lead and film lead**: {}", asked[0]));
    a["ask"] = json!(asked);
    let line = ask_line(&[a.clone()]);
    assert!(!line.contains('\n') && line.contains("**disk lead**: 1) May the archive") && line.contains(" 2) Which codec"), "{line}");
    // an older record, or another root's: from its cut `needs`
    a["ask"] = Value::Null;
    a["needs"] = json!("Keep it? I suggest yes. QUESTION: Rename it? I suggest no.");
    assert!(ask_line(&[a.clone()]).ends_with("1) Keep it? I suggest yes. 2) Rename it? I suggest no."), "{}", ask_line(&[a.clone()]));
    // one question per wake: the oldest, and whoever asks the same
    let other = report("e2", "b", "film lead", "blocked", "Which codec should the film use?", "");
    assert_eq!(next_ask(&[report("e0", "c", "x", "done", "", ""), a.clone(), other]), vec![1]);
}
