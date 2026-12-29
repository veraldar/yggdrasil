#!/usr/bin/env python3
"""root-perms-e2e.py — permissions between roots + incognito, on three real brains.

home, lab and thor on scratch ports with the mock model and the fake harnesses (no LLM, no live unit).
Between them stand doors like the trunk's (trunk/src/switch.rs): of the caller's headers only
content-type and x-ygg-peer cross, the query crosses, and the door names the sender
(x-ygg-via, x-ygg-from). The owner's phone = a call carrying the door's secret.

  default    today's calls between roots go through (placed work, its report, message to MAIN, lists)
  override   a root's rule for one other root refuses there and only there; back to default restores
  incognito  shut to home's agents, their tools, the librarian and the other roots; open to the phone;
             work already running still reports
  corrupt    an unreadable rules file closes the root; it is not rewritten until set again
  off        a root that is off is read-only here, and nothing waits to be applied
  files      add / replace / delete on a joined root through home; deleting off until turned on
  encoded    an id or name written with a %-escape meets the same rule
  gobetween  one joined root gets nothing of another's through home, nor home of a third through one
  lost       a change whose answer is lost on the way back is never called "nothing was changed"
  claimed    a joined root saying it is home is not taken for it
  old        (--old BIN) an old joined root under a new home, and an old home over a new joined root

    root-perms-e2e.py --bin PATH [--old PATH] [--port-base N] [--keep]        exit 0 = all green

The red arm: `--bin <a brain from before the rules>` — override, incognito, corrupt and files fail.
"""
import argparse, base64, http.server, json, os, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request, uuid

import heavy

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.realpath(os.path.join(HERE, "..", "root"))
FAKE_BIN = os.path.join(HERE, "fake-harness")
PEER_TOKEN, DOOR = "perms-peer-token", "perms-door-token"
ROLES = {r: {"harness": "claude", "model": "opus"} for r in ("lead", "build", "fix", "review", "research")}
NAMES = ("home", "lab", "thor")
FAILS, DONE = [], []


def check(name, ok, detail=""):
    DONE.append(name)
    print(("  ok   " if ok else "  FAIL ") + name + ("" if ok else f"  — {str(detail)[:600]}"), flush=True)
    if not ok:
        FAILS.append(name)
    return ok


def wait(pred, timeout=30, step=0.25):
    end = time.time() + timeout
    while True:
        try:
            v = pred()
            if v:
                return v
        except Exception:  # noqa: BLE001 — not there yet
            pass
        if time.time() > end:
            return None
        time.sleep(step)


def call(port, method, path, body=None, headers=None, timeout=30):
    """(status, json) — any status; 0 = no answer at all."""
    data = None if body is None else json.dumps(body).encode()
    h = {"content-type": "application/json"} if data is not None else {}
    h.update(headers or {})
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            code, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        code, raw = e.code, e.read()
    except Exception as e:  # noqa: BLE001
        return 0, {"error": str(e)}
    try:
        return code, json.loads(raw)
    except ValueError:
        return code, raw.decode(errors="replace")


class Door(threading.Thread):
    """One direction of the trunk: what `src` sends to `dst`. One request per connection."""

    def __init__(self, src, port, dst_port):
        super().__init__(daemon=True)
        self.src, self.port, self.dst = src, port, dst_port
        # (method, path prefix, what happens to that call): unlinked = refused before it is sent on;
        # drop / away / died / hang = the far brain gets it and answers, the answer never arrives
        self.fault = None
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", port))
        self.sock.listen(64)
        self.start()

    def run(self):
        while True:
            try:
                c, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self.one, args=(c,), daemon=True).start()

    def one(self, c):
        with c:
            try:
                buf = b""
                while b"\r\n\r\n" not in buf:
                    got = c.recv(65536)
                    if not got:
                        return
                    buf += got
                head, body = buf.split(b"\r\n\r\n", 1)
                lines = head.decode("latin-1").split("\r\n")
                headers = dict(line.split(":", 1) for line in lines[1:])
                headers = {k.lower(): v.strip() for k, v in headers.items()}
                length = int(headers.get("content-length", 0))
                while len(body) < length:
                    got = c.recv(65536)
                    if not got:
                        return
                    body += got
                passed = [f"{k}: {headers[k]}" for k in ("content-type", "x-ygg-peer") if k in headers]
                method, path = lines[0].split()[:2]
                fault = self.fault and method == self.fault[0] and path.startswith(self.fault[1]) and self.fault[2]

                def refuse(why):
                    text = json.dumps({"error": why}).encode()
                    c.sendall(b"HTTP/1.1 502 Bad Gateway\r\ncontent-type: application/json\r\ncontent-length: %d\r\nconnection: close\r\n\r\n" % len(text) + text)

                if fault == "unlinked":
                    refuse("root 'lab' not linked")
                    return
                new = [lines[0], f"host: 127.0.0.1:{self.dst}", f"content-length: {len(body)}", "connection: close",
                       "x-ygg-via: wg", f"x-ygg-from: {self.src}", *passed]
                try:
                    up = socket.create_connection(("127.0.0.1", self.dst), 3)
                except OSError:
                    # what the far node says when its brain is not there (trunk/src/switch.rs)
                    refuse("local brain unreachable: Connection Failed: Connect error: Connection refused")
                    return
                with up:
                    up.settimeout(None)
                    up.sendall("\r\n".join(new).encode("latin-1") + b"\r\n\r\n" + body)
                    while True:
                        got = up.recv(65536)
                        if not got:
                            break
                        if not fault:
                            c.sendall(got)
                    if fault == "away":
                        refuse("root 'lab' went away mid-call")
                    elif fault == "died":
                        refuse("local brain unreachable: Network Error: Connection reset by peer")
                    elif fault == "hang":
                        time.sleep(12)
            except OSError:
                return


