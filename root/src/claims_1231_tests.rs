//! 12-31 evaluation: R1231-21 (a hand-off said in the plain past, or with no subject, was not read as one), R1231-22
//! (a relayed score was), R1231-23 (the time a kept fact puts beside the owner's words was never read).

use serde_json::json;

use super::memory_1225_tree_tests::last;
use super::tests::{owner_msg, sess, tree_state};
use super::*;
use crate::claims::{AtWork, dispatch_claim, dispatch_claim_at};

#[test]
fn r1231_21_a_start_said_in_the_plain_past_or_without_a_subject_is_a_claim() {
    for said in [
        "I started the build on it: one session for the whole page.",
        "Understood. I just sent the order to the designer.",
        "It is noted, and I passed it on to the map lead.",
        "Good idea. Starting the map page now.",
        "**Starting** it now, on its own.",
        "Sending a fix session:",
        "Sending the fix now: every page gets the button.",
    ] {
        assert!(dispatch_claim(said).is_some(), "{said}");
    }
    for no_claim in [
        "The build I started this morning is still running.",
        "I sent it at 08:10, and it has answered since.",
        "I started it yesterday; its report is below.",
        "I opened it myself before telling you.",
        "Starting it now would stop the release.",
        "Starting the app now takes two seconds.",
        "Starting tomorrow, the report comes at seven.",
        "Sending pictures works again.",
        "Say yes and I start it.",
    ] {
        assert!(dispatch_claim(no_claim).is_none(), "{no_claim}");
    }
    // said of a session that is at work, it is a status line
    let titles = ["Second map server".to_string()];
    let line = "I started the second map server, and it is running now.";
    assert!(dispatch_claim(line).is_some());
    assert!(dispatch_claim_at(line, false, AtWork { titles: &titles, turn: "" }).is_none());
}

/// A lead at work excuses what is said of it, not the hand-off said beside it.
#[test]
fn r1231_21_a_session_at_work_excuses_its_own_statement_only() {
    let titles = ["UX lead".to_string()];
    let busy = || AtWork { titles: &titles, turn: "" };
    for weak in [false, true] {
        for mixed in [
            "the UX lead has it, and I gave the brief to the architect",
            "The UX lead has it, and I sent the brief to the architect.",
            "The UX lead is on it; I gave the architect the brief.",
            "I sent the brief to the UX lead, and I sent the order to the architect.",
        ] {
            assert!(dispatch_claim_at(mixed, weak, busy()).is_some(), "weak={weak}: {mixed}");
        }
        for true_of_it in ["the UX lead has it", "The UX lead is on it.", "I sent the brief to the UX lead.", "I gave the brief to the UX lead.", "I gave the UX lead the brief, and it is working."] {
            assert!(dispatch_claim_at(true_of_it, weak, busy()).is_none(), "weak={weak}: {true_of_it}");
        }
        for other in ["I gave the order of the list some thought.", "I gave you the order of the steps.", "I gave the build instructions in the page.", "I gave the brief to the architect yesterday."] {
            assert!(dispatch_claim_at(other, weak, AtWork::default()).is_none(), "weak={weak}: {other}");
        }
    }
    // with nobody at work the same status line is a claim: the excuse is what clears it above
    assert!(dispatch_claim_at("The UX lead is on it.", true, AtWork::default()).is_some());
}

#[test]
fn r1231_22_a_relayed_score_is_no_hand_off() {
    for score in ["→ Thinking levels: orders handed over 24/24 against 21/24, first word 14 s.", "→ Map lead: pages opened 12 of 12, no red.", "→ Voice lead — rooms started 5/5."] {
        assert!(dispatch_claim(score).is_none(), "{score}");
    }
    for real in ["→ Map lead: handed over, with both pictures.", "→ Map lead: sent 3 orders.", "→ Map lead: handed over 2 pages"] {
        assert!(dispatch_claim(real).is_some(), "{real}");
    }
}

#[tokio::test]
async fn r1231_23_a_fact_gives_the_owner_s_words_their_own_time() {
    let st = tree_state("claims1231-time");
    {
        let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
        main.info["agent"] = json!("coordinator");
        main.messages = vec![owner_msg("take the blue coat for the winter look", last("22:14")), owner_msg("and now show me the map page again", last("22:42"))];
        st.sessions.lock().unwrap().insert(k, main);
    }
    let fact = |t: &str| remember_misquote_refusal(&st, "main", &json!({ "topic": "looks", "fact": t }));
    for wrong in ["Owner said 12-30 22:42: \"take the blue coat for the winter look\".", "The owner's words: \"take the blue coat for the winter look\" (12-30 22:42)"] {
        let no = fact(wrong).unwrap_or_else(|| panic!("kept: {wrong}"));
        assert!(no.starts_with(MISDATED_IN_FACT) && no.contains("22:14"), "{no}");
    }
    for right in [
        "Owner said 12-30 22:14: \"take the blue coat for the winter look\".",
        "Owner said at 22:15: \"take the blue coat for the winter look\".",
        "The owner's words: \"take the blue coat for the winter look\" (22:14), asked about the page at 22:42",
        "Owner said: \"take the blue coat for the winter look\".",
        "The page went live at 22:42. Owner said: \"take the blue coat for the winter look\".",
    ] {
        assert_eq!(fact(right), None, "{right}");
    }
    let utc = last("22:14") / 60_000;
    assert_eq!(fact(&format!("Owner said {:02}:{:02}Z: \"take the blue coat for the winter look\".", utc / 60 % 24, utc % 60)), None, "UTC is a right time too");
    assert!(fact("Owner said 22:14: \"take the red coat off and burn it all\".").is_some_and(|n| n.starts_with(MISQUOTED_IN_FACT)), "a misquote is still one");
}
