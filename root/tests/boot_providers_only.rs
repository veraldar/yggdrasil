//! R1222-50 (eval 12-22): hub's brain crash-looped for hours (launchd, exit 2) because
//! YGG_UPSTREAM_BASE_URL was unset — though YGG_PROVIDERS named a providers file that served.
//! The real binary, started with only a providers file, must serve; with nothing configured it
//! still stops with exit 2.

use std::{
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn brain(dir: &std::path::Path, port: u16, providers: Option<&std::path::Path>) -> Child {
    let mut c = Command::new(env!("CARGO_BIN_EXE_yggdrasil"));
    c.env_clear()
        .env("HOME", dir)
        .env("PATH", "/usr/bin:/bin")
        .env("YGG_DATA_DIR", dir.join("data"))
        .env("YGG_LISTEN", format!("127.0.0.1:{port}"))
        .env("XDG_CONFIG_HOME", dir.join("config"))
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if let Some(p) = providers {
        c.env("YGG_PROVIDERS", p);
    }
    c.spawn().unwrap()
}

fn get(port: u16, path: &str) -> Option<String> {
    use std::io::{Read, Write};
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").ok()?;
    let mut out = String::new();
    s.read_to_string(&mut out).ok()?;
    Some(out)
}

fn stderr_of(mut c: Child) -> String {
    let _ = c.kill();
    let out = c.wait_with_output().unwrap();
    String::from_utf8_lossy(&out.stderr).into_owned()
}

#[test]
fn a_brain_with_only_a_providers_file_starts_and_serves_its_default() {
    let dir = std::env::temp_dir().join(format!("ygg-boot-providers-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("data")).unwrap();
    let pf = dir.join("providers.json");
    std::fs::write(
        &pf,
        r#"{"model": "omlx/qwen4-35b-uncensored",
            "provider": {"omlx": {"name": "Mac oMLX", "options": {"baseURL": "http://127.0.0.1:9/v1", "apiKey": "k"},
                                  "models": {"qwen4-35b-uncensored": {}}}}}"#,
    )
    .unwrap();
    let port = free_port();
    let mut c = brain(&dir, port, Some(&pf));
    let t0 = Instant::now();
    let mut answer = None;
    while t0.elapsed() < Duration::from_secs(30) {
        if let Some(status) = c.try_wait().unwrap() {
            panic!("the brain exited ({status}) with a providers file and no YGG_UPSTREAM_BASE_URL:\n{}", stderr_of(c));
        }
        if let Some(a) = get(port, "/config/providers").filter(|a| a.starts_with("HTTP/1.1 200")) {
            answer = Some(a);
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    let err = stderr_of(c);
    let answer = answer.unwrap_or_else(|| panic!("the brain never served on :{port}:\n{err}"));
    assert!(answer.contains("qwen4-35b-uncensored"), "its catalog offers the file's default model:\n{answer}");
    assert!(err.contains("POST http://127.0.0.1:9/v1/chat/completions"), "the root engine's upstream is the file's default provider:\n{err}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_brain_with_no_upstream_at_all_still_stops_with_exit_2() {
    let dir = std::env::temp_dir().join(format!("ygg-boot-none-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("data")).unwrap();
    let mut c = brain(&dir, free_port(), None);
    let t0 = Instant::now();
    let status = loop {
        if let Some(s) = c.try_wait().unwrap() {
            break s;
        }
        assert!(t0.elapsed() < Duration::from_secs(20), "a brain with no upstream must not start:\n{}", stderr_of(c));
        std::thread::sleep(Duration::from_millis(100));
    };
    let err = stderr_of(c);
    assert_eq!(status.code(), Some(2), "{err}");
    // the same words as before (sim/mac-bootstrap-check.sh greps them)
    assert!(err.contains("YGG_UPSTREAM_BASE_URL is required"), "it says what to set:\n{err}");
    let _ = std::fs::remove_dir_all(&dir);
}