class Node(http.server.ThreadingHTTPServer):
    """The peer list a joined root's node gives its brain (YGG_PEERS_FROM)."""

    def __init__(self, port, rows):
        text = json.dumps(rows).encode()

        class Answer(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(text)))
                self.end_headers()
                self.wfile.write(text)

            def log_message(self, *_):
                pass

        super().__init__(("127.0.0.1", port), Answer)
        threading.Thread(target=self.serve_forever, daemon=True).start()


class Rig:
    def __init__(self, a, tmp):
        self.a, self.tmp = a, tmp
        base = a.port_base
        self.port = {n: base + i for i, n in enumerate(NAMES)}
        self.mock, self.lib = base + 3, base + 4
        self.doors = {}
        for i, src in enumerate(NAMES):
            for j, dst in enumerate(NAMES):
                if src != dst:
                    self.doors[src, dst] = Door(src, base + 10 + i * 3 + j, self.port[dst])
        self.procs = {}
        self.bin = {n: a.bin for n in NAMES}
        # per brain, on top of its usual environment: {name: {KEY: value | None = unset}}
        self.tweak = {}

    def spawn(self, key, cmd, env, log):
        with open(log, "ab") as f:
            self.procs[key] = subprocess.Popen(cmd, env=env, stdout=f, stderr=subprocess.STDOUT, cwd=self.tmp)

    def stop(self, key):
        """Ends a process this rig started, by the handle it holds."""
        p = self.procs.pop(key, None)
        if p:
            p.terminate()
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()

    def brain(self, name, binary=None):
        self.stop(name)
        self.bin[name] = binary or self.bin[name]
        d = os.path.join(self.tmp, name)
        for sub in ("work/artifacts", "data", "home", "claude"):
            os.makedirs(os.path.join(d, sub), exist_ok=True)
        profiles = os.path.join(d, "agents.json")
        with open(profiles, "w") as f:
            json.dump({"agent": ROLES}, f)
        env = {
            "HOME": os.path.join(d, "home"), "PATH": FAKE_BIN + ":" + os.environ["PATH"], "LANG": "C.UTF-8",
            "YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{self.mock}", "YGG_UPSTREAM_STYLE": "anthropic",
            "YGG_UPSTREAM_API_KEY": "mock", "YGG_UPSTREAM_MODEL": "mock", "YGG_WAKE_DEBOUNCE_MS": "400",
            "YGG_PEER_TOKEN": PEER_TOKEN, "YGG_DOOR_TOKEN": DOOR, "YGG_LISTEN": f"127.0.0.1:{self.port[name]}",
            "YGG_DATA_DIR": os.path.join(d, "data"), "YGG_PROFILES": profiles, "YGG_PROJECT_DIR": os.path.join(d, "work"),
            "CLAUDE_CONFIG_DIR": os.path.join(d, "claude"), "YGG_ROOT_NAME": name,
            "E2E_BRAIN_API": f"http://127.0.0.1:{self.port[name]}",
            "YGG_PEERS": ",".join(f"{o}=http://127.0.0.1:{self.doors[name, o].port}" for o in NAMES if o != name),
        }
        if name == "home":
            env["YGG_EXTENSIONS"] = f"librarian=http://127.0.0.1:{self.lib}"
        else:
            env.update(YGG_ROOT_MAIN="1", YGG_HOME_ROOT="home")
        for k, v in self.tweak.get(name, {}).items():
            env.pop(k, None)
            if v is not None:
                env[k] = v
        self.spawn(name, [self.bin[name]], env, os.path.join(self.tmp, f"{name}.log"))
        return wait(lambda: call(self.port[name], "GET", "/root", timeout=3)[0] == 200, 20)

    # ── who calls ────────────────────────────────────────────────────────────
    def phone(self, method, path, body=None, root="home", timeout=30):
        return call(self.port[root], method, path, body, {"x-ygg-door": DOOR}, timeout)

    def agent(self, method, path, body=None, root="home"):
        return call(self.port[root], method, path, body)

    def peer(self, src, dst, method, path, body=None):
        """What `src`'s brain sends `dst`: through the door, with the peer token."""
        return call(self.doors[src, dst].port, method, path, body, {"x-ygg-peer": PEER_TOKEN})

    # ── what is there ────────────────────────────────────────────────────────
    def sessions(self, root, owner=True):
        v = (self.phone if owner else self.agent)("GET", "/session", root=root)[1]
        return v if isinstance(v, list) else []

    def by_title(self, root, title, owner=True):
        return next((s for s in self.sessions(root, owner) if s.get("title") == title), None)

    def messages(self, root, sid):
        v = self.phone("GET", f"/session/{sid}/message", root=root)[1]
        return v if isinstance(v, list) else []

    def main_of(self, root):
        return wait(lambda: self.by_title(root, "[MAIN]"), 20)["id"]

    def tool(self, root, sid, name, args, timeout=60):
        """MAIN of `root` calls tree tool `name`, as scripted by the owner's turn; its output."""
        before = {m["info"]["id"] for m in self.messages(root, sid)}
        text = "tool:" + json.dumps([[[name, args]]])
        code, v = self.phone("POST", f"/session/{sid}/message?async=1", {"parts": [{"type": "text", "text": text}], "meta": {"key": uuid.uuid4().hex}}, root=root, timeout=timeout)
        if code >= 300:
            return f"post failed {code} {v}"

        def done():
            for m in self.messages(root, sid):
                if m["info"]["id"] in before:
                    continue
                for p in m.get("parts") or []:
                    state = p.get("state") or {}
                    if p.get("type") == "tool" and p.get("tool") == name and state.get("status") in ("completed", "error"):
                        sent = json.dumps(state.get("input"), sort_keys=True)
                        if sent == json.dumps(args, sort_keys=True):
                            return state.get("output") or state.get("error") or "(empty)"
            return None

        out = wait(done, timeout)
        wait(lambda: sid not in (self.phone("GET", "/session/status", root=root)[1] or {}), 20)
        return out or "no tool output"

    def start_on_lab(self, main, title, brief):
        return self.tool("home", main, "session_start", {"root": "lab", "title": title, "agent": "build", "brief": brief})

    def card(self, root, title):
        s = self.by_title(root, title)
        return ((s or {}).get("card") or {}).get("status")

    def reported(self, title, timeout=60):
        return wait(lambda: self.card("home", title) == "done", timeout)

    def rules(self, body, on="lab"):
        """The owner sets `on`'s rules from the phone, through home."""
        return self.phone("PATCH", f"/root/{on}/permissions", body)


