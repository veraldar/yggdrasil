//! The third reading of fix/questions-1231 (01-01): a page answer he changed still counted, his numbers on the brain's own line
//! with two questions counted for nothing, a page's link turned "ok" into no answer, and a question that only a roll-up named
//! passed for put to him. Each test is red on ef5ed781. And whenever a quote is refused although he has answered, the
//! refusal names one that goes through: every test that refuses sends that one. The repo is public: all sentences are made up.

use serde_json::{Value, json};

use super::ask_turn_tests::done;
use super::review_0101_tests::{HOUR, LOCK, MIN, SHOP, asked, card, settles, to_kid, told_him, world};
use super::tests::sess;
use super::*;

pub(super) const PAGE: &str = "Comments on /api/artifact/shop.html\n\n";

/// What the refusal tells MAIN to send, as it stands.
pub(super) fn told_to_send(output: &str) -> Option<String> {
    output.split_once("they go through just like this: ").map(|(_, q)| if q.starts_with('"') { q.split('"').nth(1).map(|w| format!("\"{w}\"")).unwrap() } else { q.lines().next().unwrap().to_string() })
}

/// MAIN sends `quote` as his answer and is refused; the refusal holds each of `says`; what it tells MAIN to send is `right`,
/// and that closes the question.
fn refused(st: &AppState, quote: &str, says: &[&str], right: Option<&str>) {
    let out = to_kid(st, &format!("The owner's answer, word for word: \"{quote}\""));
    assert!(!out.ok && card(st)["needs"] != "", "{quote}: {}", out.output);
    for s in says {
        assert!(out.output.contains(s), "{quote}: no {s:?} in {}", out.output);
    }
    let told = told_to_send(&out.output);
    assert_eq!(told.as_deref(), right, "{quote}: {}", out.output);
    if let Some(told) = told {
        let out = to_kid(st, &format!("The owner's answer, word for word:\n{told}"));
        assert!(out.ok && card(st)["needs"] == "", "{told}: {}", out.output);
    }
}

/// A: the last answer he gave to a point of a page is his answer to it.
#[tokio::test]
async fn second_review_a_changed_point_is_the_answer() {
    let page = |t: &str| format!("{PAGE}{t}");
    for first in ["", "Point 1: no\n\nPoint 2: later\n\n"] {
        for (was, now) in [("yes", "no"), ("yes", "yes, except sundays"), ("no", "yes")] {
            let st = world("rvb-a", asked(LOCK), &[("his", &page(&format!("{first}Point 3: {was}"))), ("his", &page(&format!("Point 3 (changed): {now}")))], SHOP);
            refused(&st, &format!("Point 3: {was}"), &["changed his answer", &format!("Point 3: {now}")], Some(&format!("\"Point 3: {now}\"")));
            done(st);
        }
    }
    // taken back, and nothing said in its place: no words of his settle it
    let st = world("rvb-a2", asked(LOCK), &[("his", &page("Point 3: yes")), ("his", &page("Point 3 (changed): later"))], SHOP);
    refused(&st, "Point 3: yes", &["changed his answer", "Point 3: later"], None);
    done(st);
    // another point, the same answer once more, changed there and back, and the same point of another root's page
    for then in [page("Point 1 (changed): yes"), page("Point 3 (changed): Yes."), "Comments on /roots/attic/api/artifact/shop.html\n\nPoint 3: no".to_string()] {
        let st = world("rvb-a3", asked(LOCK), &[("his", &page("Point 3: yes")), ("his", &then)], SHOP);
        assert!(settles(&st, "Point 3: yes"), "{then}");
        done(st);
    }
    let st = world("rvb-a4", asked(LOCK), &[("his", &page("Point 3: yes")), ("his", &page("Point 3 (changed): no")), ("his", &page("Point 3 (changed): yes"))], SHOP);
    assert!(settles(&st, "Point 3: yes"));
    done(st);
}

const SIGN: &str = "Shall the front sign be painted red? I suggest no.";

/// A session that asked two things at once, as its report leaves it on the card, and the line the brain writes for it.
fn two() -> (Value, String) {
    let mut card = asked(&format!("{LOCK} QUESTION: {SIGN}"));
    card["ask"] = json!([LOCK, SIGN]);
    let line = crate::door_asks::ask_line(&[json!({ "title": "Shop keys lead", "needs": card["needs"], "ask": card["ask"] })]);
    (card, line)
}

