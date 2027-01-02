//! Permissions between roots, and incognito.
//!
//! A rule is a table: GET / POST / PATCH / DELETE × artifacts / sessions, each `none`, `own` (only what
//! that root made here) or `all`. It is saved on the root it protects (`<data>/permissions.json`) and
//! enforced by that root's brain, in one place ([`admit`], called by `peers::gate`):
//!
//! - every other root starts on the preset `own`, the home root on `open`; one root may override single
//!   cells; no preset turns artifacts.delete on;
//! - the owner's phone (the app or the voice agent: the door's secret here, or home's call carrying
//!   [`MARK`] at a joined root) may do everything, deleting artifacts only once it is turned on;
//! - incognito closes the root to every other root, home's agents included (a home brain from before
//!   the rules marks nothing: SECURITY.md says how the phone gets back in);
//! - no file = the defaults; a file that cannot be read = closed to other roots, and never rewritten
//!   unless the owner sets the rules again.
//!
//! What this root keeps of ANOTHER root (cached lists, proxies) is filtered for its own agents too
//! ([`View`]): each peer's `GET /root` says what it grants the caller, kept in the snapshot.
//!
//! Who is being served is a task-local ([`current`]): the gate sets it around the request. A spawned
//! task does not inherit it, so a turn and its tools always read as this root's own agent.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    future::Future,
    path::{Path as FsPath, PathBuf},
    sync::Mutex,
};

use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Map, Value, json};

use crate::{AppState, Session, door, now_ms, peers};

// ── the table ────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Artifacts,
    Sessions,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verb {
    Get,
    Post,
    Patch,
    Delete,
}

/// How far a cell reaches. Ordered: a larger one allows more.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Scope {
    None,
    Own,
    All,
}

pub const KINDS: [Kind; 2] = [Kind::Artifacts, Kind::Sessions];
pub const VERBS: [Verb; 4] = [Verb::Get, Verb::Post, Verb::Patch, Verb::Delete];

impl Kind {
    pub fn word(self) -> &'static str {
        match self {
            Kind::Artifacts => "artifacts",
            Kind::Sessions => "sessions",
        }
    }
}

impl Verb {
    pub fn word(self) -> &'static str {
        match self {
            Verb::Get => "get",
            Verb::Post => "post",
            Verb::Patch => "patch",
            Verb::Delete => "delete",
        }
    }
}

/// artifacts.post is `none | yes` (nothing to own yet); every other cell is `none | own | all`.
fn scope_word(kind: Kind, verb: Verb, s: Scope) -> &'static str {
    match s {
        Scope::None => "none",
        _ if kind == Kind::Artifacts && verb == Verb::Post => "yes",
        Scope::Own => "own",
        Scope::All => "all",
    }
}

fn scope_of(kind: Kind, verb: Verb, v: &Value) -> Result<Scope, String> {
    let post = kind == Kind::Artifacts && verb == Verb::Post;
    match v.as_str() {
        Some("none") => Ok(Scope::None),
        Some("yes") if post => Ok(Scope::All),
        Some("own") if !post => Ok(Scope::Own),
        Some("all") if !post => Ok(Scope::All),
        _ => Err(format!("{}.{} is {}, not {v}", kind.word(), verb.word(), if post { "none or yes" } else { "none, own or all" })),
    }
}

/// The eight cells.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cells(pub [[Scope; 4]; 2]);

impl Cells {
    pub const fn new(artifacts: [Scope; 4], sessions: [Scope; 4]) -> Cells {
        Cells([artifacts, sessions])
    }
    pub fn get(&self, k: Kind, v: Verb) -> Scope {
        self.0[k as usize][v as usize]
    }
    pub fn set(&mut self, k: Kind, v: Verb, s: Scope) {
        self.0[k as usize][v as usize] = s;
    }
    /// Nothing at all is allowed.
    pub fn closed(&self) -> bool {
        *self == CLOSED
    }
    pub fn json(&self) -> Value {
        let row = |k: Kind| Value::Object(VERBS.iter().map(|&v| (v.word().to_string(), json!(scope_word(k, v, self.get(k, v))))).collect());
        json!({ "artifacts": row(Kind::Artifacts), "sessions": row(Kind::Sessions) })
    }
    /// The preset with exactly these cells.
    pub fn preset(&self) -> Option<&'static str> {
        PRESETS.iter().find(|(_, c)| c == self).map(|(n, _)| *n)
    }
    /// Cells as another root's brain states them; None = not a full table.
    pub fn parse(v: &Value) -> Option<Cells> {
        let p = Partial::parse(v).ok()?;
        (p.0.len() == 8).then(|| p.over(CLOSED))
    }
    /// The smaller of the two, cell by cell.
    fn least(mut self, other: Cells) -> Cells {
        for k in KINDS {
            for v in VERBS {
                self.set(k, v, self.get(k, v).min(other.get(k, v)));
            }
        }
        self
    }
}

use Scope::{All as A, None as N, Own as O};

pub const CLOSED: Cells = Cells::new([N, N, N, N], [N, N, N, N]);
pub const LOOK: Cells = Cells::new([A, N, N, N], [A, N, N, N]);
/// The default for every other root.
pub const OWN: Cells = Cells::new([A, A, O, N], [A, O, O, O]);
/// The default for the home root.
pub const OPEN: Cells = Cells::new([A, A, A, N], [A, A, A, A]);
pub const PRESETS: [(&str, Cells); 4] = [("closed", CLOSED), ("look", LOOK), ("own", OWN), ("open", OPEN)];

fn preset_cells(name: &Value) -> Result<Cells, String> {
    PRESETS.iter().find(|(n, _)| name.as_str() == Some(n)).map(|(_, c)| *c).ok_or_else(|| format!("preset is closed, look, own or open, not {name}"))
}

/// Some cells: a root's override. What it does not name follows the base rule.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Partial(Vec<(Kind, Verb, Scope)>);

impl Partial {
    /// `{"artifacts": {"delete": "own"}, "sessions": {…}}`; anything else is refused.
    pub fn parse(v: &Value) -> Result<Partial, String> {
        let Some(o) = v.as_object() else { return Err(format!("cells are {{artifacts: {{…}}, sessions: {{…}}}}, not {v}")) };
        let mut out = Partial::default();
        for (k, row) in o {
            let kind = KINDS.into_iter().find(|x| x.word() == k).ok_or_else(|| format!("no kind {k:?} (artifacts, sessions)"))?;
            let Some(row) = row.as_object() else { return Err(format!("{k} is {{get, post, patch, delete}}, not {row}")) };
            for (w, s) in row {
                let verb = VERBS.into_iter().find(|x| x.word() == w).ok_or_else(|| format!("no verb {w:?} (get, post, patch, delete)"))?;
                out.put(kind, verb, scope_of(kind, verb, s)?);
            }
        }
        Ok(out)
    }
    fn put(&mut self, k: Kind, v: Verb, s: Scope) {
        self.0.retain(|(a, b, _)| (*a, *b) != (k, v));
        self.0.push((k, v, s));
    }
    fn all(cells: Cells) -> Partial {
        Partial(KINDS.iter().flat_map(|&k| VERBS.iter().map(move |&v| (k, v, cells.get(k, v)))).collect())
    }
    pub fn over(&self, mut base: Cells) -> Cells {
        for &(k, v, s) in &self.0 {
            base.set(k, v, s);
        }
        base
    }
    fn json(&self) -> Value {
        let mut o = Map::new();
        for &(k, v, s) in &self.0 {
            o.entry(k.word()).or_insert_with(|| json!({}))[v.word()] = json!(scope_word(k, v, s));
        }
        Value::Object(o)
    }
}

