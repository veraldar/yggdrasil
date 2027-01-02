#!/usr/bin/env python3
"""release-plan.py — the home root's release plan: every finished piece of work and what it waits for, the checks in one
line, what each root is missing, and the night's batch, handed over on time. The app `releases` shows it.

    release-plan.py scan                         one look (hub-release-plan.timer, every minute): writes view.json, makes a
                                                 page of each release note, wakes the integrator when something is due
    release-plan.py add BRANCH [--title T] [--kind repair|security|batch] [--ask TEXT | --no-ask] [--note FILE] [--session ID]
                                                 say more about a branch than the scan sees by itself, or put it in the plan
    release-plan.py drop BRANCH [WHY]            not for release (`add` brings it back)
    release-plan.py train SHA SUMMARY            the checks of the merged commit SHA are written to the file SUMMARY by a gate
                                                 script: `ok  NAME …` / `RED NAME rc=N …` a line, `GATES DONE` at the end
    release-plan.py check SHA NAME green|red|repeating [LINE]   one check by hand, or what became of a red one
    release-plan.py title BRANCH TEXT            what BRANCH does, in the owner's words (without it: its commit's first line)
    release-plan.py integrator SESSION           who is woken (without it: the newest open integrator session)
    release-plan.py may-ship SHA                 exit 0 = SHA may go live. hub-units.sh deploy asks this first
    release-plan.py show                         the plan as text

The rule: repairs and security fixes go out as soon as they are green, day or night; everything else goes in one batch at
night, and the joined roots follow the same night. The owner moves a line in the app (now, tonight, hold): the brain keeps
that in choices.json (root/src/releases.rs). “Run everything now” moves all that waits to now and starts one train for it
at once (run.json, by the brain): one run of the checks, at the front of the line of heavy jobs. A tap on “now” under one
piece puts that piece's checks there too: next after the job that runs, in the order of the taps. The integrator is told
at the next look, once per tap, and once more if it is taken back before the checks began; the page reads it per piece in
`checks.first` ({at, told} or null). Nothing ships with a red check, whatever was chosen, and what still waits for
the owner's yes is never handed over. A branch is finished when its session is: not while that waits for a job of its own,
or a sub-session of it still works. The night's message names those, so that none is forgotten.

Files, in <data>/release-plan/: records.json (the commands here), choices.json and run.json (the brain), view.json (the scan).
"""
import argparse, fcntl, functools, importlib.util, json, os, re, subprocess, sys, time, urllib.request
from contextlib import contextmanager

HERE = os.path.dirname(os.path.realpath(__file__))
HOME = os.path.expanduser("~")
HUB = os.environ.get("HUB_HOME") or f"{HOME}/.local/share/yggdrasil/hub"
DATA = os.environ.get("RELEASE_PLAN_DATA") or f"{HOME}/.cache/root-sim/preview/data"
TREE = os.environ.get("RELEASE_PLAN_TREE") or f"{HOME}/Work/tree-next"
ART = os.environ.get("RELEASE_PLAN_ART") or f"{HOME}/Work/root-coord-pwa/artifacts"
BRAIN = os.environ.get("YGG_BRAIN_URL") or "http://127.0.0.1:4101"
APP = os.environ.get("RELEASE_PLAN_APP") or "http://127.0.0.1:8101"  # its list of the roots is the one the owner sees
TRUNK = os.environ.get("RELEASE_PLAN_BRANCH") or "tree-next"
DIR = os.path.join(DATA, "release-plan")

DAY = 86400
FOUND_DAYS = 3  # how fresh a branch must be to be noticed; once noticed it stays until it is live or dropped
KEEP_DAYS = 14  # how long the checks of a merged commit are kept
SHIPPED_DAYS = 3
SETTLED_S = 600  # a repair is handed over when its branch has been still this long
NIGHT_FROM, NIGHT_TO = 23, 7
OFF_S = 180  # a root that does not answer for this long is off; shorter is a hiccup of its link
SILENT_S = 3 * 3600  # checks that wrote nothing for this long are not running any more
PROC = os.environ.get("RELEASE_PLAN_PROC") or "/proc"
SLICE = os.environ.get("RELEASE_PLAN_SLICE") or f"/sys/fs/cgroup/user.slice/user-{os.getuid()}.slice/user@{os.getuid()}.service/app.slice/app-heavy.slice"
LOCK = os.path.join(os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}", "ygg-heavy.lock")  # scripts/heavy.sh
TEST_CPU = 30  # percent of the machine a gate run takes until it was measured (12-30: 47 CPU minutes in 10, of 16 cores)
TEST_MEM_GB = 6  # what heavy.sh gives a job
LEAD_S = 12 * 3600  # how long what a lead still does may keep back a branch its sub-session has finished (a gate waited 6 h 16)
NOT_SHIPPED = ("release-", "wip/", "backup/", "review/")  # a review's branch holds its tests: the fix takes them over
ROOT_UNITS = {"brain", "bridge", "wg"}  # what a joined root runs too; the pages are served by home
KINDS = ("repair", "security", "batch")


