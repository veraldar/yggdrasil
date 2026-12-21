//! Switch roots by voice, slice 1 (spec `root-switch-spec.md` rev 4, plan contracts C3 + C4).
//!
//! **C3 · `POST /session/{id}/switch-line`** — the one line a root's MAIN says when the owner
//! switches to it by voice ("[calm] Thor here — two jobs running, both quiet. Want a summary?").
//! - `{id}` is a MAIN here: one fast, tool-less model call (`upstream_once`, thinking off) writes
//!   the line from the facts (root, busy, running sub-sessions, replies waiting since the phone's
//!   `heard_after`, language, where the owner came from, MAIN's flavour), inside `budget_ms`
//!   (default 1300, at most 2500). The line is checked (one line, names the root, ends with "?",
//!   ≤ 18 spoken words, an optional mood tag, no order); a late, failed or bad line is the fixed fallback
//!   "‹Root› here. Anything for me?" (FR "‹Root› ici. Quelque chose pour moi ?").
//! - Either way the line is APPENDED to that MAIN as an assistant message `meta.switch_line`: no
//!   turn, no run, no card, no digest, no report, no idle (so no push). A harness engine (claude,
//!   codex, agy) never reads brain-appended messages: its next real turn carries a hidden note of
//!   the line(s) said since its last one (`harness_note`, in `harness_prompt`). The brain's own
//!   engine reads the whole history, the line included.
//! - `{id}` is a home `root-main` proxy: the same body goes to that root's brain, on its MAIN,
//!   with what is left of the budget; the root writes in its own MAIN. An older root (404), a
//!   late or unreachable one → non-200, nothing written anywhere.
//!
//! **C4** (`root_unreachable`): the refusal of a message to another root's MAIN whose root does not
//! answer (main.rs `post_message`).

use std::time::{Duration, Instant};

use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

use crate::{AppState, now_ms, publish, with_session};

/// The mood tags a line may start with (`branch/lib/mood-tags.ts`).
pub const MOODS: &[&str] = &["calm", "curious", "focused", "determined", "frustrated", "proud", "happy"];

const BUDGET_DEFAULT_MS: u64 = 1300;
const BUDGET_CAP_MS: u64 = 2500;
/// Home → a root and back: what the forward keeps for the line itself (the root's own deadline is
/// the budget minus this).
const HOP_MS: u64 = 250;
/// How long home waits past the root's own deadline for its answer to come back (a live root answers by
/// its deadline, its own fallback if its model is late; this only covers the trip back — 12-09: 1.5 s put a
/// hung root's verdict at 4.0 s under load, the phone's own fallback window).
const HOP_WAIT_MS: u64 = 800;
/// One short line: ~25 tokens, a mood tag and a margin.
const LINE_TOKENS: u64 = 60;
/// Spoken words (whitespace-separated, a hyphenated word or a contraction counts once): the spec says
/// "about 12 words at most"; the model is told 12 and writes 13–17 natural ones ("seven sub-sessions
/// humming along", 12-09 live: 3 of 5 home lines refused at 17–19 split words) — the cap catches lists.
const MAX_WORDS: usize = 18;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Lang {
    En,
    Fr,
}

/// The phone's ask, as C3 writes it (lenient: a field it cannot read is left out).
#[derive(Debug)]
pub struct Ask {
    pub heard_after: Option<u64>,
    pub lang: Lang,
    pub from: Option<String>,
    pub heard: Option<String>,
    pub budget_ms: u64,
    /// Test traffic (a rig, a live check; eval 12-09 SD): the line is written and answered, but
    /// stored `internal` + `test` — never in the owner's chat, never read by the model.
    pub test: bool,
    /// what the owner calls this root, when home knows a name for it (the trunk's) and the root's
    /// own id (its YGG_ROOT_NAME) is not it: the line names the root so
    pub label: Option<String>,
}

impl Ask {
    pub fn parse(v: &Value) -> Ask {
        let short = |k: &str| v[k].as_str().map(|s| s.trim().chars().take(120).collect::<String>()).filter(|s| !s.is_empty());
        Ask {
            heard_after: v["heard_after"].as_u64().or_else(|| v["heard_after"].as_f64().filter(|f| *f >= 0.0).map(|f| f as u64)),
            lang: if v["lang"].as_str().is_some_and(|l| l.trim().eq_ignore_ascii_case("fr")) { Lang::Fr } else { Lang::En },
            from: short("from"),
            heard: short("heard"),
            budget_ms: v["budget_ms"].as_u64().unwrap_or(BUDGET_DEFAULT_MS).min(BUDGET_CAP_MS),
            test: v["test"] == true,
            label: short("label"),
        }
    }

    /// The same ask for the next hop, with what is left of the budget.
    fn forwarded(&self, budget_ms: u64) -> Value {
        json!({ "heard_after": self.heard_after, "lang": if self.lang == Lang::Fr { "fr" } else { "en" },
            "from": self.from, "heard": self.heard, "budget_ms": budget_ms, "test": self.test, "label": self.label })
    }
}

/// A root's name as it is said: "thor" → "Thor", "omarchy-lab" → "Omarchy-lab".
pub fn said_name(root: &str) -> String {
    let mut c = root.chars();
    match c.next() {
        Some(f) => f.to_uppercase().chain(c).collect(),
        None => String::new(),
    }
}

/// The fixed line when the model is late, failed or wrote a line that breaks the rules.
pub fn fallback(root: &str, lang: Lang) -> String {
    match lang {
        Lang::En => format!("{} here. Anything for me?", said_name(root)),
        Lang::Fr => format!("{} ici. Quelque chose pour moi ?", said_name(root)),
    }
}

/// Lowercase words (letters and digits only): "Omarchy-lab's" → ["omarchy", "lab", "s"].
fn words(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect()
}

/// Sentence openers that make a line an order (the owner's rule: never tell them what to do or
/// say). "Want a summary?" and "Back to the build?" are questions, not in the list.
const ORDER_OPENERS: &[&str] = &[
    "say", "tell", "talk", "go", "ask", "speak", "give", "let", "try", "check", "send", "type", "choose", "pick", "come", "hold", "listen",
    "look", "press", "hit", "please", "dis", "dites", "parle", "parlez", "va", "vas", "allez", "demande", "demandez", "donne", "donnez",
    "essaie", "essayez", "regarde", "regardez", "attends", "attendez", "écoute", "écoutez", "choisis", "choisissez", "envoie", "envoyez", "tape",
    "tapez",
];

/// Does the line tell the owner what to do or say ("say catch up", "Talk to me?", "Dis-moi …")?
fn gives_an_order(text: &str) -> bool {
    if words(text).iter().any(|w| matches!(w.as_str(), "say" | "dis" | "dites")) {
        return true;
    }
    text.split(|c: char| matches!(c, '.' | '!' | '?' | ';' | ':' | ',' | '—' | '–'))
        .filter_map(|s| words(s).into_iter().next())
        .any(|w| ORDER_OPENERS.contains(&w.as_str()))
}

