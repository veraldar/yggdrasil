//! Guards against a model that loops inside one run (friction 12-17: qwen4 research sessions
//! made 1,500 identical `librarian_search` calls, 688 identical failing `edit`s, 211 identical
//! `glob`s; nothing counted them and nothing ended the run).
//!
//! - [`RepeatGuard`]: the 3rd identical tool+input in one run is not executed (the model is told
//!   to use the earlier result or change the input); after [`STUCK_AFTER`] refused repeats the
//!   run ends with a `stuck: repeating <tool> <input>` report.
//! - [`is_context_error`]: an upstream 400 that says the request is over the model's window.
//! - [`is_guard_stop`]: the error texts of the step cap and the stuck report (not a quota stop).

use serde_json::Value;
use std::collections::HashMap;

/// The Nth identical call of a run is refused (the first two run).
pub const REFUSE_FROM: usize = 3;
/// Refused repeats in one run after which the run ends as stuck.
pub const STUCK_AFTER: usize = 8;

/// Tools that change the world: a successful one with a NEW input means the same read that ran
/// before may answer differently now, so its repeat count starts again (edit, then read the file
/// again, then edit again is work, not a loop). Calls that fail, and repeats of the very same
/// mutating call, never reset anything.
const MUTATING: &[&str] = &["write", "edit", "bash", "session_start", "session_send", "session_close", "librarian_remember"];

#[derive(Default)]
pub struct RepeatGuard {
    /// key → (world version when last counted, identical calls counted in that version)
    seen: HashMap<String, (u64, usize)>,
    version: u64,
    last_mutation: Option<String>,
    refused: usize,
    last_refused: Option<(String, String)>,
}

fn key_of(tool: &str, arguments: &str) -> String {
    // key order and spacing of the JSON must not hide a repeat
    let norm = serde_json::from_str::<Value>(arguments).map(|v| v.to_string()).unwrap_or_else(|_| arguments.trim().to_string());
    format!("{tool}\u{0}{norm}")
}

/// A short single-line view of a call's input for a message.
pub fn short_input(arguments: &str) -> String {
    let one: String = arguments.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut s: String = one.chars().take(80).collect();
    if one.chars().count() > 80 {
        s.push('…');
    }
    s
}

impl RepeatGuard {
    /// Counts the call; `Some(text)` = do not run it, hand the model this text instead.
    pub fn before(&mut self, tool: &str, arguments: &str) -> Option<String> {
        let key = key_of(tool, arguments);
        let e = self.seen.entry(key).or_insert((self.version, 0));
        if e.0 != self.version {
            *e = (self.version, 0);
        }
        e.1 += 1;
        if e.1 < REFUSE_FROM {
            return None;
        }
        self.refused += 1;
        self.last_refused = Some((tool.to_string(), short_input(arguments)));
        Some(format!(
            "you already ran this exact call {} times in this run — use that result, or change the input. \
             Repeating it will not give a different answer.",
            e.1 - 1
        ))
    }

    /// What the executed call came to; a successful mutation with a new input starts the counts again.
    pub fn after(&mut self, tool: &str, arguments: &str, ok: bool) {
        if !ok || !MUTATING.contains(&tool) {
            return;
        }
        let key = key_of(tool, arguments);
        if self.last_mutation.as_deref() != Some(key.as_str()) {
            // the mutation's own count carries over: only OTHER calls start again
            let own = self.seen.get(&key).map_or(0, |e| e.1);
            self.version += 1;
            self.seen.insert(key.clone(), (self.version, own));
            self.last_mutation = Some(key);
        }
    }

    /// The report that ends the run once it has been refused too often.
    pub fn stuck(&self) -> Option<String> {
        if self.refused < STUCK_AFTER {
            return None;
        }
        let (tool, input) = self.last_refused.clone().unwrap_or_default();
        Some(format!(
            "stuck: repeating {tool} {input} — the same call was refused {} times in this run; \
             send it a message with a different approach to continue",
            self.refused
        ))
    }
}

/// An upstream refusal because the request does not fit the model's window.
pub fn is_context_error(e: &str) -> bool {
    let low = e.to_ascii_lowercase();
    low.contains("maximum context length")
        || low.contains("context_length_exceeded")
        || low.contains("context length exceeded")
        || low.contains("exceeds the context window")
        || low.contains("prompt is too long")
        || (low.contains("tokens") && low.contains("limit") && (low.contains("exceed") || low.contains("maximum") || low.contains("too many")))
}

/// The run's own stop texts (the step cap, the stuck report): never read as a quota stop, whatever
/// words the call input echoed in them.
pub fn is_guard_stop(e: &str) -> bool {
    e.starts_with("stuck: repeating ") || e.starts_with("stopped at the step cap")
}

/// The text of the cap's stop.
pub fn step_cap_text(cap: usize) -> String {
    format!("stopped at the step cap ({cap} upstream calls); send it a message to continue")
}

#[cfg(test)]
#[path = "loopguard_tests.rs"]
mod loopguard_tests;
