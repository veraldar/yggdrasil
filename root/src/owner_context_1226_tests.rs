//! 12-26 evaluation (R1226-22..26): what the owner said, and what waits on him, in MAIN's context. On the night of
//! 12-25 MAIN asked three times for a yes the owner had given at 18:04 (#9153), eight hours before.
//! (22) `cap_digest_lines` dropped the yes at 00:03, no roll-up held it until 07:03; (23) `collapse_stale_owner` cut
//! MAIN's own recommendation off, and MAIN then recommended the other; (24) `owner_now_line` read the route ledger
//! alone, never the questions the sessions hold; (25) `re_asked` read lines with a `?` alone, and open questions
//! alone; (26) the librarian kept #523, a list of open questions with the answered one in it.

use serde_json::{Value, json};

use super::claim_guard_tests::{Scripted, says, scripted};
use super::*;
use crate::tree::tests::{sess, tree_state};

// ── R1226-22 ────────────────────────────────────────────────────────────────────────────────────────

const YES_9153: &str = "[earlier turn] https://ap.veraldar.org/api/artifact/hands-free-mute-wireframe.html good go => [sent → Voice full-duplex lead] Your yes went in — → **Voice full-duplex lead** builds the bar as drawn, with the mute key, and reports back.";

fn folded(id: &str, digest: &str, n: u64) -> Value {
    let mut m = make_message(id, "user", vec![text_part("stored whole")]);
    m["info"]["time"]["created"] = json!(1_798_218_000_000u64 + n * 60_000);
    m["info"]["meta"]["digest"] = json!(digest);
    if digest.starts_with("[station turn]") {
        m["info"]["meta"]["auto"] = json!(true);
    }
    m
}

fn door(m: &Scripted, digests: &[String]) -> String {
    let main = m.session("[MAIN]", "coordinator", None);
    with_session(&m.st, &main, |s| {
        s.messages.extend(digests.iter().enumerate().map(|(n, d)| folded(&main, d, n as u64)));
        s.messages.push(make_message(&main, "user", vec![text_part("what is up now?")]));
        let mut a = make_message(&main, "assistant", vec![text_part("all quiet")]);
        a["info"]["time"]["completed"] = json!(now_ms());
        s.messages.push(a);
    });
    main
}

fn context_of(m: &Scripted, main: &str) -> (Vec<String>, usize) {
    let msgs = m.st.sessions.lock().unwrap()[main].messages.clone();
    let (convo, dropped) = assemble(&m.st, main, &msgs, Mode::Live);
    (convo.iter().filter_map(|c| c["content"].as_str().map(String::from)).collect(), dropped.fold_lines)
}

/// The yes and 23 station lines: the cut takes the oldest twelve. BASE: the yes is one of them, in no roll-up.
#[tokio::test]
async fn the_owners_yes_stays_until_a_roll_up_holds_it() {
    let m = scripted().await;
    let mut lines = vec![YES_9153.to_string()];
    lines.extend((0..23).map(|n| format!("[station turn] reports: item {n} => noted {n}")));
    let main = door(&m, &lines);
    let (ctx, dropped) = context_of(&m, &main);
    assert!(ctx.iter().any(|c| c.contains("OWNER: ") && c.contains("mute-wireframe.html good go")), "the yes is gone: {ctx:#?}");
    assert_eq!(dropped, 0, "R1229-21: the sessions' lines behind the cut wait for the roll-up too");
    assert!(ctx.iter().any(|c| c.contains("item 0 =>")) && ctx.iter().any(|c| c.contains("item 22 =>")));
    // 12 more: 24 behind the cut, so the reply's roll-up covers them, the yes too — then its line goes
    with_session(&m.st, &main, |s| {
        let more: Vec<Value> = (23..35).map(|n| folded(&main, &format!("[station turn] reports: item {n} => noted {n}"), n)).collect();
        let at = s.messages.len() - 2;
        s.messages.splice(at..at, more);
    });
    assert!(context_of(&m, &main).0.iter().any(|c| c.contains("good go")), "still in no roll-up: still here");
    let (n, (tx, _rx)) = (m.n(), mpsc::channel::<Event>(64));
    rollup_after_reply(&m.st, &main, &tx).await;
    let msgs = m.st.sessions.lock().unwrap()[&main].messages.clone();
    let at = last_compaction(&msgs);
    assert!(is_compaction(&msgs[at]) && msgs[..at].iter().any(|x| x["info"]["meta"]["digest"] == YES_9153), "the roll-up covers the yes ({} calls)", m.n() - n);
    assert!(!context_of(&m, &main).0.iter().any(|c| c.contains("good go")), "covered: its line is not carried beside the roll-up");
    let _ = std::fs::remove_dir_all(&m.dir);
}

