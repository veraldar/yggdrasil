//! Who cut a run, why and when — and whether a finished reply answers its message (R1227-10..15).
//!
//! 12-26: the app's stall watchdog cut MAIN's turn on the owner's 20:49 message after 41 minutes. The
//! cut was stored as a finished reply that said only "aborted": the brain could not tell it from the
//! owner's Stop, so the message was not sent again, and the history fold showed it as handled.
//! Every cut now stores `info.error.data = {message, by, reason, at}`, and one rule (`answers`) says
//! what an answer is: words, and no error.
use crate::{message_text, now_ms};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use tokio::sync::Notify;

/// Who cut a run (`error.data.by`).
pub(crate) const WATCHDOG: &str = "watchdog"; // the app's stall watchdog: the message goes out again once
pub(crate) const PAGE: &str = "page"; // the open page's own guard: it tells the person to send again
pub(crate) const STOP: &str = "stop"; // the Stop button, or a bare abort call: final
pub(crate) const HOLD: &str = "hold";
pub(crate) const CLOSE: &str = "close";
pub(crate) const RESTART: &str = "restart";

/// The word an aborted run's error opens with.
const ABORTED: &str = "aborted";

/// The cut asked for on the run in flight, by session, tied to that run's cancel handle: a cut that came
/// too late never marks the next run.
static ASKED: LazyLock<Mutex<HashMap<String, (Arc<Notify>, Value)>>> = LazyLock::new(Default::default);

/// Records who cuts the run `run` of `id`, before it is notified. The first cut stands, but a person's
/// (or a manager's) stop beats an automatic one: that message must not come back.
pub(crate) fn ask(id: &str, run: &Arc<Notify>, by: &str, reason: &str) {
    let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((n, c)) = asked.get(id) {
        let auto = |b: &str| matches!(b, WATCHDOG | PAGE);
        if Arc::ptr_eq(n, run) && !(auto(c["by"].as_str().unwrap_or_default()) && !auto(by)) {
            return;
        }
    }
    asked.insert(id.to_string(), (run.clone(), json!({ "by": by, "reason": reason, "at": now_ms() })));
}

/// The cut asked for on this very run, taken off the record.
pub(crate) fn take(id: &str, run: &Arc<Notify>) -> Option<Value> {
    let mut asked = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    if !asked.get(id).is_some_and(|(n, _)| Arc::ptr_eq(n, run)) {
        return None;
    }
    asked.remove(id).map(|(_, c)| c)
}

/// The body of `POST /session/:id/abort`: `{by: "watchdog"|"page", reason}`. Nothing, or anything else, is a Stop.
pub(crate) fn of_body(body: &[u8]) -> (&'static str, String) {
    let v: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let by = match v["by"].as_str() {
        Some(WATCHDOG) => WATCHDOG,
        Some(PAGE) => PAGE,
        _ => return (STOP, String::new()),
    };
    (by, crate::first_line(v["reason"].as_str().unwrap_or_default(), 200))
}

/// The error an aborted run is stored with.
pub(crate) fn error_of(cut: Option<Value>) -> Value {
    let mut data = cut.unwrap_or_else(|| json!({ "by": STOP, "reason": "", "at": now_ms() }));
    let who = match data["by"].as_str() {
        Some(WATCHDOG) => "the app's watchdog stopped the run",
        Some(PAGE) => "the open page stopped a run that seemed stuck",
        Some(HOLD) => "a hold stopped the run",
        Some(CLOSE) => "the session was closed",
        _ => "stopped by hand",
    };
    let why = data["reason"].as_str().filter(|r| !r.is_empty()).map(|r| format!(" — {r}")).unwrap_or_default();
    data["message"] = json!(format!("{ABORTED}: {who}{why}"));
    json!({ "name": "MessageAbortedError", "data": data })
}

fn is_aborted(r: &Value) -> bool {
    r["info"]["error"]["name"] == "MessageAbortedError"
}

/// The app's watchdog cut this reply.
pub(crate) fn by_watchdog(r: &Value) -> bool {
    is_aborted(r) && r["info"]["error"]["data"]["by"] == WATCHDOG
}

/// Stopped on purpose (Stop, a hold, a close) — or by the page, which told the person to send again: the
/// message is not sent again. An abort stored before R1227 names nobody and counts as one.
pub(crate) fn is_final(r: &Value) -> bool {
    is_aborted(r) && !by_watchdog(r)
}

/// Does this finished reply answer its message? It has words and no error.
pub(crate) fn answers(r: &Value) -> bool {
    r["info"]["role"] == "assistant" && r["info"]["time"]["completed"].is_number() && r["info"]["error"].is_null() && !message_text(r).trim().is_empty()
}

/// How a finished reply that is no answer ended: "cut at 21:30:12, not answered: aborted: the app's
/// watchdog stopped the run — no events for 606s". `None` for an answer, or a run still going.
pub(crate) fn line(r: &Value) -> Option<String> {
    let i = &r["info"];
    let done = i["time"]["completed"].as_u64().filter(|_| i["role"] == "assistant" && !answers(r))?;
    let e = &i["error"];
    if e.is_null() {
        return Some(format!("ended at {} without a word, not answered", clock(done)));
    }
    let word = if is_aborted(r) || e["data"]["by"] == RESTART { "cut" } else { "failed" };
    let what = e["data"]["message"].as_str().or(e["name"].as_str()).unwrap_or("error");
    Some(format!("{word} at {}, not answered: {}", clock(e["data"]["at"].as_u64().unwrap_or(done)), crate::first_line(what, 200)))
}

fn clock(at: u64) -> String {
    crate::usage::short_time(at)
}

/// The tools a reply called, by name (cut ones included).
pub(crate) fn tools_of(r: &Value) -> Vec<String> {
    r["parts"].as_array().into_iter().flatten().filter(|p| p["type"] == "tool").filter_map(|p| p["tool"].as_str().map(String::from)).collect()
}

/// " (43 tool calls made before it ended)" for a report on a run that did not finish.
pub(crate) fn made(tools: usize) -> String {
    match tools {
        0 => String::new(),
        1 => " (1 tool call made before it ended)".into(),
        n => format!(" ({n} tool calls made before it ended)"),
    }
}
