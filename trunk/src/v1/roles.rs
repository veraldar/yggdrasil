//! What a branch (a signed-in phone, tablet or browser) may do, by its role.
//!
//! Two roles: **admin** (`devices.role = 'admin'`) may do everything, always; **user** (`'member'`)
//! may do what an admin saved here: get / post / patch / delete on every root, single roots set
//! apart, and on the trunk itself joining a root and seeing the list of branches.
//!
//! - Nothing is in force until an admin saves the page once (`Saved::Never`): an update alone neither
//!   gives a branch a right nor takes one away.
//! - A saved rule this binary cannot read shuts every user branch out (`Saved::Unreadable`).
//! - The rules live in one `meta` row, not a table: a migration would keep an older binary from opening
//!   the database after a rollback.
//! - The trunk enforces its own half here (join, branches, which root is a door, which roots are
//!   listed). What a branch does ON a root is decided by that root's app: the rules go to every root,
//!   signed, with each link and at every change (`relay::hub::push_roles` → `trunk-state.json`).
//! - An access token says `admin` for up to 15 minutes after a branch stopped being one: the roots also
//!   get the ids of the user branches (`users`), so a branch loses its rights at once.

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::sync::Arc;

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Map, Value};

use super::db::now_ms;
use super::http::Resp;
use super::idp::audit::Entry;
use super::idp::session::Who;
use super::relay;
use super::server::State;

pub const VERBS: [&str; 4] = ["get", "post", "patch", "delete"];
const GET: usize = 0;
const KEY: &str = "roles";
const SEQ: &str = "roles_seq";

#[derive(Debug, Clone, PartialEq)]
pub struct User {
    pub every: [bool; 4],
    /// the cells of single roots that differ from `every`
    pub roots: BTreeMap<String, [Option<bool>; 4]>,
    pub join: bool,
    /// sees every branch of the account, not only itself
    pub branches: bool,
}

impl User {
    /// What the page shows before the first save.
    pub fn suggested() -> User {
        User { every: [true, true, false, false], roots: BTreeMap::new(), join: true, branches: false }
    }

    fn closed() -> User {
        User { every: [false; 4], roots: BTreeMap::new(), join: false, branches: false }
    }

    /// The four cells in force on `root`. A root that is not seen is not changed either.
    pub fn on(&self, root: &str) -> [bool; 4] {
        let mut c = self.every;
        if let Some(o) = self.roots.get(root) {
            for (cell, own) in c.iter_mut().zip(o) {
                *cell = own.unwrap_or(*cell);
            }
        }
        if c[GET] { c } else { [false; 4] }
    }

    pub fn sees(&self, root: &str) -> bool {
        self.on(root)[GET]
    }

    fn json(&self) -> Value {
        let roots: Map<String, Value> = self
            .roots
            .iter()
            .map(|(id, o)| (id.clone(), Value::Object(VERBS.iter().zip(o).filter_map(|(v, c)| c.map(|c| (v.to_string(), json!(c)))).collect())))
            .collect();
        json!({ "every": cells_json(self.every), "roots": roots, "join": self.join, "branches": self.branches })
    }

    /// Exactly this shape, every value true or false; anything else is refused (never read as "on").
    fn parse(v: &Value) -> Result<User, String> {
        let o = v.as_object().ok_or("user: an object")?;
        if let Some(k) = o.keys().find(|k| !matches!(k.as_str(), "every" | "roots" | "join" | "branches")) {
            return Err(format!("user.{k}: not a permission"));
        }
        let flag = |k: &str| o.get(k).and_then(Value::as_bool).ok_or(format!("user.{k}: true or false"));
        let every = partial(o.get("every").unwrap_or(&Value::Null), "every")?;
        if every.iter().any(Option::is_none) {
            return Err("user.every: get, post, patch and delete".into());
        }
        let mut u = User { every: every.map(|c| c.unwrap_or(false)), roots: BTreeMap::new(), join: flag("join")?, branches: flag("branches")? };
        if !u.every[GET] {
            u.every = [false; 4];
        }
        for (id, cells) in o.get("roots").and_then(Value::as_object).ok_or("user.roots: an object")? {
            u.roots.insert(id.clone(), partial(cells, id)?);
            // what is really in force, then only the cells that differ from "every root"
            let now = u.on(id);
            let own: [Option<bool>; 4] = std::array::from_fn(|i| (now[i] != u.every[i]).then_some(now[i]));
            if own.iter().all(Option::is_none) {
                u.roots.remove(id);
            } else {
                u.roots.insert(id.clone(), own);
            }
        }
        Ok(u)
    }
}

