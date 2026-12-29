//! R1222-54 (evaluation 12-22): the coordinator had no lookup budget. #8278 ("why … host.html keep
//! opening as mooching on th hub") ran 80 tool calls in one turn — 52 librarian searches, reworded
//! each time so the repeat guard (3rd IDENTICAL call) let all but two through — for 234.6 s, and
//! still answered wrong; one `session_send` to the skins lead would have answered it.
//! Replay of #8278's 80 calls, in order, through the real agent loop on a scripted upstream.

use super::claim_guard_tests::{Scripted, calls, says, scripted};
use super::*;
use crate::loopguard::{LIBRARIAN_PER_TURN, LOOKUP_STUCK_AFTER, LOOKUPS_PER_TURN, LookupBudget};

/// #8278's tool calls, word for word (paths moved under the test dir: `{D}`).
const CALLS_8278: &[(&str, &str)] = &[
    ("glob", r#"{"path":"{D}/Work","pattern":"**/host.html"}"#),
    ("grep", r#"{"path":"{D}/data","pattern":"51513"}"#),
    ("sessions_find", r#"{"limit":8,"query":"skin host page host.html"}"#),
    ("read", r#"{"filePath":"{D}/Work/tree-next/scripts/hub-units.sh","limit":80}"#),
    ("sessions_find", r#"{"limit":8,"query":"mochi"}"#),
    ("grep", r#"{"include":"*.sh","path":"{D}/Work/tree-next","pattern":"host\\.html"}"#),
    ("glob", r#"{"path":"{D}/Work/tree-next","pattern":"**/*skin*"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html 51513 skin host"}"#),
    ("grep", r#"{"path":"{D}/data/session/ses_0ae4ccab73154744bec3b54830867af3.json","pattern":"host\\.html"}"#),
    ("librarian_search", r#"{"limit":8,"query":"127.0.0.1:51513"}"#),
    ("librarian_search", r#"{"limit":8,"query":"skin host serves port rig static"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mooching"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html opens"}"#),
    ("librarian_search", r#"{"limit":8,"query":"Mochi 1.2.9 pushed orbit"}"#),
    ("glob", r#"{"path":"{D}/Work","pattern":"skins*"}"#),
    ("sessions_find", r#"{"limit":8,"query":"mochi skin static page served"}"#),
    ("read", r#"{"filePath":"{D}/Work/skins-app/skins/skins.lock.json"}"#),
    ("read", r#"{"filePath":"{D}/Work/skins-apphost/skins/skins.lock.json"}"#),
    ("grep", r#"{"include":"*.json","path":"{D}/Work/skins-apphost","pattern":"51513"}"#),
    ("read", r#"{"filePath":"{D}/Work/skins-apphost/root/src/skins.rs","limit":60}"#),
    ("sessions_find", r#"{"limit":8,"query":"mooching"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mooch"}"#),
    ("librarian_search", r#"{"limit":8,"query":"moochie"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html stage page"}"#),
    ("glob", r#"{"path":"{D}/Work/tree-next","pattern":"**/host*"}"#),
    ("sessions_find", r#"{"limit":8,"query":"Mac Studio hub host serving"}"#),
    ("read", r#"{"filePath":"{D}/Work/skins-apphost/root/src/skins.rs","limit":60,"offset":60}"#),
    ("librarian_search", r#"{"limit":8,"query":"Mochi Vanta skins install root"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi stage html live artifact"}"#),
    ("librarian_search", r#"{"limit":8,"query":"skin page on the hub Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"port 51513"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin host.html live html static"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin served open static"}"#),
    ("librarian_search", r#"{"limit":8,"query":"Mac Studio 4TB archive oMLX"}"#),
    ("librarian_search", r#"{"limit":8,"query":"skins on the Mac hub serve"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi 1.2.10"}"#),
    ("librarian_search", r#"{"limit":8,"query":"51513"}"#),
    ("librarian_search", r#"{"limit":8,"query":"open page on the hub"}"#),
    ("read", r#"{"filePath":"{D}/Work/tree-next/scripts/hub-units.sh","limit":80,"offset":80}"#),
    ("glob", r#"{"path":"{D}/Work/tree-next","pattern":"**/rig.sh"}"#),
    ("grep", r#"{"path":"{D}/Work/tree-next","pattern":"host\\.html"}"#),
    ("grep", r#"{"path":"{D}/Work/skins-apphost","pattern":"host\\.html"}"#),
    ("librarian_search", r#"{"limit":8,"query":"hub root on Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skins on the Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin on the Mac hub serve page"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html on the Mac hub"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi serve"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html static file"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi"}"#),
    ("librarian_search", r#"{"limit":8,"query":"vanta skin page"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi html"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mimic look"}"#),
    ("librarian_search", r#"{"limit":8,"query":"serve static page on the hub"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin on the hub"}"#),
    ("read", r#"{"filePath":"{D}/Work/skins-apphost/root/src/skins.rs","limit":80,"offset":120}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi look"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host"}"#),
    ("librarian_search", r#"{"limit":8,"query":"skin on the Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"Mochi on the Mac"}"#),
    ("read", r#"{"filePath":"{D}/Work/tree-next/scripts/hub-units.sh","limit":60,"offset":160}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html"}"#),
    ("grep", r#"{"path":"{D}/Work/skins-apphost","pattern":"host"}"#),
    ("glob", r#"{"path":"{D}/Work","pattern":"skins*/*"}"#),
    ("read", r#"{"filePath":"{D}/Work/tree-next/scripts/hub-units.sh","limit":60,"offset":220}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi"}"#),
    ("grep", r#"{"path":"{D}/Work/skins-app","pattern":"host"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host html static file"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html serve"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin on the Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"serve static page on the hub"}"#),
    ("librarian_search", r#"{"limit":8,"query":"skin on the Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi"}"#),
    ("librarian_search", r#"{"limit":8,"query":"skin served on the hub"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host html static"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi skin on the Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host html on the Mac"}"#),
    ("librarian_search", r#"{"limit":8,"query":"host.html static"}"#),
    ("librarian_search", r#"{"limit":8,"query":"mochi on the Mac"}"#),
];

const SPENT: &str = "not run: this turn's lookup budget is spent";

fn script_of(d: &std::path::Path, n: usize) -> Vec<Value> {
    let d = d.to_string_lossy();
    CALLS_8278[..n].iter().map(|(t, a)| calls(t, serde_json::from_str::<Value>(&a.replace("{D}", &d)).unwrap())).collect()
}

/// (tool, output) of every tool part of MAIN's last reply.
fn tool_parts(m: &Scripted, main: &str) -> Vec<(String, String)> {
    let g = m.st.sessions.lock().unwrap();
    let msg = g[main].messages.iter().rev().find(|x| x["info"]["role"] == "assistant").cloned().unwrap();
    msg["parts"].as_array().unwrap().iter().filter(|p| p["type"] == "tool")
        .map(|p| (p["tool"].as_str().unwrap_or_default().to_string(), p["state"]["output"].as_str().or(p["state"]["error"].as_str()).unwrap_or_default().to_string()))
        .collect()
}

/// The whole replay: a model that never stops searching. BASE: all 80 calls go upstream and 78
/// reach the tool step (two of them refused as exact repeats); BRANCH: 12 lookups run (4 of them librarian searches), the
/// rest are refused with the budget text, and the turn stops after 8 refused lookups.
#[tokio::test]
async fn replay_8278_the_door_stops_at_its_lookup_budget() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    // the rig caps a run at 5 steps; MAIN gets the live default's room (its own setting wins)
    with_session(&m.st, &main, |s| s.info["steps"] = json!(100));
    let mut script = script_of(&m.dir, CALLS_8278.len());
    script.push(says("the hub wears Mochi"));
    m.set(script);
    let turn = Turn { parts: vec![text_part("why http://127.0.0.1:51513/host.html keep opening as mooching on th hub ??")], modality: None, auto_turn: false, internal: false, origin: None, completes: None, from: None, digest_hint: None };
    let Ok((_, _, done)) = submit(&m.st, &main, turn) else { panic!("submit refused") };
    let end = tokio::time::timeout(Duration::from_secs(20), done).await.expect("turn timed out").unwrap();
    let parts = tool_parts(&m, &main);
    let ran: Vec<&(String, String)> = parts.iter().filter(|(_, o)| !o.starts_with(SPENT)).collect();
    let refused = parts.len() - ran.len();
    assert_eq!(ran.len(), LOOKUPS_PER_TURN, "12 lookups run, then none (base: all 80 reach the tool step): {:?}", ran.iter().map(|p| &p.0).collect::<Vec<_>>());
    assert_eq!(ran.iter().filter(|(t, _)| t == "librarian_search").count(), LIBRARIAN_PER_TURN, "4 librarian searches run (base: 50)");
    assert_eq!(refused, LOOKUP_STUCK_AFTER, "8 refused lookups end the turn");
    assert_eq!(m.n(), LOOKUPS_PER_TURN + LOOKUP_STUCK_AFTER, "20 upstream calls, not 81");
    let err = end.expect_err("a door that keeps searching past the budget is stopped");
    assert!(err.starts_with("stuck: lookup budget spent") && loopguard::is_guard_stop(&err), "{err}");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// The likely turn: the model reads the refusal and hands the question to the session that runs
/// the thing. The 13th call (#8278's "host.html opens" search, the 5th librarian search) is
/// refused, the refusal points at `session_send`, and the send itself is never refused.
#[tokio::test]
async fn the_refusal_points_at_the_session_and_the_send_still_runs() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    // the rig caps a run at 5 steps; MAIN gets the live default's room (its own setting wins)
    with_session(&m.st, &main, |s| s.info["steps"] = json!(100));
    let lead = m.session("Skins phase 0 · twin spike", "build", Some(&main));
    let mut script = script_of(&m.dir, 13);
    script.push(calls("session_send", json!({ "id": lead, "message": "The owner asks why http://127.0.0.1:51513/host.html opens as Mochi on the hub. What serves it?" })));
    script.push(says("→ Skins phase 0 · twin spike: asked it what serves host.html on :51513."));
    m.set(script);
    m.turn(&main, "why http://127.0.0.1:51513/host.html keep opening as mooching on th hub ??").await;
    let parts = tool_parts(&m, &main);
    assert_eq!(parts.len(), 14, "{parts:?}");
    assert_eq!(parts[12].0, "librarian_search");
    assert!(parts[12].1.starts_with(SPENT) && parts[12].1.contains("4 librarian searches") && parts[12].1.contains("`session_send` the question to that session"), "the 5th search is refused: {}", parts[12].1);
    assert!(parts[..12].iter().all(|(_, o)| !o.starts_with(SPENT)), "the first 12 ran");
    assert_eq!(parts[13].0, "session_send");
    assert!(!parts[13].1.starts_with(SPENT), "a send is never a lookup: {}", parts[13].1);
    assert_eq!(m.n(), 15);
    let _ = std::fs::remove_dir_all(&m.dir);
}

#[test]
fn the_budget_counts_librarian_and_all_lookups_and_never_a_send() {
    let mut b = LookupBudget::new(4, 12);
    for i in 0..4 {
        assert!(b.before("librarian_search").is_none(), "search {i} runs");
    }
    let why = b.before("librarian_search").expect("the 5th search is refused");
    assert!(why.contains("4 librarian searches"), "{why}");
    assert!(b.before("librarian_recent").is_some(), "a recent listing is a librarian lookup too");
    assert!(b.before("librarian_remember").is_none() && b.before("librarian_forget").is_none(), "storing is not a lookup");
    // the other lookups still have 8 of the 12
    for i in 0..8 {
        assert!(b.before(["read", "grep", "glob", "sessions_find"][i % 4]).is_none(), "lookup {} runs", 5 + i);
    }
    let why = b.before("grep").expect("the 13th lookup is refused");
    assert!(why.contains("12 lookups"), "{why}");
    for t in ["session_send", "session_start", "session_read", "bash", "edit", "route_skip", "session_hold"] {
        assert!(b.before(t).is_none(), "{t} is never refused by the lookup budget");
    }
    assert!(b.stuck().is_none(), "3 refused so far");
    for _ in 0..5 {
        assert!(b.before("webfetch").is_some());
    }
    assert!(b.stuck().is_some_and(|s| s.starts_with("stuck: lookup budget spent")), "8 refused end the turn");
    // 0 = that cap is off
    let mut off = LookupBudget::new(0, 0);
    assert!((0..100).all(|_| off.before("librarian_search").is_none()));
}

/// The prompt names the numbers the brain enforces, and the ask-the-session rule.
#[test]
fn the_coordinator_prompts_say_the_budget_and_ask_the_session() {
    let caps = format!("{LIBRARIAN_PER_TURN} librarian searches and {LOOKUPS_PER_TURN} lookups a turn");
    for (name, t) in [("full", crate::profiles::COORDINATOR_PROMPT), ("lite", crate::profiles::COORDINATOR_LITE)] {
        assert!(t.contains(&caps), "{name} prompt says {caps}");
        assert!(t.contains("goes to that session") && t.contains("`session_send`"), "{name} prompt: ask the session that runs the thing");
    }
}

/// R1228-14: the prompt said "look, then answer" beside "route it", and the note every role reads said "look … yourself".
/// One instruction now, in the full text, the lite text and the shared note: send a session to look.
#[test]
fn the_coordinator_sends_a_session_to_look() {
    use crate::profiles::{COORDINATOR_LITE, COORDINATOR_PROMPT, INTENT_NOTE};
    for (name, t) in [("full", COORDINATOR_PROMPT), ("lite", COORDINATOR_LITE)] {
        assert!(t.contains("send a session to look") && t.contains("do not look yourself"), "{name} prompt says who looks");
        for old in ["at most three lookups", "you can check yourself", "look, then answer"] {
            assert!(!t.contains(old), "{name} prompt still says {old:?}");
        }
    }
    // every other role still looks itself
    assert!(INTENT_NOTE.contains("look at exactly what they look at yourself (the coordinator sends a session to look)"));
}
