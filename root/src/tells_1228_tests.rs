//! 12-28 evaluation (R1228-8 … R1228-13): what the owner was told that they had been told already, or that was never
//! meant for them. The texts are the sessions' and the brain's own, from MAIN's record of the night of 12-27.
//! (R1228-7, the apps' on/off lines: mods_tests.rs.)

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;
use crate::claim_guard_tests::{Scripted, says, scripted};
use crate::{BRAIN_SAID_MARK, message_text, with_session};

const GREEN: &str = "[trunk] ✓ release 20261228-0018-27a3d05f: no worse in its first 45 minutes (live since 00:27; first byte p95, your devices: 74 ms → 11 ms (no route with 20+ of them on both sides); 5xx: 0 in 58 min → 0 in 45 min; failed test requests: 0 in 58 min → 0 in 45 min) — report only";
const WORSE: &str = "[trunk] ! worse after release 20261227-1610-ed756b08: first byte p95 (api.roots 610 ms → 976 ms, median 237 ms → 397 ms) (live since 16:34) — report only";
const NO_BASELINE: &str = "[trunk] release 20261227-1610-ed756b08 (live since 16:34): no baseline to compare with (the meter has 12 minutes from the hour before it) — report only";

async fn wait_for(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..200 {
        if ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("never: {what}");
}

fn inbox(m: &Scripted, main: &str) -> Vec<Value> {
    m.st.sessions.lock().unwrap()[main].inbox.clone()
}

/// MAIN's inbox after `line` was posted by a watcher.
async fn filed(m: &Scripted, main: &str, line: &str) -> Value {
    let before = inbox(m, main).len();
    external_report(&m.st, main, line);
    wait_for("the line is filed", || inbox(m, main).len() > before).await;
    inbox(m, main).pop().unwrap()
}

/// R1228-8: a green check is on record and nothing else: no wake (the sweep's neither), no line in the owner's next
/// turn. One that found something, compared nothing, or says more than the one line still wakes MAIN.
#[tokio::test]
async fn a_green_release_check_is_filed_and_wakes_nobody() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("(quiet)")]);
    let ev = filed(&m, &main, GREEN).await;
    assert!(!m.st.wakes.lock().unwrap().contains(&main), "no wake is on the way: {ev}");
    assert!(door_pending_sweep(&m.st).is_empty(), "and the minute sweep starts none");
    assert_eq!(owner_inbox_lines(&m.st, &main), [""; 0], "the owner's next message does not bring it either");
    assert_eq!(ev["body"], GREEN, "it is on record");
    for line in [WORSE.to_string(), NO_BASELINE.into(), format!("{GREEN}\n[trunk] ! 3 requests failed"), "✓ the backup is done — /api/artifact/backup.html".into()] {
        let ev = filed(&m, &main, &line).await;
        assert!(ev["relevance"] == "worth_knowing" && m.st.wakes.lock().unwrap().contains(&main), "{line}: {ev}");
        m.st.wakes.lock().unwrap().remove(&main);
    }
    // a wake for something else does not carry it
    let taken = take_events(&m.st, &main, true);
    assert_eq!(taken.len(), 4, "{taken:?}");
    assert!(taken.iter().all(|e| e["body"] != GREEN), "{taken:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// One session's reports to MAIN, one wake each: is the news of the last one told already?
fn news_told(tag: &str, reports: &[&str]) -> bool {
    let st = tree_state(tag);
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut s) = sess("main", "[MAIN]", None, json!({}));
        s.info["agent"] = json!("coordinator");
        m.insert(k, s);
    }
    let mut last = Value::Null;
    for (i, body) in reports.iter().enumerate() {
        let mut e = json!({ "id": format!("e{i}"), "at": 1_000 + i, "from": "ses_integrator", "title": "Release integrator", "status": "stalled", "headline": "h",
            "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": true });
        settle_peer_event(&mut e, None);
        assert!(e["news"].is_string(), "it says something is live: {body}");
        with_session(&st, "main", |s| s.inbox.push(e.clone()));
        let mut evs = vec![e];
        mark_repeat_asks(&st, "main", &mut evs);
        last = evs.remove(0);
    }
    assert_eq!(last["news_told"] != true, door_wake_text(&[last.clone()]).contains(OUTCOME_ASK), "told news is not ordered told again: {last}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    last["news_told"] == true
}