/// Does the line say a word of a running sub-session's title? A title is a task name ("Fix loki
/// transcript-poll stall"), and the model turned it into news ("Shall we check the loki stall?",
/// 12-16): the line may name the count, never the title's words. Short words, the root's own name
/// and plain status words do not count.
pub fn names_a_title(line: &str, titles: &[String], root: &str) -> bool {
    const PLAIN: &[&str] = &["running", "session", "sessions", "working", "waiting", "replies", "reply", "nothing", "again", "there", "three", "which"];
    let root_words = words(root);
    let said = words(line);
    titles.iter().flat_map(|t| words(t)).any(|w| w.chars().count() >= 5 && !PLAIN.contains(&w.as_str()) && !root_words.contains(&w) && said.contains(&w))
}

/// The model's line, if it keeps the rules: one line, an optional leading mood tag from the list
/// (written back lowercase), names `root`, ends with "?", at most 18 spoken words, no order. `None` →
/// the fallback.
pub fn check(raw: &str, root: &str) -> Option<String> {
    let quotes: &[char] = &['"', '\'', '“', '”', '«', '»', '`'];
    let line = raw.trim().trim_matches(quotes).trim();
    if line.is_empty() || line.contains('\n') || line.contains('*') || line.contains('#') {
        return None;
    }
    let (tag, rest) = match line.strip_prefix('[') {
        Some(t) => {
            let end = t.find(']')?;
            let tag = t[..end].trim().to_lowercase();
            if !MOODS.contains(&tag.as_str()) {
                return None;
            }
            (Some(tag), t[end + 1..].trim())
        }
        None => (None, line),
    };
    if rest.contains('[') || rest.contains(']') || !rest.ends_with('?') {
        return None;
    }
    let ws = words(rest);
    let spoken = rest.split_whitespace().filter(|w| w.chars().any(char::is_alphanumeric)).count();
    if ws.len() < 2 || spoken > MAX_WORDS {
        return None;
    }
    let name = words(root);
    if name.is_empty() || !ws.windows(name.len()).any(|w| w == name.as_slice()) {
        return None;
    }
    if gives_an_order(rest) {
        return None;
    }
    Some(match tag {
        Some(t) => format!("[{t}] {rest}"),
        None => rest.to_string(),
    })
}

/// The rules the model writes the line by (spec "The switch line").
pub(crate) const SYSTEM: &str = "You are the MAIN session of the computer (root) named in the facts, in your own voice and flavour. \
The owner has just switched to you by voice. Write the ONE line you say on their arrival; it is spoken aloud.\n\
Rules:\n\
- One line, at most 12 words, plain spoken words: no markdown, no emoji, no quotes, no lists.\n\
- Name the root at the start, as the facts write it (\"Thor here\", \"Omarchy again\").\n\
- First the status (busy or not, sub-sessions running, replies waiting for the owner: only what the facts say, never invent work), \
then ONE natural yes/no question. The line ends with \"?\".\n\
- Sub-session titles are task names, never news: never state or ask about a problem from a title (\"Fix the x stall\" is a job, not a stall); \
name at most how many are running.\n\
- Never an order, never tell the owner what to say or do: no \"say …\", \"tell me …\", \"talk to me\", \"go ahead\".\n\
- You may start with one mood tag from: [calm] [curious] [focused] [determined] [frustrated] [proud] [happy]. No other brackets.\n\
- Write in the language the facts give. New words each time, in your own flavour; no template.\n\
Examples (never copy them): \"[calm] Thor here — two jobs running, both quiet. Want a summary?\" · \
\"Thor. Markets closed, nothing moved. Shall I keep watching?\" · \"[focused] Thor here, mid-job. Can it wait a minute?\" · \
\"[happy] Omarchy again — two replies waiting. Do you want to catch up?\" · \"[curious] Hub here — mirror in sync, Mac awake. Back to the build?\" · \
\"[calm] Thor ici — deux tâches en cours, tout est calme. Un résumé ?\"\n\
Answer with the line only.";

/// What the model is told about this MAIN, right now.
#[derive(Debug, Default)]
pub struct Facts {
    pub root: String,
    pub busy: bool,
    pub running: Vec<String>,
    /// replies waiting since the phone last listened (None: the phone does not know)
    pub waiting: Option<usize>,
    /// MAIN's role here (`coordinator` for a MAIN on its built-in role)
    pub role: String,
    /// the root's own note (YGG_ROOT_NOTE), first clause: what this computer is for
    pub note: String,
    /// the root's visual world (roots.rs THEMES): a tone hint the line never names
    pub world: String,
}

/// Replies the owner has not heard: what the transcript shows them after `after` (no internal,
/// automatic, quiet or switch line, no notice-only message).
pub fn waiting_after(messages: &[Value], after: u64) -> usize {
    messages
        .iter()
        .filter(|m| m["info"]["role"] == "assistant")
        .filter(|m| m["info"]["time"]["created"].as_u64().is_some_and(|c| c > after))
        .filter(|m| {
            let meta = &m["info"]["meta"];
            meta["internal"] != true && meta["autoReply"] != true && meta["switch_line"] != true
        })
        .filter(|m| {
            let t = crate::message_text(m);
            let t = t.trim().trim_matches(|c| c == '.' || c == '*').to_lowercase();
            !t.is_empty() && t != "(quiet)"
        })
        .count()
}

/// The first clause of a note or a title, for the model: up to a "·", a ". " or a line end, with
/// anything in parentheses left out (home's note carries its URLs there), at most `max` chars.
pub fn first_clause(s: &str, max: usize) -> String {
    let cut = s.split(['\n', '·']).map(|l| l.split(". ").next().unwrap_or_default()).map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let (mut flat, mut depth) = (String::new(), 0usize);
    for c in cut.chars() {
        match c {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            _ if depth == 0 => flat.push(c),
            _ => {}
        }
    }
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    let flat = flat.trim_end_matches(['.', ',', ':', ';']).trim();
    let mut out: String = flat.chars().take(max).collect();
    if flat.chars().count() > max {
        out.push('…');
    }
    out
}

fn facts_of(st: &AppState, id: &str, ask: &Ask) -> Option<Facts> {
    let busy = st.running.lock().unwrap().contains_key(id);
    let running_ids: Vec<String> = st.running.lock().unwrap().keys().cloned().collect();
    let sessions = st.sessions.lock().unwrap();
    let s = sessions.get(id)?;
    let mut running: Vec<(u64, String)> = sessions
        .values()
        .filter(|c| c.info["parentID"].as_str() == Some(id) && c.info["archived"] != true)
        .filter(|c| c.info["card"]["kind"] != "root-main")
        .filter(|c| c.info["card"]["status"] == "working" || c.info["id"].as_str().is_some_and(|cid| running_ids.iter().any(|r| r == cid)))
        .map(|c| (c.info["time"]["updated"].as_u64().unwrap_or(0), first_clause(c.info["title"].as_str().unwrap_or("untitled"), 40)))
        .collect();
    running.sort_by(|a, b| b.0.cmp(&a.0));
    let waiting = ask.heard_after.map(|h| waiting_after(&s.messages, h));
    let info = s.info.clone();
    drop(sessions);
    // the flavour, kept short: the role by name only (a role's description — the coordinator's
    // "routes work to sessions" — made every line offer to "route"), what the computer is for, and
    // its world as a tone hint (named, it was spoken: "Back to the aether?", 12-08 twin)
    let role = crate::profile_of(st, &info).name;
    let note = first_clause(&st.config.peers.note, 100);
    let (world, _) = crate::roots::current_look(st);
    Some(Facts { root: ask.label.clone().unwrap_or_else(|| st.config.peers.me.clone()), busy, running: running.into_iter().map(|(_, t)| t).collect(), waiting, role, note, world })
}

