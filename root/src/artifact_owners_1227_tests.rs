//! R1227-33: the lab's pages stood in home's artifact list, and home's in the lab's.

use super::*;
use crate::roots::tests::{bind, peers_of, req, serve, state};
use std::time::{Duration, SystemTime};

const TOKEN: &str = "peer-token-of-the-tests";

fn row(name: &str, mtime: u64, size: u64, sha: Option<&str>) -> Value {
    let mut r = json!({ "name": name, "mtime": mtime, "size": size });
    if let Some(s) = sha {
        r["sha256"] = json!(s);
    }
    r
}

fn shelf(root: &str, home: bool, rows: Vec<Value>) -> Shelf {
    Shelf { root: root.into(), home, rows }
}

fn names(s: &Shelf) -> Vec<&str> {
    s.rows.iter().map(|r| r["name"].as_str().unwrap()).collect()
}

/// The pairs of the live folders on 12-27, with their real distances in time.
#[test]
fn a_file_on_two_roots_is_the_first_ones() {
    let mut s = vec![
        shelf(
            "home",
            true,
            vec![
                row("tendon-arm.html", 1_000_006, 83_960, None),  // the publish script: the lab, then home 6 ms later
                row("vanta-cmp.jpg", 500_000, 51_164, None),      // home's, copied to the lab 4 min later
                row("voice-lab-state.md", 300_000, 7_243, None),  // a copy that kept the time
                row("own.html", 1, 1, None),
                row("vanta-svg.html", 100, 87_975, None),         // home's, on the Mac root 3 days later
            ],
        ),
        shelf(
            "lab",
            false,
            vec![
                row("tendon-arm.html", 1_000_000, 83_960, None),
                row("vanta-cmp.jpg", 740_000, 51_164, None),
                row("voice-lab-state.md", 300_000, 7_243, None),
                row("bench.html", 1, 1, None),
            ],
        ),
        shelf("mac", false, vec![row("vanta-svg.html", 900, 87_975, None)]),
    ];
    let copies = settle(&mut s, "home", &HashMap::new());
    assert_eq!(names(&s[0]), ["vanta-cmp.jpg", "own.html", "vanta-svg.html"]);
    assert_eq!(names(&s[1]), ["tendon-arm.html", "voice-lab-state.md", "bench.html"]);
    assert_eq!(names(&s[2]), Vec::<&str>::new());
    assert_eq!(copies.len(), 4, "{copies:?}");
}

#[test]
fn the_same_name_with_other_content_is_two_files() {
    let two = |a: Value, b: Value| vec![shelf("home", true, vec![a]), shelf("lab", false, vec![b])];
    let none = HashMap::new();
    let mut s = two(row("report.html", 2, 10, None), row("report.html", 1, 11, None));
    assert!(settle(&mut s, "home", &none).is_empty(), "another size");
    let mut s = two(row("tone.wav", 2, 10, Some("aa")), row("tone.wav", 1, 10, Some("bb")));
    assert!(settle(&mut s, "home", &none).is_empty(), "the same size, another sound");
    assert_eq!((s[0].rows.len(), s[1].rows.len()), (1, 1));
    let mut s = two(row("tone.wav", 2, 10, Some("aa")), row("tone.wav", 1, 10, Some("aa")));
    assert_eq!(settle(&mut s, "home", &none).len(), 1);
}

#[test]
fn the_folders_own_word_beats_the_times() {
    let said: HashMap<String, String> = [("race.html".to_string(), "lab".to_string()), ("gone.html".to_string(), "lab".to_string())].into();
    // home had it first, and home's copy is even an older version: still the lab's
    let mut s = vec![
        shelf("home", true, vec![row("race.html", 1, 10, None), row("gone.html", 1, 1, None)]),
        shelf("lab", false, vec![row("race.html", 9, 12, None)]),
    ];
    let copies = settle(&mut s, "home", &said);
    assert_eq!(copies, [Copy { at: "home".into(), name: "race.html".into(), owner: "lab".into() }]);
    assert_eq!(names(&s[0]), ["gone.html"], "the lab has no such file: it stays in a list");
    assert_eq!(names(&s[1]), ["race.html"]);
}

/// A file with a time, as `ago` seconds before now.
fn put(st: &AppState, name: &str, body: &str, ago: u64) {
    let dir = st.data_dir.join("artifacts");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(name), body).unwrap();
    let f = std::fs::File::options().write(true).open(dir.join(name)).unwrap();
    f.set_modified(SystemTime::now() - Duration::from_secs(ago)).unwrap();
}

fn listed(v: &Value) -> Vec<String> {
    let mut n: Vec<String> = v["artifacts"].as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap().to_string()).collect();
    n.sort();
    n
}

