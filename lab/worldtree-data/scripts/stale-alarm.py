#!/usr/bin/env python3
"""After the nightly cycle: is the realms.json veraldar.org serves fresh? (12-16: runs were held 4 days and nobody saw it.)
Older than STALE_H (36 h; the page flags STALE at 24 h) → one line in nightly.log, a short note to the home root's
[MAIN] (once a day at most: the nightly runs once a day) and exit 1, so `systemctl --user --failed` shows it too."""
import datetime as dt
import json
import os
import sys
import urllib.request

STALE_H = float(os.environ.get("WT_STALE_H", 36))
URL = "https://veraldar.org/realms.json"
BRAIN = os.environ.get("WT_BRAIN", "http://127.0.0.1:4101")


def get(url, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": "worldtree-stale-alarm", "Cache-Control": "no-cache"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def main():
    try:
        updated = get(URL)["updated"]
        age_h = (dt.datetime.now(dt.timezone.utc)
                 - dt.datetime.strptime(updated, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)).total_seconds() / 3600
    except Exception as e:  # noqa: BLE001 — cannot read the live file is itself an alarm
        updated, age_h = f"unreadable ({e})", float("inf")
    if age_h <= STALE_H:
        print(f"stale-alarm: ok · live realms.json updated {updated} ({age_h:.1f} h)")
        return 0
    last = ""
    try:
        with open("ledger.jsonl") as f:
            last = json.loads(f.read().splitlines()[-1]).get("first_gate_failure") or ""
    except Exception:  # noqa: BLE001
        pass
    msg = (f"[worldtree nightly] veraldar.org/world-tree.html shows STALE: live realms.json updated {updated}"
           f" ({age_h:.0f} h ago). Last run held by gate: {last or '?'}. Log: ~/Work/bifrost/lab/worldtree-data/nightly.log,"
           f" gates: runs/<latest>/gates.json.")
    print("stale-alarm: STALE · " + msg)
    try:
        main_id = next(s["id"] for s in get(f"{BRAIN}/session", 10) if s.get("title") == "[MAIN]" and not s.get("parentID"))
        body = json.dumps({"parts": [{"type": "text", "text": msg}],
                           "meta": {"from": {"session": "worldtree-nightly", "title": "worldtree nightly"}}}).encode()
        urllib.request.urlopen(urllib.request.Request(f"{BRAIN}/session/{main_id}/message?async=1", data=body, method="POST",
                                                      headers={"Content-Type": "application/json"}), timeout=10).read()
        print(f"stale-alarm: told [MAIN] {main_id}")
    except Exception as e:  # noqa: BLE001
        print(f"stale-alarm: could not reach [MAIN]: {e}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