// ── the store ────────────────────────────────────────────────────────────────

/// The key home's override is kept under at a joined root: it applies to home's calls whether or not
/// this root has learnt home's id yet.
const HOME_KEY: &str = "@home";

#[derive(Clone, Debug, PartialEq)]
pub struct Rules {
    pub incognito: bool,
    pub delete_artifacts: bool,
    pub every: Cells,
    pub roots: BTreeMap<String, Partial>,
}

impl Default for Rules {
    fn default() -> Rules {
        Rules { incognito: false, delete_artifacts: false, every: OWN, roots: BTreeMap::new() }
    }
}

impl Rules {
    /// The stored form, read strictly: a key or a value this brain does not know is not dropped, it
    /// makes the file unreadable (closed), so no restriction is ever silently lost.
    fn parse(v: &Value) -> Result<Rules, String> {
        let Some(o) = v.as_object() else { return Err("not an object".into()) };
        let mut r = Rules::default();
        for (k, v) in o {
            match k.as_str() {
                "v" if v == 1 => {}
                "incognito" => r.incognito = v.as_bool().ok_or("incognito is true or false")?,
                "phone" => r.delete_artifacts = phone_of(v)?,
                "every" => r.every = Cells::parse(v).ok_or_else(|| format!("every is a full table, not {v}"))?,
                "roots" => {
                    for (id, p) in v.as_object().ok_or("roots is an object")? {
                        r.roots.insert(id.clone(), Partial::parse(p)?);
                    }
                }
                _ => return Err(format!("unknown key {k:?}")),
            }
        }
        if o.get("v").is_none() {
            return Err("no version".into());
        }
        Ok(r)
    }

    fn json(&self) -> Value {
        json!({
            "v": 1,
            "incognito": self.incognito,
            "phone": { "delete_artifacts": self.delete_artifacts },
            "every": self.every.json(),
            "roots": Value::Object(self.roots.iter().map(|(k, p)| (k.clone(), p.json())).collect()),
        })
    }

    /// The rule in force for one other root. `None` = a root the call does not name: then the least
    /// of the default and every override, so leaving the name out never gets a restricted root more.
    pub fn effective(&self, who: Option<Peer>) -> Cells {
        match who {
            Some(Peer::Home) => self.roots.get(HOME_KEY).map_or(OPEN, |p| p.over(OPEN)),
            Some(Peer::Root(id)) => self.roots.get(id).map_or(self.every, |p| p.over(self.every)),
            None => self.roots.values().fold(self.every, |c, p| c.least(p.over(self.every))),
        }
    }
}

/// Another root, as the rules name it.
#[derive(Clone, Copy, Debug)]
pub enum Peer<'a> {
    Home,
    Root(&'a str),
}

fn phone_of(v: &Value) -> Result<bool, String> {
    let o = v.as_object().ok_or("phone is {delete_artifacts}")?;
    if o.keys().any(|k| k != "delete_artifacts") {
        return Err("phone holds only delete_artifacts".into());
    }
    o.get("delete_artifacts").map_or(Ok(false), |b| b.as_bool().ok_or_else(|| "delete_artifacts is true or false".into()))
}

pub fn file(data_dir: &FsPath) -> PathBuf {
    data_dir.join("permissions.json")
}

/// The rules as saved: no file = the defaults; Err = there is one and it cannot be read.
pub fn load(data_dir: &FsPath) -> Result<Rules, String> {
    let raw = match std::fs::read(file(data_dir)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Rules::default()),
        Err(e) => return Err(e.to_string()),
    };
    serde_json::from_slice::<Value>(&raw).map_err(|e| e.to_string()).and_then(|v| Rules::parse(&v))
}

/// Written whole, to a file of its own first: a crash leaves the old rules or the new ones.
fn save(data_dir: &FsPath, r: &Rules) -> std::io::Result<()> {
    use std::io::Write as _;
    let path = file(data_dir);
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let done = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&serde_json::to_vec_pretty(&r.json())?)?;
        f.sync_all()?;
        std::fs::rename(&tmp, &path)
    })();
    if done.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    done
}

/// One writer at a time (every brain in a test process shares it: that only serialises them).
static WRITE: Mutex<()> = Mutex::new(());

// ── who is asking ────────────────────────────────────────────────────────────

/// Home's mark, at a joined root, on a call it makes for the owner. The trunk's doors pass no header
/// of ours (`x-ygg-door` is lost), the query they do pass. A root that is not home: ignored.
pub const MARK: &str = "ygg-owner=1";

/// Who a request is for.
#[derive(Clone, Debug, PartialEq)]
pub enum Who {
    /// the owner's phone, at this root (the door's secret)
    Owner,
    /// the owner's phone, at a joined root: home's marked call
    OwnerViaHome,
    /// this computer without the door: the root's own agents and scripts
    Local,
    /// the home root's agents, at a joined root; the id as this root knows it
    Home(Option<String>),
    /// another root; None: the call names none
    Root(Option<String>),
}

impl Who {
    pub fn is_owner(&self) -> bool {
        matches!(self, Who::Owner | Who::OwnerViaHome)
    }
    /// A call from another root that is not the owner's.
    pub fn is_peer(&self) -> bool {
        matches!(self, Who::Home(_) | Who::Root(_))
    }
}

/// `who` sent these headers and this query.
pub fn who(p: &peers::Peers, headers: &HeaderMap, query: Option<&str>) -> Who {
    if !peers::from_peer(headers) {
        return if door::presented(headers) { Who::Owner } else { Who::Local };
    }
    match p.caller(headers) {
        peers::Caller::Here => Who::Local,
        peers::Caller::Root(n) => Who::Root(n),
        peers::Caller::Home => {
            let from = headers.get("x-ygg-from").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty());
            // `caller` takes an unknown name for home while home's id is not known yet; the mark
            // gives more than home's agents have, so it needs home to be known
            let surely = match from {
                Some(f) => f == peers::HUB_DOOR_NAME || p.home_id().as_deref() == Some(f),
                None => !headers.contains_key("x-ygg-via"),
            };
            if surely && query.is_some_and(|q| q.split('&').any(|kv| kv == MARK)) {
                Who::OwnerViaHome
            } else {
                Who::Home(p.home_id().or_else(|| from.map(String::from)))
            }
        }
    }
}

tokio::task_local! {
    static WHO: Who;
}

/// Who the running request is for; outside one (a turn, a tool, a timer): this root's own agent.
pub fn current() -> Who {
    WHO.try_with(Clone::clone).unwrap_or(Who::Local)
}

pub async fn scoped<F: Future>(who: Who, f: F) -> F::Output {
    WHO.scope(who, f).await
}

/// Background work that feeds the app's own lists, or carries the owner's message: asked as the owner.
pub async fn as_owner<F: Future>(f: F) -> F::Output {
    scoped(Who::Owner, f).await
}

/// `tokio::spawn` that keeps who it is for.
pub fn spawn<F>(f: F)
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    tokio::spawn(scoped(current(), f));
}

/// The owner pressed Stop on a proxy: the turn that forwards it asks as the owner.
static OWNER_STOPS: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub fn owner_stop(session: &str) {
    if current().is_owner() {
        let mut s = OWNER_STOPS.lock().unwrap_or_else(|e| e.into_inner());
        s.retain(|x| x != session);
        s.push(session.to_string());
        if s.len() > 64 {
            s.remove(0);
        }
    }
}

