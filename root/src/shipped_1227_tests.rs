//! Evaluation 12-27, R1227-16..18: after a deploy MAIN's tree and `session_read` say "LIVE since" on the card of the
//! session whose commit runs, and the facts beside a roll-up name every unit's release and what the day's releases merged.
//! The file is the one scripts/routes-live.py writes (its own rules: scripts/routes-live-test.py).

use super::claim_guard_tests::{Scripted, scripted};
use super::*;

const FIX: &str = "5a4c6954aa11bb22cc33dd44ee55ff6677889900";
const BASE: &str = "46097093aa11bb22cc33dd44ee55ff6677889900";
const APP: &str = "20261226-0929-569cf86d";
const BRAIN: &str = "20261226-0911-b2b78df4";

fn deployed(m: &Scripted, live: &[(&str, u64, u64)]) {
    let commits: serde_json::Map<String, Value> = live.iter().map(|(c, since, made)| (c.to_string(), json!([since, made]))).collect();
    let f = json!({ "release": APP, "at": now_ms(), "routes": [], "commits": commits,
        "units": { "app": APP, "app-tailnet": APP, "brain": BRAIN, "bridge": "20261225-2147-e67092ad" },
        "releases": [
            { "id": BRAIN, "at": 1_798_272_660_000u64, "units": ["brain", "app"], "branches": ["fix/roots-slow (7e382763)"], "more": 0 },
            { "id": APP, "at": 1_798_274_400_000u64, "units": ["app", "app-tailnet"], "branches": ["feat/plan-comments (5a4c6954)"], "more": 2 } ] });
    std::fs::write(m.st.data_dir.join("routes-live.json"), f.to_string()).unwrap();
}

