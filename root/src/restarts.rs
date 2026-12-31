//! R1227-38: after a restart nobody planned the brain tells MAIN when it went, why, and what it cut.
//!
//! 12-25 17:05 and 12-26 18:05 the machine ran out of memory and the system killed the brain (11 and 2 replies cut).
//! Nothing recorded why, and MAIN blamed two releases that had no part in it. 12-31 07:36 the whole computer went down.
//!
//! The brain writes a sign of life every half minute (`.alive`), and a drain — the first step of every deploy, stop and
//! orderly shutdown — writes that the stop was meant (`.stopping`); so does a SIGTERM. A start that finds the first without the second
//! follows a death. The cause is what the machine recorded: another boot of the computer, or systemd's lines about the
//! brain's unit. Where it recorded none, the line says that the cause is not known.

use std::path::Path;

use serde_json::{Value, json};

use crate::{AppState, now_ms};

fn put(data: &Path, name: &str, v: &Value) {
    let _ = std::fs::write(data.join(name), v.to_string());
}

fn get(data: &Path, name: &str) -> Value {
    std::fs::read(data.join(name)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

/// Which boot of the computer this is (Linux; none elsewhere).
fn host_boot() -> Option<String> {
    std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// The half-minute sign of life of this process.
pub fn alive(data: &Path) {
    put(data, ".alive", &json!({ "boot": crate::boot_id(), "at": now_ms(), "host": host_boot() }));
}

/// A drain: a stop before `until` is meant. `None` = it was called off.
pub fn stopping(data: &Path, until: Option<u64>) {
    match until {
        Some(until) => put(data, ".stopping", &json!({ "boot": crate::boot_id(), "until": until })),
        None => drop(std::fs::remove_file(data.join(".stopping"))),
    }
}

/// A SIGTERM is a stop somebody meant (systemd, launchd, a person): on record, then the process ends as it always did.
pub fn on_term(data: &Path) {
    let data = data.to_path_buf();
    #[cfg(unix)]
    tokio::spawn(async move {
        let Ok(mut term) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) else { return };
        term.recv().await;
        stopping(&data, Some(now_ms() + 120_000));
        // SAFETY: gives the signal its default action back and sends it to this process
        unsafe {
            libc::signal(libc::SIGTERM, libc::SIG_DFL);
            libc::raise(libc::SIGTERM);
        }
    });
}

/// How the process `prev` ended, when nobody meant it to: (its last sign of life, did the computer itself go down?).
pub fn death(data: &Path, prev: Option<&str>) -> Option<(u64, bool)> {
    death_on(data, prev, host_boot())
}

fn death_on(data: &Path, prev: Option<&str>, host: Option<String>) -> Option<(u64, bool)> {
    let (alive, meant) = (get(data, ".alive"), get(data, ".stopping"));
    // no sign of life from that process: a first start, or a release from before this file
    if prev.is_none() || alive["boot"].as_str() != prev {
        return None;
    }
    let at = alive["at"].as_u64()?;
    if meant["boot"].as_str() == prev && meant["until"].as_u64().is_some_and(|u| at <= u) {
        return None;
    }
    let down = alive["host"].as_str().zip(host.as_deref()).is_some_and(|(a, b)| a != b);
    Some((at, down))
}

/// `journalctl`'s lines, or none where there is no journal (or it does not answer in 5 s).
pub fn journal(args: &[&str]) -> Option<Vec<String>> {
    let out = std::process::Command::new("timeout").args(["5", "journalctl", "--no-pager", "-q"]).args(args).stderr(std::process::Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect())
}

/// What systemd's lines about one unit say of how it ended, when that was no good end: "killed for memory", "exit 101",
/// "killed (signal KILL)", "crashed (signal ABRT)".
pub fn end_of_unit(lines: &[String]) -> Option<String> {
    let low: Vec<String> = lines.iter().map(|l| l.to_lowercase()).collect();
    if low.iter().any(|l| l.contains("oom-kill") || l.contains("oom killer") || l.contains("systemd-oomd killed")) {
        return Some("killed for memory".into());
    }
    let exited = lines.iter().rev().find_map(|l| l.split_once("rocess exited, code=").map(|(_, r)| r))?;
    let (code, status) = exited.split_once(", status=")?;
    let (n, word) = status.split_once('/').unwrap_or((status, ""));
    match code {
        "exited" if n == "0" => None,
        "exited" => Some(format!("exit {n}")),
        "dumped" => Some(format!("crashed (signal {word})")),
        _ => Some(format!("killed (signal {word})")),
    }
}

/// Why the brain died at `at`, in words for a person.
fn cause(at: u64, down: bool) -> String {
    if down {
        return "the computer itself went down without a shutdown (a crash, a freeze or the power): nothing on it recorded why".into();
    }
    let since = format!("@{}", at.saturating_sub(60_000) / 1000);
    let unit = std::fs::read_to_string("/proc/self/cgroup").ok().and_then(|c| c.trim().rsplit('/').next().filter(|u| u.ends_with(".service")).map(String::from));
    let Some(unit) = unit else { return "the cause is not known: the brain runs in no systemd unit here, so nothing recorded it".into() };
    let mut lines = journal(&["--user", "-o", "cat", "--since", &since, &format!("USER_UNIT={unit}")]).unwrap_or_default();
    // systemd-oomd writes to the system's journal
    let oomd = journal(&["-o", "cat", "--since", &since, "-u", "systemd-oomd"]).unwrap_or_default();
    lines.extend(oomd.into_iter().filter(|l| l.contains(&unit) && l.contains("Killed")).map(|_| "systemd-oomd killed".to_string()));
    match end_of_unit(&lines).as_deref() {
        Some("killed for memory") => "the computer ran out of memory and the system killed the brain".into(),
        Some(how) => format!("the brain's process ended by itself: {how}"),
        None => "the cause is not known: the system's journal names none".into(),
    }
}

/// The line for MAIN. `cut` = the sessions whose running reply was cut, and whether the brain took each up again.
fn line(at: u64, down: bool, cause: &str, cut: &[(String, bool)]) -> String {
    let names = |again: bool| cut.iter().filter(|(_, a)| *a == again).map(|(t, _)| format!("\"{t}\"")).collect::<Vec<_>>();
    let (again, lost) = (names(true), names(false));
    let cuts = match cut.len() {
        0 => "No reply was being written, so none was cut.".to_string(),
        n => {
            let mut s = format!("{n} running repl{} cut.", if n == 1 { "y was" } else { "ies were" });
            if !again.is_empty() {
                s.push_str(&format!(" Taken up again by the brain: {}.", again.join(", ")));
            }
            if !lost.is_empty() {
                s.push_str(&format!(" Not taken up again, they need a new message: {}.", lost.join(", ")));
            }
            s
        }
    };
    format!(
        "Unplanned restart: {} went down at about {} and the brain is back since {}. Cause: {cause}. {cuts} It was no release and no deploy: blame none for it, and name no other cause.",
        if down { "the computer" } else { "the brain" },
        crate::usage::short_time(at),
        crate::usage::short_time(now_ms())
    )
}

/// Files the line with every coordinator here.
pub fn tell(st: &AppState, at: u64, down: bool, cut: &[(String, bool)]) {
    let said = line(at, down, &cause(at, down), cut);
    eprintln!("RESTART {said}");
    let doors: Vec<String> = st.sessions.lock().unwrap().iter().filter(|(_, s)| s.info["archived"] != true && !s.info["remote"].is_object() && crate::profile_name_of(st, &s.info) == "coordinator").map(|(id, _)| id.clone()).collect();
    for door in doors {
        // a sender of its own per restart: a second one in a night is news too
        let ev = json!({
            "id": crate::new_id("evt"), "at": now_ms(), "from": format!("restart-{}", at / 1000), "title": "The brain", "status": "done",
            "headline": crate::tree::one_line(&said, 200), "summary": "", "needs": "", "relevance": "worth_knowing", "body": said, "body_chars": said.chars().count(), "delivered": false,
        });
        crate::tree::deliver(st, &door, ev);
    }
}

#[cfg(test)]
#[path = "restarts_tests.rs"]
mod tests;
