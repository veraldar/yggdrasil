//! 12-17: the 24-session cap never closes a lead or a session that holds a question for the owner
//! (friction-cap-closes-leads-2026-12-17: #7402 closed "Iot lead r2", #7526 "veraldar.org revamp lead").

use super::tests::{sess, tree_state};
use super::*;

const HOUR: u64 = 3_600_000;

/// MAIN plus `kids` direct sessions: (id, title, agent, card, age in hours since updated).
fn tree_of(tag: &str, kids: &[(String, String, Option<&str>, Value, u64)]) -> AppState {
    let st = tree_state(tag);
    let now = now_ms();
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
    for (id, title, agent, card, age) in kids {
        let (k, mut s) = sess(id, title, Some("main"), card.clone());
        s.info["time"]["updated"] = json!(now - age * HOUR);
        if let Some(a) = agent {
            s.info["agent"] = json!(a);
        }
        m.insert(k, s);
    }
    drop(m);
    st
}

fn kid(id: &str, title: &str, agent: Option<&'static str>, card: Value, age: u64) -> (String, String, Option<&'static str>, Value, u64) {
    (id.into(), title.into(), agent, card, age)
}

/// Put a session under `parent` (a sub-session of a lead, say).
fn sub(st: &AppState, id: &str, parent: &str, card: Value) {
    let (k, s) = sess(id, id, Some(parent), card);
    st.sessions.lock().unwrap().insert(k, s);
}

/// MAIN's session `main` is answering a turn: `meta` is what the turn carries (`{}` = the owner's
/// own message; `{"auto": true}` = a wake or a report).
fn answering(st: &AppState, meta: Value) {
    let mut m = st.sessions.lock().unwrap();
    let s = m.get_mut("main").unwrap();
    s.messages.push(json!({ "info": { "id": "u1", "role": "user", "meta": meta, "time": { "created": now_ms() } }, "parts": [] }));
    s.messages.push(json!({ "info": { "id": "a1", "role": "assistant", "parentID": "u1", "time": { "created": now_ms() } }, "parts": [] }));
}

fn start_it(st: &AppState) -> Out {
    start(st, "main", &json!({"brief": "write the thing", "agent": "build", "title": "The thing"}))
}

/// 24 direct sessions: the two #7402/#7526 leads (done between steps), `fixes` done fixes, the rest at work.
fn full_with_leads(tag: &str) -> AppState {
    let mut kids = vec![
        kid("iot", "Iot lead r2", Some("lead"), json!({"status": "done"}), 30),
        kid("vera", "veraldar.org revamp lead", Some("lead"), json!({"status": "done"}), 9),
        kid("fixa", "Fix A", Some("fix"), json!({"status": "done"}), 4),
        kid("fixb", "Fix B", Some("fix"), json!({"status": "done"}), 2),
    ];
    for i in 0..20 {
        kids.push(kid(&format!("w{i}"), &format!("work {i}"), Some("build"), json!({"status": "working"}), 0));
    }
    let st = tree_of(tag, &kids);
    for i in 0..7 {
        sub(&st, &format!("iot_s{i}"), "iot", json!({"status": "done"}));
    }
    sub(&st, "fixa_s", "fixa", json!({"status": "done"}));
    sub(&st, "fixa_s2", "fixa", json!({"status": "done"}));
    st
}

/// #7402 / #7526: a done lead heads the old list. It is never offered now; the count says 1; the
/// fixes that are offered carry what closing them also closes.
#[test]
fn a_done_lead_is_never_on_the_close_list() {
    let st = full_with_leads("capl-lead");
    let out = start_it(&st);
    assert!(!out.ok, "{}", out.output);
    let t = &out.output;
    assert!(t.contains("24 open sessions directly under you (limit 24)"), "{t}");
    assert!(t.contains("Close 1 finished or idle one(s)"), "exactly how many: {t}");
    assert!(t.contains("never close a lead, a pinned session or one waiting on the owner"), "{t}");
    for lead in ["iot", "vera"] {
        assert!(!t.contains(&format!("(id={lead})")), "lead {lead} offered:\n{t}");
    }
    assert!(!t.contains("Iot lead r2") && !t.contains("veraldar.org revamp lead"), "{t}");
    assert!(t.contains("\"Fix A\" [done, 4h ago] (id=fixa) (closes 2 sub-sessions)"), "{t}");
    assert!(t.contains("(id=fixb)") && !t.contains("\"Fix B\" [done, 2h ago] (id=fixb) (closes"), "{t}");
    // oldest finished first
    assert!(t.find("(id=fixa)") < t.find("(id=fixb)"), "{t}");
}

