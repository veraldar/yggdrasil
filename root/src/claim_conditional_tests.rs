//! 12-19 R1219-9 and R1219-10: the claim guard reads a condition as a condition, and every note the
//! brain puts in the conversation says it is the brain's.

use crate::claims::{self, NOT_FROM_USER, dispatch_claim, dispatch_claim_with};

/// #7732's draft, as brain.log:124726 has it, and the sentence in full.
const OFFER_7732: &str = "A \"yes\" to any of them and it's dispatched.";
const LIST_7732: &str = "Three small calls for you: 1) move research off qwen4; 2) one AGENTS.md line; 3) a fixed format for the daily evaluation's final route (one line per owner-call). A \"yes\" to any of them and it's dispatched.";

#[test]
fn an_offer_is_no_hand_off_claim() {
    for t in [
        OFFER_7732,
        LIST_7732,
        "Say the word and it's routed.",
        "Approve it and they're dispatched tonight.",
        "Your yes is all it needs, and it's forwarded at once.",
        "Once you say go, they are being routed.",
        "As soon as you tap yes it is dispatched.",
        "On your go the fix is routed to a session.",
        "The fix is ready to be routed after your answer, and it's dispatched when you reply.",
    ] {
        assert!(dispatch_claim(t).is_none(), "an offer, not a claim: {t}");
        assert!(dispatch_claim_with(t, true).is_none(), "an offer, not a claim (weak): {t}");
    }
}

#[test]
fn real_claims_are_still_claims() {
    for t in [
        "All routed and running.",
        "The fix is routed.",
        "Your \"yes go\" is forwarded; it finishes the work.",
        "I asked the lead. The fix is routed to it, and the items are being dispatched now.",
        "Done with the report. The three items are dispatched.",
        "You said yes. They have been forwarded to a fix session.",
    ] {
        assert!(dispatch_claim(t).is_some(), "a claim: {t}");
    }
    // a condition word in a parenthesis is no condition on the claim after it (#6831: "…briefs that stop
    // before shipping), … a short pitch deck … is being written for you")
    assert!(dispatch_claim_with("Three fixers are on the causes (doubled replies, briefs that stop before shipping), and a pitch deck is being written for you.", true).is_some());
    // the claim sentence is cut at its own edges, not 100 chars before the match
    let hit = dispatch_claim("A yes and it's dispatched. The fix is routed.").unwrap();
    assert_eq!(hit, "The fix is routed.", "only the claim sentence: {hit}");
    // a conditional sentence next to a claim does not hide it
    assert!(dispatch_claim(&format!("{OFFER_7732} The first one is routed.")).is_some());
}

#[test]
fn every_retry_note_says_it_is_the_brains() {
    assert!(NOT_FROM_USER.contains("from the brain, not the user") && NOT_FROM_USER.contains("no \"correction\"") && NOT_FROM_USER.contains("no apology"));
    let owed = claims::OwedStart { title: "Pitch".into(), refusal: "session limit reached (limit 24)".into() };
    for (name, t) in [
        ("claim", claims::retry_text(Some("Lane dispatched → Vanta"), &[])),
        ("link", claims::retry_text(None, &["/api/artifact/x.html".into()])),
        ("both", claims::retry_text(Some("Lane dispatched → Vanta"), &["/api/artifact/x.html".into()])),
        ("owed", claims::owed_retry_text(&[owed])),
        ("done", claims::done_retry_text("X is done", "X lead", "working")),
        ("closed", claims::closed_retry_text("X is closed", "X lead", "done")),
    ] {
        assert!(t.contains(NOT_FROM_USER), "{name}: {t}");
        assert!(t.starts_with("(Checked before it reaches the user") && t.ends_with(')'), "{name}: {t}");
    }
    // the claim note tells a conditional line what to do
    assert!(claims::retry_text(Some("x"), &[]).contains("after the user's yes"));
}

#[test]
fn the_source_has_one_copy_of_the_sentence() {
    // no retry path carries its own wording of it: the const is the only place the sentence is written
    for (f, src) in [("claims.rs", include_str!("claims.rs")), ("main.rs", include_str!("main.rs")), ("tree.rs", include_str!("tree.rs"))] {
        assert_eq!(src.matches("This note is from the brain, not the user").count(), if f == "claims.rs" { 1 } else { 0 }, "{f}");
    }
}
