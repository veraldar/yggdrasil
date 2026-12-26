//! A voice per root (voice.rs, skin spec §13): where the choice lives, who may write it, what home keeps of it.

use serde_json::{Value, json};

use crate::roots::tests::{TOKEN, bind, peers_of, req, serve, state};
use crate::{AppState, roots, voice};

/// home and lab, both serving; lab is a joined root of home's.
async fn pair(tag: &str) -> (AppState, AppState, String, String) {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state(&format!("{tag}-home"), peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    lp.home = Some("home".into());
    let lab = state(&format!("{tag}-lab"), lp);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    (home, lab, hurl, lurl)
}

/// what home's `GET /root` says of `lab`
async fn lab_at_home(hurl: &str) -> Value {
    let v = req("GET", &format!("{hurl}/root"), &[], None).await.1;
    v["roots"].as_array().unwrap().iter().find(|r| r["name"] == "lab").unwrap().clone()
}

fn on_disk(st: &AppState) -> Value {
    std::fs::read(st.data_dir.join("voice.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}

#[tokio::test]
async fn a_voice_is_kept_on_its_own_root_and_home_has_a_copy() {
    let (home, lab, hurl, lurl) = pair("voice-keep").await;
    let me = req("GET", &format!("{hurl}/root"), &[], None).await.1;
    assert_eq!((&me["voice"], &me["voice_rev"], &me["caps"]["voice"]), (&json!({}), &json!(0), &json!(1)), "nothing chosen");
    assert!(!home.data_dir.join("voice.json").exists());

    let r = req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": { "en": "bf_emma" } }))).await;
    assert_eq!((r.0, &r.1["voice"], &r.1["voice_rev"]), (200, &json!({ "en": "bf_emma" }), &json!(1)), "{:?}", r.1);
    assert_eq!(on_disk(&lab), json!({ "voice": { "en": "bf_emma" }, "rev": 1 }));
    assert_eq!(on_disk(&home), Value::Null, "home's own choice is untouched");
    assert_eq!(lab_at_home(&hurl).await["voice"], json!({ "en": "bf_emma" }), "at once, before any poll");

    // merged by language; null clears one, `voice: null` both
    req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": { "fr": "ff_siwis" } }))).await;
    assert_eq!(voice::current(&lab), (json!({ "en": "bf_emma", "fr": "ff_siwis" }), 2));
    req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": { "en": null } }))).await;
    assert_eq!(voice::current(&lab).0, json!({ "fr": "ff_siwis" }));
    let s = req("GET", &format!("{hurl}/root/lab/settings"), &[], None).await.1;
    assert_eq!((&s["voice"], &s["voice_rev"]), (&json!({ "fr": "ff_siwis" }), &json!(3)));
    req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": null }))).await;
    assert_eq!(lab_at_home(&hurl).await["voice"], json!({}));

    // home's own, by its name and by the short route
    assert_eq!(req("PUT", &format!("{hurl}/root/home/voice"), &[], Some(json!({ "voice": { "en": "am_michael" } }))).await.0, 200);
    assert_eq!(req("PUT", &format!("{hurl}/root/voice"), &[], Some(json!({ "voice": { "fr": "elise" } }))).await.0, 200);
    assert_eq!(on_disk(&home), json!({ "voice": { "en": "am_michael", "fr": "elise" }, "rev": 2 }));
    assert_eq!(req("GET", &format!("{hurl}/root/home/settings"), &[], None).await.1["voice"], json!({ "en": "am_michael", "fr": "elise" }));
    let _ = lurl;
}

#[tokio::test]
async fn a_voice_outlives_a_restart_a_colour_change_and_a_file_that_cannot_be_read() {
    let (home, lab, hurl, _) = pair("voice-live").await;
    req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": { "en": "bf_emma" } }))).await;
    // root.json is rewritten whole at a colour change (an older brain knows no voice in it): the voice is not in there
    roots::set_local_theme(&lab, "terminus").unwrap();
    let root_json: Value = serde_json::from_slice(&std::fs::read(lab.data_dir.join("root.json")).unwrap()).unwrap();
    assert!(root_json.get("voice").is_none(), "{root_json}");
    *lab.config.peers.voice.lock().unwrap() = (json!({}), 0);
    voice::load(&lab);
    assert_eq!(voice::current(&lab), (json!({ "en": "bf_emma" }), 1), "after a restart");

    // home restarts while lab is off: the last known voice
    let mut p = peers_of("home", "lab=http://127.0.0.1:1", Some(TOKEN));
    p.home = None;
    let again = state("voice-live-again", p);
    std::fs::create_dir_all(again.data_dir.join("roots")).unwrap();
    std::fs::copy(home.data_dir.join("roots/lab.json"), again.data_dir.join("roots/lab.json")).unwrap();
    roots::load_snapshots(&again);
    let lab_row = roots::health(&again).into_iter().find(|r| r["name"] == "lab").unwrap();
    assert_eq!((&lab_row["voice"], &lab_row["reachable"]), (&json!({ "en": "bf_emma" }), &json!(false)));

    // not JSON, or not a choice: none chosen, and the file is left as it is
    for bad in ["{ nope", "[1,2]", r#"{"voice":"bf_emma"}"#] {
        *lab.config.peers.voice.lock().unwrap() = (json!({}), 0);
        std::fs::write(lab.data_dir.join("voice.json"), bad).unwrap();
        voice::load(&lab);
        assert_eq!(voice::current(&lab), (json!({}), 0), "{bad}");
        assert_eq!(std::fs::read_to_string(lab.data_dir.join("voice.json")).unwrap(), bad);
    }
    // a hand-edited id that is no plain id is not passed on
    std::fs::write(lab.data_dir.join("voice.json"), r#"{"voice":{"en":"../x","fr":"elise","de":"a"},"rev":4}"#).unwrap();
    voice::load(&lab);
    assert_eq!(voice::current(&lab), (json!({ "fr": "elise" }), 4));
}

#[tokio::test]
async fn only_this_computer_and_home_change_a_roots_voice() {
    let (home, lab, hurl, lurl) = pair("voice-who").await;
    let wg = |from: &'static str| [("x-ygg-via", "wg"), ("x-ygg-from", from), ("x-ygg-peer", TOKEN)];
    let body = || Some(json!({ "voice": { "en": "bf_emma" } }));
    for other in ["other", "lab"] {
        assert_eq!(req("PUT", &format!("{lurl}/root/voice"), &wg(other), body()).await.0, 403, "{other}");
    }
    assert_eq!(on_disk(&lab), Value::Null, "nothing was saved");
    for from in ["home", "local"] {
        assert_eq!(req("PUT", &format!("{lurl}/root/voice"), &wg(from), body()).await.0, 200, "{from}");
    }
    // nobody over a link changes home's voice, or another root's through home
    for from in ["lab", "local", "home"] {
        assert_eq!(req("PUT", &format!("{hurl}/root/voice"), &wg(from), body()).await.0, 403, "{from}");
        assert_eq!(req("PUT", &format!("{hurl}/root/lab/voice"), &wg(from), body()).await.0, 403, "{from}");
    }
    assert_eq!(on_disk(&home), Value::Null);

    let long = "a".repeat(41);
    let bad = [json!({}), json!({ "voice": {} }), json!({ "voice": "bf_emma" }), json!({ "voice": { "de": "x" } }), json!({ "voice": { "en": 3 } }),
        json!({ "voice": { "en": "" } }), json!({ "voice": { "en": "BF Emma" } }), json!({ "voice": { "en": "../x" } }), json!({ "voice": { "en": long } })];
    let before = on_disk(&lab);
    for b in bad {
        for url in [format!("{hurl}/root/voice"), format!("{hurl}/root/lab/voice"), format!("{lurl}/root/voice")] {
            assert_eq!(req("PUT", &url, &[], Some(b.clone())).await.0, 400, "{b}");
        }
    }
    assert_eq!(on_disk(&lab), before);
}

/// An older lab (no `/root/voice`, no `voice` in its answer) and a lab that is off: nothing is saved, nothing waits.
#[tokio::test]
async fn an_older_root_and_a_root_that_is_off_keep_nothing() {
    let (l, old) = bind().await;
    let app = axum::Router::new().route("/root", axum::routing::get(|| async { axum::Json(json!({ "name": "lab", "theme": "terminus", "theme_rev": 2 })) }));
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    let (hl, hurl) = bind().await;
    let home = state("voice-old", peers_of("home", &format!("lab={old},gone=http://127.0.0.1:1"), Some(TOKEN)));
    serve(hl, home.clone()).await;
    // it had a voice once, then its brain went back to an older release: home forgets the copy with its next answer
    roots::record_peer_root(&home, "lab", 1, &json!({ "name": "lab", "voice": { "en": "bf_emma" }, "voice_rev": 3 }));
    assert_eq!(lab_at_home(&hurl).await["voice"], json!({ "en": "bf_emma" }));
    let s = req("GET", &format!("{hurl}/root/lab/settings"), &[], None).await.1;
    assert_eq!((&s["voice"], &s["theme"]), (&Value::Null, &json!("terminus")));
    assert_eq!(lab_at_home(&hurl).await["voice"], Value::Null);

    let r = req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": { "en": "bf_emma" } }))).await;
    assert_eq!(r.0, 502);
    assert!(r.1["error"].as_str().unwrap().contains("404"), "the app words it as 'needs an update': {}", r.1);
    assert_eq!(lab_at_home(&hurl).await["voice"], Value::Null);
    assert_eq!(req("PUT", &format!("{hurl}/root/gone/voice"), &[], Some(json!({ "voice": { "en": "bf_emma" } }))).await.0, 502);
    assert_eq!(on_disk(&home), Value::Null);
}

/// A root the installer joined (v1) runs its own MAIN and is not told which root is home: home's calls reach it through
/// its own door as `local`. (12-26: it took itself for home and refused every save.)
#[tokio::test]
async fn a_joined_root_that_does_not_know_its_home_takes_homes_word() {
    let ((hl, hurl), (ll, lurl)) = (bind().await, bind().await);
    let home = state("voice-v1-home", peers_of("home", &format!("lab={lurl}"), Some(TOKEN)));
    let mut lp = peers_of("lab", &format!("home={hurl}"), Some(TOKEN));
    lp.own_main = true;
    let lab = state("voice-v1-lab", lp);
    serve(hl, home.clone()).await;
    serve(ll, lab.clone()).await;
    let r = req("PUT", &format!("{hurl}/root/lab/voice"), &[], Some(json!({ "voice": { "en": "bf_emma" } }))).await;
    assert_eq!((r.0, &r.1["voice"]), (200, &json!({ "en": "bf_emma" })), "{:?}", r.1);
    let door = [("x-ygg-via", "wg"), ("x-ygg-from", "local"), ("x-ygg-peer", TOKEN)];
    assert_eq!(req("PUT", &format!("{lurl}/root/voice"), &door, Some(json!({ "voice": null }))).await.0, 200);
    assert_eq!(on_disk(&lab)["voice"], json!({}));
}
