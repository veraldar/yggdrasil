#!/usr/bin/env python3
"""permissions-chain.py — a rule saved on the trunk holds on a root's real app, through the whole chain:
trunk → the root's bridge (signed, over /t/root) → trunk-state.json → the app's gate. Run by
`G51_PERMS=1 G51_DRY_RUN=1 sim/trunk-v1-twin-e2e.sh` (a trunk, a home root with app and brain, a second root).

    permissions-chain.py --url TRUNK --admin admin.json --ctl "trunk trunk-ctl --sock S" --home ID --other ID
"""
import argparse, json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from trunklib import Client, ctl  # noqa: E402

ap = argparse.ArgumentParser()
for k in ("url", "admin", "ctl", "home", "other"):
    ap.add_argument("--" + k, required=True)
a = ap.parse_args()
who = json.load(open(a.admin))
codes = list(who["recovery_codes"])
red = 0


def check(name, ok, got=None):
    global red
    red += not ok
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else "  got %r" % (got,))[:400], flush=True)


def until(fn, s=5.0):
    """seconds until fn() holds, or None"""
    t0 = time.monotonic()
    while time.monotonic() - t0 < s:
        if fn():
            return time.monotonic() - t0
        time.sleep(0.05)
    return None


admin = Client(a.url)
admin.jar = {k: (v, "/t/auth" if k == "bifrost_refresh" else "/") for k, v in who["cookies"].items()}
ok, out = ctl(a.ctl.split(), "pair-qr")
phone = Client(a.url)
r = phone.post("/t/pair/redeem", {"token": json.loads(out)["url"].split("t=")[1].split("&")[0]})
check("a phone joins by QR as a user", r.status == 200 and r.j("device", {}).get("role") == "member", r)

ON, SEE_ADD = dict(get=True, post=True, patch=True, delete=True), dict(get=True, post=True, patch=False, delete=False)


def save(every, roots=None):
    r = admin.signed("PUT", "/t/roles", {"user": {"every": every, "roots": roots or {}, "join": True, "branches": False}, "recovery": codes.pop()})
    check("an admin saves", r.status == 200, r)


def session(c, title):
    r = c.signed("POST", "/api/session", {"title": title})
    d = r.data if isinstance(r.data, dict) else {}
    return r, d.get("id") or (d.get("session") or {}).get("id")


names = lambda c: {x.get("id") for x in (c.signed("GET", "/api/roots").j("roots") or [])}
rename = lambda c, sid, t="renamed": c.signed("PATCH", "/api/session/" + sid, {"title": t}).status

# ---- nothing saved: a user branch does what it did
r, one = session(phone, "perms one")
check("nothing saved: a phone adds a session", r.status in (200, 201) and bool(one), r)
check("nothing saved: …renames it", rename(phone, one) == 200)
check("nothing saved: …and sees both roots' names", until(lambda: a.other in names(phone)) is not None, names(phone))

# ---- see and add everywhere, the other root hidden
save(SEE_ADD, {a.other: {"get": False}})
took = until(lambda: rename(phone, one) == 403)
check("the phone may not change any more, %s s after the save" % (took and round(took, 2)), took is not None, rename(phone, one))
r = phone.signed("PATCH", "/api/session/" + one, {"title": "x"})
check("…the root says why", r.j("why") == "role" and r.j("verb") == "patch", r)
check("…nor remove", phone.signed("DELETE", "/api/session/" + one).status == 403)
check("…it still sees the session", phone.signed("GET", "/api/session/" + one).status == 200)
r, two = session(phone, "perms two")
check("…and still adds one", r.status in (200, 201) and bool(two), r)
check("the hidden root is in no list", a.other not in names(phone), names(phone))
r = phone.signed("GET", "/t/me/roots")
check("…nor in the trunk's", r.status == 200 and a.other not in json.dumps(r.data), r)
r = phone.signed("GET", "/api/roots/%s/tree" % a.other)
check("…and its own pages are refused", r.status == 403, r)
check("an admin is not limited: renames", rename(admin, one, "by admin") == 200)
check("…and sees the hidden root", a.other in names(admin), names(admin))

# ---- home hidden too: the phone has no door left
check("the phone still lists its sessions", phone.signed("GET", "/api/session").status == 200)
save(dict(get=False, post=False, patch=False, delete=False))
took = until(lambda: phone.signed("GET", "/api/session").status in (403, 503))
check("nothing seen: the app is shut to the phone, %s s after the save" % (took and round(took, 2)), took is not None, phone.signed("GET", "/api/session"))
check("…not to an admin", admin.signed("GET", "/api/session").status == 200)

# ---- back on, and a role given is a limit gone
save(ON)
check("all on again: the phone renames", until(lambda: rename(phone, one) == 200) is not None, rename(phone, one))
check("an admin removes", admin.signed("DELETE", "/api/session/" + one).status in (200, 204))
print("PERMISSIONS CHAIN: " + ("%d red" % red if red else "all green"))
sys.exit(1 if red else 0)
