//! v1.1 server rules as unit tests (claim-flow-spec.md §14 row 1): B1 (the methods list), M1 (the
//! claim ticket answers the link as a QR), M2 (8-character codes for a password account), M3 (a
//! reset-password guard), M4 (a v1.0.1 database opens and its migration runs), M5 (a password
//! account's codes are a second factor only), U1 (the unclaim transaction, the gates, a fault
//! injected).
//!
//! Passkeys (claim with a passkey, the passkey ceremonies, backup flags, passkey-only accounts and
//! their 16-character codes) are DEFERRED to `feat/passkey-login`: their tests live there, on that
//! branch. What is tested here is the shipped email + password/2FA claim path (v1.1.9: the
//! passkey-free line).

use std::net::IpAddr;
use std::sync::Arc;

use serde_json::{json, Value};

use super::session::{self, tests::test_state, Who};
use super::{account, audit, claim, limits, unclaim};
use crate::v1::db::now_ms;
use crate::v1::http::Resp;
use crate::v1::server::State;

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

fn who_of(st: &State, r: &Resp) -> Who {
    who_tok(st, &set_cookie(r, session::ACCESS_COOKIE).expect("access cookie"), net(1)).unwrap()
}

fn block<F: std::future::Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(f)
}

fn count(st: &State, sql: &str) -> i64 {
    st.db.with(|c| c.query_row(sql, [], |r| r.get(0))).unwrap()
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

// ---- B1 ------------------------------------------------------------------------------------------------

#[test]
fn b1_methods_for_a_password_account() {
    // B1.1 unclaimed: no methods key
    let (st, dir) = test_state(true);
    let s = state_json(&st);
    assert!(s.get("methods").is_none() && s.get("recovery_signin").is_none(), "{s}");
    // B1.2 a password account: ["password"], no standalone recovery sign-in (passkey-only accounts,
    // the other B1 kinds, are deferred to feat/passkey-login with the passkey claim itself)
    let (r, _) = password_claim(&st);
    let s = state_json(&st);
    assert_eq!((s["methods"].clone(), s["recovery_signin"].clone()), (json!(["password"]), json!(false)), "{s}");
    let w = who_of(&st, &r);
    assert_eq!(account::view(&st, &w)["methods"], json!(["password"]));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn b1_account_methods_is_the_same_array_as_state() {
    let (st, dir) = test_state(true);
    let r = password_claim(&st).0;
    let w = who_of(&st, &r);
    let (a, s) = (account::view(&st, &w)["methods"].clone(), state_json(&st)["methods"].clone());
    assert!(a.is_array() && a.as_array().unwrap().iter().all(Value::is_string), "{a}");
    assert_eq!(a, s);
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M1 ------------------------------------------------------------------------------------------------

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
fn m2_code_lengths_for_a_password_account() {
    // M2.6: password account → 8 characters, also on regenerate (the 16-character passkey-only
    // codes are deferred to feat/passkey-login)
    let (st, dir) = test_state(true);
    let (r, _) = password_claim(&st);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    assert!(codes.iter().all(|c| c.len() == 9 && c.as_bytes()[4] == b'-'), "{codes:?}");
    let w = who_of(&st, &r);
    let again: Vec<String> = serde_json::from_value(body(&account::recovery_regenerate(&st, &w, net(1)))["recovery_codes"].clone()).unwrap();
    assert!(again.iter().all(|c| c.len() == 9), "a regenerate keeps 8");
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

#[test]
fn m3_reset_password_refuses_an_account_without_an_email() {
    let (st, dir) = test_state(true);
    // an account with no email (the OAuth shape): a random password is refused
    st.db
        .with(|c| c.execute("INSERT INTO accounts (id, email, pw_hash, role, created_at) VALUES ('acc_n', NULL, NULL, 'admin', 0)", []))
        .unwrap();
    let e = block(account::console_reset_password(&st, None)).unwrap_err();
    assert!(e.contains("no email"), "{e}");
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M4 ------------------------------------------------------------------------------------------------

#[test]
fn m4_a_v101_database_opens_and_migration_003_runs() {
    use rusqlite::Connection;
    let dir = std::env::temp_dir().join(format!("v101-{}", crate::v1::crypto::new_id("m")));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("trunk.db");
    {
        // what a v1.0.1 binary leaves: 001, 002, 100 applied (a passkey row without the new
        // columns is what v1.1.0–v1.1.8 could hold; the passkeys themselves are deferred)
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
    // migration 003 adds its columns; an old passkey row keeps them null
    let (be, bu): (Option<i64>, Option<i64>) = db.with(|c| c.query_row("SELECT backup_eligible, backed_up FROM passkeys", [], |r| Ok((r.get(0)?, r.get(1)?)))).unwrap();
    assert_eq!((be, bu), (None, None));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- M5 ------------------------------------------------------------------------------------------------

#[test]
fn m5_a_password_accounts_code_is_a_second_factor_only() {
    // M5: the password sign-in's second step takes TOTP or a recovery code — never enrols an
    // authenticator on the spot (the passkey second factor is deferred to feat/passkey-login)
    let (st, dir) = test_state(true);
    let (r, seed) = password_claim(&st);
    let codes: Vec<String> = serde_json::from_value(body(&r)["recovery_codes"].clone()).unwrap();
    // the second step answers with the mfa list and no enrol (the authenticator exists)
    let l = block(account::login(&st, "owner@example.org", "correct horse battery staple 7", net(9)));
    let lb = body(&l);
    assert_eq!((l.status, lb["mfa"].clone()), (200, json!(["totp", "recovery"])), "{lb}");
    assert!(lb.get("enroll").is_none(), "no authenticator enrolled on the spot: {lb}");
    // the TOTP code completes it (a fresh step: the claim already consumed its own)
    let mt = lb["mfa_ticket"].as_str().unwrap().to_string();
    let code = super::totp::code_at(&seed, now_ms() / 1000 + 30);
    let m = account::mfa(&st, &mt, Some(&code), None, net(9), UA);
    assert_eq!(m.status, 200, "{}", body(&m));
    let e = audit::tail(&st.db, 1);
    assert_eq!((e[0]["detail"]["first"].clone(), e[0]["detail"]["second"].clone()), (json!("password"), json!("totp")));
    // and with a recovery code as the second factor
    let l = block(account::login(&st, "owner@example.org", "correct horse battery staple 7", net(9)));
    let mt = body(&l)["mfa_ticket"].as_str().unwrap().to_string();
    let m = account::mfa(&st, &mt, None, Some(&codes[0]), net(9), UA);
    assert_eq!(m.status, 200, "{}", body(&m));
    std::fs::remove_dir_all(dir).unwrap();
}

// ---- U1 ------------------------------------------------------------------------------------------------

fn claimed_with_everything(st: &Arc<State>) -> (Resp, Vec<u8>) {
    let (r, seed) = password_claim(st);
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
    (r, seed)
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
    let (r, seed) = claimed_with_everything(&st);
    let access = set_cookie(&r, session::ACCESS_COOKIE).unwrap();
    let refresh = set_cookie(&r, session::REFRESH_COOKIE).unwrap();
    st.db.meta_set("lockdown", "0").unwrap();
    // a TOTP step-up just now (a fresh step: the claim consumed its own), then the unclaim
    // (the host typed in another case)
    let w = who_of(&st, &r);
    let code = super::totp::code_at(&seed, now_ms() / 1000 + 30);
    assert_eq!(account::step_up(&st, &w, Some(&code), None, net(1)).status, 200);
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
    assert_eq!(count(&st, "SELECT count(*) FROM passkeys"), 0);
    assert!(!crate::v1::relay::has_roots(&st));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn u1_console_unclaim_in_lockdown_lifts_it_then_a_claim_works() {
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
    // U1.5: claim again with a password
    let r = password_claim(&st).0;
    assert_eq!(r.status, 200, "{}", body(&r));
    assert_eq!(state_json(&st)["methods"], json!(["password"]));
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

#[test]
fn passkey_endpoints_and_shell_assets_are_absent_on_release_line() {
    use tokio::io::AsyncReadExt as _;

    let (st, dir) = test_state(false);
    let st = Arc::new(st);
    let origin = st.cfg.origin().to_string();
    block(async {
        for path in [
            "/t/auth/passkey/begin",
            "/t/auth/passkey/finish",
            "/t/claim/passkey/begin",
            "/t/claim/passkey/finish",
            "/t/account/passkeys/begin",
            "/t/account/passkeys/finish",
        ] {
            let raw = format!(
                "POST {path} HTTP/1.1\r\nHost: {RP}\r\nOrigin: {origin}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n"
            );
            let req = crate::v1::http::parse_head(raw.as_bytes()).unwrap();
            let (mut client, server) = tokio::io::duplex(4096);
            let inc = crate::v1::server::Incoming {
                io: Box::new(server),
                head: raw.into_bytes(),
                rest: b"{}".to_vec(),
                req,
                peer: "127.0.0.1:44444".parse().unwrap(),
                ip: net(1),
                tls: true,
                t0: std::time::Instant::now(),
                st: Some(st.clone()),
            };
            super::api::handle(st.clone(), inc).await;
            let mut resp = Vec::new();
            client.read_to_end(&mut resp).await.unwrap();
            let resp_s = String::from_utf8_lossy(&resp);
            assert!(
                resp_s.starts_with("HTTP/1.1 404 "),
                "{path} must return 404 on the passkey-free release line, got: {resp_s}"
            );
        }
    });
    let js = crate::v1::shell::asset("shell.js");
    let js_s = std::str::from_utf8(&js.body).unwrap();
    for gone in ["/t/auth/passkey/", "/t/claim/passkey/", "/t/account/passkeys/", "navigator.credentials", "PublicKeyCredential"] {
        assert!(!js_s.contains(gone), "shell.js must not ship passkey/WebAuthn code ({gone})");
    }
    let rel_sh = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../scripts/release.sh")).unwrap();
    assert!(
        rel_sh.contains("install -m 755 \"$T/trunk/release/trunk\" \"$STAGE/bin/bifrost-net\"")
            && rel_sh.contains("install -m 755 \"$T/trunk-root/release/trunk\" \"$STAGE/bin/bifrost-net-root\"")
            && !rel_sh.contains("$T/trunk/release/bifrost-net")
            && !rel_sh.contains("$T/trunk-root/release/bifrost-net"),
        "scripts/release.sh must stage the compiled `trunk` binary, never a stale cached `bifrost-net`"
    );
    // the same trap in the gates: since 1d705a42 cargo makes `trunk`, so a sim or ladder defaulting to
    // target/release/bifrost-net tests whatever old build sits there (tree-next's held an 11-16 one)
    let repo = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
    let mut stack = vec![std::path::PathBuf::from(format!("{repo}/sim")), std::path::PathBuf::from(format!("{repo}/scripts"))];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                if !p.ends_with("node_modules") { stack.push(p); }
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&p) else { continue };
            for stale in ["target/release/bifrost-net", "target/root/release/bifrost-net"] {
                assert!(
                    !text.contains(stale) || p.ends_with("release.sh"),
                    "{} still points at the pre-rename cargo output {stale} (cargo makes `trunk`)",
                    p.display()
                );
            }
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
}
