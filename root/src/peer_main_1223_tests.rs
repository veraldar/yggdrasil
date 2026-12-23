//! 12-23 (R1223-6/7) — another root's MAIN is a read-only peer, not a work queue.
//! #8576/#8578/#8584: home's MAIN sent thor-2's MAIN work orders with no word of the owner behind them; one
//! re-sent, as an order, the 12-20 summary on the proxy's card, which `session_read` showed with no date.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::AppState;

const HOUR: u64 = 3_600_000;

/// #8576, sent after the link to thor-2 dropped during the owner's own voice turn there (verbatim).
const MAIN_8576: &str = "Your link to root thor-2 dropped mid-turn (502) and your result never came back. I am re-sending: keep the refeed worker on the sonnet lane on omarchy going \u{2014} ingest the Loki results (33/33, interference 0.0; the 0.79 was the stale pre-fix number), build the trap fixtures, emit the new tile specs, briefs, audit. Report back when finished.";

/// MAIN's two sends that only asked (verbatim, 12-22 19:42 and 19:45).
const MAIN_ASKS: &[&str] = &[
    "Link check: are you up on thor-2 now? If the root is back, report the glm probe-set worker's results (BuildRate, pass counts, labels) and any other numbers you had; if the link is still down, say so and stand down.",
    "The thor root came back up \u{2014} the link to thor-2 was lost mid-turn earlier, but the Mac's brain is reachable again. Report back: did the refeed worker on the sonnet lane finish? Its job: ingest the Loki results (33/33, interference 0.0, the 0.79 was the stale pre-fix number), build the trap fixtures, emit the new tile specs, briefs, audit.",
];

/// MAIN (a coordinator door) holding `record`, thor-2's MAIN as a proxy under it, and a work proxy MAIN started there.
fn setup(st: &AppState, record: Vec<Value>) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    main.messages = record;
    m.insert(k, main);
    let (k, mut p) = sess("p_thor", "[MAIN] thor", Some("main"), json!({ "kind": "root-main", "root": "thor-2", "status": "failed", "headline": "no answer from thor-2" }));
    p.info["remote"] = json!({ "root": "thor-2", "id": "ses_c084" });
    m.insert(k, p);
    let (k, mut w) = sess("p_work", "thor refeed", Some("main"), json!({ "status": "done" }));
    w.info["remote"] = json!({ "root": "thor-2", "id": "ses_w1" });
    m.insert(k, w);
    let (k, mut lead) = sess("lead", "skins lead", Some("main"), json!({ "status": "working" }));
    lead.info["agent"] = json!("lead");
    m.insert(k, lead);
}

async fn send_to(st: &AppState, caller: &str, id: &str, msg: &str) -> Out {
    run(st, caller, "session_send", &json!({ "id": id, "message": msg })).await
}

