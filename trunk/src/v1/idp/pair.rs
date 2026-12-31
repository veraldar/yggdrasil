//! Phone pairing by single-use QR (spec §4.1 item 7, §5.4, §5.6 F5, §6 `pair_tokens`, §7 `/t/pair/*`,
//! §13 B2–B5, storyboard step 6B).
//!
//! One QR pairs one phone: `bfnp-` + 16 B in the fragment `/pair#v=2&t=…` (never in logs/history).
//! Consumed atomically on first redeem; second scan → 410 `used` (kept 1 h). Regenerate burns the
//! previous token and mints a fresh one; close burns it; auto-refreshes every 300 s while open.

use std::net::IpAddr;

use rusqlite::{params, OptionalExtension};
use serde_json::json;

use super::audit::Entry;
use super::devices::clean_device_name;
use super::limits::{self, Kind};
use super::qr;
use super::session::{self, Who};
use crate::v1::crypto::{new_id, secret, sha256_hex};
use crate::v1::db::now_ms;
use crate::v1::http::Resp;
use crate::v1::server::State;

struct Minted {
    id: String,
    url: String,
    /// the fragment token itself (`bfnp-`…), for rigs (the page never needs it: the QR is the url)
    token: String,
    qr_svg: String,
    expires_in: i64,
    role: String,
}

fn mint_row(st: &State, account: &str, minted_by: &str, role: &str, ip: Option<IpAddr>) -> Result<Minted, String> {
    mint_row_with(st, account, minted_by, role, "qr", st.idp.t.pair_ttl_ms, "pair.qr_mint", ip)
}

fn mint_row_with(
    st: &State,
    account: &str,
    minted_by: &str,
    role: &str,
    id_prefix: &str,
    ttl: i64,
    audit_action: &str,
    ip: Option<IpAddr>,
) -> Result<Minted, String> {
    let now = now_ms();
    let id = new_id(id_prefix);
    let raw = secret("bfnp-", 16);
    let hash = sha256_hex(raw.as_bytes());
    st.db.with(|c| {
        c.execute(
            "INSERT INTO pair_tokens (id, hash, minted_by_device, account_id, role, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, hash, minted_by, account, role, now, now + ttl],
        )
        .map(|_| ())
    })?;
    let url = format!("{}/pair#v=2&t={raw}", st.cfg.origin());
    let qr_svg = qr::svg(&url);
    let mut e = Entry::new(audit_action)
        .account(account)
        .target("pair_token", &id)
        .detail(json!({ "role": role, "ttl_s": ttl / 1000 }));
    if minted_by != "console" {
        e = e.device(minted_by);
    }
    if let Some(ip) = ip {
        e = e.ip(ip);
    }
    super::audit(st, e);
    Ok(Minted { id, url, token: raw, qr_svg, expires_in: ttl / 1000, role: role.to_string() })
}

fn burn_row(st: &State, id: &str, account: Option<&str>, by_device: Option<&str>, why: &str, ip: Option<IpAddr>) -> bool {
    let now = now_ms();
    let n = st
        .db
        .with(|c| {
            c.execute(
                "UPDATE pair_tokens SET burned_at = ?1, burn_why = ?2 WHERE id = ?3 AND consumed_at IS NULL AND burned_at IS NULL",
                params![now, why, id],
            )
        })
        .unwrap_or(0);
    if n > 0 {
        let mut e = Entry::new("pair.qr_burn").target("pair_token", id).detail(json!({ "why": why }));
        if let Some(a) = account {
            e = e.account(a);
        }
        if let Some(d) = by_device {
            e = e.device(d);
        }
        if let Some(ip) = ip {
            e = e.ip(ip);
        }
        super::audit(st, e);
    }
    n > 0
}

fn require_admin_fresh(st: &State, who: &Who) -> Result<(), Resp> {
    if who.role != "admin" {
        return Err(Resp::json(403, &json!({ "error": "admin only", "why": "role" })));
    }
    if !who.fresh(st) {
        return Err(session::step_up_needed());
    }
    Ok(())
}