/// Roll-ups that keep failing do not let the context grow without end.
#[test]
fn the_kept_owner_lines_are_bounded_and_the_newest() {
    let mut convo: Vec<Value> = (0..200).map(|i| json!({ "role": "user", "content": format!("[earlier turn] OWNER: item {i} => ok") })).collect();
    let behind = digest_drop_count(200);
    assert_eq!(cap_digest_lines(&mut convo), behind - OWNER_LINES_KEEP);
    assert_eq!(convo[0]["content"], format!("[earlier turn] OWNER: item {} => ok", behind - OWNER_LINES_KEEP));
}

// ── R1226-23 ────────────────────────────────────────────────────────────────────────────────────────

const R8931: &str = "Online, the last few weeks all landed on the same few words, and none of them is \"mods\": **MCP Apps** (the spec behind interactive UI served from a server, the closest match to what you're building), **plugins** (bundles installed into a host).\n\nMy opinion: **\"apps\" is the better name.** Your thing is literally its own repo, its own page, its own icon.\n\nSay \"apps\" and the leads use it everywhere; say \"mods\" and nothing changes.";
const R9058: &str = "The lead is holding on the question \"are the mods right as drawn?\" and won't accept a new instruction while it's open, so the name is yours alone to settle: **my recommendation is to keep \"mods\"** — it matches the `ygg-mod-kanban` names you already have. The other one I'd put up against it is **\"apps\"**.\n\nSay \"keep mods\" (or name the one you want) and the lead draws the page that way.";

fn fold_of(reply: &str) -> String {
    let t0 = 1_798_190_000_000u64;
    let mut msgs = Vec::new();
    for (n, (ask, said)) in [("so we keep mods or use an other name?", reply), ("ok", "Noted."), ("and the tree?", "It is drawn.")].iter().enumerate() {
        let mut u = make_message("main", "user", vec![text_part(ask)]);
        u["info"]["time"]["created"] = json!(t0 + n as u64 * 60_000);
        let mut a = make_message("main", "assistant", vec![text_part(said)]);
        a["info"]["time"]["created"] = json!(t0 + n as u64 * 60_000 + 1_000);
        a["info"]["time"]["completed"] = json!(t0 + n as u64 * 60_000 + 2_000);
        a["info"]["parentID"] = u["info"]["id"].clone();
        msgs.extend([u, a]);
    }
    collapse_stale_owner(&mut msgs);
    msgs[0]["info"]["meta"]["digest"].as_str().expect("folded").to_string()
}

/// BASE: both lines end in the cut of the first 160 characters, the pick after it.
#[test]
fn a_folded_reply_keeps_what_main_recommended() {
    let d = fold_of(R8931);
    assert!(d.contains("[you advised: My opinion: **\"apps\" is the better name.**]"), "{d}");
    let d = fold_of(R9058);
    assert!(d.contains("[you advised: my recommendation is to keep \"mods\"** — it matches"), "{d}");
    // said within the cut: not said twice
    let d = fold_of("I'd keep \"mods\". The rest is a rename.");
    assert!(d.ends_with("=> I'd keep \"mods\". The rest is a rename."), "{d}");
    // a lead's suggestion is the lead's
    let long = "x".repeat(170);
    let d = fold_of(&format!("{long}\nWaiting on you — **Skin app-map lead**: Do we keep the name \"mods\"? I suggest yes."));
    assert!(!d.contains("you advised"), "{d}");
    let d = fold_of(&format!("{long}\nTwo calls are left: the layer lead's design (\"I suggest yes on the roots-list mockup\") and the icon pick."));
    assert!(!d.contains("you advised"), "{d}");
}

// ── R1226-24, -25: a night like 12-25 ──────────────────────────────────────────────────────────────

