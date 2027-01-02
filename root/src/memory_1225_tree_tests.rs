//! 12-25 evaluation (R1225-22): `librarian_remember` had no misquote check. 12-24 13:13 MAIN kept #516,
//! "owner's rule: \"lead should stay longer than other sessions\"" — he wrote "lead shoyld stay lomguer than other
//! sessions" — and #518 respelled his 13:48 message ("rhusnin" → "running", "go one" → "goes on"). The send's
//! quote check (`owner_wrote`) refused the same misquote twice in that turn, but a fact went into memory
//! unchecked. A fact's quote put on the owner is now his words or it is not kept.

use serde_json::{Value, json};

use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::AppState;

const OWNER_1313: &str = "lead shoyld stay lomguer than other sessions";
const OWNER_1348: &str = "https://ap.veraldar.org/session/main?id=ses_d22c5891bc9d45e8b961bdb58dd25734 msg_6fe2038804614e6392acf7840b4a89e6 I don t fully agree, a lead on a project unless we dessided its paused should still be present in your context and rhusnin the list , the iot lead in that sense stays, a lead is not like an other sessions it handles more and it go one forever unless told diferently, it can not work for a while but its topics... should staynin coorinator context. What do you think?";

/// #516, #517, #518 and #512 as MAIN kept them.
const F516: &str = "12-24 13:13 CET — owner's rule: \"lead should stay longer than other sessions\". A lead session keeps running and looping longer than the other roles (build, fix, review, research).";
const F517: &str = "Owner's word, word for word (12-24 13:13 CET): \"lead shoyld stay lomguer than other sessions\" — a LEAD stays longer than other sessions.";
const F518: &str = "Owner, 13:48 CET 12-24: \"a lead on a project unless we dessided its paused should still be present in your context and running in the list, the iot lead in that sense stays, a lead is not like an other sessions it handles more and it goes on forever unless told differently\" So: a lead is never closed by idleness.";
const F518_CHANGED: &str = "Owner, 13:48 CET 12-24: \"a lead on a project is closed after an hour idle and leaves your context\"";
const F512: &str = "R1224-32: early-start speech waits for the owner's own words (asked 12-24 01:40 and 07:00, no answer yet); the 01:33 \"owner's build go\" was MAIN's own words, not his.";

/// The latest time that reads `hhmm` on the brain's clock (R1231-23 reads the time a fact gives).
pub(super) fn last(hhmm: &str) -> u64 {
    let now = now_ms() / 60_000 * 60_000;
    (1..=1500).map(|m| now - m * 60_000).find(|t| crate::provider::local_time(*t).get(11..16) == Some(hhmm)).unwrap_or(now)
}

fn setup(st: &AppState, role: &str) {
    let mut m = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!(role);
    main.messages = vec![owner_msg(OWNER_1313, last("13:13")), owner_msg(OWNER_1348, last("13:48"))];
    m.insert(k, main);
}

fn fact(text: &str) -> Value {
    json!({ "topic": "owner rules", "fact": text })
}

#[tokio::test]
async fn a_fact_that_respells_the_owner_is_not_kept() {
    let st = tree_state("mem1225-misquote");
    setup(&st, "coordinator");
    // #516: refused, and his own line is shown
    let no = remember_misquote_refusal(&st, "main", &fact(F516)).expect("#516 misquotes him");
    assert!(no.starts_with(MISQUOTED_IN_FACT) && no.contains("lead should stay longer") && no.contains(OWNER_1313), "{no}");
    // his 13:48 message with words he never wrote: refused, and the nearest message is that one
    let no = remember_misquote_refusal(&st, "main", &fact(F518_CHANGED)).expect("words he never wrote");
    assert!(no.contains("dessided its paused") && no.contains("rhusnin"), "the nearest message is his 13:48 one: {no}");
    // #518 keeps long runs of his words with typos fixed: the send's check lets that through (R1224-10), so does this
    assert!(remember_misquote_refusal(&st, "main", &fact(F518)).is_none());
    // his words as he wrote them are kept; a quote of MAIN's words after a `;` is no quote of his
    assert!(remember_misquote_refusal(&st, "main", &fact(F517)).is_none());
    assert!(remember_misquote_refusal(&st, "main", &fact(F512)).is_none());
    assert!(remember_misquote_refusal(&st, "main", &fact("Owner, 13:48: \"a lead on a project unless we dessided its paused should still be present in your context\"")).is_none());
    assert!(remember_misquote_refusal(&st, "main", &fact("leads stay on the list until he pauses them (my reading of his 13:48 message)")).is_none(), "no quote marks: a reading");
    // the tool path: the brain refuses before the librarian is asked
    let r = crate::ext::call(&st, "main", "librarian_remember", &fact(F516)).await;
    assert!(!r.ok && r.output.starts_with(MISQUOTED_IN_FACT) && r.metadata["misquote"] == true, "{}", r.output);
    let r = crate::ext::call(&st, "main", "librarian_remember", &fact(F517)).await;
    assert!(!r.output.starts_with(MISQUOTED_IN_FACT), "{}", r.output);
}

#[tokio::test]
async fn only_the_coordinator_s_facts_are_checked_against_its_record() {
    let st = tree_state("mem1225-lead");
    setup(&st, "lead");
    assert!(remember_misquote_refusal(&st, "main", &fact(F516)).is_none(), "a lead's record holds no owner messages to check against");
}

/// R1225-26 (12-24 19:15, #8870): the brain wrote "[trunk alert] the channel to the VPS went down at 19:08 …" into
/// MAIN's chat as an assistant message (`post_alert_lines`, R1223-14), and the model read it back as its own reply,
/// with nothing to say it was not. Upstream, that line now says the brain posted it; MAIN's own replies are untouched.
#[tokio::test]
async fn a_line_the_brain_posted_in_main_s_chat_is_marked_as_the_brain_s() {
    let st = tree_state("mem1225-brain-said");
    setup(&st, "coordinator");
    let line = "[trunk alert] the channel to the VPS went down at 19:08 and stayed down over 2 minutes";
    let alert = json!({ "id": "evt_23b5", "from": "external", "title": line, "body": line, "status": "done" });
    post_alert_lines(&st, "main", &[alert]);
    let mut msgs = st.sessions.lock().unwrap()["main"].messages.clone();
    let said = msgs.last().unwrap().clone();
    assert_eq!(said["info"]["meta"]["brain_said"], "trunk alert", "the record keeps its marker");
    let mut mine = crate::make_message("main", "assistant", vec![text_part("The trunk is back; nothing for you to do.")]);
    mine["info"]["time"]["completed"] = json!(now_ms());
    msgs.push(mine);
    let up = crate::upstream_history(&msgs);
    let texts: Vec<&str> = up.iter().filter(|m| m["role"] == "assistant").filter_map(|m| m["content"].as_str()).collect();
    assert!(texts.contains(&format!("{} (trunk alert): {line}", crate::BRAIN_SAID_MARK).as_str()), "{texts:?}");
    assert!(texts.contains(&"The trunk is back; nothing for you to do."), "MAIN's own reply is not marked: {texts:?}");
}
