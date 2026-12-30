//! v1.1 U1 · Unclaim: a full reset of the trunk's ownership. The account, every credential, every
//! device and every root go; the claim code rotates again. Roots go with it: otherwise the next
//! claimant would be admin over computers that trusted the previous owner.
//!
//!   web      POST /t/unclaim {confirm}: an admin device, a second factor on this device ≤ 120 s
//!            old (TOTP, recovery code or passkey — the 10-minute window is not enough), and the
//!            trunk's host name typed (case-insensitive)
//!   console  `trunk-ctl unclaim` (what would go), `trunk-ctl unclaim --yes` (root on the server)
//!
//! One transaction: every live root revoked (rows stay — ids and keys are never reused), the
//! kill-switch's writes (devices revoked, QRs and enrollments burned, kill epoch raised), then the
//! identity tables emptied child-first (foreign keys are on), meta `claimed_at`, `lockdown`,
//! `recover_hash`, `recover_expires` removed, the claim row reset. After the commit: each root's
//! link is cut (`root.revoked`), the kill-switch's live cut, the in-memory second-factor state and
//! the claim runtime reset, a new claim code. The audit keeps everything (append-only): the last
//! entry is `trunk.unclaim`.

use std::net::IpAddr;
use std::sync::Arc;

use rusqlite::params;
use serde_json::json;

use super::audit::Entry;
use super::session::{self, Who};
use super::{claim, devices};
use crate::v1::db::now_ms;
use crate::v1::http::Resp;
use crate::v1::relay;
use crate::v1::server::State;

/// Emptied in this order (children first: `db.rs` turns foreign keys on).
pub const DELETE_ORDER: &[&str] = &[
    "refresh_tokens", "pins_seen", "pair_tokens", "auth_challenges", "passkeys", "oauth_ids", "recovery_codes", "totp", "devices", "accounts", "limits",
];

/// meta keys that belong to the owner (the kill epoch and the schema stay).
pub const META_KEYS: &[&str] = &["claimed_at", "lockdown", "recover_hash", "recover_expires", "roles", "roles_seq"];

/// What an unclaim would take: the account's label, the live roots, the active devices.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Summary {
    pub account: String,
    pub roots: i64,
    pub devices: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Done {
    pub roots: Vec<String>,
    pub devices: usize,
    pub epoch: u64,
}

pub fn summary(st: &State) -> Summary {
    let account: Option<String> = st
        .db
        .with(|c| c.query_row("SELECT email FROM accounts ORDER BY created_at LIMIT 1", [], |r| r.get::<_, Option<String>>(0)))
        .ok()
        .flatten();
    let roots = if st.db.table_exists("roots") {
        st.db.with(|c| c.query_row("SELECT count(*) FROM roots WHERE revoked_at IS NULL", [], |r| r.get(0))).unwrap_or(0)
    } else {
        0
    };
    let devices = st.db.with(|c| c.query_row("SELECT count(*) FROM devices WHERE revoked_at IS NULL", [], |r| r.get(0))).unwrap_or(0);
    Summary { account: account.unwrap_or_else(|| "owner".into()), roots, devices }
}

/// The unclaim itself (both doors). Err = nothing changed (the transaction rolled back).
pub fn run(st: &Arc<State>, via: &str, by_account: Option<&str>, by_device: Option<&str>, ip: Option<IpAddr>) -> Result<Done, String> {
    if !st.claimed() {
        return Err("this trunk is not claimed — nothing to unclaim".into());
    }
    let now = now_ms();
    let has_roots = st.db.table_exists("roots");
    let has_enrollments = st.db.table_exists("enrollments");
    let (roots, devs, epoch) = st.db.with(|c| {
        let tx = c.transaction()?;
        let mut roots: Vec<String> = vec![];
        if has_roots {
            let mut s = tx.prepare("SELECT id FROM roots WHERE revoked_at IS NULL ORDER BY enrolled_at, id")?;
            roots = s.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            drop(s);
            tx.execute(
                "UPDATE roots SET revoked_at = ?1, revoked_by = ?2, revoked_why = 'trunk unclaimed' WHERE revoked_at IS NULL",
                params![now, by_device.unwrap_or("console")],
            )?;
        }
        let (epoch, devs, _, _) = devices::kill_tx(&tx, by_device, false, has_enrollments, now, "trunk unclaimed")?;
        for t in DELETE_ORDER {
            tx.execute(&format!("DELETE FROM {t}"), [])?;
        }
        for k in META_KEYS {
            tx.execute("DELETE FROM meta WHERE k = ?1", [k])?;
        }
        tx.execute(
            "UPDATE claim SET attempts_total = 0, locked = 0, code_hash = NULL, rotated_at = NULL, ticket_hash = NULL, ticket_expires = NULL, ticket_state = NULL
             WHERE id = 1",
            [],
        )?;
        tx.commit()?;
        Ok((roots, devs, epoch))
    })?;
    // after the commit: the live side follows the database
    let hub = relay::hub(st);
    for r in &roots {
        hub.root_revoked(r);
    }
    devices::kill_live(st, epoch);
    *st.idp.claim.lock().unwrap_or_else(|e| e.into_inner()) = claim::Runtime::default();
    claim::start(st);
    let mut e = Entry::new("trunk.unclaim").detail(json!({ "via": via, "roots": roots.len(), "devices": devs, "epoch": epoch }));
    if let Some(a) = by_account {
        e = e.account(a);
    }
    if let Some(d) = by_device {
        e = e.device(d);
    }
    if let Some(ip) = ip {
        e = e.ip(ip);
    }
    super::audit(st, e);
    Ok(Done { roots, devices: devs, epoch })
}

