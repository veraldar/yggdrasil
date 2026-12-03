//! F1 · Claim (spec §5.6): a rotating 6-digit code (300 s; the previous one stays valid ≤15 s),
//! held only in `<cred_dir>/claim` (0600) and as a peppered hash in the db. The agent reads it
//! (`trunk-ctl claim-code --json`), `POST /t/claim/begin {code}` → a ticket (32 B, 10 min) →
//! `/claim#t=<ticket>` → approve → signup → TOTP confirm → claimed: `/claim` answers 410 and the
//! rotation stops for good. 5 wrong codes in total, across rotations → locked until
//! `trunk-ctl claim-reset`.

use std::net::IpAddr;

use rusqlite::{params, OptionalExtension};
use serde_json::json;

use super::audit::Entry;
use super::limits::{self, Kind};
use crate::v1::crypto::{b64u, ct_eq, random_below, random_bytes, sha256_hex};
use crate::v1::db::now_ms;
use crate::v1::server::State;

pub const MAX_WRONG: i64 = 5;

#[derive(Default, Debug)]
pub struct Runtime {
    pub code: Option<String>,
    pub rotated_at: i64,
    /// the previous code and until when it still counts
    pub prev: Option<(String, i64)>,
    /// the digits the live ticket was begun with (display on /claim), and who began it
    pub ticket_code: Option<String>,
    pub ticket_via: Option<&'static str>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Err {
    Gone,
    Locked,
    TooMany(i64),
    Wrong(i64),
    BadTicket(Dead),
    State(&'static str),
}

/// Why a claim link no longer works (`at`: when, ms). A claim link lives 10 minutes and there is ONE live
/// link: each new one (`trunk-ctl claim-link`, or an agent's code) replaces the last. Until 1.1.2 every dead
/// link said only "not valid (expired or used)" — on 2 Dec a link died in the owner's hands because another
/// one was minted, and nothing said so.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Dead {
    Expired { at: i64 },
    Replaced { at: i64 },
    Refused { at: i64 },
    Reset { at: i64 },
    Unknown,
}

/// The one way to a fresh claim link: the console on the server (it makes the link and its QR).
pub const FRESH: &str = "sudo trunk-ctl claim-link --qr";

impl Dead {
    pub fn word(&self) -> &'static str {
        match self {
            Dead::Expired { .. } => "expired",
            Dead::Replaced { .. } => "replaced",
            Dead::Refused { .. } => "refused",
            Dead::Reset { .. } => "reset",
            Dead::Unknown => "unknown",
        }
    }

    fn at(&self) -> Option<i64> {
        match *self {
            Dead::Expired { at } | Dead::Replaced { at } | Dead::Refused { at } | Dead::Reset { at } => Some(at),
            Dead::Unknown => None,
        }
    }

    /// What happened and what to do, in one sentence (the JSON `error`; the /claim page words it again in local time).
    pub fn text(&self) -> String {
        let hm = |at: i64| crate::v1::paseto::fmt_time(at / 1000)[11..16].to_string();
        match *self {
            Dead::Expired { at } => format!("this claim link expired at {} UTC (claim links last 10 minutes) — make a fresh one on the server: {FRESH}", hm(at)),
            Dead::Replaced { at } => format!("this claim link was replaced by a newer one, made at {} UTC — only the newest link works: open that one, or make a fresh one on the server: {FRESH}", hm(at)),
            Dead::Refused { at } => format!("this claim link was refused at {} UTC (nothing was created) — to claim, make a fresh one on the server: {FRESH}", hm(at)),
            Dead::Reset { at } => format!("the claim was reset on the server at {} UTC, which ends every link — make a fresh one: {FRESH}", hm(at)),
            Dead::Unknown => format!("this is not a claim link this trunk made (cut short or mistyped?) — make a fresh one on the server: {FRESH}"),
        }
    }
}

