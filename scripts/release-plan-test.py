#!/usr/bin/env python3
"""release-plan-test.py — scripts/release-plan.py and release-note.py on a throwaway git repo, deploy log and brain.

    python3 scripts/release-plan-test.py
"""
import http.server, json, os, re, shutil, signal, subprocess, sys, tempfile, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
FAILS = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'} {name}{'' if ok else ' — ' + str(detail)[:600]}")
    if not ok:
        FAILS.append(name)


DAYTIME = time.mktime(time.strptime(time.strftime("%Y-%m-%d") + " 15:00", "%Y-%m-%d %H:%M"))
with tempfile.TemporaryDirectory() as t:
    tree, hub, data, art = (f"{t}/{d}" for d in ("tree", "hub", "data", "art"))
    for d in (tree, f"{hub}/logs", data, art):
        os.makedirs(d)
    brain = {"/root": None, "/session": [], "/session/status": {}}
    posts, deaf = [], []

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, code, v):
            b = json.dumps(v).encode()
            self.send_response(code)
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            self.send(200, brain[self.path]) if self.path in brain else self.send(404, {})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            if deaf:
                return self.send(503, {})
            posts.append((self.path.split("/")[2], body["parts"][0]["text"]))
            self.send(200, {})

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_port}"
    clock = [DAYTIME]

    def git(*a, at=None):
        env = {**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null"}
        when = f"{int(at or clock[0] - 3600)} +0000"
        env.update(GIT_AUTHOR_DATE=when, GIT_COMMITTER_DATE=when)
        return subprocess.run(["git", "-C", tree, "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True, text=True, env=env).stdout.strip()

    def commit(path, message, at=None):
        os.makedirs(os.path.dirname(f"{tree}/{path}"), exist_ok=True)
        with open(f"{tree}/{path}", "a") as f:
            f.write(message + "\n")
        git("add", "-A")
        git("commit", "-qm", message, at=at)
        return git("rev-parse", "HEAD")

    def branch(name, path, at=None):
        git("checkout", "-qb", name, "tree-next")
        sha = commit(path, f"work on {name}", at)
        git("checkout", "-q", "tree-next")
        return sha

    def merge(name, words):
        git("merge", "-q", "--no-ff", "-m", f"Merge {name}: {words}", name)
        return git("rev-parse", "HEAD")

    def deploy(units, at):
        rid = time.strftime("%Y%m%d-%H%M-", time.localtime(at)) + git("rev-parse", "--short=8", "tree-next")
        with open(f"{hub}/logs/deploys.jsonl", "a") as f:
            f.write(json.dumps({"id": rid, "up_ms": int(at * 1000), "ok": True, "what": f"deploy: {units}"}) + "\n")
        brain["/root"]["build"]["commit"] = git("rev-parse", "tree-next")
        return rid

    # a machine of its own: the ticks since the start, the memory, who holds the heavy lock and who waits for it
    proc, runtime, slice_ = (f"{t}/{d}" for d in ("proc", "runtime", "slice"))
    # where the login's runtime folder lives, in memory: /proc/locks names a disk by its own number, and stat gives another one
    # for a file on btrfs, so the real jobs' lock must not sit wherever TMPDIR points
    shm = tempfile.TemporaryDirectory(prefix="plan-test-", dir="/dev/shm") if os.path.isdir("/dev/shm") else None
    runtime = shm.name if shm else runtime
    for d in (proc, runtime, slice_):
        os.makedirs(d, exist_ok=True)
    open(f"{runtime}/ygg-heavy.lock", "w").close()
    lock, ticks = os.stat(f"{runtime}/ygg-heavy.lock"), [100000, 50000]
    ino = f"{os.major(lock.st_dev):02x}:{os.minor(lock.st_dev):02x}:{lock.st_ino}"

    def box(free, holder=0, waiting=0, mem=20, spent=0, other=False):
        """The next look sees `free` percent idle since the last one."""
        ticks[0] += 1000
        ticks[1] += free * 10
        for path, text in ((f"{proc}/stat", f"cpu  {ticks[0] - ticks[1]} 0 0 {ticks[1]} 0 0 0 0 0 0\ncpu0 1\n"), (f"{proc}/meminfo", f"MemTotal: 9 kB\nMemAvailable:   {mem * 1048576} kB\n"),
                           (f"{proc}/locks", "1: POSIX  ADVISORY  WRITE 7 00:4e:1 0 EOF\n" + (f"3: FLOCK  ADVISORY  WRITE 8 fe:fe:{lock.st_ino} 0 EOF\n" if other else "") + (f"2: FLOCK  ADVISORY  WRITE {holder} {ino} 0 EOF\n" if holder else "") + "".join(f"2: -> FLOCK  ADVISORY  WRITE {90 + i} {ino} 0 EOF\n" for i in range(waiting))),
                           (f"{slice_}/cpu.stat", f"usage_usec {spent}\nuser_usec 1\n")):
            with open(path, "w") as f:
                f.write(text)

    box(80)

    def run(*a, ok=True, **more):
        env = {**os.environ, "RELEASE_PLAN_PROC": proc, "RELEASE_PLAN_SLICE": slice_, "XDG_RUNTIME_DIR": runtime, "HUB_HOME": hub, "RELEASE_PLAN_DATA": data, "RELEASE_PLAN_TREE": tree, "RELEASE_PLAN_ART": art, "YGG_BRAIN_URL": url, "RELEASE_PLAN_APP": url, "RELEASE_PLAN_NOW": str(clock[0]), **more}
        r = subprocess.run([sys.executable, "-B", f"{HERE}/release-plan.py", *a], env=env, capture_output=True, text=True)
        if ok and r.returncode:
            sys.exit(f"{a}: {r.stderr}")
        return r

    def scan(**more):
        run("scan", **more)
        with open(f"{data}/release-plan/view.json") as f:
            v = json.load(f)
        return v, {i["id"]: i for i in v["items"]}

    def choose(**c):
        with open(f"{data}/release-plan/choices.json", "w") as f:
            json.dump({k.replace("_", "/"): {"choice": v} for k, v in c.items()}, f)

    git("init", "-qb", "tree-next")
    base = commit("root/a.rs", "start", at=DAYTIME - 9 * 86400)
    root = lambda name, sha, up=True: {"name": name, "label": name.title(), "reachable": up, "build": {"commit": sha} if sha else None}
    brain["/root"] = {"name": "home", "build": {"commit": base}, "roots": [root("one", base), root("two", base)]}
    deploy("hub-brain hub-app", DAYTIME - 8 * 86400)
    S = lambda i, title, agent, card, **k: {"id": i, "title": title, "agent": agent, "card": card, "time": {"updated": 1}, **k}
    integ = S("ses_int", "Release integrator", "lead", {})

    fix = branch("fix/icon", "branch/icon.ts")
    new = branch("feat/think", "root/think.rs")
    lost = branch("feat/lost", "root/lost.rs")
    branch("feat/busy", "root/busy.rs")
    branch("fix/ancient", "root/ancient.rs", at=DAYTIME - 6 * 86400)
    branch("backup/x", "root/x.rs")
    brain["/session"] = [integ, S("ses_a", "Fix: the icon", "fix", {"headline": "done on fix/icon", "status": "done"}), S("ses_b", "Think level lead", "lead", {"headline": f"tested, {new[:8]}", "status": "blocked", "ask": ["Put it live? I suggest yes."]}), S("ses_c", "Busy", "build", {"headline": "feat/busy", "status": "working"}), S("ses_rev", "Review", "review", {"headline": "read feat/lost"})]

    # ── what is in the plan ──
    v, items = scan()
    check("finished work is found, unfinished, old and backup branches are not", set(items) == {"fix/icon", "feat/think", "feat/lost"}, set(items))
    check("a repair goes now, and its title is what its commit says it does", (items["fix/icon"]["group"], items["fix/icon"]["title"]) == ("now", "Work on fix/icon"), items["fix/icon"])
    run("title", "fix/icon", "The icon")
    run("title", "feat/lost", "Lost, named only")
    _, items = scan()
    check("a title in the owner's words wins, and puts nothing in the plan", (items["fix/icon"]["title"], items["feat/lost"]["title"], items["feat/lost"]["group"]) == ("The icon", "Lost, named only", "found"), items["feat/lost"])
    check("new work with an open question waits for the owner's yes", (items["feat/think"]["group"], items["feat/think"]["waits"]) == ("yes", "Put it live? I suggest yes."), items["feat/think"])
    check("finished work nobody passed on is said, not queued", items["feat/lost"]["group"] == "found", items["feat/lost"])
    check("the integrator is woken for the repair, and for nothing else", len(posts) == 1 and posts[0][0] == "ses_int" and "fix/icon" in posts[0][1] and "feat/" not in posts[0][1], posts)
    scan()
    check("told once", len(posts) == 1, posts)
    clock[0] += 5 * 86400
    _, items = scan()
    check("noticed work stays in the plan, however old", set(items) == {"fix/icon", "feat/think", "feat/lost"}, set(items))
    clock[0] -= 5 * 86400

    # ── a pause of a session is not a pause of what was begun after it ──
    lead = S("ses_lead", "Machines", "lead", {"headline": f"its fix says: done on fix/icon {fix[:8]}", "status": "done"})
    kid = S("ses_kid", "The icon's fix", "fix", {"headline": "done on fix/icon", "status": "done"}, parentID="ses_lead")
    usual = brain["/session"]
    brain["/session"] = [lead, kid, *[s for s in usual if s["id"] != "ses_a"]]

    def pause(who, at):
        with open(f"{data}/holds.json", "w") as f:
            json.dump({"holds": [{"id": who, "at": int(at * 1000), "reason": "pause this: the other thing"}]}, f)
        return scan()[1]["fix/icon"]

    began = DAYTIME - 3600
    i = pause("ses_lead", began - 86400)
    check("a lead's card that repeats its sub-session: the work is the sub-session's", i["session"] == "ses_kid", i)
    check("a pause from before the work began does not stop it, and its words are not its reason", i["group"] == "now" and "pause this" not in i["waits"], i)
    check("…the one who ships it is told of the pause", "pause this" in i.get("beside", ""), i)
    i = pause("ses_lead", began + 60)
    check("a pause given after it began stops it, also from the lead above", (i["group"], i["waits"]) == ("hold", "stopped: pause this: the other thing"), i)
    check("…and from the session itself", pause("ses_kid", began + 60)["group"] == "hold")
    check("another session's pause does not", pause("ses_b", began + 60)["group"] == "now")
    os.remove(f"{data}/holds.json")
    brain["/session"] = usual
    posts.clear()
    with open(f"{data}/release-plan/records.json") as f:
        r = json.load(f)
    with open(f"{data}/release-plan/records.json", "w") as f:
        json.dump({**r, "told": {"fix/icon": f"{fix} now"}}, f)

    # ── why a check has not started, and what the machine has left ──
    def look(*a, **k):
        clock[0] += 60
        box(*a, **k)
        v, items = scan()
        return v["machine"], items["fix/icon"].get("held"), items["fix/icon"]["waits"], v
    look(80)
    m, why, words, v = look(80)
    check("room and nobody ahead: next in line", (m["free"], m["test"], m["running"], why) == (80, 30, False, "next") and "integrator" not in words, (m, why, words))
    m, why, words, v = look(12, holder=5, waiting=2)
    check("a busy machine while a check runs: the check is what holds it", (m["free"], why) == (12, "queue") and "CPU" not in words, (m, why, words))
    m, why, words, v = look(12)
    told = v["brief"].split("NOT SHIPPED YET")[1]
    check("a busy machine and nobody ahead: nothing holds it, a check waits for no CPU", (m["free"], why) == (12, "next") and "CPU" not in words + told and "nothing blocks it" in told, (m, why, words))
    check("…and for no memory", look(70, mem=3)[1] == "next")
    check("between two checks the one that waits goes first", look(70, waiting=1)[1] == "queue")
    m, why, words, v = look(70, holder=5, waiting=2)
    check("another check runs: so many wait", (m["running"], m["waiting"], why) == (True, 2, "queue"), (m, why))
    check("the plan as text has the numbers and the reason", all(x in v["brief"] for x in ("CPU free now: 70 %", "check run started now: 40 %", "Waiting in line: 2", "held because: another check run is going", "The icon")), v["brief"])
    cores, spent = os.cpu_count() or 1, 0
    for i in range(13):
        spent += int(60e6 * cores * (0.1 if i % 4 == 0 else 0.5))
        m = look(70, holder=5, spent=spent)[0]
    check("what a run takes is measured while it runs", m["test"] == 50, m)
    m = look(70, holder=6, spent=spent * 9)[0]
    check("the first look at another run measures nothing", m["test"] == 50, m)
    os.rename(f"{proc}/stat", f"{proc}/stat.off")
    clock[0] += 60
    v, items = scan()
    check("a machine that cannot be read is not guessed", v["machine"] is None and items["fix/icon"]["held"] == "next", v["machine"])
    os.rename(f"{proc}/stat.off", f"{proc}/stat")
    look(80)
    check("a lock on another disk with the same number is not the heavy one", look(80, other=True)[0]["running"] is False)

    # ── the line of heavy jobs, from real ones: heavy.sh with a lock of its own and no systemd ──
    if shutil.which("flock") and os.path.exists("/proc/locks"):
        rig = f"{t}/rig"
        os.makedirs(f"{rig}/bin")
        with open(f"{HERE}/heavy.sh") as f:
            own = f.read().replace("app-heavy.slice", "app-plan-test.slice").replace("ygg-heavy.scope", "plan-test.scope")
        for name, text in (("heavy.sh", own), ("bin/systemctl", '#!/bin/sh\ncase "$*" in *is-active*) exit 1;; esac\n'),
                           ("bin/systemd-run", '#!/bin/sh\nwhile :; do case $1 in -p) shift 2;; -*) shift;; *) break;; esac; done\nexec "$@"\n')):
            with open(f"{rig}/{name}", "w") as f:
                f.write(text)
            os.chmod(f"{rig}/{name}", 0o755)
        env = {**{k: v for k, v in os.environ.items() if not k.startswith("YGG_HEAVY")}, "XDG_RUNTIME_DIR": runtime, "PATH": f"{rig}/bin:{os.environ['PATH']}", "YGG_JOB_SESSION": "none"}
        job = 'date +%H:%M >"$0.on"; while [ ! -e "$0.end" ]; do sleep 0.05; done'  # runs until it is told to end
        jobs_ = {}

        def until(what, ok):
            for _ in range(600):
                if ok():
                    return
                time.sleep(0.05)
            sys.exit(f"the rig of heavy jobs: {what} did not come")

        def waits_(pid):
            """Does a `flock` of this job stand still in /proc/locks?"""
            with open("/proc/locks") as f:
                rows = re.findall(r"-> FLOCK +\S+ +\S+ +(\d+)", f.read())
            return any(str(pid) in (x, (subprocess.run(["ps", "-o", "ppid=", "-p", x], capture_output=True, text=True).stdout.strip())) for x in rows)

        def start(name, *how, own=False):
            cmd = how if how and how[0] == "flock" else [f"{rig}/heavy.sh", *how, "-n", name, "--"]
            jobs_[name] = p = subprocess.Popen([*cmd, "bash", "-c", job, f"{rig}/{name}"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=own)
            until(f"{name} in its place", lambda: os.path.exists(f"{rig}/{name}.on") or waits_(p.pid))

        def end(name):
            open(f"{rig}/{name}.end", "w").close()
            jobs_.pop(name).wait(30)

        def real():
            clock[0] += 60
            m = scan(RELEASE_PLAN_PROC="/proc")[0]["machine"]
            return m["running"], m["since"], m["waiting"]

        def on(name):
            with open(f"{rig}/{name}.on") as f:
                return f.read().strip()

        try:
            check("no heavy job: nothing runs, nothing waits", real() == (False, "", 0))
            start("one")
            got = real()
            check("one runs: nobody waits", got == (True, on("one"), 0), got)
            start("two")
            got = real()
            check("one more waits: it is the head of the line and is counted once", got == (True, on("one"), 1), got)
            start("three")
            start("four")
            got = real()
            check("three wait, two of them behind the head of the line", got == (True, on("one"), 3), got)
            start("first", "-f")
            got = real()
            check("…and one that goes first", got == (True, on("one"), 4), got)
            start("older", "flock", f"{runtime}/ygg-heavy.lock")
            got = real()
            check("…and one that knows only the lock, as older copies do", got == (True, on("one"), 5), got)
            jobs_["four"].kill()
            jobs_.pop("four").wait()
            got = real()
            check("one that was killed while it waited does not wait", got == (True, on("one"), 4), got)
            with open(f"{runtime}/ygg-heavy.lock.by", "w") as f:
                f.write("one, wrapper pid 1, since 99:99:99, from long ago\n")  # not the minute the next one starts in
            end("one")
            until("the one that goes first", lambda: os.path.exists(f"{rig}/first.on"))
            until("the head back in its place", lambda: waits_(jobs_["two"].pid))
            got = real()
            check("the next one runs: its time, and the others still wait", got == (True, on("first"), 3), got)
            for name in ("first", "older", "two", "three"):
                open(f"{rig}/{name}.end", "w").close()
            for p in jobs_.values():
                p.wait(60)
            jobs_.clear()
            check("all are done: nothing runs, nothing waits", real() == (False, "", 0))

            def order(front):
                """One runs, two wait, the last of them the integrator's own. Its own is stopped and queued again, with -f or
                as before. Who runs after the first?"""
                for f in os.listdir(rig):
                    if f.endswith((".on", ".end")):
                        os.remove(f"{rig}/{f}")
                start("runs")
                start("theirs")
                start("mine", own=True)
                os.killpg(jobs_["mine"].pid, signal.SIGKILL)  # the whole job, as stopping its unit does
                jobs_.pop("mine").wait()
                start("mine", *(["-f"] if front else []), own=True)
                end("runs")
                until("the next job", lambda: any(os.path.exists(f"{rig}/{n}.on") for n in ("theirs", "mine")))
                first = [n for n in ("theirs", "mine") if os.path.exists(f"{rig}/{n}.on")]
                for n in jobs_:
                    open(f"{rig}/{n}.end", "w").close()
                for p in jobs_.values():
                    p.wait(60)
                jobs_.clear()
                return first

            check("real jobs: one's own job, stopped and queued again with -f, runs next after the running one", order(True) == ["mine"])
            check("…queued again without it, the other session's goes first, as it did", order(False) == ["theirs"])
        finally:
            for name, p in jobs_.items():
                open(f"{rig}/{name}.end", "w").close()
                p.terminate()
    look(80)
    look(80)
    clock[0] = DAYTIME

    # ── the checks ──
    mid = merge("fix/icon", "the icon is black and white")
    summary = f"{t}/summary"

    def gates(text):
        with open(summary, "w") as f:
            f.write(text)
        os.utime(summary, (clock[0], clock[0]))

    no = run("may-ship", mid, ok=False)
    check("no checks: refused, with the way to register them", no.returncode and "have not started" in no.stderr and "release-plan.py train" in no.stderr, no)
    gates("head x 10:00:00\nok  cargo 1  943 passed 10:01:00\n")
    run("train", mid, summary)
    v, items = scan()
    check("running checks, and a piece nobody put first says so", items["fix/icon"]["checks"] == {"state": "running", "line": "1 green so far", "first": None}, items["fix/icon"])
    check("…are no pass", "1 green so far" in run("may-ship", mid, ok=False).stderr)
    gates("ok  cargo 1  943 passed 10:01:00\nRED tree-e2e 2 rc=1 ok=231 fail=1 FAIL x 10:02:00\nGATES DONE red=1 10:03:00\n")
    v, items = scan()
    check("a red check is named, and the moment is Refused", items["fix/icon"]["checks"]["state"] == "red" and v["moments"][0] == {"kind": "refused", "title": "The icon", "line": "tree-e2e 2 · not being tried again yet"}, v["moments"])
    check("a red check never ships", run("may-ship", mid, ok=False).returncode == 1)
    choose(fix_icon="now")
    check("…whatever was chosen", run("may-ship", mid, ok=False).returncode == 1)
    run("check", mid, "tree-e2e 2", "repeating", "the port was taken")
    v, items = scan()
    check("tried again: the line says so", (items["fix/icon"]["checks"]["state"], v["moments"][0]["line"]) == ("repeating", "tree-e2e 2: the port was taken · being tried again"), v["moments"])
    check("…and it still does not ship", run("may-ship", mid, ok=False).returncode == 1)
    run("check", mid, "tree-e2e 2", "green")
    v, items = scan()
    check("green: Allowed", items["fix/icon"]["checks"]["state"] == "green" and v["moments"][0]["kind"] == "allowed", v["moments"])
    check("green ships", run("may-ship", mid, ok=False).returncode == 0)
    gates("RED cargo 1 rc=1 x 10:01:00\nok  cargo 1  943 passed 10:05:00\nGATES DONE red=1 10:06:00\n")
    check("the same check green later in the file clears it", run("may-ship", mid, ok=False).returncode == 0)
    gates("RED cargo 1 rc=1 x 10:01:00\nok  cargo 10  943 passed 10:05:00\nGATES DONE red=1 10:06:00\n")
    check("…another check's green does not", run("may-ship", mid, ok=False).returncode == 1)
    gates("RED: brain build 10:01:00\nGATES DONE (stopped) 10:01:00\n")
    check("a gate that stopped is red", "brain build" in run("may-ship", mid, ok=False).stderr)
    gates("ok  cargo 1 10:01:00\n")
    clock[0] += 4 * 3600
    check("a gate that went silent is not green", "stopped before the end" in run("may-ship", mid, ok=False).stderr)
    clock[0] -= 4 * 3600
    gates("ok  cargo 1 10:01:00\nGATES DONE red=0 10:06:00\n")

    # ── hold ──
    choose(fix_icon="hold")
    n = len(posts)
    v, items = scan()
    check("hold: the line stays back, the integrator hears it once", items["fix/icon"]["group"] == "hold" and len(posts) == n + 1 and "take it out" in posts[-1][1], posts[n:])
    held = run("may-ship", mid, ok=False)
    check("hold: the deploy refuses a commit that has it, all green or not", held.returncode == 1 and "on hold" in held.stderr, held)
    choose()
    check("let go: it ships", run("may-ship", mid, ok=False).returncode == 0)

    # ── it ships; the roots ──
    rid = deploy("hub-brain hub-app", clock[0] - 60)
    with open(f"{art}/release-{rid}.md", "w") as f:
        f.write(f"# Release {rid}\n\n## What changes\n**The icon has no colours (R1228-4).** It was a triangle.\n\n**Second.** x\n\n## More\n**not this**\n")
    v, items = scan()
    s = v["shipped"][0]
    check("live work leaves the list and stands under shipped, in the note's words", "fix/icon" not in items and s["what"] == ["The icon has no colours", "Second"] and s["note"] == f"release-{rid}.html", s)
    check("each root: its version and what is missing", [(r["state"], r["missing"]) for r in v["roots"]] == [("same", []), ("behind", s["what"]), ("behind", s["what"])] and s["where"] == "home and 0 of 2 joined roots", v["roots"])
    check("a commit that ran here may always run again", run("may-ship", base, ok=False).returncode == 0)
    brain["/root"]["roots"] = [root("one", git("rev-parse", "tree-next")), root("two", None, up=False)]
    v, _ = scan()
    check("one missed answer is not off yet", v["roots"][2]["state"] == "behind", v["roots"][2])
    clock[0] += 240
    v, _ = scan()
    off = v["roots"][2]
    check("a root that is off keeps its version and what it misses", (off["state"], off["version"], off["missing"]) == ("off", base[:8], s["what"]), off)
    check("the moment: a root is off", {"kind": "off", "title": "Two", "line": "its update waits · it is missing: The icon has no colours; Second"} in v["moments"], v["moments"])

    # ── the night ──
    run("add", "feat/lost", "--title", "Lost and found", "--kind", "repair")
    v, items = scan()
    check("a repair goes when it is green: it is not counted for the night", (items["feat/lost"]["group"], v["night"]["line"]) == ("now", "nothing waits for tonight"), v["night"])
    run("add", "feat/lost", "--title", "Lost and found", "--kind", "batch")
    n = len(posts)
    v, items = scan()
    check("added: it goes with tonight's batch, by day nobody is woken", items["feat/lost"]["group"] == "tonight" and v["night"]["line"] == "1 piece · starts at 23:00" and len(posts) == n, v["night"])
    integ["archived"] = True
    check("no integrator is open: the page says so", "no integrator session is open" in scan()[0]["night"]["line"])
    del integ["archived"]
    clock[0] = DAYTIME + 8 * 3600 + 60
    deaf.append(1)
    scan()
    deaf.clear()
    v, _ = scan()
    text = posts[-1][1]
    check("the night's batch is handed over once, also when the first try did not get through", len(posts) == n + 1 and "Lost and found" in text and "Two (off)" in text and "feat/think" not in text, posts[n:])
    check("the page says when", v["night"]["state"] == "handed" and v["night"]["line"] == "handed over at 23:01 · 0 of 1 live", v["night"])
    clock[0] = DAYTIME + 17 * 3600
    v, _ = scan()
    check("in the morning what did not ship says why", v["night"]["late"] == ["Lost and found: goes with tonight’s batch, then its checks start"] and len(posts) == n + 1, v["night"])
    run("drop", "feat/lost", "an experiment")
    check("dropped is gone", "feat/lost" not in scan()[1])

    # ── the integrator hears of a commit once ──
    again = branch("fix/again", "root/again.rs")
    usual = brain["/session"]

    def news():
        """What the integrator hears from one more scan."""
        n = len(posts)
        scan()
        return [words for _, words in posts[n:]]

    fixer = S("ses_f", "Fix: again", "fix", {"headline": "done on fix/again", "status": "done"})
    brain["/session"] = [*usual, fixer]
    heard = news()
    check("a new repair is told", len(heard) == 1 and "fix/again" in heard[0], heard)
    fixer["card"]["status"] = "working"
    check("its session is at work again: the line is away", "fix/again" not in scan()[1])
    fixer["card"]["status"] = "done"
    heard = news()
    check("…and back with the same commit it is not told again", not heard, heard)
    with open(f"{data}/holds.json", "w") as f:
        json.dump({"holds": [{"id": "ses_f", "at": int(clock[0] * 1000), "reason": "pause this"}]}, f)
    heard = news()
    check("its session is put on hold after that: told", len(heard) == 1 and "take it out" in heard[0] and "fix/again" in heard[0], heard)
    os.remove(f"{data}/holds.json")
    heard = news()
    check("…and that it may go again", len(heard) == 1 and "Ready now" in heard[0], heard)
    git("checkout", "-q", "fix/again")
    more = commit("root/again.rs", "a second commit", at=clock[0] - 3600)
    git("checkout", "-q", "tree-next")
    run("train", more, f"{t}/not-begun")
    heard = news()
    check("a commit in a train that is registered is no news", not heard, heard)
    choose(fix_again="hold")
    heard = news()
    check("…a hold on it is", len(heard) == 1 and "take it out" in heard[0], heard)
    choose()
    heard = news()
    check("…and letting it go", len(heard) == 1 and "Ready now" in heard[0], heard)
    git("checkout", "-q", "fix/again")
    commit("root/again.rs", "a third commit", at=clock[0] - 3600)
    git("checkout", "-q", "tree-next")
    heard = news()
    check("a commit the train does not have is told", len(heard) == 1, heard)
    git("branch", "fix/begun", "fix/again")
    heard, items = news(), scan()[1]
    check("a branch just begun from another has no work of its own: not told, not in the list", not heard and "fix/begun" not in items and "fix/again" in items, heard)
    git("checkout", "-q", "fix/begun")
    commit("root/begun.rs", "its own commit", at=clock[0] - 3600)
    git("checkout", "-q", "tree-next")
    heard = news()
    check("…its first commit is told, by its own title", len(heard) == 1 and "Its own commit: fix/begun" in heard[0], heard)
    git("checkout", "-q", "--detach", "fix/begun")
    loose = commit("root/loose.rs", "made on no branch", at=clock[0] - 3600)
    git("branch", "fix/loose")
    git("checkout", "-q", "tree-next")
    git("branch", "release-x", loose)
    heard = news()
    check("work made before its branch is told, also when a train has it since", len(heard) == 1 and "fix/loose" in heard[0], heard)
    fixer["card"].update(headline="done on fix/ask", ask=["Shall we also do another thing? I suggest yes."])
    branch("fix/ask", "root/ask.rs")
    heard, i = news(), scan()[1]["fix/ask"]
    check("a repair does not wait for a question of its session: the one who ships it reads the question", i["group"] == "now" and len(heard) == 1 and "Shall we also do another thing?" in heard[0], (i, heard))
    run("add", "fix/ask", "--ask", "Ship it? I suggest yes.")
    check("…it does when the question was put on it", scan()[1]["fix/ask"]["group"] == "yes")
    for name in ("fix/again", "fix/begun", "fix/loose", "fix/ask"):
        run("drop", name, "a test")
    brain["/session"] = usual

    # ── run everything now ──
    clock[0] = DAYTIME + 86400
    branch("fix/one", "root/one.rs", at=clock[0] - 60)
    branch("feat/two", "root/two.rs")
    run("add", "feat/two", "--title", "Two")
    v, items = scan()
    check("by day: a fresh repair settles first, a batch waits, and there is no run", v["run"] is None and items["feat/two"]["group"] == "tonight" and "fix/one" not in posts[-1][1], posts[-1])

    def tap(at, off=False, **c):
        choose(**c)
        with open(f"{data}/release-plan/run.json", "w") as f:
            json.dump({"at": at, "items": [{"id": "fix/one", "title": "One"}, {"id": "feat/two", "title": "Two"}], "was": {}, **({"off": at + 1} if off else {})}, f)

    n, tapped = len(posts), int(clock[0] * 1000)
    tap(tapped, fix_one="now", feat_two="now")
    deaf.append(1)
    v, _ = scan()
    check("not handed over while the integrator does not answer", v["run"]["handed"] is False and v["run"]["state"] == "line", v["run"])
    deaf.clear()
    v, _ = scan()
    text = posts[-1][1]
    check("the tap hands all of it over at once, in one message, with the way to the front of the line", len(posts) == n + 1 and all(x in text for x in ("run everything now", "fix/one", "feat/two", "heavy.sh -f", "BEFORE the checks start", "A red check still ships nothing")) and v["run"]["handed"], posts[n:])
    scan()
    check("…once", len(posts) == n + 1, posts[n:])
    merge("fix/one", "one")
    both = merge("feat/two", "two")
    late = f"{t}/not-there-yet"
    run("train", both, late)
    v, items = scan()
    check("registered before it began: in line, not red", (v["run"]["state"], items["feat/two"]["checks"]["line"], items["feat/two"]["checks"]["state"]) == ("line", "its checks are in line", "none"), items["feat/two"])
    check("…and it ships nothing", run("may-ship", both, ok=False).returncode == 1)

    def late_gates(text):
        with open(late, "w") as f:
            f.write(text)
        os.utime(late, (clock[0], clock[0]))

    late_gates("head x 14:59:00\n")
    check("begun, nothing green yet: still in line", scan()[0]["run"]["state"] == "line")
    late_gates("head x 14:59:00\nok  cargo 1 15:00:00\nok  node 1 15:01:00\n")
    v, _ = scan()
    check("the checks run: how many are done", (v["run"]["state"], v["run"]["done"], [x["step"] for x in v["run"]["items"]]) == ("testing", 2, ["testing", "testing"]), v["run"])
    late_gates("head x 14:59:00\nok  cargo 1 15:00:00\nRED node 1 rc=1 15:01:00\n")
    check("a red check shows on the run", scan()[0]["run"]["state"] == "red")
    run("check", both, "node 1", "repeating", "two tests met on one port")
    v, _ = scan()
    check("…tried again, it is testing, not lost", (v["run"]["state"], [x["step"] for x in v["run"]["items"]]) == ("testing", ["testing", "testing"]), v["run"])
    check("…and still ships nothing", run("may-ship", both, ok=False).returncode == 1)
    run("check", both, "node 1", "red", "red again")
    check("…red again, it is red", scan()[0]["run"]["state"] == "red")
    run("check", both, "node 1", "green", "alone it passes")
    late_gates("head x 23:10:00\nok  cargo 1 23:50:00\nok  node 1 23:55:00\nok  tree 1 00:20:00\nGATES DONE red=0 00:20:00\n")
    v, _ = scan()
    check("green, and how long the checks took is known from now on, over midnight too", (v["run"]["state"], v["took"]) == ("green", {"minutes": 70, "checks": 3}), (v["run"], v["took"]))
    check("the plan as text says how far each piece is", "RUN EVERYTHING NOW" in v["brief"] and "Two: checks green, goes live next" in v["brief"], v["brief"])
    deploy("hub-brain hub-app", clock[0])
    v, _ = scan()
    check("live: the page still says so for an hour", (v["run"]["state"], bool(v["run"]["ended"])) == ("live", True), v["run"])
    clock[0] += 3700
    check("…then it is over", scan()[0]["run"] is None)
    # taken back
    clock[0] += 60
    branch("feat/three", "root/three.rs")
    run("add", "feat/three")
    tap(int(clock[0] * 1000), feat_three="now")
    with open(f"{data}/release-plan/run.json") as f:
        r = json.load(f)
    r["items"] = [{"id": "feat/three", "title": "Three"}]
    with open(f"{data}/release-plan/run.json", "w") as f:
        json.dump(r, f)
    n = len(posts)
    scan()
    r["off"] = r["at"] + 5
    with open(f"{data}/release-plan/run.json", "w") as f:
        json.dump(r, f)
    choose()
    v, items = scan()
    scan()
    check("taken back: the integrator hears it once, the piece waits for the night again", len(posts) == n + 2 and "took" in posts[-1][1] and v["run"] is None and items["feat/three"]["group"] == "tonight", posts[n:])
    run("drop", "feat/three", "a test")

    # ── a turn that ended is not the end of the work ──
    usual, was = brain["/session"], clock[0]
    ago = lambda s: {"updated": 1, "created": int((clock[0] - s) * 1000)}

    def jobs(*rows):
        """What the brain has on record: (session, unit, seen so many seconds ago, ended?)."""
        book = {f"{i} {unit}": {"session": i, "unit": unit, "since": 1, "seen": int((clock[0] - s) * 1000), **({"ended": int((clock[0] - s) * 1000)} if over else {})} for i, unit, s, over in rows}
        with open(f"{data}/jobs.json", "w") as f:
            json.dump(book, f)

    def early(name="fix/early"):
        """Is the branch in the plan, and what does the integrator hear?"""
        n = len(posts)
        items = scan()[1]
        return name in items, [words for _, words in posts[n:]]

    early_sha = branch("fix/early", "root/early.rs")
    boss = S("ses_boss", "Early lead", "lead", {"headline": "fix/early is built", "status": "stalled"}, time=ago(7200))
    probe = S("ses_probe", "Fix: does it hold", "fix", {"headline": "probed fix/early and feat/early", "status": "stalled"}, parentID="ses_boss", time=ago(1800))
    reader = S("ses_reader", "Review", "review", {}, parentID="ses_boss", time=ago(1800))
    brain["/session"] = [probe, reader, boss, *usual]
    brain["/session/status"] = {"ses_boss": {"type": "busy"}}
    got = early()
    check("a sub-session that began after the last commit did not build it: while its lead is at work, nothing is told", got == (False, []), got)
    brain["/session/status"] = {"ses_reader": {"type": "busy"}}
    got = early()
    check("the lead's turn is over, a sub-session still works: nothing is told", got == (False, []), got)
    brain["/session/status"] = {}
    jobs(("ses_boss", "gate9.service", 20, False))
    got = early()
    check("…it waits for its own job: nothing is told", got == (False, []), got)
    jobs(("ses_boss", "gate9.service", 90, True))
    got = early()
    check("…the job has just ended, its result is not read yet: nothing is told", got == (False, []), got)
    jobs(("ses_reader", "tests.service", 20, False))
    got = early()
    check("…a sub-session waits for its job: nothing is told", got == (False, []), got)
    jobs()
    there, heard = early()
    check("all of them are done: told, once", there and len(heard) == 1 and "fix/early" in heard[0] and early() == (True, []), heard)
    branch("fix/other", "root/other.rs")
    other = S("ses_other", "Fix: another thing", "fix", {"headline": "at fix/other", "status": "working"}, parentID="ses_boss", time=ago(1800))
    brain["/session"] = [other, *brain["/session"]]
    check("a sub-session on another branch does not keep it back", early()[0])
    brain["/session"].remove(other)
    run("drop", "fix/other", "a test")
    jobs(("ses_boss", "gate9.service", 3600, False), ("ses_boss", "gate8.service", 3600, True), ("ses_else", "x.service", 5, False))
    check("nor a job that is long over, nor another session's", early()[0])
    ships = S("ses_ships", "Release train", "lead", {"headline": "fix/early is in the next train", "status": "stalled"}, time=ago(9000))
    brain["/session"] = [ships, *brain["/session"]]
    run("integrator", "ses_ships")
    jobs(("ses_ships", "gates.service", 5, False))
    i = scan()[1].get("fix/early", {})
    check("the integrator's card names what it merges: its checks keep nothing back", i.get("session") == "ses_boss", i)
    run("integrator", "ses_int")
    brain["/session"].remove(ships)
    jobs(("ses_boss", "next.service", 5, False))
    run("train", early_sha, f"{t}/not-begun-either")
    check("in a registered train it was handed over: the next job of its session does not take it out", early()[0])
    run("drop", "fix/early", "a test")
    # a sub-session that was there before the last commit, on a branch its lead began
    clock[0] += 60
    branch("fix/joined", "root/joined.rs", at=clock[0] - 6000)
    git("checkout", "-q", "fix/joined")
    commit("root/joined.rs", "the lead goes on", at=clock[0] - 1200)
    git("checkout", "-q", "tree-next")
    boss["card"]["headline"] = probe["card"]["headline"] = "fix/joined"
    jobs(("ses_boss", "gate10.service", 5, False))
    got = early("fix/joined")
    check("a sub-session joined the branch of its lead: the lead's job counts", got == (False, []), got)
    jobs()
    there, heard = early("fix/joined")
    check("…and when that is over it is told", there and len(heard) == 1, heard)
    run("drop", "fix/joined", "a test")
    # new work
    branch("feat/early", "root/early2.rs")
    boss["card"]["headline"], probe["card"]["headline"] = "its parts are ready", "probed feat/early"
    jobs(("ses_boss", "gate11.service", 5, False))
    got = early("feat/early")
    check("the lead's card does not name the branch: it is still the lead's", got == (False, []), got)
    jobs()
    i = scan()[1].get("feat/early", {})
    check("new work is no repair because a fix session has tested it", (i.get("kind"), i.get("group"), i.get("session")) == ("batch", "found", "ses_boss"), i)
    probe["time"] = boss["time"]
    i = scan()[1].get("feat/early", {})
    check("…nor because one has built it", (i.get("kind"), i.get("session")) == ("batch", "ses_probe"), i)
    probe["time"] = ago(1800)
    # a lead always has some job: the night names what waits
    clock[0] = DAYTIME + 86400 + 8 * 3600 + 60
    jobs(("ses_boss", "gate12.service", 5, False))
    there, heard = early("feat/early")
    check("at night the integrator hears what only waits, and why, outside the batch", not there and len(heard) == 1 and "Nothing is in the batch" in heard[0] and "feat/early at " in heard[0].split("Not handed over")[-1] and "waits for its own job gate12" in heard[0], heard)
    run("add", "feat/early", "--kind", "batch")
    i = scan()[1].get("feat/early", {})
    check("put in the plan by hand while it waits: being built, not in the batch", (i.get("group"), i.get("waits")) == ("building", "its session waits for its own job gate12"), i)
    clock[0] += 4 * 86400
    jobs(("ses_boss", "gate13.service", 5, False))
    scan()
    jobs()
    check("however long it waited, it comes", scan()[1]["feat/early"]["group"] == "tonight")
    run("drop", "feat/early", "a test")
    brain["/session"], clock[0] = usual, was

    # ── the owner's own “now” on one piece: its checks go first ──
    clock[0] = DAYTIME + 20 * 86400
    usual = brain["/session"]
    jobs()
    keys = {}

    def key(name, choice, run=None, at=None):
        """The brain keeps one key of the owner's app: a tap on one piece, or (with `run`) what “run everything now” wrote."""
        if choice is None:
            keys.pop(name, None)
        else:
            keys[name] = {"choice": choice, "at": int((at or clock[0]) * 1000), **({"run": run} if run else {})}
        with open(f"{data}/release-plan/choices.json", "w") as f:
            json.dump(keys, f)

    def look(expect=None):
        """One look, a minute on: (what the integrator heard, the lines by name)."""
        clock[0] += 60
        n = len(posts)
        items = scan()[1]
        return [words for _, words in posts[n:]], items

    def brief():
        """MAIN's words as the last look left them, without another look."""
        with open(f"{data}/release-plan/view.json") as f:
            return json.load(f)["brief"]

    def tap_words(heard):
        return [w for w in heard if "tapped “now” in the app" in w]

    def about(words, name):
        """What the message says under one piece."""
        return words.split(f": {name} at ")[1].split("\n")[1] if f": {name} at " in words else ""

    scan()
    branch("fix/tap-a", "root/tap_a.rs", at=clock[0] - 30)
    key("fix/tap-a", None)
    heard, items = look()
    check("a repair just finished: the rule has it on now and waits for it to settle", items["fix/tap-a"]["group"] == "now" and not heard, heard)
    key("fix/tap-a", "now")
    tapped_at = keys["fix/tap-a"]["at"]
    heard, items = look()
    one = heard[0] if len(heard) == 1 else ""
    check("a tap on now where the rule had it already: told at the next look, without settling", "tapped “now” in the app" in one and "fix/tap-a" in one and "Ready now" not in one, heard)
    check("…not in a train yet: a train of its own, its checks at the front, nobody's job stopped", all(x in about(one, "fix/tap-a") for x in ("Not in a train yet", "a train of its own", "only if that costs it no time", "heavy.sh -f")) and "no job another session has waiting" in one and "nothing ships with a red check" in one and "no yes" in one, one)
    check("…the page is told: put first, when, and that the integrator knows", items["fix/tap-a"]["checks"].get("first") == {"at": tapped_at, "told": True} and items["fix/tap-a"]["waits"] == "you put it first: its checks are next", items["fix/tap-a"])
    check("…MAIN's words say it too", "the owner tapped now on it" in brief() and "the release lead has been told" in brief(), brief())
    heard = look()[0] + look()[0]
    clock[0] += 900
    heard += look()[0]
    check("…once, also when the repair has settled since", not heard, heard)

    # told before by the rule, then tapped; two taps in one look, in their order
    branch("fix/tap-b", "root/tap_b.rs", at=clock[0] - 3600)
    branch("feat/tap-c", "root/tap_c.rs", at=clock[0] - 3600)
    run("add", "feat/tap-c")
    heard, items = look()
    check("a settled repair is told by the rule, a batch piece waits", len(heard) == 1 and "fix/tap-b" in heard[0] and "Ready now" in heard[0] and items["feat/tap-c"]["group"] == "tonight", heard)
    key("feat/tap-c", "now", at=clock[0] + 1)
    key("fix/tap-b", "now", at=clock[0] + 2)
    deaf.append(1)
    heard, items = look()
    deaf.clear()
    check("not heard while the integrator does not answer: the page says so", not heard and items["fix/tap-b"]["checks"].get("first", {}).get("told") is False, items["fix/tap-b"])
    check("…and MAIN's words", "has not been told yet" in brief())
    posts.clear()
    heard, items = look()
    one = (tap_words(heard) or [""])[0]
    check("then both in one message, in the order of the taps, also the one it was told before", len(tap_words(heard)) <= 1 and "1. Two" not in one and one.find("feat/tap-c at ") < one.find("fix/tap-b at ") and one.find("feat/tap-c at ") > 0 and "fix/tap-b at " in one, heard)
    check("…with the one put first earlier ahead of them", "all that have no check green yet: fix/tap-a, then feat/tap-c, then fix/tap-b" in one and "no order between them" in one, one)
    check("…and nothing told twice", not look()[0] and not look()[0])
    # the same key again writes nothing new; a new tap is a new time
    key("fix/tap-a", "now")
    heard = look()[0]
    check("a second tap of his is handed over again, once", len(tap_words(heard)) == 1 and "fix/tap-a" in heard[0] and not look()[0], heard)

    # ── taken back ──
    key("fix/tap-a", None)
    heard, items = look()
    check("undo before its checks began: heard once, it still ships by the rule", len(heard) == 1 and "took “now” back" in heard[0] and "fix/tap-a" in heard[0] and "still ships when green" in heard[0] and items["fix/tap-a"]["checks"].get("first") is None and not look()[0], heard)
    key("feat/tap-c", "tonight")
    heard = look()[0]
    check("tonight instead: heard once, with where it goes", len(heard) == 1 and "took “now” back" in heard[0] and "goes with tonight's batch" in heard[0] and not look()[0], heard)
    key("fix/tap-b", "hold")
    deaf.append(1)
    look()
    deaf.clear()
    heard = look()[0]
    check("on hold instead: one message that says both, also after a try that did not get through", len(heard) == 1 and "took “now” back" in heard[0] and "take it out" in heard[0] and "Put on hold" not in heard[0] and not look()[0], heard)
    key("feat/tap-c", "now")
    key("feat/tap-c", None)
    heard = look()[0]
    check("tapped and taken back between two looks: nothing to hear", not heard, heard)

    # ── what a tap never does ──
    run("add", "feat/tap-c", "--ask", "Put it live? I suggest yes.")
    key("feat/tap-c", "now")
    heard, items = look()
    check("work that waits for a yes: a tap is no yes, nobody is told to start it", items["feat/tap-c"]["group"] == "yes" and not heard and "that is not a yes" in brief(), (heard, items["feat/tap-c"]))
    run("add", "feat/tap-c", "--no-ask")
    heard = look()[0]
    check("…after the yes it goes first", len(tap_words(heard)) == 1 and "feat/tap-c" in heard[0] and not look()[0], heard)
    branch("fix/tap-d", "root/tap_d.rs", at=clock[0] - 30)
    run("add", "fix/tap-d")
    worker = S("ses_tap", "Fix: d", "fix", {"headline": "at fix/tap-d", "status": "working"})
    brain["/session"] = [worker, *usual]
    key("fix/tap-d", "now")
    heard, items = look()
    check("unfinished work: a tap ships nothing and starts nothing", items["fix/tap-d"]["group"] == "building" and not heard and items["fix/tap-d"]["checks"].get("first", {}).get("told") is False, (heard, items["fix/tap-d"]))
    worker["card"]["status"] = "done"
    heard = look()[0]
    check("…finished, it goes first", len(tap_words(heard)) == 1 and "fix/tap-d" in heard[0] and not look()[0], heard)
    brain["/session"] = usual

    # ── the checks of a piece that is in a train ──
    for name in ("fix/tap-a", "fix/tap-b", "feat/tap-c", "fix/tap-d"):
        run("drop", name, "a test")
    keys.clear()
    branch("fix/tap-e", "root/tap_e.rs", at=clock[0] - 3600)
    look()
    train_e = merge("fix/tap-e", "e")
    sum_e = f"{t}/summary-e"
    run("train", train_e, sum_e)

    def gates_e(text):
        with open(sum_e, "w") as f:
            f.write(text)
        os.utime(sum_e, (clock[0], clock[0]))

    def again(gates):
        """He taps once more while the train is as `gates` says: what stands under the piece."""
        gates_e(gates)
        key("fix/tap-e", "now", at=clock[0] + 1)
        heard = tap_words(look()[0])
        return (about(heard[0], "fix/tap-e"), heard[0]) if len(heard) == 1 else ("", str(heard))

    step, words = again("head x 14:59:00\n")
    check("in a train whose checks wait: stop one's own waiting job and start it again with -f", all(x in step for x in (f"train {train_e[:8]}", "nobody else's", "heavy.sh -f", "nothing to start")), words)
    step, words = again("ok  cargo 1 15:00:00\n")
    check("its checks run: nothing to start", step.strip() == "Its checks run already: nothing to start." and "Stop no job" not in words, words)
    step, words = again("ok  cargo 1 15:00:00\nGATES DONE red=0 15:10:00\n")
    check("its checks are green: nothing to start", step.strip() == "Its checks are green: nothing to start.", words)
    step, words = again("RED cargo 1 rc=1 15:00:00\nGATES DONE red=1 15:10:00\n")
    check("a red check: the tap passes none", "the tap passes none" in step and run("may-ship", train_e, ok=False).returncode == 1, words)
    gates_e("ok  cargo 1 15:00:00\n")
    key("fix/tap-e", None)
    heard = look()[0]
    check("taken back while its checks run: they are finished, nothing to say", not heard, heard)
    key("fix/tap-e", "now", at=clock[0] + 1)
    look()
    key("fix/tap-e", "hold")
    heard = look()[0]
    check("…put on hold while they run: the one message of a hold", len(heard) == 1 and "Put on hold" in heard[0] and "took “now” back" not in heard[0], heard)
    run("drop", "fix/tap-e", "a test")
    keys.clear()

    # ── “run everything now” is no tap on a piece, and does not repeat one ──
    branch("fix/tap-f", "root/tap_f.rs", at=clock[0] - 3600)
    branch("feat/tap-g", "root/tap_g.rs", at=clock[0] - 3600)
    run("add", "feat/tap-g")
    look()
    key("fix/tap-f", "now")
    heard = look()[0]
    check("(he put one of two first)", len(tap_words(heard)) == 1, heard)
    mine, ran = keys["fix/tap-f"], int(clock[0] * 1000)
    key("fix/tap-f", "now", run=ran)
    key("feat/tap-g", "now", run=ran)
    heard, items = look()
    check("what “run everything now” wrote is no tap; the piece he had put first stays so", not tap_words(heard) and items["feat/tap-g"]["checks"].get("first") is None and items["fix/tap-f"]["checks"].get("first"), (heard, items))
    keys["fix/tap-f"] = mine
    key("feat/tap-g", None)
    heard = look()[0]
    check("…the run taken back puts his tap back: not heard a second time, nothing taken back", not tap_words(heard) and not any("took “now” back" in w for w in heard), heard)
    integ["archived"] = True
    key("feat/tap-g", "now")
    heard, items = look()
    check("no integrator is open: nobody is told, and the page says not told", not heard and items["feat/tap-g"]["checks"].get("first", {}).get("told") is False, items["feat/tap-g"])
    del integ["archived"]
    heard = look()[0]
    check("…one is open again: told", len(tap_words(heard)) == 1 and "feat/tap-g" in heard[0], heard)
    # a tap is used up when the piece is live, though the brain still keeps it
    merge("fix/tap-f", "f")
    deploy("hub-brain hub-app", clock[0])
    heard, items = look()
    git("checkout", "-q", "fix/tap-f")
    commit("root/tap_f.rs", "more on it", at=clock[0] - 3600)
    git("checkout", "-q", "tree-next")
    heard, items = look()
    check("live, then new work on the same branch: the old tap does not put it first", "fix/tap-f" in items and items["fix/tap-f"]["checks"].get("first") is None and not tap_words(heard), (heard, items.get("fix/tap-f")))
    key("fix/tap-f", "now", at=clock[0] + 1)
    heard = look()[0]
    check("…a new tap does", len(tap_words(heard)) == 1, heard)
    for name in ("fix/tap-f", "feat/tap-g"):
        run("drop", name, "a test")
    brain["/session"], clock[0] = usual, was

    # ── a sub-session hands over a commit: its lead has it tested and read before it passes it on ──
    usual, was = brain["/session"], clock[0]
    clock[0] += 60
    branch("fix/away", "root/away.rs", at=clock[0] - 9000)
    run("drop", "fix/away", "a test")
    chief = S("ses_chief", "Chief", "lead", {"headline": "fix/handed waits for its gate", "status": "stalled"}, time=ago(20000))
    maker = S("ses_maker", "Fix: handed", "fix", {"headline": "done on fix/handed", "status": "done"}, parentID="ses_chief", time=ago(9000))
    aside = S("ses_aside", "Second reader", "review", {}, parentID="ses_chief", time=ago(900))
    brain["/session"] = [maker, aside, chief, *usual]
    branch("fix/handed", "root/handed.rs")
    jobs(("ses_chief", "app-handed-gate.service", 5, False))
    got = early("fix/handed")
    check("its maker is done, the lead's gate for it waits in the line: nothing is told", got == (False, []), got)
    jobs(("ses_chief", "app-handed-gate.service", 5, False), ("ses_chief", "away-pages.service", 5, False))
    got = early("fix/handed")
    check("…also when the lead has another job beside it", got == (False, []), got)
    jobs(("ses_chief", "gate10.service", 5, False))
    got = early("fix/handed")
    check("a job of the lead whose name says nothing counts", got == (False, []), got)
    jobs()
    brain["/session/status"] = {"ses_aside": {"type": "busy"}}
    got = early("fix/handed")
    check("another sub-session of the lead began after the commit and has said nothing yet: it may read it", got == (False, []), got)
    aside["card"] = {"headline": "reads fix/handed", "status": "stalled"}
    aside["time"] = ago(8000)
    got = early("fix/handed")
    check("…it names the branch: it is at it", got == (False, []), got)
    aside["card"] = {"headline": "the other thing", "status": "stalled"}
    jobs(("ses_chief", "away-pages.service", 5, False), ("ses_aside", "other.service", 5, False))
    there, heard = early("fix/handed")
    check("what the lead does about other work keeps nothing back: told, once", there and len(heard) == 1 and "fix/handed" in heard[0] and early("fix/handed") == (True, []), heard)
    jobs(("ses_chief", "gate11.service", 5, False))
    clock[0] += 12 * 3600
    jobs(("ses_chief", "gate11.service", 5, False))
    check("a lead always has some job: after half a day it keeps the branch back no longer", early("fix/handed")[0])
    jobs(("ses_maker", "gate11.service", 5, False))
    check("…a job of the one who made it does", not early("fix/handed")[0])
    clock[0] -= 12 * 3600
    brain["/session/status"] = {}
    jobs()

    # ── a branch has its own title, and its own beginning ──
    branch("fix/older", "root/older.rs", at=clock[0] - 8000)
    git("checkout", "-qb", "fix/taker", "tree-next")
    commit("root/taker.rs", "What was said no to stays", at=clock[0] - 5000)
    git("merge", "-q", "--no-ff", "-m", "Merge fix/older", "fix/older", at=clock[0] - 4000)
    commit("root/taker.rs", "And the last case", at=clock[0] - 3600)
    git("checkout", "-q", "tree-next")
    taker = S("ses_taker", "Fix: taker", "fix", {"headline": "done on fix/taker", "status": "done"}, time=ago(9000))
    brain["/session"] = [taker, *usual]
    with open(f"{data}/holds.json", "w") as f:
        json.dump({"holds": [{"id": "ses_taker", "at": int((clock[0] - 7000) * 1000), "reason": "pause this"}]}, f)
    i = scan()[1].get("fix/taker", {})
    os.remove(f"{data}/holds.json")
    check("a branch that merged an older one has its own title", i.get("title") == "What was said no to stays", i)
    check("…and its own beginning: a pause from before it does not stop it", i.get("group") == "now", i)
    git("checkout", "-qb", "fix/bundle", "tree-next")
    git("merge", "-q", "--no-ff", "-m", "Merge fix/older", "fix/older")
    git("checkout", "-q", "tree-next")
    check("a branch of merges only still says what is in it", scan()[1].get("fix/bundle", {}).get("title") == "Work on fix/older", scan()[1].get("fix/bundle"))

    # ── a review's tests are not for release ──
    branch("review/handed", "root/reviewed.rs")
    check("a branch of a review is not in the plan", "review/handed" not in scan()[1])
    for name in ("fix/handed", "fix/older", "fix/taker", "fix/bundle"):
        run("drop", name, "a test")
    brain["/session"], clock[0] = usual, was

    # ── the same changes under another commit are live ──
    branch("fix/picked", "root/p.rs")
    git("cherry-pick", "fix/picked", at=clock[0])
    deploy("hub-app", clock[0])
    v, items = scan()
    check("a rebased branch is live too", "fix/picked" not in items, items)
    check("a home service that was not restarted is named", v["lagging"] == ["brain"], v["lagging"])

    # ── the notes' pages ──
    md = f"{art}/release-x.md"
    with open(md, "w") as f:
        f.write('# A <b>note</b>\n\nText with `a < b` and **bold [link](/api/artifact/release-x.md)** [bad](javascript:alert(1)) <script>x</script>\n\n| Test | Result |\n|---|---|\n| one | [two](https://example.org/?a=1&b=2) |\n\n- first\n  more\n- second\n  - inner\n\n1. a\n2. b\n\n```json\n{"a": "<i>"}\n```\n#odd\n> said\n')
    os.utime(md, (1e9, 1e9))
    with open(f"{art}/release-hand.md", "w") as f, open(f"{art}/release-hand.html", "w") as g:
        f.write("# h\n")
        g.write("by hand")
    scan()
    with open(f"{art}/release-x.html") as f:
        page = f.read()
    body = page.split("<main>")[1]
    check("markup from a note is text", "<script" not in page and "<b>" not in page and "&lt;script&gt;" in body and "javascript:" not in [x.split('"')[0] for x in body.split('href="')[1:]], body)
    check("headings, tables, lists, code, quotes", all(x in body for x in ("<h1>A &lt;b&gt;note", "<th>Test</th>", "<td>one</td>", "<li>first more</li>", "<ul><li>inner</li></ul>", "<ol><li>a</li><li>b</li></ol>", "&quot;&lt;i&gt;&quot;", "<blockquote><p>said</p>", "<code>a &lt; b</code>", "<p>#odd</p>")), body)
    check("a link to a note goes to its page", 'href="/api/artifact/release-x.html"' in body and 'href="https://example.org/?a=1&amp;b=2"' in body, body)
    check("the page has the note's time", os.stat(f"{art}/release-x.html").st_mtime == 1e9)
    check("a page made by hand is left alone", open(f"{art}/release-hand.html").read() == "by hand")
    srv.shutdown()

print(f"release-plan-test: {'all pass' if not FAILS else str(len(FAILS)) + ' FAILED'}")
sys.exit(bool(FAILS))
