//! The release plan as an app reads it (`releases.get`), and the owner's three choices (`releases.choose`).
//!
//! The plan is made by scripts/release-plan.py, once a minute on the home root: `<data>/release-plan/view.json`. The brain
//! only hands it on and keeps what the owner chose, in `choices.json` beside it: now, tonight or hold, per piece of work.
//! A choice moves work, it never lets it past a red check, and it is not the owner's yes to new work: both are judged
//! where a release is made (`release-plan.py may-ship`, asked by every deploy).

use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};

use serde_json::{Value, json};

use crate::{AppState, now_ms, packs};

const CHOICES: &[&str] = &["now", "tonight", "hold"];
/// A plan older than this is told as old: the look that makes it has stopped.
const STALE_MS: u64 = 5 * 60_000;

static LOCK: Mutex<()> = Mutex::new(());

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
    let mut items = pick(&v["items"], &["id", "title", "kind", "head", "group", "waits", "goes", "checks", "note", "ready_at"]);
    for i in &mut items {
        let chosen = i["id"].as_str().map(|id| choices[id]["choice"].clone()).unwrap_or_default();
        // chosen since the last look: the line already stands where it goes
        let moved = chosen.is_string() && chosen != i["goes"];
        i["choice"] = chosen;
        i["moving"] = json!(moved);
    }
    Some(json!({
        "at": v["at"], "stale": now_ms().saturating_sub(v["at"].as_u64().unwrap_or(0)) > STALE_MS,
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
