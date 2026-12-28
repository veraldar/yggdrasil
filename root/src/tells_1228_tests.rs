//! 12-28 evaluation (R1228-8 … R1228-10): what the owner was told that they had been told already, or that was never
//! meant for them. The texts are the sessions' and the brain's own, from MAIN's record of the night of 12-27.
//! (R1228-7, the apps' on/off lines: mods_tests.rs.)

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;
use crate::claim_guard_tests::{Scripted, says, scripted};
use crate::{BRAIN_SAID_MARK, message_text, with_session};

const GREEN: &str = "[trunk] ✓ release 20261228-0018-27a3d05f: no worse in its first 45 minutes (live since 00:27; first byte p95, your devices: 74 ms → 11 ms (no route with 20+ of them on both sides); 5xx: 0 in 58 min → 0 in 45 min; failed test requests: 0 in 58 min → 0 in 45 min) — report only";
const WORSE: &str = "[trunk] ! worse after release 20261227-1610-ed756b08: first byte p95 (api.roots 610 ms → 976 ms, median 237 ms → 397 ms) (live since 16:34) — report only";
const NO_BASELINE: &str = "[trunk] release 20261227-1610-ed756b08 (live since 16:34): no baseline to compare with (the meter has 12 minutes from the hour before it) — report only";