pub fn take_owner_stop(session: &str) -> bool {
    let mut s = OWNER_STOPS.lock().unwrap_or_else(|e| e.into_inner());
    let had = s.iter().any(|x| x == session);
    s.retain(|x| x != session);
    had
}

/// Serving another root, this one calls nobody but that root: it is no go-between. A third root would
/// take the call for this root's own and answer with this root's rights (or, from a follower, the
/// owner's). Some(why) = not this call.
pub fn between(p: &peers::Peers, root: &str) -> Option<String> {
    let root = p.canon(root);
    let same = |n: &str| p.canon(n) == root;
    let asker = match current() {
        Who::Root(n) if !n.as_deref().is_some_and(same) => n,
        Who::Home(id) if !(id.as_deref().is_some_and(same) || p.is_home(&root) || p.home_id().as_deref() == Some(root.as_str())) => id,
        _ => return None,
    };
    let (me, asker) = (p.label(&p.me), asker.map_or_else(|| "another root".to_string(), |n| p.label(&n)));
    Some(format!("{me} does not ask {} anything for {asker}: {asker} asks it directly.", p.label(&root)))
}

/// The path of a call home makes to a joined root, marked when it is for the owner. Err: a path that
/// carries the mark already (a caller's own words must never put it there).
pub fn marked(p: &peers::Peers, path: &str) -> Result<String, String> {
    if path.contains("ygg-owner") {
        return Err("refused: that path carries the owner's mark".into());
    }
    if !p.is_home_root() || !current().is_owner() {
        return Ok(path.to_string());
    }
    Ok(format!("{path}{}{MARK}", if path.contains('?') { '&' } else { '?' }))
}

// ── what each caller may do ──────────────────────────────────────────────────

/// The table for `who` on THIS root.
pub fn cells_for(st: &AppState, who: &Who) -> Cells {
    let rules = load(&st.data_dir);
    let phone_deletes = rules.as_ref().is_ok_and(|r| r.delete_artifacts);
    match who {
        Who::Owner | Who::OwnerViaHome => {
            let mut c = Cells::new([A, A, A, N], [A, A, A, A]);
            if phone_deletes {
                c.set(Kind::Artifacts, Verb::Delete, A);
            }
            c
        }
        // this root's own agents: everything they can do on its disk anyway, deleting excepted
        Who::Local => OPEN,
        Who::Home(_) | Who::Root(_) => match rules {
            Ok(r) if !r.incognito => r.effective(match who {
                Who::Home(_) => Some(Peer::Home),
                Who::Root(Some(n)) => Some(Peer::Root(n)),
                _ => None,
            }),
            _ => CLOSED,
        },
    }
}

pub fn incognito(st: &AppState) -> bool {
    load(&st.data_dir).is_ok_and(|r| r.incognito)
}

/// Did `who` (another root) make something whose maker is recorded as `maker`?
pub fn made_by(st: &AppState, who: &Who, maker: &str) -> bool {
    match who {
        Who::Home(id) => maker == HOME_KEY || maker == peers::HUB_DOOR_NAME || id.as_deref() == Some(maker) || st.config.peers.home_id().as_deref() == Some(maker),
        // a call that names no root: any root's work (the shared-token trees of before the doors)
        Who::Root(n) => n.as_deref().is_none_or(|n| n == maker),
        _ => true,
    }
}

/// The name `who`'s work is recorded under.
pub fn maker_name(who: &Who) -> Option<String> {
    match who {
        Who::Home(id) => Some(id.clone().unwrap_or_else(|| HOME_KEY.to_string())),
        Who::Root(n) => n.clone(),
        _ => None,
    }
}

/// Is session `s` the work of `who` (another root): asked for by it.
pub fn session_is_theirs(st: &AppState, who: &Who, s: &Session) -> bool {
    s.info["report_to"]["root"].as_str().is_some_and(|r| made_by(st, who, r))
}

// ── what is kept here of another root ────────────────────────────────────────

/// The roots whose things, as this root keeps them (cached lists, proxies), this root's agents may
/// not see: that root said it is incognito, or grants them less than `get: all`.
pub fn hidden_roots(st: &AppState, kind: Kind) -> HashSet<String> {
    let hides = |snap: &Value| snap["incognito"] == true || Cells::parse(&snap["grant"]).is_some_and(|c| c.get(kind, Verb::Get) != Scope::All);
    let p = &st.config.peers;
    let mut out: HashSet<String> = p.snapshots.lock().unwrap().iter().filter(|(_, s)| hides(s)).map(|(n, _)| n.clone()).collect();
    out.extend(p.gone.lock().unwrap().iter().filter(|(_, s)| hides(s)).map(|(n, _)| n.clone()));
    out
}

/// Is `name` incognito, as it last said?
pub fn peer_incognito(st: &AppState, name: &str) -> bool {
    let p = &st.config.peers;
    p.snapshots.lock().unwrap().get(name).is_some_and(|s| s["incognito"] == true) || p.gone.lock().unwrap().get(name).is_some_and(|s| s["incognito"] == true)
}

/// May this root's side send work to `name`'s sessions though its MAIN is a read-only peer there
/// (it was granted `sessions.post: all`)?
pub fn granted_post_all(st: &AppState, name: &str) -> bool {
    st.config.peers.snapshots.lock().unwrap().get(name).and_then(|s| Cells::parse(&s["grant"])).is_some_and(|c| c.get(Kind::Sessions, Verb::Post) == Scope::All)
}

/// The session ids a line of a search answer names (`… id=ses_x): …`).
fn ids_in(line: &str) -> impl Iterator<Item = &str> {
    line.match_indices("id=").map(|(at, m)| {
        let rest = &line[at + m.len()..];
        &rest[..rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(rest.len())]
    })
}

/// The librarian's answer without the lines the caller may not see: one hit is one line, and it
/// names its session (`id=…`) or its file (`- artifact NAME (`). `said`: the hit quotes what was
/// said (search); false = a card (recent), which stays where the session is still listed.
pub fn scrub_hits(st: &AppState, who: &Who, text: &str, said: bool) -> String {
    if who.is_owner() {
        return text.to_string();
    }
    let view = View::of(st, who.clone());
    let hidden_files = hidden_roots(st, Kind::Artifacts);
    if view.all() && hidden_files.is_empty() {
        return text.to_string();
    }
    // (id → may be seen; a line naming a session no longer kept here has nobody to say whose it was)
    let kept_here: std::collections::HashMap<String, bool> = st
        .sessions
        .lock()
        .unwrap()
        .iter()
        .map(|(id, s)| (id.clone(), if said { view.transcript(&s.info) } else { view.session(&s.info) }))
        .collect();
    let artifact = |line: &str| line.strip_prefix("- artifact ").and_then(|r| r.split(' ').next()).map(str::to_string);
    let mut names = HashSet::new();
    if text.lines().any(|l| artifact(l).is_some()) {
        if !hidden_files.is_empty() {
            names = crate::artifact_owners::only_of(st, &hidden_files);
        }
        // a root asking here without `get all` sees only the files it made
        if who.is_peer() && cells_for(st, who).get(Kind::Artifacts, Verb::Get) != Scope::All {
            let own = cells_for(st, who).get(Kind::Artifacts, Verb::Get) == Scope::Own;
            names.extend(text.lines().filter_map(artifact).filter(|n| !own || !crate::artifact_edit::maker_of(st, n).is_some_and(|m| made_by(st, who, &m))));
        }
    }
    let kept: Vec<&str> = text
        .lines()
        .filter(|l| !ids_in(l).any(|id| kept_here.get(id) != Some(&true) && (kept_here.contains_key(id) || id.starts_with("ses_"))) && !artifact(l).is_some_and(|n| names.contains(&n)))
        .collect();
    let left = kept.iter().any(|l| l.starts_with("- "));
    if !left && text.lines().any(|l| l.starts_with("- ")) {
        return "nothing found".into();
    }
    kept.join("\n")
}

