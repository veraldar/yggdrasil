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
  route_release  {route id: the release that brought the last of its fix} — its own, not the newest one (R1227-31)
  heads     {commit of a merged branch: the release that brought the last of that branch}, of the last two weeks: a
            branch whose commits name no route id ends its item too, by the head its session reported (R1227-31)
  part      commits of the last week that run in some of the units they change, not in all: neither live nor NOT LIVE
  git       the repository all this was read from: a commit it holds and `commits` does not is NOT LIVE, one it does not
            hold is another project's and nothing is said of it (R0101-33)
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
HEAD_DAYS = 14  # how old a merge may be whose branch a session's report still names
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


class History:
    """The last DAYS of commits under `shas`, read in one git call: what each holds is one number, a bit per commit."""

    def __init__(self, tree, shas):
        lines = git(tree, "rev-list", "--topo-order", "--reverse", "--parents", f"--since={DAYS}.days", *shas).split("\n")
        self.commits = [line.split() for line in lines if line]  # [commit, its parents…], parents first
        self.place = {c[0]: k for k, c in enumerate(self.commits)}
        self.bits = []
        for k, (_, *parents) in enumerate(self.commits):
            self.bits.append(1 << k)
            for p in parents:
                self.bits[k] |= self.under(p)

    def under(self, sha):
        """`sha` and all it holds."""
        return self.bits[self.place[sha]] if sha in self.place else 0

    def of(self, bits):
        """The commits of a set, each with its parents."""
        while bits:
            k = bits.bit_length() - 1
            yield self.commits[k]
            bits ^= 1 << k


def went_live(history, done):
    """{unit: {commit: the first deploy (its place in `done`) that ran it there}}; the unit None = in any deploy."""
    first, seen = {}, {}
    for n, d in enumerate(done):
        for u in [None, *d["units"]]:
            new = history.under(d["sha"]) & ~seen.get(u, 0)
            first.setdefault(u, {}).update((c[0], n) for c in history.of(new))
            seen[u] = seen.get(u, 0) | new
    return first


def live(tree, done):
    """What runs now: {route id: its release}, {commit: [live since, committed]} of the last COMMIT_DAYS,
    {commit of a merged branch: its release}, and the commits of the last COMMIT_DAYS that run in part."""
    at, last = {}, done[-1]["sha"]
    for d in done:
        for u in d["units"]:
            at[u] = d["sha"]
    since = f"--since={DAYS}.days"
    recent = time.time() - COMMIT_DAYS * 86400
    history = History(tree, sorted({d["sha"] for d in done}))
    have = {sha: {c[0] for c in history.of(history.under(sha))} for sha in {*at.values(), last}}
    first = went_live(history, done)
    fmt = "--format=%x01%H%x02%ct%x02%B%x02"
    waits, routes, commits, runs, part = set(), {}, {}, {}, []
    for entry in git(tree, "log", since, "--diff-merges=first-parent", "--name-only", fmt, *{*at.values(), last}).split("\x01")[1:]:
        sha, made, message, paths = entry.split("\x02")
        ids = ids_of(message)
        # a unit this root does not run (no deploy ever named it) holds nothing back
        units = {u for p in paths.split("\n") if p for u in units_of(p) if u in at}
        if any(sha not in have[at[u]] for u in units) or (not units and sha not in have[last]):
            waits |= ids
            runs[sha] = None
            # (a test of the app needs no new app: with nothing else in it, its release running is enough)
            need = {u for p in paths.split("\n") if p and not p.startswith("branch/e2e/") for u in units_of(p) if u in at}
            if int(made) >= recent and (any(sha in have[at[u]] for u in need) or not need):
                part.append(sha)
            continue
        # the deploy that brought the last of its units
        n = runs[sha] = max(first.get(u, {}).get(sha, 0) for u in units or [None])
        for i in ids:
            routes[i] = max(n, routes.get(i, 0))
        if int(made) >= recent and done[n]["at"]:
            commits[sha] = [done[n]["at"], int(made) * 1000]
    return {i: done[n]["id"] for i, n in sorted(routes.items()) if i not in waits}, commits, heads(tree, history, done, runs, last), part


def heads(tree, history, done, runs, last):
    """{commit of a merged branch: the release that brought the last of the branch}, when all of the branch runs."""
    new = set(git(tree, "rev-list", f"--since={HEAD_DAYS}.days", "--merges", last).split())
    ranges = [list(history.of(history.under(tip) & ~history.under(into))) for c, into, *tips in (x for x in history.commits if x[0] in new) for tip in tips]
    out = {}
    # a branch inside a release branch: its own merge says when it went live, not the bigger one around it
    for own in sorted(ranges, key=len):
        # a merge the branch took in ("Merge tree-next") holds work of others: its own commits count
        when = [runs.get(c[0]) for c in own if len(c) == 2]
        if when and None not in when:
            for c in own:
                out.setdefault(c[0], done[max(when)]["id"])
    return out


def merged(tree, old, new, most=90):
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
            out.append(s if len(s) <= most else s[: most - 1].rstrip() + "…")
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
    routes, commits, tips, part = live(tree, done)
    units = {u: d["id"] for d in done for u in d["units"]}
    week = done[-1]["at"] - COMMIT_DAYS * 86400 * 1000
    deployed = {str(d["at"]): d["id"] for d in done if d["at"] >= week}
    # (the repository, not this worktree: the one a release was built in is deleted after it)
    repo = git(tree, "rev-parse", "--path-format=absolute", "--git-common-dir").strip()
    tmp = out + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"release": done[-1]["id"], "at": int(time.time() * 1000), "routes": sorted(routes), "route_release": routes, "heads": tips, "units": units, "releases": releases(tree, done), "deploys": deployed, "commits": commits, "part": part, "git": repo}, f)
    os.replace(tmp, out)
    print(f"-- route items whose fix is live: {len(routes)}")


if __name__ == "__main__":
    main()
