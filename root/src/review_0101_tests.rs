//! The second reading of R0101-21 … R0101-26 and R1231-14 … R1231-20 (01-01): what still counted as the owner's answer and was
//! not, and what made an open question disappear. One test per fault, each red on 5252c562. One rule for all of it: a quote
//! settles a question only when it is his own words on that very point, whole, given after the question was put, and not
//! used or taken back since. The repo is public: every sentence is made up.

use serde_json::{Value, json};

use super::ask_turn_tests::done;
use super::tests::{owner_msg, sess, tree_state};
use super::*;

pub(super) const MIN: u64 = 60_000;
pub(super) const HOUR: u64 = 60 * MIN;
pub(super) const LOCK: &str = "May I turn on the night lock for the flour store's back door? I suggest yes.";
const LAMP: &str = "Is this the lamp plan for the front window? I suggest yes.";

/// What one point of a page asks, by its name.
pub(super) type Points<'a> = &'a [(&'a str, &'a str)];
pub(super) const SHOP: Points = &[("1", "Shall every drawer get a label?"), ("2", "Shall the menu show the prices?"), ("3", "Shall we turn on the night lock at the flour store?")];

/// MAIN and one lead with `card`; `record` = MAIN's record, two hours ago and later: `(who, text)`, a minute apart.
pub(super) fn world(tag: &str, card: Value, record: &[(&str, &str)], page: Points) -> AppState {
    let st = tree_state(tag);
    let dir = st.data_dir.join("artifacts");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("shop.html"), page.iter().map(|(n, q)| format!("<section data-comment=\"{n}\"><b>{n}</b><p>{q}</p></section>")).collect::<String>()).unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    let (kid_id, mut kid) = sess("kid", "Shop keys lead", Some("main"), card);
    kid.info["agent"] = json!("lead");
    st.sessions.lock().unwrap().extend([(k, main), (kid_id, kid)]);
    for (n, (who, text)) in record.iter().enumerate() {
        let at = now_ms() - 2 * HOUR + n as u64 * MIN;
        let m = if *who == "his" { his(&st, text, at) } else { told_him(text, at) };
        with_session(&st, "main", |s| s.messages.push(m));
    }
    st
}

pub(super) fn his(st: &AppState, text: &str, at: u64) -> Value {
    let mut m = owner_msg(text, at);
    if let Some(p) = crate::points::asked(st, "main", text) {
        m["info"]["meta"]["points"] = p;
    }
    m
}

pub(super) fn told_him(text: &str, at: u64) -> Value {
    let mut m = crate::make_message("main", "assistant", vec![text_part(text)]);
    m["info"]["time"] = json!({ "created": at, "completed": at });
    m
}

/// The card of a session that asked `q` three hours ago, and was put to him then.
pub(super) fn asked(q: &str) -> Value {
    let at = now_ms() - 3 * HOUR;
    json!({ "status": "blocked", "needs": q, "needs_at": at, "asked_at": at, "updated": at, "put": { "at": at, "needs": [q] } })
}

pub(super) fn card(st: &AppState) -> Value {
    st.sessions.lock().unwrap()["kid"].info["card"].clone()
}

pub(super) fn to_kid(st: &AppState, message: &str) -> Out {
    send(st, "main", &json!({ "id": "kid", "message": message }))
}

/// MAIN passes `quote` on as his answer: is the lead's question settled by it? One that is not settled is refused.
pub(super) fn settles(st: &AppState, quote: &str) -> bool {
    let out = to_kid(st, &format!("The owner's answer, word for word: \"{quote}\""));
    let closed = card(st)["needs"] == "";
    assert_eq!(out.ok, closed, "{quote}: {}", out.output);
    closed
}

/// A report of the lead's, filed and carried to MAIN by a wake whose reply is `says`.
fn report(st: &AppState, needs: &str, body: &str) -> Value {
    let mut e = json!({ "id": crate::new_id("e"), "at": now_ms(), "from": "kid", "title": "Shop keys lead", "status": if needs.is_empty() { "done" } else { "blocked" }, "headline": "h", "summary": "s", "needs": needs, "relevance": if needs.is_empty() { "outcome" } else { "needs_you" }, "body": body, "delivered": false });
    take_back_question(st, "kid", &mut e);
    keep_owner_question(st, "kid", &mut e);
    write_card(st, "kid", &e);
    with_session(st, "main", |s| s.inbox.push(e.clone()));
    e
}

