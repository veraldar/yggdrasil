//! Evaluation 2027-01-01, R0101-27..31: why most of the 61-line route of 12-31 stayed open (#10985, #10997, #11283).
//! Five `librarian_supersede` calls were refused as searches, the eighth refusal ended the turn with its "tell the
//! owner" lines never asked for; repairs that were live stayed open because no session had been started for them; the
//! prompt asked for a new session per repair while the tree was full; and an outdated tell could not be closed at all.
//! Written against APIs the base has too, so each test runs on the base and fails there.

use super::claim_guard_tests::{Scripted, calls, says, scripted};
use super::*;
use crate::ledger::{self, Item};
use crate::loopguard::{LIBRARIAN_PER_TURN, LOOKUP_STUCK_AFTER, LookupBudget};

const TELL: &str = "the shed roof leaks since Monday 08:15; the carpenter found two broken tiles";

/// MAIN, with these lines filed as a report's route; the report waits in its inbox.
fn filed(m: &Scripted, lines: &[&str]) -> (String, Vec<String>) {
    let main = m.session("[MAIN]", "coordinator", None);
    let body = format!("ROUTE — what MAIN should pass on:\n{}\n\nThe rest.", lines.iter().enumerate().map(|(k, l)| format!("{}. {l}", k + 1)).collect::<Vec<_>>().join("\n"));
    let ev = json!({ "id": new_id("evt"), "at": now_ms(), "from": "ses_eval", "title": "Coordinator evaluation", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false });
    with_session(&m.st, &main, |s| {
        s.inbox.push(ev.clone());
        s.info["steps"] = json!(100); // the rig caps a run at 5 steps; MAIN has the live default's room
    });
    ledger::on_report(&m.st, &main, &ev);
    let ids: Vec<String> = ledger::items(&m.st, &main).into_iter().map(|i| i.id).collect();
    assert_eq!(ids.len(), lines.len(), "{ids:?}");
    (main, ids)
}

fn item(m: &Scripted, main: &str, id: &str) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap()
}

