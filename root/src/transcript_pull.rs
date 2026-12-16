//! The phone's poll of a session homed on another root (`[MAIN] loki`): read it incrementally and
//! fail fast.
//!
//! The phone re-reads a transcript every ~2.5 s. For a proxy session each read crossed the line to
//! the other root and brought the WHOLE transcript back, with a 20 s deadline. On a sick link
//! (12-13 loki on a −81 dBm hotspot, 12-15 08:01:45–08:03:04: bulk TCP blackholed while pings
//! lived) every poll hung 10–12 s and answered 500: 20 failed answers in 80 s, and a 2.5 s poll
//! that never got its answer piled more behind it.
//!
//! Here the brain keeps the last transcript it read from that root and asks only for what is new
//! (`GET /session/<rid>/message?from=<id>`: that message and the ones after it, which a root of
//! this build already answers). A poll then costs a few hundred bytes. The deadline is short too:
//! an incremental read gets [`INCREMENTAL_MS`], a first or full read [`FULL_MS`], and a stall
//! answers `504 no answer from <root>` at once instead of holding the caller for the old 20 s.
//!
//! Safety nets, so the copy never drifts from the other root's:
//! - the cursor sits [`OVERLAP`] messages before the end: the last steps are re-read each time
//!   (a streaming reply, a tool part that completes);
//! - the whole transcript is read again every [`FULL_EVERY`];
//! - a peer that does not know `from` (an older build, a message that was removed) answers the
//!   whole transcript: it is told by its first message and replaces the copy.

use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::{AppState, peers};

/// A read of only what is new: a few messages, so a link that is up answers in well under this.
pub const INCREMENTAL_MS: u64 = 3_000;
/// The first read of a session (or the periodic full one): the whole transcript.
pub const FULL_MS: u64 = 8_000;
/// The copy is read again in full this often.
pub const FULL_EVERY: Duration = Duration::from_secs(300);
/// How many of the last cached messages each incremental read asks for again.
pub const OVERLAP: usize = 3;
/// Transcripts kept (least recently read go first).
const KEEP: usize = 32;

struct Entry {
    msgs: Vec<Value>,
    full_at: Instant,
    used: Instant,
}

fn cache() -> &'static Mutex<HashMap<String, Entry>> {
    static C: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// Why a read failed: the words for the caller and whether it was the deadline.
#[derive(Debug)]
pub struct PullErr {
    pub msg: String,
    pub timed_out: bool,
}

fn id_of(m: &Value) -> Option<&str> {
    m["info"]["id"].as_str()
}

