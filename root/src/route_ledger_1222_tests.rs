//! Evaluation 12-22, misroute:8219 (R1222-55/56/57), replayed. Written against APIs the base has
//! too, so each test can be run on the base and fail there.
//! - R1222-55: R1221-9 asked MAIN for a `session_send`; the wrong librarian fact #496 named its id and
//!   closed it (`ledger::remembered`), while the right send at #8215 never could (`ledger::after_tool`).
//! - R1222-56: R1221-12/13/14 were route_skipped at the 24 cap "until a slot frees" and never came back.
//! - R1222-57: #8215 (12-21 07:52) named the "Trunk-ap1 eb079400 deploy" title and asked the owner two
//!   OTHER questions; the trunk fixer's `QUESTION:` (filed 07:58) was marked "already put to them at 07:52".

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger::{self, Item};

/// Lines 9 (a send), 15 (a remember) and 18 (a fix) of the 12-21 / 12-22 routes, word for word.
const ROUTE: &str = "ROUTE — what MAIN should pass on (one line each, most urgent first):\n\
1. MAIN itself — send the world-tree lead the owner's whole 19:03 line (#8069) unchanged, typos and link included — session_send\n\
2. MAIN itself — remember: 12-22 03:49 VPS dark (no ping, SSH dead, GitHub fine), all six roots cut 03:52, cause unknown — librarian_remember\n\
3. Broken — app: a restored draft with [image N] loses its picture — one fix session\n\
4. New — MAIN says it cannot open a report instead of describing what it holds — a review pitch\n\
5. New — another root's MAIN's words reach MAIN labelled as a claim, not a report — a review pitch\n\n\
The rest of the report.";

fn report(from: &str, body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation 2026-12-21", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false })
}

fn file(m: &Scripted, main: &str, ev: &Value) {
    with_session(&m.st, main, |s| s.inbox.push(ev.clone()));
    ledger::on_report(&m.st, main, ev);
}

fn by_n(m: &Scripted, main: &str, n: usize) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.n == n).unwrap_or_else(|| panic!("no item {n}"))
}