/// POST /t/pair/qr — admin + fresh step-up. Always mints a `member` QR.
pub fn mint_http(st: &State, who: &Who, ip: IpAddr) -> Resp {
    if let Err(r) = require_admin_fresh(st, who) {
        return r;
    }
    match mint_row(st, &who.account, &who.did, "member", Some(ip)) {
        Ok(m) => Resp::json(200, &json!({ "id": m.id, "url": m.url, "token": m.token, "qr_svg": m.qr_svg, "expires_in": m.expires_in, "role": m.role })),
        Err(e) => Resp::json(500, &json!({ "error": e })),
    }
}

/// POST /t/pair/handoff — signed-in owner (admin) on the desktop door handing off to a phone.
/// Short-lived (120 s), single-use, always `member` (never grants admin powers or root approval);
/// replaces any earlier unconsumed door hand-off token minted by the same device.
pub fn mint_handoff(st: &State, who: &Who, ip: IpAddr) -> Resp {
    if who.role != "admin" {
        return Resp::json(403, &json!({ "error": "admin only", "why": "role" }));
    }
    // At most one live door hand-off token per desktop device at a time.
    let prior: Vec<String> = st
        .db
        .with(|c| {
            let mut stmt = c.prepare(
                "SELECT id FROM pair_tokens
                 WHERE minted_by_device = ?1 AND id LIKE 'hd_%' AND consumed_at IS NULL AND burned_at IS NULL",
            )?;
            let ids = stmt.query_map([&who.did], |r| r.get::<_, String>(0))?.filter_map(Result::ok).collect();
            Ok(ids)
        })
        .unwrap_or_default();
    for old_id in prior {
        burn_row(st, &old_id, Some(&who.account), Some(&who.did), "replaced", Some(ip));
    }
    match mint_row_with(st, &who.account, &who.did, "member", "hd", st.idp.t.handoff_ttl_ms, "pair.handoff_mint", Some(ip)) {
        Ok(m) => Resp::json(200, &json!({ "id": m.id, "url": m.url, "token": m.token, "qr_svg": m.qr_svg, "expires_in": m.expires_in, "role": m.role })),
        Err(e) => Resp::json(500, &json!({ "error": e })),
    }
}

/// POST /t/pair/qr/:id/regenerate — admin + fresh step-up. Burns the old QR and mints a fresh one.
pub fn regenerate(st: &State, who: &Who, old_id: &str, ip: IpAddr) -> Resp {
    if let Err(r) = require_admin_fresh(st, who) {
        return r;
    }
    burn_row(st, old_id, Some(&who.account), Some(&who.did), "regenerated", Some(ip));
    match mint_row(st, &who.account, &who.did, "member", Some(ip)) {
        Ok(m) => Resp::json(200, &json!({ "id": m.id, "url": m.url, "token": m.token, "qr_svg": m.qr_svg, "expires_in": m.expires_in, "role": m.role })),
        Err(e) => Resp::json(500, &json!({ "error": e })),
    }
}

/// DELETE /t/pair/qr/:id — admin. Burns an open QR when the dialog closes.
pub fn close(st: &State, who: &Who, id: &str, ip: IpAddr) -> Resp {
    if who.role != "admin" {
        return Resp::json(403, &json!({ "error": "admin only", "why": "role" }));
    }
    let burned = burn_row(st, id, Some(&who.account), Some(&who.did), "closed", Some(ip));
    Resp::json(200, &json!({ "ok": true, "burned": burned }))
}