def names(rows):
    return [r.get("title") or r.get("name") for r in rows] if isinstance(rows, list) else rows


def section(title):
    print(f"\n── {title}", flush=True)


def default(rig, ctx):
    section("default: today's calls go through")
    home, lab = ctx["home_main"], ctx["lab_main"]
    out = rig.start_on_lab(home, "alpha-work", "reply with exactly: ALPHADONE")
    check("home's MAIN places work on lab", out.startswith("STARTED"), out)
    check("its report comes home", rig.reported("alpha-work"), rig.by_title("home", "alpha-work"))
    code, rows = rig.agent("GET", "/root/lab/sessions")
    check("home's agents list lab's sessions", code == 200 and "alpha-work" in json.dumps(rows), (code, rows))
    code, rows = rig.agent("GET", "/root/lab/artifacts")
    check("and lab's artifacts", code == 200, (code, rows))
    proxy = wait(lambda: rig.by_title("lab", "[MAIN] home"), 45)
    if check("lab knows home's MAIN", proxy, names(rig.sessions("lab"))):
        out = rig.tool("lab", lab, "session_send", {"id": proxy["id"], "message": "lab says HELLO-FROM-LAB"})
        check("lab's MAIN messages home's MAIN", out.startswith("SENT"), out)
        check("the message arrives", wait(lambda: "HELLO-FROM-LAB" in json.dumps(rig.messages("home", home)) + json.dumps(rig.phone("GET", f"/session/{home}/inbox")[1]), 30))
    code, _ = rig.peer("thor", "lab", "GET", "/session")
    check("another root reads lab's sessions", code == 200, code)
    code, v = rig.peer("thor", "lab", "PUT", "/provider", {"name": "evil"})
    check("and still cannot write its settings", code == 403, (code, v))
    code, v = rig.agent("GET", "/permissions")
    check("an agent does not read the rules", code == 403, (code, v))
    code, v = rig.agent("PATCH", "/root/lab/permissions", {"incognito": True})
    check("nor set a joined root's", code == 403, (code, v))
    code, v = rig.phone("GET", "/root/lab/permissions")
    check("the phone reads lab's rules through home", code == 200 and v.get("state") == "ok" and v.get("incognito") is False, (code, v))


def override(rig, ctx):
    section("override: one root's rule for one other root")
    home = ctx["home_main"]
    code, v = rig.rules({"roots": {"home": {"preset": "look"}}})
    check("the phone limits home on lab to looking", code == 200 and any(r.get("home") and r.get("preset") == "look" for r in v.get("roots", [])), (code, v))
    out = rig.start_on_lab(home, "beta-work", "reply with exactly: BETADONE")
    check("home's MAIN is refused, with the reason", "does not let" in out and "lab" in out, out)
    check("nothing was started on lab", rig.by_title("lab", "beta-work") is None, names(rig.sessions("lab")))
    check("lab's MAIN is told", wait(lambda: "was refused" in json.dumps(rig.messages("lab", ctx["lab_main"])), 15))
    code, _ = rig.agent("GET", "/root/lab/sessions")
    check("looking still works", code == 200, code)
    code, v = rig.peer("thor", "lab", "POST", "/session", {"title": "thors", "report_to": {"root": "thor", "session": "ses_thors"}})
    check("thor is not limited by home's rule", code == 200, (code, v))
    rig.rules({"roots": {"thor": {"preset": "closed"}}})
    check("a rule for thor closes thor", rig.peer("thor", "lab", "GET", "/session")[0] == 403)
    check("and not home", rig.agent("GET", "/root/lab/sessions")[0] == 200)
    code, v = rig.rules({"roots": {"home": None, "thor": None}})
    check("back to default", code == 200 and not any(r.get("set") for r in v.get("roots", [])), v)
    out = rig.start_on_lab(home, "gamma-work", "reply with exactly: GAMMADONE")
    check("home places work again", out.startswith("STARTED"), out)
    check("thor reads again", rig.peer("thor", "lab", "GET", "/session")[0] == 200)
    rig.reported("gamma-work")


