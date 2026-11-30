//! Passkeys (spec §4.1 item 2, §5.6 F2, §8 "Passkeys"): WebAuthn L2 through `webauthn-rs`.
//!
//! RP ID = `rp_id` (e.g. `veraldar.org`), accepted origins = public_url, each extra name and
//! `origins` — exact matches, so a passkey made on `ljoolq.veraldar.org` still works on
//! `ap.veraldar.org` after the move. User verification is required (a passkey is both factors).
//!
//!   enrol    admin device + fresh: POST /t/account/passkeys/begin → /finish
//!   claim    (v1.1 M1) the approved claim ticket: POST /t/claim/passkey/begin → /finish — the
//!            account, its passkey and its codes in one transaction
//!   recover  (v1.1 M3) the console's one-time link: POST /t/auth/recover/passkey/begin → /finish
//!   remove   admin device + fresh: DELETE /t/account/passkeys/:id
//!   use      POST /t/auth/passkey/begin → /finish, `intent`:
//!              login    passwordless sign-in → a new admin device (the admin's own passkey on it)
//!              step-up  a signed-in device becomes fresh (600 s)
//!              mfa      the second factor after a password or OAuth first factor
//!
//! Each ceremony is one-use and short-lived (`auth_challenges`); the sign counter is checked
//! (`webauthn-rs` refuses a counter that did not move forward, the cloned-authenticator signal) and
//! stored after every use. Failures count toward the account's second-factor lockout (5 → 15 min)
//! and the network's.

use std::net::IpAddr;

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use webauthn_rs::prelude::*;

use super::audit::Entry;
use super::challenge::{self, Kind as CKind, PutErr};
use super::limits::{self, Kind as LKind};
use super::session::{self, Who};
use super::{account, claim};
use crate::v1::crypto::{b64u, new_id, sha256, sha256_hex};
use crate::v1::db::now_ms;
use crate::v1::http::Resp;
use crate::v1::server::State;

pub const MAX_PER_ACCOUNT: i64 = 16;

/// The relying party for this trunk's config.
pub fn webauthn(st: &State) -> Result<Webauthn, String> {
    let origins = st.cfg.passkey_origins();
    let urls: Vec<Url> = origins.iter().map(|o| Url::parse(o).map_err(|e| format!("origin {o}: {e}"))).collect::<Result<_, _>>()?;
    let rp = st.cfg.rp_id();
    let first = urls.first().ok_or("no origin")?;
    let mut b = WebauthnBuilder::new(&rp, first)
        .map_err(|e| format!("webauthn: rp_id {rp} / {first}: {e}"))?
        .rp_name("BIFROST")
        .timeout(std::time::Duration::from_millis(st.idp.t.passkey_ttl_ms as u64));
    for u in &urls[1..] {
        b = b.append_allowed_origin(u);
    }
    b.build().map_err(|e| format!("webauthn: {e}"))
}

/// The account's WebAuthn user handle (stable, opaque: derived from the account id).
pub fn user_uuid(account: &str) -> Uuid {
    let h = sha256(format!("ygg-trunk-v1/webauthn-user\0{account}").as_bytes());
    Uuid::from_slice(&h[..16]).expect("16 bytes")
}

