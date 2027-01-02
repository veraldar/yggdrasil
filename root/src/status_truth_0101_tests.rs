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
    /// The branch `name` takes main in, which is the trunk here.
    fn take_trunk(&self, name: &str) -> String {
        self.git(&["branch", "-f", "tree-next", "main"]);
        self.git(&["checkout", "-q", name]);
        self.git(&["merge", "-q", "--no-ff", "-m", "Merge tree-next", "tree-next"]);
        let head = self.git(&["rev-parse", "--short=8", "HEAD"]);
        self.git(&["checkout", "-q", "main"]);
        head
    }
    /// One more commit on the branch `name`.
    fn goes_on(&self, name: &str) -> String {
        self.git(&["checkout", "-q", name]);
        let id = (0..40).map(|n| self.commit(&format!("{name} later {n}"))).find(|c| shipped::reads_as_commit(c)).unwrap();
        self.git(&["checkout", "-q", "main"]);
        id
    }
    fn merge(&self, name: &str) {
        self.git(&["merge", "-q", "--no-ff", "-m", &format!("Merge {name}"), name]);
    }
    /// Deploys the head of main in `units`; the release's id.
    fn deploy(&self, units: &str) -> String {
        let id = format!("20261231-2248-{}", self.git(&["rev-parse", "--short=8", "HEAD"]));
        let log = self.hub.join("logs/deploys.jsonl");
        let line = json!({ "id": id, "switch_ms": now_ms(), "up_ms": now_ms(), "ok": true, "what": format!("deploy: {units}") });
        std::fs::write(&log, format!("{}{line}\n", std::fs::read_to_string(&log).unwrap_or_default())).unwrap();
        let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/routes-live.py");
        let o = std::process::Command::new("python3").arg(script).arg(&self.hub).arg(&self.tree).arg(self.m.st.data_dir.join("routes-live.json")).output().unwrap();
        assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        id
    }
    /// The commit `text` is found to call live though nothing runs it.
    fn stopped(&self, text: &str) -> Option<String> {
        live_claims::check(&self.m.st, &self.main, text).map(|c| c.commit)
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
    // under a reply that ends with its flat feeling plan, the note stands ahead of the plan (the app reads it only at the end)
    let plan = "feel calm \"removal\": focused /feel";
    let (text, _) = s.turn(&[&format!("{GONE_11529} {plan}")]).await;
    assert_eq!(text, format!("{GONE_11529}\n\n(not live yet: \"Settings page button removal\", commit {fix}) {plan}"));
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
        "Train 42 is live and the removal sync fix is shipped.".to_string(),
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
    // the word without its brackets, over or under MAIN's answer
    for (said, shown) in [("Quiet.\n\n- Train 43 has no failures.", "- Train 43 has no failures."), ("Home is up.\n\nQuiet", "Home is up.")] {
        m.set(vec![says(said)]);
        assert_eq!(message_text(&m.turn(&main, "and the train?").await), shown, "{said:?}");
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R0101-35: the word as a heading is the answer's own, and so is every "Quiet" of a session that is not the coordinator.
#[tokio::test]
async fn r0101_35_a_quiet_heading_stays_and_only_the_coordinator_has_the_bare_word() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    for answer in ["**Quiet**\n\nNo alerts between 01:00 and 07:00.", "**Quiet**\nNo alerts.\n\n**Busy**\nTwo deploys.", "Quiet\nNo alerts between 01:00 and 07:00."] {
        m.set(vec![says(answer)]);
        assert_eq!(message_text(&m.turn(&main, "how was the night?").await), answer);
    }
    // what every other session's reply goes through
    for answer in ["Quiet\n\nNo alerts between 01:00 and 07:00.", "The mode it should start in:\n\nQuiet"] {
        assert_eq!(strip_quiet_marker(answer), answer);
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R0101-35: the brain and the app read the marker by one table (branch/lib/station-hide.test.mjs reads it too).
#[test]
fn r0101_35_the_quiet_forms_are_the_same_in_the_app() {
    let forms: Value = serde_json::from_str(include_str!("../../branch/lib/quiet-forms.json")).unwrap();
    for (kind, quiet) in [("quiet", true), ("shown", false)] {
        let list = forms[kind].as_array().unwrap();
        assert!(list.len() > 10);
        let wrong: Vec<&Value> = list.iter().filter(|t| is_quiet(t.as_str().unwrap()) != quiet).collect();
        assert!(wrong.is_empty(), "{kind}: {wrong:?}");
    }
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
    // (all five answered a wake with reports, no message of the owner's)
    let turn = async |reply: &str| {
        let before = m.n();
        let mut all: Vec<Value> = (0..before).map(|_| says("-")).collect();
        all.push(says(reply));
        m.set(all);
        (message_text(&woken(&m, &main).await).ends_with("(not sent yet)"), m.n() - before)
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
    assert!(message_text(&woken(&m, &main).await).ends_with("(not sent yet)"));
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// A turn of MAIN's that no person began: reports woke it.
async fn woken(m: &Scripted, main: &str) -> Value {
    let turn = Turn { parts: vec![text_part("[inbox] Reports from your sessions since the user last heard from you: …")], modality: None, auto_turn: true, internal: true, origin: None, completes: None, from: None, digest_hint: None };
    let Ok((_, _, done)) = submit(&m.st, main, turn) else { panic!("submit refused") };
    tokio::time::timeout(Duration::from_secs(10), done).await.expect("turn timed out").unwrap().expect("turn failed")
}

/// MAIN with a lead at work and something open in the route ledger, so that status-like hand-offs are read.
async fn busy_lead() -> (Scripted, String) {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("Think level lead", "junior", Some(&main));
    with_session(&m.st, &lead, |s| s.info["card"] = json!({ "status": "working", "headline": "replay runs" }));
    ledger::on_report(&m.st, &main, &json!({ "id": "e1", "at": now_ms(), "from": "ses_eval", "title": "Evaluation", "status": "done",
        "body": "ROUTE — what MAIN should pass on:\n1. Broken — the clock on the tile shows the wrong hour after midnight — one fix session" }));
    m.set(vec![says("The Think level lead is on it.")]);
    (m, main)
}

/// R0101-36: asked where something stands, "the lead is on it" is the answer: no mark, no retry.
#[tokio::test]
async fn r0101_36_a_status_question_gets_its_status() {
    for (asked, unsent) in [("where is the think level work?", false), ("is the think level lead still at work?", false), ("make the picker smaller", true), ("the picker is missing", true)] {
        let (m, main) = busy_lead().await;
        let text = message_text(&m.turn(&main, asked).await);
        assert_eq!((text.ends_with("(not sent yet)"), m.n()), (unsent, if unsent { 2 } else { 1 }), "{asked}: {text}");
        let _ = std::fs::remove_dir_all(&m.dir);
    }
}

/// R0101-36: the owner asks for something, nothing is sent, and "the lead is on it" is said of that, however busy the lead.
#[tokio::test]
async fn r0101_36_on_the_owners_own_message_a_busy_lead_excuses_nothing() {
    let (m, main) = busy_lead().await;
    assert!(!message_text(&woken(&m, &main).await).ends_with("(not sent yet)"), "a status line in an answer to reports");
    assert!(message_text(&m.turn(&main, "make the picker smaller").await).ends_with("(not sent yet)"), "a hand-off nobody made");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// R0101-36: a true half of a sentence says nothing for the other half.
#[test]
fn r0101_36_each_clause_is_judged_alone() {
    let titles: Vec<String> = ["Owner UX review lead", "Fix: tells and roll-ups"].map(String::from).to_vec();
    let claim = |t: &str| claims::dispatch_claim_at(t, true, claims::AtWork { titles: &titles, turn: "" });
    for two in [
        "The Owner UX review lead is on it, and the architect has the brief.",
        "The Owner UX review lead is on it and the architect has the brief.",
        "The Owner UX review lead is on it; the architect has the brief.",
        "The Owner UX review lead is on it — the architect has the brief.",
        "The Owner UX review lead found one more fault, the architect is on it.",
        "The architect has the brief, and the Owner UX review lead is on it.",
        "It's with the architect, and the Owner UX review lead is on it.",
    ] {
        assert!(claim(two).is_some(), "{two}");
    }
    for fine in [
        "The Owner UX review lead is on it, and the picker follows.",
        "The Owner UX review lead found one more fault and is on it.",
        "The Owner UX review lead, too, is on it.",
        "The tells and roll-ups session is on it.",
        "The page is done, and it's with the Owner UX review lead.",
    ] {
        assert_eq!(claim(fine), None, "{fine}");
    }
}

/// R0101-36: "nothing was sent" counts for the whole reply only when it is said of the whole turn.
#[test]
fn r0101_36_nothing_sent_somewhere_is_not_nothing_sent() {
    let claim = |t: &str| claims::dispatch_claim_at(t, true, claims::AtWork::default());
    for sent in [
        "→ **Think level lead**: sent. Nothing was sent to sigyn.",
        "→ **Think level lead**: sent; nothing was sent twice.",
        "The architect has the brief.\nIn the form nothing is sent until you press the button.",
    ] {
        assert!(claim(sent).is_some(), "{sent}");
    }
    for nothing in [
        "→ **Think level lead**: the work it was sent is done. Nothing was sent in this turn.",
        "→ **Think level lead**: the work it was sent is done. Nothing new was sent.",
        "Nothing new is sent this turn: the architect has the brief.",
    ] {
        assert_eq!(claim(nothing), None, "{nothing}");
    }
}

/// The settings row's fix, pushed and in no release, and the session that reported it.
async fn row_fix() -> (Ship, String) {
    let s = Ship::new().await;
    let fix = s.branch("fix/settings-no-account-row");
    s.reported("Settings page button removal", &format!("The row is removed. Branch: `fix/settings-no-account-row`, commit `{fix}`."));
    (s, fix)
}

/// R0101-32: what was done to a thing stands between its name and "live", and hid the name.
#[tokio::test]
async fn r0101_32_installed_and_live_is_still_said_of_the_subject() {
    let (s, fix) = row_fix().await;
    for done in ["installed", "pushed", "merged, deployed", "finished", "green"] {
        let claim = format!("The settings-button removal is {done} and live.");
        assert_eq!(s.stopped(&claim), Some(fix.clone()), "{claim}");
    }
    let feed = s.branch("fix/feed");
    assert_eq!(s.stopped("The feed is live."), Some(feed), "a name that ends like a verb is a name");
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: trouble, or a thing of the workshop, that is gone is no work a release holds.
#[tokio::test]
async fn r0101_32_an_error_that_is_gone_is_no_release() {
    let (s, fix) = row_fix().await;
    for gone in ["The error in `FIX` is gone.", "The red test on `FIX` is gone after the rebase.", "The settings button session is gone."] {
        assert_eq!(s.stopped(&gone.replace("FIX", &fix)), None, "{gone}");
    }
    assert_eq!(s.stopped("The red test passed, and the settings button is gone."), Some(fix));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: a commit named beside what is live, for contrast, is not what is called live.
#[tokio::test]
async fn r0101_32_a_commit_after_while_or_without_is_another_matter() {
    let (s, fix) = row_fix().await;
    for beside in ["The app is live while `FIX` is tested.", "Train 46 is live without the repair `FIX`.", "Home is live, but `FIX` waits.", "Home is live ahead of `FIX`."] {
        assert_eq!(s.stopped(&beside.replace("FIX", &fix)), None, "{beside}");
    }
    assert_eq!(s.stopped(&format!("The repair is live at home with `{fix}`.")), Some(fix));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: the commit of the sentence before is meant by "it is live", not by a sentence that names its own thing.
#[tokio::test]
async fn r0101_32_only_it_points_at_the_commit_before() {
    let (s, fix) = row_fix().await;
    assert_eq!(s.stopped(&format!("`{fix}` is pushed for train 47; the tap-answers release is deployed and live.")), None);
    for it in ["it is live now", "it is merged and live", "both are live"] {
        assert_eq!(s.stopped(&format!("The repair is pushed as `{fix}`; {it}.")), Some(fix.clone()), "{it}");
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: one shared word out of two is no name.
#[tokio::test]
async fn r0101_32_the_worldtree_digest_is_not_the_branch_worldtree_live() {
    let s = Ship::new().await;
    let branch = s.branch("worldtree-live");
    assert_eq!(s.stopped("The worldtree digest is live since 14:55."), None);
    assert_eq!(s.stopped("The worldtree is live."), Some(branch));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: a branch nobody touched for two days is not what today's sentence is about.
#[tokio::test]
async fn r0101_32_a_branch_left_lying_is_no_proof() {
    let s = Ship::new().await;
    let film = s.branch("film-bw");
    assert_eq!(s.stopped("The film is live."), Some(film), "committed just now");
    s.git(&["checkout", "-q", "film-bw"]);
    let made = format!("@{} +0000", now_ms() / 1000 - 3 * 86400);
    let o = std::process::Command::new("git").arg("-C").arg(&s.tree).args(["-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false", "commit", "-q", "--amend", "--no-edit"]).env("GIT_COMMITTER_DATE", made).output().unwrap();
    assert!(o.status.success());
    s.git(&["checkout", "-q", "main"]);
    s.branch("fix/other");
    assert_eq!(s.stopped("The film is live."), None, "three days old");
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: work that runs and has all the words of the other's name may be what is meant.
#[tokio::test]
async fn r0101_32_a_name_that_running_work_has_too_is_no_proof() {
    let s = Ship::new().await;
    let check = s.branch("fix/rollup-check");
    assert_eq!(s.stopped("The rollup is live."), Some(check.clone()));
    s.branch("fix/rollup-order");
    s.merge("fix/rollup-order");
    s.deploy("hub-app");
    assert_eq!(s.stopped("The rollup is live."), None, "fix/rollup-order runs");
    assert_eq!(s.stopped("The rollup check (fix/rollup-check) is live."), Some(check), "its own name is its own");
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32 (fix/settings-no-account-row: its fix ran since 23:49, its head was a later merge of the trunk that no release
/// took): a branch is as live as its own commits.
#[tokio::test]
async fn r0101_32_a_merge_of_the_trunk_does_not_make_a_branch_not_live() {
    let s = Ship::new().await;
    s.branch("fix/settings-no-account-row");
    s.merge("fix/settings-no-account-row");
    s.deploy("hub-brain hub-app");
    let other = s.branch("fix/one-more-thing");
    s.merge("fix/one-more-thing");
    let head = s.take_trunk("fix/settings-no-account-row");
    let claims = ["The settings row fix (fix/settings-no-account-row) is live since 23:49.", "The settings account row is live."];
    for (turn, claim) in claims.iter().chain(&claims).enumerate() {
        // (the head asked for by its own id in between changes nothing)
        assert_eq!(s.stopped(claim), None, "{turn} {claim}");
        let _ = s.stopped(&format!("`{head}` is live."));
    }
    assert_eq!(s.stopped("fix/one-more-thing is live."), Some(other), "what the trunk brought is another's");
    // its own later commit waits, under a newer merge too
    let later = s.goes_on("fix/settings-no-account-row");
    assert_eq!(s.stopped(claims[0]), Some(later.clone()));
    s.branch("fix/third");
    s.merge("fix/third");
    s.take_trunk("fix/settings-no-account-row");
    assert_eq!(s.stopped(claims[0]), Some(later));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: a branch that took in another one, not the trunk, is not live before that one is.
#[tokio::test]
async fn r0101_32_a_branch_merged_into_another_counts_as_its_own() {
    let s = Ship::new().await;
    let waits = s.branch("fix/waits");
    s.git(&["branch", "-f", "tree-next", "main"]);
    s.git(&["checkout", "-qb", "fix/train"]);
    s.merge("fix/waits");
    s.git(&["checkout", "-q", "main"]);
    assert_eq!(s.stopped("`fix/train` is live."), Some(waits.clone()));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: who says that it was taken back claims nothing.
#[tokio::test]
async fn r0101_32_deployed_and_rolled_back_is_no_claim() {
    let (s, fix) = row_fix().await;
    for told in [
        "The settings-button removal was deployed at 20:47 and rolled back at 20:50.",
        "The settings-button removal was deployed at 20:47, then reverted.",
        "The settings-button removal went live at 20:47 but was taken back 3 minutes later.",
        "The settings-button removal was deployed at 20:47; it was rolled back at 20:50.",
        "The settings-button removal was deployed at 20:47 — rolled back at 20:50.",
        "`FIX` was deployed at 20:47 and has since been replaced.",
    ] {
        assert_eq!(s.stopped(&told.replace("FIX", &fix)), None, "{told}");
    }
    for claim in [
        "The settings-button removal is live and replaced the old row.",
        "The settings-button removal is live, and the other fix was rolled back.",
        "The settings-button removal is live and never rolled back.",
        "The settings-button removal is live; it is rolled back if a check fails.",
    ] {
        assert_eq!(s.stopped(claim), Some(fix.clone()), "{claim}");
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: a test copy is not this root, as a twin is not.
#[tokio::test]
async fn r0101_32_live_on_the_test_copy_is_another_place() {
    let (s, fix) = row_fix().await;
    assert_eq!(s.stopped("The settings-button removal is live on the test copy."), None);
    assert_eq!(s.stopped("The settings-button removal is live, tests pass."), Some(fix));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: a question that is gone from a list is no work a release holds.
#[tokio::test]
async fn r0101_32_a_question_gone_from_the_list_is_no_release() {
    let s = Ship::new().await;
    let ledger = s.branch("fix/route-ledger");
    assert_eq!(s.stopped("The route ledger question is gone from your list."), None);
    assert_eq!(s.stopped("The route ledger fix is live."), Some(ledger));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32 (12-31 #11493: "live on home as of 21:49 (commit …, release …)", deployed at 22:30): a full release id is
/// the release, not its commit.
#[tokio::test]
async fn r0101_32_a_release_is_live_when_a_unit_runs_exactly_that_one() {
    let s = Ship::new().await;
    let fix = s.branch("fix/one");
    s.merge("fix/one");
    let old = s.deploy("hub-brain hub-app");
    let next = s.branch("fix/two");
    s.merge("fix/two");
    let never = format!("20261231-2110-{next}");
    assert_eq!(s.stopped(&format!("Release `{old}` is live at home.")), None, "both units run it");
    let claims = [format!("Train 43 is live on home as of 21:49 (commit `{fix}`, release `{never}`): the link."), format!("Train 43 is live at home, release `{never}`."), format!("Release `{never}` is live.")];
    for claim in &claims {
        assert_eq!(s.stopped(claim), Some(next.clone()), "{claim}");
    }
    let (text, n) = s.turn(&[&claims[2]]).await;
    assert!(n == 2 && text.ends_with(&format!("(not live: no unit runs release {never})")) && s.m.last_user(s.m.n() - 1).contains("no unit of this root runs release"), "{n} {text}");
    // replaced in one unit, then in both
    let new = s.deploy("hub-app");
    assert_eq!(s.stopped(&format!("Release `{old}` is live.")), None, "the brain runs it still");
    s.deploy("hub-brain");
    assert_eq!(s.stopped(&format!("Release `{old}` is live.")), old.rsplit('-').next().map(String::from));
    for fine in [
        format!("Release `{new}` is live."),
        format!("The first fix is live since 00:08 in `{old}`."),
        format!("The old release `{old}` is gone since 14:38."),
        format!("Release `{old}` was live until 05:02."),
        format!("The app is live, and release `{never}` waits for tonight."),
        "Release `20261231-2110-b72a1649` is live.".to_string(),
    ] {
        assert_eq!(s.stopped(&fine), None, "{fine}");
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: that a release went live at 00:08 stays true when a newer one has replaced it; that it is live does not. One
/// that never went live went live at no time.
#[tokio::test]
async fn r0101_32_when_a_replaced_release_went_live_stays_true() {
    let s = Ship::new().await;
    s.branch("fix/one");
    s.merge("fix/one");
    let old = s.deploy("hub-brain hub-app");
    let next = s.branch("fix/two");
    let never = format!("20261231-2110-{next}");
    s.merge("fix/two");
    s.deploy("hub-brain hub-app");
    let head = old.rsplit('-').next().map(String::from);
    let past = |id: &str| {
        [
            format!("The weather release (`{id}`) went live at 00:08."),
            format!("Release `{id}` went live at home at 01:01."),
            format!("The weather icon works: release `{id}` shipped at 00:08, and the cloud is in the bar."),
            format!("Home's release `{id}` deployed at 19:12."),
            format!("Release `{id}` was deployed at 19:12."),
            format!("Release `{id}` has shipped."),
            format!("The gates of `{id}` are green; it went live at 01:01."),
        ]
    };
    for (fine, claim) in past(&old).iter().zip(past(&never)) {
        assert_eq!(s.stopped(fine), None, "{fine}");
        assert_eq!(s.stopped(&claim), Some(next.clone()), "{claim}");
    }
    for now in ["is live at home", "is live at home since 14:38", "has been live since 00:23", "is deployed at home", "deployed at 19:12 and is live at home", "deployed at 19:12; it is live now"] {
        let claim = format!("Release `{old}` {now}.");
        assert_eq!(s.stopped(&claim), head, "{claim}");
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: "the settings" alone are a place in the app, like "the page", and no name of the one branch that touches them.
#[tokio::test]
async fn r0101_32_the_settings_are_no_piece_of_work() {
    let (s, fix) = row_fix().await;
    assert_eq!(s.stopped("The settings are live on home."), None);
    assert_eq!(s.stopped("The settings-button removal is live on home."), Some(fix));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: an integrator's report speaks of everything: two of its words are no name for what it still has to ship.
#[tokio::test]
async fn r0101_32_two_words_out_of_a_report_are_no_name() {
    let s = Ship::new().await;
    let fix = s.branch("fix/one");
    s.reported("Release integrator", &format!("The comment field took a send button in commit `{fix}`."));
    assert_eq!(s.stopped("The comment field and the send button are live."), None);
    assert_eq!(s.stopped("The send button of the comment field is live."), Some(fix), "four of them are");
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: the deploy log holds the units of this root; the trunk is none of them.
#[tokio::test]
async fn r0101_32_live_on_the_trunk_is_another_place() {
    let s = Ship::new().await;
    let fix = s.branch("feat/device-roles");
    s.reported("Trunk device admin role", &format!("Built, commit `{fix}`."));
    for fine in ["The device roles are live on the trunk.", "The device list on the trunk is live."] {
        assert_eq!(s.stopped(fine), None, "{fine}");
    }
    assert_eq!(s.stopped("The trunk's device roles are live at home."), Some(fix));
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0101-32: a bare commit some unit does not run yet is never called live, the head of a release or not.
#[test]
fn r0101_32_a_commit_that_runs_in_part_is_unknown_and_a_release_is_not() {
    let id = "20261231-2230-f4d93592";
    let log = |git: &str, units: Value, part: &[&str]| -> shipped::Shipped { serde_json::from_value(json!({ "git": git, "at": 9, "units": units, "deploys": { "5": id }, "part": part })).unwrap() };
    let all = log("/none", json!({ "app": id }), &["f4d935920000000000000000000000000000000a"]);
    assert_eq!(all.stand("f4d93592"), shipped::Stand::Unknown);
    assert_eq!(all.stand(id), shipped::Stand::Live { since: 5, made: 5 });
    assert_eq!(log("/none", json!({ "app": id }), &[]).stand("f4d93592"), shipped::Stand::Live { since: 5, made: 5 }, "a commit no unit needed");
    assert_eq!(log("/none", json!({ "app": "20270101-0407-67fd23fd" }), &[]).stand(id), shipped::Stand::NotLive { made: 5 });
    assert_eq!(log("/none", json!({}), &[]).stand(id), shipped::Stand::Unknown, "no units in the log");
    assert_eq!(log("", json!({ "app": "20270101-0407-67fd23fd" }), &[]).stand(id), shipped::Stand::Unknown, "a file from before 01-01");
}

/// R0101-33: a repository that does not answer (its config is a pipe nobody writes to) holds no turn up, and the git it
/// was asked with is stopped.
#[test]
fn r0101_33_a_git_that_hangs_is_stopped() {
    let dir = std::env::temp_dir().join(format!("ygg-git-hangs-{}", new_id("t")));
    std::fs::create_dir_all(dir.join("objects")).unwrap();
    std::fs::create_dir_all(dir.join("refs")).unwrap();
    std::fs::write(dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    let pipe = dir.join("config");
    assert!(std::process::Command::new("mkfifo").arg(&pipe).status().unwrap().success());
    let log: shipped::Shipped = serde_json::from_value(json!({ "git": dir, "at": now_ms() })).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        log.learn(["commit 1a2b3c4d"]);
        let _ = tx.send((log.stand("1a2b3c4d"), log.branches().len()));
    });
    let got = rx.recv_timeout(Duration::from_secs(20));
    let name = dir.to_string_lossy().to_string();
    let asked = || std::fs::read_dir("/proc").unwrap().flatten().filter(|p| std::fs::read(p.path().join("cmdline")).is_ok_and(|c| String::from_utf8_lossy(&c).contains(&name))).count();
    let left = (0..50).find(|_| asked() == 0 || { std::thread::sleep(Duration::from_millis(100)); false }).is_none();
    // (whatever still waits for the pipe gets its end of file)
    let _ = std::process::Command::new("timeout").args(["2", "sh", "-c", ": > \"$0\""]).arg(&pipe).status();
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(got.ok(), Some((shipped::Stand::Unknown, 0)), "no answer in 20 s");
    assert!(!left, "the git is still there");
}

/// R0101-32 beside R1231-25: the mark is read out on a voice turn, whole, so it names the work and no id.
#[tokio::test]
async fn r0101_32_the_mark_is_spoken_without_an_id() {
    let s = Ship::new().await;
    let fix = s.branch("fix/settings-no-account-row");
    s.reported("Settings page button removal", &format!("The \"account & devices ›\" row is removed from the settings page. Branch: `fix/settings-no-account-row`, commit `{fix}`. 994 tests pass."));
    let never = format!("20261231-2110-{}", s.branch("fix/two"));
    let release = format!("Release `{never}` is live.");
    for (claim, heard, read) in [
        (GONE_11529, "(not live yet: \"Settings page button removal\")".to_string(), format!("commit {fix})")),
        (release.as_str(), "(not live: that release does not run here)".to_string(), format!("runs release {never})")),
    ] {
        for voice in [true, false] {
            let all: Vec<Value> = (0..s.m.n() + 2).map(|_| says(claim)).collect();
            s.m.set(all);
            let turn = Turn { parts: vec![text_part("what is new?")], modality: voice.then(|| "voice".to_string()), auto_turn: false, internal: false, origin: None, completes: None, from: None, digest_hint: None };
            let Ok((_, _, done)) = submit(&s.m.st, &s.main, turn) else { panic!("submit refused") };
            let reply = tokio::time::timeout(Duration::from_secs(20), done).await.expect("turn timed out").unwrap().expect("turn failed");
            let text = message_text(&reply);
            assert!(text.ends_with(if voice { &heard } else { &read }), "voice {voice}: {text}");
            assert!(!voice || !text[text.rfind('(').unwrap()..].contains(&fix), "{text}");
        }
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

// ── Evaluation 2027-01-02: R0102-23, R0102-24, R0102-29 ──

/// R0102-24 (01-01 #12349, "Release 50 is deployed", before it was): a release called by its number is its branch.
#[tokio::test]
async fn r0102_24_a_release_named_by_its_number_is_looked_up() {
    let s = Ship::new().await;
    let head = s.branch("release-0101-train50");
    for claim in [
        "Release 50 is deployed, and its voice repeats run on the other half of the machine.",
        "Train 50 shipped with no red, so the next one is free.",
        "Release 50 passed its gate and is live.",
        "**Release 50** is live at home.",
        "The comment fix is live in release 50.",
        "Release 50 is built; it is live now.",
    ] {
        let found = live_claims::check(&s.m.st, &s.main, claim).unwrap_or_else(|| panic!("passed: {claim}"));
        assert!(found.commit == head && (found.name == "release 50" || claim.contains("built;")), "{claim}: {found:?}");
    }
    for fine in [
        "Release 50 goes live at about 23:00.",
        "Once release 50 is live, I close the lead.",
        "Release 50's tests wait for the lock, and the comment page is live.",
        "Release 50 is live on sigyn.",
        "Version 1.50 is live, release 1.50.2 too.",
        "Release 77 is live.",
        "Is release 50 live?",
        "Release 50 is not live.",
    ] {
        assert_eq!(s.stopped(fine), None, "{fine}");
    }
    // the reply that says it is asked again once, as for a commit
    let (text, n) = s.turn(&["Release 50 is deployed.", "Release 50 is built and waits for its gate."]).await;
    assert!(n == 2 && text.ends_with("waits for its gate."), "{n} {text}");
    let note = s.m.last_user(s.m.n() - 1);
    assert!(note.contains("\"release 50\" is NOT LIVE") && note.contains(&head), "{note}");
    // a commit named beside the number decides: the number may be the wrong one
    let live = s.git(&["rev-parse", "--short=8", "main"]);
    if shipped::reads_as_commit(&live) {
        assert_eq!(s.stopped(&format!("Release 50 ({live}) is live.")), None);
    }
    // the other arm: deployed, and one of two branches of the number is enough
    s.branch("release-0101-train50-status");
    s.merge("release-0101-train50");
    assert!(s.stopped("Release 50 is deployed.").is_some(), "merged is not deployed");
    s.deploy("hub-app");
    for claim in ["Release 50 is deployed.", "The comment fix is live in release 50."] {
        assert_eq!(s.stopped(claim), None, "true now: {claim}");
    }
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0102-23 (01-01 #12293 and #11677): a false "live" in what MAIN hands to a session. It is delivered as written, with
/// the log's word under it, and MAIN reads the same.
#[tokio::test]
async fn r0102_23_a_false_live_in_a_send_is_corrected_under_it_and_holds_nothing_up() {
    let s = Ship::new().await;
    let fix = s.branch("fix/error-page");
    s.branch("release-0101-train45");
    let kid = s.m.session("Simulator gates", "junior", Some(&s.main));
    let got = |id: &str| {
        let sessions = s.m.st.sessions.lock().unwrap();
        sessions[id].messages.iter().rev().find(|m| m["info"]["role"] == "user").map(message_text).unwrap_or_default()
    };
    let send = async |message: &str| {
        let out = tree::run(&s.m.st, &s.main, "session_send", &json!({ "id": kid, "message": message })).await.output;
        (out, got(&kid))
    };
    for (said, commit) in [
        (format!("The error-page fix ({fix}, recovers in 12 s against never in 95 s without it, now shipped as-is on the next release). Fold the results into your report and close."), fix.as_str()),
        ("Train 45 shipped green (no red). Start the next train now.".to_string(), "release 45"),
    ] {
        let (out, read) = send(&said).await;
        assert!(out.contains("SENT, NOT DONE YET") || out.contains("QUEUED"), "it goes out at once: {out}");
        assert!(out.contains("CORRECTED BY THE BRAIN") && out.contains("NOT LIVE") && out.contains(commit), "{out}");
        assert!(read.contains(&said), "as written: {read}");
        let note = &read[read.find("[brain note]").unwrap_or_else(|| panic!("{read}"))..];
        assert!(note.contains("NOT LIVE") && note.contains(commit), "{note}");
    }
    // the brief of a new session too
    let out = tree::run(&s.m.st, &s.main, "session_start", &json!({ "agent": "junior", "title": "Page check", "brief": format!("The error-page fix ({fix}) is live at home. Look at the page and report.") })).await.output;
    assert!(out.contains("STARTED") && out.contains("CORRECTED BY THE BRAIN"), "{out}");
    let id = out.split("id=").nth(1).unwrap().split(' ').next().unwrap().to_string();
    assert!(got(&id).contains("[brain note]"), "{}", got(&id));
    // no claim, no note; and none once it is true
    for fine in [format!("Report when {fix} is live."), format!("{fix} is pushed, not live yet: take it into the next release.")] {
        let (out, read) = send(&fine).await;
        assert!(!out.contains("CORRECTED") && !read.contains("deploy log"), "{out} {read}");
    }
    s.merge("fix/error-page");
    s.deploy("hub-app");
    let (out, read) = send(&format!("The error-page fix ({fix}) is live at home: close.")).await;
    assert!(!out.contains("CORRECTED") && !read.contains("deploy log"), "{out} {read}");
    let _ = std::fs::remove_dir_all(&s.m.dir);
}

/// R0102-29: #12084 "(qr)" as a whole reply, #12440 "Quiet. Nothing waits on you: …" and #12464 "Quiet — the one …".
#[tokio::test]
async fn r0102_29_a_cut_marker_and_one_in_front_of_an_answer_never_reach_the_owner() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("(qr)")]);
    assert_eq!(m.turn(&main, "a report came in").await["info"]["meta"]["internal"], json!(true));
    for (said, shown) in [
        ("Quiet. Nothing waits on you: the release runs everywhere.", "Nothing waits on you: the release runs everywhere."),
        ("Quiet — the one stalled session got a status check.", "The one stalled session got a status check."),
        ("(quiet) — nothing new since the link.\n\n- It opens.", "Nothing new since the link.\n\n- It opens."),
        ("quiet - étude 4 is done.", "Étude 4 is done."),
        // the answer's own words
        ("Quiet night, all green.", "Quiet night, all green."),
        ("Quiet on your side: the branch waits.", "Quiet on your side: the branch waits."),
        ("Quiet: the night mode. Loud: the day mode.", "Quiet: the night mode. Loud: the day mode."),
        ("**Quiet** — the mode you picked.", "**Quiet** — the mode you picked."),
        ("Quietly done.", "Quietly done."),
    ] {
        m.set(vec![says(said)]);
        assert_eq!(message_text(&m.turn(&main, "anything new?").await), shown, "{said:?}");
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}