fn partial(v: &Value, what: &str) -> Result<[Option<bool>; 4], String> {
    let o = v.as_object().ok_or(format!("{what}: an object"))?;
    let mut out = [None; 4];
    for (k, c) in o {
        let i = VERBS.iter().position(|v| v == k).ok_or(format!("{what}.{k}: not a permission"))?;
        out[i] = Some(c.as_bool().ok_or(format!("{what}.{k}: true or false"))?);
    }
    Ok(out)
}

fn cells_json(c: [bool; 4]) -> Value {
    Value::Object(VERBS.iter().zip(c).map(|(v, c)| (v.to_string(), json!(c))).collect())
}

#[derive(Debug, Clone, PartialEq)]
pub enum Saved {
    /// no admin saved the page yet: every signed-in branch does what it did before the roles
    Never,
    Rules { user: User, at: i64 },
    /// there is a row and it cannot be read: user branches are shut out until an admin saves again
    Unreadable,
}

pub fn load(st: &State) -> Saved {
    let raw = match st.db.with(|c| c.query_row("SELECT v FROM meta WHERE k = ?1", [KEY], |r| r.get::<_, String>(0)).optional()) {
        Ok(None) => return Saved::Never,
        Ok(Some(raw)) => raw,
        Err(_) => return Saved::Unreadable,
    };
    let v: Value = serde_json::from_str(&raw).unwrap_or_default();
    match (User::parse(&v["user"]), v["at"].as_i64()) {
        (Ok(user), Some(at)) => Saved::Rules { user, at },
        _ => Saved::Unreadable,
    }
}

/// The rules a branch of `role` is held to; None = no limit (an admin, or nothing saved yet).
pub fn limits(st: &State, role: &str) -> Option<User> {
    if role == "admin" {
        return None;
    }
    match load(st) {
        Saved::Never => None,
        Saved::Rules { user, .. } => Some(user),
        Saved::Unreadable => Some(User::closed()),
    }
}

/// The same for a device id, by its role in the database now (a token's own role may be 15 minutes old).
pub fn limits_of(st: &State, did: &str) -> Option<User> {
    if did.is_empty() {
        return None; // the trunk's own probe
    }
    let role: Option<String> = st.db.with(|c| c.query_row("SELECT role FROM devices WHERE id = ?1", [did], |r| r.get(0)).optional()).ok().flatten();
    limits(st, role.as_deref().unwrap_or("member"))
}

/// May a branch of `role` join a root? A user only once an admin saved it so: an update alone gives nobody
/// a right.
pub fn may_join(st: &State, role: &str) -> bool {
    role == "admin" || matches!(load(st), Saved::Rules { user, .. } if user.join)
}

/// May a branch of `role` see every branch (never change one)?
pub fn sees_branches(st: &State, role: &str) -> bool {
    role == "admin" || matches!(load(st), Saved::Rules { user, .. } if user.branches)
}

// ---- what every root is told ------------------------------------------------------------------

fn bump(tx: &rusqlite::Connection) -> rusqlite::Result<()> {
    let held: i64 = tx.query_row("SELECT v FROM meta WHERE k = ?1", [SEQ], |r| r.get::<_, String>(0)).optional()?.and_then(|v| v.parse().ok()).unwrap_or(0);
    put(tx, SEQ, &now_ms().max(held + 1).to_string())
}

fn put(tx: &rusqlite::Connection, k: &str, v: &str) -> rusqlite::Result<()> {
    tx.execute("INSERT INTO meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v", params![k, v]).map(|_| ())
}

