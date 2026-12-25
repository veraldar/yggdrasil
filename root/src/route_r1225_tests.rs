//! Evaluation 12-25 (R1225-15..19), replayed. Written against APIs the base has too, so each test can
//! be run on the base and fail there.
//! - R1225-15: 12-24 07:50 (#8711) eight `route_skip`s closed R1224-23..30, all New "— a review pitch"
//!   lines, on "Owner is testing live (rule 26)"; none was ever pitched (friction-route-pitch-skip).
//! - R1225-16: the `ROUTE open:` line showed `R1224-26 New (coordinator rule: while the owner tests live
//!   with you, s…)` — cut at 56 characters, its "— a review pitch" ending gone.
//! - R1225-17: #8709 opened with a tool call and ended on plain text with 8 items owed: the owed check
//!   ran only on the "line, then hand-off" fast end (main.rs:7116), so the turn ended without a nudge.
//! - R1225-18: R1224-1 / R1224-3 were asked 12-24 07:46 and never answered; the ledger closed them
//!   "asked", the per-turn owner line said "waiting on the owner: nothing" and, a day later, dropped them.
//! - R1225-19: the owner's 09:58 words (#8716) answered R1224-1 in meaning, but no word rule could link
//!   them and MAIN had no tool to record his answer (friction-asked-not-waiting).

use super::claim_guard_tests::{Scripted, calls, says, scripted};
use super::*;
use crate::ledger::{self, Item};

/// Route lines 26 and 4 of the 12-24 evaluation, and an Owner's call (R1224-1), word for word.
const PITCH: &str = "coordinator rule: while the owner tests live with you, start no new session unasked and hold every report to one line";
const BROKEN: &str = "go guard reads \"the owner's, say so\" as a grant: possessive_grant drops commas (go_guard.rs:121-145); keep punctuation as a stop";
const CALL: &str = "a deploy of new work you already said yes to: does it need a second yes from you, or ship on your build go?";

fn route() -> String {
    format!("ROUTE — what MAIN should pass on (one line each, most urgent first):\n1. Owner's call — {CALL} — the owner, asked once\n2. Broken — {BROKEN} — one fix session\n3. New — {PITCH} — a review pitch\n\nThe rest of the report.")
}

fn report(from: &str, body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation 2026-12-24", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body,
        "body_chars": body.chars().count(), "delivered": false })
}

fn by_kind(m: &Scripted, main: &str, kind: &str) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.kind == kind).unwrap_or_else(|| panic!("no {kind} item"))
}

fn item(m: &Scripted, main: &str, id: &str) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap()
}

/// A message of the owner's own in MAIN's record (`at` ms), marked as the door marks his turns.
fn owner_says(m: &Scripted, main: &str, text: &str, at: u64) {
    let mut msg = make_message(main, "user", vec![text_part(text)]);
    msg["info"]["time"]["created"] = json!(at);
    msg["info"]["meta"] = json!({ "person": "owner" });
    with_session(&m.st, main, |s| s.messages.push(msg));
}

/// A session's message in MAIN's record carrying `text` (a report, a relay).
fn session_says(m: &Scripted, main: &str, from: &str, text: &str, at: u64) {
    let mut msg = make_message(main, "user", vec![text_part(text)]);
    msg["info"]["time"]["created"] = json!(at);
    msg["info"]["meta"] = json!({ "from": { "session": from, "title": "Voice full-duplex lead" } });
    with_session(&m.st, main, |s| s.messages.push(msg));
}

async fn filed(m: &Scripted) -> (String, String, Value) {
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation 2026-12-24", "review", Some(&main));
    let ev = report(&eval, &route());
    with_session(&m.st, &main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, &main, &ev);
    assert_eq!(ledger::items(&m.st, &main).len(), 3);
    (main, eval, ev)
}

fn started(id: &str) -> String {
    format!("STARTED \"x\" (id={id})")
}

