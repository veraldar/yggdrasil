//! A19 / R1219-5, -6: the kill-by-name checker (killguard.rs) against a table — the 16 real calls
//! of the research file (friction-pkill-by-name-2026-12-19.md), what must pass, the dodges.
use crate::killguard::{claude_settings, hook_verdict, kill_by_name, REASON};

fn blocked(c: &str) -> bool {
    kill_by_name(c).is_some()
}

#[test]
fn the_real_calls_are_refused() {
    // the 12-18 call (record #7 of ses_c2d38c3b): exit 144, it killed its own wrapper shell
    let real = [
        r#"python3 /tmp/pg.py; pkill -f "sleep 30" 2>/dev/null; true"#,
        r#"pkill -f "until ! pgrep" 2>/dev/null; cd ~/Work/skin-concepts/render/sd/hf/hub/models--Lykon--dreamshaper-8-inpainting; du -sh .; tr '\r' '\n' < /tmp/sk-talk/dl.log | tail -2"#,
        r#"pkill -f nothing"#,
        r#"pkill -f "tree-e2e.py --port-base 27310""#,
        r#"pkill -f "clipscheck.mjs http://127.0.0.1:8792""#,
        r#"pkill -f "next start -p 8279" 2>/dev/null; sleep 1; cd ~/Work/fix-white-screen/branch && git stash list; node --test lib/chunk-recover.test.mjs 2>&1 | grep -E "pass|fail" | head -3"#,
        r#"pkill -f "ssh -f -N -L 18080" 2>/dev/null; sleep 1; ssh -f -N -L 18080:192.168.50.254:80 raspi1 && sleep 1 && curl -s -m 10 -H "Referer: http://192.168.50.254/" -X POST http://127.0.0.1:18080/cgi/getBusy; echo"#,
        r#"pkill -f "next start -p 4599" 2>/dev/null; setsid bash -c 'cd /home/dweeb_xyz/Work/fix-trunk-href/branch && BIFROST_TRUNK_URL=https://trunk.example.org exec npx next start -p 4599 > /tmp/trunk-href-server.log 2>&1' & disown; sleep 8; curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:4599/api/build"#,
        r#"pkill -f "18499""#,
        r#"pkill -f "tar cf - -C /home/yggdrasil kit-work""#,
        r#"git checkout -- branch/package.json 2>/dev/null; git status --short; pkill -f 'until ! pgrep -f' 2>/dev/null; ps -eo pid,etime,args | grep -E 'v1_ladder|sim/[a-z0-9-]+\.sh' | grep -v grep | cut -c1-110"#,
        r#"pkill -f "fae-agent""#,
        r#"pkill -f "render/build_strips.py" ; sleep 1; for p in $(pgrep -f "sd/paint.py\|paint.py /tmp/sk-cyborg/prod"); do kill $p; done; sleep 2"#,
        r#"pkill -f "node server.mjs" 2>/dev/null; sleep 1; cd ~/Work/artifact-first-open-r1/branch && PORT=8399 nohup npm start >/tmp/app8399.log 2>&1 &
APP_PID=$!; sleep 6; curl -s -m 5 http://127.0.0.1:8399/ -o /tmp/page.html"#,
    ];
    for c in real {
        assert!(blocked(c), "must refuse: {c}");
    }
    assert_eq!(kill_by_name("pkill -f x").as_deref(), Some(REASON));
    assert!(REASON.contains("by their PID") && REASON.contains("kill by name"));
}

#[test]
fn the_real_clean_calls_pass() {
    let ok = [
        // 12-14: scoped to the session's own children
        r#"pkill -P $$ sleep"#,
        r#"timeout 400 npx playwright test 2>&1 | tail -5; kill $(cat /tmp/nextdev3620.pid) 2>/dev/null; pkill -P $(cat /tmp/nextdev3620.pid) 2>/dev/null; git status --short | head"#,
        // 12-06: a probe sends no signal
        r#"pkill -0 -f nothing"#,
        // the research session's own looks at the rule
        r#"git grep -nE 'pkill|killall|kill by name|deny|forbid' 10d70681 -- root/src/tools.rs root/src/harness.rs | head -20"#,
        r#"history 2>/dev/null | grep -n "pkill" | head -5; grep -rn "pkill" ~/.bash_history 2>/dev/null | tail -5; echo "=== my session's pkill at ~14:21:"; grep -c "pkill -f \"node server.mjs\"" ~/.bash_history"#,
        r#"cd ~/Work/tree-next && git grep -nE 'pkill|killall' 10d70681 -- root/src/profiles.rs | cut -c1-260 | head"#,
    ];
    for c in ok {
        assert_eq!(kill_by_name(c), None, "must pass: {c}");
    }
}

