#!/usr/bin/env python3
"""push-scan.py — no push carries a live key to the public repository (R1227-34).

git runs it as the `pre-push` hook, for every worktree of this clone:
  scripts/push-scan.py --install      put the hook in (or renew it): one copy in the shared hooks
                                      folder, so a push from a branch older than this file is read too
  scripts/push-scan.py --range A..B   read a range by hand (any `git rev-list` arguments)

It reads every file and commit message the push would add to the remote, and stops the push on
  1 a value that is a key on THIS machine (the hub's settings, tokens and state, the engines' logins)
  2 text in the shape of a key: Anthropic, OpenAI, GitHub, AWS, Google, Slack, z.ai, a private key
  3 a memory dump, or a file over 50 MB (dumps hold keys; two nearly went out on 25 November)
  4 a line of ~/.config/yggdrasil/push-scan.deny (words that stay private: a mail address, a name)

It prints the object, the file and the kind of hit, never the value. When it cannot read, it refuses:
a scan that broke is not a pass. A made-up key in a test: put `push-scan: fake` on the same line
(2 only). A real key that was already published must be replaced; taking it out of the file is not enough.
"""
import glob
import json
import os
import re
import shutil
import subprocess
import sys

HOME = os.path.expanduser("~")
BIG = 50_000_000
FAKE = b"push-scan: fake"
ZERO = re.compile(r"^0+$")
KEYISH = re.compile(r"(key|token|secret|pass|private|credential|auth)", re.I)
# named near a key, no key: public halves, ids, plans
PUBLIC = re.compile(r"(public|hash|sha256|fingerprint|path|file|trunk_key|kid$|uuid|tier|(client|account|owner)_id)", re.I)
SHAPES = [
    ("Anthropic key", rb"sk-ant-[A-Za-z0-9_-]{20,}"),
    ("OpenAI-style key", rb"\bsk-(?:proj-|or-v1-)?[A-Za-z0-9]{32,}"),
    ("GitHub token", rb"\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})"),
    ("AWS key", rb"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    ("Google key", rb"\b(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,})"),
    ("Slack token", rb"\bxox[abprs]-[A-Za-z0-9-]{10,}"),
    ("Hugging Face or npm token", rb"\b(?:hf|npm)_[A-Za-z0-9]{34,}"),
    ("z.ai key", rb"\b[0-9a-f]{32}\.[A-Za-z0-9]{16}\b"),
    ("LiveKit secret", rb"LIVEKIT_API_SECRET\s*[=:]\s*['\"]?[A-Za-z0-9]{24,}"),
    ("private key", rb"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----(?:\s|\\n|\\r)*[A-Za-z0-9+/=]{20,}"),
]
SHAPES = [(n, re.compile(rx)) for n, rx in SHAPES]


def git(*a, **kw):
    return subprocess.run(["git", *a], check=True, capture_output=True, **kw).stdout


def live_values():
    """value → where it lives. Names only ever leave this process, never values."""
    out = {}

    def add(name, val):
        val = str(val or "").strip().strip("\"'")
        # an address, a path, a switch, plain words: no key
        if len(val) < 16 or re.search(r"\s", val) or val.startswith(("/", "~", "http://", "https://", "ws")):
            return
        if not (re.search(r"[0-9]", val) and re.search(r"[A-Za-z]", val)) or "127.0.0.1" in val or "localhost" in val:
            return
        out.setdefault(val.encode(), name)

    def env_text(base, text):
        for line in text.splitlines():
            m = re.match(r"\s*(?:export\s+)?([A-Za-z0-9_.-]+)\s*[=:]\s*(.+)$", line)
            if m and KEYISH.search(m.group(1)) and not PUBLIC.search(m.group(1)):
                add(f"{base}: {m.group(1)}", m.group(2))

    def walk(base, o, path=""):
        if isinstance(o, dict):
            for k, v in o.items():
                walk(base, v, f"{path}.{k}")
        elif isinstance(o, list):
            for v in o:
                walk(base, v, path)
        elif isinstance(o, str) and KEYISH.search(path) and not PUBLIC.search(path):
            add(f"{base}: {path.lstrip('.')}", o)

    conf = f"{HOME}/.config/yggdrasil"
    files = [f for d in ("", "/hub", "/hub/*") for f in glob.glob(f"{conf}{d}/*")]
    files += glob.glob(f"{HOME}/.local/share/yggdrasil/hub/state/*.json")
    files += [f"{HOME}/{f}" for f in (".claude/.credentials.json", ".codex/auth.json", ".gemini/oauth_creds.json",
                                      ".local/share/opencode/auth.json", ".cloudflared/cert.pem", ".npmrc", ".netrc")]
    for f in files:
        base = os.path.basename(f)
        if not os.path.isfile(f) or base.endswith((".pub", ".pem", ".crt", ".deny")) or os.path.getsize(f) > 5_000_000:
            continue
        try:
            text = open(f, errors="replace").read()
        except OSError:
            continue
        if base.endswith(("-token", ".key", ".secret")) or base in ("token", "secret"):
            for line in text.splitlines():
                add(base, line)
        elif base.endswith(".json"):
            try:
                walk(base, json.loads(text))
            except ValueError:
                pass
        else:
            env_text(base, text)
    # the signed-in GitHub tool; without it there is no token to look for
    if shutil.which("gh"):
        r = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True)
        add("gh login", r.stdout)
    return out


