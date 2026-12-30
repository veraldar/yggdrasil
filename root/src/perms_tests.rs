//! The rules between roots, cell by cell. The expected tables are written out here by hand, never read
//! from `perms.rs`; each arm that allows has its arm that refuses, so a rule that stops being enforced
//! turns a test red.

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

use super::*;
use crate::roots::tests::{TOKEN, bind, peers_of, req, serve, state};

type H = Vec<(&'static str, &'static str)>;

const DOOR: (&str, &str) = ("x-ygg-door", door::TEST_TOKEN);

fn phone() -> H {
    vec![DOOR]
}

/// A call as the trunk's door hands it over: `from` = whose tunnel it came in.
fn wg(from: &'static str) -> H {
    vec![("x-ygg-via", "wg"), ("x-ygg-from", from), ("x-ygg-peer", TOKEN)]
}

fn headers(h: &H) -> HeaderMap {
    let mut m = HeaderMap::new();
    for (k, v) in h {
        m.insert(axum::http::HeaderName::from_static(k), v.parse().unwrap());
    }
    m
}

// ── the expected tables ──────────────────────────────────────────────────────

/// preset, artifacts get/post/patch/delete, sessions get/post/patch/delete (the owner's wireframe).
const TABLE: [(&str, [&str; 4], [&str; 4]); 4] = [
    ("closed", ["none", "none", "none", "none"], ["none", "none", "none", "none"]),
    ("look", ["all", "none", "none", "none"], ["all", "none", "none", "none"]),
    ("own", ["all", "yes", "own", "none"], ["all", "own", "own", "own"]),
    ("open", ["all", "yes", "all", "none"], ["all", "all", "all", "all"]),
];

/// One call: what it is, which cell decides it, and whether what it touches is the caller's own
/// (None: a list or something new, which `own` lets in).
struct Call {
    method: &'static str,
    path: String,
    kind: usize,
    verb: usize,
    own: Option<bool>,
}

struct World {
    st: AppState,
    /// the other root that asks
    them: &'static str,
    calls: Vec<Call>,
}

fn session_of(st: &AppState, title: &str, asked_by: Option<&str>) -> String {
    let id = crate::new_session(st, title, None, Some("build"), None, None)["id"].as_str().unwrap().to_string();
    if let Some(r) = asked_by {
        crate::with_session(st, &id, |s| s.info["report_to"] = json!({ "root": r, "session": "ses_there" }));
    }
    id
}

/// An artifact name no real folder holds (the tests write and delete them).
fn file_name(tag: &str, st: &AppState) -> String {
    format!("perms-test-{}-{tag}.md", st.data_dir.file_name().unwrap().to_string_lossy())
}

/// A root (`home`, or the joined root `lab`) with a session and a file made for `them`, one of each
/// that is not, and its MAIN.
fn world(joined: bool) -> World {
    let (tag, peers, them) = if joined {
        let mut p = peers_of("lab", "home=http://127.0.0.1:1,thor=http://127.0.0.1:1", Some(TOKEN));
        p.own_main = true;
        p.home = Some("home".into());
        ("perms-lab", p, "home")
    } else {
        ("perms-home", peers_of("home", "lab=http://127.0.0.1:1,thor=http://127.0.0.1:1", Some(TOKEN)), "lab")
    };
    let st = state(tag, peers);
    let main = session_of(&st, "[MAIN]", None);
    let theirs = session_of(&st, "their work", Some(them));
    let mine = session_of(&st, "my work", None);
    let (ta, ma) = (file_name("theirs", &st), file_name("mine", &st));
    crate::artifact_edit::create(&st, &ta, b"theirs", Some(them.to_string())).unwrap();
    crate::artifact_edit::create(&st, &ma, b"mine", None).unwrap();

    let mut calls = Vec::new();
    let mut c = |method: &'static str, path: String, kind: usize, verb: usize, own: Option<bool>| calls.push(Call { method, path, kind, verb, own });
    const A: usize = 0;
    const S: usize = 1;
    const GET: usize = 0;
    const POST: usize = 1;
    const PATCH: usize = 2;
    const DELETE: usize = 3;
    for p in ["/session", "/session/status"] {
        c("GET", p.into(), S, GET, None);
    }
    c("POST", "/ext/librarian/call".into(), S, GET, None);
    c("POST", "/session".into(), S, POST, None);
    c("POST", "/tree/placed".into(), S, POST, None);
    c("POST", format!("/session/{main}/message"), S, POST, None);
    for (id, own) in [(&theirs, true), (&mine, false)] {
        for tail in ["", "/message", "/context"] {
            c("GET", format!("/session/{id}{tail}"), S, GET, Some(own));
        }
        c("POST", format!("/session/{id}/message"), S, POST, Some(own));
        c("PATCH", format!("/session/{id}"), S, PATCH, Some(own));
        for tail in ["close", "abort"] {
            c("POST", format!("/session/{id}/{tail}"), S, PATCH, Some(own));
        }
        for tail in ["model", "agent", "engine"] {
            c("POST", format!("/api/session/{id}/{tail}"), S, PATCH, Some(own));
        }
        c("DELETE", format!("/session/{id}"), S, DELETE, Some(own));
    }
    c("GET", "/file/artifacts".into(), A, GET, None);
    c("POST", "/file/artifact".into(), A, GET, None);
    c("POST", "/artifacts".into(), A, POST, None);
    c("POST", "/mods/offer".into(), A, POST, None);
    for (name, own) in [(&ta, true), (&ma, false)] {
        c("PATCH", format!("/artifacts/{name}"), A, PATCH, Some(own));
        c("DELETE", format!("/artifacts/{name}"), A, DELETE, Some(own));
    }
    World { st, them, calls }
}

impl World {
    fn who(&self) -> Who {
        if self.them == "home" { Who::Home(Some("home".into())) } else { Who::Root(Some(self.them.into())) }
    }

    fn allowed(&self, who: &Who, c: &Call) -> bool {
        admit(&self.st, who, c.method, &c.path).is_ok()
    }

    fn rule_for_them(&self, rule: Value) {
        patch(&self.st, &json!({ "roots": { self.them: rule } })).unwrap();
    }

    /// Every call answers as `cell(kind, verb)` says.
    fn check(&self, label: &str, cell: impl Fn(usize, usize) -> &'static str) {
        let who = self.who();
        for c in &self.calls {
            let want = match cell(c.kind, c.verb) {
                "none" => false,
                "all" | "yes" => true,
                _ => c.own.unwrap_or(true),
            };
            assert_eq!(self.allowed(&who, c), want, "{label}: {} {} (cell {}/{}, own {:?})", c.method, c.path, c.kind, c.verb, c.own);
        }
    }
}

fn of_table(name: &str) -> impl Fn(usize, usize) -> &'static str {
    let row = *TABLE.iter().find(|r| r.0 == name).unwrap();
    move |k, v| if k == 0 { row.1[v] } else { row.2[v] }
}

#[test]
fn every_preset_on_every_call_for_another_root_and_for_home() {
    for joined in [false, true] {
        let w = world(joined);
        for (name, ..) in TABLE {
            w.rule_for_them(json!({ "preset": name }));
            w.check(&format!("{name} for {}", w.them), of_table(name));
        }
    }
}

