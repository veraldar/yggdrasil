#!/usr/bin/env python3
"""The release's door gate: the PACKED app over the PACKED brain (eval 12-18, friction dropped_turn:7089).

12-15: releases 0826 and 0902 paired a brain that requires the door's secret (`x-ygg-door`, root/src/door.rs)
with an app that never sent it. Every cargo test and sim/tree-e2e.py stayed green because they add the
header themselves; for 5 hours each typed message was stored as "a local script". `hub-units.sh release`
runs this against the release folder it just assembled and removes the release when it is red.

    door-gate.py --bin RELEASE/bin/yggdrasil --app RELEASE/app [--port-base N]      exit 0 = green

Boots (own temp dir, own HOME, own door secret, plain processes stopped by pid at the end): the mock upstream,
the brain, the packed app (a COPY of the app dir: the release folder is never written to), and — as the
negative control — the same app started WITHOUT the door's secret, which is what a stale app looks like.
Checks, each with arms that can differ:
  g1 the packed app's server code carries `x-ygg-door` (static, no process)
  g2 an owner send through the packed app (`POST /api/session/<id>/messages {text,key}`) is stored with the
     key and no `meta.from` — owner-marked — and the brain's counter (`GET /root` → door) stays 0
     g2g/g2h the same for "fix this" (`POST /api/session {name,key,brief}`), which has a brain caller of its own
     (12-26: it sent no header, the brief was stored as a script and the next app deploy rolled back)
  g3 the same key sent straight to the brain with no door header is stored as "a local script" without the
     key, and the counter counts it (the brain tells a script from the owner)
  g4 the app without the secret: its send is stored as a script and counted — the gate sees a stale app
Takes about 10 s on top of the build (two node starts, one brain start).
"""
import argparse, json, os, shutil, signal, subprocess, sys, tempfile, time, urllib.error, urllib.request, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
MOCK = os.path.join(HERE, "..", "root", "mock", "mock_upstream.py")
FAILS = []
PROCS = []


def check(name, ok, detail=""):
    print(f"{'ok  ' if ok else 'FAIL'} {name}{'' if ok else ' — ' + str(detail)[:400]}", flush=True)
    if not ok:
        FAILS.append(name)