/// A message id that is safe in a query string as it stands.
fn plain(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Joins what the other root answered to the copy. `cursor` is the id asked for. Some(merged)
/// when the answer starts at the cursor (spliced on), or is the whole transcript (it starts where
/// the copy starts: the peer did not know `from`); None when neither can be told.
fn merge(copy: &[Value], cursor: &str, answer: Vec<Value>) -> Option<Vec<Value>> {
    if answer.first().and_then(id_of) == Some(cursor) {
        let at = copy.iter().position(|m| id_of(m) == Some(cursor))?;
        let mut out = copy[..at].to_vec();
        out.extend(answer);
        return Some(out);
    }
    // a peer that ignores `from`, or that no longer has the message: the whole transcript
    if answer.first().and_then(id_of).is_some() && answer.first().and_then(id_of) == copy.first().and_then(id_of) {
        return Some(answer);
    }
    if answer.is_empty() && copy.is_empty() {
        return Some(answer);
    }
    None
}

async fn get(st: &AppState, root: &str, rid: &str, query: &str, ms: u64) -> Result<Vec<Value>, PullErr> {
    let path = format!("/session/{rid}/message{query}");
    match peers::call_ms(st, root, "GET", &path, None, ms).await {
        Ok(Value::Array(v)) => Ok(v),
        Ok(_) => Err(PullErr { msg: format!("root {root} answered something that is not a transcript"), timed_out: false }),
        Err(e) => Err(PullErr { msg: e.msg, timed_out: e.timed_out }),
    }
}

/// The transcript of session `rid` on `root` (the owner's view, or with the internal turns).
/// Messages as the other root stored them: the caller points their links.
pub async fn read(st: &AppState, root: &str, rid: &str, with_internal: bool) -> Result<Vec<Value>, PullErr> {
    let key = format!("{}|{rid}|{with_internal}", st.config.peers.url(root).unwrap_or_else(|| root.to_string()));
    let internal = if with_internal { "internal=1" } else { "" };
    // what the copy says to do: an incremental read from this cursor, or a full one
    let plan = {
        let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
        c.get_mut(&key).map(|e| {
            e.used = Instant::now();
            let fresh = e.full_at.elapsed() < FULL_EVERY;
            let cursor = e.msgs.get(e.msgs.len().saturating_sub(OVERLAP)).and_then(id_of).filter(|id| plain(id)).map(String::from);
            (fresh.then_some(cursor).flatten(), e.msgs.clone())
        })
    };
    let mut full = true;
    let msgs = match plan {
        Some((Some(cursor), copy)) => {
            let q = if internal.is_empty() { format!("?from={cursor}") } else { format!("?from={cursor}&{internal}") };
            let answer = get(st, root, rid, &q, INCREMENTAL_MS).await?;
            match merge(&copy, &cursor, answer) {
                Some(m) => {
                    full = false;
                    m
                }
                // cannot be joined (the message went away, an internal turn hid it): read it all
                None => get(st, root, rid, &if internal.is_empty() { String::new() } else { format!("?{internal}") }, FULL_MS).await?,
            }
        }
        _ => get(st, root, rid, &if internal.is_empty() { String::new() } else { format!("?{internal}") }, FULL_MS).await?,
    };
    let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    let full_at = if full { now } else { c.get(&key).map(|e| e.full_at).unwrap_or(now) };
    c.insert(key, Entry { msgs: msgs.clone(), full_at, used: now });
    if c.len() > KEEP {
        if let Some(old) = c.iter().min_by_key(|(_, e)| e.used).map(|(k, _)| k.clone()) {
            c.remove(&old);
        }
    }
    Ok(msgs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m(id: &str, text: &str) -> Value {
        json!({ "info": { "id": id }, "parts": [{ "type": "text", "text": text }] })
    }
    fn ids(v: &[Value]) -> Vec<&str> {
        v.iter().filter_map(id_of).collect()
    }

    #[test]
    fn an_answer_from_the_cursor_is_spliced_on_and_replaces_the_re_read_tail() {
        let copy = vec![m("a", "1"), m("b", "2"), m("c", "3-old")];
        let out = merge(&copy, "b", vec![m("b", "2"), m("c", "3-new"), m("d", "4")]).unwrap();
        assert_eq!(ids(&out), ["a", "b", "c", "d"]);
        assert_eq!(out[2]["parts"][0]["text"], "3-new");
    }

    #[test]
    fn a_peer_that_ignores_from_gives_the_whole_transcript_and_it_replaces_the_copy() {
        let copy = vec![m("a", "1"), m("b", "2"), m("c", "3")];
        let out = merge(&copy, "b", vec![m("a", "1"), m("b", "2"), m("c", "3"), m("d", "4")]).unwrap();
        assert_eq!(ids(&out), ["a", "b", "c", "d"]);
    }

    #[test]
    fn an_answer_that_fits_neither_way_is_not_joined() {
        let copy = vec![m("a", "1"), m("b", "2")];
        // the cursor message is hidden there (an internal turn): the tail alone starts elsewhere
        assert!(merge(&copy, "b", vec![m("x", "9")]).is_none());
        assert!(merge(&copy, "b", vec![]).is_none());
    }

    #[test]
    fn only_plain_ids_ride_in_the_query() {
        assert!(plain("msg_01AbC-9"));
        assert!(!plain("a&b=1"));
        assert!(!plain(""));
    }
}
