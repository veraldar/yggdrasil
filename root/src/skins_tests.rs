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

fn current_look_of(st: &AppState) -> String {
    crate::roots::current_look(st).0
}

fn manifest(id: &str, kind: &str) -> Value {
    json!({
        "id": id, "name": "Test skin", "version": "1.0.0", "interface": ">=1.0 <2", "kind": kind,
        "slots": ["presence"],
        "looks": ["mochi", "deep"],
        "themes": ["mochi"], "default": "mochi",
        "budget": { "bytes": 300000 },
        "words": "words.json",
        "voice": { "mochi": { "voice": "af_heart", "speed": 1.05 } },
        "preview": "preview.webp"
    })
}

const THEME: &str = r##"{"id":"mochi","desc":"warm cream","scheme":"light","tone":"soft","tokens":{"bg":"#fdf6ee","surface":"#fffaf2","surface-hover":"#f6ead8","border":"rgba(42,34,69,.14)","text":"#2a2245","dim":"#6f6680","success":"#1f7a3f","active":"#9a5a00","danger":"#c23049","info":"#3f5fcf","rule":"solid","tick":0}}"##;

/// Writes `PACK.sha256` of `<repo>/pack` (the canonical list of every file in it).
fn write_sums(repo: &Path) {
    let files = read_files(&repo.join("pack"));
    std::fs::write(repo.join("PACK.sha256"), pack_sums(&files)).unwrap();
}

fn read_files(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    while let Some((d, prefix)) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let rel = format!("{prefix}{}", e.file_name().to_string_lossy());
            if e.path().is_dir() {
                stack.push((e.path(), format!("{rel}/")));
            } else {
                out.insert(rel, std::fs::read(e.path()).unwrap());
            }
        }
    }
    out
}

