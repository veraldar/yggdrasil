//! 12-19 R1219-16: the quote guard against a NUMBERED owner answer (#7741/#7742). Three words
//! found anywhere in "1 … 2 … 5 … 6 …" settled a send that never carried the item's own words
//! ("fable" became "the oracle (Codex)"); a quote of a numbered answer is one whole item of it.

use serde_json::json;

use super::tests::owner_msg;
use super::*;

/// #7741, the owner's numbered reply, as written (typos kept).
const OWNER_7741: &str = "1 not on the comupter unril mondey , do what sis bet I sqe 2026 was missing ? 2 ehy? 3 yes 4 still need to review not a prio 5 ok set reserash to claude code opus 5.5 if you what to update sys promp is it for all roles or for a role? 6 was not good enough if tommorow wenhave creadti we see if we set fable to do it.";
/// #7742, MAIN's relay to the Vanta lead: a paraphrase around three of the owner's words.
const MAIN_7742: &str = "Owner's verdict on the rebuilt happy: \"not good enough\". Owner's plan: when credits come back tomorrow, we try the next pass — with the oracle (Codex) if credits allow. Until then spend no Codex.";

fn owner() -> Vec<serde_json::Value> {
    vec![owner_msg(OWNER_7741, 5_000)]
}

#[test]
fn three_words_of_a_numbered_item_are_no_quote() {
    // the base accepted this ("not good enough" is 3 of his words, in a row, in item 6)
    assert!(!quotes_owner(&owner(), MAIN_7742, 1_000), "MAIN's #7742 quotes no item");
    // pooled words of two items are no quote either
    assert!(!quotes_owner(&owner(), "\"set research to claude code opus 5.5, not good enough, set fable\"", 1_000));
    assert!(!quotes_owner(&owner(), "The owner said \"if we set fable to do it\".", 1_000), "a tail of item 6 is not item 6");
}

#[test]
fn a_faithful_item_quote_is_still_a_quote() {
    // item 6, whole, with its number and without
    for q in [
        "\"6 was not good enough if tommorow wenhave creadti we see if we set fable to do it.\"",
        "The owner's word on Vanta: \"was not good enough if tommorow wenhave creadti we see if we set fable to do it\"",
        // typo fixes: 14 of 16 words still his, in order
        "\"was not good enough, if tomorrow wenhave creadti we see if we set fable to do it\"",
        // the [gloss] and the … cut are editorial marks
        "\"was not good enough [the rebuilt happy] if tommorow wenhave creadti we see if we set fable to do it\"",
    ] {
        assert!(quotes_owner(&owner(), q, 1_000), "{q}");
    }
    // item 5 as MAIN sent it to the eval lead, and the one-word item 3
    assert!(quotes_owner(&owner(), "\"5 ok set reserash to claude code opus 5.5 if you what to update sys promp is it for all roles or for a role?\"", 1_000));
    assert!(quotes_owner(&owner(), "Hydraziel: the user's answer \"yes\"", 1_000));
    // the whole message
    assert!(quotes_owner(&owner(), &format!("The owner's reply, word for word: \"{OWNER_7741}\""), 1_000));
    // an old message and a bare number are no quote
    assert!(!quotes_owner(&owner(), "\"was not good enough if tommorow wenhave creadti we see if we set fable to do it\"", 9_000));
    assert!(!quotes_owner(&owner(), "\"6\"", 1_000));
}

#[test]
fn numbering_is_read_from_the_order_of_the_numbers() {
    let words = plain_words(OWNER_7741);
    let items = numbered_items(&words).expect("a numbered answer");
    assert_eq!(items.len(), 6, "the 5 of \"opus 5.5\" is no item: {items:?}");
    assert_eq!(items[2], vec!["yes"]);
    assert_eq!(items[5][0], "was");
    // not numbered: one number, a number late in a sentence, no 1
    assert!(numbered_items("i want 2 things from you").is_none());
    assert!(numbered_items("yes go on with 1 and then 2 later").is_none());
    assert!(numbered_items("2 yes 3 no").is_none());
    // a message that runs "1 2 3" on in its middle is one
    assert!(numbered_items("my answers 1 yes 2 no 3 later").is_some());
}

#[test]
fn a_message_that_is_not_numbered_keeps_the_three_word_rule() {
    let plain = vec![owner_msg("yes, re-pin THOR tonight but keep the backup", 5_000)];
    assert!(quotes_owner(&plain, "The owner: \"re-pin THOR tonight\"", 1_000));
    assert!(quotes_owner(&[owner_msg("yes", 5_000)], "The owner said \"Yes\"", 1_000), "a short message, whole");
    assert!(!quotes_owner(&plain, "\"tonight\"", 1_000));
}