/// What the current caller may see of this root's sessions and lists. Built before the sessions lock
/// is taken.
pub struct View {
    who: Who,
    get: Cells,
    hidden_sessions: HashSet<String>,
    home: Option<String>,
}

impl View {
    pub fn now(st: &AppState) -> View {
        View::of(st, current())
    }

    pub fn of(st: &AppState, who: Who) -> View {
        let owner = who.is_owner();
        View {
            get: if owner { OPEN } else { cells_for(st, &who) },
            hidden_sessions: if owner { HashSet::new() } else { hidden_roots(st, Kind::Sessions) },
            home: st.config.peers.home_id(),
            who,
        }
    }

    pub fn who(&self) -> &Who {
        &self.who
    }

    /// Sees everything: no filter needed.
    pub fn all(&self) -> bool {
        self.who.is_owner() || (!self.who.is_peer() && self.hidden_sessions.is_empty())
    }

    fn own(&self, maker: &str) -> bool {
        match &self.who {
            Who::Home(id) => maker == HOME_KEY || maker == peers::HUB_DOOR_NAME || id.as_deref() == Some(maker) || self.home.as_deref() == Some(maker),
            Who::Root(n) => n.as_deref().is_none_or(|n| n == maker),
            _ => true,
        }
    }

    /// Is this session listed for the caller?
    pub fn session(&self, info: &Value) -> bool {
        if self.who.is_owner() {
            return true;
        }
        if let Some(root) = info["remote"]["root"].as_str() {
            // work one root placed on another (`placed_by`) is hidden with either of the two
            let by = info["card"]["placed_by"]["root"].as_str();
            let hidden = |r: &str| self.hidden_sessions.contains(r);
            // a proxy of a third root is never another root's to read through this one
            if self.who.is_peer() {
                return (self.own(root) || by.is_some_and(|r| self.own(r))) && (self.own(root) || !hidden(root)) && !by.is_some_and(|r| !self.own(r) && hidden(r));
            }
            // work a session here placed there still reports in, so its card stays; the rest of an
            // incognito root is not listed to this root's agents
            return !by.is_some_and(hidden) && (!hidden(root) || placed_from_here(info));
        }
        match self.get.get(Kind::Sessions, Verb::Get) {
            Scope::All => true,
            Scope::Own => info["report_to"]["root"].as_str().is_some_and(|r| self.own(r)),
            Scope::None => false,
        }
    }

    /// May the caller read what was said in it?
    pub fn transcript(&self, info: &Value) -> bool {
        if let Some(root) = info["remote"]["root"].as_str() {
            // another root reads through this one only what runs on itself: what this root knows of a
            // third one's words it learnt with its own rights
            let not_theirs = match &self.who {
                Who::Root(n) => n.as_deref() != Some(root),
                Who::Home(_) => !self.own(root),
                _ => false,
            };
            if not_theirs || (!self.who.is_owner() && !self.who.is_peer() && self.hidden_sessions.contains(root)) {
                return false;
            }
        }
        self.session(info)
    }
}

/// A proxy of work a session of this root placed on another one.
fn placed_from_here(info: &Value) -> bool {
    info["remote"]["made"] == true && info["parentID"].as_str().is_some_and(|p| !p.is_empty())
}

/// Is an event of the bus for `who`: not one about a session it may not read.
pub fn event_shown(st: &AppState, who: &Who, ev: &Value) -> bool {
    if who.is_owner() {
        return true;
    }
    let pr = &ev["properties"];
    let sid = pr["sessionID"].as_str().or(pr["info"]["sessionID"].as_str()).or(pr["part"]["sessionID"].as_str()).or_else(|| pr["info"]["id"].as_str());
    let view = View::of(st, who.clone());
    let Some(sid) = sid else { return !who.is_peer() };
    match st.sessions.lock().unwrap().get(sid) {
        Some(s) => view.transcript(&s.info),
        // gone already: its own info rides along, else nothing of it is said to another root
        None if pr["info"]["remote"].is_object() || pr["info"]["title"].is_string() => view.transcript(&pr["info"]),
        None => !who.is_peer(),
    }
}

/// A call from another root that was granted `sessions.post: all` here may start and drive work even
/// as that root's MAIN (R1222-51 otherwise holds).
pub fn may_drive(st: &AppState, headers: &HeaderMap) -> bool {
    let who = who(&st.config.peers, headers, None);
    matches!(who, Who::Root(Some(_))) && cells_for(st, &who).get(Kind::Sessions, Verb::Post) == Scope::All
}

// ── enforcement: every route another root may call ───────────────────────────