impl Err {
    pub fn resp(&self) -> crate::v1::http::Resp {
        use crate::v1::http::Resp;
        match self {
            Err::Gone => Resp::json(410, &json!({ "error": "this trunk is claimed", "why": "claimed" })),
            Err::Locked => Resp::json(423, &json!({ "error": "the claim is locked after 5 wrong codes — run `sudo trunk-ctl claim-reset` on the server", "why": "locked" })),
            Err::TooMany(s) => Resp::json(429, &json!({ "error": "too many attempts from this network", "retry_after": s })).header("Retry-After", &s.to_string()),
            Err::Wrong(left) => Resp::json(401, &json!({ "error": "wrong code", "why": "wrong", "left": left })),
            Err::BadTicket(d) => Resp::json(401, &json!({ "error": d.text(), "why": "ticket", "ticket": d.word(), "at": d.at(), "fresh": FRESH })),
            Err::State(s) => Resp::json(409, &json!({ "error": s, "why": "state" })),
        }
    }
}

pub fn display(code: &str) -> String {
    format!("{}-{}", &code[..3], &code[3..])
}

fn file_path(st: &State) -> String {
    format!("{}/claim", st.cfg.cred_dir.trim_end_matches('/'))
}

fn write_file(st: &State, code: &str, rotated_at: i64) {
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt as _;
    let p = file_path(st);
    let tmp = format!("{p}.tmp");
    let body = json!({ "code": code, "rotated_at": rotated_at, "expires_at": rotated_at + st.idp.t.claim_rotate_ms }).to_string() + "\n";
    let _ = std::fs::remove_file(&tmp);
    let ok = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .and_then(|mut f| f.write_all(body.as_bytes()))
        .and_then(|_| std::fs::rename(&tmp, &p));
    if let Err(e) = ok {
        eprintln!("  trunk: claim file {p}: {e}");
    }
}

fn remove_file(st: &State) {
    let _ = std::fs::remove_file(file_path(st));
}

fn locked(st: &State) -> bool {
    st.db.with(|c| c.query_row("SELECT locked FROM claim WHERE id = 1", [], |r| r.get::<_, i64>(0))).unwrap_or(1) != 0
}

pub fn attempts(st: &State) -> i64 {
    st.db.with(|c| c.query_row("SELECT attempts_total FROM claim WHERE id = 1", [], |r| r.get::<_, i64>(0))).unwrap_or(0)
}

/// A fresh code (the old one counts for `claim_overlap_ms` more).
pub fn rotate(st: &State, now: i64) {
    let code = format!("{:06}", random_below(1_000_000));
    let hash = st.kek.pepper("claim", code.as_bytes());
    let mut rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(old) = rt.code.take() {
        rt.prev = Some((old, now + st.idp.t.claim_overlap_ms));
    }
    rt.code = Some(code.clone());
    rt.rotated_at = now;
    drop(rt);
    let _ = st.db.with(|c| c.execute("UPDATE claim SET code_hash = ?1, rotated_at = ?2 WHERE id = 1", params![hash, now]));
    write_file(st, &code, now);
}

pub fn start(st: &State) {
    if st.claimed() {
        remove_file(st);
    } else {
        rotate(st, now_ms());
        st.idp.claim.lock().unwrap_or_else(|e| e.into_inner()).prev = None;
    }
}

pub fn tick(st: &State, now: i64) {
    if st.claimed() {
        let had = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner()).code.take().is_some();
        if had {
            remove_file(st);
        }
        return;
    }
    let due = {
        let rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
        now - rt.rotated_at >= st.idp.t.claim_rotate_ms
    };
    if due {
        rotate(st, now);
    }
}

/// `trunk-ctl claim-code --json`
pub fn current(st: &State) -> Result<serde_json::Value, String> {
    if st.claimed() {
        return Err("this trunk is claimed — there is no claim code any more".into());
    }
    if locked(st) {
        return Err("the claim is locked after 5 wrong codes — run `trunk-ctl claim-reset`".into());
    }
    let rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
    let code = rt.code.clone().ok_or("no claim code yet")?;
    let left = (rt.rotated_at + st.idp.t.claim_rotate_ms - now_ms()).max(0) / 1000;
    Ok(json!({
        "code": code, "display": display(&code), "expires_in": left, "rotated_at": rt.rotated_at,
        "url": st.cfg.origin(), "begin": format!("{}/t/claim/begin", st.cfg.origin()),
        "attempts_left": MAX_WRONG - attempts(st),
    }))
}

/// The links that ended before their 10 minutes, by hash (db meta `claim_gone`, the newest 32): so a dead link
/// can say it was replaced, refused or reset — never the ticket itself, only its sha256.
const GONE_KEY: &str = "claim_gone";
const GONE_KEEP: usize = 32;