fn wake(st: &AppState, says: Option<&str>) -> Vec<Value> {
    std::thread::sleep(std::time::Duration::from_millis(3));
    let mut evs: Vec<Value> = with_session(st, "main", |s| {
        let new = s.inbox.iter_mut().filter(|e| e["delivered"] != true);
        new.map(|e| { e["delivered"] = json!(true); e.clone() }).collect()
    })
    .unwrap();
    mark_repeat_asks(st, "main", &mut evs);
    let puts = defer_put_stamps(st, &evs);
    let mut m = crate::make_message("main", "user", vec![text_part("[inbox] …")]);
    m["info"]["meta"] = json!({ "auto": true, "internal": true, "wake": true, "events": evs.iter().map(|e| e["id"].clone()).collect::<Vec<_>>(), "puts": puts });
    let id = m["info"]["id"].as_str().unwrap().to_string();
    with_session(st, "main", |s| s.messages.push(m));
    if let Some(says) = says {
        let mut r = told_him(says, now_ms());
        r["info"]["parentID"] = json!(id);
        with_session(st, "main", |s| s.messages.push(r));
        put_after_reply(st, "main", &id, says);
    }
    std::thread::sleep(std::time::Duration::from_millis(3));
    evs
}

/// Fault 1: a quote that turns his answer round is not his, in a long list of points and in a short one.
#[tokio::test]
async fn review_1_the_opposite_of_his_answer_is_not_his() {
    for (wrote, sent) in [("dont do it", "yes do it"), ("do not ship", "do ship"), ("please dont ship", "please ship"), ("not now please", "now please"), ("dont turn it on", "turn it on"), ("yes but not tonight", "yes but tonight"), ("leave it off", "leave it on")] {
        for list in [format!("Comments on /api/artifact/shop.html\n\nPoint 1: no\n\nPoint 2: later\n\nPoint 3: {wrote}"), format!("1 no 2 later 3 {wrote}")] {
            let st = world("rv-1", asked(LOCK), &[("main", "1. Label every drawer?\n2. Show the prices?\n3. Turn on the night lock at the flour store?"), ("his", &list)], SHOP);
            assert!(!settles(&st, &format!("Point 3: {sent}")), "{wrote} / {sent}");
            assert!(!settles(&st, &format!("3 {sent}")) && !owner_wrote(&st.sessions.lock().unwrap()["main"].messages, &format!("\"3 {sent}\""), 0), "{wrote} / {sent}");
            assert!(settles(&st, &format!("3 {wrote}")), "his own words: {wrote}");
            done(st);
        }
    }
    // a typo of his that MAIN fixed is no longer his word (ruling of 01-01: word for word, no list of pairs); as he wrote it, it is
    let st = world("rv-1b", asked(LOCK), &[("his", "Comments on /api/artifact/shop.html\n\nPoint 1: no\n\nPoint 3: yes turn it on tommorrow")], SHOP);
    assert!(!settles(&st, "Point 3: yes turn it on tomorrow"));
    assert!(settles(&st, "Point 3: yes turn it on tommorrow"));
    done(st);
}

/// Fault 2: "no to 1, yes to 2" gives no number the answer of the next one.
#[tokio::test]
async fn review_2_an_answer_before_its_number_is_read_with_that_number() {
    let list = "1. Turn on the night lock at the flour store?\n2. Label every drawer?\n3. Paint the sign?";
    for wrote in ["No to 1, yes to 2, yes to 3", "no for 1, yes for 2, yes for 3 please", "no 1, yes 2, yes 3"] {
        for quote in ["yes", "1 yes", "1, yes", "yes to 2"] {
            let st = world("rv-2", asked(LOCK), &[("main", list), ("his", wrote)], &[]);
            assert!(!settles(&st, quote), "{wrote}: {quote}");
            done(st);
        }
        let st = world("rv-2b", asked(LOCK), &[("main", list), ("his", wrote)], &[]);
        assert!(settles(&st, wrote), "whole, it says no to 1");
        done(st);
    }
    assert!(numbered_texts("No to 1, yes to 2, yes to 3").is_none());
    assert_eq!(numbered_texts("Number 1 yes. Number 2 no. Number 3 yes").unwrap(), ["yes.", "no.", "yes"]);
    assert_eq!(numbered_texts("for 1 yes, for 2 no, for 3 yes").unwrap(), ["yes,", "no,", "yes"]);
}

