//! Evaluation 12-27, R1227-28..31: route items that ended, or left MAIN's view, without being done. Written against APIs
//! the base has too, so each test runs on the base and fails there. The replies and the owner's words are shortened or
//! made up after the real ones; the items are the route's own.
//! - R1227-28: a tell-the-owner item closed on half its words anywhere in a reply; an Owner's call closed on a third of
//!   its words anywhere in a sentence of the owner's, and `route_answered` on any five words in a row of his.
//! - R1227-29: a librarian fact said "told" while the ledger still had the item open.
//! - R1227-30: a session whose fix is in no release was closed, and its branch was on no list.
//! - R1227-31: "ROUTE in work" hid the items of before 12-26 and all past the twelfth; a branch now ends its item by itself.

use super::claim_guard_tests::{Scripted, scripted};
use super::*;
use crate::ledger::{self, Item};

fn report(from: &str, body: &str) -> Value {
    json!({ "id": new_id("evt"), "at": now_ms(), "from": from, "title": "Coordinator evaluation 2026-12-27", "profile": "review", "status": "done",
        "headline": "evaluation delivered", "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": false })
}

/// MAIN with a filed route of these lines, and their ids.
fn routed(m: &Scripted, lines: &[String]) -> (String, Vec<String>) {
    let main = m.session("[MAIN]", "coordinator", None);
    let body = format!("ROUTE — what MAIN should pass on:\n{}\n\nThe rest.", lines.iter().enumerate().map(|(k, l)| format!("{}. {l}", k + 1)).collect::<Vec<_>>().join("\n"));
    ledger::on_report(&m.st, &main, &report("ses_eval", &body));
    let ids: Vec<String> = ledger::items(&m.st, &main).into_iter().map(|i| i.id).collect();
    assert_eq!(ids.len(), lines.len(), "{:#?}", ledger::items(&m.st, &main));
    (main, ids)
}

fn item(m: &Scripted, main: &str, id: &str) -> Item {
    ledger::items(&m.st, main).into_iter().find(|i| i.id == id).unwrap()
}

fn how(m: &Scripted, main: &str, id: &str) -> Option<String> {
    item(m, main, id).closed_by.map(|c| c.how)
}

fn work_line(m: &Scripted, main: &str) -> String {
    tree::snapshot(&m.st, main).lines().find(|l| l.starts_with("ROUTE in work")).unwrap_or_default().to_string()
}

fn hand(m: &Scripted, main: &str, ids: &[&String], session: &str) {
    ledger::after_tool(&m.st, main, "session_start", &json!({ "title": "Fix", "agent": "fix", "brief": format!("Goal: fix {}", ids.iter().map(|i| i.as_str()).collect::<Vec<_>>().join(", ")) }), &format!("STARTED \"Fix\" (id={session})"));
}

/// The session `from` reports to MAIN.
fn reports(m: &Scripted, main: &str, from: &str, profile: &str, status: &str, body: &str) {
    let mut ev = report(from, body);
    ev["profile"] = json!(profile);
    ev["status"] = json!(status);
    ev["title"] = json!("Fix");
    tree::deliver(&m.st, main, ev);
}

fn deployed(m: &Scripted, v: Value) {
    std::fs::write(m.st.data_dir.join("routes-live.json"), v.to_string()).unwrap();
}

// ── R1227-28 ───────────────────────────────────────────────────────────────────────────────

