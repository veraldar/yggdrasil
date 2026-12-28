//! Evaluation 12-23 (R1223-8/9/10), replayed. Written against APIs the base has too, so each test
//! can be run on the base and fail there.
//! - R1223-8: the 12-22 route reached MAIN as plain lines 1–29 with no ids (#8485); MAIN numbered the
//!   leftovers by guess and its skips landed on the wrong items (R1222-52/53 swapped, #8486).
//! - R1223-9: `route_skip R1222-53 "Told to the owner directly in this reply: thor login = …"` closed a
//!   tell-the-owner item whose reply said none of it (#8486); the owner asked for it again at #8571.
//! - R1223-10: the trunk-ap1 deploy session's turn had ended while its ladder ran in the background with
//!   a self-wake; it read "done" and MAIN closed it (#8486, call 3).

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger::{self, Item};

/// Lines 52–53 and 59–60 of the 12-22 route, word for word, around one embedded split and one fix.
const ROUTE: &str = "ROUTE — what MAIN should pass on (one line each, most urgent first):\n\
1. Broken — app: a restored draft with [image N] loses its picture — one fix session\n\
2. MAIN itself — send thor's MAIN the owner's literal 12-21 20:23 words \"thor work session should be only on thor root\" — session_send\n\
3. MAIN itself — tell the owner: thor login = Terminal as hub, sudo -iu thor, claude, /login (or ssh -t mac-thor from omarchy) — tell the owner\n\
4. Broken — coordinator has no lookup budget: 80 calls, 52 librarian searches — one fix session. Owner's call: Wi-Fi or Ethernet for omarchy?\n\
5. New — coordinator rule: a route_skip reason states only what a tool result shows — a review pitch\n\n\
The rest of the report.";

fn report(from: &str, body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation 2026-12-22", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body,
        "body_chars": body.chars().count(), "delivered": false })
}

fn by_n(m: &Scripted, main: &str, n: usize) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.n == n).unwrap_or_else(|| panic!("no item {n}"))
}

fn filed_body(m: &Scripted, main: &str) -> String {
    m.st.sessions.lock().unwrap()[main].inbox.last().and_then(|e| e["body"].as_str()).unwrap_or_default().to_string()
}

