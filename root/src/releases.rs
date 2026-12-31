//! The release plan as an app reads it (`releases.get`), the owner's three choices (`releases.choose`), and a question
//! about the plan (`releases.ask`).
//!
//! The plan is made by scripts/release-plan.py, once a minute on the home root: `<data>/release-plan/view.json`. The brain
//! only hands it on and keeps what the owner chose, in `choices.json` beside it: now, tonight or hold, per piece of work.
//! A choice moves work, it never lets it past a red check, and it is not the owner's yes to new work: both are judged
//! where a release is made (`release-plan.py may-ship`, asked by every deploy).
//!
//! A question is one call to MAIN's own model with the plan as text and nothing else: no session, no tools, nothing kept.
//! So an answer can only tell, never move a line or start work.

use std::{collections::{BTreeMap, HashMap}, path::PathBuf, sync::{LazyLock, Mutex}, time::Duration};

use serde_json::{Value, json};

use crate::{AppState, ask_turn, first_pass, now_ms, packs, roots, secrets};

const CHOICES: &[&str] = &["now", "tonight", "hold"];
/// A plan older than this is told as old: the look that makes it has stopped.
const STALE_MS: u64 = 5 * 60_000;

const PROMPT: &str = include_str!("releases_ask.txt");
const MAX_QUESTION: usize = 500;
/// Before the answer to an order.
const ONLY_TELLS: &str = "Nothing was changed: this field only answers. Tap now, tonight or hold under a piece to move it.";
/// The app's route gives up at 20 s (branch/app/api/mods/[id]/call).
const WAIT: Duration = Duration::from_secs(18);
const ASKS_PER_MINUTE: usize = 10;

static LOCK: Mutex<()> = Mutex::new(());
/// When each home was asked in the last minute.
static ASKED: LazyLock<Mutex<HashMap<PathBuf, Vec<u64>>>> = LazyLock::new(Default::default);

fn file(st: &AppState, name: &str) -> PathBuf {
    st.data_dir.join("release-plan").join(name)
}

fn read(st: &AppState, name: &str) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(file(st, name)).ok()?).ok()
}

/// The fields of a row the page is told; the rest (full commits, session ids) stays here.
fn pick(rows: &Value, fields: &[&str]) -> Vec<Value> {
    let one = |r: &Value| Value::Object(fields.iter().map(|f| (f.to_string(), r[*f].clone())).collect());
    rows.as_array().map(|a| a.iter().map(one).collect()).unwrap_or_default()
}

/// The plan with the choices as they are now. None: this root keeps no plan.
pub fn get(st: &AppState) -> Option<Value> {
    let v = read(st, "view.json")?;
    let choices = read(st, "choices.json").unwrap_or_default();
    let mut items = pick(&v["items"], &["id", "title", "kind", "head", "group", "waits", "held", "goes", "checks", "note", "ready_at"]);
    for i in &mut items {
        let chosen = i["id"].as_str().map(|id| choices[id]["choice"].clone()).unwrap_or_default();
        // chosen since the last look: the line already stands where it goes
        let moved = chosen.is_string() && chosen != i["goes"];
        i["choice"] = chosen;
        i["moving"] = json!(moved);
    }
    Some(json!({
        "at": v["at"], "stale": now_ms().saturating_sub(v["at"].as_u64().unwrap_or(0)) > STALE_MS,
        "machine": v["machine"], "ask": v["brief"].is_string(),
        "night": v["night"], "moments": v["moments"], "lagging": v["lagging"], "items": items,
        "shipped": pick(&v["shipped"], &["id", "at", "what", "where", "note"]),
        "roots": pick(&v["roots"], &["id", "name", "home", "online", "state", "version", "version_at", "missing"]),
    }))
}