/// B: his numbers answer the questions the brain numbered in its one line.
#[tokio::test]
async fn second_review_b_numbers_answer_the_brains_own_line() {
    let (both, line) = two();
    assert!(line.contains("**: 1) May I") && line.contains(" 2) Shall the") && !line.contains('\n'), "{line}");
    // (also with a list of news above it)
    for put in [line.clone(), format!("1. The ovens are clean.\n2. The sign hangs.\n\n{line}")] {
        for wrote in ["1 yes 2 no", "1 yes, 2 yes", "1. yes 2. no", "1 go 2 no thanks", "yes to 1, no to 2"] {
            let st = world("rvb-b", both.clone(), &[("main", &put), ("his", wrote)], &[]);
            assert!(settles(&st, wrote), "{wrote}");
            done(st);
        }
    }
    // one of the two: it goes out, the other stays his, and MAIN hears what he said to that
    for (one, other, left) in [("1 yes", "2 no", SIGN), ("2 no", "1 yes", LOCK)] {
        let st = world("rvb-b2", both.clone(), &[("main", &line), ("his", "1 yes 2 no")], &[]);
        let out = to_kid(&st, &format!("The owner's answer, word for word: \"{one}\""));
        assert!(out.ok && out.output.contains("this one stays open"), "{one}: {}", out.output);
        assert_eq!((card(&st)["needs"].as_str(), card(&st)["asked_at"].is_u64()), (Some(left), true), "{one}");
        assert_eq!(told_to_send(&out.output), Some(format!("\"{other}\"")), "{}", out.output);
        assert!(settles(&st, other), "{other}");
        done(st);
    }
    // he answered one of them only
    let st = world("rvb-b3", both.clone(), &[("main", &line), ("his", "1 yes")], &[]);
    let out = to_kid(&st, "The owner's answer, word for word: \"1 yes\"");
    assert!(out.ok && card(&st)["needs"] == SIGN && told_to_send(&out.output).is_none(), "{}", out.output);
    done(st);
    // each answer stays with its own number: one question of the line is this session's, and the other's answer is not for it
    for (quote, right) in [("2 no", None), ("1 yes", Some(()))] {
        let st = world("rvb-b4", asked(LOCK), &[("main", &line), ("his", "1 yes 2 no")], &[]);
        match right {
            None => refused(&st, quote, &["item 2"], Some("\"1 yes\"")),
            Some(()) => assert!(settles(&st, quote)),
        }
        done(st);
    }
    // two choices inside one question are no list, and two lists that both ask leave his number open
    let lamp = "Which lamp: 1) brass or 2) steel? I suggest 1.";
    assert!(items_in_line(&format!("Waiting on you — **Shop keys lead**: {lamp}")).is_empty());
    let st = world("rvb-b5", asked(LOCK), &[("main", &format!("1. Label every drawer?\n2. Show the prices?\n\n{line}")), ("his", "1 yes 2 no")], &[]);
    refused(&st, "1 yes", &[], None);
    done(st);
}

/// C: one short word on a page reads the same with its link and without it, and the link says what it answers.
#[tokio::test]
async fn second_review_c_the_link_says_which_question_a_word_answers() {
    let link = "https://home.example:8447/api/artifact/night-lock.html";
    let named = format!("Is the night lock plan right ({link})? I suggest yes.");
    let linked = format!("{LOCK}\n\nThe plan: [night lock](/api/artifact/night-lock.html)");
    let news = "The oven lead is done.";
    for word in ["ok", "no", "go", "good", "approved", "yes"] {
        for (q, put, between) in [(LOCK, LOCK, None), (&named, &named, None), (LOCK, &linked, None), (&named, &named, Some(news)), (LOCK, &linked, Some(news))] {
            for quote in [word.to_string(), format!("{link} {word}")] {
                let wrote = format!("{link} {word}");
                let record: Vec<(&str, &str)> = [Some(("main", put)), between.map(|n| ("main", n)), Some(("his", wrote.as_str()))].into_iter().flatten().collect();
                let st = world("rvb-c", asked(q), &record, &[]);
                assert!(settles(&st, &quote), "{put} / {between:?} / {quote}");
                done(st);
            }
        }
    }
    // a word on the page of something else, and a remark on a page nobody asked about
    for (asks, put, wrote) in [
        (named.as_str(), named.as_str(), "https://home.example:8447/api/artifact/oven.html ok"),
        (LOCK, "May I print the oven plan? [oven](/api/artifact/oven.html)", "https://home.example:8447/api/artifact/oven.html ok"),
        (LOCK, LOCK, "https://home.example:8447/api/artifact/oven.html and the night in full screen"),
    ] {
        let st = world("rvb-c2", asked(asks), &[("main", LOCK), ("main", put), ("his", wrote)], &[]);
        refused(&st, wrote, &[], None);
        refused(&st, wrote.split_once(' ').unwrap().1, &[], None);
        done(st);
    }
    // two open questions about that page: "ok" says to neither which, and his words that name one go through
    let other = "Shall the night lock plan get a second sheet? I suggest yes.";
    let wrote = format!("{link} ok");
    for (then, right) in [(None, None), (Some("yes, the plan for the night lock is right"), Some("\"yes, the plan for the night lock is right\""))] {
        let mut record = vec![("main", named.as_str()), ("main", "The plan has one sheet: shall the night lock plan get a second sheet? I suggest yes. Is the night lock plan right? [plan](/api/artifact/night-lock.html)"), ("his", wrote.as_str())];
        record.extend(then.map(|t| ("his", t)));
        let st = world("rvb-c3", asked(&named), &record, &[]);
        let (id, mut s) = sess("kid2", "Paper lead", Some("main"), asked(other));
        s.info["agent"] = json!("lead");
        st.sessions.lock().unwrap().insert(id, s);
        refused(&st, &wrote, &["two open questions", "second sheet"], right);
        done(st);
    }
}