/// (row id, the stored credential)
fn rows(st: &State, account: &str) -> Vec<(String, Passkey)> {
    st.db
        .with(|c| {
            let mut s = c.prepare("SELECT id, public_key FROM passkeys WHERE account_id = ?1 ORDER BY created_at")?;
            let v = s.query_map([account], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(id, blob)| serde_json::from_slice::<Passkey>(&blob).ok().map(|p| (id, p)))
        .collect()
}

pub fn count(st: &State, account: &str) -> i64 {
    st.db.with(|c| c.query_row("SELECT count(*) FROM passkeys WHERE account_id = ?1", [account], |r| r.get(0))).unwrap_or(0)
}

/// `[{id, name, created_at, last_used, sign_count, backed_up}]` (no key material). `backed_up`:
/// true = syncs to the owner's devices, false = this device only, null = not known yet (a passkey
/// from before v1.1, until its next sign-in).
pub fn list(st: &State, account: &str) -> Vec<Value> {
    st.db
        .with(|c| {
            let mut s = c.prepare("SELECT id, name, created_at, last_used, sign_count, backed_up FROM passkeys WHERE account_id = ?1 ORDER BY created_at")?;
            let v = s
                .query_map([account], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?, "name": r.get::<_, Option<String>>(1)?, "created_at": r.get::<_, i64>(2)?,
                        "last_used": r.get::<_, Option<i64>>(3)?, "sign_count": r.get::<_, i64>(4)?,
                        "backed_up": r.get::<_, Option<i64>>(5)?.map(|b| b != 0),
                    }))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .unwrap_or_default()
}

/// The one account (v1) a passwordless sign-in is for.
fn sole_account(st: &State) -> Option<String> {
    account::sole_account(st)
}

/// The account has no passkey that syncs and no password: "This passkey lives only on this device.
/// Add a second way in." (v1.1 M4; a passkey not known yet — `backed_up` NULL — warns nobody).
pub fn single_device_warning(st: &State, account: &str) -> bool {
    let m = account::methods(st, account);
    if m.password || m.passkeys == 0 {
        return false;
    }
    let (synced, unknown): (i64, i64) = st
        .db
        .with(|c| {
            c.query_row(
                "SELECT count(*) FILTER (WHERE backed_up = 1), count(*) FILTER (WHERE backed_up IS NULL) FROM passkeys WHERE account_id = ?1",
                [account],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
        })
        .unwrap_or((0, 0));
    synced == 0 && unknown == 0
}

/// Every registration begin (account, claim, recover): the library's options, with a discoverable
/// credential preferred (v1.1 M4 — webauthn-rs sends `residentKey: "discouraged"`, and Google
/// Password Manager then makes a device-bound passkey). `requireResidentKey` stays false, so
/// security keys still work; user verification stays required.
pub fn start_registration(wa: &Webauthn, account: &str, user: &str, display: &str, exclude: Vec<CredentialID>) -> Result<(CreationChallengeResponse, PasskeyRegistration), String> {
    let (mut ccr, reg) = wa.start_passkey_registration(user_uuid(account), user, display, Some(exclude)).map_err(|e| format!("webauthn: {e}"))?;
    let sel = ccr.public_key.authenticator_selection.get_or_insert_with(Default::default);
    // ResidentKeyRequirement is not re-exported by webauthn-rs: named through the field's own type
    sel.resident_key = Some(serde_json::from_value(json!("preferred")).map_err(|e| format!("residentKey: {e}"))?);
    sel.require_resident_key = false;
    Ok((ccr, reg))
}

/// The backup flags a new credential reported: (backup eligible, backed up).
pub fn backup_flags(pk: &Passkey) -> (bool, bool) {
    let c: Credential = pk.clone().into();
    (c.backup_eligible, c.backup_state)
}

/// Inside the caller's transaction: a new passkey row (with its backup flags).
pub fn insert_tx(tx: &rusqlite::Transaction, id: &str, account: &str, pk: &Passkey, name: &str, now: i64) -> rusqlite::Result<()> {
    let blob = serde_json::to_vec(pk).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
    let (be, bs) = backup_flags(pk);
    tx.execute(
        "INSERT INTO passkeys (id, account_id, cred_id, public_key, sign_count, name, created_at, backup_eligible, backed_up) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8)",
        params![id, account, b64u(pk.cred_id().as_ref()), blob, name, now, be as i64, bs as i64],
    )?;
    Ok(())
}

/// A finished registration, or the 400 the browser gets (audited `passkey.add_fail`).
fn verify_registration(st: &State, wa: &Webauthn, t: &challenge::Taken, credential: &Value, audit_account: Option<&str>, device: Option<&str>, ip: IpAddr) -> Result<Passkey, Resp> {
    let reg: Option<PasskeyRegistration> = t.data.get("reg").cloned().and_then(|v| serde_json::from_value(v).ok());
    let cred: Option<RegisterPublicKeyCredential> = serde_json::from_value(credential.clone()).ok();
    let (Some(reg), Some(cred)) = (reg, cred) else {
        return Err(Resp::json(400, &json!({ "error": "that is not a passkey answer", "why": "passkey" })));
    };
    match wa.finish_passkey_registration(&cred, &reg) {
        Ok(pk) => Ok(pk),
        Err(e) => {
            let mut en = Entry::new("passkey.add_fail").ip(ip).detail(json!({ "why": classify(&e) }));
            if let Some(a) = audit_account {
                en = en.account(a);
            }
            if let Some(d) = device {
                en = en.device(d);
            }
            super::audit(st, en);
            Err(Resp::json(400, &json!({ "error": "the passkey was not accepted — try again", "why": "passkey" })))
        }
    }
}

fn clean_name(n: Option<&str>, ua_default: &str) -> String {
    let n: String = n.unwrap_or("").chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(40).collect();
    if n.is_empty() {
        ua_default.chars().take(40).collect()
    } else {
        n
    }
}

fn too_many(s: i64) -> Resp {
    Resp::json(429, &json!({ "error": "too many attempts — wait and try again", "why": "locked", "retry_after": s })).header("Retry-After", &s.to_string())
}

fn busy() -> Resp {
    Resp::json(429, &json!({ "error": "too many passkey prompts in flight from your network — wait a minute", "why": "busy", "retry_after": 60 }))
        .header("Retry-After", "60")
}

fn bad_challenge() -> Resp {
    Resp::json(401, &json!({ "error": "this passkey prompt expired or was already used — try again", "why": "challenge" }))
}

/// A WebAuthn refusal → the audit's `why` (never shown to the browser).
fn classify(e: &WebauthnError) -> &'static str {
    match e {
        WebauthnError::CredentialPossibleCompromise => "counter",
        WebauthnError::InvalidRPOrigin => "origin",
        WebauthnError::InvalidRPIDHash => "rp_id",
        WebauthnError::UserNotVerified | WebauthnError::InconsistentUserVerificationPolicy => "uv",
        WebauthnError::UserNotPresent => "up",
        WebauthnError::MismatchedChallenge => "challenge",
        WebauthnError::CredentialNotFound => "credential",
        WebauthnError::AuthenticationFailure => "signature",
        WebauthnError::InvalidClientDataType => "type",
        WebauthnError::CredentialAlreadyExists | WebauthnError::CredentialExcludedFromRequest => "exists",
        _ => "invalid",
    }
}

// ---- enrol -----------------------------------------------------------------------------------------

fn admin_fresh(st: &State, who: &Who) -> Result<(), Resp> {
    if who.role != "admin" {
        return Err(Resp::json(403, &json!({ "error": "only an admin device can change passkeys", "why": "role" })));
    }
    if !who.fresh(st) {
        return Err(session::step_up_needed());
    }
    Ok(())
}

/// POST /t/account/passkeys/begin {name?} → {challenge, options}
pub fn register_begin(st: &State, who: &Who, name: Option<&str>, ip: IpAddr) -> Resp {
    if let Err(r) = admin_fresh(st, who) {
        return r;
    }
    if count(st, &who.account) >= MAX_PER_ACCOUNT {
        return Resp::json(409, &json!({ "error": format!("at most {MAX_PER_ACCOUNT} passkeys — remove one first"), "why": "full" }));
    }
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let exclude: Vec<CredentialID> = rows(st, &who.account).iter().map(|(_, p)| p.cred_id().clone()).collect();
    let (user, display) = match who.email.clone() {
        Some(e) => (e.clone(), e),
        None => ("owner".to_string(), format!("{} owner", st.cfg.host())),
    };
    let (ccr, reg) = match start_registration(&wa, &who.account, &user, &display, exclude) {
        Ok(x) => x,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let data = json!({ "reg": reg, "name": clean_name(name, &who.name) });
    match challenge::put(st, CKind::PasskeyRegister, Some(&who.account), Some(&who.did), ip, st.idp.t.passkey_ttl_ms, &data) {
        Ok(h) => Resp::json(200, &json!({ "challenge": h, "options": ccr })),
        Err(PutErr::Busy) => busy(),
        Err(PutErr::Db(e)) => Resp::json(500, &json!({ "error": e })),
    }
}

/// POST /t/account/passkeys/finish {challenge, credential, name?} → {ok, passkey}
pub fn register_finish(st: &State, who: &Who, handle: &str, credential: &Value, name: Option<&str>, ip: IpAddr) -> Resp {
    if let Err(r) = admin_fresh(st, who) {
        return r;
    }
    let Some(t) = challenge::take(st, handle, CKind::PasskeyRegister) else { return bad_challenge() };
    if t.account.as_deref() != Some(who.account.as_str()) || t.device.as_deref() != Some(who.did.as_str()) {
        return bad_challenge();
    }
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let pk = match verify_registration(st, &wa, &t, credential, Some(&who.account), Some(&who.did), ip) {
        Ok(pk) => pk,
        Err(r) => return r,
    };
    let id = new_id("pk");
    let name = name.map(|n| clean_name(Some(n), &who.name)).unwrap_or_else(|| t.data.get("name").and_then(Value::as_str).unwrap_or("passkey").to_string());
    let now = now_ms();
    let r = st.db.with(|c| {
        let tx = c.transaction()?;
        insert_tx(&tx, &id, &who.account, &pk, &name, now)?;
        tx.commit()
    });
    if r.is_err() {
        return Resp::json(409, &json!({ "error": "this passkey is already registered", "why": "exists" }));
    }
    let (_, backed_up) = backup_flags(&pk);
    super::audit(st, Entry::new("passkey.add").account(&who.account).device(&who.did).ip(ip).target("passkey", &id).detail(json!({ "name": name, "backed_up": backed_up })));
    Resp::json(
        200,
        &json!({ "ok": true, "passkey": { "id": id, "name": name, "created_at": now, "last_used": null, "sign_count": 0, "backed_up": backed_up },
                 "single_device": single_device_warning(st, &who.account) }),
    )
}

/// DELETE /t/account/passkeys/:id (admin + fresh)
pub fn remove(st: &State, who: &Who, id: &str, ip: IpAddr) -> Resp {
    if let Err(r) = admin_fresh(st, who) {
        return r;
    }
    let n = st.db.with(|c| c.execute("DELETE FROM passkeys WHERE id = ?1 AND account_id = ?2", params![id, who.account])).unwrap_or(0);
    if n == 0 {
        return Resp::json(404, &json!({ "error": "no such passkey", "why": "missing" }));
    }
    super::audit(st, Entry::new("passkey.remove").account(&who.account).device(&who.did).ip(ip).target("passkey", id));
    Resp::json(200, &json!({ "ok": true }))
}

// ---- v1.1 M1 · claim with a passkey -----------------------------------------------------------------

fn claim_ticket_approved(st: &State, ticket: &str) -> Result<(), Resp> {
    match claim::check_ticket(st, ticket) {
        Ok(s) if s == "approved" => Ok(()),
        Ok(_) => Err(Resp::json(409, &json!({ "error": "approve the claim first", "why": "state" }))),
        Err(e) => Err(e.resp()),
    }
}

/// POST /t/claim/passkey/begin {ticket} → {challenge, options}. The account id is made now and
/// sealed into the ceremony with the ticket's sha256, so the WebAuthn user handle matches at finish.
pub fn claim_begin(st: &State, ticket: &str, ip: IpAddr, ua: &str) -> Resp {
    if let Err(r) = claim_ticket_approved(st, ticket) {
        return r;
    }
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let account = new_id("acc");
    let (ccr, reg) = match start_registration(&wa, &account, "owner", &format!("{} owner", st.cfg.host()), vec![]) {
        Ok(x) => x,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let data = json!({ "reg": reg, "claim": sha256_hex(ticket.as_bytes()), "name": clean_name(None, &session::ua_name(ua).0) });
    match challenge::put(st, CKind::PasskeyRegister, Some(&account), None, ip, st.idp.t.passkey_ttl_ms, &data) {
        Ok(h) => Resp::json(200, &json!({ "challenge": h, "options": ccr })),
        Err(PutErr::Busy) => busy(),
        Err(PutErr::Db(e)) => Resp::json(500, &json!({ "error": e })),
    }
}

/// POST /t/claim/passkey/finish {ticket, challenge, credential, name?} → {recovery_codes[10], device,
/// next:"/"} + cookies. One transaction: the half-made claim is cleared (it must be: else 410), the
/// account (no email, no password, admin), its passkey and 10 recovery codes of 16 characters.
/// After the commit: the admin device (second factor = now), the claim completes, cookies.
pub fn claim_finish(st: &State, ticket: &str, handle: &str, credential: &Value, name: Option<&str>, ip: IpAddr, ua: &str) -> Resp {
    if let Err(r) = claim_ticket_approved(st, ticket) {
        return r;
    }
    let Some(t) = challenge::take(st, handle, CKind::PasskeyRegister) else { return bad_challenge() };
    let want = t.data.get("claim").and_then(Value::as_str).unwrap_or("");
    let Some(account) = t.account.clone().filter(|_| t.device.is_none() && !want.is_empty() && want == sha256_hex(ticket.as_bytes())) else {
        // a ceremony begun under another ticket, or an account's own enrolment
        return bad_challenge();
    };
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let pk = match verify_registration(st, &wa, &t, credential, None, None, ip) {
        Ok(pk) => pk,
        Err(r) => return r,
    };
    let pk_id = new_id("pk");
    let ua_name = session::ua_name(ua).0;
    let name = name.map(|n| clean_name(Some(n), &ua_name)).unwrap_or_else(|| t.data.get("name").and_then(Value::as_str).unwrap_or("passkey").to_string());
    let (codes, hashes) = account::recovery_set(st, &account, account::RECOVERY_CHARS_ALONE);
    let now = now_ms();
    let made = st.db.with(|c| {
        let tx = c.transaction()?;
        if !account::clear_unclaimed(&tx)? {
            return Ok(false);
        }
        tx.execute("INSERT INTO accounts (id, email, pw_hash, role, status, created_at) VALUES (?1, NULL, NULL, 'admin', 'active', ?2)", params![account, now])?;
        insert_tx(&tx, &pk_id, &account, &pk, &name, now)?;
        account::store_recovery_tx(&tx, &account, &hashes)?;
        // claimed with the commit: the account and its passkey never exist without the claim (a failure
        // after the commit leaves a claimed trunk the passkey signs in to, never a stuck half-claim);
        // claim::complete below does the rest (ticket, code, file)
        tx.execute("INSERT INTO meta (k, v) VALUES ('claimed_at', ?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v", [now.to_string()])?;
        tx.commit()?;
        Ok(true)
    });
    match made {
        Ok(true) => {}
        // another finish (or a password claim) won: nothing of this one was written
        Ok(false) => return claim::Err::Gone.resp(),
        Err(e) if e.contains("UNIQUE") => return Resp::json(409, &json!({ "error": "this passkey is already registered", "why": "exists" })),
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    }
    let (_, backed_up) = backup_flags(&pk);
    super::audit(st, Entry::new("account.create").account(&account).ip(ip).target("account", &account).detail(json!({ "role": "admin", "via": "claim", "method": "passkey" })));
    super::audit(st, Entry::new("passkey.add").account(&account).ip(ip).target("passkey", &pk_id).detail(json!({ "name": name, "via": "claim", "backed_up": backed_up })));
    super::audit(st, Entry::new("recovery.issue").account(&account).ip(ip).detail(json!({ "count": account::RECOVERY_CODES })));
    let did = match session::create_device(st, &account, "admin", "claim", ip, ua, true) {
        Ok(d) => d,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    claim::complete(st, &account, &did, ip);
    super::audit(st, Entry::new("auth.login").account(&account).device(&did).ip(ip).detail(json!({ "via": "claim", "second": "passkey" })));
    let body = json!({
        "recovery_codes": codes, "device": did, "next": "/",
        "passkey": { "id": pk_id, "name": name, "backed_up": backed_up },
        "single_device": single_device_warning(st, &account),
    });
    match session::issue(st, &did, ip) {
        Ok(i) => session::set_cookies(st, Resp::json(200, &body), &i),
        Err(e) => Resp::json(500, &json!({ "error": e })),
    }
}

// ---- v1.1 M3 · the console's way back: a new passkey through a one-time link -------------------------

fn recover_gate(st: &State, ticket: &str, ip: IpAddr) -> Result<String, Resp> {
    if !st.claimed() {
        return Err(Resp::json(409, &json!({ "error": "this trunk is not claimed yet", "why": "unclaimed" })));
    }
    if st.lockdown() {
        return Err(Resp::json(403, &json!({ "error": "sign-in is locked down — `trunk-ctl unlock` on the server", "why": "lockdown" })));
    }
    let now = now_ms();
    let nk = limits::net_key(ip);
    if let Some(s) = limits::locked(&st.db, &nk, now) {
        return Err(too_many(s));
    }
    match (account::recover_ticket_ok(st, ticket), sole_account(st)) {
        (true, Some(a)) => Ok(a),
        _ => {
            limits::fail(&st.db, &nk, LKind::Net, &st.idp.t, now);
            Err(Resp::json(401, &json!({ "error": "this recovery link is not valid (expired or used) — run `sudo trunk-ctl account recover` again", "why": "ticket" })))
        }
    }
}

/// POST /t/auth/recover/ticket {ticket} → {qr_svg, expires_in}: the recovery link
/// `<origin>/login#recover=<ticket>` as a QR, for the sign-in page to show "open this on your phone"
/// (a browser without a platform authenticator). It checks the ticket and never burns it; the ticket
/// is never logged or audited. Refusals as the ceremony: `401 why:ticket`, unclaimed 409, lockdown 403.
pub fn recover_ticket_info(st: &State, ticket: &str, ip: IpAddr) -> Resp {
    if let Err(r) = recover_gate(st, ticket, ip) {
        return r;
    }
    let exp = st.db.meta_get("recover_expires").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let link = format!("{}/login#recover={ticket}", st.cfg.origin());
    Resp::json(200, &json!({ "qr_svg": super::qr::svg(&link), "expires_in": (exp - now_ms()).max(0) / 1000 }))
}

/// POST /t/auth/recover/passkey/begin {ticket} → {challenge, options}
pub fn recover_begin(st: &State, ticket: &str, ip: IpAddr, ua: &str) -> Resp {
    let account = match recover_gate(st, ticket, ip) {
        Ok(a) => a,
        Err(r) => return r,
    };
    if count(st, &account) >= MAX_PER_ACCOUNT {
        return Resp::json(409, &json!({ "error": format!("at most {MAX_PER_ACCOUNT} passkeys — remove one first (`trunk-ctl account reset-2fa` does not remove passkeys)"), "why": "full" }));
    }
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let email: Option<String> = st.db.with(|c| c.query_row("SELECT email FROM accounts WHERE id = ?1", [&account], |r| r.get(0))).ok().flatten();
    let (user, display) = match email {
        Some(e) => (e.clone(), e),
        None => ("owner".to_string(), format!("{} owner", st.cfg.host())),
    };
    let exclude: Vec<CredentialID> = rows(st, &account).iter().map(|(_, p)| p.cred_id().clone()).collect();
    let (ccr, reg) = match start_registration(&wa, &account, &user, &display, exclude) {
        Ok(x) => x,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let data = json!({ "reg": reg, "recover": sha256_hex(ticket.as_bytes()), "name": clean_name(None, &session::ua_name(ua).0) });
    match challenge::put(st, CKind::PasskeyRegister, Some(&account), None, ip, st.idp.t.passkey_ttl_ms, &data) {
        Ok(h) => Resp::json(200, &json!({ "challenge": h, "options": ccr })),
        Err(PutErr::Busy) => busy(),
        Err(PutErr::Db(e)) => Resp::json(500, &json!({ "error": e })),
    }
}

/// POST /t/auth/recover/passkey/finish {ticket, challenge, credential, name?} → {recovery_codes,
/// next:"/account#passkeys"} + cookies. One transaction: the ticket is burned (exactly once), the
/// new passkey, 10 new recovery codes (the old ones die). Then the device signs in as admin, fresh.
pub fn recover_finish(st: &State, ticket: &str, handle: &str, credential: &Value, name: Option<&str>, ip: IpAddr, ua: &str) -> Resp {
    let account = match recover_gate(st, ticket, ip) {
        Ok(a) => a,
        Err(r) => return r,
    };
    let Some(t) = challenge::take(st, handle, CKind::PasskeyRegister) else { return bad_challenge() };
    let th = sha256_hex(ticket.as_bytes());
    let want = t.data.get("recover").and_then(Value::as_str).unwrap_or("");
    if t.device.is_some() || t.account.as_deref() != Some(account.as_str()) || want != th {
        return bad_challenge();
    }
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let pk = match verify_registration(st, &wa, &t, credential, Some(&account), None, ip) {
        Ok(pk) => pk,
        Err(r) => return r,
    };
    let pk_id = new_id("pk");
    let ua_name = session::ua_name(ua).0;
    let name = name.map(|n| clean_name(Some(n), &ua_name)).unwrap_or_else(|| t.data.get("name").and_then(Value::as_str).unwrap_or("passkey").to_string());
    let (codes, hashes) = account::recovery_set(st, &account, account::recovery_chars(st, &account));
    let now = now_ms();
    let r = st.db.with(|c| {
        let tx = c.transaction()?;
        // the link works once: two racing finishes burn it once
        if tx.execute("DELETE FROM meta WHERE k = 'recover_hash' AND v = ?1", [&th])? != 1 {
            return Ok(false);
        }
        tx.execute("DELETE FROM meta WHERE k = 'recover_expires'", [])?;
        insert_tx(&tx, &pk_id, &account, &pk, &name, now)?;
        account::store_recovery_tx(&tx, &account, &hashes)?;
        tx.commit()?;
        Ok(true)
    });
    match r {
        Ok(true) => {}
        Ok(false) => return Resp::json(401, &json!({ "error": "this recovery link is not valid (expired or used) — run `sudo trunk-ctl account recover` again", "why": "ticket" })),
        Err(e) if e.contains("UNIQUE") => return Resp::json(409, &json!({ "error": "this passkey is already registered", "why": "exists" })),
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    }
    limits::clear(&st.db, &limits::mfa_key(&account));
    let (_, backed_up) = backup_flags(&pk);
    super::audit(st, Entry::new("passkey.add").account(&account).ip(ip).target("passkey", &pk_id).detail(json!({ "name": name, "via": "recover", "backed_up": backed_up })));
    super::audit(st, Entry::new("recovery.issue").account(&account).ip(ip).detail(json!({ "count": account::RECOVERY_CODES, "via": "recover" })));
    let extra = json!({ "recovery_codes": codes, "next": "/account#passkeys", "passkey": { "id": pk_id, "name": name, "backed_up": backed_up } });
    account::complete_login(st, &account, "console", None, "passkey", ip, ua, extra)
}

// ---- use -----------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Intent {
    Login,
    StepUp,
    Mfa,
}

impl Intent {
    pub fn parse(s: &str) -> Option<Intent> {
        match s {
            "login" | "" => Some(Intent::Login),
            "step-up" | "step_up" => Some(Intent::StepUp),
            "mfa" => Some(Intent::Mfa),
            _ => None,
        }
    }
    fn kind(self) -> CKind {
        match self {
            Intent::Login => CKind::PasskeyLogin,
            Intent::StepUp => CKind::PasskeyStepUp,
            Intent::Mfa => CKind::PasskeyMfa,
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Intent::Login => "login",
            Intent::StepUp => "step-up",
            Intent::Mfa => "mfa",
        }
    }
}

/// The locks a ceremony respects. A passwordless sign-in is anyone's to try (and a passkey cannot
/// be guessed): it answers to the network's lock only — never to the account's second-factor lock,
/// which anonymous failures must not be able to set (that would lock the owner out of TOTP).
fn locked_out(st: &State, account: &str, intent: Intent, ip: IpAddr) -> Option<Resp> {
    let now = now_ms();
    let net = limits::locked(&st.db, &limits::net_key(ip), now);
    match intent {
        Intent::Login => net,
        Intent::StepUp | Intent::Mfa => limits::locked(&st.db, &limits::mfa_key(account), now).or(net),
    }
    .map(too_many)
}

/// POST /t/auth/passkey/begin {intent, mfa_ticket?} → {challenge, options}
pub fn auth_begin(st: &State, who: Result<Who, Resp>, intent: Intent, mfa_ticket: Option<&str>, ip: IpAddr) -> Resp {
    let (account, device, mfa_hash) = match intent {
        Intent::Login => {
            if !st.claimed() {
                return Resp::json(409, &json!({ "error": "this trunk is not claimed yet", "why": "unclaimed" }));
            }
            if st.lockdown() {
                return Resp::json(403, &json!({ "error": "sign-in is locked down — `trunk-ctl unlock` on the server", "why": "lockdown" }));
            }
            let Some(a) = sole_account(st) else { return Resp::json(409, &json!({ "error": "no account yet", "why": "unclaimed" })) };
            (a, None, None)
        }
        Intent::StepUp => match who {
            Ok(w) => (w.account.clone(), Some(w.did.clone()), None),
            Err(r) => return r,
        },
        Intent::Mfa => {
            if st.lockdown() {
                return Resp::json(403, &json!({ "error": "sign-in is locked down — `trunk-ctl unlock` on the server", "why": "lockdown" }));
            }
            let t = mfa_ticket.unwrap_or("");
            match account::peek_mfa(st, t) {
                Some(m) => (m.account, None, Some(sha256_hex(t.as_bytes()))),
                None => return Resp::json(401, &json!({ "error": "this sign-in expired — start again", "why": "ticket" })),
            }
        }
    };
    if let Some(r) = locked_out(st, &account, intent, ip) {
        return r;
    }
    let creds: Vec<Passkey> = rows(st, &account).into_iter().map(|(_, p)| p).collect();
    if creds.is_empty() {
        return Resp::json(409, &json!({ "error": "no passkey is set up on this trunk yet — sign in another way, then add one in your account", "why": "no-passkey" }));
    }
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let (rcr, state) = match wa.start_passkey_authentication(&creds) {
        Ok(x) => x,
        Err(e) => return Resp::json(500, &json!({ "error": format!("webauthn: {e}") })),
    };
    let data = json!({ "auth": state, "mfa": mfa_hash });
    match challenge::put(st, intent.kind(), Some(&account), device.as_deref(), ip, st.idp.t.passkey_ttl_ms, &data) {
        Ok(h) => Resp::json(200, &json!({ "challenge": h, "options": rcr })),
        Err(PutErr::Busy) => busy(),
        Err(PutErr::Db(e)) => Resp::json(500, &json!({ "error": e })),
    }
}

/// A refused assertion: counts toward the network's lock, and — when a first factor or a signed-in
/// device stands behind it (mfa, step-up) — toward the account's second-factor lockout.
fn refused(st: &State, account: &str, intent: Intent, why: &str, ip: IpAddr) -> Resp {
    let now = now_ms();
    let lock = match intent {
        Intent::Login => None,
        Intent::StepUp | Intent::Mfa => limits::fail(&st.db, &limits::mfa_key(account), LKind::Mfa, &st.idp.t, now),
    };
    let nlock = limits::fail(&st.db, &limits::net_key(ip), LKind::Net, &st.idp.t, now);
    super::audit(st, Entry::new("auth.passkey_fail").account(account).ip(ip).detail(json!({ "intent": intent.as_str(), "why": why })));
    if let Some(s) = lock {
        super::audit(st, Entry::new("lockout.mfa").account(account).ip(ip).detail(json!({ "seconds": s })));
        return too_many(s);
    }
    if let Some(s) = nlock {
        super::audit(st, Entry::new("lockout.net").ip(ip).detail(json!({ "seconds": s })));
        return too_many(s);
    }
    Resp::json(401, &json!({ "error": "that passkey was not accepted", "why": "passkey" }))
}

/// POST /t/auth/passkey/finish {intent, challenge, credential, mfa_ticket?}
pub fn auth_finish(st: &State, who: Result<Who, Resp>, intent: Intent, handle: &str, credential: &Value, mfa_ticket: Option<&str>, ip: IpAddr, ua: &str) -> Resp {
    let Some(t) = challenge::take(st, handle, intent.kind()) else {
        super::audit(st, Entry::new("auth.passkey_fail").ip(ip).detail(json!({ "intent": intent.as_str(), "why": "challenge" })));
        if let Some(s) = limits::fail(&st.db, &limits::net_key(ip), LKind::Net, &st.idp.t, now_ms()) {
            return too_many(s);
        }
        return bad_challenge();
    };
    let Some(account) = t.account.clone() else { return bad_challenge() };
    // a step-up ceremony belongs to the device that began it
    if intent == Intent::StepUp {
        match &who {
            Ok(w) if t.device.as_deref() == Some(w.did.as_str()) => {}
            Ok(_) => return bad_challenge(),
            Err(r) => return r.clone(),
        }
    }
    if let Some(r) = locked_out(st, &account, intent, ip) {
        return r;
    }
    let state: Option<PasskeyAuthentication> = t.data.get("auth").cloned().and_then(|v| serde_json::from_value(v).ok());
    let Some(state) = state else { return bad_challenge() };
    let Some(cred) = serde_json::from_value::<PublicKeyCredential>(credential.clone()).ok() else {
        return refused(st, &account, intent, "malformed", ip);
    };
    let wa = match webauthn(st) {
        Ok(w) => w,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let res = match wa.finish_passkey_authentication(&cred, &state) {
        Ok(r) => r,
        Err(e) => return refused(st, &account, intent, classify(&e), ip),
    };
    if !res.user_verified() {
        return refused(st, &account, intent, "uv", ip);
    }
    // webauthn-rs compared the counter with the copy sealed into this ceremony at `begin`; the
    // stored counter may have moved since (another ceremony finished first). Store the new counter
    // only if it is still ahead of the stored one — atomically, so a clone that began early (or
    // two racing finishes) cannot reuse a counter value. Counters that stay 0 (synced passkeys)
    // have nothing to compare.
    let now = now_ms();
    let ctr = res.counter() as i64;
    let mut used = None;
    for (id, mut pk) in rows(st, &account) {
        if pk.cred_id() == res.cred_id() {
            pk.update_credential(&res);
            let blob = serde_json::to_vec(&pk).unwrap_or_default();
            let n = st
                .db
                .with(|c| {
                    c.execute(
                        "UPDATE passkeys SET public_key = ?1, sign_count = ?2, last_used = ?3, backed_up = ?5,
                                backup_eligible = CASE WHEN ?6 THEN 1 ELSE backup_eligible END
                         WHERE id = ?4 AND (sign_count < ?2 OR (?2 = 0 AND sign_count = 0))",
                        params![blob, ctr, now, id, res.backup_state() as i64, res.backup_eligible()],
                    )
                })
                .unwrap_or(0);
            if n == 0 {
                return refused(st, &account, intent, "counter", ip);
            }
            used = Some(id);
        }
    }
    let Some(pk_id) = used else { return refused(st, &account, intent, "credential", ip) };
    limits::clear(&st.db, &limits::mfa_key(&account));
    match intent {
        Intent::Login => {
            if st.lockdown() {
                return Resp::json(403, &json!({ "error": "sign-in is locked down — `trunk-ctl unlock` on the server", "why": "lockdown" }));
            }
            let status: Option<String> = st.db.with(|c| c.query_row("SELECT status FROM accounts WHERE id = ?1", [&account], |r| r.get(0)).optional()).ok().flatten();
            if status.as_deref() != Some("active") {
                return refused(st, &account, intent, "disabled", ip);
            }
            account::complete_login(st, &account, "passkey", None, "passkey", ip, ua, json!({ "passkey": pk_id }))
        }
        Intent::StepUp => {
            let w = who.expect("checked above");
            session::mark_2fa(st, &w.did);
            super::audit(st, Entry::new("auth.step_up").account(&account).device(&w.did).ip(ip).detail(json!({ "second": "passkey", "passkey": pk_id })));
            Resp::json(200, &json!({ "ok": true, "fresh_until": now + st.idp.t.fresh_ms, "recovery_left": account::recovery_left(st, &account) }))
        }
        Intent::Mfa => {
            let tk = mfa_ticket.unwrap_or("");
            let want = t.data.get("mfa").and_then(Value::as_str).unwrap_or("");
            if want.is_empty() || sha256_hex(tk.as_bytes()) != want {
                return bad_challenge();
            }
            let Some(m) = account::take_mfa(st, tk) else {
                return Resp::json(401, &json!({ "error": "this sign-in expired — start again", "why": "ticket" }));
            };
            if st.lockdown() {
                return Resp::json(403, &json!({ "error": "sign-in is locked down — `trunk-ctl unlock` on the server", "why": "lockdown" }));
            }
            account::complete_login(st, &account, m.first, m.provider.as_deref(), "passkey", ip, ua, json!({ "passkey": pk_id }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v1::idp::session::tests::test_state;

    fn admin(st: &State) -> (String, String) {
        st.db
            .with(|c| c.execute("INSERT INTO accounts (id, email, pw_hash, role, created_at) VALUES ('acc_p', 'o@example.org', 'x', 'admin', 0)", []))
            .unwrap();
        st.db.meta_set("claimed_at", "1").unwrap();
        let did = session::create_device(st, "acc_p", "admin", "login", "203.0.113.5".parse().unwrap(), "", true).unwrap();
        ("acc_p".into(), did)
    }

    fn who(st: &State, did: &str) -> Who {
        let i = session::issue(st, did, "203.0.113.5".parse().unwrap()).unwrap();
        let req = crate::v1::http::parse_head(format!("GET /t/me HTTP/1.1\r\nCookie: bifrost_device={}\r\n\r\n", i.access).as_bytes()).unwrap();
        let c = st.check_access(&req, "203.0.113.5".parse().unwrap()).unwrap();
        session::who_claims(st, &c).unwrap()
    }

    fn body(r: &Resp) -> Value {
        serde_json::from_slice(&r.body).unwrap()
    }

    #[test]
    fn the_relying_party_follows_the_config() {
        let (mut st, dir) = test_state(true);
        assert!(webauthn(&st).is_ok());
        st.cfg.rp_id = "veraldar.org".into();
        st.cfg.extra_names = vec!["ap.veraldar.org".into()];
        let wa = webauthn(&st).unwrap();
        let o: Vec<String> = wa.get_allowed_origins().iter().map(|u| u.as_str().trim_end_matches('/').to_string()).collect();
        assert_eq!(o, vec!["https://ljoolq.veraldar.org", "https://ap.veraldar.org"]);
        st.cfg.rp_id = "example.org".into();
        assert!(webauthn(&st).is_err(), "an RP ID that does not cover the origin");
        // the user handle is stable per account and differs between accounts
        assert_eq!(user_uuid("acc_a"), user_uuid("acc_a"));
        assert_ne!(user_uuid("acc_a"), user_uuid("acc_b"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn enrol_needs_an_admin_device_and_fresh_2fa() {
        let (st, dir) = test_state(true);
        let (_, did) = admin(&st);
        let ip: IpAddr = "203.0.113.5".parse().unwrap();
        let mut w = who(&st, &did);
        let r = register_begin(&st, &w, Some("phone"), ip);
        assert_eq!(r.status, 200);
        let b = body(&r);
        assert_eq!(b["options"]["publicKey"]["rp"]["id"], "ljoolq.veraldar.org");
        assert_eq!(b["options"]["publicKey"]["authenticatorSelection"]["userVerification"], "required");
        // the browser's answer must be for this ceremony: garbage is refused and the handle is spent
        let h = b["challenge"].as_str().unwrap().to_string();
        assert_eq!(register_finish(&st, &w, &h, &json!({ "id": "x" }), None, ip).status, 400);
        assert_eq!(register_finish(&st, &w, &h, &json!({ "id": "x" }), None, ip).status, 401, "one use");
        // stale 2FA → step-up; a member device → 403
        w.last_2fa_at = Some(0);
        assert_eq!(body(&register_begin(&st, &w, None, ip))["why"], "step-up");
        w.last_2fa_at = Some(now_ms());
        w.role = "member".into();
        assert_eq!(register_begin(&st, &w, None, ip).status, 403);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sign_in_needs_a_passkey_and_a_live_ceremony() {
        let (st, dir) = test_state(true);
        let (acc, did) = admin(&st);
        let ip: IpAddr = "203.0.113.5".parse().unwrap();
        let r = auth_begin(&st, Err(session::deny(crate::v1::paseto::Why::Missing)), Intent::Login, None, ip);
        assert_eq!((r.status, body(&r)["why"].clone()), (409, json!("no-passkey")));
        // a step-up needs a signed-in device
        let r = auth_begin(&st, Err(session::deny(crate::v1::paseto::Why::Missing)), Intent::StepUp, None, ip);
        assert_eq!(r.status, 401);
        // mfa needs a live second-factor ticket
        let r = auth_begin(&st, Ok(who(&st, &did)), Intent::Mfa, Some("nope"), ip);
        assert_eq!(body(&r)["why"], "ticket");
        // an unknown handle is refused (and counted for the network)
        let r = auth_finish(&st, Err(session::deny(crate::v1::paseto::Why::Missing)), Intent::Login, "nope", &json!({}), None, ip, "");
        assert_eq!(body(&r)["why"], "challenge");
        let last = super::super::audit::tail(&st.db, 1);
        assert_eq!(last[0]["action"], "auth.passkey_fail");
        assert_eq!(count(&st, &acc), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
