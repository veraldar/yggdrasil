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
/// What the first cut took away and is an answer (the second reader's cases): who reads it is named, and no reply is planned.
const ANSWERS_THAT_STAY: [&str; 10] = [
    "The owner said yes on Monday. The order went out to the mill at nine.",
    "The user table has three columns: name, town and age.",
    "The owner's page is live: https://bakery.example/bread",
    "So the user data is safe; nothing was deleted.",
    "He said nine o'clock, and the baker agreed.",
    "The owner's yes of Monday covers this.\n\n- the door is mended\n- the oven is next",
    "The owner asked when the bell rings.\n\nThe owner said nine on Monday, so nine it stands.",
    "The user guide is ready.\n\nI should answer the second part too: the oven is next.",
    "Okay. The user asked for two things and both are done.",
    "At nine.",
];

/// The retry's text is shown once the step is over, and never when it is the model talking to itself. BASE: streamed.
#[tokio::test]
async fn r0101_16_a_retry_that_thinks_aloud_is_not_shown() {
    let (st, dir, id, _) = on(omlx_levels(), &[EMPTY, ALOUD]).await;
    let (streamed, said) = turn(&st, &id, "when does the bell ring?").await;
    assert_eq!((said.as_str(), streamed.concat().as_str()), (spoken::NO_ANSWER, spoken::NO_ANSWER), "{streamed:?}");
    let _ = std::fs::remove_dir_all(&dir);
    // a first try that opens the same way is a message passed on: it stays
    let (st, dir, id, _) = on(omlx_levels(), &["The owner's word, verbatim: \"ring it twice\"."]).await;
    assert_eq!(turn(&st, &id, "tell the baker to ring it twice").await.1, "The owner's word, verbatim: \"ring it twice\".");
    let _ = std::fs::remove_dir_all(&dir);
}

/// An ordinary answer of that retry is shown and stored as it came, also one that names the owner. BASE (28a0912a): nine
/// of the ten were replaced, cut, or shown and then stored empty.
#[tokio::test]
async fn r0101_16_an_ordinary_answer_of_the_retry_stays() {
    for answer in ANSWERS_THAT_STAY {
        let replies: &'static [&'static str] = Box::leak(Box::new([EMPTY, answer]));
        let (st, dir, id, _) = on(omlx_levels(), replies).await;
        let (streamed, said) = turn(&st, &id, "when does the bell ring?").await;
        assert_eq!((said.as_str(), streamed.concat().as_str()), (answer, answer));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Only that one step is held and read: the next one streams as it comes, whatever its words. BASE (28a0912a): every later
/// step of the turn was held too, and this one replaced.
#[tokio::test]
async fn r0101_16_the_step_after_the_retry_is_not_cut() {
    let n = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let app = Router::new().route("/v1/chat/completions", post(move || {
        let step = n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        async move {
            let call = json!([{ "id": "c1", "type": "function", "function": { "name": "session_list", "arguments": "{}" } }]);
            Json(json!({ "choices": [{ "finish_reason": "stop", "message": match step {
                0 => json!({ "role": "assistant", "content": "" }),
                1 => json!({ "role": "assistant", "content": "", "tool_calls": call }),
                _ => json!({ "role": "assistant", "content": ALOUD }),
            } }] }))
        }
    }));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", l.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let (st, dir) = fallback_tests::fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
    let id = main_of(&st);
    let (streamed, said) = turn(&st, &id, "when does the bell ring?").await;
    assert_eq!((said.as_str(), streamed.concat().as_str()), (ALOUD, ALOUD));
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

/// They stand in the roll-up by id, in a list of their own, and only they: work that has "remember", "librarian_" or "tell
/// the owner" in it is owed as before. BASE (28a0912a): all six gone from the roll-up.
#[tokio::test]
async fn r0101_17_what_is_still_to_tell_or_store_is_named_by_id() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lines = [
        "MAIN itself — remember to close the three old mill sessions",
        "MAIN itself — find out why librarian_search finds nothing",
        "Other — mend the oven door — tell the owner when it is done",
        "MAIN itself — tell the owner: the oven door repair was never started",
        "MAIN itself — remember: the baker wants rye on Fridays — librarian_remember",
        "MAIN itself — correct #568: the door was mended on Monday — librarian_supersede",
    ];
    let body = format!("ROUTE — what MAIN should pass on:\n{}\n\nThe rest.", lines.iter().enumerate().map(|(k, l)| format!("{}. {l}", k + 1)).collect::<Vec<_>>().join("\n"));
    ledger::on_report(&m.st, &main, &json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false }));
    let note = rollup_owner_list(&m.st, &main).unwrap();
    let id_of = |part: &str| ledger::items(&m.st, &main).into_iter().find(|i| i.text.contains(part)).unwrap_or_else(|| panic!("{part}")).id;
    let owed = note.lines().find(|l| l.starts_with("Owed by the agent")).unwrap();
    for work in ["close the three old mill sessions", "finds nothing", "mend the oven door"] {
        assert!(owed.contains(&id_of(work)) && owed.contains(work), "{work}: {note}");
    }
    let said = note.lines().find(|l| l.starts_with("Still to tell or store")).unwrap_or_else(|| panic!("no list: {note}"));
    for word in ["never started", "rye on Fridays", "mended on Monday"] {
        assert!(said.contains(&id_of(word)) && !note.contains(word), "{word}: {note}");
    }
    assert_eq!(said.rsplit(": ").next().unwrap().split(", ").count(), 3, "three ids and no more: {said}");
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

