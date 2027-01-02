#!/usr/bin/env python3
"""lead-todo-rig.py — a scratch brain with a made-up lead and its kept to-do list, and the app in front of it
(branch/lib/todo.ts). Own folder, own ports, mock model, fake `claude`; the lists are written by the brain's real
`todowrite` (a hidden test turn), not into its files. Nothing of the live brain is read or called.

    lead-todo-rig.py up    [--port 18870] [--bin B] [--app DIR] [--dev] [--joined]   seed, print the addresses, run until ^C / TERM
    lead-todo-rig.py set   STATE NAME JSON      change a lead's list while the page is open (NAME: photos, sharing, …)
    lead-todo-rig.py rm    STATE NAME           delete a session (an item's worker is gone)
    lead-todo-rig.py test  [--bin B] [--app DIR] [--old-bin B] [--base-app DIR] [-- playwright args]
                                                up, e2e/lead-todo.spec.ts, down; exit = the spec's

B: a brain with the lead tools (default root/target/release/yggdrasil). DIR: a built app (default branch/).
--old-bin: a brain without them (the live release's), --base-app: the app built without this feature, to compare
screens with. STATE is the file `up` names."""
import argparse, base64, hashlib, json, os, re, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DOOR = "sim-door"
NOW = int(time.time() * 1000)

# key: (title, role, parent, minutes ago)
SESSIONS = {
    "main": ("[MAIN]", "coordinator", None, 400),
    "photos": ("Photos: upload, albums, sharing", "lead", "main", 300),
    "upload": ("upload button and storage", "build", "photos", 290),
    "slow": ("upload on a slow line", "review", "photos", 250),
    "profile": ("profile picture broke", "fix", "photos", 40),
    "albums": ("albums", "build", "photos", 35),
    "sharing": ("Photos: sharing", "lead", "photos", 30),
    "link": ("share by link", "build", "sharing", 25),
    "kitchen": ("Kitchen timer", "lead", "main", 200),
    "timer": ("timer sound", "build", "kitchen", 190),
    "picker": ("pick the sound", "research", "kitchen", 195),  # deleted after the list is kept: an item's worker is gone
    "search": ("Recipe search", "lead", "main", 150),
    "index": ("search index", "build", "search", 140),
    "notes": ("Release notes", "lead", "main", 120),
}
# a lead another machine runs: home's copy of it and of one of its two workers, and the machine's own sessions
FAR = {"far": ("Offline recipes", "lead", None, 90), "farfix": ("sync after a day offline", "fix", "far", 80)}
LAB = {"labfar": ("Offline recipes", "lead", None, 90), "labfix": ("sync after a day offline", "fix", "labfar", 80),
       "labnew": ("pictures offline", "build", "labfar", 70)}
LAB_LIST = [{"content": "Recipes open without a line", "status": "completed", "session": "@labfix"},
            {"content": "Their pictures too", "status": "in_progress", "session": "@labnew"}]
TALK = {
    "photos": [("Photos for the recipe app: pick a photo, it shows on the recipe. The profile picture has to keep working.",
                "Started. The upload is built and checked on a slow line. The profile picture broke on the way; a fixer has it."),
               ("Also albums, and sharing an album by a link.",
                "Both are under way. Sharing has its own lead; the link waits for albums.")],
    "sharing": [("Sharing an album by a link is yours: the link and who may see it.", "One builder is on the link.")],
    "kitchen": [("A timer in the recipe page.", "A builder has the sound.")],
    "search": [("Search over all recipes.", "Fifteen parts; the index first.")],
    "notes": [("Write the release notes.", "Written and sent.")],
}
LONG = ("Albums keep their order after a phone was offline for a day, including pictures added twice, moved between two albums, "
        "or deleted on the other phone while this one was away (https://example.org/a-very-long-address-without-any-break/0123456789abcdef0123456789abcdef)")
