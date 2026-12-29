//! How long the root's model may think before it answers: a level of its own, whatever the model is
//! (owner 12-28: "change the thinking level of the coordinator independently of the model").
//!
//! Until 12-28 the level existed (`info.model.variant`, the role's `variant`) and was sent on the
//! Anthropic wire only. Every live root speaks the OpenAI wire to oMLX, where it was dropped: MAIN said
//! `high` and every turn logged `think=0`.
//!
//! What the levels are on that wire was measured on oMLX 0.8.5 with qwen4 (12-28, one 17,585-token prompt):
//! - `thinking_budget: n` stops the thinking near n tokens and keeps the server's prompt cache, so a change
//!   of level costs nothing;
//! - `reasoning_effort: "low"` limits nothing (9,800 characters of thinking, as with no level at all) and
//!   loses the cache (+11 s), so no level is made of it;
//! - `reasoning_effort: "off"` does switch thinking off; the first call after a switch reads the prompt again.
//!
//! `high` sends nothing, exactly as before this file: a root nobody touches behaves the same.
//! A level goes only to a server that says it takes one (`reasoning_levels` in oMLX's `/v1/models/status`):
//! an unknown field is a 400 on other services.

use std::{collections::HashMap, sync::Mutex, time::{Duration, Instant}};

use serde_json::{Value, json};

use crate::{Dialect, provider};

/// Every level, longest first (the order the pickers show).
pub(crate) const LEVELS: [&str; 4] = ["high", "medium", "low", "off"];
/// The coordinator's fifth setting: a first pass reads each message (first_pass.rs), then the turn runs at `medium`.
pub(crate) const AUTO: &str = "auto";

/// `low` on the OpenAI wire: what the 12-27 bench ran (30 of the owner's messages: as good as no limit, in less than
/// half the time).
const LOW: u64 = 300;
const MEDIUM: u64 = 1_024;

pub(crate) fn is_level(v: &str) -> bool {
    LEVELS.contains(&v)
}

/// The tokens a level allows on the OpenAI wire; `None` = no number (`high`: no limit, `off`: none at all).
pub(crate) fn budget(level: &str) -> Option<u64> {
    match level {
        "low" => Some(LOW),
        "medium" => Some(MEDIUM),
        _ => None,
    }
}

/// Puts `level` into an OpenAI-wire body. Returns the budget sent (LAT `think=`), 0 when no number was.
pub(crate) fn put(body: &mut Value, level: &str) -> u64 {
    if level == "off" {
        body["reasoning_effort"] = json!("off");
    }
    let n = budget(level);
    if let Some(n) = n {
        body["thinking_budget"] = json!(n);
    }
    n.unwrap_or(0)
}

/// How long an answer holds; a server that did not answer is asked again sooner.
const KNOWN: Duration = Duration::from_secs(600);
const UNKNOWN: Duration = Duration::from_secs(30);
/// One turn waits this long for the answer at most.
const WAIT: Duration = Duration::from_millis(1_500);

type Seen = HashMap<(String, String), (bool, Instant, Duration)>;
static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

/// Does the server at `base` take a level for `model`? Asked once, then kept. A service on the internet is not asked.
pub(crate) async fn takes(http: &reqwest::Client, base: &str, key: Option<&str>, model: &str) -> bool {
    let base = base.trim_end_matches('/');
    if provider::locality(base) == "remote" {
        return false;
    }
    let at = (base.to_string(), model.to_string());
    if let Some((yes, when, holds)) = SEEN.lock().unwrap().as_ref().and_then(|m| m.get(&at))
        && when.elapsed() < *holds
    {
        return *yes;
    }
    let mut r = http.get(format!("{base}/models/status")).timeout(WAIT);
    if let Some(k) = key.filter(|k| !k.is_empty()) {
        r = r.bearer_auth(k);
    }
    let (yes, holds) = match r.send().await {
        Ok(resp) if resp.status().is_success() => (resp.json::<Value>().await.is_ok_and(|v| says_levels(&v, model)), KNOWN),
        // it answered, and has no such page: another kind of server
        Ok(resp) if matches!(resp.status().as_u16(), 404 | 405 | 501) => (false, KNOWN),
        _ => (false, UNKNOWN),
    };
    if !yes {
        eprintln!("THINK {model}: its server takes no thinking level (asked {base}/models/status)");
    }
    SEEN.lock().unwrap().get_or_insert_default().insert(at, (yes, Instant::now(), holds));
    yes
}

fn says_levels(status: &Value, model: &str) -> bool {
    status["models"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|m| m["id"] == model || m["model_alias"] == model)
        .is_some_and(|m| m["reasoning_levels"].as_array().is_some_and(|l| !l.is_empty()))
}
