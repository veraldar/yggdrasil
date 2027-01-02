//! R0102-21 (second reading, 01-02): what a restart does with a turn that waited while no reply was open, and a roll-up
//! that stands behind a waiting report.

use serde_json::{Value, json};

use super::owner_first_0102_tests::{Model, brain, record, told};
use super::*;

fn msg(sid: &str, id: &str, role: &str, text: &str, at: u64, parent: &str, meta: Value) -> Value {
    let mut m = make_message(sid, role, vec![text_part(text)]);
    m["info"]["id"] = json!(id);
    m["info"]["time"]["created"] = json!(at);
    m["info"]["meta"] = meta;
    if role == "assistant" {
        m["info"]["time"]["completed"] = json!(at + 1);
        if !parent.is_empty() {
            m["info"]["parentID"] = json!(parent);
        }
    }
    m
}

fn wake(sid: &str, n: u64, at: u64, marked: bool) -> Value {
    let mut m = msg(sid, &format!("r{n}"), "user", &format!("[inbox] R{n} is done"), at, "", json!({ "auto": true, "internal": true, "events": [format!("evt{n}")] }));
    if marked {
        m["info"]["meta"]["gave_way"] = json!(true);
    }
    m
}

fn event(n: u64) -> Value {
    json!({ "id": format!("evt{n}"), "at": 900, "from": "external", "title": format!("check {n}"), "status": "done", "headline": format!("R{n}"), "relevance": "worth_knowing", "delivered": true })
}

fn load(st: &AppState, sid: &str, ms: Vec<Value>, events: &[u64]) {
    let mut sessions = st.sessions.lock().unwrap();
    let s = sessions.get_mut(sid).unwrap();
    s.messages = ms;
    s.inbox = events.iter().map(|n| event(*n)).collect();
}

fn of<'a>(ms: &'a [Value], id: &str) -> &'a Value {
    ms.iter().find(|m| m["info"]["id"] == id).unwrap()
}

/// What an owner message sent now would show the model.
fn next_view(ms: &[Value], sid: &str) -> String {
    let mut ms = ms.to_vec();
    ms.push(msg(sid, "next", "user", "what is new", 90_000, "", json!({ "key": "k9" })));
    serde_json::to_string(&upstream_history(&turn_view(&ms, "next", false))).unwrap()
}