const LISTEN: &str = "the listen button fix is live since 12-25 18:18: it waits 45 s, not 20; not yet tried on their phone";
const SLOWER: &str = "the 12-25 19:35 and 20:38 releases were flagged slower, not \"all held\"; no proof they caused it";
const MUTE: &str = "the mute key is live since 12-25 19:35; asking for it again overnight was MAIN's mistake";
const BRACKETS: &str = "\"braclet\" was read as a bracelet; they meant the brackets in the chat; line 21 fixes it";
const UNTRIED: &str = "nothing was spoken aloud since 12-25 18:18, so the voice fixes are still untried";
const FEELING: &str = "the missing feeling in the voice is fixed since 12-25 18:39 (10 of 10 tests); not yet tried on their phone";
const OUTAGE: &str = "the 12-22 outage was 03:50–07:55, not 07:29–12:05; release 0907 went live 12:26 (R1223-3 was never told)";
const SOUNDS: &str = "hands-free got two sounds (tick when your turn is sent, cue when the line drops or returns), no spoken \"send?\"";
const EARLY: &str = "at 12-24 10:06 I said your duplex questions were answered; they were not, so early start stays off until you say";
const STEPS: &str = "the step limit was not the cause; no yes to raise it to 200 is needed";

#[tokio::test]
async fn a_tell_closes_only_on_a_reply_that_says_it() {
    // the replies that closed them on 12-26 and 12-27, in short: about other work, or the opposite
    let not_told = [
        (LISTEN, "Three fronts moved. The slow roots page: a session has your phone's screenshot and waits for the numbers. The release is cut and passed its gate, a job deploys it since the load was 45 at 08:14, so nothing is live yet. The watchdog fix is ready, not deployed."),
        (SLOWER, "The mute key has been live since 12-25 19:35, and the 12-25 19:35 and 20:38 releases were only flagged \"no worse\", with no proof they were the cause of any slowness."),
        (MUTE, "The feeling in the voice is fixed, and the mute key has been live since 12-25 19:35 — neither has been tried on your own phone yet."),
        (BRACKETS, "The date-lines fix is in: every line the brain writes starts with its date. The other two lanes (site writes, no brackets) are still running. The check read chat messages as slower: 688 ms to 1.53 s."),
        (UNTRIED, "Train 18 carries four fixes and a voice-priority branch, so live voice wins the machine over builds. Gates are still building since 08:18, nothing has failed."),
        // the opposite of what it says
        (STEPS, "The step limit was the cause. I need your yes to raise it to 200."),
        // its words, strewn over a reply about other things
        (EARLY, "At 10:06 the lab started. The duplex page is up. Your questions about the skins were answered. The early train is on time. Nothing else moved. The start page stays as it is until noon."),
        // the wrong time
        (FEELING, "The missing feeling in the voice is fixed since 16:20. It is not yet tried on your phone."),
        ("the step limit was not the cause", "R1227-48 is told."),
    ];
    let told = [
        (LISTEN, "The **listen button** fix has been live since 18:18 yesterday; it now waits 45 s. You have not tried it on your phone yet."),
        (SLOWER, "A correction: the 19:35 and 20:38 releases of 12-25 were flagged slower. There is no proof that they caused it."),
        (MUTE, "The mute key is live since 19:35. Asking you for it again overnight was my mistake."),
        (BRACKETS, "I read \"braclet\" as a bracelet. You meant the brackets in the chat, and a fix is on its way."),
        (UNTRIED, "Nothing was spoken aloud since 12-25 18:18, so the voice fixes are still untried."),
        (FEELING, "Also: the missing feeling in the voice is fixed and live since 12-25 18:39 (10/10 checks) and the mute key since 19:35 — neither has been tried on your own phone yet."),
        (OUTAGE, "The outage window is wrong: the 12-22 outage was 03:50 to 07:55, and the \"07:29–12:05\" figure does not match the log. Release 0907 went live 12-22 at 12:26."),
        (SOUNDS, "- Hands-free now has **two sounds**: a tick when your turn is sent, and a cue when the line drops. There is **no spoken \"send?\"** — you never answered that part."),
        (EARLY, "- I owe you a correction: at 12-24 10:06 I said your duplex questions were answered. They were not. **Early-start speech stays off** until you say so."),
        (STEPS, "The step limit wasn't the cause of the stop. No yes to raise it to 200 is needed."),
    ];
    for (cases, closes) in [(&not_told[..], false), (&told[..], true)] {
        for (words, reply) in cases {
            let m = scripted().await;
            let (main, ids) = routed(&m, &[format!("MAIN itself — tell the owner: {words} — tell the owner")]);
            ledger::carried(&m.st, &main, &[], "msg_1");
            assert_eq!(ledger::owed_in_turn(&m.st, &main, "msg_1", reply).len(), 0, "carried by no report: owes nothing");
            ledger::turn_ended(&m.st, &main, "msg_1", reply);
            assert_eq!(how(&m, &main, &ids[0]).as_deref(), closes.then_some("told"), "{words}\n<- {reply}");
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }
}

const THOR: &str = "thor needs an Anthropic login only you can do (claude /login, Mac thor user): do it, or thor on qwen4 till then?";
const WIFI: &str = "Wi-Fi dropped 12-17 06:09 (DFS switch): move omarchy to Ethernet, or the router's 5 GHz to channels 36–48?";

fn owner_says(m: &Scripted, main: &str, text: &str) {
    let mut u = make_message(main, "user", vec![text_part(text)]);
    u["info"]["time"]["created"] = json!(now_ms() + 1_000);
    u["info"]["meta"] = json!({ "person": "owner" });
    with_session(&m.st, main, |s| s.messages.push(u.clone()));
    ledger::owner_said(&m.st, main, text);
}

#[tokio::test]
async fn an_owners_call_closes_only_on_his_words_that_answer_it() {
    let m = scripted().await;
    let vps = "the VPS ap.example.org is dark since 03:49 and every root is cut off; can you restart it in the hosting console?";
    let (main, ids) = routed(&m, &[format!("Owner's call — {THOR} — the owner"), format!("Owner's call — {WIFI} — the owner"), format!("Owner's call — {vps} — the owner")]);
    ledger::carried(&m.st, &main, &[], "msg_1");
    ledger::turn_ended(&m.st, &main, "msg_1", &format!("Three calls wait on you: {}.", ids.join(", ")));
    assert_eq!((how(&m, &main, &ids[0]).as_deref(), how(&m, &main, &ids[1]).as_deref()), (Some("asked"), Some("asked")));
    // his order for another root shares words with the thor call, and answers nothing
    owner_says(&m, &main, "put a second root on the mac, with the same claude so that one login is enough, on the user account of hub");
    assert_eq!(how(&m, &main, &ids[0]).as_deref(), Some("asked"), "his words for another thing");
    // nor does a link the app put in front of his words, whatever its address says
    owner_says(&m, &main, "https://ap.example.org/session/main?id=ses_1 the hosting page misses a root button");
    assert_eq!(how(&m, &main, &ids[2]).as_deref(), Some("asked"), "a link is not his words");
    // nor does his own question
    owner_says(&m, &main, "should i move omarchy to ethernet or leave it on wi-fi?");
    assert_eq!(how(&m, &main, &ids[1]).as_deref(), Some("asked"), "a question answers nothing");
    let answer = |id: &String, quote: &'static str| {
        let (st, main, id) = (m.st.clone(), main.clone(), id.clone());
        async move { tree::run(&st, &main, "route_answered", &json!({ "id": id, "quote": quote })).await }
    };
    for no in ["should i move omarchy to ethernet", "put a second root on the mac and log thor in on qwen4 for now"] {
        let o = answer(&ids[1], no).await;
        assert!(!o.ok, "{no}: {}", o.output);
    }
    assert_eq!(how(&m, &main, &ids[1]).as_deref(), Some("asked"));
    // his answer, in the call's words or in his own
    owner_says(&m, &main, "Is the build done? move omarchy to ethernet, the cable is in");
    assert_eq!(how(&m, &main, &ids[1]).as_deref(), Some("answered"));
    owner_says(&m, &main, "leave it on the local model, i do the other thing on sunday. is the build done now?");
    assert_eq!(how(&m, &main, &ids[0]).as_deref(), Some("asked"));
    let o = answer(&ids[0], "leave it on the local model, i do the other thing on sunday").await;
    assert!(o.ok, "{}", o.output);
    assert_eq!(how(&m, &main, &ids[0]).as_deref(), Some("answered"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1227-29 ───────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn a_fact_never_says_told_while_the_item_is_open() {
    let m = scripted().await;
    let tell = |w: &str| format!("MAIN itself — tell the owner: {w} — tell the owner");
    let (main, ids) = routed(&m, &[tell(LISTEN), tell(MUTE), tell(STEPS)]);
    let keep = |fact: String| {
        let (st, main) = (m.st.clone(), main.clone());
        async move { ext::call(&st, &main, "librarian_remember", &json!({ "topic": "route", "fact": fact })).await.output }
    };
    // #530 as MAIN kept it, and #541's form: a range of ids
    let o = keep(format!("The listen button fix is live since 12-25 18:18 ({}, told 12-26 07:45).", ids[0])).await;
    assert!(o.starts_with("not kept") && o.contains(&ids[0]) && !o.contains(&ids[1]), "{o}");
    let o = keep(format!("{} to -{} (MAIN itself, told): the evening's lines", ids[0], ids[2].rsplit('-').next().unwrap())).await;
    assert!(o.starts_with("not kept") && ids.iter().all(|i| o.contains(i.as_str())), "{o}");
    // a fact about the matter, or one that says it was not told, is no such claim
    for fine in [format!("The mute key is live since 12-25 19:35 ({}).", ids[1]), format!("{} was never told to the owner.", ids[0]), "The owner was told the step limit is not the cause.".to_string()] {
        let o = keep(fine.clone()).await;
        assert!(!o.starts_with("not kept"), "{fine}: {o}");
    }
    // told in this very turn, before the fact: the ledger closes it at the turn's end
    let mut now = make_message(&main, "assistant", vec![text_part("The mute key is live since 19:35. Asking you for it again overnight was my mistake.")]);
    now["info"]["time"].as_object_mut().unwrap().remove("completed");
    with_session(&m.st, &main, |s| s.messages.push(now.clone()));
    let o = keep(format!("{} told 12-26 07:45", ids[1])).await;
    assert!(!o.starts_with("not kept"), "{o}");
    let o = keep(format!("{} told 12-26 07:45", ids[0])).await;
    assert!(o.starts_with("not kept"), "the turn said the other one: {o}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1227-30 ───────────────────────────────────────────────────────────────────────────────

fn broken(words: &str) -> String {
    format!("Broken — {words} — one fix session")
}

#[tokio::test]
async fn a_closed_session_leaves_its_unreleased_fix_on_the_list() {
    let m = scripted().await;
    let (main, ids) = routed(&m, &[broken("the stall watchdog cuts working sessions"), broken("the usage card shows no window"), broken("a draft loses its picture"), broken("the day line reads as a held page")]);
    let kid = |title: &str| {
        let k = m.session(title, "fix", Some(&main));
        with_session(&m.st, &k, |s| s.info["card"] = json!({ "status": "done", "headline": "green" }));
        k
    };
    let (dog, usage, draft, page) = (kid("Fix: watchdog"), kid("Fix: usage card"), kid("Fix: draft"), kid("Fix: day line"));
    for (id, k) in ids.iter().zip([&dog, &usage, &draft, &page]) {
        hand(&m, &main, &[id], k);
    }
    let close = |id: &String, more: Value| {
        let (st, main, mut input) = (m.st.clone(), main.clone(), json!({ "id": id, "reason": "freeing a slot" }));
        input.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        async move { tree::run(&st, &main, "session_close", &input).await }
    };
    // nobody has a branch of it: closing it would lose the fix
    let o = close(&dog, json!({})).await;
    assert!(!o.ok && o.output.contains(&ids[0]) && o.output.contains("branch"), "{}", o.output);
    assert!(m.st.sessions.lock().unwrap()[&dog].info["archived"] != true);
    // its report named the branch: it may go, and the item stays with the branch, in front of MAIN every turn
    reports(&m, &main, &dog, "fix", "done", "The fix is green: branch `fix/watchdog-arm`, sha `fb0edc51aa00`. Not deployed.");
    let o = close(&dog, json!({})).await;
    assert!(o.ok && o.output.contains("fix/watchdog-arm @ fb0edc51") && o.output.contains("not live yet"), "{}", o.output);
    assert_eq!(how(&m, &main, &ids[0]), None, "a closed session ends no item");
    let line = work_line(&m, &main);
    assert!(line.contains(&ids[0]) && line.contains("fix/watchdog-arm @ fb0edc51") && line.contains(&format!("{dog} (closed)")), "{line}");
    // one that reported before branches were kept: its last answer is read when it closes
    with_session(&m.st, &usage, |s| {
        let mut a = make_message(&usage, "assistant", vec![text_part("Pushed as `fix/usage-card` @ `1a2b3c4d`.")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    let o = close(&usage, json!({})).await;
    assert!(o.ok && o.output.contains("fix/usage-card @ 1a2b3c4d"), "{}", o.output);
    // nothing to keep: on purpose (cancel), or when the item is over
    let o = close(&draft, json!({ "cancel": true })).await;
    assert!(o.ok && o.output.contains(&ids[2]), "{}", o.output);
    assert!(work_line(&m, &main).contains(&ids[2]), "the item outlives it");
    with_session(&m.st, &page, |s| s.messages.push(make_message(&page, "assistant", vec![text_part("Nothing to fix: the line was right.")])));
    ledger::skip(&m.st, &main, &ids[3], "nothing to fix: the line was right", false).unwrap();
    let o = close(&page, json!({})).await;
    assert!(o.ok && !o.output.contains(&ids[3]), "{}", o.output);
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1227-31 ───────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn every_item_in_work_is_named() {
    let m = scripted().await;
    let words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima", "mike", "november", "oscar", "papa"];
    let (main, ids) = routed(&m, &words.iter().map(|w| broken(&format!("the {w} page of the {w} lab shows the {w} number twice"))).collect::<Vec<_>>());
    for (k, id) in ids.iter().enumerate() {
        hand(&m, &main, &[id], &format!("ses_{}", k / 2));
    }
    // the first two were handed off before 12-26 09:05: their hand-off was written as their end, 15 days ago
    let p = m.st.data_dir.join("route-ledger.json");
    let mut book: Value = serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
    let old = now_ms() - 15 * 86_400_000;
    for i in book[&main]["items"].as_array_mut().unwrap().iter_mut().take(2) {
        i["opened_at"] = json!(old);
        i["closed_by"] = json!({ "how": "dispatched", "session": "ses_0", "at": old });
    }
    std::fs::write(&p, book.to_string()).unwrap();
    hand(&m, &main, &[&ids[15]], "ses_again"); // any write drops what is over
    let line = work_line(&m, &main);
    let missing: Vec<&String> = ids.iter().filter(|i| !line.contains(&format!("{i} ("))).collect();
    assert!(missing.is_empty(), "hidden: {missing:?}\n{line}");
    assert!(line.find(&format!("{} (", ids[0])) < line.find(&format!("{} (", ids[2])), "oldest first: {line}");
    assert!(line.chars().count() < 2600, "{} chars: {line}", line.chars().count());
    // a roll-up does not call the old ones done either
    let (_, owed, done) = ledger::rollup_lists(&m.st, &main).unwrap();
    assert!(owed.iter().any(|l| l.starts_with(&ids[0])) && done.is_empty(), "{owed:?} {done:?}");
    // the release of then ends them, by its own name
    deployed(&m, json!({ "release": "20261227-1803-096c07d8", "at": 1, "routes": [ids[0]], "route_release": { &ids[0]: "20261219-0852-b934c512" } }));
    assert!(!work_line(&m, &main).contains(&format!("{} (", ids[0])));
    let c = item(&m, &main, &ids[0]).closed_by.unwrap();
    assert_eq!((c.how.as_str(), c.reason.as_deref()), ("live", Some("in release 20261219-0852-b934c512")));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A fix whose commits name no route id: the release that carries its branch ends the item. Not a branch that is only
/// half of it, one said to be unfinished, one the integrator names, or one reported for another item.
#[tokio::test]
async fn a_release_ends_the_items_whose_branch_it_carries() {
    let m = scripted().await;
    let (main, ids) = routed(&m, &(1..=6).map(|k| broken(&format!("number {k}{k}{k} of the list breaks the page {k}{k}"))).collect::<Vec<_>>());
    let n = |k: usize| ids[k].rsplit('-').next().unwrap().to_string();
    // one session, three items: the first branch is for two of them only, in the short form reports use
    hand(&m, &main, &[&ids[0], &ids[1], &ids[2]], "ses_a");
    reports(&m, &main, "ses_a", "fix", "done", &format!("{}, and -{} are fixed: branch `fix/one`, SHA **`aaaa1111`**, on top of `tree-next` `cccc3333`.", ids[0], n(1)));
    hand(&m, &main, &[&ids[3]], "ses_b");
    reports(&m, &main, "ses_b", "fix", "blocked", "Pushed `fix/two` at `bbbb2222`, not finished yet.");
    // the integrator has it too, and names what it shipped
    hand(&m, &main, &[&ids[4]], "ses_c");
    hand(&m, &main, &[&ids[4]], "ses_int");
    reports(&m, &main, "ses_int", "lead", "done", "Live: `fix/one` (`aaaa1111`).");
    // two sessions' work: one of them has reported
    hand(&m, &main, &[&ids[5]], "ses_d");
    reports(&m, &main, "ses_d", "fix", "done", "Two halves: branch `fix/app-half` @ `dddd4444` and `fix/brain-half` @ `eeee5555`.");
    let live = |heads: Value| deployed(&m, json!({ "release": "20261228-0900-ffffffff", "at": 1, "routes": [], "heads": heads }));
    let r = "20261227-2100-abcdabcd";
    live(json!({ "aaaa1111000000000000000000000000000000ff": r, "bbbb2222000000000000000000000000000000ff": r, "dddd4444000000000000000000000000000000ff": r }));
    let line = work_line(&m, &main);
    let open: Vec<bool> = ids.iter().map(|i| line.contains(&format!("{i} ("))).collect();
    assert_eq!(open, [false, false, true, true, true, true], "{line}");
    let c = item(&m, &main, &ids[1]).closed_by.unwrap();
    assert_eq!((c.how.as_str(), c.reason.as_deref()), ("live", Some("fix/one @ aaaa1111 in release 20261227-2100-abcdabcd")), "its own release, not the newest");
    // each branch says where it runs
    assert!(line.contains("fix/app-half @ dddd4444 (live in 20261227-2100-abcdabcd), fix/brain-half @ eeee5555"), "{line}");
    // a new head of the branch is a new wait; a report that names no item proves none fixed
    reports(&m, &main, "ses_b", "fix", "done", "Ready: `fix/two` @ `bbbb6666`, pushed.");
    live(json!({ "bbbb6666000000000000000000000000000000ff": r }));
    assert!(work_line(&m, &main).contains("fix/two @ bbbb6666 (live in 20261227-2100-abcdabcd)"));
    // done, named and carried: it is over
    reports(&m, &main, "ses_b", "fix", "done", &format!("{} is finished: `fix/two` @ `bbbb7777`, pushed.", ids[3]));
    assert!(work_line(&m, &main).contains("fix/two @ bbbb7777;") || work_line(&m, &main).contains("fix/two @ bbbb7777 —"));
    live(json!({ "bbbb7777000000000000000000000000000000ff": "20261228-0900-ffffffff" }));
    assert!(!work_line(&m, &main).contains(&format!("{} (", ids[3])));
    let _ = std::fs::remove_dir_all(&m.dir);
}
