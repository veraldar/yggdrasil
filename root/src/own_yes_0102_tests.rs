//! Evaluation of 01-02, route items R0102-10, R0102-16 and R0102-18: MAIN gave its own yes to a question its session's card
//! showed no more, words the owner never wrote were kept as a fact of his, and a bug report of his was read as a question.
//! Each test is red on 71a1ceae; the quote over several lines, the time before the bracket and the thing that does nothing, on b6b796e7.
//! The repo is public: all sentences are made up and keep the shape.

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

/// A yes of MAIN's that is a sentence of its own is to what the next sentence says. Red on 8c3837dd.
#[tokio::test]
async fn r0102_10_a_yes_that_stands_alone_is_to_the_next_sentence() {
    for shows in ["", WAKE_BUDGET_NEEDS] {
        let sends = |text: &str| {
            let st = hidden("oy-10n", shows, &[("main", KEYS), ("his", "yes the oven may stay on")]);
            let out = own_yes_refusal(&st, "main", "kid", text);
            done(st);
            out
        };
        for own in [
            "Approved. Replace the two door keys on the next round.",
            "The ovens come first. Yes, approved, go ahead. The lock lead replaces the baker's key tonight.",
            "Approved.\n\nDo: replace both door keys and report.",
        ] {
            assert!(sends(own).is_some_and(|no| no.starts_with(OWN_YES_REFUSED)), "{shows:?} {own}");
        }
        for other in [
            "Approved. Sweep the yard and throw the old flour sacks away.",
            "On the flour sacks: go ahead and throw the old ones away. Then tell the lock lead where the yard is swept.",
            "Go ahead. Sweep the yard; the two door keys stay as they are until the owner answers.",
            "Go ahead. The two door keys: that waits for the owner. Sweep the yard.",
            "The owner's words: \"yes the oven may stay on\". Leave it on, and sweep the yard.",
            "Go ahead. The old note said \"replace both door keys on the next round\", and that page is gone. Sweep the yard.",
        ] {
            assert!(sends(other).is_none(), "{shows:?} {other}: {:?}", sends(other));
        }
    }
}

/// His comments on a page, quoted over several lines, are his words and not MAIN's: a "Point 2: yes" among them is no yes of
/// MAIN's. Lines he did not write stay MAIN's own, and so does a yes outside the quote.
#[tokio::test]
async fn r0102_10_a_quote_of_his_over_several_lines_is_his() {
    let his = "Comments on /api/artifact/shop.html\n\nPoint 1 (changed): not before sunday\n\nPoint 2: yes\n\nPoint 3: yes the shops share the log\n\nPoint 4: after \"over\" or after the bell";
    let short = "1. yes the shops share the log\n2. no lamp\n3. ok";
    let after = "\nThis is about point 1. Do: move the ovens on Sunday.";
    let quotes = |t: &str| [format!("\u{201c}{t}\u{201d}"), format!("\"{t}\""), format!("\u{ab}{t}\u{bb}")];
    for shows in ["", KEYS] {
        let sends = |text: &str| {
            let st = hidden("oy-10m", shows, &[("main", KEYS), ("his", his), ("his", short)]);
            let out = own_yes_refusal(&st, "main", "kid", text);
            done(st);
            out
        };
        let real = [his, short, "Point 2: yes\nPoint 3: yes the shops share the log", "Point 1 (changed): not before sunday\n…\nPoint 3: yes the shops share the log"];
        for q in real.iter().flat_map(|t| quotes(t)) {
            let out = sends(&format!("The owner's comments on the page:\n{q}{after}"));
            assert!(out.is_none(), "{shows:?} {q}: {out:?}");
        }
        for made_up in ["Point 1 (changed): not before sunday\nYes, replace both door keys", "Point 2: yes\nyes, both door keys", "3. ok\n1. yes to both door keys"] {
            for q in quotes(made_up) {
                let out = sends(&format!("The owner's comments on the page:\n{q}{after}"));
                assert!(out.is_some(), "{shows:?} {q}");
            }
        }
        for own in [
            format!("The owner's comments on the page:\n\u{201c}{his}\u{201d}\nOn the two door keys: yes, replace both."),
            "The owner has not answered yet. Take my call: replace both door keys on the next round (your own suggestion, approved), then sweep the yard.".to_string(),
        ] {
            assert!(sends(&own).is_some_and(|no| no.starts_with(OWN_YES_REFUSED)), "{shows:?} {own}");
        }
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

/// The time of a sentence is not the time of a quote that stands in a bracket of it; a time in that bracket is, and so is one
/// given for his words right before the bracket, or before a quote that stands in no bracket.
#[tokio::test]
async fn r0102_16_a_time_before_the_bracket_is_not_the_quotes() {
    let st = world("oy-16t", json!({}), &[("his", "the night lamp can stay on till ten")], &[]);
    let at = st.sessions.lock().unwrap()["main"].messages.iter().find(|m| crate::asks::is_owner_turn(m)).unwrap()["info"]["time"]["created"].as_u64().unwrap();
    let clock = |ms: u64| crate::provider::local_time(ms)[11..16].to_string();
    // (20 minutes: no time zone is that far from another)
    let (right, wrong) = (clock(at), clock(at + 20 * MIN));
    let told = |fact: String| remember_misquote_refusal(&st, "main", &json!({ "fact": fact }));
    let said = "\"the night lamp can stay on till ten\"";
    for ok in [
        format!("{wrong}: owner RATIFIED the lamp rule in SHOP.md line 3 ({said}) — it holds for all rooms."),
        format!("{wrong}: owner RATIFIED the lamp rule (his words at {right}: {said})."),
        format!("Owner's words, {right}: {said}"),
    ] {
        assert!(told(ok.clone()).is_none(), "{ok}: {:?}", told(ok.clone()));
    }
    for bad in [
        format!("Owner's words, {wrong}: {said}"),
        format!("Owner's words (lamp page), {wrong}: {said}"),
        format!("The lamp rule holds (owner's words at {wrong}: {said})."),
        format!("Settled from the owner's {wrong} words ({said}): the lamp stays on."),
        format!("The owner wrote it at {wrong} CET ({said})."),
        format!("The lamp rule holds (owner's words: {said} ({wrong}))."),
    ] {
        assert!(told(bad.clone()).is_some_and(|no| no.starts_with(MISDATED_IN_FACT)), "{bad}");
    }
    done(st);
}

/// Only what he did counts: a question about a thing that does nothing, or about what to do then, is no report and no go.
#[tokio::test]
async fn r0102_18_a_question_about_a_thing_that_does_nothing_is_no_report() {
    for (his, is) in [
        ("when I press the bell nothing happens?", Kind::Statement),
        ("ok I turned the key twice and it does nothing?", Kind::Statement),
        ("why keep a switch that does nothing?", Kind::Question),
        ("is there a switch in the shop that does nothing?", Kind::Question),
        ("the bell on the left does nothing?", Kind::Question),
        ("what should I do when nothing happens?", Kind::Question),
        ("why would I keep the switch if it does nothing?", Kind::Question),
    ] {
        assert_eq!(kind(his), is, "{his}");
    }
    let st = ask_world("oy-18q");
    he_says(&st, "main", "why keep a switch that does nothing?");
    let out = send_to(&st, "settings", "The owner's words, word for word: \"why keep a switch that does nothing?\" — take the switch out and report the branch.").await;
    assert!(got(&st, "settings").is_none() && !out.ok, "{}", out.output);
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