/// R1222-55. BASE: the false fact closes the send item "remembered", and the send never closes it.
#[tokio::test]
async fn a_remember_never_closes_an_item_that_asked_for_a_send_and_the_send_does() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("World-tree evolution lead", "lead", Some(&main));
    file(&m, &main, &report("ses_eval", ROUTE));
    let (send, keep) = (by_n(&m, &main, 1), by_n(&m, &main, 2));
    assert_eq!((send.kind.as_str(), keep.kind.as_str()), ("MAIN itself", "MAIN itself"), "{send:?} {keep:?}");

    // #496: a wrong fact that names the send item's id is no send
    ledger::remembered(&m.st, &main, &json!({ "topic": "world-tree", "fact": format!("{}: the owner's 19:03 line is \"skins can have differnnt flows\"", send.id) }));
    assert_eq!(by_n(&m, &main, 1).state, "open", "a remember closed an item that asked for a send: {:?}", by_n(&m, &main, 1));

    // the send that names the id closes it
    let o = tree::run(&m.st, &main, "session_send", &json!({ "id": lead, "message": format!("{}: the owner's 19:03 line, unchanged: \"okngo … kee p git track\"", send.id) })).await;
    assert!(o.ok, "{}", o.output);
    let i = by_n(&m, &main, 1);
    assert_eq!((i.state.as_str(), i.closed_by.as_ref().map(|c| c.how.as_str())), ("dispatched", Some("dispatched")), "{i:?}");

    // an item that asked for a remember is not closed by a send naming it, and closes by the remember
    let o = tree::run(&m.st, &main, "session_send", &json!({ "id": lead, "message": format!("FYI {}: the VPS was dark at 03:49", keep.id) })).await;
    assert!(o.ok, "{}", o.output);
    assert_eq!(by_n(&m, &main, 2).state, "open", "a send closed a remember item");
    ledger::remembered(&m.st, &main, &json!({ "topic": "outages", "fact": format!("{}: 12-22 03:49 VPS dark, all six roots cut 03:52, cause unknown", keep.id) }));
    let i = by_n(&m, &main, 2);
    assert_eq!((i.state.as_str(), i.closed_by.as_ref().map(|c| c.how.as_str())), ("closed", Some("remembered")), "{i:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R1222-56. MAIN at the 24 cap skips three dispatch items "until a slot frees" (R1221-12/13/14's
/// reasons, word for word) and one for another reason. One session closes: the oldest waiting item is
/// open again in the next [tree] view; a second close brings the next. BASE: all stay skipped.
#[tokio::test]
async fn items_skipped_at_the_cap_reopen_when_a_slot_frees() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let kids: Vec<String> = (0..m.st.config.tree.max_children).map(|i| m.session(&format!("finished {i}"), "junior", Some(&main))).collect();
    file(&m, &main, &report("ses_eval", ROUTE));
    let (fix, p1, p2) = (by_n(&m, &main, 3), by_n(&m, &main, 4), by_n(&m, &main, 5));
    let skip = |id: String, reason: &'static str| {
        let (st, main) = (m.st.clone(), main.clone());
        async move { tree::run(&st, &main, "route_skip", &json!({ "id": id, "reason": reason })).await }
    };
    for (id, why) in [
        (fix.id.clone(), "session cap at 24 and the blocked leads won't close; the image-draft fix is queued until a slot frees"),
        (p1.id.clone(), "review pitch for MAIN's report habits; no slot free until a lead closes on the owner's word"),
    ] {
        let o = skip(id, why).await;
        assert!(o.ok, "{}", o.output);
    }
    // R1225-15: a pitch skipped at the cap waits for a slot whatever its reason says
    let o = skip(p2.id.clone(), "a duplicate of R1221-13, the same pitch").await;
    assert!(o.ok, "{}", o.output);
    assert!(by_n(&m, &main, 5).wait_slot, "a pitch is never let go on a reason");
    // the same cap, but MAIN lets a fix line go for good: no slot word in the reason
    file(&m, &main, &report("ses_evalb", "ROUTE — x:\n1. Broken — the restored draft loses its picture, said again — one fix session\n"));
    let dup = ledger::items(&m.st, &main).into_iter().find(|i| i.source == "ses_evalb").unwrap();
    let o = skip(dup.id.clone(), "a duplicate of R1221-13, the same fix").await;
    assert!(o.ok, "{}", o.output);
    // still full: nothing comes back
    let view = tree::snapshot(&m.st, &main);
    assert!(![&fix.id, &p1.id, &p2.id].iter().any(|id| view.contains(id.as_str())), "{view}");
    assert!([3, 4, 5].iter().all(|n| by_n(&m, &main, *n).state == "skipped"));

    // a slot frees: the oldest waiting item is back in front of MAIN, one item per free slot
    let o = tree::run(&m.st, &main, "session_close", &json!({ "id": kids[0] })).await;
    assert!(o.ok, "{}", o.output);
    let view = tree::snapshot(&m.st, &main);
    assert_eq!((by_n(&m, &main, 3).state.as_str(), by_n(&m, &main, 4).state.as_str()), ("open", "skipped"), "{view}");
    assert!(view.contains("ROUTE open:") && view.contains(&fix.id) && !view.contains(&p1.id), "{view}");
    // a second slot brings the next one; the item skipped for good never comes back
    let o = tree::run(&m.st, &main, "session_close", &json!({ "id": kids[1] })).await;
    assert!(o.ok, "{}", o.output);
    let view = tree::snapshot(&m.st, &main);
    assert_eq!(by_n(&m, &main, 4).state, "open", "{view}");
    for k in &kids[2..6] {
        tree::run(&m.st, &main, "session_close", &json!({ "id": k })).await;
    }
    tree::snapshot(&m.st, &main);
    assert_eq!(by_n(&m, &main, 5).state, "open", "the waiting pitch is back");
    let i = ledger::items(&m.st, &main).into_iter().find(|i| i.id == dup.id).unwrap();
    assert_eq!(i.state, "skipped", "a skip that did not wait for a slot stays skipped: {i:?}");

    // a skip with a slot free is no wait for a slot, whatever its reason says
    file(&m, &main, &report("ses_eval2", "ROUTE — x:\n1. Broken — the cap words in a reason alone — one fix session\n"));
    let j = ledger::items(&m.st, &main).into_iter().find(|i| i.source == "ses_eval2").unwrap();
    let o = skip(j.id.clone(), "queued until a slot frees").await;
    assert!(o.ok, "{}", o.output);
    tree::snapshot(&m.st, &main);
    assert_eq!(ledger::items(&m.st, &main).into_iter().find(|i| i.id == j.id).unwrap().state, "skipped");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// #8215 (12-21 07:49:08 → 07:52:08), word for word: the reply to the eval's wake names the trunk