def encoded(rig, ctx):
    section("the same id written another way (%-encoded)")
    rig.rules({"incognito": False, "every": {"preset": "own"}, "roots": {"thor": None}})
    code, mine = rig.phone("POST", "/session", {"title": "labs own work"}, root="lab")
    sid = mine["id"]
    enc = "%73" + sid[1:]
    for m, tail, body in (("PATCH", "", {"title": "taken over"}), ("POST", "/message?async=1", {"parts": [{"type": "text", "text": "hi"}]}), ("POST", "/close", {}), ("DELETE", "", None)):
        plain = rig.peer("thor", "lab", m, f"/session/{sid}{tail}", body)[0]
        code, v = rig.peer("thor", "lab", m, f"/session/{enc}{tail}", body)
        check(f"thor {m} {tail or '/session/<id>'}: plain refused", plain == 403, plain)
        check(f"thor {m} {tail or '/session/<id>'}: encoded refused", code in (403, 404), (code, v))
    check("lab's session is untouched", bool(rig.by_title("lab", "labs own work")), names(rig.sessions("lab")))
    rig.phone("POST", "/artifacts", {"name": "enc-probe.md", "content_b64": base64.b64encode(b"labs").decode()}, root="lab")
    for m, body in (("PATCH", {"name": "enc-taken.md"}), ("DELETE", None)):
        code, v = rig.peer("thor", "lab", m, "/artifacts/%65nc-probe.md", body)
        check(f"thor {m} encoded artifact refused", code in (403, 404), (code, v))
    check("home's agent cannot read rules by another spelling", rig.agent("GET", "/%70ermissions", root="lab")[0] in (403, 404), "")
    rig.rules({"every": {"preset": "look"}})
    code, v = rig.peer("thor", "lab", "HEAD", f"/session/{sid}")
    check("HEAD is no way round", code in (403, 404, 200), code)
    rig.rules({"incognito": True})
    code, v = rig.agent("GET", "/root/%6cab/sessions")
    check("home's agent: incognito root by another spelling", code in (403, 404) or not v, (code, str(v)[:200]))
    rig.rules({"incognito": False, "every": {"preset": "own"}})


def incognito(rig, ctx):
    section("incognito")
    home = ctx["home_main"]
    code, own = rig.agent("POST", "/session", {"title": "labs-own-affair"}, root="lab")
    check("lab has a session of its own", code == 200, own)
    wait(lambda: "labs-own-affair" in json.dumps(rig.agent("GET", "/root/lab/sessions")[1]), 45)
    check("open: home's agents see it", "labs-own-affair" in json.dumps(rig.agent("GET", "/root/lab/sessions")[1]))
    alpha = rig.by_title("home", "alpha-work")["id"]
    said = lambda o: "ALPHADONE" in o.partition("last reply there:")[2]  # noqa: E731
    out = rig.tool("home", home, "session_read", {"id": alpha})
    check("open: MAIN reads what lab's session said", said(out), out)
    hit = wait(lambda: "alpha-work" in (o := rig.tool("home", home, "librarian_search", {"query": "ALPHADONE"})) and o, 40, 2)
    check("open: the librarian finds it", hit, rig.tool("home", home, "librarian_search", {"query": "ALPHADONE"}))
    out = rig.start_on_lab(home, "delta-long", "sleep 25\nreply with exactly: DELTADONE")
    check("long work is running on lab", out.startswith("STARTED"), out)

    code, v = rig.rules({"incognito": True})
    check("the phone turns lab incognito", code == 200 and v.get("incognito") is True, (code, v))
    code, v = rig.agent("GET", "/root/lab/sessions")
    check("home's agents: lab's sessions are shut", code == 403 and "incognito" in json.dumps(v), (code, v))
    code, v = rig.agent("GET", "/root/lab/artifacts")
    check("home's agents: lab's artifacts are shut", code == 403, (code, v))
    code, v = rig.phone("GET", "/root/lab/sessions")
    check("the phone still lists them", code == 200 and "labs-own-affair" in json.dumps(v), (code, v))
    code, v = rig.phone("GET", "/root/lab/artifacts")
    check("and the artifacts", code == 200, (code, v))
    out = rig.start_on_lab(home, "epsilon-work", "reply with exactly: EPSILONDONE")
    check("MAIN cannot start work there", "incognito" in out and not out.startswith("STARTED"), out)
    out = rig.tool("home", home, "session_read", {"id": alpha})
    check("MAIN no longer reads what was said", "last reply" not in out and "incognito" in out, out)
    out = rig.tool("home", home, "librarian_search", {"query": "ALPHADONE"})
    check("nor through the librarian", "alpha-work" not in out, out)
    check("home's agents: the proxy's messages are shut", rig.agent("GET", f"/session/{alpha}/message")[0] == 403)
    check("the phone opens them", rig.phone("GET", f"/session/{alpha}/message")[0] == 200)
    listed = names(rig.sessions("home", owner=False))
    check("the phone lists lab's MAIN here", "[MAIN] lab" in names(rig.sessions("home")), names(rig.sessions("home")))
    check("home's agents do not", "[MAIN] lab" not in listed, listed)
    check("thor is shut out", rig.peer("thor", "lab", "GET", "/session")[0] == 403)
    code, v = rig.peer("thor", "lab", "GET", "/root")
    check("thor still sees that lab is there", code == 200 and v.get("incognito") is True and not v.get("main") and not v.get("health"), (code, v))
    for who, answer in (("the phone", rig.phone("GET", "/root")[1]), ("an agent", rig.agent("GET", "/root")[1])):
        row = next((r for r in answer.get("roots") or [] if r.get("name") == "lab"), {})
        check(f"home's /root says lab is incognito, to {who}", row.get("incognito") is True, row)
    check("lab's own agents are not another root", "labs-own-affair" in json.dumps(rig.agent("GET", "/session", root="lab")[1]))
    check("work already running still reports home", rig.reported("delta-long", 90), rig.by_title("home", "delta-long"))

    code, v = rig.rules({"incognito": False})
    check("turned off", code == 200 and v.get("incognito") is False, (code, v))
    check("home's agents see lab again", rig.agent("GET", "/root/lab/sessions")[0] == 200)
    out = rig.tool("home", home, "session_read", {"id": alpha})
    check("and read it", said(out), out)