def load_module(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(HERE, name + ".py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


live = load_module("routes-live")
notes = load_module("release-note")


def now():
    return float(os.environ.get("RELEASE_PLAN_NOW") or time.time())


def git(*args):
    return live.git(TREE, *args)


def read(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w") as f:
        json.dump(value, f, indent=1)
    os.replace(tmp, path)


@contextmanager
def records():
    """The records, saved when the block ends without an error. One writer at a time."""
    os.makedirs(DIR, exist_ok=True)
    with open(os.path.join(DIR, ".lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        path = os.path.join(DIR, "records.json")
        r = read(path, {})
        for k in ("items", "seen", "trains", "checks", "told", "first"):
            r.setdefault(k, {})
        yield r
        write(path, r)


def ask(url, body=None, wait=15):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=wait) as r:
        return json.loads(r.read() or b"null")


def holds(outer, inner):
    """Does commit `outer` have `inner` in its history?"""
    return subprocess.run(["git", "-C", TREE, "merge-base", "--is-ancestor", inner, outer], capture_output=True).returncode == 0


# ── the checks of a merged commit ────────────────────────────────────────────


def checks_of(rec, sha, at):
    """{state: none|running|repeating|red|green, line, green, red: [names]} of the merged commit `sha`."""
    train = rec["trains"].get(sha)
    said = rec["checks"].get(sha, {})
    ok, red, done, moved = 0, {}, False, 0
    if train:
        try:
            moved = os.path.getmtime(train["summary"])
            with open(train["summary"], errors="replace") as f:
                lines = f.read().split("\n")
        except OSError:
            lines = []
        for line in lines:
            line = re.sub(r"\s+\d\d:\d\d:\d\d$", "", line).rstrip()
            if line.startswith("ok "):
                ok += 1
                name = line[3:].strip()
                for r in [r for r in red if name == r or name.startswith(r + " ")]:
                    del red[r]  # the same check again, green this time
            elif line.startswith("RED"):
                name = re.split(r" rc=\d+", line[3:].lstrip(": "))[0].strip()
                red[name] = ""
            elif line.startswith("GATES DONE"):
                done = True
    repeating = False
    for name, c in said.items():
        if c["state"] == "green":
            red.pop(name, None)
            ok += 1
        else:
            red[name] = c.get("line", "")
            repeating |= c["state"] == "repeating"
    if train and not done and not ok and not red and not said and at - train["at"] < SILENT_S * 4:
        return {"state": "none", "line": "its checks are in line", "green": 0, "red": []}  # registered before they began
    if not train and not said:
        return {"state": "none", "line": "its checks have not started", "green": 0, "red": []}
    names = list(red)
    running = bool(train) and not done and at - moved < SILENT_S
    if names:
        first = names[0] + (f": {red[names[0]]}" if red[names[0]] else "")
        more = f" and {len(names) - 1} more" if len(names) > 1 else ""
        state = "repeating" if repeating else "red"
        line = f"{first}{more} · " + ("being tried again" if repeating else "the other checks still run" if running else "not being tried again yet")
    elif train and not done:
        state = "running" if running else "red"
        line = f"{ok} green so far" if running else "the checks stopped before the end"
        names = [] if running else ["unfinished"]
    else:
        state, line = "green", f"all {ok} green"
    return {"state": state, "line": line, "green": ok, "red": names}


# ── the machine, and why a check has not started ─────────────────────────────


def cpu_now():
    """(all, idle) ticks since the start, over every core."""
    with open(f"{PROC}/stat") as f:
        n = [int(x) for x in f.readline().split()[1:9]]
    return sum(n), n[3] + n[4]


def heavy_line():
    """(the pid that took the lock of the heavy jobs or "", how many jobs wait for it). In scripts/heavy.sh a job waits in
    the line (.next); the head of the line, one that goes first and a copy from before there was a line wait for the lock
    itself. So each job that waits is one waiting process, and who holds .next is the head, already counted. A job that
    was killed leaves its `flock` waiting, with the login's systemd as its parent: that is nobody's."""
    files = []
    for path in (LOCK, LOCK + ".next"):
        try:
            s = os.stat(path)
            files.append(f"{os.major(s.st_dev):02x}:{os.minor(s.st_dev):02x}:{s.st_ino}")
        except FileNotFoundError:
            files.append("")
    with open(f"{PROC}/locks") as f:
        rows = [x for x in re.findall(r"^\d+:\s+(->)?\s*FLOCK\s+\S+\s+\S+\s+(\d+)\s+(\S+)", f.read(), re.M) if x[2] in files]

    def left(pid):
        try:
            with open(f"{PROC}/{pid}/stat") as f:
                name, rest = re.fullmatch(r"\d+ \((.*)\) (.*)", f.read().strip(), re.S).groups()
            with open(f"{PROC}/{rest.split()[1]}/comm") as f:
                return name == "flock" and f.read().strip() in ("systemd", "init")
        except (OSError, AttributeError):
            return False

    holder = next((pid for wait, pid, file in rows if not wait and file == files[0]), "")
    return holder, len({pid for wait, pid, _ in rows if wait and not left(pid)})


def machine(rec, at):
    """What this machine has left, in percent of its CPU: now, and what a run of the checks takes of it (measured while one
    runs). Heavy jobs go one at a time (scripts/heavy.sh): is one running, and how many wait. None: it cannot be read."""
    try:
        total, idle = cpu_now()
        with open(f"{PROC}/meminfo") as f:
            mem = int(re.search(r"^MemAvailable:\s+(\d+)", f.read(), re.M)[1]) / 1048576
        holder, waiting = heavy_line()
        try:
            with open(f"{SLICE}/cpu.stat") as f:
                spent = int(f.readline().split()[1])
        except (OSError, ValueError, IndexError):
            spent = 0
        was, last = rec.get("cpu") or {}, rec.get("cpu") or {}
        if not (20 <= at - was.get("at", 0) <= 300 and total > was.get("total", total)):
            time.sleep(0.5 if PROC == "/proc" else 0)  # no look a minute ago to compare with (a test's numbers do not move)
            was = {"total": total, "idle": idle}
            total, idle = cpu_now()
        if total <= was["total"]:
            rec["cpu"] = {"at": at, "total": total, "idle": idle, "spent": spent, "holder": holder}
            return None
        free = max(0, min(100, round(100 * (idle - was["idle"]) / (total - was["total"]))))
        cores = os.cpu_count() or 1
        if holder and holder == last.get("holder") and 20 <= at - last["at"] <= 300 and spent > last.get("spent", spent):
            took = 100 * (spent - last["spent"]) / 1e6 / (at - last["at"]) / cores
            rec["test_cpu"] = [*rec.get("test_cpu", []), round(min(100, took), 1)][-240:]
        rec["cpu"] = {"at": at, "total": total, "idle": idle, "spent": spent, "holder": holder}
        seen = sorted(rec.get("test_cpu", []))
        since = ""
        if holder:
            try:
                with open(LOCK + ".by") as f:
                    since = (re.search(r"since (\d\d:\d\d)", f.read()) or ["", ""])[1]
            except OSError:
                pass
        # three of four minutes of a run take no more than this
        test = round(seen[len(seen) * 3 // 4]) if len(seen) >= 10 else TEST_CPU
        return {"free": free, "test": max(1, test), "running": bool(holder), "since": since, "waiting": waiting, "mem_gb": round(mem, 1)}
    except (OSError, ValueError, TypeError, KeyError):
        return None


def gate_took(rec):
    """How long the checks of a train take and how many they are: {minutes, checks}, from the trains whose checks ended."""
    out = []
    for t in rec["trains"].values():
        try:
            with open(t["summary"], errors="replace") as f:
                text = f.read()
        except OSError:
            continue
        times = [int(h) * 60 + int(m) for h, m in re.findall(r"(\d\d):(\d\d):\d\d$", text, re.M)]
        ok = len(re.findall(r"^ok ", text, re.M))
        if re.search(r"^GATES DONE", text, re.M) and len(times) > 1 and ok:
            out.append(((times[-1] - times[0]) % 1440, ok))
    middle = lambda n: sorted(n)[len(n) // 2]
    return {"minutes": middle([m for m, _ in out]), "checks": middle([c for _, c in out])} if out else None


HELD = {
    "night": "goes with tonight’s batch, then its checks start",
    "queue": "another check runs first, they go one at a time",
    "next": "next in line for its checks",
}


def not_started(goes, m, at):
    """Why the checks of a piece have not started (a word of HELD). Checks wait for one another and for nothing else
    (scripts/heavy.sh looks at no CPU and no memory before it starts one), so a busy machine is never the reason."""
    if goes == "tonight" and not is_night(at):
        return "night"
    if m and (m["running"] or m["waiting"]):
        return "queue"
    return "next"


# ── the work ─────────────────────────────────────────────────────────────────


@functools.lru_cache(maxsize=1)
def bases():
    """Where each branch began, when that was another branch's commit at that moment: {name: (sha, moved since)}. Git's own
    record of each branch says so (12-31: three new branches were told as ready, each with the work and the title of the
    branch it began from). A branch made at a commit that was nobody's is itself the work: it has no base."""
    log, out = {}, {}
    for line in git("log", "--walk-reflogs", "--branches", "--date=unix", "--format=%gD%x09%H%x09%gs").splitlines():
        where, sha, what = line.split("\t", 2)
        name, _, when = where.removeprefix("refs/heads/").rpartition("@{")
        log.setdefault(name, []).append((sha, int(when.rstrip("}")), what.startswith("branch: Created from")))
    held = {}
    for name, had in log.items():
        for sha, when, made in had:
            held.setdefault(sha, []).append((name, when, made))
    for name, had in log.items():
        sha, when, made = had[-1]
        if made and any(other != name and (t < when or (t == when and not new)) for other, t, new in held[sha]):
            out[name] = (sha, len(had) > 1)
    return out


def own(name, newest, form):
    """A branch's own commits, oldest first, each as `form` says: not what is live, nor what it began from, nor the work of
    another branch that was merged into it (01-01: a branch stood under the title of the one it had merged, whose commit
    was older). A branch of merges only has nothing else: then those."""
    of = ["log", "--no-merges", "--reverse", f"--format={form}", f"refs/heads/{name}", f"^{newest}", *(f"^{sha}" for sha, _ in [bases().get(name, ("", 0))] if sha)]
    return [x for x in (git(*of, "--first-parent") or git(*of)).split("\n") if x.strip()]


def branches(rec, at):
    """The branches that are news, in the plan, or were noticed before: [(name, head, committed)], newest first."""
    out = []
    for line in git("for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%09%(objectname)%09%(committerdate:unix)", "refs/heads").splitlines():
        name, head, made = line.split("\t")
        if name in (TRUNK, "main", "master") or name.startswith(NOT_SHIPPED):
            continue
        if at - int(made) < FOUND_DAYS * DAY or name in rec["items"] or name in rec["seen"]:
            out.append((name, head, int(made)))
    # no commit of its own yet: no work, unless somebody put it in the plan
    return [b for b in out if b[0] in rec["items"] or bases().get(b[0], ("", True))[1]]


def went_out(head, newest):
    """Is a branch in what was deployed last: its last commit, or the same changes under other commits?"""
    return holds(newest, head) or not any(x.startswith("+") for x in git("cherry", newest, head).split("\n"))


def lagging(runs, newest):
    """The home services that still run something older than what was deployed: a deploy may restart only some."""
    paths = {}
    for pre, units in live.UNITS:
        for u in units:
            paths.setdefault(u, []).append(pre)
    out = []
    for u, sha in sorted(runs.items()):
        # a folder inside another one belongs to its own unit
        inner = [f":(exclude){p}" for p, us in live.UNITS if u not in us and any(p.startswith(q) for q in paths.get(u, []))]
        if paths.get(u) and git("diff", "--name-only", sha, newest, "--", *paths[u], *inner).strip():
            out.append(u)
    return out


def words_in(text):
    return {w for w in re.split(r"[^a-z]+", text.lower()) if len(w) > 3}


def words_of(card):
    return json.dumps(card or {}, ensure_ascii=False)


def names(name, head, s):
    """Does a session's card or title name a branch, or its last commit?"""
    text = f"{s.get('title') or ''} {words_of(s.get('card'))}"
    return bool(re.search(rf"(?<![\w/-]){re.escape(name)}(?![\w/-])", text)) or head[:8] in text


def born(s):
    return (s.get("time") or {}).get("created", 0) / 1000


def builds(s, ships):
    """May a session be the one that built a branch? `ships` = the integrator: its card names every branch it merges."""
    return not (s.get("agent") in ("coordinator", "review", "research", "integrator") or "integrator" in str(s.get("title", "")).lower() or s["id"] == ships or s.get("remote") or s.get("test"))


def session_of(name, head, made, sessions, ships=None):
    """The session that built a branch: the newest working one whose card names the branch or its last commit. A lead's
    card repeats what its sub-session said (12-31: a fix stood under its lead's title and an old pause of that lead), so
    where both match it is the sub-session. One that began after the last commit (`made`) did not build it: it tests or
    reads what its lead built (01-01: such a sub-session ended its turn, and the branch its lead was still at was told as
    ready)."""
    hits, by = [s for s in sessions if builds(s, ships) and names(name, head, s)], {s["id"]: s for s in sessions}
    there = [s for s in hits if born(s) <= made]
    if not there:
        there = [next((by[p] for p in above(s, sessions) if p in by and builds(by[p], ships) and born(by[p]) <= made), s) for s in hits]
    over = {p for s in there for p in above(s, sessions)}
    return next((s for s in there if s["id"] not in over), None)


def at_work(sessions, busy, at):
    """({session: what it is still at}, {session: its jobs}). A turn that ended is not the end of the work when a job of its
    own runs, or has just ended and its result is not read yet: the job wakes the session. The brain keeps the list
    (root/src/jobs.rs)."""
    jobs, out, open_ = {}, {}, {s["id"] for s in sessions if not s.get("archived")}
    for j in read(os.path.join(DATA, "jobs.json"), {}).values():
        if at * 1000 - max(j.get("seen") or 0, j.get("ended") or 0) < SETTLED_S * 1000 and j.get("session") in open_:
            jobs.setdefault(j["session"], []).append(str(j.get("unit")).rsplit(".", 1)[0])
    for s in sessions:
        if s["id"] in busy or (s.get("card") or {}).get("status") == "working":
            out[s["id"]] = "is still at work on it"
        elif s["id"] in jobs:
            out[s["id"]] = f"waits for its own job {jobs[s['id']][-1]}"
    return out, jobs


def waits_for(name, head, made, s, newest, sessions, active, jobs, heads, ships, at):
    """Why a branch is not finished though the turn of its session is over, or "". Its session has a job, or a sub-session
    at work that is not on another branch (`heads`: [(name, head)]). Or its lead is not done with it: a sub-session hands
    over a commit, and the lead has it tested and read before it passes it on (01-01: told as ready while the lead's gate
    for that commit stood in the line). There a job counts unless its name is another branch's, and another sub-session
    when it names this branch, or began after the commit and has said nothing yet. A lead always does something, mostly
    about other work: this counts for LEAD_S at most."""
    if s["id"] in active:
        return f"its session {active[s['id']]}"
    below = lambda over, on_it: next((x for x in sessions if x["id"] in active and x["id"] != s["id"] and not x.get("remote") and over in above(x, sessions) and (names(name, head, x) or on_it(x))), None)
    x = below(s["id"], lambda x: not any(names(n, h, x) for n, h in heads if n != name))
    if x:
        return f"a sub-session of its session, “{x.get('title')}”, {active[x['id']]}"
    up = above(s, sessions)
    for lead in [x for x in sessions if x["id"] in up and builds(x, ships)]:
        who = f"the lead of its session, “{lead.get('title')}”,"
        if lead["id"] in active and names(name, head, lead) and born(s) > begun(name, newest):
            return f"{who} {active[lead['id']]}"
        if at - made >= LEAD_S:
            continue
        for unit in jobs.get(lead["id"], []):
            words = words_in(unit)
            if words & words_in(name) or not any(words & words_in(n) for n, _ in heads if n != name):
                return f"{who} waits for its job {unit}"
        x = below(lead["id"], lambda x: born(x) >= made and not (x.get("card") or {}).get("headline"))
        if x:
            return f"another sub-session of its lead, “{x.get('title')}”, {active[x['id']]}"
    return ""


def above(s, sessions):
    """The sessions a session belongs to: its lead, that one's lead, and so on."""
    by, out = {x["id"]: x for x in sessions}, []
    while s and s.get("parentID") and s["parentID"] not in out:
        out.append(s["parentID"])
        s = by.get(s["parentID"])
    return out


def begun(name, newest):
    """When the work on a branch began: its first own commit, as it was first written."""
    first = own(name, newest, "%at")
    return min(map(int, first)) if first else 0


def stopped(name, s, holds_, sessions, newest):
    """(the hold on this work, a hold it only stands beside). A hold is on a session, for what that session had then: work
    begun after it is not what was stopped, and must not carry those words as its reason."""
    on = [h for i in ([s["id"], *above(s, sessions)] if s else []) for h in holds_ if h.get("id") == i]
    since = begun(name, newest) * 1000 if on else 0
    return next((h for h in on if since <= h.get("at", since)), None), next((h for h in on if since > h.get("at", since)), None)


def does(name, newest):
    """What a branch does, in the first line of the commit that says it: the one that shares a word with the branch's name,
    else its first. Codes in brackets are not for a title."""
    lines = own(name, newest, "%s")
    best = next((x for x in lines if words_in(name.split("/", 1)[-1]) & words_in(x)), lines[0] if lines else "")
    return re.sub(r"\s*\([^()]*\)", "", best).strip().rstrip(".")


def title_of(name, session, newest):
    t = does(name, newest)
    if len(t) > 12:
        return t[:1].upper() + t[1:]
    t = re.sub(r"^fix:\s*|\s+lead$", "", str((session or {}).get("title") or ""), flags=re.I).strip()
    t = t or name.split("/", 1)[-1].replace("-", " ")
    return t[:1].upper() + t[1:]


def work(rec, choices, newest, sessions, busy, at, m=None):
    """(the lines of the plan, [what is not in it yet although the turn of its session is over: (name, head, why)])"""
    out, later, all_holds = [], [], read(os.path.join(DATA, "holds.json"), {}).get("holds", [])
    found, (active, jobs), ships = branches(rec, at), at_work(sessions, busy, at), integrator(rec, sessions)
    heads = [(name, head) for name, head, _ in found]
    for name, head, made in found:
        r = rec["items"].get(name, {})
        if r.get("dropped"):
            rec.get("told", {}).pop(name, None)
            spend(rec, choices, name)
            continue
        if went_out(head, newest):
            spend(rec, choices, name)
            rec.get("told", {}).pop(name, None)
            rec["seen"].pop(name, None)
            rec.get("titles", {}).pop(name, None)
            continue
        s = session_of(name, head, made, sessions, ships) if not r.get("session") else next((x for x in sessions if x.get("id") == r["session"]), None)
        card = (s or {}).get("card") or {}
        train = next((t for t in sorted(rec["trains"], key=lambda t: -rec["trains"][t]["at"]) if holds(t, head)), None)
        working = bool(s) and (s["id"] in busy or card.get("status") == "working")
        # in a train it was handed over: only its own session's turn takes it back out of the list
        waits = "its session is still at work on it" if working else waits_for(name, head, made, s, newest, sessions, active, jobs, heads, ships, at) if s and not train else ""
        rec["seen"].setdefault(name, int(at))  # also while it waits: it must not grow too old to be noticed
        if waits and not working:
            later.append((name, head, waits))
        if waits and name not in rec["items"]:
            continue  # not finished yet
        ask = r.get("ask")
        if ask is None:
            asks = card.get("ask") or []
            ask = (asks[0] if isinstance(asks, list) and asks else asks if isinstance(asks, str) else "") if (s or {}).get("archived") is not True else ""
        # a branch says itself when it is new work, whoever worked on it (01-01: a `fix` session had tested a feat/ branch)
        new = name.startswith(("feat/", "feature/"))
        kind = r.get("kind") or ("repair" if not new and (name.startswith("fix/") or (s or {}).get("agent") == "fix") else "batch")
        known = bool(r) or kind != "batch"
        choice = (choices.get(name) or {}).get("choice")
        goes = choice or ("now" if kind in ("repair", "security") else "tonight")
        checks = checks_of(rec, train, at) if train else checks_of(rec, head, at)
        item = {"id": name, "title": rec.get("titles", {}).get(name) or r.get("title") or title_of(name, s, newest), "kind": kind, "head": head[:8], "ready_at": made * 1000, "session": (s or {}).get("id"), "choice": choice, "goes": goes, "checks": {k: checks[k] for k in ("state", "line")}, "done": checks["green"], "note": r.get("note") or ""}
        stop, beside = stopped(name, s, all_holds, sessions, newest)
        if beside:
            item["beside"] = f"its session was put on hold on {time.strftime('%m-%d', time.localtime(beside['at'] / 1000))}, before this work began: {beside.get('reason') or 'no reason given'}"[:300]
        if ask and not r.get("ask") and kind != "batch":
            # a repair ships by the rule: what its session asks may be about something else (12-31: one question about a
            # new idea put three finished repairs under "waits for your yes")
            item["asks"] = str(ask)[:300]
        if stop:
            item["group"], item["waits"] = "hold", f"stopped: {stop.get('reason') or 'on hold'}"[:400]
        elif goes == "hold":
            item["group"], item["waits"] = "hold", "stays back until you let it go"
        elif ask and (r.get("ask") or kind == "batch"):
            item["group"], item["waits"] = "yes", str(ask)[:400]
        elif waits:
            item["group"], item["waits"] = "building", waits[:400]
        elif not known and not choice and not train:
            item["group"], item["waits"] = "found", "finished, and nobody has passed it on"
            item["held"] = "nobody"
        else:
            item["group"] = goes
            if checks["state"] == "none":
                item["held"] = not_started(goes, m, at)
            item["waits"] = {
                "none": HELD.get(item.get("held"), ""),
                "running": "its checks are running",
                "repeating": "a red check is being tried again",
                "red": "nothing ships while a check is red",
                "green": "checks done · waits for a quiet moment" if goes == "now" or is_night(at) else "checks done · goes out tonight",
            }[checks["state"]]
        item["full"], item["train"] = head, (train or "")[:8] or None
        out.append(item)
    return out, later


# ── the owner's own “now” on one piece: its checks go first ──────────────────


def tapped(choice):
    """Is this choice the owner's own tap on “now”, not one that “run everything now” wrote?"""
    return bool(choice) and choice.get("choice") == "now" and "run" not in choice and bool(choice.get("at"))


def spend(rec, choices, name):
    """A piece that is live or dropped: its tap is used up, also while the brain still keeps the choice."""
    c, known = choices.get(name), rec.get("first", {}).get(name)
    if tapped(c) or known:
        rec.setdefault("first", {})[name] = {"at": c["at"] if tapped(c) else known["at"], "spent": True}


def note_taps(rec, choices, items):
    """Each tap is kept once, by its time. A run started or taken back writes the choice anew: that is no tap."""
    for i in items:
        c = choices.get(i["id"])
        if tapped(c) and rec["first"].get(i["id"], {}).get("at") != c["at"]:
            rec["first"][i["id"]] = {"at": c["at"], "told": None}


def put_first(rec, i):
    r = rec["first"].get(i["id"])
    return r if r and not r.get("spent") and i["choice"] == "now" else None


def mark_first(rec, items):
    """What the page is told per piece. It stands in `checks`, which the brain hands on whole."""
    for i in items:
        t = put_first(rec, i)
        i["checks"]["first"] = {"at": t["at"], "told": bool(t.get("told"))} if t else None
        if t and i["group"] == "now" and i["checks"]["state"] == "none":
            i["waits"] = "you put it first: its checks are next"


def first_step(i):
    """What the integrator does about the checks of a piece that goes first."""
    state = i["checks"]["state"]
    if state == "green":
        return "Its checks are green: nothing to start."
    if state == "running":
        return "Its checks run already: nothing to start."
    if state == "repeating":
        return "A red check of it is being tried again: if that run still waits in the line, start it again with `scripts/heavy.sh -f`. The tap passes no red check."
    if state == "red":
        return "Its checks are red: the tap passes none. When they can run again, they go first (`scripts/heavy.sh -f`)."
    if i["train"]:
        return f"It is in train {i['train']}, no check of it green yet. Your job for that train still waits in the line? Stop it (yours, nobody else's) and start it again with `scripts/heavy.sh -f`. It has the slot already: nothing to start."
    return "Not in a train yet: give it a train of its own, or take other ready pieces along only if that costs it no time. Start its checks with `scripts/heavy.sh -f …` (or YGG_HEAVY_FIRST=1 in front of the gate script), the summary registered with `release-plan.py train SHA SUMMARY` before they start."


def due_first(rec, items, choices, to):
    """The owner tapped “now” under a piece: the integrator hears it at the next look, once. Taken back before its checks
    began: once too. A piece that is unfinished, stopped or waits for a yes is handed over when that is over."""
    if not to:
        return
    by = {i["id"]: i for i in items}
    back = []
    for name, t in list(rec["first"].items()):
        if t.get("spent") or (choices.get(name) or {}).get("choice") == "now":
            continue
        i = by.get(name)
        if t.get("told") and not i:
            continue  # its line is away for a while: said when it is back
        if t.get("told") and i["checks"]["state"] not in ("running", "green"):
            back.append(i)
        else:
            del rec["first"][name]  # never heard of, or its checks run: they are finished, not cut
    if back:
        where = lambda i: {"hold": "Now on hold: take it out of the train, the deploy refuses a commit that holds it.",
                           "tonight": "Now on tonight: it goes with tonight's batch."}.get(i["choice"], "Back to the rule: " + ("it still ships when green, in its usual turn." if i["goes"] == "now" else "it goes with tonight's batch."))
        text = "[release plan] The owner took “now” back in the app before its checks began: it no longer goes first.\n" + "\n".join(f"{line(i)}\n  {where(i)}" for i in back)
        text += "\nA job of yours that waits at the front only for this: stop it, and queue it the usual way or leave the piece out. A job that has the slot is finished, never cut."
        if wake(to, f"{text}\n{HOW}"):
            for i in back:
                del rec["first"][i["id"]]
                rec["told"][i["id"]] = f"{i['full']} {'hold' if i['group'] == 'hold' else i['goes']}"
    waiting = sorted((i for i in items if i["group"] == "now" and put_first(rec, i)), key=lambda i: rec["first"][i["id"]]["at"])
    new = [i for i in waiting if not rec["first"][i["id"]]["told"]]
    if not new:
        return
    text = "[release plan] The owner tapped “now” in the app: these checks go next in line, after the job that runs. You do it, as for “run everything now”.\n"
    text += "\n".join(f"{n}. {line(i, mark=False)[2:]}\n   {first_step(i)}" for n, i in enumerate(new, 1))
    if any(i["checks"]["state"] not in ("running", "green") for i in new):
        queue = [i["id"] for i in waiting if i["checks"]["state"] == "none"]
        if len(queue) > 1:
            text += f"\nThe order of the taps, of all that have no check green yet: {', then '.join(queue)}. Those not in a train yet may share one."
        text += "\nStop no job that runs, and no job another session has waiting. Two `heavy.sh -f` jobs have no order between them: a job of yours that waits with -f and must come after: stop it, queue the one that goes first, and queue yours again once that one holds the slot."
    text += "\nA tap only says when: nothing ships with a red check, it is no yes for work that waits for one, and unfinished work does not ship."
    if wake(to, f"{text}\n{HOW}"):
        for i in new:
            rec["first"][i["id"]]["told"] = int(now() * 1000)
            rec["told"][i["id"]] = f"{i['full']} {i['goes']}"


# ── what shipped, and the roots ──────────────────────────────────────────────


def note_for(rid):
    return next((f"release-{rid}{e}" for e in (".html", ".md") if os.path.exists(os.path.join(ART, f"release-{rid}{e}"))), "")


CODES = re.compile(r"\s*\((?:[^()]*\bR\d{4}-\d[^()]*|test only)\)?")


def headlines(note):
    """What a release changes in the words of its note: the bold openings of its first chapter."""
    try:
        with open(os.path.join(ART, re.sub(r"\.html$", ".md", note)), errors="replace") as f:
            chapters = re.split(r"^## .*$", f.read(), flags=re.M)
    except OSError:
        return []
    bold = re.findall(r"^(?:[-*] )?\*\*(.+?)\*\*", chapters[1], flags=re.M) if len(chapters) > 1 else []
    return [CODES.sub("", b).strip().rstrip(".") for b in bold if not b.endswith(":")]


def spoken(names):
    """The merges of a release in words: what stands after the branch's name, or the name itself."""
    out = []
    for n in names:
        n = re.sub(r"\s+into \S+$", "", n)
        head, _, tail = n.partition(": ")
        t = tail or head.split("/", 1)[-1].replace("-", " ").replace("'", "")
        t = CODES.sub("", t).strip()
        t = t[:1].upper() + t[1:]
        if t and t not in out:
            out.append(t)
    return out


def shipped(done, at):
    out, seen = [], {}
    for before, d in zip([None, *done], done):
        if at - d["at"] / 1000 > SHIPPED_DAYS * DAY:
            continue
        names = live.merged(TREE, before["sha"], d["sha"], 200) if before else []
        r = seen.get(d["id"])
        if not r:
            r = seen[d["id"]] = {"id": d["id"], "at": d["at"], "sha": d["sha"], "units": [], "what": [], "note": note_for(d["id"])}
            out.append(r)
        r["units"] += [u for u in d["units"] if u not in r["units"]]
        r["what"] += [w for w in spoken(names) if w not in r["what"]]
    for r in out:
        r["what"] = headlines(r["note"]) or r["what"] if r["note"] else r["what"]
    # a skin or a site has no deploy here: its note is all there is
    for f in sorted(os.listdir(ART)) if os.path.isdir(ART) else []:
        m = re.fullmatch(r"release-(?!\d{8}-)(.+)\.md", f)
        when = os.path.getmtime(os.path.join(ART, f)) if m else 0
        if m and at - when < SHIPPED_DAYS * DAY:
            with open(os.path.join(ART, f), errors="replace") as fh:
                t = fh.readline().lstrip("# ").strip()
            out.append({"id": m[1], "at": int(when * 1000), "sha": "", "units": [], "what": [t or m[1]], "note": note_for(m[1])})
    return sorted(out, key=lambda r: -r["at"])


def app_builds():
    """{root: its build} as the phone's list has it: the brain's own list keeps back what an incognito root runs."""
    try:
        return {r["id"]: r.get("build") or {} for r in ask(APP + "/api/roots")["roots"]}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def roots(me, ships, last, at):
    """Each root's version and what it is missing. Home first."""
    builds = app_builds() if any(not r.get("build") for r in me.get("roots", [])) else {}
    home_sha = me["build"]["commit"]
    mine = [s for s in ships if s["sha"] and ROOT_UNITS & set(s["units"])]
    when = {s["sha"]: s["at"] for s in reversed(ships) if s["sha"]}
    old = {r["id"]: r for r in last}
    out = [{"id": me["name"], "name": me.get("label") or me["name"], "home": True, "online": True, "version": home_sha[:8], "version_at": when.get(home_sha), "missing": [], "state": "same"}]
    for r in me.get("roots", []):
        sha = (r.get("build") or builds.get(r["name"]) or {}).get("commit") or ""
        was = old.get(r["name"], {})
        row = {"id": r["name"], "name": r.get("label") or r["name"], "home": False, "online": bool(r.get("reachable")), "version": sha[:8] or was.get("version", ""), "version_at": when.get(sha) or was.get("version_at")}
        full = sha or was.get("full", "")
        row["full"] = full
        row["off_since"] = None if row["online"] else was.get("off_since") or int(at * 1000)
        known = bool(full) and subprocess.run(["git", "-C", TREE, "cat-file", "-e", full + "^{commit}"], capture_output=True).returncode == 0
        row["missing"] = [w for s in reversed(mine) if known and not holds(full, s["sha"]) for w in s["what"]]
        behind = bool(row["missing"]) or r.get("behind") is True
        row["state"] = "off" if not row["online"] and at * 1000 - row["off_since"] >= OFF_S * 1000 else "unknown" if not known and r.get("behind") is not False else "behind" if behind else "same"
        out.append(row)
    return out


def reach(ships, rows):
    """How far each release got."""
    others = [r for r in rows if not r["home"]]
    for s in ships:
        if not s["sha"]:
            s["where"] = ""
        elif not ROOT_UNITS & set(s["units"]):
            s["where"] = "home, for every root"
        else:
            have = [r for r in others if r.get("full") and holds(r["full"], s["sha"])]
            s["where"] = f"home and all {len(others)} joined roots" if others and len(have) == len(others) else f"home and {len(have)} of {len(others)} joined roots" if others else "home"


# ── the night, and who is woken ──────────────────────────────────────────────


def is_night(at):
    h = time.localtime(at).tm_hour
    return h >= NIGHT_FROM or h < NIGHT_TO


def night_of(at):
    """The date a night began."""
    return time.strftime("%Y-%m-%d", time.localtime(at - NIGHT_TO * 3600 if time.localtime(at).tm_hour < NIGHT_TO else at))


def integrator(rec, sessions):
    known = rec.get("integrator")
    if any(s.get("id") == known and not s.get("archived") for s in sessions):
        return known
    mine = [s for s in sessions if not s.get("archived") and not s.get("remote") and not s.get("test") and (s.get("agent") == "integrator" or (s.get("agent") == "lead" and "integrator" in str(s.get("title", "")).lower()))]
    return mine[0]["id"] if mine else None


def wake(to, text):
    body = {"parts": [{"type": "text", "text": text}], "meta": {"from": {"session": to, "title": "release plan"}}}
    try:
        ask(f"{BRAIN}/session/{to}/message?async=1&origin=none", body)
        return True
    except OSError as e:
        print(f"release-plan: {to} was not woken, again in a minute: {e}", file=sys.stderr)
        return False


def line(i, mark=True):
    first = "\n  (the owner tapped “now” on it: its checks go first)" if mark and i["checks"].get("first") else ""
    return f"- {i['title']}: {i['id']} at {i['head']} ({i['kind']}; checks: {i['checks']['line']})" + first + (f"\n  ({i['beside']}. Does that cover it? Then `drop` it.)" if i.get("beside") else "") + (f"\n  (its session has a question open: {i['asks']} About this work? Then it waits for the answer.)" if i.get("asks") else "")


HOW = "Register the merged commit's gate summary with `scripts/release-plan.py train SHA SUMMARY`; the deploy refuses a red, unfinished or missing one. A branch that is not for release: `release-plan.py drop BRANCH WHY`. The owner reads each title in the app: where one does not say in plain words what the work does, `release-plan.py title BRANCH TEXT`."


STEPS = ("line", "testing", "green", "live")


def run_view(rec, items, to, at):
    """“Run everything now”: how far each piece is, for the page. None: nothing was started, or it is long over."""
    r = read(os.path.join(DIR, "run.json"), {})
    if not r.get("at") or r.get("off"):
        return None
    mine = rec.setdefault("run", {})
    if mine.get("at") != r["at"]:
        mine.clear()
        mine["at"] = r["at"]
    now_, out = {i["id"]: i for i in items}, []
    for x in r.get("items", []):
        i = now_.get(x["id"])
        if not i:
            step = "out" if rec["items"].get(x["id"], {}).get("dropped") else "live"
        elif i["group"] not in ("now", "tonight"):
            step = "held"
        else:
            step = {"none": "line", "running": "testing" if i["done"] else "line", "repeating": "testing", "green": "green"}.get(i["checks"]["state"], "red")
        out.append({"id": x["id"], "title": (i or x)["title"], "step": step})
    steps, took = {x["step"] for x in out}, gate_took(rec) or {}
    if not steps - {"live", "out", "held"}:
        mine.setdefault("ended", int(at * 1000))
        if at - mine["ended"] / 1000 > 3600:
            return None
    else:
        mine.pop("ended", None)
    state = "red" if "red" in steps else next((s for s in STEPS if s in steps), "live")
    done = max([i["done"] for i in items if i["id"] in {x["id"] for x in out}] or [0])
    return {"at": r["at"], "state": state, "handed": bool(mine.get("told")), "nobody": not to, "ended": mine.get("ended"), "items": out, "done": done, "of": max(done, took.get("checks", 0))}


def due_run(rec, items, to):
    """The owner tapped “run everything now”, or took it back: the integrator hears it at once."""
    r, mine = read(os.path.join(DIR, "run.json"), {}), rec.setdefault("run", {})
    if not r.get("at") or not to:
        return
    ids = {x["id"] for x in r.get("items", [])}
    if r.get("off"):
        if mine.get("at") == r["at"] and mine.get("told") and not mine.get("back"):
            mine["back"] = wake(to, "[release plan] The owner took “run everything now” back in the app. The pieces go where the rule puts them: repairs when green, the rest with tonight's batch. A deploy that has begun is finished, never cut.")
        return
    go = [i for i in items if i["id"] in ids and i["group"] == "now"]
    if mine.get("told") or not go:
        return
    text = "[release plan] The owner tapped “run everything now” in the app: do not wait for the night. One train with all of these, one run of the checks, one deploy, then the joined roots.\n" + "\n".join(map(line, go))
    text += "\nStart the checks with `scripts/heavy.sh -f …` (or YGG_HEAVY_FIRST=1 in front of the gate script): they go to the front of the line, after the job that runs now. Stop nobody's job for it. Register the summary with `release-plan.py train SHA SUMMARY` BEFORE the checks start: the owner watches each piece in the app. A piece that turns red or does not merge: take it out, say why with `check` or `drop`, and ship the others. A red check still ships nothing."
    if wake(to, f"{text}\n{HOW}"):
        mine["told"] = True
        rec["told"].update({i["id"]: f"{i['full']} {i['goes']}" for i in go})


def due(rec, items, rows, to, at, later=()):
    """Hands over what is due: a repair when it is finished, a line the owner moved, the batch when the night begins. What
    only waits (`later`) is named then too: a lead always has some job, and its finished branch must not wait unheard."""
    # what was told is kept while a line is away: its session at work again hides it for a while (12-31: the same commit
    # was told twice). work() forgets it once the branch is live or dropped
    told, fresh = rec["told"], []
    for i in items:
        key = f"{i['full']} {'hold' if i['group'] == 'hold' else i['goes']}"
        # in a train the integrator registered: no news, unless the owner moved it or let it go
        if i["train"] and i["group"] in ("now", "tonight") and not i["choice"] and not told.get(i["id"], "").endswith(" hold"):
            told[i["id"]] = key
        if told.get(i["id"]) == key:
            continue
        if to and i["group"] == "now" and (put_first(rec, i) or {}).get("told", 0) is None:
            continue  # the owner's tap hands it over (due_first)
        if i["group"] == "now" and at - i["ready_at"] / 1000 >= SETTLED_S:
            fresh.append((i, key))
        elif i["group"] == "hold" and i["id"] in told:
            fresh.append((i, key))
    if fresh and to:
        go, back = [i for i, _ in fresh if i["group"] == "now"], [i for i, _ in fresh if i["group"] == "hold"]
        text = "[release plan]"
        if go:
            text += " Ready now, by the owner's standing rule (repairs and security fixes ship as soon as they are green) or moved to “now” in the app. Already in your queue? Then nothing changes.\n" + "\n".join(map(line, go))
        if back:
            text += "\nPut on hold by the owner in the app: take it out of the train, the deploy refuses a commit that holds it.\n" + "\n".join(map(line, back))
        if wake(to, f"{text}\n{HOW}"):
            told.update({i["id"]: k for i, k in fresh})
    night, today = rec.setdefault("night", {}), night_of(at)
    if is_night(at) and night.get("date") != today:
        batch = [i for i in items if i["group"] in ("tonight", "now")]
        found = [i for i in items if i["group"] == "found"]
        late = [r for r in rows if r["state"] in ("behind", "off")]
        if not batch and not found and not late and not later:
            rec["night"] = {"date": today, "at": int(at * 1000), "to": None, "items": []}
        elif to:
            text = "[release plan] The night begins: one train, one gate run, one deploy, then the joined roots the same night."
            text += "\nTonight's batch:\n" + "\n".join(map(line, batch)) if batch else "\nNothing is in the batch."
            if found:
                text += "\nFinished, and in nobody's queue. Do not ship these without the owner's yes for new work; find out what each is, then `add` or `drop` it:\n" + "\n".join(map(line, found))
            if later:
                text += "\nNot handed over, their sessions still wait for something. Do not ship these; ask the session where one looks finished:\n" + "\n".join(f"- {name} at {head[:8]}: {why}" for name, head, why in later)
            if late:
                text += "\nJoined roots that miss something: " + ", ".join(f"{r['name']} ({'off' if r['state'] == 'off' else str(len(r['missing'])) + ' missing'})" for r in late)
            if wake(to, f"{text}\n{HOW}"):
                rec["night"] = {"date": today, "at": int(at * 1000), "to": to, "items": [{"id": i["id"], "title": i["title"], "full": i["full"]} for i in batch]}
                told.update({i["id"]: f"{i['full']} {i['goes']}" for i in batch})


def night_view(rec, items, to, at):
    n, open_ = rec.get("night") or {}, {i["id"]: i for i in items}
    # what waits for the night; a repair goes when it is green, and only joins the batch if it is still open then
    count, repairs = (sum(i["group"] == g for i in items) for g in ("tonight", "now"))
    left = [open_[x["id"]] for x in n.get("items", []) if x["id"] in open_]
    clock = lambda ms: time.strftime("%H:%M", time.localtime(ms / 1000))
    out = {"from": f"{NIGHT_FROM:02}:00", "to": f"{NIGHT_TO:02}:00", "count": count, "late": []}
    if is_night(at) and n.get("date") == night_of(at):
        out["state"] = "handed" if n.get("to") else "empty"
        out["line"] = f"handed over at {clock(n['at'])} · {len(n['items']) - len(left)} of {len(n['items'])} live" if n.get("items") else "nothing waits for tonight"
    else:
        out["state"] = "planned" if count else "empty"
        out["line"] = f"{count} {'piece' if count == 1 else 'pieces'} · starts at {out['from']}" if count else "nothing waits for tonight"
        if not is_night(at):
            out["late"] = [f"{i['title']}: {i['waits']}" for i in left if i["group"] != "hold"]
    if (count or repairs) and not to:
        out["state"], out["line"] = "nobody", out["line"] + " · no integrator session is open to hand it to"
    return out


def moments(items, ships, rows, at):
    """The three moments: a red check, a root that is off, and what just went out with every check green."""
    out = []
    red = {}
    for i in items:
        if i["group"] not in ("hold", "yes") and i["checks"]["state"] in ("red", "repeating"):
            red.setdefault(i["checks"]["line"], []).append(i["title"])
    for why, who in red.items():
        out.append({"kind": "refused", "title": ", ".join(who[:3]) + (f" and {len(who) - 3} more" if len(who) > 3 else ""), "line": why})
    green = [i for i in items if i["group"] in ("now", "tonight") and i["checks"]["state"] == "green"]
    if green:
        out.append({"kind": "allowed", "title": ", ".join(i["title"] for i in green[:3]), "line": "every check is green, so it ships"})
    elif ships and ships[0]["sha"] and at - ships[0]["at"] / 1000 < DAY / 2 and not red:
        out.append({"kind": "allowed", "title": (ships[0]["what"] or [ships[0]["id"]])[0], "line": "every check was green, so it shipped"})
    for r in rows:
        if r["state"] == "off":
            miss = f"it is missing: {'; '.join(r['missing'][:3])}" + (f" and {len(r['missing']) - 3} more" if len(r["missing"]) > 3 else "") if r["missing"] else "it is missing nothing yet"
            out.append({"kind": "off", "title": r["name"], "line": f"its update waits · {miss}" if r["missing"] else miss})
    return out


def brief(items, ships, rows, night, m, at, run=None):
    """The plan as plain text: what a question about it is answered from (root/src/releases.rs)."""
    clock = lambda ms: time.strftime("%H:%M", time.localtime(ms / 1000))
    day = lambda ms: time.strftime("%Y-%m-%d", time.localtime(ms / 1000))
    when = lambda ms: ("today" if day(ms) == day(at * 1000) else "yesterday" if day(ms) == day((at - DAY) * 1000) else time.strftime("%A", time.localtime(ms / 1000))) + " at " + clock(ms)
    out = [f"It is {time.strftime('%A', time.localtime(at))}, {clock(at * 1000)}.", "", "THIS COMPUTER"]
    if m:
        out += [f"CPU free now: {m['free']} %", f"CPU one check run takes: about {m['test']} %", f"CPU free if one more check run started now: {max(0, m['free'] - m['test'])} %",
                f"Check runs go one at a time. Running now: {int(m['running'])}. Waiting in line: {m['waiting']}."]
    else:
        out.append("not measured")
    if run:
        say = {"line": "in line for the checks", "testing": "its checks run", "green": "checks green, goes live next", "live": "live", "red": "a check is red", "held": "on hold", "out": "taken out"}
        out += ["", f"RUN EVERYTHING NOW: tapped by the owner at {clock(run['at'])}"] + [f"{x['title']}: {say[x['step']]}" for x in run["items"]]
    why = {"queue": "another check run is going and only one goes at a time (this is not a lack of CPU)", "night": f"it goes with tonight's batch, which starts at {night.get('from', '23:00')}", "next": "nothing blocks it, it is next in line", "nobody": "it is finished, but nobody has put it in the plan"}
    place = {"now": "ships as soon as its checks are green", "tonight": "goes with tonight's batch", "yes": "waits for the owner's yes", "hold": "on hold", "found": "finished, in nobody's plan", "building": "still being built"}
    def put(i):
        """What the owner's own “now” on a piece means for it, in words."""
        t, state = i["checks"].get("first"), i["checks"]["state"]
        if not t:
            return []
        if i["group"] == "building":
            means = "its checks go first once it is finished"
        elif i["group"] == "yes":
            means = "that is not a yes: it still waits for one"
        elif i["group"] == "hold":
            means = "its work is stopped, the tap does not lift that"
        elif state == "red":
            means = "a check is red, and a tap passes none"
        elif state == "none":
            means = "its checks go next in line, after the job that runs; " + ("the release lead has been told" if t["told"] else "the release lead has not been told yet")
        else:
            return []
        return [f"   the owner tapped now on it at {clock(t['at'])}: {means}"]

    ahead = any(i["checks"].get("first") and i["group"] == "now" and i["checks"]["state"] == "none" for i in items)
    out += ["", "NOT SHIPPED YET"]
    for n, i in enumerate(items, 1):
        reason = "nothing blocks it; what the owner put first goes before it" if i.get("held") == "next" and ahead and not i["checks"].get("first") else why.get(i.get("held"))
        out += [f"{n}. {i['title']}", f"   place: {place[i['group']]}", *put(i), f"   held because: {reason}" if reason and not (i["checks"].get("first") and i.get("held") == "next") else f"   now: {i['waits']}", f"   checks: {'not started' if i['checks']['state'] == 'none' else i['checks']['line']}"]
    out += [] if items else ["nothing"]
    batch = [i["title"] for i in items if i["group"] == "tonight"]
    out += ["", "TONIGHT'S BATCH", f"{night['line']}{': ' + '; '.join(batch) if batch else ''}"] + [f"did not ship last night: {x}" for x in night.get("late", [])]
    out += ["", "SHIPPED"] + ([f"{when(s['at'])}{' (' + s['where'] + ')' if s['where'] else ''}: {'; '.join(s['what'])}" for s in ships[:12]] or ["nothing"])
    say = {"same": "up to date", "off": "off", "unknown": "version not known"}
    out += ["", "ROOTS (computers)"] + [f"{r['name']}: {say.get(r['state'], 'not up to date')}" + (f", missing: {'; '.join(r['missing'])}" if r["missing"] else "") for r in rows]
    return "\n".join(out)[:12000]


def scan():
    at = now()
    for f in notes.render_all(ART):
        print(f"release-plan: page made: {f}")
    done = live.deploys(HUB, TREE)
    if not done:
        sys.exit("release-plan: no good deploy on record")
    runs = {u: d["sha"] for d in done for u in d["units"]}
    me = ask(BRAIN + "/root")
    sessions = sorted(ask(BRAIN + "/session"), key=lambda s: -(s.get("time") or {}).get("updated", 0))
    busy = {k for k, v in ask(BRAIN + "/session/status").items() if (v or {}).get("type") == "busy"}
    view_path = os.path.join(DIR, "view.json")
    with records() as rec:
        newest = done[-1]["sha"]
        rec["trains"] = {k: t for k, t in rec["trains"].items() if at - t["at"] < KEEP_DAYS * DAY}
        rec["checks"] = {k: c for k, c in rec["checks"].items() if at - max(x["at"] for x in c.values()) < KEEP_DAYS * DAY}
        kept = read(os.path.join(DIR, "choices.json"), None)
        choices = kept or {}
        box = machine(rec, at)
        items, later = work(rec, choices, newest, sessions, busy, at, box)
        note_taps(rec, choices, items)
        mark_first(rec, items)
        ships = shipped(done, at)
        rows = roots(me, ships, read(view_path, {}).get("roots", []), at)
        reach(ships, rows)
        to = integrator(rec, sessions)
        run = run_view(rec, items, to, at)
        due_run(rec, items, to)
        if run:
            run["handed"] = bool(rec["run"].get("told"))
        if kept is not None:  # a file that does not read takes nothing back
            due_first(rec, items, choices, to)
        due(rec, items, rows, to, at, later)
        mark_first(rec, items)  # whom it has reached by now
        took = gate_took(rec)
        night = night_view(rec, items, to, at)
    said = moments(items, ships, rows, at)
    write(view_path, {"at": int(at * 1000), "brief": brief(items, ships, rows, night, box, at, run), "machine": box, "took": took, "run": run, "night": night, "moments": said, "items": items, "shipped": ships, "roots": rows, "lagging": lagging(runs, newest)})


# ── the gate in front of a deploy ────────────────────────────────────────────


def may_ship(sha):
    """None, or why SHA may not go live."""
    if not os.path.exists(os.path.join(DIR, "view.json")):
        return None  # no plan is kept here (a rehearsal, or the deploy that brings the plan)
    at, sha = now(), git("rev-parse", "--verify", "-q", sha + "^{commit}").strip()
    rec = read(os.path.join(DIR, "records.json"), {})
    rec = {**rec, "trains": rec.get("trains", {}), "checks": rec.get("checks", {})}
    done = live.deploys(HUB, TREE)
    for name, c in read(os.path.join(DIR, "choices.json"), {}).items():
        if c.get("choice") != "hold":
            continue
        head = subprocess.run(["git", "-C", TREE, "rev-parse", "--verify", "-q", f"refs/heads/{name}"], capture_output=True, text=True).stdout.strip()
        if head and holds(sha, head) and not (done and holds(done[-1]["sha"], head)):
            return f"{name} is on hold by the owner's choice, and {sha[:8]} holds it"
    if any(d["sha"] == sha for d in done):
        return None  # it ran here before: the way back is always open
    c = checks_of(rec, sha, at)
    if c["state"] == "green":
        return None
    how = " Register its gate summary: scripts/release-plan.py train SHA SUMMARY" if c["state"] == "none" else ""
    return f"the checks of {sha[:8]}: {c['line']}.{how}"


def show():
    v = read(os.path.join(DIR, "view.json"), None)
    if not v:
        sys.exit("release-plan: no scan yet")
    print(f"night: {v['night']['line']}")
    for m in v["moments"]:
        print(f"{m['kind']}: {m['title']} — {m['line']}")
    for i in v["items"]:
        print(f"[{i['group']}] {i['title']} ({i['id']} {i['head']}) — {i['waits']} · checks: {i['checks']['line']}")
    for s in v["shipped"]:
        print(f"shipped {s['id']}: {'; '.join(s['what'][:3])} — {s['where']} {s['note']}")
    for r in v["roots"]:
        print(f"root {r['name']}: {r['state']} {r['version']} {'missing: ' + '; '.join(r['missing']) if r['missing'] else ''}")


def main():
    p = argparse.ArgumentParser(description="the home root's release plan")
    sub = p.add_subparsers(dest="cmd", required=True)
    for c in ("scan", "show"):
        sub.add_parser(c)
    a = sub.add_parser("add")
    a.add_argument("branch")
    for o in ("--title", "--note", "--session"):
        a.add_argument(o)
    a.add_argument("--kind", choices=KINDS)
    g = a.add_mutually_exclusive_group()
    g.add_argument("--ask")
    g.add_argument("--no-ask", action="store_true")
    d = sub.add_parser("drop")
    d.add_argument("branch")
    d.add_argument("why", nargs="?", default="")
    t = sub.add_parser("train")
    t.add_argument("sha")
    t.add_argument("summary")
    c = sub.add_parser("check")
    c.add_argument("sha")
    c.add_argument("name")
    c.add_argument("state", choices=("green", "red", "repeating"))
    c.add_argument("line", nargs="?", default="")
    n = sub.add_parser("title")
    n.add_argument("branch")
    n.add_argument("text")
    sub.add_parser("integrator").add_argument("session")
    sub.add_parser("may-ship").add_argument("sha")
    x = p.parse_args()
    if x.cmd == "scan":
        return scan()
    if x.cmd == "show":
        return show()
    if x.cmd == "may-ship":
        no = may_ship(x.sha)
        if no:
            sys.exit(f"release-plan: refused: {no}")
        return
    ms = lambda: now()
    if x.cmd in ("train", "check"):
        x.sha = git("rev-parse", "--verify", x.sha + "^{commit}").strip()
    if x.cmd in ("add", "title"):
        git("rev-parse", "--verify", f"refs/heads/{x.branch}")
    with records() as rec:
        if x.cmd == "integrator":
            rec["integrator"] = x.session
        elif x.cmd == "title":
            rec.setdefault("titles", {})[x.branch] = x.text.strip()
        elif x.cmd == "drop":
            rec["items"].setdefault(x.branch, {})["dropped"] = x.why or "not for release"
        elif x.cmd == "train":
            rec["trains"][x.sha] = {"summary": os.path.abspath(x.summary), "at": ms()}
        elif x.cmd == "check":
            rec["checks"].setdefault(x.sha, {})[x.name] = {"state": x.state, "line": x.line, "at": ms()}
        else:
            r = rec["items"].setdefault(x.branch, {})
            r.pop("dropped", None)
            if x.title:
                rec.setdefault("titles", {})[x.branch] = x.title
            r["added"] = r.get("added") or ms()
            r.update({k: v for k, v in (("kind", x.kind), ("note", x.note), ("session", x.session), ("ask", "" if x.no_ask else x.ask)) if v is not None})


if __name__ == "__main__":
    main()
