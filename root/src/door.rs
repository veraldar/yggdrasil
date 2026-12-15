//! The door's secret — what makes a mark "the owner's".
//!
//! The brain listens on loopback with no credential, and until now the owner's mark on a message
//! (`meta.key`, `modality: voice`, `meta.person`) was a value the caller set on itself: any local
//! process posting `{"meta":{"key":"x"}}` read as the owner everywhere (asks board, wake refill,
//! quotes of "the owner's word", the model's own view). 12-15 friction:6873.
//!
//! Now the marks count only on a call that carries this secret in `x-ygg-door`. The doors that
//! speak for the owner — the app's proxy (`branch/lib/oc.ts`) and the voice agent — read the same
//! secret and send it on every call; a script, a timer, a session's own curl does not have it.
//!
//! Where it lives, in order: `YGG_DOOR_TOKEN` (the value), `YGG_DOOR_TOKEN_FILE` (a path), else
//! `~/.config/yggdrasil/door-token` — created 0600 by whoever starts first. Every unit of one
//! install runs as one user, so they find the same file with no unit configuration; a rig with
//! its own HOME gets its own door. A same-user process that reads that file can still speak as the
//! door — this closes the accidental and the casual forgery, not a deliberate one (SECURITY.md).

use axum::http::HeaderMap;

pub const HEADER: &str = "x-ygg-door";

#[cfg(test)]
pub const TEST_TOKEN: &str = "door-token-for-tests";

/// This install's door secret (read once; made when missing).
pub fn token() -> &'static str {
    static T: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    T.get_or_init(load).as_str()
}

#[cfg(test)]
fn load() -> String {
    TEST_TOKEN.to_string()
}

#[cfg(not(test))]
fn load() -> String {
    if let Some(t) = std::env::var("YGG_DOOR_TOKEN").ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()) {
        return t;
    }
    let path = std::env::var("YGG_DOOR_TOKEN_FILE").ok().filter(|p| !p.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(|| {
        std::path::PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into())).join(".config/yggdrasil/door-token")
    });
    read_or_make(&path)
}

/// The file's token; when there is none, a fresh one written 0600 (create-new: two units starting
/// together end with the same token — the loser reads the winner's).
pub fn read_or_make(path: &std::path::Path) -> String {
    use std::io::Write as _;
    let read = || std::fs::read_to_string(path).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    if let Some(t) = read() {
        return t;
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let fresh = format!("door-{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    match opts.open(path) {
        Ok(mut f) => {
            let _ = writeln!(f, "{fresh}");
            fresh
        }
        // lost the race (or an empty file a moment ago): the other one's token
        Err(_) => {
            for _ in 0..20 {
                if let Some(t) = read() {
                    return t;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            eprintln!("door: {} is unreadable — this process uses a token of its own, no door's mark will count", path.display());
            fresh
        }
    }
}

/// Does this call carry the door's secret?
pub fn presented(headers: &HeaderMap) -> bool {
    headers.get(HEADER).and_then(|v| v.to_str().ok()).is_some_and(|got| ct_eq(got.trim().as_bytes(), token().as_bytes()))
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// A header map carrying the door's secret (tests: "the app's call").
#[cfg(test)]
pub fn test_headers() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(HEADER, TEST_TOKEN.parse().unwrap());
    h
}
