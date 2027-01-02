//! The last reading of fix/questions-1231 (01-01), each test red on ccde3420. A wrong yes got through: he had taken it back,
//! a word of the quote was not his, or the quote left his condition out. And plain answers ("sounds good", "yes to all") were
//! refused. Whatever is refused here names a quote that goes through, and the tests send that one. The repo is public: all
//! sentences are made up.

use super::ask_turn_tests::done;
use super::review_0101_tests::{LOCK, SHOP, asked, card, settles, to_kid, world};
use super::review_0101b_tests::{PAGE, told_to_send};
use super::*;

const SIGN: &str = "Shall the bakery lead paint the sign red?";

/// MAIN sends `quote` as his answer: refused, with each of `says` in the sentence; what that tells MAIN to send instead goes
/// through. `None`: none of his words can, and MAIN is told to ask once.
fn refused(st: &AppState, quote: &str, says: &[&str], passes: bool) {
    let out = to_kid(st, &format!("The owner's answer, word for word: \"{quote}\""));
    assert!(!out.ok && card(st)["needs"] != "", "{quote}: {}", out.output);
    for s in says {
        assert!(out.output.contains(s), "{quote}: no {s:?} in {}", out.output);
    }
    if !passes {
        return assert!(out.output.contains("ask once, short"), "{quote}: {}", out.output);
    }
    let told = told_to_send(&out.output).unwrap_or_else(|| panic!("{quote}: names no quote: {}", out.output));
    // (two messages of his: each in its quotes, an empty line between)
    let rest = out.output.split_once(&told).unwrap().1;
    let second = rest.strip_prefix("\n\n\"").and_then(|r| r.split_once('"')).map(|(t, _)| format!("\n\n\"{t}\"")).unwrap_or_default();
    let out = to_kid(st, &format!("The owner's answer, word for word:\n{told}{second}"));
    assert!(out.ok && card(st)["needs"] == "", "{quote} -> {told}{second}: {}", out.output);
}

/// 1a: a later message that takes his answer back wins over it.
#[tokio::test]
async fn third_review_a_what_he_took_back_is_no_answer() {
    for yes in ["yes", "yes turn on the night lock"] {
        for later in ["I changed my mind", "please dont", "better not", "rather not", "not anymore", "stop, wait", "leave it off please", "hm no, leave the lock off", "on second thought leave it off", "forget the lock"] {
            // right after it, and after a word of MAIN's that asks nothing else
            for between in [None, Some("It is on its way to the shop keys lead.")] {
                let mut record = vec![("main", LOCK), ("his", yes)];
                record.extend(between.map(|b| ("main", b)));
                record.push(("his", later));
                let st = world("rvc-a", asked(LOCK), &record, &[]);
                refused(&st, yes, &[later], true);
                done(st);
            }
        }
    }
    // other words of his between the two
    let st = world("rvc-a6", asked(LOCK), &[("main", LOCK), ("his", "yes turn on the night lock"), ("his", "how is the oven?"), ("main", "The oven is clean."), ("his", "better not")], &[]);
    refused(&st, "yes turn on the night lock", &["better not"], true);
    done(st);
    // the word is about something else: what MAIN asked in between, or a thing he names
    for (between, later) in [(SIGN, "no"), (SIGN, "please dont"), (SIGN, "better not"), (SIGN, "no, leave it")] {
        let st = world("rvc-a2", asked(LOCK), &[("main", LOCK), ("his", "yes turn on the night lock"), ("main", between), ("his", later)], &[]);
        assert!(settles(&st, "yes turn on the night lock"), "{later}");
        done(st);
    }
    for later in ["how is the oven?\nplease dont paint the sign", "the oven lead can stop now"] {
        let st = world("rvc-a3", asked(LOCK), &[("main", LOCK), ("his", "yes turn on the night lock"), ("his", later)], &[]);
        assert!(settles(&st, "yes turn on the night lock"), "{later}");
        done(st);
    }
    // "I changed my mind" is about what he had answered: not the question still open, but the one he answered last
    let st = world("rvc-a4", asked(LOCK), &[("main", LOCK), ("his", "yes"), ("main", SIGN), ("his", "I changed my mind")], &[]);
    refused(&st, "yes", &["I changed my mind"], true);
    done(st);
    let st = world("rvc-a5", asked(LOCK), &[("main", LOCK), ("his", "yes turn on the night lock"), ("main", SIGN), ("his", "yes"), ("his", "I changed my mind")], &[]);
    assert!(settles(&st, "yes turn on the night lock"));
    done(st);
}