/// A root's visual world as a tone, never its name: given the name ("aether"), the lines said it
/// ("Back to the aether?"): 2 of 10 on the 12-08 twin with it as a flavour fact, 10 of 10 once
/// told it was a hint "never to be named or said". The eight worlds of roots.rs THEMES.
pub fn tone_of(world: &str) -> Option<&'static str> {
    Some(match world {
        "aether" => "light and airy",
        "terminus" => "terse, to the point",
        "drift" => "relaxed, easygoing",
        "divergence" => "curious, inventive",
        "transcendence" => "serene, a little lofty",
        "control" => "precise and steady",
        "utopia" => "warm and upbeat",
        "stagnation" => "dry, deadpan",
        _ => return None,
    })
}

/// The user message of the one-off ask: the facts, one per line.
pub fn facts_text(f: &Facts, ask: &Ask) -> String {
    let mut t = format!("Root: {} (you are its MAIN)\n", said_name(&f.root));
    t.push_str(&format!("Language: {}\n", if ask.lang == Lang::Fr { "French" } else { "English" }));
    match (&ask.from, &ask.heard) {
        (Some(from), Some(h)) => t.push_str(&format!("The owner just switched here from {from} (they said \"{h}\")\n")),
        (Some(from), None) => t.push_str(&format!("The owner just switched here from {from}\n")),
        (None, Some(h)) => t.push_str(&format!("The owner just switched here (they said \"{h}\")\n")),
        (None, None) => t.push_str("The owner just switched here\n"),
    }
    t.push_str(if f.busy { "You: busy, a reply is being written right now\n" } else { "You: not busy\n" });
    if f.running.is_empty() {
        t.push_str("Sub-sessions running: none\n");
    } else {
        let names: Vec<String> = f.running.iter().take(3).map(|n| format!("“{n}”")).collect();
        t.push_str(&format!("Sub-sessions running: {} (task names, not news: {}{})\n", f.running.len(), names.join(", "), if f.running.len() > 3 { ", …" } else { "" }));
    }
    match f.waiting {
        Some(0) => t.push_str("Replies waiting for the owner: none\n"),
        Some(n) => t.push_str(&format!("Replies waiting for the owner (written since they last listened): {n}\n")),
        None => {}
    }
    t.push_str(&format!("Who you are: {}'s MAIN (role {})", said_name(&f.root), f.role));
    if !f.note.is_empty() {
        t.push_str(&format!("; this computer: {}", f.note));
    }
    t.push('\n');
    if let Some(tone) = tone_of(&f.world) {
        t.push_str(&format!("Your tone: {tone}\n"));
    }
    t.push_str("Write the one line now.");
    t
}

/// The model for the line: YGG_SWITCH_LINE_MODEL, else the model MAIN itself runs on (R1221-1).
pub(crate) fn line_model(st: &AppState, id: &str) -> String {
    std::env::var("YGG_SWITCH_LINE_MODEL").ok().map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).unwrap_or_else(|| crate::session_model(st, id))
}

/// The line said at a switch, as stored and answered.
pub struct Said {
    pub line: String,
    pub fallback: bool,
    pub waiting: usize,
    pub id: String,
}

/// Writes the line for local MAIN `id` within `ask.budget_ms` (from `t0`) and appends it.
pub async fn line_here(st: &AppState, id: &str, ask: &Ask, t0: Instant) -> Option<Said> {
    let facts = facts_of(st, id, ask)?;
    let root = facts.root.clone();
    let left = Duration::from_millis(ask.budget_ms).saturating_sub(t0.elapsed());
    let model = line_model(st, id);
    let user = facts_text(&facts, ask);
    let got = if left.is_zero() {
        Err("no budget left".to_string())
    } else {
        match tokio::time::timeout(left, crate::upstream_once(st, &model, SYSTEM, &user, LINE_TOKENS)).await {
            Ok(r) => r,
            Err(_) => Err(format!("late (over {} ms)", ask.budget_ms)),
        }
    };
    let (line, fallback) = match got.as_deref().map(|raw| (raw, check(raw, &root).filter(|l| !names_a_title(l, &facts.running, &root)))) {
        Ok((_, Some(line))) => (line, false),
        Ok((raw, None)) => {
            eprintln!("switch-line {id}: the model's line breaks the rules ({:?}) — the fallback is said", raw.chars().take(160).collect::<String>());
            (fallback(&root, ask.lang), true)
        }
        Err(e) => {
            eprintln!("switch-line {id}: {model}: {} — the fallback is said", e.chars().take(160).collect::<String>());
            (fallback(&root, ask.lang), true)
        }
    };
    let msg_id = append(st, id, &line, fallback, ask)?;
    eprintln!("switch-line {id}: {:?}{} in {} ms", line, if fallback { " (fallback)" } else { "" }, t0.elapsed().as_millis());
    Some(Said { line, fallback, waiting: facts.waiting.unwrap_or(0), id: msg_id })
}

/// The line, stored in MAIN as said at the switch: an assistant message, complete, that no turn
/// made (`meta.switch_line`). Published as a completed message only — never as a part (a turn in
/// flight on a proxy would take a part for its own stream) and never with an idle (no push).
fn append(st: &AppState, id: &str, line: &str, fallback: bool, ask: &Ask) -> Option<String> {
    let mut msg = crate::make_message(id, "assistant", vec![crate::text_part(line)]);
    msg["info"]["time"]["completed"] = json!(now_ms());
    msg["info"]["meta"] = json!({ "switch_line": true, "fallback": fallback });
    if ask.test {
        msg["info"]["meta"]["test"] = json!(true);
        msg["info"]["meta"]["internal"] = json!(true);
        msg["info"]["meta"]["folded"] = json!(true);
    }
    if let Some(f) = &ask.from {
        msg["info"]["meta"]["came_from"] = json!(f);
    }
    if let Some(h) = &ask.heard {
        msg["info"]["meta"]["heard"] = json!(h);
    }
    let mid = msg["info"]["id"].as_str()?.to_string();
    with_session(st, id, |s| s.messages.push(msg.clone()))?;
    if !ask.test {
        publish(st, "message.updated", json!({ "info": msg["info"] }));
    }
    Some(mid)
}

/// The C4 refusal: a message to another root's MAIN whose root does not answer — nothing was sent.
/// `stalled`: the tunnel is up and the probe timed out inside it — the brain there is alive but
/// wedged and answers again on its own, so the app may hold the turn instead of eating it
/// (12-13 main-loki). Down (`stalled: false`) stays a plain "send again".
pub fn root_unreachable(root: &str, stalled: bool) -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({ "error": format!("{root} is not answering"), "code": "root_unreachable", "root": root, "sent": false, "stalled": stalled })),
    )
        .into_response()
}

fn refuse(status: StatusCode, root: Option<&str>, error: String, root_status: Option<u16>) -> Response {
    let mut body = json!({ "error": error });
    if let Some(r) = root {
        body["root"] = json!(r);
    }
    if let Some(s) = root_status {
        body["root_status"] = json!(s);
    }
    (status, Json(body)).into_response()
}