const Q_MUTE: &str = "Shall I build the mute key as drawn? I suggest yes.";
const Q_RESTART: &str = "May I restart the Mac's speech service once with the new setting? Voice would be out for about 10 seconds, I'd do it while nobody is speaking, and it can be undone the same way. I suggest yes.";
const Q_PUBLISH: &str = "Once it runs well on your own desktop, may I publish it as a release that anyone with Omarchy and their own Yggdrasil root can install with one command? I suggest yes.";

/// MAIN's record: each question's own wake (`meta.ask`); the mute key is answered, the other two are open.
fn night(tag: &str) -> AppState {
    let st = tree_state(&format!("owner-context-{tag}"));
    let mut g = st.sessions.lock().unwrap();
    let (k, mut main) = sess("main", "[MAIN]", None, json!({}));
    main.info["agent"] = json!("coordinator");
    for (n, q) in [Q_MUTE, Q_PUBLISH, Q_RESTART].iter().enumerate() {
        let mut w = make_message("main", "user", vec![text_part("[inbox] …")]);
        w["info"]["meta"] = json!({ "auto": true, "internal": true, "events": [format!("e{n}")], "ask": { "line": format!("Waiting on you — **lead**: {q}"), "needs": q, "from": ["voice"] } });
        main.messages.push(w);
    }
    let mut wake = make_message("main", "user", vec![text_part("[inbox] Reports from your sessions")]);
    wake["info"]["id"] = json!("msg_wake");
    wake["info"]["meta"] = json!({ "auto": true, "internal": true, "events": ["e9"] });
    let mut own = make_message("main", "user", vec![text_part("what waits on me?")]);
    own["info"]["id"] = json!("msg_own");
    main.messages.extend([wake, own]);
    g.insert(k, main);
    let at = now_ms() - 3 * 3_600_000;
    for (id, title, parent, card) in [
        ("voice", "Voice full-duplex lead", Some("main"), json!({ "status": "blocked", "needs": Q_RESTART, "needs_at": at, "asked_at": at })),
        ("layer", "Yggdrasil layer", Some("main"), json!({ "status": "blocked", "needs": Q_PUBLISH, "needs_at": at - 60_000, "asked_at": at - 60_000 })),
    ] {
        let (k, s) = sess(id, title, parent, card);
        g.insert(k, s);
    }
    drop(g);
    st
}

fn owner_line(st: &AppState) -> String {
    tree::snapshot(st, "main").lines().find(|l| l.starts_with("Owner's list now")).map(String::from).unwrap_or_default()
}

/// BASE: no ledger, no line; with one, "waiting on the owner: nothing" while two leads wait.
#[test]
fn the_owner_line_holds_the_questions_the_sessions_hold() {
    let st = night("line");
    let line = owner_line(&st);
    let (voice, layer) = (line.find("\"Voice full-duplex lead\": May I restart the Mac's speech service"), line.find("\"Yggdrasil layer\": Once it runs well"));
    assert!(voice.is_some() && layer.is_some() && layer < voice, "both, the oldest first: {line}");
    assert_eq!(line.matches("no answer yet").count(), 2, "{line}");
    assert!(!line.contains("mute key"), "answered: {line}");
    // whose question is it, and is it one
    {
        let mut g = st.sessions.lock().unwrap();
        for (id, title, parent, card) in [
            ("new", "Icon designer", "main", json!({ "status": "blocked", "needs": "Which mark, 1 or 2?" })),
            ("kid", "Voice builder", "voice", json!({ "status": "blocked", "needs": "Which branch, lead?" })),
            ("done", "Old fix", "main", json!({ "status": "done", "needs": "Merge the old fix?", "needs_at": 5, "done_at": 9, "asked_at": 6 })),
            ("gone", "Closed one", "main", json!({ "status": "blocked", "needs": "Close the archive?", "asked_at": 6 })),
            ("lent", "For the hub", "main", json!({ "status": "blocked", "needs": "Ship it on the hub?", "asked_at": 6 })),
        ] {
            let (k, mut s) = sess(id, title, Some(parent), card);
            if id == "gone" {
                s.info["archived"] = json!(true);
            }
            if id == "lent" {
                s.info["report_to"] = json!({ "root": "hub", "session": "ses_x" });
            }
            g.insert(k, s);
        }
    }
    let line = owner_line(&st);
    assert!(line.contains("\"Icon designer\": Which mark, 1 or 2? — not put to them yet"), "{line}");
    for no in ["Which branch", "old fix", "archive?", "on the hub"] {
        assert!(!line.contains(no), "{no}: {line}");
    }
    // his answers reached the sessions: the line says that none is left, against an older roll-up that lists them
    let ev = json!({ "id": "evt_r", "at": now_ms(), "from": "layer", "title": "evaluation", "status": "done", "body": "ROUTE — final:\n1. Owner's call — move omarchy to Ethernet, or the router's 5 GHz to channels 36–48? — the owner, asked once\n" });
    ledger::on_report(&st, "main", &ev);
    for id in ["voice", "layer", "new"] {
        with_session(&st, id, |s| tree::mark_working(&mut s.info));
    }
    let line = owner_line(&st);
    assert!(line.contains("move omarchy to Ethernet") && line.contains("questions still with the owner: none"), "{line}");
}