/// `{id, choice}`: now, tonight, hold, or null for the rule's own place. Only a line that is in the plan.
pub fn choose(st: &AppState, args: &Value) -> Result<Value, String> {
    let id = args["id"].as_str().ok_or("id required")?;
    let choice = match &args["choice"] {
        Value::Null => None,
        c => Some(c.as_str().filter(|c| CHOICES.contains(c)).ok_or("choice must be now, tonight, hold or null")?),
    };
    let known = read(st, "view.json").is_some_and(|v| v["items"].as_array().is_some_and(|a| a.iter().any(|i| i["id"] == id)));
    if !known {
        return Err("no such line in the plan".into());
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut all: BTreeMap<String, Value> = match std::fs::read(file(st, "choices.json")) {
        // a file that does not read is never overwritten: it may hold something back
        Ok(b) => serde_json::from_slice(&b).map_err(|_| "the kept choices do not read")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
        Err(e) => return Err(format!("the kept choices do not read: {e}")),
    };
    match choice {
        Some(c) => all.insert(id.to_string(), json!({ "choice": c, "at": now_ms() })),
        None => all.remove(id),
    };
    let bytes = serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?;
    packs::atomic_write(&file(st, "choices.json"), &bytes).map_err(|e| format!("not kept: {e}"))?;
    eprintln!("RELEASES {id}: {} from your phone", choice.unwrap_or("back to the rule"));
    Ok(json!({ "id": id, "choice": choice }))
}

fn cut(v: &Value, max: usize) -> String {
    v.as_str().unwrap_or_default().trim().chars().take(max).collect()
}

/// Asks for something to be done: what MAIN takes for an order, or a message that opens with a word of this page.
fn orders(text: &str) -> bool {
    const DO: &[&str] = &["hold", "push", "ship", "move", "cancel", "stop", "start", "release", "deploy", "drop", "skip", "run"];
    let first = text.split(|c: char| !c.is_alphanumeric()).map(str::to_lowercase).find(|w| !w.is_empty() && !matches!(w.as_str(), "please" | "ok" | "and" | "then" | "just"));
    ask_turn::kind(text) == ask_turn::Kind::Order || first.is_some_and(|w| DO.contains(&w.as_str()))
}

/// `{text, before: [{q, a}]}` → `{answer}`. `before`: the last questions of this opening, kept by the page.
pub async fn ask(st: &AppState, args: &Value) -> Result<Value, (&'static str, String)> {
    let text = cut(&args["text"], MAX_QUESTION);
    if text.is_empty() {
        return Err(("bad_args", "text required".into()));
    }
    let v = read(st, "view.json").ok_or(("offline", "home keeps no release plan".to_string()))?;
    let plan = v["brief"].as_str().ok_or(("offline", "the plan has no text yet".to_string()))?;
    {
        let (mut all, now) = (ASKED.lock().unwrap_or_else(|e| e.into_inner()), now_ms());
        let at = all.entry(st.data_dir.to_path_buf()).or_default();
        at.retain(|t| now.saturating_sub(*t) < 60_000);
        if at.len() >= ASKS_PER_MINUTE {
            return Err(("limit", format!("{ASKS_PER_MINUTE} questions a minute")));
        }
        at.push(now);
    }
    let main = roots::local_main(st).ok_or(("offline", "no MAIN here".to_string()))?;
    // chosen since the last look: the text does not know it yet
    let moved: String = get(st).iter().flat_map(|p| p["items"].as_array().cloned().unwrap_or_default()).filter(|i| i["moving"] == true)
        .map(|i| format!("\nJust chosen by the owner: {} → {}", i["title"].as_str().unwrap_or_default(), i["choice"].as_str().unwrap_or_default())).collect();
    let mut convo = vec![json!({ "role": "system", "content": PROMPT.replace("{PLAN}", &format!("{plan}{moved}")) })];
    for t in args["before"].as_array().iter().flat_map(|a| a.iter().rev().take(3).rev()) {
        let (q, a) = (cut(&t["q"], MAX_QUESTION), cut(&t["a"], 1000));
        if !q.is_empty() && !a.is_empty() {
            convo.extend([json!({ "role": "user", "content": q }), json!({ "role": "assistant", "content": a })]);
        }
    }
    convo.push(json!({ "role": "user", "content": text }));
    let started = std::time::Instant::now();
    let said = match tokio::time::timeout(WAIT, first_pass::quick(st, &main, &convo, 300)).await {
        Ok(Ok(t)) => t,
        Ok(Err(e)) => {
            eprintln!("RELEASES a question was not answered: {e}");
            return Err(("offline", "the model does not answer".into()));
        }
        Err(_) => return Err(("offline", format!("no answer within {} s", WAIT.as_secs()))),
    };
    // a model that thinks aloud: what stands after it is the answer
    let answer = secrets::scrub(said.rsplit("</think>").next().unwrap_or_default().trim());
    if answer.is_empty() {
        return Err(("offline", "the model gave no answer".into()));
    }
    // the words of a model are no proof: 12-31 the first draft of the prompt answered "cancel everything" with "cancelled"
    let answer = if orders(&text) { format!("{ONLY_TELLS} {answer}") } else { answer };
    eprintln!("RELEASES a question answered in {} ms", started.elapsed().as_millis());
    Ok(json!({ "answer": answer }))
}
