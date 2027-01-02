//! Evaluation 2027-01-02, R0102-15/26/27/28: an item of the route ledger ends when it is done, stays when it is not, and
//! a question that is none can be let go. With R1229-7 (a full cap let go what takes no session) and R1230-22 (a quoted
//! label cut a line in two). Written against APIs the base has too, so each test runs on the base and fails there.

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger::{self, Item};

const HOUR: u64 = 3_600_000;

/// MAIN with these lines filed as a report's route, and their ids.
fn filed(m: &Scripted, lines: &[&str]) -> (String, Vec<String>) {
    let main = m.session("[MAIN]", "coordinator", None);
    let body = format!("ROUTE — what MAIN should pass on:\n{}\n\nThe rest.", lines.iter().enumerate().map(|(k, l)| format!("{}. {l}", k + 1)).collect::<Vec<_>>().join("\n"));
    let ev = json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Evaluation", "profile": "review", "status": "done", "headline": "delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false });
    ledger::on_report(&m.st, &main, &ev);
    let ids: Vec<String> = ledger::items(&m.st, &main).into_iter().map(|i| i.id).collect();
    assert_eq!(ids.len(), lines.len(), "{:#?}", ledger::items(&m.st, &main));
    (main, ids)
}

fn item(m: &Scripted, main: &str, id: &str) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap()
}

fn end(m: &Scripted, main: &str, id: &str) -> (String, Option<String>) {
    let i = item(m, main, id);
    (i.state, i.closed_by.map(|c| c.how))
}

/// Writes into the stored items, for a state of days ago.
fn stored(m: &Scripted, main: &str, id: &str, change: impl Fn(&mut Value)) {
    let p = m.st.data_dir.join("route-ledger.json");
    let mut book: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
    book[main]["items"].as_array_mut().unwrap().iter_mut().filter(|i| i["id"] == json!(id)).for_each(change);
    std::fs::write(&p, book.to_string()).unwrap();
}

/// The Owner's call was put to the owner `ago` ms ago.
fn asked(m: &Scripted, main: &str, id: &str, ago: u64) {
    stored(m, main, id, |i| {
        i["state"] = json!("closed");
        i["opened_at"] = json!(now_ms() - ago - HOUR);
        i["closed_by"] = json!({ "how": "asked", "at": now_ms() - ago });
    });
}

/// MAIN starts or writes to a session that names the items.
fn named(m: &Scripted, main: &str, tool: &str, agent: &str, session: &str, brief: &str) {
    ledger::after_tool(&m.st, main, tool, &json!({ "title": "Work", "agent": agent, "brief": brief, "message": brief, "id": session }), &format!("STARTED \"Work\" (id={session})"));
}

