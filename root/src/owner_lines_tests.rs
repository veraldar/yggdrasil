//! R0102-17: a roll-up puts nobody else's words on the owner (`owner_lines`). Every sentence here is made up; the shapes are
//! those of the stored roll-ups.

use super::*;
use crate::switch::tests::{brain, mock_upstream};

const MAIN_SAYS: &str = "Your question, word for word: \"Shall the miller change both locks on Friday?\" — the answer is yes. The cost is small and the cost of waiting (a \"no\" read as a \"yes\") is the one that counts. Tell the miller and go on.";
const HIS: &str = "keep the blue door, dont paint it agian";

fn user(id: &str, text: &str, from: Option<&str>) -> Value {
    let mut m = make_message(id, "user", vec![text_part(text)]);
    if let Some(title) = from {
        m["info"]["meta"] = json!({ "from": { "session": "ses_x", "title": title } });
    }
    m
}

fn reply(id: &str, text: &str) -> Value {
    let mut a = make_message(id, "assistant", vec![text_part(text)]);
    a["info"]["time"]["completed"] = json!(now_ms());
    a
}

/// A lead whose question MAIN answered itself, then enough talk to fold it.
fn a_lead(st: &AppState) -> String {
    let id = new_session(st, "Mill lead", None, Some("lead"), None, None)["id"].as_str().unwrap().to_string();
    more(st, &id, vec![user(&id, HIS, None), reply(&id, "The door stays blue."), user(&id, MAIN_SAYS, Some("[MAIN]")), reply(&id, "That is your answer, not the owner's: the locks stay.")]);
    id
}

fn more(st: &AppState, id: &str, first: Vec<Value>) {
    with_session(st, id, |s| {
        s.messages.extend(first);
        for k in 0..30 {
            s.messages.push(user(id, &format!("report {k} {}", "flour ".repeat(4000)), Some("Oven")));
            s.messages.push(reply(id, "Noted."));
        }
    });
}

async fn roll(st: &AppState, id: &str) -> String {
    let (tx, _rx) = mpsc::channel::<Event>(64);
    let msgs = st.sessions.lock().unwrap()[id].messages.clone();
    rollup_if_needed(st, id, &tx, msgs, false).await;
    st.sessions.lock().unwrap()[id].messages.iter().filter(|m| m["info"]["summary"] == true).map(message_text).next_back().expect("a roll-up")
}

const FALSE_LINE: &str = "- OWNER: the two locks are answered \"yes\" — \"the cost is small and the cost of waiting (a 'no' read as a 'yes') is the one that counts. Tell the miller and go on.\"";
const TRUE_LINE: &str = "- OWNER: \"keep the blue door, dont paint it agian\" — the door stays.";

/// The model writes MAIN's answer down as the owner's: what is stored names MAIN. BASE: `OWNER:`.
/// Then a roll-up stored before this was built: the next request holds the line under MAIN's name, and so does what a model
/// that copies the old line writes. BASE: both say `OWNER:`.
#[tokio::test]
async fn r0102_17_mains_answer_is_not_the_owners_in_a_roll_up_nor_in_the_next_one() {
    let (url, mock) = mock_upstream("").await;
    let st = brain("owner-lines", "omarchy", &url);
    let id = a_lead(&st);
    *mock.line.lock().unwrap() = format!("**Owner and decisions**\n{FALSE_LINE}\n{TRUE_LINE}\n- The mixer runs.");
    let first = roll(&st, &id).await;
    assert!(!first.contains("OWNER: the two locks"), "{first}");
    assert!(first.contains("- SESSION [MAIN], not the owner: the two locks are answered \"yes\" — \"the cost is small"), "{first}");
    assert!(first.contains(TRUE_LINE) && first.contains("- The mixer runs."), "{first}");

    with_session(&st, &id, |s| {
        let m = s.messages.iter_mut().find(|m| m["info"]["summary"] == true).unwrap();
        m["parts"] = json!([text_part(&format!("**Owner and decisions**\n{FALSE_LINE}\n{TRUE_LINE}"))]);
    });
    more(&st, &id, vec![]);
    let before = mock.seen.lock().unwrap().len();
    let second = roll(&st, &id).await;
    let sent = mock.seen.lock().unwrap()[before]["messages"][1]["content"].as_str().unwrap().to_string();
    assert!(sent.starts_with("EARLIER ROLL-UP: "), "{}", &sent[..200]);
    for t in [&sent, &second] {
        assert!(!t.contains("OWNER: the two locks") && t.contains("SESSION [MAIN], not the owner: the two locks"), "{}", &t[..600]);
        assert!(t.contains(TRUE_LINE), "{}", &t[..600]);
    }
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}

