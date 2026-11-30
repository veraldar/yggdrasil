#!/usr/bin/env python3
"""model-tty-test.py — the model step under `curl … | bash`: stdin is a pipe, the person is at a terminal.
Drives root.sh / model-step.sh through a pty (stdin = a pipe, the pty is only the controlling terminal) and
through no terminal at all. Made-up keys only. Run: python3 -I root/install/model-tty-test.py  (exit 0 = all pass)
"""
import os, pty, re, select, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
STEP = os.path.join(HERE, "model-step.sh")
ROOT = os.path.join(HERE, "root.sh")
KEY = "sk-test-FAKEKEY-123456"
ENV = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}

# what a root.sh run does with the model step, minus the rest of the install: ask, then write the env file (600)
HARNESS = r'''
. "$1"
model_need_terminal "bash <(curl -fsSL https://trunk.example/install/root.sh)" || exit 64
model_step ${2:-home} ${3:-} || exit 64
umask 077
{ echo "YGG_UPSTREAM_BASE_URL=$YGG_UPSTREAM_BASE_URL"; echo "YGG_UPSTREAM_STYLE=$YGG_UPSTREAM_STYLE"
  echo "YGG_UPSTREAM_MODEL=$YGG_UPSTREAM_MODEL"; echo "YGG_UPSTREAM_API_KEY=$YGG_UPSTREAM_API_KEY"; } >"$4"
echo "provider=${MODEL_PROVIDER}"
'''

def strip(b):
    return re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", b.decode(errors="replace")).replace("\r", "")

def run_pty(argv, answers, env=None, timeout=30):
    """argv runs under a pty; its stdin is replaced by an (empty) pipe, as with `curl … | bash`."""
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe("bash", ["bash", "-c", 'printf "" | exec "$@"', "x"] + argv, env or ENV)
    buf, i, t = b"", 0, time.time()
    while time.time() - t < timeout:
        r, _, _ = select.select([fd], [], [], 0.5)
        if r:
            try: d = os.read(fd, 4096)
            except OSError: break
            if not d: break
            buf += d
            if i < len(answers) and re.search(answers[i][0], strip(buf)[-300:]):
                time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1
    _, st = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(st), strip(buf), i

fails = 0
def check(name, ok, detail=""):
    global fails
    print(("  PASS  " if ok else "  FAIL  ") + name + ("" if ok else "  — " + detail))
    fails += 0 if ok else 1

def envfile(path):
    d = {}
    for l in open(path):
        k, _, v = l.rstrip("\n").partition("="); d[k] = v
    return d

tmp = tempfile.mkdtemp()

# 1. piped stdin + a terminal: the menu shows, the default (Z AI) works, the key is not echoed, the file is 600
out = os.path.join(tmp, "a.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "home", "", out],
                     [(r"Choose \[1\]: $", "\n"), (r"API key \(not shown\): $", KEY + "\n"), (r"Model \[glm-5.3-flash\].*: $", "\n")])
e = envfile(out) if os.path.exists(out) else {}
check("piped stdin: the provider menu is shown", "Model provider" in txt and "1  Z AI" in txt, txt[-300:])
check("home install: no 'Same as the home root' in the menu", "Same as the home root" not in txt)
check("piped stdin: three answers taken from the terminal, exit 0", rc == 0 and n == 3, f"rc={rc} answers={n}")
check("Z AI preset + key written", e.get("YGG_UPSTREAM_BASE_URL") == "https://api.z.ai/api/anthropic" and e.get("YGG_UPSTREAM_STYLE") == "anthropic"
      and e.get("YGG_UPSTREAM_MODEL") == "glm-5.3-flash" and e.get("YGG_UPSTREAM_API_KEY") == KEY, str(e))
check("the key is not echoed to the terminal", KEY not in txt)
check("env file is mode 600", os.path.exists(out) and oct(os.stat(out).st_mode & 0o777) == "0o600")

# 2. "other" through the pipe: address, kind, model, key
out = os.path.join(tmp, "b.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "home", "", out],
                     [(r"Choose \[1\]: $", "5\n"), (r"Address: $", "http://127.0.0.1:8080\n"), (r"Kind openai\|anthropic \[openai\]: $", "\n"),
                      (r"Model: $", "my-model\n"), (r"Key \(not shown.*: $", KEY + "\n")])
e = envfile(out) if os.path.exists(out) else {}
check("other: address, kind, model, key", rc == 0 and e.get("YGG_UPSTREAM_BASE_URL") == "http://127.0.0.1:8080" and e.get("YGG_UPSTREAM_STYLE") == "openai"
      and e.get("YGG_UPSTREAM_MODEL") == "my-model" and e.get("YGG_UPSTREAM_API_KEY") == KEY and KEY not in txt, f"rc={rc} {e}")

# 3. joining, a home root model to copy: 'Same as the home root' is offered and is the default; 'nohome' leaves it out
out = os.path.join(tmp, "c.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "join", "", out], [(r"Choose \[1\]: $", "\n")])
check("join: 'Same as the home root' is choice 1 and the default", "1  Same as the home root" in txt and "provider=same" in txt, txt[-200:])
out = os.path.join(tmp, "d.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "join", "nohome", out], [(r"Choose \[1\]: $", "\n"), (r"API key \(not shown\): $", KEY + "\n"), (r"Model \[", "\n")])
check("join, no home model: 'Same' omitted, Z AI is first and the default", "Same as the home root" not in txt and "1  Z AI" in txt and rc == 0, txt[-200:])

# 4. no terminal at all (no controlling tty, stdin a pipe): the command to run instead, exit nonzero, nothing written
out = os.path.join(tmp, "e.env")
p = subprocess.run(["setsid", "-w", "bash", "-c", 'printf "" | bash -c "$0" x "$1" home "" "$2"', HARNESS, STEP, out],
                   capture_output=True, text=True, env=ENV, timeout=30)
check("no terminal: exit nonzero", p.returncode != 0, f"rc={p.returncode}")
check("no terminal: names the interactive command", "bash <(curl -fsSL https://trunk.example/install/root.sh)" in p.stderr, p.stderr)
check("no terminal: nothing written", not os.path.exists(out))

# 5. the real root.sh, no terminal, nothing given: stops (64) before it writes anything.
# root.sh is the v1 trunk's installer (release-cand-v1); a tree without it (tree-next, the v0.9 line) runs 1-4 only.
if os.path.exists(ROOT):
    d = os.path.join(tmp, "root-dir")
    p = subprocess.run(["setsid", "-w", "bash", "-c", 'printf "" | bash "$0" --trunk https://trunk.example --dir "$1" --no-start', ROOT, d],
                       capture_output=True, text=True, env={**ENV, "XDG_DATA_HOME": tmp + "/xdg", "HOME": tmp}, timeout=60)
    check("root.sh, no terminal: exit 64 + the command (bash <(curl -fsSL https://trunk.example/install/root.sh))",
          p.returncode == 64 and "bash <(curl -fsSL https://trunk.example/install/root.sh)" in p.stderr, f"rc={p.returncode} {p.stderr[-300:]}")
    files = [f for _, _, fs in os.walk(d) for f in fs]
    check("root.sh, no terminal: no file written (no brain.env, no root.conf)", files == [], str(files))

print("\nin step" if fails == 0 else f"\n{fails} failed")
sys.exit(1 if fails else 0)