/// The second factor on this device is recent enough for an unclaim (≤ 120 s).
pub fn fresh_enough(st: &State, who: &Who, now: i64) -> bool {
    who.last_2fa_at.is_some_and(|t| t <= now && now - t <= st.idp.t.unclaim_fresh_ms)
}

/// POST /t/unclaim {confirm} → {ok, roots_revoked, devices_revoked, next:"/claim"} + cleared cookies.
pub fn http(st: &Arc<State>, who: &Who, confirm: &str, ip: IpAddr) -> Resp {
    if who.role != "admin" {
        return Resp::json(403, &json!({ "error": "only an admin device can unclaim the trunk", "why": "role" }));
    }
    if !fresh_enough(st, who, now_ms()) {
        let max = st.idp.t.unclaim_fresh_ms / 1000;
        return Resp::json(
            403,
            &json!({ "error": format!("confirm with your second factor first (within {max} s)"), "why": "step-up", "step_up": true, "max_age_s": max }),
        );
    }
    if !confirm.trim().eq_ignore_ascii_case(&st.cfg.host()) {
        return Resp::json(400, &json!({ "error": "type the trunk's name to confirm", "why": "confirm", "host": st.cfg.host() }));
    }
    match run(st, "web", Some(&who.account), Some(&who.did), Some(ip)) {
        Ok(d) => session::clear_cookies(Resp::json(
            200,
            &json!({ "ok": true, "roots_revoked": d.roots.len(), "devices_revoked": d.devices, "next": "/claim" }),
        )),
        Err(e) => Resp::json(500, &json!({ "error": e })),
    }
}

/// `trunk-ctl unclaim [--yes]`
pub fn console(st: &Arc<State>, yes: bool) -> Result<String, String> {
    if !st.claimed() {
        return Err("this trunk is not claimed — nothing to unclaim".into());
    }
    let s = summary(st);
    if !yes {
        return Ok(format!(
            "unclaim would remove: the account {}, {} computer(s) and {} device(s), authenticator and recovery codes; \
             the computers' keys are refused for good (each can join again with `bash root.sh --rejoin`), and the claim starts over.\n\
             nothing changed — to do it: sudo trunk-ctl unclaim --yes",
            s.account, s.roots, s.devices
        ));
    }
    let d = run(st, "console", None, None, None)?;
    Ok(format!(
        "trunk unclaimed: the account {} is gone, {} computer(s) and {} device(s) revoked; a new claim is open — sudo trunk-ctl claim-link --qr",
        s.account,
        d.roots.len(),
        d.devices
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v1::idp::session::tests::test_state;

    fn claimed(st: &State) -> String {
        st.db
            .with(|c| c.execute("INSERT INTO accounts (id, email, pw_hash, role, created_at) VALUES ('acc_u', 'o@example.org', 'x', 'admin', 0)", []))
            .unwrap();
        st.db.meta_set("claimed_at", "1").unwrap();
        "acc_u".into()
    }

    fn rows(st: &State, t: &str) -> i64 {
        st.db.with(|c| c.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0))).unwrap()
    }

    #[test]
    fn the_delete_order_covers_every_identity_table_child_first() {
        // every table that names an account or a device is emptied, and a child before its parent
        let (st, dir) = test_state(false);
        let fks: Vec<(String, String)> = st
            .db
            .with(|c| {
                let mut out = vec![];
                for t in DELETE_ORDER {
                    let mut s = c.prepare(&format!("SELECT \"table\" FROM pragma_foreign_key_list('{t}')"))?;
                    for p in s.query_map([], |r| r.get::<_, String>(0))? {
                        out.push((t.to_string(), p?));
                    }
                }
                Ok(out)
            })
            .unwrap();
        assert!(!fks.is_empty());
        for (child, parent) in fks {
            let (ci, pi) = (DELETE_ORDER.iter().position(|t| *t == child).unwrap(), DELETE_ORDER.iter().position(|t| *t == parent));
            assert!(pi.is_some_and(|p| p > ci), "{child} → {parent}: the parent is emptied after the child");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn console_without_yes_changes_nothing_and_a_claimed_check_comes_first() {
        let (st, dir) = test_state(false);
        let st = Arc::new(st);
        assert!(console(&st, true).unwrap_err().contains("not claimed"));
        let acc = claimed(&st);
        session::create_device(&st, &acc, "admin", "login", "203.0.113.5".parse().unwrap(), "", true).unwrap();
        let before = super::super::audit::tail(&st.db, 1);
        let out = console(&st, false).unwrap();
        assert!(out.contains("o@example.org") && out.contains("0 computer(s) and 1 device(s)") && out.contains("--yes"), "{out}");
        assert!(st.claimed());
        assert_eq!(rows(&st, "devices"), 1);
        assert_eq!(super::super::audit::tail(&st.db, 1), before, "nothing written");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