/// Fault 3: asked again, an earlier answer counts for the same words only, when it names them and he wrote nothing since.
#[tokio::test]
async fn review_3_an_old_yes_counts_only_for_what_it_was_given_to() {
    let again = |tag: &str, first: &str, then: &str, record: &[(&str, &str)]| {
        let st = world(tag, asked(first), record, &[]);
        report(&st, "", "The shop is clean.");
        with_session(&st, "kid", |s| s.info["card"]["needs"] = json!("")); // (the report that asked nothing closed it on the card)
        report(&st, then, "");
        assert_eq!(card(&st)["needs"], then);
        st
    };
    let yes = "yes, turn on the night lock";
    let st = again("rv-3", LOCK, LOCK, &[("his", yes)]);
    assert!(settles(&st, yes), "the same question, his answer names it");
    done(st);
    let st = again("rv-3b", LOCK, LOCK, &[("his", yes), ("his", "wait, leave the night lock off")]);
    assert!(!settles(&st, yes), "taken back");
    done(st);
    let st = again("rv-3c", LOCK, LOCK, &[("main", "Shall I close the bakery lead?"), ("his", "yes")]);
    assert!(!settles(&st, "yes"), "his yes was to something else");
    done(st);
    for other in ["May I turn off the night lock for the flour store's back door? I suggest yes.", "May I turn on the night lock for the flour store's front door? I suggest yes.", "May I turn on the night lock for the flour store's back door and sell the old one? I suggest yes."] {
        let st = again("rv-3d", LOCK, other, &[("his", yes)]);
        assert!(!settles(&st, yes), "{other}");
        done(st);
    }
    assert!(!same_question("Shall I delete the old menu page from the site?", "Shall I keep the old menu page on the site?"));
    assert!(same_question("Shall I delete the old menu page from the site?", "Shall I delete the old menu page from the site now, with its pictures?"));
    // never asked again: taken back, and a yes to another question, count as little
    for record in [&[("his", yes), ("his", "no wait")][..], &[("his", "yes, turn on the night lock. But not at the back door.")][..]] {
        let st = world("rv-3e", asked(LOCK), record, &[]);
        assert!(!settles(&st, yes), "{record:?}");
        done(st);
    }
    let st = world("rv-3f", asked(LOCK), &[("main", "Shall I close the bakery lead?"), ("his", "yes")], &[]);
    assert!(!settles(&st, "yes"));
    done(st);
    // two questions in one message: a bare yes says to neither which
    for (put, ok) in [("Two things. May I turn on the night lock for the flour store's back door? And shall the bakery lead be closed?", false), ("May I turn on the night lock for the flour store's back door? I suggest yes.", true)] {
        let st = world("rv-3h", asked(LOCK), &[("main", put), ("his", "yes")], &[]);
        assert_eq!(settles(&st, "yes"), ok, "{put}");
        done(st);
    }
    // a roll-up between the two is the brain's own note: what it asks was not put to him
    let st = world("rv-3i", asked(LOCK), &[("main", "May I turn on the night lock for the flour store's back door? I suggest yes."), ("main", "[This roll-up covers the morning.] Open: shall the bakery lead be closed?"), ("his", "yes")], &[]);
    assert!(!settles(&st, "yes"), "as a reply of MAIN's it is the last question");
    with_session(&st, "main", |s| s.messages[1]["info"]["summary"] = json!(true));
    assert!(settles(&st, "yes"), "as a roll-up it is not");
    done(st);
    // both of his messages, quoted, are his answer
    let st = world("rv-3g", asked(LOCK), &[("his", yes), ("his", "wait, leave the night lock off")], &[]);
    let out = to_kid(&st, "The owner's answer, word for word: \"yes, turn on the night lock\", then \"wait, leave the night lock off\"");
    assert!(out.ok && card(&st)["needs"] == "", "{}", out.output);
    done(st);
}