/// What a route asks for.
#[derive(Debug, PartialEq)]
pub enum Need<'a> {
    /// who this root is (`GET /root`): always answered, with less when closed
    Identity,
    /// reports for work the caller's side placed or was asked to run: always taken in (the handler
    /// checks the session is theirs)
    Report,
    /// the events of followed sessions: the handler leaves out what may not be read
    Feed,
    /// something that is neither an artifact nor a session, open to any root this one is not closed to
    NotClosed,
    Rule(Kind, Verb, Thing<'a>),
    /// a stored file by its hash
    Blob(&'a str),
    /// the rules themselves: the owner's alone
    Permissions,
    /// a kind and a verb too, but no other root may call it (as before the rules): home's alone, and
    /// a list with no filter of its own asks for `all`
    HomesRule(Kind, Verb, Thing<'a>),
    /// this root's own settings and everything else: home's and the owner's, never another root's
    Home,
}

#[derive(Debug, PartialEq)]
pub enum Thing<'a> {
    /// a list, or something new: the handler filters or records
    Any,
    Session(&'a str),
    /// a message into a session: with `own`, the caller's work or this root's MAIN
    Message(&'a str),
    Artifact(&'a str),
}

/// Every route another root may call maps to a kind and a verb here; a route not named is this
/// root's own and its home's ([`Need::Home`]).
pub fn need<'a>(method: &str, path: &'a str) -> Need<'a> {
    use Kind::{Artifacts, Sessions};
    use Need::Rule;
    use Verb::{Delete, Get, Patch, Post};
    let segs: Vec<&str> = path.strip_prefix('/').unwrap_or(path).split('/').collect();
    match (method, segs.as_slice()) {
        ("GET", ["root"]) => Need::Identity,
        ("GET", ["root", "model"]) => Need::NotClosed,
        ("GET" | "PATCH", ["permissions"]) | ("GET" | "PATCH", ["root", _, "permissions"]) => Need::Permissions,
        ("GET", ["root", _, "sessions"]) => Need::HomesRule(Sessions, Get, Thing::Any),
        ("GET", ["root", _, "artifacts"]) => Need::HomesRule(Artifacts, Get, Thing::Any),
        ("POST", ["tree", "report"]) => Need::Report,
        ("POST", ["event", "feed"]) => Need::Feed,
        ("GET", ["session"] | ["session", "status"]) => Rule(Sessions, Get, Thing::Any),
        ("GET", ["tree"] | ["event"] | ["asks"] | ["harness", "claude", "sessions"]) => Need::HomesRule(Sessions, Get, Thing::Any),
        ("GET", ["session", id] | ["session", id, "message" | "context"]) => Rule(Sessions, Get, Thing::Session(id)),
        ("GET", ["session", id, "todo" | "inbox" | "notice"]) => Need::HomesRule(Sessions, Get, Thing::Session(id)),
        ("POST", ["ext", _, "call"]) => Rule(Sessions, Get, Thing::Any),
        ("POST", ["session"] | ["tree", "placed"]) => Rule(Sessions, Post, Thing::Any),
        ("POST", ["session", id, "message"]) => Rule(Sessions, Post, Thing::Message(id)),
        ("PATCH", ["session", id]) => Rule(Sessions, Patch, Thing::Session(id)),
        ("POST", ["session", id, "close" | "reopen" | "suggest-close" | "abort"] | ["api", "session", id, "model" | "agent" | "engine"]) => Rule(Sessions, Patch, Thing::Session(id)),
        ("POST", ["session", id, "switch-line"]) => Need::HomesRule(Sessions, Patch, Thing::Session(id)),
        ("DELETE", ["session", id]) => Rule(Sessions, Delete, Thing::Session(id)),
        ("GET", ["file", "artifacts"]) | ("POST", ["file", "artifact"]) => Rule(Artifacts, Get, Thing::Any),
        ("GET", ["artifacts"] | ["artifacts", "copies"]) => Need::HomesRule(Artifacts, Get, Thing::Any),
        ("GET", ["file", "upload", _]) => Need::Home,
        ("GET", ["file", hash] | ["file", hash, "info"]) => Need::Blob(hash),
        ("POST", ["artifacts"] | ["mods", "offer"]) => Rule(Artifacts, Post, Thing::Any),
        ("PATCH", ["artifacts", name]) => Rule(Artifacts, Patch, Thing::Artifact(name)),
        ("DELETE", ["artifacts", name]) => Rule(Artifacts, Delete, Thing::Artifact(name)),
        _ => Need::Home,
    }
}

/// Why a call is refused. `root` protects, `by` asked.
#[derive(Debug, PartialEq)]
pub struct Refusal {
    pub error: String,
    pub root: String,
    pub by: String,
    pub kind: Kind,
    pub verb: Verb,
    /// a line goes to this root's MAIN (its own rule refused, not a cached copy's)
    pub tell: bool,
}

impl Refusal {
    pub fn response(&self) -> Response {
        let body = json!({ "error": self.error, "permission": { "root": self.root, "by": self.by, "kind": self.kind.word(), "verb": self.verb.word() } });
        (StatusCode::FORBIDDEN, Json(body)).into_response()
    }
}

fn deed(k: Kind, v: Verb) -> &'static str {
    match (k, v) {
        (Kind::Artifacts, Verb::Get) => "look at the files",
        (Kind::Artifacts, Verb::Post) => "add a file",
        (Kind::Artifacts, Verb::Patch) => "change a file",
        (Kind::Artifacts, Verb::Delete) => "delete a file",
        (Kind::Sessions, Verb::Get) => "read the sessions",
        (Kind::Sessions, Verb::Post) => "start or message work",
        (Kind::Sessions, Verb::Patch) => "change a session",
        (Kind::Sessions, Verb::Delete) => "delete a session",
    }
}

fn refusal(st: &AppState, who: &Who, k: Kind, v: Verb, only_own: bool) -> Refusal {
    let p = &st.config.peers;
    let me = p.label(&p.me);
    let by = match who {
        Who::Home(id) => id.clone().unwrap_or_else(|| "home".into()),
        Who::Root(n) => n.clone().unwrap_or_else(|| "another root".into()),
        Who::Local => "a local agent".into(),
        Who::Owner | Who::OwnerViaHome => "your phone".into(),
    };
    let rules = load(&st.data_dir);
    let error = match &rules {
        _ if who.is_owner() || *who == Who::Local => {
            if who.is_owner() {
                format!("Deleting artifacts is off on {me}: turn it on in {me}'s permissions first.")
            } else {
                format!("Only your phone deletes artifacts on {me}.")
            }
        }
        Err(_) => format!("{me} cannot read its permissions, so it is closed to other roots until they are set again."),
        Ok(r) if r.incognito => format!("{me} is incognito: other roots see and change nothing there."),
        Ok(_) if only_own => format!("On {me}, another root may only {} of its own work: {me}'s permissions.", deed(k, v).split(' ').next().unwrap_or("touch")),
        Ok(_) => format!("{me} does not let {} {}: {me}'s permissions.", p.label(&by), deed(k, v)),
    };
    Refusal { error, root: p.me.clone(), by, kind: k, verb: v, tell: who.is_peer() }
}

/// May this request go on? The one place the rules are enforced. `query`: the request's.
pub fn admit(st: &AppState, who: &Who, method: &str, path: &str) -> Result<(), Refusal> {
    let p = &st.config.peers;
    let need = need(method, path);
    if let Need::Permissions = need {
        if who.is_owner() {
            return Ok(());
        }
        let mut r = refusal(st, who, Kind::Sessions, if method == "GET" { Verb::Get } else { Verb::Patch }, false);
        r.error = "Only the owner reads and sets permissions, from the app.".into();
        r.tell = false;
        return Err(r);
    }
    if !who.is_owner() {
        hidden_here(st, who, method, path)?;
    }
    let cells = cells_for(st, who);
    let refuse = |k, v, own| Err(refusal(st, who, k, v, own));
    let need_of = self::need(method, path);
    match need {
        Need::Identity | Need::Report | Need::Feed | Need::Permissions => Ok(()),
        Need::NotClosed if who.is_peer() && cells.closed() => refuse(Kind::Sessions, Verb::Get, false),
        Need::NotClosed => Ok(()),
        Need::Blob(hash) => {
            let none = cells.get(Kind::Artifacts, Verb::Get) == Scope::None && cells.get(Kind::Sessions, Verb::Get) == Scope::None;
            // a file this root sent out itself (a report, a message) is fetched by it even when closed
            if who.is_peer() && none && !p.sent_file(who, hash) { refuse(Kind::Artifacts, Verb::Get, false) } else { Ok(()) }
        }
        Need::Home | Need::HomesRule(..) if matches!(who, Who::Root(_)) => {
            let mut r = refusal(st, who, Kind::Sessions, if method == "GET" { Verb::Get } else { Verb::Patch }, false);
            r.error = "another root may not ask this here".into();
            r.tell = false;
            eprintln!("perms: {method} {path} from {} is home's alone", r.by);
            Err(r)
        }
        Need::Home => match who {
            // settings are no artifact and no session: only incognito (or unreadable rules) shuts them
            Who::Home(_) if !load(&st.data_dir).is_ok_and(|r| !r.incognito) => refuse(Kind::Sessions, if method == "GET" { Verb::Get } else { Verb::Patch }, false),
            _ => Ok(()),
        },
        Need::Rule(k, v, thing) | Need::HomesRule(k, v, thing) => {
            let scope = cells.get(k, v);
            if scope == Scope::None {
                return refuse(k, v, false);
            }
            if who.is_peer() && scope != Scope::All && thing == Thing::Any && matches!(need_of, Need::HomesRule(..)) {
                return refuse(k, v, true);
            }
            if !who.is_peer() || scope == Scope::All {
                return Ok(());
            }
            // `own`: only what that root made here (lists are filtered, new things recorded)
            let ok = match thing {
                Thing::Any => true,
                Thing::Session(id) => st.sessions.lock().unwrap().get(id).is_none_or(|s| session_is_theirs(st, who, s)),
                Thing::Message(id) => st.sessions.lock().unwrap().get(id).is_none_or(|s| {
                    session_is_theirs(st, who, s) || (!s.info["remote"].is_object() && crate::is_main_title(s.info["title"].as_str().unwrap_or_default()))
                }),
                Thing::Artifact(name) => !crate::artifact_edit::exists(st, name) || crate::artifact_edit::maker_of(st, name).is_some_and(|m| made_by(st, who, &m)),
            };
            if ok { Ok(()) } else { refuse(k, v, true) }
        }
    }
}

/// What this root keeps of a root that is incognito (or closed to this root's agents) is not read
/// through this one: a proxy's words, the cached lists of `/root/{name}/…`.
fn hidden_here(st: &AppState, who: &Who, method: &str, path: &str) -> Result<(), Refusal> {
    let segs: Vec<&str> = path.strip_prefix('/').unwrap_or(path).split('/').collect();
    let p = &st.config.peers;
    let shut = |root: &str, k: Kind| {
        let l = p.label(root);
        Err(Refusal {
            error: if peer_incognito(st, root) { format!("{l} is incognito: nothing of it is read from here.") } else { format!("{l} does not let this root read that: {l}'s permissions.") },
            root: root.to_string(),
            by: maker_name(who).unwrap_or_else(|| "a local agent".into()),
            kind: k,
            verb: if method == "GET" { Verb::Get } else if method == "DELETE" { Verb::Delete } else { Verb::Patch },
            tell: false,
        })
    };
    // another root is told nothing about a third one through this one: not the list kept here, and not by a
    // call made with the owner's rights to fill it (`mods-data` and `peers` are words, not roots)
    if who.is_peer()
        && let ["root", name, rest, ..] = segs.as_slice()
        && !matches!(*name, "mods-data" | "peers")
        && p.canon(name) != p.me
    {
        let l = p.label(&p.canon(name));
        return Err(Refusal {
            error: format!("{} does not answer for {l} to another root: ask {l} directly.", p.label(&p.me)),
            root: p.canon(name),
            by: maker_name(who).unwrap_or_else(|| "a local agent".into()),
            kind: if *rest == "artifacts" { Kind::Artifacts } else { Kind::Sessions },
            verb: if method == "GET" { Verb::Get } else if method == "DELETE" { Verb::Delete } else { Verb::Patch },
            tell: false,
        });
    }
    let (id, deeper) = match segs.as_slice() {
        ["session", id] if *id != "status" => (*id, false),
        ["session", id, _] => (*id, true),
        ["api", "session", id, _] => (*id, true),
        ["root", name, rest, ..] if !matches!(*rest, "mods" | "permissions") => {
            let name = p.canon(name);
            let k = if *rest == "artifacts" { Kind::Artifacts } else { Kind::Sessions };
            // a change is that root's own to refuse (it checks home's rule); a read may be served
            // from the copy here
            let hidden = method == "GET"
                && match *rest {
                    "artifacts" | "sessions" => hidden_roots(st, k).contains(&name),
                    // its settings are neither: only incognito shuts them
                    _ => peer_incognito(st, &name),
                };
            return if name != p.me && hidden { shut(&name, k) } else { Ok(()) };
        }
        _ => return Ok(()),
    };
    let info = match st.sessions.lock().unwrap().get(id) {
        Some(s) if s.info["remote"].is_object() => s.info.clone(),
        _ => return Ok(()),
    };
    let view = View::of(st, who.clone());
    let root = info["remote"]["root"].as_str().unwrap_or_default().to_string();
    let ok = if deeper { view.transcript(&info) } else { view.session(&info) };
    if ok { Ok(()) } else { shut(&root, Kind::Sessions) }
}

// ── the line for MAIN ────────────────────────────────────────────────────────

const TELL_EVERY_MS: u64 = 3_600_000;

/// The same refusal is logged once an hour, not at every call: a program that asks on a timer wrote thousands a day.
/// None = not now; Some = write it, with how often it came since the last time.
pub fn log_again(refused: &Refused, line: &str, now: u64) -> Option<String> {
    let mut refused = refused.lock().unwrap();
    if let Some((at, more)) = refused.get_mut(line) {
        if now.saturating_sub(*at) < TELL_EVERY_MS {
            *more += 1;
            return None;
        }
    }
    let more = refused.get(line).map_or(0, |(_, more)| *more);
    // ids in a path make lines without end: past this many, those not written for an hour go, then all
    if refused.len() >= 500 {
        refused.retain(|_, (at, _)| now.saturating_sub(*at) < TELL_EVERY_MS);
        if refused.len() >= 500 {
            refused.clear();
        }
    }
    refused.insert(line.to_string(), (now, 0));
    Some(if more == 0 { String::new() } else { format!(" (and {more} more like it since the last line)") })
}

/// Reads another root's brain makes on a timer: their refusals are not somebody asking.
fn polled(method: &str, path: &str) -> bool {
    matches!((method, path), ("GET", "/file/artifacts" | "/session/status" | "/root/mods") | ("POST", "/event/feed"))
}

/// One line in this root's MAIN per (who, kind, verb) per hour at most; no model turn.
pub fn tell(st: &AppState, r: &Refusal, method: &str, path: &str) {
    if !r.tell || polled(method, path) {
        return;
    }
    let now = now_ms();
    {
        let mut said = st.config.peers.told.lock().unwrap();
        let key = (r.by.clone(), r.kind.word(), r.verb.word());
        if said.get(&key).is_some_and(|at| now.saturating_sub(*at) < TELL_EVERY_MS) {
            return;
        }
        said.insert(key, now);
    }
    let Some(main) = crate::roots::local_main(st) else { return };
    let (p, by) = (&st.config.peers, &r.by);
    let line = format!("{} wanted to {} here, and was refused. {}", p.label(by), deed(r.kind, r.verb), r.error);
    crate::tree::post_engine_notice(st, &main, &line);
}

// ── GET /root ────────────────────────────────────────────────────────────────

/// `GET /root`'s answer for the current caller: closed or incognito to another root, only who this
/// is; every other root the caller may not see, only that it is there.
pub fn root_answer(st: &AppState, mut d: Value) -> Value {
    let who = current();
    let inc = incognito(st);
    if who.is_peer() {
        let c = cells_for(st, &who);
        if c.closed() {
            return json!({ "name": d["name"], "id": d["name"], "label": d["label"], "incognito": inc, "closed": true, "is_home": d["is_home"], "grant": c.json() });
        }
        d["grant"] = c.json();
    }
    // home's brain asking for the owner: also what home's agents may do here
    if who == Who::OwnerViaHome {
        d["grant"] = cells_for(st, &Who::Home(None)).json();
    }
    d["incognito"] = json!(inc);
    if !who.is_owner() {
        // session titles (load.rs): the owner's only
        if let Some(o) = d.as_object_mut() {
            o.remove("why");
        }
        if let Some(o) = d["load"].as_object_mut() {
            o.remove("top");
        }
        for r in d["roots"].as_array_mut().into_iter().flatten() {
            if let Some(o) = r.as_object_mut() {
                o.remove("why");
            }
        }
        let hidden = hidden_roots(st, Kind::Sessions);
        for r in d["roots"].as_array_mut().into_iter().flatten() {
            if r["name"].as_str().is_some_and(|n| hidden.contains(n)) && r["incognito"] == true {
                *r = json!({ "name": r["name"], "label": r["label"], "incognito": true, "reachable": r["reachable"], "seen": r["seen"] });
            }
        }
    }
    d
}

// ── the API ──────────────────────────────────────────────────────────────────

fn answer_err(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({ "error": msg }))).into_response()
}