/// R1228-6 (12-27 #9869): with no slot free the cap is what a start hears, whatever its brief says; with a slot
/// free the same brief is still refused for its words, and no session is made.
#[test]
fn the_cap_is_said_before_the_wording() {
    let brief = json!({"brief": "That is the owner's go: ship it.", "agent": "build", "title": "The thing"});
    let st = full_with_leads("capl-order");
    let t = start(&st, "main", &brief).output;
    assert!(t.starts_with("NOT STARTED: \"The thing\" — session limit reached") && t.contains("(id=fixa)"), "{t}");
    assert!(!t.contains(RELAY_REFUSED), "{t}");
    let st = tree_of("capl-order-free", &[kid("w", "work", Some("build"), json!({"status": "working"}), 0)]);
    let before = st.sessions.lock().unwrap().len();
    let out = start(&st, "main", &brief);
    assert!(!out.ok && out.output.starts_with(RELAY_REFUSED), "{}", out.output);
    assert_eq!(st.sessions.lock().unwrap().len(), before, "no session made");
}

/// The number to close is count − limit + 1 (an owner's turn on the extra slot: one less).
#[test]
fn the_refusal_counts_how_many_to_close() {
    let mut kids: Vec<_> = (0..26).map(|i| kid(&format!("d{i}"), &format!("done {i}"), Some("fix"), json!({"status": "done"}), 5 + i as u64)).collect();
    kids.push(kid("lead", "A lead", Some("lead"), json!({"status": "done"}), 100));
    let st = tree_of("capl-count", &kids);
    let t = start_it(&st).output;
    assert!(t.contains("27 open sessions directly under you (limit 24)") && t.contains("Close 4 finished or idle one(s)"), "{t}");
    assert!(!t.contains("(id=lead)"), "{t}");
}

/// A session that holds a question for the owner is protected, finished card or not.
#[test]
fn a_session_with_an_owner_question_is_never_offered() {
    let mut kids: Vec<_> = (0..22).map(|i| kid(&format!("w{i}"), &format!("work {i}"), Some("build"), json!({"status": "working"}), 0)).collect();
    kids.push(kid("asks", "Asks the owner", Some("review"), json!({"status": "done", "needs": "ship it? I suggest yes"}), 50));
    kids.push(kid("plain", "Plain done", Some("fix"), json!({"status": "done"}), 3));
    let st = tree_of("capl-q", &kids);
    let t = start_it(&st).output;
    assert!(t.contains("(id=plain)") && !t.contains("(id=asks)"), "{t}");
    // the brain's wake-budget note is no owner question
    let st = tree_of("capl-q2", &[kid("deaf", "Deaf", Some("fix"), json!({"status": "done", "needs": WAKE_BUDGET_NEEDS}), 3)]);
    assert!(protected_why(&st, st.sessions.lock().unwrap().get("deaf").unwrap()).is_none());
}

/// Every closable slot protected: the start is refused with the stop sentence, no list.
#[test]
fn a_tree_full_of_leads_and_questions_refuses_and_names_nobody() {
    let mut kids: Vec<_> = (0..12).map(|i| kid(&format!("l{i}"), &format!("lead {i}"), Some("lead"), json!({"status": "done"}), 9)).collect();
    kids.extend((0..10).map(|i| kid(&format!("q{i}"), &format!("asks {i}"), Some("fix"), json!({"status": "blocked", "needs": "which?"}), 2)));
    kids.push(kid("pin", "Pinned one", Some("fix"), json!({"status": "done"}), 2));
    kids.push(kid("stand", "Standing one", Some("fix"), json!({"status": "done"}), 2));
    let st = tree_of("capl-full", &kids);
    {
        let mut m = st.sessions.lock().unwrap();
        m.get_mut("pin").unwrap().info["pinned"] = json!(true);
        m.get_mut("stand").unwrap().info["standing"] = json!(true);
    }
    let out = start_it(&st);
    assert!(!out.ok);
    let t = &out.output;
    assert!(t.starts_with("NOT STARTED:"), "{t}");
    assert!(t.contains("the tree is full: every open session is a lead or waits on the owner — the start is refused; tell the user (do not close one)"), "{t}");
    assert!(!t.contains("(id=") && !t.contains("After closing, call session_start again"), "{t}");
}

