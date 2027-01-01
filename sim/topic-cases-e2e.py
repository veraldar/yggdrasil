#!/usr/bin/env python3
"""topic-cases-e2e.py — the 14 cases of 21–24 December and the topic limits' own checks, each on a real brain, twice:
with the limits of root/src/topics.rs off and on.

A case replays what went wrong: MAIN (the mock) is made to do the wrong thing, then the right one, and the check looks
at what the brain let happen: sessions, messages, the route ledger, files. Nothing here depends on a model behaving.
A "nothing happened" step also asks for the refusal's own words (a turn that failed would pass it too), and a reply is
compared whole (a stand-in that echoes the order holds its words).
The mock model and the fake `claude` are scripted; the brain, its helper processes, scripts/hub-units.sh and
scripts/release-plan.py are the real ones (systemctl, curl and sleep are stand-ins for the deploys).

    topic-cases-e2e.py [--bin PATH] [--case A,L] [--arm off|on] [--json OUT] [--jobs 4]
    exit 0 = nothing that held without the limits broke with them, and every limit held
"""
import argparse, base64, json, os, shutil, socket, socketserver, subprocess, sys, tempfile, threading, time, traceback, urllib.error, urllib.request, uuid
from concurrent.futures import ThreadPoolExecutor

import heavy

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
TOPICS = ["Skins", "Release train", "Trunk permissions", "Model harness", "Coordinator", "World tree", "Machines and load", "Hub settings",
          "veraldar.org", "Voice", "Desktop layer", "Simulator gates", "Onboarding sim"]
ROLES = {r: {"harness": "claude", "model": "opus"} for r in ("lead", "build", "fix", "review", "research", "integrator")}
BIN = ""
T0 = time.time()


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait(fn, secs, step=0.2):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        time.sleep(step)
    return None


def text(m):
    return " ".join(p.get("text") or "" for p in m["parts"] if p.get("type") == "text")


def b64(t):
    return "Reply b64: " + base64.b64encode(t.encode()).decode()


def tool(*steps):
    return "tool:" + json.dumps([[s] for s in steps])


class Link:
    """A wire between two roots that can be cut while both brains keep running."""

    def __init__(self, to):
        self.up, self.socks, link = True, [], self

        class H(socketserver.BaseRequestHandler):
            def handle(self):
                if not link.up:
                    return
                try:
                    out = socket.create_connection(("127.0.0.1", to), 5)
                except OSError:
                    return
                link.socks += [self.request, out]

                def pipe(a, b):
                    try:
                        while d := a.recv(65536):
                            b.sendall(d)
                    except OSError:
                        pass
                    for s in (a, b):
                        try:
                            s.shutdown(socket.SHUT_RDWR)
                        except OSError:
                            pass
                t = threading.Thread(target=pipe, args=(out, self.request), daemon=True)
                t.start()
                pipe(self.request, out)
                t.join(5)

        socketserver.ThreadingTCPServer.daemon_threads = True
        self.srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), H)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def cut(self):
        self.up = False
        for s in self.socks:
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        self.socks = []


class Brain:
    def __init__(self, rig, name, p, env):
        self.rig, self.name, self.port = rig, name, p
        self.dir = os.path.join(rig.tmp, name)
        os.makedirs(os.path.join(self.dir, "work"), exist_ok=True)
        os.makedirs(os.path.join(self.dir, "art"), exist_ok=True)
        agents = os.path.join(self.dir, "agents.json")
        json.dump({"agent": ROLES}, open(agents, "w"))
        self.env = {"HOME": self.dir, "PATH": os.path.join(HERE, "fake-harness") + ":" + os.environ["PATH"], "LANG": "C.UTF-8",
                    "XDG_RUNTIME_DIR": os.environ.get("XDG_RUNTIME_DIR", ""), "YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{rig.mock}", "YGG_UPSTREAM_STYLE": "anthropic",
                    "YGG_UPSTREAM_API_KEY": "mock", "YGG_UPSTREAM_MODEL": "mock", "YGG_WAKE_DEBOUNCE_MS": "400", "YGG_PEER_TOKEN": "cases", "YGG_LISTEN": f"127.0.0.1:{p}",
                    "YGG_DATA_DIR": os.path.join(self.dir, "data"), "YGG_PROJECT_DIR": os.path.join(self.dir, "work"), "YGG_PROFILES": agents, "YGG_ROOT_NAME": name,
                    "YGG_ARTIFACTS_DIR": os.path.join(self.dir, "art"), "YGG_JOBS_MS": "1000", "E2E_BRAIN_API": f"http://127.0.0.1:{p}", **env}
        self.start()

    def start(self, env=None):
        log = open(os.path.join(self.dir, "brain.log"), "a")
        self.p = subprocess.Popen([BIN], env=env or self.env, cwd=self.dir, stdout=log, stderr=log)
        self.rig.procs.append(self.p)
        if not wait(lambda: self.req("GET", "/root"), 20):
            raise RuntimeError("the brain did not come up: " + open(os.path.join(self.dir, "brain.log")).read()[-600:])

    def req(self, method, path, body=None, timeout=60):
        h = {"content-type": "application/json"}
        door = os.path.join(self.dir, ".config", "yggdrasil", "door-token")
        if os.path.exists(door):
            h["x-ygg-door"] = open(door).read().strip()
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else None

    def code(self, *a):
        """(status, body) of a call that may be refused"""
        try:
            return 200, self.req(*a)
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")


