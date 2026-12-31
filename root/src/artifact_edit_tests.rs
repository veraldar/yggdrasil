//! Adding, renaming, replacing and deleting artifacts: what each does on disk, the names it refuses,
//! and who may.

use std::{path::PathBuf, sync::Arc, time::Duration};

use base64::Engine as _;
use serde_json::{Value, json};

use super::*;
use crate::roots::tests::{TOKEN, bind, peers_of, req, serve, state};

type H = Vec<(&'static str, &'static str)>;

fn phone() -> H {
    vec![("x-ygg-door", crate::door::TEST_TOKEN)]
}

fn lab_calls() -> H {
    vec![("x-ygg-via", "wg"), ("x-ygg-from", "lab"), ("x-ygg-peer", TOKEN)]
}

fn b64(s: &str) -> Value {
    json!(base64::engine::general_purpose::STANDARD.encode(s))
}

/// A name no real folder holds.
fn n(st: &AppState, tag: &str) -> String {
    format!("edit-test-{}-{tag}.md", st.data_dir.file_name().unwrap().to_string_lossy())
}

/// The state with a project folder of its own, so there are two artifact folders.
fn two_folders(mut st: AppState) -> (AppState, PathBuf, PathBuf) {
    let project = st.data_dir.join("project");
    std::fs::create_dir_all(project.join("artifacts")).unwrap();
    std::fs::create_dir_all(st.data_dir.join("artifacts")).unwrap();
    st.tools = Arc::new(crate::tools::ToolEnv { project_dir: project.clone(), home: None, bash_timeout: Duration::from_secs(1), http: st.http.clone() });
    let (a, b) = (project.join("artifacts"), st.data_dir.join("artifacts"));
    (st, a, b)
}

async fn home(tag: &str) -> (AppState, String, PathBuf, PathBuf) {
    let (st, a, b) = two_folders(state(tag, peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN))));
    let (l, url) = bind().await;
    serve(l, st.clone()).await;
    (st, url, a, b)
}

async fn names(url: &str) -> Vec<String> {
    let v = req("GET", &format!("{url}/file/artifacts"), &phone(), None).await.1;
    v.as_array().into_iter().flatten().filter_map(|r| r["name"].as_str().map(String::from)).collect()
}

fn versions(st: &AppState, name: &str) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(versions_dir(st, name)).into_iter().flatten().flatten().map(|e| std::fs::read_to_string(e.path()).unwrap()).collect();
    v.sort();
    v
}

#[tokio::test]
async fn add_rename_replace_delete_and_deleting_is_off_until_turned_on() {
    let (st, url, first, _) = home("edit-phone").await;
    let (old, new) = (n(&st, "a"), n(&st, "b"));
    let add = json!({ "name": old, "content_b64": b64("one") });
    let (code, v) = req("POST", &format!("{url}/artifacts"), &phone(), Some(add.clone())).await;
    assert_eq!((code, v["name"].clone()), (200, json!(old)), "{v}");
    assert_eq!(std::fs::read_to_string(first.join(&old)).unwrap(), "one");
    assert_eq!(req("POST", &format!("{url}/artifacts"), &phone(), Some(add)).await.0, 409, "a name taken");

    let one = format!("{url}/artifacts/{old}");
    assert_eq!(req("PATCH", &one, &phone(), Some(json!({ "content_b64": b64("two") }))).await.0, 200);
    assert_eq!(std::fs::read_to_string(first.join(&old)).unwrap(), "two");
    assert_eq!(versions(&st, &old), ["one"], "the replaced version is kept");
    assert_eq!(names(&url).await, [old.clone()], "and never listed");
    for body in [json!({}), json!({ "name": new, "content_b64": b64("x") }), json!({ "content_b64": "not base64 !" })] {
        assert_eq!(req("PATCH", &one, &phone(), Some(body.clone())).await.0, 400, "{body}");
    }

    assert_eq!(req("PATCH", &one, &phone(), Some(json!({ "name": new }))).await.0, 200);
    assert_eq!(names(&url).await, [new.clone()]);
    assert_eq!(versions(&st, &new), ["one"], "the versions follow the name");
    assert_eq!(req("PATCH", &one, &phone(), Some(json!({ "name": "other.md" }))).await.0, 404);

    let gone = format!("{url}/artifacts/{new}");
    for h in [phone(), vec![], lab_calls()] {
        assert_eq!(req("DELETE", &gone, &h, None).await.0, 403, "off by default: {h:?}");
    }
    assert!(first.join(&new).is_file());
    crate::perms::patch(&st, &json!({ "phone": { "delete_artifacts": true } })).unwrap();
    assert_eq!(req("DELETE", &gone, &vec![], None).await.0, 403, "turned on for the phone alone");
    let (code, v) = req("DELETE", &gone, &phone(), None).await;
    assert_eq!((code, v["deleted"].clone()), (200, json!(new)), "{v}");
    assert!(!first.join(&new).exists() && !versions_dir(&st, &new).exists(), "removed for good");
    assert_eq!(req("DELETE", &gone, &phone(), None).await.0, 404);
}