/// A skin repo directory: `pack/` (a valid drawn pack unless `stage` says otherwise) + `PACK.sha256`,
/// and files outside `pack/` that are not part of what ships.
fn pack_dir(tag: &str, id: &str, stage: &str) -> PathBuf {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("ygg-pack-{tag}-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    for sub in ["pack/stage", "pack/themes", "src"] {
        std::fs::create_dir_all(d.join(sub)).unwrap();
    }
    std::fs::write(d.join("pack/skin.json"), serde_json::to_vec_pretty(&manifest(id, "drawn")).unwrap()).unwrap();
    std::fs::write(d.join("pack/stage/presence.html"), stage).unwrap();
    std::fs::write(d.join("pack/themes/mochi.json"), THEME).unwrap();
    std::fs::write(d.join("pack/words.json"), r#"{"home.title":"Hearth"}"#).unwrap();
    std::fs::write(d.join("pack/preview.webp"), webp()).unwrap();
    std::fs::write(d.join("pack/RECIPE.md"), "how it is built").unwrap();
    std::fs::write(d.join("src/build.py"), "print('not part of the pack')").unwrap();
    std::fs::write(d.join("README.md"), "a skin repo").unwrap();
    write_sums(&d);
    d
}

/// The pack id of a repo directory: sha256 of its `PACK.sha256`.
fn hash_of_dir(d: &Path) -> String {
    pack_id(&std::fs::read(d.join("PACK.sha256")).unwrap())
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

/// The contract's pack id (§2.2): sha256 of `PACK.sha256`, whose lines are `<hex>  <path>` sorted
/// bytewise. Vectors made independently (python hashlib).
#[test]
fn the_pack_id_is_the_sha256_of_the_pack_sums() {
    let h = |l: &[(&str, &[u8])]| pack_id(&pack_sums(&files(l)));
    let t = pack_sums(&files(&[("skin.json", b"{}")]));
    assert_eq!(String::from_utf8(t).unwrap(), "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a  skin.json\n");
    assert_eq!(h(&[("skin.json", b"{}")]), "18d726fc7bcaa7d928fbf54aeed93d751b0f57b513e78534a8c284baeadf768b");
    // order of the input does not matter; "A" < "a" < "a.b" < "a/b" < "b" bytewise
    let a = h(&[("b", b""), ("a", b"x"), ("a/b", b"y"), ("a.b", b"z"), ("A", "é".as_bytes())]);
    let b = h(&[("A", "é".as_bytes()), ("a", b"x"), ("a.b", b"z"), ("a/b", b"y"), ("b", b"")]);
    assert_eq!(a, b);
    let text = String::from_utf8(pack_sums(&files(&[("b", b""), ("a", b"x"), ("a/b", b"y"), ("a.b", b"z"), ("A", "é".as_bytes())]))).unwrap();
    assert_eq!(text.lines().map(|l| l.split_once("  ").unwrap().1).collect::<Vec<_>>(), ["A", "a", "a.b", "a/b", "b"]);
    assert_ne!(h(&[("a", b"1")]), h(&[("a", b"2")]));
}

/// The contract's own vectors (ygg-skin kit/fixtures/hash-vectors.json, copied at the pinned
/// commit): the host's id and `PACK.sha256` text equal the kit's on every one, and every refused
/// pack is refused.
#[test]
fn the_pack_id_agrees_with_the_kits_vectors() {
    use base64::Engine as _;
    let v: Value = serde_json::from_str(include_str!("../fixtures/ygg-skin-hash-vectors.json")).unwrap();
    let load = |vec: &Value| -> BTreeMap<String, Vec<u8>> {
        vec["files"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(p, f)| {
                let bytes = match (f["text"].as_str(), f["b64"].as_str()) {
                    (Some(t), _) => t.as_bytes().to_vec(),
                    (_, Some(b)) => base64::engine::general_purpose::STANDARD.decode(b).unwrap(),
                    _ => panic!("{p}"),
                };
                (p.clone(), bytes)
            })
            .collect()
    };
    let vectors = v["vectors"].as_array().unwrap();
    assert!(vectors.len() >= 5);
    for vec in vectors {
        let name = vec["name"].as_str().unwrap();
        let pack = load(vec);
        assert!(pack.keys().all(|p| contract_path_ok(p)), "{name}");
        let text = pack_sums(&pack);
        assert_eq!(String::from_utf8(text.clone()).unwrap(), vec["text"].as_str().unwrap(), "{name}: PACK.sha256");
        assert_eq!(pack_id(&text), vec["id"].as_str().unwrap(), "{name}");
        assert_eq!(sums_paths(&text).unwrap().len(), pack.len(), "{name}");
        assert!(check_sums(&pack, &text).is_empty(), "{name}");
    }
    for bad in v["invalid"].as_array().unwrap() {
        let pack = load(bad);
        let refused = !pack.contains_key("skin.json") || !pack.keys().all(|p| contract_path_ok(p));
        assert!(refused, "{}: must be refused", bad["name"]);
    }
}

/// The contract's idea of a safe path (kit `safePath`): relative, `/`-separated, no empty, `.` or
/// `..` part, no backslash or control character. (The host keeps a stricter set: `safe_rel_path`.)
fn contract_path_ok(p: &str) -> bool {
    !p.is_empty() && !p.starts_with('/') && !p.contains('\\') && !p.chars().any(|c| c.is_control()) && p.split('/').all(|s| !s.is_empty() && s != "." && s != "..")
}

#[test]
fn a_pack_sums_file_must_be_the_canonical_list_of_the_files() {
    let pack = files(&[("skin.json", b"{}"), ("stage/a.html", b"x")]);
    let good = pack_sums(&pack);
    assert!(check_sums(&pack, &good).is_empty());
    let text = String::from_utf8(good.clone()).unwrap();
    let bad = |t: &str, what: &str| {
        let p = check_sums(&pack, t.as_bytes());
        assert!(p.iter().any(|m| m.contains(what)), "{what}: {p:?}");
    };
    bad(&text.replace("  ", " "), "two spaces");
    bad(&text.replace('\n', "\r\n"), "not in pack/");
    bad(text.trim_end(), "two spaces");
    let mut lines: Vec<&str> = text.lines().collect();
    lines.reverse();
    bad(&(lines.join("\n") + "\n"), "canonical");
    bad(&format!("{}\n", text.lines().next().unwrap()), "not in PACK.sha256");
    bad(&(text.clone() + &format!("{}  ghost.json\n", sha_hex(b""))), "not in pack/");
    let mut changed = pack.clone();
    changed.insert("stage/a.html".into(), b"y".to_vec());
    assert!(!check_sums(&changed, &good).is_empty(), "a changed byte");
}

// ── the static checks ────────────────────────────────────────────────────────

#[test]
fn a_clean_drawn_stage_passes_and_each_rule_refuses() {
    assert!(check_drawn("s.html", DRAWN.as_bytes(), MAX_DRAWN).is_empty(), "{:?}", check_drawn("s.html", DRAWN.as_bytes(), MAX_DRAWN));
    let bad = |stage: &str, what: &str| {
        let p = check_drawn("s.html", stage.as_bytes(), MAX_DRAWN);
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
    assert!(check_drawn("s.html", ok.as_bytes(), MAX_DRAWN).is_empty(), "{:?}", check_drawn("s.html", ok.as_bytes(), MAX_DRAWN));
    // budget
    let big = wrap(&"x".repeat(MAX_DRAWN));
    assert!(check_drawn("s.html", big.as_bytes(), MAX_DRAWN).iter().any(|m| m.contains("300 KB")));
}

#[test]
fn a_live_stage_is_one_file_with_no_network_and_no_webrtc() {
    let live = r#"<!doctype html><html><body><canvas id=c></canvas><script>
      // three.js says: see https://threejs.org/docs — a string, the CSP blocks it anyway
      const u = "https://example.test/x"; const s = a < b && c > d;
      const img = new Image(); img.src = "data:image/png;base64,AA==";
    </script></body></html>"#;
    assert!(check_live("s.html", live.as_bytes(), MAX_LIVE).is_empty(), "{:?}", check_live("s.html", live.as_bytes(), MAX_LIVE));
    let bad = |s: &str, what: &str| {
        let p = check_live("s.html", s.as_bytes(), MAX_LIVE);
        assert!(p.iter().any(|m| m.contains(what)), "{what}: {p:?}");
    };
    bad("<script>new RTCPeerConnection()</script>", "WebRTC");
    bad("<script>new webkitRTCPeerConnection()</script>", "WebRTC");
    bad(r#"<script src="three.js"></script>"#, "src=");
    bad(r#"<script src="https://cdn.test/three.js"></script>"#, "src=");
    bad(r#"<link rel=stylesheet href="a.css">"#, "href=");
    bad(r#"<img src=//cdn.test/a.png>"#, "src=");
    bad(r#"<div data-x="http://x.test"></div>"#, "data-x=");
    assert!(check_live("s.html", br##"<svg xmlns="http://www.w3.org/2000/svg"><use xlink:href="#a"/><image href="data:image/png;base64,AA=="/></svg>"##, MAX_LIVE).is_empty());
    assert!(check_live("s.html", format!("<script>{}</script>", "a".repeat(MAX_LIVE)).as_bytes(), MAX_LIVE).iter().any(|m| m.contains("16384 KB")));
}

#[test]
fn a_manifest_is_validated_and_names_its_files() {
    let ok = parse_manifest(&serde_json::to_vec(&manifest("blob", "drawn")).unwrap()).unwrap();
    assert_eq!(ok.files, ["preview.webp", "skin.json", "stage/presence.html", "themes/mochi.json", "words.json"]);
    assert_eq!((ok.id.as_str(), ok.kind.as_str(), ok.looks.clone(), ok.slots.clone(), ok.default.as_str()), ("blob", "drawn", vec!["mochi".to_string(), "deep".into()], vec!["presence".to_string()], "mochi"));
    // a live skin's stage is `<slot>.live.html`; a plain one has no stage; looks are optional
    let mut live = manifest("vanta", "live");
    live["slots"] = json!(["main"]);
    live["looks"] = Value::Null;
    live["budget"] = Value::Null;
    let m = parse_manifest(&serde_json::to_vec(&live).unwrap()).unwrap();
    assert_eq!((m.stages.clone(), m.looks.len()), (vec!["stage/main.live.html".to_string()], 0));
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
    broken(&|m| m["name"] = json!("x".repeat(41)), "name");
    broken(&|m| m["slots"] = json!({ "presence": "stage/presence.html" }), "slots must be an array");
    broken(&|m| m["slots"] = json!([]), "at least one slot");
    broken(&|m| m["slots"] = json!(["presence", "presence"]), "distinct names");
    broken(&|m| m["slots"] = json!(["lobby"]), "distinct names");
    broken(&|m| m["kind"] = json!("plain"), "no slots");
    broken(&|m| m["looks"] = json!(["Mochi"]), "looks[]");
    broken(&|m| m["themes"] = json!(["mochi", "Ghost"]), "theme ids");
    broken(&|m| m["themes"] = json!(["mochi", "mochi"]), "theme ids");
    broken(&|m| m["themes"] = json!({ "mochi": "themes/mochi.json" }), "themes must be an array");
    broken(&|m| m["default"] = json!("ghost"), "default");
    broken(&|m| m["budget"] = json!({ "bytes": 99999999 }), "budget.bytes");
    broken(&|m| m["words"] = json!("../skin.json"), "words");
    broken(&|m| m["words"] = json!("skin.json"), "words");
    broken(&|m| m["preview"] = json!("/abs.webp"), "preview");
    assert!(parse_manifest(b"not json").is_err() && parse_manifest(b"[]").is_err());
}

fn tweak(theme: &str, from: &str, to: &str) -> String {
    assert!(theme.contains(from), "{from}");
    theme.replace(from, to)
}

#[test]
fn themes_words_preview_and_stray_files_are_checked_in_a_pack() {
    let m = parse_manifest(&serde_json::to_vec(&manifest("blob", "drawn")).unwrap()).unwrap();
    let pack = |theme: &str, words: &str, preview: Vec<u8>| {
        BTreeMap::from([
            ("skin.json".to_string(), serde_json::to_vec(&manifest("blob", "drawn")).unwrap()),
            ("stage/presence.html".to_string(), DRAWN.as_bytes().to_vec()),
            ("themes/mochi.json".to_string(), theme.as_bytes().to_vec()),
            ("words.json".to_string(), words.as_bytes().to_vec()),
            ("preview.webp".to_string(), preview),
        ])
    };
    let good = |theme: &str, words: &str, preview: Vec<u8>| check_pack(&m, &pack(theme, words, preview));
    assert!(good(THEME, "{}", webp()).is_empty());
    let bad_theme = |t: String, what: &str| {
        let p = good(&t, "{}", webp());
        assert!(p.iter().any(|x| x.contains(what)), "{what}: {p:?}");
    };
    bad_theme(tweak(THEME, r#""id":"mochi""#, r#""id":"other""#), "id must be");
    bad_theme(tweak(THEME, r#""scheme":"light""#, r#""scheme":"sepia""#), "scheme");
    bad_theme(tweak(THEME, r##""bg":"#fdf6ee""##, r#""bg":"url(http://x.test/a.png)""#), "bg must be a colour");
    bad_theme(tweak(THEME, r##""bg":"#fdf6ee""##, r#""bg":"red""#), "bg must be a colour");
    bad_theme(tweak(THEME, r##""bg":"#fdf6ee""##, r##""bg":"#fdf6ee;}body{display:none""##), "bg must be a colour");
    bad_theme(tweak(THEME, r#""rule":"solid""#, r#""rule":"zigzag""#), "rule");
    bad_theme(tweak(THEME, r#""tick":0"#, r#""tick":5"#), "tick");
    bad_theme(tweak(THEME, r#""tone":"soft","#, ""), "tone");
    bad_theme(tweak(THEME, r#""rule":"solid","#, ""), "token rule missing");
    bad_theme(tweak(THEME, r#""tick":0}"#, r#""tick":0,"font":"x"}"#), "unknown token");
    bad_theme(tweak(THEME, r#""desc""#, r#""css":"a{}","desc""#), "holds only");
    // the contract's colour pattern: hsl() of numbers, spaces and slashes passes
    assert!(good(&tweak(THEME, r##""#fdf6ee""##, r#""hsl(30 60% 96%)""#), "{}", webp()).is_empty());
    assert!(good("{}", r#"{"a":1}"#, webp()).iter().any(|p| p.contains("words")));
    assert!(good(THEME, "{}", b"GIF89a....................".to_vec()).iter().any(|p| p.contains("webp")));
    let mut big = webp();
    big.resize(MAX_PREVIEW + 1, 0);
    assert!(good(THEME, "{}", big).iter().any(|p| p.contains("200 KB")));
    // a named file that is missing; a stage nobody names; a script outside stage/; a path the host will not keep; the skin's own budget
    let p = check_pack(&m, &BTreeMap::from([("skin.json".to_string(), vec![]), ("README.md".to_string(), vec![])]));
    assert!(p.iter().any(|x| x.contains("stage/presence.html: named by skin.json")) && !p.iter().any(|x| x.contains("README.md")), "{p:?}");
    let mut f = pack(THEME, "{}", webp());
    f.insert("stage/home.html".into(), DRAWN.as_bytes().to_vec());
    f.insert("lib/a.js".into(), b"1".to_vec());
    f.insert("themes/x.css".into(), b"a{}".to_vec());
    f.insert("img/pre view.webp".into(), webp());
    f.insert("RECIPE.md".into(), b"how".to_vec());
    let p = check_pack(&m, &f);
    for what in ["stage/home.html: a stage file no slot", "lib/a.js: .js files belong in stage/", "themes/x.css: .css files belong in stage/", "pre view.webp: a path this host keeps"] {
        assert!(p.iter().any(|x| x.contains(what)), "{what}: {p:?}");
    }
    assert!(!p.iter().any(|x| x.contains("RECIPE.md")));
    let mut small = manifest("blob", "drawn");
    small["budget"] = json!({ "bytes": 1000 });
    let ms = parse_manifest(&serde_json::to_vec(&small).unwrap()).unwrap();
    let mut f = pack(THEME, "{}", webp());
    f.insert("stage/presence.html".into(), format!("{DRAWN}{}", " ".repeat(2000)).into_bytes());
    assert!(check_pack(&ms, &f).iter().any(|x| x.contains("over the skin's own budget of 1000")));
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
    for n in ["skin.json", "stage/presence.html", "themes/mochi.json", "words.json", "preview.webp", "RECIPE.md", ".pack.sha256"] {
        assert!(stored.join(n).is_file(), "{n}");
    }
    assert_eq!(std::fs::read(stored.join(".pack.sha256")).unwrap(), std::fs::read(dir.join("PACK.sha256")).unwrap());
    assert!(!stored.join("src").exists() && !stored.join("README.md").exists() && !stored.join("PACK.sha256").exists(), "only pack/ is kept");
    // again: idempotent
    let again = req("POST", &format!("{url}/skins/install"), &DOOR, Some(json!({ "dir": dir.display().to_string() }))).await;
    assert_eq!((again.0, again.1["already"].clone()), (200, json!(true)));

    // GET /skins
    let list = req("GET", &format!("{url}/skins"), &[], None).await;
    assert_eq!(list.0, 200);
    let row = &list.1.as_array().unwrap()[0];
    assert_eq!(list.1.as_array().unwrap().len(), 1);
    assert_eq!((row["id"].as_str(), row["sha256"].as_str(), row["kind"].as_str(), row["name"].as_str(), row["version"].as_str()), (Some("hearth"), Some(sha.as_str()), Some("drawn"), Some("Test skin"), Some("1.0.0")));
    assert_eq!((row["looks"].clone(), row["slots"].clone(), row["themes"].clone(), row["default"].clone()), (json!(["mochi", "deep"]), json!(["presence"]), json!(["mochi"]), json!("mochi")));
    assert_eq!((row["words"].as_str(), row["voice"]["mochi"]["voice"].as_str()), (Some("words.json"), Some("af_heart")));
    // the UI set a card is drawn in, in the listing itself; a pack that names none is plain
    assert_eq!(row["ui"].as_str(), Some("plain"));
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
    assert!(String::from_utf8_lossy(&body).contains("\"bg\""));
    // PACK.sha256: the exact bytes whose sha256 is the pack id in the URL, with the pack files' headers
    let (code, h, body) = get_raw(&format!("{url}/skin/{sha}/PACK.sha256"), &[]).await;
    assert_eq!(code, 200);
    assert_eq!(sha_hex(&body), sha, "the served bytes hash to the id in the URL");
    assert_eq!(body, std::fs::read(dir.join("PACK.sha256")).unwrap());
    assert_eq!(h["content-type"], "text/plain; charset=utf-8");
    assert_eq!(h["cache-control"], "private, max-age=31536000, immutable");
    assert_eq!(h["etag"].to_str().unwrap(), format!("\"{sha}\""));
    assert_eq!(h["x-content-type-options"], "nosniff");
    let (code, _, _) = get_raw(&format!("{url}/skin/{sha}/PACK.sha256"), &[("if-none-match", &format!("\"{sha}\""))]).await;
    assert_eq!(code, 304);
    let (code, _, _) = get_raw(&format!("{url}/skin/{}/PACK.sha256", "0".repeat(64)), &[]).await;
    assert_eq!(code, 404, "no such pack, no list");
    let (code, h, _) = get_raw(&format!("{url}/skin/{sha}/RECIPE.md"), &[]).await;
    assert_eq!((code, h["content-type"].to_str().unwrap()), (200, "text/plain; charset=utf-8"));
    let (code, _, _) = get_raw(&format!("{url}/skin/{sha}/stage/presence.html"), &[("if-none-match", &format!("\"{sha}\""))]).await;
    assert_eq!(code, 304);
    // not a pack file, traversal, a made-up hash, a hash that is no hash
    for bad in [format!("{sha}/README.md"), format!("{sha}/.pack.sha256"), format!("{sha}/PACK.sha256/x"), format!("{sha}/pack.sha256"), format!("{sha}/src/build.py"), format!("{sha}/../index.json"),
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
        // (an escaped slash never reaches a route: the gate calls it a bad request)
        let want = if target.contains("%2f") { "400" } else { "404" };
        assert!(text.starts_with(&format!("HTTP/1.0 {want}")) || text.starts_with(&format!("HTTP/1.1 {want}")), "{target}: {}", text.lines().next().unwrap_or_default());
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
    assert!(r.1["error"].as_str().unwrap().contains("pack id mismatch") && r.1["error"].as_str().unwrap().contains(&sha), "{:?}", r.1);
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
    // a file the manifest names that is not in pack/ (PACK.sha256 regenerated: the checks find it)
    let incomplete = pack_dir("incomplete", "hearth4", DRAWN);
    std::fs::remove_file(incomplete.join("pack/words.json")).unwrap();
    write_sums(&incomplete);
    let r = install(json!({ "dir": incomplete.display().to_string() })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].to_string().contains("words.json: named by skin.json"), "{:?}", r.1);
    // PACK.sha256 that does not describe pack/: a byte changed after the list was made, a file added
    let stale = pack_dir("stale", "hearth6", DRAWN);
    std::fs::write(stale.join("pack/words.json"), r#"{"home.title":"Other"}"#).unwrap();
    let r = install(json!({ "dir": stale.display().to_string() })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].to_string().contains("canonical"), "{:?}", r.1);
    let extra = pack_dir("extra", "hearth7", DRAWN);
    std::fs::write(extra.join("pack/note.txt"), "hi").unwrap();
    let r = install(json!({ "dir": extra.display().to_string() })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].to_string().contains("note.txt: in pack/ but not in PACK.sha256"), "{:?}", r.1);
    // a stage no slot names, a script outside stage/
    let loose = pack_dir("loose", "hearth8", DRAWN);
    std::fs::write(loose.join("pack/stage/extra.html"), DRAWN).unwrap();
    std::fs::write(loose.join("pack/run.js"), "1").unwrap();
    write_sums(&loose);
    let r = install(json!({ "dir": loose.display().to_string() })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].to_string().contains("no slot") && r.1["problems"].to_string().contains("run.js"), "{:?}", r.1);
    // a pack with a file named PACK.sha256 in pack/ would shadow the list
    let shadow = pack_dir("shadow", "hearth10", DRAWN);
    std::fs::write(shadow.join("pack/PACK.sha256"), "x").unwrap();
    write_sums(&shadow);
    let r = install(json!({ "dir": shadow.display().to_string() })).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].to_string().contains("pack's own list"), "{:?}", r.1);
    // no PACK.sha256, no pack/
    let nosums = pack_dir("nosums", "hearth9", DRAWN);
    std::fs::remove_file(nosums.join("PACK.sha256")).unwrap();
    assert_eq!(install(json!({ "dir": nosums.display().to_string() })).await.0, 422);
    let nopack = pack_dir("nopack", "hearth9", DRAWN);
    std::fs::rename(nopack.join("pack"), nopack.join("elsewhere")).unwrap();
    assert_eq!(install(json!({ "dir": nopack.display().to_string() })).await.0, 422);
    // a symlink where a pack file should be (the list made over the link's target)
    #[cfg(unix)]
    {
        let linked = pack_dir("linked", "hearth5", DRAWN);
        std::fs::remove_file(linked.join("pack/words.json")).unwrap();
        std::os::unix::fs::symlink("/etc/hostname", linked.join("pack/words.json")).unwrap();
        assert_eq!(install(json!({ "dir": linked.display().to_string() })).await.0, 422);
    }
    // a repo line: a branch name, a short hash, a bad repo, no pack id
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
    // a later commit changes the stage and its list: the pin still gets the first
    std::fs::write(repo.join("pack/stage/presence.html"), format!("{DRAWN}<!-- later -->")).unwrap();
    write_sums(&repo);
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
    assert!(!stored.join("README.md").exists() && !stored.join("src").exists(), "files outside pack/ are not part of the pack");
    assert!(stored.join("RECIPE.md").is_file(), "every file of pack/ is");
    let list = req("GET", &format!("{url}/skins"), &[], None).await;
    assert_eq!(list.1[0]["source"], json!({ "repo": "acme/skin-hearth", "commit": commit }));
    // the later commit under the first one's hash: refused, nothing new stored
    let later = git(&repo, &["rev-parse", "HEAD"]);
    let r = install(&later, &sha).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["error"].as_str().unwrap().contains("pack id mismatch"), "{:?}", r.1);
    // the later commit with a PACK.sha256 that does not describe its pack/
    std::fs::write(repo.join("pack/stage/presence.html"), format!("{DRAWN}<!-- later still -->")).unwrap();
    git(&repo, &["commit", "-q", "-am", "stale list"]);
    let stale = git(&repo, &["rev-parse", "HEAD"]);
    let stale_id = hash_of_dir(&repo);
    let r = install(&stale, &stale_id).await;
    assert_eq!(r.0, 422, "{:?}", r.1);
    assert!(r.1["problems"].to_string().contains("canonical"), "{:?}", r.1);
    // a symlink in pack/ is refused, not followed
    #[cfg(unix)]
    {
        std::fs::remove_file(repo.join("pack/words.json")).unwrap();
        std::os::unix::fs::symlink("../../../../etc/hostname", repo.join("pack/words.json")).unwrap();
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "-m", "link"]);
        let linked = git(&repo, &["rev-parse", "HEAD"]);
        let r = install(&linked, &"c".repeat(64)).await;
        assert_eq!(r.0, 422, "{:?}", r.1);
        assert!(r.1["problems"].to_string().contains("not a regular file"), "{:?}", r.1);
    }
    // a commit the repo does not have
    let r = install(&"b".repeat(40), &sha).await;
    assert_eq!(r.0, 502, "{:?}", r.1);
    // no scratch left behind
    let left: Vec<String> = std::fs::read_dir(home.data_dir.join("skins")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with('.')).collect();
    assert!(left.is_empty(), "{left:?}");
    let _ = std::fs::remove_dir_all(&base);
}

// ── the registry ─────────────────────────────────────────────────────────────

fn reg_line(id: &str, n: char) -> Value {
    json!({ "id": id, "repo": format!("acme/skin-{id}"), "commit": n.to_string().repeat(40), "sha256": n.to_string().repeat(64), "version": "1.0.0", "kind": "drawn", "interface": ">=1.0 <2" })
}

#[test]
fn a_registry_line_that_could_not_be_installed_is_dropped() {
    let read = |v: &Value| registry_lines(v.to_string().as_bytes()).unwrap();
    let mut named = reg_line("hearth", 'a');
    named["name"] = json!("  Hearth  ");
    let (lines, dropped) = read(&json!([named, reg_line("yggdrasil", 'b'), reg_line("moss", 'c')]));
    assert_eq!(dropped, 0, "the built-in is left out, it is not a bad line");
    assert_eq!(lines[0], json!({ "id": "hearth", "repo": "acme/skin-hearth", "commit": "a".repeat(40), "sha256": "a".repeat(64), "kind": "drawn", "version": "1.0.0", "name": "Hearth" }));
    assert_eq!(lines[1]["id"], "moss");
    assert!(lines[1].get("name").is_none(), "no name: the app falls back to the id");
    assert_eq!(lines.len(), 2);
    let bad: Vec<(&str, Value)> = vec![
        ("id", json!("../x")),
        ("id", json!("Hearth")),
        ("id", Value::Null),
        ("repo", json!("acme")),
        ("repo", json!("acme/../x")),
        ("repo", json!("--upload-pack=x/y")),
        ("commit", json!("main")),
        ("commit", json!("a".repeat(39))),
        ("commit", json!("A".repeat(40))),
        ("sha256", json!("a".repeat(63))),
        ("sha256", json!("g".repeat(64))),
        ("sha256", Value::Null),
        ("kind", json!("script")),
        ("kind", Value::Null),
    ];
    for (key, value) in bad {
        let mut l = reg_line("hearth", 'a');
        l[key] = value.clone();
        let (lines, dropped) = read(&json!([l, reg_line("moss", 'c')]));
        assert_eq!((lines.len(), dropped), (1, 1), "{key} = {value}: that line goes, the other stays");
        assert_eq!(lines[0]["id"], "moss");
    }
    // a name or a version nobody could read costs the word, not the line
    for name in [json!(""), json!("x".repeat(41)), json!("a\nb"), json!(7)] {
        let mut l = reg_line("hearth", 'a');
        l["name"] = name.clone();
        l["version"] = json!("<b>1</b>");
        let (lines, dropped) = read(&json!([l]));
        assert_eq!((lines.len(), dropped), (1, 0));
        assert!(lines[0].get("name").is_none() && lines[0].get("version").is_none(), "{name}");
    }
    assert_eq!(read(&json!([reg_line("hearth", 'a'), "x", reg_line("hearth", 'a')])).1, 2, "a word and a second copy");
    assert!(registry_lines(b"{}").is_none() && registry_lines(b"<html>").is_none(), "not a list");
}

#[tokio::test]
async fn the_registry_is_read_from_main_and_the_last_good_copy_outlives_the_network() {
    const MIN: u64 = 60_000;
    let base = std::env::temp_dir().join(format!("ygg-skin-reg-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    let git = |args: &[&str]| {
        let o = std::process::Command::new("git").arg("-C").arg(&base).args(["-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
        assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
    };
    let put = |text: &str| {
        std::fs::write(base.join("registry.json"), text).unwrap();
        git(&["add", "-A"]);
        git(&["commit", "-q", "-m", "list"]);
    };
    git(&["init", "-q", "-b", "main"]);
    put(&json!([reg_line("hearth", 'a')]).to_string());
    // what is checked out there does not matter: main is what is read
    git(&["checkout", "-q", "-b", "draft"]);
    put(&json!([reg_line("draft", 'd')]).to_string());
    git(&["checkout", "-q", "main"]);
    git(&["symbolic-ref", "HEAD", "refs/heads/draft"]);
    let url = format!("file://{}", base.display());
    let nowhere = format!("file://{}/gone", base.display());
    let ids = |v: &Value| v["lines"].as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let (home, _) = home_with_routes("skin-reg").await;

    // never read yet and no network: an empty list with a reason, no error
    let t = 1_000_000_000;
    let r = registry(&home, &nowhere, true, t).await;
    assert_eq!((ids(&r), r["reason"].as_str()), (vec![], Some(REGISTRY_UNREACHED)));
    // the net is asked again only after a pause
    assert_eq!(ids(&registry(&home, &url, true, t + 29_000).await), Vec::<String>::new());
    let r = registry(&home, &url, true, t + 31_000).await;
    assert_eq!((ids(&r), &r["reason"], r["at"].as_u64()), (vec!["hearth".to_string()], &Value::Null, Some(t + 31_000)));

    // main moves on: the kept copy for ten minutes, then the new list
    let t = t + 31_000;
    git(&["symbolic-ref", "HEAD", "refs/heads/main"]);
    put(&json!([reg_line("hearth", 'a'), reg_line("moss", 'c')]).to_string());
    assert_eq!(ids(&registry(&home, &url, true, t + 9 * MIN).await), ["hearth"]);
    assert_eq!(ids(&registry(&home, &url, true, t + 11 * MIN).await), ["hearth", "moss"]);

    // no network later: the last good copy, and why it may be old
    let t = t + 22 * MIN;
    let r = registry(&home, &nowhere, true, t).await;
    assert_eq!((ids(&r), r["reason"].as_str()), (vec!["hearth".to_string(), "moss".to_string()], Some(REGISTRY_UNREACHED)));
    // a list nobody can read: the same, in its own words
    put("not a list");
    let r = registry(&home, &url, true, t + MIN).await;
    assert_eq!((ids(&r).len(), r["reason"].as_str()), (2, Some(REGISTRY_INVALID)));
    // it is back
    put(&json!([reg_line("fern", 'e')]).to_string());
    let r = registry(&home, &url, true, t + 2 * MIN).await;
    assert_eq!((ids(&r), &r["reason"]), (vec!["fern".to_string()], &Value::Null));
    let left: Vec<String> = std::fs::read_dir(home.data_dir.join("skins")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert_eq!(left, ["registry.json"], "no scratch left behind");
    let _ = std::fs::remove_dir_all(&base);
}

#[tokio::test]
async fn the_registry_is_for_the_home_roots_own_app() {
    let (home, url) = home_with_routes("skin-reg-peer").await;
    // a kept copy, so that no arm of this test asks the network
    std::fs::create_dir_all(home.data_dir.join("skins")).unwrap();
    std::fs::write(home.data_dir.join("skins/registry.json"), json!({ "lines": [reg_line("hearth", 'a')], "dropped": 0, "at": crate::now_ms(), "reason": null }).to_string()).unwrap();
    let r = req("GET", &format!("{url}/skins/registry"), &[], None).await;
    assert_eq!((r.0, &r.1["lines"][0]["id"]), (200, &json!("hearth")));
    let r = req("GET", &format!("{url}/skins/registry"), &[("x-ygg-via", "wg"), ("x-ygg-peer", TOKEN)], None).await;
    assert_eq!(r.0, 403, "{:?}", r.1);
    assert!(r.1.get("lines").is_none(), "{:?}", r.1);
    // a joined root keeps no library
    let (l, lurl) = bind().await;
    let mut lp = peers_of("lab", "", Some(TOKEN));
    lp.home = Some("home".into());
    let lab = state("skin-reg-lab", lp);
    std::fs::create_dir_all(lab.data_dir.join("skins")).unwrap();
    std::fs::copy(home.data_dir.join("skins/registry.json"), lab.data_dir.join("skins/registry.json")).unwrap();
    serve(l, lab).await;
    let r = req("GET", &format!("{lurl}/skins/registry"), &[], None).await;
    assert_eq!(r.0, 403, "{:?}", r.1);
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
    let choice = json!({ "id": "hearth", "sha256": sha, "look": "deep", "theme": null });
    let yggdrasil = |theme: &str| json!({ "id": "yggdrasil", "sha256": crate::skin_builtin::PACK_ID, "look": null, "theme": theme });

    // nothing chosen: yggdrasil in the root's world, rev 0 — and `caps` says what this brain does
    let root = req("GET", &format!("{hurl}/root"), &[], None).await.1;
    assert_eq!((root["skin"].clone(), root["skin_rev"].clone()), (yggdrasil("aether"), json!(0)));
    assert_eq!(root["caps"], json!({ "skins": 1, "delegating": true, "error": true, "fileIn": true, "fileOut": true, "voice": 1, "mods": 1 }));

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
    assert_eq!(current_skin(&lab).0["id"], "yggdrasil");

    // home sets lab's: lab stores it (it does not hold the bytes and need not), home caches it
    let r = req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(choice.clone())).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert_eq!((r.1["root"].as_str(), r.1["skin"].clone(), r.1["skin_rev"].clone()), (Some("lab"), choice.clone(), json!(1)));
    assert_eq!(current_skin(&lab), (choice.clone(), 1));
    assert!(!lab.data_dir.join("skins").exists(), "lab keeps the choice, not the bytes");
    // the choice sits in root.json beside the world: `skin {id, sha256, theme}` + `skin_rev`
    let rj: Value = serde_json::from_slice(&std::fs::read(lab.data_dir.join("root.json")).unwrap()).unwrap();
    assert_eq!((rj["skin"]["id"].clone(), rj["skin"]["sha256"].clone(), rj["skin"]["theme"].clone(), rj["skin_rev"].clone()), (json!("hearth"), json!(sha), Value::Null, json!(1)), "{rj}");
    assert!(rj["theme"].is_string() && rj["theme_rev"].is_u64() && rj["rev"] == rj["theme_rev"], "the world stays: {rj}");
    assert!(!lab.data_dir.join("skin.json").exists(), "no second file");
    assert!(home.data_dir.join("roots/lab.json").exists());
    // the spec's spelling of the route
    let r = req("PUT", &format!("{hurl}/roots/lab/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha, "look": "mochi" }))).await;
    assert_eq!((r.0, r.1["skin_rev"].clone(), r.1["skin"]["look"].clone()), (200, json!(2), json!("mochi")), "{:?}", r.1);
    let a = lab.data_dir.join("root.json");
    assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(&a).unwrap()).unwrap()["skin_rev"], json!(2));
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
    let lab_world = current_look_of(&lab);
    assert_eq!((r.0, r.1["skin"].clone(), r.1["skin_rev"].clone()), (200, yggdrasil(&lab_world), json!(3)), "{:?}", r.1);
    assert_eq!(current_skin(&lab), (yggdrasil(&lab_world), 3));
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": null }))).await;
    assert_eq!((r.0, r.1["skin_rev"].clone(), r.1["skin"].clone()), (200, json!(2), yggdrasil("aether")));
    // lab is chosen again for the restart check
    req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(choice.clone())).await;
    assert_eq!(current_skin(&lab).1, 4);

    // lab's brain restarts: load_look + load_choice read root.json
    let lab2 = state("skin-lab-restart", peers_of("lab", "", Some(TOKEN)));
    std::fs::copy(lab.data_dir.join("root.json"), lab2.data_dir.join("root.json")).unwrap();
    crate::roots::load_look(&lab2);
    load_choice(&lab2);
    assert_eq!(current_skin(&lab2), (choice.clone(), 4));
    assert_eq!(crate::roots::current_look(&lab2), crate::roots::current_look(&lab), "the world came back too");
    let lab3 = state("skin-lab-fresh", peers_of("lab", "", Some(TOKEN)));
    load_choice(&lab3);
    assert_eq!(current_skin(&lab3).1, 0);
    assert_eq!(current_skin(&lab3).0["id"], "yggdrasil");
    std::fs::write(lab3.data_dir.join("root.json"), r#"{"theme":"drift","rev":3,"skin":{"id":"../x","sha256":"1","look":"deep"},"skin_rev":9}"#).unwrap();
    load_choice(&lab3);
    assert_eq!(current_skin(&lab3).0["id"], "yggdrasil", "a damaged choice is no choice");
    // a root from before addendum 7: `{theme, rev}` in root.json and the choice in data/skin.json
    let old = state("skin-lab-legacy", peers_of("lab", "", Some(TOKEN)));
    std::fs::write(old.data_dir.join("root.json"), r#"{"theme":"drift","rev":3}"#).unwrap();
    std::fs::write(old.data_dir.join("skin.json"), serde_json::to_vec(&json!({ "skin": choice, "rev": 7 })).unwrap()).unwrap();
    crate::roots::load_look(&old);
    load_choice(&old);
    assert_eq!((current_skin(&old), crate::roots::current_look(&old)), ((choice.clone(), 7), ("drift".to_string(), 3)));
    // the next write moves it into root.json, the world untouched
    set_local_skin(&old, None).unwrap();
    let rj: Value = serde_json::from_slice(&std::fs::read(old.data_dir.join("root.json")).unwrap()).unwrap();
    assert_eq!((rj["theme"].clone(), rj["theme_rev"].clone(), rj["skin_rev"].clone(), rj.get("skin").is_none()), (json!("drift"), json!(3), json!(8), true), "{rj}");

    // home restarts with lab unreachable: the snapshot keeps lab's skin
    let home2 = state("skin-home-restart", peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    std::fs::create_dir_all(home2.data_dir.join("roots")).unwrap();
    std::fs::copy(home.data_dir.join("roots/lab.json"), home2.data_dir.join("roots/lab.json")).unwrap();
    crate::roots::load_snapshots(&home2);
    let h = crate::roots::health(&home2);
    assert_eq!((h[0]["reachable"].clone(), h[0]["skin"]["id"].clone(), h[0]["skin_rev"].clone(), h[0]["caps"]["skins"].clone()), (json!(false), json!("hearth"), json!(4), json!(1)), "{:?}", h[0]);
}

/// Owner 12-26, "on sigyn root can not change skin": a v1 joined root (every root the installer joins today) runs its own
/// MAIN (`YGG_ROOT_MAIN=1`) and names no home (`YGG_HOME_ROOT` is v0.9's). It only stores the choice, as a v0.9 one does.
#[tokio::test]
async fn a_v1_joined_root_wears_a_pack_only_home_holds() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("skin-v1-home", peers_of("home", &format!("sigyn={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("sigyn", "", Some(TOKEN));
    lp.own_main = true;
    assert!(lp.home.is_none() && !lp.is_home_root());
    let v1 = state("skin-v1-joined", lp);
    serve(hl, home.clone()).await;
    serve(ll, v1.clone()).await;
    let sha = install_dir(&hurl, &pack_dir("v1", "hearth", DRAWN)).await;
    let choice = json!({ "id": "hearth", "sha256": sha, "look": "deep", "theme": null });
    let r = req("PUT", &format!("{hurl}/roots/sigyn/skin"), &[], Some(choice.clone())).await;
    assert_eq!((r.0, r.1["skin"].clone(), r.1["skin_rev"].clone()), (200, choice.clone(), json!(1)), "{:?}", r.1);
    assert_eq!(current_skin(&v1), (choice.clone(), 1));
    assert!(!v1.data_dir.join("skins").exists(), "it keeps the choice, not the bytes");
    // home still answers for its own library, before anything is sent
    assert_eq!(req("PUT", &format!("{hurl}/roots/sigyn/skin"), &[], Some(json!({ "id": "hearth", "sha256": "1".repeat(64) }))).await.0, 404);
    assert_eq!(current_skin(&v1).1, 1);
    // and back to a world
    let r = req("PUT", &format!("{hurl}/roots/sigyn/skin"), &[], Some(json!({ "id": "yggdrasil", "theme": "drift" }))).await;
    assert_eq!((r.0, current_skin(&v1).0["id"].clone(), current_look_of(&v1)), (200, json!("yggdrasil"), "drift".to_string()), "{:?}", r.1);
}

/// A joined root still on 033a3ee4 refuses the pack in its own words: it needs an update; it is not "too old for skins".
#[tokio::test]
async fn a_root_that_asks_for_the_bytes_needs_an_update_and_is_not_too_old() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("skin-asks-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    // no YGG_ROOT_MAIN either: this brain answers for its own library, as every v1 root did (a brain of then: it
    // took the call from any root — today's gate would refuse it before the library, R1227-2)
    let lab = state("skin-asks-lab", peers_of("lab", "", Some(TOKEN)));
    serve(hl, home.clone()).await;
    let old = axum::Router::new().route("/root", axum::routing::get(crate::get_root)).route("/root/skin", axum::routing::put(crate::skins::put_self_skin)).with_state(lab.clone());
    tokio::spawn(async move { axum::serve(ll, old).await.unwrap() });
    let sha = install_dir(&hurl, &pack_dir("asks", "hearth", DRAWN)).await;
    let r = req("PUT", &format!("{hurl}/roots/lab/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha, "look": "deep" }))).await;
    assert_eq!((r.0, r.1["needs_update"].clone(), r.1["too_old"].clone()), (409, json!(true), Value::Null), "{:?}", r.1);
    assert_eq!(current_skin(&lab).1, 0, "nothing was stored");
}

/// A root whose brain is older than skins has no `/root/skin`: the app is told, and `caps` is null.
#[tokio::test]
async fn a_brain_older_than_skins_is_told_apart() {
    use axum::{Router, routing::get};
    let (ol, ourl) = bind().await;
    // an old brain: answers GET /root without skin or caps, knows no skin route
    let old = Router::new()
        .route("/root", get(|| async { axum::Json(json!({ "name": "old", "theme": "terminus", "theme_rev": 3, "models": [], "profiles": [] })) }))
        .route("/root/theme", axum::routing::put(|axum::Json(b): axum::Json<Value>| async move { axum::Json(json!({ "root": "old", "theme": b["theme"], "rev": 4 })) }));
    tokio::spawn(async move { axum::serve(ol, old).await.unwrap() });
    let (hl, hurl) = bind().await;
    let home = state("skin-old-home", peers_of("home", &format!("old={ourl}"), Some(TOKEN)));
    serve(hl, home.clone()).await;
    let sha = install_dir(&hurl, &pack_dir("old", "hearth", DRAWN)).await;
    let r = req("PUT", &format!("{hurl}/root/old/skin"), &[], Some(json!({ "id": "hearth", "sha256": sha, "look": "deep" }))).await;
    assert_eq!(r.0, 404, "{:?}", r.1);
    assert_eq!(r.1["too_old"], true, "{:?}", r.1);
    // yggdrasil is all an old brain wears: a world goes by its old route, clearing is nothing to do
    let r = req("PUT", &format!("{hurl}/root/old/skin"), &[], Some(json!({ "id": "yggdrasil", "theme": "drift" }))).await;
    assert_eq!((r.0, r.1["skin"]["theme"].clone(), r.1["skin"]["id"].clone()), (200, json!("drift"), json!("yggdrasil")), "{:?}", r.1);
    let r = req("PUT", &format!("{hurl}/root/old/skin"), &[], Some(json!({ "id": null }))).await;
    assert_eq!((r.0, r.1["skin"]["id"].clone()), (200, json!("yggdrasil")), "{:?}", r.1);
    let r = req("PUT", &format!("{hurl}/root/old/skin"), &[], Some(json!({ "id": "yggdrasil" }))).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    // its settings say so: caps null, skin the default
    let st = req("GET", &format!("{hurl}/root/old/settings"), &[], None).await.1;
    assert_eq!((st["caps"].clone(), st["skin"].clone(), st["skin_rev"].clone()), (Value::Null, json!({ "id": "yggdrasil", "sha256": crate::skin_builtin::PACK_ID, "look": null, "theme": "terminus" }), json!(0)), "{st:?}");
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

// ── yggdrasil: today's look is a skin (addendum 3) ───────────────────────────

fn ygg_manifest() -> Value {
    json!({
        "id": "palette", "name": "Palette", "version": "1.0.0", "interface": ">=1.0 <2", "kind": "plain",
        "slots": [], "words": "words.json", "preview": "preview.webp",
        "themes": ["dusk", "dawn"], "default": "dusk"
    })
}

fn ygg_dir(tag: &str, id: &str) -> PathBuf {
    static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let d = std::env::temp_dir().join(format!("ygg-nostage-{tag}-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(d.join("pack/themes")).unwrap();
    let mut m = ygg_manifest();
    m["id"] = json!(id);
    std::fs::write(d.join("pack/skin.json"), serde_json::to_vec_pretty(&m).unwrap()).unwrap();
    std::fs::write(d.join("pack/themes/dusk.json"), THEME.replace("mochi", "dusk")).unwrap();
    std::fs::write(d.join("pack/themes/dawn.json"), THEME.replace("mochi", "dawn")).unwrap();
    std::fs::write(d.join("pack/words.json"), "{}").unwrap();
    std::fs::write(d.join("pack/preview.webp"), webp()).unwrap();
    write_sums(&d);
    d
}

#[test]
fn a_plain_skin_has_no_stage_and_its_themes_are_the_contracts() {
    let ok = parse_manifest(&serde_json::to_vec(&ygg_manifest()).unwrap()).unwrap_or_else(|e| panic!("{e:?}"));
    assert!(ok.stages.is_empty() && ok.looks.is_empty() && ok.slots.is_empty());
    assert_eq!(ok.files, ["preview.webp", "skin.json", "themes/dawn.json", "themes/dusk.json", "words.json"]);
    let broken = |edit: &dyn Fn(&mut Value), what: &str| {
        let mut m = ygg_manifest();
        edit(&mut m);
        let p = parse_manifest(&serde_json::to_vec(&m).unwrap()).err().unwrap_or_else(|| panic!("{what} passed"));
        assert!(p.iter().any(|x| x.contains(what)), "{what}: {p:?}");
    };
    broken(&|m| m["default"] = json!("noon"), "default");
    broken(&|m| m["slots"] = json!(["home"]), "no slots");
    // a skin with no theme at all is allowed (the contract: themes may be empty)
    let mut none = ygg_manifest();
    none["themes"] = json!([]);
    none.as_object_mut().unwrap().remove("default");
    assert!(parse_manifest(&serde_json::to_vec(&none).unwrap()).is_ok());
    // a stage skin without looks is fine too: looks are optional
    let mut staged = manifest("blob", "drawn");
    staged.as_object_mut().unwrap().remove("looks");
    assert!(parse_manifest(&serde_json::to_vec(&staged).unwrap()).is_ok());
}

#[tokio::test]
async fn worlds_move_under_the_yggdrasil_skin_and_each_route_keeps_the_other_in_step() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("ygg-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let lab = state("ygg-lab", lp);
    crate::roots::load_look(&home);
    crate::roots::load_look(&lab);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    let ygg = |theme: &str| json!({ "id": "yggdrasil", "sha256": crate::skin_builtin::PACK_ID, "look": null, "theme": theme });
    let get = |url: String| async move { req("GET", &url, &[], None).await.1 };
    let sha = install_dir(&hurl, &ygg_dir("palette", "palette")).await;

    // a root that never chose wears yggdrasil in its world, whatever the world is
    let root = get(format!("{hurl}/root")).await;
    assert_eq!((root["skin"].clone(), root["theme"].clone()), (ygg("aether"), json!("aether")));

    // the old route: a world is the yggdrasil skin in it
    let r = req("PUT", &format!("{hurl}/root/theme"), &[], Some(json!({ "theme": "terminus" }))).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    let root = get(format!("{hurl}/root")).await;
    assert_eq!((root["skin"].clone(), root["theme"].clone()), (ygg("terminus"), json!("terminus")));
    let rev1 = root["skin_rev"].as_u64().unwrap();
    assert!(rev1 >= 1, "a world is a skin change: {root:?}");

    // the new route: the skin with a theme is the world
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "yggdrasil", "theme": "utopia" }))).await;
    assert_eq!((r.0, r.1["skin"].clone()), (200, ygg("utopia")), "{:?}", r.1);
    let root = get(format!("{hurl}/root")).await;
    assert_eq!((root["theme"].clone(), root["skin"].clone()), (json!("utopia"), ygg("utopia")));
    assert!(root["theme_rev"].as_u64().unwrap() > 1 && root["skin_rev"].as_u64().unwrap() > rev1);
    let settings = get(format!("{hurl}/root/home/settings")).await;
    assert_eq!((settings["theme"].clone(), settings["skin"].clone()), (json!("utopia"), ygg("utopia")));

    // another skin: the world stays stored, as its fallback — the reported skin is the other one
    let pal = json!({ "id": "palette", "sha256": sha, "look": null, "theme": "dawn" });
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "palette", "sha256": sha, "theme": "dawn" }))).await;
    assert_eq!((r.0, r.1["skin"].clone()), (200, pal.clone()), "{:?}", r.1);
    let root = get(format!("{hurl}/root")).await;
    assert_eq!((root["theme"].clone(), root["skin"].clone()), (json!("utopia"), pal.clone()), "the world is kept: {root:?}");
    let rj: Value = serde_json::from_slice(&std::fs::read(home.data_dir.join("root.json")).unwrap()).unwrap();
    assert_eq!((rj["theme"].clone(), rj["skin"]["id"].clone(), rj["skin"]["theme"].clone()), (json!("utopia"), json!("palette"), json!("dawn")), "last world kept beside the skin: {rj}");
    // a theme the skin has not, a look where it has none, a world that is not one, a skin with no hash
    let bad = |b: Value| {
        let url = format!("{hurl}/root/skin");
        async move { req("PUT", &url, &[], Some(b)).await.0 }
    };
    assert_eq!(bad(json!({ "id": "palette", "sha256": sha, "theme": "noon" })).await, 400);
    assert_eq!(bad(json!({ "id": "palette", "sha256": sha, "look": "deep" })).await, 400);
    assert_eq!(bad(json!({ "id": "yggdrasil", "theme": "neon" })).await, 400);
    assert_eq!(bad(json!({ "id": "yggdrasil", "look": "deep" })).await, 400);
    assert_eq!(bad(json!({ "id": "palette" })).await, 400);
    assert_eq!(get(format!("{hurl}/root")).await["skin"], pal, "refusals change nothing");
    // a world picked on the old route takes the root off the other skin
    let r = req("PUT", &format!("{hurl}/root/theme"), &[], Some(json!({ "theme": "drift" }))).await;
    assert_eq!(r.0, 200);
    assert_eq!(get(format!("{hurl}/root")).await["skin"], ygg("drift"));
    let rj: Value = serde_json::from_slice(&std::fs::read(home.data_dir.join("root.json")).unwrap()).unwrap();
    assert!(rj.get("skin").is_none() && rj["theme"] == "drift", "yggdrasil is no skin field: {rj}");
    // yggdrasil with no theme: the world as it is; clearing: the same
    req("PUT", &format!("{hurl}/root/skin"), &[], Some(pal.clone())).await;
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": "yggdrasil" }))).await;
    assert_eq!((r.0, r.1["skin"].clone()), (200, ygg("drift")), "{:?}", r.1);
    req("PUT", &format!("{hurl}/root/skin"), &[], Some(pal.clone())).await;
    let r = req("PUT", &format!("{hurl}/root/skin"), &[], Some(json!({ "id": null }))).await;
    assert_eq!(r.1["skin"], ygg("drift"));

    // a joined root: home sets its world through the skin route, and its skin through the theme route
    let r = req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(json!({ "id": "yggdrasil", "theme": "stagnation" }))).await;
    assert_eq!((r.0, r.1["skin"].clone()), (200, ygg("stagnation")), "{:?}", r.1);
    assert_eq!(current_look_of(&lab), "stagnation");
    let h = get(format!("{hurl}/root")).await;
    let row = h["roots"].as_array().unwrap().iter().find(|r| r["name"] == "lab").unwrap();
    assert_eq!((row["theme"].clone(), row["skin"].clone()), (json!("stagnation"), ygg("stagnation")), "{row:?}");
    let lab_choice = json!({ "id": "palette", "sha256": sha, "look": null, "theme": "dusk" });
    let r = req("PUT", &format!("{hurl}/root/lab/skin"), &[], Some(lab_choice.clone())).await;
    assert_eq!((r.0, r.1["skin"].clone()), (200, lab_choice.clone()), "{:?}", r.1);
    assert_eq!((current_look_of(&lab), current_skin(&lab).0), ("stagnation".to_string(), lab_choice.clone()));
    let r = req("PUT", &format!("{hurl}/root/lab/theme"), &[], Some(json!({ "theme": "control" }))).await;
    assert_eq!(r.0, 200, "{:?}", r.1);
    assert_eq!(current_skin(&lab).0, ygg("control"), "lab wears yggdrasil again");
    let st = get(format!("{hurl}/root/lab/settings")).await;
    assert_eq!((st["theme"].clone(), st["skin"].clone()), (json!("control"), ygg("control")), "home's copy follows: {st:?}");
    // lab's own answer, restart: the world and the choice are both in root.json
    let lab2 = state("ygg-lab-restart", peers_of("lab", "", Some(TOKEN)));
    std::fs::copy(lab.data_dir.join("root.json"), lab2.data_dir.join("root.json")).unwrap();
    crate::roots::load_look(&lab2);
    load_choice(&lab2);
    assert_eq!(current_skin(&lab2).0, ygg("control"));
}

/// Rev 3.2 (ADDENDUM-20): each skin keeps its own theme on a root, beside the world. A skin PUT that names `theme` sets only that skin's
/// entry (null = as the phone); one that does not brings back the entry it had. Switching never clears another skin's entry or the world.
#[tokio::test]
async fn per_skin_themes_and_the_world_survive_a_switch() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("pst-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let lab = state("pst-lab", lp);
    crate::roots::load_look(&home);
    crate::roots::load_look(&lab);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    let get = |url: String| async move { req("GET", &url, &[], None).await.1 };
    let a = install_dir(&hurl, &ygg_dir("pst-a", "mochi-ish")).await;
    let b = install_dir(&hurl, &ygg_dir("pst-b", "vanta-ish")).await;
    let put = |root: &'static str, body: Value| {
        let url = format!("{hurl}/roots/{root}/skin");
        async move { req("PUT", &url, &[], Some(body)).await }
    };
    for root in ["home", "lab"] {
        let data = |r: &str| -> Value { serde_json::from_slice(&std::fs::read(if r == "home" { home.data_dir.join("root.json") } else { lab.data_dir.join("root.json") }).unwrap()).unwrap() };
        let read = |r: &str| {
            let url = if r == "home" { format!("{hurl}/root") } else { format!("{hurl}/root/lab/settings") };
            async move { get(url).await }
        };
        // yggdrasil in terminus, then A in dusk, B in dawn
        assert_eq!(put(root, json!({ "id": "yggdrasil", "theme": "terminus" })).await.0, 200);
        let r = put(root, json!({ "id": "mochi-ish", "sha256": a, "theme": "dusk" })).await;
        assert_eq!((r.0, r.1["skin"]["theme"].clone(), r.1["skin_themes"].clone()), (200, json!("dusk"), json!({ "mochi-ish": "dusk" })), "{:?}", r.1);
        let r = put(root, json!({ "id": "vanta-ish", "sha256": b, "theme": "dawn" })).await;
        assert_eq!((r.0, r.1["skin_themes"].clone()), (200, json!({ "mochi-ish": "dusk", "vanta-ish": "dawn" })), "{:?}", r.1);
        // the world is still terminus, and A still keeps dusk: neither was touched by wearing B
        let v = read(root).await;
        assert_eq!((v["theme"].clone(), v["skin"]["id"].clone(), v["skin_themes"].clone()), (json!("terminus"), json!("vanta-ish"), json!({ "mochi-ish": "dusk", "vanta-ish": "dawn" })), "{root}: {v:?}");
        // back to A with no theme in the body: it comes back in dusk (its own entry), B keeps dawn
        let r = put(root, json!({ "id": "mochi-ish", "sha256": a })).await;
        assert_eq!((r.0, r.1["skin"]["theme"].clone()), (200, json!("dusk")), "{:?}", r.1);
        // yggdrasil again: its world is back, and both entries stay
        let r = put(root, json!({ "id": null })).await;
        assert_eq!(r.0, 200);
        let v = read(root).await;
        assert_eq!((v["skin"]["id"].clone(), v["skin"]["theme"].clone(), v["skin_themes"].clone()), (json!("yggdrasil"), json!("terminus"), json!({ "mochi-ish": "dusk", "vanta-ish": "dawn" })), "{root}: {v:?}");
        // an explicit null is "as the phone" for that skin only
        let r = put(root, json!({ "id": "mochi-ish", "sha256": a, "theme": null })).await;
        assert_eq!((r.0, r.1["skin"]["theme"].clone(), r.1["skin_themes"].clone()), (200, Value::Null, json!({ "mochi-ish": null, "vanta-ish": "dawn" })), "{:?}", r.1);
        // a theme the pack has not is refused on home (nothing changes); yggdrasil never gets an entry
        assert_eq!(put(root, json!({ "id": "mochi-ish", "sha256": a, "theme": "noon" })).await.0, 400);
        assert_eq!(put(root, json!({ "id": "yggdrasil", "theme": "aether" })).await.0, 200);
        let v = read(root).await;
        assert_eq!((v["theme"].clone(), v["skin_themes"].clone()), (json!("aether"), json!({ "mochi-ish": null, "vanta-ish": "dawn" })), "{root}: {v:?}");
        // saved on that root's own computer, in root.json, with the world
        let rj = data(root);
        assert_eq!((rj["skin_themes"].clone(), rj["theme"].clone()), (json!({ "mochi-ish": null, "vanta-ish": "dawn" }), json!("aether")), "{rj}");
    }
    // home's list of roots and its cached copy of lab carry the entries too
    let h = get(format!("{hurl}/root")).await;
    let row = h["roots"].as_array().unwrap().iter().find(|r| r["name"] == "lab").unwrap();
    assert_eq!(row["skin_themes"], json!({ "mochi-ish": null, "vanta-ish": "dawn" }), "{row:?}");
    // a restart reads them back; a junk entry is dropped
    let lab2 = state("pst-lab-restart", peers_of("lab", "", Some(TOKEN)));
    let mut rj: Value = serde_json::from_slice(&std::fs::read(lab.data_dir.join("root.json")).unwrap()).unwrap();
    rj["skin_themes"]["../x"] = json!("dusk");
    rj["skin_themes"]["yggdrasil"] = json!("aether");
    rj["skin_themes"]["bad"] = json!(7);
    std::fs::write(lab2.data_dir.join("root.json"), serde_json::to_vec(&rj).unwrap()).unwrap();
    crate::roots::load_look(&lab2);
    load_choice(&lab2);
    assert_eq!(crate::skins::current_skin_themes(&lab2), json!({ "mochi-ish": null, "vanta-ish": "dawn" }));
}

/// The built-in yggdrasil pack the app ships (`skins/yggdrasil/`, pinned by `scripts/skin-pin.sh`):
/// it passes the host's own install checks, and `skin_builtin.rs` (THEMES, tones, pack id) is what it says.
#[test]
fn the_built_in_yggdrasil_pack_is_what_skin_builtin_says() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../skins/yggdrasil");
    let (files, sums) = read_dir_pack_for_test(&dir).unwrap_or_else(|e| panic!("{e}"));
    assert!(check_sums(&files, &sums).is_empty());
    assert_eq!(pack_id(&sums), crate::skin_builtin::PACK_ID, "skin_builtin.rs is generated from another pack: run scripts/skin-pin.sh");
    let m = parse_manifest(&files["skin.json"]).unwrap_or_else(|e| panic!("{e:?}"));
    let problems = check_pack(&m, &files);
    assert!(problems.is_empty(), "{problems:?}");
    assert_eq!((m.id.as_str(), m.kind.as_str(), m.stages.len(), m.looks.len()), (BUILTIN, "plain", 0, 0));
    assert_eq!(m.themes, crate::roots::THEMES, "the pack's themes are the brain's worlds, in its order");
    assert_eq!(m.default, crate::skin_builtin::DEFAULT_THEME);
    for t in &m.themes {
        let theme: Value = serde_json::from_slice(&files[&format!("themes/{t}.json")]).unwrap();
        assert_eq!(theme["tone"].as_str(), crate::switch::tone_of(t), "{t}: the tone the brain tells a line");
    }
    assert_eq!(crate::switch::tone_of("nowhere"), None);
    // the lock names this very pack
    let lock: Value = serde_json::from_slice(&std::fs::read(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../skins/skins.lock.json")).unwrap()).unwrap();
    assert_eq!(lock["builtin"]["yggdrasil"]["sha256"].as_str(), Some(crate::skin_builtin::PACK_ID));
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

/// A real pack from a skin repo (set `YGG_TEST_REAL_PACK=<repo dir>` with `pack/` + `PACK.sha256`;
/// without it the test does nothing): the host's checks pass it and its `PACK.sha256` is canonical.
#[test]
fn a_real_pack_passes_the_static_checks_and_has_a_canonical_list() {
    let Some(dir) = std::env::var_os("YGG_TEST_REAL_PACK").map(PathBuf::from) else { return };
    let (files, sums) = read_dir_pack_for_test(&dir).unwrap_or_else(|e| panic!("{e}"));
    let m = parse_manifest(&files["skin.json"]).unwrap_or_else(|e| panic!("{e:?}"));
    let mut problems = check_pack(&m, &files);
    problems.extend(check_sums(&files, &sums));
    assert!(problems.is_empty(), "{problems:?}");
}