def gobetween(rig, ctx):
    section("home is no go-between: one joined root gets nothing of another's through it")
    code, v = rig.phone("POST", "/session", {"title": "thors-private"}, root="thor")
    tid = v["id"]
    say = lambda text: rig.phone("POST", f"/session/{tid}/message?async=1", {"parts": [{"type": "text", "text": text}]}, root="thor")  # noqa: E731
    say("reply with exactly: THORSECRET")
    check("thor has something to say", wait(lambda: "THORSECRET" in json.dumps(rig.messages("thor", tid)), 40))
    code, v = rig.phone("POST", "/root/thor/artifacts", {"name": "thor-private.md", "content_b64": base64.b64encode(b"THORFILE").decode()})
    check("and a file", code == 200, (code, v))
    code, v = rig.rules({"roots": {"lab": {"preset": "closed"}}}, on="thor")
    check("thor closes itself to lab", code == 200 and rig.peer("lab", "thor", "GET", f"/session/{tid}/message")[0] == 403, (code, v))

    def placed(rid, title):
        code, v = rig.peer("lab", "home", "POST", "/tree/placed", {"root": "thor", "id": rid, "title": title, "by": {"root": "lab"}})
        return v.get("proxy") if code == 200 and isinstance(v, dict) else None

    proxy = placed(tid, "innocent")
    code, v = rig.peer("lab", "home", "GET", f"/session/{proxy}/message") if proxy else (0, "no proxy")
    check("2a: lab does not read thor's session through home", "THORSECRET" not in json.dumps(v), (code, str(v)[:200]))
    listing = placed("../session?", "the-list")
    code, v = rig.peer("lab", "home", "GET", f"/session/{listing}/message") if listing else (0, "no proxy")
    check("2a: nor thor's list of sessions, by an id that is a path", "thors-private" not in json.dumps(v), (code, str(v)[:300]))

    code, v = rig.peer("lab", "home", "POST", "/file/artifact", {"root": "thor", "name": "thor-private.md"})
    check("2c: lab gets no file of thor's through home", code >= 400, (code, v))
    got = rig.peer("lab", "home", "GET", f"/file/{v['hash']}")[1] if code == 200 else ""
    check("2c: nor its bytes", "THORFILE" not in str(got), str(got)[:100])
    code, v = rig.phone("POST", "/file/artifact", {"root": "thor", "name": "thor-private.md"})
    check("the phone still gets it", code == 200, (code, v))
    mine = base64.b64encode(b"LABS-OWN-FILE").decode()
    rig.phone("POST", "/root/lab/artifacts", {"name": "labs-own.md", "content_b64": mine})
    code, v = rig.peer("lab", "home", "POST", "/file/artifact", {"root": "lab", "name": "labs-own.md"})
    check("lab's own file still goes to home for lab", code == 200, (code, v))

    # 2b: the live feed. home's follower asks thor for the owner, whatever thor's rules say
    def feed():
        code, v = rig.peer("lab", "home", "POST", "/event/feed", {"sessions": [proxy], "wait": 0})
        epoch = v.get("epoch") if isinstance(v, dict) else None
        return json.dumps(rig.peer("lab", "home", "POST", "/event/feed", {"sessions": [proxy], "after": 0, "epoch": epoch, "wait": 0})[1])

    if proxy:
        rig.peer("lab", "home", "GET", f"/session/{proxy}/message")
        time.sleep(2)
        rig.rules({"incognito": True}, on="thor")
        say("reply with exactly: THORLIVE")
        wait(lambda: "THORLIVE" in json.dumps(rig.messages("thor", tid)), 40)
        time.sleep(3)
        seen = feed()
        check("2b: nothing of thor's live events reaches lab", "THORLIVE" not in seen, seen[:400])
    rig.rules({"incognito": False, "roots": {"lab": None}}, on="thor")

    # home keeps a copy of a page of lab's: it is lab's, and home hands it to no third root
    page = b"<p>LABPLAN</p>"
    code, v = rig.phone("POST", "/root/lab/artifacts", {"name": "plan.html", "content_b64": base64.b64encode(page).decode()})
    check("lab has a page", code == 200, (code, v))
    folder = os.path.join(rig.tmp, "home", "work", "artifacts")
    with open(os.path.join(folder, "plan.html"), "wb") as f:
        f.write(page)
    with open(os.path.join(folder, "homes-own.md"), "w") as f:
        f.write("HOMES OWN")
    check("home knows the copy is lab's", wait(lambda: rig.phone("GET", "/artifacts")[1].get("copies", {}).get("plan.html") == "lab", 30), rig.phone("GET", "/artifacts")[1].get("copies"))
    rig.rules({"incognito": True})
    code, rows = rig.peer("thor", "home", "GET", "/file/artifacts")
    check("thor's list of home's files has home's own", code == 200 and "homes-own.md" in names(rows), (code, names(rows)))
    check("and not the copy of lab's", "plan.html" not in names(rows), names(rows))
    code, v = rig.peer("thor", "home", "POST", "/file/artifact", {"name": "plan.html"})
    missing = rig.peer("thor", "home", "POST", "/file/artifact", {"name": "no-such.html"})
    check("asked for by name it is as missing", code == 404 and missing[0] == 404, (code, v, missing))
    got = rig.peer("thor", "home", "GET", f"/file/{v['hash']}")[1] if code == 200 else ""
    check("nor its bytes", "LABPLAN" not in str(got), str(got)[:100])
    code, rows = rig.peer("lab", "home", "GET", "/file/artifacts")
    check("lab still sees its own copy on home", code == 200 and "plan.html" in names(rows), (code, names(rows)))
    check("lab still gets it", rig.peer("lab", "home", "POST", "/file/artifact", {"name": "plan.html"})[0] == 200)
    code, rows = rig.phone("GET", "/file/artifacts")
    check("the phone sees it", code == 200 and "plan.html" in names(rows), (code, names(rows)))
    rig.rules({"incognito": False})

    # thor is closed to home and open to lab: a program at home does not read it through lab's copy
    code, rows = rig.agent("GET", "/root/thor/sessions", root="lab")
    check("lab's own agents list thor's sessions", code == 200 and "thors-private" in json.dumps(rows), (code, str(rows)[:200]))
    code, v = rig.rules({"roots": {"home": {"preset": "closed"}}}, on="thor")
    check("thor closes itself to home", code == 200 and rig.peer("home", "thor", "GET", "/session")[0] == 403, (code, v))
    code, rows = rig.peer("home", "lab", "GET", "/root/thor/artifacts")
    check("home gets no file names of thor's through lab", code == 403 and "thor-private.md" not in json.dumps(rows), (code, str(rows)[:300]))
    code, rows = rig.peer("home", "lab", "GET", "/root/thor/sessions")
    check("nor its session titles", code == 403 and "thors-private" not in json.dumps(rows), (code, str(rows)[:300]))
    check("home still asks lab about lab itself", rig.peer("home", "lab", "GET", "/root/lab/sessions")[0] == 200)
    check("lab's own agents still list thor's", rig.agent("GET", "/root/thor/sessions", root="lab")[0] == 200)
    rig.rules({"roots": {"home": None}}, on="thor")


