//! brain.log's writer: every line starts with its date (R1227-20: the lines had none, so one from November read as
//! today's).
//!
//! ```text
//! 2026-12-27T15:46:12Z TREE woke ses_… with 2 report(s)
//! ```
//!
//! The unit only appends the brain's stderr to a file, so the date is put on here, when the line is written: it is in
//! the file, and a restart or a later read cannot change it. UTC, the machine's own clock. A message of several lines
//! has the date on each, and a panic is dated like the rest. An undated line in an old log is from before this.
//!
//! `eprintln!` in this crate is the macro below (it shadows std's; this module comes first in main.rs for that). Until
//! [`start`] is called it is std's: the command-line helpers (`provider`, `hook`, `--version`) talk to a person or to
//! another program, not to the log.

use std::{
    backtrace::{Backtrace, BacktraceStatus},
    io::Write,
    sync::atomic::{AtomicBool, Ordering},
};

static ON: AtomicBool = AtomicBool::new(false);

macro_rules! eprintln {
    ($($arg:tt)*) => {
        if $crate::logline::on() {
            $crate::logline::write(&::std::format!($($arg)*))
        } else {
            ::std::eprintln!($($arg)*)
        }
    };
}

pub fn on() -> bool {
    ON.load(Ordering::Relaxed)
}

/// From here on this process is the brain: its stderr is the log.
pub fn start() {
    ON.store(true, Ordering::Relaxed);
    // std's own hook writes to stderr past the macro
    std::panic::set_hook(Box::new(|info| {
        let thread = std::thread::current();
        let mut text = format!("thread '{}' {info}", thread.name().unwrap_or("<unnamed>"));
        let trace = Backtrace::capture(); // only with RUST_BACKTRACE set, as before
        if trace.status() == BacktraceStatus::Captured {
            text.push_str(&format!("\nstack backtrace:\n{trace}"));
        }
        write(&text);
    }));
}

/// `text` as it goes into the log: `stamp` before each of its lines.
fn dated(stamp: &str, text: &str) -> String {
    text.trim_end_matches('\n').split('\n').map(|l| format!("{stamp} {l}\n")).collect()
}

/// One write per message, so two threads' lines never mix. A log that cannot be written (a full disk) stops nothing.
pub fn write(text: &str) {
    let out = dated(&crate::utc_stamp((crate::now_ms() / 1000) as i64), text);
    let _ = std::io::stderr().lock().write_all(out.as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHILD: &str = "YGG_LOGLINE_CHILD";

    fn is_dated(l: &str) -> bool {
        let b = l.as_bytes();
        let shape = b"0000-00-00T00:00:00Z ";
        b.len() >= shape.len() && shape.iter().zip(b).all(|(s, c)| if *s == b'0' { c.is_ascii_digit() } else { s == c })
    }

    #[test]
    fn each_line_of_a_message_is_dated() {
        assert_eq!(dated("D", "one"), "D one\n");
        assert_eq!(dated("D", "one\n  two\n\nthree\n"), "D one\nD   two\nD \nD three\n");
        assert_eq!(dated("D", ""), "D \n");
    }

    /// Not a test by itself: the process the next one starts, with a stderr of its own.
    #[test]
    fn child_writes() {
        if std::env::var_os(CHILD).is_none() {
            return;
        }
        eprintln!("before start");
        start();
        eprintln!("plain {}", 1);
        eprintln!("first\nsecond");
        let _ = std::thread::Builder::new().name("worker".into()).spawn(|| panic!("boom\nand more")).unwrap().join();
    }

    #[test]
    fn the_brains_stderr_is_dated_a_panic_too_and_a_command_lines_is_not() {
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "logline::tests::child_writes", "--nocapture"])
            .env(CHILD, "1")
            .output()
            .unwrap();
        let err = String::from_utf8_lossy(&out.stderr).into_owned();
        let (before, log) = err.split_once("before start\n").unwrap_or_else(|| panic!("no undated first line: {err}"));
        assert!(!before.contains("Z "), "{err}");
        for want in ["plain 1", "first", "second", "thread 'worker' panicked at", "boom", "and more"] {
            assert!(log.lines().any(|l| l.contains(want)), "{want} is missing: {err}");
        }
        for l in log.lines() {
            assert!(is_dated(l), "a line without its date: {l:?} in {err}");
        }
    }
}
