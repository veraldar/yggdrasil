//! The idea guard, the question guard and the owner's yes: route items R1229-8, -9, -10 and R1230-3, -10, -11, -12.
//! One test per id, each red on e1f89989. The repo is public: his messages are reworded and keep their shape.

use super::ask_turn_tests::{answers, done, got, he_says, send_to, start_one, world};
use super::*;
use crate::ask_turn::{Kind, kind};
use crate::ledger;

/// An idea whose words are nearly all everyday ones (the shape of R1228-27).
const COMMON: &str = "\"the order\" in a session's report is shown to the main session as an order of its own, not as the owner's";
/// A fix brief that holds most of them, strewn, and is about something else.
const FIX_BRIEF: &str = "The report of a session is cut in the main view. Fix the order of the lines: as the session wrote them, the owner's own words first. A test for it, not only a look. What is shown to him is read in one go.";

/// Files a route on the door and returns the ids in its order.
fn route(st: &AppState, tag: &str, lines: &[String]) -> Vec<String> {
    let body = lines.iter().enumerate().map(|(i, l)| format!("{}. {l}\n", i + 1)).collect::<String>();
    let ev = json!({ "id": format!("ev-{tag}"), "from": format!("eval-{tag}"), "title": "Coordinator evaluation", "status": "done", "body": format!("ROUTE — what MAIN should pass on:\n{body}") });
    let ids: Vec<String> = ledger::on_report(st, "main", &ev).into_iter().map(|x| x.1).collect();
    assert_eq!(ids.len(), lines.len(), "{ids:?}");
    ids
}

fn new(text: &str) -> String {
    format!("New — {text} — a review pitch")
}

fn wake(st: &AppState) {
    answers(st, "main", "[inbox] Reports from your sessions: …", json!({ "auto": true, "internal": true }));
}

fn item(st: &AppState, id: &str) -> ledger::Item {
    ledger::items(st, "main").into_iter().find(|i| i.id == id).unwrap()
}

/// `item` as it lies in the file, changed: a state only an older brain, or a day of work, leaves.
fn set(st: &AppState, id: &str, change: impl Fn(&mut Value)) {
    let path = st.data_dir.join("route-ledger.json");
    let mut book: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    change(book["main"]["items"].as_array_mut().unwrap().iter_mut().find(|i| i["id"] == id).unwrap());
    std::fs::write(&path, book.to_string()).unwrap();
}

#[tokio::test]
async fn r1229_8_everyday_words_strewn_over_a_brief_are_no_idea() {
    let st = world("idea-1229-8");
    let ids = route(&st, "a", &[new(COMMON)]);
    wake(&st);
    let out = start_one(&st, "fix", "Fix: cut reports", FIX_BRIEF).await;
    assert!(out.ok && out.output.starts_with("STARTED"), "{}", out.output);
    // six in a row that stand in any brief are none either
    let out = start_one(&st, "fix", "Fix: whose words", "Send it on as an order of its own, not as a question.").await;
    assert!(out.ok, "{}", out.output);
    // its id, or six of its words in a row that tell something, still are
    for brief in [format!("Build {}.", ids[0]), "Build this: the order in a session's report is shown as main's.".to_string()] {
        let out = start_one(&st, "fix", "Whose order", &brief).await;
        assert!(!out.ok && out.output.contains(&ids[0]), "{brief}: {}", out.output);
    }
    done(st);
}

#[tokio::test]
async fn r1229_9_an_idea_that_was_let_go_blocks_nothing() {
    let st = world("idea-1229-9");
    let ids = route(&st, "a", &[new(COMMON), new("a bell rings in the kitchen when an order has waited ten minutes")]);
    wake(&st);
    for (state, how) in [("skipped", "skipped"), ("closed", "live")] {
        set(&st, &ids[0], |i| {
            i["state"] = json!(state);
            i["closed_by"] = json!({ "how": how, "at": now_ms() });
        });
        let out = start_one(&st, "fix", &format!("Fix after {state}"), &format!("The repair that {} got in the way of.", ids[0])).await;
        assert!(out.ok, "{state}: {}", out.output);
    }
    // one that is still open, or with its review, blocks as before
    let out = start_one(&st, "fix", "The bell", &format!("Build {}.", ids[1])).await;
    assert!(!out.ok && out.output.contains(&ids[1]), "{}", out.output);
    set(&st, &ids[1], |i| i["state"] = json!("dispatched"));
    let out = start_one(&st, "fix", "The bell", &format!("Build {}.", ids[1])).await;
    assert!(!out.ok && out.output.contains(&ids[1]), "{}", out.output);
    done(st);
}

