#!/usr/bin/env python3
"""push-scan-test.py — real `git push`es through the installed hook, into a throwaway remote. No network,
no real key: HOME is a temporary folder with made-up settings. `--without` runs the same pushes with no
hook: every refusal below must then fail, or the test proves nothing."""
import os
import subprocess
import sys
import tempfile

SCAN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "push-scan.py")
WITHOUT = "--without" in sys.argv
LIVE = "Zq7" + "live0value1of2this3machine"  # in the made-up hub settings
SHAPE = "sk-ant-" + "api03-abcdefghij0123456789"
bad = []

with tempfile.TemporaryDirectory() as T:
    home, repo, wt, remote = (os.path.join(T, d) for d in ("home", "repo", "old", "remote.git"))
    conf = f"{home}/.config/yggdrasil"
    os.makedirs(f"{conf}/hub")
    open(f"{conf}/hub/brain.env", "w").write(f"YGG_MODEL_API_KEY={LIVE}\nYGG_LISTEN=127.0.0.1:4101\n")
    open(f"{conf}/push-scan.deny", "w").write("# private\nsomebody@example.org\n")
    env = {"HOME": home, "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0",
           **{f"GIT_{w}_{k}": v for w in ("AUTHOR", "COMMITTER") for k, v in (("NAME", "t"), ("EMAIL", "t@t"))}}

    def run(*a, cwd=repo, ok=True, **kw):
        r = subprocess.run(a, cwd=cwd, env={**env, **kw}, capture_output=True, text=True)
        if ok and r.returncode:
            sys.exit(f"{a}: {r.stderr}")
        return r

    def commit(files, msg="work", cwd=repo):
        for name, body in files.items():
            with open(os.path.join(cwd, name), "wb") as f:
                f.write(body if isinstance(body, bytes) else body.encode())
        run("git", "add", "-A", cwd=cwd)
        run("git", "commit", "-q", "--allow-empty", "-m", msg, cwd=cwd)

    def push(name, want, ref="HEAD:main", why="", cwd=repo, **kw):
        """want: True = goes through. A refused push is dropped, so the next case starts clean."""
        before = run("git", "rev-parse", "main", cwd=remote).stdout if os.path.exists(f"{remote}/refs/heads/main") else ""
        r = run("git", "push", "origin", ref, cwd=cwd, ok=False, **kw)
        good = (r.returncode == 0) == want and why in r.stderr and LIVE not in r.stderr + r.stdout
        if not want and before:
            good = good and run("git", "rev-parse", "main", cwd=remote).stdout == before
        print(("ok   " if good else "FAIL ") + name + ("" if good else f"\n     rc={r.returncode} {r.stderr[-600:]}"))
        if not good:
            bad.append(name)
        if not want:
            run("git", "reset", "-q", "--hard", "origin/main", cwd=cwd)

    os.makedirs(repo)
    run("git", "init", "-q", "--bare", "-b", "main", remote)
    run("git", "init", "-q", "-b", "main")
    run("git", "remote", "add", "origin", remote)
    commit({"a.txt": "hello\n", "old.txt": f"KEY={SHAPE}\n"}, "first")  # out before the hook existed
    run("git", "push", "-q", "origin", "main")
    run("git", "worktree", "add", "-q", "--detach", wt)
    if not WITHOUT:
        run("python3", SCAN, "--install")
        run("python3", SCAN, "--install")  # again: renews its own hook

    commit({"b.txt": "plain\n"})
    push("a clean push goes through", True)
    commit({"b.env": f"KEY={LIVE}\n"})
    push("a live key in a file", False, why="LIVE key of this machine (brain.env: YGG_MODEL_API_KEY)")
    commit({"b.env": f"KEY={LIVE}\n"})
    commit({"b.env": "KEY=\n"}, "take it out")
    push("a live key in an earlier commit of the push", False, why="LIVE key")
    commit({"c.txt": "c\n"}, f"use {LIVE}")
    push("a live key in a commit message", False, why="(commit message)")
    run("git", "tag", "-a", "v1", "-m", f"key {LIVE}")
    push("a live key in a tag's message", False, ref="v1", why="(tag message)")
    commit({"d.txt": f"x = '{LIVE}'  # push-scan: fake\n"})
    push("the fake mark does not excuse a live key", False, why="LIVE key")
    commit({"d.txt": f"x = '{SHAPE}'\n"})
    push("the shape of a key", False, why="looks like: Anthropic key")
    commit({"d.json": '{"k": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEF"}\n'})
    push("a private key inside JSON", False, why="looks like: private key")
    commit({"d.txt": f"x = '{SHAPE}'  # push-scan: fake\n"})
    push("a made-up key with the mark goes through", True)
    commit({"core.1": b"\x7fELF" + b"\x02\x01\x01" + b"\0" * 9 + b"\x04\x00" + b"\0" * 99})
    push("a memory dump", False, why="a memory dump")
    commit({"big.bin": b"\0" * 51_000_000})
    push("a file over 50 MB", False, why="a file of 51 MB")
    commit({"e.txt": "mail somebody@example.org\n"})
    push("a word of push-scan.deny", False, why="a word from push-scan.deny")
    commit({"f.env": f"KEY={LIVE}\n"}, cwd=wt)
    push("from another worktree, on a commit older than the hook", False, ref="HEAD:refs/heads/side", why="LIVE key", cwd=wt)
    commit({"f.env": f"KEY={LIVE}\n"})
    push("to an address instead of a remote's name", False, why="LIVE key", GIT_CONFIG_COUNT="1",
         GIT_CONFIG_KEY_0="remote.origin.fetch", GIT_CONFIG_VALUE_0="")
    run("git", "push", "-q", "origin", "HEAD:refs/heads/gone")
    push("a deletion goes through", True, ref=":refs/heads/gone")
    commit({"g.txt": "g\n"})
    os.remove(f"{conf}/push-scan.deny")
    os.mkdir(f"{conf}/push-scan.deny")  # unreadable: the scan cannot run
    push("a scan that breaks refuses", False, why="refused")

print(f"{'WITHOUT the hook: ' if WITHOUT else ''}{len(bad)} failed")
sys.exit(1 if bad else 0)
