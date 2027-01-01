//! Guards against a model that loops inside one run (friction 12-17: qwen4 research sessions
//! made 1,500 identical `librarian_search` calls, 688 identical failing `edit`s, 211 identical
//! `glob`s; nothing counted them and nothing ended the run).
//!
//! - [`RepeatGuard`]: the 3rd identical tool+input in one run is not executed (the model is told
//!   to use the earlier result or change the input); after [`STUCK_AFTER`] refused repeats the
//!   run ends with a `stuck: repeating <tool> <input>` report.
//! - [`is_context_error`]: an upstream 400 that says the request is over the model's window.
//! - [`is_guard_stop`]: the error texts of the step cap and the stuck report (not a quota stop).
//! - [`LookupBudget`] (R1222-54): the coordinator's lookups per turn. The repeat guard only stops
//!   the 3rd IDENTICAL call, so a door that rewords its search ran 52 librarian searches and 80
//!   calls in one turn (#8278, 234.6 s, still wrong) where one `session_send` to the session that
//!   ran the thing would have answered.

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
    let mut args = serde_json::from_str::<Value>(arguments);
    // R1228-5 (12-27 #9869): nor may `feel` — it colours the spoken line, never what a hand-off does
    if let (true, Ok(Value::Object(o))) = (matches!(tool, "session_start" | "session_send"), &mut args) {
        o.remove("feel");
    }
    let norm = args.map(|v| v.to_string()).unwrap_or_else(|_| arguments.trim().to_string());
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

/// R1222-54: librarian lookups one coordinator turn may make (MAIN 12-09→12-22: 2,167 of 2,179
/// tool turns used 4 or fewer; #8278 used 52). `YGG_COORD_LIBRARIAN_CAP` sets it, 0 = no cap.
pub const LIBRARIAN_PER_TURN: usize = 4;
/// …and lookups of any kind (reads, greps, globs, web fetches, session finds, librarian): 98% of
/// those turns used 12 or fewer (#8288, the repeat of #8278: 34). `YGG_COORD_LOOKUP_CAP`, 0 = no cap.
pub const LOOKUPS_PER_TURN: usize = 12;
/// Refused lookups after which the turn ends (never silent: the stop text says why).
pub const LOOKUP_STUCK_AFTER: usize = 8;

/// A librarian call that only looks something up (remember, forget and supersede change the store: R0101-27).
fn is_librarian_lookup(tool: &str) -> bool {
    tool.starts_with("librarian_") && !matches!(tool, "librarian_remember" | "librarian_forget" | "librarian_supersede")
}

/// The calls that look for a fact instead of doing or asking. `session_read` is not one: reading
/// the session that runs the thing is the source, not a search.
fn is_lookup(tool: &str) -> bool {
    is_librarian_lookup(tool) || matches!(tool, "read" | "grep" | "glob" | "webfetch" | "sessions_find")
}

/// The coordinator's lookup budget for one turn (R1222-54).
pub struct LookupBudget {
    librarian_cap: usize,
    lookup_cap: usize,
    librarian: usize,
    lookups: usize,
    refused: usize,
    /// the refusals that end the turn (`one_more_step` raises it)
    stop_at: usize,
}

impl LookupBudget {
    /// The budget with explicit caps (0 = that cap is off).
    pub fn new(librarian_cap: usize, lookup_cap: usize) -> Self {
        LookupBudget { librarian_cap, lookup_cap, librarian: 0, lookups: 0, refused: 0, stop_at: LOOKUP_STUCK_AFTER }
    }

    /// The door's budget: the defaults above, or the box's `YGG_COORD_LIBRARIAN_CAP` / `YGG_COORD_LOOKUP_CAP`.
    pub fn for_door() -> Self {
        let num = |k: &str, d: usize| std::env::var(k).ok().and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(d);
        Self::new(num("YGG_COORD_LIBRARIAN_CAP", LIBRARIAN_PER_TURN), num("YGG_COORD_LOOKUP_CAP", LOOKUPS_PER_TURN))
    }

    /// Counts a lookup about to run; `Some(text)` = the budget is spent: do not run it, hand the
    /// model this text instead. Other calls (sends, starts, edits) are never refused here.
    pub fn before(&mut self, tool: &str) -> Option<String> {
        if !is_lookup(tool) {
            return None;
        }
        let lib = is_librarian_lookup(tool);
        let over_lib = lib && self.librarian_cap > 0 && self.librarian >= self.librarian_cap;
        let over_all = self.lookup_cap > 0 && self.lookups >= self.lookup_cap;
        if !over_lib && !over_all {
            self.lookups += 1;
            if lib {
                self.librarian += 1;
            }
            return None;
        }
        self.refused += 1;
        let spent = if over_lib {
            format!("{} librarian searches", self.librarian_cap)
        } else {
            format!("{} lookups", self.lookup_cap)
        };
        Some(format!(
            "not run: this turn's lookup budget is spent ({spent}). Rewording the search will not find what the \
             searches so far did not. If the question is about something a session runs, built or found (its page, \
             port, build, state), `session_send` the question to that session — it knows; the [tree] lists them. \
             Otherwise answer now with what you found, say plainly what you could not confirm, or start a \
             `research` session for the long dig."
        ))
    }

    /// R0101-28: the turn goes on to do what it still owes; the next refused lookup ends it.
    pub fn one_more_step(&mut self) {
        self.stop_at = self.refused + 1;
    }

    /// The report that ends the turn once lookups were refused too often.
    pub fn stuck(&self) -> Option<String> {
        (self.refused >= self.stop_at).then(|| {
            format!(
                "stuck: lookup budget spent — {} more lookups were refused in this turn; send it a message, \
                 or ask the session that runs the thing",
                self.refused
            )
        })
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
    e.starts_with("stuck: repeating ") || e.starts_with("stuck: lookup budget spent") || e.starts_with("stopped at the step cap")
}

/// The text of the cap's stop.
pub fn step_cap_text(cap: usize) -> String {
    format!("stopped at the step cap ({cap} upstream calls); send it a message to continue")
}

#[cfg(test)]
#[path = "loopguard_tests.rs"]
mod loopguard_tests;