/// A session of MAIN's whose card and last answer say `text`.
fn reported(m: &Scripted, main: &str, text: &str) -> String {
    let id = m.session("Plan page comments", "junior", Some(main));
    with_session(&m.st, &id, |s| {
        s.info["card"] = json!({ "status": "done", "headline": text, "summary": text });
        let mut a = make_message(&id, "assistant", vec![text_part(text)]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    id
}

fn line(m: &Scripted, main: &str, id: &str) -> String {
    tree::snapshot(&m.st, main).lines().find(|l| l.contains(id)).unwrap_or_default().to_string()
}

#[tokio::test]
async fn a_card_says_live_since_once_a_deploy_carries_its_commit() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let id = reported(&m, &main, "Comments on plan pages: branch feat/plan-comments @ 5a4c6954 (on 46097093) pushed, not live yet.");
    let born = m.st.sessions.lock().unwrap()[&id].info["time"]["created"].as_u64().unwrap();
    let since = now_ms() + 60_000;
    let when = crate::usage::short_time(since);
    // no deploy record (a joined root), and a deploy that holds only the release it was cut from
    assert!(!line(&m, &main, &id).contains("LIVE since"));
    deployed(&m, &[(BASE, since, born - 5_000)]);
    assert!(!line(&m, &main, &id).contains("LIVE since"), "the base a report names was live all along: {}", line(&m, &main, &id));
    // the deploy that carries it: the card's own words are the session's and stay, the log's stand beside them
    deployed(&m, &[(BASE, since, born - 5_000), (FIX, since, born + 1_000)]);
    let l = line(&m, &main, &id);
    assert!(l.contains("not live yet") && l.contains(&format!("LIVE since {when} (commit 5a4c6954, from the deploy log)")), "{l}");
    let read = tree::read(&m.st, &main, &json!({ "id": id }));
    let read = read.output;
    assert!(read.contains(&format!("LIVE since {when} (commit 5a4c6954")), "{read}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn one_live_half_never_reads_as_all_of_it() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let id = reported(&m, &main, "App half 5a4c6954aa11 shipped; brain half 9988776b pushed. Call +33 6123456789, 1700000 rows.");
    deployed(&m, &[(FIX, now_ms(), now_ms() + 1_000)]);
    let l = line(&m, &main, &id);
    assert!(l.contains("(commit 5a4c6954; not seen live: 9988776b, from the deploy log)"), "{l}");
    // digits only, and a commit that runs (one short id in 43); a count beside it is no commit and is not named
    let id = reported(&m, &main, "Pushed @ 85409058, not live yet; 1700000 rows.");
    deployed(&m, &[("85409058aa11bb22cc33dd44ee55ff6677889900", now_ms(), now_ms() + 1_000)]);
    let l = line(&m, &main, &id);
    assert!(l.contains("(commit 85409058, from the deploy log)"), "{l}");
    // a commit nobody deployed says nothing at all
    let id = reported(&m, &main, "Branch pushed @ 9988776b, facade and 1234567.");
    assert!(!line(&m, &main, &id).contains("LIVE since"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn the_facts_beside_a_roll_up_name_each_units_release_and_what_the_day_merged() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    with_session(&m.st, &main, |s| {
        let ask = make_message(&main, "user", vec![json!({ "type": "compaction", "auto": true })]);
        let mut sum = make_message(&main, "assistant", vec![text_part("Release 0929 went out.")]);
        sum["info"]["summary"] = json!(true);
        sum["info"]["mode"] = json!("compaction");
        sum["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(ask);
        s.messages.push(sum);
        s.messages.push(make_message(&main, "user", vec![text_part("are plan comments live?")]));
    });
    let context = || {
        let msgs = m.st.sessions.lock().unwrap()[&main].messages.clone();
        let (convo, _) = assemble(&m.st, &main, &msgs, Mode::Live);
        convo.iter().filter_map(|c| c["content"].as_str()).find(|c| c.contains("Facts known now")).unwrap().to_string()
    };
    let bare = context();
    assert!(!bare.contains("that is the brain's") && !bare.contains("merged"), "no deploy record, no such words: {bare}");
    deployed(&m, &[]);
    let c = context();
    assert!(c.contains(&format!("the live release is {} (that is the brain's; app, app-tailnet run {APP}; bridge runs 20261225-2147-e67092ad)", rollup::live_release_id())), "{c}");
    assert!(c.contains(&format!("{BRAIN} (brain, app): fix/roots-slow (7e382763)\n")), "{c}");
    assert!(c.contains(&format!("{APP} (app, app-tailnet): feat/plan-comments (5a4c6954) · +2 more\n")), "{c}");
    assert_eq!(c, context(), "the same bytes until the next deploy (the cached prefix)");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// Both halves together: a real git tree and deploy log, the script `hub-units.sh deploy` runs, and MAIN's view of it.
#[tokio::test]
async fn a_deploy_reaches_the_card_and_the_roll_up_facts() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let (tree_dir, hub) = (m.dir.join("shipped-tree"), m.dir.join("shipped-hub"));
    std::fs::create_dir_all(tree_dir.join("branch")).unwrap();
    std::fs::create_dir_all(hub.join("logs")).unwrap();
    let git = |args: &[&str]| {
        let o = std::process::Command::new("git").arg("-C").arg(&tree_dir).args(["-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    };
    let commit = |file: &str, message: &str| {
        std::fs::write(tree_dir.join("branch").join(file), message).unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-qm", message]);
        git(&["rev-parse", "--short=8", "HEAD"])
    };
    let deploy = |units: &str| {
        let id = format!("20261226-0929-{}", git(&["rev-parse", "--short=8", "HEAD"]));
        let line = json!({ "id": id, "switch_ms": now_ms(), "up_ms": now_ms(), "ok": true, "what": format!("deploy: {units}") });
        let log = hub.join("logs/deploys.jsonl");
        std::fs::write(&log, format!("{}{line}\n", std::fs::read_to_string(&log).unwrap_or_default())).unwrap();
        let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/routes-live.py");
        let o = std::process::Command::new("python3").arg(script).arg(&hub).arg(&tree_dir).arg(m.st.data_dir.join("routes-live.json")).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        id
    };
    git(&["init", "-qb", "main"]);
    commit("a.ts", "start");
    let before = deploy("hub-brain hub-app");
    git(&["checkout", "-qb", "feat/plan-comments"]);
    let fix = commit("b.ts", "comments on plan pages");
    git(&["checkout", "-q", "main"]);
    git(&["merge", "-q", "--no-ff", "-m", "release-1226: merge feat/plan-comments", "feat/plan-comments"]);
    let id = reported(&m, &main, &format!("Pushed @ {fix}, not live yet."));
    // (git keeps whole seconds: the session began before the commit it made)
    with_session(&m.st, &id, |s| s.info["time"]["created"] = json!(now_ms() - 60_000));
    assert!(!line(&m, &main, &id).contains("LIVE since"), "merged is not deployed");
    let app = deploy("hub-app");
    assert!(line(&m, &main, &id).contains(&format!("(commit {fix}, from the deploy log)")), "{}", line(&m, &main, &id));
    let facts = rollup::facts_line("root", "m", &before, &shipped::load(&m.st.data_dir));
    assert!(facts.contains(&format!("the live release is {before} (that is the brain's; app runs {app})")), "{facts}");
    assert!(facts.contains(&format!("{app} (app): feat/plan-comments\n")), "{facts}");
    let _ = std::fs::remove_dir_all(&m.dir);
}
