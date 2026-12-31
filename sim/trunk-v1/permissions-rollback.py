#!/usr/bin/env python3
"""permissions-rollback.py — the way back: a trunk whose permissions were saved is put back on an older binary,
on the same database, and then forward again. Nobody is signed out, and the rules stand again afterwards.

    permissions-rollback.py --bin NEW --old OLD
"""
import argparse, importlib.util, json, os, shutil, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from trunklib import Client, Trunk  # noqa: E402

spec = importlib.util.spec_from_file_location("claim_admin", os.path.join(HERE, "claim-admin.py"))
claim_admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(claim_admin)

ap = argparse.ArgumentParser()
ap.add_argument("--bin", required=True)
ap.add_argument("--old", required=True)
a = ap.parse_args()
red = 0


def check(name, ok, got=None):
    global red
    red += not ok
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  got %r" % (got,))[:300], flush=True)


base = os.environ.get("TMPDIR") or os.path.expanduser("~/.cache/trunk-v1/tmp/idp")
os.makedirs(base, exist_ok=True)
root = tempfile.mkdtemp(prefix="trunk-v1-back-", dir=base)
t = Trunk(a.bin, root, fast=False)
t.start()
try:
    who, admin = claim_admin.claim(t.public_url, t.ctl_prefix)
    phone = Client(t.public_url)
    ok, out = t.ctl("pair-qr")
    r = phone.post("/t/pair/redeem", {"token": json.loads(out)["url"].split("t=")[1].split("&")[0]})
    check("a phone joins by QR", r.status == 200, r)
    rule = {"every": dict(get=True, post=False, patch=False, delete=False), "roots": {}, "join": True, "branches": True}
    r = admin.signed("PUT", "/t/roles", {"user": rule, "recovery": who["recovery_codes"][0]})
    check("the new trunk saves a rule", r.status == 200 and r.j("state") == "saved", r)
    sees = lambda: len(phone.signed("GET", "/t/devices").j("devices") or [])
    check("…in force: the phone sees both branches", sees() == 2, sees())

    t.stop()
    t.bin = a.old
    t.start()
    check("the older trunk opens the same database", Client(t.public_url).get("/t/state").status == 200)
    for name, c in (("admin", admin), ("phone", phone)):
        r = c.signed("GET", "/t/me")
        check("…the %s is still signed in" % name, r.status == 200, r)
    check("…it knows no such page", admin.signed("GET", "/t/roles").status == 404)
    check("…the phone sees itself alone, as before", sees() == 1, sees())

    t.stop()
    t.bin = a.bin
    t.start()
    r = admin.signed("GET", "/t/roles")
    check("forward again: the rule stands as saved", r.j("state") == "saved" and (r.j("user") or {}).get("every") == rule["every"], r)
    check("…in force", sees() == 2, sees())
finally:
    t.stop()
if not red:
    shutil.rmtree(root, ignore_errors=True)
print("PERMISSIONS ROLLBACK: " + ("%d red" % red if red else "all green"))
sys.exit(1 if red else 0)