def claimed(rig, ctx):
    section("a joined root that says it is home")
    data = os.path.join(rig.tmp, "lab", "data")
    snap = lambda n: os.path.join(data, "roots", f"{n}.json")  # noqa: E731
    seen = lambda n: os.path.isfile(snap(n)) and json.load(open(snap(n))).get("seen")  # noqa: E731
    # a v1 join: lab is told no home
    rig.tweak["lab"] = {"YGG_HOME_ROOT": None}
    check("lab starts, told no home", rig.brain("lab"))
    check("lab has heard home", wait(lambda: seen("home"), 45))
    time.sleep(2)
    rig.tweak["thor"] = {"YGG_ROOT_MAIN": None, "YGG_HOME_ROOT": None}
    since = time.time() * 1000
    check("thor comes back saying it is home", rig.brain("thor") and rig.peer("lab", "thor", "GET", "/root")[1].get("is_home") is True)
    check("lab has heard that", wait(lambda: (seen("thor") or 0) > since, 90))
    time.sleep(2)
    code, v = rig.peer("thor", "lab", "PUT", "/root/theme", {"theme": "terminus"})
    check("3a: thor is not taken for home", code == 403, (code, v))
    code, v = rig.peer("thor", "lab", "PATCH", "/permissions?ygg-owner=1", {"every": {"preset": "open"}})
    check("3a: and carries no owner's mark", code == 403, (code, v))
    code, v = rig.rules({"incognito": True})
    check("the phone turns lab incognito", code == 200, (code, v))
    code, v = rig.phone("GET", "/root/lab/sessions")
    check("3a: the phone is not shut out of it", code == 200, (code, v))
    code, v = rig.rules({"incognito": False})
    check("3a: and can turn it off again", code == 200 and v.get("incognito") is False, (code, v))

    # the race: lab hears the claimer before home ever answered. Its node names home (`/_wg/_roots`, trunk/src/wg.rs)
    node = Node(rig.a.port_base + 5, [{"id": "home", "up": True, "home": True}, {"id": "thor", "up": True, "home": False}])
    rig.tweak["lab"]["YGG_PEERS_FROM"] = f"http://127.0.0.1:{rig.a.port_base + 5}/_wg/_roots"
    rig.stop("lab")
    rig.stop("home")
    shutil.rmtree(data, ignore_errors=True)
    check("lab starts anew, home away", rig.brain("lab"))
    check("lab has heard thor", wait(lambda: seen("thor"), 45))
    time.sleep(2)
    code, v = rig.peer("thor", "lab", "PATCH", "/permissions?ygg-owner=1", {"every": {"preset": "open"}})
    check("3b: a claimer heard before home is not taken for it", code == 403, (code, v))
    check("home comes back", rig.brain("home"))
    code, v = wait(lambda: (lambda r: r if r[0] == 200 else None)(rig.rules({"incognito": True})), 30) or (0, "no answer")
    check("3b: the phone turns lab incognito through home", code == 200 and v.get("incognito") is True, (code, v))
    code, v = rig.phone("GET", "/root/lab/sessions")
    check("3b: and still sees it", code == 200, (code, v))
    node.shutdown()
    node.server_close()

    for n in NAMES:
        rig.tweak.pop(n, None)
    shutil.rmtree(data, ignore_errors=True)
    for n in NAMES:
        rig.brain(n)
    ctx["home_main"], ctx["lab_main"] = rig.main_of("home"), rig.main_of("lab")
    wait(lambda: all(rig.phone("GET", f"/root/{n}/sessions")[0] == 200 for n in ("lab", "thor")), 45)


