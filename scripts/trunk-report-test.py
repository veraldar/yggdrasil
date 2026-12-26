#!/usr/bin/env python3
"""trunk-report-test.py — scripts/trunk-report.py release-check on a throwaway obs folder.

    python3 scripts/trunk-report-test.py

The first-byte comparison must follow the SPEED of the owner's requests, never the traffic MIX.
12-02: release 20261202-1809 read "first byte p95 199 ms → 475 ms" because the hour before it
held ~1,170 device-less 429 refusals answered in ~4 ms (60 % of that hour's streams); a twin A/B
of both app builds answered every route equally fast.
"""
import datetime as dt
import glob, json, os, random, subprocess, sys, tempfile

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
        f.writelines(json.dumps({"ts": DEPLOY + m * 60_000, "c": {}, "g": {"link": 1}, "h": {}}) + "\n" for m in range(-60, 63))
    for s in sorted(streams, key=lambda s: s["ts"]):
        s["t"] = dt.datetime.fromtimestamp(s["ts"] / 1000, dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(os.path.join(d, f"{s.pop('_src', 'bridge')}-events-{day}.jsonl"), "a") as f:  # _src ap = the VPS's own
            f.write(json.dumps(s) + "\n")
    return d


UP = DEPLOY + 2500  # an app-only deploy answers its health check ~2.5 s after the switch
REC = [{"id": "test-rel", "switch_ms": DEPLOY, "up_ms": UP, "ok": True}]


def release_check(streams, deploys=REC):
    """`deploys` = hub-units.sh's deploys.jsonl (None: no file at all, an older hub-units.sh)."""
    with tempfile.TemporaryDirectory() as tmp:
        d = obs_dir(tmp, streams)
        rec = os.path.join(tmp, "deploys.jsonl")
        if deploys is not None:
            with open(rec, "w") as f:
                f.write("".join(json.dumps(x) + "\n" for x in deploys))
        r = subprocess.run([sys.executable, "-I", TOOL, "--obs", d, "--out", os.path.join(tmp, "art"), "--deploys", rec,
                            "release-check", "test-rel", str(DEPLOY)], capture_output=True, text=True, timeout=60, check=False)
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

# R1223-16 (12-22 13:29): MAIN called release 20261222-0907-7908808a "four hours live" by the 09:07 in
# its id; it went live at 12:26. The line says when the release went live (the switch, local time).
switched = dt.datetime.fromtimestamp(DEPLOY / 1000)
check("the release line says when it went live (its date too, when not today)",
      f"(live since {switched.strftime('%m-%d %H:%M')}; first byte" in out, out)
import importlib.util as _ilu
_spec = _ilu.spec_from_file_location("trunk_report_live", TOOL)
_m = _ilu.module_from_spec(_spec)
_spec.loader.exec_module(_m)
check("…and only the time when it went live today (12:26 for the 12-22 release, an hour later)",
      getattr(_m, "live_since", lambda *a: None)(DEPLOY, DEPLOY + 3_600_000) == f"live since {switched.strftime('%H:%M')}")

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

# 6. 12-08, release 20261208-1355: the integrator's door check paired a throwaway device 2 min after
# the switch, opened MAIN in a fresh browser and revoked it 48 s later. Its chat frame of
# vanta-3d-hunyuan.html pulled 150 pictures twice, ~160 a second (first byte ~250 ms each, queued),
# while the phone read no artifact at all in those 15 minutes: "api.artifact 404 ms → 614 ms".
# A twin A/B of both app builds served the same bursts as fast. A test pairing is not the owner.
PROBE = "dev_8f2c72c6"


def test_pairing(rng, paired, life_ms, bursts):
    """A throwaway pairing: claimed at `paired`, revoked `life_ms` later (app events), and between
    them `bursts` × 160 artifact reads in a second each, queued (first byte ~250 ms, tail ~650)."""
    ev = [{"_src": "app", "kind": "pair.claim", "door": "public", "ok": True, "device": PROBE, "ts": paired},
          {"_src": "app", "kind": "revoke", "door": "public", "device": PROBE, "why": "revoked from the device list",
           "ts": paired + life_ms}]
    for b in range(bursts):
        t = paired + 30_000 + b * 10_000
        ev += [{"kind": "stream", "via": "tunnel", "route": "api.artifact", "target": "app", "st": 200, "in": 300,
                "out": 27000, "ttfb_ms": int(min(660, rng.lognormvariate(0, 0.6) * 260)), "ms": 0, "gate": "ok",
                "device": PROBE, "ts": t + rng.randrange(0, 1000)} for _ in range(160)]
    return ev


art_before = {"api.session.messages": 170, "api.diag": 60, "api.artifact": 300, "static": 20}
art_after = {"api.session.messages": 40, "api.diag": 20}
rng = random.Random(6)
out = release_check(owner(rng, *BEFORE, art_before) + owner(rng, *AFTER, art_after)
                    + test_pairing(rng, DEPLOY + 123_000, 48_000, 2))
check("a door check's throwaway pairing is not the owner's first byte (12-08, 1355)", out.startswith("[trunk] ✓"), out)
check("…and the line says how many requests of a test pairing it left out", "320 of a test pairing not counted" in out, out)

# 7. …but a real regression with a door check in the same 15 minutes is still caught
rng = random.Random(7)
out = release_check(owner(rng, *BEFORE, busy) + owner(rng, *AFTER, after_mix, slow=2.0)
                    + test_pairing(rng, DEPLOY + 123_000, 48_000, 2))
check("a slower release is still reported when a door check ran in its first 15 minutes",
      "worse after release test-rel: first byte" in out and "api.session.messages" in out, out)

# 8. a device the owner used for a while and then revoked (a re-pair, a lost phone) stays the owner's
rng = random.Random(8)
out = release_check(owner(rng, *BEFORE, art_before) + owner(rng, *AFTER, art_after)
                    + test_pairing(rng, DEPLOY + 123_000, 40 * 60_000, 2))
check("a device revoked 40 min after its pairing is still counted (its slow reads flag the release)",
      "worse after release test-rel: first byte" in out and "api.artifact" in out, out)

# 8b. R1226-31, 12-25 release 20261225-1931: four slow requests of 38 moved api.session.messages' p95
# (942 ms → 1.73 s) while its median FELL (264 → 220 ms), and the line said "worse"
def msgs(start, ttfbs):
    return [{"kind": "stream", "via": "tunnel", "route": "api.session.messages", "target": "app", "st": 200, "in": 300,
             "out": 45000, "ttfb_ms": v, "ms": 0, "gate": "ok", "device": DEV, "ts": start + i * 1000} for i, v in enumerate(ttfbs)]


hour = msgs(BEFORE[0], [264] * 90 + [942] * 10)
out = release_check(hour + msgs(AFTER[0] + 60_000, [220] * 34 + [1530, 1728, 1910, 2161]))
check("four slow requests with a faster median are not a slower release (12-25, 1931)", out.startswith("[trunk] ✓"), out)
check("…and the line still tells them, with the median", "a few slow requests only" in out and "median 264 ms → 220 ms" in out, out)
out = release_check(hour + msgs(AFTER[0] + 60_000, [400] * 34 + [1530, 1728, 1910, 2161]))
check("the same four with a slower median: worse, and the line gives the median",
      "! worse after release test-rel: first byte" in out and "median 264 ms → 400 ms" in out, out)

# ---- failed answers (12-05, release 20261205-1758 read "5xx per hour: 1 → 12": 2 × 502 in the
# second the app units restarted + 1 diag ping a sleeping phone never read, × 4 from 15 minutes)

def failed(ts, st, route="api.artifact", ms=0, via="tunnel", device=DEV):
    """A stream that failed: st ≥ 500 = answered with an error, st 0 = ended before any answer."""
    return {"kind": "stream", "via": via, "route": route, "target": "app", "st": st, "in": 0, "out": 0,
            "ttfb_ms": 0, "ms": ms, "gate": "ok", "device": device, "ts": ts}


MINUTE = 60_000
HOUR_AFTER = (UP + 10_000, UP + 10_000 + 3600_000)
calm = lambda rng: owner(rng, *BEFORE, quiet) + owner(rng, *HOUR_AFTER, quiet)

# 6. the 12-05 hour as the meter wrote it
rng = random.Random(6)
s = calm(rng) + [failed(DEPLOY - 7 * MINUTE, 0, ms=3443, via="edge"),          # the hour before: 1 no answer
                 failed(DEPLOY + 881, 502), failed(DEPLOY + 881, 502),         # the restart second
                 failed(DEPLOY + 7 * MINUTE, 0, route="api.diag", ms=63917)]  # the phone slept
out = release_check(s)
check("12-05: 2 × 502 while the app restarted + 1 phone asleep is no worse", out.startswith("[trunk] ✓"), out)
check("…the restart's failures are told, not counted", "(the units restarting, not counted): 2 failed" in out
      and "5xx per hour: 0 → 0" in out, out)
check("…'no answer' is its own row, never a 5xx", "no answer (the client left first) per hour: 1 → 1" in out, out)
check("…an hour against an hour, never × 4", "first hour" in out and "→ 12" not in out, out)
out = release_check(s, None)
check("no deploy record (an older hub-units.sh): the restart second is still skipped", out.startswith("[trunk] ✓"), out)

# 7. a brain deploy: the app answers 503 (draining) and 502 while the brain restarts (~65 s)
REC_BRAIN = [{"id": "test-rel", "switch_ms": DEPLOY, "up_ms": DEPLOY + 65_000, "ok": True}]
rng = random.Random(7)
restart = [failed(DEPLOY + i * 2000, 503 if i % 2 else 502, route="api.session.messages") for i in range(30)]
out = release_check(calm(rng) + restart, REC_BRAIN)
check("a brain restart's 30 × 502/503 (before it answered again) are no regression", out.startswith("[trunk] ✓"), out)

# 8. real regressions stay loud
rng = random.Random(8)
late = [failed(DEPLOY + 2 * MINUTE + i * MINUTE, 503, route="api.session.messages") for i in range(30)]
out = release_check(calm(rng) + late, REC_BRAIN)
check("the same 30 × 503 AFTER the deploy answered again: worse", "! worse after release test-rel: 5xx" in out
      and "5xx per hour: 0 → 30" in out, out)
rng = random.Random(81)
three = [failed(UP + (10 + 15 * i) * MINUTE, 500, route="api.artifact") for i in range(3)]
out = release_check(calm(rng) + three)
check("three real 500s in the hour after, none before: worse", "! worse after release test-rel: 5xx" in out, out)
rng = random.Random(82)
out = release_check(calm(rng) + three[:2])
check("…two: below the floor (the owner's devices see 0–2 an hour), not flagged", out.startswith("[trunk] ✓")
      and "5xx per hour: 0 → 2" in out, out)
rng = random.Random(83)
already = [failed(DEPLOY - (5 + 10 * i) * MINUTE, 500) for i in range(4)] + [failed(UP + (5 + 10 * i) * MINUTE, 500) for i in range(5)]
out = release_check(calm(rng) + already)
check("5 after against 4 before (not 1.5×): not flagged", out.startswith("[trunk] ✓") and "5xx per hour: 4 → 5" in out, out)
rng = random.Random(84)
hang = [failed(DEPLOY - 30 * MINUTE, 0, ms=40_000), failed(DEPLOY - 10 * MINUTE, 0, ms=40_000)] \
    + [failed(UP + MINUTE + i * 2 * MINUTE, 0, route="api.session.messages", ms=60_000) for i in range(25)]
out = release_check(calm(rng) + hang)
check("a release whose answers never come (25 no-answers against 2): worse, as 'no answer'",
      "! worse after release test-rel: no answer" in out and "5xx" not in out.split("(")[0], out)

# 9. the next release 20 minutes later: this one's counts are told, not compared, never × 3
REC2 = REC + [{"id": "next", "switch_ms": DEPLOY + 20 * MINUTE, "up_ms": DEPLOY + 20 * MINUTE + 2500, "ok": True}]
rng = random.Random(9)
out = release_check(calm(rng) + [failed(DEPLOY + 5 * MINUTE + i * 1000, 500) for i in range(2)]
                    + [failed(DEPLOY + 20 * MINUTE + 900, 502)] * 2, REC2)
check("replaced after 20 min: counts told, not compared", out.startswith("[trunk] ✓") and "counts not compared" in out
      and "5xx: 0 in 60 min → 2 in 20 min" in out, out)

# 10. an earlier release's restart inside the hour before is cut out of the baseline
REC0 = [{"id": "prev", "switch_ms": DEPLOY - 40 * MINUTE, "up_ms": DEPLOY - 40 * MINUTE + 65_000, "ok": True}] + REC
rng = random.Random(10)
prev_restart = [failed(DEPLOY - 40 * MINUTE + i * 2000, 503) for i in range(30)]
out = release_check(calm(rng) + prev_restart + three, REC0)
check("an earlier restart's 30 × 503 do not raise the baseline: 3 real 500s after are still worse",
      "! worse after release test-rel: 5xx" in out and "5xx per hour: 0 → 3" in out, out)
# …and a release 4 minutes after the one before still has its hour before (11-23 1538 → 1639)
REC4 = [{"id": "prev", "switch_ms": DEPLOY - 4 * MINUTE, "up_ms": DEPLOY - 4 * MINUTE + 2500, "ok": True}] + REC
rng = random.Random(101)
out = release_check(calm(rng) + three, REC4)
check("a release 4 min after the one before: compared against the hour before, less that restart",
      "no baseline" not in out and "! worse after release test-rel: 5xx" in out, out)

# 12. a newer release that failed and went back to this one is a restart inside its hour, not its end
REC_BACK = REC + [{"id": "newer", "switch_ms": DEPLOY + 30 * MINUTE, "up_ms": DEPLOY + 31 * MINUTE, "ok": False}]
rng = random.Random(12)
back = [failed(DEPLOY + 30 * MINUTE + i * 2000, 502) for i in range(20)]
out = release_check(calm(rng) + back, REC_BACK)
check("a newer release that failed and came back: its restart skipped, this one's hour still whole",
      out.startswith("[trunk] ✓") and "first hour" in out and "5xx per hour: 0 → 0" in out, out)
out = release_check(calm(rng) + back + three, REC_BACK)
check("…and a real rise in that hour is still worse", "! worse after release test-rel: 5xx" in out, out)

# 13. same source: the VPS's own records of the same failed requests (once its numbers come home,
# here only in the hour after) are not counted again
rng = random.Random(13)
vps_copy = [dict(f, _src="ap", via="edge") for f in three]
out = release_check(calm(rng) + three[:2] + [dict(f, _src="ap", via="edge") for f in three[:2]])
check("the VPS's copy of the same 2 failures does not make them 4 (bridge records only)",
      out.startswith("[trunk] ✓") and "5xx per hour: 0 → 2" in out, out)
out = release_check(calm(rng) + three + vps_copy)
check("…and 3 real ones are still 3, worse", "! worse after release test-rel: 5xx" in out and "5xx per hour: 0 → 3" in out, out)

# 11. hub-units.sh writes the record this script reads (the same fields, one JSON line per switch)
with tempfile.TemporaryDirectory() as tmp:
    fn = subprocess.run(["sed", "-n", "/^deploy_record()/,/^}/p", os.path.join(HERE, "hub-units.sh")], capture_output=True, text=True, check=True).stdout
    subprocess.run(["bash", "-c", fn + '\nset -euo pipefail; LOGS="$1"; deploy_record 20261205-1758-f33c52c7 1796489891182 true "deploy: hub-app hub-app-tailnet"',
                    "_", tmp], check=True, timeout=10)
    import importlib.util
    spec = importlib.util.spec_from_file_location("trunk_report", TOOL)
    tr = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tr)
    got = tr.read_deploys(os.path.join(tmp, "deploys.jsonl"))
    check("hub-units.sh's deploy record is read back (id, switch, up)", len(got) == 1 and got[0]["id"] == "20261205-1758-f33c52c7"
          and got[0]["switch_ms"] == 1796489891182 and isinstance(got[0]["up_ms"], int) and got[0]["up_ms"] > got[0]["switch_ms"], str(got))