#[tokio::test]
async fn a_name_that_is_not_an_artifact_touches_nothing() {
    let (st, url, first, _) = home("edit-names").await;
    let outside = st.data_dir.join("outside.md");
    std::fs::write(&outside, "keep").unwrap();
    crate::perms::patch(&st, &json!({ "phone": { "delete_artifacts": true } })).unwrap();
    let good = n(&st, "good");
    create(&st, &good, b"g", None).unwrap();
    for bad in ["../outside.md", "../../outside.md", "a/b.md", "/etc/x.md", ".roots.json", ".hidden.md", "noext", "x.exe", ""] {
        let (code, v) = req("POST", &format!("{url}/artifacts"), &phone(), Some(json!({ "name": bad, "content_b64": b64("evil") }))).await;
        assert!(code == 400 || code == 409, "add {bad:?}: {code} {v}");
        let (code, v) = req("PATCH", &format!("{url}/artifacts/{good}"), &phone(), Some(json!({ "name": bad }))).await;
        assert!(code == 400 || code == 409, "rename to {bad:?}: {code} {v}");
    }
    for url_name in ["..%2Foutside.md", "%2E%2E%2Foutside.md", "..%5Coutside.md"] {
        let at = format!("{url}/artifacts/{url_name}");
        assert_ne!(req("PATCH", &at, &phone(), Some(json!({ "content_b64": b64("evil") }))).await.0, 200, "{url_name}");
        assert_ne!(req("DELETE", &at, &phone(), None).await.0, 200, "{url_name}");
    }
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep");
    assert_eq!(std::fs::read_to_string(first.join(&good)).unwrap(), "g");
}