/// `POST /session/{id}/switch-line` (C3).
pub async fn switch_line(State(st): State<AppState>, Path(id): Path<String>, body: Option<Json<Value>>) -> Response {
    let t0 = Instant::now();
    let ask = Ask::parse(&body.map(|Json(v)| v).unwrap_or(Value::Null));
    let what = st.sessions.lock().unwrap().get(&id).map(|s| {
        let remote = s.info["remote"].is_object();
        (remote, crate::roots::is_root_main(s), crate::is_main_title(s.info["title"].as_str().unwrap_or_default()) && !remote)
    });
    match what {
        None => crate::not_found(&id),
        Some((true, true, _)) => forward(&st, &id, &ask, t0).await,
        Some((_, _, true)) => match line_here(&st, &id, &ask, t0).await {
            Some(s) => Json(json!({ "line": s.line, "root": st.config.peers.me, "fallback": s.fallback, "waiting": s.waiting, "id": s.id })).into_response(),
            None => crate::not_found(&id),
        },
        Some(_) => refuse(StatusCode::BAD_REQUEST, None, "a switch line is said only by a MAIN (or home's stand-in for another root's MAIN)".into(), None),
    }
}

/// Home's stand-in for another root's MAIN: that root writes the line in its own MAIN.
async fn forward(st: &AppState, proxy: &str, ask: &Ask, t0: Instant) -> Response {
    let Some((root, rid)) = crate::peers::remote_of(st, proxy) else { return crate::not_found(proxy) };
    // the phone reads it next: the root's events for it come home (relay.rs)
    crate::relay::view(st, proxy, &root, &rid);
    let left = ask.budget_ms.saturating_sub(t0.elapsed().as_millis() as u64);
    let theirs = left.saturating_sub(HOP_MS);
    let path = format!("/session/{rid}/switch-line");
    // the root writes its line with the name home shows the owner, not its own trunk id
    let mut fwd = ask.forwarded(theirs);
    let label = st.config.peers.label(&root);
    fwd["label"] = if label != root { json!(label) } else { Value::Null };
    match crate::peers::call_ms(st, &root, "POST", &path, Some(fwd), theirs + HOP_WAIT_MS).await {
        Ok(v) if v["line"].is_string() => Json(v).into_response(),
        Ok(v) => refuse(StatusCode::BAD_GATEWAY, Some(&root), format!("{root} answered without a line: {}", v.to_string().chars().take(200).collect::<String>()), None),
        // a root whose brain does not know the route yet (an older build) — or no such session there
        Err(e) if e.status == Some(404) || e.status == Some(405) => {
            refuse(StatusCode::BAD_GATEWAY, Some(&root), format!("{root} cannot write a switch line ({})", e.msg), e.status)
        }
        Err(e) if e.timed_out => {
            refuse(StatusCode::GATEWAY_TIMEOUT, Some(&root), format!("{root} did not answer in time"), None)
        }
        Err(e) => refuse(StatusCode::BAD_GATEWAY, Some(&root), crate::relay::no_answer(&root, &e.msg), e.status),
    }
}

/// A line said at a switch (no turn made it: never a session's "last reply").
pub fn is_switch_line(m: &Value) -> bool {
    m["info"]["meta"]["switch_line"] == true
}

/// The lines said at a switch since the turn before `at` (`history[at]` = the turn's own
/// message): what a harness, which never read them, is told on its next real turn. A turn is any
/// non-automatic user message; the reports' wakes in between are skipped, so the owner's own next
/// turn carries them, once.
pub fn said_before(history: &[Value], at: usize) -> Vec<String> {
    let user_turn = |m: &Value| m["info"]["role"] == "user" && m["info"]["meta"]["auto"] != true && !crate::is_compaction(m);
    let from = history[..at].iter().rposition(user_turn).map_or(0, |i| i + 1);
    history[from..at].iter().filter(|m| m["info"]["role"] == "assistant" && is_switch_line(m) && m["info"]["meta"]["test"] != true).map(crate::message_text).collect()
}

/// The hidden note a harness turn starts with: `[At the switch you said: «…»]` (mood tag dropped).
pub fn harness_note(said: &[String]) -> Option<String> {
    let lines: Vec<String> = said.iter().map(|l| spoken(l)).filter(|l| !l.is_empty()).map(|l| format!("«{l}»")).collect();
    (!lines.is_empty()).then(|| format!("[At the switch you said: {}]", lines.join(" then ")))
}

