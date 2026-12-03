#!/usr/bin/env python3
"""claim-dead-link.py — onboarding break #5 on a phone: a claim link that expired and one that a newer link
replaced each say plainly which it is and the exact way to a fresh link, on the /claim page itself.

A throwaway `bifrost-net trunk` (loopback, SHIPPED timers: no TRUNK_TEST_FAST), links made by its console
(`trunk-ctl claim-link`), the first aged the way the onboarding walk ages it (its expiry moved into the past in
trunk.db — the real expiry check runs), then Chromium as a Pixel 7 opens each link (claim-dead-link.cjs).

    sim/trunk-v1/claim-dead-link.py [--bin trunk/target/release/bifrost-net] [--node-path DIR]
Exit 0 = every check passed. Screenshots and the trunk's log stay in the printed directory.
"""
import argparse, json, os, sqlite3, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
import trunklib  # noqa: E402

FRESH = "sudo trunk-ctl claim-link --qr"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(REPO, "trunk/target/release/bifrost-net"))
    ap.add_argument("--node-path", default=os.environ.get("NODE_PATH") or os.path.expanduser("~/Work/tree-next/branch/node_modules"))
    a = ap.parse_args()
    base = os.environ.get("TMPDIR") or os.path.expanduser("~/.cache/trunk-v1/tmp")
    os.makedirs(base, exist_ok=True)
    work = tempfile.mkdtemp(prefix="claim-dead-", dir=base)
    t = trunklib.Trunk(a.bin, os.path.join(work, "trunk"), fast=False).start()
    fails = 0

    def check(ok, what, detail=""):
        nonlocal fails
        print(("ok   " if ok else "FAIL ") + what + ("" if ok else "  — " + detail))
        fails += 0 if ok else 1

    try:
        def link():
            ok, out = t.ctl("claim-link")
            if not ok or "#t=" not in out:
                raise RuntimeError("trunk-ctl claim-link: " + out)
            return out.splitlines()[0].strip()
        expired = link()
        db = sqlite3.connect(os.path.join(t.root, "trunk.db"), timeout=10)
        db.execute("UPDATE claim SET ticket_expires = ? WHERE id = 1", (int(time.time() * 1000) - 60_000,))
        db.commit()
        db.close()
        replaced = link()
        live = link()
        pages = [{"name": n, "url": u} for n, u in (("expired", expired), ("replaced", replaced), ("live", live))]
        env = dict(os.environ, NODE_PATH=a.node_path)
        out = subprocess.run(["node", os.path.join(HERE, "claim-dead-link.cjs"), work, json.dumps(pages)], env=env, capture_output=True, text=True, timeout=120)
        seen = {}
        for line in out.stdout.splitlines():
            try:
                r = json.loads(line)
                seen[r["name"]] = r
            except ValueError:
                pass
        if not seen:
            print(out.stdout[-2000:], out.stderr[-2000:])
        e, r, l = seen.get("expired", {}), seen.get("replaced", {}), seen.get("live", {})
        for name, s in (("expired", e), ("replaced", r), ("live", l)):
            check(not s.get("problems") and not s.get("wide"), "%s: the page loads at 360 px without a script error" % name, json.dumps(s)[:400])
        check(e.get("block") == "c-dead" and e.get("title") == "this claim link expired" and "10 minutes" in e.get("text", ""),
              "expired link: the phone reads 'this claim link expired' and that links last 10 minutes", json.dumps(e)[:400])
        check(r.get("block") == "c-dead" and r.get("title") == "a newer claim link replaced this one" and "only the newest link works" in r.get("text", ""),
              "replaced link: the phone reads 'a newer claim link replaced this one … only the newest link works'", json.dumps(r)[:400])
        for name, s in (("expired", e), ("replaced", r)):
            check(FRESH in s.get("text", ""), "%s link: the exact command for a fresh link is on the screen (%s)" % (name, FRESH), json.dumps(s)[:400])
            check(not s.get("json_on_screen"), "%s link: no raw JSON error on the screen" % name, json.dumps(s)[:400])
            check("#t=" not in s.get("url", "#t="), "%s link: the dead ticket is dropped from the address bar" % name, s.get("url", ""))
        check(l.get("block") == "c-approve", "the newest link opens the Approve step", json.dumps(l)[:400])
    finally:
        t.stop()
    print("claim-dead-link: %d failed · %s" % (fails, work))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