const WEATHER: &str = "RESULT: **The weather icon is live at home since 00:08**, in release 20261227-2256-85b12104. I opened the live pages at phone size.";
const TRAIN: &str = "RESULT: Train 18 is live at home since 11:42 as `20261227-1033-f4ec3c6a`. The six joined roots still run the old version.";
const HEAD: &str = "The app and brain half of the second head is live at home since 02:04:00, in release `20261227-0130-8147db27`.";

/// R1228-9: the same release in other words is told news.
#[test]
fn a_release_told_before_is_not_new_in_other_words() {
    for (i, reports) in [
        // #10157, then #10160: "it" is the release the sentence before names
        vec![WEATHER, "That was the late notice for the weather release (20261227-2256-85b12104). It went live at 00:08; I've already checked and reported it, so nothing more to do there.\n\nThe voice agent is still on its way."],
        vec![
            "The app part has been live since 14:43 as release 20261227-1213-1b63a4da.",
            "The app release is live and checked: 20261227-1213-1b63a4da, on hub-app and hub-app-tailnet.",
        ],
        vec![HEAD, "This wake reports the home deploy I've already checked: 20261227-0130-8147db27 has been live since 02:04:00."],
        // by its commit alone, and after home and the roots were each told
        vec![HEAD, "Release `8147db27` is live at home, and all is well."],
        vec![
            TRAIN,
            "All six joined roots are live on this morning's release, 20261227-1033-f4ec3c6a; each passed its checks.",
            "This morning's release, 20261227-1033-f4ec3c6a, is live on home and all six joined roots, and its first hour was no worse.",
        ],
    ]
    .iter()
    .enumerate()
    {
        assert!(news_told(&format!("r1228-told-{i}"), reports), "{}", reports.last().unwrap());
    }
}

/// … and what was not told stays news: another release, the same one on more roots, or one nobody can tell apart.
#[test]
fn news_of_another_release_or_another_place_is_still_news() {
    for (i, reports) in [
        vec![WEATHER, "RESULT: **The speech-to-text switch is live since 00:27.** The voice agent runs release 20261228-0018-27a3d05f."],
        vec![HEAD, "Release `8147db27` is live on home and all six roots."],
        vec![TRAIN, "All six joined roots are live on this morning's release, 20261227-1033-f4ec3c6a; each passed its checks."],
        // the release named after the news may be the next one, and a date is no release
        vec![WEATHER, "The mute key is live since 19:35. Release 20261227-2256-85b12104 has nothing to do with it."],
        vec!["The page is live since 20261227.", "The film is live since 20261227, with sound."],
        // the first report only said that this release comes next
        vec!["The mute key is live since 19:35. Release 20261227-2256-85b12104 comes next.", WEATHER],
    ]
    .iter()
    .enumerate()
    {
        assert!(!news_told(&format!("r1228-new-{i}"), reports), "{}", reports.last().unwrap());
    }
    let roots = ["thor".to_string(), "loki".to_string()];
    let told = ["Release 8147db27 is live on thor."];
    assert!(crate::news::release_told("8147db27 is live on thor since 02:10.", "", &told, &roots));
    assert!(!crate::news::release_told("8147db27 is live on loki since 02:12.", "", &told, &roots), "one root at a time");
    assert!(!crate::news::release_told("8147db27 is live at home since 02:14.", "", &told, &roots));
}