/// `{seq, user:{every, roots:{id: the four cells in force}}, users:[did]}`; None = nothing saved.
pub fn for_roots(st: &State) -> Option<Value> {
    let user = match load(st) {
        Saved::Never => return None,
        Saved::Rules { user, .. } => user,
        Saved::Unreadable => User::closed(),
    };
    let roots: Map<String, Value> = user.roots.keys().map(|id| (id.clone(), cells_json(user.on(id)))).collect();
    let users: Vec<String> = st
        .db
        .with(|c| {
            let mut s = c.prepare("SELECT id FROM devices WHERE role != 'admin' AND revoked_at IS NULL ORDER BY id")?;
            let v = s.query_map([], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .unwrap_or_default();
    Some(json!({
        "seq": st.db.meta_get(SEQ).and_then(|v| v.parse::<i64>().ok()).unwrap_or(1),
        "user": { "every": cells_json(user.every), "roots": roots },
        "users": users,
    }))
}

/// A user branch came, or a branch changed its role (inside the caller's transaction): the next copy the
/// roots get is newer than the one they hold.
pub fn changed(tx: &rusqlite::Connection) -> rusqlite::Result<()> {
    bump(tx)
}

/// Why these roles cannot be set; None = they can. One admin always stays. A branch that never signed in
/// with password and 2FA itself (it came by QR) becomes admin only in a call that carries a code (`coded`),
/// never on a code typed some minutes ago.
pub fn refuse_role(st: &State, account: &str, changes: &BTreeMap<String, String>, coded: bool) -> Option<Resp> {
    let rows: Vec<(String, String, String, Option<i64>)> = st
        .db
        .with(|c| {
            let mut s = c.prepare("SELECT id, role, created_via, last_2fa_at FROM devices WHERE account_id = ?1 AND revoked_at IS NULL")?;
            let v = s.query_map([account], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<Result<Vec<_>, _>>()?;
            Ok(v)
        })
        .unwrap_or_default();
    let mut admins = 0;
    for did in changes.keys() {
        if !rows.iter().any(|r| r.0 == *did) {
            return Some(Resp::json(404, &json!({ "error": "no such branch" })));
        }
    }
    for (id, role, via, two_fa) in &rows {
        let to = changes.get(id).unwrap_or(role);
        if to == "admin" && role != "admin" && !coded && !signed_in_itself(via, *two_fa) {
            return Some(Resp::json(403, &json!({ "error": "This branch came by QR. Make it admin on the permissions page, with a 2FA code.", "why": "no-2fa-on-device" })));
        }
        admins += (to == "admin") as usize;
    }
    (admins == 0).then(|| Resp::json(409, &json!({ "error": "One admin has to stay.", "why": "last-admin" })))
}

/// Did this branch sign in with password and 2FA? A code typed later on one that came by QR does not count.
fn signed_in_itself(created_via: &str, last_2fa_at: Option<i64>) -> bool {
    created_via != "qr" && last_2fa_at.is_some()
}

/// The word of the wire and the page (`user`) → the database's.
pub fn role_word(s: &str) -> Option<&'static str> {
    match s {
        "admin" => Some("admin"),
        "user" | "member" => Some("member"),
        _ => None,
    }
}

// ---- the page's two calls ---------------------------------------------------------------------

/// GET /t/roles: an admin gets the whole page; a user gets its own rules, read-only.
pub fn get(st: &Arc<State>, who: &Who) -> Resp {
    let (state, user, at) = match load(st) {
        Saved::Never => ("never", User::suggested(), None),
        Saved::Rules { user, at } => ("saved", user, Some(at)),
        Saved::Unreadable => ("unreadable", User::closed(), None),
    };
    let admin = who.role == "admin";
    let hub = relay::hub(st);
    let roots: Vec<Value> = hub
        .registry()
        .roots()
        .into_iter()
        .filter(|r| admin || limits(st, &who.role).is_none_or(|u| u.sees(&r.id)))
        // `holds`: does that root's own software keep the rules when a branch opens it as its door?
        .map(|r| json!({ "id": r.id, "name": r.name, "holds": !r.has_app || hub.holds_roles(&r.id) != Some(false) }))
        .collect();
    let mut user = user;
    if !admin {
        user.roots.retain(|id, _| roots.iter().any(|r| r["id"] == id.as_str()));
    }
    Resp::json(200, &json!({ "state": state, "at": at, "role": if admin { "admin" } else { "user" }, "self_id": who.did, "user": user.json(), "roots": roots }))
}

/// PUT /t/roles `{totp|recovery, user?, branches?: {did: "admin"|"user"}}`: an admin, with a code in this
/// very call (a code typed a minute ago is not enough). All of it is saved, or none.
pub fn put_http(st: &Arc<State>, who: &Who, body: &Value, ip: IpAddr) -> Resp {
    if who.role != "admin" {
        return Resp::json(403, &json!({ "error": "Only an admin can change this page.", "why": "role" }));
    }
    let bad = |e: String| Resp::json(400, &json!({ "error": e }));
    let user = match body.get("user").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => match User::parse(v) {
            Ok(u) => Some(u),
            Err(e) => return bad(e),
        },
    };
    let mut changes = BTreeMap::new();
    for (did, role) in body.get("branches").and_then(Value::as_object).into_iter().flatten() {
        match role.as_str().and_then(role_word) {
            Some(r) => changes.insert(did.clone(), r.to_string()),
            None => return bad("a role is admin or user".into()),
        };
    }
    if user.is_none() && changes.is_empty() {
        return bad("nothing to change".into());
    }
    let reg = relay::hub(st).registry();
    if let Some(id) = user.iter().flat_map(|u| u.roots.keys()).find(|id| !reg.root(id).is_some_and(|r| !r.revoked)) {
        return bad(format!("no root {id}"));
    }
    if !changes.is_empty() {
        if let Some(r) = refuse_role(st, &who.account, &changes, true) {
            return r;
        }
    }
    let code = |k: &str| body.get(k).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    if code("totp").is_none() && code("recovery").is_none() {
        return Resp::json(403, &json!({ "error": "Type the code from your authenticator.", "why": "step-up", "step_up": true }));
    }
    let r = super::idp::account::step_up(st, who, code("totp"), code("recovery"), ip);
    if r.status != 200 {
        return r;
    }
    let now = now_ms();
    let saved = st.db.with(|c| {
        let tx = c.transaction()?;
        if let Some(u) = &user {
            put(&tx, KEY, &json!({ "v": 1, "at": now, "by": who.did, "user": u.json() }).to_string())?;
        }
        let mut moved = vec![];
        for (did, role) in &changes {
            if tx.execute("UPDATE devices SET role = ?1 WHERE id = ?2 AND account_id = ?3 AND role != ?1 AND revoked_at IS NULL", params![role, did, who.account])? == 1 {
                moved.push((did.clone(), role.clone()));
            }
        }
        bump(&tx)?;
        tx.commit()?;
        Ok(moved)
    });
    let moved = match saved {
        Ok(m) => m,
        Err(e) => return Resp::json(500, &json!({ "error": e })),
    };
    let entry = |action: &str| Entry::new(action).account(&who.account).device(&who.did).ip(ip);
    if let Some(u) = &user {
        super::idp::audit(st, entry("roles.save").detail(u.json()));
    }
    for (did, role) in &moved {
        super::idp::audit(st, entry("device.role").target("device", did).detail(json!({ "to": role })));
    }
    relay::hub(st).push_roles();
    // the page as it is now: a save that changed this very branch answers with its new rights
    match super::idp::session::who_claims(st, &who.claims) {
        Ok(w) => get(st, &w),
        Err(r) => r,
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    fn u(v: Value) -> Result<User, String> {
        User::parse(&v)
    }

    #[test]
    fn a_root_row_stands_over_every_root_and_see_off_shuts_the_rest() {
        let all = json!({ "get": true, "post": true, "patch": false, "delete": false });
        let r = u(json!({ "every": all, "roots": { "rt_a": { "patch": true }, "rt_b": { "get": false }, "rt_c": { "post": true } }, "join": true, "branches": false })).unwrap();
        assert_eq!(r.on("rt_x"), [true, true, false, false]);
        assert_eq!(r.on("rt_a"), [true, true, true, false]);
        assert_eq!(r.on("rt_b"), [false; 4], "a hidden root is not written to either");
        assert!(!r.roots.contains_key("rt_c"), "a cell equal to every root is no exception");
        assert_eq!(u(r.json()).unwrap(), r, "what is saved reads back the same");
        // everything shut, one root open
        let one = u(json!({ "every": { "get": false, "post": true, "patch": true, "delete": true }, "roots": { "rt_a": { "get": true } }, "join": false, "branches": false })).unwrap();
        assert_eq!((one.every, one.on("rt_a"), one.on("rt_b")), ([false; 4], [true, false, false, false], [false; 4]));
    }

    #[test]
    fn a_rule_that_is_not_plain_yes_or_no_is_refused() {
        let ok = json!({ "every": { "get": true, "post": true, "patch": false, "delete": false }, "roots": {}, "join": true, "branches": false });
        assert!(u(ok.clone()).is_ok());
        for (at, v) in [("/every/get", json!("yes")), ("/every/get", json!(1)), ("/every", json!({ "get": true })), ("/join", Value::Null), ("/roots", json!([]))] {
            let mut b = ok.clone();
            *b.pointer_mut(at).unwrap() = v;
            assert!(u(b).is_err(), "{at}");
        }
        let mut b = ok.clone();
        b["admin"] = json!(true);
        assert!(u(b).is_err(), "an unknown word");
        let mut b = ok;
        b["roots"] = json!({ "rt_a": { "see": true } });
        assert!(u(b).is_err());
    }
}