/// Wakes MAIN for its inbox and waits for the end of that turn.
async fn woken(m: &Scripted, main: &str) -> Value {
    tree::schedule_wake(&m.st, main, 10);
    for _ in 0..400 {
        let got = m.st.sessions.lock().unwrap().get(main).and_then(|s| s.messages.iter().rev().find(|x| x["info"]["role"] == "assistant" && x["info"]["time"]["completed"].is_number()).cloned());
        if let Some(g) = got {
            return g;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("MAIN's turn never ended");
}

/// A model that searches the librarian `n` times, each time in other words.
fn searches(n: usize) -> Vec<Value> {
    (0..n).map(|k| calls("librarian_search", json!({ "query": format!("shed roof {k}") }))).collect()
}

/// #10985: five of the eight refusals that ended the turn were supersedes. Replacing a fact changes the store.
#[test]
fn r0101_27_replacing_a_fact_is_no_search() {
    let mut b = LookupBudget::new(4, 12);
    for _ in 0..4 {
        assert!(b.before("librarian_search").is_none());
    }
    assert!(b.before("librarian_search").is_some(), "a 5th search is still refused");
    for k in 0..20 {
        assert!(b.before("librarian_supersede").is_none(), "replacement {k} runs");
    }
    assert!(b.stuck().is_none(), "and none of them counts towards the stop");
    // nor does one use up a search
    let mut b = LookupBudget::new(4, 12);
    for _ in 0..12 {
        assert!(b.before("librarian_supersede").is_none());
    }
    assert!(b.before("librarian_search").is_none() && b.before("read").is_none());
}

/// The turn that spent its lookups is told what it still owes before it ends, and can still do it.
#[tokio::test]
async fn r0101_28_a_turn_out_of_lookups_still_hears_what_it_owes() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &[&format!("MAIN itself — tell the owner: {TELL}")]);
    let spent = LIBRARIAN_PER_TURN + LOOKUP_STUCK_AFTER;
    let mut script = searches(spent);
    script.push(says("The shed roof leaks since Monday 08:15; the carpenter found two broken tiles."));
    m.set(script);
    let reply = woken(&m, &main).await;
    assert_eq!(m.n(), spent + 1, "one more step after the last refusal");
    let nudge = m.last_user(spent);
    assert!(nudge.contains("still owes") && nudge.contains(&ids[0]) && nudge.contains("no more lookups"), "{nudge}");
    assert!(message_text(&reply).contains("two broken tiles"), "{reply}");
    assert!(!reply["parts"].to_string().contains("stuck: lookup budget spent"), "the turn ended on its reply: {reply}");
    assert_eq!(item(&m, &main, &ids[0]).closed_by.map(|c| c.how).as_deref(), Some("told"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// …once: a model that goes on searching is stopped at its next refused lookup, and the stop is said.
#[tokio::test]
async fn r0101_28_a_model_that_searches_on_is_stopped() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &[&format!("MAIN itself — tell the owner: {TELL}")]);
    let spent = LIBRARIAN_PER_TURN + LOOKUP_STUCK_AFTER;
    m.set(searches(spent + 10));
    let reply = woken(&m, &main).await;
    assert_eq!(m.n(), spent + 1, "the reminder's step, then the stop");
    assert!(reply["parts"].to_string().contains("stuck: lookup budget spent"), "{reply}");
    assert_eq!(item(&m, &main, &ids[0]).state, "open", "nothing was told");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1229-21..25 were live since 12-31 17:32 and still open on 01-01: no session had been started for them.
#[tokio::test]
async fn r0101_29_a_live_fix_closes_an_item_nobody_was_handed() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &[
        "Broken — reports drop out of the view before a roll-up holds them (tree.rs:10) — one fix session",
        "Broken — closed sessions are left out of the search (tree.rs:20) — one fix session",
        "New — a weekly digest of what went live, sent on Sundays — a review pitch",
        "Broken — the fixed clock of the release checks drifts (hub-units.sh:30) — one fix session",
    ]);
    // the 4th waits for a slot: it was skipped at the cap
    ledger::skip(&m.st, &main, &ids[3], "the cap is full, until a slot frees", true).unwrap();
    assert!(item(&m, &main, &ids[3]).wait_slot);
    let live = json!({ "release": "20270101-0510-aaaaaaaa", "at": now_ms(), "routes": [ids[0], ids[2], ids[3]], "route_release": { ids[0].clone(): "20261231-1732-bbbbbbbb" } });
    std::fs::write(m.st.data_dir.join("routes-live.json"), live.to_string()).unwrap();
    let view = tree::snapshot(&m.st, &main);
    let done = item(&m, &main, &ids[0]);
    assert_eq!((done.state.as_str(), done.closed_by.as_ref().map(|c| c.how.as_str())), ("closed", Some("live")), "{done:?}");
    assert!(done.closed_by.unwrap().reason.unwrap_or_default().contains("20261231-1732-bbbbbbbb"), "it names the release that brought it");
    let waited = item(&m, &main, &ids[3]);
    assert!(waited.state == "closed" && !waited.wait_slot, "{waited:?}");
    // a fix in no release stays, and an idea is not built by an id in a commit (its wireframe's, say)
    assert_eq!(item(&m, &main, &ids[1]).state, "open");
    assert_eq!(item(&m, &main, &ids[2]).state, "open");
    let open = view.lines().find(|l| l.starts_with("ROUTE open:")).unwrap_or_default();
    assert!(!open.contains(&ids[0]) && !open.contains(&ids[3]) && open.contains(&ids[1]), "{open}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// Every text that tells MAIN how a repair is handed out names the topic's lead before a new session.
#[tokio::test]
async fn r0101_30_a_repair_goes_to_the_lead_of_its_topic_first() {
    let m = scripted().await;
    let (main, ids) = filed(&m, &["Broken — the skins page opens twice (skins.rs:10) — one fix session"]);
    let view = tree::snapshot(&m.st, &main);
    let open = view.lines().find(|l| l.starts_with("ROUTE open:")).unwrap_or_default().to_string();
    let nudge = ledger::owed_nudge(&ledger::items(&m.st, &main));
    for (name, t) in [
        ("the wake's ask", ledger::ROUTE_ASK),
        ("the open line", &open),
        ("the nudge", &nudge),
        ("the full prompt", crate::profiles::COORDINATOR_PROMPT),
        ("the lite prompt", crate::profiles::COORDINATOR_LITE),
    ] {
        let t = &t[t.find("Broken →").or(t.find("Broken: ")).unwrap_or_else(|| panic!("{name} says what a Broken item takes: {t}"))..];
        let t = &t[..t.find("New →").unwrap_or(t.len())];
        let (lead, start) = (t.find("topic's lead"), t.find("session_start"));
        assert!(lead.is_some() && start.is_some() && lead < start, "{name}: the lead first, then a new session: {t}");
        assert!(t.contains("session_send") && t.contains("no free slot"), "{name}: {t}");
    }
    // and that send is the hand-off, with the tree at its cap too
    let lead = m.session("Skins lead", "lead", Some(&main));
    ledger::after_tool(&m.st, &main, "session_send", &json!({ "id": lead, "message": format!("Fix {}", ids[0]) }), &format!("SENT to \"Skins lead\" (id={lead})"));
    let i = item(&m, &main, &ids[0]);
    assert_eq!((i.state.as_str(), i.sessions.as_slice()), ("dispatched", &[lead][..]), "{i:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1231-44 ("the comment field was not started") was untrue once the field was live, and nothing could close it.
#[tokio::test]
async fn r0101_31_an_outdated_tell_closes_on_its_reason() {
    let m = scripted().await;
    let tell = |t: &str| format!("MAIN itself — tell the owner: {t}");
    let lines = [
        tell("the comment field on every artifact was not started; both tries were refused"),
        tell("the models page was never started, whatever was said at 21:35"),
        tell(TELL),
        "Broken — the gate latch sticks when it rains — one fix session".to_string(),
    ];
    let (main, ids) = filed(&m, &lines.iter().map(String::as_str).collect::<Vec<_>>());
    ledger::carried(&m.st, &main, &[], "msg_turn");
    let skip = async |id: &str, reason: &str| run_tool_for_test(&m, &main, id, reason).await;
    let out = skip(&ids[0], "Outdated: the comment field is live on every artifact since 12-31 19:12.").await;
    assert!(out.starts_with("closed"), "{out}");
    // a reason of another kind is no end, as before (the cap; "told" without telling; the bare word; its opposite)
    for why in ["The 24-session cap is full; it waits until a slot frees.", "Told to the owner directly in this reply.", "outdated", "Not outdated, but the cap is full and no slot is free."] {
        let out = skip(&ids[1], why).await;
        assert!(out.contains("outdated:"), "the answer names the way: {out}");
        ledger::turn_ended(&m.st, &main, "msg_turn", "The release went out at 22:30.");
        assert_eq!(item(&m, &main, &ids[1]).state, "open", "{why}");
    }
    let i = item(&m, &main, &ids[0]);
    assert_eq!((i.state.as_str(), i.closed_by.as_ref().map(|c| c.how.as_str())), ("skipped", Some("skipped")), "a later reply that does not say it leaves it closed: {i:?}");
    assert!(i.closed_by.unwrap().reason.unwrap_or_default().contains("19:12"), "the reason is kept");
    // one skipped for another reason first, then called outdated in the same turn
    skip(&ids[2], "No slot is free.").await;
    let out = skip(&ids[2], "No longer true: the roof was repaired on Tuesday, the carpenter wrote.").await;
    assert!(out.starts_with("closed"), "{out}");
    ledger::turn_ended(&m.st, &main, "msg_turn", "The release went out at 22:30.");
    assert_eq!(item(&m, &main, &ids[2]).state, "skipped");
    // it is owed no more: not in the turn's line, not in the roll-up's list of owed work. An open telling stays on that
    // line and is no work in a roll-up (R0101-17), so the list's own control is the repair beside it
    let (_, owed, _) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(owed.iter().any(|l| l.contains(&ids[3])) && !owed.iter().any(|l| ids[..3].iter().any(|id| l.contains(id))), "{owed:?}");
    // the roll-up still names the open telling by id, in its own list, and neither closed one
    assert_eq!(ledger::still_to_say(&m.st, &main), vec![ids[1].clone()]);
    let line = ledger::open_line(&m.st, &main).unwrap();
    assert!(line.contains(&ids[1]) && line.contains(&ids[3]) && !line.contains(&ids[0]) && !line.contains(&ids[2]), "{line}");
    let view = tree::snapshot(&m.st, &main);
    assert!(view.contains("\"outdated: "), "the line names the way: {view}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

async fn run_tool_for_test(m: &Scripted, main: &str, id: &str, reason: &str) -> String {
    tree::run(&m.st, main, "route_skip", &json!({ "id": id, "reason": reason })).await.output
}