# `@key` = that session's id
LISTS = {
    "photos": [
        {"content": "Upload button and storage", "status": "completed", "session": "@upload"},
        {"content": "Upload holds on a slow line", "status": "completed", "session": "@slow"},
        {"content": "Profile picture saves again", "status": "in_progress", "session": "@profile"},
        {"content": "Albums", "status": "pending", "session": "@albums", "waiting_on": "the profile picture fix"},
        {"content": "Sharing an album by a link", "status": "pending", "session": "@sharing", "waiting_on": "albums"},
        {"content": "An old idea, dropped", "status": "cancelled"},
    ],
    "sharing": [
        {"content": "Share by link", "status": "in_progress", "session": "@link"},
        {"content": "Who may see an album", "status": "pending", "session": "the designer"},
    ],
    "kitchen": [
        {"content": "Pick the sound", "status": "completed", "session": "@picker"},
        {"content": "A sound that is heard over a fan", "status": "in_progress", "session": "@timer"},
        {"content": LONG, "status": "pending", "waiting_on": "an answer about which of the two phones wins when both changed the same album"},
    ],
    "search": [{"content": f"Search part {i}: " + ["index", "ranking", "typos", "filters", "empty page"][i % 5],
                "status": "completed" if i <= 6 else "in_progress" if i == 7 else "pending",
                **({"session": "@index"} if i in (1, 7, 15) else {})} for i in range(1, 16)],
}


def slug(title):
    """the app's address name of a title (branch/lib/slug.ts)"""
    return re.sub(r"[^a-z0-9_-]", "", re.sub(r"\s+", "-", title.lower().strip()))[:60] or "session"


def ids():
    return {k: "ses_" + uuid.uuid5(uuid.NAMESPACE_URL, "lead-todo/" + k).hex for k in {**SESSIONS, **FAR, **LAB}}


def skin_pack(folder, ui):
    """the smallest skin of the set `ui` (soft · edge): one theme, no stage; the app draws everything in that set"""
    pack = os.path.join(folder, "pack")
    os.makedirs(os.path.join(pack, "themes"))
    json.dump({"id": "lt-" + ui, "name": ui, "version": "1.0.0", "interface": ">=1.0 <2", "kind": "plain", "ui": ui, "slots": [], "looks": [],
               "themes": ["t"], "default": "t", "preview": "preview.webp"}, open(os.path.join(pack, "skin.json"), "w"))
    open(os.path.join(pack, "preview.webp"), "wb").write(base64.b64decode("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="))
    tokens = {"bg": "#fbf4f7", "surface": "#ffffff", "surface-hover": "#f6edf2", "border": "rgba(60,30,60,.14)", "text": "#2d1f33", "dim": "#7b6a80",
              "success": "#1f8a5b", "active": "#b5681a", "danger": "#c93a52", "info": "#4a63c9", "rule": "solid", "tick": 0}
    if ui == "edge":
        tokens.update({"bg": "#07090c", "surface": "#10151c", "surface-hover": "#161d27", "border": "rgba(120,220,255,.22)", "text": "#e6f4ff",
                       "dim": "#7f9bb0", "success": "#3fe0a0", "active": "#ffb454", "danger": "#ff5d7a", "info": "#58c7ff"})
    json.dump({"id": "t", "desc": ui, "scheme": "light" if ui == "soft" else "dark", "tone": "plain", "tokens": tokens},
              open(os.path.join(pack, "themes", "t.json"), "w"))
    names = sorted(os.path.relpath(os.path.join(d, f), pack) for d, _, fs in os.walk(pack) for f in fs)
    open(os.path.join(folder, "PACK.sha256"), "w").write("".join(f"{hashlib.sha256(open(os.path.join(pack, n), 'rb').read()).hexdigest()}  {n}\n" for n in names))


def seed(data, sid, old=False, kept=None, sessions=SESSIONS, extra=None):
    """the sessions as the brain's files. `kept`: key → the file the brain wrote, whose list goes along. `extra`:
    key → more of its record (the link to its copy on the other machine)"""
    shutil.rmtree(os.path.join(data, "session"), ignore_errors=True)
    os.makedirs(os.path.join(data, "session"))
    n = 0

    def msg(key, role, at, text):
        nonlocal n
        n += 1
        m = f"msg_{n:032x}"
        info = {"id": m, "meta": {"engine": "claude", "model": "opus"} if role == "assistant" else {}, "role": role, "sessionID": sid[key], "time": {"created": at}}
        if role == "assistant":
            info["time"]["completed"] = at + 5000
        return {"info": info, "parts": [{"id": f"prt_{n:032x}", "messageID": m, "sessionID": sid[key], "type": "text", "text": text}]}

    for key, (title, role, parent, ago) in sessions.items():
        at = NOW - ago * 60_000
        turns = TALK.get(key) or ([(f"{title}: see the brief.", "On it.")] if parent else [])
        messages = []
        for i, (said, answer) in enumerate(turns):
            asked = msg(key, "user", at + i * 60_000, said)
            if parent:
                asked["info"]["meta"] = {"from": {"session": sid[parent], "title": sessions[parent][0]}}
            messages += [asked, msg(key, "assistant", at + i * 60_000 + 20_000, answer)]
        last = turns[-1][1] if turns else ""
        info = {"id": sid[key], "title": title, "agent": role, "engine": "claude", "model": {"id": "opus", "providerID": "claude"},
                "time": {"created": at, "updated": at + 90_000, "user": at + 60_000},
                "card": {"status": "done", "headline": last, "summary": last, "updated": at + 90_000, "brief": title, "by": sid.get(parent), "created": at}}
        if parent:
            info["parentID"] = sid[parent]
        info.update((extra or {}).get(key, {}))
        s = {"info": info, "messages": messages}
        # a brain without the lead tools keeps a list too (its own engine's `todowrite`), and says nothing of it on the row
        if old and key in LISTS:
            s["todo"] = [{"id": str(i + 1), "content": t["content"], "status": t["status"], "priority": "medium"} for i, t in enumerate(LISTS[key])]
        if kept and key in kept:
            s["todo"] = kept[key]["todo"]
            s["info"]["todo"] = kept[key]["info"]["todo"]
        json.dump(s, open(os.path.join(data, "session", sid[key] + ".json"), "w"))