fn record() -> Vec<Value> {
    let mut auto = user("s", "The oven lead reports: the new bricks are in and dry.", None);
    auto["info"]["meta"] = json!({ "auto": true, "internal": true });
    vec![
        user("s", HIS, None),
        user("s", MAIN_SAYS, Some("[MAIN]")),
        user("s", "Order of the day: grind and bake. The owner's word: \"not enoguh breda for the childern\". Read: not enough bread for the children.", Some("[MAIN]")),
        reply("s", "The fence is next, painting it again in May."),
        reply("s", "The bread is on your table. I open the \"Bread for the school\" session; remove the old flour comes after it."),
        auto,
        user("s", "The gate is dry. Painting it again. Ready at noon.", Some("Oven")),
    ]
}

fn told(line: &str) -> String {
    owner_lines::true_writers(line, &record(), |w| w.contains(" sell the cart before winter "))
}

/// The ways a roll-up puts a quote on the owner, each with somebody else's words, and what stands there then. A second pass
/// changes nothing.
#[test]
fn r0102_17_a_quote_of_somebody_else_gets_its_writers_name() {
    for (line, now) in [
        ("OWNER: \"Order of the day: grind and bake\"", "SESSION [MAIN], not the owner: \"Order of the day: grind and bake\""),
        ("- Owner's orders via MAIN, quoted: \"Order of the day: grind and bake\" (+ the cart)", "- SESSION [MAIN], not the owner: \"Order of the day: grind and bake\" (+ the cart)"),
        ("- **Owner 12-24 13:48:** \"Tell the miller and go on.\"", "- **SESSION [MAIN], not the owner:** \"Tell the miller and go on.\""),
        ("RULES (owner's own words, earlier turns): \"order of the day: grind and bake\"", "RULES (SESSION [MAIN], not the owner): \"order of the day: grind and bake\""),
        ("The mill turns, and the owner reports \"the new bricks are in and dry\".", "The mill turns, and SESSION, not the owner, reports \"the new bricks are in and dry\"."),
        ("Owner confirmed 12-18: \"The bread is on your table.\"", "the agent, not the owner, confirmed 12-18: \"The bread is on your table.\""),
        // (the owner wrote "paint it again": near, and chance)
        ("The owner said \"painting it again.\"", "SESSION Oven, not the owner, said \"painting it again.\""),
        // one of two is his
        ("OWNER: \"keep the blue door\"; \"order of the day: grind and bake\"", "OWNER: \"keep the blue door\"; \"order of the day: grind and bake\" (SESSION [MAIN], not the owner)"),
        ("**Owner's own words (word order):**\n- 21:10 \"Tell the miller and go on\"\n- \"keep the blue door\"", "**Owner's own words (word order):**\n- 21:10 \"Tell the miller and go on\" (SESSION [MAIN], not the owner)\n- \"keep the blue door\""),
    ] {
        let got = told(line);
        assert_eq!(got, now, "{line}");
        assert_eq!(told(&got), got);
    }
}

/// What stays word for word: his own words (typos, cuts, written to another session, or passed on in quotes), what the record
/// does not settle, and a quote that only names what the line is about.
#[test]
fn r0102_17_his_words_and_what_nobody_can_tell_stay() {
    for stays in [
        "OWNER: \"keep the blue door, don't paint it again\"",
        "OWNER: \"keep the blue … dont paint it agian\"",
        "OWNER: \"sell the cart before winter\"",
        "- **Owner's word via MAIN (09:36):** \"not enough bread for the children\" — bake more.",
        "OWNER: he does not want the door painted again.",
        "OWNER: \"the roof comes after the winter\"",
        "OWNER: yes to the lead's \"order of the day: grind and bake\".",
        "OWNER: yes — \"Shall the miller change both locks on Friday?\"",
        "- Owner: \"keep the blue door\" → the \"Bread for the school\" session was started.",
        "- Owner decision still open: \"Tell the miller and go on.\"",
        "RULES (owner's and MAIN's words): \"order of the day: grind and bake\"",
        "[MAIN] said \"order of the day: grind and bake\", and the owner has not answered.",
        "**Owner's own words:**\n- \"keep the blue door\"\n- The baker paused, the \"order of the day: grind and bake\" note dropped.\n\nFrom MAIN:\n- \"Tell the miller and go on\"",
        "ends with a line\n",
    ] {
        assert_eq!(told(stays), stays);
    }
}