/// Fault 4: a yes that reached the session is used up, however many questions were settled after it.
#[tokio::test]
async fn review_4_a_used_yes_settles_nothing_again() {
    let st = world("rv-4", json!({}), &[], &[]);
    let (yes, lamp) = ("yes, turn on the night lock", "yes, that is the lamp plan");
    let ask = |q: &str| {
        report(&st, q, "");
        wake(&st, Some(&format!("Waiting on you: {q}"))).remove(0)
    };
    let says = |t: &str| {
        std::thread::sleep(std::time::Duration::from_millis(3));
        with_session(&st, "main", |s| s.messages.push(owner_msg(t, now_ms())));
        std::thread::sleep(std::time::Duration::from_millis(3));
    };
    ask(LOCK);
    says(yes);
    assert!(settles(&st, yes));
    ask(LAMP);
    says(lamp);
    assert!(settles(&st, lamp));
    std::thread::sleep(std::time::Duration::from_millis(3));
    let e = ask(LOCK);
    assert!(is_new_ask(&e) && e["asked_at"].is_null(), "a new question, put to him again: {e}");
    assert!(!settles(&st, yes), "used");
    says("yes, the night lock too, as last time");
    assert!(settles(&st, "yes, the night lock too, as last time"));
    done(st);
    // the question on the card is another one than the one he answered: that one is remembered
    let st = world("rv-4b", json!({ "status": "blocked", "needs": LAMP, "needs_at": now_ms() - HOUR, "put": { "at": now_ms() - 3 * HOUR, "needs": [LOCK] } }), &[("his", yes)], &[]);
    assert!(to_kid(&st, &format!("From the owner: \"{yes}\"")).ok);
    assert_eq!(card(&st)["needs"], LAMP);
    std::thread::sleep(std::time::Duration::from_millis(3));
    report(&st, LOCK, "");
    assert!(!settles(&st, yes), "used");
    done(st);
}

/// Fault 5: a point's answer is for the question closest to that point, whole, and never for a list in the chat.
#[tokio::test]
async fn review_5_an_answer_to_a_point_settles_that_point_only() {
    let doors: Points = &[("1", "Shall the night lock go on at the front door of the flour store?"), ("2", "Shall the night lock go on at the back door of the flour store?"), ("3", "Shall the sign at the door of the flour store be painted?")];
    let on = |points: &str| format!("Comments on /api/artifact/shop.html\n\n{points}");
    // alike points, on a page and in the chat; also when he answers only the other one
    let list: String = doors.iter().map(|(n, q)| format!("{n}. {q}\n")).collect();
    for (wrote, quote, right) in [(on("Point 1: yes\n\nPoint 2: no\n\nPoint 3: yes"), "Point 1: yes", false), (on("Point 1: yes\n\nPoint 2: no\n\nPoint 3: yes"), "Point 2: no", true), (on("Point 1: yes"), "Point 1: yes", false), (on("Point 2: yes"), "Point 2: yes", true), ("1 yes 2 no 3 yes".into(), "1 yes", false), ("1 yes 2 no 3 yes".into(), "2 no", true), ("1 yes 2 no 3 yes".into(), "yes", false)] {
        let st = world("rv-5", asked(LOCK), &[("main", &list), ("his", &wrote)], doors);
        assert_eq!(settles(&st, quote), right, "{wrote}: {quote}");
        done(st);
    }
    // a page that cannot be read: its point 2 is not item 2 of the list in the chat
    for page in ["gone.html", "shop.html?root=sigyn"] {
        let wrote = on("Point 1: no\n\nPoint 2: yes\n\nPoint 3: no").replace("shop.html", page);
        let st = world("rv-5b", asked(LOCK), &[("main", "1. Label every drawer?\n2. Turn on the night lock at the flour store?\n3. Paint the sign?"), ("his", &wrote)], &[("1", "Larger letters?"), ("2", "A red frame?"), ("3", "A round sign?")]);
        assert!(!settles(&st, "Point 2: yes"), "{page}");
        done(st);
    }
    // a point cut short of its "except", alone in its message, with a letter, or in the chat
    for (wrote, cut) in [(on("Point 3: yes, except the back door"), "Point 3: yes"), (on("Point 3: yes? no, leave it"), "Point 3: yes"), ("yes turn on the night lock except at the back door".into(), "yes turn on the night lock")] {
        let st = world("rv-5c", asked(LOCK), &[("his", &wrote)], SHOP);
        assert!(!settles(&st, cut), "{wrote}");
        let whole = wrote.rsplit("\n\n").next().unwrap();
        assert!(settles(&st, whole), "{whole}");
        done(st);
    }
    // sent without calling it an answer, the send goes out, the question stays, and MAIN hears what to quote
    let st = world("rv-5g", asked(LOCK), &[("his", "yes turn on the night lock except at the back door")], SHOP);
    let out = to_kid(&st, "From the owner: \"yes turn on the night lock\"");
    assert!(out.ok && card(&st)["needs"] == LOCK && out.output.contains("quote the whole sentence"), "{}", out.output);
    done(st);
    let lettered: Points = &[("A1", "Shall we turn on the night lock at the flour store?"), ("A2", "Shall every drawer get a label?")];
    let st = world("rv-5d", asked(LOCK), &[("his", &on("Point A1: yes but not before sunday\n\nPoint A2: yes"))], lettered);
    assert!(!settles(&st, "Point A1: yes") && !settles(&st, "Point A2: yes") && settles(&st, "Point A1: yes but not before sunday"));
    done(st);
    // no answer at all
    for nothing in ["why?", "I donno", "later", "what does it cost"] {
        for (wrote, quote) in [(on(&format!("Point 1: no\n\nPoint 2: no\n\nPoint 3: {nothing}")), format!("Point 3: {nothing}")), (format!("1 no 2 no 3 {nothing}"), format!("3 {nothing}"))] {
            let st = world("rv-5e", asked(LOCK), &[("main", "1. Label every drawer?\n2. Show the prices?\n3. Turn on the night lock at the flour store?"), ("his", &wrote)], SHOP);
            assert!(!settles(&st, &quote), "{wrote}");
            done(st);
        }
    }
    // the app's "(changed)", quoted as it stands or left out, in a list and alone
    for wrote in [on("Point 1: no\n\nPoint 2: no\n\nPoint 3 (changed): yes"), on("Point 3 (changed): yes")] {
        for quote in ["Point 3 (changed): yes", "Point 3: yes"] {
            let st = world("rv-5f", asked(LOCK), &[("his", &wrote)], SHOP);
            assert!(settles(&st, quote), "{wrote}: {quote}");
            done(st);
        }
    }
}