/// fixer's title in its dispatch list and asks the owner two other questions.
const REPLY_8215: &str = "The eval route is in. Dispatching it now — first finding the owner's 19:03 line for the world-tree lead (route line 9, MAIN itself):\n\
The 19:03 line (msg #8069) is: `okngo https://…/api/artifact/evolution-architect-redesign.html kee p git track` — the lead's open question was which of the 5 decisions on the redesign page to take, and the lead suggested yes to all 5. Dispatching the route now:\n\
The cap (24) is full — closing the four oldest finished sessions to free slots, then starting the remaining fixers:\n\
The 12-21 eval is out: **2.3/5** for 12-20 (down from 2.9). Main causes: the brain's own side calls stayed on z.ai (21/21 roll-ups failed, MAIN blind between 12-19 19:55 and 12-20 20:36), the route ledger parsed a 2,500-char cut so 19 of 36 lines never arrived, the quote guard bounced the owner's answers 9 times, and MAIN repeated another root's claims as fact.\n\n\
Dispatched from the route:\n\n\
- **Side-call z.ai outage fix** — roll-ups, digests and image turns must run on the session's model, not the default upstream\n\
- **Remove z.ai from env** — brain.env upstream, vision list and voice model all off glm-on-z.ai\n\
- **Model change moves sessions** — merge the two existing fixes (a57cd09e, 199bf20b) so a settings change actually moves running sessions\n\
- **Ledger cut + filler fixes** — full report parse, and no \"asked\" on shared filler words\n\
- **Quote guard fixes** — accept owner messages ending in \"?\", refuse on state not wording\n\
- **Trunk-ap1 eb079400 deploy** — the phone-revoke fix never reached the VPS\n\
- **World-tree evolution lead** — your 19:03 line passed on word for word (\"okngo … evolut…-architect-redesign.html kee p git track\"); the lead is acting on it\n\n\
Two owner's calls wait on you: thor needs an Anthropic login only you can do (`claude /login`, Mac thor user) — or thor on qwen4 till then? And your 12-19 \"3 yes\" was the cortex item, yet simulator ideas 1 2 3 5 were built on it: keep them?\n\n\
The report and the trend graph: [coordinator-evaluation-2026-12-21](/api/artifact/coordinator-evaluation-2026-12-21.md) · [coordinator-trend](/api/artifact/coordinator-trend.html)";

/// The trunk fixer's question (evt_53ebce38…, 12-21 07:58:10), word for word.
const NEEDS_0758: &str = "may I point the rig upstream at the Mac oMLX (`yggdrasil.env` → `http://192.168.50.1:8000/v1`, openai style, the existing `omlx.key`) and then run the full ladder on eb079400 and deploy trunk-ap1 if it goes green? I suggest yes. The other route is a coordinator ruling that G5.1 and G5.3 may be waive…";

const TRUNK: &str = "ses_21a8523fabc54048b068c2d0d0aecb47";

fn record(reply_text: &str, done: u64) -> (Vec<Value>, Vec<Value>) {
    let mut wake = make_message("ses_main", "user", vec![text_part("[inbox] Reports from your sessions since the user last heard from you: - \"Coordinator evaluation 2026-12-21\" (done) …")]);
    wake["info"]["time"]["created"] = json!(done - 180_000);
    wake["info"]["meta"] = json!({ "auto": true, "events": ["evt_c6ae"] });
    let mut reply = make_message("ses_main", "assistant", vec![text_part(reply_text)]);
    reply["info"]["time"]["created"] = json!(done - 179_000);
    reply["info"]["time"]["completed"] = json!(done);
    reply["info"]["meta"] = json!({ "autoReply": true, "engine": "root", "folded": true });
    let inbox = vec![json!({ "id": "evt_c6ae", "from": "ses_eval", "title": "Coordinator evaluation 2026-12-21", "delivered": true })];
    (vec![wake, reply], inbox)
}

fn question(at: u64) -> Value {
    json!({ "id": "evt_53eb", "at": at, "from": TRUNK, "title": "Trunk-ap1 eb079400 deploy", "status": "blocked", "needs": NEEDS_0758 })
}

/// R1222-57. BASE: Some(07:52) — "already put to them", and the wake told MAIN to answer it itself.
#[test]
fn naming_a_sessions_title_is_not_putting_its_question() {
    let done = now_ms() - 6 * 60_000;
    let (msgs, inbox) = record(REPLY_8215, done);
    assert_eq!(crate::door_asks::asked_by_main(&msgs, &inbox, &question(done + 362_000)), None, "#8215 only named the title");

    // the title (or the id) in a question about something else is no ask of this question either
    for other in [
        "Trunk-ap1 eb079400 deploy is blocked on the gate. Do you want the thor login done first?",
        &format!("{TRUNK} is waiting. Should I close the four finished sessions?"),
    ] {
        let (msgs, inbox) = record(other, done);
        assert_eq!(crate::door_asks::asked_by_main(&msgs, &inbox, &question(done + 362_000)), None, "{other}");
    }

    // the question actually put to the owner still counts (R1219-11)
    let asked = "The trunk fixer is blocked on a dead z.ai rig. May it point the rig upstream at the Mac oMLX, run the full ladder on eb079400 and deploy trunk-ap1 if it goes green? I suggest yes.";
    let (msgs, inbox) = record(asked, done);
    assert_eq!(crate::door_asks::asked_by_main(&msgs, &inbox, &question(done + 362_000)), Some(done), "a real ask of the question");
}