const N9242: &str = "All three fronts moved while you were away:\n\n- **Voice** — the repeat-audio bug and the slow-start bug are both fixed and live.\n- **Integrator** — the release window is closed, nothing pending; it finished its step and stays open.\n\nWaiting on you, unchanged: the plan's numbers (\"yes 1 2 3 4\", or name one), plus the voice lead's two questions (restart the Mac's two speech services once, and build the mute key as drawn). The Yggdrasil layer lead also asked whether to publish the layer as a one-command install for the other roots — it suggested waiting a few days on your own use first.";
const N9244: &str = "The voice lead's replay on the Mac: 20 plays came back clean, and the worst silence inside a slow reply drops from 11.4 s to 6.9 s, first sound on a short reply from 17.7 s to 14.0 s. Still waiting on you, unchanged: the Mac restart question (\"may I?\" — the speech services get out for ~10 s, undone), the mute key, and the plan's numbers.";
const N9246: &str = "The skins front is now live too: **`20261226-0249-1243fefe`** (03:35) — header editing and the two install buttons, and the per-root voice build is underway on test copies.\n- **Mute key** as drawn (red square on the right, sound bars in the middle) — suggested yes.\n- **The brain plan:** \"yes 1 2 3 4\" or one number at a time.";

fn left(st: &AppState, text: &str) -> Option<(String, bool)> {
    door_asks::re_asked(st, "main", "msg_wake", text).map(|r| (r.left, r.mixed))
}

/// The three replies of the night, as MAIN wrote them (the news shortened). BASE: none of the three is caught.
#[test]
fn a_wake_that_lists_again_what_waits_loses_the_list_and_keeps_the_news() {
    let st = night("again");
    let (l, mixed) = left(&st, N9242).expect("#9242");
    assert!(!mixed && l.contains("release window is closed") && !l.contains("Waiting on you") && !l.contains("mute key"), "{l}");
    let (l, mixed) = left(&st, N9244).expect("#9244");
    assert!(!mixed && l.ends_with("from 17.7 s to 14.0 s.") && l.contains("from 11.4 s to 6.9 s"), "the news before it, whole: {l}");
    let (l, mixed) = left(&st, N9246).expect("#9246");
    assert!(!mixed && l.contains("skins front is now live") && l.contains("brain plan") && !l.contains("Mute key"), "{l}");
    // a stop inside brackets ends nothing (#8622), and a question's suggestion goes with it (#9250)
    assert_eq!(left(&st, "Still waiting on you: R1220-1 (z.ai key: renew vs. swap), R1221-2 (Wi-Fi). The release is out."), Some(("The release is out.".into(), false)));
    let (l, _) = left(&st, "Done.\nWaiting on you — may I restart the Mac's speech service with the new setting? I suggest yes: it can be undone.").unwrap();
    assert_eq!(l, "Done.");
    // the list under such a heading goes with it
    let (l, _) = left(&st, "The gates are green.\n\nStill waiting on your two calls:\n- the mute key\n- the speech restart\n\nThe release follows.").unwrap();
    assert!(l.contains("gates are green") && l.contains("The release follows.") && !l.contains("mute key") && !l.contains("Still waiting"), "{l}");
    // without "still" it must name a question he was given; with other news in the same line it is only marked
    assert_eq!(left(&st, "Waiting on your yes: restarting the Mac's speech service with the new setting."), Some((String::new(), false)));
    let both = "Two things wait on you: restarting the Mac's speech service with the new setting, and choosing between the Fork, World and Crown marks for the Android launcher.";
    assert_eq!(left(&st, both), Some((both.to_string(), true)));
}