/// R1228-10: MAIN copied the mark of the brain's own lines into its reply, with lines the brain never wrote
/// (#10145). What is stored and shown has neither.
#[tokio::test]
async fn the_brains_mark_never_stands_in_a_reply() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let copied = format!(
        "The weather fix is not deployed yet.\n\n{BRAIN_SAID_MARK} (apps): weather on for home — tap ⋮, then the cloud\n\n- **{BRAIN_SAID_MARK}** (apps): weather off for home\n\nThat tap puts the site on the record."
    );
    m.set(vec![says(&copied)]);
    let reply = m.turn(&main, "is the weather icon there?").await;
    assert_eq!(message_text(&reply), "The weather fix is not deployed yet.\n\nThat tap puts the site on the record.");
    let stored = m.st.sessions.lock().unwrap()[&main].messages.iter().map(message_text).collect::<Vec<_>>().join("\n");
    assert!(!stored.contains("posted in this chat"), "{stored}");
    // a reply that is nothing else keeps what it says
    m.set(vec![says(&format!("{BRAIN_SAID_MARK} (trunk alert): the trunk answers again"))]);
    assert_eq!(message_text(&m.turn(&main, "is the trunk up?").await), "the trunk answers again");
    // a session that writes about the mark is left alone, and so is a reply without one
    for said in [format!("I fixed `{BRAIN_SAID_MARK}` in main.rs."), format!("const MARK: &str = \"{BRAIN_SAID_MARK}\";"), "One.\n\n\nTwo.  ".into()] {
        assert_eq!(crate::strip_brain_said(&said), said);
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1228-11 ──

fn typed(id: &str, at: u64, role: &str, parent: &str, text: &str) -> Value {
    json!({ "info": { "id": id, "role": role, "parentID": parent, "time": { "created": at, "completed": at }, "meta": {} }, "parts": [{ "type": "text", "text": text }] })
}

/// How the owner's message `text` reads in the history once two newer ones stand after it.
fn folded(text: &str) -> String {
    let mut msgs = vec![typed("m0", 1_000, "user", "", text), typed("r0", 1_001, "assistant", "m0", "Noted, all of them.")];
    for k in 1..=3u64 {
        msgs.push(typed(&format!("m{k}"), 1_000 + k * 10, "user", "", "and the next thing"));
        msgs.push(typed(&format!("r{k}"), 1_001 + k * 10, "assistant", &format!("m{k}"), "Done."));
    }
    crate::collapse_stale_owner(&mut msgs);
    msgs[0]["info"]["meta"]["digest"].as_str().expect("the old exchange is folded").to_string()
}

/// R1228-11: ten words per point, no punctuation: a point that asked for work ended in "… no improve the" and was read
/// as "no improvement needed". Every point stands whole, as it was written.
#[test]
fn a_numbered_answer_keeps_every_point_whole_in_the_history() {
    let nine = "that is a job for the gardener, no? improve the gardener? the beds are full of weeds since May";
    let d = folded(&format!("Comments on the plan\n\nPoint 1: not sure it is still true, ask again\n\nPoint 2: {nine}\n\nPoint 3: yes"));
    assert!(d.contains(&format!("[his items: 1 not sure it is still true, ask again; 2 {nine}; 3 yes]")), "{d}");
    // the other ways he numbers: a run-on line, a list with marks, quotes and a decimal inside
    let d = folded("1 not on the desk until Monday, so what do you bet is missing there, really? 2 why? 3 use \"plum 5.5\" if you want, but only for Bob's page");
    assert!(d.contains("[his items: 1 not on the desk until Monday, so what do you bet is missing there, really?; 2 why?; 3 use \"plum 5.5\" if you want, but only for Bob's page]"), "{d}");
    let d = folded("1. the first\nover two lines\n2) - the second (maybe)\n3: *the third*");
    assert!(d.contains("[his items: 1 the first over two lines; 2 the second (maybe); 3 *the third]"), "{d}");
    // a pasted book is cut, and the cut is said
    let d = folded(&format!("1 {} 2 yes", "leaf ".repeat(4_000)));
    assert!(d.chars().count() < 4_000 && d.contains("leaf… [cut: the rest is in his message]; 2 yes]"), "{}", d.chars().count());
}

// ── R1228-12 ──

/// One model step that says `text` and calls `name`.
fn says_and_calls(text: &str, name: &str, args: Value) -> Value {
    let mut v = crate::claim_guard_tests::calls(name, args);
    v["choices"][0]["message"]["content"] = json!(text);
    v
}

const PROMISE: &str = "Point 2 is with the painter. I'll build 4 after 2, because both use the same cards.";

/// R1228-12 (#9943): one send that went through switched the check off, and "I'll build 4 after 2" stood in the reply
/// with nothing behind it.
#[tokio::test]
async fn a_promise_nothing_carries_is_checked_beside_a_send_that_went_through() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kid = m.session("Card painter", "junior", Some(&main));
    let send = |text: &str| crate::claim_guard_tests::calls("session_send", json!({ "id": kid, "message": text }));
    // said plainly after the note: the reply the owner gets
    m.set(vec![send("Paint the page of point 2: comments on each line."), says(PROMISE), says("Point 2 is with the painter. Point 4 is not started: it waits for 2.")]);
    let reply = message_text(&m.turn(&main, "go on with 2 and 4").await);
    assert_eq!(reply, "Point 2 is with the painter. Point 4 is not started: it waits for 2.");
    assert_eq!(m.n(), 3, "one retry");
    let note = m.last_user(2);
    assert!(note.contains("I'll build 4 after 2") && note.contains("Card painter") && note.contains("session_start"), "{note}");
    // promised again: the owner reads that it is not started
    let k = m.n();
    let mut script = vec![says("ok"); k];
    script.extend([send("Paint the page of point 2 again."), says(PROMISE), says(PROMISE)]);
    m.set(script);
    let reply = message_text(&m.turn(&main, "again").await);
    assert!(reply.contains("(not started yet: I'll build 4 after 2, because both use the same cards)"), "{reply}");
    // the send carries it: no retry
    let k = m.n();
    let mut script = vec![says("ok"); k];
    script.extend([send("Paint point 2. When it is merged, build point 4: both use the same cards."), says(PROMISE)]);
    m.set(script);
    assert_eq!(message_text(&m.turn(&main, "once more").await), PROMISE);
    assert_eq!(m.n(), k + 2, "nothing to ask");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1228-12: the line said BEFORE the send ended the turn there, unread.
#[tokio::test]
async fn a_promise_said_before_the_send_is_checked_too() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kid = m.session("Card painter", "junior", Some(&main));
    m.set(vec![says_and_calls(PROMISE, "session_send", json!({ "id": kid, "message": "Paint the page of point 2." })), says("Point 4 is not started: it waits for 2.")]);
    let reply = message_text(&m.turn(&main, "go on with 2 and 4").await);
    assert!(reply.ends_with("Point 4 is not started: it waits for 2."), "{reply}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1228-13 ──

/// A librarian with these facts active; a forgotten one leaves the list.
async fn librarian(m: &mut Scripted, active: &[u64]) -> std::sync::Arc<std::sync::Mutex<Vec<u64>>> {
    use axum::{Json, Router, routing::{get, post}};
    let on = std::sync::Arc::new(std::sync::Mutex::new(active.to_vec()));
    let (a, f) = (on.clone(), on.clone());
    let tool = |n: &str| json!({ "name": n, "scope": "self", "description": n, "parameters": { "type": "object", "properties": {} } });
    let manifest = json!({ "name": "librarian", "tools": [tool("remember"), tool("forget")] });
    let man = manifest.clone();
    let app = Router::new()
        .route("/manifest", get(move || async move { Json(man) }))
        .route("/call/active", post(move |Json(b): Json<Value>| async move {
            let on = a.lock().unwrap();
            let ids: Vec<String> = b["input"]["ids"].as_array().into_iter().flatten().filter_map(Value::as_u64).filter(|n| on.contains(n)).map(|n| format!("#{n}")).collect();
            Json(json!({ "output": ids.join(", ") }))
        }))
        .route("/call/remember", post(|| async { Json(json!({ "output": "kept under 'x' as #900" })) }))
        .route("/call/forget", post(move |Json(b): Json<Value>| async move {
            f.lock().unwrap().retain(|n| Some(*n) != b["input"]["id"].as_u64());
            Json(json!({ "output": "forgotten" }))
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let ext = &mut std::sync::Arc::get_mut(&mut m.st.config).expect("nobody else holds the config yet").ext;
    ext.list = vec![("librarian".into(), url)];
    ext.manifests.lock().unwrap().insert("librarian".into(), manifest);
    on
}

/// The ids of a route's items, filed as a report to MAIN.
fn route(m: &Scripted, main: &str, lines: &[&str]) -> Vec<String> {
    let body = format!("ROUTE — what MAIN should pass on:\n{}", lines.iter().enumerate().map(|(i, l)| format!("{}. {l}", i + 1)).collect::<Vec<_>>().join("\n"));
    let ev = json!({ "id": "evt_route", "at": crate::now_ms(), "from": "ses_eval", "title": "Coordinator evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false });
    with_session(&m.st, main, |s| s.inbox.push(ev.clone()));
    crate::ledger::on_report(&m.st, main, &ev);
    crate::ledger::items(&m.st, main).into_iter().map(|i| i.id).collect()
}

fn state_of(m: &Scripted, main: &str, id: &str) -> String {
    crate::ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap().state
}

/// R1228-13 (R1228-35, R1222-59, R1225-37): "retire facts …" was skipped for the session cap, or as "recorded in #519",
/// and recall went on showing the wrong facts.
#[tokio::test]
async fn an_item_that_retires_facts_stays_open_while_one_of_them_is_active() {
    let mut m = scripted().await;
    let on = librarian(&mut m, &[512, 514, 516, 534]).await;
    let main = m.session("[MAIN]", "coordinator", None);
    let ids = route(&m, &main, &[
        "MAIN itself — retire facts #514, #516, #517 and #534; they are wrong and still active — librarian_supersede",
        "MAIN itself — remember: #514 is wrong (wrong id, \"asked once\"); #512 stands: the shed was never painted — librarian_remember",
        "MAIN itself — remember: the shed key hangs behind the door since Monday — librarian_remember",
    ]);
    let skip = async |id: &str, reason: &str| run(&m.st, &main, "route_skip", &json!({ "id": id, "reason": reason })).await;
    let no = skip(&ids[0], "New pitch item: the 24-session cap is full; it cannot take it until a slot frees.").await;
    assert!(!no.ok && no.output.contains("#514, #516, #534") && !no.output.contains("#517 are") && no.output.contains("librarian_forget"), "{}", no.output);
    assert_eq!(state_of(&m, &main, &ids[0]), "open");
    let no = skip(&ids[1], "Done in this turn: recorded in #519.").await;
    assert!(!no.ok && no.output.contains("fact #514 is still active"), "{}", no.output);
    // an item that names no fact to retire is let go as before
    assert!(skip(&ids[2], "Kept under another name already.").await.ok);
    // the facts are gone: now it closes
    on.lock().unwrap().retain(|n| *n == 512);
    for id in &ids[..2] {
        let done = skip(id, "Forgotten in this turn.").await;
        assert!(done.ok, "{}", done.output);
        assert_ne!(state_of(&m, &main, id), "open");
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1228-13, the other way such an item closed: the new fact was kept, the wrong one stayed beside it (R1227-52).
#[tokio::test]
async fn a_kept_fact_does_not_close_an_item_whose_wrong_fact_is_active() {
    let mut m = scripted().await;
    let on = librarian(&mut m, &[534]).await;
    let main = m.session("[MAIN]", "coordinator", None);
    let ids = route(&m, &main, &["MAIN itself — remember: the shed goes under the north account with the shared key; fact #534 is wrong — librarian_remember"]);
    let keep = crate::claim_guard_tests::calls("librarian_remember", json!({ "topic": "shed", "fact": format!("{}: the shed goes under the north account with the shared key; fact #534 is wrong", ids[0]) }));
    m.set(vec![keep.clone(), says("(quiet)")]);
    let reply = m.turn(&main, "note it").await;
    let out = reply["parts"].as_array().unwrap().iter().find(|p| p["type"] == "tool").unwrap()["state"]["output"].as_str().unwrap().to_string();
    assert_eq!(state_of(&m, &main, &ids[0]), "open", "{out}");
    assert!(out.contains("#534") && out.contains("librarian_supersede"), "{out}");
    on.lock().unwrap().clear();
    let k = m.n();
    let mut script = vec![says("(quiet)"); k];
    script.extend([keep, says("(quiet)")]);
    m.set(script);
    m.turn(&main, "note it again").await;
    assert_eq!(state_of(&m, &main, &ids[0]), "closed");
    let _ = std::fs::remove_dir_all(&m.dir);
}
