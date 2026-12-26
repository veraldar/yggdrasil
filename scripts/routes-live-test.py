#!/usr/bin/env python3
"""routes-live-test.py — scripts/routes-live.py on a throwaway git repo and deploy log.

    python3 scripts/routes-live-test.py
"""
import json, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
FAILS = []


def check(name, got, want):
    print("%s %s%s" % ("PASS" if got == want else "FAIL", name, "" if got == want else f" — got {got}, want {want}"))
    if got != want:
        FAILS.append(name)


with tempfile.TemporaryDirectory() as t:
    tree, hub, out = f"{t}/tree", f"{t}/hub", f"{t}/routes-live.json"
    os.makedirs(f"{hub}/logs")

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
            f.write(json.dumps({"id": "20261226-0000-" + git("rev-parse", "--short=8", "HEAD"), "ok": ok, "what": what}) + "\n")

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

print("routes-live-test: " + ("FAILED: " + ", ".join(FAILS) if FAILS else "all pass"))
sys.exit(1 if FAILS else 0)
