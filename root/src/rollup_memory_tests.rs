//! R0101-14 to R0101-20 (evaluation 01-01): from the release of 12-31 19:12 MAIN lost nearly all of its memory at every
//! roll-up, and printed its own thinking as a reply. Every sentence here is made up after the shape of the real ones.
//! - R0101-14: roll-ups ran with thinking off.
//! - R0101-15/-16: the retry of an empty step ran with thinking off, so the model thought in the reply, as it streamed.
//! - R0101-17: old "tell the owner" lines read as owed work. R0101-18: a roll-up copied as a reply.
//! - R0101-20: his numbered answers were in the lines and in no roll-up. R0101-19: the one-time rebuild.

use super::claim_guard_tests::scripted;
use super::think_tests::{Bodies, main_of, omlx_levels, server, set};
use super::*;
use crate::switch::tests::{brain, mock_upstream};

const EMPTY: &str = "";

async fn on(levels: Option<Value>, replies: &'static [&'static str]) -> (AppState, std::path::PathBuf, String, Bodies) {
    let (url, seen) = server(levels, replies).await;
    let (st, dir) = fallback_tests::fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
    let id = main_of(&st);
    (st, dir, id, seen)
}

/// One turn of the owner's. Returns what was streamed, piece by piece, and the stored reply.
async fn turn(st: &AppState, id: &str, text: &str) -> (Vec<String>, String) {
    let m = make_message(id, "user", vec![text_part(text)]);
    let tid = m["info"]["id"].as_str().unwrap().to_string();
    with_session(st, id, |s| s.messages.push(m));
    let (tx, _rx) = mpsc::channel(256);
    let mut bus = st.bus.subscribe();
    run_turn(st, id, &tx, 0, false, &tid).await.expect("the turn runs");
    let mut out = Vec::new();
    while let Ok(e) = bus.try_recv() {
        let e: Value = serde_json::from_str(&e.to_string()).unwrap();
        if e["type"] == "message.part.delta" {
            out.push(e["properties"]["text"].as_str().unwrap_or_default().to_string());
        }
    }
    let said = st.sessions.lock().unwrap()[id].messages.last().map(message_text).unwrap_or_default();
    (out, said)
}

/// A roll-up goes out with room to think, no more than it needs; a digest still thinks not at all. BASE: both `off`.
#[tokio::test]
async fn r0101_14_a_roll_up_thinks_and_a_digest_does_not() {
    let (st, dir, id, seen) = on(omlx_levels(), &["a summary"]).await;
    summarize(&st, &id, &json!([{ "role": "user", "content": "the lines" }])).await.unwrap();
    upstream_once(&st, "m", "one line", "the page", 100).await.unwrap();
    let b = seen.lock().unwrap().clone();
    assert_eq!((&b[0]["reasoning_effort"], &b[0]["thinking_budget"]), (&Value::Null, &json!(4_096)));
    assert_eq!((&b[1]["reasoning_effort"], &b[1]["thinking_budget"]), (&json!("off"), &Value::Null));
    let _ = std::fs::remove_dir_all(&dir);
}

/// The step that thought until its room was gone is asked again with the small budget, never with `off` nor with
/// `reasoning_effort: low` (which limits nothing). BASE: `off`.
#[tokio::test]
async fn r0101_15_the_retry_of_an_empty_step_thinks_a_little() {
    let (st, dir, id, seen) = on(omlx_levels(), &[EMPTY, "The bell rings at nine."]).await;
    set(&st, json!({ "variant": "high" })).await;
    let (_, said) = turn(&st, &id, "when does the bell ring?").await;
    assert_eq!(said, "The bell rings at nine.");
    let b = seen.lock().unwrap().clone();
    assert_eq!(b.len(), 2);
    assert_eq!((&b[0]["reasoning_effort"], &b[0]["thinking_budget"]), (&Value::Null, &Value::Null), "the first try: no limit");
    assert_eq!((&b[1]["reasoning_effort"], &b[1]["thinking_budget"]), (&Value::Null, &json!(300)));
    let _ = std::fs::remove_dir_all(&dir);
}