/// R1225-15. A New line is a pitch: a skip on any reason does not close it (BASE: "Owner is testing
/// live" closed it), nor does a build started for it (BASE: closed it). A `review` started with its
/// id does; so does the owner's own "no", quoted — never a session's. At the cap it waits for a slot.
#[tokio::test]
async fn a_new_route_item_closes_only_on_a_review_or_the_owners_quoted_no() {
    let m = scripted().await;
    let (main, eval, _) = filed(&m).await;
    let pitch = by_kind(&m, &main, "New");
    // the 12-24 07:50 reason, word for word
    let r = ledger::skip(&m.st, &main, &pitch.id, "Owner is testing live (rule 26) — a rule, not code; it stands recorded and is applied from now on.", false);
    assert!(r.is_err(), "a New item is not let go on a reason: {r:?}");
    let msg = r.unwrap_err();
    assert!(msg.contains("review") && msg.contains("no"), "the refusal says how it closes: {msg}");
    assert_eq!(item(&m, &main, &pitch.id).state, "open");
    // a build started for it builds without his yes: no
    ledger::after_tool(&m.st, &main, "session_start", &json!({ "title": "Rule 26", "agent": "build", "brief": format!("Do {} now", pitch.id) }), &started("ses_build"));
    assert_eq!(item(&m, &main, &pitch.id).state, "open", "a build is no pitch");
    // a session's "no" is not his
    let t = now_ms();
    session_says(&m, &main, &eval, "no, drop rule 26, the owner does not want it", t + 1);
    let r = ledger::skip(&m.st, &main, &pitch.id, "the owner said \"no, drop rule 26, the owner does not want it\"", false);
    assert!(r.is_err(), "a session's words are not the owner's no: {r:?}");
    // his own words, but a yes
    owner_says(&m, &main, "yes keep going with the voice work", t + 2);
    assert!(ledger::skip(&m.st, &main, &pitch.id, "the owner said \"yes keep going with the voice work\"", false).is_err(), "a quote that says no 'no' drops nothing");
    // at the cap: it waits for a slot, whatever the reason says
    let r = ledger::skip(&m.st, &main, &pitch.id, "the owner is testing live", true);
    assert!(r.is_ok(), "{r:?}");
    let i = item(&m, &main, &pitch.id);
    assert!(i.state == "skipped" && i.wait_slot, "at the cap a New item waits for a slot: {i:?}");
    ledger::reopen_for_slots(&m.st, &main, 1);
    assert_eq!(item(&m, &main, &pitch.id).state, "open");
    // his own no, quoted
    owner_says(&m, &main, "no, we don't need a live-test rule", t + 3);
    let r = ledger::skip(&m.st, &main, &pitch.id, "the owner said \"no, we don't need a live-test rule\"", false);
    assert!(r.is_ok(), "{r:?}");
    assert_eq!(item(&m, &main, &pitch.id).state, "skipped");
    // a Broken line still skips on a reason (unchanged)
    let fix = by_kind(&m, &main, "Broken");
    assert!(ledger::skip(&m.st, &main, &fix.id, "already on fix/claims-r1224", false).is_ok());
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1225-15: a review started with the New item's id in its brief closes it (an architect too).
#[tokio::test]
async fn a_review_started_with_its_id_closes_a_new_item() {
    let m = scripted().await;
    let (main, _, _) = filed(&m).await;
    let pitch = by_kind(&m, &main, "New");
    // quoting its text is no pitch either: the id, in a review's brief
    ledger::after_tool(&m.st, &main, "session_start", &json!({ "title": "Pitch", "agent": "review", "brief": format!("Write the pitch: {PITCH}") }), &started("ses_r0"));
    assert_eq!(item(&m, &main, &pitch.id).state, "open", "a review must name the id");
    ledger::after_tool(&m.st, &main, "session_start", &json!({ "title": "Pitch rule 26", "agent": "review", "brief": format!("{}: write the pitch for: {PITCH}", pitch.id) }), &started("ses_r1"));
    let i = item(&m, &main, &pitch.id);
    assert_eq!(i.state, "dispatched", "{i:?}");
    assert_eq!(i.sessions, vec!["ses_r1".to_string()]);
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1225-16. The `ROUTE open:` line keeps each item's ending ("— a review pitch", "— one fix session")
/// however much of its text is cut. BASE: `R… New (coordinator rule: while the owner tests live with you, s…)`.
#[tokio::test]
async fn the_route_open_line_keeps_each_items_kind_ending() {
    let m = scripted().await;
    let (main, _, _) = filed(&m).await;
    let line = ledger::open_line(&m.st, &main).unwrap();
    let (pitch, fix) = (by_kind(&m, &main, "New"), by_kind(&m, &main, "Broken"));
    let label = |id: &str| -> String {
        let at = line.find(&format!("{id} ")).unwrap_or_else(|| panic!("{id} not in {line}"));
        let rest = &line[at..];
        rest[..rest.find(')').map_or(rest.len(), |e| e + 1)].to_string()
    };
    let (p, f) = (label(&pitch.id), label(&fix.id));
    assert!(p.contains('…') && p.ends_with("— a review pitch)"), "the pitch's label keeps its ending: {p}");
    assert!(f.contains('…') && f.ends_with("— one fix session)"), "{f}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1225-17. #8709's shape: the turn OPENS with a tool call (no line first), then ends on plain text
/// while route items are still owed. BASE: two upstream calls, no nudge — the owed check ran only on
/// the "line, then hand-off" fast end. BRANCH: the end of the turn is checked too: one more step,
/// whose nudge names what is owed, and the reply asks the Owner's call.
#[tokio::test]
async fn a_turn_that_opens_with_a_tool_call_is_still_checked_for_owed_items_at_its_end() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation 2026-12-24", "review", Some(&main));
    let ev = report(&eval, &format!("ROUTE — what MAIN should pass on:\n1. Owner's call — {CALL} — the owner, asked once\n2. Broken — {BROKEN} — one fix session\n\nThe rest."));
    with_session(&m.st, &main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, &main, &ev);
    let lead = m.session("Claims fixes", "build", Some(&main));
    let (fix, call) = (by_kind(&m, &main, "Broken"), by_kind(&m, &main, "Owner's call"));
    m.set(vec![
        calls("session_send", json!({ "id": lead, "message": format!("Fix {}: the go guard drops commas", fix.id) })),
        says("Everything else routed itself."),
        says("One call is yours: a deploy of new work you already said yes to — does it need a second yes from you, or ship on your build go?"),
    ]);
    tree::schedule_wake(&m.st, &main, 10);
    let mut reply = Value::Null;
    for _ in 0..200 {
        let got = m.st.sessions.lock().unwrap().get(&main).and_then(|s| s.messages.iter().rev().find(|x| x["info"]["role"] == "assistant" && x["info"]["time"]["completed"].is_number()).cloned());
        if let Some(g) = got {
            reply = g;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!reply.is_null(), "MAIN's reply never finished");
    assert_eq!(m.n(), 3, "the turn's end is checked for owed items, not only a line-then-send end (base: 2 calls)");
    let nudge = m.last_user(2);
    assert!(nudge.contains("still owes") && nudge.contains(&call.id), "{nudge}");
    assert!(!nudge.contains(&fix.id), "{} was sent: not owed: {nudge}", fix.id);
    let text = message_text(&reply);
    assert!(text.contains("routed itself") && text.contains("second yes"), "{text}");
    assert_eq!(item(&m, &main, &call.id).closed_by.map(|c| c.how), Some("asked".to_string()), "the reply asked it");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1225-17: the end-of-turn check never pushes a turn into its step cap — a session capped at 2 calls whose
/// second call ends on plain text with items owed ends there, as before, not "stopped at the step cap".
#[tokio::test]
async fn the_end_of_turn_check_never_runs_a_turn_into_its_step_cap() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let eval = m.session("Coordinator evaluation 2026-12-24", "review", Some(&main));
    let ev = report(&eval, &format!("ROUTE — what MAIN should pass on:\n1. Owner's call — {CALL} — the owner, asked once\n2. Broken — {BROKEN} — one fix session\n\nThe rest."));
    with_session(&m.st, &main, |s| {
        s.inbox.push(ev.clone());
        s.info["steps"] = json!(2);
    });
    ledger::on_report(&m.st, &main, &ev);
    let lead = m.session("Claims fixes", "build", Some(&main));
    let fix = by_kind(&m, &main, "Broken");
    m.set(vec![calls("session_send", json!({ "id": lead, "message": format!("Fix {}", fix.id) })), says("Sent the fix.")]);
    let reply = m.turn(&main, "go on").await;
    assert_eq!(m.n(), 2);
    let text = message_text(&reply);
    assert!(text.contains("Sent the fix.") && !text.contains("step cap"), "{text}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

fn ask_it(m: &Scripted, main: &str, ev: &Value, call: &Item) {
    ledger::carried(&m.st, main, &[ev["id"].as_str().unwrap().to_string()], "msg_8709");
    ledger::turn_ended(&m.st, main, "msg_8709", "One call is yours: a deploy of new work you already said yes to — does it need a second yes from you, or ship on your build go?");
    let c = item(m, main, &call.id);
    assert_eq!(c.closed_by.as_ref().map(|b| b.how.as_str()), Some("asked"), "{c:?}");
}

fn set_asked_at(m: &Scripted, main: &str, id: &str, back: u64) {
    let p = m.st.data_dir.join("route-ledger.json");
    let mut book: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
    for i in book[main]["items"].as_array_mut().unwrap() {
        if i["id"] == id {
            let at = i["closed_by"]["at"].as_u64().unwrap();
            i["closed_by"]["at"] = json!(at - back);
            i["opened_at"] = json!(i["opened_at"].as_u64().unwrap() - back);
        }
    }
    std::fs::write(&p, serde_json::to_string_pretty(&book).unwrap()).unwrap();
}

/// R1225-18. An Owner's call MAIN asked still waits on the owner — "asked HH:MM, no answer yet" — in
/// the per-turn owner line and in the roll-up's list, and it never ages out. BASE: "waiting on the
/// owner: nothing", "NOT waiting", and gone a day later.
#[tokio::test]
async fn an_asked_owners_call_keeps_waiting_until_he_answers() {
    let m = scripted().await;
    let (main, _, ev) = filed(&m).await;
    let call = by_kind(&m, &main, "Owner's call");
    ask_it(&m, &main, &ev, &call);
    let owner_line = || tree::snapshot(&m.st, &main).lines().find(|l| l.starts_with("Owner's list now")).map(String::from).unwrap_or_default();
    let line = owner_line();
    assert!(!line.contains("waiting on the owner: nothing"), "an asked call is waiting: {line}");
    assert!(!line.contains("NOT waiting"), "{line}");
    let waits = line.split("waiting on the owner:").nth(1).unwrap_or_else(|| panic!("{line}"));
    assert!(waits.contains(&call.id) && waits.contains("no answer yet"), "{line}");
    let note = rollup_owner_list(&m.st, &main).unwrap();
    let waiting = note.split("Waiting on the owner:").nth(1).unwrap().split('\n').next().unwrap();
    assert!(waiting.contains(&call.id) && waiting.contains("no answer yet"), "the roll-up lists it as waiting: {note}");
    // the ROUTE open line does not ask it again
    assert!(ledger::open_line(&m.st, &main).is_none_or(|l| !l.contains(&call.id)), "asked: never asked again");
    // nor is it skipped away: only his words answer it
    let r = ledger::skip(&m.st, &main, &call.id, "the owner is busy testing", false);
    assert!(r.as_ref().is_err_and(|e| e.contains("waits for his answer")), "{r:?}");
    // two days (and fifteen) later, unanswered: still waiting
    set_asked_at(&m, &main, &call.id, 2 * 86_400_000);
    assert!(owner_line().split("waiting on the owner:").nth(1).unwrap().contains(&call.id), "{}", owner_line());
    set_asked_at(&m, &main, &call.id, 13 * 86_400_000);
    let fix = by_kind(&m, &main, "Broken");
    ledger::skip(&m.st, &main, &fix.id, "already on fix/claims-r1224", false).unwrap(); // an edit: the file is pruned
    assert!(ledger::items(&m.st, &main).iter().any(|i| i.id == call.id), "an unanswered ask is never pruned");
    assert!(owner_line().contains(&call.id), "{}", owner_line());
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1225-19. `route_answered <id> <quote>` records the owner's answer to an Owner's call — only with his
/// own words, written after the ask. BASE: no such tool.
#[tokio::test]
async fn route_answered_needs_the_owners_own_words_after_the_ask() {
    let m = scripted().await;
    let (main, eval, ev) = filed(&m).await;
    let call = by_kind(&m, &main, "Owner's call");
    let before = now_ms() - 60_000;
    owner_says(&m, &main, "I never said duplex was ready and should be deployed", before);
    ask_it(&m, &main, &ev, &call);
    let cid = call.id.clone();
    let answered = |quote: &'static str| {
        let (st, main, id) = (m.st.clone(), main.clone(), cid.clone());
        async move { tree::run(&st, &main, "route_answered", &json!({ "id": id, "quote": quote })).await }
    };
    // the coordinator has the tool
    let schemas = tree::schemas(&m.st.config.profiles.read().unwrap());
    assert!(tree::is_tree_tool("route_answered") && schemas.iter().any(|t| t["function"]["name"] == "route_answered"), "MAIN has route_answered");
    {
        let profs = m.st.config.profiles.read().unwrap();
        assert!(profs.get("coordinator").unwrap().check("route_answered", &json!({})).is_ok());
        assert!(profs.get("build").unwrap().check("route_answered", &json!({})).is_err(), "MAIN's alone");
    }
    // his words, but from before the ask
    let out = answered("I never said duplex was ready and should be deployed").await;
    assert!(!out.ok, "words before the ask answer nothing: {}", out.output);
    // a session's paraphrase after the ask
    let t = now_ms() + 1_000;
    session_says(&m, &main, &eval, "the owner says a deploy needs his second yes", t);
    let out = answered("the owner says a deploy needs his second yes").await;
    assert!(!out.ok, "a session's words are not his: {}", out.output);
    assert!(out.output.contains("owner"), "{}", out.output);
    // his words after the ask, but not the ones quoted
    owner_says(&m, &main, "every deploy needs my own second yes, ask me each time", t + 1);
    let out = answered("deploys ship on my build go").await;
    assert!(!out.ok, "a paraphrase is no quote: {}", out.output);
    assert_eq!(item(&m, &main, &call.id).closed_by.unwrap().how, "asked");
    // his words, quoted
    let out = answered("every deploy needs my own second yes").await;
    assert!(out.ok, "{}", out.output);
    let c = item(&m, &main, &call.id);
    assert_eq!(c.closed_by.as_ref().unwrap().how, "answered", "{c:?}");
    assert!(c.closed_by.as_ref().unwrap().reason.as_deref().unwrap_or_default().contains("every deploy needs my own second yes"), "{c:?}");
    let line = tree::snapshot(&m.st, &main);
    let owner = line.lines().find(|l| l.starts_with("Owner's list now")).unwrap_or_default();
    assert!(!owner.contains(&call.id), "answered: off the waiting list: {owner}");
    // answered once: a second answer is refused
    assert!(!answered("every deploy needs my own second yes").await.ok);
    let _ = std::fs::remove_dir_all(&m.dir);
}
