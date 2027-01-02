//! The trunk's own pages (spec §5.3, C8): embedded HTML + CSS + vanilla JS in the live app look
//! (tokens.css + brand.css + Commit Mono, embedded from `frontend/trunk/`, `data-theme="utopia"`),
//! the §8 CSP, nothing third-party. M1: `/claim`, `/login`, `/account`, `/offline` and the
//! empty-trunk view of `/` (storyboard steps 1, 2a–2c, 3).

use std::sync::Arc;

use crate::v1::http::{Req, Resp};
use crate::v1::paseto::Why;
use crate::v1::server::{Incoming, State};

/// Every page name the trunk answers itself (never relayed). M3/M4 fill in the rest.
pub const PAGES: &[&str] = &["/login", "/claim", "/account", "/offline", "/devices", "/trunk", "/pair", "/add-root", "/auth/root", "/audit"];

pub fn is_page(p: &str) -> bool {
    PAGES.iter().any(|x| p == *x || p.strip_prefix(x).is_some_and(|r| r.starts_with('/')))
}

/// A browser navigation (a page), as opposed to an API or asset call.
pub fn wants_page(req: &Req) -> bool {
    matches!(req.method.as_str(), "GET" | "HEAD")
        && (req.header("sec-fetch-dest").is_some_and(|d| d == "document")
            || req.header("accept").is_some_and(|a| a.contains("text/html")))
}

const TOKENS_CSS: &[u8] = include_bytes!("../../../../frontend/trunk/tokens.css");
const BRAND_CSS: &[u8] = include_bytes!("../../../../frontend/trunk/brand.css");
const SHELL_CSS: &[u8] = include_bytes!("../../../../frontend/trunk/shell.css");
const SHELL_JS: &[u8] = include_bytes!("../../../../frontend/trunk/shell.js");
const MONO_400: &[u8] = include_bytes!("../../../../frontend/trunk/CommitMono-400-Regular.otf");
const MONO_700: &[u8] = include_bytes!("../../../../frontend/trunk/CommitMono-700-Regular.otf");

const DEVICES: &str = include_str!("../../../../frontend/trunk/devices.html");
const PERMISSIONS: &str = include_str!("../../../../frontend/trunk/permissions.html");
const PAIR: &str = include_str!("../../../../frontend/trunk/pair.html");
const AUDIT: &str = include_str!("../../../../frontend/trunk/audit.html");
const CLAIM: &str = include_str!("../../../../frontend/trunk/claim.html");
const CLAIMED: &str = include_str!("../../../../frontend/trunk/claimed.html");
const LOGIN: &str = include_str!("../../../../frontend/trunk/login.html");
const ACCOUNT: &str = include_str!("../../../../frontend/trunk/account.html");
const OFFLINE: &str = include_str!("../../../../frontend/trunk/offline.html");
const STARTING: &str = include_str!("../../../../frontend/trunk/starting.html");
const LOST: &str = include_str!("../../../../frontend/trunk/lost.html");
const EMPTY: &str = include_str!("../../../../frontend/trunk/empty.html");

/// `GET /t/s/<name>`
pub fn asset(name: &str) -> Resp {
    let (ctype, body): (&str, &[u8]) = match name {
        "tokens.css" => ("text/css; charset=utf-8", TOKENS_CSS),
        "brand.css" => ("text/css; charset=utf-8", BRAND_CSS),
        "shell.css" => ("text/css; charset=utf-8", SHELL_CSS),
        "shell.js" => ("text/javascript; charset=utf-8", SHELL_JS),
        "CommitMono-400-Regular.otf" => ("font/otf", MONO_400),
        "CommitMono-700-Regular.otf" => ("font/otf", MONO_700),
        _ => return Resp::text(404, "no such asset\n"),
    };
    Resp::new(200, ctype, body).header("Cache-Control", "public, max-age=3600")
}

/// Percent-encode for a query value (everything but unreserved and `/`).
pub fn url_enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

/// The whole document around a page body (`{{HOST}}` / `{{ORIGIN}}` filled in, escaped).
pub fn document(st: &State, page: &str, title: &str, body: &str) -> String {
    let body = body.replace("{{HOST}}", &esc(&st.cfg.host())).replace("{{ORIGIN}}", &esc(&st.cfg.origin()));
    format!(
        "<!doctype html>\n<html lang=\"en\" data-theme=\"utopia\">\n<head>\n<meta charset=\"utf-8\">\n\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n\
<meta name=\"referrer\" content=\"no-referrer\">\n<meta name=\"color-scheme\" content=\"light\">\n\
<title>{}</title>\n<link rel=\"stylesheet\" href=\"/t/s/tokens.css\">\n<link rel=\"stylesheet\" href=\"/t/s/brand.css\">\n\
<link rel=\"stylesheet\" href=\"/t/s/shell.css\">\n<script src=\"/t/s/shell.js\" defer></script>\n</head>\n\
<body class=\"oz\" data-page=\"{page}\">\n<main>\n{body}\n</main>\n</body>\n</html>\n",
        esc(title)
    )
}