/// Each of the eight cells decides its own calls and no others: alone on a closed table it opens
/// exactly them, alone off an open table it shuts exactly them, and `own` splits them by maker.
#[test]
fn each_cell_alone() {
    const KIND: [&str; 2] = ["artifacts", "sessions"];
    const VERB: [&str; 4] = ["get", "post", "patch", "delete"];
    for joined in [false, true] {
        let w = world(joined);
        for k in 0..2 {
            for v in 0..4 {
                let all: &'static str = if k == 0 && v == 1 { "yes" } else { "all" };
                let one = |scope: &str| json!({ KIND[k]: { VERB[v]: scope } });
                w.rule_for_them(json!({ "preset": "closed", "cells": one(all) }));
                w.check(&format!("only {}.{}", KIND[k], VERB[v]), |a, b| if (a, b) == (k, v) { all } else { "none" });
                w.rule_for_them(json!({ "preset": "open", "cells": { "artifacts": { "delete": "all" } } }));
                w.rule_for_them(json!({ "cells": one("none") }));
                w.check(&format!("all but {}.{}", KIND[k], VERB[v]), |a, b| {
                    if (a, b) == (k, v) { "none" } else if (a, b) == (0, 1) { "yes" } else { "all" }
                });
                if !(k == 0 && v == 1) {
                    w.rule_for_them(json!({ "preset": "closed", "cells": one("own") }));
                    w.check(&format!("{}.{} own", KIND[k], VERB[v]), |a, b| if (a, b) == (k, v) { "own" } else { "none" });
                }
            }
        }
    }
}

#[test]
fn with_nothing_saved_the_defaults_apply_and_nobody_deletes_an_artifact() {
    let home = world(false);
    assert!(!file(&home.st.data_dir).exists());
    home.check("default for another root", of_table("own"));
    let lab = world(true);
    lab.check("default for home", of_table("open"));
    // a third root, at the joined root, is another root like any other
    let thor = Who::Root(Some("thor".into()));
    assert!(admit(&lab.st, &thor, "GET", "/session").is_ok());
    assert!(admit(&lab.st, &thor, "PATCH", &lab.calls.iter().find(|c| c.method == "PATCH").unwrap().path).is_err());

    for w in [&home, &lab] {
        let del: Vec<&Call> = w.calls.iter().filter(|c| c.kind == 0 && c.verb == 3).collect();
        for who in [Who::Owner, Who::OwnerViaHome, Who::Local, w.who()] {
            assert!(del.iter().all(|c| !w.allowed(&who, c)), "{who:?} deletes by default");
        }
        // the phone and the root's own agents do everything else
        for c in w.calls.iter().filter(|c| !(c.kind == 0 && c.verb == 3)) {
            assert!(w.allowed(&Who::Owner, c) && w.allowed(&Who::OwnerViaHome, c) && w.allowed(&Who::Local, c), "{} {}", c.method, c.path);
        }
        // turned on for this root: the phone deletes, nobody else
        patch(&w.st, &json!({ "phone": { "delete_artifacts": true } })).unwrap();
        assert!(del.iter().all(|c| w.allowed(&Who::Owner, c) && w.allowed(&Who::OwnerViaHome, c)));
        assert!(del.iter().all(|c| !w.allowed(&Who::Local, c) && !w.allowed(&w.who(), c)));
    }
}

#[test]
fn a_call_that_names_no_root_gets_the_least_of_every_rule() {
    let w = world(false);
    let nameless = Who::Root(None);
    let post = w.calls.iter().find(|c| c.method == "POST" && c.path == "/session").unwrap();
    assert!(w.allowed(&nameless, post), "with no override it is the default");
    patch(&w.st, &json!({ "roots": { "thor": { "preset": "closed" } } })).unwrap();
    assert!(!w.allowed(&nameless, post), "leaving the name out gets a closed root nothing");
    assert!(w.allowed(&Who::Root(Some("lab".into())), post), "a named root keeps its own rule");
}

#[test]
fn incognito_shuts_every_other_root_over_all_rules_and_keeps_them() {
    for joined in [false, true] {
        let w = world(joined);
        w.rule_for_them(json!({ "preset": "open", "cells": { "artifacts": { "delete": "all" } } }));
        w.check("open", |a, b| if (a, b) == (0, 1) { "yes" } else { "all" });
        patch(&w.st, &json!({ "incognito": true })).unwrap();
        w.check("incognito", |_, _| "none");
        assert!(w.calls.iter().filter(|c| !(c.kind == 0 && c.verb == 3)).all(|c| w.allowed(&Who::Owner, c) && w.allowed(&Who::OwnerViaHome, c)), "the phone still does everything");
        assert!(w.calls.iter().filter(|c| !(c.kind == 0 && c.verb == 3)).all(|c| w.allowed(&Who::Local, c)), "its own agents are not another root");
        // work already under way still reports, and the root still says who it is
        for (m, p) in [("POST", "/tree/report"), ("POST", "/event/feed"), ("GET", "/root")] {
            assert!(admit(&w.st, &w.who(), m, p).is_ok(), "{m} {p}");
        }
        for (m, p) in [("GET", "/root/model"), ("GET", "/file/upload/u1")] {
            assert!(admit(&w.st, &w.who(), m, p).is_err(), "{m} {p}");
        }
        patch(&w.st, &json!({ "incognito": false })).unwrap();
        w.check("open again, as it was", |a, b| if (a, b) == (0, 1) { "yes" } else { "all" });
    }
}

#[test]
fn a_file_that_cannot_be_read_closes_and_is_never_rewritten() {
    for bad in ["{", "[]", r#"{"v":2}"#, r#"{"v":1,"incognitoo":true}"#, r#"{"v":1,"roots":{"lab":{"sessions":{"get":"some"}}}}"#] {
        let w = world(false);
        std::fs::write(file(&w.st.data_dir), bad).unwrap();
        w.check(bad, |_, _| "none");
        assert!(w.calls.iter().filter(|c| !(c.kind == 0 && c.verb == 3)).all(|c| w.allowed(&Who::Owner, c)), "the phone is still in");
        let v = view_json(&w.st);
        assert_eq!(v["state"], "unreadable");
        assert_eq!(v["every"]["preset"], "closed");
        // a change that does not say what everybody may do leaves the file alone
        for body in [json!({ "incognito": true }), json!({ "roots": { "lab": { "preset": "open" } } }), json!({ "every": { "cells": { "sessions": { "get": "all" } } } })] {
            assert_eq!(patch(&w.st, &body).unwrap_err().0, StatusCode::CONFLICT, "{body}");
        }
        assert_eq!(std::fs::read_to_string(file(&w.st.data_dir)).unwrap(), bad);
        patch(&w.st, &json!({ "every": { "preset": "own" } })).unwrap();
        assert_eq!(view_json(&w.st)["state"], "ok");
        w.check("set again", of_table("own"));
        let kept: Vec<_> = std::fs::read_dir(&*w.st.data_dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("permissions.json.unreadable-")).collect();
        assert_eq!(std::fs::read_to_string(kept[0].path()).unwrap(), bad, "the old file is kept as it was");
    }
}

#[test]
fn a_change_is_written_whole_or_not_at_all() {
    let w = world(false);
    for body in [
        json!([1]),
        json!({ "incognito": "yes" }),
        json!({ "nothing": 1 }),
        json!({ "phone": { "delete": true } }),
        json!({ "every": { "preset": "wide" } }),
        json!({ "incognito": true, "roots": { "lab": { "cells": { "sessions": { "get": "yes" } } } } }),
        json!({ "incognito": true, "roots": { "home": { "preset": "open" } } }),
        json!({ "roots": { "../x": { "preset": "open" } } }),
    ] {
        assert_eq!(patch(&w.st, &body).unwrap_err().0, StatusCode::BAD_REQUEST, "{body}");
        assert!(!file(&w.st.data_dir).exists(), "{body} wrote something");
    }
    w.rule_for_them(json!({ "cells": { "artifacts": { "delete": "own" } } }));
    let lab = |v: &Value| v["roots"].as_array().unwrap().iter().find(|r| r["id"] == "lab").cloned().unwrap();
    let v = lab(&view_json(&w.st));
    assert_eq!((v["set"].as_bool(), v["changed"].clone(), v["preset"].clone()), (Some(true), json!(["artifacts.delete"]), Value::Null));
    // "back to default" drops the override
    w.rule_for_them(Value::Null);
    let v = lab(&view_json(&w.st));
    assert_eq!((v["set"].as_bool(), v["changed"].clone(), v["preset"].clone()), (Some(false), json!([]), json!("own")));
    // an override keeps to its cells: the rest follows the rule for everybody
    w.rule_for_them(json!({ "cells": { "sessions": { "delete": "none" } } }));
    patch(&w.st, &json!({ "every": { "preset": "look" } })).unwrap();
    assert_eq!(lab(&view_json(&w.st))["cells"]["artifacts"]["post"], "none");
}

