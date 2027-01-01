//! R1231-13 (12-31 evaluation): a session opened again kept its old closing time and was taken for closed.

use serde_json::{Value, json};

use super::tests::{sess, tree_state};
use super::*;

#[test]
fn r1231_13_a_session_opened_again_has_no_closing_time() {
    let st = tree_state("closetime");
    for (id, parent) in [("main", None), ("ses_shelf", Some("main")), ("ses_helper", Some("ses_shelf"))] {
        let (k, s) = sess(id, if id == "main" { "[MAIN]" } else { id }, parent, json!({ "status": "done" }));
        st.sessions.lock().unwrap().insert(k, s);
    }
    archive_family(&st, "ses_shelf", "old");
    let at = |id: &str| st.sessions.lock().unwrap()[id].info["time"]["archived"].clone();
    assert!(at("ses_shelf").is_number() && at("ses_helper").is_number());
    assert!(reopen_family(&st, "ses_shelf"));
    assert_eq!((at("ses_shelf"), at("ses_helper")), (Value::Null, Value::Null));
    assert!(st.sessions.lock().unwrap()["ses_shelf"].info["time"]["created"].is_number());
    // closed again, it has the new one
    archive_family(&st, "ses_shelf", "old");
    assert!(at("ses_shelf").is_number() && at("ses_helper").is_number());
}

/// The ones opened again before this fix lose the old time when the brain starts; a closed one keeps its own.
#[test]
fn r1231_13_an_old_closing_time_goes_at_the_start() {
    let dir = std::env::temp_dir().join(format!("ygg-close-time-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("session")).unwrap();
    for (id, archived) in [("ses_open", json!(false)), ("ses_shut", json!(true))] {
        let s = json!({ "info": { "id": id, "title": id, "archived": archived, "time": { "created": 1, "updated": 3, "archived": 2 } }, "messages": [], "todo": [], "inbox": [] });
        std::fs::write(dir.join("session").join(format!("{id}.json")), s.to_string()).unwrap();
    }
    for start in ["first", "second"] {
        let m = crate::load_sessions(&dir);
        assert_eq!(m["ses_open"].info["time"], json!({ "created": 1, "updated": 3 }), "{start}");
        assert_eq!(m["ses_shut"].info["time"]["archived"], 2, "{start}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}