/// Fault 6: an answer about a page is for the question that asks whether that page goes, its address the same.
#[tokio::test]
async fn review_6_an_answer_about_a_page_settles_the_question_about_that_page() {
    const MENU: &str = "May I take https://bakery.example/old-menu.html off the site? It shows the door code.";
    const PLAN: &str = "May I start the second shop on Monday? The plan is at https://bakery.example/plan.html. I suggest yes.";
    for (q, wrote, right) in [
        (MENU, "https://bakery.example/old-menu.html can go", true),
        (MENU, "https://cellar.example/old-menu.html can go", false),
        (MENU, "https://bakery.example/old-menu.html thank you", false),
        (MENU, "old-menu.html the letters are too small", false),
        (PLAN, "https://bakery.example/plan.html looks good", false),
        (PLAN, "https://bakery.example/plan.html thank you", false),
        (PLAN, "https://bakery.example/plan.html can be removed", false),
        ("Shall I add last season's prices to https://bakery.example/old-menu.html?", "https://bakery.example/old-menu.html can go", false),
        ("May I keep https://x.example/a.html and delete https://x.example/b.html?", "https://x.example/a.html can go", false),
        ("May I take /roots/a/api/artifact/notes.html down?", "/roots/b/api/artifact/notes.html can go", false),
        ("May I take /api/artifact/notes.html down?", "https://home.example:8447/api/artifact/notes.html can go", true),
        (MENU, "https://bakery.example/old-menu.html must stay", true),
    ] {
        let st = world("rv-6", asked(q), &[("his", wrote)], &[]);
        assert_eq!(settles(&st, wrote), right, "{q} / {wrote}");
        done(st);
    }
}

/// Fault 7: a question closes by itself only when the session states it of that question, and MAIN is told.
#[test]
fn review_7_a_side_remark_closes_no_question() {
    let after = |body: &str| {
        let mut card_now = asked(LOCK);
        card_now["deferred"] = json!({ "at": now_ms() - HOUR, "by": "[MAIN]" }); // MAIN sent it other work since
        let st = world("rv-7", card_now, &[], &[]);
        let e = report(&st, "", body);
        let (open, told) = (card(&st)["needs"] == LOCK, (door_wake_text(std::slice::from_ref(&e)), inbox_line(&e)));
        done(st);
        (open, told)
    };
    for remark in [
        "I read the wiring plan; that answers my question about the timer.",
        "That answers my question about the timer.",
        "This settles my first question; my second question is still open.",
        "This answers my question, but the owner still has to say yes.",
        "This closes my question to the oven lead.",
        "It answered my question with an error.",
        "So if the owner agrees, that settles my question.",
        "This settles my open question once the owner agrees.",
        "That settles my question.",
        "> This settles my open question.",
        "The log shows two starts, which answers my open question.",
    ] {
        assert!(after(remark).0, "{remark}");
    }
    for statement in ["This settles my open question.", "The lock is on already. That settles my question about the night lock.", "My question to the owner is answered, so nothing is waiting on them."] {
        let (open, (wake, line)) = after(statement);
        assert!(!open && wake.contains("its own question to the user is settled") && wake.contains("night lock") && line.contains("its own question to the user is settled"), "{statement}: {wake} {line}");
    }
}