fn html(st: &State, status: u16, page: &str, title: &str, body: &str) -> Resp {
    Resp::html(status, document(st, page, title, body))
}

/// "Your computer is starting…": the root is linked but its app does not answer yet (it starts with the link,
/// root.sh). The relay serves it in place of the root bridge's bare 502 for a person's page load — a 503 with
/// Retry-After, so the status stays honest — and its script asks every second and reloads the very same
/// address (a door fragment `#door=…` comes along) as soon as the app answers.
pub fn starting_page(st: &State) -> Resp {
    html(st, 503, "starting", "BIFROST · your computer is starting", STARTING).header("Retry-After", "2")
}

/// "Your computer is not answering": the root's link ended before one byte of its answer came back. The relay
/// serves it for a person's page load — the same 502 and Retry-After as before, and a script that asks, less and
/// less often and not while the page is hidden, until the computer answers, then loads the very same address.
/// In a frame the browser refuses it (`frame-ancestors 'none'`), so there it runs no script.
pub fn lost_page(st: &State, why: &str) -> Resp {
    html(st, 502, "lost", "BIFROST · computer offline", &LOST.replace("{{WHY}}", &esc(why))).header("Retry-After", "5")
}

/// The empty-trunk page, the offline page … for a signed-in device.
pub fn empty_trunk(st: &State) -> Resp {
    html(st, 200, "empty", "BIFROST · install a root", EMPTY)
}

fn route_page(st: &State, route: &str, access: Result<crate::v1::paseto::Claims, Why>) -> Resp {
    // a token that only needs a refresh still gets the page (its script refreshes)
    let signed_in = matches!(access, Ok(_) | Err(Why::Expired) | Err(Why::Region));
    let claimed = st.claimed();
    match route {
        "/claim" if claimed => html(st, 410, "claimed", "BIFROST · claimed", CLAIMED),
        "/claim" => html(st, 200, "claim", "BIFROST · claim this trunk", CLAIM),
        _ if !claimed => Resp::redirect("/claim"),
        "/login" if access.is_ok() => Resp::redirect("/"),
        "/login" => html(st, 200, "login", "BIFROST · sign in", LOGIN),
        "/account" if signed_in => html(st, 200, "account", "BIFROST · account", ACCOUNT),
        "/account" => Resp::redirect("/login?next=/account"),
        "/offline" if signed_in => html(st, 200, "offline", "BIFROST · offline", OFFLINE),
        "/offline" => Resp::redirect("/login"),
        "/trunk" if signed_in => html(st, 200, "trunk", "BIFROST · trunk", DEVICES),
        "/trunk" => Resp::redirect("/login?next=/trunk"),
        // read-only for a user branch; the trunk decides at the save, not this page
        "/trunk/permissions" if signed_in => html(st, 200, "permissions", "BIFROST · permissions", PERMISSIONS),
        "/trunk/permissions" => Resp::redirect("/login?next=/trunk/permissions"),
        "/devices" => Resp::redirect("/trunk"),
        // the phone's side of the QR: anyone with the fragment (minted by an admin)
        "/pair" if access.is_ok() => html(st, 200, "pair", "BIFROST · pair a phone", PAIR),
        "/pair" => html(st, 200, "pair", "BIFROST · pair a phone", PAIR),
        "/audit" if signed_in && access.as_ref().is_ok_and(|c| c.role == "admin") => html(st, 200, "audit", "BIFROST · audit", AUDIT),
        "/audit" if signed_in => Resp::redirect("/"),
        "/audit" => Resp::redirect("/login?next=/audit"),
        _ => Resp::text(404, "not here yet\n"),
    }
}

pub async fn page(st: Arc<State>, inc: Incoming) {
    let route = inc.req.route().trim_end_matches('/').to_string();
    let access = st.check_access(&inc.req, inc.ip);
    let r = route_page(&st, &route, access);
    inc.answer(r).await
}

pub fn offline_for(req: &Req) -> Resp {
    if wants_page(req) {
        Resp::redirect("/offline")
    } else {
        Resp::json(503, &serde_json::json!({ "error": "no door root online", "why": "offline" }))
    }
}

/// Signed in, no root yet: `/` is the empty-trunk page; other pages go to `/`; the rest is 503.
pub fn empty_trunk_for(st: &State, req: &Req, np: &str) -> Resp {
    if !wants_page(req) {
        return Resp::json(503, &serde_json::json!({ "error": "no root connected yet", "why": "no-roots" }));
    }
    if np != "/" {
        return Resp::redirect("/");
    }
    empty_trunk(st)
}

