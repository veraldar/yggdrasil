//! Evaluation 2027-01-01, R0101-32..36: what MAIN's replies and the cards call live, shipped, gone, green or quiet is what
//! the deploy log, the report and the sessions say. The sentences are MAIN's own, by message number.

use super::claim_guard_tests::{Scripted, calls, says, scripted};
use super::*;

const GONE_11529: &str = "The \"account & devices ›\" button is gone from the settings page — 990 unit tests pass and the trunk link to `/account` still works; its browser check on a twin runs behind the release gates and will report when done.";
const LIVE_11593: &str = "Meanwhile: the settings-button removal is confirmed done and live (994 tests green), and the device-trust list is switched off.";
const SHIPPED_11401: &str = "Train 42 is live: the 12 lost-twelve items, the schedule app 0.2.0, the hub-open, session-links and removal fixes all shipped.";

/// A repository, a deploy log and the script `hub-units.sh deploy` runs on them, beside a scripted MAIN.
struct Ship {
    m: Scripted,
    main: String,
    tree: PathBuf,
    hub: PathBuf,
}

impl Ship {
    async fn new() -> Ship {
        let m = scripted().await;
        let main = m.session("[MAIN]", "coordinator", None);
        let (tree, hub) = (m.dir.join("ship-tree"), m.dir.join("ship-hub"));
        std::fs::create_dir_all(tree.join("branch")).unwrap();
        std::fs::create_dir_all(hub.join("logs")).unwrap();
        let s = Ship { m, main, tree, hub };
        s.git(&["init", "-qb", "main"]);
        s.commit("start");
        s.deploy("hub-brain hub-app");
        s
    }
    fn git(&self, args: &[&str]) -> String {
        let o = std::process::Command::new("git").arg("-C").arg(&self.tree).args(["-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    }
    fn commit(&self, message: &str) -> String {
        std::fs::write(self.tree.join("branch").join(format!("{}.ts", message.replace(['/', ' '], "-"))), message).unwrap();
        self.git(&["add", "-A"]);
        self.git(&["commit", "-qm", message]);
        self.git(&["rev-parse", "--short=8", "HEAD"])
    }
    /// A branch with one commit of its own, not merged.
    fn branch(&self, name: &str) -> String {
        self.git(&["checkout", "-qb", name]);
        // (a commit word is told from a number by its letters: try until the id has both)
        let id = (0..40).map(|n| self.commit(&format!("{name} {n}"))).find(|c| shipped::reads_as_commit(c)).unwrap();
        self.git(&["checkout", "-q", "main"]);
        id
    }
    fn merge(&self, name: &str) {
        self.git(&["merge", "-q", "--no-ff", "-m", &format!("Merge {name}"), name]);
    }
    fn deploy(&self, units: &str) {
        let id = format!("20261231-2248-{}", self.git(&["rev-parse", "--short=8", "HEAD"]));
        let log = self.hub.join("logs/deploys.jsonl");
        let line = json!({ "id": id, "switch_ms": now_ms(), "up_ms": now_ms(), "ok": true, "what": format!("deploy: {units}") });
        std::fs::write(&log, format!("{}{line}\n", std::fs::read_to_string(&log).unwrap_or_default())).unwrap();
        let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/routes-live.py");
        let o = std::process::Command::new("python3").arg(script).arg(&self.hub).arg(&self.tree).arg(self.m.st.data_dir.join("routes-live.json")).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
    }
    /// A session of MAIN's that reported `text` as done, begun a minute before its commits.
    fn reported(&self, title: &str, text: &str) -> String {
        let id = self.m.session(title, "junior", Some(&self.main));
        with_session(&self.m.st, &id, |s| {
            s.info["time"]["created"] = json!(now_ms() - 60_000);
            s.info["card"] = json!({ "status": "done", "done_at": now_ms(), "headline": text, "summary": text });
            let mut a = make_message(&id, "assistant", vec![text_part(text)]);
            a["info"]["time"]["completed"] = json!(now_ms());
            s.messages.push(a);
        });
        id
    }
    /// MAIN answers with `script`; what it said in the end, and how many calls that took.
    async fn turn(&self, script: &[&str]) -> (String, usize) {
        let before = self.m.n();
        let mut all: Vec<Value> = (0..before).map(|_| says("-")).collect();
        all.extend(script.iter().map(|t| says(t)));
        self.m.set(all);
        let reply = self.m.turn(&self.main, "what is new?").await;
        (message_text(&reply), self.m.n() - before)
    }
    fn line(&self, id: &str) -> String {
        tree::snapshot(&self.m.st, &self.main).lines().find(|l| l.contains(id)).unwrap_or_default().to_string()
    }
}

/// R0101-32: #11529 and #11593. The session had reported "done", so the guard let "gone" and "live" pass, 95 minutes
/// before a release held the commit.
#[tokio::test]
async fn r0101_32_gone_and_live_are_checked_against_the_deploy_log() {
    let s = Ship::new().await;
    let fix = s.branch("fix/settings-no-account-row");
    s.reported("Settings page button removal", &format!("The \"account & devices ›\" row is removed from the settings page. Branch: `fix/settings-no-account-row`, commit `{fix}`. 994 tests pass."));
    for claim in [GONE_11529, LIVE_11593] {
        let (text, n) = s.turn(&[claim, "The settings button's removal is pushed and waits for the next release."]).await;
        assert_eq!(n, 2, "one retry: {claim}");
        let note = s.m.last_user(s.m.n() - 1);
        assert!(note.contains("NOT LIVE") && note.contains(&fix) && note.contains("Settings page button removal"), "{note}");
        assert!(text.contains("waits for the next release") && !text.contains("not live yet:"), "{text}");
    }
    // said again after the retry: the owner reads what is true under it
    let (text, n) = s.turn(&[GONE_11529]).await;
    assert_eq!(n, 2);
    assert!(text.ends_with(&format!("(not live yet: \"Settings page button removal\", commit {fix})")), "{text}");
    // the other arm: merged is not deployed, deployed is
    s.merge("fix/settings-no-account-row");
    assert_eq!(s.turn(&[GONE_11529, "ok"]).await.1, 2, "merged, not deployed");
    s.deploy("hub-app");
    let (text, n) = s.turn(&[GONE_11529]).await;
    assert!(n == 1 && !text.contains("not live yet"), "{n} {text}");
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32, by commit and by branch: no session need have named it.
#[tokio::test]
async fn r0101_32_a_commit_or_a_branch_is_looked_up_itself() {
    let s = Ship::new().await;
    let fix = s.branch("fix/removal-before-sync");
    for claim in [
        SHIPPED_11401.to_string(),
        format!("The fix (`{fix}`) is live at home."),
        format!("The repair is pushed as `{fix}`; it is live now."),
        "`fix/removal-before-sync` is shipped.".to_string(),
        "Train 42 is live and the slow removal before sync is gone.".to_string(),
    ] {
        let (_, n) = s.turn(&[&claim, "It waits for the next train."]).await;
        assert_eq!(n, 2, "one retry: {claim}");
        assert!(s.m.last_user(s.m.n() - 1).contains(&fix), "{claim}");
    }
    // no claim, another place, another project's commit, a condition, a question
    for fine in [
        format!("The fix (`{fix}`) is pushed, not live yet."),
        format!("`{fix}` goes live with the next train."),
        format!("The fix (`{fix}`) is live on sigyn."),
        "The skin pack (`b72a1649`) is live.".to_string(),
        format!("Once `{fix}` is live I close the lead."),
        format!("The release is being deployed: `{fix}`."),
        format!("The weather icon is live, and the switch (`{fix}`) is queued."),
        "The old triangle is gone from the page.".to_string(),
    ] {
        let (text, n) = s.turn(&[&fine]).await;
        assert!(n == 1 && !text.contains("not live yet:"), "{n} {text}");
    }
    s.merge("fix/removal-before-sync");
    s.deploy("hub-app");
    for claim in [SHIPPED_11401.to_string(), format!("The fix (`{fix}`) is live at home.")] {
        assert_eq!(s.turn(&[&claim]).await.1, 1, "true now: {claim}");
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-33: a card whose commit runs nowhere says so, with the commit.
#[tokio::test]
async fn r0101_33_a_card_says_not_live_and_the_commit() {
    let s = Ship::new().await;
    let fix = s.branch("fix/settings-no-account-row");
    let id = s.reported("Settings page button removal", &format!("Row removed, commit {fix}, 994 tests pass."));
    let other = s.reported("Schedule app", "0.2.0 built and served at home (b72a1649).");
    let want = format!("NOT LIVE: commit {fix} runs nowhere on this root yet (from the deploy log)");
    assert!(s.line(&id).contains(&want), "{}", s.line(&id));
    let read = tree::read(&s.m.st, &s.main, &json!({ "id": id })).output;
    assert!(read.contains(&want), "{read}");
    assert!(!s.line(&other).contains("LIVE"), "another project's commit is in no deploy log: {}", s.line(&other));
    // merged and deployed in the app alone, then the app's own unit
    s.merge("fix/settings-no-account-row");
    s.deploy("hub-brain");
    assert!(s.line(&id).contains("NOT LIVE"), "the app still runs the old one: {}", s.line(&id));
    s.deploy("hub-app");
    assert!(s.line(&id).contains("LIVE since") && !s.line(&id).contains("NOT LIVE"), "{}", s.line(&id));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-35: #11233 and #11571 ("Quiet"), #11745 (" quiet"), #11211 ("(q quiet)" under a real answer), #11447 ("Quiet."
/// over one).
#[tokio::test]
async fn r0101_35_quiet_in_any_of_its_forms_never_reaches_the_owner() {
    for t in ["Quiet", "Quiet.", " quiet", "**Quiet**", "(q quiet)", "(qu quiet)", "(Q quiet)."] {
        assert!(is_quiet(t), "{t:?}");
        let mut m = make_message("main", "assistant", vec![text_part(t)]);
        stamp_quiet(&mut m);
        assert_eq!(m["info"]["meta"]["internal"], json!(true), "{t:?}");
    }
    for t in ["Quiet night, all green", "All quiet.", "(very quiet)", "(so quiet)", "quietly", "Quiet?"] {
        assert!(!is_quiet(t), "{t:?}");
    }
    for (said, shown) in [
        ("All green: 23/23.\n\n(q quiet)", "All green: 23/23."),
        ("All green: 23/23. (q quiet)", "All green: 23/23."),
        ("Quiet.\n\n- Train 43 has no failures.", "- Train 43 has no failures."),
        ("Home is up.\n\nQuiet", "Home is up."),
        // a heading between lines, and words in brackets, are the answer's own
        ("Night:\nQuiet\nDay:\nBusy", "Night:\nQuiet\nDay:\nBusy"),
        ("The room is calm (very quiet)", "The room is calm (very quiet)"),
    ] {
        assert_eq!(strip_quiet_marker(said), shown, "{said:?}");
    }
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("All green: the seven red checks passed on every repeat (23/23).\n\n(q quiet)")]);
    let text = message_text(&m.turn(&main, "and the checks?").await);
    assert_eq!(text, "All green: the seven red checks passed on every repeat (23/23).");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R0101-36: #11627, #11601, #10875, #10213 and #10785, true lines about sessions at work, each marked "(not sent yet)"
/// while the route ledger had something open.
#[tokio::test]
async fn r0101_36_a_status_line_about_a_session_at_work_is_not_marked_unsent() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    for (t, status) in [("Owner UX review lead", "working"), ("Release integrator 12-24", "working"), ("Think level lead", "working"), ("Hidden news tab", "working"), ("Duplex lead", "done")] {
        let id = m.session(t, "junior", Some(&main));
        with_session(&m.st, &id, |s| s.info["card"] = json!({ "status": status, "headline": t }));
    }
    ledger::on_report(&m.st, &main, &json!({ "id": "e1", "at": now_ms(), "from": "ses_eval", "title": "Evaluation", "status": "done",
        "body": "ROUTE — what MAIN should pass on:\n1. Broken — the clock on the tile shows the wrong hour after midnight — one fix session" }));
    assert!(ledger::has_open_work(&m.st, &main), "the ledger has work open: status-like hand-offs are read");
    let turn = async |reply: &str| {
        let before = m.n();
        let mut all: Vec<Value> = (0..before).map(|_| says("-")).collect();
        all.push(says(reply));
        m.set(all);
        let text = message_text(&m.turn(&main, "where do things stand?").await);
        (text.ends_with("(not sent yet)"), m.n() - before)
    };
    for status in [
        "The call page is being polished — the oracle's second pass found one more real fault and the **Owner UX review lead** is on it, and train 44 follows one by one.",
        "The integrator is on it; the remaining test parts are still running.",
        "→ **Think level lead**: the \"auto\" level beat \"long\" on last night's replay. Nothing was sent in this turn.",
        "Nothing new is sent this turn: the headlines are with the news lead.",
        "Nothing new was sent this turn:\n\n- → Fix: tells and roll-ups — running, gates queued behind another build",
    ] {
        let (marked, n) = turn(status).await;
        assert!(!marked, "{status}");
        assert!(n == 1 || status.contains("replay"), "no retry either: {status}");
    }
    // the other arm: nobody at work has it, or the line says a hand-off of this turn
    for claim in ["The duplex lead is on it.", "The architect has the brief.", "Second lane dispatched → Think level lead.", "→ **Think level lead**: sent. Nothing else was sent."] {
        assert_eq!(turn(claim).await, (true, 2), "{claim}");
    }
    // and after a refused send "is on it" is read whoever is at work
    let before = m.n();
    let mut all: Vec<Value> = (0..before).map(|_| says("-")).collect();
    all.extend([calls("session_send", json!({ "id": "ses_gone", "message": "define it" })), says("The Owner UX review lead is on it.")]);
    m.set(all);
    assert!(message_text(&m.turn(&main, "and the storyboard?").await).ends_with("(not sent yet)"));
    let _ = std::fs::remove_dir_all(&m.dir);
}
