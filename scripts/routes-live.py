#!/usr/bin/env python3
"""routes-live.py — what is live on this root: which route items (`R1226-21`) have their fix running (evaluation
12-26, R1226-21), which commits, which release each unit runs and what the last day's releases held (evaluation 12-27).

    routes-live.py <hub dir> <git tree> <out.json>

`hub-units.sh deploy` runs it after a release passed its health check. The brain reads <out.json>
(`<data>/routes-live.json`, root/src/ledger.rs `settle_live`) and closes the items MAIN handed to a session: until
then they stay open. An id is live when every commit that names it, in the history of what the units run, runs in
each unit it changes. A deploy of the app alone does not make the brain fix of the same release live: each unit runs
the commit of the last good deploy that restarted it (logs/deploys.jsonl).

The same file tells the brain (root/src/shipped.rs), by the same rule and from the same deploy log:
  units     {unit: the release it runs} — an app-only deploy leaves the brain on its own (R1227-18)
  releases  the good deploys of the three days up to the newest one, each with the branches it merged (R1227-17)
  deploys   {when it went live, ms: its release} of the last week: "live since" names the release too
  commits   {commit: [live since, committed]}, ms, of the last week: a session's card that names one says
            "live since" by itself, whatever the session last wrote (R1227-16)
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
COMMIT_DAYS = 7  # how old a commit a session's card may still name
RELEASES_MS = 3 * 24 * 3600 * 1000
BRANCHES = 8  # named per release; the rest are counted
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


def deploys(hub, tree):
    """The good deploys, oldest first: {id, sha, units, at (the units answered again, ms)}."""
    out = []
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
            # hub-app → app (a rehearsal's units have another prefix)
            units = [u.split("-", 1)[-1] for u in what.split(":", 1)[1].split()]
            out.append({"id": str(d["id"]), "sha": sha, "units": units, "at": int(d.get("up_ms") or d.get("switch_ms") or 0)})
    return out


def live(tree, done):
    """The route ids whose fix runs, and {commit: [live since, committed]} of the last COMMIT_DAYS."""
    at, last = {}, done[-1]["sha"]
    for d in done:
        for u in d["units"]:
            at[u] = d["sha"]
    since = f"--since={DAYS}.days"
    recent = time.time() - COMMIT_DAYS * 86400
    # a commit of the last week can only have gone live in a deploy of the last week
    week = [d for d in done if d["at"] >= recent * 1000]
    have = {sha: set(git(tree, "rev-list", since, sha).split()) for sha in {*at.values(), last, *(d["sha"] for d in week)}}
    fmt = "--format=%x01%H%x02%ct%x02%B%x02"
    waits, seen, commits = set(), set(), {}
    for entry in git(tree, "log", since, "--diff-merges=first-parent", "--name-only", fmt, *{*at.values(), last}).split("\x01")[1:]:
        sha, made, message, paths = entry.split("\x02")
        ids = ids_of(message)
        if not ids and int(made) < recent:
            continue
        seen |= ids
        # a unit this root does not run (no deploy ever named it) holds nothing back
        units = {u for p in paths.split("\n") if p for u in units_of(p) if u in at}
        if any(sha not in have[at[u]] for u in units) or (not units and sha not in have[last]):
            waits |= ids
            continue
        if int(made) >= recent:
            first = [next((d["at"] for d in week if (u is None or u in d["units"]) and sha in have[d["sha"]]), 0) for u in units or [None]]
            if all(first):
                commits[sha] = [max(first), int(made) * 1000]
    return sorted(seen - waits), commits


def merged(tree, old, new):
    """What `new` took in since `old`, in the words of its merges (its own commits when it has none)."""
    def subjects(*args):
        return [s for s in git(tree, "log", "--first-parent", "--format=%s", *args, new, f"^{old}").split("\n") if s]

    def names(lines):
        out = []
        for s in lines:
            s = re.sub(r"^(?:release-\d+: )?merge (?:branch )?", "", s, flags=re.I)
            s = re.sub(r"^merge ", "", s, flags=re.I)  # a merge of a merge: "release-1226: merge Merge tree-next …"
            s = re.sub(r"^'([^']+)'", r"\1", s)
            if re.match(r"tree-next\b", s):  # the trunk taken into a branch: the branch is the news
                s = (re.search(r"\binto (\S+)", s) or ["", ""])[1]
                if s in ("", "HEAD"):
                    continue
            s = re.sub(r"\s+", " ", s).strip()
            out.append(s if len(s) <= 90 else s[:89].rstrip() + "…")
        return out

    return names(subjects("--merges")) or names(subjects("--no-merges"))


def releases(tree, done):
    """The last three days' releases, oldest first; one deployed in two steps (app, then brain) is one entry."""
    out, by_id = [], {}
    for before, d in zip([None, *done], done):
        if d["at"] < done[-1]["at"] - RELEASES_MS:
            continue
        names = merged(tree, before["sha"], d["sha"]) if before else []
        r = by_id.get(d["id"])
        if r is None:
            r = by_id[d["id"]] = {"id": d["id"], "at": d["at"], "units": [], "branches": [], "more": 0}
            out.append(r)
        r["units"] += [u for u in d["units"] if u not in r["units"]]
        r["branches"] += [n for n in names if n not in r["branches"]]
    for r in out:
        r["more"] = max(0, len(r["branches"]) - BRANCHES)
        r["branches"] = r["branches"][:BRANCHES]
    return out


def main():
    hub, tree, out = sys.argv[1:4]
    done = deploys(hub, tree)
    if not done:
        sys.exit("routes-live: no good deploy on record")
    routes, commits = live(tree, done)
    units = {u: d["id"] for d in done for u in d["units"]}
    week = done[-1]["at"] - COMMIT_DAYS * 86400 * 1000
    deployed = {str(d["at"]): d["id"] for d in done if d["at"] >= week}
    tmp = out + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"release": done[-1]["id"], "at": int(time.time() * 1000), "routes": routes, "units": units, "releases": releases(tree, done), "deploys": deployed, "commits": commits}, f)
    os.replace(tmp, out)
    print(f"-- route items whose fix is live: {len(routes)}")


if __name__ == "__main__":
    main()
