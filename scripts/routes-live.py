#!/usr/bin/env python3
"""routes-live.py — which route items (`R1226-21`) have their fix live on this root (evaluation 12-26, R1226-21).

    routes-live.py <hub dir> <git tree> <out.json>

`hub-units.sh deploy` runs it after a release passed its health check. The brain reads <out.json>
(`<data>/routes-live.json`, root/src/ledger.rs `settle_live`) and closes the items MAIN handed to a session: until
then they stay open. An id is live when every commit that names it, in the history of what the units run, runs in
each unit it changes. A deploy of the app alone does not make the brain fix of the same release live: each unit runs
the commit of the last good deploy that restarted it (logs/deploys.jsonl).
"""
import json, os, re, subprocess, sys, time

ID = re.compile(r"(?<![A-Za-z0-9])(R\d{4}-)(\d+)(?:(\.\.)(?:\1)?(\d+)|((?:/\d+)+))?(?![A-Za-z0-9])")
# the units that run a path, the first match wins; any other path (sim/, scripts/, docs/) needs no restart
UNITS = [
    ("branch/voice/", ["voice-agent"]),
    ("branch/", ["app", "app-tailnet"]),
    ("root/extensions/librarian/", ["librarian"]),
    ("root/cc-live/", ["cclive"]),
    ("root/", ["brain"]),
    ("trunk/", ["bridge", "wg"]),
]
DAYS = 60  # how far back a commit may name an item that is still open


def git(tree, *args):
    return subprocess.run(["git", "-C", tree, *args], check=True, capture_output=True, text=True).stdout


def ids_of(message):
    """The ids a message names: `R1226-7`, and the short forms commits use, `R1226-22..26` and `R1226-7/8`."""
    ids = set()
    for day, n, dots, to, more in ID.findall(message):
        ns = {int(n)} | {int(m) for m in more.split("/") if m}
        if dots and int(n) <= int(to) <= int(n) + 60:
            ns |= set(range(int(n), int(to) + 1))
        ids |= {f"{day}{k}" for k in ns}
    return ids


def units_of(path):
    return next((u for pre, u in UNITS if path.startswith(pre)), [])


def running(hub, tree):
    """{unit: the commit it runs}, from the good deploys; and the commit of the newest one."""
    at, last = {}, None
    with open(os.path.join(hub, "logs", "deploys.jsonl")) as f:
        for line in f:
            try:
                d = json.loads(line)
            except ValueError:
                continue
            what = str(d.get("what", ""))
            if d.get("ok") is not True or not what.startswith("deploy:"):
                continue
            try:
                sha = git(tree, "rev-parse", "--verify", "-q", str(d["id"]).rsplit("-", 1)[-1] + "^{commit}").strip()
            except (subprocess.CalledProcessError, KeyError):
                continue
            last = (sha, d["id"])
            for u in what.split(":", 1)[1].split():
                at[u.split("-", 1)[-1]] = sha  # hub-app → app (a rehearsal's units have another prefix)
    return at, last


def live(hub, tree):
    at, last = running(hub, tree)
    if not last:
        return None, []
    since = f"--since={DAYS}.days"
    have = {sha: set(git(tree, "rev-list", since, sha).split()) for sha in {*at.values(), last[0]}}
    fmt = "--format=%x01%H%x02%B%x02"
    waits, seen = set(), set()
    for entry in git(tree, "log", since, "--diff-merges=first-parent", "--name-only", fmt, *have).split("\x01")[1:]:
        sha, message, paths = entry.split("\x02")
        ids = ids_of(message)
        if not ids:
            continue
        seen |= ids
        # a unit this root does not run (no deploy ever named it) holds nothing back
        units = {u for p in paths.split("\n") if p for u in units_of(p) if u in at}
        if any(sha not in have[at[u]] for u in units) or (not units and sha not in have[last[0]]):
            waits |= ids
    return last[1], sorted(seen - waits)


def main():
    hub, tree, out = sys.argv[1:4]
    release, routes = live(hub, tree)
    if release is None:
        sys.exit("routes-live: no good deploy on record")
    tmp = out + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"release": release, "at": int(time.time() * 1000), "routes": routes}, f)
    os.replace(tmp, out)
    print(f"-- route items whose fix is live: {len(routes)}")


if __name__ == "__main__":
    main()