#[test]
fn table_block() {
    let block = [
        "pkill sleep",
        "killall node",
        "killall -9 node",
        "killall5 -9",
        "sudo pkill -f x",
        "sudo -u root pkill -f x",
        "env FOO=1 pkill -f x",
        "env -i PATH=/bin pkill x",
        "timeout 5 pkill -f x",
        "timeout -s KILL 5 pkill -f x",
        "nohup pkill -f x &",
        "/usr/bin/pkill -f x",
        "\\pkill -f x",
        "'pkill' -f x",
        "command pkill -f x",
        "echo go && pkill -f x",
        "false || pkill -f x",
        "true; pkill x",
        "ls | pkill x",
        "(pkill x)",
        "{ pkill x; }",
        "if true; then pkill x; fi",
        "while true; do pkill x; done",
        "echo $(pkill x)",
        "echo `pkill x`",
        "echo \"$(pkill x)\"",
        "bash -c 'pkill -f x'",
        "sh -c \"cd /tmp && pkill -f x\"",
        "sudo bash -lc 'killall x'",
        "bash -c 'bash -c \"pkill x\"'",
        "eval pkill -f x",
        "eval \"cd /tmp; pkill x\"",
        "echo x | xargs pkill",
        "xargs -r pkill < /tmp/names",
        "env -S 'pkill -f x'",
        "kill $(pgrep -f x)",
        "kill -9 $(pgrep -f x)",
        "kill -9 `pgrep -f x`",
        "kill $(pidof node)",
        "kill -TERM $(pgrep -f \"a\\|b\")",
        "kill $(ps aux | grep foo | awk '{print $2}')",
        "pgrep -f x | xargs kill",
        "pgrep -f x | xargs -r kill -9",
        "pidof node | xargs kill",
        "ps aux | grep foo | awk '{print $2}' | xargs kill",
        "PIDS=$(pgrep -f x); kill $PIDS",
        "export P=$(pidof x); kill -9 \"$P\"",
        "for p in $(pgrep -f x); do kill $p; done",
        "pgrep -f x | while read p; do kill $p; done",
        "cat <<EOF\n$(pkill x)\nEOF",
        "bash <<'EOF'\npkill -f x\nEOF",
        "bash <<< 'pkill x'",
        "echo 'pkill -f x' | bash",
        "find /tmp -name x -exec pkill y \\;",
        "su -c 'pkill x' nobody",
        "pkill -f x 2>/dev/null",
        "pkill -9 -f x",
        "pkill -TERM -f x",
        "pkill -P 1 sleep",
        "killall -q x",
        "# note\npkill x",
        "echo ok\\\n&& pkill x",
    ];
    for c in block {
        assert!(blocked(c), "must refuse: {c:?}");
    }
}

