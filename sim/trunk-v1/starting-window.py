#!/usr/bin/env python3
"""starting-window.py — D13 on a phone: the computer is linked but its app is still starting (root.sh starts the
link and the app together and waits for the app only afterwards; the 'add your phone' QR shows at Connect root).
The phone must see "your computer is starting…" and land in the app (the door) by itself the moment it answers —
never the root bridge's bare text 502.

A throwaway trunk (loopback, SHIPPED timers), an admin claimed through the API, a root enrolled the installer's way
and its real bridge (`bifrost-net bridge`, root.sh's bridge.toml) linked to the trunk with NOTHING on its app port;
Chromium as a Pixel 7, signed in by cookie, opens /#door=v1.en.short; a few seconds later the app comes up.

    sim/trunk-v1/starting-window.py [--bin trunk/target/release/bifrost-net] [--node-path DIR] [--app-after 4]
Exit 0 = every check passed. State, logs and screenshots stay in the printed directory.
"""
import argparse, http.server, importlib.util, json, os, re, socket, subprocess, sys, tempfile, threading, time, types

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import trunklib  # noqa: E402


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, file))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def free_ports(n):
    """n consecutive free loopback TCP ports (the bridge takes a block of five)."""
    for base in range(23400, 23900, n):
        ok = True
        for p in range(base, base + n):
            with socket.socket() as s:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    s.bind(("127.0.0.1", p))
                except OSError:
                    ok = False
                    break
        if ok:
            return base
    raise SystemExit("no free port block")