/// `GET /.well-known/acme-challenge/<token>` from `acme_webroot`; the name must match
/// `[A-Za-z0-9_-]{16,128}`, nothing else is served (§7, §10).
pub fn acme(st: &State, raw: &str) -> Resp {
    let tok = raw.strip_prefix("/.well-known/acme-challenge/").unwrap_or("");
    let ok = (16..=128).contains(&tok.len()) && tok.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !ok || st.cfg.acme_webroot.is_empty() {
        return Resp::text(404, "not here\n");
    }
    let root = st.cfg.acme_webroot.trim_end_matches('/');
    match std::fs::read(format!("{root}/.well-known/acme-challenge/{tok}")).or_else(|_| std::fs::read(format!("{root}/{tok}"))) {
        Ok(b) if b.len() <= 4096 => Resp::new(200, "text/plain", b),
        _ => Resp::text(404, "not here\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// C8: the embedded look is the shared source of truth (frontend/trunk/) — the app's copies
    /// (branch/styles, branch/fonts, branch/public/t/s) must equal it byte-for-byte. Change styles
    /// in BOTH or the tests fail (12-13: the old app→trunk one-way sync let the copies rot apart).
    #[test]
    fn frontend_trunk_matches_the_app() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        let app = format!("{root}/branch");
        for (file, embedded) in [
            ("styles/tokens.css", TOKENS_CSS),
            ("styles/brand.css", BRAND_CSS),
            ("fonts/CommitMono-400-Regular.otf", MONO_400),
            ("fonts/CommitMono-700-Regular.otf", MONO_700),
            ("public/t/s/tokens.css", TOKENS_CSS),
            ("public/t/s/brand.css", BRAND_CSS),
            ("public/t/s/shell.css", SHELL_CSS),
            ("public/t/s/shell.js", SHELL_JS),
            ("public/t/s/CommitMono-400-Regular.otf", MONO_400),
            ("public/t/s/CommitMono-700-Regular.otf", MONO_700),
        ] {
            let live = std::fs::read(format!("{app}/{file}")).unwrap();
            assert!(live == embedded, "{file} differs from frontend/trunk — change styles in frontend/trunk/ AND branch/ together (they are one source)");
        }
    }

    /// The CSP allows no inline script, no inline style, nothing from elsewhere.
    #[test]
    fn pages_have_no_inline_script_style_or_third_party() {
        for (name, body) in [("claim", CLAIM), ("claimed", CLAIMED), ("login", LOGIN), ("account", ACCOUNT), ("offline", OFFLINE), ("starting", STARTING), ("lost", LOST), ("empty", EMPTY), ("devices", DEVICES), ("permissions", PERMISSIONS), ("pair", PAIR), ("audit", AUDIT)] {
            let low = body.to_lowercase();
            assert!(!low.contains("<script"), "{name}: inline script");
            assert!(!low.contains("style="), "{name}: inline style");
            assert!(!low.contains("<style"), "{name}: inline style block");
            assert!(!low.contains(" on") || !regex_like_handler(&low), "{name}: inline event handler");
            assert!(!low.contains("http://") && !low.contains("https://"), "{name}: an absolute URL (third party?)");
        }
        let js = std::str::from_utf8(SHELL_JS).unwrap();
        assert!(!js.contains("http://") && !js.contains("https://"), "shell.js: an absolute URL");
        assert!(!js.contains("innerHTML") && !js.contains("eval("), "shell.js builds DOM nodes, never strings");
        let css = std::str::from_utf8(SHELL_CSS).unwrap();
        assert!(!css.contains("http://") && !css.contains("https://") && !css.contains("@import"), "shell.css: nothing from elsewhere");
    }

    fn regex_like_handler(s: &str) -> bool {
        ["onclick=", "onload=", "onsubmit=", "oninput=", "onchange=", "onerror="].iter().any(|h| s.contains(h))
    }

    #[test]
    fn is_page_and_escape() {
        assert!(is_page("/login") && is_page("/claim") && is_page("/auth/root") && is_page("/trunk") && is_page("/devices") && !is_page("/loginx") && !is_page("/"));
        assert_eq!(esc("<a href=\"x\">&'"), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
    }

    #[test]
    fn trunk_route_and_devices_redirect() {
        let (st, dir) = crate::v1::idp::session::tests::test_state(false);
        st.db.meta_set("claimed_at", "1").unwrap();
        fn loc(r: &Resp) -> Option<&str> {
            r.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("location")).map(|(_, v)| v.as_str())
        }

        // Signed out: /trunk -> 302 /login?next=/trunk; /devices -> 302 /trunk
        let r_out = route_page(&st, "/trunk", Err(Why::Missing));
        assert_eq!(r_out.status, 302);
        assert_eq!(loc(&r_out), Some("/login?next=/trunk"));
        let r_dev_out = route_page(&st, "/devices", Err(Why::Missing));
        assert_eq!(r_dev_out.status, 302);
        assert_eq!(loc(&r_dev_out), Some("/trunk"));

        // Signed in (expired token still gets the page so shell.js can refresh): /trunk -> 200; /devices -> 302 /trunk
        let r_in = route_page(&st, "/trunk", Err(Why::Expired));
        assert_eq!(r_in.status, 200);
        let html_body = std::str::from_utf8(&r_in.body).unwrap();
        assert!(html_body.contains("data-page=\"trunk\""));
        assert!(html_body.contains("BIFROST · trunk"));
        let r_dev_in = route_page(&st, "/devices", Err(Why::Expired));
        assert_eq!(r_dev_in.status, 302);
        assert_eq!(loc(&r_dev_in), Some("/trunk"));

        std::fs::remove_dir_all(dir).unwrap();
    }
}