/// What no other root could call before the rules it cannot call now, whatever its rule; home's
/// agents have it under their rule (a list with no filter of its own: only where they read all).
#[test]
fn what_was_never_another_root_s_still_is_not() {
    let w = world(false);
    let lab = world(true);
    let theirs = |w: &World| w.calls.iter().find(|c| c.own == Some(true) && c.method == "PATCH" && c.kind == 1).unwrap().path.clone();
    let routes = |id: &str| {
        let lists = ["/tree", "/event", "/asks", "/harness/claude/sessions", "/artifacts", "/artifacts/copies"].map(|p| ("GET", p.to_string()));
        let one = ["todo", "inbox", "notice"].map(|t| ("GET", format!("{id}/{t}")));
        (lists, one, ("POST", format!("{id}/switch-line")))
    };
    for preset in ["open", "look", "own"] {
        w.rule_for_them(json!({ "preset": preset }));
        lab.rule_for_them(json!({ "preset": preset }));
        let (lists, one, switch) = routes(&theirs(&w));
        for (m, p) in lists.iter().chain(&one).chain([&switch]) {
            assert!(admit(&w.st, &w.who(), m, p).is_err(), "{preset}: another root {m} {p}");
            assert!(admit(&w.st, &Who::Owner, m, p).is_ok() && admit(&w.st, &Who::Local, m, p).is_ok(), "{m} {p}");
        }
        let (lists, one, switch) = routes(&theirs(&lab));
        for (m, p) in lists.iter().chain(&one) {
            assert!(admit(&lab.st, &lab.who(), m, p).is_ok(), "{preset}: home {m} {p}");
        }
        assert_eq!(admit(&lab.st, &lab.who(), switch.0, &switch.1).is_ok(), preset != "look", "{preset}: home switches the line");
    }
    let (lists, ..) = routes(&theirs(&lab));
    for rule in [json!({ "preset": "closed" }), json!({ "cells": { "artifacts": { "get": "own" }, "sessions": { "get": "own" } } })] {
        lab.rule_for_them(rule.clone());
        for (m, p) in &lists {
            assert!(admit(&lab.st, &lab.who(), m, p).is_err(), "{rule}: {p}");
            assert!(admit(&lab.st, &Who::Owner, m, p).is_ok(), "{rule}: {p}");
        }
    }
}

/// A route nobody mapped is this root's own and home's: never another root's, whatever it may do.
#[test]
fn a_route_not_mapped_stays_refused_to_another_root() {
    let w = world(false);
    w.rule_for_them(json!({ "preset": "open", "cells": { "artifacts": { "delete": "all" } } }));
    let lab = world(true);
    let routes = [
        ("GET", "/provider"), ("PUT", "/provider"), ("GET", "/agent"), ("PUT", "/agent/build"), ("PUT", "/engine/claude"),
        ("PUT", "/root/theme"), ("DELETE", "/root/peers/lab"), ("GET", "/root/lab/sessions"), ("PATCH", "/root/lab/artifacts/a.md"),
        ("POST", "/file/upload"), ("PUT", "/file/upload/u1"), ("GET", "/file/upload/u1"), ("POST", "/session/x/unknown"),
        ("PUT", "/artifacts/a.md"), ("POST", "/skins/install"), ("PUT", "/harness/claude/may-use"), ("POST", "/root/peers/lab/model"),
    ];
    for (m, p) in routes {
        assert!(admit(&w.st, &w.who(), m, p).is_err(), "another root: {m} {p}");
        assert!(admit(&lab.st, &lab.who(), m, p).is_ok(), "home: {m} {p}");
        assert!(admit(&w.st, &Who::Local, m, p).is_ok(), "its own: {m} {p}");
    }
    for m in ["GET", "PATCH"] {
        for p in ["/permissions", "/root/lab/permissions"] {
            for st in [&w.st, &lab.st] {
                assert!(admit(st, &Who::Owner, m, p).is_ok());
                for who in [Who::Local, Who::Home(Some("home".into())), Who::Root(Some("lab".into())), Who::Root(None)] {
                    assert!(admit(st, &who, m, p).is_err(), "{who:?} {m} {p}");
                }
            }
        }
    }
}