#[tokio::test]
async fn r1229_10_the_refusal_shows_what_matched() {
    let st = world("idea-1229-10");
    let ids = route(&st, "a", &[new("a bell rings in the kitchen when an order has waited ten minutes"), new("the menu page keeps the last three seasons")]);
    wake(&st);
    let out = start_one(&st, "fix", "Kitchen", &format!("See that a bell rings in the kitchen when the soup is up. After that {}.", ids[1])).await;
    assert!(!out.ok, "{}", out.output);
    assert!(out.output.contains(&format!("{} (its words in your text: \"a bell rings in the kitchen when\")", ids[0])), "{}", out.output);
    assert!(out.output.contains(&format!("{} (named by its id)", ids[1])), "{}", out.output);
    assert!(out.output.contains("take those words out"), "{}", out.output);
    done(st);
}

#[tokio::test]
async fn r1230_3_one_question_mark_is_not_the_whole_message() {
    let verdict = "this crust is better and can take the place of the old one but why was it never held against 📷 image 1 ?";
    for words in [
        verdict,
        "and the crumb came out too dry did it get the water the baker showed in the film?",
        "I am at the second shop and every order I try to open comes up as \"no such order\" why ?",
        "The sign on the door has the wrong hours. Who prints it?",
        "how was the cake made? (would like the green icing and the crust of the first one possible?",
    ] {
        assert_ne!(kind(words), Kind::Question, "{words}");
    }
    // asking, praising, doubting and pointing at something order nothing and report nothing
    for words in [
        "good menu! did it try several ovens? did it try to ask the guests?",
        "is the summer menu set for the second shop?",
        "was the oven, the bell, the timer by the new plan first tested? wish list is on it?",
        "The summer layout, not sure about it. Which one do the guests like?",
        "why is it blue? look at the other sign beside the door",
        "status of the new menu app?",
        "And the job, the one that was changing the tills and the scales. Where is it at? Are all the shops done?",
        "What about the second shop? I feel like everything there was finished last week. What was done?",
        "So the oven used up its gas in one morning. How much is left for the week?",
    ] {
        assert_eq!(kind(words), Kind::Question, "{words}");
    }
    // the send that was refused six times on 12-29 goes out
    let st = world("idea-1230-3");
    he_says(&st, "main", verdict);
    let out = send_to(&st, "voice", &format!("The owner's words: \"{verdict}\"\n\nCompare the crust with the picture as well, then put the new one in place of the old.")).await;
    assert!(out.ok && got(&st, "voice").is_some(), "{}", out.output);
    done(st);
}

/// A pitch page as the reviews write them: one point per section, its item last, others mentioned before it.
fn page(st: &AppState, name: &str, ids: &[String]) {
    let dir = st.data_dir.join("artifacts");
    std::fs::create_dir_all(&dir).unwrap();
    let points: String = ids
        .iter()
        .enumerate()
        .map(|(n, id)| format!("<section data-comment=\"{}\"><h3>{}. A point</h3><p>Close to {} too.</p><p>I suggest yes. <span class=\"d\">{id}</span></p></section>\n", n + 1, n + 1, ids[(n + 1) % ids.len()]))
        .collect();
    std::fs::write(dir.join(name), format!("<!doctype html><main>{points}</main>")).unwrap();
}

const IDEAS: [&str; 5] = [
    "a bell rings in the kitchen when an order has waited ten minutes",
    "the menu page keeps the last three seasons",
    "each table has its own number on the bill",
    "the oven tells the baker why it went cold",
    "guests may order for the next day",
];