/// The roots this one knows, home first: (id, is home).
fn known_roots(st: &AppState, rules: &Rules) -> Vec<(String, bool)> {
    let p = &st.config.peers;
    let home = p.home_id();
    let is_home = |id: &str| !p.is_home_root() && (home.as_deref() == Some(id) || p.is_home(id));
    let mut ids = p.names();
    ids.extend(rules.roots.keys().filter(|k| *k != HOME_KEY).cloned());
    if !p.is_home_root() && !ids.iter().any(|i| is_home(i)) {
        if let Some(h) = home.clone().or_else(|| rules.roots.contains_key(HOME_KEY).then(|| peers::HUB_DOOR_NAME.to_string())) {
            ids.push(h);
        }
    }
    ids.retain(|i| *i != p.me);
    ids.sort_by_key(|i| (!is_home(i), p.label(i).to_lowercase()));
    ids.dedup();
    ids.into_iter().map(|i| { let h = is_home(&i); (i, h) }).collect()
}

fn entry(st: &AppState, rules: &Result<Rules, String>, id: &str, home: bool) -> Value {
    let (set, cells, base) = match rules {
        Ok(r) => {
            let (key, base) = if home { (HOME_KEY, OPEN) } else { (id, r.every) };
            let over = r.roots.get(key);
            (over.is_some(), over.map_or(base, |p| p.over(base)), base)
        }
        Err(_) => (false, CLOSED, CLOSED),
    };
    let changed: Vec<String> = KINDS
        .iter()
        .flat_map(|&k| VERBS.iter().map(move |&v| (k, v)))
        .filter(|&(k, v)| cells.get(k, v) != base.get(k, v))
        .map(|(k, v)| format!("{}.{}", k.word(), v.word()))
        .collect();
    json!({ "id": id, "label": st.config.peers.label(id), "home": home, "set": set, "preset": cells.preset(), "cells": cells.json(), "changed": changed })
}