/// A line without its leading mood tag: what the voice says.
pub fn spoken(line: &str) -> String {
    let t = line.trim();
    match t.strip_prefix('[').and_then(|r| r.split_once(']')) {
        Some((tag, rest)) if MOODS.contains(&tag.trim().to_lowercase().as_str()) => rest.trim().to_string(),
        _ => t.to_string(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use axum::http::StatusCode;
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex},
    };

    /// A model upstream for the tests (`/chat/completions`, not streamed): answers `line` after
    /// `delay_ms`, keeps every body it was sent.
    #[derive(Clone, Default)]
    pub(crate) struct Mock {
        pub line: Arc<Mutex<String>>,
        pub delay_ms: Arc<Mutex<u64>>,
        pub seen: Arc<Mutex<Vec<Value>>>,
    }

    pub(crate) async fn mock_upstream(line: &str) -> (String, Mock) {
        let m = Mock::default();
        *m.line.lock().unwrap() = line.to_string();
        let m2 = m.clone();
        let app = axum::Router::new().route(
            "/chat/completions",
            axum::routing::post(move |Json(b): Json<Value>| {
                let m = m2.clone();
                async move {
                    m.seen.lock().unwrap().push(b);
                    let d = *m.delay_ms.lock().unwrap();
                    tokio::time::sleep(Duration::from_millis(d)).await;
                    let line = m.line.lock().unwrap().clone();
                    Json(json!({ "choices": [{ "message": { "role": "assistant", "content": line } }] }))
                }
            }),
        );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        (url, m)
    }

    /// A brain named `me` with its upstream at `base_url`, a temp data dir, no peers.
    pub(crate) fn brain(tag: &str, me: &str, base_url: &str) -> AppState {
        brain_on(tag, me, base_url, crate::Dialect::OpenAi)
    }

    /// The same, its upstream speaking `dialect`.
    fn brain_on(tag: &str, me: &str, base_url: &str, dialect: crate::Dialect) -> AppState {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("ygg-switch-{tag}-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("session")).unwrap();
        let config = crate::Config {
            base_url: base_url.into(),
            dialect,
            max_tokens: 1024,
            api_key: Some("test-key".into()),
            model: "glm-5.3-flash".into(),
            models: vec!["glm-5.3-flash".into()],
            catalog: json!({"default": {"yggdrasil": {}}}),
            max_steps: 5,
            profiles: std::sync::RwLock::new(crate::profiles::Profiles::load(None)),
            tree: crate::tree::TreeCfg { max_depth: 12, max_children: 24, digest_model: None, wake_debounce_ms: 400, max_wakes: 60, wake_refill_ms: 3_600_000 },
            context_files: Vec::new(),
            peers: crate::peers::Peers::new(me.into(), "", None, None, None, "Mac's old trading agent · shadow only".into()),
            ext: crate::ext::Extensions::load(),
            tiers: HashMap::new(),
            vision: Vec::new(),
            tools_enabled: tag.ends_with("+tools"), // a test that reads a session's tool list
            rollup_tokens: 100_000,
            rollup_keep_tokens: 25_000,
            voice: false,
            voice_max_words: 300,
            default_variant: "high".into(),
            think_high: 4096,
        };
        AppState {
            sessions: Arc::default(),
            running: Arc::default(),
            turn_tasks: Arc::default(),
            run_locks: Arc::default(),
            bus: tokio::sync::broadcast::channel(64).0,
            data_dir: Arc::new(dir.clone()),
            config: Arc::new(config),
            http: reqwest::Client::new(),
            tools: Arc::new(crate::tools::ToolEnv { project_dir: dir, home: None, bash_timeout: Duration::from_secs(1), http: reqwest::Client::new() }),
            upstream: Arc::new(tokio::sync::Semaphore::new(2)),
            wakes: Arc::default(),
            harness_slots: Arc::new(tokio::sync::Semaphore::new(2)),
            harness_models: Arc::new(Mutex::new(HashMap::new())),
            harness_labels: Arc::new(Mutex::new(HashMap::new())),
            ctx: Arc::new(Mutex::new(crate::context::Store::default())),
            draining: Arc::default(),
            relay: Arc::default(),
            files: Arc::default(),
            usage: Arc::default(),
        }
    }

    pub(crate) async fn call(st: &AppState, id: &str, body: Value) -> (u16, Value) {
        let r = switch_line(State(st.clone()), Path(id.to_string()), Some(Json(body))).await;
        let status = r.status().as_u16();
        let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }

    fn msg(role: &str, text: &str, created: u64, meta: Value) -> Value {
        json!({ "info": { "id": format!("m{created}"), "role": role, "time": { "created": created, "completed": created }, "meta": meta },
            "parts": [{ "type": "text", "text": text }] })
    }

    #[test]
    fn a_line_that_keeps_the_rules_is_said() {
        for (raw, root, want) in [
            ("[calm] Thor here — two jobs running, both quiet. Want a summary?", "thor", "[calm] Thor here — two jobs running, both quiet. Want a summary?"),
            ("Thor. Markets closed, nothing moved. Shall I keep watching?", "thor", "Thor. Markets closed, nothing moved. Shall I keep watching?"),
            ("[Focused] Thor here, mid-job. Can it wait a minute?", "thor", "[focused] Thor here, mid-job. Can it wait a minute?"),
            ("\"[happy] Omarchy again — two replies waiting. Do you want to catch up?\"", "omarchy", "[happy] Omarchy again — two replies waiting. Do you want to catch up?"),
            ("[curious] Hub here — mirror in sync, Mac awake. Back to the build?", "hub", "[curious] Hub here — mirror in sync, Mac awake. Back to the build?"),
            ("Omarchy-lab here, all quiet. Anything new?", "omarchy-lab", "Omarchy-lab here, all quiet. Anything new?"),
            ("[calm] Thor ici — deux tâches en cours, tout est calme. Un résumé ?", "thor", "[calm] Thor ici — deux tâches en cours, tout est calme. Un résumé ?"),
            ("  Thor's desk is quiet. Shall I check the markets?\n", "thor", "Thor's desk is quiet. Shall I check the markets?"),
        ] {
            assert_eq!(check(raw, root).as_deref(), Some(want), "{raw}");
        }
    }

    #[test]
    fn a_line_that_breaks_a_rule_is_the_fallback() {
        for (raw, root, why) in [
            ("Two jobs running, both quiet. Want a summary?", "thor", "does not name the root"),
            ("Omarchy here, all quiet. Anything new?", "omarchy-lab", "names another root"),
            ("Authority here. Want a summary?", "thor", "a name inside a word is no name"),
            ("[calm] Thor here — two jobs running, both quiet.", "thor", "no question"),
            ("Thor here. Two replies waiting. Say catch up.", "thor", "an order, no question"),
            ("Thor here. Two replies waiting. Say catch up?", "thor", "say …"),
            ("Thor here, all quiet. Talk to me?", "thor", "an imperative opener"),
            ("Thor here, all quiet. Tell me what you need?", "thor", "an imperative opener"),
            ("Thor here — go ahead?", "thor", "an imperative opener"),
            ("Thor ici. Dis-moi ce que tu veux ?", "thor", "FR imperative"),
            ("[sleepy] Thor here. Anything for me?", "thor", "a tag not in the list"),
            ("[calm] [happy] Thor here. Anything for me?", "thor", "two tags"),
            ("Thor here.\nAnything for me?", "thor", "two lines"),
            ("**Thor** here. Anything for me?", "thor", "markdown"),
            ("Thor here with a long long list of all the many things that are running right now on this box. Anything?", "thor", "too long"),
            ("", "thor", "empty"),
        ] {
            assert_eq!(check(raw, root), None, "{why}: {raw}");
        }
    }

    #[test]
    fn the_fallback_names_the_root_as_said_in_both_languages() {
        assert_eq!(fallback("thor", Lang::En), "Thor here. Anything for me?");
        assert_eq!(fallback("omarchy-lab", Lang::En), "Omarchy-lab here. Anything for me?");
        assert_eq!(fallback("omarchy", Lang::Fr), "Omarchy ici. Quelque chose pour moi ?");
        // the fallback keeps the rules it guards
        for (r, l) in [("thor", Lang::En), ("debian-box", Lang::Fr), ("hub", Lang::En)] {
            assert!(check(&fallback(r, l), r).is_some(), "{}", fallback(r, l));
        }
    }

    #[test]
    fn natural_lines_of_12_09_pass_the_check() {
        // home's own lines refused live on 12-09 ("breaks the rules"): 17–19 words once "sub-sessions" and
        // "they're" were split — spoken, they are 14–16 words
        for line in [
            "[happy] Omarchy here, all quiet while my seven sub-sessions keep humming. Shall I walk you through them?",
            "[happy] Omarchy here, all quiet — seven sub-sessions humming along, nothing waiting. Shall I give you a rundown?",
            "[happy] Omarchy here, nice and free — seven little sessions humming along. Shall we peek at what they're up to?",
        ] {
            assert!(check(line, "omarchy").is_some(), "{line}");
        }
        // a list is still too long
        assert!(check("Omarchy here: thor, loki, hub, lab, debian and seven sub-sessions all running, three replies waiting, two builds queued. Catch up?", "omarchy").is_none());
    }

    #[test]
    fn the_ask_is_read_leniently_and_the_budget_capped() {
        let a = Ask::parse(&json!({ "heard_after": 1765200000000u64, "lang": "fr", "from": "omarchy", "heard": "passe à thor", "budget_ms": 9000 }));
        assert_eq!((a.heard_after, a.lang, a.from.as_deref(), a.heard.as_deref(), a.budget_ms), (Some(1765200000000), Lang::Fr, Some("omarchy"), Some("passe à thor"), 2500));
        let a = Ask::parse(&json!({ "heard_after": null }));
        assert_eq!((a.heard_after, a.lang, a.budget_ms), (None, Lang::En, 1300));
        assert_eq!(Ask::parse(&json!({ "heard_after": 1765200000000.0 })).heard_after, Some(1765200000000));
        assert_eq!(Ask::parse(&Value::Null).budget_ms, 1300);
    }

    #[test]
    fn every_world_is_a_tone_without_its_name() {
        for w in crate::roots::THEMES {
            let tone = tone_of(w).unwrap_or_else(|| panic!("{w} has no tone"));
            assert!(!tone.contains(w), "{w}: {tone}");
        }
        assert_eq!(tone_of("nowhere"), None);
    }

    #[test]
    fn the_flavour_is_one_clause_without_urls() {
        let home = "home root: the brain behind the owner's phone (https://omarchy.tail5435b1.ts.net:8447 + ap.veraldar.org) · 8 persistent hub-* services";
        assert_eq!(first_clause(home, 100), "home root: the brain behind the owner's phone");
        assert_eq!(first_clause("Mac's old trading agent · shadow only", 100), "Mac's old trading agent");
        assert_eq!(first_clause("Vanta 3D face (F1)", 40), "Vanta 3D face");
        assert_eq!(first_clause("Ship v0.9.1. Then rest", 40), "Ship v0.9.1");
        assert_eq!(first_clause("", 40), "");
        assert_eq!(first_clause(&"x".repeat(50), 40), format!("{}…", "x".repeat(40)));
    }

    #[test]
    fn waiting_counts_the_replies_shown_after_the_mark() {
        let ms = vec![
            msg("assistant", "old reply", 100, json!({})),
            msg("user", "hi", 150, json!({})),
            msg("assistant", "new reply", 200, json!({})),
            msg("assistant", "(quiet)", 210, json!({})),
            msg("assistant", "report digest", 220, json!({ "autoReply": true })),
            msg("assistant", "hidden", 230, json!({ "internal": true })),
            msg("assistant", "Thor here. Anything for me?", 240, json!({ "switch_line": true })),
            msg("assistant", "another reply", 250, json!({})),
        ];
        assert_eq!(waiting_after(&ms, 150), 2);
        assert_eq!(waiting_after(&ms, 0), 3);
        assert_eq!(waiting_after(&ms, 250), 0);
    }

    #[test]
    fn a_test_switch_line_is_internal_and_never_heard_by_the_harness() {
        let ask = Ask::parse(&json!({ "test": true, "from": "omarchy" }));
        assert!(ask.test && ask.forwarded(900)["test"] == true);
        assert!(!Ask::parse(&json!({ "from": "omarchy" })).test);
        let history = vec![
            msg("assistant", "[calm] Thor here. Want a summary?", 120, json!({ "switch_line": true, "test": true, "internal": true, "folded": true })),
            msg("user", "next", 200, json!({})),
        ];
        assert!(said_before(&history, 1).is_empty(), "a test line is not said");
    }

    /// A harness never reads what the brain appended: its next REAL turn (not a report's wake)
    /// carries the line(s) said since its last turn, once, mood tag dropped — in the prompt only.
    #[test]
    fn the_harness_hears_the_switch_line_once_on_its_next_real_turn() {
        let h = vec![
            msg("user", "earlier", 100, json!({})),
            msg("assistant", "done", 110, json!({})),
            msg("assistant", "[calm] Thor here — two jobs running. Want a summary?", 120, json!({ "switch_line": true })),
            msg("user", "[inbox] a report", 130, json!({ "auto": true })),
            msg("assistant", "noted", 140, json!({ "autoReply": true })),
            msg("user", "yes", 150, json!({})),
            msg("assistant", "here it is", 160, json!({})),
            msg("user", "thanks", 170, json!({})),
        ];
        assert_eq!(said_before(&h, 5), vec!["[calm] Thor here — two jobs running. Want a summary?".to_string()]);
        assert_eq!(harness_note(&said_before(&h, 5)).as_deref(), Some("[At the switch you said: «Thor here — two jobs running. Want a summary?»]"));
        assert!(said_before(&h, 7).is_empty(), "carried once");
        assert!(said_before(&h, 0).is_empty());
        assert_eq!(harness_note(&[]), None);
        assert_eq!(
            harness_note(&["Thor here. Anything for me?".into(), "[happy] Thor again. Still nothing?".into()]).as_deref(),
            Some("[At the switch you said: «Thor here. Anything for me?» then «Thor again. Still nothing?»]")
        );
        // the prompt a harness turn sends: the note first, the owner's word after it
        assert_eq!(crate::harness_prompt(&h, "m150", false), "[At the switch you said: «Thor here — two jobs running. Want a summary?»]\nyes");
        assert_eq!(crate::harness_prompt(&h, "m170", false), "thanks");
        assert_eq!(crate::harness_prompt(&h, "m130", true), "[inbox] a report", "a report's wake does not take it");
        // the brain's own engine reads the line as its own words, in place
        let up = crate::upstream_history(&h[..6]);
        let i = up.iter().position(|m| m["content"] == "[calm] Thor here — two jobs running. Want a summary?").expect("the line is in the history");
        assert_eq!(up[i]["role"], "assistant");
    }

    fn main_of(st: &AppState) -> String {
        crate::new_session(st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string()
    }

    /// C3 on a MAIN here: the model's line, appended as said at the switch — and nothing else
    /// happens: no run, no gate, no card change, no idle/part event (no push, no turn stream).
    #[tokio::test]
    async fn a_main_says_its_line_and_keeps_it_without_a_turn() {
        let (url, mock) = mock_upstream("[calm] Thor here — one job running, all quiet. Want a summary?").await;
        let st = brain("fast", "thor", &url);
        let main = main_of(&st);
        let child = crate::new_session(&st, "Vanta face", Some(&main), None, None, None)["id"].as_str().unwrap().to_string();
        with_session(&st, &child, |s| s.info["card"] = json!({ "status": "working", "headline": "fitting" }));
        let t0 = now_ms();
        with_session(&st, &main, |s| {
            s.messages.push(msg("assistant", "an old reply", t0 - 10_000, json!({})));
            s.messages.push(msg("assistant", "a new reply", t0 - 1_000, json!({})));
            s.messages.push(msg("assistant", "another", t0 - 500, json!({})));
        });
        let card_before = st.sessions.lock().unwrap()[&main].info["card"].clone();
        let mut bus = st.bus.subscribe();
        let started = Instant::now();
        let (code, v) = call(&st, &main, json!({ "heard_after": t0 - 5_000, "lang": "en", "from": "omarchy", "heard": "switch to tour", "budget_ms": 1300 })).await;
        assert_eq!(code, 200, "{v}");
        assert_eq!(v["line"], "[calm] Thor here — one job running, all quiet. Want a summary?");
        assert_eq!((v["root"].as_str(), v["fallback"].as_bool(), v["waiting"].as_u64()), (Some("thor"), Some(false), Some(2)), "{v}");
        assert!(started.elapsed() < Duration::from_millis(1300));
        // what the model was told
        let sent = mock.seen.lock().unwrap()[0].clone();
        assert_eq!((sent["model"].as_str(), sent["stream"].as_bool()), (Some("glm-5.3-flash"), Some(false)));
        assert!(sent["max_tokens"].as_u64().unwrap() <= 60);
        let facts = sent["messages"][1]["content"].as_str().unwrap();
        for want in ["Root: Thor", "Language: English", "from omarchy (they said \"switch to tour\")", "You: not busy", "Sub-sessions running: 1 (task names, not news: “Vanta face”)", "Replies waiting for the owner (written since they last listened): 2", "Who you are: Thor's MAIN (role coordinator); this computer: Mac's old trading agent\n", "Your tone: "] {
            assert!(facts.contains(want), "{want:?} in {facts}");
        }
        assert!(sent["messages"][0]["content"].as_str().unwrap().contains("never tell the owner what to say"));
        assert!(!facts.contains("routes work"), "no role description: {facts}");
        let (world, _) = crate::roots::current_look(&st);
        assert!(!facts.contains(&world), "the world's name is never in the facts ({world}): {facts}");
        // appended to MAIN, as said at the switch
        let s = st.sessions.lock().unwrap()[&main].clone();
        let last = s.messages.last().unwrap();
        assert_eq!((last["info"]["id"].as_str(), last["info"]["role"].as_str()), (v["id"].as_str(), Some("assistant")));
        assert_eq!(last["info"]["meta"], json!({ "switch_line": true, "fallback": false, "came_from": "omarchy", "heard": "switch to tour" }));
        assert!(last["info"]["time"]["completed"].is_number());
        assert_eq!(crate::message_text(last), v["line"].as_str().unwrap());
        // no turn: nothing runs, no gate was taken, the card did not move
        assert!(st.running.lock().unwrap().is_empty());
        assert!(st.run_locks.lock().unwrap().get(&main).is_none());
        assert_eq!(s.info["card"], card_before);
        assert!(s.inbox.is_empty());
        // one event: the completed message (the phone refreshes; no idle → no push, no part)
        let mut kinds = vec![];
        while let Ok(ev) = bus.try_recv() {
            kinds.push(ev["type"].as_str().unwrap_or_default().to_string());
        }
        assert_eq!(kinds, vec!["message.updated".to_string()]);
        // the transcript and the stored session both carry it
        let r = crate::list_messages(State(st.clone()), Path(main.clone()), axum::extract::Query(HashMap::new())).await;
        let list: Value = serde_json::from_slice(&axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap()).unwrap();
        assert_eq!(list.as_array().unwrap().last().unwrap()["info"]["meta"]["switch_line"], true);
        let disk: Value = serde_json::from_slice(&std::fs::read(st.data_dir.join("session").join(format!("{main}.json"))).unwrap()).unwrap();
        assert_eq!(disk["messages"].as_array().unwrap().last().unwrap()["info"]["meta"]["switch_line"], true);
    }

    /// Late (over the budget), failed, or a line that breaks the rules: the fixed fallback, said
    /// and kept all the same, within the budget.
    #[tokio::test]
    async fn late_failed_or_bad_lines_are_the_fallback() {
        let (url, mock) = mock_upstream("[calm] Thor here. Want a summary?").await;
        let st = brain("fallback", "thor", &url);
        let main = main_of(&st);
        // late
        *mock.delay_ms.lock().unwrap() = 1500;
        let started = Instant::now();
        let (code, v) = call(&st, &main, json!({ "heard_after": null, "lang": "en", "budget_ms": 600 })).await;
        let took = started.elapsed();
        assert_eq!(code, 200);
        assert_eq!((v["line"].as_str(), v["fallback"].as_bool(), v["waiting"].as_u64()), (Some("Thor here. Anything for me?"), Some(true), Some(0)), "{v}");
        assert!(took >= Duration::from_millis(590) && took < Duration::from_millis(900), "{took:?}");
        *mock.delay_ms.lock().unwrap() = 0;
        // bad lines
        for bad in ["Two jobs running. Want a summary?", "Thor here, all quiet.", "Thor here. Say catch up?", "Thor here. Talk to me?"] {
            *mock.line.lock().unwrap() = bad.into();
            let (code, v) = call(&st, &main, json!({ "lang": "fr" })).await;
            assert_eq!((code, v["line"].as_str(), v["fallback"].as_bool()), (200, Some("Thor ici. Quelque chose pour moi ?"), Some(true)), "{bad}");
        }
        // failed: no upstream at all
        let dead = brain("dead", "thor", "http://127.0.0.1:1");
        let m2 = main_of(&dead);
        let (code, v) = call(&dead, &m2, json!({})).await;
        assert_eq!((code, v["line"].as_str(), v["fallback"].as_bool()), (200, Some("Thor here. Anything for me?"), Some(true)));
        // every one of them is kept, as said
        let said: Vec<Value> = st.sessions.lock().unwrap()[&main].messages.iter().map(|m| m["info"]["meta"].clone()).collect();
        assert_eq!(said.len(), 5);
        assert!(said.iter().all(|m| m["switch_line"] == true && m["fallback"] == true), "{said:?}");
    }

    #[tokio::test]
    async fn a_busy_main_says_so_and_only_a_main_says_a_line() {
        let (url, mock) = mock_upstream("[focused] Thor here, mid-job. Can it wait a minute?").await;
        let st = brain("busy", "thor", &url);
        let main = main_of(&st);
        st.running.lock().unwrap().insert(main.clone(), Arc::new(tokio::sync::Notify::new()));
        let (code, v) = call(&st, &main, json!({})).await;
        assert_eq!((code, v["fallback"].as_bool()), (200, Some(false)));
        let facts = mock.seen.lock().unwrap()[0]["messages"][1]["content"].as_str().unwrap().to_string();
        assert!(facts.contains("You: busy") && !facts.contains("Replies waiting"), "{facts}");
        // a session that is no MAIN: 400; none: 404
        let work = crate::new_session(&st, "some work", Some(&main), None, None, None)["id"].as_str().unwrap().to_string();
        assert_eq!(call(&st, &work, json!({})).await.0, 400);
        assert_eq!(call(&st, "ses_nope", json!({})).await.0, 404);
        // a proxy of another root's session that is not its MAIN: 400
        with_session(&st, &work, |s| s.info["remote"] = json!({ "root": "lab", "id": "ses_x" }));
        assert_eq!(call(&st, &work, json!({})).await.0, 400);
        assert_eq!(st.sessions.lock().unwrap()[&work].messages.len(), 0);
    }

    /// A strict upstream (as root/mock/mock_upstream.py): the first message after the system text
    /// must be the user's, or 400 "messages: first message must use the user role". Answers both
    /// dialects, not streamed; keeps every body it was sent.
    async fn strict_upstream() -> (String, Arc<Mutex<Vec<Value>>>) {
        let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
        let first_is_user = |b: &Value| b["messages"].as_array().and_then(|ms| ms.iter().find(|m| m["role"] != "system")).is_some_and(|m| m["role"] == "user");
        let refuse = || (StatusCode::BAD_REQUEST, Json(json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "messages: first message must use the user role" } }))).into_response();
        let (s1, s2) = (seen.clone(), seen.clone());
        let app = axum::Router::new()
            .route(
                "/chat/completions",
                axum::routing::post(move |Json(b): Json<Value>| {
                    let ok = first_is_user(&b);
                    s1.lock().unwrap().push(b);
                    async move { if ok { Json(json!({ "choices": [{ "message": { "role": "assistant", "content": "Here is the summary." } }] })).into_response() } else { refuse() } }
                }),
            )
            .route(
                "/v1/messages",
                axum::routing::post(move |Json(b): Json<Value>| {
                    let ok = first_is_user(&b);
                    s2.lock().unwrap().push(b);
                    async move {
                        if ok {
                            Json(json!({ "type": "message", "role": "assistant", "content": [{ "type": "text", "text": "Here is the summary." }], "stop_reason": "end_turn", "usage": { "input_tokens": 10, "output_tokens": 5 } })).into_response()
                        } else {
                            refuse()
                        }
                    }
                }),
            );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
        (url, seen)
    }

    /// The history a model reads never opens with its own words: a switch line first gets
    /// "(the owner switched here)" ahead of it, anything else of the model's "(continued)";
    /// a history that opens with the user is untouched. Never stored.
    #[test]
    fn a_history_that_opens_with_the_model_gets_a_user_turn_ahead() {
        let line = msg("assistant", "[calm] Lab here. Anything for me?", 100, json!({ "switch_line": true }));
        let yes = msg("user", "yes", 200, json!({}));
        let up = crate::upstream_history(&[line.clone(), yes.clone()]);
        assert_eq!(up.iter().map(|m| m["role"].as_str().unwrap()).collect::<Vec<_>>(), vec!["user", "assistant", "user"]);
        assert_eq!(up[0]["content"], crate::SWITCH_LEAD);
        assert!(up[0].get("_ts").is_none(), "no clock header rides on it");
        // only the line so far (the line said, nothing answered yet)
        assert_eq!(crate::upstream_history(&[line.clone()])[0]["content"], crate::SWITCH_LEAD);
        // another opening of the model's own
        let note = msg("assistant", "an old note", 100, json!({}));
        assert_eq!(crate::upstream_history(&[note, yes.clone()])[0]["content"], "(continued)");
        // a history that opens with the user: as it was
        let up = crate::upstream_history(&[yes.clone(), line.clone()]);
        assert_eq!((up.len(), up[0]["content"].as_str()), (2, Some("yes")));
        // an inbox record the model never reads is no opening
        let filed = msg("user", "[inbox] x", 50, json!({ "inbox": true }));
        assert_eq!(crate::upstream_history(&[filed, line.clone(), yes])[0]["content"], crate::SWITCH_LEAD);
        // the stored session never holds it
        assert!(crate::message_text(&line).contains("Lab here"));
    }

    /// The case B4 found (12-08): a brand-new MAIN whose only message is its switch line, then the
    /// owner's "yes". On both dialects the request opens with a user turn and a strict upstream
    /// answers it.
    #[tokio::test]
    async fn a_fresh_main_that_spoke_first_still_answers_on_a_strict_upstream() {
        for dialect in [crate::Dialect::OpenAi, crate::Dialect::Anthropic] {
            let (url, seen) = strict_upstream().await;
            let st = brain_on("strict", "lab", &url, dialect);
            let main = main_of(&st);
            let (code, v) = call(&st, &main, json!({ "budget_ms": 1500 })).await;
            assert_eq!(code, 200, "{v}");
            assert_eq!(st.sessions.lock().unwrap()[&main].messages.len(), 1, "a fresh MAIN: the line is its only message");
            let body: crate::PostMessage = serde_json::from_value(json!({ "parts": [{ "type": "text", "text": "yes" }], "modality": "voice" })).unwrap();
            let r = crate::post_message(State(st.clone()), Path(main.clone()), axum::extract::Query(HashMap::new()), crate::door::test_headers(), Json(body)).await;
            let status = r.status().as_u16();
            let reply: Value = serde_json::from_slice(&axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap()).unwrap_or(Value::Null);
            assert_eq!(status, 200, "{dialect:?}: {reply}");
            assert_eq!(crate::message_text(&reply), "Here is the summary.", "{dialect:?}: {reply}");
            // the turn's request: the lead-in first, then the line, then the owner's yes
            let sent = seen.lock().unwrap().last().cloned().unwrap();
            let turns: Vec<&Value> = sent["messages"].as_array().unwrap().iter().filter(|m| m["role"] != "system").collect();
            let text = |m: &Value| m["content"].as_str().map(String::from).unwrap_or_else(|| m["content"][0]["text"].as_str().unwrap_or_default().to_string());
            assert_eq!((turns[0]["role"].as_str(), text(turns[0])), (Some("user"), crate::SWITCH_LEAD.to_string()), "{dialect:?}: {sent}");
            assert_eq!(turns[1]["role"], "assistant", "{dialect:?}");
            assert!(text(turns[1]).contains("Lab"), "{dialect:?}: {}", text(turns[1]));
            assert!(text(turns[2]).contains("yes"), "{dialect:?}: {}", text(turns[2]));
            // nothing of it was stored: the line, the yes, the reply
            let roles: Vec<String> = st.sessions.lock().unwrap()[&main].messages.iter().map(|m| m["info"]["role"].as_str().unwrap().to_string()).collect();
            assert_eq!(roles, vec!["assistant", "user", "assistant"], "{dialect:?}");
        }
    }

    /// switch_root (owner 12-09: MAIN assesses the text and decides to call the tool): offered to
    /// MAIN only; a spoken turn answers "switches now" with the root in its metadata (the voice
    /// agent reads it off the reply stream); a typed turn answers honestly that nothing moved.
    #[tokio::test]
    async fn switch_root_is_mains_tool_and_tells_spoken_from_typed() {
        let (url, _mock) = mock_upstream("unused").await;
        let st = brain("swtool+tools", "omarchy", &url);
        let main = main_of(&st);
        let build = crate::new_session(&st, "a build", Some(&main), Some("build"), None, None)["id"].as_str().unwrap().to_string();
        let names = |id: &str| -> Vec<String> {
            crate::session_upstream(&st, id).2.map(|t| t.as_array().unwrap().iter().filter_map(|x| x["function"]["name"].as_str().map(String::from)).collect()).unwrap_or_default()
        };
        assert!(names(&main).contains(&"switch_root".to_string()), "{:?}", names(&main));
        assert!(!names(&build).contains(&"switch_root".to_string()), "{:?}", names(&build));
        let prof = |id: &str| crate::session_profile(&st, id);
        assert!(prof(&main).check("switch_root", &json!({ "root": "thor" })).is_ok());
        assert!(prof(&build).check("switch_root", &json!({ "root": "thor" })).is_err());
        // a spoken turn: the phone switches; the model is told to answer (quiet)
        let t0 = now_ms();
        with_session(&st, &main, |s| {
            let mut m = msg("user", "No, it's fine. Just leave it here. Can you switch me to the hub?", t0, json!({}));
            m["info"]["modality"] = json!("voice");
            s.messages.push(m);
        });
        let o = crate::tree::run(&st, &main, "switch_root", &json!({ "root": "hub" })).await;
        assert!(o.ok, "{}", o.output);
        assert_eq!(o.metadata, json!({ "switch_root": "hub", "spoken": true }));
        assert!(o.output.contains("(quiet)"), "{}", o.output);
        // a typed turn: honest — nothing moved, the model says so
        with_session(&st, &main, |s| s.messages.push(msg("user", "switch me to thor please", t0 + 10, json!({}))));
        let o = crate::tree::run(&st, &main, "switch_root", &json!({ "root": "thor" })).await;
        assert!(o.ok && o.output.starts_with("Not switched"), "{}", o.output);
        assert_eq!(o.metadata["spoken"], json!(false));
        // a name is required
        let o = crate::tree::run(&st, &main, "switch_root", &json!({ "root": " " })).await;
        assert!(!o.ok);
    }
}
