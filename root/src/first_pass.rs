//! The first pass (thinking level `auto`): before MAIN reads a message of the owner's, one short call to the same model
//! settles two things (asked for by the owner on 12-28):
//!
//! - **context**: does the message, or the talk just before it, show what it is about? If not, MAIN looks once and asks;
//!   the brain refuses every hand-off of that turn (`refusal`). A note alone did not hold: in the 12-28 replay a bare
//!   "yes the second one" was seen as missing, and MAIN still started a session that restarts services.
//! - **next**: answer or hand over. `ask_turn::kind` decides wherever it is sure (it is the better judge: 38 of 42 fresh
//!   messages against 36); the model decides only what that rule leaves open.
//!
//! It also says short or long thinking, and that is only kept, not used: with short = 300 tokens the blind quality of 30
//! replayed messages fell twice (-0.33 and -0.22 of 5 against no limit, 0.2 is allowed), so the turn runs at `medium`.
//!
//! The decision is stored on the message (`meta.first`) and rendered from there on every later turn, so the server's
//! prompt cache holds and a restart keeps it. No answer within `WAIT`, or one that cannot be read: the turn runs
//! with no note. The prompt is first_pass.txt, which sim/think-level replays over real messages.

use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::{AppState, Dialect, asks, ask_turn, think};

const PROMPT: &str = include_str!("first_pass.txt");
/// It answers in half a second on a free server, 2.2 s at the 90th percentile on a busy one.
const WAIT: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct First {
    pub missing: bool,
    pub delegate: bool,
    pub long: bool,
    /// The brain's word rule said it (an order or a question by its form), not the model's guess.
    pub sure: bool,
}

impl First {
    fn json(self) -> Value {
        json!({ "context": if self.missing { "missing" } else { "clear" }, "next": if self.delegate { "delegate" } else { "answer" }, "think": if self.long { "long" } else { "short" }, "sure": self.sure })
    }

    fn of(m: &Value) -> Option<First> {
        let f = &m["info"]["meta"]["first"];
        f.is_object().then(|| First { missing: f["context"] == "missing", delegate: f["next"] == "delegate", long: f["think"] == "long", sure: f["sure"] == true })
    }
}

/// What the model said, or `None` when it cannot be read.
fn parse(t: &str) -> Option<First> {
    let v: Value = serde_json::from_str(&t[t.find('{')?..=t.rfind('}')?]).ok()?;
    let missing = match v["context"].as_str()? {
        "missing" => true,
        "clear" => false,
        _ => return None,
    };
    let delegate = match v["next"].as_str()? {
        "delegate" => !missing,
        "answer" => false,
        _ => return None,
    };
    Some(First { missing, delegate, long: v["think"] == "long", sure: false })
}

/// The last four messages before `at`, as the model is shown them.
fn before(messages: &[Value], at: usize) -> String {
    let mut out: Vec<String> = messages[..at]
        .iter()
        .rev()
        .filter(|m| !crate::is_compaction(m))
        .filter_map(|m| {
            let t: String = crate::message_text(m).trim().chars().take(350).collect();
            let who = if m["info"]["role"] == "assistant" { "Assistant" } else if asks::is_owner_turn(m) { "Owner" } else { "System" };
            (!t.is_empty()).then(|| format!("{who}: {t}"))
        })
        .take(4)
        .collect();
    out.reverse();
    if out.is_empty() { "(nothing)".into() } else { out.join("\n") }
}

/// Decides for the message `turn` of session `id`, once, and stores it there and in `messages`.
pub(crate) async fn run(st: &AppState, id: &str, messages: &mut [Value], turn: &str) {
    let Some(at) = messages.iter().position(|m| m["info"]["id"] == turn) else { return };
    let m = &messages[at];
    let text = crate::message_text(m);
    if First::of(m).is_some() || !asks::is_owner_turn(m) || text.trim().is_empty() {
        return;
    }
    let started = Instant::now();
    let said = match tokio::time::timeout(WAIT, ask(st, id, &before(messages, at), &text)).await {
        Ok(Ok(t)) => t,
        Ok(Err(e)) => return eprintln!("FIRST session={id} no decision: {e}"),
        Err(_) => return eprintln!("FIRST session={id} no decision within {} ms", WAIT.as_millis()),
    };
    let Some(mut f) = parse(&said) else { return eprintln!("FIRST session={id} no decision: the answer cannot be read") };
    // a picture or a file it carries shows what it is about, and the model of this call does not see it
    if m["parts"].as_array().is_some_and(|p| p.iter().any(|p| p["type"] == "file")) {
        f.missing = false;
    }
    let by = match ask_turn::kind(&text) {
        _ if f.missing => "model",
        ask_turn::Kind::Order => { f.delegate = true; "rule" }
        ask_turn::Kind::Question => { f.delegate = false; "rule" }
        ask_turn::Kind::Statement => "model",
    };
    f.sure = by == "rule";
    eprintln!("FIRST session={id} {} by={by} ms={}", f.json(), started.elapsed().as_millis());
    messages[at]["info"]["meta"]["first"] = f.json();
    let mut sessions = st.sessions.lock().unwrap();
    if let Some(s) = sessions.get_mut(id)
        && let Some(m) = s.messages.iter_mut().find(|m| m["info"]["id"] == turn)
    {
        m["info"]["meta"]["first"] = f.json();
        crate::persist(&st.data_dir, id, s);
    }
}