/// The live ticket ends now for `why` ("replaced" | "refused" | "reset"): remember its hash.
fn bury_live_ticket(st: &State, why: &str, now: i64) {
    let live: Option<(Option<String>, Option<i64>)> =
        st.db.with(|c| c.query_row("SELECT ticket_hash, ticket_expires FROM claim WHERE id = 1", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()).ok().flatten();
    let Some((Some(h), exp)) = live else { return };
    let mut gone: Vec<serde_json::Value> = st.db.meta_get(GONE_KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    gone.retain(|g| g["h"] != h.as_str());
    gone.push(json!({ "h": h, "why": why, "at": now, "exp": exp.unwrap_or(now) }));
    let skip = gone.len().saturating_sub(GONE_KEEP);
    let _ = st.db.meta_set(GONE_KEY, &serde_json::Value::Array(gone.split_off(skip)).to_string());
}

/// Why `ticket` is not the live one.
fn why_dead(st: &State, ticket: &str) -> Dead {
    if ticket.is_empty() {
        return Dead::Unknown;
    }
    let h = sha256_hex(ticket.as_bytes());
    let gone: Vec<serde_json::Value> = st.db.meta_get(GONE_KEY).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let Some(g) = gone.iter().rev().find(|g| g["h"].as_str().is_some_and(|x| ct_eq(x.as_bytes(), h.as_bytes()))) else { return Dead::Unknown };
    let (at, exp) = (g["at"].as_i64().unwrap_or(0), g["exp"].as_i64().unwrap_or(0));
    match g["why"].as_str() {
        // a link that had run out before a newer one was made: what its holder needs to hear is "expired"
        Some("replaced") if exp <= at => Dead::Expired { at: exp },
        Some("replaced") => Dead::Replaced { at },
        Some("refused") => Dead::Refused { at },
        Some("reset") => Dead::Reset { at },
        _ => Dead::Unknown,
    }
}

fn new_ticket(st: &State, now: i64, via: &'static str, code: Option<String>) -> String {
    let ticket = b64u(&random_bytes::<32>());
    bury_live_ticket(st, "replaced", now);
    let _ = st.db.with(|c| {
        c.execute(
            "UPDATE claim SET ticket_hash = ?1, ticket_expires = ?2, ticket_state = 'begun' WHERE id = 1",
            params![sha256_hex(ticket.as_bytes()), now + st.idp.t.claim_ticket_ms],
        )
    });
    let mut rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
    rt.ticket_code = code;
    rt.ticket_via = Some(via);
    ticket
}

/// POST /t/claim/begin {code}
pub fn begin(st: &State, code: &str, ip: IpAddr) -> Result<(String, i64), Err> {
    let now = now_ms();
    if st.claimed() {
        return Err(Err::Gone);
    }
    if locked(st) {
        return Err(Err::Locked);
    }
    let nk = limits::net_key(ip);
    if let Some(s) = limits::locked(&st.db, &nk, now) {
        return Err(Err::TooMany(s));
    }
    let code: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    let ok = {
        let rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
        let cur = rt.code.as_deref().is_some_and(|c| code.len() == 6 && ct_eq(c.as_bytes(), code.as_bytes()));
        let prev = rt.prev.as_ref().is_some_and(|(c, until)| *until > now && code.len() == 6 && ct_eq(c.as_bytes(), code.as_bytes()));
        cur || prev
    };
    if !ok {
        let total = st
            .db
            .with(|c| {
                c.execute("UPDATE claim SET attempts_total = attempts_total + 1 WHERE id = 1", [])?;
                c.execute("UPDATE claim SET locked = 1 WHERE id = 1 AND attempts_total >= ?1", [MAX_WRONG])?;
                c.query_row("SELECT attempts_total FROM claim WHERE id = 1", [], |r| r.get::<_, i64>(0))
            })
            .unwrap_or(MAX_WRONG);
        limits::fail(&st.db, &nk, Kind::Net, &st.idp.t, now);
        super::audit(st, Entry::new("claim.wrong_code").ip(ip).detail(json!({ "attempts_total": total })));
        if total >= MAX_WRONG {
            super::audit(st, Entry::new("claim.locked").ip(ip).detail(json!({ "attempts_total": total })));
            return Err(Err::Locked);
        }
        return Err(Err::Wrong(MAX_WRONG - total));
    }
    let ticket = new_ticket(st, now, "agent", Some(code));
    // single use: the code that began this claim is spent
    rotate(st, now);
    st.idp.claim.lock().unwrap_or_else(|e| e.into_inner()).prev = None;
    super::audit(st, Entry::new("claim.begin").ip(ip));
    Ok((ticket, st.idp.t.claim_ticket_ms / 1000))
}

/// `trunk-ctl claim-link`: a ticket made by the console itself (no code needed).
pub fn link(st: &State) -> Result<String, String> {
    if st.claimed() {
        return Err("this trunk is claimed".into());
    }
    let t = new_ticket(st, now_ms(), "console", None);
    super::audit(st, Entry::new("claim.link").detail(json!({ "via": "console" })));
    Ok(format!("{}/claim#t={t}", st.cfg.origin()))
}

/// The live ticket's state when `ticket` is it ("begun" | "approved").
pub fn check_ticket(st: &State, ticket: &str) -> Result<String, Err> {
    if st.claimed() {
        return Err(Err::Gone);
    }
    let row: Option<(Option<String>, Option<i64>, Option<String>)> = st
        .db
        .with(|c| c.query_row("SELECT ticket_hash, ticket_expires, ticket_state FROM claim WHERE id = 1", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional())
        .ok()
        .flatten();
    let Some((Some(h), Some(exp), Some(state))) = row else { return Err(Err::BadTicket(why_dead(st, ticket))) };
    if ticket.is_empty() || !ct_eq(sha256_hex(ticket.as_bytes()).as_bytes(), h.as_bytes()) {
        return Err(Err::BadTicket(why_dead(st, ticket)));
    }
    if exp <= now_ms() {
        return Err(Err::BadTicket(Dead::Expired { at: exp }));
    }
    Ok(state)
}

/// POST /t/claim/ticket {ticket} — what the /claim page shows (the digits are display only).
pub fn info(st: &State, ticket: &str) -> Result<serde_json::Value, Err> {
    let state = check_ticket(st, ticket)?;
    let rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
    let pending_account = st
        .db
        .with(|c| c.query_row("SELECT email FROM accounts LIMIT 1", [], |r| r.get::<_, Option<String>>(0)).optional())
        .ok()
        .flatten()
        .flatten();
    let exp: i64 = st.db.with(|c| c.query_row("SELECT ticket_expires FROM claim WHERE id = 1", [], |r| r.get(0))).unwrap_or(0);
    let link = format!("{}/claim#t={ticket}", st.cfg.origin());
    Ok(json!({
        // v1.1 M1: the claim link as a QR (a phone with a passkey scans it to continue there)
        "qr_svg": super::qr::svg(&link),
        "state": state,
        "code": rt.ticket_code.as_deref().map(display),
        "via": rt.ticket_via.unwrap_or("agent"),
        "host": st.cfg.host(),
        "expires_in": (exp - now_ms()).max(0) / 1000,
        "pending_email": pending_account,
        // "password" | "oauth:<provider>" once the account exists (the page resumes there)
        "pending_via": super::account::pending_via(st),
        "providers": super::oauth::public_list(st),
    }))
}

/// POST /t/claim/approve {ticket}
pub fn approve(st: &State, ticket: &str, ip: IpAddr) -> Result<(), Err> {
    check_ticket(st, ticket)?;
    let _ = st.db.with(|c| c.execute("UPDATE claim SET ticket_state = 'approved' WHERE id = 1", []));
    super::audit(st, Entry::new("claim.approve").ip(ip));
    Ok(())
}

/// POST /t/claim/refuse {ticket}: the ticket dies and the code rotates now.
pub fn refuse(st: &State, ticket: &str, ip: IpAddr) -> Result<(), Err> {
    check_ticket(st, ticket)?;
    bury_live_ticket(st, "refused", now_ms());
    clear_ticket(st);
    // a half-made admin (signup without TOTP) goes with it
    let _ = st.db.with(|c| {
        c.execute("DELETE FROM totp", [])?;
        c.execute("DELETE FROM recovery_codes", [])?;
        c.execute("DELETE FROM accounts WHERE NOT EXISTS (SELECT 1 FROM devices)", [])
    });
    rotate(st, now_ms());
    super::audit(st, Entry::new("claim.refuse").ip(ip));
    Ok(())
}

fn clear_ticket(st: &State) {
    let _ = st.db.with(|c| c.execute("UPDATE claim SET ticket_hash = NULL, ticket_expires = NULL, ticket_state = NULL WHERE id = 1", []));
    let mut rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
    rt.ticket_code = None;
    rt.ticket_via = None;
}

/// `trunk-ctl claim-reset`: the count goes back to zero, the lock opens, any ticket dies, a new code.
pub fn reset(st: &State) -> Result<String, String> {
    if st.claimed() {
        return Err("this trunk is claimed — nothing to reset".into());
    }
    let before = attempts(st);
    st.db.with(|c| c.execute("UPDATE claim SET attempts_total = 0, locked = 0 WHERE id = 1", []))?;
    bury_live_ticket(st, "reset", now_ms());
    clear_ticket(st);
    rotate(st, now_ms());
    st.idp.claim.lock().unwrap_or_else(|e| e.into_inner()).prev = None;
    super::audit(st, Entry::new("claim.reset").detail(json!({ "attempts_before": before })));
    Ok(format!("claim reset (wrong codes before: {before}); a new code is live"))
}

/// The admin's TOTP is confirmed: the trunk is claimed, for good.
pub fn complete(st: &State, account: &str, device: &str, ip: IpAddr) {
    let now = now_ms();
    let _ = st.db.meta_set("claimed_at", &now.to_string());
    let _ = st.db.with(|c| c.execute("UPDATE claim SET code_hash = NULL, ticket_hash = NULL, ticket_expires = NULL, ticket_state = NULL WHERE id = 1", []));
    {
        let mut rt = st.idp.claim.lock().unwrap_or_else(|e| e.into_inner());
        *rt = Runtime::default();
    }
    remove_file(st);
    super::audit(st, Entry::new("claim.complete").account(account).device(device).ip(ip).target("account", account));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v1::idp::session::tests::test_state;

    fn cur(st: &State) -> String {
        st.idp.claim.lock().unwrap().code.clone().unwrap()
    }

    fn other(code: &str) -> String {
        format!("{:06}", (code.parse::<u32>().unwrap() + 1) % 1_000_000)
    }

    #[test]
    fn five_wrong_in_total_across_rotations_lock_until_reset() {
        let (st, dir) = test_state(false);
        start(&st);
        let ip: IpAddr = "203.0.113.1".parse().unwrap();
        for i in 0..4 {
            let c = cur(&st);
            assert_eq!(begin(&st, &other(&c), ip), Err(Err::Wrong(4 - i)));
            rotate(&st, now_ms());
        }
        let c = cur(&st);
        assert_eq!(begin(&st, &other(&c), ip), Err(Err::Locked), "the 5th in total");
        assert_eq!(begin(&st, &c, ip), Err(Err::Locked), "the right code is refused while locked");
        assert!(current(&st).is_err());
        reset(&st).unwrap();
        let c = cur(&st);
        assert!(begin(&st, &c, ip).is_ok());
        assert_ne!(cur(&st), c, "a code that began a claim is spent (rotated)");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_previous_code_counts_for_the_overlap_only() {
        let (st, dir) = test_state(false);
        start(&st);
        let ip: IpAddr = "203.0.113.1".parse().unwrap();
        let old = cur(&st);
        rotate(&st, now_ms());
        assert!(begin(&st, &old, ip).is_ok(), "within 15 s the previous code still works");
        let old = cur(&st);
        rotate(&st, now_ms());
        st.idp.claim.lock().unwrap().prev.as_mut().unwrap().1 = now_ms() - 1;
        assert_eq!(begin(&st, &old, ip), Err(Err::Wrong(4)), "after the overlap it is a wrong code");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// What /t/claim/ticket answers for a dead link (401), as JSON.
    fn dead(st: &State, ticket: &str) -> serde_json::Value {
        let r = info(st, ticket).expect_err("a dead link").resp();
        assert_eq!(r.status, 401);
        serde_json::from_slice(&r.body).unwrap()
    }

    fn ticket_of(link: &str) -> String {
        link.rsplit_once("#t=").unwrap().1.to_string()
    }

    /// 12-03 onboarding break #5: a claim link lives 10 minutes and each new one voids the last; until 1.1.2 a
    /// dead one said only "not valid (expired or used) — ask your agent for a new one". Now each case says which
    /// it is and the exact command for a fresh link. Aged the way the onboarding walk ages it: in the db.
    #[test]
    fn a_dead_claim_link_says_expired_or_replaced_and_how_to_get_a_fresh_one() {
        let (st, dir) = test_state(false);
        start(&st);
        let fresh = "sudo trunk-ctl claim-link --qr";
        // expired: the live link, its 10 minutes over
        let t1 = ticket_of(&link(&st).unwrap());
        assert!(info(&st, &t1).is_ok());
        let ended = now_ms() - 60_000;
        st.db.with(|c| c.execute("UPDATE claim SET ticket_expires = ?1 WHERE id = 1", [ended])).unwrap();
        let d = dead(&st, &t1);
        assert_eq!((d["why"].as_str(), d["ticket"].as_str()), (Some("ticket"), Some("expired")), "{d}");
        let e = d["error"].as_str().unwrap();
        assert!(e.contains("expired at ") && e.contains("10 minutes") && e.contains(fresh), "{e}");
        assert_eq!((d["fresh"].as_str(), d["at"].as_i64()), (Some(fresh), Some(ended)));
        // replaced: a newer link was made (2 Dec: two sessions minting, the first link died in the owner's hands)
        let t2 = ticket_of(&link(&st).unwrap());
        let t3 = ticket_of(&link(&st).unwrap());
        let d = dead(&st, &t2);
        assert_eq!(d["ticket"].as_str(), Some("replaced"), "{d}");
        let e = d["error"].as_str().unwrap();
        assert!(e.contains("replaced by a newer one") && e.contains("only the newest link works") && e.contains(fresh), "{e}");
        assert!(info(&st, &t3).is_ok(), "the newest link works");
        // a link that ran out before a newer one replaced it still says "expired" (what its holder needs to hear)
        assert_eq!(dead(&st, &t1)["ticket"].as_str(), Some("expired"));
        // not one of ours
        let d = dead(&st, "cut-short");
        assert_eq!(d["ticket"].as_str(), Some("unknown"));
        assert!(d["error"].as_str().unwrap().contains(fresh));
        assert_eq!(dead(&st, "")["ticket"].as_str(), Some("unknown"));
        // refused on its Approve step; ended by claim-reset
        refuse(&st, &t3, "203.0.113.1".parse().unwrap()).unwrap();
        let d = dead(&st, &t3);
        assert_eq!(d["ticket"].as_str(), Some("refused"), "{d}");
        assert!(d["error"].as_str().unwrap().contains(fresh));
        let t4 = ticket_of(&link(&st).unwrap());
        reset(&st).unwrap();
        assert_eq!(dead(&st, &t4)["ticket"].as_str(), Some("reset"));
        // only hashes are kept, and only the newest few
        for _ in 0..40 {
            link(&st).unwrap();
        }
        let gone = st.db.meta_get("claim_gone").unwrap();
        assert!(!gone.contains(&t2) && !gone.contains(&t4), "never a raw ticket");
        assert!(!gone.contains(&sha256_hex(t3.as_bytes())), "the oldest are dropped");
        assert_eq!(serde_json::from_str::<Vec<serde_json::Value>>(&gone).unwrap().len(), 32);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_code_file_is_0600_and_gone_once_claimed() {
        use std::os::unix::fs::PermissionsExt as _;
        let (st, dir) = test_state(false);
        start(&st);
        let f = dir.join("cred/claim");
        assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["code"].as_str().unwrap(), cur(&st));
        let hash: String = st.db.with(|c| c.query_row("SELECT code_hash FROM claim", [], |r| r.get(0))).unwrap();
        assert_eq!(hash, st.kek.pepper("claim", cur(&st).as_bytes()), "only a peppered hash in the db");
        complete(&st, "acc_x", "dev_x", "203.0.113.1".parse().unwrap());
        tick(&st, now_ms());
        assert!(!f.exists());
        assert_eq!(begin(&st, "000000", "203.0.113.1".parse().unwrap()), Err(Err::Gone));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
