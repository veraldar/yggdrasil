//! The slow log (12-26: the phone's root list hung on "…" and brain.log said nothing about it).
//!
//! One line per request that took longer than `YGG_SLOW_MS` (default 1000), with its time, so a slow
//! morning is read off brain.log alone:
//!
//! ```text
//! SLOW 2026-12-26T07:07:12Z GET /root 200 4127ms 7070B inflight=31 +12 more
//! SLOW 2026-12-26T07:07:11Z lock sessions held 1240ms: write ses_…, 9282 messages
//! SLOW 2026-12-26T07:07:13Z disk 1602ms: …/session/ses_….json 41 MB
//! ```
//!
//! `inflight` = requests this brain was answering when that one ended (a pile-up shows here first).
//! Never a firehose: one line per route (and one for the lock, one for the disk) every 10 s, the others counted in the next
//! line's `+N more`. A streamed answer counts to its headers. `POST …/message` answers when the whole
//! turn is over, and `…/wait` waits on purpose: those two are not slow requests.

use std::{
    collections::HashMap,
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

const EVERY: Duration = Duration::from_secs(10);
static INFLIGHT: AtomicUsize = AtomicUsize::new(0);
static LIMIT: LazyLock<Duration> =
    LazyLock::new(|| Duration::from_millis(std::env::var("YGG_SLOW_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(1000)));

/// What was said lately, by route: when, and how many were kept back since.
#[derive(Default)]
pub struct Book(HashMap<String, (Option<Instant>, u32)>);

impl Book {
    /// Say this one? `Some(n)`: yes, and `n` like it were kept back since the last line.
    pub fn say(&mut self, key: &str, now: Instant) -> Option<u32> {
        let e = self.0.entry(key.to_string()).or_default();
        if e.0.is_some_and(|at| now.duration_since(at) < EVERY) {
            e.1 += 1;
            return None;
        }
        e.0 = Some(now);
        Some(std::mem::take(&mut e.1))
    }
}

static BOOK: LazyLock<Mutex<Book>> = LazyLock::new(Mutex::default);

fn line(key: &str, what: impl FnOnce() -> String) {
    let Some(kept) = BOOK.lock().unwrap_or_else(|e| e.into_inner()).say(key, Instant::now()) else { return };
    let more = if kept > 0 { format!(" +{kept} more") } else { String::new() };
    eprintln!("SLOW {} {}{more}", crate::utc_stamp((crate::now_ms() / 1000) as i64), what());
}

/// Does this request wait on purpose?
pub fn waits(method: &str, route: &str) -> bool {
    (method == "POST" && route.ends_with("/message")) || route.ends_with("/wait") || route.starts_with("/event")
}

struct Going;
impl Drop for Going {
    fn drop(&mut self) {
        INFLIGHT.fetch_sub(1, Ordering::Relaxed);
    }
}

pub async fn log(req: axum::extract::Request, next: axum::middleware::Next) -> axum::response::Response {
    let t = Instant::now();
    let method = req.method().to_string();
    let path = req.uri().path().to_string();
    let route = req.extensions().get::<axum::extract::MatchedPath>().map_or_else(|| path.clone(), |m| m.as_str().to_string());
    INFLIGHT.fetch_add(1, Ordering::Relaxed);
    let going = Going; // counted out too when the caller hangs up first
    let resp = next.run(req).await;
    let (took, others) = (t.elapsed(), INFLIGHT.load(Ordering::Relaxed));
    drop(going);
    if took >= *LIMIT && !waits(&method, &route) {
        let size = axum::body::HttpBody::size_hint(resp.body()).exact().map_or("?".into(), |n| n.to_string());
        line(&format!("{method} {route}"), || format!("{method} {path} {} {}ms {size}B inflight={others}", resp.status().as_u16(), took.as_millis()));
    }
    resp
}

/// The sessions lock was held this long (every request waits behind it).
pub fn held(took: Duration, why: impl FnOnce() -> String) {
    if took >= *LIMIT / 2 {
        line("lock", || format!("lock sessions held {}ms: {}", took.as_millis(), why()));
    }
}

/// Writing a session's file took this long (the request that changed it waits, the others do not).
pub fn disk(took: Duration, what: impl FnOnce() -> String) {
    if took >= *LIMIT {
        line("disk", || format!("disk {}ms: {}", took.as_millis(), what()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_per_route_every_ten_seconds_and_the_rest_counted() {
        let (mut b, t) = (Book::default(), Instant::now());
        assert_eq!(b.say("GET /root", t), Some(0));
        for i in 1..=12 {
            assert_eq!(b.say("GET /root", t + Duration::from_millis(i * 100)), None);
        }
        assert_eq!(b.say("GET /session", t + Duration::from_secs(2)), Some(0), "another route has its own line");
        assert_eq!(b.say("GET /root", t + Duration::from_secs(10)), Some(12));
        assert_eq!(b.say("GET /root", t + Duration::from_secs(20)), Some(0));
    }

    #[test]
    fn a_request_that_waits_on_purpose_is_not_slow() {
        assert!(waits("POST", "/session/{id}/message"));
        assert!(waits("GET", "/event") && waits("GET", "/event/feed"));
        assert!(!waits("GET", "/session/{id}/message"));
        assert!(!waits("GET", "/root") && !waits("GET", "/session"));
    }
}
