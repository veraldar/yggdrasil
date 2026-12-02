#!/usr/bin/env python3
"""trunk-report-test.py — scripts/trunk-report.py release-check on a throwaway obs folder.

    python3 scripts/trunk-report-test.py

The first-byte comparison must follow the SPEED of the owner's requests, never the traffic MIX.
12-02: release 20261202-1809 read "first byte p95 199 ms → 475 ms" because the hour before it
held ~1,170 device-less 429 refusals answered in ~4 ms (60 % of that hour's streams); a twin A/B
of both app builds answered every route equally fast.
"""
import datetime as dt
import json, os, random, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
TOOL = os.path.join(HERE, "trunk-report.py")
FAILS = []
DEPLOY = int(dt.datetime(2026, 12, 2, 17, 9, 50, tzinfo=dt.timezone.utc).timestamp() * 1000)
DEV = "dev_0bce5815"

# the owner's routes as the phone used them on 12-02 (ttfb ms: median, spread)
ROUTES = {"api.session.messages": (150, 0.5), "api.diag": (6, 0.8), "api.artifact": (11, 0.8),
          "api.tree": (16, 0.6), "static": (3, 0.6)}


def check(name, ok, detail=""):
    print("%s %s%s" % ("PASS" if ok else "FAIL", name, (" — " + detail) if detail and not ok else ""))
    if not ok:
        FAILS.append(name)


def owner(rng, start, end, mix, slow=1.0):
    """Streams from a paired device between start and end: `mix` = {route: count}."""
    out = []
    for route, n in mix.items():
        med, spread = ROUTES[route]
        for _ in range(n):
            out.append({"kind": "stream", "via": "tunnel", "route": route, "target": "app", "st": 200,
                        "in": 300, "out": 45000, "ttfb_ms": int(rng.lognormvariate(0, spread) * med * slow),
                        "ms": 0, "gate": "ok", "device": DEV, "ts": rng.randrange(start, end)})
    return out


def refusals(rng, start, end, n, st):
    """A device-less poller the trunk refuses in a few ms (the 409 root poller, a 429 burst)."""
    return [{"kind": "stream", "via": "edge", "route": "api.roots", "target": "app", "st": st, "in": 2,
             "out": 316, "ttfb_ms": rng.choice((3, 4, 4, 5)), "ms": 90, "ts": rng.randrange(start, end)}
            for _ in range(n)]


def obs_dir(tmp, streams):
    d = os.path.join(tmp, "obs")
    os.makedirs(d, exist_ok=True)
    day = dt.datetime.fromtimestamp(DEPLOY / 1000, dt.timezone.utc).date().isoformat()
    with open(os.path.join(d, f"bridge-min-{day}.jsonl"), "w") as f:  # the meter's minutes: a baseline exists
        for m in range(-60, 15):
            f.write(json.dumps({"ts": DEPLOY + m * 60_000, "c": {}, "g": {"link": 1}, "h": {}}) + "\n")
    with open(os.path.join(d, f"bridge-events-{day}.jsonl"), "w") as f:
        for s in sorted(streams, key=lambda s: s["ts"]):
            s["t"] = dt.datetime.fromtimestamp(s["ts"] / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            f.write(json.dumps(s) + "\n")
    return d


def release_check(streams):
    with tempfile.TemporaryDirectory() as tmp:
        d = obs_dir(tmp, streams)
        r = subprocess.run([sys.executable, "-I", TOOL, "--obs", d, "--out", os.path.join(tmp, "art"),
                            "release-check", "test-rel", str(DEPLOY)], capture_output=True, text=True, timeout=60)
        return (r.stdout + r.stderr).strip()


BEFORE, AFTER = (DEPLOY - 3600_000, DEPLOY), (DEPLOY, DEPLOY + 15 * 60_000)
busy = {"api.session.messages": 240, "api.diag": 60, "api.artifact": 60, "api.tree": 20, "static": 20}
quiet = {"api.session.messages": 25, "api.diag": 120, "api.artifact": 120, "api.tree": 25, "static": 60}
after_mix = {"api.session.messages": 200, "api.diag": 50, "api.artifact": 45, "api.tree": 12, "static": 10}

# 1. the 12-02 case: same speed per route, the hour before padded with a 429 burst and the 409 poller
rng = random.Random(1)
out = release_check(owner(rng, *BEFORE, busy) + refusals(rng, *BEFORE, 1170, 429) + refusals(rng, *BEFORE, 360, 409)
                    + owner(rng, *AFTER, after_mix) + refusals(rng, *AFTER, 90, 409))
check("a refusal burst in the hour before is not a slower release (12-02, 1809)", out.startswith("[trunk] ✓"), out)
check("…and the line says whose requests it compared", "your devices" in out, out)

# 2. the owner's own mix moves: a quiet hour of artifact reads, then 15 minutes of transcript polls
rng = random.Random(2)
out = release_check(owner(rng, *BEFORE, quiet) + owner(rng, *AFTER, after_mix))
check("reading artifacts before and chatting after is not a slower release", out.startswith("[trunk] ✓"), out)

# 3. a real regression: the same mix, every route twice as slow → still caught
rng = random.Random(3)
out = release_check(owner(rng, *BEFORE, busy) + refusals(rng, *BEFORE, 360, 409)
                    + owner(rng, *AFTER, after_mix, slow=2.0) + refusals(rng, *AFTER, 90, 409))
check("a release that doubles the transcript's first byte is reported worse",
      "worse after release test-rel: first byte" in out and "api.session.messages" in out, out)

# 4. one route slower, the rest as before → caught, and named
rng = random.Random(4)
s = owner(rng, *BEFORE, busy) + owner(rng, *AFTER, {k: v for k, v in after_mix.items() if k != "api.session.messages"})
s += owner(rng, *AFTER, {"api.session.messages": 200}, slow=3.0)
out = release_check(s)
check("one route three times slower is reported, by name",
      "worse after release test-rel: first byte" in out and "api.session.messages" in out, out)

# 5. the owner barely used it after the release: nothing to compare, nothing flagged
rng = random.Random(5)
out = release_check(owner(rng, *BEFORE, busy) + refusals(rng, *BEFORE, 1170, 429)
                    + owner(rng, *AFTER, {"api.diag": 3, "api.session.messages": 4}, slow=3.0))
check("too few of the owner's requests after it: not compared, not flagged",
      out.startswith("[trunk] ✓") and "no route with 20+" in out, out)

print("trunk-report release-check: %d failed" % len(FAILS) if FAILS else "trunk-report release-check: all passed")
sys.exit(1 if FAILS else 0)