/// One name in two folders: a change that touched one only would leave the other to come back.
#[tokio::test]
async fn a_change_reaches_every_folder_that_holds_the_name() {
    let (st, url, first, second) = home("edit-twice").await;
    let (old, new) = (n(&st, "twice"), n(&st, "renamed"));
    let seed = || {
        std::fs::write(second.join(&old), "older").unwrap();
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(first.join(&old), "newer").unwrap();
    };
    seed();
    let at = format!("{url}/artifacts/{old}");
    assert_eq!(req("PATCH", &at, &phone(), Some(json!({ "content_b64": b64("changed") }))).await.0, 200);
    for d in [&first, &second] {
        assert_eq!(std::fs::read_to_string(d.join(&old)).unwrap(), "changed");
    }
    assert_eq!(versions(&st, &old), ["newer", "older"]);
    assert_eq!(req("PATCH", &at, &phone(), Some(json!({ "name": new }))).await.0, 200);
    assert!(!first.join(&old).exists() && !second.join(&old).exists(), "no older copy is left under the old name");
    assert_eq!(names(&url).await, [new.clone()]);
    seed();
    crate::perms::patch(&st, &json!({ "phone": { "delete_artifacts": true } })).unwrap();
    assert_eq!(req("DELETE", &at, &phone(), None).await.0, 200);
    assert!(!first.join(&old).exists() && !second.join(&old).exists());
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_is_never_followed() {
    let (st, url, first, _) = home("edit-link").await;
    let target = st.data_dir.join("target.md");
    std::fs::write(&target, "keep").unwrap();
    let name = n(&st, "link");
    std::os::unix::fs::symlink(&target, first.join(&name)).unwrap();
    crate::perms::patch(&st, &json!({ "phone": { "delete_artifacts": true } })).unwrap();
    let at = format!("{url}/artifacts/{name}");
    assert_eq!(req("PATCH", &at, &phone(), Some(json!({ "content_b64": b64("evil") }))).await.0, 404);
    assert_eq!(req("DELETE", &at, &phone(), None).await.0, 404);
    assert_eq!(req("POST", &format!("{url}/artifacts"), &phone(), Some(json!({ "name": name, "content_b64": b64("evil") }))).await.0, 409);
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
}

#[tokio::test]
async fn another_root_changes_only_what_it_made() {
    let (st, url, first, _) = home("edit-own").await;
    let (theirs, mine, moved) = (n(&st, "theirs"), n(&st, "mine"), n(&st, "moved"));
    create(&st, &mine, b"mine", None).unwrap();
    let (code, v) = req("POST", &format!("{url}/artifacts"), &lab_calls(), Some(json!({ "name": theirs, "content_b64": b64("labs") }))).await;
    assert_eq!(code, 200, "{v}");
    assert_eq!(maker_of(&st, &theirs).as_deref(), Some("lab"));
    let patch = |name: &str, body: Value| {
        let at = format!("{url}/artifacts/{name}");
        async move { req("PATCH", &at, &lab_calls(), Some(body)).await.0 }
    };
    assert_eq!(patch(&mine, json!({ "content_b64": b64("evil") })).await, 403);
    assert_eq!(patch(&mine, json!({ "name": moved })).await, 403);
    assert_eq!(std::fs::read_to_string(first.join(&mine)).unwrap(), "mine");
    assert_eq!(patch(&theirs, json!({ "content_b64": b64("labs 2") })).await, 200);
    assert_eq!(patch(&theirs, json!({ "name": moved })).await, 200);
    assert_eq!(maker_of(&st, &moved).as_deref(), Some("lab"), "the maker follows the name");
    let list = req("GET", &format!("{url}/file/artifacts"), &phone(), None).await.1;
    let by: Vec<(&str, &str)> = list.as_array().unwrap().iter().filter_map(|r| Some((r["name"].as_str()?, r["by"].as_str()?))).collect();
    assert_eq!(by, [(moved.as_str(), "lab")]);
    // its owner's own version of it is no longer lab's
    assert_eq!(req("PATCH", &format!("{url}/artifacts/{moved}"), &phone(), Some(json!({ "content_b64": b64("home's") }))).await.0, 200);
    assert_eq!(patch(&moved, json!({ "content_b64": b64("evil") })).await, 403);
    // nor is another file that took the name, written past the API
    let (code, _) = req("POST", &format!("{url}/artifacts"), &lab_calls(), Some(json!({ "name": theirs, "content_b64": b64("labs") }))).await;
    assert_eq!(code, 200);
    std::fs::write(first.join(&theirs), "somebody else's").unwrap();
    assert_eq!(patch(&theirs, json!({ "content_b64": b64("evil") })).await, 403);
}

/// home → a joined root's files, through its brain, which checks its own rule.
#[tokio::test]
async fn a_joined_root_s_files_are_changed_through_it_and_by_its_rule() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let (home, _, _) = two_folders(state("edit-far-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN))));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let (lab, dir, _) = two_folders(state("edit-far-lab", lp));
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    let name = n(&lab, "far");
    let all = format!("{hurl}/root/lab/artifacts");
    let one = format!("{all}/{name}");
    assert_eq!(req("POST", &all, &phone(), Some(json!({ "name": name, "content_b64": b64("one") }))).await.0, 200);
    assert_eq!(std::fs::read_to_string(dir.join(&name)).unwrap(), "one");
    // home's agents: open by default, deleting excepted
    assert_eq!(req("PATCH", &one, &vec![], Some(json!({ "content_b64": b64("two") }))).await.0, 200);
    assert_eq!(req("DELETE", &one, &phone(), None).await.0, 403, "off on lab until lab's rule turns it on");
    crate::perms::patch(&lab, &json!({ "roots": { "home": { "preset": "look" } } })).unwrap();
    let (code, v) = req("PATCH", &one, &vec![], Some(json!({ "content_b64": b64("evil") }))).await;
    assert_eq!((code, v["permission"]["root"].clone()), (403, json!("lab")), "{v}");
    assert_eq!(req("PATCH", &one, &phone(), Some(json!({ "content_b64": b64("three") }))).await.0, 200, "the phone is not an agent");
    assert_eq!(std::fs::read_to_string(dir.join(&name)).unwrap(), "three");
    crate::perms::patch(&lab, &json!({ "phone": { "delete_artifacts": true } })).unwrap();
    assert_eq!(req("DELETE", &one, &vec![], None).await.0, 403);
    assert_eq!(req("DELETE", &one, &phone(), None).await.0, 200);
    assert!(!dir.join(&name).exists());

    // off: nothing is changed, nothing waits
    let off = state("edit-off", peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    let (l, url) = bind().await;
    serve(l, off.clone()).await;
    let (code, v) = req("POST", &format!("{url}/root/lab/artifacts"), &phone(), Some(json!({ "name": "a.md", "content_b64": b64("x") }))).await;
    assert_eq!((code, v["offline"].clone()), (503, json!(true)), "{v}");
}

/// A session titled `title` whose messages are (who, when, words).
fn say(st: &AppState, title: &str, said: &[(&str, u64, String)]) -> String {
    let id = crate::new_session(st, title, None, None, None, None)["id"].as_str().unwrap().to_string();
    crate::with_session(st, &id, |s| {
        for (role, at, text) in said {
            s.messages.push(json!({ "info": { "id": format!("msg_{at}"), "role": role, "time": { "created": at } }, "parts": [{ "type": "text", "text": text }] }));
        }
    });
    id
}

#[tokio::test]
async fn the_maker_of_a_page_is_the_first_session_that_gave_its_link() {
    let (st, url, ..) = home("maker").await;
    let link = |n: &str| format!("Here it is: /api/artifact/{n}");
    say(&st, "[MAIN]", &[("assistant", 1, link("plan.html"))]);
    say(&st, "Asked about it", &[("user", 2, link("plan.html")), ("assistant", 9, link("plan.html"))]);
    say(&st, "Other names", &[("assistant", 3, format!("{} {} {}?root=lab&session=ses_1", link("plan.html.bak"), link("my-plan.html"), link("plan.html")))]);
    let lead = say(&st, "Plan lead", &[("assistant", 5, format!("{}.", link("plan.html")))]);
    let get = |n: &'static str| {
        let u = format!("{url}/artifacts/maker?name={n}");
        async move { req("GET", &u, &phone(), None).await }
    };
    let (code, v) = get("plan.html").await;
    assert_eq!((code, v["session"].as_str(), v["title"].as_str()), (200, Some(lead.as_str()), Some("Plan lead")));
    let (code, v) = get("nobody.html").await;
    assert_eq!((code, v), (200, json!({ "session": null, "title": null })));
    assert_eq!(get("..%2Fx.html").await.0, 400);
    // another root learns nothing of the sessions here
    assert_eq!(req("GET", &format!("{url}/artifacts/maker?name=plan.html"), &lab_calls(), None).await.0, 403);
}
