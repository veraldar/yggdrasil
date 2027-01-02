//! Evaluation of 01-02, route items R0102-10, R0102-16 and R0102-18: MAIN gave its own yes to a question its session's card
//! showed no more, words the owner never wrote were kept as a fact of his, and a bug report of his was read as a question.
//! Each test is red on 71a1ceae. The repo is public: all sentences are made up and keep the shape.

use serde_json::json;

use super::ask_turn_tests::{done, got, he_says, send_to, world as ask_world};
use super::review_0101_tests::{card, to_kid, told_him, world};
use super::*;
use crate::ask_turn::{Kind, kind};

const MIN: u64 = 60_000;
const KEYS: &str = "While reading the shop's book, one helper wrote two door keys into the log: the baker's key and the key the shops share. Shall the lock lead replace both on the next round? I suggest yes.";

/// The lead asked `KEYS` and it was put to the owner; then a report of the lead's that asked nothing took it off the card,
/// where `shows` stands now.
fn hidden(tag: &str, shows: &str, record: &[(&str, &str)]) -> AppState {
    let at = now_ms() - 180 * MIN;
    let card = json!({ "status": "working", "needs": shows, "needs_at": at, "updated": at, "put": { "at": at, "needs": [KEYS] } });
    let st = world(tag, card, record, &[]);
    with_session(&st, "kid", |s| s.messages = vec![told_him(&format!("QUESTION: {KEYS}"), at - MIN), told_him("The oven is clean.", at + MIN)]);
    st
}

/// MAIN's own yes to a question that is with the owner is refused whether the card shows it or not; a go to other work, and
/// his own yes, pass.
#[tokio::test]
async fn r0102_10_mains_own_yes_to_a_question_the_card_shows_no_more() {
    for shows in ["", WAKE_BUDGET_NEEDS] {
        for own in [
            "On the lock lead's question: \"Shall the lock lead replace both on the next round?\" — my answer: yes, go ahead. The risk is small.",
            "Your question, word for word: \"Shall the lock lead replace both on the next round?\" — the answer is yes. Carry on.",
            "The ovens come first. On the two keys: yes, the lock lead may replace them.",
            "You asked about the baker's key. Yes, go ahead.",
            "Yes, go ahead.",
        ] {
            let st = hidden("oy-10", shows, &[("main", KEYS)]);
            let out = to_kid(&st, own);
            assert!(!out.ok && out.output.starts_with(OWN_YES_REFUSED) && out.output.contains("two door keys"), "{shows:?} {own}: {}", out.output);
            done(st);
        }
        for other in ["On the flour sacks: go ahead and throw the old ones away. Then sweep the yard.", "Yes, the bread looks fine. Bake ten more of it.", "Tidy the yard."] {
            let st = hidden("oy-10b", shows, &[("main", KEYS)]);
            let out = to_kid(&st, other);
            assert!(out.ok, "{shows:?} {other}: {}", out.output);
            done(st);
        }
        let st = hidden("oy-10c", shows, &[("main", KEYS), ("his", "yes replace both keys")]);
        let out = to_kid(&st, "The owner's answer, word for word: \"yes replace both keys\" — go ahead.");
        assert!(out.ok && card(&st)["put"].is_null(), "{}", out.output);
        done(st);
    }
}

/// Words put on the owner in a fact are checked whatever stands between his name and the quote: a page's name, a bracket.
#[tokio::test]
async fn r0102_16_a_bracket_or_a_dot_hides_no_invented_quote() {
    let st = world("oy-16", json!({}), &[("his", "the night lamp can stay on till ten")], &[]);
    let told = |fact: &str| remember_misquote_refusal(&st, "main", &json!({ "fact": fact }));
    for before in [
        "Owner's words, 01-02 01:39 (night-lamp.html follow-up, after the 09:41 answer on the plan of the shop)",
        "Owner's words on night-lamp.html, in version 1.2",
        "Owner's words (on the plan of the shop, the lamp, the oven, the yard, the sign and the cellar door)",
        "The night lamp (owner, in his own words)",
    ] {
        let no = told(&format!("{before}: \"the lamp is on by default\" — the lamp is on by default.")).unwrap_or_else(|| panic!("kept: {before}"));
        assert!(no.starts_with(MISQUOTED_IN_FACT), "{no}");
    }
    // his real words pass, and so do words that are nobody's or stand in another sentence than his name
    for ok in [
        "Owner's words (night-lamp.html, on the plan of the shop, the lamp and the cellar door): \"the night lamp can stay on till ten\"",
        "The owner asked for a page. The sign says \"fresh bread every day\".",
        "The owner asked for 1) a page\n2) a sign: \"fresh bread every day\"",
    ] {
        assert!(told(ok).is_none(), "{ok}: {:?}", told(ok));
    }
    done(st);
}

/// "I tapped it, nothing happens?" reports a fault: it is passed on with work, "?" or not. What he asks stays a question.
#[tokio::test]
async fn r0102_18_nothing_happens_is_a_bug_report() {
    for (his, is) in [
        ("📷 image 1 I tappd on \"bake\" nothing happens?", Kind::Statement),
        ("I press the bell and it does nothing?", Kind::Statement),
        ("what if nothing happens when I tap it?", Kind::Question),
        ("what should the sign say if nothing happens?", Kind::Question),
        ("what does nothing mean on the sign?", Kind::Question),
        ("why is the oven off?", Kind::Question),
    ] {
        assert_eq!(kind(his), is, "{his}");
    }
    let said = "I tappd on \"bake\" nothing happens?";
    let st = ask_world("oy-18");
    he_says(&st, "main", said);
    let out = send_to(&st, "settings", "The owner's words, word for word: \"I tappd on 'bake' nothing happens?\" — find out what the key does on that tap, and repair it.").await;
    assert!(got(&st, "settings").is_some() && out.ok, "{}", out.output);
    done(st);
}