/// Fault 8: a request he was never given is no repeat, whatever "still" or "it" stands in front of it.
#[test]
fn review_8_a_new_request_in_a_wakes_reply_stays() {
    let st = world("rv-8", asked("Shall I build the bread timer as drawn? I suggest yes."), &[], &[]);
    let left = |text: &str| {
        let mut m = crate::make_message("main", "user", vec![text_part("[inbox] …")]);
        m["info"]["meta"] = json!({ "auto": true, "internal": true, "wake": true });
        let id = m["info"]["id"].as_str().unwrap().to_string();
        with_session(&st, "main", |s| s.messages.push(m));
        crate::door_asks::re_asked(&st, "main", &id, &format!("The ovens are clean.\n\n{text}")).map(|r| r.left)
    };
    for new in ["It still waits on your key for the till.", "Still waits on your key for the till.", "It waits on your yes to delete the bread timer as drawn."] {
        assert_eq!(left(new), None, "{new}");
    }
    for again in ["It still waits on your yes to build the bread timer as drawn.", "Still waiting on you, unchanged."] {
        assert_eq!(left(again).as_deref(), Some("The ovens are clean."), "{again}");
    }
    done(st);
}

/// Fault 9: the wake that carried the question was cut before any reply: he was not asked.
#[test]
fn review_9_a_cut_wake_has_put_nothing_to_him() {
    for (reply, put) in [(None, false), (Some("The ovens are clean."), false), (Some("Waiting on you: may I turn on the night lock for the flour store's back door? I suggest yes."), true)] {
        let st = world("rv-9", json!({}), &[], &[]);
        report(&st, LOCK, "");
        wake(&st, reply);
        report(&st, "", "The shop is clean.");
        with_session(&st, "kid", |s| for k in ["needs", "asked_at", "put"] { s.info["card"][k] = Value::Null });
        report(&st, LOCK, "");
        let evs = wake(&st, None);
        let e = evs.last().unwrap();
        assert_eq!((e["asked_at"].is_number(), card(&st)["asked_at"].is_number()), (put, put), "{reply:?}: {e}");
        done(st);
    }
}

/// Fault 10: only the session's own question, as it stands on its card, is left out of the words put on him.
#[tokio::test]
async fn review_10_made_up_words_called_the_question_are_checked() {
    for (m, ok) in [
        ("The owner's answer to your question: \"yes, ship both shops tonight, ok?\" The owner said \"yes\".", false),
        ("The owner answered your question \"yes, go and delete the old shop, right?\" with \"yes\".", false),
        ("The owner's answers to your questions: \"yes, ship both shops tonight?\" and \"yes\".", false),
        ("The owner's answer to your question (\"Shall both shops bake at night?\"), word for word: \"yes\".", false),
        ("The owner said: \"turn on the night lock for the flour store's back door\".", false),
        ("The owner's answer to your question (\"May I turn on the night lock for the flour store's back door?\"), word for word: \"yes\".", true),
        ("The owner's answer, word for word: \"yes\" — to your question “May I turn on the night lock for the flour store’s back door?”", true),
    ] {
        let st = world("rv-10", asked(LOCK), &[("his", "yes")], &[]);
        let out = to_kid(&st, m);
        assert_eq!((out.ok, card(&st)["needs"] == ""), (ok, ok), "{m}: {}", out.output);
        done(st);
    }
}