class App(http.server.BaseHTTPRequestHandler):
    """The root's app, once it has started: the door page and /api/build."""
    def do_GET(self):
        if self.path.startswith("/api/"):
            body, ctype = json.dumps({"id": "rig-app"}).encode(), "application/json"
        else:
            body, ctype = b"<!doctype html><title>app</title><p id=\"the-app\">THE APP (the door)</p>", "text/html"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(REPO, "trunk/target/release/bifrost-net"))
    ap.add_argument("--node-path", default=os.environ.get("NODE_PATH") or os.path.expanduser("~/Work/tree-next/branch/node_modules"))
    ap.add_argument("--app-after", type=float, default=4.0, help="seconds after the phone opens the door until the app answers")
    a = ap.parse_args()
    for k in [k for k in os.environ if k.startswith("YGG_")]:
        del os.environ[k]   # never this machine's own model or key
    base = os.environ.get("TMPDIR") or os.path.expanduser("~/.cache/trunk-v1/tmp")
    os.makedirs(base, exist_ok=True)
    work = tempfile.mkdtemp(prefix="starting-window-", dir=base)
    fails = 0

    def check(ok, what, detail=""):
        nonlocal fails
        print(("ok   " if ok else "FAIL ") + what + ("" if ok else "  — " + str(detail)[:600]))
        fails += 0 if ok else 1

    t = trunklib.Trunk(a.bin, os.path.join(work, "trunk"), fast=False).start()
    bridge = None
    app_srv = None
    try:
        claim_admin = load("claim_admin", "claim-admin.py")
        enroll_root = load("enroll_root", "enroll-root.py")
        admin, _ = claim_admin.claim(t.url, t.ctl_prefix, origin=t.public_url)
        admin_path = os.path.join(work, "admin.json")
        with open(os.open(admin_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
            json.dump(admin, f)
        rdir = os.path.join(work, "root")
        o = types.SimpleNamespace(url=t.url, origin=t.public_url, admin=admin_path, bin=a.bin, dir=rdir, name="home",
                                  hostname="home-box", has_app=True, has_voice=False, dtls=os.path.join(rdir, "bridge-dtls.json"))
        e = enroll_root.enroll(o)
        bport = free_ports(5)
        app_port = free_ports(1 + 5 + 1) + 6   # well clear of the bridge's block; nothing listens there yet
        wg_priv = open(os.path.join(rdir, "wg.key")).readline().strip()
        state = os.path.join(rdir, "trunk-state.json")
        toml = os.path.join(rdir, "bridge.toml")
        with open(os.open(toml, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
            f.write(f'''[node]
name = "home-box"
private_key = "{wg_priv}"

[bridge]
http = "127.0.0.1:{bport}"
media = "127.0.0.1:{bport + 4}"
tokens_file = "{rdir}/devices.json"
opencode_url = "http://127.0.0.1:9"
dtls_cert_file = "{rdir}/bridge-dtls.json"
public_url = "http://127.0.0.1:{bport}"

[trunk]
url = "{t.url}"
trunk_key = "{e["trunk"]["trunk_key"]}"
root_key_file = "{rdir}/root.key"
root_id = "{e["root_id"]}"
state_file = "{state}"
upstream = "127.0.0.1:{app_port}"
wg_relay = "127.0.0.1:{bport + 2}"
wg_local = "127.0.0.1:{bport + 1}"
''')
        bridge = subprocess.Popen([a.bin, "bridge", "-c", toml], stdout=open(os.path.join(work, "bridge.log"), "ab"), stderr=subprocess.STDOUT)
        up = False
        for _ in range(100):
            try:
                up = json.load(open(state))["link"]["state"] == "up"
            except Exception:
                up = False
            if up:
                break
            time.sleep(0.2)
        check(up, "the root's bridge is linked to the trunk, nothing on its app port (the app 'starting')", open(os.path.join(work, "bridge.log")).read()[-800:])

        app_up_at = [0]

        def start_app():
            nonlocal app_srv
            time.sleep(a.app_after)
            app_srv = http.server.ThreadingHTTPServer(("127.0.0.1", app_port), App)
            app_up_at[0] = int(time.time() * 1000)
            threading.Thread(target=app_srv.serve_forever, daemon=True).start()
        threading.Thread(target=start_app, daemon=True).start()
        cfg = {"url": t.public_url + "/#door=v1.en.short", "origin": t.public_url, "cookies": admin["cookies"],
               "wait_ms": int((a.app_after + 15) * 1000)}
        p = subprocess.run(["node", os.path.join(HERE, "starting-window.cjs"), work, json.dumps(cfg)],
                           env=dict(os.environ, NODE_PATH=a.node_path), capture_output=True, text=True, timeout=120)
        line = next((l for l in p.stdout.splitlines() if l.startswith("{")), "")
        r = json.loads(line) if line else {"problems": ["no output: " + p.stdout[-400:] + p.stderr[-400:]]}
        first = r.get("first", {})
        check(first.get("page") == "starting" and first.get("status") == 503 and "your computer is starting" in first.get("text", ""),
              "the phone's first view: \"your computer is starting…\" (503, the trunk's page) — not a bare 502", json.dumps(first))
        check("bifrost: upstream" not in first.get("text", ""), "the bridge's words never reach the phone", first.get("text", ""))
        # both clocks are this machine's: the app's first answer possible at app_up_at, the phone in the app at landed_at
        lag = (r.get("landed_at") or 0) - app_up_at[0] if r.get("landed_at") and app_up_at[0] else None
        check(lag is not None and 0 <= lag <= 3000,
              "it lands in the app by itself within 3 s of the app answering (asks every second)",
              "landed %s ms after the app came up · %s" % (lag, r.get("problems")))
        check(r.get("final_url", "").endswith("/#door=v1.en.short"), "the door fragment comes along (#door=v1.en.short)", r.get("final_url"))
        check(not [x for x in r.get("problems", []) if x.startswith("pageerror")], "no script error on the page", r.get("problems"))
        print("    first: status %s page %r · in the app %s ms after it came up · final %s" % (first.get("status"), first.get("page"), lag, r.get("final_url")))
    finally:
        if app_srv:
            app_srv.shutdown()
        if bridge and bridge.poll() is None:
            bridge.terminate()   # our own child, by PID
            try:
                bridge.wait(5)
            except subprocess.TimeoutExpired:
                bridge.kill()
        t.stop()
    print("starting-window: %d failed · %s" % (fails, work))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