/// What must never be dropped: a first ask, the Owner's call a route tells MAIN to put, his own turn, plain news.
#[test]
fn a_first_ask_and_plain_news_are_no_repeat() {
    let st = night("first");
    for ok in [
        "Waiting on you — **Icon designer**: which mark, Fork or World. It suggests Fork.",
        "Nothing else waits on you.",
        "Waiting on you: nothing.",
        "The mute key is live as drawn: red square on the left, sound bars in the middle.",
        "The integrator is still waiting on the cargo tests; the release follows.",
        "The restart of the Mac's speech service is done.",
    ] {
        assert_eq!(left(&st, ok), None, "{ok}");
    }
    assert!(door_asks::re_asked(&st, "main", "msg_own", N9242).is_none(), "he asked");
    assert!(door_asks::re_asked(&st, "main", "msg_wake", "").is_none());
    let ev = json!({ "id": "evt_r", "at": now_ms(), "from": "layer", "title": "evaluation", "status": "done", "body": "ROUTE — final:\n1. Owner's call — move omarchy to Ethernet, or the router's 5 GHz to channels 36–48? — the owner, asked once\n" });
    let put = "Still waiting on you: move omarchy to Ethernet, or the router's 5 GHz to channels 36–48.";
    assert!(left(&st, put).is_some());
    ledger::on_report(&st, "main", &ev);
    assert_eq!(left(&st, put), None, "the ledger has it as not put yet");
}

/// Through the loop: a wake's reply that is only the list gets its one retry, then says nothing.
#[tokio::test]
async fn a_wake_reply_that_is_only_the_list_reaches_nobody() {
    let m = scripted().await;
    let main = m.session("[MAIN]", "coordinator", None);
    m.set(vec![says("Still waiting on you, unchanged: the mute key and the Mac restart.")]);
    let turn = Turn { parts: vec![text_part("[inbox] Reports from your sessions since the user last heard from you:\n- \"x\" (working): moved on")], modality: None, auto_turn: true, internal: true, origin: None, completes: None, from: None, digest_hint: Some("\"x\" (working): moved on".into()) };
    let Ok((_, _, done)) = submit(&m.st, &main, turn) else { panic!("submit refused") };
    let r = tokio::time::timeout(Duration::from_secs(10), done).await.expect("timed out").unwrap().expect("failed");
    assert_eq!((m.n(), message_text(&r).trim()), (2, "(quiet)"));
    assert!(m.last_user(1).contains("already put to them"), "{}", m.last_user(1));
    let _ = std::fs::remove_dir_all(&m.dir);
}

// ── R1226-26 ────────────────────────────────────────────────────────────────────────────────────────

const F523: &str = "Owner, 26 Dec 03:42 standing questions with no answer yet: (a) the voice lead's Mac speech-services restart (~10 s, undoes), (b) the mute key as drawn, (c) whether \"new\" becomes the default after he tries it on his phone, (d) the brain plan's numbers (\"yes 1 2 3 4\" or one at a time).";

/// BASE: #523 goes to the librarian. The others are facts MAIN kept (12-23 to 12-26) and should.
#[tokio::test]
async fn a_list_of_open_questions_is_no_fact() {
    let st = night("fact");
    let keep = async |who: &str, fact: &str| crate::ext::call(&st, who, "librarian_remember", &json!({ "topic": "owner input", "fact": fact })).await;
    let r = keep("main", F523).await;
    assert!(!r.ok && r.output.starts_with("not kept: the fact lists questions that still wait on the owner") && r.output.contains("Owner's list now"), "{}", r.output);
    for fact in [
        "The Mac's two speech services restart (new priority setting, ~10 s of silence, undoable): asked 12-25 23:39, still waiting on the owner's yes — it did not ship (R1226-34).",
        "Mute key: the owner said yes at 12-25 18:04, it went live 12-25 19:35.",
        "The coordinator may archive finished sessions. Never archive running ones, or anything with a pending owner decision/question.",
        "asks to limit his own input over time — the system should learn to answer on its own. Open question, no proposal yet.",
        "The trunk probe got no answer yet from thor-2.",
    ] {
        let r = keep("main", fact).await;
        assert!(!r.output.starts_with("not kept: the fact lists"), "{fact}: {}", r.output);
    }
    assert!(!keep("voice", F523).await.output.starts_with("not kept: the fact lists"), "the coordinator's rule only");
}
