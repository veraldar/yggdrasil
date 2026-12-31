//! A link to one message (evaluation 12-27, R1227-19). The app's copy key gives the address of a message, the owner
//! pastes it in front of his words, and MAIN has no tool that opens one message: it answered from what it guessed the
//! message said (12-26 20:27). So the brain reads it: the message's words, who wrote it and when
//! stand in front of the turn. They are frozen on the turn when it is stored (`meta.linked`), so its bytes never change.

use crate::{AppState, Session};
use serde_json::Value;
use std::collections::HashMap;

/// links read per turn, and the characters kept of each message (its start and its end)
const LINKS: usize = 3;
const HEAD: usize = 1500;
const TAIL: usize = 500;

/// `(session, message)` for each link in `text`: `…/session/<slug>?id=ses_…&msg=msg_…`, and the form copied until
/// 12-27, `…/session/<slug>?id=ses_… msg_…`. A bare `msg_…` is no link (the brain's own notices are full of them).
fn links(text: &str) -> Vec<(String, String)> {
    let id = |w: &str, pre: &str| -> Option<String> {
        let rest = w.strip_prefix(pre)?;
        let n = rest.bytes().take_while(u8::is_ascii_alphanumeric).count();
        (n > 0).then(|| format!("{pre}{}", &rest[..n]))
    };
    let mut out: Vec<(String, String)> = Vec::new();
    for (at, _) in text.match_indices("/session/") {
        let rest = &text[at..];
        let end = rest.find(|c: char| c.is_whitespace() || matches!(c, ')' | ']' | '>' | '<' | '"' | '`')).unwrap_or(rest.len());
        let (url, after) = rest.split_at(end);
        let param = |k: &str, pre: &str| url.split(['?', '&', '#']).skip(1).find_map(|p| id(p.strip_prefix(k)?, pre));
        let Some(ses) = param("id=", "ses_") else { continue };
        let Some(msg) = param("msg=", "msg_").or_else(|| id(after.trim_start(), "msg_")) else { continue };
        if !out.iter().any(|(_, m)| *m == msg) {
            out.push((ses, msg));
        }
    }
    out.truncate(LINKS);
    out
}

fn clip(t: &str) -> String {
    let n = t.chars().count();
    if n <= HEAD + TAIL {
        return t.to_string();
    }
    let head: String = t.chars().take(HEAD).collect();
    let tail: String = t.chars().skip(n - TAIL).collect();
    format!("{head}\n[… {} characters left out …]\n{tail}", n - HEAD - TAIL)
}

fn one(sessions: &HashMap<String, Session>, may: &dyn Fn(&str) -> bool, reader: &str, ses: &str, msg: &str) -> String {
    let missing = |why: &str| format!("[the linked message {msg} (session {ses}): {why}. Say that you cannot see it; never guess what it says.]");
    let Some(s) = sessions.get(ses) else { return missing("this brain has no such session") };
    if !may(ses) {
        return missing("not one of your sessions");
    }
    let Some(m) = s.messages.iter().find(|m| m["info"]["id"] == msg) else {
        return missing(if s.info["remote"].is_object() { "it is kept on that session's own root" } else { "that session has no such message" });
    };
    let by = match (m["info"]["role"].as_str(), ses == reader) {
        (Some("assistant"), true) => "written by you".to_string(),
        (Some("assistant"), false) => "written by that session".to_string(),
        _ => match crate::speaker_of(m).as_str() {
            "OWNER" => "written by the user".to_string(),
            who => format!("from {who}"),
        },
    };
    let at = m["info"]["time"]["created"].as_u64().map(|t| format!(", {}", crate::provider::local_time(t))).unwrap_or_default();
    let place = if ses == reader { "this conversation".to_string() } else { format!("\"{}\" (id={ses})", crate::tree::title_of(s)) };
    let text = crate::message_text(m);
    let text = if text.trim().is_empty() { "(no text)".to_string() } else { clip(text.trim()) };
    format!("[the linked message {msg}, {by}{at}, in {place}:]\n{text}\n[end of the linked message]")
}

/// What stands in front of the turn `reader` is about to answer, for the links its message `text` and the reports it
/// carries (`lines`) hold, and the release plan when he wrote under it (`releases::told`). A session reads only what it
/// may read (`tree::may_read`); a link the owner sent himself opens for whoever he sent it to.
pub fn block(st: &AppState, reader: &str, owner: bool, text: &str, lines: &[String]) -> Option<String> {
    let plan = owner.then(|| crate::releases::told(st, text)).flatten();
    let his = links(text);
    let mut all = his.clone();
    all.extend(links(&lines.join("\n")).into_iter().filter(|l| !his.contains(l)));
    all.truncate(LINKS);
    if all.is_empty() {
        return plan;
    }
    let sessions = st.sessions.lock().unwrap();
    let read = all
        .iter()
        .map(|(ses, msg)| {
            let sent_by_him = owner && his.iter().any(|(_, m)| m == msg);
            one(&sessions, &|id| sent_by_him || crate::tree::may_read(st, &sessions, reader, id), reader, ses, msg)
        });
    let out: Vec<String> = plan.into_iter().chain(read).collect();
    Some(out.join("\n"))
}

/// The line between the linked message and the turn's own words, when they are not the owner's: only his are "the
/// user's message".
pub const MESSAGE_LINE: &str = "[the message that carries the link, not written by the user]";

/// The block frozen on a stored turn, with the line that opens the turn's own words.
pub fn of(m: &Value) -> Option<String> {
    let block = m["info"]["meta"]["linked"].as_str().filter(|t| !t.is_empty())?;
    let line = if crate::speaker_of(m) == "OWNER" { crate::USER_MESSAGE_LINE } else { MESSAGE_LINE };
    Some(format!("{block}\n{line}\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_forms_of_a_link_and_nothing_else() {
        let l = |t: &str| links(t).into_iter().map(|(s, m)| format!("{s}/{m}")).collect::<Vec<_>>();
        assert_eq!(l("https://ap.example/session/main?id=ses_ab12&msg=msg_cd34 and this?"), ["ses_ab12/msg_cd34"]);
        assert_eq!(l("look: https://ap.example/session/main?id=ses_ab12 msg_cd34 what is it"), ["ses_ab12/msg_cd34"], "as copied until 12-27");
        assert_eq!(l("see [his note](/session/fix-x?id=ses_1&msg=msg_2), and (/session/fix-x?id=ses_1&msg=msg_2)."), ["ses_1/msg_2"]);
        assert!(l("ASYNC-DONE turn=msg_1 session=ses_2 reply=msg_3").is_empty());
        assert!(l("https://ap.example/session/main?id=ses_ab12 what is this msg_").is_empty(), "a session, no message");
        assert_eq!(l(&(1..6).map(|i| format!("/session/a?id=ses_1&msg=msg_{i} ")).collect::<String>()).len(), LINKS);
    }

    #[test]
    fn a_long_message_keeps_both_ends() {
        let t = format!("START{}END", "é".repeat(5000));
        let c = clip(&t);
        assert!(c.starts_with("START") && c.ends_with("END") && c.contains("characters left out") && c.chars().count() < 2100);
        assert_eq!(clip("short"), "short");
    }
}