/// MAIN answers this message of the owner's.
fn owner_says(st: &AppState, text: &str) {
    answering(st, json!({}));
    let mut m = st.sessions.lock().unwrap();
    m.get_mut("main").unwrap().messages.iter_mut().find(|x| x["info"]["id"] == "u1").unwrap()["parts"] = json!([{ "type": "text", "text": text }]);
}

/// A lead is closed only when the owner's message asks for it (R1228-1); MAIN's wake, a report, no turn, or a message
/// about something else gets the reason, with cancel=true or without. BASE: any message of the owner's closed it.
#[test]
fn a_lead_closes_only_when_the_owners_message_asks_for_it() {
    for (tag, meta) in [("auto", Some(json!({"auto": true, "internal": true}))), ("origin", Some(json!({"origin": "ses_x"}))), ("none", None)] {
        let st = full_with_leads(&format!("capl-close-{tag}"));
        if let Some(m) = meta {
            answering(&st, m);
        }
        let out = close(&st, "main", &json!({"id": "iot"}));
        assert!(!out.ok && out.output.contains("lead — owner's word only") && out.output.contains("not closed"), "{tag}: {}", out.output);
        assert!(!is_archived(st.sessions.lock().unwrap().get("iot").unwrap()), "{tag}");
        // a plain finished fix still closes
        assert!(close(&st, "main", &json!({"id": "fixb"})).ok, "{tag}");
    }
    // #9943: comments on a plan page, and the lead went to free a slot
    let st = full_with_leads("capl-close-other");
    owner_says(&st, "Comments on /api/artifact/plan.html  Point 1: the voice was slow this morning, maybe the deploy. Point 3: yes, they go to build too quickly");
    st.running.lock().unwrap().insert("iot".into(), std::sync::Arc::new(tokio::sync::Notify::new()));
    for input in [json!({"id": "iot"}), json!({"id": "iot", "cancel": true, "reason": "frees a slot"})] {
        let out = close(&st, "main", &input);
        assert!(!out.ok, "{input}: {}", out.output);
        assert!(!is_archived(st.sessions.lock().unwrap().get("iot").unwrap()), "{input}");
    }
    st.running.lock().unwrap().clear();
    let out = close(&st, "main", &json!({"id": "iot"}));
    assert!(!out.ok && out.output.contains("ask them in one line (\"Close Iot lead r2?\")"), "{}", out.output);
    assert!(close(&st, "main", &json!({"id": "fixb"})).ok, "a plain finished fix still closes");
    // another lead's name closes that one only
    let st = full_with_leads("capl-close-owner");
    owner_says(&st, "close the iot lead");
    assert!(!close(&st, "main", &json!({"id": "vera"})).ok);
    let out = close(&st, "main", &json!({"id": "iot"}));
    assert!(out.ok && out.output.contains("closed \"Iot lead r2\" and 7 sub-session(s)"), "{}", out.output);
    assert!(is_archived(st.sessions.lock().unwrap().get("iot").unwrap()));
}

/// A question-holder and a pinned session are refused with their own reason; so is a plain
/// session with a protected one under it (closing it would close that one too).
#[test]
fn close_names_why_a_session_is_protected() {
    let st = tree_of("capl-why", &[kid("asks", "Asks", Some("review"), json!({"status": "done", "needs": "which port?"}), 1), kid("pin", "Pin", Some("fix"), json!({"status": "done"}), 1), kid("par", "Parent", Some("fix"), json!({"status": "done"}), 1)]);
    st.sessions.lock().unwrap().get_mut("pin").unwrap().info["pinned"] = json!(true);
    sub(&st, "par_lead", "par", json!({"status": "done"}));
    st.sessions.lock().unwrap().get_mut("par_lead").unwrap().info["agent"] = json!("lead");
    let a = close(&st, "main", &json!({"id": "asks"})).output;
    assert!(a.contains("it holds a question for the owner"), "{a}");
    let p = close(&st, "main", &json!({"id": "pin"})).output;
    assert!(p.contains("pinned — owner's word only"), "{p}");
    let q = close(&st, "main", &json!({"id": "par"})).output;
    assert!(q.contains("\"par_lead\" under it") && q.contains("lead — owner's word only"), "{q}");
}