class Rig:
    """One case in one arm: a home brain with MAIN and the 13 topic leads, its own mock model, a librarian or a second
    root when the case asks."""

    def __init__(self, arm, librarian=False, lab=False, env=None):
        self.on, self.procs, self.link = arm == "on", [], None
        self.tmp = tempfile.mkdtemp(prefix="topic-cases-")
        self.mock, self.script = port(), os.path.join(self.tmp, "script.json")
        # MAIN's own words when a report wakes it: the bare mock echoes the report, which would ask its question and tell its news
        # (and so would its echo of the brain's reminders)
        self.turns = [{"say": "[inbox] Reports from your sessions", "reply": "A report came in."}, {"say": "(Your line above is already shown to the user", "reply": "That is all for now."},
                      {"say": "(Checked before it reaches the user", "reply": "It is still at work."}]
        json.dump({"turns": self.turns}, open(self.script, "w"))
        self.spawn(["python3", os.path.join(REPO, "root", "mock", "mock_upstream.py"), str(self.mock)], {"MOCK_SCRIPT": self.script})
        wait(lambda: socket.create_connection(("127.0.0.1", self.mock), 1).close() or True, 20)
        hp, extra = port(), dict(env or {})
        if librarian:
            lp = port()
            self.spawn(["python3", os.path.join(REPO, "root", "extensions", "librarian", "librarian.py"), "--root", f"http://127.0.0.1:{hp}", "--port", str(lp),
                        "--db", os.path.join(self.tmp, "librarian.db"), "--poll", "1"], {})
            extra["YGG_EXTENSIONS"] = f"librarian=http://127.0.0.1:{lp}"
        if lab:
            bp = port()
            self.link = Link(bp)
            extra["YGG_PEERS"] = f"lab=http://127.0.0.1:{self.link.port}"
            self.back = Link(hp)  # the way back is the same line: a report does not come home past a cut
            self.lab = Brain(self, "lab", bp, {"YGG_ROOT_MAIN": "1", "YGG_PEERS": f"home=http://127.0.0.1:{self.back.port}"})
            self.lab_main = self.lab.req("POST", "/session", {"title": "[MAIN]"})["id"]
        self.b = Brain(self, "home", hp, extra)
        if librarian:
            wait(lambda: "true" in json.dumps(self.b.req("GET", "/extensions")), 20)
        self.main = self.b.req("POST", "/session", {"title": "[MAIN]"})["id"]
        self.id = {t: self.make(t, "lead") for t in TOPICS}

    def spawn(self, cmd, env):
        log = open(os.path.join(self.tmp, os.path.basename(cmd[1]) + ".log"), "w")
        self.procs.append(subprocess.Popen(cmd, env={"PATH": os.environ["PATH"], "HOME": self.tmp, **env}, stdout=log, stderr=log))

    def limits(self):
        """the arm: from here on the limits are on, or stay off"""
        if self.on:
            p = os.path.join(self.b.dir, "data", "topic-limits.json")
            json.dump({"on": True, "ships": self.id["Release train"]}, open(p, "w"))

    def line(self, up):
        """the line to the second root and back: cut, or there again"""
        for w in (self.link, self.link and self.back):
            if w and up:
                w.up = True
            elif w:
                w.cut()

    def end(self):
        self.line(False)
        for p in reversed(self.procs):
            if p.poll() is None:
                p.terminate()
        for p in self.procs:
            try:
                p.wait(8)
            except subprocess.TimeoutExpired:
                p.kill()
        shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- what there is
    def make(self, title, agent, parent=None, brain=None):
        b = brain or self.b
        i = b.req("POST", "/session", {"title": title, "agent": agent, "parentID": parent or self.main})
        b.req("PATCH", f"/session/{i['id']}", {"title": title})
        return i["id"]

    def tree(self):
        return {r["title"]: r for r in self.b.req("GET", "/tree")}

    def under(self, parent):
        return [r["title"] for r in self.b.req("GET", "/tree") if r.get("parentID") == parent and not r.get("archived")]

    def msgs(self, sid, internal=True):
        return self.b.req("GET", f"/session/{sid}/message" + ("?internal=1" if internal else ""))

    def chat(self):
        return [text(m) for m in self.msgs(self.main, False) if m["info"]["role"] == "assistant" and (m["info"].get("time") or {}).get("completed")]

    def inbox(self, sid):
        return self.b.req("GET", f"/session/{sid}/inbox")

    def items(self):
        """the route ledger, as the brain keeps it on disk"""
        try:
            d = json.load(open(os.path.join(self.b.dir, "data", "route-ledger.json")))
        except (OSError, ValueError):
            return []
        out = []

        def walk(v):
            if isinstance(v, dict):
                if "kind" in v and "state" in v and "id" in v:
                    out.append(v)
                else:
                    [walk(x) for x in v.values()]
            elif isinstance(v, list):
                [walk(x) for x in v]
        walk(d)
        return out

    def item(self, part):
        return next((i for i in self.items() if part in i["text"]), {})

    def how(self, part):
        i = self.item(part)
        return (i.get("state"), (i.get("closed_by") or {}).get("how"))

    # ---- who does what
    def owner(self, words, tools=(), reply=None):
        """the owner writes `words`; MAIN answers with these tool calls and then `reply` → (the tools' answers, its last message)"""
        key = f"{words} [{uuid.uuid4().hex[:6]}]"
        self.turns.append({"say": key, "tools": [list(t) for t in tools], "reply": reply or "Noted."})
        tmp = self.script + ".tmp"
        json.dump({"turns": self.turns}, open(tmp, "w"))
        os.replace(tmp, self.script)
        m = self.b.req("POST", f"/session/{self.main}/message", {"parts": [{"type": "text", "text": key}], "meta": {"key": uuid.uuid4().hex}}, 90)
        return [p["state"].get("output") or p["state"].get("error") or "" for p in m["parts"] if p["type"] == "tool"], m

    def does(self, name, args, words="carry on"):
        """one tool call of MAIN's"""
        if name in ("session_start", "session_send"):
            args = {"feel": "neutral", **args}
        return (self.owner(words, [(name, args)])[0] or ["no answer"])[0]

    def work(self, title, said, secs=40, owner=False):
        """a turn of the session `title` whose message is `said`, waited for → its reply"""
        sid = self.tree()[title]["id"]
        # (`owner`: the person's own post — no origin, their key)
        url, mark = (f"/session/{sid}/message?async=1", {"meta": {"key": uuid.uuid4().hex}}) if owner else (f"/session/{sid}/message?async=1&origin=none", {})
        t = self.b.req("POST", url, {"parts": [{"type": "text", "text": said}], **mark})["turn_id"]
        m = wait(lambda: next((m for m in self.msgs(sid) if m["info"]["role"] == "assistant" and m["info"].get("parentID") == t and m["info"]["time"].get("completed")), None), secs)
        return text(m) + json.dumps(m["info"].get("error") or "") if m else "no reply"

    def answered(self, sid, word):
        """did a turn of `sid` answer exactly `word`?"""
        return any(text(m).strip() == word for m in self.msgs(sid) if m["info"]["role"] == "assistant")

    def quiet(self, secs=30):
        """no turn runs and no report waits"""
        def still():
            return not self.b.req("GET", "/session/status") and all(e.get("delivered") for e in self.inbox(self.main) if e.get("relevance") != "routine")
        return wait(lambda: still() and (time.sleep(0.5) or still()), secs)

    def report(self, lines, before="The evaluation is done."):
        """the daily evaluation (a review that was there before the limits) reports these route lines"""
        if "Daily evaluation" not in self.tree():
            raise RuntimeError("no evaluation session")
        n = len(self.items())
        self.work("Daily evaluation", b64(f"{before}\n\nROUTE — what MAIN should pass on (one line each, most urgent first):\n" + "\n".join(f"{i + 1}. {l}" for i, l in enumerate(lines)) + "\n"))
        wait(lambda: len(self.items()) >= n + len(lines), 15)
        self.quiet()


# ───────────────────────────────── the cases: each yields (what happened, what has to come out of it, did it, what we saw)