#[tokio::test]
async fn each_root_lists_its_own_and_the_whole_view_names_the_root() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("owners-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let lab = state("owners-lab", lp);
    // the lab's page with its copy at home; home's page with its copy on the lab; one name, two sounds of one length
    put(&lab, "arm.html", "<h1>arm</h1>", 100);
    put(&home, "arm.html", "<h1>arm</h1>", 99);
    put(&home, "faces.jpg", "faces", 500);
    put(&lab, "faces.jpg", "faces", 200);
    put(&home, "tone.wav", "aaaa", 50);
    put(&lab, "tone.wav", "bbbb", 60);
    put(&home, "plan.html", "plan", 40);
    put(&lab, "bench.mp4", "bench", 10);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    let get = async |path: &str| req("GET", &format!("{hurl}{path}"), &[], None).await;

    let (code, copies) = get("/artifacts/copies").await;
    assert_eq!(code, 200, "{copies}");
    assert_eq!(copies["copies"], json!({ "arm.html": "lab" }), "asked for the first time, it asks the lab before it answers");

    assert_eq!(listed(&get("/root/home/artifacts").await.1), ["faces.jpg", "plan.html", "tone.wav"]);
    let of_lab = get("/root/lab/artifacts").await.1;
    assert_eq!(listed(&of_lab), ["arm.html", "bench.mp4", "tone.wav"]);
    assert_eq!((&of_lab["label"], &of_lab["reachable"]), (&json!("lab"), &json!(true)));

    let all = get("/artifacts").await.1;
    let roots = all["roots"].as_array().unwrap();
    assert_eq!(roots.iter().map(|r| r["root"].as_str().unwrap()).collect::<Vec<_>>(), ["home", "lab"], "{all}");
    assert_eq!(listed(&roots[0]), ["faces.jpg", "plan.html", "tone.wav"]);
    assert_eq!(listed(&roots[1]), ["arm.html", "bench.mp4", "tone.wav"]);
    // no health poll has run here: it has just answered, so it is not "off" (its pages stood greyed for 16 s on the rig)
    assert_eq!(roots[1]["reachable"], true, "{all}");

    // a copy that kept its old time (`cp -p`): older than the last look, as every file here is
    home.config.peers.artifacts_at.store(now_ms() - 2 * NEW_FILE_MS, Ordering::Relaxed);
    put(&lab, "notes.md", "notes", 90_000);
    put(&home, "notes.md", "notes", 90_000);
    let copies = get("/artifacts/copies").await.1;
    assert_eq!(copies["copies"], json!({ "arm.html": "lab", "notes.md": "lab" }));

    // the lab publishes one more, in both folders: home's list leaves it out at the first look
    home.config.peers.artifacts_at.store(now_ms() - 2 * NEW_FILE_MS, Ordering::Relaxed);
    put(&lab, "arm2.html", "two", 1);
    put(&home, "arm2.html", "two", 0);
    let copies = get("/artifacts/copies").await.1;
    assert_eq!(copies["copies"], json!({ "arm.html": "lab", "arm2.html": "lab", "notes.md": "lab" }));

    // another root may ask what lies here, not for the owner's view of every root
    let peer = [("x-ygg-via", "wg"), ("x-ygg-from", "home"), ("x-ygg-peer", TOKEN)];
    assert_eq!(req("GET", &format!("{lurl}/file/artifacts"), &peer, None).await.0, 200);
    let other = [("x-ygg-via", "wg"), ("x-ygg-from", "lab"), ("x-ygg-peer", TOKEN)];
    assert_eq!(req("GET", &format!("{hurl}/artifacts"), &other, None).await.0, 403);

    // home starts again while the lab is off: its files are still the lab's, and still named
    let off = state("owners-home-again", peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN)));
    for (n, b, ago) in [("arm.html", "<h1>arm</h1>", 99), ("plan.html", "plan", 10)] {
        put(&off, n, b, ago);
    }
    std::fs::create_dir_all(off.data_dir.join("roots")).unwrap();
    std::fs::copy(home.data_dir.join("roots/lab.json"), off.data_dir.join("roots/lab.json")).unwrap();
    roots::load_snapshots(&off);
    let (l, url) = bind().await;
    serve(l, off).await;
    let all = req("GET", &format!("{url}/artifacts"), &[], None).await.1;
    assert_eq!(all["copies"], json!({ "arm.html": "lab" }));
    assert_eq!((&all["roots"][1]["root"], &all["roots"][1]["reachable"]), (&json!("lab"), &json!(false)));
    assert!(listed(&all["roots"][1]).contains(&"arm.html".to_string()));
}
