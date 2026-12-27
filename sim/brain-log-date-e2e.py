#!/usr/bin/env python3
"""Every line of brain.log starts with its date, and a restart leaves the lines before it as they were (R1227-20).

The brain runs twice into one appended file, as its unit does (StandardOutput/StandardError=append:). A brain without
the dates fails on its first line. Usage: sim/brain-log-date-e2e.py <yggdrasil binary>   (about 3 s; no model is called)"""
import datetime, os, re, socket, subprocess, sys, tempfile, time, urllib.request

DATED = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) \S")
fails = 0


def check(what, ok, detail=""):
    global fails
    fails += not ok
    print(("PASS " if ok else "FAIL ") + what + ("" if ok else f" — {detail}"))


def run(binary, d, port):
    env = {"PATH": "/usr/bin:/bin", "HOME": d, "YGG_UPSTREAM_BASE_URL": "http://127.0.0.1:9", "YGG_UPSTREAM_API_KEY": "x",
           "YGG_UPSTREAM_MODEL": "m", "YGG_PROVIDERS": f"{d}/none.json", "YGG_PROFILES": f"{d}/agents.json",
           "YGG_DATA_DIR": f"{d}/data", "YGG_PROJECT_DIR": d, "YGG_LISTEN": f"127.0.0.1:{port}", "YGG_ROOT_NAME": "t"}
    with open(f"{d}/brain.log", "ab") as log:
        p = subprocess.Popen([binary], env=env, cwd=d, stdout=log, stderr=log)
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/root", timeout=2).read()
                return True
            except OSError:
                time.sleep(0.1)
        return False
    finally:
        p.terminate()
        p.wait(20)


binary = os.path.abspath(sys.argv[1])
# (a command-line tool the brain asked for its models may still write into its HOME here when the brain is gone)
with tempfile.TemporaryDirectory(prefix="brain-log-date-", ignore_cleanup_errors=True) as d:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    t0 = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    up1 = run(binary, d, port)
    first = open(f"{d}/brain.log").read()
    time.sleep(1.1)  # the second start is in another second
    up2 = run(binary, d, port)
    whole = open(f"{d}/brain.log").read()
    t1 = datetime.datetime.now(datetime.timezone.utc)
    check("the brain came up twice", up1 and up2, whole[-600:])
    lines = whole.splitlines()
    bad = [l for l in lines if not DATED.match(l)]
    check(f"every line has its date ({len(lines)} lines)", bool(lines) and not bad, f"{len(bad)} without: {bad[:3]}")
    check("the restart left the lines before it as they were", bool(first) and whole.startswith(first) and len(whole) > len(first))
    at = [datetime.datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S%z") for m in map(DATED.match, lines) if m]
    check("the dates are when the lines were written", bool(at) and t0 <= min(at) and max(at) <= t1 and max(at) > min(at), (t0, at[:1], at[-1:], t1))
    v = subprocess.run([binary, "--no-such-flag"], capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "HOME": d}, cwd=d)
    check("a command line's own words stay as they are", v.stderr.strip() and not DATED.match(v.stderr), v)
print("BRAIN-LOG-DATE:", "GREEN" if not fails else f"RED ({fails})")
sys.exit(1 if fails else 0)