#[tokio::test]
async fn home_main_sends_a_peer_main_no_work_without_the_owners_word() {
    let st = tree_state("pm1223-orders");
    assert!(st.config.peers.is_home_root(), "the rig is the home root (run under env -i)");
    setup(&st, vec![owner_msg("why can still not use claude code on thor?", now_ms() - 2 * HOUR)]);
    // red before the fix: #8576 went out (here: on to the relay, which fails for want of a link)
    let out = send_to(&st, "main", "p_thor", MAIN_8576).await;
    assert!(!out.ok && out.output.starts_with(PEER_MAIN_ORDER), "#8576 is refused before it leaves: {}", out.output);
    assert!(out.output.contains("read-only peer") && out.output.contains("claim"), "{}", out.output);
    // a laundered rule — words put on nobody — is work in MAIN's own words too
    let out = send_to(&st, "main", "p_thor", "A rule arrived, word for word: \"thor work session should be only on thor root\". Keep thor's work on the thor root only.").await;
    assert!(out.output.starts_with(PEER_MAIN_ORDER), "{}", out.output);
    // the other arms (checked at the guard: past it the send waits on a relay this rig does not have):
    // a question goes on
    for ask in MAIN_ASKS {
        assert_eq!(peer_main_order_refusal(&st, "main", "p_thor", "thor", ask), None, "only asks: {ask}");
    }
    // … the owner's own words in quotes go on, orders and all
    with_session(&st, "main", |s| s.messages.push(owner_msg("says there is a wall on claude can your remove the wall?", now_ms() - HOUR)));
    let quoted = "The owner's word, word for word: \"says there is a wall on claude can your remove the wall?\" \u{2014} lift the cap on the sonnet lane and report what you changed.";
    assert_eq!(peer_main_order_refusal(&st, "main", "p_thor", "thor", quoted), None);
    assert!(invented_owner_quote_refusal(&st, "main", quoted).is_none() && unbacked_owner_claim_refusal(&st, "main", quoted).is_none(), "no other guard stops it");
    // … but not words he never wrote in the last 12 h
    with_session(&st, "main", |s| s.messages.last_mut().unwrap()["info"]["time"]["created"] = json!(now_ms() - 13 * HOUR));
    assert!(peer_main_order_refusal(&st, "main", "p_thor", "thor", quoted).is_some(), "an old quote is no word of his now");
    // … the same order to a work session MAIN placed there is not this guard's
    assert_eq!(peer_main_order_refusal(&st, "main", "p_work", "thor", MAIN_8576), None);
    // … nor a session that is not MAIN
    assert!(peer_main_order_refusal(&st, "lead", "p_thor", "thor", MAIN_8576).is_none());
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

#[test]
fn only_a_question_counts_as_asking() {
    for ask in MAIN_ASKS.iter().copied().chain(["Is the refeed worker still running?", "please tell me: did the glm probes finish?", "what are you busy with", "do you still run the refeed worker"]) {
        assert!(asks_only(ask), "{ask}");
    }
    for order in [
        MAIN_8576,
        "Keep the refeed worker going. Is it up?",
        "Did it stop? Then restart it on the sonnet lane.",
        "Your link dropped; I am re-sending the job — is it there?",
        "please lift the cap on the sonnet lane",
        "do the removal on your side",
        "The refeed worker on the sonnet lane, on omarchy.",
    ] {
        assert!(!asks_only(order), "{order}");
    }
}

/// R1223-7: `session_read` showed thor's MAIN card — "failed" since the link dropped minutes before — with
/// its 12-20 summary and no date, and MAIN re-sent that summary as current work. Every card summary now says
/// how old it is: the date the summary was written (`summary_at`), not the card's last touch.
#[test]
fn session_read_dates_every_card_summary() {
    let st = tree_state("pm1223-age");
    setup(&st, vec![]);
    let day = 24 * HOUR;
    let said = now_ms() - 3 * day;
    // a card from before the stamp: its done report dates the summary, not the drop that touched it just now
    with_session(&st, "p_thor", |s| {
        let c = &mut s.info["card"];
        c["summary"] = json!("keep the refeed worker on the sonnet lane on omarchy going");
        c["done_at"] = json!(said);
        c["updated"] = json!(now_ms());
    });
    let out = read(&st, "main", &json!({ "id": "p_thor" })).output;
    let date = crate::usage::short_time(said);
    assert!(out.contains(&format!("summary (as of {date}, 3d old): keep the refeed worker")), "the summary carries its date ({date}):\n{out}");
    // a summary written now (write_card stamps it), whatever the card said before
    write_card(&st, "p_work", &json!({ "status": "done", "headline": "refeed done", "summary": "refeed finished, 33/33", "needs": "" }));
    let at = st.sessions.lock().unwrap()["p_work"].info["card"]["summary_at"].as_u64().expect("write_card stamps the summary");
    assert!(now_ms() - at < 60_000);
    let out = read(&st, "main", &json!({ "id": "p_work" })).output;
    assert!(out.contains(&format!("summary (as of {}, ", crate::usage::short_time(at))) && out.contains("refeed finished, 33/33"), "{out}");
    // a dropped link touches the card, never the summary's date
    with_session(&st, "p_work", |s| {
        s.info["card"]["summary_at"] = json!(said);
        s.info["card"]["updated"] = json!(now_ms());
        s.info["card"]["status"] = json!("failed");
    });
    assert!(read(&st, "main", &json!({ "id": "p_work" })).output.contains(&format!("as of {date}, 3d old")));
    // no summary, no stamp
    let out = read(&st, "main", &json!({ "id": "lead" })).output;
    assert!(out.contains("\nsummary: -\n"), "{out}");
}