#[test]
fn who_is_asking() {
    let home = world(false).st;
    let lab = world(true).st;
    let who = |st: &AppState, h: &H, q: Option<&str>| super::who(&st.config.peers, &headers(h), q);
    assert_eq!(who(&home, &phone(), None), Who::Owner);
    assert_eq!(who(&home, &vec![], None), Who::Local);
    assert_eq!(who(&home, &vec![], Some(MARK)), Who::Local, "the mark is nothing from this computer");
    assert_eq!(who(&home, &wg("lab"), Some(MARK)), Who::Root(Some("lab".into())), "home takes no mark");
    // the door's secret on a call from another root makes it nobody's phone
    let mut h = wg("lab");
    h.push(DOOR);
    assert_eq!(who(&home, &h, None), Who::Root(Some("lab".into())));
    for from in ["home", "local"] {
        let h: H = if from == "home" { wg("home") } else { wg("local") };
        assert_eq!(who(&lab, &h, None), Who::Home(Some("home".into())), "{from}: home's agents");
        assert_eq!(who(&lab, &h, Some(MARK)), Who::OwnerViaHome, "{from}: the phone, through home");
        assert_eq!(who(&lab, &h, Some("a=1&ygg-owner=1")), Who::OwnerViaHome);
        assert_eq!(who(&lab, &h, Some("ygg-owner=10")), Who::Home(Some("home".into())));
    }
    assert_eq!(who(&lab, &wg("thor"), Some(MARK)), Who::Root(Some("thor".into())), "a mark from a root that is not home is ignored");
    let nameless: H = vec![("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)];
    assert_eq!(who(&lab, &nameless, Some(MARK)), Who::Root(None));
}

#[tokio::test]
async fn home_marks_only_what_it_asks_for_the_owner() {
    let home = world(false).st;
    let lab = world(true).st;
    let p = &home.config.peers;
    assert_eq!(marked(p, "/session").unwrap(), "/session", "an agent's call is not marked");
    assert_eq!(as_owner(async { marked(p, "/session").unwrap() }).await, "/session?ygg-owner=1");
    assert_eq!(as_owner(async { marked(p, "/file/artifacts?sum=a").unwrap() }).await, "/file/artifacts?sum=a&ygg-owner=1");
    assert_eq!(as_owner(async { marked(&lab.config.peers, "/session").unwrap() }).await, "/session", "only home marks");
    assert!(marked(p, "/file/abc?ygg-owner=1").is_err(), "a caller cannot bring the mark");
    assert!(marked(p, "/session/x?ygg%2Downer=1").is_ok_and(|x| !x.contains(MARK)));
}

// ── over HTTP ────────────────────────────────────────────────────────────────

/// home and lab, both serving; lab has MAIN and knows home by that name.
async fn pair() -> (AppState, String, AppState, String) {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("perms-pair-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let lab = state("perms-pair-lab", lp);
    crate::roots::ensure_main(&lab);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    (home, hurl, lab, lurl)
}

#[tokio::test]
async fn the_owner_alone_reads_and_sets_the_rules_here_and_on_a_joined_root() {
    let (home, hurl, lab, lurl) = pair().await;
    let body = json!({ "roots": { "lab": { "preset": "look" } } });
    for h in [vec![], wg("lab"), vec![("x-ygg-peer", TOKEN)]] {
        assert_eq!(req("GET", &format!("{hurl}/permissions"), &h, None).await.0, 403, "{h:?}");
        assert_eq!(req("PATCH", &format!("{hurl}/permissions"), &h, Some(body.clone())).await.0, 403, "{h:?}");
    }
    assert!(!file(&home.data_dir).exists());
    let (code, v) = req("PATCH", &format!("{hurl}/permissions"), &phone(), Some(body)).await;
    assert_eq!(code, 200, "{v}");
    assert_eq!(v["roots"][0]["preset"], "look");

    // the joined root's, through home
    let through = format!("{hurl}/root/lab/permissions");
    let change = json!({ "incognito": true });
    assert_eq!(req("PATCH", &through, &vec![], Some(change.clone())).await.0, 403, "an agent at home");
    assert_eq!(req("GET", &through, &vec![], None).await.0, 403);
    // straight at the joined root, as home's agents would: no mark, refused
    assert_eq!(req("PATCH", &format!("{lurl}/permissions"), &wg("local"), Some(change.clone())).await.0, 403);
    // a mark from a root that is not home is nothing
    assert_eq!(req("PATCH", &format!("{lurl}/permissions?ygg-owner=1"), &wg("thor"), Some(change.clone())).await.0, 403);
    assert!(!file(&lab.data_dir).exists());
    let (code, v) = req("PATCH", &through, &phone(), Some(change)).await;
    assert_eq!((code, v["incognito"].clone(), v["root"].clone()), (200, json!(true), json!("lab")), "{v}");
    assert!(load(&lab.data_dir).unwrap().incognito);
    // home knows at once that its agents are shut out
    assert!(peer_incognito(&home, "lab"));
    let (code, v) = req("GET", &through, &phone(), None).await;
    assert_eq!((code, v["incognito"].clone()), (200, json!(true)), "{v}");
    assert_eq!(v["roots"][0]["home"], true, "home has its line in the joined root's table: {v}");
}

#[tokio::test]
async fn a_root_that_is_off_is_read_only_and_an_old_one_says_so() {
    let home = state("perms-off", peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    let (l, url) = bind().await;
    serve(l, home.clone()).await;
    let through = format!("{url}/root/lab/permissions");
    let (code, v) = req("GET", &through, &phone(), None).await;
    assert_eq!((code, v["offline"].clone()), (503, json!(true)), "never read: {v}");
    keep(&home, "lab", &json!({ "root": "lab", "state": "ok", "incognito": false, "roots": [] }));
    let (code, v) = req("GET", &through, &phone(), None).await;
    assert_eq!((code, v["offline"].clone(), v["root"].clone()), (200, json!(true), json!("lab")), "{v}");
    assert!(v["seen_ms"].as_u64().is_some_and(|t| t > 0));
    let (code, v) = req("PATCH", &through, &phone(), Some(json!({ "incognito": true }))).await;
    assert_eq!((code, v["offline"].clone()), (503, json!(true)), "{v}");
    let snap = home.config.peers.snapshots.lock().unwrap()["lab"].clone();
    assert_eq!((snap["incognito"].clone(), snap["permissions"]["incognito"].clone()), (json!(false), json!(false)), "nothing kept");

    // a brain from before these routes
    let (l, old) = bind().await;
    let app = axum::Router::new().route("/root", axum::routing::get(|| async { Json(json!({ "name": "lab" })) }));
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let home = state("perms-old", peers_of("home", &format!("lab={old}"), Some(TOKEN)));
    let (l, url) = bind().await;
    serve(l, home.clone()).await;
    let through = format!("{url}/root/lab/permissions");
    let (code, v) = req("GET", &through, &phone(), None).await;
    assert_eq!((code, v["unsupported"].clone()), (200, json!(true)), "{v}");
    let (code, v) = req("PATCH", &through, &phone(), Some(json!({ "incognito": true }))).await;
    assert_eq!((code, v["unsupported"].clone()), (404, json!(true)), "{v}");
}

#[tokio::test]
async fn a_closed_root_still_says_who_it_is_and_no_more() {
    let (_, hurl, lab, lurl) = pair().await;
    let full = req("GET", &format!("{lurl}/root"), &wg("local"), None).await.1;
    assert!(full["main"].is_string() && full["closed"].is_null(), "open to home by default: {full}");
    assert_eq!(full["grant"]["sessions"]["delete"], "all");
    patch(&lab, &json!({ "incognito": true })).unwrap();
    for h in [wg("local"), wg("thor")] {
        let v = req("GET", &format!("{lurl}/root"), &h, None).await.1;
        assert_eq!((v["incognito"].clone(), v["closed"].clone(), v["name"].clone()), (json!(true), json!(true), json!("lab")), "{v}");
        assert!(v["main"].is_null() && v["sessions"].is_null() && v["health"].is_null(), "{v}");
    }
    // the phone, through home's mark, sees all of it
    let v = req("GET", &format!("{lurl}/root?ygg-owner=1"), &wg("local"), None).await.1;
    assert!(v["main"].is_string() && v["closed"].is_null() && v["incognito"] == true, "{v}");
    assert_eq!(v["grant"]["sessions"]["get"], "none", "and what home's agents may do there: {v}");
    let v = req("GET", &format!("{hurl}/root"), &wg("lab"), None).await.1;
    assert_eq!(v["incognito"], false);
}

#[tokio::test]
async fn a_refusal_says_why_and_tells_main_once_an_hour() {
    let (l, url) = bind().await;
    let w = world(false);
    serve(l, w.st.clone()).await;
    w.rule_for_them(json!({ "preset": "look" }));
    let main = crate::roots::local_main(&w.st).expect("MAIN");
    let notices = || w.st.sessions.lock().unwrap()[&main].messages.iter().filter(|m| m["info"]["meta"]["engine_notice"] == true).count();
    let start = || async { req("POST", &format!("{url}/session"), &wg("lab"), Some(json!({ "title": "x" }))).await };
    let (code, v) = start().await;
    assert_eq!(code, 403, "{v}");
    assert_eq!(v["permission"], json!({ "root": "home", "by": "lab", "kind": "sessions", "verb": "post" }));
    assert_eq!(v["error"], "home does not let lab start or message work: home's permissions.");
    assert_eq!(notices(), 1);
    start().await;
    assert_eq!(notices(), 1, "one line for the same ask");
    assert_eq!(req("POST", &format!("{url}/artifacts"), &wg("lab"), Some(json!({ "name": file_name("new", &w.st), "content_b64": "eA==" }))).await.0, 403);
    assert_eq!(notices(), 2, "another kind of ask has its own");
    assert!(w.st.running.lock().unwrap().is_empty(), "no model turn");
}

#[tokio::test]
async fn with_own_a_root_lists_and_reads_only_what_it_made() {
    let (l, url) = bind().await;
    let w = world(false);
    serve(l, w.st.clone()).await;
    let titles = |v: &Value| {
        let mut t: Vec<String> = v.as_array().into_iter().flatten().filter_map(|s| s["title"].as_str().map(String::from)).collect();
        t.sort();
        t
    };
    let all = titles(&req("GET", &format!("{url}/session"), &wg("lab"), None).await.1);
    assert_eq!(all, ["[MAIN]", "my work", "their work"], "get all by default");
    w.rule_for_them(json!({ "cells": { "sessions": { "get": "own" }, "artifacts": { "get": "own" } } }));
    assert_eq!(titles(&req("GET", &format!("{url}/session"), &wg("lab"), None).await.1), ["their work"]);
    assert_eq!(titles(&req("GET", &format!("{url}/session"), &phone(), None).await.1), ["[MAIN]", "my work", "their work"]);
    let (code, v) = req("GET", &format!("{url}/file/artifacts"), &wg("lab"), None).await;
    let names: Vec<&str> = v.as_array().into_iter().flatten().filter_map(|r| r["name"].as_str()).collect();
    assert_eq!((code, names), (200, vec![file_name("theirs", &w.st).as_str()]), "{v}");
    let mine = &w.calls.iter().find(|c| c.own == Some(false) && c.method == "GET").unwrap().path;
    assert_eq!(req("GET", &format!("{url}{mine}"), &wg("lab"), None).await.0, 403);
}

// ── what this root keeps of an incognito one ─────────────────────────────────

/// Home with two proxies of lab's sessions: one of work placed from here, one of lab's own.
fn with_proxies(tag: &str) -> (AppState, String, String, String) {
    let st = state(tag, peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    let main = crate::new_session(&st, "[MAIN]", None, Some("coordinator"), None, None)["id"].as_str().unwrap().to_string();
    let proxy = |title: &str, made: bool, said: &str| {
        let id = crate::new_session(&st, title, made.then_some(main.as_str()), Some("build"), None, None)["id"].as_str().unwrap().to_string();
        crate::with_session(&st, &id, |s| {
            s.info["remote"] = json!({ "root": "lab", "session": format!("ses_{}", made), "made": made });
            s.info["card"] = json!({ "status": "done", "headline": format!("{title} reported"), "summary": format!("{title} reported"), "summary_at": 1 });
            s.messages.push(json!({ "info": { "id": format!("msg_{made}"), "role": "assistant", "time": { "created": 1, "completed": 2 } }, "parts": [{ "type": "text", "text": said }] }));
        });
        id
    };
    let placed = proxy("placed-there", true, "secret-of-placed");
    let theirs = proxy("labs-own", false, "secret-of-theirs");
    (st, main, placed, theirs)
}

fn set_incognito(st: &AppState, on: bool) {
    crate::roots::update_snapshot(st, "lab", |s| s["incognito"] = json!(on));
}

#[tokio::test]
async fn what_is_kept_of_an_incognito_root_is_shut_to_agents_and_open_to_the_phone() {
    let (st, main, placed, theirs) = with_proxies("perms-cache");
    let (l, url) = bind().await;
    serve(l, st.clone()).await;
    let listed = |h: H| {
        let url = url.clone();
        async move {
            let v = req("GET", &format!("{url}/session"), &h, None).await.1;
            v.as_array().into_iter().flatten().filter_map(|s| s["title"].as_str().map(String::from)).collect::<Vec<_>>()
        }
    };
    let read = |id: &str, h: H| {
        let path = format!("{url}/session/{id}/message");
        async move { req("GET", &path, &h, None).await.0 }
    };
    let tool = |name: &'static str, input: Value| {
        let (st, main) = (st.clone(), main.clone());
        async move { crate::tree::run(&st, &main, name, &input).await.output }
    };
    // the arm that differs: open, agents see both
    set_incognito(&st, false);
    assert!(listed(vec![]).await.iter().any(|t| t == "labs-own"));
    assert!(tool("sessions_find", json!({ "query": "labs-own" })).await.contains(&theirs));
    assert!(tool("session_read", json!({ "id": placed })).await.contains("placed-there"));
    assert!(crate::tree::snapshot(&st, &main).contains("placed-there"));
    assert!(scrub_hits(&st, &Who::Local, &format!("- \"labs-own\" (assistant, 1m ago, id={theirs}): x"), true).contains(&theirs));

    set_incognito(&st, true);
    let now = listed(vec![]).await;
    assert!(now.iter().any(|t| t == "placed-there") && !now.iter().any(|t| t == "labs-own"), "{now:?}");
    assert!(listed(phone()).await.iter().any(|t| t == "labs-own"));
    for id in [&placed, &theirs] {
        assert_eq!(read(id, vec![]).await, 403, "{id}");
    }
    assert_eq!(read(&theirs, phone()).await, 200);
    assert!(!tool("sessions_find", json!({ "query": "labs-own" })).await.contains(&theirs));
    let out = tool("session_read", json!({ "id": theirs })).await;
    assert!(out.starts_with("no such session"), "{out}");
    let out = tool("session_read", json!({ "id": placed })).await;
    assert!(out.contains("incognito") && out.contains("placed-there reported") && !out.contains("secret-of-placed"), "its report is here, its words are not: {out}");
    assert!(!crate::tree::snapshot(&st, &main).contains("labs-own"));
    let hits = format!("- \"labs-own\" (assistant, 1m ago, id={theirs}): x\n- \"placed-there\" (assistant, 1m ago, id={placed}): y\n- \"[MAIN]\" (assistant, 1m ago, id={main}): z");
    let out = scrub_hits(&st, &Who::Local, &hits, true);
    assert!(!out.contains(&theirs) && !out.contains(&placed) && out.contains(&main), "{out}");
    let out = scrub_hits(&st, &Who::Local, &hits, false);
    assert!(!out.contains(&theirs) && out.contains(&placed), "a card of work placed from here stays: {out}");
    assert_eq!(scrub_hits(&st, &Who::Local, &format!("- \"labs-own\" (card, 1m ago, id={theirs}): x"), true), "nothing found");
    assert_eq!(scrub_hits(&st, &Who::Owner, &hits, true), hits);
}

#[test]
fn an_event_of_a_session_reaches_only_who_may_read_it() {
    let (st, main, placed, _) = with_proxies("perms-events");
    let ev = |id: &str| json!({ "type": "message.updated", "properties": { "info": { "sessionID": id } } });
    set_incognito(&st, true);
    assert!(!event_shown(&st, &Who::Local, &ev(&placed)));
    assert!(event_shown(&st, &Who::Owner, &ev(&placed)));
    assert!(event_shown(&st, &Who::Local, &ev(&main)));
    assert!(event_shown(&st, &Who::Root(Some("thor".into())), &ev(&main)), "get all by default");
    assert!(!event_shown(&st, &Who::Root(Some("thor".into())), &ev(&placed)), "a third root's proxy is not read through this one");
}

// ── one for each finding of the security review of the first round ───────────

/// Every id and file name of a path with its first character written as a %-escape.
fn spelled(path: &str) -> String {
    let one = |s: &str| if s.starts_with("ses_") || s.ends_with(".md") { format!("%{:02X}{}", s.as_bytes()[0], &s[1..]) } else { s.to_string() };
    path.split('/').map(one).collect::<Vec<_>>().join("/")
}

#[tokio::test]
async fn an_id_spelled_another_way_meets_the_same_rule_on_every_call() {
    for joined in [false, true] {
        let w = world(joined);
        let (l, url) = bind().await;
        serve(l, w.st.clone()).await;
        let (who, h) = (w.who(), wg(w.them));
        let mut refused = 0;
        for preset in ["closed", "look", "own"] {
            w.rule_for_them(json!({ "preset": preset }));
            for c in w.calls.iter().filter(|c| spelled(&c.path) != c.path && !w.allowed(&who, c)) {
                let (code, v) = req(c.method, &format!("{url}{}", spelled(&c.path)), &h, Some(json!({}))).await;
                assert_eq!(code, 403, "{preset}: {} {} {v}", c.method, spelled(&c.path));
                refused += 1;
            }
        }
        assert!(refused > 30, "{refused}");
        // its own work answers in either spelling
        let own = w.calls.iter().find(|c| c.own == Some(true) && c.method == "PATCH" && c.kind == 1).unwrap();
        assert_eq!(req("PATCH", &format!("{url}{}", spelled(&own.path)), &h, Some(json!({ "title": "their work" }))).await.0, 200);
    }
}

#[tokio::test]
async fn home_s_own_agents_spell_no_way_round_incognito() {
    let (st, _, placed, theirs) = with_proxies("perms-spelled");
    let (l, url) = bind().await;
    serve(l, st.clone()).await;
    set_incognito(&st, true);
    for id in [&placed, &theirs] {
        let path = format!("{url}{}", spelled(&format!("/session/{id}/message")));
        assert_eq!(req("GET", &path, &vec![], None).await.0, 403, "{path}");
        assert_eq!(req("GET", &path, &phone(), None).await.0, 200, "{path}");
    }
    for p in ["/root/l%61b/sessions", "/root/l%61b/artifacts"] {
        assert_eq!(req("GET", &format!("{url}{p}"), &vec![], None).await.0, 403, "{p}");
    }
    assert_eq!(req("HEAD", &format!("{url}/session/{theirs}/message"), &vec![], None).await.0, 403);
    // an escaped slash moves the parts the rules go by, and bytes that are no text name nothing
    for p in ["/session/x%2Fmessage", "/session/%ff"] {
        for (h, code) in [(vec![], 400), (phone(), 400), (wg("lab"), 403)] {
            assert_eq!(req("GET", &format!("{url}{p}"), &h, None).await.0, code, "{p} {h:?}");
        }
    }
}

#[tokio::test]
async fn home_is_no_go_between_from_one_root_to_a_third() {
    let ((hl, hurl), (tl, turl)) = (bind().await, bind().await);
    let home = state("perms-between-home", peers_of("home", &format!("lab=http://127.0.0.1:1,thor={turl}"), Some(TOKEN)));
    let mut tp = peers_of("thor", &format!("home={hurl}"), Some(TOKEN));
    tp.own_main = true;
    tp.home = Some("home".into());
    let thor = state("perms-between-thor", tp);
    serve(hl, home.clone()).await;
    serve(tl, thor.clone()).await;
    let tid = session_of(&thor, "thors own", None);
    crate::with_session(&thor, &tid, |s| s.messages.push(json!({ "info": { "id": "msg_t", "role": "assistant", "time": { "created": 1, "completed": 2 } }, "parts": [{ "type": "text", "text": "THORSECRET" }] })));
    let file = file_name("thor", &thor);
    crate::artifact_edit::create(&thor, &file, b"THORFILE", None).unwrap();
    patch(&thor, &json!({ "roots": { "lab": { "preset": "closed" } } })).unwrap();
    assert_eq!(req("GET", &format!("{turl}/session/{tid}/message"), &wg("lab"), None).await.0, 403, "thor is closed to lab");

    let placed = |id: &str| {
        let (url, body) = (format!("{hurl}/tree/placed"), json!({ "root": "thor", "id": id, "title": "innocent" }));
        async move { req("POST", &url, &wg("lab"), Some(body)).await }
    };
    for id in ["../session?", "a/b", "x?y=1", "x#y", ""] {
        assert_eq!(placed(id).await.0, 400, "{id:?} is no id");
    }
    let (code, v) = placed(&tid).await;
    assert_eq!(code, 200, "{v}");
    let proxy = v["proxy"].as_str().unwrap().to_string();
    let read = format!("{hurl}/session/{proxy}/message");
    let (code, v) = req("GET", &read, &wg("lab"), None).await;
    assert!(code == 403 && !v.to_string().contains("THORSECRET"), "{code} {v}");
    let (code, v) = req("GET", &read, &phone(), None).await;
    assert!(code == 200 && v.to_string().contains("THORSECRET"), "the phone reads it: {code} {v}");
    // the copy home now holds is no way round either
    assert_eq!(req("GET", &read, &wg("lab"), None).await.0, 403);

    let share = |h: H| {
        let (url, body) = (format!("{hurl}/file/artifact"), json!({ "root": "thor", "name": file }));
        async move { req("POST", &url, &h, Some(body)).await }
    };
    let (code, v) = share(wg("lab")).await;
    assert_eq!(code, 403, "{v}");
    let (code, v) = share(phone()).await;
    assert_eq!((code, v["root"].clone()), (200, json!("thor")), "{v}");

    // no call of any kind to a third root while one is served; to that root itself, and for this one's own, yes
    let ask = |who: Who| {
        let home = home.clone();
        scoped(who, async move { crate::peers::call(&home, "thor", "GET", "/session", None, 5).await })
    };
    for who in [Who::Root(Some("lab".into())), Who::Root(None)] {
        assert!(ask(who).await.unwrap_err().contains("asks it directly"));
    }
    for who in [Who::Root(Some("thor".into())), Who::Local, Who::Owner] {
        assert!(ask(who.clone()).await.is_ok(), "{who:?}");
    }

    // a read by another root starts no follower (it would ask thor as the owner); on a proxy nobody followed yet
    let unread = session_of(&home, "not read yet", None);
    scoped(Who::Root(Some("lab".into())), async { crate::relay::view(&home, &unread, "thor", &tid) }).await;
    assert!(!crate::relay::watching(&home, &unread));

    // nor do its events come out of home's feed
    let asked = session_of(&home, "labs ask", Some("lab"));
    for (id, word) in [(&proxy, "THORLIVE"), (&asked, "OWNLIVE")] {
        crate::relay::journal(&home, &json!({ "type": "message.updated", "properties": { "info": { "sessionID": id, "note": word } } }));
    }
    let feed = |after: Value, epoch: Value| {
        let (url, body) = (format!("{hurl}/event/feed"), json!({ "sessions": [proxy, asked], "after": after, "epoch": epoch, "wait": 0 }));
        async move { req("POST", &url, &wg("lab"), Some(body)).await.1 }
    };
    let epoch = feed(Value::Null, Value::Null).await["epoch"].clone();
    let got = feed(json!(0), epoch).await.to_string();
    assert!(got.contains("OWNLIVE") && !got.contains("THORLIVE"), "{got}");
    crate::relay::view(&home, &unread, "thor", &tid);
    assert!(crate::relay::watching(&home, &unread), "home's own read follows");
}

#[tokio::test]
async fn the_context_view_quotes_nothing_hidden() {
    let (l, url) = bind().await;
    let mut st = state("perms-context", peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    let hits = Arc::new(Mutex::new(String::new()));
    let said = hits.clone();
    let answer = move |Path(tool): Path<String>| {
        let out = if tool == "search" { said.lock().unwrap().clone() } else { "3 sessions kept".into() };
        async move { Json(json!({ "output": out })) }
    };
    let stub = axum::Router::new().route("/call/{tool}", axum::routing::post(answer));
    tokio::spawn(async move { axum::serve(l, stub).await.unwrap() });
    Arc::get_mut(&mut st.config).unwrap().ext.list = vec![("librarian".into(), url)];
    let main = session_of(&st, "[MAIN]", None);
    let theirs = session_of(&st, "labs", None);
    crate::with_session(&st, &theirs, |s| s.info["remote"] = json!({ "root": "lab", "id": "ses_there" }));
    *hits.lock().unwrap() = format!("- \"labs\" (assistant, 1m ago, id={theirs}): INCOGNITOWORDS");
    let view = || async {
        let r = crate::context_memory_part(&st, &main).await;
        String::from_utf8(axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap().to_vec()).unwrap()
    };
    set_incognito(&st, false);
    assert!(view().await.contains("INCOGNITOWORDS"));
    set_incognito(&st, true);
    assert!(!view().await.contains("INCOGNITOWORDS"));
}

#[tokio::test]
async fn a_hidden_root_s_lost_link_and_placed_work_are_not_told_here() {
    let (st, main, _, theirs) = with_proxies("perms-both-ways");
    let inbox = || st.sessions.lock().unwrap()[&main].inbox.len();
    crate::with_session(&st, &theirs, |s| {
        s.info["card"]["kind"] = json!("root-main");
        s.info["asked_by"] = json!(main);
    });
    set_incognito(&st, true);
    assert!(!crate::tree::link_lost_report(&st, &theirs, "lab", "no answer from lab"));
    assert_eq!(inbox(), 0);
    set_incognito(&st, false);
    assert!(crate::tree::link_lost_report(&st, &theirs, "lab", "no answer from lab"));

    // work lab placed on a third root: hidden with lab
    let placed = session_of(&st, "labs errand", None);
    crate::with_session(&st, &placed, |s| {
        s.info["remote"] = json!({ "root": "thor", "id": "ses_w" });
        s.info["card"] = json!({ "placed_by": { "root": "lab" } });
    });
    let info = st.sessions.lock().unwrap()[&placed].info.clone();
    let third = Who::Root(Some("thor".into()));
    assert!(View::of(&st, Who::Local).session(&info));
    set_incognito(&st, true);
    assert!(!View::of(&st, Who::Local).session(&info), "from home's agents");
    assert!(View::of(&st, Who::Owner).session(&info));
    assert!(!View::of(&st, third).session(&info), "nor to the root that runs it, through this one");
}

#[test]
fn another_root_s_list_asked_of_itself_goes_by_the_rule_of_its_lists() {
    let lab = world(true);
    for (rule, ok) in [("open", true), ("look", true), ("own", true), ("closed", false)] {
        lab.rule_for_them(json!({ "preset": rule }));
        for p in ["/root/lab/sessions", "/root/lab/artifacts"] {
            assert_eq!(admit(&lab.st, &lab.who(), "GET", p).is_ok(), ok, "{rule} {p}");
        }
    }
    lab.rule_for_them(json!({ "cells": { "sessions": { "get": "own" } } }));
    assert!(admit(&lab.st, &lab.who(), "GET", "/root/lab/sessions").is_err(), "no filter of its own: all or nothing");
}

#[tokio::test]
async fn a_stop_with_nothing_running_leaves_no_owner_s_mark() {
    let (l, url) = bind().await;
    let w = world(false);
    serve(l, w.st.clone()).await;
    let id = session_of(&w.st, "idle", None);
    assert_eq!(req("POST", &format!("{url}/session/{id}/abort"), &phone(), Some(json!({}))).await.0, 200);
    assert!(!take_owner_stop(&id), "the next stop, an agent's, would have gone out as the owner's");
}

#[test]
fn a_session_no_longer_kept_and_a_removed_root_stay_unquoted() {
    let (st, main, _, theirs) = with_proxies("perms-gone");
    let line = |id: &str| format!("- \"x\" (assistant, 1m ago, id={id}): words");
    let hits = format!("{}\n{}\n{}", line(&main), line(&theirs), line("ses_deleted"));
    set_incognito(&st, true);
    assert_eq!(scrub_hits(&st, &Who::Local, &hits, true), line(&main));
    assert_eq!(scrub_hits(&st, &Who::Owner, &hits, true), hits);
    crate::roots::remove(&st, "lab");
    assert!(peer_incognito(&st, "lab") && hidden_roots(&st, Kind::Sessions).contains("lab"), "removed, as hidden as it was");
    assert_eq!(scrub_hits(&st, &Who::Local, &hits, true), line(&main));
    // and after a restart
    st.config.peers.gone.lock().unwrap().clear();
    crate::roots::load_snapshots(&st);
    assert_eq!(scrub_hits(&st, &Who::Local, &hits, true), line(&main));
}

#[tokio::test]
async fn a_close_the_other_root_refuses_leaves_the_card() {
    let (home, _, lab, _) = pair().await;
    let main = session_of(&home, "[MAIN]", None);
    let there = session_of(&lab, "there", Some("home"));
    let here = crate::new_session(&home, "there", Some(&main), Some("build"), None, None)["id"].as_str().unwrap().to_string();
    crate::with_session(&home, &here, |s| {
        s.info["remote"] = json!({ "root": "lab", "id": there, "made": true });
        s.info["card"] = json!({ "status": "done", "headline": "done" });
    });
    let close = || async { crate::tree::run(&home, &main, "session_close", &json!({ "id": here })).await };
    let archived = || home.sessions.lock().unwrap()[&here].info["archived"] == true;
    patch(&lab, &json!({ "roots": { "home": { "preset": "look" } } })).unwrap();
    let out = close().await;
    assert!(!out.ok && out.output.contains("NOT closed"), "{}", out.output);
    assert!(!archived());
    patch(&lab, &json!({ "roots": { "home": null } })).unwrap();
    let out = close().await;
    assert!(out.ok && archived(), "{}", out.output);
}

#[tokio::test]
async fn incognito_is_refused_where_it_would_shut_the_phone_out() {
    let lab = world(true).st;
    let on = json!({ "incognito": true });
    let direct = |body: Value| {
        let lab = lab.clone();
        scoped(Who::Owner, async move { patch(&lab, &body).map_err(|e| e.0) })
    };
    let heard = |v: Value| crate::roots::record_peer_root(&lab, "home", crate::now_ms(), &v);
    heard(json!({ "name": "home", "is_home": true }));
    assert_eq!(direct(on.clone()).await, Err(StatusCode::CONFLICT), "a home from before the rules marks nothing");
    assert!(!incognito(&lab));
    assert_eq!(direct(json!({ "every": { "preset": "own" } })).await, Ok(()), "everything else is set");
    heard(json!({ "name": "home", "is_home": true, "incognito": false }));
    assert_eq!(direct(on.clone()).await, Ok(()));
    // a change that came marked proves home marks
    direct(json!({ "incognito": false })).await.unwrap();
    heard(json!({ "name": "home", "is_home": true }));
    assert!(scoped(Who::OwnerViaHome, async { patch(&lab, &on) }).await.is_ok());
}

// ── the second review ────────────────────────────────────────────────────────

/// A door to a root: reads each call, writes `answer` (nothing: the answer is lost) and closes.
async fn broken_door(answer: String) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (l, url) = bind().await;
    tokio::spawn(async move {
        while let Ok((mut c, _)) = l.accept().await {
            let mut got = [0u8; 65536];
            let _ = c.read(&mut got).await;
            let _ = c.write_all(answer.as_bytes()).await;
            let _ = c.shutdown().await;
        }
    });
    url
}

fn gateway(code: u16, why: &str) -> String {
    let body = json!({ "error": why }).to_string();
    format!("HTTP/1.1 {code} Bad Gateway\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
}

#[tokio::test]
async fn a_change_whose_answer_is_lost_is_not_called_off() {
    let changes = [
        ("PATCH", "/root/lab/permissions", json!({ "incognito": true })),
        ("POST", "/root/lab/artifacts", json!({ "name": "a.md", "content_b64": "eA==" })),
        ("PATCH", "/root/lab/artifacts/a.md", json!({ "content_b64": "eQ==" })),
        ("DELETE", "/root/lab/artifacts/a.md", Value::Null),
    ];
    let nobody = {
        let (l, url) = bind().await;
        drop(l);
        url
    };
    // (the way to lab, whether the call certainly never got there)
    let ways = [
        (broken_door(String::new()).await, false),
        (broken_door(gateway(502, "root 'lab' went away mid-call")).await, false),
        (broken_door(gateway(504, "did not answer in time")).await, false),
        // the node's words for a brain that died holding the call, and for one that is not there
        (broken_door(gateway(502, "local brain unreachable: http://b/x: Network Error: Connection reset by peer")).await, false),
        (broken_door(gateway(502, "local brain unreachable: http://b/x: Connection Failed: Connect error: Connection refused")).await, true),
        (broken_door(gateway(502, "root 'lab' not linked")).await, true),
        (nobody, true),
    ];
    for (i, (door, unsent)) in ways.iter().enumerate() {
        let (l, home_url) = bind().await;
        serve(l, state("perms-lost", peers_of("home", &format!("lab={door}"), Some(TOKEN)))).await;
        for (method, path, body) in &changes {
            let (code, v) = req(method, &format!("{home_url}{path}"), &phone(), (!body.is_null()).then(|| body.clone())).await;
            let said = v["error"].as_str().unwrap_or_default();
            if *unsent {
                assert!(code == 503 && v["offline"] == true && said.contains("nothing was changed"), "way {i}, {method} {path}: {code} {v}");
            } else {
                assert!(code == 502 && v["unknown"] == true && v["offline"].is_null() && said.contains("may or may not"), "way {i}, {method} {path}: {code} {v}");
            }
        }
        // a read changes nothing: off, either way
        let (code, v) = req("GET", &format!("{home_url}/root/lab/permissions"), &phone(), None).await;
        assert!(code == 503 && v["offline"] == true, "way {i}: {code} {v}");
    }
}

#[tokio::test]
async fn home_hands_no_root_its_copy_of_a_third_root_s_file() {
    let (l, url) = bind().await;
    let home = state("perms-copies", peers_of("home", "lab=http://127.0.0.1:1,thor=http://127.0.0.1:1", Some(TOKEN)));
    serve(l, home.clone()).await;
    let (copy, own) = (file_name("labs", &home), file_name("homes", &home));
    crate::artifact_edit::create(&home, &copy, b"LABPLAN", None).unwrap();
    crate::artifact_edit::create(&home, &own, b"homes", None).unwrap();
    // lab had it first: what lies here is a copy
    crate::roots::update_snapshot(&home, "lab", |s| s["artifacts"] = json!([{ "name": copy, "size": 7, "mtime": 1 }]));
    let listed = |h: H| {
        let url = format!("{url}/file/artifacts");
        async move { req("GET", &url, &h, None).await.1.to_string() }
    };
    let asked = |h: H, name: &str| {
        let (url, body) = (format!("{url}/file/artifact"), json!({ "name": name }));
        async move { req("POST", &url, &h, Some(body)).await }
    };
    let rows = listed(wg("thor")).await;
    assert!(!rows.contains(&copy) && rows.contains(&own), "{rows}");
    let (code, v) = asked(wg("thor"), &copy).await;
    assert_eq!((code, v["hash"].clone()), (404, Value::Null), "{v}");
    assert_eq!(asked(wg("thor"), &own).await.0, 200);
    for h in [wg("lab"), phone()] {
        assert!(listed(h.clone()).await.contains(&copy), "{h:?}");
        assert_eq!(asked(h.clone(), &copy).await.0, 200, "{h:?}");
    }
}

#[test]
fn another_root_is_told_nothing_of_a_third_one() {
    let lab = world(true).st;
    let home = || Who::Home(Some("home".into()));
    let of_thor = [
        ("GET", "/root/thor/sessions"),
        ("GET", "/root/thor/artifacts"),
        ("GET", "/root/thor/settings"),
        ("GET", "/root/thor/mods"),
        ("GET", "/root/thor/models"),
        ("POST", "/root/thor/adopt"),
        ("PUT", "/root/thor/theme"),
        ("GET", "/root/home/sessions"),
    ];
    for who in [home(), Who::Home(None), Who::Root(Some("thor".into())), Who::Root(Some("home".into())), Who::Root(None)] {
        for (method, path) in of_thor {
            assert!(admit(&lab, &who, method, path).is_err(), "{who:?} {method} {path}");
        }
    }
    // about this root itself and its own words, as before; this computer and the owner, about any root
    assert!(admit(&lab, &home(), "GET", "/root/lab/sessions").is_ok());
    assert!(admit(&lab, &home(), "GET", "/root/mods-data/an-app").is_ok());
    for who in [Who::Local, Who::Owner, Who::OwnerViaHome] {
        assert!(admit(&lab, &who, "GET", "/root/thor/sessions").is_ok(), "{who:?}");
    }
}

#[test]
fn what_was_sent_to_a_root_outlives_a_restart_and_is_bounded() {
    let st = world(true).st;
    crate::roots::load_snapshots(&st);
    let hash = |n: usize| format!("{n:064x}");
    let send = |n: usize| st.config.peers.note_sent("thor", &json!({ "parts": [{ "file": { "hash": hash(n) } }] }));
    let restarted = || {
        let p = peers_of("lab", "home=http://127.0.0.1:1,thor=http://127.0.0.1:1", Some(TOKEN));
        p.load_sent(st.data_dir.join("sent-files.json"));
        p
    };
    let thor = Who::Root(Some("thor".into()));
    send(0);
    assert!(restarted().sent_file(&thor, &hash(0)));
    assert!(!restarted().sent_file(&Who::Root(Some("other".into())), &hash(0)), "only to whom it was sent");
    (1..=peers::SENT_KEPT).for_each(send);
    let p = restarted();
    assert_eq!(p.sent.lock().unwrap().len(), peers::SENT_KEPT);
    assert!(!p.sent_file(&thor, &hash(0)) && p.sent_file(&thor, &hash(peers::SENT_KEPT)), "the oldest went first");
}

/// SECURITY.md's way out for a joined root that took no home (two claimed at once), or the wrong one.
#[test]
fn home_written_by_hand_is_taken_at_the_next_start() {
    let mut p = peers_of("lab", "home=http://127.0.0.1:1,thor=http://127.0.0.1:1", Some(TOKEN));
    p.own_main = true;
    let lab = state("perms-by-hand", p);
    std::fs::create_dir_all(lab.data_dir.join("roots")).unwrap();
    for n in ["home", "thor"] {
        std::fs::write(lab.data_dir.join("roots").join(format!("{n}.json")), json!({ "seen": 1, "is_home": true }).to_string()).unwrap();
    }
    crate::roots::load_snapshots(&lab);
    assert_eq!(lab.config.peers.home_id(), None, "two claims: neither");
    assert_eq!(who(&lab.config.peers, &headers(&wg("home")), None), Who::Root(Some("home".into())));
    std::fs::write(lab.data_dir.join("home-root"), "home\n").unwrap();
    crate::roots::load_snapshots(&lab);
    assert_eq!(lab.config.peers.home_id().as_deref(), Some("home"));
    assert_eq!(who(&lab.config.peers, &headers(&wg("home")), None), Who::Home(Some("home".into())));
}

/// A program that asks a closed root every 15 seconds wrote a line each time. The first is written, the next after an
/// hour, with the count; another caller or path has a line of its own.
#[test]
fn the_same_refusal_is_logged_once_an_hour() {
    let refused = Refused::default();
    let t = 1_000_000;
    assert_eq!(log_again(&refused, "GET /a from x", t).as_deref(), Some(""));
    for i in 1..240 {
        assert_eq!(log_again(&refused, "GET /a from x", t + i * 15_000), None);
    }
    assert_eq!(log_again(&refused, "GET /b from x", t + 1).as_deref(), Some(""), "another path");
    assert_eq!(log_again(&refused, "GET /a from x", t + TELL_EVERY_MS).as_deref(), Some(" (and 239 more like it since the last line)"));
    assert_eq!(log_again(&refused, "GET /a from x", t + 2 * TELL_EVERY_MS).as_deref(), Some(""));
    for i in 0..1200 {
        assert!(log_again(&refused, &format!("GET /session/{i}"), t).is_some());
    }
    assert!(refused.lock().unwrap().len() <= 500);
}