/// 1a: the same number, or the same point of a page, answered again.
#[tokio::test]
async fn third_review_b_the_last_answer_to_a_number_counts() {
    let list = "1. Label every drawer?\n2. Turn on the night lock at the flour store?\n3. Paint the sign?";
    for later in ["2 no", "2. no", "no to 2", "2 not", "number 2: no, leave it"] {
        let st = world("rvc-b", asked(LOCK), &[("main", list), ("his", "1 yes 2 yes 3 yes"), ("main", "All three are on their way."), ("his", later)], &[]);
        refused(&st, "1 yes 2 yes 3 yes", &[later], true);
        done(st);
    }
    // another number, and a number that answers nothing
    for later in ["3 no", "give me 2 minutes", "2 lamps are broken"] {
        let st = world("rvc-b2", asked(LOCK), &[("main", list), ("his", "1 yes 2 yes 3 yes"), ("main", "All three are on their way."), ("his", later)], &[]);
        assert!(settles(&st, "1 yes 2 yes 3 yes"), "{later}");
        done(st);
    }
    let page = format!("{PAGE}Point 2: yes\n\nPoint 3: yes");
    for (later, ok) in [("point 3 no", false), ("no to point 3", false), ("point 2 no", true)] {
        let st = world("rvc-b3", asked(LOCK), &[("his", &page), ("his", later)], SHOP);
        let out = to_kid(&st, "The owner's answer, word for word: \"Point 3: yes\"");
        assert_eq!(out.ok, ok, "{later}: {}", out.output);
        assert!(ok || out.output.contains(later), "{later}: {}", out.output);
        done(st);
    }
}