/// A yes or no between the label and the quote is the owner's where the record has it after the sentence: then only the
/// quote gets its writer. Without one, as in the lead's case above, the label goes. Passed on in single quotes, the words
/// are the owner's.
#[test]
fn r0102_17_the_owners_short_answer_to_a_sentence_of_somebody_else_stays() {
    let asks = |t: &str| reply("s", &format!("The mill is free. {t} Shall I?"));
    let on = |q: &str, said: Value, line: &str| owner_lines::true_writers(line, &[user("s", HIS, None), asks(q), said], |_| false);
    let (both, tonight) = ("Merge both sacks into one bin.", "I move both sacks tonight.");
    for (q, said, line, now) in [
        (both, "yes", "OWNER: \"yes\" — \"merge both sacks into one bin\"", "OWNER: \"yes\" — \"merge both sacks into one bin\" (the agent, not the owner)"),
        (both, "Ok, and the lamp too.", "OWNER: approved: \"merge both sacks into one bin\"", "OWNER: approved: \"merge both sacks into one bin\" (the agent, not the owner)"),
        (tonight, "do it", "- OWNER: go — \"I move both sacks tonight.\"", "- OWNER: go — \"I move both sacks tonight.\" (the agent, not the owner)"),
        (both, "No, leave them.", "OWNER: no — \"merge both sacks into one bin\"", "OWNER: no — \"merge both sacks into one bin\" (the agent, not the owner)"),
        (both, "Comments on /api/artifact/sacks.html\nPoint 1: yes", "The owner confirmed: \"merge both sacks into one bin\"", "The owner confirmed: \"merge both sacks into one bin\" (the agent, not the owner)"),
        // the record has another answer, or none
        (both, "No, leave them.", "OWNER: \"yes\" — \"merge both sacks into one bin\"", "the agent, not the owner: \"yes\" — \"merge both sacks into one bin\""),
        (both, "ok?", "OWNER: \"yes\" — \"merge both sacks into one bin\"", "the agent, not the owner: \"yes\" — \"merge both sacks into one bin\""),
        (both, "what is the lamp for", "OWNER: approved: \"merge both sacks into one bin\"", "the agent, not the owner: approved: \"merge both sacks into one bin\""),
    ] {
        let got = on(q, user("s", said, None), line);
        assert_eq!(got, now, "{said}");
        assert_eq!(on(q, user("s", said, None), &got), got);
    }
    let line = "OWNER: \"yes\" — \"merge both sacks into one bin\"";
    let passed = user("s", "The owner answered 'yes' to you.", Some("[MAIN]"));
    assert_eq!(on(both, passed, line), format!("{line} (the agent, not the owner)"));
    let own = user("s", "Yes from me, the owner is out. A \"yes\" is a yes.", Some("[MAIN]"));
    assert!(on(both, own, line).starts_with("the agent, not the owner: "));
    // a yes from before the sentence answers something else
    let early = owner_lines::true_writers(line, &[user("s", "yes", None), asks(both)], |_| false);
    assert!(early.starts_with("the agent, not the owner: "), "{early}");
    // his words in single quotes, after MAIN wrote them down without any
    let single = [user("s", "Paint the gate green. The owner's words: 'paint the gate green, it's old'.", Some("[MAIN]"))];
    let line = "OWNER: \"paint the gate green, it's old\"";
    assert_eq!(owner_lines::true_writers(line, &single, |_| false), line);
    assert!(told(FALSE_LINE).starts_with("- SESSION [MAIN], not the owner: "));
}

