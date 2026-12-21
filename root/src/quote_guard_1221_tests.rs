//! 12-21 (R1221-6, R1221-7) — the quote guard and an owner question.
//! (6) a faithful quote of an owner message that ends in "?" (#8112 "…remove the wall?", #8148 "…working is it?")
//!     bounced "no message of his holds those words" 6 times: the "do these words exist" check read his
//!     questions as no words at all. Now: it checks his words; a question of his still settles nothing —
//!     unless it ends in a short tag question, or replies to a message of MAIN's (cites its `msg_` id).
//! (7) MAIN settled a lead's open question with an old line of his ("mochi seems good") under "Settled from the
//!     owner's own words": no listed phrase, so the claim check never ran. It runs on the state now.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::AppState;

const HOUR: u64 = 3_600_000;

const OWNER_8112: &str = "https://omarchy.tail5435b1.ts.net:8447/session/main-thor?id=ses_0080ab5cd3a848ebb1275aba6840153e says there a is a wall on claude can your remove the wall?";
const MSG_8141: &str = "msg_067aff44cb8e4542ae3aa2176dd47bd6";
const OWNER_8148: &str = "https://omarchy.tail5435b1.ts.net:8447/session/main?id=ses_d22c5891bc9d45e8b961bdb58dd25734 msg_067aff44cb8e4542ae3aa2176dd47bd6 claude code is only antropic annd z ai accxlunt out of token . need to have claude code antropic working is it?";

fn main_msg(id: &str, text: &str, at: u64) -> Value {
    let mut m = crate::make_message("main", "assistant", vec![crate::text_part(text)]);
    m["info"]["id"] = json!(id);
    m["info"]["time"]["created"] = json!(at);
    m["info"]["time"]["completed"] = json!(at + 1);
    m
}

/// MAIN (the door) holding `record`, and a child with an open question asked `asked_ago` ago.
fn setup(st: &AppState, question: &str, record: Vec<Value>, asked_ago: u64) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    main.messages = record;
    m.insert(k, main);
    let at = now_ms() - asked_ago;
    let (k, mut kid) = sess("kid", "Skin lead", Some("main"), json!({ "status": "blocked", "needs": question, "needs_at": at, "updated": at }));
    kid.info["agent"] = json!("lead");
    m.insert(k, kid);
}

// ── (1) the existence check reads his questions too ────────────────────────────────────────────

#[tokio::test]
async fn a_verbatim_quote_of_an_owner_message_ending_in_a_question_mark_is_his_words() {
    let st = tree_state("qg1221-exist");
    setup(&st, "Which look first?", vec![owner_msg(OWNER_8112, now_ms() - 2 * HOUR), owner_msg(OWNER_8148, now_ms() - HOUR)], 5 * HOUR);
    for said in [
        format!("The owner said: \"{OWNER_8112}\""),
        format!("The owner said: \"{OWNER_8148}\""),
        "The owner said: \"there a is a wall on claude can your remove the wall?\"".to_string(),
        "The owner said: \"claude code is only antropic annd z ai accxlunt out of token\"".to_string(),
    ] {
        assert!(invented_owner_quote_refusal(&st, "main", &said).is_none(), "his words exist: {said}");
    }
    // words he never wrote are still refused — the check can differ
    let no = invented_owner_quote_refusal(&st, "main", "The owner said: \"remove the wall on the sonnet lane right now please\"").expect("invented");
    assert!(no.contains(INVENTED_OWNER_QUOTE), "{no}");
    // and the real send path: the quote of his question gets through the guards
    let out = send(&st, "main", &json!({ "id": "kid", "message": format!("The owner said: \"{OWNER_8112}\"") }));
    assert!(!out.output.contains(INVENTED_OWNER_QUOTE) && !out.output.contains(OWNER_ANSWER_REFUSED), "{}", out.output);
}

// ── (2) what settles an open question ──────────────────────────────────────────────────────────

