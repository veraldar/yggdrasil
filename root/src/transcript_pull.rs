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
//!
//! When the other root cannot be reached at all (its tunnel is down: 12-15 06:17–08:17 CET loki's
//! v0 link, every poll answered 500 for two hours) the last copy is served instead, marked: the
//! answer carries `x-peer-offline: <ms since that copy was read>` ([`OFFLINE_HEADER`]). It is the
//! last KNOWN transcript, never a live one: the app shows "root offline — showing last known" and
//! takes nothing from it as run state. Only a failure to reach the root counts (a deadline, a
//! connection that never opened, a gateway 502/503/504); an answer from the root itself (404 the
//! session is gone, 401) is passed on as it is. After a failure the peer is not asked again for
//! [`probe_every`], so a down root costs one probe per few seconds, not one per poll.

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
    /// when the copy was last read from the peer
    ok_at: Instant,
    /// when the peer last failed to answer (None = it answered last time)
    down_at: Option<Instant>,
}

/// The header of an answer served from the copy while the other root is unreachable: how old the
/// copy is, in ms.
pub const OFFLINE_HEADER: &str = "x-peer-offline";

/// After a failed read the peer is left alone this long; the copy is served meanwhile.
pub fn probe_every() -> Duration {
    Duration::from_millis(if cfg!(test) { 400 } else { 5_000 })
}

/// What a read gives back: the messages, and — when they are the last known copy because the
/// other root cannot be reached — its age.
#[derive(Debug)]
pub struct Read {
    pub msgs: Vec<Value>,
    pub stale_ms: Option<u64>,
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
    /// the status the other root (or a door on the way) answered, if any
    pub status: Option<u16>,
}

impl PullErr {
    /// The root could not be reached (as against: it answered, and said no).
    fn unreachable(&self) -> bool {
        self.timed_out || matches!(self.status, None | Some(502 | 503 | 504))
    }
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
        Ok(_) => Err(PullErr { msg: format!("root {root} answered something that is not a transcript"), timed_out: false, status: Some(200) }),
        Err(e) => Err(PullErr { msg: e.msg, timed_out: e.timed_out, status: e.status }),
    }
}

/// The transcript of session `rid` on `root` (the owner's view, or with the internal turns).
/// Messages as the other root stored them: the caller points their links. See the module doc for
/// what a root that cannot be reached gives.
pub async fn read(st: &AppState, root: &str, rid: &str, with_internal: bool) -> Result<Read, PullErr> {
    let key = format!("{}|{rid}|{with_internal}", st.config.peers.url(root).unwrap_or_else(|| root.to_string()));
    let internal = if with_internal { "internal=1" } else { "" };
    // what the copy says to do: serve it (the peer failed a moment ago), an incremental read from
    // this cursor, or a full one
    enum Plan {
        Serve(Vec<Value>, Duration),
        Pull(Option<String>, Vec<Value>),
    }
    let plan = {
        let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
        c.get_mut(&key).map(|e| {
            e.used = Instant::now();
            if e.down_at.is_some_and(|t| t.elapsed() < probe_every()) {
                return Plan::Serve(e.msgs.clone(), e.ok_at.elapsed());
            }
            let fresh = e.full_at.elapsed() < FULL_EVERY;
            let cursor = e.msgs.get(e.msgs.len().saturating_sub(OVERLAP)).and_then(id_of).filter(|id| plain(id)).map(String::from);
            Plan::Pull(fresh.then_some(cursor).flatten(), e.msgs.clone())
        })
    };
    let (cursor, copy) = match plan {
        Some(Plan::Serve(msgs, age)) => return Ok(Read { msgs, stale_ms: Some(age.as_millis() as u64) }),
        Some(Plan::Pull(cursor, copy)) => (cursor, Some(copy)),
        None => (None, None),
    };
    let full_q = if internal.is_empty() { String::new() } else { format!("?{internal}") };
    let pulled: Result<(Vec<Value>, bool), PullErr> = async {
        if let (Some(cursor), Some(copy)) = (&cursor, &copy) {
            let q = if internal.is_empty() { format!("?from={cursor}") } else { format!("?from={cursor}&{internal}") };
            let answer = get(st, root, rid, &q, INCREMENTAL_MS).await?;
            if let Some(m) = merge(copy, cursor, answer) {
                return Ok((m, false));
            }
            // cannot be joined (the message went away, an internal turn hid it): read it all
        }
        Ok((get(st, root, rid, &full_q, FULL_MS).await?, true))
    }
    .await;
    let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
    let now = Instant::now();
    match pulled {
        Ok((msgs, full)) => {
            let full_at = if full { now } else { c.get(&key).map(|e| e.full_at).unwrap_or(now) };
            c.insert(key, Entry { msgs: msgs.clone(), full_at, used: now, ok_at: now, down_at: None });
            if c.len() > KEEP {
                if let Some(old) = c.iter().min_by_key(|(_, e)| e.used).map(|(k, _)| k.clone()) {
                    c.remove(&old);
                }
            }
            Ok(Read { msgs, stale_ms: None })
        }
        // the root cannot be reached and a copy is held: that is what is served, marked
        Err(e) if e.unreachable() => match c.get_mut(&key) {
            Some(en) => {
                en.down_at = Some(now);
                Ok(Read { msgs: en.msgs.clone(), stale_ms: Some(en.ok_at.elapsed().as_millis() as u64) })
            }
            None => Err(e),
        },
        Err(e) => Err(e),
    }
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
    fn only_a_root_that_cannot_be_reached_is_served_from_the_copy() {
        let e = |timed_out: bool, status: Option<u16>| PullErr { msg: String::new(), timed_out, status };
        // the deadline, a connection that never opened, a door's "no tunnel" / bad gateway / drain
        for gone in [e(true, None), e(false, None), e(false, Some(502)), e(false, Some(503)), e(false, Some(504))] {
            assert!(gone.unreachable(), "{gone:?}");
        }
        // the root answered, and said no: that is what the owner is told
        for said in [e(false, Some(404)), e(false, Some(401)), e(false, Some(403)), e(false, Some(500)), e(false, Some(200))] {
            assert!(!said.unreachable(), "{said:?}");
        }
    }

    #[test]
    fn only_plain_ids_ride_in_the_query() {
        assert!(plain("msg_01AbC-9"));
        assert!(!plain("a&b=1"));
        assert!(!plain(""));
    }
}
