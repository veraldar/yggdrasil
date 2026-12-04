#!/usr/bin/env python3
"""result.py — the onboarding walk's book-keeping: checks and steps as they happen, then result.json.

    result.py init    STATE DIST VERSION ROUTER HAND_ICE TRUNK_ARGS COMMIT
    result.py restep  STATE STEP                       (a --step re-check: its earlier checks are replaced)
    result.py world   STATE T0 T1
    result.py check   STATE STEP ID STATUS BREAKS WHAT DETAIL [EVIDENCE…]   STATUS green | red | observed
    result.py step    STATE STEP TITLE T0 T1 BUDGET
    result.py finish  STATE done|timeout N upto|one [T0 T1]   → result.json; exit 0 = every gating check green
    result.py replay  RESULT.json NAME CHECK_ID         → one JSON line: was that check red?
    result.py replay-summary REPLAY.jsonl

A red check whose breaks include one in known-gaps.txt (next to this file) is "known-gap". Non-gating: status
"observed" (break #9) and the read-only live match (id "live")."""
import hashlib, json, os, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
STEPS = ["sig", "1", "2", "3", "4", "5", "6", "7", "8", "8v", "live", "9"]
NON_GATING = {"live"}
BREAKS = {  # spec rev 2 §2, and what the walk found since
    "1": "the door reached cc-live, not the app (two parts on one port) — fixed in 1.1.1",
    "2": "a re-run on a removed computer kept the old identity and said success",
    "3": "the installer said \"link connecting…\": it looks once, too early",
    "4": "the server's front door could not pass the phone's line: trunk.sh never sets listen_ice / ice_owner_from",
    "5": "a dead claim link says only \"not valid (expired or used)\": not which, not what to do",
    "6": "Firefox dropped the computer's answers (loopback XOR-MAPPED-ADDRESS) — fixed in 1.1.2",
    "7": "with a screen, the installer opens the computer's own browser; no QR to the phone (known gap)",
    "8": "passkey account asked for 6 digits it never had (parked)",
    "9": "phone lost its sign-in after pairing (observe only)",
    "10": "NEW (walk, 3 Dec): root.sh:433 unsets YGG_UPSTREAM_API_KEY before :618 writes brain.env — the brain has no model key, no message is ever answered (step 8; 1.1.0, 1.1.1, 1.1.2)",
    "10b": "root.sh:441 skips the model step on re-run/--update when brain.env already has a base URL without a key — a 1.1.1 box updated to 1.1.3 still has no key (step B.use; 1.1.3)",
    "13": "the desktop door's 'continue here' QR carries no session hand-off token — scanning it on a phone hits /login instead of landing signed in (step 8; 1.1.4)",
}


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def gaps():
    g = {}
    try:
        for ln in open(os.path.join(HERE, "known-gaps.txt")):
            ln = ln.strip()
            if ln and not ln.startswith("#"):
                n, _, why = ln.partition("\t")
                g[n.strip()] = why.strip()
    except OSError:
        pass
    return g


def jl(path):
    out = []
    try:
        for ln in open(path):
            if ln.strip():
                out.append(json.loads(ln))
    except OSError:
        pass
    return out


def append(path, obj):
    with open(path, "a") as f:
        f.write(json.dumps(obj) + "\n")


def color(st):
    return {"green": "\033[32m", "red": "\033[31m", "known-gap": "\033[33m", "observed": "\033[36m"}.get(st, "") + st + "\033[0m"


