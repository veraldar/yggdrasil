#!/usr/bin/env python3
"""local-claim-test.py — dry run of proof/vps-browser.cjs claim + approve against a throwaway local
trunk (trunklib, http on 18800-18899): mint a claim link on the console, claim in Chromium, enroll a
fake root over the API, approve it in the browser. Exit 0 = both steps worked."""
import json, os, re, subprocess, sys, tempfile, time, urllib.request
HERE = os.path.dirname(os.path.abspath(__file__)); REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "sim", "trunk-v1"))
from trunklib import Trunk  # noqa: E402
binp = sys.argv[1]
base = os.path.expanduser("~/.cache/fix-ljoolq-ports/local")
root = tempfile.mkdtemp(prefix="lct-", dir=base)
t = Trunk(binp, root, fast=os.environ.get("LCT_FAST") == "1"); t.start()
env = dict(os.environ, NODE_PATH=os.path.expanduser("~/Work/tree-next/branch/node_modules"))
rc = 1
try:
    ok, out = t.ctl("claim-link")
    m = re.search(r"(https?://\S+/claim#t=\S+)", out)
    link = m.group(1) if m else None
    print("claim-link:", "minted" if link else "NO LINK: " + out[:200])
    link = re.sub(r"^https?://[^/]+", t.public_url, link)
    sec = os.path.join(root, "secret")
    r1 = subprocess.run(["node", os.path.join(HERE, "vps-browser.cjs"), "claim", link, sec], env=env, timeout=120).returncode
    if os.environ.get("LCT_FAST") == "1": time.sleep(15)   # past the (fast) fresh window: the approve needs a step-up
    # a fake root asks to join (keys from the binary, like root.sh)
    rk = subprocess.run([binp, "root-key", os.path.join(root, "root.key")], capture_output=True, text=True).stdout
    wk = subprocess.run([binp, "wg-key", os.path.join(root, "wg.key")], capture_output=True, text=True).stdout
    pub = lambda s: re.search(r'public_key = "(.*)"', s).group(1)
    body = json.dumps({"hostname": "lct-box", "os": "linux", "arch": "x86_64", "name": "lct-box", "root_pub": pub(rk), "wg_pub": pub(wk), "has_app": True}).encode()
    req = urllib.request.Request(t.public_url + "/t/roots/enroll", data=body, headers={"content-type": "application/json"}, method="POST")
    try: er = urllib.request.urlopen(req, timeout=10); print("enroll:", er.status)
    except urllib.error.HTTPError as e: print("enroll:", e.code, e.read()[:200])
    r2 = subprocess.run(["node", os.path.join(HERE, "vps-browser.cjs"), "approve", t.public_url, sec, "lct-box", "60"], env=env, timeout=120).returncode
    rc = 0 if r1 == 0 and r2 == 0 else 1
finally:
    t.stop()
print("local-claim-test:", "OK" if rc == 0 else "FAIL"); sys.exit(rc)
