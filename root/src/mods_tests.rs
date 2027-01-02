//! Apps (mods.rs, modnet.rs): the gates of spec §11.8 that the brain carries — G2, G3, G6, G10, G11,
//! G12, G13. Nothing here touches the real network: names are answered from a table and every checked
//! address is dialled at a listener on this machine.

use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}},
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::roots::tests::{TOKEN, bind, door, door_at, peers_of, req, serve, state};
use crate::{AppState, door, modnet, mods, packs, with_session};

const DOOR: [(&str, &str); 1] = [(door::HEADER, door::TEST_TOKEN)];

// ── packs ────────────────────────────────────────────────────────────────────

fn tmp(tag: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("ygg-mods-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

const ICON: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="10" height="10"/></svg>"#;
const PAGE: &str = "<!doctype html><title>app</title><script>parent.postMessage({ygg:'mod/1',kind:'ready'},'*')</script>";

fn card(id: &str, version: &str, wants: &[&str], sites: &[&str]) -> Value {
    let mut v = json!({ "mod": "ygg-mod/1", "id": id, "name": id, "icon": "icon.svg", "version": version, "page": "page.html", "wants": wants, "scope": "all" });
    if !sites.is_empty() {
        v["sites"] = json!(sites);
    }
    v
}

fn write_sums(repo: &Path) {
    let mut files = BTreeMap::new();
    let mut stack = vec![(repo.join("pack"), String::new())];
    while let Some((d, prefix)) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let rel = format!("{prefix}{}", e.file_name().to_string_lossy());
            if e.path().is_dir() {
                stack.push((e.path(), format!("{rel}/")));
            } else {
                files.insert(rel, std::fs::read(e.path()).unwrap());
            }
        }
    }
    std::fs::write(repo.join("PACK.sha256"), packs::pack_sums(&files)).unwrap();
}

/// An app repo directory with these files in `pack/`.
fn repo_with(tag: &str, files: &[(&str, &[u8])]) -> PathBuf {
    let d = tmp(tag);
    for (p, b) in files {
        let f = d.join("pack").join(p);
        std::fs::create_dir_all(f.parent().unwrap()).unwrap();
        std::fs::write(f, b).unwrap();
    }
    write_sums(&d);
    d
}

fn repo(tag: &str, c: &Value) -> PathBuf {
    repo_with(tag, &[("mod.json", &serde_json::to_vec_pretty(c).unwrap()), ("page.html", PAGE.as_bytes()), ("icon.svg", ICON.as_bytes())])
}

fn sha_of(d: &Path) -> String {
    packs::pack_id(&std::fs::read(d.join("PACK.sha256")).unwrap())
}

// ── roots ────────────────────────────────────────────────────────────────────

/// A home root with its MAIN, serving.
async fn home(tag: &str) -> (AppState, String, String) {
    let (l, url) = bind().await;
    let st = state(tag, peers_of("home", "", Some(TOKEN)));
    let main = crate::new_session(&st, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string();
    serve(l, st.clone()).await;
    (st, url, main)
}

struct Pair {
    home: AppState,
    hurl: String,
    lab: AppState,
    /// lab's own address (a session's shell there)
    lurl: String,
    lab_main: String,
}

/// home and a joined root as they are today, each behind a WireGuard door of the other in miniature.
/// v1 (all six live roots, 12-27): the join names no home, and each node calls the other by its root id.
async fn pair(tag: &str) -> Pair {
    pair_as(tag, "home").await
}

/// `as_`: what lab's node calls home: its id (v1), or `local` (a v0.9 node).
async fn pair_as(tag: &str, as_: &'static str) -> Pair {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let lab_door = door(lurl.clone(), as_).await;
    let home_door = door_at(hurl.clone(), "lab", as_).await;
    let home = state(&format!("{tag}-home"), peers_of("home", &format!("lab={lab_door}"), Some(TOKEN)));
    let mut lp = crate::peers::Peers::new("lab".into(), &format!("home={home_door}/{as_}"), Some(format!("{home_door}/_roots")), Some(format!("{home_door}/{{id}}")), Some(TOKEN.into()), String::new());
    lp.own_main = true;
    let lab = state(&format!("{tag}-lab"), lp);
    crate::new_session(&home, "[MAIN]", None, None, None, None);
    let lab_main = crate::new_session(&lab, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string();
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    // the watch's first round (peers::spawn_watch): lab reads home's `GET /root`
    crate::roots::answers_now(&lab, "home", 5000).await;
    Pair { home, hurl, lab, lurl, lab_main }
}

/// Owner 12-27 (hub, sigyn): every switch on a joined root's apps answered "only the home root changes this
/// root's apps" to home itself. Whatever a joined root's node calls home, home turns apps on there, a session
/// there offers one to home, and a sibling does neither.
#[tokio::test]
async fn home_changes_a_joined_roots_apps_whatever_its_node_calls_home() {
    for as_ in ["home", "local"] {
        let p = pair_as(&format!("as-{as_}"), as_).await;
        let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
        let r = put_mods(&p.hurl, "lab", json!({ "op": "on", "id": "kanban", "sha256": sha })).await;
        assert_eq!((r.0, r.1["mods"]["kanban"]["sha256"].as_str()), (200, Some(sha.as_str())), "home as {as_}: {:?}", r.1);
        assert_eq!(put_mods(&p.hurl, "lab", json!({ "op": "off", "id": "kanban" })).await.0, 200, "home as {as_}");
        let r = offer(&p.lurl, &repo("from-lab", &card("leads", "0.1.0", &["sessions.read"], &[]))).await;
        assert_eq!((r.0, r.1["offer"]["for"].as_str()), (200, Some("lab")), "offered to home as {as_}: {:?}", r.1);
        for from in ["moss", "thor"] {
            let h = [("x-ygg-via", "wg"), ("x-ygg-from", from), ("x-ygg-peer", TOKEN)];
            let r = req("PUT", &format!("{}/root/mods", p.lurl), &h, Some(json!({ "op": "off", "id": "kanban" }))).await;
            assert_eq!(r.0, 403, "{from}, home as {as_}: {:?}", r.1);
        }
    }
}

async fn offer(url: &str, dir: &Path) -> (u16, Value) {
    req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "dir": dir.display().to_string() }))).await
}

/// Offers `c` and returns its sha.
async fn offered(url: &str, c: &Value) -> String {
    let r = offer(url, &repo("offered", c)).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    r.1["offer"]["sha256"].as_str().unwrap().to_string()
}

async fn put_mods(url: &str, root: &str, body: Value) -> (u16, Value) {
    let path = if root.is_empty() { "/root/mods".to_string() } else { format!("/root/{root}/mods") };
    req("PUT", &format!("{url}{path}"), &DOOR, Some(body)).await
}

async fn turn_on(url: &str, root: &str, id: &str, sha: &str) {
    let r = put_mods(url, root, json!({ "op": "on", "id": id, "sha256": sha })).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
}

async fn call(url: &str, id: &str, root: &str, call: &str, args: Value, ticket: Option<&str>) -> (u16, Value) {
    req("POST", &format!("{url}/mods/{id}/call"), &DOOR, Some(json!({ "root": root, "call": call, "args": args, "ticket": ticket }))).await
}

fn mods_file(st: &AppState) -> Option<Vec<u8>> {
    std::fs::read(st.data_dir.join("mods.json")).ok()
}

fn messages(st: &AppState, sid: &str) -> Vec<Value> {
    st.sessions.lock().unwrap()[sid].messages.clone()
}

fn lines(st: &AppState, sid: &str) -> Vec<String> {
    messages(st, sid).iter().map(crate::message_text).collect()
}

// ── routes and their shapes ──────────────────────────────────────────────────

#[tokio::test]
async fn offer_library_turn_on_and_each_answers_its_shape() {
    let (st, url, main) = home("shapes").await;
    assert_eq!(req("GET", &format!("{url}/mods"), &[], None).await, (200, json!({ "mods": [] })));
    let dir = repo("kanban", &card("kanban", "0.1.0", &["sessions.read"], &[]));
    let sha = sha_of(&dir);
    let r = offer(&url, &dir).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    let o = &r.1["offer"];
    let mut keys: Vec<&str> = o.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, ["at", "built_by", "by", "for", "id", "name", "oid", "sha256", "state", "version", "wants", "sites"].iter().copied().collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>());
    assert_eq!((o["id"].as_str(), o["sha256"].as_str(), o["built_by"].as_str(), o["for"].as_str(), o["state"].as_str()), (Some("kanban"), Some(sha.as_str()), Some("home"), Some("home"), Some("open")));
    // the same offer twice is the same record
    assert_eq!(offer(&url, &dir).await.1["offer"], *o);
    assert_eq!(req("GET", &format!("{url}/mods/offers?root=home"), &[], None).await.1, json!({ "offers": [o] }));
    assert_eq!(req("GET", &format!("{url}/mods/offers?root=other"), &[], None).await.1, json!({ "offers": [] }));

    let row = req("GET", &format!("{url}/mods"), &[], None).await.1["mods"][0].clone();
    assert_eq!(row, json!({ "id": "kanban", "name": "kanban", "version": "0.1.0", "sha256": sha, "state": "offered", "built_by": "home", "scope": "all",
        "wants": ["sessions.read"], "sites": [], "icon": "icon.svg", "page": "page.html", "update": null, "roots": {} }));
    assert_eq!(req("GET", &format!("{url}/root/mods"), &[], None).await.1, json!({ "root": "home", "rev": 0, "mods": {}, "knows_from": true }));

    // only files the pack lists
    let get = |p: String| {
        let url = url.clone();
        async move { reqwest::get(format!("{url}/mod/{p}")).await.unwrap() }
    };
    let page = get(format!("{sha}/page.html")).await;
    assert_eq!((page.status().as_u16(), page.headers()["content-type"].to_str().unwrap()), (200, "text/html; charset=utf-8"));
    assert_eq!(page.text().await.unwrap(), PAGE);
    assert_eq!(get(format!("{sha}/icon.svg")).await.headers()["content-type"], "image/svg+xml");
    for bad in [format!("{sha}/PACK.sha256"), format!("{sha}/.pack.sha256"), format!("{sha}/nope.html"), format!("{}/page.html", "0".repeat(64))] {
        assert_eq!(get(bad.clone()).await.status().as_u16(), 404, "{bad}");
    }

    let r = put_mods(&url, "", json!({ "op": "on", "id": "kanban", "sha256": sha })).await;
    assert_eq!(r, (200, json!({ "root": "home", "rev": 1, "mods": { "kanban": { "sha256": sha, "version": "0.1.0", "name": "kanban", "grants": {} } } })));
    let row = req("GET", &format!("{url}/mods"), &[], None).await.1["mods"][0].clone();
    assert_eq!((row["state"].as_str(), row["roots"].clone()), (Some("installed"), json!({ "home": { "sha256": sha, "version": "0.1.0", "wants": ["sessions.read"], "sites": [] } })));
    assert_eq!(req("GET", &format!("{url}/mods/offers?root=home"), &[], None).await.1["offers"][0]["state"], "on");
    // the same choice again changes nothing
    turn_on(&url, "home", "kanban", &sha).await;
    assert_eq!(req("GET", &format!("{url}/root/mods"), &[], None).await.1["rev"], 1);
    assert_eq!(req("GET", &format!("{url}/root"), &[], None).await.1["caps"]["mods"], 1);

    // a newer pack is an update; a root that takes it keeps the grants the new pack still asks for
    let r = put_mods(&url, "", json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" })).await;
    assert_eq!(r.1["rev"], 2, "{:?}", r.1);
    assert!(r.1["mods"]["kanban"]["grants"]["sessions.read"]["at"].as_u64().is_some());
    let next = offered(&url, &card("kanban", "0.2.0", &["sessions.read", "usage.read"], &[])).await;
    let row = req("GET", &format!("{url}/mods"), &[], None).await.1["mods"][0].clone();
    assert_eq!((row["sha256"].as_str(), row["update"].clone()), (Some(sha.as_str()), json!({ "sha256": next, "version": "0.2.0", "wants": ["sessions.read", "usage.read"], "sites": [] })));
    turn_on(&url, "home", "kanban", &next).await;
    let s = req("GET", &format!("{url}/root/mods"), &[], None).await.1;
    assert_eq!(s["mods"]["kanban"]["grants"].as_object().unwrap().keys().collect::<Vec<_>>(), ["sessions.read"]);
    let row = req("GET", &format!("{url}/mods"), &[], None).await.1["mods"][0].clone();
    assert_eq!((row["sha256"].as_str(), row["version"].as_str(), row["update"].clone()), (Some(next.as_str()), Some("0.2.0"), Value::Null));

    // off drops the grants with the app
    let r = put_mods(&url, "", json!({ "op": "off", "id": "kanban" })).await;
    assert_eq!(r.1["mods"], json!({}));
    assert_eq!(lines(&st, &main), [""; 0], "on, allowed, updated, off: none of it is told in MAIN (R1228-7)");

    // "use kanban" again: the library's own pack, built by the root that built it
    let r = req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "id": "kanban", "for": "home" }))).await;
    assert_eq!((r.0, r.1["offer"]["sha256"].as_str(), r.1["offer"]["built_by"].as_str(), r.1["offer"]["state"].as_str()), (200, Some(next.as_str()), Some("home"), Some("open")), "{:?}", r.1);
    let oid = r.1["offer"]["oid"].as_str().unwrap().to_string();
    assert_eq!(req("PUT", &format!("{url}/mods/offers/{oid}"), &[], Some(json!({ "state": "dismissed" }))).await.0, 403);
    let r = req("PUT", &format!("{url}/mods/offers/{oid}"), &DOOR, Some(json!({ "state": "dismissed" }))).await;
    assert_eq!((r.0, r.1["offer"]["state"].as_str()), (200, Some("dismissed")), "{:?}", r.1);
    assert_eq!(req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "id": "nothing", "for": "home" }))).await.0, 404);
}

