//! first_pass.rs: `auto` decides once per message of the owner's, and what it decides holds. The arms differ in the
//! model's decision alone.
use super::fallback_tests::fb_app;
use super::think_tests::{Bodies, main_of, omlx_levels, server, set};
use super::*;

const CLEAR: &str = r#"{"context":"clear","next":"answer","think":"short"}"#;
const LONG: &str = r#"{"context":"clear","next":"delegate","think":"long"}"#;
const MISSING: &str = r#"{"context":"missing","next":"delegate","think":"short"}"#;

async fn owner(st: &AppState, sid: &str, text: &str) -> String {
    let mut m = make_message(sid, "user", vec![text_part(text)]);
    m["info"]["meta"] = json!({ "key": "k" });
    send(st, sid, m).await
}

async fn send(st: &AppState, sid: &str, m: Value) -> String {
    let tid = m["info"]["id"].as_str().unwrap().to_string();
    with_session(st, sid, |s| s.messages.push(m));
    let (tx, _rx) = mpsc::channel(256);
    run_turn(st, sid, &tx, 0, false, &tid).await.expect("the turn runs");
    tid
}

/// The bodies of MAIN's own calls and of the first passes.
fn split(b: &Bodies) -> (Vec<Value>, Vec<Value>) {
    b.lock().unwrap().iter().cloned().partition(|b| b["max_tokens"] != 50)
}

fn newest(b: &Value) -> String {
    b["messages"].as_array().unwrap().iter().rev().find(|m| m["role"] == "user").unwrap()["content"].as_str().unwrap().to_string()
}

async fn auto(replies: &'static [&'static str], levels: Option<Value>) -> (AppState, String, Bodies, std::path::PathBuf) {
    let (url, seen) = server(levels, replies).await;
    let (st, dir) = fb_app(url, profiles::Profiles::load(None), vec!["m".into()]);
    let main = main_of(&st);
    set(&st, json!({ "variant": "auto" })).await;
    (st, main, seen, dir)
}