# ---- the day report: tokens and the phone channel (12-02: "20 refreshes came after the token had
# expired" and "61 phone channel(s) cut for an expired token", both amber, both by design but 3)

def day_flags(events):
    """flags() of the day report for 2026-12-02 over these bridge + app events."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("trunk_report", TOOL)
    tr = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tr)
    with tempfile.TemporaryDirectory() as tmp:
        d = os.path.join(tmp, "obs")
        os.makedirs(d)
        for e in sorted(events, key=lambda e: e["ts"]):
            day = dt.datetime.fromtimestamp(e["ts"] / 1000, dt.timezone.utc).date().isoformat()
            src = "app" if e.get("kind") == "refresh" and e.get("src") == "app" else "bridge"
            e["t"] = dt.datetime.fromtimestamp(e["ts"] / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            with open(os.path.join(d, f"{src}-events-{day}.jsonl"), "a") as f:
                f.write(json.dumps(e) + "\n")
        start, end = tr.local_day_bounds("2026-12-02")
        R = tr.analyze(d, start, end)
        return R, tr.flags(R), tr.page("2026-12-02", R)


T0 = int(dt.datetime(2026, 12, 2, 12, 0, tzinfo=dt.timezone.utc).timestamp() * 1000)
S = 1000
MIN = 60 * S


def at(t, kind, **kw):
    return {"kind": kind, "ts": T0 + t, "device": DEV, **kw}


# the phone comes back after an hour asleep: its offer refused, a refresh 66 min after the expiry
woke = [at(0, "deny", route="offer", src="offer", why="expired", hint="refresh"),
        at(0, "refresh", src="app", ok=True, lead_s=-3954, door="public"),
        at(1 * S, "offer", ms=40), at(2 * S, "peer.open", ms=600, path="tcp")]
# pages come and go every 3 min (navigation, a reloaded tab): each opens its own peer; the bridge
# keeps the old ones until their token runs out; the last one is idle when its token runs out
pages = [at(m * MIN + 2 * S, "peer.open", ms=600, path="tcp") for m in (3, 6)]
cuts = [at(15 * MIN + 32 * S, "cut", src="bridge", why="token expired", path="tcp", life_s=life)
        for life in (930, 750, 570)]  # opened at 0:02, 3:02, 6:02 — the first two were left behind
# a page in use meets the expiry: a transcript poll refused, the refresh 1 s late (app + bridge)
in_use = [at(40 * MIN, "deny", route="api.session.messages", src="bridge", why="expired", hint="refresh"),
          at(40 * MIN + 1 * S, "refresh", src="app", ok=True, lead_s=-1, door="public"),
          at(40 * MIN + 1 * S, "refresh", src="bridge", ok=True, lead_s=-1, via="tunnel")]

R, (red, amber, green), html = day_flags(woke + pages + cuts)
check("the phone coming back to a token that ran out while it slept is not amber",
      not any("refresh" in a for a in amber), str(amber))
check("peers cut for their expired token are not amber (no page was using them)",
      not any("cut" in a for a in amber), str(amber))
check("…and nothing else is flagged", not red and not amber, str((red, amber)))
check("the cuts left behind by pages that had gone are told apart (2 of 3)",
      R["peers"]["cuts_left_behind"] == 2 and "2 left behind by a page that had gone" in html,
      str(R["peers"].get("cuts_left_behind")))

R, (red, amber, green), html = day_flags(woke + pages + cuts + in_use)
check("a page in use that met the expiry is amber, counted once (app and bridge saw the same refresh)",
      "1 refresh(es) came after the token had expired while the phone was in use" in amber, str(amber))
check("…and the token row still counts every late refresh",
      R["tokens"]["refresh_late"] == 3 and "1 while in use" in html, str(R["tokens"].get("refresh_late")))

# ---- 12-16: the home's test requests stopped at the v1 switch (the v0 prober left with `[ap]`), and
# the day report and the watcher said nothing: no uptime line, no alert. A meter that runs and sends
# no test request must be said out loud, once, and recovery too.

def watch(obs, post=False):
    r = subprocess.run([sys.executable, "-I", TOOL, "--obs", obs, "--out", os.path.join(obs, "..", "art"), "watch"],
                       capture_output=True, text=True, timeout=60, check=False)
    return (r.stdout + r.stderr).strip()


def watch_obs(tmp, minutes, probe_ok):
    """An obs folder whose last `minutes` bridge minutes exist; `probe_ok` = probes (one per 5 min)."""
    import time
    now = int(time.time() * 1000)
    d = os.path.join(tmp, "obs")
    os.makedirs(d, exist_ok=True)
    day = dt.datetime.fromtimestamp(now / 1000, dt.timezone.utc).date().isoformat()
    with open(os.path.join(d, f"bridge-min-{day}.jsonl"), "a") as f:
        f.writelines(json.dumps({"ts": now - m * 60_000, "c": {}, "g": {"link": 1}, "h": {}}) + "\n" for m in range(minutes))
    with open(os.path.join(d, f"bridge-events-{day}.jsonl"), "a") as f:
        if probe_ok is not None:
            f.writelines(json.dumps({"kind": "probe", "from": "home", "ok": probe_ok, "ts": now - m * 60_000}) + "\n" for m in range(1, 28, 5))
    return d


with tempfile.TemporaryDirectory() as tmp:
    d = watch_obs(tmp, 30, None)
    out = watch(d)
    check("a meter that runs half an hour with no test request sent raises one alert",
          out.count("no test request was sent") == 1, out)
    check("…and says it once, not every 5 minutes", watch(d) == "", watch(d))
    watch_obs(tmp, 0, True)
    check("…and tells when they are back", "test requests are being sent again" in watch(d), "")

with tempfile.TemporaryDirectory() as tmp:
    d = watch_obs(tmp, 30, True)
    check("a meter whose test requests are being sent raises nothing", watch(d) == "", watch(d))

with tempfile.TemporaryDirectory() as tmp:
    d = watch_obs(tmp, 3, None)
    check("a bridge that has only just started (3 minutes) is not 'blind'", watch(d) == "", watch(d))

# ---- R1222-44 (12-22 night): ONE VPS outage 03:49–07:45 posted 38 "[trunk alert] the trunk is not
# answering since …" lines, one per 5-minute run, each with a later "since" (03:50, 03:55, 04:01, …):
# the outage was keyed by its first failure INSIDE the 30-minute window, which slides every run.
# One ongoing outage is one alert with its real start, then one "answers again" naming that start.

def watch_at(obs, now):
    """One watcher run at `now`, in process (a night is ~70 runs)."""
    import argparse, contextlib, importlib.util, io
    global _TR
    if "_TR" not in globals():
        spec = importlib.util.spec_from_file_location("trunk_report_w", TOOL)
        _TR = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_TR)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        _TR.cmd_watch(argparse.Namespace(obs=obs, out=os.path.join(obs, "..", "art"), post=False, now=now))
    return [l for l in out.getvalue().split("\n") if l]


def night(tmp, down_from, down_to, end, step=5 * 60_000):
    """Probes every 5 min (offset 1 s), failing in [down_from, down_to); bridge minutes all night."""
    d = os.path.join(tmp, "obs")
    os.makedirs(d, exist_ok=True)
    start = down_from - 2 * 3_600_000
    for ts in range(start, end, 60_000):
        day = dt.datetime.fromtimestamp(ts / 1000, dt.timezone.utc).date().isoformat()
        with open(os.path.join(d, f"bridge-min-{day}.jsonl"), "a") as f:
            f.write(json.dumps({"ts": ts, "c": {}, "g": {"link": 1}, "h": {}}) + "\n")
    for ts in range(start + 1_000, end, step):
        day = dt.datetime.fromtimestamp(ts / 1000, dt.timezone.utc).date().isoformat()
        ok = not (down_from <= ts < down_to)
        with open(os.path.join(d, f"bridge-events-{day}.jsonl"), "a") as f:
            f.write(json.dumps({"kind": "probe", "from": "home", "ok": ok, "ts": ts, **({} if ok else {"why": "timeout"})}) + "\n")
    return d


T0 = int(dt.datetime(2026, 12, 22, 2, 50, tzinfo=dt.timezone.utc).timestamp() * 1000)  # 03:50 CET
with tempfile.TemporaryDirectory() as tmp:
    down_to = T0 + 235 * 60_000  # back at 07:45 CET, ~4 h later
    d = night(tmp, T0, down_to, down_to + 3_600_000)
    said = []
    for run in range(T0 - 10 * 60_000, down_to + 3_600_000, 5 * 60_000):
        said += watch_at(d, run + 30_000)
    down = [l for l in said if "is not answering since" in l]
    back = [l for l in said if "answers again" in l]
    since = dt.datetime.fromtimestamp((T0 + 1_000) / 1000).strftime("%H:%M")
    check("one ongoing 4-hour outage raises ONE 'not answering' alert, not one per 5-minute run",
          len(down) == 1, "%d lines: %s" % (len(down), down[:4]))
    check("…its 'since' is when the trunk stopped answering", bool(down) and f"since {since}" in down[0], str(down[:1]))
    check("…and ONE 'answers again' that names the same start",
          len(back) == 1 and f"not answering since {since}" in back[0], str(back))
    check("…and nothing else all night (no 'was not answering' re-tell as the run slides out)",
          len(said) == 2, str(said))

# a second outage after the recovery is a new one, with its own start
with tempfile.TemporaryDirectory() as tmp:
    d = night(tmp, T0, T0 + 40 * 60_000, T0 + 3 * 3_600_000)
    second = T0 + 100 * 60_000
    for ts in range(second + 1_000, second + 50 * 60_000, 5 * 60_000):
        day = dt.datetime.fromtimestamp(ts / 1000, dt.timezone.utc).date().isoformat()
        rows = [r for r in open(os.path.join(d, f"bridge-events-{day}.jsonl"))]
        with open(os.path.join(d, f"bridge-events-{day}.jsonl"), "w") as f:
            for r in rows:
                v = json.loads(r)
                if v["ts"] == ts:
                    v.update(ok=False, why="connect")
                f.write(json.dumps(v) + "\n")
    said = []
    for run in range(T0 - 10 * 60_000, T0 + 3 * 3_600_000, 5 * 60_000):
        said += watch_at(d, run + 30_000)
    down = [l for l in said if "is not answering since" in l]
    back = [l for l in said if "answers again" in l]
    check("two outages an hour apart: two alerts, two recoveries", len(down) == 2 and len(back) == 2, str(said))

# a short blip (2 failed probes, back before the next run) is told once, not again as it slides out
with tempfile.TemporaryDirectory() as tmp:
    d = night(tmp, T0, T0 + 9 * 60_000, T0 + 2 * 3_600_000)
    said = []
    for run in range(T0 + 12 * 60_000, T0 + 2 * 3_600_000, 5 * 60_000):
        said += watch_at(d, run)
    check("a blip first seen after it ended is told once", len(said) == 1 and "was not answering" in said[0], str(said))

# ---- R1223-13 (12-22 12:30): the first watcher run after a deploy found the outage start the older
# code had left in .watch.json (07:29, a later failure of the 03:50 outage, which ended 07:55) and
# said "the trunk answers again (12:05; it was not answering since 07:29)": the first answer INSIDE its
# 30-minute window, not the first after the start. The recovery is the first answer after the start,
# and the start is the first failure of its run.
def hm(ms):
    return dt.datetime.fromtimestamp(ms / 1000).strftime("%H:%M")


with tempfile.TemporaryDirectory() as tmp:
    down_to = T0 + 245 * 60_000  # 07:55 CET
    d = night(tmp, T0, down_to, T0 + 9 * 3_600_000)
    stale = T0 + 1_000 + 220 * 60_000  # a failed test request at 07:30: the start the old code left
    with open(os.path.join(d, ".watch.json"), "w") as f:
        json.dump({"outage": stale, "seen": [f"outage:{stale}"]}, f)
    said = watch_at(d, T0 + 520 * 60_000 + 30_000)  # 12:30:30, the trunk answering since 07:55
    back = [l for l in said if "answers again" in l]
    check("an outage start left by older code: the recovery is the first answer after it, and its run's real start",
          len(back) == 1 and f"answers again ({hm(down_to + 1_000)}; it was not answering since {hm(T0 + 1_000)}" in back[0], str(said))
    check("…and nothing else is told", len(said) == 1, str(said))

with tempfile.TemporaryDirectory() as tmp:
    down_to = T0 + 60 * 60_000  # 04:50
    d = night(tmp, T0, down_to, T0 + 3 * 3_600_000)
    said = []
    for run in range(T0 - 10 * 60_000, down_to - 5 * 60_000, 5 * 60_000):
        said += watch_at(d, run + 30_000)
    # the watcher is off for 40 minutes (a deploy, a sleeping machine), then runs again
    later = watch_at(d, down_to + 40 * 60_000 + 30_000)
    check("a watcher that was off past the recovery names the first answer after the start, not the window's first",
          len(later) == 1 and f"answers again ({hm(down_to + 1_000)}; it was not answering since {hm(T0 + 1_000)}" in later[0], str(later))

# ---- R1223-15 (12-22 19:37): "the trunk is not answering since 19:37 (no-answer, 2 test requests
# failed)" named no root and no path, and was told as "the Mac root thor is down". The VPS had answered
# 504: the home root gave no reply. Every outage line names the root, the path, and what failed.
with tempfile.TemporaryDirectory() as tmp:
    d = night(tmp, T0, T0 + 15 * 60_000, T0 + 2 * 3_600_000)
    for f in glob.glob(os.path.join(d, "bridge-events-*.jsonl")):
        rows = [json.loads(r) for r in open(f)]
        with open(f, "w") as out:
            out.writelines(json.dumps({**v, "why": "no-answer"} if v.get("why") else v) + "\n" for v in rows)
    watch_at(d, T0 - 5 * 60_000)  # loads the module
    keep = (getattr(_TR, "ROOT_NAME", None), getattr(_TR, "VPS_NAME", None))
    _TR.ROOT_NAME, _TR.VPS_NAME = "omarchy", "ap.veraldar.org"
    try:
        down = watch_at(d, T0 + 11 * 60_000)
        back = watch_at(d, T0 + 21 * 60_000)
    finally:
        _TR.ROOT_NAME, _TR.VPS_NAME = keep
    want = f"[trunk alert] the trunk is not answering since {hm(T0 + 1_000)} (home root omarchy → ap.veraldar.org → omarchy: ap.veraldar.org answered, omarchy gave no reply (504); 3 test requests failed)"
    check("a no-answer alert names the root, the path and what failed (the VPS answered, the home root did not)",
          down == [want], str(down))
    check("…and its recovery names the root too", len(back) == 1 and "answers again" in back[0] and "home root omarchy → ap.veraldar.org → omarchy" in back[0], str(back))

# the day report: the same blind day is amber, not a silent missing line
import importlib.util
spec = importlib.util.spec_from_file_location("trunk_report", TOOL)
tr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tr)
with tempfile.TemporaryDirectory() as tmp:
    d = os.path.join(tmp, "obs")
    os.makedirs(d)
    with open(os.path.join(d, "bridge-min-2026-12-16.jsonl"), "w") as f:
        for m in range(90):
            f.write(json.dumps({"ts": int(dt.datetime(2026, 12, 16, 8, 0, tzinfo=dt.timezone.utc).timestamp() * 1000) + m * 60_000, "c": {}, "g": {"link": 1}, "h": {}}) + "\n")
    R = tr.analyze(d, *tr.local_day_bounds("2026-12-16"))
    red, amber, green = tr.flags(R)
    check("a day of meter minutes with no test request is amber 'the uptime line is blind'",
          any("uptime line is blind" in a for a in amber) and not any("up " in g for g in green), str((amber, green)))

# ---- the day report's line (12-17 friction: 12-16's "10 answers failed" and "dropped 3× (None)" left
# MAIN guessing; the page was one line of 19,326 characters, which the read tool cuts at 2,000)

def day_line(events, deploys, day="2026-12-16", tz="UTC"):
    """`trunk-report.py day` over these bridge events + deploy records (in zone `tz`): (line, page text)."""
    with tempfile.TemporaryDirectory() as tmp:
        d = os.path.join(tmp, "obs")
        os.makedirs(d)
        for e in sorted(events, key=lambda e: e["ts"]):
            e["t"] = dt.datetime.fromtimestamp(e["ts"] / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            with open(os.path.join(d, f"bridge-events-{day}.jsonl"), "a") as f:
                f.write(json.dumps(e) + "\n")
        with open(os.path.join(d, f"bridge-min-{day}.jsonl"), "w") as f:
            f.write(json.dumps({"ts": int(dt.datetime.fromisoformat(day).replace(tzinfo=dt.timezone.utc).timestamp() * 1000) + 3600_000, "c": {}, "g": {"link": 1}, "h": {}}) + "\n")
        dep = os.path.join(tmp, "deploys.jsonl")
        with open(dep, "w") as f:
            f.writelines(json.dumps(x) + "\n" for x in deploys)
        out = os.path.join(tmp, "art")
        r = subprocess.run([sys.executable, TOOL, "--obs", d, "--out", out, "--deploys", dep, "day", "--day", day],
                           capture_output=True, text=True, env={**os.environ, "TZ": tz})
        page = open(os.path.join(out, f"trunk-day-{day}.html")).read()
        return r.stdout.strip(), page


D0 = int(dt.datetime(2026, 12, 16, 0, 0, tzinfo=dt.timezone.utc).timestamp() * 1000)


def t(h, m, s=0, ms=0):
    return D0 + ((h * 60 + m) * 60 + s) * 1000 + ms


def stream(ts, st, route="api.session.messages", ms=0):
    return {"kind": "stream", "via": "tunnel", "route": route, "target": "app", "st": st, "in": 1, "out": 1, "ms": ms, "ts": ts}


# three deploy restarts (switch → answered again) and what happened around them, as on 12-16
deploys_1216 = [{"id": "r1", "switch_ms": t(8, 19, 24), "up_ms": t(8, 20, 28)},
                {"id": "r2", "switch_ms": t(11, 43, 8), "up_ms": t(11, 43, 14)},
                {"id": "r3", "switch_ms": t(22, 8, 52), "up_ms": t(22, 8, 55)}]
events_1216 = [stream(t(8, 20, 26), 502), stream(t(8, 20, 26), 502, "api.artifact"),   # restart 1: 2 × 502
               stream(t(8, 48, 28), 0, "api.file", 13215),                              # client left first
               stream(t(11, 43, 11), 0),                                                # restart 2
               stream(t(20, 26, 30), 0),                                                # client left first
               stream(t(22, 8, 52, 884), 502, "api.roots"), stream(t(22, 8, 52, 938), 0),
               stream(t(22, 8, 53), 502), stream(t(22, 8, 53, 400), 502, "api.diag"),  # restart 3: 4
               stream(t(22, 49, 40), 0),                                                # client left first
               stream(t(9, 0), 200), stream(t(9, 1), 404)]
events_1216 += [{"kind": "link.down", "ts": t(11, 44, 6), "why": None, "up_s": 55},    # one minute after restart 2's first link-up
                {"kind": "link.down", "ts": t(12, 50, 18), "why": None, "up_s": 3971},
                {"kind": "link.down", "ts": t(15, 36, 53), "why": None, "up_s": 9883}]
line, page_txt = day_line(events_1216, deploys_1216)
want = "[trunk] 2026-12-16: ! 10 failed: 7 in deploy restarts (08:20, 11:43, 22:08), 3 got no answer, requester left before the reply (api.file 08:48:28, api.session.messages 20:26:30, api.session.messages 22:49:40); drops 11:44 (deploy), 12:50, 15:36 — /api/artifact/trunk-day-2026-12-16.html"
check("the posted line says where the failures fell and when the channel dropped", line == want, line)
check("the page's own flags say the same split", "10 failed: 7 in deploy restarts (08:20, 11:43, 22:08), 3 got no answer, requester left before the reply (api.file 08:48:28, api.session.messages 20:26:30, api.session.messages 22:49:40)" in page_txt
      and "the channel dropped 3× — 11:44 (deploy), 12:50, 15:36" in page_txt, "no flag text")
check("a page's lines are cut by no reader: none passes 2,000 characters", max(len(l) for l in page_txt.split("\n")) < 2000,
      str(max(len(l) for l in page_txt.split("\n"))))

# without a deploy record nothing is a restart: every no-answer is the client leaving, every 5xx its own
line, _ = day_line(events_1216, [])
check("no deploy record: the split says so (first 3 no-answers named, the rest counted)",
      "10 failed: 5 got no answer, requester left before the reply (api.file 08:48:28, api.session.messages 11:43:11, api.session.messages 20:26:30, +2 more), 5 other 5xx" in line, line)
# 12-18: 288/288 test requests answered, and ONE phone request (POST /api/diag, 18:24:42) got no answer.
# The old line said "1 failed: 1 client left — /api/artifact/…" and MAIN read a client holding the page open.
one = [stream(t(18, 24, 42), 0, "api.diag", 14329)] + [{"kind": "probe", "from": "home", "ok": True, "ms": 120, "ts": t(0, 0) + i * 300_000} for i in range(288)]
line, page_txt = day_line(one, [])
check("one no-answer reads as one request: route and time, no 'client left'",
      "! 1 failed: 1 got no answer, requester left before the reply (api.diag 18:24:42) — /api/artifact/" in line
      and "client left" not in line and "client left" not in page_txt, line)
# a day with a long one-minute strip (300 test requests) still reads line by line
probes = [{"kind": "probe", "from": "home", "ok": True, "ms": 120, "ts": t(0, 0) + i * 300_000} for i in range(288)]
_, page_txt = day_line(events_1216 + probes, deploys_1216)
check("a full day of test requests is one line a block too", max(len(l) for l in page_txt.split("\n")) < 2000
      and page_txt.count("\n") > 288, str(max(len(l) for l in page_txt.split("\n"))))
# only a deploy-caused failure, one restart: singular
line, _ = day_line([stream(t(11, 43, 11), 0), stream(t(11, 43, 12), 502)], deploys_1216)
check("one restart reads in the singular", "2 failed: 2 in deploy restart (11:43)" in line and "drops" not in line, line)

# the real 12-16 meter files, when they are still on this machine (the machine's own zone: CET)
real = os.path.expanduser("~/.local/share/yggdrasil/hub/obs")
# ---- R1225-26 (12-24 19:15, #8870): "[trunk alert] the channel to the VPS went down at 19:08 (None) and stayed
# down over 2 minutes" — a link.down with no `why` printed Python's None raw into the owner's chat.
with tempfile.TemporaryDirectory() as tmp:
    d = night(tmp, T0, T0, T0 + 3_600_000)  # a trunk that answers all night: only the link event below
    day = dt.datetime.fromtimestamp((T0 + 600_000) / 1000, dt.timezone.utc).date().isoformat()
    with open(os.path.join(d, f"bridge-events-{day}.jsonl"), "a") as f:
        f.write(json.dumps({"kind": "link.down", "ts": T0 + 600_000, "why": None, "up_s": 3971}) + "\n")
        f.write(json.dumps({"kind": "link.down", "ts": T0 + 900_000, "why": "silent", "up_s": 12}) + "\n")
    said = [l for l in watch_at(d, T0 + 1_500_000) if "went down at" in l]
    at = lambda ms: dt.datetime.fromtimestamp(ms / 1000).strftime("%H:%M")
    check("a link drop with no recorded cause says no '(None)'",
          f"[trunk alert] the channel to the VPS went down at {at(T0 + 600_000)} and stayed down over 2 minutes" in said
          and not any("None" in l for l in said), str(said))
    check("…and one with a cause still names it",
          f"[trunk alert] the channel to the VPS went down at {at(T0 + 900_000)} (silent) and stayed down over 2 minutes" in said, str(said))

real_deploys = os.path.expanduser("~/.local/share/yggdrasil/hub/logs/deploys.jsonl")
if os.path.exists(os.path.join(real, "bridge-events-2026-12-16.jsonl")) and os.path.exists(real_deploys):
    with tempfile.TemporaryDirectory() as out:
        r = subprocess.run([sys.executable, TOOL, "--obs", real, "--out", out, "--deploys", real_deploys, "day", "--day", "2026-12-16"],
                           capture_output=True, text=True, env={**os.environ, "TZ": "Europe/Zurich"})
        check("the real 12-16 files: 10 failed, 7 in deploy restarts, 3 got no answer (routes and times named)",
              "! 10 failed: 7 in deploy restarts (08:20, 11:43, 22:08), 3 got no answer, requester left before the reply (api.file 08:48:28, api.session.messages 20:26:30, api.session.messages 22:49:40); drops 11:44 (deploy), 12:50, 15:36 —" in r.stdout, r.stdout + r.stderr)
        real_page = open(os.path.join(out, "trunk-day-2026-12-16.html")).read()
        check("…and its page has no line over 2,000 characters", max(len(l) for l in real_page.split("\n")) < 2000)
else:
    print("SKIP the real 12-16 files are not on this machine")

print("trunk-report release-check: %d failed" % len(FAILS) if FAILS else "trunk-report release-check: all passed")
sys.exit(1 if FAILS else 0)
