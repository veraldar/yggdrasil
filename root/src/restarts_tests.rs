//! R1227-38: which restarts were nobody's plan, and what MAIN reads about them.

use super::*;
use crate::tree::tests::{sess, tree_state};

fn dir(tag: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("ygg-restart-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// A death leaves a sign of life and no stop. BASE: nothing tells one start from the other.
#[test]
fn r1227_38_a_death_is_told_from_a_stop() {
    let d = dir("death");
    let host = || Some("boot-a".to_string());
    put(&d, ".alive", &json!({ "boot": "p1", "at": 1_000_000, "host": "boot-a" }));
    assert_eq!(death_on(&d, Some("p1"), host()), Some((1_000_000, false)));
    assert_eq!(death_on(&d, Some("p1"), Some("boot-b".into())), Some((1_000_000, true)), "12-31 07:36: the computer went down");
    // a first start; a process from before this file; a deploy's drain
    assert_eq!(death_on(&d, None, host()), None);
    assert_eq!(death_on(&d, Some("p0"), host()), None);
    put(&d, ".stopping", &json!({ "boot": "p1", "until": 1_060_000 }));
    assert_eq!(death_on(&d, Some("p1"), host()), None);
    // the drain no restart followed: it died an hour later
    put(&d, ".alive", &json!({ "boot": "p1", "at": 5_000_000, "host": "boot-a" }));
    assert_eq!(death_on(&d, Some("p1"), host()), Some((5_000_000, false)));
    // this process writes both itself, and a drain called off is none
    alive(&d);
    stopping(&d, Some(now_ms() + 60_000));
    assert_eq!(death(&d, Some(crate::boot_id())), None);
    stopping(&d, None);
    assert!(death(&d, Some(crate::boot_id())).is_some_and(|(_, down)| !down));
    let _ = std::fs::remove_dir_all(&d);
}

#[test]
fn r1227_38_the_cause_is_what_the_journal_says() {
    let of = |l: &[&str]| end_of_unit(&l.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(of(&["x.service: A process of this unit has been killed by the OOM killer.", "x.service: Main process exited, code=killed, status=9/KILL"]).as_deref(), Some("killed for memory"));
    assert_eq!(of(&["x.service: Failed with result 'oom-kill'."]).as_deref(), Some("killed for memory"));
    assert_eq!(of(&["x.service: Main process exited, code=exited, status=101/n/a", "x.service: Failed with result 'exit-code'."]).as_deref(), Some("exit 101"));
    assert_eq!(of(&["x.service: Main process exited, code=dumped, status=6/ABRT"]).as_deref(), Some("crashed (signal ABRT)"));
    assert_eq!(of(&["x.service: Main process exited, code=killed, status=9/KILL"]).as_deref(), Some("killed (signal KILL)"));
    assert_eq!(of(&["Started x.service.", "x.service: Consumed 5min CPU time."]), None);
}

/// MAIN gets one report of it, which makes it answer, with the time, the cause and the cut sessions by name.
#[tokio::test]
async fn r1227_38_main_is_told_when_why_and_what_was_cut() {
    let st = tree_state("restart-told");
    for (id, title, agent) in [("main", "[MAIN]", "coordinator"), ("lead", "Bread lead", "lead")] {
        let (k, mut s) = sess(id, title, None, json!({}));
        s.info["agent"] = json!(agent);
        st.sessions.lock().unwrap().insert(k, s);
    }
    let at = now_ms() - 90_000;
    tell(&st, at, true, &[("Bread lead".into(), true), ("Cup lead".into(), false)]);
    let ev = st.sessions.lock().unwrap()["main"].inbox.last().cloned().expect("filed with MAIN");
    let wake = crate::tree::door_wake_text(&[ev]);
    for w in [crate::usage::short_time(at).as_str(), "the computer itself went down", "2 running replies were cut", "Taken up again by the brain: \"Bread lead\"", "need a new message: \"Cup lead\"", crate::tree::OUTCOME_ASK] {
        assert!(wake.contains(w), "{w} is not in: {wake}");
    }
    assert!(st.sessions.lock().unwrap()["lead"].inbox.is_empty());
    let _ = std::fs::remove_dir_all(st.data_dir.as_path());
}