fn answers(m: &Scripted, session: &str, text: &str) {
    with_session(&m.st, session, |s| {
        let mut a = make_message(session, "assistant", vec![text_part(text)]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
}

fn reports(m: &Scripted, main: &str, from: &str, profile: &str, body: &str) {
    let ev = json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Work", "profile": profile, "status": "done", "headline": "reported", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false });
    tree::deliver(&m.st, main, ev);
}

/// R1227-44 waited for the owner five days after the root it asked about had joined. The brain's own record of the join
/// ends it; what MAIN claims ends none of his real questions.
#[tokio::test]
async fn r0102_15_a_question_an_event_settled_can_be_closed() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &[
        "Owner's call — Shed needs your yes from an admin device. Shall I open a new request now? — the owner, asked once",
        "Owner's call — May the barn's page stay, and the cellar's be retired? — the owner, asked once",
        "Owner's call — Two keys were printed into a log. May the release lead replace both? — the owner, asked once",
    ]);
    ids.iter().for_each(|id| asked(&m, &main, id, 48 * HOUR));
    let joins = |root: &str, name: &str, ago: u64| {
        let p = m.session(&format!("[MAIN] {name}"), "build", Some(&main));
        with_session(&m.st, &p, |s| {
            s.info["remote"] = json!({ "root": root, "id": "ses_there" });
            s.info["time"]["created"] = json!(now_ms() - ago);
        });
    };
    let skip = |id: &str, why: &str| ledger::skip(&m.st, &main, id, why, false);
    // it has not joined: the same words are a claim
    assert!(skip(&ids[0], "shed joined on 12-30, no answer is needed").is_err());
    joins("rt_x1", "shed", 24 * HOUR);
    // the barn was there when he was asked, and came back under a new id since: that settles nothing
    joins("barn", "barn", 400 * HOUR);
    joins("rt_x2", "barn", 2 * HOUR);
    for (id, why) in [(&ids[0], "told: the audit showed it is over"), (&ids[1], "the barn joined since"), (&ids[1], "shed joined since"), (&ids[2], "done: both keys were replaced, shed joined too"), (&ids[2], "nothing to fix: live since 12-29")] {
        let r = skip(id, why);
        assert!(r.as_ref().is_err_and(|e| e.contains("waits for his answer")), "{why}: {r:?}");
        assert_eq!(end(&m, &main, id), ("closed".into(), Some("asked".into())), "{why}");
    }
    let r = skip(&ids[0], "shed joined on 12-30, no answer is needed");
    assert!(r.is_ok(), "{r:?}");
    let i = item(&m, &main, &ids[0]);
    assert_eq!(end(&m, &main, &ids[0]), ("closed".into(), Some("settled".into())));
    assert!(i.closed_by.unwrap().reason.unwrap().contains("shed joined"), "the record it ends on is kept");
    let (waiting, _, _) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(!waiting.iter().any(|l| l.contains(&ids[0])) && waiting.len() == 2, "{waiting:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1220-14: the second half of a repair's line, filed as an Owner's call and never a question.
#[tokio::test]
async fn r0102_15_half_a_line_is_no_question() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &["Owner's call — keep the shed as it is?", "Owner's call — was \"keep it\" about the shed, or the \"old barn\"?", "Owner's call — you said \"keep it\": the shed?"]);
    stored(&m, &main, &ids[0], |i| i["text"] = json!("…?\" lines as owner questions, not only QUESTION: — one fix session (with line 9)"));
    ids.iter().for_each(|id| asked(&m, &main, id, 48 * HOUR));
    let why = "it was a repair, never a question for him";
    assert!(ledger::skip(&m.st, &main, &ids[0], why, false).is_ok());
    assert_eq!(end(&m, &main, &ids[0]).1.as_deref(), Some("settled"));
    for id in &ids[1..] {
        assert!(ledger::skip(&m.st, &main, id, why, false).is_err(), "a question with a quotation in it is one");
        assert_eq!(end(&m, &main, id).1.as_deref(), Some("asked"));
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// …and no such half is made any more.
#[test]
fn r1230_22_a_quoted_label_does_not_cut_a_line() {
    let of = |l: &str| ledger::parse_route(&format!("ROUTE — x:\n1. {l}\n")).into_iter().map(|l| (l.kind, l.text)).collect::<Vec<_>>();
    let line = "Broken — treat \"Decision for the owner: …?\" and \"Owner's call: …?\" lines as owner questions — one fix session";
    assert_eq!(of(line), vec![("Broken".to_string(), "treat \"Decision for the owner: …?\" and \"Owner's call: …?\" lines as owner questions".to_string())]);
    // a label the line does not quote still starts an item, after a quotation too
    let two = of("Broken — the \"shed\" line is cut — one fix session. Owner's call: Wi-Fi or Ethernet");
    assert_eq!(two.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["Broken", "Owner's call"]);
}

/// A review that reads about a repair does not do it: it is not tied to the item, so it can be closed.
#[tokio::test]
async fn r0102_26_a_review_that_names_a_repair_does_not_hold_it() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &["Broken — the shed's pump restarts every minute — one fix session", "Broken — the barn door sticks when it rains — one fix session"]);
    let fixer = m.session("Fix: pump", "fix", Some(&main));
    named(&m, &main, "session_start", "fix", &fixer, &format!("Goal: fix {}", ids[0]));
    {
        // the live root's agents file has these two; the rig's has not
        let mut agents = m.st.config.profiles.write().unwrap();
        for name in ["architect", "oracle"] {
            let p = profiles::Profile { name: name.into(), ..agents.by_name["review"].clone() };
            agents.by_name.insert(name.into(), p);
        }
    }
    for role in ["review", "research", "architect", "oracle"] {
        let r = m.session("Reads", role, Some(&main));
        with_session(&m.st, &r, |s| s.info["agent"] = json!(role)); // the rig makes every child a junior
        named(&m, &main, "session_start", role, &r, &format!("What went wrong on Monday: {} and {}", ids[0], ids[1]));
        named(&m, &main, "session_send", role, &r, &format!("Look at {} again, and at {}", ids[0], ids[1]));
        assert!(ledger::unreleased(&m.st, &main, std::slice::from_ref(&r)).is_empty(), "{role}: nothing of it is lost when it closes");
    }
    assert_eq!(item(&m, &main, &ids[0]).sessions, [fixer]);
    let i = item(&m, &main, &ids[1]);
    assert!(i.state == "open" && i.sessions.is_empty(), "a repair only reviews know of is still nobody's: {i:?}");
    // a lead and a build are its hands, as before
    let lead = m.session("Barn lead", "lead", Some(&main));
    named(&m, &main, "session_send", "lead", &lead, &format!("Repair {}", ids[1]));
    assert_eq!(item(&m, &main, &ids[1]).sessions, [lead]);
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R0101-38: a service switched off, nothing to commit, so no release could ever close it.
#[tokio::test]
async fn r0102_27_a_repair_without_a_commit_closes_on_its_own_report() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &["Broken — the shed's pump restarts every 5 seconds; switch it off — one fix session", "Broken — the barn door sticks — one fix session", "Broken — the lamp flickers — one fix session"]);
    let (lead, other) = (m.session("Shed lead", "lead", Some(&main)), m.session("Other lead", "lead", Some(&main)));
    named(&m, &main, "session_send", "lead", &lead, &format!("Repair {}, {} and {}", ids[0], ids[1], ids[2]));
    let (a, b) = (&ids[0], &ids[1]);
    let still = |why: &str| assert_eq!((end(&m, &main, a).0, end(&m, &main, b).0), ("dispatched".into(), "dispatched".into()), "{why}");
    for no in [
        format!("{a} is fixed. The tests are green."),
        format!("{a} is not fixed yet: there was no code change."),
        format!("{a} will be fixed without a commit."),
        format!("{a} is fixed, no commit yet."),
        format!("{a} is fixed and tested. No code change since."),
        format!("{a} is fixed on the rig. No commit so far."),
        format!("{a} is fixed at 1a2b3c4d; there was no code change after the review."),
        format!("Is {a} fixed? There was no code change."),
        format!("{a} is next. {b} waits. The door of the cellar is fixed, with no code change."),
        format!("{a} is fixed.\nThe cellar needed no code change."),
    ] {
        reports(&m, &main, &lead, "lead", &no);
        still(&no);
    }
    let yes = format!("RESULT: {a} is fixed. I switched the pump off. There was no code change, so no release carries it; {b} is next.");
    reports(&m, &main, &other, "lead", &yes);
    still("another session's word");
    reports(&m, &main, &lead, "lead", &yes);
    assert_eq!(end(&m, &main, a), ("closed".into(), Some("fixed".into())));
    let c = item(&m, &main, a).closed_by.unwrap();
    assert!(c.session.as_deref() == Some(lead.as_str()) && c.reason.unwrap().contains("is fixed"), "whose word, and which");
    assert_eq!(end(&m, &main, b).0, "dispatched", "the other one is still to do");
    assert!(!ledger::in_work_line(&m.st, &main).unwrap().contains(&format!("{a} ")));
    // a fix on a branch of its own waits for the release, whatever a later report says
    let fixer = m.session("Fix: lamp", "fix", Some(&main));
    named(&m, &main, "session_start", "fix", &fixer, &format!("Goal: fix {}", ids[2]));
    reports(&m, &main, &fixer, "fix", &format!("{} is fixed: branch `fix/lamp`, sha `1a2b3c4d`.", ids[2]));
    reports(&m, &main, &fixer, "fix", &format!("{} is fixed and checked again. No code change.", ids[2]));
    assert_eq!(end(&m, &main, &ids[2]).0, "dispatched");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1222-41, a crash loop, was let go on a reason about a review's artifact. "Nothing to fix" is its own session's word.
#[tokio::test]
async fn r0102_28_nothing_to_fix_is_its_own_sessions_word() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &["Broken — the shed's pump restarts every minute — one fix session", "Broken — the barn door sticks — one fix session", "Broken — the barn door sticks when it rains — one fix session"]);
    let fixer = m.session("Fix: pump", "fix", Some(&main));
    named(&m, &main, "session_start", "fix", &fixer, &format!("Goal: fix {}, {} and {}", ids[0], ids[1], ids[2]));
    let skip = |id: &str, why: &str| ledger::skip(&m.st, &main, id, why, false);
    answers(&m, &fixer, "The cellar has nothing to fix.");
    for why in ["nothing to fix: the review session's page is final and published, no branch to keep", "nothing to fix: the pump is right", "a duplicate of the other one", &format!("duplicate of {}", ids[0])] {
        assert!(skip(&ids[0], why).is_err_and(|e| e.contains("its own session reported")), "{why}");
        assert_eq!(end(&m, &main, &ids[0]).0, "dispatched", "{why}");
    }
    answers(&m, &fixer, &format!("{}: nothing to fix, the pump's own timer does that.", ids[0]));
    assert!(skip(&ids[1], "nothing to fix: the door is right").is_err(), "its report was about the pump");
    assert!(skip(&ids[0], "nothing to fix: the pump's timer does that").is_ok());
    assert_eq!(end(&m, &main, &ids[0]).0, "skipped");
    assert!(skip(&ids[2], &format!("duplicate of {}", ids[1])).is_ok(), "a duplicate that names the other item");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R0102-32 took two sessions by a miscount, one lead had it, and "the lead owns it now" let it go undone.