/// Other roots' MAIN proxies fill no slot: nine proxies + 20 of its own leave room, and [tree] shows them on one line.
#[tokio::test]
async fn other_roots_mains_are_not_counted() {
    let mut kids: Vec<_> = (0..9).map(|i| kid(&format!("px{i}"), &format!("[MAIN] root{i}"), None, json!({"kind": "root-main", "root": format!("root{i}")}), 400)).collect();
    kids.extend((0..20).map(|i| kid(&format!("w{i}"), &format!("work {i}"), Some("build"), json!({"status": "working"}), 0)));
    let st = tree_of("capl-px", &kids);
    {
        let sessions = st.sessions.lock().unwrap();
        let k = children_map(&sessions);
        assert_eq!(counted_kids(&sessions, &k, "main").len(), 20);
        assert_eq!(main_proxies(&sessions, &k, "main").len(), 9);
    }
    let v = snapshot(&st, "main");
    assert!(v.contains("20 open directly under you (limit 24;"), "{v}");
    assert_eq!(v.lines().filter(|l| l.starts_with("other roots' MAINs here (9;")).count(), 1, "{v}");
    assert!(v.contains("(id=px0)") && v.contains("(id=px8)") && !v.contains("closed session(s) hidden"), "{v}");
    // 29 direct sessions in all, and the start still goes through (it was refused at 24 before)
    let out = start_it(&st);
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
}

/// A lead start is marked standing (not pinned: that would stop its engine fallback); a fix is not.
#[tokio::test]
async fn a_lead_start_is_marked_standing() {
    let st = tree_of("capl-standing", &[]);
    let out = start(&st, "main", &json!({"brief": "run the project", "agent": "lead", "title": "Project lead"}));
    assert!(out.ok, "{}", out.output);
    let out2 = start(&st, "main", &json!({"brief": "fix the bug", "agent": "fix", "title": "The bug"}));
    assert!(out2.ok, "{}", out2.output);
    let m = st.sessions.lock().unwrap();
    let by = |t: &str| m.values().find(|s| s.info["title"] == t).unwrap();
    assert_eq!(by("Project lead").info["standing"], true);
    assert!(by("Project lead").info["pinned"].is_null());
    assert!(by("The bug").info["standing"].is_null());
    assert!(protected_why(&st, by("Project lead")).is_some() && protected_why(&st, by("The bug")).is_none());
}

/// Stalled cards stop holding a slot as "at work": a working card with no run for 24 h and a
/// blocked one older than 3 days are listed, last; younger ones stay at work. A stalled one with an
/// owner question stays protected.
#[test]
fn stalled_cards_are_listed_last() {
    let mut kids: Vec<_> = (0..18).map(|i| kid(&format!("w{i}"), &format!("work {i}"), Some("build"), json!({"status": "working"}), 0)).collect();
    kids.extend([
        kid("old_work", "Working since last week", Some("build"), json!({"status": "working"}), 24 * 6),
        kid("old_block", "Blocked for days", Some("build"), json!({"status": "blocked"}), 24 * 4),
        kid("new_block", "Blocked yesterday", Some("build"), json!({"status": "blocked"}), 24),
        kid("day_work", "Working 23h", Some("build"), json!({"status": "working"}), 23),
        kid("stuck_q", "Stalled with a question", Some("build"), json!({"status": "blocked", "needs": "which?"}), 24 * 9),
        kid("idle1", "Idle one", Some("fix"), json!({"status": "idle"}), 100),
    ]);
    kids.push(kid("done1", "Done one", Some("fix"), json!({"status": "done"}), 1));
    let st = tree_of("capl-stall", &kids);
    let t = start_it(&st).output;
    let at = |id: &str| t.find(&format!("(id={id})"));
    let (d, i, w, b) = (at("done1").expect(&t), at("idle1").expect(&t), at("old_work").expect(&t), at("old_block").expect(&t));
    assert!(d < i && i < w && w < b, "finished, idle, then stalled (oldest first):\n{t}");
    assert!(t.contains("\"Working since last week\" [stalled, 6d ago]") && t.contains("\"Blocked for days\" [stalled, 4d ago]"), "{t}");
    for id in ["new_block", "day_work", "stuck_q", "w0"] {
        assert!(at(id).is_none(), "{id} offered:\n{t}");
    }
    // a running session is never stalled
    let s = sess("r", "r", None, json!({"status": "working"})).1;
    assert!(!is_stalled(&s, true, now_ms() + 100 * 24 * HOUR));
}