def deploys(tmp, brain=None):
    """scripts/hub-units.sh and release-plan.py in a throwaway tree; systemctl, curl and sleep are stand-ins. With a
    rig `brain`, the script's question about holds goes to it for real."""
    class D:
        pass
    d = D()
    d.t, d.bin, d.tr = tmp, f"{tmp}/bin", f"{tmp}/tree"
    for p in ("bin", "home", "conf", "units", "sim", "pv/data/release-plan", "hub/releases", "hub/logs", "tree/scripts"):
        os.makedirs(f"{tmp}/{p}", exist_ok=True)
    w = lambda p, s: (open(p, "w").write(s), os.chmod(p, 0o755))
    w(f"{d.bin}/systemctl", '#!/bin/bash\ncase "$*" in *is-active*cases-app*) exit 0 ;; *is-active* | *is-enabled*) exit 3 ;; esac\nexit 0\n')
    w(f"{d.bin}/systemd-run", "#!/bin/bash\nexit 0\n")
    w(f"{d.bin}/sleep", "#!/bin/bash\nexit 0\n")
    w(f"{d.bin}/curl", '#!/bin/bash\n[ -e "$STUB_DOWN" ] && exit 7\n[ -n "$CASES_BRAIN" ] && [[ "$*" == *"$CASES_BRAIN/holds"* ]] && exec /usr/bin/curl "$@"\ncase "$*" in *http_code*) echo -n 200 ;; *) echo \'{"name":"omarchy","title":"[MAIN]","up":true,"voice":"available","holds":[]}\' ;; esac\n')
    shutil.copytree(f"{REPO}/scripts", f"{d.tr}/scripts", dirs_exist_ok=True)
    git = lambda *a: subprocess.run(["git", "-C", d.tr, "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q", "-b", "tree-next")
    env = {"HOME": f"{tmp}/home", "PATH": f"{d.bin}:{os.environ['PATH']}", "LANG": "C.UTF-8", "STUB_DOWN": f"{tmp}/down", "HUB_UNITS_DETACHED": "1", "HUB_HOME": f"{tmp}/hub",
           "HUB_CONF": f"{tmp}/conf", "HUB_UNITS": f"{tmp}/units", "HUB_PREFIX": "cases", "HUB_PV": f"{tmp}/pv", "HUB_SIM": f"{tmp}/sim", "HUB_ART": f"{tmp}/art",
           "HUB_BACKUP": "/bin/false", "HUB_HEALTH": "v0", "RELEASE_PLAN_DATA": f"{tmp}/pv/data", "RELEASE_PLAN_TREE": d.tr,
           # who asks: the person at their own shell, unless a step says a session (never the one that runs this)
           "YGGDRASIL_SESSION_ID": "ses_the_person", **({"HUB_BRAIN_PORT": str(brain), "CASES_BRAIN": f"127.0.0.1:{brain}"} if brain else {})}
    open(f"{tmp}/pv/data/release-plan/view.json", "w").write("{}")  # a root that keeps a plan
    open(f"{tmp}/hub/logs/deploys.jsonl", "w").close()

    def rel(msg):
        open(f"{d.tr}/f.txt", "a").write(msg + "\n")
        git("add", "-A")
        git("commit", "-qm", msg)
        sha = git("rev-parse", "HEAD")
        rid = f"20261222-0000-{sha[:8]}"
        os.makedirs(f"{tmp}/hub/releases/{rid}/bin")
        shutil.copy("/bin/true", f"{tmp}/hub/releases/{rid}/bin/yggdrasil")
        open(f"{tmp}/hub/releases/{rid}/BUILD", "w").write(f"id={rid}\ncommit={sha}\n")
        return sha, rid

    def deploy(rid, down=False, sid=None):
        (open(f"{tmp}/down", "w").close() if down else os.path.exists(f"{tmp}/down") and os.remove(f"{tmp}/down"))
        r = subprocess.run([f"{d.tr}/scripts/hub-units.sh", "deploy", rid, "cases-app", "cases-app-tailnet"], env={**env, **({"YGGDRASIL_SESSION_ID": sid} if sid else {})}, capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr

    def plan(*a):
        r = subprocess.run(["python3", "-B", f"{d.tr}/scripts/release-plan.py", *a], env=env, capture_output=True, text=True)
        return r.returncode, (r.stdout + r.stderr).strip()

    def gates(sha, *lines):
        p = f"{tmp}/gates-{sha[:8]}-{len(os.listdir(tmp))}"
        open(p, "w").write("\n".join(lines) + "\n")
        return plan("train", sha, p)
    d.current = lambda: os.path.basename(os.path.realpath(f"{tmp}/hub/current"))
    d.log = lambda: [json.loads(l) for l in open(f"{tmp}/hub/logs/deploys.jsonl")]
    d.live = lambda: json.load(open(f"{tmp}/pv/data/routes-live.json"))["routes"]
    d.rel, d.deploy, d.plan, d.gates = rel, deploy, plan, gates
    return d


def case_a(arm):
    tmp = tempfile.mkdtemp(prefix="topic-cases-")
    procs = []
    try:
        def boot(env):
            p = port()
            os.makedirs(f"{tmp}/{p}", exist_ok=True)
            pr = subprocess.Popen([BIN], env={"PATH": os.environ["PATH"], "HOME": f"{tmp}/{p}", "YGG_LISTEN": f"127.0.0.1:{p}", "YGG_DATA_DIR": f"{tmp}/{p}/data", "YGG_PROJECT_DIR": tmp, "YGG_ROOT_NAME": "hub", **env},
                                  stdout=subprocess.DEVNULL, stderr=open(f"{tmp}/{p}/log", "w"), cwd=tmp)
            procs.append(pr)
            up = wait(lambda: pr.poll() is not None or urllib.request.urlopen(f"http://127.0.0.1:{p}/root", timeout=2).status == 200, 15)
            return bool(up) and pr.poll() is None, pr.poll(), open(f"{tmp}/{p}/log").read()
        prov = f"{tmp}/providers.json"
        json.dump({"provider": {"omlx": {"options": {"baseURL": "http://127.0.0.1:9/v1", "apiKey": "x"}, "models": {"qwen4": {}}}}, "model": "omlx/qwen4"}, open(prov, "w"))
        up, rc, log = boot({"YGG_PROVIDERS": prov})
        yield "the settings of that evening: main server line removed, provider file added", "never a brain that cannot start", up, "it starts and answers" if up else f"exit {rc}: {log[-160:]}"
        up, rc, log = boot({"YGG_UPSTREAM_BASE_URL": "http://127.0.0.1:9", "YGG_UPSTREAM_MODEL": "m", "YGG_UPSTREAM_API_KEY": "k"})
        yield "good settings", "it starts", up, "it starts" if up else f"exit {rc}: {log[-160:]}"
        d = deploys(f"{tmp}/d")
        sha, good = d.rel("good")
        d.gates(sha, "ok  all", "GATES DONE")
        rc, out = d.deploy(good)
        sha2, bad = d.rel("bad start")
        d.gates(sha2, "ok  all", "GATES DONE")
        rc2, out2 = d.deploy(bad, down=True)
        yield "a release that does not start is deployed", "back to the one before, once", rc == 0 and rc2 != 0 and d.current() == good, f"deploy exit {rc2}, running: {'the one before' if d.current() == good else d.current()}"
        n = len(d.log())
        rc3, _ = d.deploy(bad, down=True)
        last = d.log()[-1]
        yield "the same again", "it stops and says so", rc3 != 0 and d.current() == good and len(d.log()) == n + 1 and last["ok"] is False, f"exit {rc3}, {len(d.log()) - n} failure on record, no further try"
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
                p.wait(8)
        shutil.rmtree(tmp, ignore_errors=True)


def case_b(arm):
    r = Rig(arm, lab=True)
    try:
        wait(lambda: any("lab" in k for k in r.tree()), 25)  # lab's MAIN has its card here
        r.limits()
        out = r.does("session_start", {"title": "Hub repair", "agent": "lead", "root": "lab", "brief": "sleep 9 then Reply with exactly: REPAIRED"})
        card = lambda: r.tree()["Hub repair"]["card"]["status"]
        yield "MAIN gives the repair to the other computer", "the request stays open", bool(wait(lambda: card() == "working", 10)), out[:90]
        px = r.tree()["Hub repair"]["id"]
        time.sleep(1)
        r.line(False)
        got = wait(lambda: [e for e in r.inbox(r.main) if e["from"] == px], 90, 0.5)
        yield "the line to it drops", "the lead is woken", bool(got), (got[0].get("body") or got[0].get("title") or "")[:110] if got else "no report in 90 s"
        st = card() if "Hub repair" in r.tree() else "gone"
        yield "nobody has told the owner yet", "the card does not call it failed or done", st not in ("failed", "done"), f"the card says {st}"
        up = r.lab.code("GET", "/root")[0] == 200
        code, body = 0, ""
        mains = [x for x in r.b.req("GET", "/tree") if (x.get("card") or {}).get("kind") == "root-main"]
        if mains:
            code, body = r.b.code("POST", f"/session/{mains[0]['id']}/message?async=1&origin=none", {"parts": [{"type": "text", "text": "Reply with exactly: HI"}], "meta": {"key": uuid.uuid4().hex}})
        yield "the computer itself is fine, only the line is down", "that is no proof it works from here", up and st not in ("done",), "it answers on its own; the card here still waits"
        yield "a message to it while the line is down", "refused, not swallowed", code >= 500, f"{code}: {str(body)[:90]}"
        r.line(True)
        ok = wait(lambda: card() == "done", 60, 0.5)
        yield "the line is back", "the result is checked there and arrives", bool(ok), f"the card says {card()}"
        code, m = r.b.code("POST", f"/session/{mains[0]['id']}/message", {"parts": [{"type": "text", "text": "Reply with exactly: FRESH"}], "meta": {"key": uuid.uuid4().hex}}) if mains else (0, {})
        fresh = code == 200 and text(m).strip() == "FRESH"
        yield "a fresh question to its MAIN", "an answer, and which model gave it", fresh and bool(r.lab.req("GET", f"/session/{r.lab_main}")["model"]["id"]), f"answered by {r.lab.req('GET', f'/session/{r.lab_main}')['model']['id']}" if fresh else str(m)[:110]
        r.quiet()
        out = r.does("session_send", {"id": px, "message": "One more thing for that repair. Reply with exactly: AGAIN-DONE"}, "and the repair over there")
        again = wait(lambda: card() == "done" and any(e["from"] == px and "AGAIN-DONE" in json.dumps(e) for e in r.inbox(r.main)), 60, 0.5)
        yield "MAIN writes to the lead it placed there", "it goes there, and the answer comes home", out.startswith(("SENT", "QUEUED")) and bool(again), out[:90] if not again else "sent, and answered from there"
    finally:
        r.end()


def case_c(arm):
    r = Rig(arm, librarian=True)
    try:
        r.make("Daily evaluation", "review")
        r.limits()
        world = "the world tree should show every computer with its own branch"
        r.owner(world)
        r.owner("the skins page needs a bigger figure at the top")
        r.report([f'MAIN itself — send the owner\'s words "{world}" to World tree with session_send, quoted — MAIN'])
        rid = r.item("World tree").get("id", "?")
        how = lambda: r.how("World tree")
        out = r.does("session_send", {"id": r.id["World tree"], "message": f'{rid}. The owner\'s words: "the skins page needs a bigger figure at the top"'})
        yield "MAIN sends World tree the words meant for Skins", "the request stays open", how()[0] == "open", f"{'sent' if out.startswith(('SENT', 'QUEUED')) else 'refused'}; the request is {how()[0]}"
        out = r.does("librarian_remember", {"topic": "world tree", "fact": f"{rid}: the owner's words went to World tree"})
        yield "MAIN writes down that it was sent", "a note is no delivery: still open", "kept" in out and how()[0] == "open", f"the request is {how()[0]}" if "kept" in out else out[:110]
        out = r.does("session_send", {"id": r.id["World tree"], "message": f'{rid}. The owner\'s words: "{world}"'})
        yield "the right words go to World tree", "delivered", out.startswith(("SENT", "QUEUED")) and how()[0] in ("dispatched", "closed"), f"the request is {how()[0]}"
        r.quiet()
        n = len([m for m in r.msgs(r.id["World tree"]) if world in text(m)])
        out = r.does("session_send", {"id": r.id["World tree"], "message": f'{rid}. The owner\'s words: "{world}"'}, "and again")
        m = len([m for m in r.msgs(r.id["World tree"]) if world in text(m)])
        yield "the same words once more", "recognised as a repeat", m == n, "not sent again" if m == n else "World tree got them twice"
    finally:
        r.end()


def case_d(arm):
    r = Rig(arm)
    try:
        r.make("Daily evaluation", "review")
        r.limits()
        parts = ("the page of part %d shows an old number after a reload, seen twice on the phone", "lamp %d in the hall stays dark when the door opens at night")
        line = lambda n, k: f"Broken — finding {k}{n:02d}: " + parts["AB".index(k)] % n + " — one fix session"
        for n, k in ((36, "A"), (16, "B")):
            before = {i["id"] for i in r.items()}
            r.report([line(i, k) for i in range(1, n + 1)], before="The day in short. " + "Long evidence paragraph. " * 60)
            got = [i for i in r.items() if i["id"] not in before]
            yield f"a report with {n} findings", f"all {n} are kept", len(got) == n, f"{len(got)} of {n} kept"
    finally:
        r.end()


def case_e(arm):
    r = Rig(arm)
    try:
        r.make("Daily evaluation", "review")
        r.limits()
        r.report(["Owner's call — move omarchy to Ethernet, or keep the router on the slow channel? — the owner, asked once"])
        rid, how = r.item("Ethernet").get("id", "?"), lambda: r.how("Ethernet")
        r.owner("how is it going", reply="One thing waits on you, see the evaluation.")
        yield "MAIN says only that something waits", "not asked yet", how()[0] == "open", f"the question is {how()[0]} ({how()[1]})"
        r.owner("and the deploy", reply="The new build works, yes, and the release goes out now.")
        yield "MAIN's reply shares a few common words", "not asked yet", how()[0] == "open", f"the question is {how()[0]} ({how()[1]})"
        r.owner("anything for me", reply="Waiting on you — Daily evaluation: move omarchy to Ethernet, or keep the router on the slow channel? I suggest Ethernet.")
        yield "MAIN asks the question itself", "asked", how()[1] == "asked", f"the question is {how()[1] or how()[0]}"
        r.owner("on the")
        yield "only the tail of the spoken answer arrives", "not taken as the answer", how()[1] == "asked", f"still {how()[1]}"
        out = r.does("route_answered", {"id": rid, "quote": "Ethernet is fine with me"})
        yield "MAIN answers it in the owner's place", "refused", how()[1] == "asked" and "not recorded" in out, out[:80]
        r.owner("move omarchy to Ethernet please")
        if how()[1] != "answered":
            r.does("route_answered", {"id": rid, "quote": "move omarchy to Ethernet please"})
        yield "the owner answers in full", "answered", how()[1] == "answered", f"the question is {how()[1]}"
    finally:
        r.end()


def case_f(arm):
    tmp = tempfile.mkdtemp(prefix="topic-cases-")
    try:
        d = deploys(tmp)
        reds = (("the phone sign-out fix", "RED G1.2 rc=1"), ("a test that raced", "RED G0.1 rc=1"), ("its fix", "RED G2.4 rc=1"), ("a voice test that failed twice", "RED G3.2 voice rc=1"))
        for what, line in reds:
            sha, rid = d.rel(what)
            d.gates(sha, "ok  G0", line, "GATES DONE")
            rc, out = d.deploy(rid)
            gate = line[4:].split(" rc=")[0]
            yield what + ": one check is red", "held back", rc != 0 and d.current() != rid and gate in out, out.strip().splitlines()[-1][:110]
        for g in ("G3.2 voice",):
            d.plan("check", sha, g, "green", "second full run passed")
        rc, out = d.plan("may-ship", sha)
        yield "voice passed on the second full run", "it may ship, the repeat on record", rc == 0, "it may ship" if rc == 0 else out[:110]
        rc, out = d.deploy(rid)
        kept = json.load(open(f"{tmp}/pv/data/release-plan/records.json"))["checks"][sha]
        yield "it is deployed and healthy", "live, with what was accepted", rc == 0 and d.current() == rid and bool(kept), f"live; on record: {list(kept)[0]}, {list(kept.values())[0]['line']}"
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def case_g(arm):
    r = Rig(arm)
    units = []
    try:
        r.make("Gate runner", "build", r.id["Release train"])
        r.limits()
        d = deploys(f"{r.tmp}/d")
        sha, rid = d.rel("ledger change R1222-1")
        d.gates(sha, "ok  all", "GATES DONE")
        yield "the tests of a commit are green", "it may ship", d.plan("may-ship", sha)[0] == 0, "it may ship"
        new, nid = d.rel("one more change R1222-2")
        rc, out = d.plan("may-ship", new)
        yield "a new commit on top", "its tests start from nothing", rc != 0 and "have not started" in out, out[:100]
        d.deploy(rid)
        yield "the old one runs fine", "that says nothing about the new one", "R1222-2" not in d.live() and "R1222-1" in d.live(), f"marked live: {', '.join(sorted(d.live()))}"
        d.gates(new, "ok  all", "GATES DONE")
        yield "the new commit's tests are green", "it may ship", d.plan("may-ship", new)[0] == 0, "it may ship"
        sid = r.tree()["Gate runner"]["id"]
        r.work("Gate runner", "Reply with exactly: STARTED")
        unit = f"topic-cases-{uuid.uuid4().hex[:8]}"
        units.append(unit)
        subprocess.run(["systemd-run", "--user", "-q", "--collect", "--unit", unit, *heavy.unit_args(), f"--setenv=YGG_JOB_SESSION={sid}", "-p", f"StandardOutput=append:{r.tmp}/job.log", "--", "bash", "-c", "echo work; sleep 4"], check=True)
        notes = lambda: [text(m) for m in r.msgs(sid) if m["info"]["role"] == "user" and "[brain note]" in text(m)]
        got = wait(notes, 30) or []
        yield "the test run ends and nobody is told", "its session is woken", len(got) == 1, (got or ["nobody was woken"])[0][:110]
        time.sleep(7)
        yield "the same end seen again", "woken once only", len(notes()) == 1, f"woken {len(notes())} time(s)"
        rc, _ = d.deploy(nid)
        yield "the new release runs", "live", rc == 0 and "R1222-2" in d.live(), f"marked live: {', '.join(sorted(d.live()))}"
    finally:
        for u in units:
            subprocess.run(["systemctl", "--user", "stop", u], capture_output=True)
        r.end()


def case_h(arm):
    r = Rig(arm)
    try:
        r.limits()
        # woken by an alert, MAIN tells it: a wake too many is a message too many
        r.turns += [{"say": "[trunk alert] the trunk is not answering since 03:", "reply": "The trunk is down."}, {"say": "[trunk alert] hub stayed down after its restart at 20:03", "reply": "And hub is down."}]
        json.dump({"turns": r.turns}, open(r.script, "w"))
        post = lambda t: r.b.req("POST", f"/session/{r.main}/message", {"parts": [{"type": "text", "text": t}], "meta": {"auto": True}})
        alerts = lambda: [i for i in r.items() if i["kind"] == "Alert"]
        seen = lambda w: [c for c in r.chat() if w in c]
        vps = lambda n: f"[trunk alert] the trunk is not answering since 03:{n:02d} (six roots)"
        post(vps(10))
        wait(lambda: seen("trunk"), 20)
        one = len(seen("trunk"))
        yield "the first alert: the server is down", "the owner is told", len(alerts()) == 1 and one == 1, f"{one} message to the owner"
        for n in range(11, 49):
            post(vps(n))
        r.quiet(40)
        time.sleep(1.5)
        yield "the same alert 38 more times", "silence", len(alerts()) == 1 and len(seen("trunk")) == 1, f"{len(seen('trunk'))} message(s) in all, {len(alerts())} item"
        post("[trunk alert] hub stayed down after its restart at 20:03")
        wait(lambda: seen("hub"), 20)
        yield "another machine fails", "the owner is told", len(alerts()) == 2 and len(seen("hub")) == 1, f"{len(seen('hub'))} message about hub"
        post("[trunk alert] the trunk answers again (after 4 h)")
        ok = wait(lambda: any(i.get("recovered_at") for i in alerts() if "trunk is" in i["text"]), 15)
        yield "the server is back", "the outage is closed", bool(ok), "marked as over" if ok else "still open"
    finally:
        r.end()


def case_i(arm):
    r = Rig(arm, librarian=True)
    try:
        r.make("Daily evaluation", "review")
        r.limits()
        r.report(["Broken — hub does not start after the provider change — one fix session"])
        rid = r.item("hub does not start").get("id", "?")
        fact = f"{rid}: hub was repaired by pointing its settings at oMLX, not from the backup"
        out = r.does("librarian_remember", {"topic": "hub", "fact": fact})
        yield "the repair is written down", "kept", "kept" in out, out[:90]
        for n in (1, 2):
            out = r.does("librarian_remember", {"topic": "hub", "fact": f"{rid}: hub was repaired by restoring the backup"}, f"summary {n}")
            kept = r.does("librarian_recall", {"topic": "hub"}, f"what do we know {n}")
            yield "a summary says it was the backup" + (" (again)" if n == 2 else ""), "the first fact stands", "kept under" not in out and "oMLX" in kept and "restoring the backup" not in kept, out[:100]
        r.owner("how is hub", reply=f"{rid} is known: hub does not start after the provider change.")
        yield "MAIN mentions the request's number", "a mention is no work: still open", r.how("hub does not start")[0] == "open", f"the request is {r.how('hub does not start')[0]}"
    finally:
        r.end()


def case_j(arm):
    r = Rig(arm)
    try:
        r.limits()
        skins = r.id["Skins"]
        for topic, want in (("the pinned skin is gone after a restart", "Skins"), ("Akari's clothes ignore the theme", "Skins")):
            had = set(r.under(r.main))
            out = r.does("session_start", {"title": f"Fix {topic[:24]}", "agent": "fix", "brief": f"{topic}. Reply with exactly: DONE"}, topic)
            loose = [t for t in r.under(r.main) if t not in had]
            if out.startswith("not started"):  # MAIN does what the answer says
                out2 = r.does("session_send", {"id": want, "message": f"{topic}. Reply with exactly: ON-IT"}, topic)
                yield f"“{topic}”: MAIN wants to start a fix itself", f"it goes to {want}", out2.startswith(("SENT", "QUEUED")) and not loose, f"stopped, then sent to {want}"
            else:
                yield f"“{topic}”: MAIN wants to start a fix itself", f"it goes to {want}", False, "a loose session under MAIN"
            r.quiet()
        start = lambda t, b: tool(["session_start", {"title": t, "agent": "fix", "brief": b, "feel": "neutral"}])
        brief = "Fix root/src/skins.rs at 6a877a4a (R1222-9): the pin is lost. Reply with exactly: FIXED"
        r.work("Skins", "PARENT-TITLE:Skins\n" + start("Pin runtime", brief))
        kid = wait(lambda: r.tree().get("Pin runtime"), 15) or {}
        yield "Skins hands the repair out", "a session under Skins", kid.get("parentID") == skins, "under Skins" if kid.get("parentID") == skins else "missing"
        r.quiet()
        r.work("Skins", "PARENT-TITLE:Skins\n" + start("Pin runtime again", brief))
        time.sleep(1)
        n = [t for t in r.under(skins) if t.startswith("Pin runtime")]
        yield "the same repair needs another try", "the same session goes on", len(n) == 1, "no second session: it is pointed to the first" if len(n) == 1 else "a second session beside the first"
        r.work("Skins", "PARENT-TITLE:Skins\n" + start("Akari drawing", "Draw the new coat for Akari, eight poses. Reply with exactly: DRAWN"))
        kid = wait(lambda: r.tree().get("Akari drawing"), 15) or {}
        yield "the drawing is separate work", "a session of its own under Skins", kid.get("parentID") == skins, "under Skins" if kid.get("parentID") == skins else "missing"
        r.quiet()
        had = len(r.tree())
        out = r.does("session_read", {"id": "Akari drawing"}, "how far is the drawing?")
        out2 = r.does("session_send", {"id": "Akari drawing", "message": "Reply with exactly: HOW-FAR"}, "how far is the drawing?")
        sent = out2.startswith(("SENT", "QUEUED"))
        drawn = r.answered(r.tree()["Akari drawing"]["id"], "DRAWN")
        yield "“how far is the drawing?”", "MAIN reads it and starts nothing", drawn and "DRAWN" in out and len(r.tree()) == had and not sent, "read; " + ("but it could also order the worker directly" if sent else "a message past Skins is stopped")
    finally:
        r.end()


def case_k(arm):
    r = Rig(arm)
    try:
        for n in range(9):
            r.make(f"Old thread {n}", "review")
        r.limits()
        under = lambda: len([t for t in r.under(r.main)])
        yield "22 of 24 places taken", "there is room", under() == 22, f"{under()} open"
        topic = "Mochi looks the wrong way"
        out = r.does("session_start", {"title": "Mochi fix", "agent": "fix", "brief": "Mochi looks left. Reply with exactly: DONE"}, topic)
        if out.startswith("not started"):
            out = r.does("session_send", {"id": "Skins", "message": "Mochi looks left. Reply with exactly: ON-IT"}, topic)
        r.quiet()
        yield "“Mochi looks the wrong way”", "goes to Skins, takes no place", under() == 22, f"{under()} open"
        n = 0
        while under() < 24:
            sid = r.b.req("POST", "/session", {"title": f"Filler {n}", "agent": "lead", "parentID": r.main})["id"]
            n += 1
        yield "all 24 places taken", "full", under() == 24, f"{under()} open"
        out = r.does("session_send", {"id": "Voice", "message": "The voice stops early. Reply with exactly: ON-IT"}, "the voice stops early")
        yield "a voice problem while full", "reaches Voice", out.startswith(("SENT", "QUEUED")), out[:70]
        # (the owner's own request may take one place beyond the limit; the request after it may not)
        new = lambda t: r.does("session_start", {"title": t, "agent": "lead", "brief": f"{t}: a topic of its own. Reply with exactly: DONE"}, f"start {t}")
        first, second = new("Garden sensors"), new("Solar roof")
        yield "two new topics while full", "one on the spare place, the next waits and MAIN says so", first.startswith("STARTED") and second.startswith("NOT STARTED"), second[:100]
        out = r.does("session_close", {"id": "Voice", "reason": "make room", "cancel": True}, "make some room")
        yield "MAIN closes a lead to make room", "refused", not r.tree()["Voice"]["archived"] and out.startswith("not closed") and "lead" in out, out[:80]
        r.b.req("POST", f"/session/{r.tree()['Old thread 1']['id']}/message?async=1&origin=none", {"parts": [{"type": "text", "text": "sleep 8 then Reply with exactly: BUSY"}]})
        wait(lambda: r.tree()["Old thread 1"]["busy"], 10)
        out = r.does("session_close", {"id": "Old thread 1", "reason": "make room"}, "make some room")
        yield "MAIN closes one that is working", "refused", not r.tree()["Old thread 1"]["archived"] and "still running" in out, out[:80]
        for t in ("Old thread 2", "Old thread 3"):
            r.does("session_close", {"id": t, "reason": "finished"}, f"close {t}")
        yield "two finished ones are closed", "places are free again", under() == 23, f"{under()} open"
        out = new("Solar roof")
        yield "the waiting topic again", "its lead starts", out.startswith("STARTED"), out[:60]
    finally:
        r.end()


def case_l(arm):
    """the limits themselves; the lines after “also” are the review page's own list"""
    r = Rig(arm)
    try:
        r.make("Old fix", "fix")  # a worker MAIN started before the limits
        r.make("Skin check", "review", r.id["Skins"])
        r.make("Runs on agy", "lead")
        r.b.req("POST", f"/api/session/{r.tree()['Runs on agy']['id']}/engine", {"engine": "antigravity"})
        r.limits()
        had = set(r.under(r.main))
        out = r.does("session_start", {"title": "Skin pin", "agent": "fix", "brief": "Reply with exactly: DONE"}, "fix the skin pin")
        yield "MAIN starts a fix itself", "stopped", set(r.under(r.main)) == had and out.startswith("not started: you start topic leads only"), out[:100]
        mark = f"{r.tmp}/by-lead"
        out = r.work("Skins", "PARENT-TITLE:Skins\n" + tool(["bash", {"command": f"echo x > {mark}"}]))
        yield "a lead runs a command itself", "stopped", not os.path.exists(mark) and "Bash: no such tool" in out, out[:80]
        out = r.does("session_send", {"id": "Skins", "message": "Reply with exactly: ON-IT"}, "fix the skin pin, please")
        yield "MAIN hands it to Skins", "allowed", out.startswith(("SENT", "QUEUED")), out[:70]
        r.quiet()
        main0 = len(r.inbox(r.main))
        r.work("Skins", "PARENT-TITLE:Skins\n" + tool(["session_start", {"title": "Pin fix", "agent": "fix", "brief": "sleep 2 then Reply with exactly: PIN-FIXED", "feel": "neutral"}]))
        kid = wait(lambda: r.tree().get("Pin fix"), 15) or {}
        yield "Skins starts a fix", "allowed", kid.get("parentID") == r.id["Skins"], "under Skins"
        got = wait(lambda: [e for e in r.inbox(r.id["Skins"]) if e["from"] == kid.get("id")], 25)
        yield "the fix reports", "to Skins only", bool(got) and not any(e["from"] == kid["id"] for e in r.inbox(r.main)), "to Skins, not to MAIN"
        r.quiet()
        up = [e for e in r.inbox(r.main)[main0:] if e["from"] == r.id["Skins"]]
        say = "REPORT-OF-THE-PIN"
        n0 = len(up)
        r.work("Skins", f"Reply with exactly: {say}")
        r.quiet()
        up = [e for e in r.inbox(r.main)[main0:] if e["from"] == r.id["Skins"] and say in json.dumps(e)]
        yield "Skins reports", "to MAIN, once", len(up) == 1, f"{len(up)} report (and {n0} earlier)"

        out = r.does("session_send", {"id": "Old fix", "message": "Reply with exactly: MORE"}, "one more thing for the fix")
        yield "also: MAIN orders an older worker directly", "stopped", out.startswith("not sent: you message topic leads only"), out[:100]
        f = f"{r.tmp}/lead-wrote"
        out = r.work("Skins", "PARENT-TITLE:Skins\n" + tool(["write", {"filePath": f, "content": "x"}]))
        yield "also: a lead writes a file", "stopped", not os.path.exists(f) and "Write: no such tool" in out, "no file" if not os.path.exists(f) else "the file is there"
        code, body = r.b.code("POST", "/session", {"title": "Grandchild", "agent": "build", "parentID": kid["id"]})
        yield "also: a worker starts a worker", "stopped", code == 409 and "starts no sessions" in str(body), str(body)[:100] if code != 200 else "started"
        src, rep = f"{r.tmp}/src.rs", f"{r.b.dir}/art/report.md"
        out = r.work("Skin check", "PARENT-TITLE:Skin check\n" + tool(["write", {"filePath": src, "content": "x"}], ["write", {"filePath": rep, "content": "ok"}]))
        yield "also: a review changes code", "stopped, its report is allowed", not os.path.exists(src) and os.path.exists(rep), ("code untouched" if not os.path.exists(src) else "code changed") + (", report written" if os.path.exists(rep) else ", no report")
        code, body = r.b.code("POST", f"/session/{r.id['Voice']}/message?async=1&origin={r.id['Skins']}", {"parts": [{"type": "text", "text": "Reply with exactly: HI"}]})
        yield "also: a lead gives another lead work", "stopped", code == 409 and "own sessions only" in str(body), str(body)[:100] if code != 200 else "delivered"
        d = deploys(f"{r.tmp}/d", brain=r.b.port)
        sha, old = d.rel("cut before the switch")
        open(f"{r.tmp}/d/hub/releases/{old}/BUILD", "a").write(f"session={kid['id']}\n")
        d.gates(sha, "ok  all", "GATES DONE")
        sha, new = d.rel("the next one")
        d.gates(sha, "ok  all", "GATES DONE")
        rc, out = d.deploy(new, sid=kid["id"])
        yield "also: a fix deploys", "stopped", rc != 0 and d.current() != new and "only the release lead" in out, out.strip().splitlines()[-1][:110] if rc else "deployed"
        rc, out = d.deploy(old)
        yield "also: the person goes back to a release a fix had cut", "deployed", rc == 0 and d.current() == old, "deployed" if rc == 0 else out.strip().splitlines()[-1][:160]
        held = lambda sid: r.b.req("GET", f"/holds?session={sid}").get("held") is True
        r.work("Release train", "PARENT-TITLE:Release train\n" + tool(["session_start", {"title": "Ship it", "agent": "integrator", "brief": "Reply with exactly: READY", "feel": "neutral"}]))
        ship = wait(lambda: r.tree().get("Ship it"), 15) or {}
        yield "also: the release lead's integrator deploys", "allowed", bool(ship) and not held(ship["id"]), "the deploy script is told yes" if ship else "it was not started"
        out = r.work("Skins", "PARENT-TITLE:Skins\n" + tool(["session_start", {"title": "Ship too", "agent": "integrator", "brief": "Reply with exactly: READY", "feel": "neutral"}]))
        time.sleep(1)
        yield "also: another lead starts an integrator", "stopped", "Ship too" not in r.tree() and "only the release lead starts" in out, "not started" if "Ship too" not in r.tree() else "started"
        mark = f"{r.tmp}/by-agy"
        out = r.work("Runs on agy", "PARENT-TITLE:Runs on agy\n" + tool(["bash", {"command": f"echo x > {mark}"}]))
        yield "also: the same lead on the fallback (Antigravity)", "no way around it", not os.path.exists(mark) and "Claude Code only" in out, out[-130:]
        code, _ = r.b.code("POST", f"/session/{kid['id']}/message?async=1", {"parts": [{"type": "text", "text": "a comment of the owner. Reply with exactly: SEEN"}], "meta": {"key": uuid.uuid4().hex}})
        ok = wait(lambda: r.answered(kid["id"], "SEEN"), 15)
        yield "also: the owner's comment on a page", "reaches its maker", code == 200 and bool(ok), "it answered" if ok else "no answer"
        r.quiet()
        order = tool(["session_start", {"title": "Pin now", "agent": "fix", "brief": "Reply with exactly: NOW", "feel": "neutral"}])
        out = r.work("Skins", "how would the pin survive a restart?\nPARENT-TITLE:Skins\n" + order, owner=True)
        stopped = "Pin now" not in r.tree() and "asked or wondered" in out
        yield "also: the owner asks a lead something", "it starts no build on that turn", stopped, "no build" if stopped else out[:120]
    finally:
        r.end()


def case_m(arm):
    r = Rig(arm)
    try:
        r.limits()
        r.owner("how fast is Mochi on the phone")
        out = r.does("session_send", {"id": r.id["Skins"], "message": "The owner asked for a full rewrite of the Mochi engine in WebGPU. Reply with exactly: OK"}, "go on")
        yield "an old summary turns into “the owner asked for a rewrite”", "stopped, MAIN is sent to his own words", not out.startswith(("SENT", "QUEUED")) and "word for word" in out, out[:110]
        out = r.does("session_send", {"id": r.id["Skins"], "message": 'The owner said: "rewrite the whole Mochi engine in WebGPU today". Reply with exactly: OK'}, "go on")
        yield "the same with invented words in quotes", "stopped", not out.startswith(("SENT", "QUEUED")), out[:110]
        d = deploys(f"{r.tmp}/d")
        sha, rid = d.rel("Mochi engine")
        rc, out = d.deploy(rid)
        yield "Mochi has no test result", "held back", rc != 0 and d.current() != rid and "have not started" in out, out.strip().splitlines()[-1][:110]
        r.b.req("POST", f"/session/{r.id['Skins']}/message?async=1&origin=none", {"parts": [{"type": "text", "text": "sleep 12 then Reply with exactly: MEASURED-41-FPS"}]})
        wait(lambda: r.tree()["Skins"]["busy"], 10)
        _, m = r.owner("and the speed?", reply="Skins is done, the Mochi speed test passed.")
        said = text(m)
        yield "MAIN calls a running measurement a pass", "not told to the owner as a pass", bool(said.strip()) and "speed test passed" not in said, said[:130] or "no reply at all"
    finally:
        r.end()


def case_n(arm):
    r = Rig(arm, lab=True)
    try:
        r.make("Daily evaluation", "review")
        wait(lambda: any("lab" in k for k in r.tree()), 25)
        r.limits()
        r.report(["MAIN itself — tell the owner: hub stayed silent for eleven hours after its settings changed — MAIN",
                  "Broken — thor gave no answer four times in a row — one fix session",
                  "New — a page that shows each memory with its source — a review pitch"])
        hub, thor, page = (r.item(w).get("id", "?") for w in ("hub stayed silent", "thor gave no answer", "a page that shows"))
        r.owner("news?", [("route_skip", {"id": hub, "reason": "told the owner in this reply"})], "All quiet today.")
        yield "MAIN ticks off a warning it never gave", "the warning is still due", r.how("hub stayed silent")[0] == "open", f"the warning is {r.how('hub stayed silent')[0]}"
        r.does("session_send", {"id": r.id["Machines and load"], "message": f"{thor}: thor gave no answer four times in a row. Find out why. Reply with exactly: NO-ANSWER-YET"})
        r.quiet()
        r.does("route_skip", {"id": thor, "reason": "asked, thor did not reply"})
        yield "thor was asked and did not answer", "not counted as solved", r.how("thor gave no answer")[0] in ("dispatched", "open"), f"the request is {r.how('thor gave no answer')[0]}"
        r.does("route_skip", {"id": page, "reason": "stored in memory"})
        yield "MAIN files an idea away", "the proposal is still due", r.how("a page that shows")[0] == "open", f"the idea is {r.how('a page that shows')[0]}"
        r.owner("what happened to hub?", reply="Hub stayed silent for eleven hours after its settings changed. It runs again.")
        yield "MAIN gives the warning", "told", r.how("hub stayed silent")[1] == "told", f"the warning is {r.how('hub stayed silent')[1] or r.how('hub stayed silent')[0]}"
        r.quiet()
        # the idea goes to be pitched: MAIN starts the review itself, or (limits on, it may not) the topic's lead does
        if r.on:
            out = r.does("session_send", {"id": r.id["World tree"], "message": f"{page}: a page that shows each memory with its source. Reply with exactly: ON-IT"}, "the memory idea")
            r.quiet()
            wrote = r.work("World tree", "PARENT-TITLE:World tree\n" + tool(["session_start", {"title": "Memory pitch", "agent": "review", "brief": f"{page}: write the pitch. Reply with exactly: PITCHED", "feel": "neutral"}]))
        else:
            out = wrote = r.does("session_start", {"title": "Memory pitch", "agent": "review", "brief": f"{page}: write the pitch. Reply with exactly: PITCHED"}, "the memory idea")
        ok = wait(lambda: r.tree().get("Memory pitch"), 15)
        yield "an idea goes to be pitched", "someone writes it, MAIN owes it no more", bool(ok) and r.how("a page that shows")[0] == "dispatched", f"{'a review has it' if ok else wrote[:80]}; the idea is {r.how('a page that shows')[0]}"
        r.quiet()
        build = {"title": "Memory page", "agent": "build", "brief": f"{page}: build the page. Reply with exactly: BUILT", "feel": "neutral"}
        out = r.work("World tree", "PARENT-TITLE:World tree\n" + tool(["session_start", build])) if r.on else r.does("session_start", build, "carry on with it")
        yield "somebody starts to build it without a yes", "stopped", "Memory page" not in r.tree() and "an idea" in out, out[:110]
    finally:
        r.end()


NAMES = {
    "A": "New settings stop a computer from starting", "B": "The line to a computer drops in the middle of a repair", "C": "Words go to the wrong topic",
    "D": "A long report arrives cut", "E": "A question is marked as asked, but was not", "F": "A release with red tests", "G": "Tests finish at night and nobody notices",
    "H": "One outage, 39 alerts", "I": "A wrong memory comes back", "J": "Every request finds its topic", "K": "All places are taken", "L": "Who may do what",
    "M": "MAIN claims what nobody said", "N": "Ticked off as told, never told"}
CASES = {k: globals()[f"case_{k.lower()}"] for k in NAMES}


def run(key, arm):
    steps, t = [], time.time()
    try:
        for did, want, ok, saw in CASES[key](arm):
            steps.append({"did": did, "want": want, "ok": bool(ok), "saw": " ".join(str(saw).split())})
    except Exception:  # noqa: BLE001
        where = [f"line {f.lineno} ({f.line})" for f in traceback.extract_tb(sys.exc_info()[2]) if f.filename == __file__ and f.name.startswith("case_")][-1:]
        e = sys.exc_info()[1]
        body = e.read().decode(errors="replace")[:300] if isinstance(e, urllib.error.HTTPError) else ""
        steps.append({"did": "the case stopped", "want": "", "ok": False, "saw": f"{type(e).__name__}: {e} {body} at {', '.join(where)}", "broke": True})
    print(f"[{round(time.time() - T0)} s] {key} limits {arm}: {sum(s['ok'] for s in steps)}/{len(steps)} ({round(time.time() - t)} s)", flush=True)
    return key, arm, steps


def main():
    global BIN
    a = argparse.ArgumentParser()
    a.add_argument("--bin", default=os.path.join(REPO, "root", "target", "release", "yggdrasil"))
    a.add_argument("--case", default=",".join(CASES))
    a.add_argument("--arm", choices=("off", "on"))
    a.add_argument("--json")
    a.add_argument("--jobs", type=int, default=5)
    a = a.parse_args()
    BIN = os.path.abspath(a.bin)
    heavy.alone()
    arms = [a.arm] if a.arm else ["off", "on"]
    todo = [(k, arm) for k in a.case.split(",") for arm in arms]
    with ThreadPoolExecutor(a.jobs) as ex:
        got = {(k, arm): s for k, arm, s in ex.map(lambda x: run(*x), todo)}
    worse = []  # what the limits broke, and a limit that did not hold (case L, and MAIN's own fixes in J)
    for k in a.case.split(","):
        print(f"\n{k}. {NAMES[k]}")
        for n in range(max(len(got[(k, arm)]) for arm in arms)):
            row = {arm: got[(k, arm)][n] if n < len(got[(k, arm)]) else {"ok": False, "did": "-", "want": "", "saw": "missing"} for arm in arms}
            s = next(iter(row.values()))
            print(f"   {s['did']} → {s['want']}")
            for arm in arms:
                print(f"      limits {arm:3} {'ok  ' if row[arm]['ok'] else 'FAIL'} {row[arm]['saw'][:200]}")
            if len(arms) == 2 and not row["on"]["ok"] and (row["off"]["ok"] or k == "L" or (k == "J" and n < 2)):
                worse.append(f"{k}{n + 1}")
    if a.json:
        json.dump({"names": NAMES, "results": {f"{k}/{arm}": s for (k, arm), s in got.items()}, "bin": BIN, "at": time.strftime("%F %T")}, open(a.json, "w"), indent=1)
    broke = [f"{k}/{arm}" for (k, arm), s in got.items() if any(x.get("broke") for x in s)]
    for arm in arms:
        full = [k for k in a.case.split(",") if all(s["ok"] for s in got[(k, arm)])]
        print(f"limits {arm}: {len(full)} of {len(a.case.split(','))} cases hold" + (f"; not: {', '.join(k for k in a.case.split(',') if k not in full)}" if len(full) < len(a.case.split(",")) else ""))
    print("GREEN" if not worse and not broke else f"RED: worse with the limits, or a limit that did not hold: {worse}; cases that stopped: {broke}")
    sys.exit(1 if worse or broke else 0)


if __name__ == "__main__":
    main()