/// R1228-7 (12-27 22:18): the owner turned an app off and on, MAIN's chat got a line for each, and they asked not to be
/// told. Every change is stored and announced to the open pages; none is a message in MAIN, and none starts a turn.
#[tokio::test]
async fn a_change_to_an_app_puts_nothing_in_main() {
    let (st, url, main) = home("line").await;
    let mut heard = st.bus.subscribe();
    let sha = offered(&url, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    let next = offered(&url, &card("kanban", "0.2.0", &["sessions.read"], &[])).await;
    for op in [
        json!({ "op": "on", "id": "kanban", "sha256": sha }),
        json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" }),
        json!({ "op": "revoke", "id": "kanban", "perm": "sessions.read" }),
        json!({ "op": "on", "id": "kanban", "sha256": next }),
        json!({ "op": "off", "id": "kanban" }),
    ] {
        let r = put_mods(&url, "", op.clone()).await;
        assert_eq!(r.0, 200, "{op}: {:?}", r.1);
        assert_eq!(lines(&st, &main), [""; 0], "{op}");
    }
    assert_eq!(req("GET", &format!("{url}/root/mods"), &[], None).await.1["rev"], 5, "all five were stored");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(st.running.lock().unwrap().is_empty() && messages(&st, &main).is_empty(), "no turn, no message");
    let mut told = Vec::new();
    while let Ok(e) = heard.try_recv() {
        told.push(format!("{e:?}"));
    }
    assert_eq!(told.iter().filter(|e| e.contains("mods.updated") && e.contains("rev")).count(), 5, "the open pages hear each: {told:?}");
}

// ── G2 · a denied permission gets nothing ────────────────────────────────────

#[tokio::test]
async fn g2_a_call_without_a_grant_or_a_live_ticket_reads_nothing() {
    let (st, url, _) = home("g2").await;
    let secret = crate::new_session(&st, "the secret plan", None, None, None, None)["id"].as_str().unwrap().to_string();
    let sha = offered(&url, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    // offered, not on
    let r = call(&url, "kanban", "home", "sessions.list", json!({}), None).await;
    assert_eq!((r.0, r.1["error"].as_str()), (403, Some("off")), "{:?}", r.1);
    turn_on(&url, "", "kanban", &sha).await;
    let r = call(&url, "kanban", "home", "sessions.list", json!({}), None).await;
    assert_eq!((r.0, r.1.clone()), (403, json!({ "ok": false, "error": "denied", "perm": "sessions.read" })));
    assert!(!r.1.to_string().contains("secret"));
    // a made-up ticket is no ticket
    assert_eq!(call(&url, "kanban", "home", "sessions.list", json!({}), Some("t_0000")).await.0, 403);
    // a permission the card does not name is refused even when the file claims a grant
    let mut s = mods::read_state(&st);
    s["mods"]["kanban"]["grants"]["usage.read"] = json!({ "at": 1 });
    s["mods"]["kanban"]["wants"] = json!(["sessions.read", "usage.read"]);
    std::fs::write(st.data_dir.join("mods.json"), s.to_string()).unwrap();
    let r = call(&url, "kanban", "home", "usage.get", json!({}), None).await;
    assert_eq!((r.0, r.1["error"].as_str(), r.1["perm"].as_str()), (403, Some("denied"), Some("usage.read")), "{:?}", r.1);
    // no door, or a call from another root: refused before anything is looked at
    let body = json!({ "root": "home", "call": "sessions.list", "args": {} });
    assert_eq!(req("POST", &format!("{url}/mods/kanban/call"), &[], Some(body.clone())).await.0, 403);
    assert_eq!(req("POST", &format!("{url}/mods/kanban/call"), &[(door::HEADER, door::TEST_TOKEN), ("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)], Some(body)).await.0, 403);
    for (name, args, error) in [("sessions.send", json!({}), "unknown_call"), ("store.put", json!({}), "bad_args"), ("net.get", json!({}), "bad_args")] {
        let r = call(&url, "kanban", "home", name, args, None).await;
        assert_eq!(r.1["error"].as_str(), Some(error), "{name}: {:?}", r.1);
    }

    // allow once: a ticket for this app, root and permission
    let ticket = |perm: &'static str, id: &'static str| {
        let url = url.clone();
        async move { req("POST", &format!("{url}/mods/{id}/ticket"), &DOOR, Some(json!({ "root": "home", "perm": perm }))).await }
    };
    assert_eq!(req("POST", &format!("{url}/mods/kanban/ticket"), &[], Some(json!({ "root": "home", "perm": "sessions.read" }))).await.0, 403);
    assert_eq!(ticket("usage.read", "kanban").await.0, 400, "the card does not name it");
    assert_eq!(ticket("sessions.read", "leads").await.0, 409, "not on");
    let t = ticket("sessions.read", "kanban").await.1["ticket"].as_str().unwrap().to_string();
    let r = call(&url, "kanban", "home", "sessions.list", json!({}), Some(&t)).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert!(r.1["data"].as_array().unwrap().iter().any(|s| s["id"] == secret.as_str()));
    // the same call, everything else in order: without the door, or over the link, it reads nothing
    let body = json!({ "root": "home", "call": "sessions.list", "args": {}, "ticket": t });
    let linked = [(door::HEADER, door::TEST_TOKEN), ("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)];
    for headers in [&[][..], &linked[..]] {
        let r = req("POST", &format!("{url}/mods/kanban/call"), headers, Some(body.clone())).await;
        assert!(r.0 == 403 && r.1["data"].is_null() && !r.1.to_string().contains("secret"), "{headers:?} {:?}", r.1);
    }
    // never on disk
    for f in ["mods.json", "mods/index.json"] {
        assert!(!std::fs::read_to_string(st.data_dir.join(f)).unwrap().contains(&t), "{f}");
    }
    // it is bound to its app
    let other = offered(&url, &card("leads", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&url, "", "leads", &other).await;
    assert_eq!(call(&url, "leads", "home", "sessions.list", json!({}), Some(&t)).await.0, 403);
    // an hour ends it
    mods::age_tickets_for_test(&st, mods::TICKET_MS + 1);
    assert_eq!(call(&url, "kanban", "home", "sessions.list", json!({}), Some(&t)).await.0, 403);
    // closing the page ends it
    let t = ticket("sessions.read", "kanban").await.1["ticket"].as_str().unwrap().to_string();
    assert_eq!(req("DELETE", &format!("{url}/mods/ticket/{t}"), &[], None).await.0, 403);
    assert_eq!(req("DELETE", &format!("{url}/mods/ticket/{t}"), &DOOR, None).await.0, 200);
    assert_eq!(call(&url, "kanban", "home", "sessions.list", json!({}), Some(&t)).await.0, 403);
}

// ── G3 · revoke works ────────────────────────────────────────────────────────

#[tokio::test]
async fn g3_a_revoked_grant_is_refused_at_once_on_home_and_on_a_joined_root() {
    let p = pair("g3").await;
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    for root in ["home", "lab"] {
        turn_on(&p.hurl, root, "kanban", &sha).await;
        let ask = || call(&p.hurl, "kanban", root, "sessions.list", json!({}), None);
        assert_eq!(ask().await.0, 403);
        let r = put_mods(&p.hurl, root, json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" })).await;
        assert_eq!(r.0, 200, "{:?}", r.1);
        let t = req("POST", &format!("{}/mods/kanban/ticket", p.hurl), &DOOR, Some(json!({ "root": root, "perm": "sessions.read" }))).await.1["ticket"].as_str().unwrap().to_string();
        assert_eq!(ask().await.0, 200, "{root}");
        let r = put_mods(&p.hurl, root, json!({ "op": "revoke", "id": "kanban", "perm": "sessions.read" })).await;
        assert_eq!((r.0, r.1["mods"]["kanban"]["grants"].clone()), (200, json!({})), "{:?}", r.1);
        let r = ask().await;
        assert_eq!((r.0, r.1["perm"].as_str()), (403, Some("sessions.read")), "{root}: {:?}", r.1);
        // the × ends a live "allow once" too
        assert_eq!(call(&p.hurl, "kanban", root, "sessions.list", json!({}), Some(&t)).await.0, 403, "{root}");
    }
}

/// A joined root keeps its own choice; home reads its sessions and its notes over the link.
#[tokio::test]
async fn a_joined_root_keeps_its_own_choice_and_answers_the_broker() {
    let p = pair("joined").await;
    let there = crate::new_session(&p.lab, "lab work", None, None, None, None)["id"].as_str().unwrap().to_string();
    let here = crate::new_session(&p.home, "home work", None, None, None, None)["id"].as_str().unwrap().to_string();
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &sha).await;
    assert!(mods_file(&p.home).is_none(), "home stores nothing of lab's choice as its own");
    assert!(!p.lab.data_dir.join("mods").exists(), "lab keeps the choice, not the bytes");
    assert_eq!(lines(&p.lab, &p.lab_main), [""; 0], "that root's MAIN is told nothing either (R1228-7)");
    let s = req("GET", &format!("{}/root/lab/mods", p.hurl), &[], None).await;
    assert_eq!((s.0, s.1["root"].as_str(), s.1["mods"]["kanban"]["sha256"].as_str()), (200, Some("lab"), Some(sha.as_str())), "{:?}", s.1);
    assert_eq!(req("GET", &format!("{}/mods", p.hurl), &[], None).await.1["mods"][0]["roots"], json!({ "lab": { "sha256": sha, "version": "0.1.0", "wants": ["sessions.read"], "sites": [] } }));
    // home takes a newer one alone: the library row still says what lab is on
    let next = offered(&p.hurl, &card("kanban", "0.2.0", &["sessions.read", "usage.read"], &[])).await;
    turn_on(&p.hurl, "home", "kanban", &next).await;
    let row = req("GET", &format!("{}/mods", p.hurl), &[], None).await.1["mods"][0].clone();
    assert_eq!((row["version"].as_str(), row["update"].clone(), row["roots"]["lab"]["version"].as_str(), row["roots"]["home"]["sha256"].as_str()), (Some("0.2.0"), Value::Null, Some("0.1.0"), Some(next.as_str())));
    let off = put_mods(&p.hurl, "", json!({ "op": "off", "id": "kanban" })).await;
    assert_eq!(off.0, 200, "{:?}", off.1);

    put_mods(&p.hurl, "lab", json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" })).await;
    let r = call(&p.hurl, "kanban", "lab", "sessions.list", json!({}), None).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    let ids: Vec<&str> = r.1["data"].as_array().unwrap().iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(ids.contains(&there.as_str()) && !ids.contains(&here.as_str()), "{ids:?}");
    // notes live on the root the app runs for
    assert_eq!(call(&p.hurl, "kanban", "lab", "store.get", json!({}), None).await.1["data"], Value::Null);
    assert_eq!(call(&p.hurl, "kanban", "lab", "store.put", json!({ "value": { "city": "Oslo" } }), None).await.1, json!({ "ok": true, "data": null }));
    assert_eq!(call(&p.hurl, "kanban", "lab", "store.get", json!({}), None).await.1["data"], json!({ "city": "Oslo" }));
    assert!(p.lab.data_dir.join("mods-data/kanban.json").is_file() && !p.home.data_dir.join("mods-data").exists());
    let r = call(&p.hurl, "kanban", "lab", "store.put", json!({ "value": "x".repeat(mods::MAX_NOTES) }), None).await;
    assert_eq!(r.1["error"].as_str(), Some("limit"), "{:?}", r.1);

    // a joined root's session offers: home keeps it under that root's name, for that root
    let dir = repo("lab-built", &card("usage", "0.1.0", &["usage.read"], &[]));
    let r = req("POST", &format!("{}/mods/offer", p.lurl), &[], Some(json!({ "dir": dir.display().to_string(), "from": "home" }))).await;
    assert_eq!((r.0, r.1["offer"]["built_by"].as_str(), r.1["offer"]["for"].as_str()), (200, Some("lab"), Some("lab")), "{:?}", r.1);
    assert!(!p.lab.data_dir.join("mods").exists());
    // a root may ask for an app the library holds to be put on another: the record says who asked
    let r = req("POST", &format!("{}/mods/offer", p.lurl), &[], Some(json!({ "id": "kanban", "for": "home" }))).await;
    assert_eq!((r.0, r.1["offer"]["built_by"].as_str(), r.1["offer"]["by"].as_str(), r.1["offer"]["for"].as_str()), (200, Some("home"), Some("lab"), Some("home")), "{:?}", r.1);
    // another root does not overwrite it with a pack of the same id
    let mine = offer(&p.hurl, &repo("home-usage", &card("usage", "0.2.0", &["usage.read"], &[]))).await;
    assert_eq!(mine.0, 409, "{:?}", mine.1);
    assert!(mine.1["error"].as_str().unwrap().contains("built by lab"), "{:?}", mine.1);
}

#[tokio::test]
async fn a_root_without_apps_needs_an_update_and_a_dead_one_is_a_bad_gateway() {
    use axum::{Router, routing::get};
    let (ol, ourl) = bind().await;
    let old = Router::new().route("/root", get(|| async { axum::Json(json!({ "name": "old" })) }));
    tokio::spawn(async move { axum::serve(ol, old).await.unwrap() });
    let (dl, durl) = bind().await;
    drop(dl);
    let (hl, hurl) = bind().await;
    let st = state("old-root", peers_of("home", &format!("old={ourl},dead={durl}"), Some(TOKEN)));
    serve(hl, st.clone()).await;
    let sha = offered(&hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    for (root, code) in [("old", 409), ("dead", 502)] {
        let g = req("GET", &format!("{hurl}/root/{root}/mods"), &[], None).await;
        let w = put_mods(&hurl, root, json!({ "op": "on", "id": "kanban", "sha256": sha })).await;
        assert_eq!((g.0, w.0), (code, code), "{root}: {:?} {:?}", g.1, w.1);
        assert_eq!(g.1["needs_update"] == true, code == 409, "{root}: {:?}", g.1);
    }
    assert_eq!(req("GET", &format!("{hurl}/root/nobody/mods"), &[], None).await.0, 404);
    assert_eq!(call(&hurl, "kanban", "dead", "sessions.list", json!({}), None).await.1["error"], "offline");
}

// ── what the broker reads ────────────────────────────────────────────────────

#[tokio::test]
async fn the_broker_trims_what_it_reads_and_says_which_root_is_off() {
    use axum::{Router, routing::get};
    // a root that answers: sessions, a proxy of someone else's, a closed one, usage with a secret in it
    let (sl, surl) = bind().await;
    let other = Router::new()
        .route("/root/mods", get(|| async { axum::Json(json!({ "root": "lab", "rev": 1, "mods": {} })) }))
        .route("/session", get(|| async {
            axum::Json(json!([
                { "id": "ses_a", "title": "lead one", "agent": "lead", "time": { "updated": 5 }, "card": { "status": "blocked", "needs": "which port?", "headline": "waits" }, "secret": "s3cret" },
                { "id": "ses_b", "title": "sub", "agent": "build", "parentID": "ses_a", "time": { "updated": 9 } },
                { "id": "ses_c", "title": "done sub", "agent": "build", "parentID": "ses_a", "archived": true },
                { "id": "ses_d", "title": "somewhere else", "agent": "build", "remote": { "root": "x", "id": "y" } },
                { "id": "ses_e", "title": "e", "time": { "updated": 4 }, "card": { "status": "done", "headline": "h".repeat(300) } },
                { "id": "ses_f", "title": "f", "time": { "updated": 3 }, "card": { "status": "failed", "summary": "no headline, the summary" } },
                { "id": "ses_g", "title": "g", "time": { "updated": 2 }, "card": { "status": "parked" } },
            ]))
        }))
        .route("/session/status", get(|| async { axum::Json(json!({ "ses_b": { "type": "busy" } })) }))
        .route("/usage", get(|| async { axum::Json(json!({ "claude": { "source": "claude", "pct": 50, "windows": [{ "label": "week", "pct": 50 }], "error": "key sk-s3cret refused", "out": { "until": 7, "why": "s3cret" } } })) }));
    tokio::spawn(async move { axum::serve(sl, other).await.unwrap() });
    // a root that takes the connection and never answers
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let silent_url = format!("http://{}", silent.local_addr().unwrap());
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((s, _)) = silent.accept().await {
            held.push(s);
        }
    });
    let (hl, url) = bind().await;
    let st = state("trim", peers_of("home", &format!("lab={surl},slow={silent_url}"), Some(TOKEN)));
    serve(hl, st.clone()).await;
    let lead = crate::new_session(&st, "home lead", None, Some("lead"), None, None)["id"].as_str().unwrap().to_string();
    let kid = crate::new_session(&st, "kid", Some(&lead), None, None, None)["id"].as_str().unwrap().to_string();
    let test = crate::new_session(&st, "a probe", None, None, None, None)["id"].as_str().unwrap().to_string();
    with_session(&st, &test, |s| s.info["test"] = json!(true));
    with_session(&st, &kid, |s| s.info["card"] = json!({ "status": "working" }));
    let proxy = crate::new_session(&st, "[MAIN] lab", None, None, None, None)["id"].as_str().unwrap().to_string();
    with_session(&st, &proxy, |s| s.info["remote"] = json!({ "root": "lab", "id": "ses_m" }));

    for (id, wants) in [("leads", "sessions.read.all"), ("usage", "usage.read")] {
        let sha = offered(&url, &card(id, "0.1.0", &[wants], &[])).await;
        turn_on(&url, "", id, &sha).await;
        put_mods(&url, "", json!({ "op": "grant", "id": id, "perm": wants })).await;
    }
    let t0 = Instant::now();
    let r = call(&url, "leads", "home", "roots.sessions", json!({}), None).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert!(t0.elapsed() < Duration::from_millis(2600), "1.5 s each, at once: {:?}", t0.elapsed());
    let roots = r.1["data"].as_array().unwrap();
    let by = |n: &str| roots.iter().find(|r| r["root"] == n).unwrap().clone();
    assert_eq!((by("slow")["online"].clone(), by("slow")["sessions"].clone()), (json!(false), json!([])));
    assert_eq!((by("home")["online"].clone(), by("lab")["online"].clone()), (json!(true), json!(true)));
    assert_eq!((by("home")["home"].clone(), by("lab")["home"].clone(), by("slow")["home"].clone()), (json!(true), json!(false), json!(false)), "every row says it");
    let lab = by("lab")["sessions"].clone();
    assert_eq!(lab.as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect::<Vec<_>>(), ["ses_b", "ses_a", "ses_e", "ses_f", "ses_g"], "newest first, no proxy, nothing closed");
    assert_eq!(lab[1], json!({ "id": "ses_a", "title": "lead one", "agent": "lead", "status": "stalled", "headline": "waits", "busy": false, "asks": true, "updated": 5, "subs": 1 }));
    assert_eq!((lab[0]["status"].as_str(), lab[0]["busy"].clone()), (Some("working"), json!(true)));
    // the five words of the brief and no other, the headline cut at 200
    assert_eq!([&lab[2]["status"], &lab[3]["status"], &lab[4]["status"]], ["done", "failed", "idle"]);
    assert_eq!((lab[2]["headline"].as_str().map(str::len), lab[3]["headline"].as_str()), (Some(200), Some("no headline, the summary")));
    let mine = by("home")["sessions"].clone();
    let ids: Vec<&str> = mine.as_array().unwrap().iter().filter_map(|s| s["id"].as_str()).collect();
    assert!(ids.contains(&lead.as_str()) && ids.contains(&kid.as_str()) && !ids.contains(&test.as_str()) && !ids.contains(&proxy.as_str()), "{ids:?}");
    assert_eq!(mine.as_array().unwrap().iter().find(|s| s["id"] == lead.as_str()).unwrap()["subs"], 1);
    assert!(!r.1.to_string().contains("s3cret"));

    // usage of another root: its own numbers, none of the error texts
    let sha = offered(&url, &card("meter", "0.1.0", &["usage.read"], &[])).await;
    let kept = mods::kept_card(&st, &sha).unwrap();
    assert_eq!(kept.perms(), ["usage.read"]);
    let usage_app = req("GET", &format!("{url}/mods"), &[], None).await.1["mods"].as_array().unwrap().iter().find(|m| m["id"] == "usage").unwrap()["sha256"].clone();
    // lab says `usage` is on there, with the grant (its own file)
    let (tl, turl) = bind().await;
    let lab2 = Router::new()
        .route("/root/mods", get(move || {
            let sha = usage_app.clone();
            async move { axum::Json(json!({ "root": "lab2", "rev": 1, "mods": { "usage": { "sha256": sha, "grants": { "usage.read": { "at": 1 } } } } })) }
        }))
        .route("/usage", get(|| async { axum::Json(json!({ "claude": { "source": "claude", "pct": 50, "windows": [{ "label": "week", "pct": 50 }], "error": "key sk-s3cret refused", "out": { "until": 7, "why": "s3cret" } } })) }));
    tokio::spawn(async move { axum::serve(tl, lab2).await.unwrap() });
    st.config.peers.learned.lock().unwrap().push(("lab2".into(), turl));
    let r = call(&url, "usage", "lab2", "usage.get", json!({}), None).await;
    assert_eq!(r.1["data"], json!({ "claude": { "source": "claude", "pct": 50, "windows": [{ "label": "week", "pct": 50 }], "out": { "until": 7 } } }), "{:?}", r.1);
}

#[tokio::test]
async fn an_app_has_twenty_calls_a_second() {
    let (_st, url, _) = home("rate").await;
    let sha = offered(&url, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&url, "", "kanban", &sha).await;
    let calls = (0..30).map(|_| call(&url, "kanban", "home", "store.get", json!({}), None));
    let got = futures::future::join_all(calls).await;
    let ok = got.iter().filter(|r| r.0 == 200).count();
    let limited = got.iter().filter(|r| r.1["error"] == "limit").count();
    assert_eq!((ok, limited), (mods::CALLS_PER_SECOND, 10), "{:?}", got.iter().map(|r| r.0).collect::<Vec<_>>());
}

// ── G6 · install refusals ────────────────────────────────────────────────────

#[tokio::test]
async fn g6_each_bad_offer_is_refused_with_its_reason() {
    let (st, url, main) = home("g6").await;
    let line = |repo: &str, commit: &str, sha: &str| json!({ "line": { "id": "kanban", "kind": "mod", "repo": repo, "commit": commit, "sha256": sha } });
    let post = |body: Value| {
        let url = format!("{url}/mods/offer");
        async move { req("POST", &url, &[], Some(body)).await }
    };
    let why = |r: &(u16, Value)| format!("{} {}", r.1["error"], r.1["problems"]);
    let (c, s) = ("a".repeat(40), "b".repeat(64));
    for (body, code, words) in [
        (line("acme/ygg-mod-kanban", "main", &s), 400, "a branch name"),
        (line("acme/bifrost", &c, &s), 403, "bifrost's own repo"),
        (line("veraldar/yggdrasil", &c, &s), 403, "bifrost's own repo"),
        (line("acme/Yggdrasil", &c, &s), 403, "bifrost's own repo"),
        (line("acme/ygg-mod-kanban", &c, "abc"), 400, "sha256"),
        (json!({ "line": { "id": "kanban", "repo": "acme/ygg-mod-kanban", "commit": c, "sha256": s } }), 400, "kind"),
    ] {
        let r = post(body.clone()).await;
        assert_eq!(r.0, code, "{body} {:?}", r.1);
        assert!(why(&r).contains(words), "{words}: {:?}", r.1);
    }

    let good = card("kanban", "0.1.0", &["sessions.read"], &[]);
    let with = |k: &str, v: Value| {
        let mut c = good.clone();
        c[k] = v;
        c
    };
    let refused = |dir: PathBuf, words: &'static str| {
        let url = url.clone();
        async move {
            let r = offer(&url, &dir).await;
            assert_eq!(r.0, 422, "{words}: {:?}", r.1);
            assert!(format!("{} {}", r.1["error"], r.1["problems"]).contains(words), "{words}: {:?}", r.1);
        }
    };
    refused(repo("field", &with("wnats", json!([]))), "unknown field").await;
    refused(repo("want", &with("wants", json!(["sessions.write"]))), "unknown want").await;
    refused(repo("both", &with("sites", json!(["api.open-meteo.com"]))), "never both").await;
    refused(repo("scope", &with("scope", json!("hub"))), "scope").await;
    refused(repo("outside", &with("page", json!("../page.html"))), "inside pack/").await;
    refused(repo("reserved", &with("id", json!("offers"))), "id must").await;
    for site in ["*.example.org", "example.org:8443", "93.184.216.34", "intranet", "nas.local", "a.internal", "x.home.arpa", "box.ts.net", "trunk.example.net", "ap.trunk.example.net", "Example.org", "https://example.org"] {
        let c = card("weather", "0.1.0", &[], &[site]);
        refused(repo("site", &c), "site").await;
    }
    refused(repo("six", &card("weather", "0.1.0", &[], &["a.org", "b.org", "c.org", "d.org", "e.org", "f.org"])), "at most 5").await;
    let files = |page: &str, extra: &[(&str, &[u8])]| {
        let card = serde_json::to_vec(&good).unwrap();
        let mut f: Vec<(&str, &[u8])> = vec![("mod.json", &card), ("page.html", page.as_bytes()), ("icon.svg", ICON.as_bytes())];
        f.extend_from_slice(extra);
        repo_with("files", &f)
    };
    refused(files(r#"<img src="https://evil.example/x.png">"#, &[]), "points outside").await;
    refused(files(r#"<script>new RTCPeerConnection()</script>"#, &[]), "WebRTC").await;
    refused(files(PAGE, &[("assets/more.html", b"<p>")]), "only the page and the icon").await;
    let icon = |svg: &str| {
        let card = serde_json::to_vec(&good).unwrap();
        repo_with("icon", &[("mod.json", &card), ("page.html", PAGE.as_bytes()), ("icon.svg", svg.as_bytes())])
    };
    refused(icon(r#"<svg onload="alert(1)"></svg>"#), "on*=").await;
    refused(icon(r#"<svg><script>alert(1)</script></svg>"#), "<script>").await;
    // a file the list does not name, and a path outside pack/ named by the list
    let d = repo("unlisted", &good);
    std::fs::write(d.join("pack/extra.txt"), "x").unwrap();
    refused(d, "PACK.sha256 does not describe").await;
    let d = repo("escape", &good);
    let mut sums = std::fs::read_to_string(d.join("PACK.sha256")).unwrap();
    sums.push_str(&format!("{}  ../escape\n", "0".repeat(64)));
    std::fs::write(d.join("PACK.sha256"), sums).unwrap();
    refused(d, "PACK.sha256 does not describe").await;
    // a hash that is not the pack's, an id that is not the pack's
    let d = repo("hash", &good);
    let r = req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "dir": d.display().to_string(), "sha256": "1".repeat(64) }))).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(why(&r).contains("pack id mismatch"), "{:?}", r.1);

    assert_eq!(req("GET", &format!("{url}/mods"), &[], None).await.1, json!({ "mods": [] }), "nothing refused was kept");
    assert_eq!(req("GET", &format!("{url}/mods/offers"), &[], None).await.1, json!({ "offers": [] }));
    assert!(messages(&st, &main).is_empty());
}

/// The pinned line itself, fetched with git as a skin's is: the commit and the hash it names, the id
/// it names, and nothing outside pack/.
#[tokio::test]
async fn g6_a_registry_line_is_fetched_at_its_commit_and_its_hash() {
    let base = tmp("git");
    let dir = repo("lined", &card("kanban", "0.1.0", &["sessions.read"], &[]));
    std::fs::write(dir.join("README.md"), "not shipped").unwrap();
    let at = base.join("ygg-mod-kanban.git");
    std::fs::rename(&dir, &at).unwrap();
    let git = |args: &[&str]| {
        let o = std::process::Command::new("git").arg("-C").arg(&at).args(["-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    };
    git(&["init", "-q"]);
    git(&["config", "uploadpack.allowAnySHA1InWant", "true"]);
    git(&["add", "-A"]);
    git(&["commit", "-q", "-m", "pack"]);
    let (commit, sha) = (git(&["rev-parse", "HEAD"]), sha_of(&at));
    let name = format!("acme{}/ygg-mod-kanban", std::process::id());
    packs::TEST_REPOS.lock().unwrap().insert(name.clone(), format!("file://{}", at.display()));
    let (st, url, _) = home("line-git").await;
    let post = |id: &str, commit: &str, sha: &str| {
        let body = json!({ "line": { "id": id, "kind": "mod", "repo": name, "commit": commit, "sha256": sha } });
        let url = format!("{url}/mods/offer");
        async move { req("POST", &url, &[], Some(body)).await }
    };
    let r = post("other", &commit, &sha).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert_eq!(post("kanban", &commit, &"c".repeat(64)).await.0, 422);
    assert_eq!(post("kanban", &"b".repeat(40), &sha).await.0, 502);
    let r = post("kanban", &commit, &sha).await;
    assert_eq!((r.0, r.1["offer"]["sha256"].as_str()), (200, Some(sha.as_str())), "{:?}", r.1);
    assert!(!st.data_dir.join("mods").join(&sha).join("README.md").exists());
    let left: Vec<String> = std::fs::read_dir(st.data_dir.join("mods")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with('.')).collect();
    assert!(left.is_empty(), "no scratch left: {left:?}");
}

// ── G10 · a root can't turn one on ───────────────────────────────────────────

#[tokio::test]
async fn g10_only_the_owners_app_turns_on_updates_or_grants() {
    let p = pair("g10").await;
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    let next = offered(&p.hurl, &card("kanban", "0.2.0", &["sessions.read", "usage.read"], &[])).await;
    let pack = json!({ "name": "kanban", "version": "0.2.0", "wants": ["sessions.read", "usage.read"], "sites": [] });
    let writes = [
        json!({ "op": "on", "id": "kanban", "sha256": sha, "pack": pack }),
        json!({ "op": "on", "id": "kanban", "sha256": next, "pack": pack }),
        json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" }),
        json!({ "op": "revoke", "id": "kanban", "perm": "sessions.read" }),
        json!({ "op": "off", "id": "kanban" }),
    ];
    for root in ["home", "lab"] {
        turn_on(&p.hurl, root, "kanban", &sha).await;
    }
    let before = (mods_file(&p.home), mods_file(&p.lab));
    let via = |from: &'static str| vec![("x-ygg-via", "wg"), ("x-ygg-from", from), ("x-ygg-peer", TOKEN)];
    for w in &writes {
        // a session's shell on the root: no door
        for url in [&p.hurl, &p.lurl] {
            let r = req("PUT", &format!("{url}/root/mods"), &[], Some(w.clone())).await;
            assert_eq!(r.0, 403, "{w} {:?}", r.1);
        }
        assert_eq!(req("PUT", &format!("{}/root/lab/mods", p.hurl), &[], Some(w.clone())).await.0, 403, "{w}");
        // another root over the link
        for from in ["moss", "lab"] {
            let r = req("PUT", &format!("{}/root/mods", p.hurl), &via(from), Some(w.clone())).await;
            assert_eq!(r.0, 403, "to home from {from}: {w} {:?}", r.1);
            let mut with_door = via(from);
            with_door.push((door::HEADER, door::TEST_TOKEN));
            assert_eq!(req("PUT", &format!("{}/root/home/mods", p.hurl), &with_door, Some(w.clone())).await.0, 403, "{w}");
        }
        let r = req("PUT", &format!("{}/root/mods", p.lurl), &via("moss"), Some(w.clone())).await;
        assert_eq!(r.0, 403, "to lab from moss: {w} {:?}", r.1);
        let r = req("PUT", &format!("{}/root/mods", p.lurl), &[("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)], Some(w.clone())).await;
        assert_eq!(r.0, 403, "to lab from a door that names nobody: {w} {:?}", r.1);
    }
    assert_eq!((mods_file(&p.home), mods_file(&p.lab)), before, "nothing moved");
    let r = call(&p.hurl, "kanban", "lab", "sessions.list", json!({}), None).await;
    assert_eq!((r.0, r.1["error"].as_str()), (403, Some("denied")), "{:?}", r.1);
    // a notes read or write is home's too
    assert_eq!(req("GET", &format!("{}/root/mods-data/kanban", p.lurl), &[], None).await.0, 403);
    assert_eq!(req("PUT", &format!("{}/root/mods-data/kanban", p.lurl), &via("moss"), Some(json!({ "value": 1 }))).await.0, 403);
    // an older brain changing the theme rewrites root.json, never the apps
    put_mods(&p.hurl, "lab", json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" })).await;
    let kept = mods_file(&p.lab);
    crate::roots::set_local_theme(&p.lab, "terminus").unwrap();
    assert!(p.lab.data_dir.join("root.json").is_file());
    assert_eq!(mods_file(&p.lab), kept);
    // home's own call, with the door, is the one that goes through
    assert_eq!(put_mods(&p.hurl, "lab", json!({ "op": "off", "id": "kanban" })).await.0, 200);
}

// ── an update that asks for nothing new needs no tap ─────────────────────────

async fn on_now(url: &str, root: &str, id: &str) -> String {
    let path = if root == "home" { "/root/mods".to_string() } else { format!("/root/{root}/mods") };
    req("GET", &format!("{url}{path}"), &[], None).await.1["mods"][id]["version"].as_str().unwrap_or("off").to_string()
}

async fn update_of(url: &str, id: &str) -> Value {
    let all = req("GET", &format!("{url}/mods"), &[], None).await.1;
    all["mods"].as_array().unwrap().iter().find(|m| m["id"] == id).unwrap()["update"]["version"].clone()
}

async fn offer_state(url: &str, root: &str, version: &str) -> String {
    let all = req("GET", &format!("{url}/mods/offers?root={root}"), &[], None).await.1;
    all["offers"].as_array().unwrap().iter().find(|o| o["version"] == version).unwrap()["state"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn a_new_version_that_asks_for_nothing_new_goes_on_by_itself() {
    for as_ in ["home", "local"] {
        let p = pair_as(&format!("auto-{as_}"), as_).await;
        let sha = offered(&p.hurl, &card("kanban", "0.9.0", &["sessions.read", "usage.read"], &[])).await;
        for root in ["home", "lab"] {
            turn_on(&p.hurl, root, "kanban", &sha).await;
            assert_eq!(put_mods(&p.hurl, root, json!({ "op": "grant", "id": "kanban", "perm": "sessions.read" })).await.0, 200);
        }
        // the answer already says so, and every root that has it on moved, each with the grant it had and no other
        let r = offer(&p.hurl, &repo("auto", &card("kanban", "0.10.0", &["sessions.read", "usage.read"], &[]))).await;
        assert_eq!((r.0, r.1["offer"]["state"].as_str()), (200, Some("on")), "{:?}", r.1);
        for root in ["home", "lab"] {
            assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.10.0", "{root}, home as {as_}");
        }
        for st in [&p.home, &p.lab] {
            let mine = mods::read_state(st)["mods"]["kanban"].clone();
            assert_eq!(mine["grants"].as_object().unwrap().keys().collect::<Vec<_>>(), ["sessions.read"], "{mine}");
        }
        assert_eq!(update_of(&p.hurl, "kanban").await, Value::Null);
        assert_eq!(lines(&p.lab, &p.lab_main), [""; 0], "nothing is told in MAIN");
        // one that asks for less: the grant goes with the word
        offered(&p.hurl, &card("kanban", "0.11.0", &["usage.read"], &[])).await;
        for (root, st) in [("home", &p.home), ("lab", &p.lab)] {
            assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.11.0", "{root}");
            assert_eq!(mods::read_state(st)["mods"]["kanban"]["grants"], json!({}), "{root}");
        }
    }
}

#[tokio::test]
async fn a_new_version_that_asks_for_more_waits_for_the_tap() {
    let p = pair("auto-more").await;
    let cases = [
        ("kanban", card("kanban", "0.1.0", &["sessions.read"], &[]), card("kanban", "0.2.0", &["sessions.read", "usage.read"], &[])),
        // another permission instead of the one it had is a new one too
        ("leads", card("leads", "0.1.0", &["sessions.read"], &[]), card("leads", "0.2.0", &["sessions.read.all"], &[])),
        ("weather", card("weather", "0.1.0", &[], &["api.open-meteo.com"]), card("weather", "0.2.0", &[], &["api.open-meteo.com", "example.com"])),
    ];
    for (id, was, new) in cases {
        let sha = offered(&p.hurl, &was).await;
        for root in ["home", "lab"] {
            turn_on(&p.hurl, root, id, &sha).await;
        }
        let next = offered(&p.hurl, &new).await;
        mods::catch_up(&p.home, None).await;
        for root in ["home", "lab"] {
            assert_eq!(on_now(&p.hurl, root, id).await, "0.1.0", "{id} on {root}");
        }
        assert_eq!((update_of(&p.hurl, id).await, offer_state(&p.hurl, "home", "0.2.0").await.as_str()), (json!("0.2.0"), "open"), "{id}: still offered");
        // the joined root judges by itself: a change that says nobody tapped it is refused there when it asks for more
        let lie = json!({ "op": "on", "id": id, "sha256": next, "from": sha, "pack": { "name": id, "version": "0.2.0", "wants": new["wants"], "sites": new["sites"].as_array().cloned().unwrap_or_default() } });
        let home_says = [("x-ygg-via", "wg"), ("x-ygg-from", "home"), ("x-ygg-peer", TOKEN)];
        let r = req("PUT", &format!("{}/root/mods", p.lurl), &home_says, Some(lie)).await;
        assert_eq!(r.0, 403, "{id}: {:?}", r.1);
        // the owner's tap moves it, one root at a time
        turn_on(&p.hurl, "lab", id, &next).await;
        mods::catch_up(&p.home, None).await;
        assert_eq!((on_now(&p.hurl, "lab", id).await.as_str(), on_now(&p.hurl, "home", id).await.as_str()), ("0.2.0", "0.1.0"), "{id}");
        for root in ["home", "lab"] {
            put_mods(&p.hurl, root, json!({ "op": "off", "id": id })).await;
        }
    }
}

/// 01-01: a version nobody took stayed on offer in MAIN ("turn on…") while that root already ran a later one.
#[tokio::test]
async fn an_offer_is_over_once_the_root_runs_a_later_version() {
    let (_st, url, _) = home("offer-over").await;
    let c = |v: &str, wants: &[&str]| card("releases", v, wants, &[]);
    let first = offered(&url, &c("0.1.0", &["sessions.read"])).await;
    turn_on(&url, "home", "releases", &first).await;
    let second = repo("second", &c("0.2.0", &["sessions.read", "usage.read"]));
    assert_eq!(offer(&url, &second).await.1["offer"]["state"], "open", "it asks for more: the tap is wanted");
    let third = offered(&url, &c("0.3.0", &["sessions.read", "usage.read"])).await;
    assert_eq!((offer_state(&url, "home", "0.2.0").await, offer_state(&url, "home", "0.3.0").await), ("dismissed".into(), "open".into()), "a newer offer of a later version");
    turn_on(&url, "home", "releases", &third).await;
    assert_eq!((offer_state(&url, "home", "0.2.0").await, offer_state(&url, "home", "0.3.0").await), ("dismissed".into(), "on".into()));
    // the way back is offered on purpose, afterwards: that one shows, and nothing takes it by itself
    assert_eq!(offer(&url, &second).await.1["offer"]["state"], "open");
    assert_eq!((offer_state(&url, "home", "0.2.0").await.as_str(), on_now(&url, "home", "releases").await.as_str()), ("open", "0.3.0"));
}

#[tokio::test]
async fn an_update_by_itself_never_turns_on_goes_back_or_changes_where_it_comes_from() {
    let p = pair("auto-edges").await;
    let (want, file) = (["sessions.read"], p.home.data_dir.join("mods/index.json"));
    let first = offered(&p.hurl, &card("kanban", "0.2.0", &want, &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &first).await;
    // off stays off; the one that has it on moves
    offered(&p.hurl, &card("kanban", "0.3.0", &want, &[])).await;
    assert_eq!((on_now(&p.hurl, "home", "kanban").await.as_str(), on_now(&p.hurl, "lab", "kanban").await.as_str()), ("off", "0.3.0"));
    // a lower version, the same one with other bytes, a pre-release: the owner's tap
    for v in ["0.2.9", "0.3.0", "0.4.0-rc1"] {
        let mut c = card("kanban", v, &want, &[]);
        c["name"] = json!("kanban again");
        offered(&p.hurl, &c).await;
        assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.3.0", "offered {v}");
    }
    // from another repo than the one it runs from
    let rewrite = |f: &dyn Fn(&mut Value)| {
        let mut ix: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        f(&mut ix);
        std::fs::write(&file, ix.to_string()).unwrap();
    };
    let from_repo = |v: &'static str, repo: &'static str| {
        move |ix: &mut Value| {
            for (_, k) in ix["packs"].as_object_mut().unwrap().iter_mut().filter(|(_, k)| k["version"] == v) {
                k["source"] = json!({ "line": { "repo": repo } });
            }
        }
    };
    rewrite(&from_repo("0.3.0", "acme/ygg-mod-kanban"));
    offered(&p.hurl, &card("kanban", "0.5.0", &want, &[])).await;
    rewrite(&from_repo("0.5.0", "other/ygg-mod-kanban"));
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.3.0", "another repo");
    // "not now" to this version on this root is an answer
    let oid = req("POST", &format!("{}/mods/offer", p.hurl), &[], Some(json!({ "dir": repo("again", &card("kanban", "0.5.0", &want, &[])).display().to_string(), "for": "lab" }))).await.1["offer"]["oid"].as_str().unwrap().to_string();
    assert_eq!(req("PUT", &format!("{}/mods/offers/{oid}", p.hurl), &DOOR, Some(json!({ "state": "dismissed" }))).await.0, 200);
    rewrite(&from_repo("0.5.0", "acme/ygg-mod-kanban"));
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.3.0", "the owner said not now");
    // without that answer the very same library moves it
    rewrite(&|ix| {
        ix["offers"][&oid]["state"] = json!("open");
        ix["declined"] = json!({});
    });
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.5.0");
    // it changed meanwhile: an update from a version that is not on any more changes nothing
    let pack = json!({ "name": "kanban", "version": "0.3.0", "wants": want, "sites": [] });
    let home_says = [("x-ygg-via", "wg"), ("x-ygg-from", "home"), ("x-ygg-peer", TOKEN)];
    let kept = mods_file(&p.lab);
    let r = req("PUT", &format!("{}/root/mods", p.lurl), &home_says, Some(json!({ "op": "on", "id": "kanban", "sha256": first, "from": first, "pack": pack }))).await;
    assert_eq!((r.0, mods_file(&p.lab)), (409, kept), "{:?}", r.1);
}

/// A joined root in miniature that takes whatever it is sent, as a brain of before `from` does.
#[derive(Clone)]
struct Fake {
    up: Arc<std::sync::atomic::AtomicBool>,
    /// what it answers; `knows_from` is in it or not
    says: Arc<Mutex<Value>>,
    asked: Arc<AtomicUsize>,
    /// how long its answer to "what is on?" takes (ms)
    late: Arc<AtomicUsize>,
}

/// home with one joined root `far`, which is a [`Fake`].
async fn with_fake(tag: &str, says: Value) -> (AppState, String, Fake) {
    use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
    let fake = Fake { up: Arc::new(true.into()), says: Arc::new(Mutex::new(says)), asked: Default::default(), late: Default::default() };
    let app = Router::new()
        .route(
            "/root/mods",
            get(|State(f): State<Fake>| async move {
                f.asked.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(f.late.load(Ordering::SeqCst) as u64)).await;
                if f.up.load(Ordering::SeqCst) { Ok(Json(f.says.lock().unwrap().clone())) } else { Err(StatusCode::BAD_GATEWAY) }
            })
            .put(|State(f): State<Fake>, Json(b): Json<Value>| async move {
                if !f.up.load(Ordering::SeqCst) {
                    return Err(StatusCode::BAD_GATEWAY);
                }
                let mut s = f.says.lock().unwrap();
                if b["op"] == "off" {
                    s["mods"].as_object_mut().unwrap().remove(b["id"].as_str().unwrap());
                    return Ok(Json(s.clone()));
                }
                s["mods"][b["id"].as_str().unwrap()] = json!({ "sha256": b["sha256"], "version": b["pack"]["version"], "name": "kanban", "grants": {} });
                Ok(Json(s.clone()))
            }),
        )
        .with_state(fake.clone());
    let (fl, furl) = bind().await;
    tokio::spawn(async move { axum::serve(fl, app).await.unwrap() });
    let (hl, hurl) = bind().await;
    let st = state(tag, peers_of("home", &format!("far={furl}"), Some(TOKEN)));
    serve(hl, st.clone()).await;
    (st, hurl, fake)
}

/// A root on a brain that does not know `from` cannot refuse what changed meanwhile: it waits for the tap.
#[tokio::test]
async fn a_root_that_is_off_is_updated_when_it_is_back_and_one_on_an_older_brain_waits() {
    for (tag, says, then) in [
        ("auto-off", json!({ "root": "far", "rev": 0, "mods": {}, "knows_from": true }), "0.2.0"),
        ("auto-old", json!({ "root": "far", "rev": 0, "mods": {} }), "0.1.0"),
    ] {
        let (st, url, far) = with_fake(tag, says).await;
        let sha = offered(&url, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
        turn_on(&url, "far", "kanban", &sha).await;
        turn_on(&url, "home", "kanban", &sha).await;
        far.up.store(false, Ordering::SeqCst);
        let next = offered(&url, &card("kanban", "0.2.0", &["sessions.read"], &[])).await;
        let version = || far.says.lock().unwrap()["mods"]["kanban"]["version"].clone();
        assert_eq!((on_now(&url, "home", "kanban").await.as_str(), version()), ("0.2.0", json!("0.1.0")), "one that is off holds up no other");
        far.up.store(true, Ordering::SeqCst);
        mods::catch_up(&st, None).await;
        assert_eq!(version(), then, "{tag}: back, at the next look");
        turn_on(&url, "far", "kanban", &next).await;
        assert_eq!(version(), "0.2.0", "{tag}: the tap moves it all the same");
    }
}

fn incognito(st: &AppState, on: bool) {
    std::fs::write(st.data_dir.join("permissions.json"), json!({ "v": 1, "incognito": on }).to_string()).unwrap();
}

/// Home's own look changes nothing on a root that is incognito, and nothing of it is told in that root's MAIN.
#[tokio::test]
async fn an_incognito_root_is_updated_after_it_and_not_told_of_homes_timer() {
    let p = pair("auto-incognito").await;
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &sha).await;
    incognito(&p.lab, true);
    // home does not know yet: it asks, and is refused without a word
    offered(&p.hurl, &card("kanban", "0.2.0", &["sessions.read"], &[])).await;
    mods::catch_up(&p.home, None).await;
    assert_eq!(mods::read_state(&p.lab)["mods"]["kanban"]["version"], "0.1.0");
    assert_eq!(lines(&p.lab, &p.lab_main), [""; 0]);
    // control: what somebody asks for there is still told
    let agent = [("x-ygg-via", "wg"), ("x-ygg-from", "home"), ("x-ygg-peer", TOKEN)];
    assert_eq!(req("GET", &format!("{}/session", p.lurl), &agent, None).await.0, 403);
    assert_eq!(lines(&p.lab, &p.lab_main).len(), 1, "{:?}", lines(&p.lab, &p.lab_main));
    incognito(&p.lab, false);
    mods::catch_up(&p.home, None).await;
    assert_eq!(mods::read_state(&p.lab)["mods"]["kanban"]["version"], "0.2.0");
}

#[tokio::test]
async fn a_root_home_knows_to_be_incognito_is_not_asked() {
    let (st, url, far) = with_fake("auto-known-incognito", json!({ "root": "far", "rev": 0, "mods": {}, "knows_from": true })).await;
    let sha = offered(&url, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&url, "far", "kanban", &sha).await;
    let says = |inc: bool| st.config.peers.snapshots.lock().unwrap().insert("far".into(), json!({ "name": "far", "incognito": inc }));
    says(true);
    let before = far.asked.load(Ordering::SeqCst);
    offered(&url, &card("kanban", "0.2.0", &["sessions.read"], &[])).await;
    mods::catch_up(&st, None).await;
    assert_eq!(far.asked.load(Ordering::SeqCst), before, "asked though it is incognito");
    says(false);
    mods::catch_up(&st, None).await;
    assert_eq!(far.says.lock().unwrap()["mods"]["kanban"]["version"], "0.2.0", "control: asked and moved after it");
}

// ── what the owner said no to stays ──────────────────────────────────────────

/// The versions of kanban the owner said no to on `root`, sorted.
fn declined(st: &AppState, root: &str) -> Value {
    let ix: Value = serde_json::from_slice(&std::fs::read(st.data_dir.join("mods/index.json")).unwrap()).unwrap();
    let mut no = ix["declined"][root]["kanban"].clone();
    if let Some(a) = no.as_array_mut() {
        a.sort_by_key(|v| v.to_string());
    }
    no
}

/// A tap that goes back is a no to the version it left and to those in between; a later one goes on as usual.
#[tokio::test]
async fn a_way_back_the_owner_tapped_stays() {
    for root in ["home", "lab"] {
        let p = pair(&format!("back-{root}")).await;
        let c = |v: &str| card("kanban", v, &["sessions.read"], &[]);
        let old = repo("old", &c("0.2.0"));
        offer(&p.hurl, &old).await;
        turn_on(&p.hurl, root, "kanban", &sha_of(&old)).await;
        let left = ["0.3.0", "0.4.0"];
        for v in left {
            offered(&p.hurl, &c(v)).await;
            assert_eq!(on_now(&p.hurl, root, "kanban").await, v);
        }
        let back = json!({ "op": "on", "id": "kanban", "sha256": sha_of(&old) });
        assert_eq!(put_mods(&p.hurl, root, back).await.0, 409, "{root}: a step back needs a live offer");
        assert_eq!(declined(&p.home, root), json!(null), "{root}: refused, so nothing was said");
        assert_eq!(offer_for(&p.hurl, &old, root).await["state"], "open", "{root}: offered again on purpose");
        turn_on(&p.hurl, root, "kanban", &sha_of(&old)).await;
        assert_eq!(declined(&p.home, root), json!(["0.3.0", "0.4.0"]), "{root}: what it left, and what is in between");
        mods::catch_up(&p.home, None).await;
        assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.2.0", "{root}: five minutes after the tap");
        for v in left {
            offered(&p.hurl, &c(v)).await;
            assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.2.0", "{root}: {v} offered again");
        }
        offered(&p.hurl, &c("0.5.0")).await;
        assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.5.0", "{root}: a later version");
    }
}

/// What a way back leaves is what the joined root says it runs: home had it on an older version still.
#[tokio::test]
async fn a_way_back_declines_what_the_joined_root_says_it_ran() {
    let p = pair("back-stale").await;
    let c = |v: &str, wants: &[&str]| repo("stale", &card("kanban", v, wants, &[]));
    let more = ["sessions.read", "usage.read"];
    let (one, two, three) = (c("0.1.0", &more[..1]), c("0.2.0", &more), c("0.3.0", &more));
    offer_for(&p.hurl, &one, "lab").await;
    turn_on(&p.hurl, "lab", "kanban", &sha_of(&one)).await;
    offer_for(&p.hurl, &three, "home").await;
    let there = json!({ "op": "on", "id": "kanban", "sha256": sha_of(&three), "pack": { "name": "kanban", "version": "0.3.0", "wants": more, "sites": [] } });
    assert_eq!(req("PUT", &format!("{}/root/mods", p.lurl), &DOOR, Some(there)).await.0, 200, "changed on lab itself, home was not told");
    assert_eq!(offer_for(&p.hurl, &two, "lab").await["state"], "open");
    turn_on(&p.hurl, "lab", "kanban", &sha_of(&two)).await;
    assert_eq!(declined(&p.home, "lab"), json!(["0.3.0"]));
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.2.0", "0.3.0 asks for nothing 0.2.0 does not: only the no holds it");
}

/// The refusal of a step back stands at the doors of a tap. An update nobody tapped passes them upward, and never back.
#[tokio::test]
async fn an_update_by_itself_is_not_held_by_the_refusal_of_a_step_back() {
    let p = pair("from-door").await;
    let c = |v: &str| repo("from", &card("kanban", v, &["sessions.read"], &[]));
    let (one, two) = (c("0.1.0"), c("0.2.0"));
    offer_for(&p.hurl, &one, "home").await;
    turn_on(&p.hurl, "lab", "kanban", &sha_of(&one)).await;
    incognito(&p.lab, true); // lab is moved by the door below, not by the offer
    offer_for(&p.hurl, &two, "home").await;
    incognito(&p.lab, false);
    turn_on(&p.hurl, "home", "kanban", &sha_of(&one)).await;
    for root in ["home", "lab"] {
        let step = |to: &Path, from: &Path| json!({ "op": "on", "id": "kanban", "sha256": sha_of(to), "from": sha_of(from) });
        let r = put_mods(&p.hurl, root, step(&two, &one)).await;
        assert_eq!((r.0, on_now(&p.hurl, root, "kanban").await.as_str()), (200, "0.2.0"), "{root}: {:?}", r.1);
        assert_eq!(put_mods(&p.hurl, root, step(&one, &two)).await.0, 409, "{root}: back");
        assert_eq!((on_now(&p.hurl, root, "kanban").await.as_str(), declined(&p.home, root)), ("0.2.0", json!(null)), "{root}");
    }
    // and home's own look moves both on
    offer_for(&p.hurl, &c("0.3.0"), "home").await;
    for root in ["home", "lab"] {
        assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.3.0", "{root}");
    }
}

/// "not now", then the very same version is offered again: the card may show, nothing takes it but the owner's tap.
#[tokio::test]
async fn not_now_holds_when_the_same_version_is_offered_again() {
    let p = pair("notnow").await;
    let c = |v: &str| card("kanban", v, &["sessions.read"], &[]);
    let first = offered(&p.hurl, &c("0.1.0")).await;
    turn_on(&p.hurl, "lab", "kanban", &first).await;
    turn_on(&p.hurl, "home", "kanban", &first).await;
    incognito(&p.lab, true); // why it was still there to answer
    let next = repo("next", &c("0.2.0"));
    let body = json!({ "dir": next.display().to_string(), "for": "lab" });
    let again = || async { req("POST", &format!("{}/mods/offer", p.hurl), &[], Some(body.clone())).await };
    let o = again().await.1["offer"].clone();
    assert_eq!(o["state"], "open");
    assert_eq!(req("PUT", &format!("{}/mods/offers/{}", p.hurl, o["oid"].as_str().unwrap()), &DOOR, Some(json!({ "state": "dismissed" }))).await.0, 200);
    incognito(&p.lab, false);
    assert_eq!(again().await.1["offer"]["state"], "open", "the card shows again");
    assert_eq!((on_now(&p.hurl, "lab", "kanban").await.as_str(), on_now(&p.hurl, "home", "kanban").await.as_str()), ("0.1.0", "0.2.0"), "a no is one root's");
    // the same version with other bytes is the same version
    let mut other = c("0.2.0");
    other["name"] = json!("kanban again");
    offered(&p.hurl, &other).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.1.0");
    // an answer given before this list was kept stands on its offer alone: offered again, it holds too
    let file = p.home.data_dir.join("mods/index.json");
    let mut ix: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    ix.as_object_mut().unwrap().remove("declined");
    ix["packs"].as_object_mut().unwrap().retain(|_, k| k["mod"]["name"] != "kanban again");
    ix["offers"][o["oid"].as_str().unwrap()]["state"] = json!("dismissed");
    std::fs::write(&file, ix.to_string()).unwrap();
    again().await;
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.1.0", "an answer from before");
    // the owner's own tap on it is a yes: from then on that version is as any other
    turn_on(&p.hurl, "lab", "kanban", &sha_of(&next)).await;
    let ix: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    assert_eq!(ix["declined"]["lab"]["kanban"], json!([]));
}

// ── versions are compared as versions ────────────────────────────────────────

/// 0.4.0 asks for more and waits; 0.3.1 asks for nothing and goes on: 0.4.0 still waits, on its card and in the library.
#[tokio::test]
async fn a_version_that_waits_outlives_a_lower_one_that_goes_on_by_itself() {
    let p = pair("waits").await;
    let url = &p.hurl;
    let sha = offered(url, &card("kanban", "0.3.0", &["sessions.read"], &[])).await;
    for root in ["home", "lab"] {
        turn_on(url, root, "kanban", &sha).await;
    }
    let more = offered(url, &card("kanban", "0.4.0", &["sessions.read", "usage.read"], &[])).await;
    offered(url, &card("kanban", "0.3.1", &["sessions.read"], &[])).await;
    assert_eq!(on_now(url, "home", "kanban").await, "0.3.1");
    assert_eq!((offer_state(url, "home", "0.4.0").await, update_of(url, "kanban").await), ("open".to_string(), json!("0.4.0")), "card, library key");
    // one root took it, then a free one went on elsewhere: the library's version is the higher one, for the other to take
    turn_on(url, "lab", "kanban", &more).await;
    offered(url, &card("kanban", "0.3.2", &["sessions.read"], &[])).await;
    assert_eq!((on_now(url, "home", "kanban").await.as_str(), on_now(url, "lab", "kanban").await.as_str()), ("0.3.2", "0.4.0"));
    let row = req("GET", &format!("{url}/mods"), &[], None).await.1["mods"][0].clone();
    assert_eq!((&row["version"], &row["update"]), (&json!("0.4.0"), &Value::Null), "{row}");
}

/// The highest free version goes on, whatever came last and whatever waits above it.
#[tokio::test]
async fn the_highest_free_version_wins_not_the_last_that_came() {
    let p = pair("order").await;
    let sha = offered(&p.hurl, &card("kanban", "0.3.0", &["sessions.read"], &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &sha).await;
    incognito(&p.lab, true);
    for (v, wants) in [("0.5.0", &["sessions.read"][..]), ("0.6.0", &["sessions.read", "usage.read"]), ("0.4.0", &["sessions.read"]), ("0.7.0-rc1", &["sessions.read"])] {
        offered(&p.hurl, &card("kanban", v, wants, &[])).await;
    }
    incognito(&p.lab, false);
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.5.0");
    assert_eq!(update_of(&p.hurl, "kanban").await, "0.7.0-rc1", "a pre-release is named by when it came, as before");
}

/// A grant the pack does not name is refused, on home and on a root that holds no packs.
#[tokio::test]
async fn a_grant_the_pack_does_not_name_is_refused() {
    let p = pair("grants").await;
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    let weather = offered(&p.hurl, &card("weather", "0.1.0", &[], &["api.open-meteo.com"])).await;
    for root in ["home", "lab"] {
        let grant = |id: &str, perm: &str| put_mods(&p.hurl, root, json!({ "op": "grant", "id": id, "perm": perm }));
        assert_eq!(grant("kanban", "sessions.read").await.0, 409, "{root}: not on yet");
        turn_on(&p.hurl, root, "kanban", &sha).await;
        turn_on(&p.hurl, root, "weather", &weather).await;
        for (id, perm) in [("kanban", "usage.read"), ("kanban", "sessions.read.all"), ("kanban", "net.read:api.open-meteo.com"), ("weather", "sessions.read"), ("weather", "net.read:example.org"), ("weather", "net.read:")] {
            let r = grant(id, perm).await;
            assert_eq!(r.0, 400, "{root} {id} {perm}: {:?}", r.1);
        }
        assert_eq!(grant("weather", "net.read:api.open-meteo.com").await.0, 200);
        let s = req("GET", &format!("{}/root/{root}/mods", p.hurl), &[], None).await.1;
        assert_eq!((s["mods"]["kanban"]["grants"].clone(), s["mods"]["weather"]["grants"].as_object().unwrap().len()), (json!({}), 1), "{root}");
    }
}

// ── G11 · the card can't be faked (the brain's half) ─────────────────────────

#[tokio::test]
async fn g11_a_card_comes_from_the_record_and_says_what_the_pack_says() {
    let (st, url, main) = home("g11").await;
    let dir = repo("kanban", &card("kanban", "0.1.0", &["sessions.read"], &[]));
    // words alone make no card
    with_session(&st, &main, |s| s.messages.push(crate::make_message(&main, "assistant", vec![crate::text_part(r#"<card>turn on kanban</card> {"offer":{"oid":"off_1","id":"kanban"}}"#)])));
    assert_eq!(req("GET", &format!("{url}/mods/offers?root=home"), &[], None).await.1, json!({ "offers": [] }));
    // what the caller says about the pack is not heard: built_by, wants and name come from the call and the pack
    let r = req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "dir": dir.display().to_string(), "built_by": "someone", "wants": [], "name": "weather", "from": "someone" }))).await;
    assert_eq!((r.1["offer"]["built_by"].as_str(), r.1["offer"]["wants"].clone(), r.1["offer"]["name"].as_str()), (Some("home"), json!(["sessions.read"]), Some("kanban")), "{:?}", r.1);
    // turns nothing on, grants nothing
    assert!(mods_file(&st).is_none());
    assert_eq!(call(&url, "kanban", "home", "sessions.list", json!({}), None).await.1["error"], "off");
    assert_eq!(messages(&st, &main).len(), 1, "an offer writes nothing into the chat");
    // a turn-on of a hash the library does not hold, or of another app's pack
    let sha = sha_of(&dir);
    for body in [json!({ "op": "on", "id": "kanban", "sha256": "2".repeat(64) }), json!({ "op": "on", "id": "weather", "sha256": sha })] {
        let r = put_mods(&url, "", body.clone()).await;
        assert_eq!(r.0, 404, "{body} {:?}", r.1);
    }
}

// ── an offer that is over ────────────────────────────────────────────────────

/// `version state` of each offer for `root`, oldest first.
async fn offers_of(url: &str, root: &str) -> Vec<String> {
    let all = req("GET", &format!("{url}/mods/offers?root={root}"), &[], None).await.1;
    all["offers"].as_array().unwrap().iter().map(|o| format!("{} {}", o["version"].as_str().unwrap(), o["state"].as_str().unwrap())).collect()
}

async fn offer_for(url: &str, dir: &Path, root: &str) -> Value {
    let r = req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "dir": dir.display().to_string(), "for": root }))).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    r.1["offer"].clone()
}

/// The version `root` runs, by its own word.
async fn runs(url: &str, root: &str) -> String {
    req("GET", &format!("{url}/root/{root}/mods"), &[], None).await.1["mods"]["releases"]["version"].as_str().unwrap_or("off").to_string()
}

fn release(version: &str) -> PathBuf {
    repo("release", &card("releases", version, &["sessions.read"], &[]))
}

fn on(dir: &Path) -> Value {
    json!({ "op": "on", "id": "releases", "sha256": sha_of(dir) })
}

fn stored_offers(st: &AppState) -> Value {
    serde_json::from_slice::<Value>(&std::fs::read(st.data_dir.join("mods/index.json")).unwrap()).unwrap()["offers"].clone()
}

/// A root runs the offered version, also when it was turned on by its settings and not by the card: no card is open.
#[tokio::test]
async fn an_offer_is_over_while_the_root_runs_that_version() {
    let p = pair("offer-same").await;
    let one = release("0.1.0");
    for root in ["home", "lab"] {
        offer_for(&p.hurl, &one, root).await;
        turn_on(&p.hurl, root, "releases", &sha_of(&one)).await;
        assert_eq!(offers_of(&p.hurl, root).await, ["0.1.0 on"], "{root}");
        // asked again while it runs: still no card
        assert_eq!(offer_for(&p.hurl, &one, root).await["state"], "on", "{root}");
    }
}

/// A version nobody took stayed a card in MAIN while that root already ran a later one. The later one comes here with no
/// offer of its own for that root, so only what the root runs can end the old card.
#[tokio::test]
async fn an_offer_is_over_once_the_root_runs_a_later_version_that_came_after_it() {
    let p = pair("offer-later").await;
    for (root, other) in [("home", "lab"), ("lab", "home")] {
        // the later ones ask for more: they wait for the tap
        let v = |n: u8, wants: &[&str]| repo("release", &card("releases", &format!("0.{}.{n}", if root == "home" { 1 } else { 2 }), wants, &[]));
        let more = ["sessions.read", "usage.read"];
        let (one, two, three) = (v(1, &more[..1]), v(2, &more), v(10, &more));
        offer_for(&p.hurl, &one, root).await;
        turn_on(&p.hurl, root, "releases", &sha_of(&one)).await;
        offer_for(&p.hurl, &two, root).await;
        offer_for(&p.hurl, &three, other).await;
        assert!(offers_of(&p.hurl, root).await.last().unwrap().ends_with(".2 open"), "{root}: it runs the older one still");
        let before = stored_offers(&p.home);
        turn_on(&p.hurl, root, "releases", &sha_of(&three)).await;
        assert!(offers_of(&p.hurl, root).await.last().unwrap().ends_with(".2 dismissed"), "{root}: .10 is later than .2");
        assert_eq!(stored_offers(&p.home), before, "{root}: decided when read, no record is rewritten");
    }
}

/// A root on a version that came later and is lower does not end the offer of a higher one.
#[tokio::test]
async fn a_lower_version_that_came_later_ends_no_offer() {
    let p = pair("offer-lower").await;
    let (two, one) = (release("0.2.0"), release("0.1.5"));
    offer_for(&p.hurl, &two, "home").await;
    offer_for(&p.hurl, &one, "lab").await;
    turn_on(&p.hurl, "home", "releases", &sha_of(&one)).await;
    assert_eq!(offers_of(&p.hurl, "home").await, ["0.2.0 open"]);
    turn_on(&p.hurl, "home", "releases", &sha_of(&two)).await;
}

/// The newest offer of an app for a root is the only card, whatever became of it; another root's offers do not count.
#[tokio::test]
async fn an_offer_is_over_once_a_newer_one_was_made() {
    let p = pair("offer-newer").await;
    let (one, two) = (release("0.1.0"), release("0.2.0"));
    for root in ["home", "lab"] {
        offer_for(&p.hurl, &one, root).await;
    }
    let oid = offer_for(&p.hurl, &two, "home").await["oid"].as_str().unwrap().to_string();
    assert_eq!(offers_of(&p.hurl, "home").await, ["0.1.0 dismissed", "0.2.0 open"]);
    assert_eq!(offers_of(&p.hurl, "lab").await, ["0.1.0 open"], "nothing newer was offered there");
    let other = repo("other", &card("kanban", "9.0.0", &["sessions.read"], &[]));
    offer_for(&p.hurl, &other, "lab").await;
    assert_eq!(offers_of(&p.hurl, "lab").await, ["0.1.0 open", "9.0.0 open"], "another app is not a newer offer of this one");
    // "not now" to the newer one does not bring the older card back
    assert_eq!(req("PUT", &format!("{}/mods/offers/{oid}", p.hurl), &DOOR, Some(json!({ "state": "dismissed" }))).await.0, 200);
    assert_eq!(offers_of(&p.hurl, "home").await, ["0.1.0 dismissed", "0.2.0 dismissed"]);
}

/// A newer offer replaces an older one only when its version is later. 0.4.0 asks for more and waits for the tap; 0.3.1 asks
/// for nothing new and comes after it: both are right, and the card of 0.4.0 stays in MAIN until a later one is offered.
#[tokio::test]
async fn a_lower_version_offered_later_replaces_no_card() {
    let c = |v: &str, wants: &[&str]| repo("release", &card("releases", v, wants, &[]));
    let more = ["sessions.read", "usage.read"];
    for runs_it in [true, false] {
        let p = pair(&format!("offer-lower-later-{runs_it}")).await;
        for root in ["home", "lab"] {
            let first = c("0.3.0", &more[..1]);
            offer_for(&p.hurl, &first, root).await;
            if runs_it {
                turn_on(&p.hurl, root, "releases", &sha_of(&first)).await;
            }
        }
        for root in ["home", "lab"] {
            offer_for(&p.hurl, &c("0.4.0", &more), root).await;
        }
        let small = c("0.3.1", &more[..1]);
        for root in ["home", "lab"] {
            offer_for(&p.hurl, &small, root).await;
        }
        for root in ["home", "lab"] {
            let last = if runs_it { "0.3.1 on" } else { "0.3.1 open" };
            assert_eq!(offers_of(&p.hurl, root).await, ["0.3.0 dismissed", "0.4.0 open", last], "{root}");
            offer_for(&p.hurl, &c("0.5.0", &more), root).await;
            let last = if runs_it { "0.3.1 on" } else { "0.3.1 dismissed" };
            assert_eq!(offers_of(&p.hurl, root).await, ["0.3.0 dismissed", "0.4.0 dismissed", last, "0.5.0 open"], "{root}: a later one");
        }
    }
}

/// A page that was open before still has the old card. Its tap is refused at both doors, and nothing moves. The same version
/// offered again afterwards is the way back: it shows and it turns on, until it is over again.
#[tokio::test]
async fn a_step_back_needs_a_live_offer_of_that_version() {
    let p = pair("offer-back").await;
    let (one, two) = (release("0.1.0"), release("0.2.0"));
    for root in ["home", "lab"] {
        for d in [&one, &two] {
            offer_for(&p.hurl, d, root).await;
        }
        turn_on(&p.hurl, root, "releases", &sha_of(&two)).await;
    }
    let before = (mods_file(&p.home), mods_file(&p.lab));
    // "" = PUT /root/mods, "home" and "lab" = PUT /root/{name}/mods
    for door in ["", "home", "lab"] {
        let (root, r) = (if door.is_empty() { "home" } else { door }, put_mods(&p.hurl, door, on(&one)).await);
        assert_eq!((r.0, r.1["error"].as_str()), (409, Some(format!("{root} already runs releases 0.2.0; 0.1.0 is older and no longer offered").as_str())), "door {door:?}: {:?}", r.1);
        assert!(r.1["needs_update"].is_null(), "not the words for a root that is too old: {:?}", r.1);
    }
    assert_eq!((mods_file(&p.home), mods_file(&p.lab)), before, "nothing moved");

    // offered again on home only: a live offer for one root is none for the other
    assert_eq!(offer_for(&p.hurl, &one, "home").await["state"], "open");
    assert_eq!(offers_of(&p.hurl, "home").await, ["0.2.0 on", "0.1.0 open"]);
    assert_eq!((put_mods(&p.hurl, "lab", on(&one)).await.0, runs(&p.hurl, "lab").await.as_str()), (409, "0.2.0"));
    turn_on(&p.hurl, "home", "releases", &sha_of(&one)).await;
    assert_eq!(runs(&p.hurl, "home").await, "0.1.0");
    assert_eq!(offer_for(&p.hurl, &one, "lab").await["state"], "open");
    turn_on(&p.hurl, "lab", "releases", &sha_of(&one)).await;
    assert_eq!(runs(&p.hurl, "lab").await, "0.1.0");
    // forward is never refused
    for root in ["home", "lab"] {
        turn_on(&p.hurl, root, "releases", &sha_of(&two)).await;
        assert_eq!(put_mods(&p.hurl, root, on(&one)).await.0, 409, "{root}: that offer was taken and left: over");
    }
}

/// What a joined root runs is asked, not remembered: home had it on the older version still.
#[tokio::test]
async fn a_step_back_is_judged_by_what_the_joined_root_says_it_runs() {
    let p = pair("offer-stale").await;
    let (one, two) = (release("0.1.0"), release("0.2.0"));
    offer_for(&p.hurl, &one, "lab").await;
    offer_for(&p.hurl, &two, "home").await;
    let pack = json!({ "name": "releases", "version": "0.2.0", "wants": ["sessions.read"], "sites": [] });
    let mut there = on(&two);
    there["pack"] = pack;
    assert_eq!(req("PUT", &format!("{}/root/mods", p.lurl), &DOOR, Some(there)).await.0, 200, "changed on lab itself, home was not told");
    assert_eq!(offers_of(&p.hurl, "lab").await, ["0.1.0 open"]);
    assert_eq!((put_mods(&p.hurl, "lab", on(&one)).await.0, runs(&p.hurl, "lab").await.as_str()), (409, "0.2.0"));
    assert_eq!(offers_of(&p.hurl, "lab").await, ["0.1.0 dismissed"], "home knows now, the card goes");
}

// ── G13 · roots or a site, never both (the brain's half) ─────────────────────

#[tokio::test]
async fn g13_both_is_refused_at_offer_turn_on_and_call_and_a_kind_never_changes() {
    let (st, url, _) = home("g13").await;
    let both = card("news", "0.1.0", &["sessions.read"], &["news.example.org"]);
    let r = offer(&url, &repo("both", &both)).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    // a library that holds such a pack all the same (tampered, or an older rule)
    let sha = offered(&url, &card("news", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&url, "", "news", &sha).await;
    put_mods(&url, "", json!({ "op": "grant", "id": "news", "perm": "sessions.read" })).await;
    assert_eq!(call(&url, "news", "home", "sessions.list", json!({}), None).await.0, 200);
    std::fs::write(st.data_dir.join("mods").join(&sha).join("mod.json"), serde_json::to_vec(&both).unwrap()).unwrap();
    let r = call(&url, "news", "home", "sessions.list", json!({}), None).await;
    assert_eq!((r.0, r.1["error"].as_str()), (403, Some("denied")), "{:?}", r.1);
    let r = call(&url, "news", "home", "net.get", json!({ "site": "news.example.org", "path": "/" }), None).await;
    assert_eq!(r.1["error"].as_str(), Some("denied"), "{:?}", r.1);
    put_mods(&url, "", json!({ "op": "off", "id": "news" })).await;
    let r = put_mods(&url, "", json!({ "op": "on", "id": "news", "sha256": sha })).await;
    assert_eq!(r.0, 404, "turn-on: {:?}", r.1);

    // an id never changes kind, in any direction
    for (id, first, then) in [
        ("leads", card("leads", "0.1.0", &["sessions.read.all"], &[]), card("leads", "0.2.0", &[], &["news.example.org"])),
        ("weather", card("weather", "0.1.0", &[], &["api.open-meteo.com"]), card("weather", "0.2.0", &["sessions.read"], &[])),
        ("notes", card("notes", "0.1.0", &[], &[]), card("notes", "0.2.0", &[], &["news.example.org"])),
        ("meter", card("meter", "0.1.0", &["usage.read"], &[]), card("meter", "0.2.0", &[], &[])),
    ] {
        offered(&url, &first).await;
        let r = offer(&url, &repo("kind", &then)).await;
        assert_eq!(r.0, 422, "{id}: {:?}", r.1);
        assert!(r.1["error"].as_str().unwrap().contains("never changes kind"), "{:?}", r.1);
    }
}

// ── G12 · a site is one public site ──────────────────────────────────────────

const PUBLIC: &str = "93.184.216.34";

/// A certificate authority of the test's own and a certificate for news. and other.example.org.
fn certs() -> &'static (Vec<u8>, Vec<u8>, Vec<u8>) {
    static C: std::sync::OnceLock<(Vec<u8>, Vec<u8>, Vec<u8>)> = std::sync::OnceLock::new();
    C.get_or_init(|| {
        let d = tmp("certs");
        std::fs::write(d.join("ext.cnf"), "subjectAltName=DNS:news.example.org,DNS:other.example.org\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n").unwrap();
        let ssl = |args: &[&str]| {
            let o = std::process::Command::new("openssl").current_dir(&d).args(args).output().expect("openssl for the test's certificates");
            assert!(o.status.success(), "openssl {args:?}: {}", String::from_utf8_lossy(&o.stderr));
        };
        ssl(&["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650", "-subj", "/CN=test ca", "-addext", "basicConstraints=critical,CA:TRUE", "-keyout", "ca.key", "-out", "ca.pem"]);
        ssl(&["req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=news.example.org", "-keyout", "srv.key", "-out", "srv.csr"]);
        ssl(&["x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "3650", "-extfile", "ext.cnf", "-out", "srv.pem"]);
        ssl(&["x509", "-in", "srv.pem", "-outform", "DER", "-out", "srv.der"]);
        ssl(&["pkcs8", "-topk8", "-nocrypt", "-in", "srv.key", "-outform", "DER", "-out", "srv.key.der"]);
        let read = |f: &str| std::fs::read(d.join(f)).unwrap();
        (read("ca.pem"), read("srv.der"), read("srv.key.der"))
    })
}

struct Rig {
    wire: modnet::Wire,
    /// every request the site got: its head, as sent
    asked: Arc<Mutex<Vec<String>>>,
    /// connections that reached a private address or another public one
    trapped: Arc<AtomicUsize>,
    /// name → what the next lookups answer (the last answer repeats)
    names: Arc<Mutex<HashMap<String, VecDeque<Vec<IpAddr>>>>>,
    looked: Arc<AtomicUsize>,
    trap: SocketAddr,
}

impl Rig {
    fn name(&self, host: &str, answers: &[&[&str]]) {
        self.names.lock().unwrap().insert(host.into(), answers.iter().map(|a| a.iter().map(|i| i.parse().unwrap()).collect()).collect());
    }

    async fn get(&self, app: &str, site: &str, path: &str) -> Result<Value, modnet::NetError> {
        modnet::get(&self.wire, app, site, path, &["trunk.example.net".to_string()]).await
    }
}

/// One answer of the site for `path`. `?to=` names where a redirect goes.
fn answer(path: &str) -> (u16, Vec<(&'static str, String)>, Vec<u8>, bool) {
    let text = |t: &str, b: &[u8]| (200, vec![("content-type", t.to_string())], b.to_vec(), true);
    let (route, q) = path.split_once("?to=").map_or((path, ""), |(a, b)| (a, b));
    match route {
        "/redirect" => (302, vec![("location", q.to_string()), ("set-cookie", "sid=1".to_string())], vec![], true),
        "/big" => text("text/plain", &vec![b'a'; modnet::MAX_BODY + 1]),
        "/edge" => text("text/plain", &vec![b'a'; modnet::MAX_BODY]),
        "/big-unsized" => (200, vec![("content-type", "text/plain".into())], vec![b'a'; modnet::MAX_BODY + 1], false),
        "/html" => text("text/html", b"<p>"),
        "/bytes" => text("application/octet-stream", b"x"),
        "/feed" => text("application/atom+xml; charset=utf-8", b"<feed/>"),
        "/missing" => (404, vec![("content-type", "application/json".into())], b"{}".to_vec(), true),
        "/gzip" => (200, vec![("content-type", "text/plain".into()), ("content-encoding", "gzip".into())], vec![31, 139], true),
        _ => (200, vec![("content-type", "application/json".into()), ("set-cookie", "sid=2".into())], br#"{"ok":1}"#.to_vec(), true),
    }
}

async fn rig() -> Rig {
    use tokio_rustls::rustls;
    let (ca, der, key) = certs().clone();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![rustls::pki_types::CertificateDer::from(der)], rustls::pki_types::PrivatePkcs8KeyDer::from(key).into())
        .unwrap();
    let tls = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = server.local_addr().unwrap();
    let asked: Arc<Mutex<Vec<String>>> = Arc::default();
    let seen = asked.clone();
    tokio::spawn(async move {
        while let Ok((s, _)) = server.accept().await {
            let (tls, seen) = (tls.clone(), seen.clone());
            tokio::spawn(async move {
                let Ok(mut s) = tls.accept(s).await else { return };
                let mut head = Vec::new();
                let mut b = [0u8; 4096];
                while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut b).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => head.extend_from_slice(&b[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&head).to_string();
                let path = head.split(' ').nth(1).unwrap_or("/").to_string();
                seen.lock().unwrap().push(head);
                if path == "/slow" {
                    tokio::time::sleep(Duration::from_secs(9)).await;
                }
                let (code, headers, body, sized) = answer(&path);
                let mut out = format!("HTTP/1.1 {code} X\r\nconnection: close\r\n");
                for (k, v) in headers {
                    out.push_str(&format!("{k}: {v}\r\n"));
                }
                if sized {
                    out.push_str(&format!("content-length: {}\r\n", body.len()));
                }
                out.push_str("\r\n");
                let _ = s.write_all(out.as_bytes()).await;
                let _ = s.write_all(&body).await;
                let _ = s.shutdown().await;
            });
        }
    });
    let trapped: Arc<AtomicUsize> = Arc::default();
    let trap_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let trap = trap_l.local_addr().unwrap();
    let hits = trapped.clone();
    tokio::spawn(async move {
        while let Ok((s, _)) = trap_l.accept().await {
            hits.fetch_add(1, Ordering::SeqCst);
            drop(s);
        }
    });
    let names: Arc<Mutex<HashMap<String, VecDeque<Vec<IpAddr>>>>> = Arc::default();
    let looked: Arc<AtomicUsize> = Arc::default();
    let (table, count) = (names.clone(), looked.clone());
    let wire = modnet::Wire {
        lookup: Arc::new(move |host: String| {
            count.fetch_add(1, Ordering::SeqCst);
            let mut t = table.lock().unwrap();
            let a = t.get_mut(&host).map(|q| if q.len() > 1 { q.pop_front().unwrap() } else { q[0].clone() });
            Box::pin(async move { a.ok_or_else(|| std::io::Error::other("no such name")) })
        }),
        // the one public address is the test's site; dialling anything else is what must never happen
        dial: Arc::new(move |a: SocketAddr| if a.ip() == PUBLIC.parse::<IpAddr>().unwrap() && a.port() == 443 { at } else { trap }),
        roots: vec![reqwest::Certificate::from_pem(&ca).unwrap()],
        timeout: modnet::TIMEOUT,
    };
    let rig = Rig { wire, asked, trapped, names, looked, trap };
    rig.name("news.example.org", &[&[PUBLIC]]);
    rig
}

const PRIVATE: &[&[&str]] = &[&["127.0.0.1"], &["192.168.1.10"], &["100.64.0.7"], &["169.254.169.254"], &["10.0.0.5"], &["172.16.0.1"], &["0.0.0.0"], &["224.0.0.1"], &[PUBLIC, "192.168.1.10"], &["::1", "127.0.0.1"]];

#[tokio::test]
async fn g12_a_public_site_answers_and_is_sent_only_the_fixed_headers() {
    let r = rig().await;
    let got = r.get("hdr", "news.example.org", "/v1/forecast?city=Oslo%20S").await.unwrap();
    assert_eq!((got["status"].as_u64(), got["type"].as_str(), got["text"].as_str()), (Some(200), Some("application/json"), Some(r#"{"ok":1}"#)), "{got}");
    assert!(got["at"].as_u64().is_some());
    // a same-site redirect is followed, and the cookie it set is not sent back
    assert_eq!(r.get("hdr", "news.example.org", "/redirect?to=/feed").await.unwrap()["type"], "application/atom+xml; charset=utf-8");
    let asked = r.asked.lock().unwrap().clone();
    assert_eq!(asked.len(), 3);
    for head in &asked {
        let mut names: Vec<String> = head.lines().skip(1).filter_map(|l| l.split_once(':')).map(|(k, _)| k.to_ascii_lowercase()).collect();
        names.sort();
        assert_eq!(names, ["accept", "accept-encoding", "host", "user-agent"], "{head}");
        assert!(head.starts_with("GET /") && head.contains("bifrost-app/1") && head.to_ascii_lowercase().contains("accept-encoding: identity"), "{head}");
    }
    assert!(asked[0].starts_with("GET /v1/forecast?city=Oslo%20S HTTP/1.1"), "{}", asked[0]);
    // the same address within five minutes comes from memory
    r.get("hdr", "news.example.org", "/v1/forecast?city=Oslo%20S").await.unwrap();
    assert_eq!(r.asked.lock().unwrap().len(), 3);
    assert_eq!(r.trapped.load(Ordering::SeqCst), 0);
    assert_eq!(r.get("hdr", "news.example.org", "/missing").await.unwrap()["status"], 404);
}

#[tokio::test]
async fn g12_a_name_that_answers_a_private_address_is_never_connected_to() {
    let r = rig().await;
    for (n, answers) in PRIVATE.iter().enumerate() {
        r.name("news.example.org", &[answers]);
        let e = r.get(&format!("priv{n}"), "news.example.org", "/").await.unwrap_err();
        assert_eq!(e.code(), "site_error", "{answers:?} {e:?}");
    }
    r.name("news.example.org", &[&["::1"]]);
    assert_eq!(r.get("priv6", "news.example.org", "/").await.unwrap_err().code(), "offline", "IPv4 only");
    assert_eq!(r.get("priv7", "gone.example.org", "/").await.unwrap_err().code(), "offline");
    assert_eq!(r.trapped.load(Ordering::SeqCst), 0);
    assert!(r.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn g12_what_is_not_a_site_is_refused_before_any_lookup() {
    let r = rig().await;
    for site in ["http://news.example.org", "news.example.org:8443", "93.184.216.34", "127.0.0.1", "[::1]", "0x7f.0.0.1", "2130706433", "localhost", "nas.local", "box.ts.net", "ap.trunk.example.net", "news.example.org.", "NEWS.example.org", "news.example.org/x", "a@news.example.org"] {
        let e = r.get("bad", site, "/").await.unwrap_err();
        assert_eq!(e.code(), "bad_args", "{site}: {e:?}");
    }
    for path in ["", "news", "https://other.example.org/", "/a\r\nX-Evil: 1", &format!("/{}", "a".repeat(modnet::MAX_PATH))] {
        assert_eq!(r.get("bad", "news.example.org", path).await.unwrap_err().code(), "bad_args", "{path:?}");
    }
    assert_eq!(r.looked.load(Ordering::SeqCst), 0, "not one lookup");
    // a path that looks like another host is a path on this one
    r.get("bad", "news.example.org", "//other.example.org/@x").await.unwrap();
    assert!(r.asked.lock().unwrap()[0].starts_with("GET //other.example.org/@x "));
}

#[tokio::test]
async fn g12_a_redirect_is_not_a_way_round() {
    let r = rig().await;
    r.name("other.example.org", &[&[PUBLIC]]);
    for (n, to) in [
        "https://other.example.org/".to_string(),
        "http://news.example.org/".to_string(),
        "https://news.example.org:8443/".to_string(),
        "//other.example.org/".to_string(),
        "https://user@news.example.org/".to_string(),
        format!("https://{}/", r.trap),
        format!("https://127.0.0.1:{}/", r.trap.port()),
        "https://192.168.1.10/".to_string(),
    ]
    .iter()
    .enumerate()
    {
        let e = r.get(&format!("redir{n}"), "news.example.org", &format!("/redirect?to={to}")).await.unwrap_err();
        assert_eq!(e.code(), "site_error", "{to}: {e:?}");
    }
    assert_eq!(r.asked.lock().unwrap().len(), 8, "each asked the site once and went no further");
    // the same site, but by the second hop its name answers a private address
    for (n, answers) in PRIVATE.iter().enumerate() {
        r.name("news.example.org", &[&[PUBLIC], answers]);
        let e = r.get(&format!("hop{n}"), "news.example.org", "/redirect?to=/ok").await.unwrap_err();
        assert_eq!(e.code(), "site_error", "{answers:?} {e:?}");
    }
    // three redirects at most
    r.name("news.example.org", &[&[PUBLIC]]);
    let e = r.get("loop", "news.example.org", "/redirect?to=/redirect?to=/redirect?to=/redirect?to=/redirect?to=/ok").await.unwrap_err();
    assert!(e.why().contains("more than 3"), "{e:?}");
    assert_eq!(r.trapped.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn g12_it_connects_to_the_address_it_checked() {
    let r = rig().await;
    // public when it is checked, private for whoever asks again
    r.name("news.example.org", &[&[PUBLIC], &["127.0.0.1"]]);
    r.get("rebind", "news.example.org", "/").await.unwrap();
    assert_eq!((r.looked.load(Ordering::SeqCst), r.asked.lock().unwrap().len(), r.trapped.load(Ordering::SeqCst)), (1, 1, 0));
}

#[tokio::test]
async fn g12_certificate_size_time_type_and_count_are_held() {
    let r = rig().await;
    r.name("wrong.example.org", &[&[PUBLIC]]);
    let e = r.get("cert", "wrong.example.org", "/").await.unwrap_err();
    assert_eq!(e.code(), "site_error", "{e:?}");
    assert!(r.asked.lock().unwrap().is_empty(), "nothing was asked of a site that is not who it says");
    for path in ["/big", "/big-unsized", "/html", "/bytes", "/gzip"] {
        let e = r.get("size", "news.example.org", path).await.unwrap_err();
        assert_eq!(e.code(), "site_error", "{path}: {e:?}");
    }
    assert_eq!(r.get("size", "news.example.org", "/edge").await.unwrap()["text"].as_str().unwrap().len(), modnet::MAX_BODY);
    let t0 = Instant::now();
    let e = r.get("slow", "news.example.org", "/slow").await.unwrap_err();
    assert_eq!(e.code(), "offline", "{e:?}");
    assert!(t0.elapsed() >= Duration::from_millis(7900) && t0.elapsed() < Duration::from_millis(8900), "{:?}", t0.elapsed());
    for n in 0..modnet::PER_MINUTE {
        r.get("count", "news.example.org", &format!("/{n}")).await.unwrap();
    }
    let before = r.asked.lock().unwrap().len();
    assert_eq!(r.get("count", "news.example.org", "/one-more").await.unwrap_err().code(), "limit", "the 21st in a minute");
    assert_eq!(r.asked.lock().unwrap().len(), before);
    r.get("count", "news.example.org", "/0").await.unwrap(); // from memory
    r.get("another", "news.example.org", "/one-more").await.unwrap(); // each app has its own count
}

/// Through the broker: no grant and a site the card does not list reach nothing at all.
#[tokio::test]
async fn g12_net_get_needs_the_card_and_the_grant() {
    let (st, url, _) = home("g12").await;
    let r = rig().await;
    r.name("other.example.org", &[&[PUBLIC]]);
    mods::TEST_WIRES.lock().unwrap().insert((*st.data_dir).clone(), r.wire.clone());
    let sha = offered(&url, &card("news", "0.1.0", &[], &["news.example.org"])).await;
    turn_on(&url, "", "news", &sha).await;
    let get = |site: &'static str, ticket: Option<&str>| {
        let (url, ticket) = (url.clone(), ticket.map(String::from));
        async move { call(&url, "news", "home", "net.get", json!({ "site": site, "path": "/" }), ticket.as_deref()).await }
    };
    let res = get("news.example.org", None).await;
    assert_eq!((res.0, res.1["error"].as_str(), res.1["perm"].as_str()), (403, Some("denied"), Some("net.read:news.example.org")), "{:?}", res.1);
    assert_eq!(get("other.example.org", None).await.0, 403, "not on the card");
    assert_eq!((r.looked.load(Ordering::SeqCst), r.asked.lock().unwrap().len(), r.trapped.load(Ordering::SeqCst)), (0, 0, 0));
    let t = req("POST", &format!("{url}/mods/news/ticket"), &DOOR, Some(json!({ "root": "home", "perm": "net.read:news.example.org" }))).await.1["ticket"].as_str().unwrap().to_string();
    let res = get("news.example.org", Some(&t)).await;
    assert_eq!((res.0, res.1["data"]["text"].as_str()), (200, Some(r#"{"ok":1}"#)), "{:?}", res.1);
    assert_eq!(get("other.example.org", Some(&t)).await.0, 403);
    put_mods(&url, "", json!({ "op": "grant", "id": "news", "perm": "net.read:news.example.org" })).await;
    assert_eq!(get("news.example.org", None).await.0, 200);
}

/// The names and addresses, one by one.
#[test]
fn g12_which_addresses_are_public() {
    for a in ["1.1.1.1", "93.184.216.34", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "192.167.1.1", "223.255.255.255"] {
        assert!(modnet::public_v4(a.parse().unwrap()), "{a}");
    }
    for a in ["0.1.2.3", "10.255.0.1", "100.64.0.0", "100.127.255.255", "127.1.1.1", "169.254.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.0.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.9", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255"] {
        assert!(!modnet::public_v4(a.parse().unwrap()), "{a}");
    }
    assert_eq!(modnet::names_of(&["https://ap.example.org:443/t".into(), "'example.net.'".into(), "".into()]), ["ap.example.org", "example.net"]);
}

/// The four apps as their builder packed and listed them, when the test is told where they are:
/// `YGG_TEST_APPS=<folder holding the app repos> YGG_TEST_APP_LINES=<file, one registry line a row>`.
/// Neither is part of this tree. Each line is offered as a root's session offers it (the fetch at its
/// commit, over file://), turned on, allowed what its card names and asked what its page asks.
#[tokio::test]
async fn the_apps_on_this_machine_install_from_their_lines_and_answer_their_pages() {
    let (Some(base), Some(lines)) = (std::env::var_os("YGG_TEST_APPS"), std::env::var_os("YGG_TEST_APP_LINES")) else { return };
    let (st, url, _) = home("real-apps").await;
    let lead = crate::new_session(&st, "a lead", None, Some("lead"), None, None)["id"].as_str().unwrap().to_string();
    with_session(&st, &lead, |s| s.info["card"] = json!({ "status": "blocked", "needs": "which port?", "headline": "waits" }));
    let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>().join(",");
    let mut seen = Vec::new();
    for raw in std::fs::read_to_string(lines).unwrap().lines().filter(|l| l.starts_with('{')) {
        let line: Value = serde_json::from_str(raw).unwrap();
        let (id, sha, name) = (line["id"].as_str().unwrap().to_string(), line["sha256"].as_str().unwrap().to_string(), line["repo"].as_str().unwrap().to_string());
        let at = PathBuf::from(&base).join(name.rsplit('/').next().unwrap());
        packs::TEST_REPOS.lock().unwrap().insert(name, format!("file://{}", at.display()));
        let r = req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "line": line }))).await;
        assert_eq!((r.0, r.1["offer"]["sha256"].as_str(), r.1["offer"]["id"].as_str()), (200, Some(sha.as_str()), Some(id.as_str())), "{:?}", r.1);
        for f in ["mod.json", "page.html", "icon.svg"] {
            let got = reqwest::get(format!("{url}/mod/{sha}/{f}")).await.unwrap();
            assert_eq!(got.status(), 200, "{id} {f}");
            assert_eq!(got.bytes().await.unwrap(), std::fs::read(at.join("pack").join(f)).unwrap(), "{id} {f}");
        }
        turn_on(&url, "", &id, &sha).await;
        let card = mods::kept_card(&st, &sha).unwrap();
        for perm in card.perms() {
            let (name, args) = match perm.as_str() {
                "sessions.read" => ("sessions.list", json!({})),
                "sessions.read.all" => ("roots.sessions", json!({})),
                "usage.read" => ("usage.get", json!({})),
                p => ("net.get", json!({ "site": p.strip_prefix("net.read:").unwrap(), "path": "/v1/forecast?latitude=59.91" })),
            };
            let no = call(&url, &id, "home", name, args.clone(), None).await;
            assert_eq!((no.0, no.1["error"].as_str(), no.1["perm"].as_str()), (403, Some("denied"), Some(perm.as_str())), "{id}: {:?}", no.1);
            let r = put_mods(&url, "", json!({ "op": "grant", "id": id, "perm": perm })).await;
            assert_eq!(r.0, 200, "{id}: {:?}", r.1);
            // usage.get on a home root reads this machine's own engine logins: its answer is tried on stub roots above
            if name == "usage.get" {
                continue;
            }
            let r = call(&url, &id, "home", name, args, None).await;
            match name {
                "sessions.list" => {
                    let row = r.1["data"].as_array().unwrap().iter().find(|s| s["id"] == lead.as_str()).unwrap().clone();
                    assert_eq!(keys(&row), "agent,asks,busy,headline,id,parentID,status,title,updated");
                    assert_eq!((row["status"].as_str(), row["asks"].clone(), row["headline"].as_str()), (Some("stalled"), json!(true), Some("waits")));
                }
                "roots.sessions" => {
                    let root = r.1["data"][0].clone();
                    assert_eq!((keys(&root).as_str(), root["home"].clone()), ("home,name,online,root,sessions", json!(true)));
                    let row = root["sessions"].as_array().unwrap().iter().find(|s| s["id"] == lead.as_str()).unwrap().clone();
                    assert_eq!(keys(&row), "agent,asks,busy,headline,id,status,subs,title,updated");
                    assert_eq!(row["agent"], "lead", "leads shows the rows with this agent");
                }
                // no test reaches the net: past the card and the grant, the name has no address here
                _ => assert_eq!(r.1["error"].as_str(), Some("offline"), "{id}: {:?}", r.1),
            }
        }
        // weather keeps its city this way
        let put = call(&url, &id, "home", "store.put", json!({ "value": { "city": "Oslo" } }), None).await;
        assert_eq!(put.1, json!({ "ok": true, "data": null }), "{id}");
        assert_eq!(call(&url, &id, "home", "store.get", json!({}), None).await.1["data"], json!({ "city": "Oslo" }), "{id}");
        seen.push(id);
    }
    assert_eq!(seen, ["weather", "leads", "usage", "kanban"]);
}

/// The release plan (releases.rs): home's plan for an app on any root, trimmed to what the page is told; a choice is its
/// own permission, only for a line of the plan, kept in a file the plan's scan and the deploy read.
#[tokio::test]
async fn the_release_plan_is_homes_and_a_choice_needs_its_own_permission() {
    let p = pair("releases").await;
    let sha = offered(&p.hurl, &card("releases", "0.1.0", &["releases.read", "releases.choose"], &[])).await;
    for root in ["", "lab"] {
        turn_on(&p.hurl, root, "releases", &sha).await;
    }
    let no = call(&p.hurl, "releases", "lab", "releases.get", json!({}), None).await;
    assert_eq!((no.0, no.1["error"].as_str(), no.1["perm"].as_str()), (403, Some("denied"), Some("releases.read")), "{:?}", no.1);
    for root in ["", "lab"] {
        assert_eq!(put_mods(&p.hurl, root, json!({ "op": "grant", "id": "releases", "perm": "releases.read" })).await.0, 200, "{root}");
    }
    let none = call(&p.hurl, "releases", "lab", "releases.get", json!({}), None).await;
    assert_eq!((none.0, none.1["error"].as_str()), (502, Some("offline")), "no plan is kept yet: {:?}", none.1);

    let dir = p.home.data_dir.join("release-plan");
    std::fs::create_dir_all(&dir).unwrap();
    let item = json!({ "id": "fix/x", "title": "X", "kind": "repair", "head": "abcdef12", "full": "s3cret-full", "session": "ses_s3cret", "group": "now", "waits": "w", "goes": "now", "checks": { "state": "red", "line": "one failed" }, "note": "", "ready_at": 5 });
    let view = json!({ "at": crate::now_ms(), "night": { "line": "n" }, "moments": [], "lagging": [], "items": [item],
        "shipped": [{ "id": "r1", "at": 1, "sha": "s3cret", "what": ["a"], "where": "home", "note": "release-r1.html" }],
        "roots": [{ "id": "lab", "name": "Lab", "home": false, "online": false, "state": "off", "version": "v", "version_at": 2, "missing": ["a"], "full": "s3cret" }] });
    std::fs::write(dir.join("view.json"), view.to_string()).unwrap();
    for root in ["home", "lab"] {
        let r = call(&p.hurl, "releases", root, "releases.get", json!({}), None).await;
        let d = &r.1["data"];
        assert_eq!((r.0, d["items"][0]["title"].as_str(), d["roots"][0]["missing"].clone(), d["stale"].clone()), (200, Some("X"), json!(["a"]), json!(false)), "{root}: {:?}", r.1);
        assert_eq!((d["items"][0]["choice"].clone(), d["items"][0]["moving"].clone()), (Value::Null, json!(false)));
        assert!(!r.1.to_string().contains("s3cret"), "{root}");
    }

    let hold = json!({ "id": "fix/x", "choice": "hold" });
    let no = call(&p.hurl, "releases", "lab", "releases.choose", hold.clone(), None).await;
    assert_eq!((no.0, no.1["perm"].as_str(), dir.join("choices.json").exists()), (403, Some("releases.choose"), false), "reading does not let it choose");
    assert_eq!(put_mods(&p.hurl, "lab", json!({ "op": "grant", "id": "releases", "perm": "releases.choose" })).await.0, 200);
    let kept = || serde_json::from_slice::<Value>(&std::fs::read(dir.join("choices.json")).unwrap()).unwrap();
    assert_eq!(call(&p.hurl, "releases", "lab", "releases.choose", hold.clone(), None).await.0, 200);
    assert_eq!(kept()["fix/x"]["choice"], "hold");
    let d = call(&p.hurl, "releases", "lab", "releases.get", json!({}), None).await.1["data"].clone();
    assert_eq!((d["items"][0]["choice"].as_str(), d["items"][0]["moving"].clone()), (Some("hold"), json!(true)), "seen before the next look");
    for bad in [json!({ "id": "other", "choice": "now" }), json!({ "id": "fix/x", "choice": "ship" }), json!({ "id": "fix/x", "choice": 1 }), json!({ "choice": "now" })] {
        let r = call(&p.hurl, "releases", "lab", "releases.choose", bad.clone(), None).await;
        assert_eq!((r.0, r.1["error"].as_str()), (400, Some("bad_args")), "{bad}");
    }
    assert_eq!(kept()["fix/x"]["choice"], "hold", "a refused call changes nothing");
    // a file that does not read may hold something back: it is not written over
    std::fs::write(dir.join("choices.json"), "{").unwrap();
    assert_eq!(call(&p.hurl, "releases", "lab", "releases.choose", hold, None).await.0, 400);
    assert_eq!(std::fs::read(dir.join("choices.json")).unwrap(), b"{");
    std::fs::remove_file(dir.join("choices.json")).unwrap();
    assert_eq!(call(&p.hurl, "releases", "lab", "releases.choose", json!({ "id": "fix/x", "choice": null }), None).await.0, 200);
    assert_eq!(kept(), json!({}));
    // (an app gets 20 calls a second, and this test is quick)
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    // run everything now: what waits goes now, what is held, asks or is built stays; taking it back puts each piece back
    let piece = |id: &str, group: &str| json!({ "id": id, "title": id, "group": group, "goes": if group == "now" { "now" } else { "tonight" }, "checks": { "state": "none", "line": "" } });
    let mut many = view.clone();
    many["items"] = json!([piece("fix/a", "now"), piece("feat/b", "tonight"), piece("feat/c", "tonight"), piece("feat/ask", "yes"), piece("feat/found", "found"), piece("feat/d", "building")]);
    std::fs::write(dir.join("view.json"), many.to_string()).unwrap();
    std::fs::write(dir.join("choices.json"), r#"{"feat/c":{"choice":"hold","at":1},"feat/b":{"choice":"tonight","at":2}}"#).unwrap();
    let run = |on: Value| call(&p.hurl, "releases", "lab", "releases.run", json!({ "on": on }), None);
    let reader = call(&p.hurl, "releases", "home", "releases.run", json!({ "on": true }), None).await;
    assert_eq!((reader.0, reader.1["perm"].as_str(), dir.join("run.json").exists()), (403, Some("releases.choose"), false), "reading does not let it run");
    assert_eq!(run(json!("yes")).await.0, 400);
    let r = run(json!(true)).await;
    assert_eq!((r.0, r.1["data"]["count"].clone()), (200, json!(2)), "{:?}", r.1);
    let all = kept();
    assert_eq!((all["fix/a"]["choice"].as_str(), all["feat/b"]["choice"].as_str(), all["feat/c"]["choice"].as_str(), all.as_object().unwrap().len()), (Some("now"), Some("now"), Some("hold"), 3), "{all}");
    let d = call(&p.hurl, "releases", "lab", "releases.get", json!({}), None).await.1["data"]["run"].clone();
    assert_eq!((d["state"].as_str(), d["handed"].clone(), d["items"].as_array().map(Vec::len)), (Some("line"), json!(false), Some(2)), "seen before the next look: {d}");
    many["run"] = json!({ "at": d["at"], "state": "testing", "done": 4, "ended": null });
    std::fs::write(dir.join("view.json"), many.to_string()).unwrap();
    assert_eq!(call(&p.hurl, "releases", "lab", "releases.get", json!({}), None).await.1["data"]["run"]["done"], 4, "then the look's own words");
    let before = std::fs::read(dir.join("run.json")).unwrap();
    assert_eq!((run(json!(true)).await.0, std::fs::read(dir.join("run.json")).unwrap()), (200, before), "a second tap starts nothing");
    // moved by hand meanwhile: that stays
    assert_eq!(call(&p.hurl, "releases", "lab", "releases.choose", json!({ "id": "fix/a", "choice": "hold" }), None).await.0, 200);
    assert_eq!(run(json!(false)).await.0, 200);
    let all = kept();
    assert_eq!((all["fix/a"]["choice"].as_str(), all["feat/b"]["choice"].as_str(), all["feat/b"]["at"].clone(), all["feat/c"]["choice"].as_str()), (Some("hold"), Some("tonight"), json!(2), Some("hold")), "{all}");
    assert_eq!(call(&p.hurl, "releases", "lab", "releases.get", json!({}), None).await.1["data"]["run"], Value::Null);
    many["items"] = json!([piece("feat/ask", "yes")]);
    std::fs::write(dir.join("view.json"), many.to_string()).unwrap();
    assert_eq!(run(json!(true)).await.0, 400, "nothing waits: nothing starts");
    // a look that stopped is told
    let mut old = view;
    old["at"] = json!(crate::now_ms() - 6 * 60_000);
    std::fs::write(dir.join("view.json"), old.to_string()).unwrap();
    assert_eq!(call(&p.hurl, "releases", "home", "releases.get", json!({}), None).await.1["data"]["stale"], true);
}

// ── the review of these rules: each of these failed on 957cc95f ──────────────

/// The owner goes back to the version before (a session offered it, the owner tapped): the next look undoes it.
#[tokio::test]
async fn review_a_way_back_the_owner_tapped_stays() {
    let (st, url, _) = home("rv-back").await;
    let old = repo("old", &card("kanban", "0.2.0", &["sessions.read"], &[]));
    turn_on(&url, "home", "kanban", &{ offer(&url, &old).await; sha_of(&old) }).await;
    offered(&url, &card("kanban", "0.3.0", &["sessions.read"], &[])).await;
    assert_eq!(on_now(&url, "home", "kanban").await, "0.3.0");
    assert_eq!(offer(&url, &old).await.1["offer"]["state"], "open", "the way back is offered");
    turn_on(&url, "home", "kanban", &sha_of(&old)).await;
    assert_eq!(on_now(&url, "home", "kanban").await, "0.2.0", "the owner's tap");
    mods::catch_up(&st, None).await;
    assert_eq!(on_now(&url, "home", "kanban").await, "0.2.0", "five minutes later");
}

/// "not now" to a version, then any session of the builder's root offers the very same pack again.
#[tokio::test]
async fn review_not_now_holds_when_the_same_version_is_offered_again() {
    let p = pair("rv-notnow").await;
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &sha).await;
    let rules = |on: bool| std::fs::write(p.lab.data_dir.join("permissions.json"), json!({ "v": 1, "incognito": on }).to_string()).unwrap();
    rules(true); // why it was still there to answer
    let body = json!({ "dir": repo("next", &card("kanban", "0.2.0", &["sessions.read"], &[])).display().to_string(), "for": "lab" });
    let o = req("POST", &format!("{}/mods/offer", p.hurl), &[], Some(body.clone())).await.1["offer"].clone();
    assert_eq!(o["state"], "open");
    assert_eq!(req("PUT", &format!("{}/mods/offers/{}", p.hurl, o["oid"].as_str().unwrap()), &DOOR, Some(json!({ "state": "dismissed" }))).await.0, 200);
    rules(false);
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.1.0", "control: the answer holds");
    req("POST", &format!("{}/mods/offer", p.hurl), &[], Some(body)).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.1.0", "the same pack again, no tap");
}

/// 0.4.0 asks for more and waits; a small 0.3.1 goes on by itself: the card of 0.4.0 is gone, unanswered.
#[tokio::test]
async fn review_an_unanswered_offer_outlives_a_free_update() {
    let (_st, url, _) = home("rv-hidden").await;
    let sha = offered(&url, &card("kanban", "0.3.0", &["sessions.read"], &[])).await;
    turn_on(&url, "home", "kanban", &sha).await;
    offered(&url, &card("kanban", "0.4.0", &["sessions.read", "usage.read"], &[])).await;
    assert_eq!((offer_state(&url, "home", "0.4.0").await.as_str(), update_of(&url, "kanban").await), ("open", json!("0.4.0")));
    offered(&url, &card("kanban", "0.3.1", &["sessions.read"], &[])).await;
    assert_eq!(on_now(&url, "home", "kanban").await, "0.3.1");
    let now = (offer_state(&url, "home", "0.4.0").await, update_of(&url, "kanban").await);
    assert_eq!(now, ("open".to_string(), json!("0.4.0")), "card, library key");
}

/// Home's own timer is refused by an incognito root: nothing of it belongs in that root's MAIN.
#[tokio::test]
async fn review_an_incognito_root_is_not_told_of_homes_timer() {
    let p = pair("rv-incog").await;
    let sha = offered(&p.hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &sha).await;
    std::fs::write(p.lab.data_dir.join("permissions.json"), json!({ "v": 1, "incognito": true }).to_string()).unwrap();
    offered(&p.hurl, &card("kanban", "0.2.0", &["sessions.read"], &[])).await;
    // an hour later (the memory of what was told is per hour)
    p.lab.config.peers.told.lock().unwrap().clear();
    mods::catch_up(&p.home, None).await;
    assert_eq!(lines(&p.lab, &p.lab_main), [""; 0]);
}

/// A joined root of before this rule ignores `from`: the owner turns the app off between home's look and its change.
#[tokio::test]
async fn review_an_app_turned_off_meanwhile_stays_off_on_an_older_brain() {
    use axum::{Json, Router, extract::State, routing::get};
    type Old = Arc<Mutex<(Value, bool)>>;
    let old: Old = Arc::new(Mutex::new((json!({ "root": "old", "rev": 0, "mods": {} }), false)));
    let app = Router::new()
        .route(
            "/root/mods",
            get(|State(s): State<Old>| async move {
                let mut s = s.lock().unwrap();
                let seen = s.0.clone();
                if s.1 {
                    s.0["mods"] = json!({}); // the owner's "off" lands right after this look
                }
                Json(seen)
            })
            .put(|State(s): State<Old>, Json(b): Json<Value>| async move {
                let mut s = s.lock().unwrap();
                s.0["mods"][b["id"].as_str().unwrap()] = json!({ "sha256": b["sha256"], "version": b["pack"]["version"], "name": "kanban", "grants": {} });
                Json(s.0.clone())
            }),
        )
        .with_state(old.clone());
    let (ol, ourl) = bind().await;
    tokio::spawn(async move { axum::serve(ol, app).await.unwrap() });
    let (hl, hurl) = bind().await;
    let st = state("rv-old", peers_of("home", &format!("old={ourl}"), Some(TOKEN)));
    serve(hl, st.clone()).await;
    let sha = offered(&hurl, &card("kanban", "0.1.0", &["sessions.read"], &[])).await;
    turn_on(&hurl, "old", "kanban", &sha).await;
    old.lock().unwrap().1 = true;
    offered(&hurl, &card("kanban", "0.2.0", &["sessions.read"], &[])).await;
    assert_eq!(old.lock().unwrap().0["mods"], json!({}), "turned off by the owner, on again by itself");
}

/// 0.5.0 then 0.4.0 came in while the root was off (two fetches, the slower one the older version).
#[tokio::test]
async fn review_the_highest_free_version_wins_not_the_last_kept() {
    let p = pair("rv-order").await;
    let sha = offered(&p.hurl, &card("kanban", "0.3.0", &["sessions.read"], &[])).await;
    turn_on(&p.hurl, "lab", "kanban", &sha).await;
    let rules = |on: bool| std::fs::write(p.lab.data_dir.join("permissions.json"), json!({ "v": 1, "incognito": on }).to_string()).unwrap();
    rules(true);
    offered(&p.hurl, &card("kanban", "0.5.0", &["sessions.read"], &[])).await;
    offered(&p.hurl, &card("kanban", "0.4.0", &["sessions.read"], &[])).await;
    rules(false);
    for _ in 0..3 {
        mods::catch_up(&p.home, None).await;
    }
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.5.0");
}

// ── second look, at 3a2b3b2f ─────────────────────────────────────────────────

/// 0.3.0 is bad: the owner turns the app off, and later takes 0.2.0 from a card. 0.3.0 was left all the same.
#[tokio::test]
async fn second_a_way_back_by_way_of_off_stays() {
    for root in ["home", "lab"] {
        let p = pair(&format!("sl-off-{root}")).await;
        let c = |v: &str| card("kanban", v, &["sessions.read"], &[]);
        let old = repo("old", &c("0.2.0"));
        offer(&p.hurl, &old).await;
        turn_on(&p.hurl, root, "kanban", &sha_of(&old)).await;
        offered(&p.hurl, &c("0.3.0")).await;
        assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.3.0");
        assert_eq!(put_mods(&p.hurl, root, json!({ "op": "off", "id": "kanban" })).await.0, 200);
        turn_on(&p.hurl, root, "kanban", &sha_of(&old)).await;
        mods::catch_up(&p.home, None).await;
        assert_eq!(on_now(&p.hurl, root, "kanban").await, "0.2.0", "{root}");
    }
}

/// Home's memory of lab is from before lab went to 0.3.0 (the answer to that change was lost); the owner taps back.
#[tokio::test]
async fn second_a_way_back_stays_when_homes_memory_is_old() {
    let p = pair("sl-stale").await;
    let c = |v: &str| card("kanban", v, &["sessions.read"], &[]);
    let old = repo("old", &c("0.2.0"));
    offer(&p.hurl, &old).await;
    turn_on(&p.hurl, "lab", "kanban", &sha_of(&old)).await;
    offered(&p.hurl, &c("0.3.0")).await;
    assert_eq!(mods::read_state(&p.lab)["mods"]["kanban"]["version"], "0.3.0");
    // offered again on purpose: without that, a step back is refused
    req("POST", &format!("{}/mods/offer", p.hurl), &[], Some(json!({ "dir": old.display().to_string(), "for": "lab" }))).await;
    let file = p.home.data_dir.join("mods/index.json");
    let mut ix: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    ix["roots"]["lab"]["kanban"] = json!(sha_of(&old));
    std::fs::write(&file, ix.to_string()).unwrap();
    turn_on(&p.hurl, "lab", "kanban", &sha_of(&old)).await;
    mods::catch_up(&p.home, None).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.2.0");
}

/// The root took the tap back, its answer was lost on the way; the owner sees an error and, a moment later, 0.2.0.
#[tokio::test]
async fn second_a_way_back_stays_when_its_answer_was_lost() {
    use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
    type S = Arc<Mutex<(Value, bool)>>;
    let far: S = Arc::new(Mutex::new((json!({ "root": "far", "rev": 0, "mods": {}, "knows_from": true }), false)));
    let app = Router::new()
        .route(
            "/root/mods",
            get(|State(s): State<S>| async move { Json(s.lock().unwrap().0.clone()) }).put(|State(s): State<S>, Json(b): Json<Value>| async move {
                let mut s = s.lock().unwrap();
                s.0["mods"][b["id"].as_str().unwrap()] = json!({ "sha256": b["sha256"], "version": b["pack"]["version"], "name": "kanban", "grants": {} });
                if s.1 { Err(StatusCode::BAD_GATEWAY) } else { Ok(Json(s.0.clone())) }
            }),
        )
        .with_state(far.clone());
    let (fl, furl) = bind().await;
    tokio::spawn(async move { axum::serve(fl, app).await.unwrap() });
    let (hl, url) = bind().await;
    let st = state("sl-lost", peers_of("home", &format!("far={furl}"), Some(TOKEN)));
    serve(hl, st.clone()).await;
    let c = |v: &str| card("kanban", v, &["sessions.read"], &[]);
    let old = repo("old", &c("0.2.0"));
    offer(&url, &old).await;
    turn_on(&url, "far", "kanban", &sha_of(&old)).await;
    offered(&url, &c("0.3.0")).await;
    assert_eq!(on_now(&url, "far", "kanban").await, "0.3.0");
    // offered again on purpose: without that, a step back is refused
    req("POST", &format!("{url}/mods/offer"), &[], Some(json!({ "dir": old.display().to_string(), "for": "far" }))).await;
    far.lock().unwrap().1 = true;
    assert_eq!(put_mods(&url, "far", json!({ "op": "on", "id": "kanban", "sha256": sha_of(&old) })).await.0, 502);
    far.lock().unwrap().1 = false;
    assert_eq!(on_now(&url, "far", "kanban").await, "0.2.0", "the page reads it again");
    mods::catch_up(&st, None).await;
    assert_eq!(on_now(&url, "far", "kanban").await, "0.2.0", "the next look");
}

/// A root on a pre-release: the final version waits for the tap, and the library offers it.
#[tokio::test]
async fn second_a_root_on_a_pre_release_is_offered_the_final_one() {
    let p = pair("sl-pre").await;
    let c = |v: &str| card("kanban", v, &["sessions.read"], &[]);
    let rc = offered(&p.hurl, &c("0.6.0-rc1")).await;
    turn_on(&p.hurl, "lab", "kanban", &rc).await;
    let last = offered(&p.hurl, &c("0.6.0")).await;
    mods::catch_up(&p.home, None).await;
    assert_eq!((on_now(&p.hurl, "lab", "kanban").await.as_str(), update_of(&p.hurl, "kanban").await), ("0.6.0-rc1", json!("0.6.0")));
    turn_on(&p.hurl, "lab", "kanban", &last).await;
    offered(&p.hurl, &c("0.6.1")).await;
    assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.6.1", "and goes on by itself from there");
}

/// What ran before "off" counts as left at the next tap, also when home did not see the "off" or had the wrong version in
/// its memory. After that tap it is forgotten.
#[tokio::test]
async fn what_ran_before_off_is_what_the_root_says() {
    for way in ["off there", "home's memory is old", "the answer was lost"] {
        let p = pair("off-ways").await;
        let c = |v: &str| repo("off", &card("kanban", v, &["sessions.read"], &[]));
        let (old, bad) = (c("0.2.0"), c("0.3.0"));
        let file = p.home.data_dir.join("mods/index.json");
        let ix = || serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap();
        offer_for(&p.hurl, &old, "lab").await;
        turn_on(&p.hurl, "lab", "kanban", &sha_of(&old)).await;
        offer_for(&p.hurl, &bad, "home").await;
        assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.3.0", "{way}");
        let off = json!({ "op": "off", "id": "kanban" });
        if way == "home's memory is old" {
            let mut was = ix();
            was["roots"]["lab"]["kanban"] = json!(sha_of(&old));
            std::fs::write(&file, was.to_string()).unwrap();
            assert_eq!(put_mods(&p.hurl, "lab", off).await.0, 200);
        } else {
            // at lab's own door; for home the same as a change whose answer never came
            assert_eq!(req("PUT", &format!("{}/root/mods", p.lurl), &DOOR, Some(off)).await.0, 200);
            if way == "the answer was lost" {
                assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "off", "the page reads it again");
            }
        }
        turn_on(&p.hurl, "lab", "kanban", &sha_of(&old)).await;
        assert_eq!((declined(&p.home, "lab"), ix()["turned_off"]["lab"].clone()), (json!(["0.3.0"]), json!({})), "{way}: kept until the tap, then forgotten");
        mods::catch_up(&p.home, None).await;
        assert_eq!(on_now(&p.hurl, "lab", "kanban").await, "0.2.0", "{way}");
    }
}

/// A tap that never arrives is still what the owner said: the version that runs is declined and what ran before off is
/// kept for the next tap. An update nobody tapped says nothing.
#[tokio::test]
async fn a_tap_that_never_arrives_is_kept() {
    use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
    let says: Arc<Mutex<Value>> = Arc::new(Mutex::new(Value::Null));
    let app = Router::new()
        .route("/root/mods", get(|State(s): State<Arc<Mutex<Value>>>| async move { Json(s.lock().unwrap().clone()) }).put(|| async { StatusCode::BAD_GATEWAY }))
        .with_state(says.clone());
    let (fl, furl) = bind().await;
    tokio::spawn(async move { axum::serve(fl, app).await.unwrap() });
    let (hl, url) = bind().await;
    let st = state("tap-lost", peers_of("home", &format!("far={furl}"), Some(TOKEN)));
    serve(hl, st.clone()).await;
    let c = |v: &str| repo("lost", &card("kanban", v, &["sessions.read"], &[]));
    let (one, two, three) = (c("0.1.0"), c("0.2.0"), c("0.3.0"));
    let runs = |d: Option<&Path>| {
        let on = d.map(|d| json!({ "kanban": { "sha256": sha_of(d), "grants": {} } })).unwrap_or(json!({}));
        *says.lock().unwrap() = json!({ "root": "far", "rev": 1, "knows_from": true, "mods": on });
    };
    runs(None);
    for d in [&one, &two, &three] {
        offer_for(&url, d, "home").await;
    }
    let tap = |to: &Path, from: Option<&Path>| {
        let mut b = json!({ "op": "on", "id": "kanban", "sha256": sha_of(to) });
        if let Some(f) = from {
            b["from"] = json!(sha_of(f));
        }
        put_mods(&url, "far", b)
    };
    runs(Some(&two));
    assert_eq!((tap(&three, Some(&two)).await.0, declined(&st, "far")), (502, json!(null)), "nobody tapped");
    runs(Some(&three));
    assert_eq!((tap(&two, None).await.0, declined(&st, "far")), (409, json!(null)), "refused: nothing was said");
    offer_for(&url, &two, "far").await;
    assert_eq!((tap(&two, None).await.0, declined(&st, "far")), (502, json!(["0.3.0"])));
    // off, and two taps that never arrive: the second knows as well what was left
    runs(None);
    assert_eq!(tap(&two, None).await.0, 502);
    assert_eq!((tap(&one, None).await.0, declined(&st, "far")), (502, json!(["0.2.0", "0.3.0"])));
    // a yes counts the same
    assert_eq!((tap(&three, None).await.0, declined(&st, "far")), (502, json!(["0.2.0"])));
}

/// "Off" does not wait for a slow root to say what it runs: the phone gives up after 15 s. Home's memory says what was on.
/// "On" does wait: without that answer a step back could not be refused.
#[tokio::test]
async fn off_goes_on_without_the_answer_of_a_slow_root() {
    let (st, url, far) = with_fake("off-slow", json!({ "root": "far", "rev": 0, "mods": {}, "knows_from": true })).await;
    let c = |v: &str| repo("slow", &card("kanban", v, &["sessions.read"], &[]));
    let (old, bad) = (c("0.2.0"), c("0.3.0"));
    offer_for(&url, &old, "far").await;
    turn_on(&url, "far", "kanban", &sha_of(&old)).await;
    offer_for(&url, &bad, "home").await;
    assert_eq!(far.says.lock().unwrap()["mods"]["kanban"]["version"], "0.3.0");
    far.late.store(60_000, Ordering::SeqCst);
    let (asked, began) = (far.asked.load(Ordering::SeqCst), Instant::now());
    let r = put_mods(&url, "far", json!({ "op": "off", "id": "kanban" })).await;
    assert_eq!((r.0, far.says.lock().unwrap()["mods"].clone()), (200, json!({})), "{:?}", r.1);
    assert!(began.elapsed() < Duration::from_secs(5), "{:?}: with 10 s for the change itself that must stay under 15 s", began.elapsed());
    assert_eq!(far.asked.load(Ordering::SeqCst), asked + 1, "it was asked");
    // longer than "off" waits; and what was on before it is known from home's memory
    far.late.store(3500, Ordering::SeqCst);
    turn_on(&url, "far", "kanban", &sha_of(&old)).await;
    assert_eq!(declined(&st, "far"), json!(["0.3.0"]));
}
