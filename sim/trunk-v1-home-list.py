#!/usr/bin/env python3
"""trunk-v1-home-list.py: a trunk that was taken over can add no device and no root to home (R1227-37).

A real trunk (TRUNK_TEST_FAST=1, loopback port in 18800-18899) with a real door root behind it, its
bridge running with `trunk home-list on`. "Taken over" is played with what the server itself
can do without the owner: its console mints a sign-in for a device, and enrolls a root. Nothing live
is touched.

  http      home's first device; the server's own device reaches nothing (calls, pages, voice, the
            pinned channel's offer) and home's app never hears of it; a yes the server makes up
            (another key, a stolen pass) is refused; the owner's signed yes lets it in; taken off =
            its open stream ends and it is out; a new root waits, the command at the computer says yes;
            switched off = as before, at once
  browser   (--app DIR: a built branch/) the real app: a new phone shows its number, the owner's
            phone asks with the same number, yes, the new phone goes on; the list in settings; remove.
            With --pinned the root has its channel key, so the phones' calls go through the pinned
            channel, which opens only with the pass; checked in the bridge's own meter

    sim/trunk-v1-home-list.py [--bin trunk/target/release/trunk] [--app branch [--pinned]] [--shots DIR] [--without]

--without: the bridge runs with the list off; the checks that stand for the list must then FAIL
(exit 0 = they did). Exit 0 = every check passed.
"""
import argparse, json, os, shutil, socket, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "trunk-v1"))
from trunklib import REPO, Trunk, free_port, totp_fresh  # noqa: E402
import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location("v1auth", os.path.join(HERE, "trunk-v1-auth.py"))
v1auth = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v1auth)

FAILS, PASSES = [], []


def check(name, ok, detail="", end=False):
    """end: the detail is a program's error output, whose last lines say what happened."""
    (PASSES if ok else FAILS).append(name)
    print(("  PASS  " if ok else "  FAIL  ") + name + ("" if ok else "   %s" % (str(detail)[-1500:] if end else str(detail)[:400],)), flush=True)
    return ok


def listens(port):
    try:
        socket.create_connection(("127.0.0.1", port), timeout=1).close()
        return True
    except OSError:
        return False


def fresh(client):
    """A client that renews an access token that ran out, as every page does."""
    plain = client.req

    def req(method, path, body=None, **k):
        r = plain(method, path, body, **k)
        if r.status == 401 and r.j("reauth") == "refresh" and plain("POST", "/t/auth/refresh", {}).status == 200:
            r = plain(method, path, body, **k)
        return r

    client.req = req
    return client