def call(port, method, path, body=None, headers=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers={"content-type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            raw = resp.read()
            return resp.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace")[:300]


def wait(fn, secs, step=0.2):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:
            pass
        time.sleep(step)
    return None


def spawn(cmd, env, cwd=None, log=None):
    p = subprocess.Popen(cmd, env=env, cwd=cwd, stdout=log or subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True)
    PROCS.append(p)
    return p


def stop_all():
    for p in PROCS:
        try:
            os.killpg(p.pid, signal.SIGTERM)  # our own process group, by pid — never by name
        except (ProcessLookupError, PermissionError):
            pass
    for p in PROCS:
        try:
            p.wait(timeout=8)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass


def stored(brain, sid, text):
    """The user row the brain stored for `text` (full log, so a hidden probe would show too)."""
    _, msgs = call(brain, "GET", f"/session/{sid}/message?internal=1")
    rows = [m for m in (msgs or []) if m["info"]["role"] == "user" and text in json.dumps(m["parts"])]
    return rows[-1]["info"].get("meta") or {} if rows else None


def claims(brain):
    _, root = call(brain, "GET", "/root")
    return ((root or {}).get("door") or {}).get("owner_claims_without_header")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", required=True, help="the packed brain (release/bin/yggdrasil)")
    ap.add_argument("--app", required=True, help="the packed app dir (release/app, has server.mjs)")
    ap.add_argument("--port-base", type=int, default=0, help="mock N, brain N+1, app N+2, stale app N+3 (default: free ports)")
    a = ap.parse_args()
    if a.port_base:
        mock_p, brain_p, app_p, stale_p = range(a.port_base, a.port_base + 4)
    else:
        import socket
        socks = [socket.socket() for _ in range(4)]
        for s in socks:
            s.bind(("127.0.0.1", 0))
        mock_p, brain_p, app_p, stale_p = (s.getsockname()[1] for s in socks)
        for s in socks:
            s.close()
    tmp = tempfile.mkdtemp(prefix="door-gate-")
    try:
        t0 = time.time()
        # g1 — static
        server_dir = os.path.join(a.app, ".next", "server")
        hit = subprocess.run(["grep", "-rlF", "x-ygg-door", server_dir], capture_output=True, text=True).stdout.split()
        check("g1 the packed app's server code sends x-ygg-door", len(hit) > 0, f"0 files under {server_dir}")
        if not os.path.exists(os.path.join(a.app, "server.mjs")) or not os.path.exists(a.bin):
            check("g0 the packed brain and app exist", False, f"{a.bin} {a.app}")
            return 1
        # a copy of the packed app: the release folder is never written to (next may make .next/cache)
        app_copy = os.path.join(tmp, "app")
        subprocess.run(["cp", "-a", a.app, app_copy], check=True)
        secret = "gate-" + uuid.uuid4().hex + uuid.uuid4().hex
        home = os.path.join(tmp, "home")
        os.makedirs(os.path.join(tmp, "data"))
        os.makedirs(os.path.join(tmp, "work"))
        os.makedirs(os.path.join(tmp, "app-artifacts"))
        os.makedirs(home)
        base_env = {"PATH": os.environ["PATH"], "HOME": home, "LANG": "C.UTF-8"}
        spawn([sys.executable, MOCK, str(mock_p)], base_env)
        brain_env = dict(base_env, YGG_DOOR_TOKEN=secret, YGG_LISTEN=f"127.0.0.1:{brain_p}", YGG_DATA_DIR=os.path.join(tmp, "data"),
                         YGG_PROJECT_DIR=os.path.join(tmp, "work"), YGG_ROOT_NAME="gate", YGG_WAKE_DEBOUNCE_MS="400",
                         YGG_UPSTREAM_BASE_URL=f"http://127.0.0.1:{mock_p}", YGG_UPSTREAM_STYLE="anthropic", YGG_UPSTREAM_API_KEY="mock", YGG_UPSTREAM_MODEL="mock")
        with open(os.path.join(tmp, "brain.log"), "w") as lg:
            spawn([a.bin], brain_env, log=lg)
        def app_env(port, door):
            e = dict(base_env, NODE_ENV="production", PORT=str(port), HOST="127.0.0.1", BIFROST_AUTH="tailnet", OPENCODE_URL=f"http://127.0.0.1:{brain_p}",
                     BIFROST_MAIN_TITLE="[MAIN]", ARTIFACTS_DIR=os.path.join(tmp, "app-artifacts"))
            if door:
                e["YGG_DOOR_TOKEN"] = secret
            else:  # a stale / misconfigured door: no secret in the env, none on disk under this HOME
                e["YGG_DOOR_TOKEN_FILE"] = os.path.join(tmp, "no-such-door-token")
            return e
        node = shutil.which("node") or "node"
        for port, door, name in ((app_p, True, "app"), (stale_p, False, "stale-app")):
            with open(os.path.join(tmp, f"{name}.log"), "w") as lg:
                spawn([node, "server.mjs"], app_env(port, door), cwd=app_copy, log=lg)
        up = wait(lambda: call(brain_p, "GET", "/root")[0] == 200, 30)
        infra = bool(up)
        check("g2a the packed brain is up", bool(up), open(os.path.join(tmp, "brain.log")).read()[-300:])
        for port, name in ((app_p, "app"), (stale_p, "stale app")):
            ok = wait(lambda: call(port, "GET", "/api/build", timeout=3)[0] == 200, 60, 0.5)
            infra = infra and bool(ok)
            check(f"g2b the packed {name} is up", bool(ok), open(os.path.join(tmp, "app.log" if name == "app" else "stale-app.log")).read()[-300:])
        if not infra:
            return 1
        _, main_row = call(brain_p, "POST", "/session", {"title": "[MAIN]"}, headers={"x-ygg-door": secret})
        sid = main_row["id"]
        check("g2c the counter starts at 0", claims(brain_p) == 0, claims(brain_p))

        # g2 — the owner through the packed app
        tag = "gate-owner-" + uuid.uuid4().hex[:8]
        key = uuid.uuid4().hex
        code, out = call(app_p, "POST", f"/api/session/{sid}/messages", {"text": f"reply with exactly: {tag}", "key": key})
        meta = stored(brain_p, sid, tag)
        check("g2d an owner send through the packed app is answered", code == 200, (code, out))
        check("g2e …and stored owner-marked: the send key kept, no sender", meta is not None and meta.get("key") == key and "from" not in meta and not meta.get("test"), meta)
        check("g2f …and the brain counted no owner claim without the header", claims(brain_p) == 0, claims(brain_p))

        # g2 — "fix this" through the packed app: the session is born with its brief
        tagf, fkey = "gate-fix-" + uuid.uuid4().hex[:8], uuid.uuid4().hex
        code, out = call(app_p, "POST", "/api/session", {"name": "fix gate 10:00:00", "key": fkey, "brief": {"text": f"reply with exactly: {tagf}"}})
        meta = wait(lambda: stored(brain_p, (out or {}).get("id"), tagf), 10) if code == 200 else None
        check("g2g a \"fix this\" through the packed app is stored owner-marked: the send key kept, no sender",
              bool(meta) and meta.get("key") == fkey and "from" not in meta, (code, out, meta))
        check("g2h …and the brain counted no owner claim without the header", claims(brain_p) == 0, claims(brain_p))
        base = claims(brain_p) or 0

        # g3 — the arms differ: the same key, no door word
        tag3 = "gate-bare-" + uuid.uuid4().hex[:8]
        code, _ = call(brain_p, "POST", f"/session/{sid}/message?async=1&origin=none", {"parts": [{"type": "text", "text": f"reply with exactly: {tag3}"}], "meta": {"key": uuid.uuid4().hex}})
        wait(lambda: stored(brain_p, sid, tag3) is not None, 10)
        meta = stored(brain_p, sid, tag3)
        check("g3a the same key with no door header is stored as a local script, key dropped",
              meta is not None and (meta.get("from") or {}).get("title") == "a local script" and "key" not in meta, meta)
        check("g3b …and the brain counts it (a stale door would show here)", claims(brain_p) == base + 1, claims(brain_p))

        # g4 — the negative control: an app without the secret
        tag4 = "gate-stale-" + uuid.uuid4().hex[:8]
        call(stale_p, "POST", f"/api/session/{sid}/messages", {"text": f"reply with exactly: {tag4}", "key": uuid.uuid4().hex})
        meta = stored(brain_p, sid, tag4)
        check("g4a an app that does not send the secret: its owner send lands as a script (the gate can fail)",
              meta is not None and (meta.get("from") or {}).get("title") == "a local script" and "key" not in meta, meta)
        check("g4b …and is counted", claims(brain_p) == base + 2, claims(brain_p))
        print(f"door-gate: {time.time() - t0:.1f} s", flush=True)
        return 1 if FAILS else 0
    finally:
        stop_all()
        shutil.rmtree(tmp, ignore_errors=True)
        print(f"\n{'GREEN' if not FAILS else 'RED'}: {len(FAILS)} failure(s) {FAILS if FAILS else ''}")


if __name__ == "__main__":
    sys.exit(main())
