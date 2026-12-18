//! Slice 6b: context roll-up for marathon sessions (LIFE.md pattern 1: a 148k-token
//! history can't go upstream raw every turn).
//!
//! Two mechanisms, both keyed on `YGG_ROLLUP_TOKENS` (estimated tokens, 0 = off):
//! - **Roll-up** (run start, one extra upstream call): the older part of the history is
//!   summarized and the summary is stored opencode-style — a user message with a
//!   `{"type":"compaction","auto":true}` part, then an assistant message with
//!   `info.summary: true` carrying the summary text. Upstream history starts at the latest
//!   compaction; the recent tail (`YGG_ROLLUP_KEEP_TOKENS`) stays verbatim.
//! - **Prune** (inside one run, no extra call): when a single run's tool outputs push the
//!   conversation over the limit, older tool results are replaced by a stub in the upstream
//!   view only. The stored parts keep the full output.
//!
//! Token counts are estimates (bytes of the JSON request / 4). There's no tokenizer for
//! every upstream, and the limit only needs to be in the right range.

use serde_json::{Value, json};

/// What the compaction user message says upstream (opencode's wording).
pub const COMPACTION_ASK: &str = "What did we do so far?";
/// Replaces an old tool result in the upstream view.
pub const PRUNED: &str = "[result pruned; its findings are in your later messages; do not repeat the call]";
/// Max chars of one tool result inside the summary transcript.
const TRANSCRIPT_TOOL_CHARS: usize = 2_000;

pub const PROMPT: &str = "[yggdrasil roll-up] You are compressing an agent conversation so it can continue \
in a fresh context. Write a dense summary that a coding agent can resume from: the user's goals and \
preferences, decisions made, files and commands touched (exact paths), results of tool runs that still \
matter, errors and how they were resolved, the current state, and open tasks. Plain text, no preamble.";

/// Added to `PROMPT` when the roll-up covers one-line digests of past exchanges (a long-lived door).
pub const DIGEST_NOTE: &str = "The conversation below is a long stretch of days: older exchanges are one line each \
(oldest first), newer facts override older ones. Keep, with their date and time as written, every fact \
about what is up, moved, shipped, done, broken or still open (which computer, which build, which \
session), what the owner decided, and the owner's standing rules. Drop chit-chat.";

pub fn est_tokens(convo: &[Value]) -> usize {
    // an image block costs what a model charges for it (~1.6k tokens), never its base64 bytes
    // (one phone photo would otherwise read as ~50k tokens and force a roll-up every turn)
    const IMAGE_TOKENS: usize = 1600;
    let mut images = 0usize;
    let light: Vec<Value> = convo
        .iter()
        .map(|m| match m["content"].as_array() {
            Some(parts) => {
                let mut m = m.clone();
                m["content"] = Value::Array(
                    parts.iter().filter(|p| if p["type"] == "image_url" { images += 1; false } else { true }).cloned().collect(),
                );
                m
            }
            None => m.clone(),
        })
        .collect();
    serde_json::to_string(&light).map_or(0, |s| s.len()) / 4 + images * IMAGE_TOKENS
}

/// Prunes old tool results (oldest first, never the latest step's) until the estimate
/// fits `limit`. Returns how many were pruned.
pub fn prune(convo: &mut Vec<Value>, limit: usize) -> usize {
    let mut est = est_tokens(convo);
    if est <= limit {
        return 0;
    }
    let limit = limit * 3 / 4; // headroom: don't re-cross the limit every step
    let latest_step = convo.iter().rposition(|m| m["role"] == "assistant" && m.get("tool_calls").is_some());
    let end = latest_step.unwrap_or(convo.len());
    let mut n = 0;
    for m in convo[..end].iter_mut() {
        if est <= limit {
            break;
        }
        if m["role"] != "tool" || m["content"] == PRUNED {
            continue;
        }
        let old = m["content"].as_str().map_or(0, str::len);
        m["content"] = json!(PRUNED);
        est = est.saturating_sub(old.saturating_sub(PRUNED.len()) / 4);
        n += 1;
    }
    // F1 (12-17): a resumed run whose ONE stored assistant message holds thousands of tool parts
    // is one giant "latest step": nothing above can touch it. Cut it down to its last K calls.
    if est > limit {
        if let Some(step) = latest_step {
            for keep in [LATEST_KEEP, LATEST_KEEP / 4, 2] {
                n += trim_step(convo, step, keep);
                est = est_tokens(convo);
                if est <= limit {
                    break;
                }
            }
        }
    }
    n
}

/// Calls of the latest step kept verbatim when that step alone is over the limit.
const LATEST_KEEP: usize = 24;

/// Cuts the assistant step at `at` down to its last `keep` tool calls: the older calls and their
/// results leave the upstream view (one line in the step's text says how many). Returns how many
/// calls were cut. The stored parts are untouched.
fn trim_step(convo: &mut Vec<Value>, at: usize, keep: usize) -> usize {
    let Some(calls) = convo[at]["tool_calls"].as_array().cloned() else { return 0 };
    if calls.len() <= keep {
        return 0;
    }
    let cut: Vec<Value> = calls[..calls.len() - keep].iter().filter_map(|c| c.get("id").cloned()).collect();
    let cut_n = calls.len() - keep;
    let text = convo[at]["content"].as_str().unwrap_or_default().to_string();
    let note = format!("[{cut_n} earlier tool calls of this run left out to fit the context; their findings are in your later messages; do not repeat them]");
    convo[at]["content"] = json!(if text.is_empty() { note } else { format!("{text}\n{note}") });
    convo[at]["tool_calls"] = json!(calls[calls.len() - keep..]);
    let mut i = at + 1;
    while i < convo.len() && convo[i]["role"] == "tool" {
        if cut.contains(&convo[i]["tool_call_id"]) {
            convo.remove(i);
        } else {
            i += 1;
        }
    }
    cut_n
}

/// Renders upstream messages as a plain transcript for the summarizer.
pub fn transcript(convo: &[Value]) -> String {
    let mut out = String::new();
    for m in convo {
        let role = m["role"].as_str().unwrap_or("?");
        if let Some(c) = m["content"].as_str().filter(|c| !c.is_empty()) {
            let c = if role == "tool" { clip(c, TRANSCRIPT_TOOL_CHARS) } else { c.to_string() };
            out.push_str(&format!("{}: {c}\n\n", role.to_uppercase()));
        }
        for tc in m["tool_calls"].as_array().into_iter().flatten() {
            let f = &tc["function"];
            out.push_str(&format!("ASSISTANT called {}({})\n\n", f["name"].as_str().unwrap_or("?"),
                clip(f["arguments"].as_str().unwrap_or(""), TRANSCRIPT_TOOL_CHARS)));
        }
    }
    out
}

fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut cut = max;
    while !s.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{} [... {} more bytes]", &s[..cut], s.len() - cut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prune_spares_latest_step() {
        let big = "x".repeat(4000);
        let mut c = vec![
            json!({"role":"user","content":"go"}),
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"a"}]}),
            json!({"role":"tool","tool_call_id":"a","content":big}),
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"b"}]}),
            json!({"role":"tool","tool_call_id":"b","content":big}),
        ];
        assert_eq!(prune(&mut c, 100), 1);
        assert_eq!(c[2]["content"], PRUNED);
        assert_eq!(c[4]["content"].as_str().unwrap().len(), 4000);
        assert_eq!(prune(&mut c, 100_000), 0);
    }
}