#[tokio::test]
async fn r1230_10_his_yes_to_a_point_is_kept_and_does_not_lapse() {
    let st = world("idea-1230-10");
    let ids = route(&st, "a", &IDEAS.map(new));
    page(&st, "ideas.html", &ids);
    // the pitches went to a review; one was skipped at the cap
    wake(&st);
    let out = start_one(&st, "review", "Pitches", &format!("The New items as one page: {}.", ids[..4].join(", "))).await;
    assert!(out.ok, "{}", out.output);
    set(&st, &ids[4], |i| {
        i["state"] = json!("skipped");
        i["wait_slot"] = json!(true);
        i["closed_by"] = json!({ "how": "skipped", "reason": "at the cap", "at": now_ms() });
    });
    let said = "Comments on /api/artifact/ideas.html\n\nPoint 1: yes\n\nPoint 2: not yet\n\nPoint 3 (changed): yes and look at the bill of the second shop\n\nPoint 4: no\n\nPoint 5: ok";
    ledger::owner_said(&st, "main", said);
    let yes: Vec<String> = ids.iter().filter(|i| item(&st, i).approved.is_some()).cloned().collect();
    assert_eq!(yes, [ids[0].clone(), ids[2].clone(), ids[4].clone()]);
    assert_eq!(item(&st, &ids[4]).approved.unwrap().words, "ok");
    // 13 hours later, on a wake, with no quote: it goes to a builder; the ones he did not approve do not
    set(&st, &ids[0], |i| i["approved"]["at"] = json!(now_ms() - 13 * 3_600_000));
    let out = start_one(&st, "build", "The bell", &format!("Build {}.", ids[0])).await;
    assert!(out.ok, "{}", out.output);
    for i in [1, 3] {
        let out = start_one(&st, "build", "Not this", &format!("Build {}.", ids[i])).await;
        assert!(!out.ok && out.output.contains(&ids[i]), "{}", out.output);
    }
    // MAIN's reason does not drop it, his own no does
    ledger::owner_said(&st, "main", &format!("dont know about {}, no idea what {} costs", ids[2], ids[2]));
    assert!(item(&st, &ids[2]).approved.is_some(), "that is no no");
    let out = run(&st, "main", "route_skip", &json!({ "id": ids[2], "reason": "not worth it now" })).await;
    assert!(!out.ok && out.output.contains("is approved"), "{}", out.output);
    ledger::owner_said(&st, "main", &format!("{} no, leave the bill as it is", ids[2]));
    assert!(item(&st, &ids[2]).approved.is_none() && item(&st, &ids[2]).state == "skipped");
    done(st);
}

#[tokio::test]
async fn r1230_10_his_yes_in_the_chat_is_kept_when_it_answers_the_idea() {
    let st = world("idea-1230-10-chat");
    let ids = route(&st, "a", &IDEAS.map(new));
    ledger::owner_said(&st, "main", &format!("yes to {} and {}, no to {}", ids[0], ids[1], ids[2]));
    // a question, a quote of what stands on the page and a thought approve nothing
    ledger::owner_said(&st, "main", &format!("is {} built? \"yes {}\" is what the page says", ids[3], ids[4]));
    let yes: Vec<bool> = ids.iter().map(|i| item(&st, i).approved.is_some()).collect();
    assert_eq!(yes, [true, true, false, false, false]);
    // said without the id: MAIN records it, but only when it answers a message about that idea
    let answered = |id: &str, quote: &str| ledger::answered(&st, "main", id, quote);
    let said = |role: &str, text: &str| {
        let mut m = crate::make_message("main", role, vec![text_part(text)]);
        m["info"]["time"]["created"] = json!(now_ms() + 1000);
        m["info"]["meta"] = if role == "user" { json!({ "key": "k_owner" }) } else { json!({}) };
        with_session(&st, "main", |s| s.messages.push(m.clone()));
    };
    said("assistant", "The oven could tell the baker why it went cold. Shall we build that?");
    said("user", "yes do it");
    assert!(answered(&ids[4], "yes do it").is_err(), "it answered another idea");
    assert!(answered(&ids[3], "yes please build the oven thing").is_err(), "not his words");
    answered(&ids[3], "yes do it").unwrap();
    assert!(item(&st, &ids[3]).approved.is_some());
    done(st);
}

