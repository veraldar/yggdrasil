//! 12-25: a session here on a terminal's conversation is sent to only when that conversation is known
//! not to be open there. A lookup that failed used to count as "not open" (tree.rs `open_in_terminal`).
use super::*;

const ID: &str = "0f1e2d3c-4b5a-4968-8776-655443322110";

fn listing(live: Value, error: &str) -> Result<Value, String> {
    Ok(json!({ "sessions": [{ "kind": "claude", "id": ID, "live": live }, { "kind": "antigravity", "id": "ag-1", "live": null }], "error": error }))
}

#[test]
fn a_failed_lookup_is_never_not_open() {
    assert!(open_in_terminal(Err("the live helper did not answer".into()), "claude", ID).is_err());
    // the helper answers but could not list Claude Code's sessions: a null `live` says nothing
    let blind = "claude agents --json failed: No such file or directory";
    assert!(open_in_terminal(listing(Value::Null, blind), "claude", ID).is_err());
    assert!(open_in_terminal(listing(Value::Null, blind), "claude", "not-listed").is_err());
    // …which is about Claude Code only, and never hides one it does know to be open
    assert_eq!(open_in_terminal(listing(Value::Null, blind), "antigravity", "ag-1"), Ok(false));
    assert_eq!(open_in_terminal(listing(json!("cmd"), blind), "claude", ID), Ok(true));
}

#[test]
fn an_answer_is_taken_as_it_is() {
    for how in ["cmd", "tmux", "bg"] {
        assert_eq!(open_in_terminal(listing(json!(how), ""), "claude", ID), Ok(true), "{how}");
    }
    assert_eq!(open_in_terminal(listing(json!("here"), ""), "claude", ID), Ok(false), "a turn of this brain");
    assert_eq!(open_in_terminal(listing(Value::Null, ""), "claude", ID), Ok(false));
    assert_eq!(open_in_terminal(listing(Value::Null, ""), "claude", "not-listed"), Ok(false), "a copy's own conversation, an old one");
}