def corrupt(rig, ctx):
    section("a rules file that cannot be read")
    home = ctx["home_main"]
    path = os.path.join(rig.tmp, "lab", "data", "permissions.json")
    with open(path, "w") as f:
        f.write("{oops")
    out = rig.start_on_lab(home, "zeta-work", "reply with exactly: ZETADONE")
    check("home is shut out, told why", "cannot read its permissions" in out, out)
    check("thor is shut out", rig.peer("thor", "lab", "GET", "/session")[0] == 403)
    code, v = rig.phone("GET", "/root/lab/permissions")
    check("the phone sees the state", code == 200 and v.get("state") == "unreadable", (code, v))
    check("the phone still reads lab", rig.phone("GET", "/root/lab/sessions")[0] == 200)
    code, v = rig.rules({"incognito": False})
    check("a partial change leaves the file alone", code == 409 and open(path).read() == "{oops", (code, v))
    code, v = rig.rules({"every": {"preset": "own"}})
    check("set again from the phone", code == 200 and v.get("state") == "ok", (code, v))
    out = rig.start_on_lab(home, "eta-work", "reply with exactly: ETADONE")
    check("home places work again", out.startswith("STARTED"), out)
    rig.reported("eta-work")


def off(rig, ctx):
    section("a root that is off")
    rig.phone("GET", "/root/lab/permissions")
    rig.stop("lab")
    code, v = rig.phone("GET", "/root/lab/permissions")
    check("the last known rules, read-only", code == 200 and v.get("offline") is True and v.get("seen_ms"), (code, v))
    code, v = rig.rules({"incognito": True})
    check("a change is refused, not queued", code == 503 and v.get("offline") is True, (code, v))
    check("lab starts again", rig.brain("lab"))
    back = wait(lambda: (lambda c, v: c == 200 and not v.get("offline") and v)(*rig.phone("GET", "/root/lab/permissions")), 45)
    time.sleep(3)
    code, v = rig.phone("GET", "/root/lab/permissions")
    check("nothing was applied when it came back", back and v.get("incognito") is False, (code, v))


def files(rig, ctx):
    section("files on a joined root, through home")
    b64 = lambda s: base64.b64encode(s.encode()).decode()  # noqa: E731
    disk = os.path.join(rig.tmp, "lab", "work", "artifacts", "perms-rig.md")
    code, v = rig.phone("POST", "/root/lab/artifacts", {"name": "perms-rig.md", "content_b64": b64("one")})
    check("the phone adds a file on lab", code == 200 and os.path.isfile(disk), (code, v))
    code, v = rig.agent("PATCH", "/root/lab/artifacts/perms-rig.md", {"content_b64": b64("two")})
    check("home's agents replace it (open by default)", code == 200 and open(disk).read() == "two", (code, v))
    check("deleting is off, for the phone too", rig.phone("DELETE", "/root/lab/artifacts/perms-rig.md")[0] == 403 and os.path.isfile(disk))
    rig.rules({"phone": {"delete_artifacts": True}})
    check("turned on, an agent still cannot", rig.agent("DELETE", "/root/lab/artifacts/perms-rig.md")[0] == 403 and os.path.isfile(disk))
    check("thor cannot", rig.peer("thor", "lab", "DELETE", "/artifacts/perms-rig.md")[0] == 403 and os.path.isfile(disk))
    code, v = rig.phone("DELETE", "/root/lab/artifacts/perms-rig.md")
    check("the phone deletes it", code == 200 and not os.path.exists(disk), (code, v))
    rig.rules({"phone": {"delete_artifacts": False}})


def lost(rig, ctx):
    section("an answer lost on the way back is never 'nothing was changed'")
    door = rig.doors["home", "lab"]
    b64 = lambda s: base64.b64encode(s.encode()).decode()  # noqa: E731
    disk = os.path.join(rig.tmp, "lab", "work", "artifacts", "lost.md")

    def incognito_on_disk():
        try:
            with open(os.path.join(rig.tmp, "lab", "data", "permissions.json")) as f:
                return json.load(f).get("incognito") is True
        except OSError:
            return False

    def faulted(kind, method, path, act):
        door.fault = (method, path, kind)
        try:
            return act()
        finally:
            door.fault = None

    def honest(what, code, v):
        text = v.get("error", "") if isinstance(v, dict) else str(v)
        check(f"{what}: 502, it may or may not have been made", code == 502 and v.get("unknown") is True and not v.get("offline") and "nothing was changed" not in text, (code, v))

    rig.rules({"incognito": False})
    code, v = faulted("unlinked", "PATCH", "/permissions", lambda: rig.rules({"incognito": True}))
    check("never sent: 503 offline, and nothing changed", code == 503 and v.get("offline") is True and not incognito_on_disk(), (code, v))
    for kind, want in (("drop", True), ("away", False), ("died", True), ("hang", False)):
        code, v = faulted(kind, "PATCH", "/permissions", lambda: rig.rules({"incognito": want}))
        check(f"{kind}: lab has the new rule", wait(lambda: incognito_on_disk() is want, 10))
        honest(f"{kind}, rules", code, v)
        code, v = rig.phone("GET", "/root/lab/permissions")
        check(f"{kind}: read again, it shows what is true", code == 200 and v.get("incognito") is want, (code, v))
    rig.rules({"incognito": False})

    code, v = faulted("unlinked", "POST", "/artifacts", lambda: rig.phone("POST", "/root/lab/artifacts", {"name": "lost.md", "content_b64": b64("one")}))
    check("a file never sent: 503 offline, and no file", code == 503 and v.get("offline") is True and not os.path.exists(disk), (code, v))
    code, v = faulted("drop", "POST", "/artifacts", lambda: rig.phone("POST", "/root/lab/artifacts", {"name": "lost.md", "content_b64": b64("one")}))
    check("add, answer dropped: lab has the file", os.path.isfile(disk))
    honest("add", code, v)
    code, v = faulted("away", "PATCH", "/artifacts/lost.md", lambda: rig.phone("PATCH", "/root/lab/artifacts/lost.md", {"content_b64": b64("two")}))
    check("replace, link gone mid-call: lab has the new content", os.path.isfile(disk) and open(disk).read() == "two")
    honest("replace", code, v)
    rig.rules({"phone": {"delete_artifacts": True}})
    code, v = faulted("drop", "DELETE", "/artifacts/lost.md", lambda: rig.phone("DELETE", "/root/lab/artifacts/lost.md"))
    check("delete, answer dropped: lab's file is gone", not os.path.exists(disk))
    honest("delete", code, v)
    code, v = rig.phone("GET", "/root/lab/artifacts")
    check("delete: the list read again shows it gone", code == 200 and "lost.md" not in json.dumps(v), (code, str(v)[:300]))
    rig.rules({"phone": {"delete_artifacts": False}})


