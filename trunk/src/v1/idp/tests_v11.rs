//! v1.1 server rules as unit tests (claim-flow-spec.md §14 row 1): B1, M1 (claim with a passkey, its
//! one transaction, the races), M2 (16-character codes, recovery sign-in, the network lock only), M3
//! (the console's recovery link), M4 (options, backup flags, the old database), M5 (password add,
//! the second factor after it), U1 (the transaction, the gates, a fault injected).
//!
//! A software authenticator (`SoftKey`: ring P-256, CBOR written by hand, attestation "none") plays
//! the phone, so every ceremony runs through the real webauthn-rs checks.

use std::net::IpAddr;
use std::sync::Arc;

use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
use serde_json::{json, Value};

use super::session::{self, tests::test_state, Who};
use super::{account, audit, claim, limits, passkey, unclaim};
use crate::v1::crypto::{b64u, random_bytes, sha256};
use crate::v1::db::now_ms;
use crate::v1::http::Resp;
use crate::v1::server::State;

const ORIGIN: &str = "https://ljoolq.veraldar.org";
const RP: &str = "ljoolq.veraldar.org";
const UA: &str = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36";

/// One region (203.0/16), each test network its own /24.
fn net(n: u8) -> IpAddr {
    format!("203.0.{n}.7").parse().unwrap()
}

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

fn who_tok(st: &State, access: &str, from: IpAddr) -> Result<Who, Resp> {
    let req = crate::v1::http::parse_head(format!("GET /t/me HTTP/1.1\r\nCookie: bifrost_device={access}\r\n\r\n").as_bytes()).unwrap();
    let c = st.check_access(&req, from).map_err(session::deny)?;
    session::who_claims(st, &c)
}

fn who_dev(st: &State, did: &str) -> Who {
    let i = session::issue(st, did, net(1)).unwrap();
    who_tok(st, &i.access, net(1)).unwrap()
}

fn who_of(st: &State, r: &Resp) -> Who {
    who_tok(st, &set_cookie(r, session::ACCESS_COOKIE).expect("access cookie"), net(1)).unwrap()
}

fn block<F: std::future::Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
}

fn count(st: &State, sql: &str) -> i64 {
    st.db.with(|c| c.query_row(sql, [], |r| r.get(0))).unwrap()
}

// ---- a software authenticator -------------------------------------------------------------------

fn cbor_head(major: u8, n: u64, out: &mut Vec<u8>) {
    let m = major << 5;
    match n {
        0..=23 => out.push(m | n as u8),
        24..=0xff => out.extend([m | 24, n as u8]),
        0x100..=0xffff => {
            out.push(m | 25);
            out.extend((n as u16).to_be_bytes());
        }
        _ => {
            out.push(m | 26);
            out.extend((n as u32).to_be_bytes());
        }
    }
}

fn cbor_int(i: i64, out: &mut Vec<u8>) {
    if i >= 0 {
        cbor_head(0, i as u64, out)
    } else {
        cbor_head(1, (-1 - i) as u64, out)
    }
}

fn cbor_bytes(b: &[u8], out: &mut Vec<u8>) {
    cbor_head(2, b.len() as u64, out);
    out.extend(b);
}

fn cbor_text(s: &str, out: &mut Vec<u8>) {
    cbor_head(3, s.len() as u64, out);
    out.extend(s.as_bytes());
}

pub struct SoftKey {
    pkcs8: Vec<u8>,
    pub cred_id: Vec<u8>,
    pub counter: u32,
    pub uv: bool,
    pub be: bool,
    pub bs: bool,
    pub origin: String,
    pub user_handle: Option<Vec<u8>>,
}

impl SoftKey {
    pub fn new() -> SoftKey {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng).unwrap().as_ref().to_vec();
        SoftKey { pkcs8, cred_id: random_bytes::<16>().to_vec(), counter: 0, uv: true, be: true, bs: true, origin: ORIGIN.into(), user_handle: None }
    }

    fn pair(&self) -> EcdsaKeyPair {
        EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &self.pkcs8, &SystemRandom::new()).unwrap()
    }

    fn flags(&self, attested: bool) -> u8 {
        let mut f = 0x01; // UP
        if self.uv {
            f |= 0x04;
        }
        if self.be {
            f |= 0x08;
        }
        if self.bs {
            f |= 0x10;
        }
        if attested {
            f |= 0x40;
        }
        f
    }

    fn client_data(&self, kind: &str, options: &Value) -> Vec<u8> {
        let ch = options["publicKey"]["challenge"].as_str().expect("challenge");
        json!({ "type": kind, "challenge": ch, "origin": self.origin, "crossOrigin": false }).to_string().into_bytes()
    }

    /// navigator.credentials.create(options) → the browser's JSON
    pub fn register(&mut self, options: &Value) -> Value {
        if let Some(u) = options["publicKey"]["user"]["id"].as_str() {
            self.user_handle = Some(crate::v1::crypto::unb64u(u).unwrap());
        }
        let cd = self.client_data("webauthn.create", options);
        let pk = self.pair().public_key().as_ref().to_vec(); // 0x04 ‖ x ‖ y
        let mut cose = vec![];
        cbor_head(5, 5, &mut cose);
        for (k, v) in [(1, 2), (3, -7), (-1, 1)] {
            cbor_int(k, &mut cose);
            cbor_int(v, &mut cose);
        }
        cbor_int(-2, &mut cose);
        cbor_bytes(&pk[1..33], &mut cose);
        cbor_int(-3, &mut cose);
        cbor_bytes(&pk[33..65], &mut cose);
        let mut ad = sha256(RP.as_bytes()).to_vec();
        ad.push(self.flags(true));
        ad.extend(self.counter.to_be_bytes());
        ad.extend([0u8; 16]); // aaguid
        ad.extend((self.cred_id.len() as u16).to_be_bytes());
        ad.extend(&self.cred_id);
        ad.extend(&cose);
        let mut ao = vec![];
        cbor_head(5, 3, &mut ao);
        cbor_text("fmt", &mut ao);
        cbor_text("none", &mut ao);
        cbor_text("attStmt", &mut ao);
        cbor_head(5, 0, &mut ao);
        cbor_text("authData", &mut ao);
        cbor_bytes(&ad, &mut ao);
        let id = b64u(&self.cred_id);
        json!({ "id": id, "rawId": id, "type": "public-key", "extensions": {},
                "response": { "attestationObject": b64u(&ao), "clientDataJSON": b64u(&cd), "transports": ["internal"] } })
    }

    /// navigator.credentials.get(options) → the browser's JSON
    pub fn assert(&mut self, options: &Value) -> Value {
        self.counter += 1;
        let cd = self.client_data("webauthn.get", options);
        let mut ad = sha256(RP.as_bytes()).to_vec();
        ad.push(self.flags(false));
        ad.extend(self.counter.to_be_bytes());
        let mut msg = ad.clone();
        msg.extend(sha256(&cd));
        let sig = self.pair().sign(&SystemRandom::new(), &msg).unwrap();
        let id = b64u(&self.cred_id);
        json!({ "id": id, "rawId": id, "type": "public-key", "extensions": {},
                "response": { "authenticatorData": b64u(&ad), "clientDataJSON": b64u(&cd), "signature": b64u(sig.as_ref()),
                              "userHandle": self.user_handle.as_ref().map(|u| b64u(u)) } })
    }
}