/// This root's rules as `GET /permissions` answers them.
pub fn view_json(st: &AppState) -> Value {
    let p = &st.config.peers;
    let rules = load(&st.data_dir);
    let fallback = Rules::default();
    let r = rules.as_ref().unwrap_or(&fallback);
    let every = if rules.is_ok() { r.every } else { CLOSED };
    let roots: Vec<Value> = known_roots(st, r).iter().map(|(id, home)| entry(st, &rules, id, *home)).collect();
    json!({
        "root": p.me,
        "label": p.label(&p.me),
        "home": p.is_home_root(),
        "state": if rules.is_ok() { "ok" } else { "unreadable" },
        "incognito": rules.is_ok() && r.incognito,
        "phone": { "delete_artifacts": rules.is_ok() && r.delete_artifacts },
        "every": { "preset": every.preset(), "cells": every.json() },
        "roots": roots,
    })
}

/// `{preset?, cells?}`: the preset's whole table, or some cells; the cells go over the preset.
fn asked(v: &Value) -> Result<(Option<Cells>, Partial), String> {
    let o = v.as_object().ok_or("a rule is {preset?, cells?}")?;
    if let Some(k) = o.keys().find(|k| !matches!(k.as_str(), "preset" | "cells")) {
        return Err(format!("unknown key {k:?} (preset, cells)"));
    }
    let preset = o.get("preset").map(preset_cells).transpose()?;
    let cells = o.get("cells").map(Partial::parse).transpose()?.unwrap_or_default();
    Ok((preset, cells))
}

/// Has the home this joined root knows said it has these rules (it marks the owner's calls)?
fn home_marks(st: &AppState) -> bool {
    let p = &st.config.peers;
    let Some(home) = p.home_id() else { return false };
    let snaps = p.snapshots.lock().unwrap();
    snaps.get(&home).is_some_and(|s| s["marks"] == true)
}

/// Applies a `PATCH /permissions` body; nothing is written unless all of it is right.
pub fn patch(st: &AppState, body: &Value) -> Result<(), (StatusCode, String)> {
    let bad = |e: String| (StatusCode::BAD_REQUEST, e);
    let o = body.as_object().ok_or_else(|| bad("a change is {incognito?, phone?, every?, roots?}".into()))?;
    if let Some(k) = o.keys().find(|k| !matches!(k.as_str(), "incognito" | "phone" | "every" | "roots")) {
        return Err(bad(format!("unknown key {k:?} (incognito, phone, every, roots)")));
    }
    let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let p = &st.config.peers;
    let mut unreadable = false;
    let mut rules = match load(&st.data_dir) {
        Ok(r) => r,
        // the file is set again only by saying what every other root may do
        Err(why) => {
            if !o.get("every").is_some_and(|e| e["preset"].is_string()) {
                return Err((StatusCode::CONFLICT, format!("the permissions file cannot be read ({why}): choose the rule for every other root first")));
            }
            unreadable = true;
            Rules::default()
        }
    };
    if let Some(v) = o.get("incognito") {
        rules.incognito = v.as_bool().ok_or_else(|| bad("incognito is true or false".into()))?;
        // the phone reaches an incognito joined root by home's mark alone: a change that came marked
        // proves home has it, else home must have said that it does
        if rules.incognito && !p.is_home_root() && current() == Who::Owner && !home_marks(st) {
            return Err((StatusCode::CONFLICT, "the home root cannot mark your calls yet, so incognito would shut your phone out of this root: update home first".into()));
        }
    }
    if let Some(v) = o.get("phone") {
        rules.delete_artifacts = phone_of(v).map_err(bad)?;
    }
    if let Some(v) = o.get("every") {
        let (preset, cells) = asked(v).map_err(bad)?;
        rules.every = cells.over(preset.unwrap_or(rules.every));
    }
    if let Some(v) = o.get("roots") {
        for (name, v) in v.as_object().ok_or_else(|| bad("roots is {<root>: rule | null}".into()))? {
            let id = p.canon(name);
            if id == p.me || !peers::valid_id(&id) {
                return Err(bad(format!("{name:?} is not another root")));
            }
            let home = !p.is_home_root() && (p.home_id().as_deref() == Some(id.as_str()) || p.is_home(&id));
            let key = if home { HOME_KEY.to_string() } else { id };
            if v.is_null() {
                rules.roots.remove(&key);
                continue;
            }
            let (preset, cells) = asked(v).map_err(bad)?;
            let mut over = match preset {
                Some(c) => Partial::all(c),
                None => rules.roots.get(&key).cloned().unwrap_or_default(),
            };
            for (k, v, s) in cells.0 {
                over.put(k, v, s);
            }
            if over.0.is_empty() {
                rules.roots.remove(&key);
            } else {
                rules.roots.insert(key, over);
            }
        }
    }
    let server = |e: std::io::Error| (StatusCode::INTERNAL_SERVER_ERROR, format!("the permissions were not saved: {e}"));
    if unreadable {
        let kept = st.data_dir.join(format!("permissions.json.unreadable-{}", now_ms()));
        std::fs::rename(file(&st.data_dir), &kept).map_err(server)?;
        eprintln!("perms: the unreadable rules are kept as {}", kept.display());
    }
    save(&st.data_dir, &rules).map_err(server)?;
    eprintln!("perms: rules changed (incognito {})", rules.incognito);
    Ok(())
}

