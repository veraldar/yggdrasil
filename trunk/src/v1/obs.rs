//! The trunk's flow log (2026-12-02, after the ljoolq claim → install → approve day that no log
//! could replay): one event line per HTTP answer and per claim / sign-in / second-factor /
//! enrolment / root-link step, so a whole first-run can be read back in order.
//!
//! It rides the meter's event writer (`meter::event`: a bounded queue that never blocks, one file
//! a day `<BIFROST_OBS_DIR>/ap-events-YYYY-MM-DD.jsonl`, 64 MB/day cap, 14 days kept). Nothing is
//! written unless BIFROST_OBS_DIR is set — without it the trunk stays memory only, as before.
//!
//! Never in a line: bodies, query VALUES, cookies, tokens, tickets, codes, passwords, full IPs.
//! Paths outside the trunk's own namespace keep only their first two segments.

use serde_json::{json, Map, Value};

use crate::meter;

/// One flow event: `{ts, t, kind:"<name>", …fields}` (fields must already be safe to keep).
pub fn ev(kind: &str, fields: Value) {
    meter::event(kind, fields);
}

/// The /24 (/48) of a client address — what the audit keeps too.
pub fn net(ip: std::net::IpAddr) -> String {
    crate::v1::idp::limits::net_of(ip)
}

/// "Chrome · Android", "Firefox · Linux", "curl", "bifrost-net" … — the device's family, never the UA.
pub fn ua(ua: &str) -> String {
    if ua.is_empty() {
        return "-".into();
    }
    if ua.starts_with("bifrost-net") || ua.starts_with("yggdrasil") {
        return ua.split(['/', ' ']).next().unwrap_or("bifrost-net").chars().take(24).collect();
    }
    // an in-app browser keeps its own cookies (12-02: a phone paired in one context and opened
    // the tree in another): say so — Android WebView ("; wv)") and the Google app ("GSA/")
    let mut n = crate::v1::idp::session::ua_name(ua).0;
    if ua.contains("; wv)") {
        n.push_str(" · WebView");
    }
    if ua.contains(" GSA/") {
        n.push_str(" · Google app");
    }
    n
}

/// A path safe to keep: no query, no fragment; inside the trunk's namespace each segment is kept
/// when it is short and plain (`enr_…`, `dev_…`, asset names), anything else becomes `~`; outside
/// it (the door root's own app routes) only the first two segments are kept.
pub fn route(raw: &str, trunk_ns: bool) -> String {
    let p = raw.split(['?', '#']).next().unwrap_or("");
    let segs: Vec<&str> = p.split('/').skip(1).collect();
    let keep = |s: &str| {
        let plain = s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.');
        let known_id = ["enr_", "dev_", "rt_", "acc_", "pk_", "trk_"].iter().any(|k| s.starts_with(k));
        plain && (s.len() <= 24 || (known_id && s.len() <= 40))
    };
    let mut out = String::new();
    for (i, s) in segs.iter().enumerate() {
        if !trunk_ns && i >= 2 {
            out.push_str("/~");
            break;
        }
        out.push('/');
        out.push_str(if keep(s) { s } else { "~" });
    }
    if out.is_empty() {
        out.push('/');
    }
    out
}

/// The query's KEYS only (`?e,next`) — never a value.
pub fn query_keys(raw: &str) -> Option<String> {
    let q = raw.split_once('?')?.1.split('#').next()?;
    let keys: Vec<String> = q
        .split('&')
        .filter_map(|kv| kv.split('=').next())
        .filter(|k| !k.is_empty())
        .map(|k| k.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(16).collect::<String>())
        .take(6)
        .collect();
    (!keys.is_empty()).then(|| keys.join(","))
}

/// The short machine reason of a JSON error answer (`why`, plus `step_up`/`left`/`retry_after`):
/// these are the codes the pages turn into what the person sees. The human `error` text is kept
/// too (≤ 80 chars): the trunk writes it itself and it never echoes input.
pub fn answer_fields(body: &[u8], st: u16, into: &mut Map<String, Value>) {
    if st < 300 || body.is_empty() || body.len() > 4096 || body[0] != b'{' {
        return;
    }
    let Ok(Value::Object(o)) = serde_json::from_slice::<Value>(body) else { return };
    if let Some(w) = o.get("why").and_then(Value::as_str) {
        into.insert("why".into(), json!(w.chars().take(32).collect::<String>()));
    }
    if let Some(e) = o.get("error").and_then(Value::as_str) {
        into.insert("err".into(), json!(e.chars().take(80).collect::<String>()));
    }
    for k in ["step_up", "left", "retry_after", "reauth"] {
        if let Some(v) = o.get(k) {
            if v.is_boolean() || v.is_number() || v.as_str().is_some_and(|s| s.len() <= 16) {
                into.insert(k.into(), v.clone());
            }
        }
    }
}

/// POST /t/obs/ui `{ev, intent, name, page}` (the pages' beacon, origin-checked like every write):
/// one `ui` line. Only names from a short list, each field capped and reduced to plain characters —
/// the body is untrusted and the answer is always 204 (nothing to learn from it).
pub fn ui(body: &Value, ua_raw: &str, ip: std::net::IpAddr) -> crate::v1::http::Resp {
    const EVS: [&str; 2] = ["passkey.get_error", "passkey.create_error"];
    let plain = |k: &str, max: usize| -> String {
        body.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/' | '.'))
            .take(max)
            .collect()
    };
    let ev_name = plain("ev", 24);
    if EVS.contains(&ev_name.as_str()) {
        ev("ui", json!({ "ev": ev_name, "intent": plain("intent", 40), "name": plain("name", 32), "page": plain("page", 32), "ua": ua(ua_raw), "net": net(ip) }));
    }
    crate::v1::http::Resp::new(204, "text/plain", vec![])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_keep_no_secret() {
        assert_eq!(route("/t/roots/enroll/enr_NQH9qDZSkt4ss_9r/approve", true), "/t/roots/enroll/enr_NQH9qDZSkt4ss_9r/approve");
        assert_eq!(route("/claim?x=1#t=SECRETSECRETSECRETSECRETSECRET", true), "/claim");
        assert_eq!(route("/t/pair/redeem/v4.local.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", true), "/t/pair/redeem/~");
        assert_eq!(route("/api/artifact/ljoolq-claim-qr.png", false), "/api/artifact/~");
        assert_eq!(route("/", true), "/");
        assert_eq!(query_keys("/auth/root?e=enr_x&next=%2F#c=123456").as_deref(), Some("e,next"));
        assert_eq!(query_keys("/login"), None);
    }

    #[test]
    fn answer_fields_take_codes_only() {
        let mut m = Map::new();
        answer_fields(br#"{"error":"that code is not right","why":"code"}"#, 401, &mut m);
        assert_eq!(m.get("why"), Some(&json!("code")));
        let mut m = Map::new();
        answer_fields(br#"{"ok":true,"ticket":"secret"}"#, 200, &mut m);
        assert!(m.is_empty());
    }

    #[test]
    fn ua_family_only() {
        assert_eq!(ua("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"), "Firefox · Linux");
        assert_eq!(ua("bifrost-net/1.1.0 root"), "bifrost-net");
        assert_eq!(ua(""), "-");
        assert_eq!(
            ua("Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 GSA/15.1"),
            "Chrome · Android · WebView · Google app"
        );
    }
}