#[tokio::test]
async fn the_decision_sets_the_note_and_the_level_is_medium() {
    for (said, text, note) in [(CLEAR, "the invoice page", "looks like a question"), (LONG, "the invoice page", "may ask for work"), (MISSING, "the other one", "not in view")] {
        let replies: &'static [&'static str] = Box::leak(vec![said, "done"].into_boxed_slice());
        let (st, main, seen, dir) = auto(replies, omlx_levels()).await;
        owner(&st, &main, text).await;
        let (own, first) = split(&seen);
        assert_eq!((own.len(), first.len()), (1, 1), "{said}");
        assert_eq!(first[0]["reasoning_effort"], "off");
        assert_eq!(own[0]["thinking_budget"], 1024, "{said}");
        assert!(newest(&own[0]).contains(note), "{said}: {}", newest(&own[0]));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// The brain's rule is the better judge of an order and of a question: the model does not overrule it.
#[tokio::test]
async fn the_rule_wins_where_it_is_sure() {
    for (said, text, note) in [(LONG, "where is it at?", "orders no work"), (LONG, "fix the invoice page", "orders work")] {
        let replies: &'static [&'static str] = Box::leak(vec![said, "done"].into_boxed_slice());
        let (st, main, seen, dir) = auto(replies, omlx_levels()).await;
        owner(&st, &main, text).await;
        let told = newest(&split(&seen).0[0]);
        assert!(told.contains(note) && !told.contains("may ask for work") && !told.contains("looks like"), "{text}: {told}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// Later turns show the same bytes for an earlier message (the server's prompt cache), and it is decided on once.
#[tokio::test]
async fn an_earlier_message_keeps_its_bytes() {
    let (st, main, seen, dir) = auto(&[CLEAR, "done", MISSING, "done"], omlx_levels()).await;
    owner(&st, &main, "the invoice page").await;
    owner(&st, &main, "the other one").await;
    let (own, first) = split(&seen);
    assert_eq!((own.len(), first.len()), (2, 2));
    assert!(first[1]["messages"][1]["content"].as_str().unwrap().contains("Owner: the invoice page\nAssistant: done"), "it sees the talk before");
    let users = |b: &Value| b["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user").map(|m| m["content"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert!(users(&own[1])[0].contains("[First pass: this looks like a question"), "{:?}", users(&own[1]));
    let _ = std::fs::remove_dir_all(&dir);
}

/// No decision is no harm: the turn runs with no note. Nor is a session's message decided on.
#[tokio::test]
async fn without_a_decision_the_turn_runs() {
    let (st, main, seen, dir) = auto(&["I think it is a question", "done"], omlx_levels()).await;
    owner(&st, &main, "the invoice page").await;
    let (own, first) = split(&seen);
    assert_eq!((own.len(), first.len()), (1, 1));
    assert_eq!(own[0]["thinking_budget"], 1024);
    assert!(!newest(&own[0]).contains("First pass"));
    let mut m = make_message(&main, "user", vec![text_part("the invoice page is done")]);
    m["info"]["meta"] = json!({ "from": { "session": "ses_x", "title": "x" } });
    send(&st, &main, m).await;
    assert_eq!(split(&seen).1.len(), 1, "not the owner's: not decided on");
    let _ = std::fs::remove_dir_all(&dir);
    // a server that takes no level: no first pass, and nothing it does not know is sent
    let (st, main, seen, dir) = auto(&["done"], None).await;
    owner(&st, &main, "the invoice page").await;
    let (own, first) = split(&seen);
    assert_eq!((own.len(), first.len()), (1, 0));
    assert!(own[0]["thinking_budget"].is_null() && own[0]["reasoning_effort"].is_null());
    let _ = std::fs::remove_dir_all(&dir);
}

/// 12-28 replay: the note was not enough. On a message that points at nothing in view, nothing is handed over.
#[tokio::test]
async fn a_message_with_missing_context_hands_nothing_over() {
    let (st, main, _, dir) = auto(&["done"], omlx_levels()).await;
    let input = json!({ "agent": "review", "title": "t", "brief": "look at the invoice page and report what is wrong with it" });
    for (context, refused) in [("clear", false), ("missing", true)] {
        let mut m = make_message(&main, "user", vec![text_part("yes the second one")]);
        m["info"]["meta"] = json!({ "key": "k", "first": { "context": context, "next": "answer", "think": "short" } });
        let mut a = make_message(&main, "assistant", vec![]);
        a["info"]["parentID"] = m["info"]["id"].clone();
        a["info"]["time"]["completed"] = Value::Null;
        with_session(&st, &main, |s| s.messages.extend([m, a]));
        for tool in ["session_start", "session_send", "session_hold", "session_close"] {
            let no = ask_turn::refusal(&st, &main, tool, &input).is_some_and(|r| r.contains("not in view"));
            assert_eq!(no, refused, "{context} {tool}");
        }
        assert!(ask_turn::refusal(&st, &main, "session_read", &input).is_none(), "reading stays open");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// `auto` is the coordinator's alone.
#[tokio::test]
async fn no_other_role_takes_auto() {
    let (st, _, _, dir) = auto(&["done"], omlx_levels()).await;
    let r = put_agent(State(st.clone()), Path("build".into()), Json(json!({ "variant": "auto" }))).await;
    assert_eq!(r.status(), StatusCode::BAD_REQUEST);
    let _ = std::fs::remove_dir_all(&dir);
}

/// 12-31: it wrote prose into `think` and was cut there; the two fields that count were there. Half an answer is none.
#[test]
fn a_cut_answer_is_read() {
    let f = first_pass::parse(r#"{"context":"clear","next":"delegate","think":"Two things are asked: (1) keep the page"#).unwrap();
    assert!(f.delegate && !f.missing && !f.long && !f.sure);
    let f = first_pass::parse("{\"context\": \"missing\", \"next\": \"delegate\", \"think\": \"long\"}\n\nIt points at {nothing}").unwrap();
    assert!(f.missing && !f.delegate && f.long);
    for no in ["", "I think it is a question", r#"{"context":"clear"}"#, r#"{"context":"clear","next":"#, r#"{"context":"maybe","next":"answer"}"#] {
        assert!(first_pass::parse(no).is_none(), "{no}");
    }
}

/// 12-31: "you choose" was judged with four session reports in front of it, and MAIN's question to him was cut off.
#[tokio::test]
async fn it_sees_what_the_two_said_to_each_other() {
    let (st, main, seen, dir) = auto(&[CLEAR, "done"], omlx_levels()).await;
    let asked = format!("The page is ready. {} Blue or green?", "It has a header and a table. ".repeat(40));
    with_session(&st, &main, |s| {
        let mut his = make_message(&main, "user", vec![text_part("show me the page")]);
        his["info"]["meta"] = json!({ "key": "k0" });
        s.messages.extend([his, make_message(&main, "assistant", vec![text_part(&asked)])]);
        for n in 0..5 {
            let mut m = make_message(&main, "user", vec![text_part(&format!("report {n}"))]);
            m["info"]["meta"] = json!({ "from": { "session": "ses_x", "title": "x" } });
            s.messages.extend([m, make_message(&main, "assistant", vec![text_part("(quiet)")])]);
        }
    });
    owner(&st, &main, "you choose").await;
    let (_, first) = split(&seen);
    let told = first[0]["messages"][1]["content"].as_str().unwrap();
    assert!(told.contains("Owner: show me the page") && told.contains("The page is ready.") && told.contains("Blue or green?"), "{told}");
    assert!(!told.contains("report 4") && !told.contains("quiet") && told.len() < 1200, "{told}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// The word rule takes "ask to build or use it" for an order. Said as a fact that started work on a question (01-01
/// replay), so an order is a fact only when the model sees one too.
#[tokio::test]
async fn an_order_is_a_fact_when_both_see_one() {
    for (said, note) in [(r#"{"context":"clear","next":"answer","think":"short"}"#, "looks like a question"), (r#"{"context":"clear","next":"delegate","think":"short"}"#, "the owner orders work")] {
        let replies: &'static [&'static str] = Box::leak(vec![said, "done"].into_boxed_slice());
        let (st, main, seen, dir) = auto(replies, omlx_levels()).await;
        owner(&st, &main, "fix the invoice page").await;
        let told = newest(&split(&seen).0[0]);
        assert!(told.contains(note), "{said}: {told}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// 12-31: an answer that named the session's own subject was refused on its way there. A bare pointer still is.
#[test]
fn a_message_that_names_a_session_points_at_something() {
    let titles: Vec<String> = ["Invoice page lead", "Second export build", "Map of the other roots"].map(String::from).into();
    for named in ["I think I prefer the last invoice layout", "and the export?"] {
        assert!(first_pass::names_one(named, &titles), "{named}");
    }
    for bare in ["yes the second one", "do the same for the other one", "change it back", "why did it stop?", "is it done?", "go", "yes, that page"] {
        assert!(!first_pass::names_one(bare, &titles), "{bare}");
    }
}
