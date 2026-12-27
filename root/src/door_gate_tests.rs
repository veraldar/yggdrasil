//! 12-18 "owner messages stored as a local script" (friction dropped_turn:7089, rule_broken:7061):
//! the owner's key with no door header is counted and shouted, a bare probe post to MAIN is hidden
//! test traffic, and a "(quiet)" answer to a direct message is retried once.

use super::claim_guard_tests::{Scripted, says, scripted};
use super::*;

const KEY: &str = "b2d67b5f5c4f42e49d5ef0001cac2dce";

fn text(t: &str) -> Value {
    json!([{ "type": "text", "text": t }])
}

/// `post_message` as the sync door sees it: the answer comes back when the run ends.
async fn post(m: &Scripted, sid: &str, headers: HeaderMap, body: Value) -> (StatusCode, Value) {
    let body: PostMessage = serde_json::from_value(body).unwrap();
    let r = post_message(State(m.st.clone()), Path(sid.to_string()), Query(HashMap::new()), headers, Json(body)).await;
    let status = r.status();
    let bytes = axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn user_rows(m: &Scripted, sid: &str) -> Vec<Value> {
    m.st.sessions.lock().unwrap()[sid].messages.iter().filter(|x| x["info"]["role"] == "user").cloned().collect()
}

async fn shown_ids(m: &Scripted, sid: &str) -> Vec<String> {
    let r = list_messages(State(m.st.clone()), Path(sid.to_string()), Query(HashMap::new())).await;
    let body = axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap();
    let v: Value = serde_json::from_slice(&body).unwrap();
    v.as_array().unwrap().iter().map(|x| x["info"]["id"].as_str().unwrap_or_default().to_string()).collect()
}

fn noted(sid: &str) -> usize {
    door::NOTED.lock().unwrap().iter().filter(|s| *s == sid).count()
}

/// The script is read by the count of upstream calls so far: `k` calls are already behind us.
trait SetAfter {
    fn set_after(&self, k: usize, script: Vec<Value>);
}
impl SetAfter for Scripted {
    fn set_after(&self, k: usize, script: Vec<Value>) {
        self.set(std::iter::repeat_n(says("(spent)"), k).chain(script).collect());
    }
}

fn no_door() -> HeaderMap {
    HeaderMap::new()
}

#[test]
fn an_owner_claim_without_the_door_word_is_told_from_a_script_and_from_a_good_send() {
    let key = json!({ "key": KEY });
    // the stale app: the owner's key, no header
    assert!(door::owner_claim_without_door(Some(&key), None, &no_door(), false));
    assert!(door::owner_claim_without_door(None, Some("voice"), &no_door(), false));
    assert!(door::owner_claim_without_door(Some(&json!({ "person": "owner" })), None, &no_door(), false));
    // the arms differ: the same body with the door's word is the app working
    assert!(!door::owner_claim_without_door(Some(&key), None, &door::test_headers(), false));
    assert!(!door::owner_claim_without_door(None, Some("voice"), &door::test_headers(), false));
    // a script has no key: nothing to count
    assert!(!door::owner_claim_without_door(None, None, &no_door(), false));
    assert!(!door::owner_claim_without_door(Some(&json!({ "from": { "session": "ses_a", "title": "x" } })), None, &no_door(), false));
    assert!(!door::owner_claim_without_door(Some(&json!({ "key": "" })), None, &no_door(), false));
    assert!(!door::owner_claim_without_door(Some(&json!({ "key": "x".repeat(65) })), None, &no_door(), false), "owner_marked's own limits");
    // declared test traffic is a probe, not a door
    assert!(!door::owner_claim_without_door(Some(&key), None, &no_door(), true));
    // a wrong secret is no secret
    let mut wrong = HeaderMap::new();
    wrong.insert(door::HEADER, "guess".parse().unwrap());
    assert!(door::owner_claim_without_door(Some(&key), None, &wrong, false));
}

#[tokio::test]
async fn the_brain_counts_and_names_a_send_with_the_owners_key_and_no_door_header() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("noted")]);
    let before = door::claims_without_door();
    // the stale app's send: the key, no header
    let (code, _) = post(&m, &main, no_door(), json!({ "parts": text("status?"), "meta": { "key": KEY } })).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(noted(&main), 1, "one loud line, one count");
    assert!(door::claims_without_door() > before);
    // it is stored as what it is (the owner's key is dropped), and the owner SEES it: a stale door
    // must not also hide the message
    let row = user_rows(&m, &main).pop().unwrap();
    assert_eq!(row["info"]["meta"]["from"], bare_local_sender());
    assert!(row["info"]["meta"]["key"].is_null() && row["info"]["meta"]["test"].is_null(), "{row}");
    assert!(shown_ids(&m, &main).await.contains(&row["info"]["id"].as_str().unwrap().to_string()), "still in the owner's transcript");
    // voice, too
    post(&m, &main, no_door(), json!({ "parts": text("hello"), "modality": "voice" })).await;
    assert_eq!(noted(&main), 2);
    // the good send, the same key with the door's word: not counted
    post(&m, &main, door::test_headers(), json!({ "parts": text("go ahead"), "meta": { "key": KEY } })).await;
    assert_eq!(noted(&main), 2, "the app that speaks the door is not counted");
    assert!(user_rows(&m, &main).pop().unwrap()["info"]["meta"]["from"].is_null());
    // a script (no key), a declared probe, an auto turn: none counted
    post(&m, &main, no_door(), json!({ "parts": text("[self-wake] timer") })).await;
    let mut test_h = HeaderMap::new();
    test_h.insert("x-ygg-test", "1".parse().unwrap());
    post(&m, &main, test_h, json!({ "parts": text("check"), "meta": { "key": KEY } })).await;
    assert_eq!(noted(&main), 2);
    // GET /root carries the counter
    let Json(root) = get_root(State(m.st.clone())).await;
    assert!(root["door"]["owner_claims_without_header"].as_u64().unwrap() >= 2, "{}", root["door"]);
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_bare_probe_post_to_main_is_test_traffic_and_never_a_visible_owner_turn() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    let lead = m.session("Some lead", "build", Some(&main));
    m.set(vec![says("DONE-PROBE")]);
    // 12-15 #7061: the integrator's probe, byte for byte (no sender, no mark, no test header)
    let (code, answer) = post(&m, &main, no_door(), json!({ "parts": text("owner-mark probe 2") })).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(message_text(&answer), "DONE-PROBE", "the caller still gets its answer");
    assert!(m.last_user(0).contains("owner-mark probe 2"), "the model reads the probe on its own turn: {}", m.last_user(0));
    let rows = user_rows(&m, &main);
    let probe = rows.last().unwrap();
    assert_eq!((probe["info"]["meta"]["test"].clone(), probe["info"]["meta"]["internal"].clone()), (json!(true), json!(true)), "{probe}");
    assert_eq!(probe["info"]["meta"]["from"], bare_local_sender());
    let shown = shown_ids(&m, &main).await;
    assert!(!shown.contains(&probe["info"]["id"].as_str().unwrap().to_string()), "not in the owner's transcript");
    assert!(!shown.contains(&answer["info"]["id"].as_str().unwrap().to_string()), "nor its answer: {answer}");
    // and it does not sit in MAIN's context for the next turn (the 12-15 priming)
    m.set(vec![says("fine")]);
    m.turn(&main, "how are we doing?").await;
    let ctx = serde_json::to_string(&m.seen.lock().unwrap().last().unwrap()).unwrap();
    assert!(!ctx.contains("owner-mark probe 2"), "a probe is not read on a later turn");

    // the same header-less post with a door header but no mark is a probe too (#7061 sent exactly that)
    post(&m, &main, door::test_headers(), json!({ "parts": text("door-header probe") })).await;
    assert_eq!(user_rows(&m, &main).pop().unwrap()["info"]["meta"]["test"], json!(true));

    // untouched: a session's own send (meta.from), the app's owner send, a declared test, an auto
    // turn, and a bare post to a session that is not MAIN
    let fixer = m.session("fix main", "build", Some(&main));
    let from = json!({ "session": fixer, "title": "fix main" });
    post(&m, &main, no_door(), json!({ "parts": text("[fix main → MAIN] done"), "meta": { "from": from } })).await;
    let r = user_rows(&m, &main).pop().unwrap();
    assert!(r["info"]["meta"]["test"].is_null() && r["info"]["meta"]["internal"].is_null() && r["info"]["meta"]["from"] == from, "{r}");
    post(&m, &main, door::test_headers(), json!({ "parts": text("where are we?"), "meta": { "key": KEY } })).await;
    let r = user_rows(&m, &main).pop().unwrap();
    assert!(r["info"]["meta"]["test"].is_null() && r["info"]["meta"]["internal"].is_null() && r["info"]["meta"]["from"].is_null(), "{r}");
    post(&m, &lead, no_door(), json!({ "parts": text("[self-wake] timer") })).await;
    let r = user_rows(&m, &lead).pop().unwrap();
    assert!(r["info"]["meta"]["test"].is_null() && r["info"]["meta"]["from"] == bare_local_sender(), "a lead's timer stays: {r}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[tokio::test]
async fn a_quiet_answer_to_a_direct_message_is_retried_once() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    // the owner's message: (quiet) → one retry → a real answer
    m.set(vec![says("(quiet)"), says("Two sessions are running; nothing waits on you.")]);
    let reply = m.turn(&main, "status?").await;
    assert_eq!(m.n(), 2, "one retry");
    assert_eq!(message_text(&reply), "Two sessions are running; nothing waits on you.");
    assert!(reply["info"]["meta"]["internal"].is_null(), "the answer reaches the owner: {}", reply["info"]["meta"]);
    assert!(m.last_user(1).contains("written to you directly"), "{}", m.last_user(1));
    // still quiet after the retry: once only, then it stays hidden
    let k = m.n();
    m.set_after(k, vec![says("(quiet)"), says("(quiet)"), says("never asked")]);
    let reply = m.turn(&main, "and now?").await;
    assert_eq!(m.n() - k, 2, "exactly one retry, not a loop");
    assert_eq!(reply["info"]["meta"]["internal"], true);
    // a post labelled "a local script" on a stale door is answered too
    let k = m.n();
    m.set_after(k, vec![says("(quiet)"), says("Answer.")]);
    let turn = Turn { parts: vec![text_part("status?")], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: Some(bare_local_sender()), digest_hint: None };
    let Ok((_, _, done)) = submit(&m.st, &main, turn) else { panic!("submit refused") };
    let reply = tokio::time::timeout(Duration::from_secs(10), done).await.unwrap().unwrap().unwrap();
    assert_eq!((m.n() - k, message_text(&reply).as_str()), (2, "Answer."));
    // NOT retried: another session's report, an auto wake, an internal turn, a report from another root
    for (what, turn) in [
        ("a session's report", Turn { parts: vec![text_part("[fix → MAIN] done")], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: Some(json!({ "session": "ses_x", "title": "fix" })), digest_hint: None }),
        ("an auto wake", Turn { parts: vec![text_part("[auto] wake")], modality: None, auto_turn: true, internal: false, origin: None, completes: None, from: None, digest_hint: None }),
        ("an internal turn", Turn { parts: vec![text_part("probe")], modality: None, auto_turn: false, internal: true, origin: None, completes: None, from: None, digest_hint: None }),
        ("another root's post", Turn { parts: vec![text_part("ASK")], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: Some(json!({ "session": "", "title": "a session", "root": "thor" })), digest_hint: None }),
    ] {
        let k = m.n();
        m.set_after(k, vec![says("(quiet)"), says("should not be asked for")]);
        let Ok((_, _, done)) = submit(&m.st, &main, turn) else { panic!("submit refused") };
        let reply = tokio::time::timeout(Duration::from_secs(10), done).await.unwrap().unwrap().unwrap();
        assert_eq!((what, m.n() - k, message_text(&reply)), (what, 1, "(quiet)".to_string()));
    }
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// eval 12-18 (friction rule_broken:7061): the rule that was dropped twice. Every role that runs or orders a
/// live check carries it, in both tiers: twin or `x-ygg-test`, never a post into MAIN, and arms that can differ.
#[test]
fn the_roles_that_check_live_behaviour_carry_the_twin_and_differing_arms_rule() {
    use crate::profiles::*;
    for (name, text) in [("coordinator", COORDINATOR_PROMPT), ("lead", LEAD_PROMPT), ("build", BUILD_PROMPT), ("fix", FIX_PROMPT), ("integrator", INTEGRATOR_PROMPT)] {
        assert!(text.contains("x-ygg-test: 1") && text.contains("twin-up.sh"), "{name}: twin or x-ygg-test");
        assert!(text.contains("arms can differ"), "{name}: a check needs arms that can differ");
    }
    for (name, text) in [("coordinator", COORDINATOR_LITE), ("fix", FIX_LITE), ("build", BUILD_LITE), ("integrator", INTEGRATOR_LITE)] {
        assert!(text.contains("x-ygg-test: 1") && text.contains("twin-up.sh") && text.contains("arms that can differ"), "{name} lite");
    }
    // the sentence says what it forbids, for those who read only one clause
    assert!(BUILD_PROMPT.contains("never posts a turn into MAIN or any owner session"));
    assert!(COORDINATOR_PROMPT.contains("you never order a check that posts a turn into your own chat"));
    assert!(INTEGRATOR_PROMPT.contains("a result that \\\ncontradicts") || INTEGRATOR_PROMPT.contains("contradicts your claim is a red"));
}
