#!/usr/bin/env python3
"""Every file, folder and link of the user's configuration and data, with its mode and content hash."""
import hashlib
import json
import os
import stat
from pathlib import Path

# Not the user's settings: the root's own data and release, browser profiles, caches, this test's tools.
SKIP = (
    ".local/share/yggdrasil/release", ".local/share/yggdrasil/session", ".local/share/bifrost",
    ".local/state/bifrost", ".config/google-chrome", ".config/chromium", ".local/share/clean-test",
    ".local/share/Trash", ".local/state/wireplumber", ".config/pulse",
)
TOPS = (".config", ".local", ".bashrc", ".bash_profile", ".profile")


def entry(path):
    info = os.lstat(path)
    mode = oct(stat.S_IMODE(info.st_mode))
    if stat.S_ISLNK(info.st_mode):
        return ["link", mode, os.readlink(path)]
    if stat.S_ISDIR(info.st_mode):
        return ["dir", mode, ""]
    if not stat.S_ISREG(info.st_mode):
        return None
    try:
        with open(path, "rb") as f:
            return ["file", mode, hashlib.sha256(f.read()).hexdigest()]
    except OSError:
        return ["file", mode, "unreadable"]


def main():
    home = Path.home()
    out = {}
    for top in TOPS:
        stack = [home / top]
        while stack:
            path = stack.pop()
            name = str(path.relative_to(home))
            if name in SKIP or not os.path.lexists(path):
                continue
            try:
                found = entry(path)
                if found and found[0] == "dir":
                    stack.extend(path.iterdir())
            except OSError:
                continue
            if found:
                out[name] = found
    print(json.dumps(out))


main()
