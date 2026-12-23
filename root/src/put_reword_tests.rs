//! R1223-20 (coordinator evaluation 12-23): the skins merge question was put to the owner four times.
//! 12-22 13:46 MAIN put the lead's "May we merge skins and deploy it?" to the owner (card `asked_at`).
//! 14:14 the lead's done report carried no question: `write_card` cleared `asked_at` with it. 14:18 the
//! lead asked again in other words: `write_card` saw no question before it (so no re-word), and
//! `stamp_put_to_user` skipped the report because `mark_repeat_asks` had marked it `asked_before`. The
//! card held `NEEDS: May we merge skins…` with no "(already put to the user at …)", and every board
//! after showed it to MAIN as a new ask. A question put to the owner stays put, in any wording, until
//! the owner's words about it reach the session.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::AppState;

const MIN: u64 = 60_000;

/// The lead's three `QUESTION:` lines, as filed in MAIN's inbox (12-22 13:47, 14:18; 12-23 07:48).
const Q1: &str = "May we merge skins and deploy it? I suggest yes: every root keeps today's yggdrasil look, pixel-identical, until a skin is picked for it, and Mochi or Vanta is then one choice per root.";
const Q2: &str = "May we merge skins and deploy it? I suggest yes: with no skin chosen it is pixel-identical to today, and Mochi or Vanta becomes one choice per root.";
const Q3: &str = "May we merge skins and deploy it? I suggest yes: every root keeps today's look until a skin is picked for it.";

fn setup(st: &AppState) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    m.insert(k, main);
    let (k, mut lead) = sess("lead", "Skin app-map lead", Some("main"), json!({ "status": "working" }));
    lead.info["agent"] = json!("lead");
    m.insert(k, lead);
}

fn card(st: &AppState) -> Value {
    st.sessions.lock().unwrap()["lead"].info["card"].clone()
}

fn line(st: &AppState) -> String {
    let s = st.sessions.lock().unwrap();
    card_line(st, "lead", &s["lead"], 0)
}

fn report(id: &str, at: u64, status: &str, needs: &str) -> Value {
    json!({ "id": id, "at": at, "from": "lead", "title": "Skin app-map lead", "status": status, "headline": "skins", "needs": needs, "relevance": "needs_you", "delivered": false })
}

/// File a report the way the brain does: the card, then the wake's flags (against MAIN's inbox).
fn file(st: &AppState, ev: &Value) -> Value {
    write_card(st, "lead", ev);
    let mut evs = vec![ev.clone()];
    mark_repeat_asks(st, "main", &mut evs);
    let mut e = evs.remove(0);
    e["delivered"] = json!(true);
    st.sessions.lock().unwrap().get_mut("main").unwrap().inbox.push(e.clone());
    e
}

#[test]
fn the_real_skins_questions_are_one_question() {
    // the third wording is the first's, not the second's: the card must remember every wording it was put in
    assert!(same_question(Q1, Q2) && same_question(Q1, Q3) && !same_question(Q2, Q3));
}

/// BASE (before the fix): after the 14:14 done report and the 14:18 re-worded ask the card has no
/// `asked_at`, the board line says `NEEDS: May we merge skins…` with no "already put", and nothing
/// stamps it again.
#[test]
fn a_question_put_to_the_owner_stays_put_across_a_done_report_and_a_reworded_ask() {
    let st = tree_state("r1223-20a");
    setup(&st);
    let t0 = now_ms() - 60 * MIN;
    // 13:47 the question; 13:46 MAIN put it to the owner (its reply carried it: stamped)
    let e1 = file(&st, &report("e1", t0, "blocked", Q1));
    assert!(makes_door_answer(&e1), "the first ask is a new one: {e1}");
    stamp_put_to_user(&st, &[e1]);
    let put_at = card(&st)["asked_at"].as_u64().expect("stamped when MAIN's reply put it");
    // 14:14 the done report: no question on it
    file(&st, &report("e2", t0 + 27 * MIN, "done", ""));
    assert_eq!(card(&st)["needs"], "", "{}", card(&st));
    // 14:18 the same question in new words
    let e3 = file(&st, &report("e3", t0 + 31 * MIN, "blocked", Q2));
    let c = card(&st);
    assert_eq!((c["needs"].as_str(), c["asked_at"].as_u64()), (Some(Q2), Some(put_at)), "the card keeps when it was put: {c}");
    let l = line(&st);
    assert!(l.contains("NEEDS:") && l.contains("already put to the user at"), "the board says it was put: {l}");
    assert!(!makes_door_answer(&e3), "no new ask for MAIN: {e3}");
    // the wake's stamp after MAIN's reply changes nothing (still the first put)
    stamp_put_to_user(&st, &[e3]);
    assert_eq!(card(&st)["asked_at"].as_u64(), Some(put_at));
    // MAIN sends the lead other work and quotes no answer of the owner's: the question stays put
    assert!(hand_over(&st, "main", "lead", "While you wait, tidy the skin docs."));
    assert_eq!(card(&st)["asked_at"].as_u64(), Some(put_at), "{}", card(&st));
    assert!(kept_note(&st, "lead").contains("don't ask again"), "{}", kept_note(&st, "lead"));
    // a done report, a send of new work (the card holds no question then), and the third wording
    file(&st, &report("e4", t0 + 40 * MIN, "done", ""));
    assert!(!hand_over(&st, "main", "lead", "Next: write the release note for skins."));
    let e5 = file(&st, &report("e5", t0 + 50 * MIN, "blocked", Q3));
    assert_eq!(card(&st)["asked_at"].as_u64(), Some(put_at), "still put: {}", card(&st));
    assert!(line(&st).contains("already put to the user at") && !makes_door_answer(&e5), "{}", line(&st));
}

/// Once the owner's own words about it reach the session, the old put is spent: a later ask of the
/// same question is a new one.
#[test]
fn the_owners_answer_ends_the_put() {
    let st = tree_state("r1223-20b");
    setup(&st);
    let t0 = now_ms() - 60 * MIN;
    let e1 = file(&st, &report("e1", t0, "blocked", Q1));
    stamp_put_to_user(&st, &[e1]);
    assert!(card(&st)["asked_at"].is_number());
    st.sessions.lock().unwrap().get_mut("main").unwrap().messages.push(owner_msg("not yet, first show me mochi on the storyboard", now_ms() + 10));
    assert!(!hand_over(&st, "main", "lead", "The owner's answer, word for word: \"not yet, first show me mochi on the storyboard\""));
    assert!(card(&st)["needs"] == "" && card(&st)["put"].is_null(), "{}", card(&st));
    file(&st, &report("e2", now_ms() - 2 * MIN, "done", ""));
    write_card(&st, "lead", &report("e3", now_ms() - MIN, "blocked", Q3));
    let c = card(&st);
    assert!(c["asked_at"].is_null() && !line(&st).contains("already put"), "a new ask after his answer: {c}");
}

/// A different question is not covered by an earlier put.
#[test]
fn another_question_is_not_already_put() {
    let st = tree_state("r1223-20c");
    setup(&st);
    let e1 = file(&st, &report("e1", now_ms() - 30 * MIN, "blocked", Q1));
    stamp_put_to_user(&st, &[e1]);
    file(&st, &report("e2", now_ms() - 20 * MIN, "done", ""));
    write_card(&st, "lead", &report("e3", now_ms() - 10 * MIN, "blocked", "Which codec should the intro film use, VP9 or H.264? I suggest VP9"));
    assert!(card(&st)["asked_at"].is_null(), "{}", card(&st));
}
