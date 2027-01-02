#!/usr/bin/env python3
"""routes-live-test.py — scripts/routes-live.py on a throwaway git repo and deploy log.

    python3 scripts/routes-live-test.py
"""
import json, os, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
FAILS = []


def check(name, got, want):
    print("%s %s%s" % ("PASS" if got == want else "FAIL", name, "" if got == want else f" — got {got}, want {want}"))
    if got != want:
        FAILS.append(name)


with tempfile.TemporaryDirectory() as t:
    tree, hub, out = f"{t}/tree", f"{t}/hub", f"{t}/routes-live.json"
    os.makedirs(f"{hub}/logs")
    clock = [int(time.time() * 1000)]  # each deploy is up a second after the one before

    def git(*a):
        return subprocess.run(["git", "-C", tree, "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True, text=True).stdout.strip()

    def commit(path, message):
        os.makedirs(os.path.dirname(f"{tree}/{path}"), exist_ok=True)
        with open(f"{tree}/{path}", "a") as f:
            f.write(message + "\n")
        git("add", "-A")
        git("commit", "-qm", message)

    def deploy(units, ok=True):
        what = f"deploy: {units}" if ok else f"deploy failed, back to x: {units}"
        with open(f"{hub}/logs/deploys.jsonl", "a") as f:
            clock[0] += 1000
            f.write(json.dumps({"id": "20261226-0000-" + git("rev-parse", "--short=8", "HEAD"), "up_ms": clock[0], "ok": ok, "what": what}) + "\n")

    def told():
        with open(out) as f:
            return json.load(f)

    def live():
        subprocess.run([sys.executable, f"{HERE}/routes-live.py", hub, tree, out], check=True, capture_output=True)
        with open(out) as f:
            return json.load(f)["routes"]

    os.makedirs(tree)
    git("init", "-qb", "main")
    commit("root/src/a.rs", "start")
    deploy("hub-brain hub-app hub-app-tailnet")
    commit("root/src/a.rs", "brain fix (R1226-7)")
    commit("branch/lib/a.ts", "app fix R1226-6")
    commit("sim/a.py", "R1226-9: the sim only")
    check("a commit on tree-next that no release carries is not live", live(), [])
    deploy("hub-app hub-app-tailnet")
    check("an app-only deploy: the app fix is live, the brain fix of the same release is not", live(), ["R1226-6", "R1226-9"])
    deploy("hub-brain", ok=False)
    check("a deploy that failed its health check makes nothing live", live(), ["R1226-6", "R1226-9"])
    deploy("hub-brain")
    check("the brain restarted on it: live", live(), ["R1226-6", "R1226-7", "R1226-9"])
    git("checkout", "-qb", "fix/never-released")
    commit("root/src/b.rs", "word guards R1225-4")
    git("checkout", "-q", "main")
    commit("root/src/a.rs", "brain half of R1226-8")
    commit("branch/lib/a.ts", "app half of R1226-8")
    deploy("hub-app hub-app-tailnet")
    check("a branch nobody merged (R1225-4) and a fix with one half running (R1226-8) are not live", live(), ["R1226-6", "R1226-7", "R1226-9"])
    deploy("hub-brain")
    check("both halves run: live", live(), ["R1226-6", "R1226-7", "R1226-8", "R1226-9"])
    commit("root/src/a.rs", "what the owner said stays (R1227-2..4), R1227-9/11, R1227-20..R1227-21. R1227-30.")
    deploy("hub-brain hub-app hub-app-tailnet")
    check("a range and a list name each of their items", [r for r in live() if r.startswith("R1227")], ["R1227-11", "R1227-2", "R1227-20", "R1227-21", "R1227-3", "R1227-30", "R1227-4", "R1227-9"])

    # R1227-16/17/18: what else the brain is told by the same deploys
    git("checkout", "-qb", "fix/one")
    commit("root/src/c.rs", "a brain fix")
    fix = git("rev-parse", "HEAD")
    git("checkout", "-q", "main")
    git("merge", "-q", "--no-ff", "-m", "release-1227: merge fix/one: a brain fix (%s)" % fix[:8], "fix/one")
    git("checkout", "-qb", "fix/two")
    commit("branch/lib/b.ts", "an app fix")
    app = git("rev-parse", "HEAD")
    git("checkout", "-q", "main")
    git("merge", "-q", "--no-ff", "-m", "Merge branch 'fix/two'", "fix/two")
    live()
    check("a commit no deploy carries has no live time", [c in told()["commits"] for c in (fix, app)], [False, False])
    before = told()["units"]["brain"]
    deploy("hub-app hub-app-tailnet")
    first = clock[0]
    live()
    t = told()
    check("after an app-only deploy the brain keeps its own release", [t["units"][u] for u in ("app", "app-tailnet", "brain")], [t["release"], t["release"], before])
    check("the app fix is live since that deploy, the brain fix is not", [t["commits"].get(app, [0])[0], fix in t["commits"]], [first, False])
    check("the time a commit went live names its release", t["deploys"][str(first)], t["release"])
    check("the release says what it merged", t["releases"][-1]["branches"], ["fix/two", "fix/one: a brain fix (%s)" % fix[:8]])
    deploy("hub-brain")
    second = clock[0]
    deploy("hub-brain")
    live()
    t = told()
    check("the brain fix is live since the FIRST brain deploy that carries it", [t["commits"][c][0] for c in (fix, app)], [second, first])
    check("one release deployed in steps is one entry with all its units", [(r["units"], len(r["branches"])) for r in t["releases"]][-1], (["app", "app-tailnet", "brain"], 2))
    commit("root/src/c.rs", "never deployed")
    commit("root/src/c.rs", "a direct commit")
    deploy("hub-brain", ok=False)
    live()
    check("a failed deploy changes no unit and is no release", [told()["units"], len(told()["releases"])], [t["units"], len(t["releases"])])
    deploy("hub-brain")
    live()
    check("a release with no merge says its own commits", told()["releases"][-1]["branches"], ["a direct commit", "never deployed"])

    # R1227-31: each route item and each merged branch has the release that brought it, not the newest one
    was = {k: told()[k] for k in ("route_release", "heads")}
    check("a route item keeps the release that brought it, also after later ones", [was["route_release"][i] == told()["release"] for i in ("R1226-7", "R1227-30")], [False, False])
    check("a merged branch has the release of its last unit: the app branch the app deploy, the brain branch the brain deploy", [was["heads"].get(c) for c in (app, fix)], [t["deploys"][str(first)], t["deploys"][str(second)]])
    git("checkout", "-qb", "fix/two-halves")
    commit("root/src/d.rs", "the brain half")
    half = git("rev-parse", "HEAD")
    commit("branch/lib/d.ts", "the app half")
    whole = git("rev-parse", "HEAD")
    git("checkout", "-qb", "release-x", "main")
    git("merge", "-q", "--no-ff", "-m", "Merge fix/two-halves", "fix/two-halves")
    commit("trunk/x.go", "more of the release")
    git("checkout", "-q", "main")
    git("merge", "-q", "--no-ff", "-m", "Merge release-x", "release-x")
    deploy("hub-app hub-app-tailnet")
    live()
    check("half of a branch running is no live branch", [c in told()["heads"] for c in (half, whole)], [False, False])
    # R0101-33: NOT LIVE is for a commit that runs in none of its units; the repository is named to tell it from another's
    commit("branch/e2e/d.spec.ts", "a test alone")
    test = git("rev-parse", "HEAD")
    git("checkout", "-qb", "fix/both")
    commit("root/src/e.rs", "waits for the brain")
    git("checkout", "-q", "main")
    os.makedirs(f"{tree}/branch/lib", exist_ok=True)
    with open(f"{tree}/root/src/e2.rs", "w") as f, open(f"{tree}/branch/lib/e2.ts", "w") as g:
        f.write("x"), g.write("x")
    git("add", "-A"), git("commit", "-qm", "both halves in one commit")
    one = git("rev-parse", "HEAD")
    deploy("hub-brain")
    live()
    t = told()
    check("a commit that runs in one of its two units, and a test that needs none, are in part", sorted(c for c in (one, test, half) if c in t["part"]), sorted([one, test]))
    check("a commit no release holds is in neither list", [git("rev-parse", "fix/both") in t["part"], git("rev-parse", "fix/both") in t["commits"]], [False, False])
    check("the repository it was read from", os.path.samefile(t["git"], f"{tree}/.git"), True)
    both = t["release"]
    commit("root/src/d.rs", "later")
    deploy("hub-brain hub-app hub-app-tailnet")
    live()
    check("all of it running: its release, whatever came later", [told()["heads"].get(whole) == both, told()["release"] == both], [True, False])

print("routes-live-test: " + ("FAILED: " + ", ".join(FAILS) if FAILS else "all pass"))
sys.exit(1 if FAILS else 0)