def deny_words():
    try:
        lines = open(f"{HOME}/.config/yggdrasil/push-scan.deny").read().splitlines()
    except FileNotFoundError:
        return []
    return [w.strip().encode() for w in lines if w.strip() and not w.startswith("#")]


def objects(args):
    for line in git("rev-list", "--objects", *args).decode(errors="replace").splitlines():
        oid, _, path = line.partition(" ")
        yield oid, path


def read(objs):
    """(oid, path, type, size, data) of each object; data is None when it is too big to read."""
    # sizes first, so a dump never comes into memory
    ask = "".join(f"{o}\n" for o, _ in objs).encode()
    heads = git("cat-file", "--batch-check=%(objecttype) %(objectsize)", input=ask).decode().splitlines()
    if len(heads) != len(objs):
        raise RuntimeError("git did not answer for every object")
    small = []
    for (oid, path), h in zip(objs, heads):
        typ, size = h.split()
        if typ == "blob" and int(size) > BIG:
            yield oid, path, typ, int(size), None
        elif typ in ("blob", "commit", "tag"):
            small.append((oid, path))
    p = subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    for oid, path in small:
        p.stdin.write(oid.encode() + b"\n")
        p.stdin.flush()
        _, typ, size = p.stdout.readline().split()
        data = p.stdout.read(int(size))
        p.stdout.read(1)
        yield oid, path, typ.decode(), int(size), data
    p.stdin.close()
    if p.wait():
        raise RuntimeError("git cat-file failed")


def line_of(data, at):
    a = data.rfind(b"\n", 0, at) + 1
    b = data.find(b"\n", at)
    return data[a:] if b < 0 else data[a:b]


def scan(args):
    values, words = live_values(), deny_words()
    any_value = re.compile(b"|".join(re.escape(v) for v in sorted(values, key=len, reverse=True))) if values else None
    objs, hits = list(objects(args)), []
    for oid, path, typ, size, data in read(objs):
        where = path if typ == "blob" else f"({typ} message)"
        hit = lambda what: hits.append((oid[:12], where, what))  # noqa: E731
        if data is None:
            hit(f"a file of {size // 1_000_000} MB")
            continue
        if data[:4] == b"\x7fELF" and data[16:18] in (b"\x04\x00", b"\x00\x04"):
            hit("a memory dump")
            continue
        if any_value:
            for name in sorted({values[m.group(0)] for m in any_value.finditer(data)}):
                hit(f"a LIVE key of this machine ({name})")
        for w in words:
            if w in data:
                hit("a word from push-scan.deny")
        for name, rx in SHAPES:
            if any(FAKE not in line_of(data, m.start()) for m in rx.finditer(data)):
                hit(f"looks like: {name}")
    return len(objs), len(values), hits


def pushed(remote, lines):
    """rev-list arguments for what this push adds: the new tips, less all the remote already has."""
    tips, have = [], []
    for line in lines:
        _, local, _, there = line.split()
        if not ZERO.match(local):
            tips.append(local)
        if not ZERO.match(there) and subprocess.run(["git", "cat-file", "-e", there], capture_output=True).returncode == 0:
            have.append(there)
    names = git("remote").decode().split()
    known = [f"--remotes={remote}"] if remote in names else []
    return tips and [*tips, "--not", *have, *known]


def install():
    d = os.path.join(git("rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip(), "hooks")
    if subprocess.run(["git", "config", "core.hooksPath"], capture_output=True).returncode == 0:
        sys.exit("push-scan: this clone reads its hooks from core.hooksPath — not installed")
    hook = os.path.join(d, "pre-push")
    if os.path.lexists(hook) and "push-scan" not in open(hook, errors="replace").read():
        sys.exit(f"push-scan: {hook} is another hook — not replaced")
    os.makedirs(d, exist_ok=True)
    tmp = f"{hook}.{os.getpid()}"
    shutil.copyfile(os.path.abspath(__file__), tmp)
    os.chmod(tmp, 0o755)
    os.replace(tmp, hook)
    print(f"push-scan: installed in {hook}")


def main(argv):
    if argv[:1] == ["--install"]:
        return install()
    if argv[:1] == ["--range"]:
        args = argv[1:]
    elif argv and not argv[0].startswith("-"):  # the hook: <remote> <url>, the refs on stdin
        args = pushed(argv[0], sys.stdin.read().splitlines())
    else:
        sys.exit(__doc__)
    if not args:
        return None  # only deletions
    n, k, hits = scan(args)
    if not hits:
        print(f"push-scan: {n} objects, {k} live keys looked for, nothing found", file=sys.stderr)
        return None
    print("push-scan: PUSH STOPPED — this would be public:", file=sys.stderr)
    for h in hits[:40]:
        print("  " + "  ".join(h), file=sys.stderr)
    if len(hits) > 40:
        print(f"  … and {len(hits) - 40} more", file=sys.stderr)
    print("Take it out of every commit of the push (not only the last one), then push again.\n"
          "A made-up key in a test: `push-scan: fake` on its line. Do not push with --no-verify.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    try:
        code = main(sys.argv[1:])
    except (subprocess.CalledProcessError, OSError, RuntimeError, ValueError) as e:
        sys.exit(f"push-scan: could not read the push ({type(e).__name__}: {str(e)[:200]}) — refused")
    sys.exit(code)