// ---- rigs -----------------------------------------------------------------------------------------

/// An approved claim ticket on a fresh trunk.
fn approved(st: &State) -> String {
    claim::start(st);
    let code = st.idp.claim.lock().unwrap().code.clone().unwrap();
    let (t, _) = claim::begin(st, &code, net(1)).unwrap();
    claim::approve(st, &t, net(1)).unwrap();
    t
}

/// Claim with a passkey → the 200 answer.
fn passkey_claim(st: &State, key: &mut SoftKey) -> Resp {
    let t = approved(st);
    let b = passkey::claim_begin(st, &t, net(1), UA);
    assert_eq!(b.status, 200, "{}", body(&b));
    let bb = body(&b);
    let cred = key.register(&bb["options"]);
    passkey::claim_finish(st, &t, bb["challenge"].as_str().unwrap(), &cred, None, net(1), UA)
}

/// Claim with email + password + TOTP → (the 200 answer, the TOTP seed).
fn password_claim(st: &State) -> (Resp, Vec<u8>) {
    let t = approved(st);
    let r = block(account::signup(st, &t, "owner@example.org", "correct horse battery staple 7", net(1)));
    assert_eq!(r.status, 200, "{}", body(&r));
    let seed = super::totp::unb32(body(&r)["secret"].as_str().unwrap()).unwrap();
    let code = super::totp::code_at(&seed, now_ms() / 1000);
    let r = account::claim_totp_confirm(st, &t, &code, net(1), UA);
    assert_eq!(r.status, 200, "{}", body(&r));
    (r, seed)
}

fn state_json(st: &State) -> Value {
    body(&super::api::state(st))
}

/// A passkey sign-in (intent login) with `key` → the answer.
fn passkey_login(st: &State, key: &mut SoftKey, from: IpAddr) -> Resp {
    let no_who = || Err(session::deny(crate::v1::paseto::Why::Missing));
    let b = passkey::auth_begin(st, no_who(), passkey::Intent::Login, None, from);
    if b.status != 200 {
        return b;
    }
    let bb = body(&b);
    let cred = key.assert(&bb["options"]);
    passkey::auth_finish(st, no_who(), passkey::Intent::Login, bb["challenge"].as_str().unwrap(), &cred, None, from, UA)
}

fn passkey_step_up(st: &State, who: &Who, key: &mut SoftKey) -> Resp {
    let b = passkey::auth_begin(st, Ok(who.clone()), passkey::Intent::StepUp, None, net(1));
    if b.status != 200 {
        return b;
    }
    let bb = body(&b);
    let cred = key.assert(&bb["options"]);
    passkey::auth_finish(st, Ok(who.clone()), passkey::Intent::StepUp, bb["challenge"].as_str().unwrap(), &cred, None, net(1), UA)
}

// ---- B1 ------------------------------------------------------------------------------------------------