/// R1223-8. The route MAIN reads names each line's id next to its own text; the wake shows them; the
/// tagged body reads as the same route (no item is opened twice, no kind changes). BASE: no id in the body.
#[tokio::test]
async fn each_route_line_reaches_main_with_its_own_id() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation 2026-12-22", "review", Some(&main));
    let ev = report(&eval, ROUTE);
    tree::deliver(&m.st, &main, ev.clone());
    let items = ledger::items(&m.st, &main);
    assert_eq!(items.len(), 6, "five lines, line 4 holds an Owner's call too: {items:#?}");
    let body = filed_body(&m, &main);
    let (fix, send, tell, budget, call, rule) = (by_n(&m, &main, 1), by_n(&m, &main, 2), by_n(&m, &main, 3), by_n(&m, &main, 4), by_n(&m, &main, 104), by_n(&m, &main, 5));
    for want in [
        format!("1. [{}] Broken — app: a restored draft", fix.id),
        format!("2. [{}] MAIN itself — send thor's MAIN", send.id),
        format!("3. [{}] MAIN itself — tell the owner: thor login", tell.id),
        format!("4. [{} {}] Broken — coordinator has no lookup budget", budget.id, call.id),
        format!("5. [{}] New — coordinator rule", rule.id),
    ] {
        assert!(body.contains(&want), "the filed route lacks {want:?}:\n{body}");
    }
    // the wake MAIN reads carries them in place
    let mut filed = m.st.sessions.lock().unwrap()[&main].inbox.last().cloned().unwrap();
    filed["delivered"] = json!(false);
    let wake = tree::door_wake_text(&[filed.clone()]);
    assert!(wake.contains(&format!("3. [{}] MAIN itself — tell the owner", tell.id)) && wake.contains(&format!("5. [{}] New", rule.id)), "{wake}");
    // the tagged body is the same route: same kinds and words, and filing it again opens nothing new
    let plain: Vec<(String, String)> = ledger::parse_route(ROUTE).into_iter().map(|l| (l.kind, l.text)).collect();
    let tagged: Vec<(String, String)> = ledger::parse_route(&body).into_iter().map(|l| (l.kind, l.text)).collect();
    assert_eq!(plain, tagged);
    ledger::on_report(&m.st, &main, &filed);
    assert_eq!(ledger::items(&m.st, &main).len(), 6, "{:#?}", ledger::items(&m.st, &main));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1223-8. A `+N more` line names the ids of the lines it hides (the linked report's own list).
/// BASE: the line names none.
#[tokio::test]
async fn a_more_line_names_the_ids_it_hides() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation 2026-12-22", "review", Some(&main));
    std::fs::create_dir_all(m.dir.join("artifacts")).unwrap();
    let md = "# Eval\n\n## What MAIN should pass on\n\n1. Broken — first — one fix session\n2. Broken — second — one fix session\n3. New — third — a review pitch\n4. MAIN itself — remember: fourth — librarian_remember\n";
    std::fs::write(m.dir.join("artifacts").join("eval-r1223-more.md"), md).unwrap();
    let body = "ROUTE — what MAIN should pass on:\n1. Broken — first — one fix session\n2. Broken — second — one fix session\n3. +2 more: see the report\n\nprose";
    let mut ev = report(&eval, body);
    ev["links"] = json!(["/api/artifact/eval-r1223-more.md"]);
    tree::deliver(&m.st, &main, ev);
    let ids: Vec<String> = (1..=4).map(|n| by_n(&m, &main, n).id).collect();
    let filed = filed_body(&m, &main);
    assert!(filed.contains(&format!("1. [{}] Broken — first", ids[0])) && filed.contains(&format!("2. [{}] Broken — second", ids[1])), "{filed}");
    assert!(filed.contains(&format!("3. +2 more [{} {}]: see the report", ids[2], ids[3])), "{filed}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// #8486's reply, the part about the Mac and the hub (word for word): it never gives the thor login.
const REPLY_8486: &str = "All of the 12-22 route is dispatched: 9 fix sessions running (hub brain.env restore, trunk watcher alert dedupe, owner-quote guard, roll-up sender labels, relay + brain-start fixes, peer-MAIN rule, lookup budget, ledger/door-ask fixes, draft-image bug). Owner's call, asked once: the VPS has been dark since 03:49 — can you reach it in the hosting console? Plus your two yes/no calls: `/login` on the Mac for the claude lanes, and Vanta Astra.";

/// R1223-9. #8486 replayed: the tell-the-owner item is skipped "Told to the owner directly in this
/// reply" and the reply does not say it — it is open again; a later reply that says it closes it
/// `told`. A skip of any other item still holds. BASE: the false skip stands, and no reply ever closes
/// the item (a skip was its only way out).
#[tokio::test]
async fn a_tell_the_owner_item_closes_only_from_the_reply_text() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation 2026-12-22", "review", Some(&main));
    let ev = report(&eval, ROUTE);
    with_session(&m.st, &main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, &main, &ev);
    // (R1225-15: the New line 5 is a pitch, never skipped on a reason — the other skip is the Broken line 1)
    let (tell, rule) = (by_n(&m, &main, 3), by_n(&m, &main, 1));
    let evs = vec![ev["id"].as_str().unwrap().to_string()];

    // #8486: the false skip, then the reply that says none of it
    ledger::carried(&m.st, &main, &evs, "msg_8486");
    let o = tree::run(&m.st, &main, "route_skip", &json!({ "id": tell.id, "reason": "Told to the owner directly in this reply: thor login = Terminal as hub, sudo -iu thor, claude, /login (or ssh -t mac-thor from omarchy)." })).await;
    assert!(o.ok, "{}", o.output);
    let o2 = tree::run(&m.st, &main, "route_skip", &json!({ "id": rule.id, "reason": "covered by the image-draft fix already running" })).await;
    assert!(o2.ok, "{}", o2.output);
    // while the turn runs, the item is still owed until its text says it
    let owed: Vec<String> = ledger::owed_in_turn(&m.st, &main, "msg_8486", REPLY_8486).into_iter().map(|i| i.id).collect();
    assert!(owed.contains(&tell.id), "a skipped tell is owed until said: {owed:?}");
    ledger::turn_ended(&m.st, &main, "msg_8486", REPLY_8486);
    let i = by_n(&m, &main, 3);
    assert_eq!(i.state, "open", "the reply never said the thor login, yet the item is {}: {i:?}", i.state);
    assert_eq!(by_n(&m, &main, 1).state, "skipped", "any other skip still holds");
    assert!(ledger::open_line(&m.st, &main).is_some_and(|l| l.contains(&tell.id)), "the item is back in the ROUTE open: line");

    // a quiet turn, or a librarian fact naming it, does not tell the owner either
    ledger::carried(&m.st, &main, &[], "msg_quiet");
    ledger::turn_ended(&m.st, &main, "msg_quiet", "(quiet)");
    ledger::remembered(&m.st, &main, &json!({ "topic": "thor", "fact": format!("{}: thor login told to the owner", tell.id) }));
    assert_eq!(by_n(&m, &main, 3).state, "open");

    // the reply that says it closes it, without a skip
    let said = "Thor needs no password: in Terminal as hub run sudo -iu thor (hub's password), then claude and /login.";
    assert!(ledger::owed_in_turn(&m.st, &main, "msg_8486", said).iter().all(|i| i.id != tell.id), "said is no longer owed");
    ledger::carried(&m.st, &main, &[], "msg_8572");
    ledger::turn_ended(&m.st, &main, "msg_8572", said);
    let i = by_n(&m, &main, 3);
    assert_eq!((i.state.as_str(), i.closed_by.as_ref().map(|c| c.how.as_str())), ("closed", Some("told")), "{i:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A stand-in for a session's background job (trunk-ap1's ladder + self-wake): a process that carries
/// the session's id, as every harness and bash tool call does and `scripts/detach-job.sh` passes on.
/// Stopped by its own pid.
struct Job(std::process::Child);
impl Job {
    fn start(sid: &str) -> Job {
        Job(std::process::Command::new("sleep").arg("120").env(crate::holds::SESSION_ENV, sid).spawn().expect("sleep"))
    }
    /// A release's test (R1228-3): the session id is unset, the marker says whose it is.
    fn marked(sid: &str) -> Job {
        Job(std::process::Command::new("sleep").arg("120").env_remove(crate::holds::SESSION_ENV).env("YGG_JOB_SESSION", sid).spawn().expect("sleep"))
    }
    fn stop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        self.stop();
    }
}

fn mark_done(m: &Scripted, sid: &str) {
    with_session(&m.st, sid, |s| {
        s.info["card"] = json!({ "status": "done", "headline": "Status as of 05:10: ladder not finished, I expect it around 08:40", "summary": "", "needs": "" });
    });
}

/// R1223-10. #8486 call 3 replayed: the deploy session's turn ended "done" while its job runs. Its
/// status says waiting, and a close is refused unless it cancels on purpose; once the job ends it is
/// done and closes. BASE: it reads "done" and the close goes through.
#[tokio::test]
async fn a_session_waiting_on_its_own_background_job_is_not_closed_as_done() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let ap1 = m.session("Trunk-ap1 eb079400 deploy", "build", Some(&main));
    let other = m.session("Trunk-ap1 second ladder", "build", Some(&main));
    mark_done(&m, &ap1);
    mark_done(&m, &other);
    let mut job = Job::start(&ap1);
    let _other_job = Job::start(&other);

    let o = tree::run(&m.st, &main, "session_close", &json!({ "id": ap1, "reason": "done" })).await;
    assert!(!o.ok && o.output.contains("waiting") && o.output.contains(&format!("pid {}", job.0.id())), "closed while its job runs: {}", o.output);
    // the board says waiting (a view reuses a scan for 3 s: wait for one that has the job)
    let line = || {
        let s = m.st.sessions.lock().unwrap()[&ap1].clone();
        tree::card_line(&m.st, &ap1, &s, 0)
    };
    let t0 = std::time::Instant::now();
    while !line().contains("waiting (its own background job runs") && t0.elapsed() < Duration::from_secs(5) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(line().contains("waiting (its own background job runs"), "{}", line());
    // the user's own cancel still closes it — and says the job was left alone
    let o = tree::run(&m.st, &main, "session_close", &json!({ "id": other, "reason": "user dropped it", "cancel": true })).await;
    assert!(o.ok && o.output.contains("background job was not stopped"), "{}", o.output);

    // the job ends: the session is done and closes
    job.stop();
    let o = tree::run(&m.st, &main, "session_close", &json!({ "id": ap1, "reason": "done" })).await;
    assert!(o.ok, "{}", o.output);
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1228-3: the integrator's tests run with the session id unset and only the marker on them. They count as its
/// background job: a close waits, and its report "the tests run now, I deploy when they are green" is shown as waiting,
/// never as stalled with "send it what it waits for" (12-27: MAIN pushed it five times). Without the job it is stalled.
/// BASE: closed as done; "(stalled)" either way.
#[tokio::test]
async fn a_release_test_that_only_says_whose_it_is_counts_as_its_job() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let ship = m.session("Release integrator", "build", Some(&main));
    let idle = m.session("Second integrator", "build", Some(&main));
    mark_done(&m, &ship);
    let _job = Job::marked(&ship);
    let o = tree::run(&m.st, &main, "session_close", &json!({ "id": ship, "reason": "done" })).await;
    assert!(!o.ok && o.output.contains("waiting"), "closed while its tests run: {}", o.output);

    let mut wakes = Vec::new();
    for sid in [&ship, &idle] {
        let mut reply = crate::make_message(sid, "assistant", vec![crate::text_part("The release is cut and its tests run now. If all is green I deploy hub-brain, hub-app and hub-app-tailnet.")]);
        reply["info"]["time"]["completed"] = json!(crate::now_ms());
        tree::on_turn_end(&m.st, sid, tree::Target::Local(main.clone()), Ok(reply));
        let t0 = std::time::Instant::now();
        let ev = loop {
            let found = m.st.sessions.lock().unwrap()[&main].inbox.iter().find(|e| e["from"] == json!(sid)).cloned();
            if let Some(e) = found {
                break e;
            }
            assert!(t0.elapsed() < Duration::from_secs(20), "no report from {sid}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        };
        assert_eq!(ev["status"], "stalled", "{ev}");
        wakes.push((tree::door_wake_text(&[ev.clone()]), tree::inbox_line(&ev)));
    }
    let (waits, stalls) = (&wakes[0], &wakes[1]);
    assert!(waits.0.contains("(waiting (its own background job runs") && waits.0.contains("send it nothing for that") && !waits.0.contains("stalled") && !waits.0.contains("send it what it waits for"), "{}", waits.0);
    assert!(waits.1.contains("waiting (its own background job runs"), "{}", waits.1);
    assert!(stalls.0.contains("(stalled)") && stalls.0.contains("send it what it waits for") && stalls.1.contains("(stalled,"), "{} {}", stalls.0, stalls.1);
    let _ = std::fs::remove_dir_all(&m.dir);
}