class Key:
    """A browser's P-256 key; node signs the way WebCrypto does (r || s)."""

    def __init__(self):
        self.jwk, self.public = json.loads(self.node(
            "const k=c.generateKeyPairSync('ec',{namedCurve:'P-256'});const j=k.privateKey.export({format:'jwk'});"
            "const p=Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')]);"
            "console.log(JSON.stringify([j,p.toString('base64url')]))"))

    @staticmethod
    def node(js, *args):
        return subprocess.run(["node", "-e", "const c=require('crypto');" + js, "--", *args], capture_output=True, text=True, check=True).stdout

    def sign(self, *lines):
        return self.node("const [j,m]=process.argv.slice(-2);const k=c.createPrivateKey({key:JSON.parse(j),format:'jwk'});"
                         "console.log(c.sign('sha256',Buffer.from(m),{key:k,dsaEncoding:'ieee-p1363'}).toString('base64url'))",
                         json.dumps(self.jwk), "\n".join(lines)).strip()

    def prove(self, client):
        r = client.post("/api/home/prove", {})
        did, n = r.j("did"), r.j("nonce")
        return client.post("/api/home/prove", {"key": self.public, "name": "rig", "nonce": n, "sig": self.sign("ygg-home prove", str(did), str(n), self.public)})

    def say(self, client, what, ident, me=None):
        l = client.get("/api/home/list")
        did, n = me or l.j("me"), l.j("nonce")
        return client.post("/api/home/answer", {"what": what, "id": ident, "nonce": n, "sig": self.sign("ygg-home answer", str(did), str(n), what, ident)})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(REPO, "trunk/target/release/trunk"))
    ap.add_argument("--app")
    ap.add_argument("--pinned", action="store_true")
    ap.add_argument("--shots", default="")
    ap.add_argument("--without", action="store_true")
    a = ap.parse_args()
    a.bin = os.path.abspath(a.bin)
    d = tempfile.mkdtemp(prefix="home-list-")
    t = Trunk(a.bin, os.path.join(d, "trunk"), fast=not a.app)  # fast: an access token lives 15 s
    procs, srv = [], None
    try:
        t.start()
        env = dict(os.environ, CLAIM_ADMIN_PASSWORD=v1auth.PASSWORD)
        p = subprocess.run([sys.executable, os.path.join(HERE, "trunk-v1", "claim-admin.py"), "--url", t.url, "--origin", t.public_url,
                            "--ctl", " ".join(t.ctl_prefix), "--xff", "127.0.0.1"], capture_output=True, text=True, timeout=60, env=env)
        out = json.loads(p.stdout)
        owner = fresh(t.client(xff="127.0.0.1"))
        for k, v in out["cookies"].items():
            owner.jar[k] = (v, "/t/auth" if k == "bifrost_refresh" else "/")
        step = out["last_step"]

        def bn(*args):
            r = subprocess.run([a.bin, *args], capture_output=True, text=True, check=True)
            return {l.split(" = ")[0]: l.split('"')[1] for l in r.stdout.splitlines() if " = " in l and '"' in l}

        def enroll(name, folder, has_app):
            nonlocal step
            os.makedirs(folder, exist_ok=True)
            rk, wk = bn("root-key", os.path.join(folder, "root.key")), bn("wg-key", os.path.join(folder, "wg.key"))
            inst = t.client(xff="127.0.0.1")  # the approver's own region: no code asked
            r = inst.post("/t/roots/enroll", {"hostname": name, "os": "linux", "arch": "x86_64", "root_pub": rk["public_key"],
                                              "wg_pub": wk["public_key"], "has_app": has_app, "has_voice": False,
                                              "dtls_fp": bn("dtls-id", dtls)["fingerprint"] if has_app and a.pinned else ""})
            code, step = totp_fresh(out["totp_secret"], step)
            owner.post("/t/auth/step-up", {"totp": code})
            ok = owner.post("/t/roots/enroll/%s/approve" % r.j("id"), {"name": name})
            got = inst.post("/t/roots/enroll/%s/poll" % r.j("id"), {"secret": r.j("poll_secret")})
            if got.j("status") != "approved":
                raise SystemExit("the rig could not enroll %s: %r %r %r" % (name, r, ok, got))
            return got

        rd = os.path.join(d, "door")
        dtls = os.path.join(rd, "bridge-dtls.json")
        res = enroll("door", rd, True)
        state = os.path.join(rd, "trunk-state.json")
        listf = os.path.join(rd, "home-list.json")
        if a.app:
            app_port, live = free_port(18890, 18899), None  # its own range: it listens long after the bridge picked a port
            app_env = {"PATH": os.environ["PATH"], "HOME": d, "NODE_ENV": "production", "PORT": str(app_port), "HOST": "127.0.0.1", "BIFROST_AUTH": "trunk",
                       "BIFROST_TRUST_PROXY": "1", "BIFROST_TRUNK_STATE": state, "BIFROST_TRUNK_URL": t.public_url, "OPENCODE_URL": "http://127.0.0.1:9",
                       "ARTIFACTS_DIR": d, "YGG_DOOR_TOKEN": "rig-door", "NEXT_TELEMETRY_DISABLED": "1"}
            procs.append(subprocess.Popen(["node", "server.mjs"], cwd=a.app, env=app_env, stdout=open(os.path.join(d, "app.log"), "ab"), stderr=subprocess.STDOUT))
            if not v1auth.wait_until(lambda: listens(app_port), 30):
                raise SystemExit("the app did not start: " + open(os.path.join(d, "app.log")).read()[-600:])
        else:
            app_port, live, srv = v1auth.sse_app()

        ip = "127.0.0.1"
        if a.pinned:  # a browser opens no channel to loopback: this machine's own address
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as u:
                u.connect(("192.0.2.1", 9))  # sends nothing
                ip = u.getsockname()[0]

        def bridge():
            cfg = os.path.join(rd, "bridge.toml")
            with open(cfg, "w") as f:
                f.write('[node]\nname = "door"\nprivate_key = "%s"\n\n' % bn("keygen")["private_key"]
                        + '[bridge]\nhttp = "127.0.0.1:%d"\nmedia = "%s:%d"\ncandidates = ["%s"]\ndtls_cert_file = "%s"\n'
                          'tokens_file = "%s/devices.json"\nopencode_url = "http://127.0.0.1:9"\n\n'
                        % (free_port(18870, 18889), ip, v1auth.udp_free(18870, 18889), ip, dtls, rd)
                        + '[trunk]\nurl = "%s"\ntrunk_key = "%s"\nroot_key_file = "%s/root.key"\nroot_id = "%s"\nstate_file = "%s"\n'
                          'upstream = "127.0.0.1:%d"\nlivekit = "127.0.0.1:9"\nice_tcp = []\n'
                        % (t.url, res.j("trunk")["trunk_key"], rd, res.j("root_id"), state, app_port))
            b = subprocess.Popen([a.bin, "bridge", "-c", cfg], stdout=open(os.path.join(rd, "bridge.log"), "ab"), stderr=subprocess.STDOUT)
            procs.append(b)
            linked = v1auth.wait_until(lambda: owner.get("/api/ping").status not in (302, 502, 503), 20)
            if not linked:
                raise SystemExit("the door root did not link: " + open(os.path.join(rd, "bridge.log")).read()[-600:])

        def newcomer(xff):
            """What the server can do alone: its console mints a sign-in, and a device takes it."""
            ok, q = t.ctl("pair-qr")
            c = fresh(t.client(xff=xff))
            r = c.post("/t/pair/redeem", {"token": json.loads(q)["url"].split("t=", 1)[1]})
            assert ok and r.status == 200, r
            return c

        def switch(what):
            subprocess.run([a.bin, "home-list", "--file", listf, what], check=True, capture_output=True)

        mine = out["device"] if isinstance(out["device"], str) else out["device"]["id"]
        if a.app:  # home saw the owner's phone before it had a list: taken over at the start, no key yet
            os.makedirs(os.path.join(d, "obs"), exist_ok=True)
            with open(os.path.join(d, "obs", time.strftime("bridge-events-%Y-%m-%d.jsonl", time.gmtime())), "a") as f:
                f.write(json.dumps({"ev": "stream", "gate": "ok", "device": mine}, separators=(",", ":")) + "\n")

        def entry():
            return next((x for x in json.load(open(listf))["devices"] if x["did"] == mine), {})

        if not a.without:
            switch("on")
        bridge()
        if a.app:
            check("browser: the phone home knew is on the list from the start, without a key", entry().get("by") == "start" and not entry().get("key"), entry())
            ok, q = t.ctl("pair-qr")
            shots = a.shots or d
            os.makedirs(shots, exist_ok=True)
            r = subprocess.run(["node", os.path.join(HERE, "trunk-v1", "home-list.cjs")], capture_output=True, text=True, timeout=150, env=dict(
                os.environ, NODE_PATH=os.path.join(os.path.abspath(a.app), "node_modules"), BASE=t.public_url, QR=json.loads(q)["url"], SHOTS=shots,
                COOKIES=json.dumps(out["cookies"])))
            rows = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
            for row in rows:
                check("browser: " + row["name"], row["ok"], row.get("detail", ""))
            check("browser: the walk went to its end", r.returncode == 0 and len(rows) > 0, r.stderr[-1500:], end=True)
            check("browser: it brought its key by itself", entry().get("by") == "start" and bool(entry().get("key")), entry())
            seen = [json.loads(l) for f in os.listdir(os.path.join(d, "obs")) if f.startswith("bridge-events-") for l in open(os.path.join(d, "obs", f))]
            through = {e.get("device") for e in seen if e.get("via") == "tunnel" and e.get("st") == 200}
            check("browser: %s" % ("both phones' calls went through the pinned channel" if a.pinned else "no pinned channel in this walk"),
                  len(through - {None}) == (2 if a.pinned else 0), through)
        else:
            http(a, t, owner, newcomer, enroll, switch, live, listf, d)
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()  # our own children, by PID
        for p in procs:
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
        if srv:
            srv.shutdown()
            srv.server_close()
        t.stop()
        if FAILS and not a.without:
            print("  kept: " + d)
        else:
            shutil.rmtree(d, ignore_errors=True)
    print("%d passed, %d failed" % (len(PASSES), len(FAILS)))
    if a.without:
        sys.exit(0 if len(FAILS) >= 6 else 1)
    sys.exit(1 if FAILS else 0)