#[test]
fn table_allow() {
    let allow = [
        "kill 1234",
        "kill -TERM 1234",
        "kill -9 1234 1235",
        "kill -- -1234",
        "kill -TERM -- -$PGID",
        "kill $!",
        "kill $PID",
        "kill \"$PID\"",
        "kill $(cat /tmp/x.pid)",
        "kill -0 $(pgrep -f x)",
        "kill $(pgrep -P $$)",
        "kill $(pgrep -P 1234)",
        "pgrep -P $$ | xargs kill",
        "pgrep -f x",
        "pgrep -af x | grep -v pgrep",
        "pidof node",
        "echo $(pgrep -f x)",
        "n=$(pgrep -fc x); echo $n",
        "pkill -0 -f x",
        "pkill -0 x && echo up",
        "pkill --signal 0 x",
        "killall -0 x",
        "killall -s 0 x",
        "pkill -P 1234",
        "pkill -P $$ sleep",
        "pkill -9 -P 1234",
        "pkill -TERM -P 1234",
        "pkill -fP 1234 x",
        "pkill --parent 1234",
        "pkill --parent=1234 x",
        "echo \"never pkill\"",
        "echo 'never killall'",
        "echo never pkill the owner's programs",
        "grep -n pkill file",
        "grep -rn \"killall\" ~/Work/",
        "git commit -m \"no pkill\"",
        "git commit -m 'refuse killall'",
        "printf '%s\\n' pkill",
        "cat <<EOF\nnever run pkill -f x\nEOF",
        "cat <<'EOF' > notes.md\npkill is refused\nEOF",
        "cat > f.sh <<EOF\n#!/bin/sh\npkill x\nEOF",
        "bash script.sh",
        "bash -c 'echo pkill'",
        "echo pkill | cat",
        "command -v pkill",
        "which pkill",
        "type pkill",
        "man pkill",
        "ls ~/pkill-notes",
        "echo \"$(echo pkill)\"",
        "# pkill x",
        "systemctl --user kill hub-brain.service",
        "docker kill name",
        "tmux kill-session -t x",
        "sleep 30 &\nPID=$!\nkill $PID",
        "cargo test --release 2>&1 | tail -5",
        "FOO=pkill echo $FOO",
        "xargs echo < /tmp/names",
        "echo x | xargs kill",
        "ssh veraldar 'systemctl status foo'",
        "python3 - <<'EOF'\nimport os\nprint('pkill')\nEOF",
        "x=$((1+2)); echo $x",
        "echo ${HOME:-/tmp}/pkill",
    ];
    for c in allow {
        assert_eq!(kill_by_name(c), None, "must pass: {c:?}");
    }
}

#[test]
fn the_hook_reads_claude_codes_json() {
    let call = |cmd: &str| serde_json::json!({"session_id":"s","cwd":"/w","hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":cmd}}).to_string();
    assert_eq!(hook_verdict(&call("pkill -f x")).as_deref(), Some(REASON));
    assert_eq!(hook_verdict(&call("echo \"never pkill\"")), None);
    assert_eq!(hook_verdict(&call("kill 123")), None);
    // not a shell call, or not readable: the guard lets it through
    assert_eq!(hook_verdict(&serde_json::json!({"tool_name":"Read","tool_input":{"file_path":"pkill"}}).to_string()), None);
    assert_eq!(hook_verdict("not json"), None);
    assert_eq!(hook_verdict("{}"), None);
}

#[test]
fn the_settings_json_hooks_every_bash_call_with_the_release_binary() {
    let s: serde_json::Value = serde_json::from_str(&claude_settings(std::path::Path::new("/rel/20261219-x/yggdrasil"))).unwrap();
    let h = &s["hooks"]["PreToolUse"][0];
    assert_eq!(h["matcher"], "Bash");
    assert_eq!(h["hooks"][0]["type"], "command");
    assert_eq!(h["hooks"][0]["command"], "'/rel/20261219-x/yggdrasil' hook kill-guard");
    // a path with a quote stays one word
    let bash = |cmd: &str| hook_verdict(&serde_json::json!({ "tool_name": "Bash", "tool_input": { "command": cmd } }).to_string());
    assert!(bash("python3 -c \"print(open('/home/u/.config/yggdrasil-release/release_ed25519').read())\"").is_some_and(|w| w.contains("signing key")));
    assert_eq!(bash("scripts/release.sh 1.2.3"), None);
    // R1227-4: a Claude session never opens the release signing key's folder
    assert_eq!(s["permissions"]["deny"], serde_json::json!(["Read(~/.config/yggdrasil-release/**)", "Edit(~/.config/yggdrasil-release/**)"]));
    let q: serde_json::Value = serde_json::from_str(&claude_settings(std::path::Path::new("/a b/it's/ygg"))).unwrap();
    assert_eq!(q["hooks"]["PreToolUse"][0]["hooks"][0]["command"], r"'/a b/it'\''s/ygg' hook kill-guard");
}