def main(a):
    cmd = a[0]
    if cmd == "init":
        st, dist, ver, router, hand, targs, commit = a[1:8]
        targs_default = (a[8] if len(a) > 8 else "1") == "1"
        from_ver = a[9] if len(a) > 9 else ""
        upgrade_path = a[10] if len(a) > 10 else ""
        files = {f: sha(os.path.join(dist, f)) for f in sorted(os.listdir(dist))
                 if os.path.isfile(os.path.join(dist, f)) and not f.startswith("walk-result.json")}
        meta = {"version": ver, "dist": dist, "dist_sha256": files, "sni_443": {"file": router, "sha256": sha(router),
                "is_dist_copy": files.get("sni-443.py") == sha(router)},
                "replay_hand_ice": hand == "1", "trunk_args": targs, "trunk_args_default": targs_default, "walk_commit": commit,
                "known_gaps": gaps(), "breaks": BREAKS, "started": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                "fakes": {
                    "github": "a local file server with the dist's files (TRUNK_RELEASES / YGG_RELEASES point at it)",
                    "ca": "Pebble (Let's Encrypt's test CA); its root is in the computer's system store and the phone's browsers",
                    "tls_pin": "the computer's bridge pins the Caddy leaf (YGG_TRUNK_PIN): a Pebble certificate is not in its web PKI roots",
                    "dns": "docker network aliases; every party has its own address (never 127.0.0.1 between parties)",
                    "model": "root/mock/mock_upstream.py at model.walk.test:18397, given by --upstream-env",
                    "phone": "Playwright Chromium 153 (Pixel 7) and Firefox 155 at phone size; no iPhone",
                    "authenticator": "TOTP computed in the test; the trunk's check is real (each 30 s code once, ±1 step): the walk uses the oldest free step and waits when none is",
                    "clock": "the 600 s claim link is aged in the trunk's own database, never waited out",
                    "screen": "the computer's xdg-open records what it opens (no browser runs there)",
                    "home_supervisor": "the computer runs root.sh's nohup supervisor (no systemd --user in the box)"}}
        if from_ver:
            meta["from_version"] = from_ver
            meta["upgrade_path"] = upgrade_path or "all"
        os.makedirs(st, exist_ok=True)
        json.dump(meta, open(os.path.join(st, "meta.json"), "w"), indent=1)
        for f in ("checks.jsonl", "steps.jsonl"):
            open(os.path.join(st, f), "w").close()
        return 0
    if cmd == "restep":
        st, step = a[1:3]
        for f in ("checks.jsonl", "steps.jsonl"):
            p = os.path.join(st, f)
            rows = [r for r in jl(p) if str(r.get("step")) != step]
            with open(p, "w") as fh:
                for r in rows:
                    fh.write(json.dumps(r) + "\n")
        return 0
    if cmd == "world":
        st, t0, t1 = a[1:4]
        m = json.load(open(os.path.join(st, "meta.json")))
        m["world_seconds"] = round(float(t1) - float(t0), 1)
        json.dump(m, open(os.path.join(st, "meta.json"), "w"), indent=1)
        print("    world up in %.1f s" % m["world_seconds"])
        return 0
    if cmd == "check":
        st, step, cid, status, breaks, what, detail = a[1:8]
        ev = [e for e in a[8:] if e]
        br = [b for b in breaks.split(",") if b]
        g = gaps()
        if status == "red" and any(b in g for b in br):
            status = "known-gap"
        if cid in NON_GATING and status == "red":
            status = "red"
        rec = {"step": step, "id": cid, "status": status, "breaks": br, "what": what, "detail": detail, "evidence": ev,
               "at": time.time()}
        append(os.path.join(st, "checks.jsonl"), rec)
        print("  %-20s %s  %s" % (color(status), cid, what))
        print("  %-11s %s" % ("", detail[:400]))
        return 0
    if cmd == "step":
        st, step, title, t0, t1, budget = a[1:7]
        secs = round(float(t1) - float(t0), 1)
        append(os.path.join(st, "steps.jsonl"), {"step": step, "title": title, "seconds": secs, "budget": int(budget)})
        over = " — OVER BUDGET" if secs > int(budget) else ""
        print("    step %s took %.1f s (budget %s s)%s" % (step, secs, budget, over))
        return 0
    if cmd == "finish":
        st, mode, n, scope = a[1:5]
        t0, t1 = (a[5], a[6]) if len(a) > 6 else (None, None)
        meta = json.load(open(os.path.join(st, "meta.json")))
        checks = {}
        for r in jl(os.path.join(st, "checks.jsonl")):
            checks[r["id"]] = r            # the latest record of each check wins
        steps = {}
        for r in jl(os.path.join(st, "steps.jsonl")):
            steps[r["step"]] = r
        if scope == "one":
            expected = [n]
        elif scope == "list":
            expected = [x for x in n.split(",") if x]
        else:
            expected = [s for s in STEPS if s in ("sig", "live") or (s.isdigit() and int(s) <= int(n)) or (s == "8v" and int(n) >= 8)]
            if "live" not in steps and not any(c["step"] == "live" for c in checks.values()):
                expected = [s for s in expected if s != "live"]
        out_steps = []
        red = []
        for s in expected:
            cs = [c for c in checks.values() if c["step"] == s]
            gating = [c for c in cs if c["status"] != "observed" and c["id"] not in NON_GATING]
            if not cs:
                status = "red"
                cs = [{"id": s, "status": "red", "what": "the step did not run" + (" (self-timeout)" if mode == "timeout" else ""),
                       "breaks": [], "detail": "", "evidence": []}]
                red.append(s)
            elif any(c["status"] == "red" for c in gating):
                status = "red"
                red += [c["id"] for c in gating if c["status"] == "red"]
            elif any(c["status"] == "known-gap" for c in cs):
                status = "known-gap"
            elif s in NON_GATING and any(c["status"] == "red" for c in cs):
                status = "red"
            else:
                status = "green"
            breaks = sorted({b for c in cs for b in c.get("breaks", [])},
                            key=lambda x: (int("".join(ch for ch in x if ch.isdigit()) or 99), x))
            out_steps.append({"id": s, "title": (steps.get(s) or {}).get("title", s), "status": status,
                              "gating": s not in NON_GATING,
                              "seconds": (steps.get(s) or {}).get("seconds"), "budget": (steps.get(s) or {}).get("budget"),
                              "breaks": breaks,
                              "evidence": sorted({e for c in cs for e in c.get("evidence", [])}),
                              "checks": [{k: c.get(k) for k in ("id", "status", "breaks", "what", "detail", "evidence")} for c in cs]})
        total = round(float(t1) - float(t0), 1) if t0 else None
        ok = mode != "timeout" and not red
        res = {**meta, "finished": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "mode": mode, "scope": scope,
               "seconds_total": total, "seconds_steps": round(sum(x["seconds"] or 0 for x in out_steps), 1),
               "verdict": "GREEN" if ok else "RED", "red_checks": red,
               "known_gap_checks": [c["id"] for c in checks.values() if c["status"] == "known-gap"],
               "not_covered": ["iPhone / Safari", "passkey (break #8, parked by the owner)"],
               "steps": out_steps}
        json.dump(res, open(os.path.join(st, "result.json"), "w"), indent=1)
        print()
        print("%-9s %-24s %-10s %8s %7s  %s" % ("STEP", "", "STATUS", "SECONDS", "BUDGET", "BREAKS"))
        for x in out_steps:
            print("%-9s %-24s %-19s %8s %7s  %s" % (x["id"], x["title"][:24], color(x["status"]),
                  "-" if x["seconds"] is None else x["seconds"], x["budget"] or "-", ",".join("#" + b for b in x["breaks"])))
        print("world %s s · steps %s s · total %s s" % (meta.get("world_seconds"), res["seconds_steps"], total))
        print("result: %s" % os.path.join(st, "result.json"))
        print("ONBOARDING WALK: %s%s" % (res["verdict"], "" if ok else "  (red: %s)" % ", ".join(red)))
        return 0 if ok else 1
    if cmd == "replay":
        p, name, cids = a[1:4]
        try:
            r = json.load(open(p))
            allc = {c["id"]: c for s in r["steps"] for c in s["checks"]}
        except (OSError, ValueError):
            r, allc = None, {}
        seen = []
        for cid in cids.split(","):
            c = allc.get(cid)
            seen.append({"check": cid, "status": c and c["status"], "breaks": c and c["breaks"], "detail": c and c["detail"],
                         "evidence": c and c["evidence"], "seen_red": bool(c and c["status"] == "red")})
        print(json.dumps({"replay": name, "expected_red": seen, "seen_red": all(x["seen_red"] for x in seen), "result": p,
                          "verdict": r and r.get("verdict"), "red_checks": r and r.get("red_checks")}))
        return 0
    if cmd == "replay-summary":
        rows = jl(a[1])
        print(json.dumps({"replays": rows, "all_seen_red": all(r["seen_red"] for r in rows)}, indent=1))
        return 0
    print(__doc__)
    return 64


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