/// #7608: a reply that calls an open session closed is flagged; a closed one, a hedge and an
/// unrelated sentence are not.
#[test]
fn a_reply_calling_an_open_lead_closed_is_flagged() {
    use crate::claims::{closed_claim, closed_retry_text, mark_still_open};
    let open = [("veraldar.org revamp lead".to_string(), "done".to_string(), true), ("Iot lead r2".to_string(), "working".to_string(), false)];
    let got = closed_claim("The veraldar.org revamp lead finished its step. That lead is now closed.", &open).expect("#7608");
    assert_eq!((got.1.as_str(), got.2.as_str()), ("veraldar.org revamp lead", "done"), "{got:?}");
    assert!(closed_claim("I closed the veraldar.org revamp lead.", &open).is_some());
    assert!(closed_claim("Iot lead r2 is closed and archived.", &open).is_some());
    for ok in [
        "The veraldar.org revamp lead is done and stays open.",
        "I will not close the veraldar.org revamp lead.",
        "Should the veraldar.org revamp lead be closed?",
        "The Vanta clips session is closed.",
        "(quiet)",
    ] {
        assert!(closed_claim(ok, &open).is_none(), "no claim: {ok}");
    }
    // a session that really closed is archived, so open_sessions never lists it: nothing to flag
    let st = tree_of("capl-claim", &[kid("v", "veraldar.org revamp lead", Some("lead"), json!({"status": "done"}), 1)]);
    let said = "veraldar.org revamp lead is now closed.";
    assert!(closed_claim(said, &open_sessions(&st, "main")).is_some());
    archive_family(&st, "v", "test");
    assert!(closed_claim(said, &open_sessions(&st, "main")).is_none());
    let r = closed_retry_text("x is closed", "T", "done");
    assert!(r.contains("NOT closed") && r.contains("from the brain, not the user"), "{r}");
    assert!(mark_still_open("It is closed.", "T", "done").ends_with("(not closed: \"T\" is still open — done)"));
}

/// #7560: `from=` naming a session here says how to continue it.
#[tokio::test]
async fn from_naming_a_session_here_points_to_session_send() {
    let st = tree_of("capl-from", &[kid("ses_fa17", "A lead", Some("lead"), json!({"status": "done"}), 1)]);
    let out = start_from(&st, "main", &json!({"brief": "go on", "agent": "build"}), "ses_fa17").await;
    assert!(!out.ok && out.output.contains("to continue it use session_send id=ses_fa17"), "{}", out.output);
    let out = start_from(&st, "main", &json!({"brief": "go on", "agent": "build"}), "nope").await;
    assert!(!out.ok && out.output.contains("neither a terminal session"), "{}", out.output);
}