/// A question that only a roll-up named, in the record of a wake whose reply left it out, was not put to him.
#[test]
fn second_review_a_roll_up_puts_no_question_to_him() {
    let at = now_ms() - HOUR;
    let report = json!({ "id": "e1", "needs": LOCK });
    let mut wake = crate::make_message("main", "user", vec![text_part("[inbox] …")]);
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "wake": true, "events": ["e1"] });
    let mut reply = told_him("The ovens are clean.", at);
    reply["info"]["parentID"] = wake["info"]["id"].clone();
    let mut named = told_him(&format!("Open: {LOCK}"), at + MIN);
    let unsaid = |last: &Value| crate::door_asks::carried_unsaid(&[wake.clone(), reply.clone(), last.clone()], &report);
    assert!(!unsaid(&named), "a reply of MAIN's that asks it");
    named["info"]["summary"] = json!(true);
    assert!(unsaid(&named), "a roll-up that names it");
}

/// The words MAIN sends, and whether the lead's question is closed by them.
fn sent(st: &AppState, message: &str) -> (bool, String) {
    let out = to_kid(st, message);
    assert_eq!(out.ok, card(st)["needs"] == "", "{message}: {}", out.output);
    (out.ok, out.output)
}

/// D: a message of his that opens with MAIN's own words, quoted whole, is a whole quote, in any marks.
#[tokio::test]
async fn second_review_d_a_reply_that_quotes_main_is_quoted_whole() {
    let cited = "May I turn on the night lock for the flour store's back door?";
    for own in ["yes", "yes, but only at night", "the lock should go on at the back door"] {
        let wrote = format!("\"{cited}\" {own}");
        for quote in [format!("“{wrote}”"), format!("\"{wrote}\""), format!("\"“{cited}” {own}\""), format!("\n> {wrote}"), format!("\"{own}\"")] {
            let st = world("rvb-d", asked(LOCK), &[("main", LOCK), ("his", &wrote)], &[]);
            let (ok, out) = sent(&st, &format!("The owner's answer, word for word: {quote}"));
            assert!(ok, "{quote}: {out}");
            done(st);
        }
    }
    // also when the marks stand inside his own sentence
    let wrote = "yes turn on the \"night\" lock at the back door";
    let st = world("rvb-d2", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
    assert!(sent(&st, &format!("The owner's answer, word for word: \"{wrote}\"")).0);
    done(st);
    // whole, and the words he quotes are another question: not this one's answer
    let other = "\"Shall the bakery lead close the old shop for the winter?\" yes";
    let st = world("rvb-d3", asked(LOCK), &[("main", LOCK), ("main", "Shall the bakery lead close the old shop for the winter?"), ("his", other)], &[]);
    assert!(!sent(&st, &format!("The owner's answer, word for word: “{other}”")).0);
    done(st);
}

/// E: "I donno" about something else takes nothing from the answer beside it.
#[tokio::test]
async fn second_review_e_a_doubt_about_something_else_puts_nothing_off() {
    for (wrote, ok) in [
        ("yes turn on the night lock, I donno about the lamp", true),
        ("yes turn on the night lock I donno about the lamp", true),
        ("looks right for the night lock at the back door, maybe a lamp too, donno what it costs", true),
        ("turn on the night lock at the back door (I don't know the price of the lamp)", true),
        ("I donno about the night lock", false),
        ("the night lock for the back door, I donno", false),
        ("yes, I donno", false),
        ("the sign is nice, I donno about the night lock at the back door", false),
        ("the night lock at the back door didn't start. I don't know why", false),
    ] {
        let st = world("rvb-e", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), ok, "{wrote}");
        done(st);
    }
    for (wrote, ok) in [("yes, donno about the lamp", true), ("I donno", false), ("donno, ask me later", false)] {
        let st = world("rvb-e2", asked(LOCK), &[("his", &format!("{PAGE}Point 3: {wrote}"))], SHOP);
        assert_eq!(settles(&st, &format!("Point 3: {wrote}")), ok, "{wrote}");
        done(st);
    }
}