/// 12-29: the yes came before the brain kept any. It is read once from the messages the door still holds.
#[tokio::test]
async fn r1230_10_a_yes_from_before_is_read_once() {
    let st = world("idea-1230-10-past");
    let ids = route(&st, "a", &IDEAS.map(new));
    page(&st, "ideas.html", &ids);
    for i in &ids {
        set(&st, i, |x| x["opened_at"] = json!(now_ms() - 60_000));
    }
    he_says(&st, "main", "Comments on /api/artifact/ideas.html\n\nPoint 2: yes");
    ledger::read_past_yes(&st, "main");
    assert!(item(&st, &ids[1]).approved.is_some() && item(&st, &ids[0]).approved.is_none());
    set(&st, &ids[1], |i| i["approved"] = Value::Null);
    ledger::read_past_yes(&st, "main");
    assert!(item(&st, &ids[1]).approved.is_none(), "once");
    done(st);
}

#[tokio::test]
async fn r1230_11_an_approved_point_nobody_began_waits_for_a_builder() {
    let st = world("idea-1230-11");
    let ids = route(&st, "a", &IDEAS.map(new));
    wake(&st);
    start_one(&st, "review", "Pitches", &format!("The New items as one page: {}.", ids.join(", "))).await;
    let lists = || ledger::rollup_lists(&st, "main").unwrap();
    assert!(lists().2.iter().any(|l| l.contains(&ids[0])), "a pitch with its review is handed off");
    ledger::owner_said(&st, "main", &format!("yes to {}", ids[0]));
    let (_, owed, over) = lists();
    assert!(owed.iter().any(|l| l.contains(&ids[0]) && l.contains("waiting for a builder")) && !over.iter().any(|l| l.contains(&ids[0])), "{owed:?} {over:?}");
    let line = ledger::open_line(&st, "main").unwrap();
    assert!(line.contains(&ids[0]) && line.contains("the owner said yes"), "{line}");
    // a design review is no builder
    let out = start_one(&st, "review", "Design of the bell", &format!("How to build {}.", ids[0])).await;
    assert!(out.ok, "{}", out.output);
    assert!(lists().1.iter().any(|l| l.contains(&ids[0]) && l.contains("waiting for a builder")));
    // a builder is: in work until it is live
    let out = start_one(&st, "build", "The bell", &format!("Build {}.", ids[0])).await;
    assert!(out.ok, "{}", out.output);
    assert!(lists().1.iter().any(|l| l.contains(&ids[0]) && l.contains("in work with")), "{:?}", lists().1);
    assert!(ledger::in_work_line(&st, "main").unwrap().contains(&ids[0]));
    std::fs::write(st.data_dir.join("routes-live.json"), json!({ "release": "r1", "routes": [ids[0]] }).to_string()).unwrap();
    ledger::settle_live(&st, "main");
    assert_eq!(item(&st, &ids[0]).closed_by.unwrap().how, "live");
    done(st);
}

#[tokio::test]
async fn r1230_12_what_nobody_has_stands_first_in_the_open_line() {
    let st = world("idea-1230-12");
    // yesterday's route: pitches and jobs of MAIN's own; today's: repairs
    let old: Vec<String> = (1..=20).map(|n| new(&format!("idea number {n} about how the kitchen and the shop talk to each other"))).chain((1..=20).map(|n| format!("MAIN itself — remember: thing number {n} of that day — librarian_remember"))).collect();
    let old = route(&st, "old", &old);
    for i in &old {
        set(&st, i, |x| x["opened_at"] = json!(now_ms() - 86_400_000));
    }
    let new_ones: Vec<String> = (1..=23).map(|n| format!("Broken — part number {n} of the oven fell off and nobody has picked it up yet — one fix session")).collect();
    let repairs = route(&st, "new", &new_ones);
    ledger::owner_said(&st, "main", &format!("yes to {}", old[7]));
    let line = ledger::open_line(&st, "main").unwrap();
    let at = |id: &str| line.find(&format!("{id} "));
    assert!(at(&old[7]).is_some() && at(&old[7]) < at(&repairs[0]) && at(&repairs[0]) < at(&repairs[1]), "his yes, then the repairs: {line}");
    assert!(old.iter().filter(|i| **i != old[7]).all(|i| at(i).is_none()), "nothing older before them: {line}");
    // every repair is in sight, by id when not in words
    let last = repairs.last().unwrap().rsplit_once('-').unwrap().1;
    assert!(line.contains(&format!("to -{last})")), "{line}");
    assert!(line.contains("more open") && line.chars().count() < 1700, "{} {line}", line.chars().count());
    done(st);
}
