//! The skin library, the per-root choice and the run lines (skins.rs, run_lines.rs).

use std::{collections::BTreeMap, path::{Path, PathBuf}, time::Duration};

use serde_json::{Value, json};

use crate::roots::tests::{TOKEN, bind, peers_of, req, serve, state};
use crate::skins::*;
use crate::{AppState, door, run_lines};

const DOOR: [(&str, &str); 1] = [(door::HEADER, door::TEST_TOKEN)];

fn files(list: &[(&str, &[u8])]) -> BTreeMap<String, Vec<u8>> {
    list.iter().map(|(p, b)| (p.to_string(), b.to_vec())).collect()
}

fn webp() -> Vec<u8> {
    let mut b = b"RIFF\x10\x00\x00\x00WEBPVP8 ".to_vec();
    b.extend_from_slice(&[0; 16]);
    b
}

const DRAWN: &str = r#"<!doctype html><html data-kind="drawn"><style>@property --v{syntax:'<number>';inherits:true;initial-value:0}
.eyes{fill:url(#g)}[data-pose=working] .eyes{opacity:.5}</style><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><linearGradient id="g"/><circle class="eyes" r="3"/></svg></html>"#;

fn manifest(id: &str, kind: &str) -> Value {
    json!({
        "id": id, "name": "Test skin", "version": "1.0.0", "interface": ">=1.0 <2", "kind": kind,
        "slots": { "presence": "stage/presence.html" },
        "looks": [{ "id": "mochi", "name": "Mochi" }, { "id": "deep", "name": "Deep" }],
        "themes": { "mochi": "themes/mochi.json" },
        "words": "words.json",
        "voice": { "mochi": { "voice": "af_heart", "speed": 1.05 } },
        "preview": "preview.webp"
    })
}

/// A pack directory (valid drawn pack unless `stage` says otherwise) with a file that is not part of the pack.
fn pack_dir(tag: &str, id: &str, stage: &str) -> PathBuf {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("ygg-pack-{tag}-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    for sub in ["stage", "themes", "src"] {
        std::fs::create_dir_all(d.join(sub)).unwrap();
    }
    std::fs::write(d.join("skin.json"), serde_json::to_vec_pretty(&manifest(id, "drawn")).unwrap()).unwrap();
    std::fs::write(d.join("stage/presence.html"), stage).unwrap();
    std::fs::write(d.join("themes/mochi.json"), r##"{"--oz-bg":"#fdf6ee","--oz-accent":"oklch(0.7 0.1 40 / 90%)"}"##).unwrap();
    std::fs::write(d.join("words.json"), r#"{"home.title":"Hearth"}"#).unwrap();
    std::fs::write(d.join("preview.webp"), webp()).unwrap();
    std::fs::write(d.join("RECIPE.md"), "how it is built").unwrap();
    std::fs::write(d.join("src/build.py"), "print('not part of the pack')").unwrap();
    d
}

fn hash_of_dir(d: &Path) -> String {
    let m = parse_manifest(&std::fs::read(d.join("skin.json")).unwrap()).unwrap();
    pack_hash(&m.files.iter().map(|f| (f.clone(), std::fs::read(d.join(f)).unwrap())).collect())
}

async fn get_raw(url: &str, hdrs: &[(&str, &str)]) -> (u16, reqwest::header::HeaderMap, Vec<u8>) {
    let mut r = reqwest::Client::new().get(url);
    for (k, v) in hdrs {
        r = r.header(*k, *v);
    }
    let resp = r.send().await.unwrap();
    (resp.status().as_u16(), resp.headers().clone(), resp.bytes().await.unwrap().to_vec())
}

// ── hash ─────────────────────────────────────────────────────────────────────

/// Vectors made independently (python hashlib): sorted by path bytes, `<path>\t<sha>\n` lines.
#[test]
fn the_pack_hash_is_the_spec_2_2_hash() {
    let h = |l: &[(&str, &[u8])]| pack_hash(&files(l));
    assert_eq!(h(&[("skin.json", b"{}")]), "43cadb3f53f00d8b87d979c7217731b340b86678380dee770ed979f9f9beb436");
    let v2: Vec<(&str, &[u8])> = vec![
        ("words.json", b"{}"),
        ("themes/mochi.json", br##"{"--oz-bg":"#fff"}"##),
        ("stage/presence.html", br#"<html data-kind="drawn"></html>"#),
        ("skin.json", br#"{"id":"blob"}"#),
    ];
    assert_eq!(h(&v2), "ef3e504bd9eb8e623e0cb7b79767f50eaf7c0090a410a46c13688e07e11c352f", "order of the input does not matter");
    // bytewise order: "A" < "a" < "a.b" < "a/b" < "b"
    assert_eq!(
        h(&[("b", b""), ("a", b"x"), ("a/b", b"y"), ("a.b", b"z"), ("A", "é".as_bytes())]),
        "ba17ca2a4048e1a1ade3bf0aaedefb9657ac0115fae23c9868a5cfa224a4305d"
    );
    assert_eq!(h(&[("z", b""), ("é", b"1")]), "037dfbd3b1126c51b2cacc2f85bf0f2c327d29dfdee431dba8e61dd013c34661");
    assert_ne!(h(&[("a", b"1")]), h(&[("a", b"2")]));
}

/// The interface's own vectors (ygg-skin kit/fixtures/hash-vectors.json, copied): the host and the
/// kit's `pack-hash` must agree on every one, extras in the repo included.
#[test]
fn the_pack_hash_agrees_with_the_kits_vectors() {
    use base64::Engine as _;
    let v: Value = serde_json::from_str(include_str!("../fixtures/ygg-skin-hash-vectors.json")).unwrap();
    let vectors = v["vectors"].as_array().unwrap();
    assert!(vectors.len() >= 4);
    for vec in vectors {
        let name = vec["name"].as_str().unwrap();
        let repo: BTreeMap<String, Vec<u8>> = vec["files"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(p, f)| {
                let bytes = match (f["text"].as_str(), f["b64"].as_str()) {
                    (Some(t), _) => t.as_bytes().to_vec(),
                    (_, Some(b)) => base64::engine::general_purpose::STANDARD.decode(b).unwrap(),
                    _ => panic!("{name}: {p}"),
                };
                (p.clone(), bytes)
            })
            .collect();
        // the pack = what skin.json lists, found the way the host finds it
        let listed: Vec<String> = parse_manifest(&repo["skin.json"]).unwrap_or_else(|e| panic!("{name}: {e:?}")).files;
        let want: Vec<String> = vec["pack"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect();
        assert_eq!(listed, want, "{name}: the pack files");
        let pack: BTreeMap<String, Vec<u8>> = listed.iter().map(|p| (p.clone(), repo[p].clone())).collect();
        assert_eq!(pack_hash(&pack), vec["sha256"].as_str().unwrap(), "{name}");
    }
}

// ── the static checks ────────────────────────────────────────────────────────

#[test]
fn a_clean_drawn_stage_passes_and_each_rule_refuses() {
    assert!(check_drawn("s.html", DRAWN.as_bytes()).is_empty(), "{:?}", check_drawn("s.html", DRAWN.as_bytes()));
    let bad = |stage: &str, what: &str| {
        let p = check_drawn("s.html", stage.as_bytes());
        assert!(p.iter().any(|m| m.contains(what)), "{what}: {p:?}");
    };
    let wrap = |inner: &str| format!(r#"<html data-kind="drawn">{inner}</html>"#);
    bad(&wrap("<script>1</script>"), "<script>");
    bad(&wrap("<SCRIPT src=x></SCRIPT>"), "<script>");
    bad(&wrap(r#"<svg onload="x()"></svg>"#), "on*=");
    bad(&wrap(r#"<svg><circle OnClick = 'x'/></svg>"#), "on*=");
    bad(&wrap(r#"<a href="javascript:x()">"#), "javascript:");
    bad(&wrap("<link rel=stylesheet href=a.css>"), "<link>");
    bad(&wrap("<iframe src=x></iframe>"), "<iframe>");
    bad(&wrap("<style>.a{background:url(https://x.test/a.png)}</style>"), "url()");
    bad(&wrap("<style>.a{background:url( 'a.png' )}</style>"), "url()");
    bad(&wrap("<img src='https://x.test/a.png'>"), "http");
    bad(&wrap("<style>@import 'a.css';</style>"), "@import");
    bad("<html><svg/></html>", "data-kind");
    // data: and #id urls, an svg namespace and a handler-looking word in text are fine
    let ok = wrap(r#"<style>.a{background:url("data:image/png;base64,AAAA")}.b{fill:url(#g)}</style><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"/><p title="onclick=not an attribute">icon=1 one=2</p>"#);
    assert!(check_drawn("s.html", ok.as_bytes()).is_empty(), "{:?}", check_drawn("s.html", ok.as_bytes()));
    // budget
    let big = wrap(&"x".repeat(MAX_DRAWN));
    assert!(check_drawn("s.html", big.as_bytes()).iter().any(|m| m.contains("300 KB")));
}

#[test]
fn a_live_stage_is_one_file_with_no_network_and_no_webrtc() {
    let live = r#"<!doctype html><html><body><canvas id=c></canvas><script>
      // three.js says: see https://threejs.org/docs — a string, the CSP blocks it anyway
      const u = "https://example.test/x"; const s = a < b && c > d;
      const img = new Image(); img.src = "data:image/png;base64,AA==";
    </script></body></html>"#;
    assert!(check_live("s.html", live.as_bytes()).is_empty(), "{:?}", check_live("s.html", live.as_bytes()));
    let bad = |s: &str, what: &str| {
        let p = check_live("s.html", s.as_bytes());
        assert!(p.iter().any(|m| m.contains(what)), "{what}: {p:?}");
    };
    bad("<script>new RTCPeerConnection()</script>", "WebRTC");
    bad("<script>new webkitRTCPeerConnection()</script>", "WebRTC");
    bad(r#"<script src="three.js"></script>"#, "src=");
    bad(r#"<script src="https://cdn.test/three.js"></script>"#, "src=");
    bad(r#"<link rel=stylesheet href="a.css">"#, "href=");
    bad(r#"<img src=//cdn.test/a.png>"#, "src=");
    bad(r#"<div data-x="http://x.test"></div>"#, "data-x=");
    assert!(check_live("s.html", br##"<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="#a"/><image href="data:image/png;base64,AA=="/></svg>"##).is_empty());
    assert!(check_live("s.html", format!("<script>{}</script>", "a".repeat(MAX_LIVE)).as_bytes()).iter().any(|m| m.contains("16 MB")));
}

#[test]
fn a_manifest_is_validated_and_lists_only_the_pack_files() {
    let ok = parse_manifest(&serde_json::to_vec(&manifest("blob", "drawn")).unwrap()).unwrap();
    assert_eq!(ok.files, ["preview.webp", "skin.json", "stage/presence.html", "themes/mochi.json", "words.json"]);
    assert_eq!((ok.id.as_str(), ok.kind.as_str(), ok.looks.clone()), ("blob", "drawn", vec!["mochi".to_string(), "deep".into()]));
    let broken = |edit: &dyn Fn(&mut Value), what: &str| {
        let mut m = manifest("blob", "drawn");
        edit(&mut m);
        let p = parse_manifest(&serde_json::to_vec(&m).unwrap()).err().unwrap_or_else(|| panic!("{what} passed"));
        assert!(p.iter().any(|x| x.contains(what)), "{what}: {p:?}");
    };
    broken(&|m| m["id"] = json!("B"), "id");
    broken(&|m| m["id"] = json!("a"), "id");
    broken(&|m| m["kind"] = json!("magic"), "kind");
    broken(&|m| m["version"] = json!("1.0"), "version");
    broken(&|m| m["slots"] = json!({ "home": "stage/home.html" }), "slots.presence");
    broken(&|m| m["slots"]["presence"] = json!("../etc/passwd"), "safe pack path");
    broken(&|m| m["slots"]["presence"] = json!("/abs.html"), "safe pack path");
    broken(&|m| m["slots"]["presence"] = json!("stage//a.html"), "safe pack path");
    broken(&|m| m["slots"]["presence"] = json!("stage/.hidden.html"), "safe pack path");
    broken(&|m| m["slots"]["presence"] = json!("stage/a.js"), ".html");
    broken(&|m| m["looks"] = json!([]), "looks");
    broken(&|m| m["themes"]["ghost"] = json!("themes/ghost.json"), "not a look");
    broken(&|m| m["words"] = json!("skin.json"), "words");
    assert!(parse_manifest(b"not json").is_err() && parse_manifest(b"[]").is_err());
}

#[test]
fn themes_words_and_preview_are_checked_in_a_pack() {
    let m = parse_manifest(&serde_json::to_vec(&manifest("blob", "drawn")).unwrap()).unwrap();
    let good = |theme: &str, words: &str, preview: Vec<u8>| {
        let f = BTreeMap::from([
            ("skin.json".to_string(), serde_json::to_vec(&manifest("blob", "drawn")).unwrap()),
            ("stage/presence.html".to_string(), DRAWN.as_bytes().to_vec()),
            ("themes/mochi.json".to_string(), theme.as_bytes().to_vec()),
            ("words.json".to_string(), words.as_bytes().to_vec()),
            ("preview.webp".to_string(), preview),
        ]);
        check_pack(&m, &f)
    };
    assert!(good(r##"{"--oz-bg":"#fff","--oz-gap":"12px"}"##, "{}", webp()).is_empty());
    assert!(good(r##"{"--bg":"#fff"}"##, "{}", webp()).iter().any(|p| p.contains("--oz-")));
    assert!(good(r##"{"--oz-bg":"url(http://x.test/a.png)"}"##, "{}", webp()).iter().any(|p| p.contains("colour")));
    assert!(good(r##"{"--oz-bg":"red;}body{display:none"}"##, "{}", webp()).iter().any(|p| p.contains("colour")));
    assert!(good("{}", r#"{"a":1}"#, webp()).iter().any(|p| p.contains("words")));
    assert!(good("{}", "{}", b"GIF89a....................".to_vec()).iter().any(|p| p.contains("webp")));
    let mut big = webp();
    big.resize(MAX_PREVIEW + 1, 0);
    assert!(good("{}", "{}", big).iter().any(|p| p.contains("200 KB")));
    // a listed file that is missing, and a file that is not listed
    let f = BTreeMap::from([("skin.json".to_string(), vec![]), ("extra.txt".to_string(), vec![])]);
    let p = check_pack(&m, &f);
    assert!(p.iter().any(|x| x.contains("stage/presence.html: listed")) && p.iter().any(|x| x.contains("extra.txt: not a pack file")), "{p:?}");
}

// ── routes: install, list, serve ─────────────────────────────────────────────

async fn home_with_routes(tag: &str) -> (AppState, String) {
    let (l, url) = bind().await;
    let home = state(tag, peers_of("home", "", Some(TOKEN)));
    serve(l, home.clone()).await;
    (home, url)
}

#[tokio::test]
async fn a_directory_pack_installs_lists_and_serves_only_its_pack_files() {
    let (home, url) = home_with_routes("skin-install").await;
    let dir = pack_dir("ok", "hearth", DRAWN);
    let sha = hash_of_dir(&dir);

    // the door only
    let r = req("POST", &format!("{url}/skins/install"), &[], Some(json!({ "dir": dir.display().to_string() }))).await;
    assert_eq!(r.0, 403, "{:?}", r.1);
    // a call that came through another root's door
    let r = req("POST", &format!("{url}/skins/install"), &[(door::HEADER, door::TEST_TOKEN), ("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)], Some(json!({ "dir": dir.display().to_string() }))).await;
    assert_eq!(r.0, 403, "{:?}", r.1);

    let r = req("POST", &format!("{url}/skins/install"), &DOOR, Some(json!({ "dir": dir.display().to_string(), "sha256": sha, "id": "hearth", "kind": "drawn" }))).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert_eq!((r.1["ok"].clone(), r.1["sha256"].as_str(), r.1["id"].as_str(), r.1["already"].clone()), (json!(true), Some(sha.as_str()), Some("hearth"), json!(false)));
    // the store holds the pack files and nothing else
    let stored = home.data_dir.join("skins").join(&sha);
    let mut names: Vec<String> = ["skin.json", "stage/presence.html", "themes/mochi.json", "words.json", "preview.webp"].iter().map(|s| s.to_string()).collect();
    names.sort();
    for n in &names {
        assert!(stored.join(n).is_file(), "{n}");
    }
    assert!(!stored.join("RECIPE.md").exists() && !stored.join("src").exists());
    // again: idempotent
    let again = req("POST", &format!("{url}/skins/install"), &DOOR, Some(json!({ "dir": dir.display().to_string() }))).await;
    assert_eq!((again.0, again.1["already"].clone()), (200, json!(true)));

    // GET /skins
    let list = req("GET", &format!("{url}/skins"), &[], None).await;
    assert_eq!(list.0, 200);
    let row = &list.1.as_array().unwrap()[0];
    assert_eq!(list.1.as_array().unwrap().len(), 1);
    assert_eq!((row["id"].as_str(), row["sha256"].as_str(), row["kind"].as_str(), row["name"].as_str(), row["version"].as_str()), (Some("hearth"), Some(sha.as_str()), Some("drawn"), Some("Test skin"), Some("1.0.0")));
    assert_eq!(row["looks"][1]["id"], "deep");
    assert_eq!(row["slots"]["presence"], "stage/presence.html");
    assert_eq!(row["themes"]["mochi"], "themes/mochi.json");
    assert_eq!((row["words"].as_str(), row["voice"]["mochi"]["voice"].as_str()), (Some("words.json"), Some("af_heart")));
    assert_eq!(row["source"]["dir"].as_str(), Some(dir.display().to_string().as_str()));

    // GET /skin/<sha>/<path>
    let (code, h, body) = get_raw(&format!("{url}/skin/{sha}/stage/presence.html"), &[]).await;
    assert_eq!((code, body.as_slice()), (200, DRAWN.as_bytes()));
    assert_eq!(h["content-type"], "text/html; charset=utf-8");
    assert_eq!(h["cache-control"], "private, max-age=31536000, immutable");
    assert_eq!(h["etag"].to_str().unwrap(), format!("\"{sha}\""));
    assert_eq!(h["x-content-type-options"], "nosniff");
    let (code, h, _) = get_raw(&format!("{url}/skin/{sha}/preview.webp"), &[]).await;
    assert_eq!((code, h["content-type"].to_str().unwrap()), (200, "image/webp"));
    let (code, h, body) = get_raw(&format!("{url}/skin/{sha}/themes/mochi.json"), &[]).await;
    assert_eq!((code, h["content-type"].to_str().unwrap()), (200, "application/json"));
    assert!(String::from_utf8_lossy(&body).contains("--oz-bg"));
    let (code, _, _) = get_raw(&format!("{url}/skin/{sha}/stage/presence.html"), &[("if-none-match", &format!("\"{sha}\""))]).await;
    assert_eq!(code, 304);
    // not a pack file, traversal, a made-up hash, a hash that is no hash
    for bad in [format!("{sha}/RECIPE.md"), format!("{sha}/src/build.py"), format!("{sha}/../index.json"),
        format!("{}/skin.json", "0".repeat(64)), "index.json/skin.json".to_string(), format!("{}/skin.json", sha.to_uppercase()), format!("{sha}/stage")] {
        let (code, _, _) = get_raw(&format!("{url}/skin/{bad}"), &[]).await;
        assert_eq!(code, 404, "{bad}");
    }
    // the same, as raw request lines (a client library would tidy the dots away)
    for target in [format!("/skin/{sha}/%2e%2e/index.json"), format!("/skin/{sha}/stage/%2e%2e/%2e%2e/index.json"), format!("/skin/{sha}/stage%2f..%2f..%2findex.json"), format!("/skin/{sha}/..%5cindex.json"), format!("/skin/{sha}/stage/./presence.html"), format!("/skin/{sha}//skin.json")] {
        let addr = url.trim_start_matches("http://");
        let mut c = tokio::net::TcpStream::connect(addr).await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut c, format!("GET {target} HTTP/1.0\r\nHost: x\r\n\r\n").as_bytes()).await.unwrap();
        let mut out = Vec::new();
        tokio::io::AsyncReadExt::read_to_end(&mut c, &mut out).await.unwrap();
        let text = String::from_utf8_lossy(&out);
        assert!(text.starts_with("HTTP/1.0 404") || text.starts_with("HTTP/1.1 404"), "{target}: {}", text.lines().next().unwrap_or_default());
        assert!(!text.contains("\"installed\"") && !text.contains("hearth"), "{target} leaked: {text}");
    }
    // a symlink put into the store is never followed
    #[cfg(unix)]
    {
        std::fs::remove_file(stored.join("words.json")).unwrap();
        std::os::unix::fs::symlink(home.data_dir.join("skins/index.json"), stored.join("words.json")).unwrap();
        let (code, _, _) = get_raw(&format!("{url}/skin/{sha}/words.json"), &[]).await;
        assert_eq!(code, 404);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_install_is_refused_for_a_hash_mismatch_a_script_a_branch_or_a_joined_root() {
    let (home, url) = home_with_routes("skin-refuse").await;
    let install = |body: Value| {
        let url = format!("{url}/skins/install");
        async move { req("POST", &url, &DOOR, Some(body)).await }
    };
    let dir = pack_dir("mismatch", "hearth", DRAWN);
    let sha = hash_of_dir(&dir);
    let wrong = format!("{:0>64}", "1");
    let r = install(json!({ "dir": dir.display().to_string(), "sha256": wrong })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["error"].as_str().unwrap().contains("hash mismatch") && r.1["error"].as_str().unwrap().contains(&sha), "{:?}", r.1);
    assert_eq!(install(json!({ "dir": dir.display().to_string(), "sha256": "ABC" })).await.0, 400);
    assert_eq!(install(json!({ "dir": dir.display().to_string(), "id": "other" })).await.0, 422, "the pack's id is not the line's");
    assert_eq!(install(json!({ "dir": dir.display().to_string(), "kind": "live" })).await.0, 422);

    // a script in a drawn stage
    let scripted = pack_dir("script", "hearth2", &DRAWN.replace("<svg", "<script>alert(1)</script><svg"));
    let r = install(json!({ "dir": scripted.display().to_string(), "sha256": hash_of_dir(&scripted) })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].as_array().unwrap().iter().any(|p| p.as_str().unwrap().contains("<script>")), "{:?}", r.1);
    assert!(!home.data_dir.join("skins").join(hash_of_dir(&scripted)).exists(), "a refused pack stores nothing");
    // a handler attribute
    let handler = pack_dir("handler", "hearth3", &DRAWN.replace("<circle", "<circle onmouseover=\"x()\""));
    assert_eq!(install(json!({ "dir": handler.display().to_string() })).await.0, 422);
    // a listed file that does not exist
    let incomplete = pack_dir("incomplete", "hearth4", DRAWN);
    std::fs::remove_file(incomplete.join("words.json")).unwrap();
    let r = install(json!({ "dir": incomplete.display().to_string() })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    // a symlink where a pack file should be
    #[cfg(unix)]
    {
        let linked = pack_dir("linked", "hearth5", DRAWN);
        std::fs::remove_file(linked.join("words.json")).unwrap();
        std::os::unix::fs::symlink("/etc/hostname", linked.join("words.json")).unwrap();
        assert_eq!(install(json!({ "dir": linked.display().to_string() })).await.0, 422);
    }
    // a repo line: a branch name, a short hash, a bad repo, no pack hash
    let line = |repo: &str, commit: &str, sha: Option<&str>| json!({ "line": { "id": "hearth", "repo": repo, "commit": commit, "sha256": sha } });
    let good_commit = "a".repeat(40);
    assert_eq!(install(line("dweeb-xyz/skin-blob", "main", Some(&sha))).await.0, 400);
    assert_eq!(install(line("dweeb-xyz/skin-blob", "abc123", Some(&sha))).await.0, 400);
    assert_eq!(install(line("dweeb-xyz/skin-blob", &good_commit.to_uppercase(), Some(&sha))).await.0, 400);
    for repo in ["../x/y", "a/b/c", "a b/c", "-o/x", "x", "a/..", "a/b.git", "a/b;c"] {
        assert_eq!(install(line(repo, &good_commit, Some(&sha))).await.0, 400, "{repo}");
    }
    assert_eq!(install(line("dweeb-xyz/skin-blob", &good_commit, None)).await.0, 400);
    // nothing was installed by all of that
    let list = req("GET", &format!("{url}/skins"), &[], None).await;
    assert_eq!(list.1.as_array().unwrap().len(), 0, "{:?}", list.1);

    // a joined root keeps no library
    let (l, lurl) = bind().await;
    let mut lp = peers_of("lab", "", Some(TOKEN));
    lp.home = Some("home".into());
    let lab = state("skin-refuse-lab", lp);
    serve(l, lab).await;
    let r = req("POST", &format!("{lurl}/skins/install"), &DOOR, Some(json!({ "dir": dir.display().to_string() }))).await;
    assert_eq!(r.0, 403, "{:?}", r.1);
}

/// The real path: a pinned commit fetched with git from a repo, only the pack files kept.
#[tokio::test]
async fn a_pinned_commit_is_fetched_with_git_and_only_pack_files_are_kept() {
    let base = std::env::temp_dir().join(format!("ygg-skin-git-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let repo = base.join("acme").join("skin-hearth.git");
    let pack = pack_dir("git", "hearth", DRAWN);
    std::fs::create_dir_all(repo.parent().unwrap()).unwrap();
    let git = |dir: &Path, args: &[&str]| {
        let o = std::process::Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
        String::from_utf8_lossy(&o.stdout).trim().to_string()
    };
    std::fs::rename(&pack, &repo).unwrap();
    git(&repo, &["init", "-q"]);
    git(&repo, &["config", "uploadpack.allowAnySHA1InWant", "true"]);
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "pack"]);
    let commit = git(&repo, &["rev-parse", "HEAD"]);
    let sha = hash_of_dir(&repo);
    // a later commit changes the stage: the pin still gets the first
    std::fs::write(repo.join("stage/presence.html"), format!("{DRAWN}<!-- later -->")).unwrap();
    git(&repo, &["commit", "-q", "-am", "later"]);

    // SAFETY: only this test sets it, before any thread of its own reads it
    unsafe { std::env::set_var("YGG_SKIN_GIT_BASE", format!("file://{}", base.display())) };
    let (home, url) = home_with_routes("skin-git").await;
    let install = |commit: &str, sha: &str| {
        let url = format!("{url}/skins/install");
        let line = json!({ "line": { "id": "hearth", "repo": "acme/skin-hearth", "commit": commit, "sha256": sha, "kind": "drawn" } });
        async move { req("POST", &url, &DOOR, Some(line)).await }
    };
    let r = install(&commit, &sha).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert_eq!(r.1["sha256"].as_str(), Some(sha.as_str()));
    let stored = home.data_dir.join("skins").join(&sha);
    assert_eq!(std::fs::read_to_string(stored.join("stage/presence.html")).unwrap(), DRAWN, "the pinned commit's bytes, not the later ones");
    assert!(!stored.join("RECIPE.md").exists() && !stored.join("src").exists(), "build files are not part of the pack");
    let list = req("GET", &format!("{url}/skins"), &[], None).await;
    assert_eq!(list.1[0]["source"], json!({ "repo": "acme/skin-hearth", "commit": commit }));
    // the later commit under the first one's hash: refused, nothing new stored
    let later = git(&repo, &["rev-parse", "HEAD"]);
    let r = install(&later, &sha).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["error"].as_str().unwrap().contains("hash mismatch"), "{:?}", r.1);
    // a commit the repo does not have
    let r = install(&"b".repeat(40), &sha).await;
    assert_eq!(r.0, 502, "{:?}", r.1);
    // no scratch left behind
    let left: Vec<String> = std::fs::read_dir(home.data_dir.join("skins")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with('.')).collect();
    assert!(left.is_empty(), "{left:?}");
    let _ = std::fs::remove_dir_all(&base);
}

// ── the choice per root ──────────────────────────────────────────────────────

async fn install_dir(url: &str, dir: &Path) -> String {
    let r = req("POST", &format!("{url}/skins/install"), &DOOR, Some(json!({ "dir": dir.display().to_string() }))).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    r.1["sha256"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn the_skin_choice_persists_per_root_and_home_sets_a_joined_roots() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("skin-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let lab = state("skin-lab", lp);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    let sha = install_dir(&hurl, &pack_dir("choice", "hearth", DRAWN)).await;
    let choice = json!({ "id": "hearth", "sha256": sha, "look": "deep" });

    // nothing chosen: null, rev 0 — and `caps` says what this brain does
    let root = req("GET", &format!("{hurl}/root"), &[], None).await.1;
    assert_eq!((root["skin"].clone(), root["skin_rev"].clone()), (Value::Null, json!(0)));
    assert_eq!(root["caps"], json!({ "skins": 1, "delegating": true, "error": true, "fileIn": true, "fileOut": true }));

    // home's own choice
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(choice.clone())).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert_eq!((r.1["skin"].clone(), r.1["skin_rev"].clone()), (choice.clone(), json!(1)));
    let root = req("GET", &format!("{hurl}/root"), &[], None).await.1;
    assert_eq!((root["skin"].clone(), root["skin_rev"].clone()), (choice.clone(), json!(1)));
    let settings = req("GET", &format!("{hurl}/root/home/settings"), &[], None).await.1;
    assert_eq!((settings["skin"].clone(), settings["skin_rev"].clone()), (choice.clone(), json!(1)));
    // a pack home does not hold, a wrong id for the hash, a look it has not, malformed fields
    let unknown = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "hearth", "sha256": "0".repeat(64), "look": "deep" }))).await;
    assert_eq!(unknown.0, 404, "{:?}", unknown.1);
    assert_eq!(req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "other", "sha256": sha, "look": "deep" }))).await.0, 400);
    assert_eq!(req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha, "look": "neon" }))).await.0, 400);
    assert_eq!(req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "hearth", "sha256": "xyz", "look": "deep" }))).await.0, 400);
    assert_eq!(req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "sha256": sha, "look": "deep" }))).await.0, 400, "no id and no explicit null");
    assert_eq!(current_skin(&home).1, 1, "refusals change nothing");

    // a peer that is not home cannot change lab's skin through the door
    let r = req("PUT", &format!("{lurl}/root/skin"), &[("x-ygg-via", "wg"), ("x-ygg-from", "other"), ("x-ygg-peer", TOKEN)], Some(choice.clone())).await;
    assert_eq!(r.0, 403, "{:?}", r.1);
    assert_eq!(current_skin(&lab).0, Value::Null);

    // home sets lab's: lab stores it (it does not hold the bytes and need not), home caches it
    let r = req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(choice.clone())).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert_eq!((r.1["root"].as_str(), r.1["skin"].clone(), r.1["skin_rev"].clone()), (Some("lab"), choice.clone(), json!(1)));
    assert_eq!(current_skin(&lab), (choice.clone(), 1));
    assert!(lab.data_dir.join("skin.json").exists() && !lab.data_dir.join("skins").exists(), "lab keeps the choice, not the bytes");
    assert!(home.data_dir.join("roots/lab.json").exists());
    // the spec's spelling of the route
    let r = req("PUT", &format!("{hurl}/roots/lab/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha, "look": "mochi" }))).await;
    assert_eq!((r.0, r.1["skin_rev"].clone(), r.1["skin"]["look"].clone()), (200, json!(2), json!("mochi")), "{:?}", r.1);
    // home validates against ITS library before it sends anything to lab
    let before = current_skin(&lab);
    assert_eq!(req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(json!({ "id": "hearth", "sha256": "1".repeat(64), "look": "deep" }))).await.0, 404);
    assert_eq!(current_skin(&lab), before);
    // the peer's settings and `GET /root` health carry it, live and from the snapshot
    let st = req("GET", &format!("{hurl}/root/lab/settings"), &[], None).await.1;
    assert_eq!((st["skin"]["look"].as_str(), st["skin_rev"].clone(), st["caps"]["skins"].clone()), (Some("mochi"), json!(2), json!(1)), "{st:?}");
    let h = req("GET", &format!("{hurl}/root"), &[], None).await.1;
    let row = h["roots"].as_array().unwrap().iter().find(|r| r["name"] == "lab").unwrap();
    assert_eq!((row["skin"]["id"].as_str(), row["skin_rev"].clone()), (Some("hearth"), json!(2)), "{row:?}");

    // clearing
    let r = req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(json!({ "id": null }))).await;
    assert_eq!((r.0, r.1["skin"].clone(), r.1["skin_rev"].clone()), (200, Value::Null, json!(3)), "{:?}", r.1);
    assert_eq!(current_skin(&lab), (Value::Null, 3));
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": null }))).await;
    assert_eq!((r.0, r.1["skin_rev"].clone()), (200, json!(2)));
    // lab is chosen again for the restart check
    req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(choice.clone())).await;
    assert_eq!(current_skin(&lab).1, 4);

    // lab's brain restarts: load_choice reads data/skin.json
    let lab2 = state("skin-lab-restart", peers_of("lab", "", Some(TOKEN)));
    std::fs::copy(lab.data_dir.join("skin.json"), lab2.data_dir.join("skin.json")).unwrap();
    load_choice(&lab2);
    assert_eq!(current_skin(&lab2), (choice.clone(), 4));
    let lab3 = state("skin-lab-fresh", peers_of("lab", "", Some(TOKEN)));
    load_choice(&lab3);
    assert_eq!(current_skin(&lab3), (Value::Null, 0));
    std::fs::write(lab3.data_dir.join("skin.json"), r#"{"skin":{"id":"../x","sha256":"1","look":"deep"},"rev":9}"#).unwrap();
    load_choice(&lab3);
    assert_eq!(current_skin(&lab3).0, Value::Null, "a damaged file is no choice");

    // home restarts with lab unreachable: the snapshot keeps lab's skin
    let home2 = state("skin-home-restart", peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    std::fs::create_dir_all(home2.data_dir.join("roots")).unwrap();
    std::fs::copy(home.data_dir.join("roots/lab.json"), home2.data_dir.join("roots/lab.json")).unwrap();
    crate::roots::load_snapshots(&home2);
    let h = crate::roots::health(&home2);
    assert_eq!((h[0]["reachable"].clone(), h[0]["skin"]["id"].clone(), h[0]["skin_rev"].clone(), h[0]["caps"]["skins"].clone()), (json!(false), json!("hearth"), json!(4), json!(1)), "{:?}", h[0]);
}

/// A root whose brain is older than skins has no `/root/skin`: the app is told, and `caps` is null.
#[tokio::test]
async fn a_brain_older_than_skins_is_told_apart() {
    use axum::{Router, routing::get};
    let (ol, ourl) = bind().await;
    // an old brain: answers GET /root without skin or caps, knows no skin route
    let old = Router::new().route("/root", get(|| async { axum::Json(json!({ "name": "old", "theme": "terminus", "theme_rev": 3, "models": [], "profiles": [] })) }));
    tokio::spawn(async move { axum::serve(ol, old).await.unwrap() });
    let (hl, hurl) = bind().await;
    let home = state("skin-old-home", peers_of("home", &format!("old={ourl}"), Some(TOKEN)));
    serve(hl, home.clone()).await;
    let sha = install_dir(&hurl, &pack_dir("old", "hearth", DRAWN)).await;
    let r = req("PUT", &format!("{hurl}/root/old/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha, "look": "deep" }))).await;
    assert_eq!(r.0, 404, "{:?}", r.1);
    assert_eq!(r.1["too_old"], true, "{:?}", r.1);
    // its settings say so: caps null, skin null
    let st = req("GET", &format!("{hurl}/root/old/settings"), &[], None).await.1;
    assert_eq!((st["caps"].clone(), st["skin"].clone(), st["skin_rev"].clone()), (Value::Null, Value::Null, json!(0)), "{st:?}");
    // an unreachable root is a bad gateway, not "too old"
    let (cl, curl) = bind().await;
    drop(cl);
    let home_b = state("skin-dead-home", peers_of("home", &format!("dead={curl}"), Some(TOKEN)));
    let (hl2, hurl2) = bind().await;
    serve(hl2, home_b.clone()).await;
    let sha_b = install_dir(&hurl2, &pack_dir("dead", "hearth", DRAWN)).await;
    let r = req("PUT", &format!("{hurl2}/root/dead/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha_b, "look": "deep" }))).await;
    assert_eq!(r.0, 502, "{:?}", r.1);
    // nobody but this computer's app sets a root's skin
    let r = req("PUT", &format!("{hurl}/root/old/skin"), &[("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)], Some(json!({ "id": null }))).await;
    assert_eq!(r.0, 403, "{:?}", r.1);
}

// ── run lines ────────────────────────────────────────────────────────────────

async fn next_line(rx: &mut tokio::sync::broadcast::Receiver<Value>, within: Duration, want: impl Fn(&str, &str) -> bool) -> Option<(String, String)> {
    let end = tokio::time::Instant::now() + within;
    loop {
        match tokio::time::timeout_at(end, rx.recv()).await {
            Ok(Ok(ev)) if ev["type"] == run_lines::EVENT => {
                let (sid, line) = (ev["properties"]["sid"].as_str().unwrap().to_string(), ev["properties"]["line"].as_str().unwrap().to_string());
                if want(&sid, &line) {
                    return Some((sid, line));
                }
            }
            Ok(Ok(_)) => {}
            Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => {}
            _ => return None,
        }
    }
}

#[tokio::test]
async fn the_tree_line_follows_the_sub_sessions_and_the_questions() {
    let st = state("lines-tree", peers_of("home", "", Some(TOKEN)));
    let main = crate::new_session(&st, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string();
    let mut rx = st.bus.subscribe();
    // nothing yet: no line for a tree of zero
    crate::publish(&st, "tree.updated", json!({ "sessionID": main }));
    assert!(next_line(&mut rx, Duration::from_millis(500), |_, l| l.starts_with("tree|")).await.is_none());
    assert_eq!(run_lines::main_counts(&st), json!({ "main": main, "subs": 0, "needs": 0 }));

    // a sub-session starts working
    let kid = crate::new_session(&st, "build it", Some(&main), Some("fix"), None, None)["id"].as_str().unwrap().to_string();
    let other = crate::new_session(&st, "a lead", Some(&main), Some("lead"), None, None)["id"].as_str().unwrap().to_string();
    crate::with_session(&st, &kid, |s| s.info["card"] = json!({ "status": "working" }));
    crate::publish(&st, "tree.updated", json!({ "sessionID": kid, "parentID": main }));
    let got = next_line(&mut rx, Duration::from_secs(2), |_, l| l.starts_with("tree|")).await.expect("a tree line");
    assert_eq!(got, (main.clone(), "tree|{\"needs\":0,\"subs\":1}".to_string()));
    // a burst of events is one line, and an event that changes nothing says nothing
    for _ in 0..5 {
        crate::publish(&st, "session.updated", json!({ "info": { "id": kid } }));
    }
    assert!(next_line(&mut rx, Duration::from_millis(600), |_, l| l.starts_with("tree|")).await.is_none());

    // a run in flight counts like a working card; a second one asks the owner
    st.running.lock().unwrap().insert(other.clone(), std::sync::Arc::new(tokio::sync::Notify::new()));
    crate::with_session(&st, &kid, |s| s.info["card"] = json!({ "status": "blocked", "needs": "ship it? I suggest yes" }));
    crate::publish(&st, "session.status", json!({ "sessionID": other, "status": { "type": "busy" } }));
    let got = next_line(&mut rx, Duration::from_secs(2), |_, l| l.starts_with("tree|")).await.expect("the second line");
    assert_eq!(got.1, "tree|{\"needs\":1,\"subs\":1}", "{got:?}");
    assert_eq!(run_lines::main_counts(&st), json!({ "main": main, "subs": 1, "needs": 1 }));

    // everything ends: back to zero is a line too
    st.running.lock().unwrap().remove(&other);
    crate::with_session(&st, &kid, |s| s.info["card"] = json!({ "status": "done" }));
    crate::publish(&st, "session.idle", json!({ "sessionID": other }));
    let got = next_line(&mut rx, Duration::from_secs(2), |_, l| l.starts_with("tree|")).await.expect("the last line");
    assert_eq!(got.1, "tree|{\"needs\":0,\"subs\":0}");
    // an archived sub-session is no sub-session
    crate::with_session(&st, &kid, |s| {
        s.info["card"] = json!({ "status": "working" });
        s.info["archived"] = json!(true);
    });
    assert_eq!(run_lines::main_counts(&st)["subs"], 0);
}

#[tokio::test]
async fn a_file_part_in_an_owner_message_says_file_in() {
    let st = state("lines-file-in", peers_of("home", "", Some(TOKEN)));
    let main = crate::new_session(&st, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string();
    let mut rx = st.bus.subscribe();
    let parts = json!([{ "type": "text", "text": "look" }, { "type": "file", "mime": "image/png", "filename": "shot\none.png", "url": "/file/x", "hash": "a".repeat(64) }]);
    // a session's, a peer's or a script's message is not the owner handing over a file
    run_lines::file_in(&st, &main, &parts, false);
    assert!(next_line(&mut rx, Duration::from_millis(300), |_, _| true).await.is_none());
    run_lines::file_in(&st, &main, &parts, true);
    assert_eq!(next_line(&mut rx, Duration::from_secs(1), |_, _| true).await, Some((main.clone(), "file|in|shot one.png".to_string())));
    // and the real route: a stored owner turn with a file part
    let (l, url) = bind().await;
    let st2 = state("lines-file-in-route", peers_of("home", "", Some(TOKEN)));
    let sid = crate::new_session(&st2, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string();
    let mut rx2 = st2.bus.subscribe();
    serve(l, st2.clone()).await;
    // (the app's send key marks it the owner's: a bare local post is test traffic, hidden and no file hand-over)
    let body = json!({ "parts": [{ "type": "file", "mime": "text/plain", "filename": "notes.txt", "url": "data:text/plain;base64,aGk=" }], "meta": { "key": "b2d67b5f5c4f42e49d5ef0001cac2dce" } });
    let _ = req("POST", &format!("{url}/session/{sid}/message?async=1"), &DOOR, Some(body)).await;
    assert_eq!(next_line(&mut rx2, Duration::from_secs(3), |_, l| l.starts_with("file|in|")).await, Some((sid, "file|in|notes.txt".to_string())));
}

#[test]
fn artifacts_that_appear_or_change_are_said_once() {
    let a = |n: &str, m: u64| json!({ "name": n, "mtime": m });
    let mut seen = None;
    assert!(run_lines::new_artifacts(&[a("old.html", 10)], &mut seen).is_empty(), "the first look only learns the folder");
    assert!(run_lines::new_artifacts(&[a("old.html", 10)], &mut seen).is_empty());
    assert_eq!(run_lines::new_artifacts(&[a("old.html", 10), a("new.html", 20)], &mut seen), ["new.html"]);
    assert_eq!(run_lines::new_artifacts(&[a("old.html", 30), a("new.html", 20)], &mut seen), ["old.html"], "a rewritten file counts");
    assert!(run_lines::new_artifacts(&[a("old.html", 30), a("new.html", 20)], &mut seen).is_empty());
    assert!(run_lines::new_artifacts(&[a("new.html", 20)], &mut seen).is_empty(), "a removed one says nothing");
}

#[tokio::test]
async fn a_failed_run_says_error_on_its_session() {
    let (st, dir) = crate::fallback_tests::fb_app("http://127.0.0.1:1".into(), crate::profiles::Profiles::load(None), vec!["glm-5.3".into()]);
    let sid = crate::new_session(&st, "[MAIN]", None, None, None, None)["id"].as_str().unwrap().to_string();
    let umsg = crate::make_message(&sid, "user", vec![crate::text_part("hello")]);
    let tid = umsg["info"]["id"].as_str().unwrap().to_string();
    crate::with_session(&st, &sid, |s| s.messages.push(umsg));
    let mut rx = st.bus.subscribe();
    let (tx, _rx) = tokio::sync::mpsc::channel(64);
    let res = crate::run_turn(&st, &sid, &tx, 0, false, &tid).await;
    assert!(res.is_err(), "the upstream is down: {res:?}");
    let got = next_line(&mut rx, Duration::from_secs(5), |_, l| l.starts_with("error|")).await.expect("an error line for the failed run");
    assert_eq!(got.0, sid);
    assert!(got.1.len() > "error|".len() && !got.1.contains('\n'), "{got:?}");

    // a crashed turn (a panic) is a failed run too
    let tid2 = {
        let m = crate::make_message(&sid, "user", vec![crate::text_part("again")]);
        let id = m["info"]["id"].as_str().unwrap().to_string();
        crate::with_session(&st, &sid, |s| s.messages.push(m));
        id
    };
    let cancel = std::sync::Arc::new(tokio::sync::Notify::new());
    let mut ph = crate::make_message(&sid, "assistant", vec![crate::text_part("")]);
    ph["info"]["parentID"] = json!(tid2);
    crate::replace_message(&st, &sid, &ph);
    let _ = crate::close_crashed_turn(&st, &sid, &tid2, &cancel, true).await;
    let got = next_line(&mut rx, Duration::from_secs(2), |_, l| l.contains("crashed")).await.expect("an error line for the crash");
    assert_eq!(got, (sid.clone(), "error|the turn crashed — send the message again".to_string()));
    // an abort the owner asked for is no failure
    let _ = crate::close_crashed_turn(&st, &sid, &tid2, &cancel, false).await;
    assert!(next_line(&mut rx, Duration::from_millis(300), |_, l| l.starts_with("error|")).await.is_none());
    let _ = std::fs::remove_dir_all(dir);
}

/// The brain's own error events on the bus (a proxy of another root's failed run too) become lines.
#[tokio::test]
async fn every_error_event_on_the_bus_becomes_a_line() {
    let st = state("lines-error", peers_of("home", "", Some(TOKEN)));
    let mut rx = st.bus.subscribe();
    crate::publish(&st, "error", json!({ "sessionID": "ses_x", "error": "claude is not signed in\n  run `claude login`" }));
    assert_eq!(next_line(&mut rx, Duration::from_secs(1), |_, _| true).await, Some(("ses_x".into(), "error|claude is not signed in run `claude login`".into())));
    // the line has no sessionID key: the app's watchdog must not read it as the run's own activity
    crate::publish(&st, "error", json!({ "sessionID": "ses_y", "error": "x" }));
    let mut seen = Vec::new();
    while let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
        if ev["type"] == run_lines::EVENT {
            seen.push(ev.to_string());
        }
    }
    assert!(!seen.is_empty() && seen.iter().all(|s| !s.contains("sessionID")), "{seen:?}");
}

/// A real pack from a skin repo (set `YGG_TEST_REAL_PACK=<dir>`; without it the test does nothing):
/// the host's static checks and the kit's `conformance.json` hash must agree on it.
#[test]
fn a_real_pack_passes_the_static_checks_and_has_the_kits_hash() {
    let Some(dir) = std::env::var_os("YGG_TEST_REAL_PACK").map(PathBuf::from) else { return };
    let files = read_dir_pack_for_test(&dir).unwrap_or_else(|e| panic!("{e}"));
    let m = parse_manifest(&files["skin.json"]).unwrap_or_else(|e| panic!("{e:?}"));
    let problems = check_pack(&m, &files);
    assert!(problems.is_empty(), "{problems:?}");
    let conf: Value = serde_json::from_slice(&std::fs::read(dir.join("conformance.json")).unwrap()).unwrap();
    assert_eq!(pack_hash(&files), conf["sha256"].as_str().unwrap(), "the kit's pack hash");
}