def req(url, method="GET", body=None, headers=None):
    r = urllib.request.Request(url, method=method, headers={"content-type": "application/json", **(headers or {})},
                               data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(r, timeout=30) as f:
            raw = f.read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {url} → {e.code} {e.read()[:300]}") from e
    return json.loads(raw) if raw else None


def wait(fn, secs=60, step=0.2):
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


def set_list(state, name, items):
    """the lead's real `todowrite`: one hidden test turn of that session, through the brain's MCP server"""
    sid = state["ids"]
    brain, title = (state["far"]["lab"], LAB[name][0]) if name in LAB else (state["brain"], SESSIONS[name][0])
    items = [{**t, "session": sid[t["session"][1:]]} if str(t.get("session", "")).startswith("@") else t for t in items]
    text = f"PARENT-TITLE:{title}\ntool:" + json.dumps([[["todowrite", {"todos": items}]]])
    want = [t["content"] for t in items]
    req(f"{brain}/session/{sid[name]}/message?async=1&origin=none", "POST", {"parts": [{"type": "text", "text": text}]}, {"x-ygg-test": "1"})
    got = wait(lambda: [t["content"] for t in req(f"{brain}/session/{sid[name]}/todo")] == want, 60)
    idle = wait(lambda: sid[name] not in req(f"{brain}/session/status"), 60)
    if not got or not idle:
        raise RuntimeError(f"the list of {name} was not kept: {req(f'{brain}/session/{sid[name]}/todo')}")


class Rig:
    def __init__(self, a):
        self.a, self.procs = a, []
        # the rig's processes get a HOME of their own, where a version manager's `node` shim refuses to run (its config
        # is the real HOME's): ask it here for the program itself
        node = subprocess.run(["node", "-p", "process.execPath"], capture_output=True, text=True, check=True).stdout.strip()
        self.path = os.path.dirname(node) + os.pathsep + os.environ["PATH"]
        self.tmp = tempfile.mkdtemp(prefix="lead-todo-")
        self.state = {"ids": ids(), "state": os.path.join(self.tmp, "state.json"), "rig": os.path.abspath(__file__), "dir": self.tmp}
        self.next_port = a.port

    def port(self):
        p, self.next_port = self.next_port, self.next_port + 1
        with socket.socket() as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            s.bind(("127.0.0.1", p))  # taken = another rig's: never share one
        return p

    def spawn(self, cmd, env, name, cwd=None):
        log = open(os.path.join(self.tmp, name + ".log"), "w")
        self.procs.append(subprocess.Popen(cmd, env={"PATH": self.path, "HOME": os.path.join(self.tmp, "home"), "LANG": "C.UTF-8", **env},
                                           cwd=cwd or self.tmp, stdout=log, stderr=log, start_new_session=True))

    def log(self, name):
        return open(os.path.join(self.tmp, name + ".log")).read()[-1500:]

    def brain(self, name, binary, mock, old=False, port=None, env=None, **seeding):
        port, data = port or self.port(), os.path.join(self.tmp, "data-" + name)
        seed(data, self.state["ids"], old, **seeding)
        art = os.path.join(self.tmp, "art-" + name)
        os.makedirs(art, exist_ok=True)
        if not old:
            json.dump({"on": True}, open(os.path.join(data, "lead-tools.json"), "w"))
        url = f"http://127.0.0.1:{port}"
        self.spawn([os.path.abspath(binary)], {
            "PATH": os.path.join(HERE, "fake-harness") + ":" + self.path, "XDG_RUNTIME_DIR": os.environ.get("XDG_RUNTIME_DIR", ""),
            "YGG_UPSTREAM_BASE_URL": mock, "YGG_UPSTREAM_STYLE": "anthropic", "YGG_UPSTREAM_API_KEY": "mock", "YGG_UPSTREAM_MODEL": "mock",
            "YGG_LISTEN": f"127.0.0.1:{port}", "YGG_BRAIN_URL": url, "YGG_DATA_DIR": data, "YGG_PROJECT_DIR": os.path.join(self.tmp, "work"),
            "YGG_PROFILES": os.path.join(self.tmp, "agents.json"), "YGG_ROOT_NAME": "home", "YGG_DOOR_TOKEN": DOOR, "YGG_ARTIFACTS_DIR": art,
            "YGG_SKIN_ALLOW_DIR": "1", "YGG_WAKE_DEBOUNCE_MS": "86400000", "YGG_TRUNK_URL": "http://127.0.0.1:9", "E2E_BRAIN_API": url,
            **(env or {})}, name)
        if not wait(lambda: req(url + "/root")):
            raise RuntimeError(f"{name} did not come up: {self.log(name)}")
        return url

    def settle(self, binary, mock):
        """the turns that wrote the lists leave replies and headlines behind: the same brain again, on the made-up
        chats, with the lists and counts it wrote itself"""
        st, sid = self.state, self.state["ids"]
        proc = self.procs.pop()
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(20)
        kept = {k: json.load(open(os.path.join(self.tmp, "data-brain", "session", sid[k] + ".json"))) for k in LISTS}
        st["brain"] = self.brain("brain", binary, mock, port=int(st["brain"].rsplit(":", 1)[1]), kept=kept)
        req(f"{st['brain']}/session/{sid['picker']}", "DELETE")

    def app(self, name, folder, brain):
        port = self.port()
        folder = os.path.abspath(folder)
        art, dead = os.path.join(self.tmp, "art-" + name), "http://127.0.0.1:9"
        os.makedirs(art, exist_ok=True)
        cmd = ["npx", "next", "dev", "--turbopack", "-p", str(port), "-H", "127.0.0.1"] if self.a.dev else ["node", "server.mjs"]
        self.spawn(cmd, {"PORT": str(port), "HOST": "127.0.0.1", "NODE_ENV": "development" if self.a.dev else "production", "BIFROST_AUTH": "tailnet",
                         "OPENCODE_URL": brain, "YGG_DOOR_TOKEN": DOOR, "BIFROST_BRIDGE_URL": dead, "BIFROST_TRUNK_URL": dead, "ARTIFACTS_DIR": art,
                         "BIFROST_OBS_DIR": os.path.join(self.tmp, "home", "obs-" + name), "LIVEKIT_API_URL": dead, "SPEACHES_URL": dead,
                         "NEXT_TELEMETRY_DISABLED": "1"}, name, cwd=folder)
        url = f"http://127.0.0.1:{port}"
        if not wait(lambda: urllib.request.urlopen(url + "/api/session", timeout=60).status == 200, 120, 0.5):
            raise RuntimeError(f"{name} did not come up: {self.log(name)}")
        return url

    def far(self, mock):
        """two more brains that know each other, home and the machine that runs a lead, and an app on that home"""
        sid = self.state["ids"]
        home, lab = self.port(), self.port()
        peers = lambda name, other, port: {"YGG_ROOT_NAME": name, "YGG_PEERS": f"{other}=http://127.0.0.1:{port}", "YGG_PEER_TOKEN": "sim-peer"}
        link = lambda root, key: {"remote": {"root": root, "id": sid[key]}}
        st = self.state["far"] = {}
        st["home"] = self.brain("farhome", self.a.bin, mock, port=home, env=peers("home", "lab", lab), sessions=FAR,
                                extra={"far": link("lab", "labfar"), "farfix": link("lab", "labfix")})
        st["lab"] = self.brain("lab", self.a.bin, mock, port=lab, env={**peers("lab", "home", home), "YGG_HOME_ROOT": "home"}, sessions=LAB,
                               extra={"labfar": {"report_to": {"root": "home", "session": sid["far"]}}})
        set_list(self.state, "labfar", LAB_LIST)
        if not wait(lambda: len(req(f"{st['home']}/session/{sid['far']}/todo")) == 2, 30):
            raise RuntimeError("home has no copy of the list: " + self.log("lab"))
        st["app"] = self.app("farapp", self.a.app, st["home"])

    def up(self):
        a = self.a
        for d in ("work", "home"):
            os.makedirs(os.path.join(self.tmp, d))
        json.dump({"agent": {r: {"harness": "claude", "model": "opus"} for r in ("lead", "build", "fix", "review", "research")}},
                  open(os.path.join(self.tmp, "agents.json"), "w"))
        mock = self.port()
        self.spawn(["python3", os.path.join(REPO, "root", "mock", "mock_upstream.py"), str(mock)], {}, "mock")
        if not wait(lambda: socket.create_connection(("127.0.0.1", mock), 1).close() or True):
            raise RuntimeError("no mock model: " + self.log("mock"))
        mock = f"http://127.0.0.1:{mock}"
        st = self.state
        st["brain"] = self.brain("brain", a.bin, mock)
        for name, items in LISTS.items():
            set_list(st, name, items)
        self.settle(a.bin, mock)
        st["skins"] = {}
        for ui in ("soft", "edge"):
            folder = os.path.join(self.tmp, "pack-" + ui)
            skin_pack(folder, ui)
            got = req(st["brain"] + "/skins/install", "POST", {"dir": folder}, {"x-ygg-door": DOOR})
            st["skins"][ui] = got
        st["app"] = self.app("app", a.app, st["brain"])
        if a.joined or a.cmd == "test":
            self.far(mock)
        if a.base_app:
            st["base"] = self.app("base", a.base_app, st["brain"])
        if a.old_bin:
            st["oldBrain"] = self.brain("oldbrain", a.old_bin, mock, old=True)
            st["old"] = self.app("old", a.app, st["oldBrain"])
            if a.base_app:
                st["oldBase"] = self.app("oldbase", a.base_app, st["oldBrain"])
        json.dump(st, open(st["state"], "w"), indent=1)

    def down(self):
        for p in reversed(self.procs):  # each in a group of its own: npx/node and the brain's children with it
            try:
                os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for p in self.procs:
            try:
                p.wait(8)
            except subprocess.TimeoutExpired:
                os.killpg(p.pid, signal.SIGKILL)
        if not self.a.keep:
            shutil.rmtree(self.tmp, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["up", "set", "rm", "test"])
    ap.add_argument("rest", nargs="*")
    ap.add_argument("--port", type=int, default=18870)
    ap.add_argument("--bin", default=os.path.join(REPO, "root", "target", "release", "yggdrasil"))
    ap.add_argument("--app", default=os.path.join(REPO, "branch"))
    ap.add_argument("--old-bin")
    ap.add_argument("--base-app")
    ap.add_argument("--joined", action="store_true", help="also a lead on a second machine (`test` always does)")
    ap.add_argument("--dev", action="store_true")
    ap.add_argument("--keep", action="store_true", help="keep the folder (logs) after")
    argv = sys.argv[1:]
    extra = argv[argv.index("--") + 1:] if "--" in argv else []
    a = ap.parse_args(argv[: argv.index("--")] if "--" in argv else argv)

    if a.cmd in ("set", "rm"):
        state = json.load(open(a.rest[0]))
        if a.cmd == "set":
            set_list(state, a.rest[1], json.loads(a.rest[2]))
        else:
            req(f"{state['brain']}/session/{state['ids'][a.rest[1]]}", "DELETE")
        return 0

    rig = Rig(a)

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    try:
        rig.up()
        st = rig.state
        if a.cmd == "test":
            env = {**os.environ, "LT_STATE": st["state"]}
            return subprocess.run(["npx", "playwright", "test", "-c", "playwright.lead-todo.config.ts", *extra], cwd=os.path.join(REPO, "branch"), env=env).returncode
        print(f"state  {st['state']}\napp    {st['app']}/omarchy   (the list of sessions: {st['app']}/)")
        for k in LISTS:
            print(f"  {k:8} {st['app']}/session/{slug(SESSIONS[k][0])}?id={st['ids'][k]}")
        print(f"change: {sys.argv[0]} set {st['state']} photos '[{{\"content\":\"Albums\",\"status\":\"completed\"}}]'", flush=True)
        signal.pause()
    except KeyboardInterrupt:
        pass
    finally:
        rig.down()
    return 0


if __name__ == "__main__":
    sys.exit(main())