def http(a, t, owner, newcomer, enroll, switch, live, listf, d):
    HTML = {"accept": "text/html", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate"}
    mine, evil_key = Key(), Key()
    r = owner.get("/api/x")
    check("before any device: a call is refused, and says how to prove", r.status == 401 and r.j("reauth") == "home", r)
    r = mine.prove(owner)
    check("home's first device is let in by its key", r.status == 200 and r.j("state") == "ok" and "bifrost_home" in owner.jar, r)
    r = owner.get("/api/x")
    check("…and reaches the app", r.status == 200 and "fake-door" in str(r.data), r)

    evil = newcomer("100.64.250.1")
    for name, path, h in [("a call", "/api/x", None), ("a page of the owner's data", "/layer", None), ("voice", "/rtc", None),
                          ("the pinned channel", "/offer", None), ("home's list", "/api/home/list", None), ("a dressed-up address", "/x/../%61pi//x", None)]:
        r = evil.post(path, {}) if path == "/offer" else evil.get(path, headers=h)
        # a dressed-up path may be refused by the trunk itself; every other one by home, in its own words
        ok = r.status in (400, 401, 404) if "%" in path else r.status == 401 and r.j("reauth") == "home"
        check("the server's own device: %s is refused" % name, ok and "fake-door" not in str(r.data), r)
    r = evil.get("/api/artifact/x.html", headers=HTML)
    check("the server's own device: a link gets the waiting page, not the file", r.status == 200 and "ygg-home prove" in str(r.data) and "fake-door" not in str(r.data), r)
    r = evil_key.prove(evil)
    code = r.j("code")
    check("the server's own device proves a key: it only gets to wait", r.status == 200 and r.j("state") == "waiting" and "bifrost_home" not in evil.jar, r)
    l = owner.get("/api/home/list")
    check("the owner's device sees the question, with the same number", [x["code"] for x in l.j("asks", [])] == [code], l)
    r = evil_key.say(owner, "yes", str(code))
    check("a yes made up by the server (the owner's session and pass, another key) is refused", r.status == 403, r)
    r = evil.post("/api/home/answer", {"what": "yes", "id": code})
    check("a yes from the new device itself is refused", r.status == 401, r)
    check("…and it still reaches nothing", evil.get("/api/x").status == 401, "")
    r = mine.say(owner, "yes", str(code))
    check("the owner's signed yes is taken", r.status == 200 and len(r.j("devices", [])) == 2, r)
    r = evil_key.prove(evil)
    check("now that device comes in", r.j("state") == "ok" and evil.get("/api/x").status == 200, r)

    sock, first = v1auth.hold_stream(t, evil)
    check("its event stream runs", b"data: tick" in first and v1auth.wait_until(lambda: live["n"] == 1, 5), first[:200])
    did = next((x["id"] for x in owner.get("/api/home/list").j("devices", []) if x["id"] != owner.get("/api/home/list").j("me")), "")
    t0 = time.monotonic()
    r = mine.say(owner, "forget", did)
    gone = v1auth.wait_until(lambda: live["n"] == 0, 5)
    check("taken off the list: its open stream ends within 1.5 s", r.status == 200 and gone and time.monotonic() - t0 < 1.5, (r, live, time.monotonic() - t0))
    check("…and it is out, its old pass with it", evil.get("/api/x").status == 401, "")
    sock.close()

    res = enroll("newroot", os.path.join(d, "newroot"), False)
    asks = lambda: [x for x in owner.get("/api/home/list").j("asks", []) if x["kind"] == "root"]
    v1auth.wait_until(lambda: len(asks()) == 1, 12)
    got = asks()
    check("a root the server enrolled waits for a yes", res.status == 200 and len(got) == 1 and got[0]["name"] == "newroot", (res, got))
    held = json.load(open(listf)) if os.path.exists(listf) else {}
    check("…and is not on home's list", held.get("on") is True and held.get("roots") == [], held.get("roots"))
    r = subprocess.run([a.bin, "home-list", "--file", listf], capture_output=True, text=True)
    check("the command at the computer shows it waiting", r.returncode == 0 and "waits" in r.stdout and "newroot" in r.stdout, r)
    r = subprocess.run([a.bin, "home-list", "--file", listf, "yes", got[0]["code"] if got else "0"], capture_output=True, text=True)
    l = owner.get("/api/home/list")
    check("…and says yes: the bridge takes it at once", r.returncode == 0 and [x["name"] for x in l.j("roots", [])] == ["newroot"] and l.j("asks") == [], (r, l))

    switch("off")
    check("switched off: the trunk's word is enough again, at once", evil.get("/api/x").status == 200, "")
    switch("on")
    check("switched on again: the same list as before", owner.get("/api/x").status == 200 and evil.get("/api/x").status == 401, "")


if __name__ == "__main__":
    main()