/// `GET /permissions`.
pub async fn get_permissions(State(st): State<AppState>) -> Response {
    Json(view_json(&st)).into_response()
}

/// `PATCH /permissions`.
pub async fn patch_permissions(State(st): State<AppState>, Json(body): Json<Value>) -> Response {
    match patch(&st, &body) {
        Ok(()) => {
            crate::publish(&st, "permissions.updated", json!({ "root": st.config.peers.me }));
            Json(view_json(&st)).into_response()
        }
        Err((code, e)) => answer_err(code, &e),
    }
}

// ── the same for a joined root, through home ─────────────────────────────────

/// What a root's answer says of itself and of home's agents, kept for [`hidden_roots`] at once (the
/// watch loop would be up to 30 s late) and for when it is off.
fn keep(st: &AppState, name: &str, v: &Value) {
    let agents = v["roots"].as_array().into_iter().flatten().find(|r| r["home"] == true).map(|r| r["cells"].clone());
    crate::roots::update_snapshot(st, name, |snap| {
        snap["permissions"] = v.clone();
        snap["permissions_ms"] = json!(now_ms());
        snap["incognito"] = json!(v["incognito"] == true);
        snap["grant"] = if v["incognito"] == true || v["state"] != "ok" { CLOSED.json() } else { agents.clone().unwrap_or(Value::Null) };
    });
}

/// Every root home knows has its line, in the joined root's answer too (one it has not met yet is on
/// its default).
fn fill_in(st: &AppState, name: &str, v: &mut Value) {
    let p = &st.config.peers;
    let every = Cells::parse(&v["every"]["cells"]);
    let state_ok = v["state"] == "ok";
    let mut others = p.names();
    others.push(p.me.clone());
    let Some(list) = v["roots"].as_array_mut() else { return };
    for r in list.iter_mut() {
        if let Some(id) = r["id"].as_str().map(String::from) {
            // the names the owner knows them by are home's
            r["label"] = json!(p.label(&id));
            if id == p.me || id == peers::HUB_DOOR_NAME {
                r["home"] = json!(true);
            }
        }
    }
    for id in others {
        if id == name || list.iter().any(|r| r["id"] == id.as_str() || (id == p.me && r["home"] == true)) {
            continue;
        }
        let home = id == p.me;
        let cells = if !state_ok { CLOSED } else if home { OPEN } else { every.unwrap_or(CLOSED) };
        list.push(json!({ "id": id, "label": p.label(&id), "home": home, "set": false, "preset": cells.preset(), "cells": cells.json(), "changed": [] }));
    }
    list.sort_by_key(|r| (r["home"] != true, r["label"].as_str().unwrap_or_default().to_lowercase()));
    v["label"] = json!(p.label(name));
}

/// A change was sent to `label` and no usable answer came back: it may or may not have been made.
/// Never "off, nothing was changed" (the contract's `unknown`): the app reads again and shows what is true.
pub(crate) fn lost_answer(label: &str, why: &str) -> Response {
    eprintln!("perms: a change sent to {label} got no answer: {why}");
    (StatusCode::BAD_GATEWAY, Json(json!({ "unknown": true, "error": format!("{label} did not answer: the change may or may not have been made") }))).into_response()
}

enum Far {
    Answer(Value),
    /// the call never left, or it asked for nothing to change
    Off,
    /// a change that left and got no usable answer
    Lost(String),
    Old,
    Refused(u16, Value),
}

async fn far(st: &AppState, name: &str, method: &str, body: Option<Value>) -> Far {
    let lost = |why: String| if method == "GET" { Far::Off } else { Far::Lost(why) };
    match peers::call_raw(st, name, method, "/permissions", body, 8_000).await {
        Ok((200, v)) if v["every"].is_object() => Far::Answer(v),
        Ok((404 | 405, _)) => Far::Old,
        Ok((code @ 502..=504, _)) => lost(format!("status {code}")),
        Ok((200, _)) if method != "GET" => Far::Lost("an answer with no rules in it".into()),
        Err(e) if peers::surely_unsent(&e) => Far::Off,
        Err(e) => lost(e.msg),
        Ok((code, v)) => Far::Refused(code, v),
    }
}

fn known(st: &AppState, name: &str) -> bool {
    let p = &st.config.peers;
    p.url(name).is_some() || p.snapshots.lock().unwrap().contains_key(name)
}

/// `GET /root/{name}/permissions`: that root's rules through its brain; off: the last known, read-only.
pub async fn get_root_permissions(State(st): State<AppState>, Path(name): Path<String>) -> Response {
    let name = st.config.peers.canon(&name);
    if name == st.config.peers.me {
        return get_permissions(State(st)).await;
    }
    if !known(&st, &name) {
        return answer_err(StatusCode::NOT_FOUND, &format!("unknown root {name}"));
    }
    let label = st.config.peers.label(&name);
    match far(&st, &name, "GET", None).await {
        Far::Answer(mut v) => {
            fill_in(&st, &name, &mut v);
            keep(&st, &name, &v);
            Json(v).into_response()
        }
        // a read changes nothing: `far` calls a lost one `Off`
        Far::Off | Far::Lost(_) => {
            let snap = st.config.peers.snapshots.lock().unwrap().get(&name).cloned().unwrap_or(Value::Null);
            match snap["permissions"].as_object() {
                Some(o) => {
                    let mut v = Value::Object(o.clone());
                    v["offline"] = json!(true);
                    v["seen_ms"] = snap["permissions_ms"].clone();
                    Json(v).into_response()
                }
                // never read: nothing to show
                None => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "offline": true, "root": name, "label": label, "error": format!("{label} is off, and its permissions were never read here") }))).into_response(),
            }
        }
        Far::Old => Json(json!({ "unsupported": true, "root": name, "label": label })).into_response(),
        Far::Refused(code, v) => (StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY), Json(v)).into_response(),
    }
}

/// `PATCH /root/{name}/permissions`: set on that root's brain or not at all — nothing is queued.
pub async fn patch_root_permissions(State(st): State<AppState>, Path(name): Path<String>, Json(body): Json<Value>) -> Response {
    let name = st.config.peers.canon(&name);
    if name == st.config.peers.me {
        return patch_permissions(State(st), Json(body)).await;
    }
    if !known(&st, &name) {
        return answer_err(StatusCode::NOT_FOUND, &format!("unknown root {name}"));
    }
    let label = st.config.peers.label(&name);
    // the joined root may name home by another word than home's id
    match far(&st, &name, "PATCH", Some(body)).await {
        Far::Answer(mut v) => {
            fill_in(&st, &name, &mut v);
            keep(&st, &name, &v);
            crate::publish(&st, "permissions.updated", json!({ "root": name }));
            Json(v).into_response()
        }
        Far::Off => (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "offline": true, "error": format!("{label} is off: nothing was changed, and nothing waits to be") }))).into_response(),
        Far::Lost(why) => lost_answer(&label, &why),
        Far::Old => (StatusCode::NOT_FOUND, Json(json!({ "unsupported": true, "error": format!("{label} needs an update for permissions") }))).into_response(),
        Far::Refused(code, v) => (StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY), Json(v)).into_response(),
    }
}

/// A refusal's log line → when it was last written, and how often it came since.
pub type Refused = Mutex<HashMap<String, (u64, u64)>>;

/// Lines said to MAIN, by (who, kind, verb).
pub type Told = Mutex<HashMap<(String, &'static str, &'static str), u64>>;

#[cfg(test)]
#[path = "perms_tests.rs"]
mod tests;