#[tokio::test]
async fn r0102_28_a_hand_off_is_no_end_for_an_item_half_handed() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &["Broken — a fix session moved to another engine after an error; find why — one fix session"]);
    let lead = m.session("Engines lead", "lead", Some(&main));
    named(&m, &main, "session_send", "lead", &lead, &format!("Find why: {}", ids[0]));
    assert_eq!((end(&m, &main, &ids[0]).0.as_str(), item(&m, &main, &ids[0]).need), ("open", 2), "the control: one of two");
    let r = ledger::skip(&m.st, &main, &ids[0], "done: the lead now owns it", false);
    assert!(r.is_ok_and(|t| t.contains("in work with")));
    assert_eq!(end(&m, &main, &ids[0]), ("dispatched".into(), None), "nobody is asked for, and it is not over");
    assert!(ledger::open_line(&m.st, &main).is_none() && ledger::in_work_line(&m.st, &main).unwrap().contains(&ids[0]));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1229-7: on 12-28 and 12-30 fourteen facts and messages were let go for the full cap. They take no slot.
#[tokio::test]
async fn r0102_28_a_full_cap_holds_nothing_that_takes_no_session() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &[
        "MAIN itself — remember: on 12-29 the phone's network was slow — librarian_remember",
        "MAIN itself — send the open repairs to the shed lead, by id — session_send",
        "MAIN itself — start a fix session for the barn door — session_start",
        "MAIN itself — remember: the cellar light has a limit of 40 watts — librarian_remember",
    ]);
    let full = "The tree is at its 24-session limit; this item waits on the ledger.";
    for id in &ids[..2] {
        let r = ledger::skip(&m.st, &main, id, full, true);
        assert!(r.as_ref().is_err_and(|e| e.contains("takes no free slot")), "{r:?}");
        assert_eq!(end(&m, &main, id).0, "open");
    }
    // one that starts a session waits for the slot and comes back
    assert!(ledger::skip(&m.st, &main, &ids[2], full, true).is_ok());
    assert_eq!(end(&m, &main, &ids[2]).0, "skipped");
    ledger::reopen_for_slots(&m.st, &main, 1);
    assert_eq!(end(&m, &main, &ids[2]).0, "open");
    // any other reason lets one go, as before
    assert!(ledger::skip(&m.st, &main, &ids[3], "outdated: the light was replaced", true).is_ok());
    let _ = std::fs::remove_dir_all(&m.dir);
}