/// F: a slip of the finger does not cut his answer loose from the question, in that one test.
#[tokio::test]
async fn second_review_f_a_typing_slip_still_ties() {
    for (wrote, ok) in [
        ("put it on, the nihgt one for the flour stroe", true),
        ("turn the nigth lock on at the flour store", true),
        ("put it on, the big one for the sugar shelf", false),
        // (four letters or less: "bake" is no slip for "back")
        ("put it on, the bake one with the dorr", false),
    ] {
        let st = world("rvb-f", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), ok, "{wrote}");
        done(st);
    }
    // a word that is only close to one of this question's ties no yes to another lead's question
    let st = world("rvb-f2", asked(LOCK), &[("main", LOCK), ("main", "May the baker sell floor mats in the stone hall?"), ("his", "yes")], &[]);
    assert!(!settles(&st, "yes"));
    done(st);
}

/// G: a question that names a page by its file name means the one address that ends in it.
#[tokio::test]
async fn second_review_g_a_bare_file_name_is_the_one_address_that_ends_in_it() {
    let ask = "Can I take old-menu.html off the site?";
    let his = "https://bakery.example/old-menu.html can go";
    let at = |record: &[(&str, &str)]| world("rvb-g", asked(ask), record, &[]);
    let st = at(&[("main", ask), ("his", his)]);
    assert!(settles(&st, his));
    done(st);
    for (wrote, why) in [("https://bakery.example/new-menu.html can go", "not about that question"), ("https://bakery.example/very-old-menu.html can go", "not about that question")] {
        let st = at(&[("main", ask), ("his", wrote)]);
        refused(&st, wrote, &[why, "ask once, short, with the choices"], None);
        done(st);
    }
    let st = at(&[("main", "The cellar has one too: https://cellar.example/old-menu.html"), ("main", ask), ("his", his)]);
    refused(&st, his, &["bakery.example/old-menu.html", "cellar.example/old-menu.html", "ask once, short, with the choices"], None);
    done(st);
}

/// The rule over all of it: no refusal asks for a quote that is refused as well. When none goes through it says so, and
/// tells MAIN to ask once; when he wrote nothing since, he is not asked again.
#[tokio::test]
async fn second_review_h_a_refusal_never_leads_in_a_circle() {
    let cited = "turn on the night lock for the flour store's back door";
    for wrote in [format!("\"{cited}\" could be nicest"), "all in the boxes also the big one".to_string(), "hmm the thing with the door".to_string()] {
        for quote in [wrote.replace('"', "'"), wrote.split_whitespace().skip(1).collect::<Vec<_>>().join(" ").replace('"', "")] {
            let st = world("rvb-h", asked(LOCK), &[("main", LOCK), ("his", &wrote)], &[]);
            let (ok, out) = sent(&st, &format!("The owner's answer, word for word: \"{quote}\""));
            assert!(!ok && !out.contains("quote the whole"), "{quote}: {out}");
            assert!(out.contains("their answer is unclear on this; ask once, short, with the choices"), "{quote}: {out}");
            done(st);
        }
    }
    // cut short, and the whole of it goes through: named, and no word of asking once more
    let wrote = "yes turn on the night lock except at the back door";
    let st = world("rvb-h2", asked(LOCK), &[("main", LOCK), ("his", wrote)], &[]);
    refused(&st, "yes turn on the night lock", &["a part of what he wrote"], Some(&format!("\"{wrote}\"")));
    done(st);
    // he answered, and added to it in the next message, which answers nothing by itself: both are named, and both together pass
    let (one, two) = ("yes turn on the night lock", "the night lock only at the back door of the flour store, hmm the lamp too");
    let st = world("rvb-h4", asked(LOCK), &[("main", LOCK), ("his", one), ("his", two)], &[]);
    let (ok, out) = sent(&st, &format!("The owner's answer, word for word: \"{one}\""));
    assert!(!ok && out.contains("he wrote more about it"), "{out}");
    let told = out.split_once("they go through just like this: ").unwrap_or_else(|| panic!("names none: {out}")).1;
    let told: Vec<&str> = told.split('"').skip(1).step_by(2).filter(|t| *t == one || *t == two).collect();
    assert!(!told.is_empty(), "{out}");
    let all = told.iter().map(|t| format!("\"{t}\"")).collect::<Vec<_>>().join("\n\n");
    assert!(sent(&st, &format!("The owner's answer, word for word:\n{all}")).0, "{all}");
    done(st);
    let st = world("rvb-h3", asked(LOCK), &[("main", LOCK)], &[]);
    let (ok, out) = sent(&st, "The owner's answer, word for word: \"yes\"");
    assert!(!ok && !out.contains("ask once"), "{out}");
    done(st);
}