/// A real answer under a copied heading stays: with a line "Open as of this morning", or under the facts line of a copied
/// roll-up. BASE (28a0912a): both replaced.
#[test]
fn r0101_18_an_answer_under_a_copied_heading_stays() {
    let head = rollup::stamped("01-01 05:06 CET", "");
    let head = head.trim();
    let answer = "The door is mended. It closes again.\n\n**Open as of this morning:** the oven.";
    assert_eq!(spoken::without_roll_up(&format!("{head}\n\n{answer}")), answer);
    let facts = "[Facts known now — they override any engine, model or release the roll-up above names: you run on root · m.]";
    let answer = "The door is mended, and Sunday waits on you.";
    assert_eq!(spoken::without_roll_up(&format!("{head}\n\nAn old list.\n\n**Open as of 01-01 05:06 CET:** the oven.\n\n{facts}\n\n{answer}")), answer);
    // three whole ones in a row (12-22 #8344) are no answer
    let whole = format!("{head}\n\nThe bakery has two ovens.\n\n**Open as of 01-01 05:06 CET:** the oven.\n\n{facts}");
    assert_eq!(spoken::without_roll_up(&format!("{whole}\n{whole}\n{whole}")), spoken::NO_ANSWER);
}

/// The facts block has several lines once there are releases: none of them is the answer. BASE (3428dc79): they were shown.
#[test]
fn r0101_18_the_releases_in_a_copied_roll_up_are_no_answer() {
    let head = rollup::stamped("01-01 05:06 CET", "");
    let facts = "[Facts known now — they override any engine, model or release the roll-up above names: you run on root · m; the live release is r2; the last day's releases and what each merged, all live unless a later one took it back:\n01-01 07:14 CET r2 (brain): feat/oven · fix/bell\n01-01 08:20 CET r3 (app): feat/door\n.]";
    let whole = format!("{}\n\nThe bakery has two ovens.\n\n{facts}", head.trim());
    assert_eq!(spoken::without_roll_up(&whole), spoken::NO_ANSWER);
    assert_eq!(spoken::without_roll_up(&format!("{whole}\n\nThe door is mended.\n\nSunday waits on you.")), "The door is mended.\n\nSunday waits on you.");
    // one that was cut inside the block has no answer under it
    assert_eq!(spoken::without_roll_up(whole.split("\n01-01 08:20").next().unwrap()), spoken::NO_ANSWER);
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

/// The comments he sends back from a page are kept whatever the points are called and however few; a message too long
/// for the block is left out alone; and every one has its date. BASE (28a0912a): only points 1, 2, 3 in a row, nothing at
/// all under a long one, and no date on the day itself.
#[test]
fn r0101_20_every_page_he_sent_back_is_kept_with_its_date() {
    let now = now_ms();
    let his = |text: &str, ago: u64| {
        let mut m = make_message("s", "user", vec![text_part(text)]);
        m["info"]["meta"] = json!({ "key": "k" });
        m["info"]["time"]["created"] = json!(now - ago);
        m
    };
    let page = |points: &str| format!("Comments on /api/artifact/oven.html\n\n{points}");
    for points in ["Point 1: yes\n\nPoint 2: no", "Point 3: yes\n\nPoint 5: no", "Point A1: no\n\nPoint A2: no", "Point 1: yes"] {
        let kept = numbered_answers(&[his(&page(points), 60_000)], now);
        assert_eq!(kept.len(), 1, "{points}");
        assert!(kept[0].1.contains(points.lines().last().unwrap()));
    }
    for other in ["I have 1 dog and 2 cats", "Comments on the weather: none.", "The Point 1 you made is good."] {
        assert!(numbered_answers(&[his(other, 60_000)], now).is_empty(), "{other}");
    }
    let long = format!("1 the whole plan {} 2 the end", "word ".repeat(1_700));
    let block = rollup::answers_block(&numbered_answers(&[his("1 yes 2 no", 2 * HOUR), his(&long, HOUR)], now));
    assert!(block.contains("1 yes 2 no") && !block.contains("the whole plan"), "{block}");
    let date = provider::local_time(now - 2 * HOUR)[..10].to_string();
    assert!(block.contains(&format!("\n{date} ")), "{date}: {block}");
}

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

/// The first damaged roll-up of `damaged`, by id: all the brain is told.
fn first_bad(st: &AppState, id: &str) -> String {
    messages(st, id).iter().find(|m| m["info"]["summary"] == true && message_text(m) == "One line.").unwrap()["info"]["id"].as_str().unwrap().to_string()
}

async fn rebuild(st: &AppState, first: &str) {
    rebuild_memory(st, &[first]).await
}

/// Is the first damaged one still in the record?
fn to_do(st: &AppState, id: &str, first: &str) -> bool {
    messages(st, id).iter().any(|m| m["info"]["id"] == first)
}

/// The undo files of the rebuild, oldest first.
fn undo_files(st: &AppState) -> Vec<std::path::PathBuf> {
    let mut v: Vec<_> = std::fs::read_dir(st.data_dir.as_path()).unwrap().map(|e| e.unwrap().path()).filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("rebuilt-r0101-")).collect();
    v.sort();
    v
}