/// The follow-up: a true yes in other words, behind another message of the owner's, or at the head of a long sentence. And what is none.
#[test]
fn r0102_17_a_yes_in_other_words_is_a_yes_and_nothing_else_becomes_one() {
    let q = "Merge both sacks into one bin.";
    let on = |said: &[&str], between: Option<&str>, line: &str| {
        let mut rec = vec![reply("s", &format!("The mill is free. {q} Shall I?"))];
        for (i, t) in said.iter().enumerate() {
            rec.extend(between.filter(|_| i > 0).map(|b| reply("s", b)));
            rec.push(user("s", t, None));
        }
        owner_lines::true_writers(line, &rec, |_| false)
    };
    let line = "OWNER: \"yes\" — \"merge both sacks into one bin\"";
    let his = format!("{line} (the agent, not the owner)");
    let page = |a: &str| format!("Comments on /api/artifact/sacks.html\nPoint 1: {a}");
    for said in [
        "ja", "Oui.", "Si", "sì!", "d'accord", "D’accord, and the lamp too.", "👍", "👍🏽", "Sounds good", "that sounds good, thanks", "yup", "Ja, mach das.", &page("si"), &page("👍"), &page("oui"),
        "Yes merge them both and then put the lamp back on the shelf", "Approved as you wrote it and the lamp goes back on the shelf",
    ] {
        assert_eq!(on(&[said], None, line), his, "{said}");
    }
    assert_eq!(on(&["the bell is too loud", "yes"], None, line), his);
    // the roll-up keeps the word itself
    for word in ["\"ja\"", "oui", "\"d'accord\"", "👍", "\"sounds good\"", "\"si\""] {
        let line = format!("OWNER: {word} — \"merge both sacks into one bin\"");
        assert_eq!(on(&["ja"], None, &line), format!("{line} (the agent, not the owner)"));
    }
    for said in [
        "si tu veux", "Si, ma non oggi", "dis-moi si la cloche est trop forte", "ja?", "Ja, aber nicht jetzt", "oui, mais plus tard", "pas d'accord", "👍?", "the 👍 key is too small", "The lamp is fixed. 👍",
        "the bell sounds good", "sounds good, but later", "fix the lamp, please", "Ok so the bell in the yard is a bit loud for the school",
        "yes I saw the bell in the yard and it is loud", "yes that is the bell but what is the lamp in the yard for", "Yes the bell is loud and do not touch the lamp in the yard",
        "yes the miller has to look at the bins again and weigh the sacks ,it should not merge yet", "\"Yes merges them now and then the lamp goes back on the shelf",
    ] {
        assert!(on(&[said], None, line).starts_with("the agent, not the owner: "), "{said}");
    }
    // somebody wrote in between: the yes may be to that
    assert!(on(&["the bell is too loud", "yes"], Some("I hang it in the yard. Good?"), line).starts_with("the agent, not the owner: "));
}

/// Not in the gate: real records. `OWNER_LINES_DIR` = a folder with copies of sessions and `his.txt` (the owner's words in
/// every session of the root, `owner_lines::words` of each message on a line); writes what changes in every stored roll-up to `OWNER_LINES_OUT`.
#[test]
#[ignore]
fn replay_the_owner_lines_over_the_records() {
    let dir = std::path::PathBuf::from(std::env::var("OWNER_LINES_DIR").expect("OWNER_LINES_DIR"));
    let since: u64 = std::env::var("OWNER_LINES_SINCE").unwrap().parse().unwrap();
    let his: Vec<String> = std::fs::read_to_string(dir.join("his.txt")).unwrap().lines().map(owner_lines::words).collect();
    let (mut n, mut lines, mut with_answer, mut all) = (0, 0, Vec::new(), Vec::new());
    for f in std::fs::read_dir(&dir).unwrap().flatten().filter(|f| f.path().extension().is_some_and(|e| e == "json")) {
        let rec: Value = serde_json::from_slice(&std::fs::read(f.path()).unwrap()).unwrap();
        let msgs = rec["messages"].as_array().unwrap();
        for (i, m) in msgs.iter().enumerate().filter(|(_, m)| m["info"]["summary"] == true && m["info"]["time"]["created"].as_u64().unwrap() >= since) {
            n += 1;
            let text = message_text(m);
            let text = rollup::summary_alone(&text);
            let (quoting, answering) = owner_lines::credited(text);
            lines += quoting;
            with_answer.extend(answering.into_iter().map(|l| json!({ "session": rec["info"]["title"], "at": i, "line": l })));
            let now = owner_lines::true_writers(text, &msgs[..i], |w| his.iter().any(|t| t.contains(w)));
            for (a, b) in text.lines().zip(now.lines()).filter(|(a, b)| a != b) {
                all.push(json!({ "session": rec["info"]["title"], "at": i, "before": a, "after": b }));
            }
        }
    }
    std::fs::write(std::env::var("OWNER_LINES_OUT").unwrap(), json!({ "roll_ups": n, "credited": lines, "with_answer": with_answer, "changed": all }).to_string()).unwrap();
}