/// GET /t/pair/qr/:id — admin. Status for the dialog: waiting / joined <name> · member / burned / expired.
pub fn status(st: &State, who: &Who, id: &str) -> Resp {
    if who.role != "admin" {
        return Resp::json(403, &json!({ "error": "admin only", "why": "role" }));
    }
    let row: Option<(String, i64, Option<i64>, Option<String>, Option<i64>, Option<String>)> = st
        .db
        .with(|c| {
            c.query_row(
                "SELECT role, expires_at, consumed_at, consumed_by_device, burned_at, burn_why
                 FROM pair_tokens WHERE id = ?1 AND account_id = ?2",
                params![id, who.account],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .optional()
        })
        .ok()
        .flatten();
    let Some((role, expires_at, consumed_at, consumed_by, burned_at, burn_why)) = row else {
        return Resp::json(404, &json!({ "error": "no such QR" }));
    };
    if consumed_at.is_some() {
        let dev_id = consumed_by.unwrap_or_default();
        let dev_name: String = st
            .db
            .with(|c| c.query_row("SELECT name FROM devices WHERE id = ?1", [&dev_id], |r| r.get(0)).optional())
            .ok()
            .flatten()
            .unwrap_or_else(|| "phone".into());
        return Resp::json(200, &json!({ "status": "joined", "device_id": dev_id, "device_name": dev_name, "role": role }));
    }
    if burned_at.is_some() {
        return Resp::json(200, &json!({ "status": "burned", "why": burn_why.unwrap_or_else(|| "closed".into()) }));
    }
    let now = now_ms();
    if expires_at <= now {
        return Resp::json(200, &json!({ "status": "expired", "expires_in": 0 }));
    }
    Resp::json(200, &json!({ "status": "waiting", "expires_in": (expires_at - now) / 1000 }))
}

/// POST /t/pair/redeem `{token, name?}` — phone redeeming a pairing or door hand-off QR.
/// Second scan → 410 `used`; burned → 410 `burned`; expired → 410 `expired`.
/// If the scanning phone already carries a valid session for the same account, the single-use
/// token is still consumed, its existing device/role (e.g. admin) is kept intact, and no
/// duplicate device is created.
pub fn redeem(st: &State, token: &str, name: Option<&str>, existing: Option<&Who>, ip: IpAddr, ua: &str) -> Resp {
    if !st.claimed() {
        return Resp::json(409, &json!({ "error": "this trunk is not claimed yet", "why": "unclaimed" }));
    }
    if st.lockdown() {
        return Resp::json(403, &json!({ "error": "sign-in is locked down — `trunk-ctl unlock` on the server", "why": "lockdown" }));
    }
    let now = now_ms();
    let nk = limits::net_key(ip);
    if let Some(s) = limits::locked(&st.db, &nk, now) {
        return Resp::json(429, &json!({ "error": "too many attempts — wait and try again", "why": "locked", "retry_after": s }))
            .header("Retry-After", &s.to_string());
    }
    let token = token.trim();
    if !token.starts_with("bfnp-") || token.len() < 20 {
        limits::fail(&st.db, &nk, Kind::Net, &st.idp.t, now);
        return Resp::json(400, &json!({ "error": "this QR is not valid", "why": "invalid" }));
    }
    let hash = sha256_hex(token.as_bytes());
    let row: Option<(String, String, String, String, i64, Option<i64>, Option<i64>)> = st
        .db
        .with(|c| {
            c.query_row(
                "SELECT id, account_id, minted_by_device, role, expires_at, consumed_at, burned_at
                 FROM pair_tokens WHERE hash = ?1",
                [&hash],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .optional()
        })
        .ok()
        .flatten();
    let Some((id, account, minted_by, role, expires_at, consumed_at, burned_at)) = row else {
        limits::fail(&st.db, &nk, Kind::Net, &st.idp.t, now);
        super::audit(st, Entry::new("pair.qr_redeem_fail").ip(ip).detail(json!({ "why": "unknown" })));
        return Resp::json(410, &json!({ "error": "this QR is not valid or has expired", "why": "expired" }));
    };
    if consumed_at.is_some() {
        super::audit(st, Entry::new("pair.qr_redeem_fail").account(&account).ip(ip).target("pair_token", &id).detail(json!({ "why": "used" })));
        return Resp::json(410, &json!({ "error": "this QR was already used — ask for a new one", "why": "used" }));
    }
    if burned_at.is_some() {
        super::audit(st, Entry::new("pair.qr_redeem_fail").account(&account).ip(ip).target("pair_token", &id).detail(json!({ "why": "burned" })));
        return Resp::json(410, &json!({ "error": "this QR was cancelled — scan the new one", "why": "burned" }));
    }
    if expires_at <= now {
        super::audit(st, Entry::new("pair.qr_redeem_fail").account(&account).ip(ip).target("pair_token", &id).detail(json!({ "why": "expired" })));
        return Resp::json(410, &json!({ "error": "this QR expired — ask for a new one", "why": "expired" }));
    }
    // Already signed in on this trunk for the same account: consume the single-use token without
    // downgrading the device's role or creating a duplicate device.
    if let Some(who) = existing.filter(|w| w.account == account) {
        let won = st
            .db
            .with(|c| {
                c.execute(
                    "UPDATE pair_tokens SET consumed_at = ?1, consumed_by_device = ?2
                     WHERE id = ?3 AND consumed_at IS NULL AND burned_at IS NULL AND expires_at > ?1",
                    params![now, who.did, id],
                )
            })
            .unwrap_or(0)
            == 1;
        if !won {
            return Resp::json(410, &json!({ "error": "this QR was already used", "why": "used" }));
        }
        super::audit(
            st,
            Entry::new("pair.qr_redeem")
                .account(&account)
                .device(&who.did)
                .ip(ip)
                .target("pair_token", &id)
                .detail(json!({ "minted_by": minted_by, "role": who.role, "name": who.name, "existing": true })),
        );
        return Resp::json(
            200,
            &json!({
                "ok": true,
                "already_signed_in": true,
                "device": { "id": who.did, "name": who.name, "role": who.role },
                "next": crate::v1::relay::landing(st)
            }),
        );
    }
    // §8 Roles: a QR-paired phone did not do 2FA on this device (`two_fa = false`)
    let did = match session::create_device(st, &account, &role, "qr", ip, ua, false) {
        Ok(d) => d,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    if let Some(custom) = name.and_then(clean_device_name) {
        let _ = st.db.with(|c| c.execute("UPDATE devices SET name = ?1 WHERE id = ?2", params![custom, did]));
    }
    // Atomic single-use consume: if another scan beat us, revoke the just-created device and return 410 `used`
    let won = st
        .db
        .with(|c| {
            c.execute(
                "UPDATE pair_tokens SET consumed_at = ?1, consumed_by_device = ?2
                 WHERE id = ?3 AND consumed_at IS NULL AND burned_at IS NULL AND expires_at > ?1",
                params![now, did, id],
            )
        })
        .unwrap_or(0)
        == 1;
    if !won {
        let _ = st.db.with(|c| c.execute("DELETE FROM devices WHERE id = ?1", [&did]));
        return Resp::json(410, &json!({ "error": "this QR was already used", "why": "used" }));
    }
    let dev_name: String = st
        .db
        .with(|c| c.query_row("SELECT name FROM devices WHERE id = ?1", [&did], |r| r.get(0)).optional())
        .ok()
        .flatten()
        .unwrap_or_else(|| "phone".into());
    super::audit(
        st,
        Entry::new("pair.qr_redeem")
            .account(&account)
            .device(&did)
            .ip(ip)
            .target("pair_token", &id)
            .detail(json!({ "minted_by": minted_by, "role": role, "name": dev_name })),
    );
    if role != "admin" {
        let _ = st.db.with(|c| crate::v1::roles::changed(c));
        st.relay.push_roles_if_live();
    }
    match session::issue(st, &did, ip) {
        Ok(i) => session::set_cookies(
            st,
            // the phone lands where a fresh sign-in lands: the door (its tree door, S8), or /offline
            Resp::json(200, &json!({ "ok": true, "device": { "id": did, "name": dev_name, "role": role }, "next": crate::v1::relay::landing(st) })),
            &i,
        ),
        Err(e) => Resp::json(500, &json!({ "error": e })),
    }
}

/// Keep "used" (and burned/expired) rows for 1 h (B2) so a second scan answers 410 `used`, then prune.
pub fn prune(st: &State, now: i64) {
    let cut = now - st.idp.t.pair_used_keep_ms;
    let _ = st.db.with(|c| {
        c.execute(
            "DELETE FROM pair_tokens WHERE (consumed_at IS NOT NULL AND consumed_at < ?1)
             OR (burned_at IS NOT NULL AND burned_at < ?1)
             OR (consumed_at IS NULL AND burned_at IS NULL AND expires_at < ?1)",
            [cut],
        )
    });
}

/// Console `trunk-ctl devices pair-qr [--role member|admin]`.
pub fn console_mint_qr(st: &State, role: &str) -> Result<String, String> {
    if !st.claimed() {
        return Err("trunk is not claimed yet".into());
    }
    if !matches!(role, "member" | "admin") {
        return Err("role must be member or admin".into());
    }
    let account: String = st
        .db
        .with(|c| c.query_row("SELECT id FROM accounts LIMIT 1", [], |r| r.get(0)).optional())
        .map_err(|e| e.to_string())?
        .ok_or("no account found")?;
    let m = mint_row(st, &account, "console", role, None)?;
    Ok(json!({ "id": m.id, "url": m.url, "role": m.role, "expires_in": m.expires_in }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v1::idp::session::tests::test_state;
    use serde_json::Value;

    const PHONE_UA: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36";

    fn body(r: &Resp) -> Value {
        serde_json::from_slice(&r.body).unwrap_or(Value::Null)
    }

    fn set_cookie(r: &Resp, name: &str) -> Option<String> {
        r.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("set-cookie"))
            .filter_map(|(_, v)| v.split(';').next())
            .filter_map(|kv| kv.split_once('='))
            .find(|(k, _)| *k == name)
            .map(|(_, v)| v.to_string())
            .filter(|v| !v.is_empty())
    }

    fn setup_claimed(fast: bool) -> (State, std::path::PathBuf, String, Who) {
        let (st, dir) = test_state(fast);
        let ip: IpAddr = "203.0.113.5".parse().unwrap();
        st.db
            .with(|c| c.execute("INSERT INTO accounts (id, email, pw_hash, role, created_at) VALUES ('acc_o', 'o@example.org', 'x', 'admin', 0)", []))
            .unwrap();
        st.db.meta_set("claimed_at", "1").unwrap();
        let did = session::create_device(&st, "acc_o", "admin", "claim", ip, "Mozilla/5.0 Firefox/130 Linux", true).unwrap();
        let issued = session::issue(&st, &did, ip).unwrap();
        let req = crate::v1::http::parse_head(format!("GET /t/me HTTP/1.1\r\nCookie: bifrost_device={}\r\n\r\n", issued.access).as_bytes()).unwrap();
        let claims = st.check_access(&req, ip).unwrap();
        let who = session::who_claims(&st, &claims).unwrap();
        (st, dir, did, who)
    }

    #[test]
    fn handoff_mint_redeem_single_use_and_no_escalation() {
        let (st, dir, _admin_did, admin) = setup_claimed(false);
        let ip: IpAddr = "203.0.113.5".parse().unwrap();

        // Admin mints a door hand-off token: short expiry (120 s), hd_ id, role = member
        let m = mint_handoff(&st, &admin, ip);
        assert_eq!(m.status, 200, "{}", body(&m));
        let mb = body(&m);
        let id = mb["id"].as_str().unwrap();
        let tok = mb["token"].as_str().unwrap();
        assert!(id.starts_with("hd_"), "id={id}");
        assert!(tok.starts_with("bfnp-"), "tok={tok}");
        assert_eq!(mb["role"], "member");
        assert_eq!(mb["expires_in"], 120);

        // Fresh phone (no session on this trunk) redeems → 200, cookies set, member role
        let r1 = redeem(&st, tok, None, None, ip, PHONE_UA);
        assert_eq!(r1.status, 200, "{}", body(&r1));
        let r1b = body(&r1);
        assert_eq!(r1b["ok"], true);
        assert_eq!(r1b["device"]["role"], "member");
        assert!(r1b.get("already_signed_in").is_none());
        let access = set_cookie(&r1, session::ACCESS_COOKIE).expect("access cookie");
        assert!(set_cookie(&r1, session::REFRESH_COOKIE).is_some(), "refresh cookie");

        // Second scan of the same token → 410 used, no cookies
        let r2 = redeem(&st, tok, None, None, ip, PHONE_UA);
        assert_eq!(r2.status, 410, "{}", body(&r2));
        assert_eq!(body(&r2)["why"], "used");
        assert!(set_cookie(&r2, session::ACCESS_COOKIE).is_none());

        // The redeemed member phone CANNOT mint another hand-off token or approve a root (no escalation)
        let req = crate::v1::http::parse_head(format!("GET /t/me HTTP/1.1\r\nCookie: bifrost_device={access}\r\n\r\n").as_bytes()).unwrap();
        let mc = st.check_access(&req, ip).unwrap();
        let member = session::who_claims(&st, &mc).unwrap();
        assert_eq!(member.role, "member");
        let mm = mint_handoff(&st, &member, ip);
        assert_eq!(mm.status, 403, "{}", body(&mm));
        assert_eq!(body(&mm)["why"], "role");
        let af = crate::v1::roots::admin_fresh(&st, &mc);
        assert!(af.is_err());
        assert_eq!(af.unwrap_err().status, 403);

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn handoff_existing_admin_session_preserved_and_token_consumed() {
        let (st, dir, _desktop_did, desktop_admin) = setup_claimed(false);
        let ip: IpAddr = "203.0.113.5".parse().unwrap();

        // Phone already signed in as admin on this trunk
        let phone_did = session::create_device(&st, "acc_o", "admin", "login", ip, PHONE_UA, true).unwrap();
        let phone_issued = session::issue(&st, &phone_did, ip).unwrap();
        let req = crate::v1::http::parse_head(format!("GET /t/me HTTP/1.1\r\nCookie: bifrost_device={}\r\n\r\n", phone_issued.access).as_bytes()).unwrap();
        let phone_who = session::who_claims(&st, &st.check_access(&req, ip).unwrap()).unwrap();

        let dev_count_before: i64 = st.db.with(|c| c.query_row("SELECT COUNT(*) FROM devices", [], |r| r.get(0))).unwrap();

        let m = mint_handoff(&st, &desktop_admin, ip);
        assert_eq!(m.status, 200);
        let tok = body(&m)["token"].as_str().unwrap().to_string();

        let r1 = redeem(&st, &tok, None, Some(&phone_who), ip, PHONE_UA);
        assert_eq!(r1.status, 200, "{}", body(&r1));
        let r1b = body(&r1);
        assert_eq!(r1b["ok"], true);
        assert_eq!(r1b["already_signed_in"], true);
        assert_eq!(r1b["device"]["id"], phone_did);
        assert_eq!(r1b["device"]["role"], "admin");
        assert!(set_cookie(&r1, session::ACCESS_COOKIE).is_none(), "existing cookies must not be overwritten");

        let dev_count_after: i64 = st.db.with(|c| c.query_row("SELECT COUNT(*) FROM devices", [], |r| r.get(0))).unwrap();
        assert_eq!(dev_count_before, dev_count_after, "no duplicate device created");

        // Token is still consumed (single-use): a second scan fails with 410 used
        let r2 = redeem(&st, &tok, None, None, ip, PHONE_UA);
        assert_eq!(r2.status, 410);
        assert_eq!(body(&r2)["why"], "used");

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn handoff_replace_close_expire_and_unclaimed() {
        let (st, dir, _admin_did, admin) = setup_claimed(false);
        let ip: IpAddr = "203.0.113.5".parse().unwrap();

        // Minting a second hand-off on the same device burns the first
        let m1 = body(&mint_handoff(&st, &admin, ip));
        let m2 = body(&mint_handoff(&st, &admin, ip));
        let r_old = redeem(&st, m1["token"].as_str().unwrap(), None, None, ip, PHONE_UA);
        assert_eq!(r_old.status, 410);
        assert_eq!(body(&r_old)["why"], "burned");

        // Closing burns m2
        let cl = close(&st, &admin, m2["id"].as_str().unwrap(), ip);
        assert_eq!(cl.status, 200);
        assert_eq!(body(&cl)["burned"], true);
        let r_closed = redeem(&st, m2["token"].as_str().unwrap(), None, None, ip, PHONE_UA);
        assert_eq!(r_closed.status, 410);
        assert_eq!(body(&r_closed)["why"], "burned");

        // Expired token → 410 expired
        let m3 = body(&mint_handoff(&st, &admin, ip));
        st.db.with(|c| c.execute("UPDATE pair_tokens SET expires_at = created_at - 1 WHERE id = ?1", [m3["id"].as_str().unwrap()])).unwrap();
        let r_exp = redeem(&st, m3["token"].as_str().unwrap(), None, None, ip, PHONE_UA);
        assert_eq!(r_exp.status, 410);
        assert_eq!(body(&r_exp)["why"], "expired");

        std::fs::remove_dir_all(dir).unwrap();

        // Unclaimed trunk refuses redeem with 409 unclaimed (first-claim security untouched)
        let (st2, dir2) = test_state(false);
        let r_unclaimed = redeem(&st2, "bfnp-0123456789abcdef0123456789", None, None, ip, PHONE_UA);
        assert_eq!(r_unclaimed.status, 409);
        assert_eq!(body(&r_unclaimed)["why"], "unclaimed");
        std::fs::remove_dir_all(dir2).unwrap();
    }
}