/// 1b: every word of the quote is his; case, spaces, quote marks, dashes and end marks are free.
#[tokio::test]
async fn third_review_c_every_word_of_the_quote_is_his() {
    for (a, b) in [("maximize", "minimize"), ("activate", "deactivate"), ("increase", "decrease"), ("encrypted", "decrypted"), ("internal", "external"), ("this", "these"), ("lids", "kids")] {
        for (wrote, sent) in [(a, b), (b, a)] {
            let (wrote, sent) = (format!("yes, the night lock for the flour store, {wrote} the light"), format!("yes, the night lock for the flour store, {sent} the light"));
            let st = world("rvc-c", asked(LOCK), &[("main", LOCK), ("his", &wrote)], &[]);
            refused(&st, &sent, &[&wrote], true);
            done(st);
        }
    }
    // a slip MAIN corrected
    let st = world("rvc-c2", asked(LOCK), &[("main", LOCK), ("his", "yes turn on the nihgt lock at teh back door")], &[]);
    refused(&st, "yes turn on the night lock at the back door", &["\"yes turn on the nihgt lock at teh back door\""], true);
    done(st);
    for (wrote, sent) in [
        ("yes turn on the night lock at the back door", "Yes — turn on the night-lock, at the back door!"),
        ("yes, dont touch the night lock at the back door", "Yes, don't touch the night lock at the back door."),
        ("okturn on the night lock", "ok turn on the night lock"),
        ("yes the \"night\" lock at the back door", "yes the 'night' lock at the back door"),
    ] {
        let st = world("rvc-c3", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
        assert!(settles(&st, sent), "{wrote} / {sent}");
        done(st);
    }
}

/// 1c: a quote that leaves out his no, his condition or his time is not his answer; the whole message is.
#[tokio::test]
async fn third_review_d_a_condition_is_not_left_out() {
    for left in ["Please not today.", "After sunday.", "First clean the door.", "If the baker agrees.", "Wait for the key.", "Do it at 5.", "As soon as the baker leaves.", "In March.", "Only on sundays."] {
        for (wrote, sent) in [(format!("yes, turn on the night lock. {left}"), "yes, turn on the night lock."), (format!("yes, turn on the night lock. The sign is nice. {left}"), "yes, turn on the night lock.")] {
            let st = world("rvc-d", asked(LOCK), &[("main", LOCK), ("his", &wrote)], &[]);
            refused(&st, sent, &["he wrote more about it"], true);
            done(st);
        }
    }
    let st = world("rvc-d6", asked(LOCK), &[("main", LOCK), ("his", "yes, turn on the night lock. Can it wait until sunday?")], &[]);
    assert!(!settles(&st, "yes, turn on the night lock."));
    done(st);
    // "yes" and a condition, no word of the question in it: whole, it goes through
    for wrote in ["yes, tonight", "yes. Not today.", "yes but not before sunday"] {
        let st = world("rvc-d2", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
        refused(&st, "yes", &[], true);
        done(st);
    }
    // not when he wrote something else first: then it may be a yes to anything
    let st = world("rvc-d8", asked(LOCK), &[("main", LOCK), ("his", "what is the lamp for?"), ("his", "yes, tonight")], &[]);
    assert!(!settles(&st, "yes, tonight"));
    done(st);
    // what is left out holds none of them
    for more in ["The sign is nice.", "And, uh, then tell me how the oven is doing."] {
        let st = world("rvc-d3", asked(LOCK), &[("main", LOCK), ("his", &format!("yes, turn on the night lock. {more}"))], &[]);
        assert!(settles(&st, "yes, turn on the night lock."), "{more}");
        done(st);
    }
    let st = world("rvc-d7", asked(LOCK), &[("main", LOCK), ("his", "Yes, I think so. And how is the oven today?")], &[]);
    assert!(settles(&st, "Yes, I think so."));
    done(st);
    // each number, and each point of a page, is an answer of its own
    let st = world("rvc-d4", asked(LOCK), &[("main", "1. Label every drawer?\n2. Turn on the night lock at the flour store?"), ("his", "1 not today 2 yes")], &[]);
    assert!(settles(&st, "2 yes"));
    done(st);
    let st = world("rvc-d5", asked(LOCK), &[("his", &format!("{PAGE}Point 2: not today\n\nPoint 3: yes"))], SHOP);
    assert!(settles(&st, "Point 3: yes"));
    done(st);
}

/// 2: short answers in other words than "yes" and "ok" count as those do, for the question put last, and no further.
#[tokio::test]
async fn third_review_e_plain_answers_count_like_a_yes() {
    let bare = LOCK.split_once(" I suggest").unwrap().0;
    let other = "May the bakery lead paint the sign red?";
    for (wrote, suggested) in [
        ("sounds good", false), ("Sounds good!", false), ("let's do it", false), ("lets do it please", false), ("ok let's do it", false), ("do it", false), ("yes to all", false), ("all yes", false),
        ("as you suggest", true), ("yes, as you suggest", false), ("go with your suggestion", true),
    ] {
        for (ask, last, ok) in [(LOCK, None, true), (bare, None, !suggested), (LOCK, Some(other), false)] {
            let mut record = vec![("main", ask)];
            record.extend(last.map(|l| ("main", l)));
            record.push(("his", wrote));
            let st = world("rvc-e", asked(ask), &record, &[]);
            assert_eq!(settles(&st, wrote), ok, "{ask} / {last:?} / {wrote}");
            done(st);
        }
    }
    // to all he was asked in one message; "sounds good" says to which of them as little as "ok"
    let three = format!("Three things.\n\n1. {LOCK}\n2. {other}\n3. Shall every drawer get a label?");
    for (wrote, ok) in [("yes to all", true), ("all yes", true), ("sounds good", false)] {
        let st = world("rvc-e2", asked(LOCK), &[("main", &three), ("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), ok, "{wrote}");
        done(st);
        // the same words before the question was put
        let st = world("rvc-e3", asked(LOCK), &[("main", "1. May the bakery lead paint the sign red?\n2. Shall every drawer get a label?"), ("his", wrote)], &[]);
        assert!(!settles(&st, wrote), "{wrote}");
        done(st);
    }
}

const OVEN: &str = "https://home.example:8447/api/artifact/oven.html";
const PLAN: &str = "https://home.example:8447/api/artifact/night-lock.html";

/// H: a yes on one page is no answer to the question about another page, and a remark on a page nobody asked about is none for
/// one word it shares.
#[tokio::test]
async fn third_review_h_a_yes_on_another_page_is_not_this_ones() {
    let about = "Is the plan for the night lock at the back door right? I suggest yes.";
    // MAIN's line links the question's page; he writes on the other page of the same message
    let said = format!("Waiting on you — **Shop keys lead**: {about} [plan]({PLAN})\n\nAlso new: the back door of the oven, [oven]({OVEN})");
    for word in ["yes", "ok", "yes the back door", "yes but the door should be wider"] {
        let st = world("rvc-h", asked(about), &[("main", &said), ("his", &format!("{OVEN} {word}"))], &[]);
        assert!(!settles(&st, &format!("{OVEN} {word}")) && !settles(&st, word), "{word}");
        done(st);
    }
    for word in ["yes", "ok"] {
        let st = world("rvc-h2", asked(about), &[("main", &said), ("his", &format!("{PLAN} {word}"))], &[]);
        assert!(settles(&st, word), "{word}");
        done(st);
    }
    // the question itself names its page
    let named = format!("Is the night lock plan right ({PLAN})? I suggest yes.");
    let st = world("rvc-h3", asked(&named), &[("main", &named), ("his", &format!("{OVEN} yes"))], &[]);
    assert!(!settles(&st, &format!("{OVEN} yes")));
    done(st);
    // a page that no question is about
    for (word, ok) in [("yes but the door should be wider", false), ("yes, make the back wider", false), ("yes", true)] {
        let st = world("rvc-h4", asked(LOCK), &[("main", LOCK), ("his", &format!("{OVEN} {word}"))], &[]);
        assert_eq!(settles(&st, word), ok, "{word}");
        done(st);
    }
}

/// I: numbers in the words of MAIN's he quotes number no answer of his: one yes to all he was asked stays whole.
#[tokio::test]
async fn third_review_i_numbers_in_mains_words_split_nothing() {
    let mut both = asked(&format!("{LOCK} QUESTION: {SIGN}"));
    both["ask"] = json!([LOCK, SIGN]);
    let line = crate::door_asks::ask_line(&[json!({ "title": "Shop keys lead", "needs": both["needs"], "ask": both["ask"] })]);
    let plan = "The plan has 2 parts: the night lock goes on at 1 pm, and slice 2 is the sign.";
    let wrote = format!("\"{plan}\" just do the night lock, the sign stays as it is");
    for sent in [format!("\"{wrote}\""), format!("“{wrote}”"), format!("\n> {wrote}"), "\"just do the night lock, the sign stays as it is\"".to_string()] {
        let st = world("rvc-i", both.clone(), &[("main", &line), ("main", plan), ("his", &wrote)], &[]);
        let out = to_kid(&st, &format!("The owner's answer, word for word: {sent}"));
        assert!(out.ok && card(&st)["needs"] == "", "{sent}: {} / {}", out.output, card(&st)["needs"]);
        done(st);
    }
    // his own number still answers that one only
    let wrote = format!("\"{plan}\" 1 yes");
    let st = world("rvc-i2", both, &[("main", &line), ("main", plan), ("his", &wrote)], &[]);
    let out = to_kid(&st, "The owner's answer, word for word: \"1 yes\"");
    assert!(!out.ok || card(&st)["needs"] == SIGN, "{} / {}", out.output, card(&st)["needs"]);
    done(st);
}

/// J: a word MAIN uses is a word, no slip of his finger.
#[tokio::test]
async fn third_review_j_a_real_word_is_no_slip() {
    let ask = "May we build the night shelf for the baker? I suggest yes.";
    let news = "The right side of the shop is clean, and the small light is built in.";
    for (wrote, before, ok) in [
        ("she broke the light shelf", Some(news), false), ("they built a shelf in the cellar", Some(news), false),
        // no word of MAIN's: a slip
        ("put the nihgt shelf up", Some(news), true), ("put the nihgt shelf up", None, true), ("put the night shelf up", Some(news), true),
    ] {
        let mut record: Vec<(&str, &str)> = before.iter().map(|b| ("main", *b)).collect();
        record.extend([("main", ask), ("his", wrote)]);
        let st = world("rvc-j", asked(ask), &record, &[]);
        assert_eq!(settles(&st, wrote), ok, "{wrote} / {before:?}");
        done(st);
    }
}

/// K: one refusal, one instruction: ask once, or send the quote it names, or wait for him.
#[tokio::test]
async fn third_review_k_a_refusal_says_one_thing_to_do() {
    let says = |record: &[(&str, &str)], quote: &str| {
        let st = world("rvc-k", asked(LOCK), record, &[]);
        let out = to_kid(&st, &format!("The owner's answer, word for word: \"{quote}\""));
        assert!(!out.ok, "{quote}: {}", out.output);
        done(st);
        ["ask once, short", "they go through just like this:", "once they answer"].map(|s| out.output.contains(s)).to_vec().into_iter().chain([out.output.contains("don't ask again")]).collect::<Vec<bool>>()
    };
    // his words to this question, and unclear
    assert_eq!(says(&[("main", LOCK), ("his", "hmm the thing with the door")], "hmm the thing with the door"), [true, false, false, false]);
    // he answered: the quote that goes through
    assert_eq!(says(&[("main", LOCK), ("his", "yes turn on the night lock except at the back door")], "yes turn on the night lock"), [false, true, false, true]);
    // nothing of his since, and words of his about something else: wait
    assert_eq!(says(&[("his", "the oven is clean"), ("main", LOCK)], "yes"), [false, false, true, true]);
    assert_eq!(says(&[("main", LOCK), ("main", SIGN), ("his", "the letters on the big sign are small")], "the letters on the big sign are small"), [false, false, true, true]);
}

/// 1a: the same question answered again on a page.
#[tokio::test]
async fn third_review_l_a_page_answer_after_the_chat_wins() {
    for (later, ok) in [("Point 3: no", false), ("Point 2: no", true)] {
        let st = world("rvc-l", asked(LOCK), &[("main", LOCK), ("his", "yes"), ("his", &format!("{PAGE}{later}"))], SHOP);
        let out = to_kid(&st, "The owner's answer, word for word: \"yes\"");
        assert_eq!(out.ok, ok, "{later}: {}", out.output);
        done(st);
    }
}

/// The last three (red on a4d6ecd9): one word of his is not two, a question of his is no answer, and a slip keeps its first
/// letter.
#[tokio::test]
async fn third_review_m_one_word_is_not_two_and_a_question_is_no_answer() {
    // "mill" stands in two names of the question
    let mills = "Should either flour go live: mill-rye.gguf or mill-oat.gguf? I suggest yes.";
    for (ask, wrote, ok) in [
        (mills, "mill live?", false), (mills, "the mill is loud today", false),
        // two words of his, and a longer form of one
        (mills, "mill-rye goes live, the flour too", true), (LOCK, "she can turn on the night locks", true),
    ] {
        let st = world("rvc-m", asked(ask), &[("main", ask), ("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), ok, "{ask} / {wrote}");
        done(st);
    }
}

#[tokio::test]
async fn third_review_n_a_yes_that_asks_is_no_answer() {
    for (wrote, ok) in [("yes? which one do you mean. tell me first", false), ("yes but is it safe? tell me first", false), ("yes, tonight", true)] {
        let st = world("rvc-n", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), ok, "{wrote}");
        done(st);
    }
    // the "?" of a link is the app's, not his
    let st = world("rvc-n2", asked(LOCK), &[("main", &format!("{LOCK} [plan]({PLAN})")), ("his", &format!("{PLAN}?root=home yes, tonight"))], &[]);
    assert!(settles(&st, "yes, tonight"));
    done(st);
}

#[tokio::test]
async fn third_review_o_a_slip_keeps_its_first_letter() {
    // MAIN has not used the word "light": only its first letter tells it from "night"
    for (wrote, ok) in [("yes the store light is nice", false), ("she broke the light at the store", false), ("put on the nihgt one at the store", true), ("put on the nihgt one for the fluor", true)] {
        let st = world("rvc-o", asked(LOCK), &[("main", LOCK), ("main", "The oven is clean."), ("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), ok, "{wrote}");
        done(st);
    }
}
