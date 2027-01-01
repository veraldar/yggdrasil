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
            "I started the fix session, and the UX lead is on the other one.",
        ] {
            assert!(dispatch_claim_at(mixed, weak, busy()).is_some(), "weak={weak}: {mixed}");
        }
        for true_of_it in ["the UX lead has it", "The UX lead is on it.", "I sent the brief to the UX lead.", "I gave the brief to the UX lead.", "I gave the UX lead the brief, and it is working."] {
            assert!(dispatch_claim_at(true_of_it, weak, busy()).is_none(), "weak={weak}: {true_of_it}");
        }
        for other in ["I gave the order of the list some thought.", "I gave you the order of the steps.", "I gave the build instructions in the page.", "I gave the brief to the architect yesterday.", "I gave you the order to keep."] {
            assert!(dispatch_claim_at(other, weak, AtWork::default()).is_none(), "weak={weak}: {other}");
        }
    }
    // "gave" is a hand-off only with the brief, the order, the task or the work
    for given in ["I gave the work to the architect.", "I gave the fixer the work.", "I gave the brief to the architect."] {
        assert!(dispatch_claim(given).is_some(), "{given}");
    }
    for own in ["I gave you the link.", "I gave it a try.", "I gave up on the old page.", "I gave the page a new title.", "I gave the map lead your answer at 09:05.", "I gave the map lead your answer.", "I gave the task to you.", "I gave it some work to do."] {
        assert!(dispatch_claim(own).is_none(), "{own}");
    }
    // a statement that names no receiver of its own is read with its sentence
    let lead = ["Map lead".to_string()];
    for status in ["I sent it, as you asked, to the map lead.", "The map lead has your brief, I sent it to them.", "I sent the fix on: the map lead has it.", "I started the build on it: the map lead has it."] {
        assert!(dispatch_claim_at(status, false, AtWork { titles: &lead, turn: "" }).is_none(), "{status}");
        assert!(dispatch_claim(status).is_some(), "{status}");
    }
    // a colon or a comma in a session's title does not cut its name off the statement
    for title in ["Fix: tells and roll-ups", "Voice, part two"] {
        let named = [title.to_string()];
        let said = format!("I sent the order to {title}.");
        assert!(dispatch_claim_at(&said, false, AtWork { titles: &named, turn: "" }).is_none(), "{said}");
        assert!(dispatch_claim(&said).is_some(), "{said}");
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

/// Review of 52084ebf, 1: "Starting", "Sending", "Routing" open a heading or a plain sentence more often than a hand-off.
#[test]
fn r1231_21_an_opening_ing_word_is_a_claim_only_with_what_goes_out() {
    for no_claim in [
        "**Routing repair:** live on the tablet since noon.",
        "Starting point: the calm look, with its own colours.",
        "Starting order: the server first, then the two pages.",
        "Starting at 21:30: the merge.",
        "Starting it at 21:30: the merge, then the gates.",
        "Sending photos now works again.",
        "Sending a photo works now.",
        "Starting a room now works from the tablet.",
        "Starting a session: press the plus, then pick a role.",
        "Starting the app:",
        "Routing fix live now.",
        "Starting now, the list is sorted by age.",
    ] {
        assert_eq!(dispatch_claim(no_claim), None, "{no_claim}");
    }
    for said in ["Sending them on:", "Sending it there:", "Starting two builders:", "Starting the page's queued gate now:", "Sending it now to the map lead.", "Sending it back: the page is empty."] {
        assert!(dispatch_claim(said).is_some(), "{said}");
    }
}

/// Review, 2: the retry asks for "nothing is sent in this turn"; a reply that says so is through.
#[test]
fn r1231_21_a_reply_that_says_nothing_was_sent_is_through() {
    for through in [
        "I started the map build on your message; nothing new is sent in this turn.",
        "I've started the map build on your message; nothing new is sent in this turn.",
        "I sent nothing in this turn.",
        "I started nothing this turn: the map lead has the page from this morning.",
        "I sent the page to the map lead on your message. I have sent nothing new in this turn.",
        "→ Map lead: the page it was sent is done. I sent nothing.",
    ] {
        assert_eq!(dispatch_claim(through), None, "{through}");
    }
    for said in ["I sent the page to the map lead. I sent nothing to the tablet.", "I sent the page to the map lead. The designer sent nothing in this turn."] {
        assert!(dispatch_claim(said).is_some(), "{said}");
    }
}

/// Review, 3: what goes to the user, and "started with", are no hand-offs.
#[test]
fn r1231_21_what_i_sent_you_is_no_hand_off() {
    for no_claim in [
        "I sent you two pages tonight; the second is the one to read.",
        "I started with the oldest item, because the rest waits for it.",
        "I launched it in an empty browser, and the page opens.",
        "I handed you the wrong page.",
        "I just started from the last good copy.",
    ] {
        assert_eq!(dispatch_claim(no_claim), None, "{no_claim}");
    }
    for said in ["I sent your answer to the map lead.", "I handed it to the map lead.", "I started that one with your pictures."] {
        assert!(dispatch_claim(said).is_some(), "{said}");
    }
}

/// Review, 5: what a report or the user said is not MAIN's own claim.
#[test]
fn r1231_21_quoted_words_are_not_mains_claim() {
    for quoted in [
        "Its report says: \"Done. I started the gate on the merge, and it ends at noon.\"",
        "The lead writes, “I sent the fix to the integrator.”",
        "> I started the app and it is empty.",
        "\"Starting the map page now\" was wrong.",
    ] {
        assert_eq!(dispatch_claim(quoted), None, "{quoted}");
    }
    assert!(dispatch_claim("You asked for \"the map page\", and I started the build on it.").is_some());
}

/// Review, 6: "sent 2 of 3 pages" is a hand-off with a count, as before 52084ebf; a score stands alone.
#[test]
fn r1231_22_a_count_of_what_was_sent_is_a_hand_off() {
    for real in ["→ Map lead: sent 2 of 3 pages.", "→ Map lead: started 1 of 2 sessions, the second waits.", "→ Map lead: started 2 of 2 sessions."] {
        assert!(dispatch_claim(real).is_some(), "{real}");
    }
    for score in ["→ Map lead: orders handed over 21/24 against 24/24.", "→ Map lead: orders handed over 24/24 in the long run.", "→ Map lead: rooms started 4 of 5, one red."] {
        assert_eq!(dispatch_claim(score), None, "{score}");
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

/// Review, 7: the words read before a quote began in the middle of "22:14", and "2:14" was refused.
#[tokio::test]
async fn r1231_23_a_time_is_never_cut_in_half() {
    let st = tree_state("claims1231-cut");
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    main.messages = vec![owner_msg("take the blue coat for the winter look", last("22:14"))];
    st.sessions.lock().unwrap().insert(k, main);
    for n in 0..70 {
        let fact = |time: &str| format!("On 12-30 at {time} {} the owner said: \"take the blue coat for the winter look\".", "x".repeat(n));
        let refused = |time: &str| remember_misquote_refusal(&st, "main", &json!({ "topic": "looks", "fact": fact(time) }));
        assert_eq!(refused("22:14"), None, "{}", fact("22:14"));
        assert!(n > 30 || refused("22:42").is_some(), "a wrong time in full view: {}", fact("22:42"));
    }
}