const ALOUD: &str = "The owner asked when the bell rings. The baker said nine, so that is known.\n\nLet me re-read the card. My reply should be short.\n\nThe bell rings at nine.";
const HALF_ALOUD: &str = "The owner's message is a question, and the baker has not reported yet, so here is what is known:\n\n- The bell rings at nine.";

/// The retry's text is shown once the step is over, and never when it is the model talking to itself. BASE: streamed.
#[tokio::test]
async fn r0101_16_a_retry_that_thinks_aloud_is_not_shown() {
    for (reply, shown) in [(&[EMPTY, ALOUD], spoken::NO_ANSWER), (&[EMPTY, HALF_ALOUD], "- The bell rings at nine."), (&[EMPTY, "At nine."], "At nine.")] {
        let (st, dir, id, _) = on(omlx_levels(), reply).await;
        let (streamed, said) = turn(&st, &id, "when does the bell ring?").await;
        assert_eq!(said, shown);
        assert_eq!(streamed.concat(), shown, "{streamed:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
    // a first try that opens the same way is a message passed on: it stays
    let (st, dir, id, _) = on(omlx_levels(), &["The owner's word, verbatim: \"ring it twice\"."]).await;
    assert_eq!(turn(&st, &id, "tell the baker to ring it twice").await.1, "The owner's word, verbatim: \"ring it twice\".");
    let _ = std::fs::remove_dir_all(&dir);
}

/// What MAIN had to say or to keep is not owed work in a roll-up; a repair, a send and a question of his still are, and
/// the line every turn carries still names the telling. BASE: all in the owed list.
#[tokio::test]
async fn r0101_17_a_roll_up_lists_no_old_tellings_as_work() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lines = [
        "Broken — the oven door sticks when it is hot — one fix session",
        "MAIN itself — tell the owner: the oven door repair was never started",
        "MAIN itself — remember: the baker wants rye on Fridays — librarian_remember",
        "MAIN itself — correct #568: the door was mended on Monday — librarian_supersede",
        "MAIN itself — send the mill lead the words about the sacks — session_send",
        "Owner's call — shall the bakery open on Sunday? I suggest no",
    ];
    let body = format!("ROUTE — what MAIN should pass on:\n{}\n\nThe rest.", lines.iter().enumerate().map(|(k, l)| format!("{}. {l}", k + 1)).collect::<Vec<_>>().join("\n"));
    ledger::on_report(&m.st, &main, &json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false }));
    let (waiting, owed, _) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert_eq!(owed.len(), 2, "{owed:#?}");
    assert!(owed[0].contains("oven door sticks") && owed[1].contains("the mill lead"), "{owed:#?}");
    assert!(waiting.iter().any(|w| w.contains("open on Sunday")), "{waiting:?}");
    let line = ledger::open_line(&m.st, &main).unwrap();
    assert!(line.contains("tell") && line.contains("never started"), "{line}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A reply in the shape of a roll-up. BASE: stored as it came.
#[test]
fn r0101_18_a_copied_roll_up_is_no_reply() {
    let head = rollup::stamped("01-01 05:06 CET", "");
    let head = head.trim();
    // whole: with the list or the facts that end one
    for end in ["**Open as of 01-01 05:06 CET**\n- the door", "[Facts known now — they override any engine …]"] {
        assert_eq!(spoken::without_roll_up(&format!("{head}\nThe bakery has two ovens.\n\n{end}")), spoken::NO_ANSWER);
    }
    // only its heading over an answer, and again over half of that answer
    let answer = "**The door is mended.** It closes again.\n\nOne thing waits on you:\n\n- **Sunday**: open or not?";
    assert_eq!(spoken::without_roll_up(&format!("{head}\n\n{answer}\n\n{head}\n\nOne thing waits on you:\n\n- **Sunday**: open or not?")), answer);
    // the heading quoted inside an answer is his to read
    let quoted = format!("Every roll-up opens with this line:\n{head}\nIt is the brain's.");
    assert_eq!(spoken::without_roll_up(&quoted), quoted);
    assert_eq!(spoken::without_roll_up("The roll-up is fine."), "The roll-up is fine.");
}

/// … and that is what is stored.
#[tokio::test]
async fn r0101_18_the_stored_reply_has_no_roll_up_in_it() {
    let (st, dir, id, _) = on(None, &["[This roll-up covers the conversation up to 01-01 05:06 CET; what came after it, and is not in the lines below, is not here.]\n\nThe door is mended."]).await;
    assert_eq!(turn(&st, &id, "how is the door?").await.1, "The door is mended.");
    let _ = std::fs::remove_dir_all(&dir);
}

const HOUR: u64 = 3_600_000;
const ANSWERS: &str = "Comments on the bakery page\n\nPoint 1: yes\n\nPoint 2: no, keep the small oven\n\nPoint 3: on Sunday";

/// A MAIN with `n` folded exchanges, one an hour up to now, and a finished last turn.
fn main_with(st: &AppState, n: usize) -> String {
    let id = new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let now = now_ms();
    with_session(st, &id, |s| {
        for k in 0..n {
            let mut m = make_message(&id, "user", vec![text_part(&format!("question {k}"))]);
            m["info"]["time"]["created"] = json!(now - (n - k) as u64 * HOUR);
            m["info"]["meta"] = json!({ "key": format!("k{k}"), "digest": format!("[earlier turn] item {k} => answer {k}") });
            s.messages.push(m);
        }
        s.messages.push(make_message(&id, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&id, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now);
        s.messages.push(a);
    });
    id
}

fn put_text(st: &AppState, id: &str, at: usize, text: &str, more: Value) {
    with_session(st, id, |s| {
        s.messages[at]["parts"] = json!([text_part(text)]);
        for (k, v) in more.as_object().into_iter().flatten() {
            s.messages[at]["info"]["meta"][k] = v.clone();
        }
    });
}

fn summaries(st: &AppState, id: &str) -> Vec<String> {
    st.sessions.lock().unwrap()[id].messages.iter().filter(|m| m["info"]["summary"] == true).map(message_text).collect()
}

/// His numbered answers stand under the roll-up word for word, and under the next one again, never fed to the
/// summarizer as its own words. Not those of another session, nor of before last week. BASE: what the summary kept.
#[tokio::test]
async fn r0101_20_his_numbered_answers_stay_word_for_word() {
    let (url, mock) = mock_upstream("The bakery has two ovens.").await;
    let st = brain("roll-answers", "omarchy", &url);
    let id = main_with(&st, 36);
    put_text(&st, &id, 5, ANSWERS, json!({}));
    put_text(&st, &id, 6, "1 the mill is closed 2 the sacks are wet 3 no rye", json!({ "from": { "session": "ses_mill", "title": "Mill lead" } }));
    put_text(&st, &id, 0, "1 old one 2 old two 3 old three", json!({}));
    with_session(&st, &id, |s| s.messages[0]["info"]["time"]["created"] = json!(now_ms() - 8 * 24 * HOUR));
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    let first = summaries(&st, &id).pop().expect("a roll-up");
    for line in ["Point 1: yes", "Point 2: no, keep the small oven", "Point 3: on Sunday"] {
        assert!(first.contains(line), "{first}");
    }
    assert!(!first.contains("the sacks are wet") && !first.contains("old two"), "{first}");
    // the next one
    with_session(&st, &id, |s| {
        let again: Vec<Value> = s.messages.iter().filter(|m| m["info"]["meta"]["digest"].is_string()).take(24).cloned().collect();
        for mut m in again {
            m["info"]["id"] = json!(new_id("msg"));
            m["info"]["time"]["created"] = json!(now_ms());
            m["parts"] = json!([text_part("more")]);
            s.messages.push(m);
        }
        s.messages.push(make_message(&id, "user", vec![text_part("and now?")]));
    });
    digest_rollup_uncool(&id);
    rollup_after_reply(&st, &id, &tx).await;
    assert_eq!(summaries(&st, &id).len(), 2);
    let second = summaries(&st, &id).pop().unwrap();
    assert_eq!(second.matches("Point 2: no, keep the small oven").count(), 1, "{second}");
    let lines = mock.seen.lock().unwrap()[1]["messages"][1]["content"].as_str().unwrap().to_string();
    assert!(lines.contains("EARLIER ROLL-UP:") && lines.contains("two ovens") && !lines.contains("Point 2"), "{lines}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

const FROM: u64 = 24 * HOUR;

/// `main_with` under a good roll-up (30 h ago) and two damaged ones (10 h and 3 h ago).
fn damaged(st: &AppState) -> String {
    let id = main_with(st, 48);
    with_session(st, &id, |s| {
        for (hours, text) in [(3u64, "Waiting."), (10, "One line."), (30, "The good roll-up: two ovens, one mill.")] {
            let when = now_ms() - hours * HOUR - 1;
            let at = s.messages.iter().position(|m| m["info"]["time"]["created"].as_u64().unwrap() > when).unwrap();
            let mut ask = make_message(&id, "user", vec![json!({ "type": "compaction", "auto": true })]);
            let mut sum = make_message(&id, "assistant", vec![text_part(text)]);
            sum["info"]["summary"] = json!(true);
            for m in [&mut ask, &mut sum] {
                m["info"]["time"]["created"] = json!(when);
            }
            s.messages.splice(at..at, [ask, sum]);
        }
    });
    id
}

fn messages(st: &AppState, id: &str) -> Vec<Value> {
    st.sessions.lock().unwrap()[id].messages.clone()
}

/// The rebuild reads the good roll-up and everything since, puts one roll-up in place of the damaged ones, loses no
/// message, runs once, and its record undoes it.
#[tokio::test]
async fn r0101_19_the_damaged_roll_ups_are_written_again_once() {
    let (url, mock) = mock_upstream("The whole memory.").await;
    let st = brain("roll-rebuild", "omarchy", &url);
    let id = damaged(&st);
    let before = messages(&st, &id);
    let from = now_ms() - FROM;
    rebuild_memory(&st, from).await;
    let s = summaries(&st, &id);
    assert_eq!(s.len(), 2, "{s:#?}");
    assert!(s[0].starts_with("The good roll-up") && s[1].contains("The whole memory."), "{s:#?}");
    let lines = mock.seen.lock().unwrap()[0]["messages"][1]["content"].as_str().unwrap().to_string();
    assert!(lines.contains("EARLIER ROLL-UP: The good roll-up") && lines.contains("item 20 =>") && !lines.contains("One line.") && !lines.contains("Waiting."), "{lines}");
    // the conversation itself is untouched
    let talk = |v: &[Value]| v.iter().filter(|m| !is_compaction(m) && m["info"]["summary"] != true).map(|m| m["info"]["id"].clone()).collect::<Vec<_>>();
    assert_eq!(talk(&messages(&st, &id)), talk(&before));
    // once
    rebuild_memory(&st, from).await;
    assert_eq!(mock.seen.lock().unwrap().len(), 1);
    // the record undoes it
    let rec: Value = serde_json::from_slice(&std::fs::read(st.data_dir.join(format!("rebuilt-r0101-{id}.json"))).unwrap()).unwrap();
    let mut undone: Vec<Value> = messages(&st, &id).into_iter().filter(|m| !rec["added"].as_array().unwrap().contains(&m["info"]["id"])).collect();
    for r in rec["removed"].as_array().unwrap() {
        let at = undone.iter().position(|m| m["info"]["id"] == r["before"]).unwrap();
        undone.insert(at, r["message"].clone());
    }
    assert_eq!(undone, before);
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A model that fails changes nothing, and the rebuild is not ticked off: the next start tries again.
#[tokio::test]
async fn r0101_19_a_model_that_fails_changes_nothing() {
    let (url, mock) = mock_upstream("").await;
    let st = brain("roll-rebuild-fail", "omarchy", &url);
    let id = damaged(&st);
    let before = messages(&st, &id);
    let from = now_ms() - FROM;
    rebuild_memory(&st, from).await;
    assert_eq!(messages(&st, &id), before);
    assert!(!migration_done(&st.data_dir, REBUILD_MARK));
    assert_eq!(mock.seen.lock().unwrap().len(), 1, "a failed roll-up waits before it is sent again");
    // the next start, its wait over
    std::fs::remove_file(st.data_dir.join("rollup-backoff.json")).unwrap();
    *mock.line.lock().unwrap() = "The whole memory.".into();
    rebuild_memory(&st, from).await;
    assert!(migration_done(&st.data_dir, REBUILD_MARK) && summaries(&st, &id)[1].contains("The whole memory."));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// His turn never waits for the rebuild: it holds no run slot, and asks the model nothing while his turn is on.
#[tokio::test]
async fn r0101_19_an_owner_turn_goes_first() {
    let (url, mock) = mock_upstream("The whole memory.").await;
    let st = brain("roll-rebuild-owner", "omarchy", &url);
    let id = damaged(&st);
    let his = st.rolls.owner_turn(&id);
    let (st2, from) = (st.clone(), now_ms() - FROM);
    let job = tokio::spawn(async move { rebuild_memory(&st2, from).await });
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(mock.seen.lock().unwrap().is_empty(), "asked the model beside his turn");
    assert!(!st.run_locks.lock().unwrap().get(&id).is_some_and(|g| g.busy()), "holds MAIN's run slot");
    drop(his);
    job.await.unwrap();
    assert!(summaries(&st, &id)[1].contains("The whole memory."));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// Not in the gate: the rebuild on a copy of a real record, never the live one. `ROLL_DIR` as below, `ROLL_UPSTREAM` = a
/// model server that speaks for the brain's. Writes the new roll-up to `ROLL_OUT`.
#[tokio::test]
#[ignore]
async fn rebuild_a_copy_of_a_record() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k}"));
    let dir = std::path::PathBuf::from(env("ROLL_DIR"));
    let rec: Value = serde_json::from_slice(&std::fs::read(dir.join("rec.json")).unwrap()).unwrap();
    let st = brain("roll-copy", "omarchy", &env("ROLL_UPSTREAM"));
    for f in ["route-ledger.json", "routes-live.json"] {
        std::fs::copy(dir.join(f), st.data_dir.join(f)).unwrap();
    }
    let made = new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let id = rec["info"]["id"].as_str().unwrap().to_string();
    {
        let mut all = st.sessions.lock().unwrap();
        let mut s = all.remove(&made).unwrap();
        s.info["id"] = json!(id);
        s.messages = rec["messages"].as_array().unwrap().clone();
        all.insert(id.clone(), s);
    }
    let before = messages(&st, &id);
    rebuild_memory(&st, REBUILD_FROM_MS).await;
    let after = messages(&st, &id);
    let talk = |v: &[Value]| v.iter().filter(|m| !is_compaction(m) && m["info"]["summary"] != true).cloned().collect::<Vec<_>>();
    assert!(migration_done(&st.data_dir, REBUILD_MARK) && talk(&after) == talk(&before));
    let at = after.iter().rposition(|m| m["info"]["summary"] == true).unwrap();
    let out = json!({ "before": before.len(), "after": after.len(), "roll_ups": [summaries_of(&before), summaries_of(&after)], "at": at, "text": message_text(&after[at]),
        "context": rollup::est_tokens(&upstream_history(&after)), "context_before": rollup::est_tokens(&upstream_history(&before)) });
    std::fs::write(env("ROLL_OUT"), out.to_string()).unwrap();
    std::fs::copy(st.data_dir.join(format!("rebuilt-r0101-{id}.json")), dir.join("rebuilt.json")).unwrap();
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

fn summaries_of(v: &[Value]) -> usize {
    v.iter().filter(|m| m["info"]["summary"] == true).count()
}

/// Not in the gate: the request a roll-up of a real record sends, built by the brain's own code. `ROLL_DIR` = a folder
/// with `rec.json` (a copy of a session) and `route-ledger.json`; `ROLL_FROM` = the roll-up it starts under (an index),
/// `ROLL_TO` = the first message it does not cover. Writes `ROLL_OUT`.
#[tokio::test]
#[ignore]
async fn export_a_roll_up_request() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k}"));
    let dir = std::path::PathBuf::from(env("ROLL_DIR"));
    let (from, to): (usize, usize) = (env("ROLL_FROM").parse().unwrap(), env("ROLL_TO").parse().unwrap());
    let rec: Value = serde_json::from_slice(&std::fs::read(dir.join("rec.json")).unwrap()).unwrap();
    let st = brain("roll-export", "omarchy", "http://127.0.0.1:9");
    std::fs::copy(dir.join("route-ledger.json"), st.data_dir.join("route-ledger.json")).unwrap();
    let id = rec["info"]["id"].as_str().unwrap().to_string();
    let all = rec["messages"].as_array().unwrap();
    // the ask and its summary, then the conversation without the roll-ups written since
    let mut live: Vec<Value> = all[from - 1..=from].to_vec();
    live.extend(all[from + 1..to].iter().filter(|m| !is_compaction(m) && m["info"]["summary"] != true).cloned());
    let mut covered = upstream_history(&live);
    add_wake_reports(&mut covered, &live);
    let cutoff = live.iter().rev().find_map(|m| m["info"]["time"]["created"].as_u64()).map(rollup::cutoff_label).unwrap_or_default();
    let owner_list = rollup_owner_list(&st, &id);
    let fixes = stored_corrections(all, live.last().unwrap()["info"]["time"]["created"].as_u64().unwrap());
    let system = rollup::with_corrections(rollup::prompt_for(true, &cutoff, owner_list.as_deref()), &fixes);
    let parts = rollup::parts(rollup::entries(&covered), 600_000, 150_000, "[the middle of this range is left out]");
    let reqs: Vec<Value> = parts.iter().map(|p| rollup::request(&system, "", p)).collect();
    std::fs::write(env("ROLL_OUT"), serde_json::to_string(&json!({ "cutoff": cutoff, "parts": reqs })).unwrap()).unwrap();
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// Not in the gate: the changed checks over a real record. `ROLL_DIR` as above; prints what each one changes.
#[test]
#[ignore]
fn replay_the_checks_over_a_record() {
    let dir = std::path::PathBuf::from(std::env::var("ROLL_DIR").expect("ROLL_DIR"));
    let rec: Value = serde_json::from_slice(&std::fs::read(dir.join("rec.json")).unwrap()).unwrap();
    let all = rec["messages"].as_array().unwrap();
    let (mut n, mut heads, mut aloud) = (0, Vec::new(), Vec::new());
    for (i, m) in all.iter().enumerate().filter(|(_, m)| m["info"]["role"] == "assistant" && m["info"]["summary"] != true) {
        let t = message_text(m);
        n += 1;
        let (a, b) = (spoken::without_roll_up(&t), spoken::without_self_talk(&t));
        if a != t {
            heads.push((i, t.len(), a.len()));
        }
        if b != t {
            aloud.push((i, t.len(), b.len()));
        }
    }
    let now = all.last().unwrap()["info"]["time"]["created"].as_u64().unwrap();
    let his: Vec<(String, usize)> = numbered_answers(all, now).into_iter().map(|(w, t)| (w, t.len())).collect();
    println!("{n} replies; a roll-up cut: {heads:?}; would read as thinking aloud (asked only of an empty step's retry): {aloud:?}; his numbered messages: {his:?}");
    let st = brain("roll-checks", "omarchy", "http://127.0.0.1:9");
    std::fs::copy(dir.join("route-ledger.json"), st.data_dir.join("route-ledger.json")).unwrap();
    let id = rec["info"]["id"].as_str().unwrap();
    let (waiting, owed, done) = ledger::rollup_lists(&st, id).unwrap();
    let open = ledger::items(&st, id).into_iter().filter(|i| i.state == "open").count();
    println!("ledger: {open} open; in a roll-up: waiting {}, owed {}, done {}", waiting.len(), owed.len(), done.len());
    for o in owed.iter().filter(|o| o.contains("MAIN itself")) {
        println!("  still owed: {o}");
    }
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