#[test]
fn b1_methods_per_account_kind() {
    // B1.1 unclaimed: no methods key
    let (st, dir) = test_state(true);
    let s = state_json(&st);
    assert!(s.get("methods").is_none() && s.get("recovery_signin").is_none(), "{s}");
    // B1.2 password account
    let (r, _) = password_claim(&st);
    let s = state_json(&st);
    assert_eq!((s["methods"].clone(), s["recovery_signin"].clone()), (json!(["password"]), json!(false)), "{s}");
    let w = who_of(&st, &r);
    assert_eq!(account::view(&st, &w)["methods"], json!(["password"]));
    // B1.4 the password account adds a passkey: both, still no recovery sign-in
    let mut k = SoftKey::new();
    let b = body(&passkey::register_begin(&st, &w, Some("phone"), net(1)));
    let f = passkey::register_finish(&st, &w, b["challenge"].as_str().unwrap(), &k.register(&b["options"]), None, net(1));
    assert_eq!(f.status, 200, "{}", body(&f));
    let s = state_json(&st);
    assert_eq!((s["methods"].clone(), s["recovery_signin"].clone()), (json!(["password", "passkey"]), json!(false)), "{s}");
    assert_eq!(account::view(&st, &w)["methods"], json!(["password", "passkey"]));
    std::fs::remove_dir_all(dir).unwrap();
    // B1.3 passkey-only account
    let (st, dir) = test_state(true);
    let r = passkey_claim(&st, &mut SoftKey::new());
    assert_eq!(r.status, 200, "{}", body(&r));
    let s = state_json(&st);
    assert_eq!((s["methods"].clone(), s["recovery_signin"].clone()), (json!(["passkey"]), json!(true)), "{s}");
    let w = who_of(&st, &r);
    let v = account::view(&st, &w);
    assert_eq!((v["methods"].clone(), v["recovery_signin"].clone(), v["password"].clone()), (json!(["passkey"]), json!(true), json!(false)));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M1 ------------------------------------------------------------------------------------------------

#[test]
fn m1_claim_with_a_passkey() {
    let (st, dir) = test_state(true);
    let mut k = SoftKey::new();
    let r = passkey_claim(&st, &mut k);
    let b = body(&r);
    // M1.1: 200, 10 codes of 16 characters, cookies, claimed, ["passkey"], the claim file gone
    assert_eq!(r.status, 200, "{b}");
    let codes: Vec<String> = serde_json::from_value(b["recovery_codes"].clone()).unwrap();
    assert_eq!(codes.len(), 10);
    assert!(codes.iter().all(|c| c.len() == 19 && c.split('-').count() == 4 && c.replace('-', "").len() == 16), "{codes:?}");
    assert_eq!(b["next"], "/");
    assert!(set_cookie(&r, session::ACCESS_COOKIE).is_some() && set_cookie(&r, session::REFRESH_COOKIE).is_some());
    assert!(st.claimed());
    assert_eq!(state_json(&st)["methods"], json!(["passkey"]));
    assert!(!dir.join("cred/claim").exists(), "the claim file is gone");
    // the account: no email, no password, admin; one passkey; the user handle is the account's
    let (email, pw, role): (Option<String>, Option<String>, String) =
        st.db.with(|c| c.query_row("SELECT email, pw_hash, role FROM accounts", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))).unwrap();
    assert_eq!((email, pw, role.as_str()), (None, None, "admin"));
    let acc: String = st.db.with(|c| c.query_row("SELECT id FROM accounts", [], |r| r.get(0))).unwrap();
    assert_eq!(k.user_handle.as_deref(), Some(passkey::user_uuid(&acc).as_bytes().as_slice()));
    // M1.7: the device is admin and fresh — a passkey can be added at once
    let w = who_of(&st, &r);
    assert_eq!((w.role.as_str(), w.created_via.as_str(), w.fresh(&st)), ("admin", "claim", true));
    assert_eq!(passkey::register_begin(&st, &w, None, net(1)).status, 200);
    // the passkey signs in alone afterwards
    let l = passkey_login(&st, &mut k, net(2));
    assert_eq!(l.status, 200, "{}", body(&l));
    // audit: account.create(method passkey), passkey.add, recovery.issue, claim.complete, auth.login(second passkey)
    let acts: Vec<Value> = audit::tail(&st.db, 30);
    let find = |a: &str| acts.iter().find(|e| e["action"] == a).cloned().unwrap_or(Value::Null);
    assert_eq!((find("account.create")["detail"]["via"].clone(), find("account.create")["detail"]["method"].clone()), (json!("claim"), json!("passkey")));
    assert!(acts.iter().any(|e| e["action"] == "passkey.add") && acts.iter().any(|e| e["action"] == "recovery.issue"));
    assert!(acts.iter().any(|e| e["action"] == "auth.login" && e["detail"]["via"] == "claim" && e["detail"]["second"] == "passkey"));
    // M1.6: the old ticket cannot sign up a password account
    let s = block(account::signup(&st, "whatever", "x@example.org", "correct horse battery staple 7", net(1)));
    assert_eq!((s.status, body(&s)["why"].clone()), (403, json!("claimed")));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m1_refusals_ticket_state_other_ticket_and_no_uv() {
    let (st, dir) = test_state(true);
    claim::start(&st);
    let code = st.idp.claim.lock().unwrap().code.clone().unwrap();
    let (t, _) = claim::begin(&st, &code, net(1)).unwrap();
    // M1.2: not approved → 409 (begin and finish); a wrong ticket → 401
    let r = passkey::claim_begin(&st, &t, net(1), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (409, json!("state")));
    let r = passkey::claim_finish(&st, &t, "x", &json!({}), None, net(1), UA);
    assert_eq!(r.status, 409);
    let r = passkey::claim_begin(&st, "not-the-ticket", net(1), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("ticket")));
    claim::approve(&st, &t, net(1)).unwrap();
    // M1.3: a ceremony begun under another ticket → refused, nothing created
    let b = body(&passkey::claim_begin(&st, &t, net(1), UA));
    let t2 = claim::link(&st).unwrap().rsplit_once("t=").unwrap().1.to_string();
    claim::approve(&st, &t2, net(1)).unwrap();
    let mut k = SoftKey::new();
    let r = passkey::claim_finish(&st, &t2, b["challenge"].as_str().unwrap(), &k.register(&b["options"]), None, net(1), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("challenge")));
    assert_eq!(count(&st, "SELECT count(*) FROM accounts") + count(&st, "SELECT count(*) FROM passkeys"), 0);
    // the old ticket is dead now (a new one replaced it): 401
    assert_eq!(passkey::claim_begin(&st, &t, net(1), UA).status, 401);
    // M1.5: no user verification → 400 passkey, no account row
    let b = body(&passkey::claim_begin(&st, &t2, net(1), UA));
    let mut nouv = SoftKey::new();
    nouv.uv = false;
    let r = passkey::claim_finish(&st, &t2, b["challenge"].as_str().unwrap(), &nouv.register(&b["options"]), None, net(1), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (400, json!("passkey")));
    assert_eq!(count(&st, "SELECT count(*) FROM accounts"), 0);
    assert!(!st.claimed());
    assert_eq!(audit::tail(&st.db, 1)[0]["action"], "passkey.add_fail");
    // an account's own enrolment challenge is not a claim challenge (and back)
    let b = body(&passkey::claim_begin(&st, &t2, net(1), UA));
    let r = passkey::claim_finish(&st, &t2, b["challenge"].as_str().unwrap(), &SoftKey::new().register(&b["options"]), None, net(1), UA);
    assert_eq!(r.status, 200, "{}", body(&r));
    // M1.2: after the claim → 410
    assert_eq!(passkey::claim_begin(&st, &t2, net(1), UA).status, 410);
    assert_eq!(passkey::claim_finish(&st, &t2, "x", &json!({}), None, net(1), UA).status, 410);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m1_two_racing_finishes_make_one_account() {
    for _ in 0..5 {
        let (st, dir) = test_state(true);
        let st = Arc::new(st);
        let t = approved(&st);
        let mut legs = vec![];
        for _ in 0..2 {
            let b = body(&passkey::claim_begin(&st, &t, net(1), UA));
            let cred = SoftKey::new().register(&b["options"]);
            legs.push((b["challenge"].as_str().unwrap().to_string(), cred));
        }
        let gate = Arc::new(std::sync::Barrier::new(2));
        let hs: Vec<_> = legs
            .into_iter()
            .map(|(h, cred)| {
                let (st, t, gate) = (st.clone(), t.clone(), gate.clone());
                std::thread::spawn(move || {
                    gate.wait();
                    passkey::claim_finish(&st, &t, &h, &cred, None, net(1), UA).status
                })
            })
            .collect();
        let mut got: Vec<u16> = hs.into_iter().map(|h| h.join().unwrap()).collect();
        got.sort();
        assert_eq!(got[0], 200, "{got:?}");
        assert!(got[1] == 410 || got[1] == 401, "the loser is refused: {got:?}");
        assert_eq!(count(&st, "SELECT count(*) FROM accounts"), 1);
        assert_eq!(count(&st, "SELECT count(*) FROM passkeys"), 1);
        assert_eq!(count(&st, "SELECT count(*) FROM devices"), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn m1_claim_ticket_answer_carries_the_link_as_a_qr() {
    let (st, dir) = test_state(true);
    let t = approved(&st);
    let v = claim::info(&st, &t).unwrap();
    let svg = v["qr_svg"].as_str().unwrap();
    assert!(svg.contains("<svg") && !svg.contains("style="), "{}", &svg[..60]);
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M2 ------------------------------------------------------------------------------------------------

#[test]
fn m2_code_lengths_by_account_kind() {
    // M2.6: password account → 8 characters
    let (st, dir) = test_state(true);
    let (r, _) = password_claim(&st);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    assert!(codes.iter().all(|c| c.len() == 9 && c.as_bytes()[4] == b'-'), "{codes:?}");
    let w = who_of(&st, &r);
    let again: Vec<String> = serde_json::from_value(body(&account::recovery_regenerate(&st, &w, net(1)))["recovery_codes"].clone()).unwrap();
    assert!(again.iter().all(|c| c.len() == 9), "a regenerate keeps 8");
    std::fs::remove_dir_all(dir).unwrap();
    // passkey-only → 16, also on regenerate
    let (st, dir) = test_state(true);
    let r = passkey_claim(&st, &mut SoftKey::new());
    let w = who_of(&st, &r);
    let again: Vec<String> = serde_json::from_value(body(&account::recovery_regenerate(&st, &w, net(1)))["recovery_codes"].clone()).unwrap();
    assert!(again.iter().all(|c| c.len() == 19), "{again:?}");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m2_a_recovery_code_signs_in_alone_only_without_a_password() {
    let (st, dir) = test_state(true);
    // M2.4: unclaimed → 409
    assert_eq!(account::recovery_signin(&st, "AAAA-AAAA-AAAA-AAAA", net(3), UA).status, 409);
    let mut k = SoftKey::new();
    let r = passkey_claim(&st, &mut k);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    // M2.1: a valid code → 200, cookies, an admin device, fresh, 9 left; the same code again → 401
    let s = account::recovery_signin(&st, &codes[0].to_lowercase(), net(3), UA);
    let b = body(&s);
    assert_eq!((s.status, b["recovery_left"].clone(), b["next"].clone()), (200, json!(9), json!("/account#passkeys")), "{b}");
    let w = who_of(&st, &s);
    assert_eq!((w.role.as_str(), w.fresh(&st)), ("admin", true));
    let login = audit::tail(&st.db, 1);
    assert_eq!((login[0]["action"].clone(), login[0]["detail"]["first"].clone(), login[0]["detail"]["second"].clone()), (json!("auth.login"), json!("recovery"), json!("recovery")));
    let again = account::recovery_signin(&st, &codes[0], net(3), UA);
    assert_eq!((again.status, body(&again)["why"].clone()), (401, json!("code")));
    // M2.3: 21 wrong codes from one network → 429, and the account's second-factor lock is not set
    let mut last = 0;
    for i in 0..21 {
        last = account::recovery_signin(&st, &format!("WRNG-WRNG-WRNG-{:04}", i), net(4), UA).status;
    }
    assert_eq!(last, 429);
    assert_eq!(account::recovery_signin(&st, &codes[1], net(4), UA).status, 429, "the network stays locked, even for a right code");
    let acc = w.account.clone();
    assert!(limits::locked(&st.db, &limits::mfa_key(&acc), now_ms()).is_none(), "no second-factor lock");
    assert_eq!(passkey_step_up(&st, &w, &mut k).status, 200, "a passkey step-up still works");
    assert_eq!(account::recovery_signin(&st, &codes[1], net(5), UA).status, 200, "another network is not locked");
    // M2.4: lockdown → 403
    st.db.meta_set("lockdown", "1").unwrap();
    assert_eq!(account::recovery_signin(&st, &codes[2], net(6), UA).status, 403);
    st.db.meta_set("lockdown", "0").unwrap();
    // M2.5: the account adds a password → recovery sign-in stops (and uses nothing up); the codes are a second factor
    let fresh = who_dev(&st, &w.did);
    let a = block(account::password_add(&st, &fresh, "Owner@Example.org", "correct horse battery staple 7", net(1)));
    assert_eq!(a.status, 200, "{}", body(&a));
    assert_eq!(state_json(&st)["recovery_signin"], json!(false));
    let left = account::recovery_left(&st, &acc);
    let r = account::recovery_signin(&st, &codes[2], net(6), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("code")));
    assert_eq!(account::recovery_left(&st, &acc), left, "nothing used up");
    assert_eq!(account::second_factor(&st, &acc, None, Some(&codes[2]), net(6), "step_up").ok(), Some("recovery"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m2_a_password_accounts_code_never_signs_in_alone() {
    // M2.2: a password account's valid code → 401 (like a wrong code), and it still works as a second factor
    let (st, dir) = test_state(true);
    let (r, _) = password_claim(&st);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    let acc = who_of(&st, &r).account;
    let s = account::recovery_signin(&st, &codes[0], net(3), UA);
    assert_eq!((s.status, body(&s)), (401, json!({ "error": "that code is not right", "why": "code" })));
    assert!(set_cookie(&s, session::ACCESS_COOKIE).is_none());
    assert_eq!(account::recovery_left(&st, &acc), 10);
    assert_eq!(account::second_factor(&st, &acc, None, Some(&codes[0]), net(3), "step_up").ok(), Some("recovery"));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M3 ------------------------------------------------------------------------------------------------

fn recover_ticket(link: &str) -> String {
    link.rsplit_once("#recover=").unwrap().1.to_string()
}

#[test]
fn m3_the_console_link_makes_a_new_passkey_once() {
    let (st, dir) = test_state(true);
    // M3.4: unclaimed → a clear line
    assert!(account::console_recover(&st, None).unwrap_err().contains("not claimed"));
    let mut old = SoftKey::new();
    let r = passkey_claim(&st, &mut old);
    let old_codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    // the passkey and every code are "lost": the console's link
    let link = account::console_recover(&st, None).unwrap();
    assert!(link.starts_with(&format!("{ORIGIN}/login#recover=")), "{link}");
    let t1 = recover_ticket(&link);
    // M3.3: a second link kills the first
    let t = recover_ticket(&account::console_recover(&st, None).unwrap());
    let r = passkey::recover_begin(&st, &t1, net(7), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("ticket")));
    // M3.1: a new passkey → signed in, admin, fresh; 10 new codes (the old ones die)
    let b = body(&passkey::recover_begin(&st, &t, net(7), UA));
    assert_eq!(b["options"]["publicKey"]["authenticatorSelection"]["residentKey"], "preferred");
    assert_eq!(b["options"]["publicKey"]["excludeCredentials"].as_array().map(Vec::len), Some(1), "the old passkey is excluded");
    let mut new = SoftKey::new();
    let f = passkey::recover_finish(&st, &t, b["challenge"].as_str().unwrap(), &new.register(&b["options"]), Some("new phone"), net(7), UA);
    let fb = body(&f);
    assert_eq!((f.status, fb["next"].clone()), (200, json!("/account#passkeys")), "{fb}");
    let w = who_of(&st, &f);
    assert_eq!((w.role.as_str(), w.fresh(&st)), ("admin", true));
    let codes: Vec<String> = serde_json::from_value(fb["recovery_codes"].clone()).unwrap();
    assert!(codes.len() == 10 && codes.iter().all(|c| c.len() == 19));
    assert_eq!(account::recovery_signin(&st, &old_codes[0], net(8), UA).status, 401, "the old codes died");
    assert_eq!(account::recovery_signin(&st, &codes[0], net(8), UA).status, 200, "the new ones work (M2)");
    assert_eq!(passkey_login(&st, &mut new, net(8)).status, 200, "the new passkey signs in");
    assert_eq!(passkey::list(&st, &w.account).len(), 2, "the old passkey stays listed");
    let login = audit::tail(&st.db, 15);
    assert!(login.iter().any(|e| e["action"] == "auth.login" && e["detail"]["first"] == "console" && e["detail"]["second"] == "passkey"));
    assert!(login.iter().any(|e| e["action"] == "passkey.add" && e["detail"]["via"] == "recover"));
    // M3.2: once — a second use → 401 ticket
    let r = passkey::recover_begin(&st, &t, net(7), UA);
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("ticket")));
    // M3.2: after 10 minutes → 401
    let t3 = recover_ticket(&account::console_recover(&st, None).unwrap());
    st.db.meta_set("recover_expires", &(now_ms() - 1).to_string()).unwrap();
    assert_eq!(passkey::recover_begin(&st, &t3, net(7), UA).status, 401);
    // M3.5: no ticket in the audit
    let all: String = audit::tail(&st.db, 500).iter().map(|e| e.to_string()).collect();
    for x in [&t, &t1, &t3] {
        assert!(!all.contains(x.as_str()), "a ticket in the audit");
    }
    assert!(all.contains("account.recover_link"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m3_the_recover_ticket_qr_answers_for_a_live_link_and_never_burns_it() {
    let (st, dir) = test_state(true);
    assert_eq!(passkey::recover_ticket_info(&st, "x", net(7)).status, 409, "unclaimed");
    passkey_claim(&st, &mut SoftKey::new());
    let t = recover_ticket(&account::console_recover(&st, None).unwrap());
    // a live ticket: the QR of <origin>/login#recover=<ticket>, how long it lives; asked twice, still live
    for _ in 0..2 {
        let r = passkey::recover_ticket_info(&st, &t, net(7));
        let b = body(&r);
        assert_eq!(r.status, 200, "{b}");
        assert!(b["qr_svg"].as_str().unwrap().contains("<svg") && !b["qr_svg"].as_str().unwrap().contains("style="));
        let left = b["expires_in"].as_i64().unwrap();
        assert!(left > 0 && left <= st.idp.t.recover_ms / 1000, "{left}");
    }
    assert!(account::recover_ticket_ok(&st, &t), "not burned");
    // a wrong ticket → 401 ticket
    let r = passkey::recover_ticket_info(&st, "wrong", net(7));
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("ticket")));
    // the ticket still works for the ceremony after the QR was asked
    let b = body(&passkey::recover_begin(&st, &t, net(7), UA));
    let f = passkey::recover_finish(&st, &t, b["challenge"].as_str().unwrap(), &SoftKey::new().register(&b["options"]), None, net(7), UA);
    assert_eq!(f.status, 200, "{}", body(&f));
    // burnt → 401
    let r = passkey::recover_ticket_info(&st, &t, net(7));
    assert_eq!((r.status, body(&r)["why"].clone()), (401, json!("ticket")));
    // expired → 401
    let t2 = recover_ticket(&account::console_recover(&st, None).unwrap());
    assert_eq!(passkey::recover_ticket_info(&st, &t2, net(7)).status, 200);
    st.db.meta_set("recover_expires", &(now_ms() - 1).to_string()).unwrap();
    assert_eq!(passkey::recover_ticket_info(&st, &t2, net(7)).status, 401);
    // never in the audit
    let all: String = audit::tail(&st.db, 500).iter().map(|e| e.to_string()).collect();
    assert!(!all.contains(t.as_str()) && !all.contains(t2.as_str()));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn b1_6_a_password_less_account_without_its_passkey() {
    // B1.6: after a passkey claim and the removal of its only passkey: methods == [], recovery_signin
    let (st, dir) = test_state(true);
    let r = passkey_claim(&st, &mut SoftKey::new());
    let w = who_of(&st, &r);
    let id = passkey::list(&st, &w.account)[0]["id"].as_str().unwrap().to_string();
    assert_eq!(passkey::remove(&st, &w, &id, net(1)).status, 200);
    let s = state_json(&st);
    assert_eq!((s["methods"].clone(), s["recovery_signin"].clone()), (json!([]), json!(true)), "{s}");
    let v = account::view(&st, &w);
    assert_eq!((v["methods"].clone(), v["recovery_signin"].clone()), (json!([]), json!(true)));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn b1_account_methods_is_the_same_array_as_state() {
    for kind in ["password", "passkey", "both"] {
        let (st, dir) = test_state(true);
        let r = if kind == "password" { password_claim(&st).0 } else { passkey_claim(&st, &mut SoftKey::new()) };
        let w = who_of(&st, &r);
        if kind == "both" {
            assert_eq!(block(account::password_add(&st, &w, "o@example.org", "correct horse battery staple 7", net(1))).status, 200);
        }
        let (a, s) = (account::view(&st, &w)["methods"].clone(), state_json(&st)["methods"].clone());
        assert!(a.is_array() && a.as_array().unwrap().iter().all(Value::is_string), "{a}");
        assert_eq!(a, s, "{kind}");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn m3_reset_password_refuses_an_account_without_an_email() {
    let (st, dir) = test_state(true);
    passkey_claim(&st, &mut SoftKey::new());
    let e = block(account::console_reset_password(&st, None)).unwrap_err();
    assert!(e.contains("account recover"), "{e}");
    assert_eq!(state_json(&st)["recovery_signin"], json!(true), "nothing changed");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m3_two_racing_finishes_burn_the_link_once() {
    let (st, dir) = test_state(true);
    let st = Arc::new(st);
    passkey_claim(&st, &mut SoftKey::new());
    let t = recover_ticket(&account::console_recover(&st, None).unwrap());
    let legs: Vec<(String, Value)> = (0..2)
        .map(|_| {
            let b = body(&passkey::recover_begin(&st, &t, net(7), UA));
            (b["challenge"].as_str().unwrap().to_string(), SoftKey::new().register(&b["options"]))
        })
        .collect();
    let got: Vec<u16> = legs.into_iter().map(|(h, c)| passkey::recover_finish(&st, &t, &h, &c, None, net(7), UA).status).collect();
    assert_eq!(got, vec![200, 401]);
    assert_eq!(count(&st, "SELECT count(*) FROM passkeys"), 2, "one new passkey");
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M4 ------------------------------------------------------------------------------------------------

#[test]
fn m4_every_registration_prefers_a_discoverable_credential() {
    let (st, dir) = test_state(true);
    let t = approved(&st);
    let claim_opts = body(&passkey::claim_begin(&st, &t, net(1), UA))["options"].clone();
    let r = passkey_claim(&st, &mut SoftKey::new());
    let w = who_of(&st, &r);
    let acct_opts = body(&passkey::register_begin(&st, &w, None, net(1)))["options"].clone();
    let t = recover_ticket(&account::console_recover(&st, None).unwrap());
    let rec_opts = body(&passkey::recover_begin(&st, &t, net(1), UA))["options"].clone();
    for (what, o) in [("claim", &claim_opts), ("account", &acct_opts), ("recover", &rec_opts)] {
        let sel = &o["publicKey"]["authenticatorSelection"];
        assert_eq!(sel["residentKey"], "preferred", "{what}: {o}");
        assert_eq!(sel["userVerification"], "required", "{what}");
        assert_eq!(sel["requireResidentKey"], false, "{what}: security keys still work");
    }
    // the claim's user: "owner", "<host> owner"
    assert_eq!((claim_opts["publicKey"]["user"]["name"].clone(), claim_opts["publicKey"]["user"]["displayName"].clone()), (json!("owner"), json!(format!("{RP} owner"))));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m4_backup_flags_at_registration_and_sign_in() {
    // synced (BE+BS) → backed_up true, no warning
    let (st, dir) = test_state(true);
    let mut k = SoftKey::new();
    let r = passkey_claim(&st, &mut k);
    let b = body(&r);
    assert_eq!((b["passkey"]["backed_up"].clone(), b["single_device"].clone()), (json!(true), json!(false)), "{b}");
    let acc = who_of(&st, &r).account;
    assert_eq!(passkey::list(&st, &acc)[0]["backed_up"], json!(true));
    // the next sign-in reports "not backed up any more" → stored
    k.bs = false;
    assert_eq!(passkey_login(&st, &mut k, net(2)).status, 200);
    assert_eq!(passkey::list(&st, &acc)[0]["backed_up"], json!(false));
    assert!(passkey::single_device_warning(&st, &acc));
    std::fs::remove_dir_all(dir).unwrap();
    // device-bound (no BE, no BS) → false and the warning
    let (st, dir) = test_state(true);
    let mut k = SoftKey::new();
    k.be = false;
    k.bs = false;
    let r = passkey_claim(&st, &mut k);
    let b = body(&r);
    assert_eq!((b["passkey"]["backed_up"].clone(), b["single_device"].clone()), (json!(false), json!(true)), "{b}");
    let w = who_of(&st, &r);
    assert_eq!(passkey::list(&st, &w.account)[0]["backed_up"], json!(false));
    assert_eq!(account::view(&st, &w)["single_device"], json!(true), "the account page's warning");
    let be: i64 = st.db.with(|c| c.query_row("SELECT backup_eligible FROM passkeys", [], |r| r.get(0))).unwrap();
    assert_eq!(be, 0);
    // a password ends the warning (a second way in)
    let a = block(account::password_add(&st, &w, "o@example.org", "correct horse battery staple 7", net(1)));
    assert_eq!(a.status, 200);
    assert!(!passkey::single_device_warning(&st, &w.account));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m4_a_v101_database_opens_and_old_passkeys_are_unknown() {
    use rusqlite::Connection;
    let dir = std::env::temp_dir().join(format!("v101-{}", crate::v1::crypto::new_id("m")));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("trunk.db");
    {
        // what a v1.0.1 binary leaves: 001, 002, 100 applied, a passkey row without the new columns
        let c = Connection::open(&p).unwrap();
        c.execute_batch("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)").unwrap();
        c.execute_batch("CREATE TABLE schema_migrations (n INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)").unwrap();
        for (n, name, sql) in crate::v1::db::IDP_MIGRATIONS.iter().chain(crate::v1::relay::MIGRATIONS.iter()).filter(|m| [1, 2, 100].contains(&m.0)) {
            c.execute_batch(sql).unwrap();
            c.execute("INSERT INTO schema_migrations (n, name, applied_at) VALUES (?1, ?2, 0)", rusqlite::params![n, name]).unwrap();
        }
        c.execute("INSERT INTO meta (k, v) VALUES ('schema_version', '100')", []).unwrap();
        c.execute("INSERT INTO accounts (id, email, pw_hash, role, created_at) VALUES ('acc_o', NULL, NULL, 'admin', 0)", []).unwrap();
        c.execute("INSERT INTO passkeys (id, account_id, cred_id, public_key, name, created_at) VALUES ('pk_o', 'acc_o', 'c1', x'7b7d', 'old', 0)", []).unwrap();
    }
    let db = crate::v1::db::Db::open(p.to_str().unwrap()).unwrap();
    let ns: Vec<u32> = db.with(|c| c.prepare("SELECT n FROM schema_migrations ORDER BY n")?.query_map([], |r| r.get(0))?.collect()).unwrap();
    assert_eq!(ns, vec![1, 2, 3, 100]);
    let (be, bu): (Option<i64>, Option<i64>) = db.with(|c| c.query_row("SELECT backup_eligible, backed_up FROM passkeys", [], |r| Ok((r.get(0)?, r.get(1)?)))).unwrap();
    assert_eq!((be, bu), (None, None));
    drop(db);
    // through the list and the warning: null, and no warning until its next sign-in
    let (mut st, d2) = test_state(true);
    st.db = crate::v1::db::Db::open(p.to_str().unwrap()).unwrap();
    assert_eq!(passkey::list(&st, "acc_o")[0]["backed_up"], Value::Null);
    assert!(!passkey::single_device_warning(&st, "acc_o"));
    std::fs::remove_dir_all(dir).unwrap();
    std::fs::remove_dir_all(d2).unwrap();
}

// ---- M5 ------------------------------------------------------------------------------------------------

#[test]
fn m5_add_a_password_then_sign_in_with_the_passkey_as_second_factor() {
    let (st, dir) = test_state(true);
    let mut k = SoftKey::new();
    let r = passkey_claim(&st, &mut k);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    let mut w = who_of(&st, &r);
    // M5.3: not fresh → the step-up answer; a member → 403
    w.last_2fa_at = Some(0);
    let a = block(account::password_add(&st, &w, "o@example.org", "correct horse battery staple 7", net(1)));
    assert_eq!((a.status, body(&a)["why"].clone()), (403, json!("step-up")));
    w.last_2fa_at = Some(now_ms());
    w.role = "member".into();
    assert_eq!(block(account::password_add(&st, &w, "o@example.org", "correct horse battery staple 7", net(1))).status, 403);
    w.role = "admin".into();
    // the password policy is signup's
    let a = block(account::password_add(&st, &w, "o@example.org", "short", net(1)));
    assert_eq!((a.status, body(&a)["why"].clone()), (400, json!("password")));
    let a = block(account::password_add(&st, &w, "not an email", "correct horse battery staple 7", net(1)));
    assert_eq!((a.status, body(&a)["why"].clone()), (400, json!("email")));
    // M5.2: added → methods gains password
    let a = block(account::password_add(&st, &w, "O@Example.org", "correct horse battery staple 7", net(1)));
    assert_eq!((a.status, body(&a)["methods"].clone()), (200, json!(["password", "passkey"])), "{}", body(&a));
    assert_eq!(state_json(&st)["methods"], json!(["password", "passkey"]));
    // M5.3: a password exists → 409
    let a = block(account::password_add(&st, &w, "o@example.org", "another horse battery staple 8", net(1)));
    assert_eq!((a.status, body(&a)["why"].clone()), (409, json!("exists")));
    // M5.2: the next password sign-in offers the passkey (and the codes) as the second factor — never
    // a new authenticator on the spot (the password alone never signs in) — and completes
    let l = block(account::login(&st, "o@example.org", "correct horse battery staple 7", net(9)));
    let lb = body(&l);
    assert_eq!((l.status, lb["mfa"].clone()), (200, json!(["passkey", "recovery"])), "{lb}");
    assert!(lb.get("enroll").is_none(), "no authenticator enrolled on the spot: {lb}");
    let mt = lb["mfa_ticket"].as_str().unwrap().to_string();
    assert_eq!(account::mfa(&st, &mt, Some("123456"), None, net(9), UA).status, 401, "no TOTP to give");
    let b = body(&passkey::auth_begin(&st, Err(session::deny(crate::v1::paseto::Why::Missing)), passkey::Intent::Mfa, Some(&mt), net(9)));
    let cred = k.assert(&b["options"]);
    let f = passkey::auth_finish(&st, Err(session::deny(crate::v1::paseto::Why::Missing)), passkey::Intent::Mfa, b["challenge"].as_str().unwrap(), &cred, Some(&mt), net(9), UA);
    assert_eq!(f.status, 200, "{}", body(&f));
    let e = audit::tail(&st.db, 1);
    assert_eq!((e[0]["detail"]["first"].clone(), e[0]["detail"]["second"].clone()), (json!("password"), json!("passkey")));
    // and with a recovery code as the second factor (M2.5)
    let l = block(account::login(&st, "o@example.org", "correct horse battery staple 7", net(9)));
    let mt = body(&l)["mfa_ticket"].as_str().unwrap().to_string();
    let m = account::mfa(&st, &mt, None, Some(&codes[0]), net(9), UA);
    assert_eq!(m.status, 200, "{}", body(&m));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m5_a_passkey_only_admin_steps_up_with_the_passkey_or_a_code() {
    // M5.4 (server half): the admin page's step-up — passkey, or a 16-character code
    let (st, dir) = test_state(true);
    let mut k = SoftKey::new();
    let r = passkey_claim(&st, &mut k);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    let w = who_of(&st, &r);
    assert_eq!(passkey_step_up(&st, &w, &mut k).status, 200);
    let s = account::step_up(&st, &w, None, Some(&codes[3]), net(1));
    assert_eq!((s.status, body(&s)["recovery_left"].clone()), (200, json!(9)));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn m5_an_authenticator_code_on_an_account_without_one_is_refused_and_never_locks() {
    // 12-02 18:39 (coordinator eval 12-03, R3): the "confirm it's you" screen asked a passkey-only
    // owner for a 6-digit code; five tries locked them out for 15 minutes. Each try is a 400
    // `no-authenticator` now, never counted: 6 tries, no lock, and the factors they have still work.
    let (st, dir) = test_state(true);
    let mut k = SoftKey::new();
    let r = passkey_claim(&st, &mut k);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    let w = who_of(&st, &r);
    for i in 0..6 {
        let s = account::step_up(&st, &w, Some("123456"), None, net(1));
        assert_eq!((s.status, body(&s)["why"].clone()), (400, json!("no-authenticator")), "try {i}: {}", body(&s));
    }
    assert!(limits::locked(&st.db, &limits::mfa_key(&w.account), now_ms()).is_none(), "no second-factor lock");
    assert!(limits::locked(&st.db, &limits::net_key(net(1)), now_ms()).is_none(), "no network lock");
    let s = account::step_up(&st, &w, None, Some(&codes[0]), net(1));
    assert_eq!(s.status, 200, "a recovery code still steps up: {}", body(&s));
    assert_eq!(passkey_step_up(&st, &w, &mut k).status, 200, "the passkey still steps up");
    std::fs::remove_dir_all(dir).unwrap();

    // an account WITH an authenticator: wrong codes still count, 5 → 429
    let (st, dir) = test_state(true);
    let (r, _seed) = password_claim(&st);
    let w = who_of(&st, &r);
    let mut last = 0;
    for _ in 0..5 {
        last = account::step_up(&st, &w, Some("000000"), None, net(2)).status;
    }
    assert_eq!(last, 429, "wrong authenticator codes still lock");
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- U1 ------------------------------------------------------------------------------------------------

fn claimed_with_everything(st: &Arc<State>) -> (Resp, SoftKey) {
    let mut k = SoftKey::new();
    let r = passkey_claim(st, &mut k);
    let acc: String = st.db.with(|c| c.query_row("SELECT id FROM accounts", [], |r| r.get(0))).unwrap();
    // a second device, a QR, a failure in limits, a pending recover link, a root row
    session::create_device(st, &acc, "member", "qr", net(1), UA, false).unwrap();
    super::pair::console_mint_qr(st, "member").unwrap();
    limits::fail(&st.db, &limits::net_key(net(30)), limits::Kind::Net, &st.idp.t, now_ms());
    account::console_recover(st, None).unwrap();
    st.db
        .with(|c| {
            c.execute(
                "INSERT INTO roots (id, name, hostname, os, arch, root_pub, wg_pub, wg_addr, peer_token_hash, enrolled_at)
                 VALUES ('rt_u1', 'alpha', 'alpha', 'linux', 'x86_64', 'rp1', 'wp1', '10.77.0.2', 'h', 0)",
                [],
            )
        })
        .unwrap();
    (r, k)
}

fn snapshot(st: &State) -> Vec<i64> {
    ["accounts", "devices WHERE revoked_at IS NULL", "passkeys", "recovery_codes", "roots WHERE revoked_at IS NULL", "refresh_tokens WHERE retired_at IS NULL", "limits"]
        .iter()
        .map(|t| count(st, &format!("SELECT count(*) FROM {t}")))
        .collect()
}

#[test]
fn u1_web_gates_refuse_and_change_nothing() {
    let (st, dir) = test_state(false);
    let st = Arc::new(st);
    let (r, _) = claimed_with_everything(&st);
    let mut w = who_of(&st, &r);
    let before = snapshot(&st);
    // U1.6: a member → 403
    w.role = "member".into();
    let x = unclaim::http(&st, &w, RP, net(1));
    assert_eq!((x.status, body(&x)["why"].clone()), (403, json!("role")));
    w.role = "admin".into();
    // a second factor 121 s old → the step-up answer (120 s); the 10-minute freshness is not enough
    w.last_2fa_at = Some(now_ms() - 121_000);
    assert!(w.fresh(&st));
    let x = unclaim::http(&st, &w, RP, net(1));
    let xb = body(&x);
    assert_eq!((x.status, xb["step_up"].clone(), xb["max_age_s"].clone(), xb["why"].clone()), (403, json!(true), json!(120), json!("step-up")), "{xb}");
    // a wrong name → 400
    w.last_2fa_at = Some(now_ms() - 1_000);
    let x = unclaim::http(&st, &w, "ljoolq", net(1));
    assert_eq!((x.status, body(&x)["why"].clone()), (400, json!("confirm")));
    assert!(st.claimed());
    assert_eq!(snapshot(&st), before, "nothing changed");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn u1_web_unclaim_is_a_full_reset_and_a_new_claim_works() {
    let (st, dir) = test_state(false);
    let st = Arc::new(st);
    let (r, mut k) = claimed_with_everything(&st);
    let access = set_cookie(&r, session::ACCESS_COOKIE).unwrap();
    let refresh = set_cookie(&r, session::REFRESH_COOKIE).unwrap();
    st.db.meta_set("lockdown", "0").unwrap();
    // a passkey step-up just now, then the unclaim (the host typed in another case)
    let w = who_of(&st, &r);
    assert_eq!(passkey_step_up(&st, &w, &mut k).status, 200);
    let w = who_tok(&st, &access, net(1)).unwrap();
    let x = unclaim::http(&st, &w, &RP.to_uppercase(), net(1));
    let xb = body(&x);
    assert_eq!((x.status, xb["roots_revoked"].clone(), xb["devices_revoked"].clone(), xb["next"].clone()), (200, json!(1), json!(2), json!("/claim")), "{xb}");
    assert!(x.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("set-cookie") && v.starts_with("bifrost_device=;")), "cookies cleared");
    // U1.1: unclaimed, no roots; a claim code with 5 tries left
    let s = state_json(&st);
    assert_eq!((s["claimed"].clone(), s["has_roots"].clone()), (json!(false), json!(false)), "{s}");
    assert!(s.get("methods").is_none());
    let cc = claim::current(&st).unwrap();
    assert_eq!(cc["attempts_left"], 5);
    assert!(dir.join("cred/claim").exists(), "the claim file is back");
    // every identity table is empty; the root row stays, revoked (ids and keys never reused)
    for t in unclaim::DELETE_ORDER {
        assert_eq!(count(&st, &format!("SELECT count(*) FROM {t}")), 0, "{t}");
    }
    let why: String = st.db.with(|c| c.query_row("SELECT revoked_why FROM roots WHERE id = 'rt_u1'", [], |r| r.get(0))).unwrap();
    assert_eq!(why, "trunk unclaimed");
    for k in unclaim::META_KEYS {
        assert!(st.db.meta_get(k).is_none(), "{k}");
    }
    // U1.2: the old access and refresh tokens are refused
    assert!(who_tok(&st, &access, net(1)).is_err());
    assert!(session::refresh(&st, Some(&refresh), net(1)).is_err());
    // U1.4: the audit chain verifies and its last entry is trunk.unclaim
    assert!(audit::verify(&st.db).is_ok());
    let last = audit::tail(&st.db, 1);
    assert_eq!((last[0]["action"].clone(), last[0]["detail"]["via"].clone(), last[0]["detail"]["roots"].clone()), (json!("trunk.unclaim"), json!("web"), json!(1)));
    assert!(count(&st, "SELECT count(*) FROM audit WHERE action = 'claim.complete'") == 1, "the old rows stay");
    // U1.5: a fresh claim with a password works and sees nothing of the old owner
    let (r2, _) = password_claim(&st);
    let w2 = who_of(&st, &r2);
    assert_ne!(w2.account, w.account);
    assert_eq!(body(&super::devices::list(&st, &w2))["devices"].as_array().map(Vec::len), Some(1));
    assert_eq!(account::recovery_left(&st, &w2.account), 10);
    assert!(passkey::list(&st, &w2.account).is_empty());
    assert!(!crate::v1::relay::has_roots(&st));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn u1_console_unclaim_in_lockdown_lifts_it_then_a_passkey_claim_works() {
    let (st, dir) = test_state(true);
    let st = Arc::new(st);
    claimed_with_everything(&st);
    super::devices::kill_all(&st, None, None, true, None, "console").unwrap();
    assert!(st.lockdown());
    // U1.8: without --yes nothing changes; with it, the same end state, the lockdown lifted
    let before = snapshot(&st);
    assert!(unclaim::console(&st, false).unwrap().contains("nothing changed"));
    assert_eq!(snapshot(&st), before);
    let out = unclaim::console(&st, true).unwrap();
    assert!(out.contains("1 computer(s)") && out.contains("claim-link"), "{out}");
    assert!(!st.claimed() && !st.lockdown());
    assert_eq!(claim::current(&st).unwrap()["attempts_left"], 5);
    let last = audit::tail(&st.db, 1);
    assert_eq!((last[0]["action"].clone(), last[0]["detail"]["via"].clone()), (json!("trunk.unclaim"), json!("console")));
    assert!(audit::verify(&st.db).is_ok());
    // U1.5: claim again with a passkey
    let r = passkey_claim(&st, &mut SoftKey::new());
    assert_eq!(r.status, 200, "{}", body(&r));
    assert_eq!(state_json(&st)["methods"], json!(["passkey"]));
    assert!(unclaim::console(&st, true).is_ok(), "and again");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn u1_a_fault_in_the_transaction_changes_nothing() {
    // U1.7: a fault injected in the middle of the transaction (a trigger refuses the account delete)
    let (st, dir) = test_state(false);
    let st = Arc::new(st);
    let (r, _) = claimed_with_everything(&st);
    let w = who_of(&st, &r);
    let before = snapshot(&st);
    let epoch = st.kill_epoch();
    let audits = count(&st, "SELECT count(*) FROM audit");
    st.db.with(|c| c.execute_batch("CREATE TRIGGER fault BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'injected fault'); END;")).unwrap();
    let x = unclaim::http(&st, &w, RP, net(1));
    assert_eq!(x.status, 500, "{}", body(&x));
    assert!(unclaim::console(&st, true).unwrap_err().contains("injected fault"));
    assert!(st.claimed());
    assert_eq!(snapshot(&st), before, "same devices, roots, credentials");
    assert_eq!(st.kill_epoch(), epoch);
    assert!(st.db.meta_get("recover_hash").is_some());
    assert_eq!(count(&st, "SELECT count(*) FROM audit"), audits, "no trunk.unclaim");
    assert!(who_tok(&st, &set_cookie(&r, session::ACCESS_COOKIE).unwrap(), net(1)).is_ok(), "the session still works");
    std::fs::remove_dir_all(dir).unwrap();
}