/// #7560: a send that reopens an archived lead reopens the sub-sessions closed with it, with their
/// cards as before; one closed on its own earlier stays closed; a send to an open session reopens nothing.
#[tokio::test]
async fn reopening_a_lead_reopens_its_family() {
    let st = tree_of("capl-reopen", &[kid("lead", "Project lead", Some("lead"), json!({"status": "done", "headline": "step 2 done"}), 1)]);
    sub(&st, "s1", "lead", json!({"status": "done", "headline": "built"}));
    sub(&st, "s2", "lead", json!({"status": "working", "headline": "half way"}));
    sub(&st, "deep", "s1", json!({"status": "done"}));
    sub(&st, "early", "lead", json!({"status": "done"}));
    archive_family(&st, "early", "tidy");
    archive_family(&st, "lead", "cap");
    let state = |id: &str| {
        let m = st.sessions.lock().unwrap();
        let s = m.get(id).unwrap();
        (is_archived(s), s.info["card"]["status"].as_str().unwrap_or("").to_string(), s.info["card"]["headline"].as_str().unwrap_or("").to_string())
    };
    assert!(["lead", "s1", "s2", "deep", "early"].iter().all(|id| state(id).0));
    let out = send(&st, "main", &json!({"id": "lead", "message": "go on with step 3"}));
    assert!(out.ok, "{}", out.output);
    for id in ["lead", "s1", "s2", "deep"] {
        assert!(!state(id).0, "{id} still closed");
    }
    assert!(state("early").0, "closed on its own, it stays closed");
    assert_eq!((state("s1").1.as_str(), state("s1").2.as_str()), ("done", "built"));
    assert_eq!(state("s2").1, "working");
    // an old family (closed before the mark existed): reopened by the time of the close
    let st2 = tree_of("capl-reopen-old", &[kid("lead", "Old lead", Some("lead"), json!({"status": "done"}), 1)]);
    sub(&st2, "a", "lead", json!({"status": "done"}));
    sub(&st2, "b", "lead", json!({"status": "done"}));
    archive_family(&st2, "lead", "cap");
    {
        let mut m = st2.sessions.lock().unwrap();
        for id in ["a", "b"] {
            m.get_mut(id).unwrap().info.as_object_mut().unwrap().remove("closed_with");
        }
        let t = m.get("lead").unwrap().info["time"]["archived"].as_u64().unwrap();
        m.get_mut("b").unwrap().info["time"]["archived"] = json!(t - 3_600_000);
    }
    assert!(send(&st2, "main", &json!({"id": "lead", "message": "back"})).ok);
    let m = st2.sessions.lock().unwrap();
    assert!(!is_archived(m.get("a").unwrap()) && is_archived(m.get("b").unwrap()), "a closed with it, b an hour before");
}

/// R1228-2: a closed session that wakes itself is open again, with what was closed with it and the closed ones above it;
/// automatic and test turns open nothing. BASE: it ran and stayed out of [tree], so its next order went elsewhere.
#[tokio::test]
async fn a_closed_session_that_wakes_itself_is_open_again() {
    let turn = |sid: &str, auto_turn: bool, internal: bool| Turn {
        parts: vec![text_part("[self-wake] the gates are done")],
        modality: None,
        auto_turn,
        internal,
        origin: None,
        completes: None,
        from: (!auto_turn).then(|| json!({ "session": sid, "title": "self-wake timer" })),
        digest_hint: None,
    };
    let st = tree_of("capl-selfwake", &[kid("ship", "Release integrator 12-24", Some("lead"), json!({"status": "stalled", "headline": "tests run"}), 1), kid("other", "Other lead", Some("lead"), json!({"status": "done"}), 1)]);
    sub(&st, "helper", "ship", json!({"status": "done"}));
    sub(&st, "early", "ship", json!({"status": "done"}));
    let open = |id: &str| !is_archived(st.sessions.lock().unwrap().get(id).unwrap());
    archive_family(&st, "early", "done");
    archive_family(&st, "ship", "frees a slot");
    archive_family(&st, "other", "frees a slot");
    assert!(!snapshot(&st, "main").contains("(id=ship)"));
    for (auto, internal) in [(true, true), (true, false), (false, true)] {
        assert!(crate::submit(&st, "ship", turn("ship", auto, internal)).is_ok());
        assert!(!open("ship"), "auto {auto}, internal {internal}: opens nothing");
    }
    assert!(crate::submit(&st, "ship", turn("ship", false, false)).is_ok());
    let v = snapshot(&st, "main");
    assert!(v.contains("(id=ship)") && v.contains("(id=helper)"), "{v}");
    assert!(!v.contains("(id=early)") && !v.contains("(id=other)"), "{v}");
    // closed again, it is the sub-session that wakes: it is seen under its lead
    archive_family(&st, "ship", "again");
    assert!(crate::submit(&st, "early", turn("early", false, false)).is_ok());
    let v = snapshot(&st, "main");
    assert!(v.contains("(id=ship)") && v.contains("(id=early)") && !v.contains("(id=helper)"), "{v}");
}