async fn wait_for(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..200 {
        if ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("never: {what}");
}

fn inbox(m: &Scripted, main: &str) -> Vec<Value> {
    m.st.sessions.lock().unwrap()[main].inbox.clone()
}

/// MAIN's inbox after `line` was posted by a watcher.
async fn filed(m: &Scripted, main: &str, line: &str) -> Value {
    let before = inbox(m, main).len();
    external_report(&m.st, main, line);
    wait_for("the line is filed", || inbox(m, main).len() > before).await;
    inbox(m, main).pop().unwrap()
}

/// R1228-8: a green check is on record and nothing else: no wake (the sweep's neither), no line in the owner's next
/// turn. One that found something, compared nothing, or says more than the one line still wakes MAIN.
#[tokio::test]
async fn a_green_release_check_is_filed_and_wakes_nobody() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("(quiet)")]);
    let ev = filed(&m, &main, GREEN).await;
    assert!(!m.st.wakes.lock().unwrap().contains(&main), "no wake is on the way: {ev}");
    assert!(door_pending_sweep(&m.st).is_empty(), "and the minute sweep starts none");
    assert_eq!(owner_inbox_lines(&m.st, &main), [""; 0], "the owner's next message does not bring it either");
    assert_eq!(ev["body"], GREEN, "it is on record");
    for line in [WORSE.to_string(), NO_BASELINE.into(), format!("{GREEN}\n[trunk] ! 3 requests failed"), "✓ the backup is done — /api/artifact/backup.html".into()] {
        let ev = filed(&m, &main, &line).await;
        assert!(ev["relevance"] == "worth_knowing" && m.st.wakes.lock().unwrap().contains(&main), "{line}: {ev}");
        m.st.wakes.lock().unwrap().remove(&main);
    }
    // a wake for something else does not carry it
    let taken = take_events(&m.st, &main, true);
    assert_eq!(taken.len(), 4, "{taken:?}");
    assert!(taken.iter().all(|e| e["body"] != GREEN), "{taken:?}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// One session's reports to MAIN, one wake each: is the news of the last one told already?
fn news_told(tag: &str, reports: &[&str]) -> bool {
    let st = tree_state(tag);
    {
        let mut m = st.sessions.lock().unwrap();
        let (k, mut s) = sess("main", "[MAIN]", None, json!({}));
        s.info["agent"] = json!("coordinator");
        m.insert(k, s);
    }
    let mut last = Value::Null;
    for (i, body) in reports.iter().enumerate() {
        let mut e = json!({ "id": format!("e{i}"), "at": 1_000 + i, "from": "ses_integrator", "title": "Release integrator", "status": "stalled", "headline": "h",
            "summary": "", "needs": "", "relevance": "worth_knowing", "body": body, "delivered": true });
        settle_peer_event(&mut e, None);
        assert!(e["news"].is_string(), "it says something is live: {body}");
        with_session(&st, "main", |s| s.inbox.push(e.clone()));
        let mut evs = vec![e];
        mark_repeat_asks(&st, "main", &mut evs);
        last = evs.remove(0);
    }
    assert_eq!(last["news_told"] != true, door_wake_text(&[last.clone()]).contains(OUTCOME_ASK), "told news is not ordered told again: {last}");
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
    last["news_told"] == true
}

const WEATHER: &str = "RESULT: **The weather icon is live at home since 00:08**, in release 20261227-2256-85b12104. I opened the live pages at phone size.";
const TRAIN: &str = "RESULT: Train 18 is live at home since 11:42 as `20261227-1033-f4ec3c6a`. The six joined roots still run the old version.";
const HEAD: &str = "The app and brain half of the second head is live at home since 02:04:00, in release `20261227-0130-8147db27`.";

/// R1228-9: the same release in other words is told news.
#[test]
fn a_release_told_before_is_not_new_in_other_words() {
    for (i, reports) in [
        // #10157, then #10160: "it" is the release the sentence before names
        vec![WEATHER, "That was the late notice for the weather release (20261227-2256-85b12104). It went live at 00:08; I've already checked and reported it, so nothing more to do there.\n\nThe voice agent is still on its way."],
        vec![
            "The app part has been live since 14:43 as release 20261227-1213-1b63a4da.",
            "The app release is live and checked: 20261227-1213-1b63a4da, on hub-app and hub-app-tailnet.",
        ],
        vec![HEAD, "This wake reports the home deploy I've already checked: 20261227-0130-8147db27 has been live since 02:04:00."],
        // by its commit alone, and after home and the roots were each told
        vec![HEAD, "Release `8147db27` is live at home, and all is well."],
        vec![
            TRAIN,
            "All six joined roots are live on this morning's release, 20261227-1033-f4ec3c6a; each passed its checks.",
            "This morning's release, 20261227-1033-f4ec3c6a, is live on home and all six joined roots, and its first hour was no worse.",
        ],
    ]
    .iter()
    .enumerate()
    {
        assert!(news_told(&format!("r1228-told-{i}"), reports), "{}", reports.last().unwrap());
    }
}

/// … and what was not told stays news: another release, the same one on more roots, or one nobody can tell apart.
#[test]
fn news_of_another_release_or_another_place_is_still_news() {
    for (i, reports) in [
        vec![WEATHER, "RESULT: **The speech-to-text switch is live since 00:27.** The voice agent runs release 20261228-0018-27a3d05f."],
        vec![HEAD, "Release `8147db27` is live on home and all six roots."],
        vec![TRAIN, "All six joined roots are live on this morning's release, 20261227-1033-f4ec3c6a; each passed its checks."],
        // the release named after the news may be the next one, and a date is no release
        vec![WEATHER, "The mute key is live since 19:35. Release 20261227-2256-85b12104 has nothing to do with it."],
        vec!["The page is live since 20261227.", "The film is live since 20261227, with sound."],
        // the first report only said that this release comes next
        vec!["The mute key is live since 19:35. Release 20261227-2256-85b12104 comes next.", WEATHER],
    ]
    .iter()
    .enumerate()
    {
        assert!(!news_told(&format!("r1228-new-{i}"), reports), "{}", reports.last().unwrap());
    }
    let roots = ["thor".to_string(), "loki".to_string()];
    let told = ["Release 8147db27 is live on thor."];
    assert!(crate::news::release_told("8147db27 is live on thor since 02:10.", "", &told, &roots));
    assert!(!crate::news::release_told("8147db27 is live on loki since 02:12.", "", &told, &roots), "one root at a time");
    assert!(!crate::news::release_told("8147db27 is live at home since 02:14.", "", &told, &roots));
}

/// R1228-10: MAIN copied the mark of the brain's own lines into its reply, with lines the brain never wrote
/// (#10145). What is stored and shown has neither.
#[tokio::test]
async fn the_brains_mark_never_stands_in_a_reply() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let copied = format!(
        "The weather fix is not deployed yet.\n\n{BRAIN_SAID_MARK} (apps): weather on for home — tap ⋮, then the cloud\n\n- **{BRAIN_SAID_MARK}** (apps): weather off for home\n\nThat tap puts the site on the record."
    );
    m.set(vec![says(&copied)]);
    let reply = m.turn(&main, "is the weather icon there?").await;
    assert_eq!(message_text(&reply), "The weather fix is not deployed yet.\n\nThat tap puts the site on the record.");
    let stored = m.st.sessions.lock().unwrap()[&main].messages.iter().map(message_text).collect::<Vec<_>>().join("\n");
    assert!(!stored.contains("posted in this chat"), "{stored}");
    // a reply that is nothing else keeps what it says
    m.set(vec![says(&format!("{BRAIN_SAID_MARK} (trunk alert): the trunk answers again"))]);
    assert_eq!(message_text(&m.turn(&main, "is the trunk up?").await), "the trunk answers again");
    // a session that writes about the mark is left alone, and so is a reply without one
    for said in [format!("I fixed `{BRAIN_SAID_MARK}` in main.rs."), format!("const MARK: &str = \"{BRAIN_SAID_MARK}\";"), "One.\n\n\nTwo.  ".into()] {
        assert_eq!(crate::strip_brain_said(&said), said);
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}