/// The owner's turn ended, the report it ran ahead of still waited, and the brain restarted: its wake is built anew and
/// it is told, once. `old` is a record of 03477959, which marked only the report that gave way, not the one behind it.
#[tokio::test]
async fn a_report_that_waited_with_no_reply_open_is_told_once() {
    for old in [false, true] {
        let (st, main, _) = brain(&format!("r0102-left-{old}"), Model::default()).await;
        let q = |n: u64, at: u64| msg(&main, &format!("q{n}"), "user", &format!("Q{n} please"), at, "", json!({ "key": format!("k{n}") }));
        let a = |n: u64, at: u64| msg(&main, &format!("a{n}"), "assistant", &format!("ANSWER: Q{n}"), at, &format!("q{n}"), json!({}));
        load(&st, &main, vec![wake(&main, 1, 1_000, true), q(1, 2_000), wake(&main, 2, 2_500, !old), q(2, 3_000), a(1, 4_000), a(2, 5_000)], &[1, 2]);
        assert!(resume_after_restart(&st, &[]).is_empty(), "no run was cut, none is reported as taken up");
        let ms = record(&st, &main);
        for (n, id) in [(1, "r1"), (2, "r2")] {
            assert!(of(&ms, id)["info"]["meta"]["retired"].is_string(), "old {old}: the wake of R{n} is built anew: {}", of(&ms, id));
        }
        for _ in 0..200 {
            if told(&record(&st, &main), "R1") > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        tokio::time::sleep(Duration::from_millis(700)).await; // (a second wake would be out by now)
        let ms = record(&st, &main);
        assert_eq!((told(&ms, "R1"), told(&ms, "R2")), (1, 1), "old {old}: {ms:?}");
        assert!(left_waiting(&st, &[]).is_empty(), "the next restart finds nothing to do");
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A session's message that gave way goes out again, once, from the same sender.
#[tokio::test]
async fn a_session_message_that_gave_way_is_sent_again_after_a_restart() {
    let (st, main, _) = brain("r0102-left-send", Model::default()).await;
    let from = json!({ "session": "ses_lead", "title": "Lead" });
    load(&st, &main, vec![
        msg(&main, "s1", "user", "Q7 from the lead", 1_000, "", json!({ "from": from, "gave_way": true })),
        msg(&main, "q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" })),
        msg(&main, "a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({})),
    ], &[]);
    for _ in 0..2 {
        resume_after_restart(&st, &[]);
    }
    let ms = record(&st, &main);
    let copies: Vec<&Value> = ms.iter().filter(|m| m["info"]["meta"]["resent_of"] == "s1").collect();
    assert_eq!(copies.len(), 1, "{ms:?}");
    assert_eq!(copies[0]["info"]["meta"]["from"]["session"], "ses_lead");
    assert!(of(&ms, "s1")["info"]["meta"]["gave_way"].is_null(), "its copy waits now, not it");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// What gets no new turn is read by the next one: a report the version before left without a turn (no mark), and a
/// completion. One that was read stays as it is. The start dates no session anew.
#[tokio::test]
async fn a_report_with_no_turn_to_come_is_read_by_the_next_turn() {
    for case in ["unmarked", "completion", "read"] {
        let (st, main, _) = brain(&format!("r0102-left-{case}"), Model::default()).await;
        let report = match case {
            "completion" => msg(&main, "r1", "user", "ASYNC-DONE R1 is done", 3_500, "", json!({ "auto": true, "async": { "turn_id": "t" }, "gave_way": true })),
            "read" => wake(&main, 1, 1_000, false),
            _ => wake(&main, 1, 3_500, false),
        };
        let q1 = msg(&main, "q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" }));
        let a1 = msg(&main, "a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({}));
        let ms = if case == "read" { vec![report, q1, a1] } else { vec![q1, a1, report] };
        load(&st, &main, ms.clone(), &[1]);
        assert_eq!(next_view(&ms, &main).contains("R1 is done"), case == "read", "{case}: before");
        let updated = st.sessions.lock().unwrap()[&main].info["time"]["updated"].clone();
        tokio::time::sleep(Duration::from_millis(5)).await;
        resume_after_restart(&st, &[]);
        let now = record(&st, &main);
        assert!(next_view(&now, &main).contains("R1 is done"), "{case}: the next turn reads it");
        assert!(of(&now, "r1")["info"]["meta"]["retired"].is_null());
        assert_eq!(st.sessions.lock().unwrap()[&main].info["time"]["updated"], updated, "{case}");
        assert!(!st.wakes.lock().unwrap().contains(&main), "{case}: and no wake tells it as well");
        if case == "read" {
            assert_eq!(now, ms);
        }
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A report whose session got new work since is not put back in the inbox, its next report says where it is. But nobody has
/// read this one yet: it stays in the record and the next turn reads it, with a cut reply or without.
#[tokio::test]
async fn an_unread_report_that_does_not_go_back_to_the_inbox_is_not_lost() {
    for was_cut in [false, true] {
        let (st, main, _) = brain(&format!("r0102-left-newer-{was_cut}"), Model::default()).await;
        let lead = crate::new_session(&st, "lead", Some(&main), None, None, None)["id"].as_str().unwrap().to_string();
        load(&st, &lead, vec![msg(&lead, "w1", "user", "one more thing", 2_500, "", json!({}))], &[]);
        let mut ms = vec![
            wake(&main, 1, 1_000, true),
            msg(&main, "q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" })),
            msg(&main, "a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({})),
        ];
        let mut cuts = Vec::new();
        if was_cut {
            ms.push(msg(&main, "q2", "user", "Q2 as well", 4_000, "", json!({ "key": "k2" })));
            let mut cut = msg(&main, "a2", "assistant", "", 5_000, "q2", json!({}));
            cut["info"]["error"] = json!({ "name": "UnknownError", "data": { "message": CUT } });
            ms.push(cut);
            cuts.push((main.clone(), vec!["a2".to_string()]));
        }
        load(&st, &main, ms, &[1]);
        st.sessions.lock().unwrap().get_mut(&main).unwrap().inbox[0]["from"] = json!(lead);
        resume_after_restart(&st, &cuts);
        let now = record(&st, &main);
        assert!(of(&now, "r1")["info"]["meta"]["retired"].is_null(), "cut {was_cut}: {}", of(&now, "r1"));
        assert!(next_view(&now, &main).contains("R1 is done"), "cut {was_cut}: the next turn reads it");
        assert_eq!(st.sessions.lock().unwrap()[&main].inbox[0]["delivered"], true, "cut {was_cut}: and it is not told a second time");
        assert!(!st.wakes.lock().unwrap().contains(&main));
        let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    }
}

/// A question's wake that waited asked nothing. The result that came with the question is in the inbox already, for a wake
/// of its own: after the restart the question is put first, and no wake says before that it was.
#[tokio::test]
async fn a_question_that_waited_is_put_after_a_restart() {
    const Q: &str = "May the film go out today? I suggest yes";
    let (st, main, _) = brain("r0102-left-question", Model::default()).await;
    let mut ask = wake(&main, 1, 1_000, true);
    ask["info"]["meta"]["ask"] = json!({ "line": format!("Waiting on you — **check 1**: {Q}"), "needs": Q, "from": ["external"], "theirs": false });
    load(&st, &main, vec![
        ask,
        msg(&main, "q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" })),
        msg(&main, "a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({})),
    ], &[1]);
    {
        let mut sessions = st.sessions.lock().unwrap();
        let e = &mut sessions.get_mut(&main).unwrap().inbox[0];
        (e["needs"], e["relevance"], e["delivered"], e["asked_apart"]) = (json!(Q), json!("needs_you"), json!(false), json!(true));
    }
    resume_after_restart(&st, &[]);
    assert!(of(&record(&st, &main), "r1")["info"]["meta"]["retired"].is_string(), "its wake is built anew");
    let next = || record(&st, &main).into_iter().find(|m| m["info"]["id"] != "r1" && m["info"]["meta"]["auto"] == true && m["info"]["meta"]["events"].is_array());
    for _ in 0..200 {
        if next().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let next = next().expect("a wake");
    assert!(next["info"]["meta"]["ask"]["line"].as_str().is_some_and(|l| l.contains("May the film go out today?")), "the first wake puts the question: {next}");
    assert!(!message_text(&next).contains("was put to the user on its own"), "{next}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A roll-up stored behind the waiting report is no reply to it: cut in its own turn, it goes back to the inbox.
#[tokio::test]
async fn a_roll_up_is_not_the_reply_to_a_waiting_report() {
    let (st, main, _) = brain("r0102-left-rollup", Model::default()).await;
    let mut ask = msg(&main, "c1", "user", "", 4_000, "", json!({}));
    ask["parts"] = json!([{ "type": "compaction", "text": "" }]);
    let mut sum = msg(&main, "c2", "assistant", "what was said so far", 4_001, "", json!({}));
    sum["info"]["summary"] = json!(true);
    let mut cut = msg(&main, "a2", "assistant", "", 5_000, "r1", json!({}));
    cut["info"]["error"] = json!({ "name": "UnknownError", "data": { "message": CUT } });
    load(&st, &main, vec![
        wake(&main, 1, 1_000, true),
        msg(&main, "q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" })),
        msg(&main, "a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({})),
        ask, sum, cut,
    ], &[1]);
    resume_after_restart(&st, &[(main.clone(), vec!["a2".into()])]);
    let ms = record(&st, &main);
    assert!(of(&ms, "r1")["info"]["meta"]["retired"].is_string(), "{}", of(&ms, "r1"));
    assert_eq!(st.sessions.lock().unwrap()[&main].inbox[0]["delivered"], false, "its report is back in the inbox");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

/// A closed session stays as it is: nothing in it comes back.
#[tokio::test]
async fn a_closed_session_is_left_alone_after_a_restart() {
    let (st, main, _) = brain("r0102-left-closed", Model::default()).await;
    let ms = vec![
        wake(&main, 1, 1_000, true),
        msg(&main, "s1", "user", "Q7 from the lead", 1_500, "", json!({ "from": { "session": "ses_lead", "title": "Lead" }, "gave_way": true })),
        msg(&main, "q1", "user", "Q1 please", 2_000, "", json!({ "key": "k1" })),
        msg(&main, "a1", "assistant", "ANSWER: Q1", 3_000, "q1", json!({})),
    ];
    load(&st, &main, ms.clone(), &[1]);
    assert_eq!(left_waiting(&st, &[]).len(), 1, "open, it would be taken up");
    st.sessions.lock().unwrap().get_mut(&main).unwrap().info["archived"] = json!(true);
    resume_after_restart(&st, &[]);
    assert_eq!(record(&st, &main), ms);
    assert_eq!(st.sessions.lock().unwrap()[&main].inbox[0]["delivered"], true);
    assert!(!st.wakes.lock().unwrap().contains(&main));
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