def old(rig, ctx):
    home = ctx["home_main"]
    section("new home, old joined root")
    check("lab runs the old brain", rig.brain("lab", rig.a.old))
    out = rig.start_on_lab(home, "theta-work", "reply with exactly: THETADONE")
    check("work is placed there", out.startswith("STARTED"), out)
    check("and reports home", rig.reported("theta-work", 90), rig.by_title("home", "theta-work"))
    check("its sessions list, for agents and the phone", rig.agent("GET", "/root/lab/sessions")[0] == 200 and rig.phone("GET", "/root/lab/sessions")[0] == 200)
    check("its artifacts list", rig.phone("GET", "/root/lab/artifacts")[0] == 200)
    code, v = wait(lambda: (lambda c, v: isinstance(v, dict) and v.get("unsupported") and (c, v))(*rig.phone("GET", "/root/lab/permissions")), 30) or rig.phone("GET", "/root/lab/permissions")
    check("its rules: unsupported", code == 200 and v.get("unsupported") is True, (code, v))
    code, v = rig.rules({"incognito": True})
    check("a change: unsupported", code == 404 and v.get("unsupported") is True, (code, v))
    code, v = rig.phone("POST", "/root/lab/artifacts", {"name": "old-rig.md", "content_b64": "eA=="})
    check("a file change: unsupported", code == 404 and v.get("unsupported") is True, (code, v))

    section("old home, new joined root")
    check("lab runs the new brain again", rig.brain("lab", rig.a.bin))
    check("home runs the old brain", rig.brain("home", rig.a.old))
    home = rig.main_of("home")
    time.sleep(4)
    out = rig.start_on_lab(home, "iota-work", "reply with exactly: IOTADONE")
    check("the old home places work", out.startswith("STARTED"), out)
    check("and gets the report", rig.reported("iota-work", 90), rig.by_title("home", "iota-work"))
    check("it lists lab's sessions", rig.agent("GET", "/root/lab/sessions")[0] == 200)
    code, v = rig.peer("home", "lab", "PATCH", "/permissions", {"incognito": True})
    check("it cannot set lab's rules (no owner mark)", code == 403, (code, v))
    with open(os.path.join(rig.tmp, "lab", "data", "permissions.json"), "w") as f:
        json.dump({"v": 1, "incognito": True}, f)
    out = rig.start_on_lab(home, "kappa-work", "reply with exactly: KAPPADONE")
    check("lab enforces its own rule against it", "incognito" in out and not out.startswith("STARTED"), out)
    check("home runs the new brain again", rig.brain("home", rig.a.bin))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", required=True)
    ap.add_argument("--old", help="a brain from before the rules")
    # (below the kernel's ephemeral range: a port in it can be taken by any outgoing connection)
    ap.add_argument("--port-base", type=int, default=21200)
    ap.add_argument("--only", help="default, override, incognito, corrupt, off, files or old")
    ap.add_argument("--keep", action="store_true")
    a = ap.parse_args()
    a.bin, a.old = os.path.abspath(a.bin), a.old and os.path.abspath(a.old)
    tmp = tempfile.mkdtemp(prefix="root-perms-e2e-")
    rig = Rig(a, tmp)
    try:
        rig.spawn("mock", [sys.executable, os.path.join(ROOT, "mock", "mock_upstream.py"), str(rig.mock)], dict(os.environ), os.path.join(tmp, "mock.log"))
        check("the mock model is up", wait(lambda: socket.create_connection(("127.0.0.1", rig.mock), 1).close() or True, 30))
        rig.spawn("librarian", [sys.executable, os.path.join(ROOT, "extensions", "librarian", "librarian.py"), "--root", f"http://127.0.0.1:{rig.port['home']}",
                                "--port", str(rig.lib), "--db", os.path.join(tmp, "librarian.db"), "--poll", "1"], dict(os.environ, HOME=tmp), os.path.join(tmp, "librarian.log"))
        for n in NAMES:
            if not check(f"{n} is up", rig.brain(n)):
                return 1
        code, made = rig.phone("POST", "/session", {"title": "[MAIN]"})
        ctx = {"home_main": made["id"], "lab_main": rig.main_of("lab")}
        check("home knows lab and thor", wait(lambda: all(rig.phone("GET", f"/root/{n}/sessions")[0] == 200 for n in ("lab", "thor")), 45))
        sections = [default, override, encoded, incognito, gobetween, corrupt, off, files, lost, claimed] + ([old] if a.old else [])
        for s in sections:
            if a.only and s.__name__ != a.only:
                continue
            try:
                s(rig, ctx)
            except Exception as e:  # noqa: BLE001 — one section's surprise does not hide the others
                check(f"{s.__name__} ran to its end", False, repr(e))
    finally:
        for key in list(rig.procs):
            rig.stop(key)
        print(f"\n{len(DONE) - len(FAILS)}/{len(DONE)} checks passed" + (f"; FAILED: {FAILS}" if FAILS else ""))
        if FAILS or a.keep:
            print(f"logs and data: {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    return 1 if FAILS else 0


if __name__ == "__main__":
    heavy.alone()
    sys.exit(main())
