#!/usr/bin/env python3 -I
"""requests-board-sync.py PORT — record owner (session) + git ref + note on the asks that became work,
through POST /asks/{id}. The mapping is hand-kept below (ask id tail → session tail, branch, commit):
the brain cannot know which child session did an ask. Commits are checked in ~/Work/tree-next; a commit
found in `main` gets the note "released (in main)". Idempotent. Run against the RIG, never the live brain."""
import json, subprocess, sys, urllib.request as u
import os
B = f"http://127.0.0.1:{sys.argv[1] if len(sys.argv) > 1 else 19700}"
GIT = ["git", "-C", os.environ.get("TREE_REPO", os.path.expanduser("~/Work/tree-next"))]
g = lambda p: json.load(u.urlopen(B + p))
asks = {a["id"][-6:]: a for a in g("/asks?limit=3000")}
ses = {s["id"][-6:]: s["id"] for s in g("/session")}
# ask tail: (session tail | None, branch | None, commit | None, note)
M = {
 "15af1e": (None, "artifact-copy-ui", "b37fe433", ""),
 "11f986": ("ca3f64", "settings-buttons-v21", "bfde7d2a", ""),
 "ea7018": ("2dcf8e", "requests-board-pwa", "051cc3cf", "built as a page in the app"),
 "01c3f5": ("2dcf8e", "requests-board-pwa", "051cc3cf", ""),
 "4b3432": (None, "owner-approval-flow", "0fe420bb", "waits for review"),
 "f6edfa": ("ca3f88", "roots-page-urls", "2676db1e", "artifacts key in the MAIN header"),
 "6b56b6": ("4c5413", "roots-page-urls", "d5b6f031", "artifacts key + /roots/ list + white background"),
 "9dbb6e": ("ca3f88", "roots-page-urls", "d6e5eabe", ""),
 "249587": ("ca3f88", "roots-page-urls", "d6e5eabe", ""),
 "7a938a": ("ca3f88", "roots-page-urls", "d6e5eabe", ""),
 "7df2b9": ("8f93d1", "prompt-propose-solution", "5fbc6bbc", ""),
 "3c6ee5": ("9773cf", "root-coord-pwa", "2fe4523a", "pitch deck simplified"),
 "d6a7aa": ("9773cf", "root-coord-pwa", "7f592c42", "odin geometric, archivist flat"),
 "1f6160": ("9773cf", "root-coord-pwa", "7f592c42", ""),
 "43284f": ("9773cf", "root-coord-pwa", "f8d62885", "Swiss badge removed from the top"),
 "f08985": (None, "icon-manifest", "e87a94d2", "triangle mark as the app icon"),
 "9844e7": (None, "icon-manifest", "e87a94d2", ""),
 "e4be7a": ("568f43", "v1-oauth-link", "425d6249", "password first, Google link after"),
 "f808f4": (None, "readme-frontpage", "d632718f", "GitHub front page rebuilt"),
 "351e14": ("f1659d", "tree-next", "3a066bd2", "release v0.9.2"),
 "1fe176": ("f1659d", "tree-next", "3a066bd2", "release v0.9.2"),
 "08898a": ("f1659d", "tree-next", "3a066bd2", "release v0.9.2"),
 "513801": ("d56b19", "engine-fallback-fix", "7a717145", ""),
 "72fb6d": ("d56b19", "engine-fallback-fix", "7a717145", ""),
 "a7fdd9": ("ae72cd", "fix-artifact-hang-public-door", "55371d11", "artifact open no longer hangs"),
 "b2e921": ("81dc38", "fix-artifact-hang-public-door", "55371d11", "deployed"),
 "0cb10d": ("e7fd35", "remove-far-vision", "4137a032", "far-vision removed"),
 "b35477": ("be73b7", None, None, "needs the Claude login (owner has re-logged in since) — rerun pending"),
 "8d8b62": ("e2a27f", None, None, "door-tree 401 on the phone — in progress"),
 "ab7716": (None, None, None, "new-root install rehearsal (session: New root install rehearsal)"),
 "0ed5e2": ("6418ae", None, None, "128 branches pushed, release aligned"),
}
for tail, (s, br, c, note) in M.items():
    a = asks.get(tail)
    if not a: print("missing ask", tail); continue
    body = {} if s else {"session": ""}  # no session known = the one it was typed in
    if s:
        if s not in ses: print("missing session", s); continue
        body["session"] = ses[s]
    if br and c:
        if subprocess.run(GIT + ["cat-file", "-e", c + "^{commit}"]).returncode: print("no commit", c); continue
        body["branch"], body["commit"] = br, c
        if subprocess.run(GIT + ["merge-base", "--is-ancestor", c, "main"]).returncode == 0:
            note = (note + " · " if note else "") + "released (in main)"
    if note: body["note"] = note
    if body:
        u.urlopen(u.Request(f"{B}/asks/{a['id']}", json.dumps(body).encode(), {"Content-Type": "application/json"})).read()
print("synced", len(M))
