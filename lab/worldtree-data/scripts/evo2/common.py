"""Shared plumbing for the v2 blocks: keyless HTTP, a per-source cache with stale stamps, the block envelope.

A *source* is one fetch (a CSV, a handful of API calls) whose compact result is cached under cache["src"][name]:
  {"fetched": "2026-12-21", "data": {...}, "error": {"since": "2026-12-22", "why": "HTTP 429"} | None}
A failed fetch keeps the last good data and sets error; a block built from it carries `stale`. Nothing here raises to the cycle.
Blocks are pure functions of the cached source data (tests feed them fixtures); fetchers are the only code that touches the network,
through http()/open_url()/sleep() which the tests replace."""
import contextlib
import csv
import datetime as dt
import io
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

UA = "worldtree-data/0.1 (+https://veraldar.org)"
ROOT = Path(__file__).resolve().parent.parent.parent
DATA = ROOT / "data"
sleep = time.sleep


@contextlib.contextmanager
def open_url(url, accept=None, timeout=90):
    h = {"User-Agent": UA}
    if accept:
        h["Accept"] = accept
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=timeout) as r:
        yield r


def http(url, accept=None, timeout=90):
    """bytes of a GET; raises on any error (callers decide what a failure means)."""
    with open_url(url, accept, timeout) as r:
        return r.read()


def http_json(url, accept="application/json", timeout=90):
    return json.loads(http(url, accept, timeout).decode("utf-8", "replace"))


def csv_rows(url, timeout=90, delimiter=","):
    return list(csv.DictReader(io.StringIO(http(url, timeout=timeout).decode("utf-8", "replace")), delimiter=delimiter))


def retry(fn, tries=3, gap=5.0):
    for i in range(tries):
        try:
            return fn()
        except Exception:  # noqa: BLE001
            if i == tries - 1:
                raise
            sleep(gap * (i + 1))


def log(*a):
    print("evolution-v2:", *a, file=sys.stderr if a and "FAILED" in str(a[0]) else sys.stdout, flush=True)


class Ctx:
    """today + the cache + a time budget for the optional fetches."""

    def __init__(self, today, cache, budget_s=900, save=None, fetch=True):
        self.today = today
        self.cache = cache
        self.src = cache.setdefault("src", {})
        self.deadline = time.monotonic() + budget_s
        self.save_fn = save
        self.fetch = fetch
        self.report = {"fetched": [], "failed": [], "deferred": []}
        self.out = {}  # blocks built so far (chapter 7 reads the others)
        self.doc = {}  # the file's older top-level keys (tools, fields …), read-only: only c0_claims reads them

    def time_left(self):
        return self.deadline - time.monotonic()

    def ok(self, need=0.0):
        return self.time_left() > need

    def age(self, name):
        s = self.src.get(name)
        if not s or not s.get("fetched"):
            return 10 ** 6
        return (self.today - dt.date.fromisoformat(s["fetched"])).days

    def data(self, name):
        return (self.src.get(name) or {}).get("data")

    def put(self, name, data):
        self.src[name] = {"fetched": self.today.isoformat(), "data": data, "error": None}
        if self.save_fn:
            self.save_fn()

    def partial(self, name, data):
        """a long fetch saves what it has: data replaced, fetched unchanged, so the next night continues."""
        s = self.src.setdefault(name, {"fetched": None, "error": None})
        s["data"] = data
        if self.save_fn:
            self.save_fn()

    def fail(self, name, why):
        s = self.src.setdefault(name, {"fetched": None, "data": None})
        e = s.get("error") or {"since": self.today.isoformat()}
        e["why"] = str(why)[:160]
        s["error"] = e
        self.report["failed"].append(name)
        log(f"FAILED {name}: {why}")

    def stamp(self, *names):
        """(fetched = oldest, stale = first error or None) over the sources a block is built from; None if one has no data."""
        f, st = [], None
        for n in names:
            s = self.src.get(n)
            if not s or s.get("data") is None:
                return None
            f.append(s.get("fetched") or self.today.isoformat())
            st = st or ((s.get("error") and dict(s["error"])) or None)
        return min(f), st

    def source(self, name, max_age, fn):
        """run fn(ctx) -> data when the cached copy is older than max_age days; never raises."""
        if not self.fetch or self.age(name) < max_age:
            return
        if not self.ok(20):
            self.report["deferred"].append(name)
            return
        try:
            data = fn(self)
            if data is not None:
                self.put(name, data)
                self.report["fetched"].append(name)
        except Exception as e:  # noqa: BLE001 — a failed source keeps its last good data
            self.fail(name, f"{type(e).__name__}: {e}")


def env(ctx, srcs, kind, what, unit, grain, source, caveat, through, **kw):
    """the envelope of docs/evolution-v2-contract.md §1; None when a source has no data at all."""
    st = ctx.stamp(*srcs) if srcs else (ctx.today.isoformat(), None)
    if st is None:
        return None
    d = {"kind": kind, "what": what, "unit": unit, "grain": grain, "source": source, "caveat": caveat,
         "fetched": st[0], "through": through, "stale": st[1]}
    d.update(kw)
    return d


def src(name, url, licence):
    return {"name": name, "url": url, "licence": licence}


def ser(m, partial=None, keep=lambda p: True):
    """{period: v} -> [{p, v}] oldest first; the period `partial` is flagged."""
    o = [{"p": str(k), "v": v} for k, v in sorted(m.items()) if keep(str(k))]
    for x in o:
        if partial and x["p"] == partial:
            x["partial"] = True
    return o


def handkept():
    return json.loads((DATA / "evolution_v2_handkept.json").read_text())


_STEP = re.compile(r"([^.\[\]]+)|\[([^\]]*)\]")


def ref_get(root, path):
    """read a path in a block: `a.b`, `[p=2025]` (the item whose p is 2025), `[last]` (the last item not flagged partial/held), `[-1]`, `[p=2027..2031]` (a list)."""
    cur = root
    for key, idx in _STEP.findall(path):
        if key:
            cur = [x[key] for x in cur] if isinstance(cur, list) else cur[key]
        elif idx == "last":
            cur = [x for x in cur if not (x.get("partial") or x.get("held"))][-1]
        elif idx.startswith("p="):
            want = idx[2:]
            if ".." in want:
                a, b = want.split("..")
                cur = [x for x in cur if a <= x["p"] <= b]
            else:
                cur = next(x for x in cur if x["p"] == want)
        elif idx.startswith("key="):
            cur = next(x for x in cur if x["key"] == idx[4:])
        elif idx.startswith("n="):
            cur = next(x for x in cur if str(x["n"]) == idx[2:])
        else:
            cur = cur[int(idx)]
    return cur