/// Until the model was asked `n` times.
async fn asked(mock: &crate::switch::tests::Mock, n: usize) {
    for _ in 0..400 {
        if mock.seen.lock().unwrap().len() >= n { return }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("the model was not asked {n} times");
}

/// The rebuild as the brain runs it, beside everything: started, its first try failed, and waiting.
async fn failed_once(st: &AppState, first: &str) -> tokio::task::JoinHandle<()> {
    let (st2, first) = (st.clone(), first.to_string());
    let job = tokio::spawn(async move { rebuild(&st2, &first).await });
    for _ in 0..400 {
        if st.data_dir.join("rollup-backoff.json").exists() { break }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    tokio::time::sleep(Duration::from_millis(60)).await; // some looks at its wait
    job
}

/// A page he answered at too great length is named with its date, under the older answers it may change. BASE (3428dc79):
/// nothing said so, and the older yes stood there as his last word.
#[test]
fn r0101_20_an_answer_too_long_to_show_is_named() {
    let long = format!("Comments on /api/artifact/oven.html\n\nPoint 1: no, {}", "because ".repeat(1_200));
    let said = [("2027-01-01 08:00 CET", "Comments on /api/artifact/oven.html\n\nPoint 1: yes"), ("2027-01-01 09:00 CET", &long)].map(|(w, t)| (w.to_string(), t.to_string()));
    let block = rollup::answers_block(&said);
    let last = block.lines().last().unwrap();
    assert!(block.contains("Point 1: yes") && !block.contains("because"), "{block}");
    assert!(last.starts_with("2027-01-01 09:00 CET OWNER: [") && last.contains("/api/artifact/oven.html") && last.contains("too long to show"), "{last}");
    assert!(!rollup::answers_block(&said[..1]).contains("too long"));
}

/// A roll-up stored at the end of `id`, as MAIN's own are.
fn put_roll_up(st: &AppState, id: &str, text: &str) {
    let ask = make_message(id, "user", vec![json!({ "type": "compaction", "auto": true })]);
    let mut sum = make_message(id, "assistant", vec![text_part(text)]);
    sum["info"]["summary"] = json!(true);
    with_session(st, id, |s| s.messages.extend([ask, sum]));
}

fn messages(st: &AppState, id: &str) -> Vec<Value> {
    st.sessions.lock().unwrap()[id].messages.clone()
}

/// The rebuild reads the good roll-up and everything since, puts one roll-up in place of the damaged ones, loses no
/// message, runs once, and its record undoes it.
#[tokio::test]
async fn r0101_19_the_damaged_roll_ups_are_written_again_once() {
    let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
    let st = brain("roll-rebuild", "omarchy", &url);
    let id = damaged(&st);
    let before = messages(&st, &id);
    let first = first_bad(&st, &id);
    rebuild(&st, &first).await;
    let s = summaries(&st, &id);
    assert_eq!(s.len(), 2, "{s:#?}");
    assert!(s[0].starts_with("The good roll-up") && s[1].contains("The whole memory: two ovens."), "{s:#?}");
    let lines = mock.seen.lock().unwrap()[0]["messages"][1]["content"].as_str().unwrap().to_string();
    assert!(lines.contains("EARLIER ROLL-UP: The good roll-up") && lines.contains("item 20 =>") && !lines.contains("One line.") && !lines.contains("Waiting."), "{lines}");
    // the conversation itself is untouched
    let talk = |v: &[Value]| v.iter().filter(|m| !is_compaction(m) && m["info"]["summary"] != true).map(|m| m["info"]["id"].clone()).collect::<Vec<_>>();
    assert_eq!(talk(&messages(&st, &id)), talk(&before));
    // once
    rebuild(&st, &first).await;
    assert_eq!(mock.seen.lock().unwrap().len(), 1);
    // the record undoes it
    let rec: Value = serde_json::from_slice(&std::fs::read(&undo_files(&st)[0]).unwrap()).unwrap();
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
    let first = first_bad(&st, &id);
    let job = failed_once(&st, &first).await;
    assert_eq!(messages(&st, &id), before);
    assert!(to_do(&st, &id, &first) && undo_files(&st).is_empty());
    assert_eq!(mock.seen.lock().unwrap().len(), 1, "a failed roll-up waits before it is sent again");
    job.abort();
    // the next start, its wait over
    std::fs::remove_file(st.data_dir.join("rollup-backoff.json")).unwrap();
    *mock.line.lock().unwrap() = "The whole memory: two ovens.".into();
    rebuild(&st, &first).await;
    assert!(!to_do(&st, &id, &first) && summaries(&st, &id)[1].contains("The whole memory: two ovens."));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// His turn never waits for the rebuild: it holds no run slot, and asks the model nothing while his turn is on.
#[tokio::test]
async fn r0101_19_an_owner_turn_goes_first() {
    let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
    let st = brain("roll-rebuild-owner", "omarchy", &url);
    let id = damaged(&st);
    let his = st.rolls.owner_turn(&id);
    let (st2, first) = (st.clone(), first_bad(&st, &id));
    let job = tokio::spawn(async move { rebuild(&st2, &first).await });
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(mock.seen.lock().unwrap().is_empty(), "asked the model beside his turn");
    assert!(!st.run_locks.lock().unwrap().get(&id).is_some_and(|g| g.busy()), "holds MAIN's run slot");
    drop(his);
    job.await.unwrap();
    assert!(summaries(&st, &id)[1].contains("The whole memory: two ovens."));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A roll-up that read the damaged one never goes in over the rebuilt one: of the two that were written side by side the
/// second is dropped. BASE (28a0912a): it was stored last, so MAIN's memory started at it, and the rebuild was ticked off.
#[tokio::test]
async fn r0101_19_a_roll_up_begun_before_the_rebuild_is_dropped() {
    let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
    *mock.delay_ms.lock().unwrap() = 150;
    let st = brain("roll-rebuild-race", "omarchy", &url);
    let id = damaged(&st);
    with_session(&st, &id, |s| s.messages.extend((0..60).map(|k| {
        let mut m = make_message(&id, "user", vec![text_part("more")]);
        m["info"]["meta"] = json!({ "key": format!("m{k}"), "digest": format!("[earlier turn] late {k} => answer") });
        m
    })));
    let (st2, first) = (st.clone(), first_bad(&st, &id));
    let job = tokio::spawn(async move { rebuild(&st2, &first).await });
    asked(&mock, 1).await;
    // its pause is over, and MAIN's own begins under the damaged one
    digest_rollup_uncool(&id);
    let (tx, _rx) = mpsc::channel::<Event>(64);
    rollup_after_reply(&st, &id, &tx).await;
    job.await.unwrap();
    assert_eq!(mock.seen.lock().unwrap().len(), 2, "both were written");
    let second = mock.seen.lock().unwrap()[1]["messages"][1]["content"].as_str().unwrap().to_string();
    assert!(second.contains("EARLIER ROLL-UP: Waiting."), "the second read the damaged one: {second}");
    assert_eq!(summaries(&st, &id).len(), 2, "{:#?}", summaries(&st, &id));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// Without a first damaged roll-up in the record nothing is written, asked or changed, on no root. BASE (28a0912a): every
/// roll-up since 12-31 20:00 was replaced, on every root.
#[tokio::test]
async fn r0101_19_a_record_without_the_first_damaged_one_is_untouched() {
    let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
    for case in ["home", "a joined root", "in another session"] {
        let mut st = brain("roll-rebuild-none", "omarchy", &url);
        if case == "a joined root" {
            as_joined(&mut st);
        }
        let id = damaged(&st);
        if case == "in another session" {
            // another root's MAIN, as this one keeps it: not this root's own
            with_session(&st, &id, |s| s.info["title"] = json!("[MAIN] the mill"));
            rebuild(&st, &first_bad(&st, &id)).await;
        }
        let before = messages(&st, &id);
        rebuild_memory(&st, FIRST_DAMAGED).await;
        assert!(messages(&st, &id) == before, "{case}: {:#?}", summaries(&st, &id));
        assert!(mock.seen.lock().unwrap().is_empty(), "{case}: asked the model");
        assert!(undo_files(&st).is_empty(), "{case}");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A brain set up as a joined root's (`install/rootjoin.py`): it makes its own MAIN, names its home, and has the Mac's model.
fn as_joined(st: &mut AppState) {
    let c = Arc::get_mut(&mut st.config).unwrap();
    (c.peers.own_main, c.peers.home) = (true, Some("bakery".into()));
    (c.model, c.models) = ("m".into(), vec!["m".into()]);
    c.max_tokens = 16_384; // (the default of `YGG_MAX_TOKENS`)
    assert!(!c.peers.is_home_root());
}

/// The list goes to every root, and the one that has an id of it in its MAIN's record is the one that rebuilds: a joined
/// root too, on its own model, with the room a roll-up has. Once; the other ids of the list do nothing. BASE (a93ec1b1): a
/// joined root never rebuilt, and one id was all a brain could be told.
#[tokio::test]
async fn a_joined_root_with_an_id_of_the_list_is_rebuilt_once() {
    for joined in [true, false] {
        let (url, seen) = server(omlx_levels(), &["The whole memory: two ovens."]).await;
        let mut st = brain("roll-rebuild-joined", "mill", &url);
        as_joined(&mut st);
        if !joined {
            let c = Arc::get_mut(&mut st.config).unwrap();
            (c.peers.own_main, c.peers.home) = (false, None);
        }
        let id = damaged(&st);
        let (first, later) = (first_bad(&st, &id), messages(&st, &id).iter().rfind(|m| m["info"]["summary"] == true).unwrap()["info"]["id"].as_str().unwrap().to_string());
        // (a later damaged one in the list too: the earliest counts, and both go)
        let list = [FIRST_DAMAGED[0], later.as_str(), first.as_str(), FIRST_DAMAGED[1]];
        rebuild_memory(&st, &list).await;
        let s = summaries(&st, &id);
        assert!(s.len() == 2 && s[0].starts_with("The good roll-up") && s[1].contains("The whole memory: two ovens."), "{joined}: {s:#?}");
        let sent = seen.lock().unwrap().clone();
        assert!(sent.len() == 1 && sent[0]["model"] == "m" && sent[0]["max_tokens"] == ROLLUP_MAX_TOKENS && sent[0]["thinking_budget"] == 4_096, "{sent:#?}");
        // not twice: the id is gone from the record
        let after = messages(&st, &id);
        rebuild_memory(&st, &list).await;
        assert!(messages(&st, &id) == after && seen.lock().unwrap().len() == 1 && undo_files(&st).len() == 1, "{joined}");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// Every roll-up after the first damaged one was built on it and goes too, whenever it was written: before the start,
/// while the model writes, or between two tries. What was said after it stays. BASE (3428dc79, a list of ids): the
/// rebuild did nothing at all.
#[tokio::test]
async fn r0101_19_a_roll_up_written_later_is_rebuilt_too() {
    for when in ["before the start", "while the model writes", "between two tries"] {
        let (url, mock) = mock_upstream(if when == "between two tries" { "" } else { "The whole memory: two ovens." }).await;
        *mock.delay_ms.lock().unwrap() = 100;
        let st = brain("roll-rebuild-later", "omarchy", &url);
        let id = damaged(&st);
        let first = first_bad(&st, &id);
        let late = || {
            put_roll_up(&st, &id, "Built on the damaged one.");
            with_session(&st, &id, |s| s.messages.push(make_message(&id, "user", vec![text_part("said after it")])));
        };
        match when {
            "before the start" => {
                late();
                rebuild(&st, &first).await;
            }
            "while the model writes" => {
                let (st2, first) = (st.clone(), first.clone());
                let job = tokio::spawn(async move { rebuild(&st2, &first).await });
                asked(&mock, 1).await;
                late();
                job.await.unwrap();
            }
            _ => {
                let job = failed_once(&st, &first).await;
                late();
                *mock.line.lock().unwrap() = "The whole memory: two ovens.".into();
                std::fs::remove_file(st.data_dir.join("rollup-backoff.json")).unwrap(); // its wait is over
                job.await.unwrap();
            }
        }
        let s = summaries(&st, &id);
        assert!(s.len() == 2 && s[0].starts_with("The good roll-up") && s[1].contains("The whole memory: two ovens."), "{when}: {s:#?}");
        assert_eq!(message_text(messages(&st, &id).last().unwrap()), "said after it", "{when}");
        let undo: Value = serde_json::from_slice(&std::fs::read(&undo_files(&st)[0]).unwrap()).unwrap();
        assert_eq!(undo["removed"].as_array().unwrap().len(), 6, "{when}: the late one is kept too");
        // a second start does nothing
        let (after, calls) = (messages(&st, &id), mock.seen.lock().unwrap().len());
        rebuild(&st, &first).await;
        assert!(messages(&st, &id) == after && mock.seen.lock().unwrap().len() == calls, "{when}");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// The tries are counted over restarts; after the last one it is given up for good. BASE (3428dc79): every start began anew.
#[tokio::test]
async fn r0101_19_the_rebuild_gives_up_after_its_last_try() {
    let (url, mock) = mock_upstream("").await;
    let st = brain("roll-rebuild-up", "omarchy", &url);
    let id = damaged(&st);
    let (first, before) = (first_bad(&st, &id), messages(&st, &id));
    let waited = json!({ format!("{id}/rebuild"): { "fails": 9, "until": now_ms() - 1 } });
    std::fs::write(st.data_dir.join("rollup-backoff.json"), waited.to_string()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), rebuild(&st, &first)).await.expect("it ends");
    assert!(mock.seen.lock().unwrap().len() == 1 && messages(&st, &id) == before);
    // not at the next start either, its wait long over
    std::fs::write(st.data_dir.join("rollup-backoff.json"), json!({ format!("{id}/rebuild"): { "fails": 10, "until": now_ms() - 1 } }).to_string()).unwrap();
    *mock.line.lock().unwrap() = "The whole memory: two ovens.".into();
    rebuild(&st, &first).await;
    assert!(mock.seen.lock().unwrap().len() == 1 && messages(&st, &id) == before);
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// Fourteen days after the first damaged one it is given up too; a day before, it is not. BASE (3428dc79): no end.
#[tokio::test]
async fn r0101_19_the_rebuild_has_an_end_date() {
    for (days, ends) in [(13, false), (14, true)] {
        let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
        let st = brain("roll-rebuild-end", "omarchy", &url);
        let id = damaged(&st);
        let first = first_bad(&st, &id);
        let at = messages(&st, &id).iter().position(|m| m["info"]["id"] == first.as_str()).unwrap();
        with_session(&st, &id, |s| {
            for m in &mut s.messages[at - 1..=at] {
                m["info"]["time"]["created"] = json!(now_ms() - days * 24 * HOUR - HOUR);
            }
        });
        let before = messages(&st, &id);
        rebuild(&st, &first).await;
        assert!((messages(&st, &id) == before) == ends && mock.seen.lock().unwrap().is_empty() == ends, "{days}");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A rebuild that comes out short is a failed try: nothing is changed, and it is written again later. Short = under half
/// of the whole roll-up before it. BASE (3428dc79): "Waiting." went in and was done for good.
#[tokio::test]
async fn r0101_19_a_poor_rebuild_is_tried_again() {
    let (url, mock) = mock_upstream("Waiting.").await;
    let st = brain("roll-rebuild-poor", "omarchy", &url);
    let id = damaged(&st);
    let (first, before) = (first_bad(&st, &id), messages(&st, &id));
    let job = failed_once(&st, &first).await;
    assert!(messages(&st, &id) == before && undo_files(&st).is_empty(), "{:#?}", summaries(&st, &id));
    assert_eq!(mock.seen.lock().unwrap().len(), 1, "it waits");
    *mock.line.lock().unwrap() = "The whole memory: two ovens.".into();
    std::fs::remove_file(st.data_dir.join("rollup-backoff.json")).unwrap(); // its wait is over
    job.await.unwrap();
    assert!(summaries(&st, &id)[1].contains("The whole memory: two ovens."));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// The damaged one may be the first of its record, with no whole one before it: then the rebuild reads from the start, and
/// it must be longer than what it replaces. BASE (2d220e6d): any word went in, and it was done for good.
#[tokio::test]
async fn a_damaged_first_roll_up_is_rebuilt_by_a_longer_one() {
    let (url, mock) = mock_upstream("Idle.").await;
    let st = brain("roll-rebuild-first", "mill", &url);
    let id = damaged(&st);
    with_session(&st, &id, |s| {
        let good = s.messages.iter().position(|m| message_text(m).starts_with("The good roll-up")).unwrap();
        s.messages.drain(good - 1..=good);
    });
    let (first, before) = (first_bad(&st, &id), messages(&st, &id));
    let job = failed_once(&st, &first).await;
    assert!(messages(&st, &id) == before && undo_files(&st).is_empty(), "{:#?}", summaries(&st, &id));
    *mock.line.lock().unwrap() = "The whole memory: two ovens.".into();
    std::fs::remove_file(st.data_dir.join("rollup-backoff.json")).unwrap(); // its wait is over
    job.await.unwrap();
    let s = summaries(&st, &id);
    assert!(s.len() == 1 && s[0].contains("The whole memory: two ovens."), "{s:#?}");
    let lines = mock.seen.lock().unwrap().last().unwrap()["messages"][1]["content"].as_str().unwrap().to_string();
    assert!(lines.contains("item 0 =>") && !lines.contains("EARLIER ROLL-UP"), "{lines}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A range over the size limit is read in parts, whole. BASE (28a0912a): its middle was left out.
#[tokio::test]
async fn r0101_19_the_rebuild_leaves_nothing_out() {
    let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
    let mut st = brain("roll-rebuild-long", "omarchy", &url);
    Arc::get_mut(&mut st.config).unwrap().rollup_tokens = 10_000;
    let id = damaged(&st);
    let wide = "flour ".repeat(900);
    with_session(&st, &id, |s| {
        for m in s.messages.iter_mut().filter(|m| m["info"]["meta"]["digest"].is_string()) {
            m["info"]["meta"]["digest"] = json!(format!("{} {wide}", m["info"]["meta"]["digest"].as_str().unwrap()));
        }
    });
    rebuild(&st, &first_bad(&st, &id)).await;
    let read: String = mock.seen.lock().unwrap().iter().map(|b| b["messages"][1]["content"].as_str().unwrap().to_string()).collect();
    assert!(summaries(&st, &id)[1].contains("The whole memory: two ovens.") && !read.contains("left out"));
    // everything between the good roll-up and the new one
    let all = messages(&st, &id);
    let at: Vec<usize> = (0..all.len()).filter(|&i| all[i]["info"]["summary"] == true).collect();
    let covered: Vec<&str> = all[at[0]..at[1]].iter().filter_map(|m| m["info"]["meta"]["digest"].as_str()).map(|d| d["[earlier turn] ".len()..].split(" =>").next().unwrap()).collect();
    assert!(covered.len() >= 10, "{covered:?}");
    for item in covered {
        assert!(read.contains(&format!("{item} =>")), "{item} was not read");
    }
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A brain stopped after the undo file and before the record was saved starts again with the file AND the damaged ones:
/// it rebuilds, under a new file, and the first file stays as it was. BASE (3428dc79): the file alone ticked it off.
#[tokio::test]
async fn r0101_19_a_stop_before_the_record_is_saved_cancels_nothing() {
    let (url, mock) = mock_upstream("The whole memory: two ovens.").await;
    let st = brain("roll-rebuild-stop", "omarchy", &url);
    let id = damaged(&st);
    let (first, before) = (first_bad(&st, &id), messages(&st, &id));
    rebuild(&st, &first).await;
    let old: Vec<(std::path::PathBuf, Vec<u8>)> = undo_files(&st).into_iter().map(|p| (p.clone(), std::fs::read(p).unwrap())).collect();
    assert_eq!(old.len(), 1);
    with_session(&st, &id, |s| s.messages = before.clone()); // the record as the stop left it
    let _ = std::fs::remove_file(st.data_dir.join(".migrations"));
    tokio::time::sleep(Duration::from_millis(3)).await;
    rebuild(&st, &first).await;
    assert!(!to_do(&st, &id, &first) && mock.seen.lock().unwrap().len() == 2, "{:#?}", summaries(&st, &id));
    assert_eq!(undo_files(&st).len(), 2);
    assert!(std::fs::read(&old[0].0).unwrap() == old[0].1, "the first file was written over");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// While the rebuild waits after a failure MAIN's own small roll-ups go on. BASE (28a0912a): each look took their pause.
#[tokio::test]
async fn r0101_19_a_rebuild_that_waits_holds_up_no_roll_up() {
    let (url, _mock) = mock_upstream("").await;
    let st = brain("roll-rebuild-wait", "omarchy", &url);
    let id = damaged(&st);
    let first = first_bad(&st, &id);
    let job = failed_once(&st, &first).await;
    assert!(to_do(&st, &id, &first) && digest_rollup_cooled(&id));
    job.abort();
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
    rebuild_memory(&st, FIRST_DAMAGED).await;
    let after = messages(&st, &id);
    let talk = |v: &[Value]| v.iter().filter(|m| !is_compaction(m) && m["info"]["summary"] != true).cloned().collect::<Vec<_>>();
    assert!(!FIRST_DAMAGED.iter().any(|f| to_do(&st, &id, f)) && talk(&after) == talk(&before));
    let at = after.iter().rposition(|m| m["info"]["summary"] == true).unwrap();
    let out = json!({ "before": before.len(), "after": after.len(), "roll_ups": [summaries_of(&before), summaries_of(&after)], "at": at, "text": message_text(&after[at]),
        "context": rollup::est_tokens(&upstream_history(&after)), "context_before": rollup::est_tokens(&upstream_history(&before)) });
    std::fs::write(env("ROLL_OUT"), out.to_string()).unwrap();
    std::fs::copy(&undo_files(&st)[0], dir.join("rebuilt.json")).unwrap();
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
        let (a, b) = (spoken::without_roll_up(&t), if spoken::talks_to_itself(&t) { String::new() } else { t.clone() });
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