#[test]
fn a_question_of_his_settles_nothing_unless_a_tag_question_or_a_reply_to_a_message_of_mains() {
    let t0 = now_ms();
    let options = main_msg(MSG_8141, "Which one: 1 Anthropic only, 2 z.ai? I suggest 1.", t0 - 2 * HOUR);
    let record = vec![options.clone(), owner_msg(OWNER_8148, t0 - HOUR), owner_msg(OWNER_8112, t0 - 30 * 60_000)];
    let since = t0 - 3 * HOUR;
    let q = "Which engine should the claude lane run on, Anthropic or z.ai?";
    // #8148: a statement + tag question, and it cites the options it answers → settles
    assert!(settles_question(&record, &format!("His words: \"{OWNER_8148}\""), since, q, "Fix claude lane", "kid"));
    // the tag alone is enough (no msg_ id in it)
    let tag = vec![owner_msg("claude code only anthropic and the z ai account is out of tokens, working is it?", t0 - HOUR)];
    assert!(settles_question(&tag, "His words: \"claude code only anthropic and the z ai account is out of tokens, working is it?\"", since, q, "Fix claude lane", "kid"));
    // a reply to a message of MAIN's alone is enough too (no tag)
    let reply = vec![options.clone(), owner_msg(&format!("{MSG_8141} what happens to the old lane if we pick the first one then?"), t0 - HOUR)];
    assert!(settles_question(&reply, "His words: \"what happens to the old lane if we pick the first one then?\"", since, q, "Fix claude lane", "kid"));
    // #8112: his own question to MAIN ("can your remove the wall?"), no tag, no msg_ → no answer
    // (alone in the record: the two share a URL prefix, and 5 words in a row of it would match the other)
    let ask = vec![options.clone(), owner_msg(OWNER_8112, t0 - 30 * 60_000)];
    assert!(!settles_question(&ask, &format!("His words: \"{OWNER_8112}\""), since, q, "Fix claude lane", "kid"), "a question of his is no answer");
    // a cited id that is nobody's message in this record is no reply
    let stray = vec![owner_msg("msg_0123456789abcdef0123456789abcdef what happens to the old lane if we pick the first one then?", t0 - HOUR)];
    assert!(!settles_question(&stray, "His words: \"what happens to the old lane if we pick the first one then?\"", since, q, "Fix claude lane", "kid"));
    // a question that OPENS as a question ("what is it?") is not a tag
    let wh = vec![owner_msg("so tell me what the lane does when the account is out of tokens, what is it?", t0 - HOUR)];
    assert!(!settles_question(&wh, "His words: \"so tell me what the lane does when the account is out of tokens, what is it?\"", since, q, "Fix claude lane", "kid"));
    // words from before the question settle nothing, as before
    assert!(!settles_question(&record, &format!("His words: \"{OWNER_8148}\""), t0, q, "Fix claude lane", "kid"));
}

#[test]
fn a_relay_of_a_tag_question_answer_is_not_kept_open_and_the_go_guard_still_reads_questions_as_no_approval() {
    let t0 = now_ms();
    let st = tree_state("qg1221-relay");
    setup(&st, "Which engine should the claude lane run on, Anthropic or z.ai?", vec![main_msg(MSG_8141, "Which one: 1 Anthropic only, 2 z.ai?", t0 - 6 * HOUR), owner_msg(OWNER_8148, t0 - 4 * HOUR)], 8 * HOUR);
    assert!(!hand_over(&st, "main", "kid", &format!("The owner's answer, word for word: \"{OWNER_8148}\"")), "his answer settles it");
    assert_eq!(st.sessions.lock().unwrap()["kid"].info["card"]["needs"], json!(""));
    // an owner QUESTION is still no approval for the go guard / the grant check
    let q = vec![owner_msg("yes can you go ahead and ship it tonight, ok?", t0 - HOUR)];
    assert!(!quotes_owner(&q, "The owner: \"yes can you go ahead and ship it tonight, ok?\"", 0));
    assert!(owner_wrote(&q, "The owner: \"yes can you go ahead and ship it tonight, ok?\"", 0));
}

// ── (3) R1221-7: refuse on the state, not the wording ──────────────────────────────────────────

#[test]
fn a_send_that_settles_an_open_question_on_the_owners_words_is_refused_in_any_wording() {
    let t0 = now_ms();
    // #8095 "mochi seems good" is OLD: written before the lead asked its question
    let st = tree_state("qg1221-mochi");
    setup(&st, "Which look is the default: Mochi, Deep or Glyph? I suggest Mochi.", vec![owner_msg("mochi seems good", t0 - 9 * HOUR)], 6 * HOUR);
    for said in [
        "Settled from the owner's own words: Mochi as the default.",
        "Mochi as the default — the owner's own words settle it.",
        "The owner chose Mochi.",
        "The owner picked Mochi earlier, go on.",
    ] {
        let no = owner_answer_claim_refusal(&st, "main", "kid", said).unwrap_or_else(|| panic!("refused: {said}"));
        assert!(no.contains(OWNER_ANSWER_REFUSED), "{no}");
    }
    let out = send(&st, "main", &json!({ "id": "kid", "message": "Settled from the owner's own words: Mochi as the default." }));
    assert!(!out.ok && out.output.contains(OWNER_ANSWER_REFUSED), "the send itself: {}", out.output);
    assert_eq!(st.sessions.lock().unwrap()["kid"].info["card"]["needs"].as_str(), Some("Which look is the default: Mochi, Deep or Glyph? I suggest Mochi."), "the question stays");
    // a send that names no owner decision is none of this check's business
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "Keep going on the other looks while the question waits.").is_none());
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "per the owner's rule, write no verdicts on GLM").is_none(), "a rule is no answer");
    for said in ["The question stays with the owner — no answer yet; carry on with the rest.", "The owner has not answered. Carry on with the other looks."] {
        assert!(owner_answer_claim_refusal(&st, "main", "kid", said).is_none(), "says nobody spoke: {said}");
    }

    // the owner DID answer after the question and MAIN quotes it: delivered, whatever the wording
    let st = tree_state("qg1221-mochi-quoted");
    setup(&st, "Which look is the default: Mochi, Deep or Glyph? I suggest Mochi.", vec![owner_msg("mochi seems good", t0 - 9 * HOUR), owner_msg("no, glyph is the default, keep mochi as the second", t0 - HOUR)], 6 * HOUR);
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "Settled from the owner's own words: \"glyph is the default, keep mochi as the second\"").is_none());
    // …but the old line, quoted, settles nothing (it is older than the question)
    assert!(owner_answer_claim_refusal(&st, "main", "kid", "Settled from the owner's own words: \"mochi seems good for the default\"").is_some());
}