async fn ask(st: &AppState, id: &str, before: &str, text: &str) -> Result<String, String> {
    let convo = [
        json!({ "role": "system", "content": PROMPT }),
        json!({ "role": "user", "content": format!("Conversation just before:\n{before}\n\nThe owner's new message:\n{text}") }),
    ];
    let up = first_up(st, id)?;
    if !takes_off(st, &up).await {
        return Err("its server takes no thinking level".into());
    }
    unthinking(st, &up, &convo, 50).await
}

fn first_up(st: &AppState, id: &str) -> Result<crate::Up, String> {
    crate::ups_for(st, &crate::session_model(st, id))?.into_iter().next().ok_or("no upstream".into())
}

async fn takes_off(st: &AppState, up: &crate::Up) -> bool {
    up.dialect == Dialect::OpenAi && think::takes(&st.http, &up.base_url, up.key.as_deref(), &up.model).await
}

/// One short answer from the model of session `id`, without thinking where its server can switch that off.
pub(crate) async fn quick(st: &AppState, id: &str, convo: &[Value], max_tokens: u64) -> Result<String, String> {
    let up = first_up(st, id)?;
    if takes_off(st, &up).await {
        return unthinking(st, &up, convo, max_tokens).await;
    }
    crate::side_call(st, &crate::session_model(st, id), convo, Some(max_tokens.max(2000))).await
}

async fn unthinking(st: &AppState, up: &crate::Up, convo: &[Value], max_tokens: u64) -> Result<String, String> {
    let mut body = json!({ "model": up.model, "messages": convo, "stream": false, "max_tokens": max_tokens, "temperature": 0 });
    think::put(&mut body, "off");
    let _permit = st.upstream.acquire().await.map_err(|e| e.to_string())?;
    let mut req = st.http.post(format!("{}/chat/completions", up.base_url.trim_end_matches('/'))).json(&body);
    if let Some(k) = &up.key {
        req = req.bearer_auth(k);
    }
    let r = req.send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("upstream {}", r.status()));
    }
    let v: Value = r.json().await.map_err(|e| e.to_string())?;
    Ok(v["choices"][0]["message"]["content"].as_str().unwrap_or_default().into())
}

/// The line under a message that was decided on: a pure function of what is stored.
pub(crate) fn note(m: &Value) -> Option<&'static str> {
    Some(match First::of(m)? {
        First { missing: true, .. } => "[First pass: what this message points at is not in view. Look for it once in the sessions and their cards. If that does not settle it, ask one short question that names the likeliest meanings. Start no work, and pass nothing on as the owner's word.]",
        First { delegate: true, sure: true, .. } => "[First pass: the owner orders work. Hand it to a session in this turn.]",
        // 12-30 replay: said as a fact, a wrong guess here started a session on a plain question, twice of twice.
        First { delegate: true, .. } => "[First pass: this may ask for work or report something broken. If it does, hand it to a session in this turn. If it is a question, a remark or a correction, answer it and start nothing.]",
        _ => "[First pass: the owner wants to know something and orders no work. Answer from what you see. A fact you do not have: send a session to look, or ask the session that knows. Start no work and send no session an order.]",
    })
}

/// A turn whose message points at something not in view hands nothing over, whoever would get it.
pub(crate) fn refusal(name: &str, answering: Option<&Value>) -> Option<String> {
    (matches!(name, "session_start" | "session_send" | "session_hold" | "session_close") && First::of(answering?)?.missing).then(|| {
        "not done: the user's message points at something that is not in view, so this turn hands nothing over and passes nothing on as their word. Ask them one short question that names the one or two likeliest meanings; their answer opens this again. Reading stays open.".into()
    })
}