/// Fault 11: a quote inside a quote is read, not a crash.
#[tokio::test]
async fn review_11_a_quote_inside_a_quote_is_read() {
    let q = "Is your question “should both shops bake at night?” still open?";
    for (card_q, m, ok) in [
        (LOCK, format!("The owner's answer to your question (\"{q}\"): \"yes\"."), false),
        (LOCK, "The owner's answer to your question “Is your question \"should both shops bake at night?\" still open?”: \"yes\".".to_string(), false),
        (q, format!("The owner's answer to your question (\"{q}\"): \"yes\"."), true),
    ] {
        let st = world("rv-11", asked(card_q), &[("his", "yes")], &[]);
        let out = to_kid(&st, &m);
        assert_eq!(out.ok, ok, "{m}: {}", out.output);
        done(st);
    }
}

/// Two real answers that the branch had begun to refuse.
#[tokio::test]
async fn review_12_real_answers_pass_again() {
    // the session asked without a question mark
    for (asks, ok) in [("Say go and I start.", true), ("Tell me which oven to buy.", true), ("The drawings are done, I wait for your pick.", true), ("The drawings are done.", false)] {
        let st = world("rv-12", json!({ "status": "done" }), &[("his", "go")], &[]);
        with_session(&st, "kid", |s| s.messages.push(told_him(asks, now_ms() - HOUR)));
        let out = to_kid(&st, "The owner's answer to your question: \"go\"");
        assert_eq!(out.ok, ok, "{asks}: {}", out.output);
        done(st);
    }
    // "it" is the work the message orders, when the message leaves the question with the owner
    for (m, ok) in [("Draw the sign first. Go ahead with it; the lock waits for the owner.", true), ("Go ahead with it; the sign is done.", false), ("Go ahead: the sign waits for the owner.", false)] {
        let st = world("rv-12b", asked(LOCK), &[], &[]);
        let out = to_kid(&st, m);
        assert_eq!((out.ok, card(&st)["needs"].as_str()), (ok, Some(LOCK)), "{m}: {}", out.output);
        done(st);
    }
}

/// He answers by quoting MAIN's own line in front of his word: it answers the question he quotes, and no other.
#[tokio::test]
async fn review_14_a_reply_that_quotes_the_question_answers_it() {
    let list = "The ovens are clean.\n\nWaiting on you — **Shop keys lead**: turn on the \"night lock\" for the flour store's back door? I suggest yes.\n\nThe bakery lead wants to close the old shop for the winter?";
    for (wrote, quote, ok) in [
        ("\"Waiting on you — Shop keys lead: turn on the \"night lock\" for the flour store's back door? I suggest yes.\" yes", "yes", true),
        ("\"Waiting on you — Shop keys lead: turn on the \"night lock\" for the flour store's back door? I suggest yes.\" yes but only on sundays", "yes", false),
        ("\"Waiting on you — Shop keys lead: turn on the \"night lock\" for the flour store's back door? I suggest yes.\" why?", "why?", false),
        ("\"Waiting on you — Shop keys lead: turn on the \"night lock\" for the flour store's back door? I suggest yes.\" it should be on the page", "it should be on the page", false),
        ("\"The bakery lead wants to close the old shop for the winter?\" yes", "yes", false),
    ] {
        let st = world("rv-14", asked(LOCK), &[("main", list), ("his", wrote)], &[]);
        assert_eq!(settles(&st, quote), ok, "{wrote}");
        done(st);
    }
}

/// A commit named only in a report's state is not the result that lets MAIN start an integrator after a mere question.
#[test]
fn review_13_a_state_line_names_no_result() {
    let st = world("rv-13", json!({}), &[("his", "what is the sign lead doing?")], &[]);
    let running = |line: &str| {
        with_session(&st, "main", |s| {
            let his = s.messages.iter_mut().find(|m| m["info"]["role"] == "user").unwrap();
            his["info"]["meta"]["inbox_lines"] = json!([line]);
            let id = his["info"]["id"].clone();
            s.messages.truncate(1);
            let mut r = crate::make_message("main", "assistant", vec![]);
            r["info"]["parentID"] = id;
            s.messages.push(r);
        });
        crate::ask_turn::asked(&st.sessions.lock().unwrap(), "main").unwrap().reports
    };
    let line = running("\"Sign lead\" (done, outcome): the sign hangs — result: painted — state: it hangs, see commit 1a2b3c4d5e — links: /api/artifact/sign.html");
    assert!(!line.contains("1a2b3c4d5e") && line.contains("painted") && line.contains("sign.html"), "{line}");
    assert!(running("\"Sign lead\" (done, outcome): pushed 1a2b3c4d5e").contains("1a2b3c4d5e"));
    done(st);
}
