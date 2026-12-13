#!/usr/bin/env python3
"""rig-roles-on-root.py <agents.json>... — a rig brain's agents file with every built-in work role
on the root engine (the brain's own upstream: the rig's mock_upstream.py), set the way an owner
sets it, so the brain keeps it (profiles.rs Profiles::engine_set; seed_missing_roles skips it).

Why: since 12-12 (5e2d0d69 seed_fresh, a7bd5606) a fresh root gives each work role the AI CLI the
box has installed. A rig brain on a developer box then runs the real `claude` — inside the rigs'
user namespaces as uid 0, which refuses --dangerously-skip-permissions — instead of the mock its
scenario is written for. The roles are read from FRESH_ROLE_ENGINES in root/src/profiles.rs, so a
role a later release adds is covered without editing this file. An existing file is left alone.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "root", "src", "profiles.rs")


def roles():
    text = open(SRC, encoding="utf-8").read()
    block = re.search(r"const FRESH_ROLE_ENGINES[^=]*=\s*&\[(.*?)\];", text, re.S)
    if not block:
        sys.exit(f"rig-roles-on-root: FRESH_ROLE_ENGINES not found in {SRC}")
    names = re.findall(r'\(\s*"([a-z_-]+)"\s*,', block.group(1))
    if not names:
        sys.exit("rig-roles-on-root: FRESH_ROLE_ENGINES lists no role")
    return names


def main(paths):
    if not paths:
        sys.exit("usage: rig-roles-on-root.py <agents.json>...")
    agent = {r: {"harness": "root"} for r in roles()}
    for p in paths:
        if os.path.exists(p):
            continue
        os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            json.dump({"agent": agent, "migrations": ["roles-1122"]}, f)


if __name__ == "__main__":
    main(sys.argv[1:])
