#!/usr/bin/env python3
"""permissions.py — /trunk/permissions in Chromium at phone size, against a throwaway v1 trunk (18800–18899)
with seven roots, a second signed-in browser and a phone paired by QR (sim/trunk-v1/permissions.cjs).

    sim/trunk-v1/permissions.py [--bin trunk/target/release/trunk] [--out DIR]     exit 0 = all checks green
"""
import argparse, importlib.util, json, os, shutil, sqlite3, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from trunklib import REPO, Trunk  # noqa: E402

spec = importlib.util.spec_from_file_location("claim_admin", os.path.join(HERE, "claim-admin.py"))
claim_admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(claim_admin)

ROOTS = ["home", "hub", "Loki", "net", "home-lab", "sigyn", "thor"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(REPO, "trunk", "target", "release", "trunk"))
    ap.add_argument("--out", default=os.path.expanduser("~/.cache/trunk-v1/tmp/idp/permissions"))
    a = ap.parse_args()
    base = os.environ.get("TMPDIR") or os.path.expanduser("~/.cache/trunk-v1/tmp/idp")
    os.makedirs(base, exist_ok=True)
    os.makedirs(a.out, exist_ok=True)
    root = tempfile.mkdtemp(prefix="trunk-v1-perms-", dir=base)
    t = Trunk(a.bin, root, fast=False)
    t.start()
    code = 1
    try:
        who, _ = claim_admin.claim(t.public_url, t.ctl_prefix)
        t.stop()
        db = sqlite3.connect(os.path.join(root, "trunk.db"))
        for i, name in enumerate(ROOTS):
            db.execute(
                "INSERT INTO roots (id, name, hostname, os, arch, root_pub, wg_pub, wg_addr, peer_token_hash, enrolled_at)"
                " VALUES (?, ?, ?, 'linux', 'x86_64', ?, ?, ?, ?, 0)",
                (f"rt_{name}", name, name, f"pub_{i}", f"wg_{i}", f"10.77.0.{100 + i}", f"{i:02x}"),
            )
        db.commit()
        db.close()
        t.start()
        env = dict(os.environ, NODE_PATH=os.path.join(REPO, "branch", "node_modules"))
        code = subprocess.run(
            ["node", os.path.join(HERE, "permissions.cjs"), t.public_url, a.out, json.dumps(t.ctl_prefix)],
            input=json.dumps(who), text=True, env=env, timeout=170,
        ).returncode
    finally:
        t.stop()
    if code == 0:
        shutil.rmtree(root, ignore_errors=True)
    sys.exit(code)


if __name__ == "__main__":
    main()
