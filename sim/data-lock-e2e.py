#!/usr/bin/env python3
"""data-lock-e2e.py — RN (eval 12-06) on real brain processes: a session's shell ran
`yggdrasil --version` with the live brain's env, and the binary booted a whole brain on the live
data folder. Before it failed to bind it closed the live brain's runs as its own restart cuts,
resent them, rewrote data/.booted and swept the uploads in progress.

One scratch brain A on :4187 (its own data folder, mock upstream) with MAIN's turn in flight
("sleep 25"), then, with A's exact env:
  1. `yggdrasil --version`    → answers and exits 0; the folder is untouched
  2. a second brain (:4186)   → refused (exit 2), names A's pid; the folder is untouched
  3. A's turn ends normally (the stray did not cut it), and after A stops a brain starts on the
     folder again (the lock goes with its process).
"Untouched" = .booted still names A, A's open reply on disk has no "interrupted by a brain
restart", nothing was resent, the file A was uploading (files/up) is still there.

    data-lock-e2e.py [--bin PATH]     exit 0 = all green
Against a binary from before the fix (e.g. a copy of the live release's bin/yggdrasil) it is RED:
that binary boots on the held folder. Every process here gets a scratch env (never this shell's).
"""
import argparse, json, os, shutil, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
YGG = os.path.join(HERE, "..", "root")
MOCK, PORT, PORT_B = 18196, 4187, 4186
UNITS = ["data-lock-e2e-mock", "data-lock-e2e-brain"]
CUT = "interrupted by a brain restart"
fails = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {str(detail)[:400]}"), flush=True)
    if not ok:
        fails.append(name)


def req(method, path, body=None, timeout=30, port=PORT):
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method,
                               data=json.dumps(body).encode() if body is not None else None,
                               headers={"content-type": "application/json"})
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        t = resp.read()
        return json.loads(t) if t else None


def wait(fn, secs):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:
            pass
        time.sleep(0.3)
    return None


def unit(name, cmd, env):
    subprocess.run(["systemctl", "--user", "stop", name], capture_output=True)
    subprocess.run(["systemctl", "--user", "reset-failed", name], capture_output=True)
    subprocess.run(["systemd-run", "--user", f"--unit={name}", "--collect", "-q"] + [f"--setenv={k}={v}" for k, v in env.items()] + cmd, check=True)


def main_pid(name):
    out = subprocess.run(["systemctl", "--user", "show", name, "-p", "MainPID", "--value"], capture_output=True, text=True).stdout.strip()
    return int(out or 0)


def stray(binary, args, env, secs):
    """Runs the binary like a session's shell would; a process still running after `secs` is
    stopped by its own pid. Returns (exit code or None if it had to be stopped, stdout, stderr)."""
    p = subprocess.Popen([binary] + args, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        out, err = p.communicate(timeout=secs)
        return p.returncode, out, err
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, 9)  # its own process group (start_new_session): this process and its children only
        out, err = p.communicate()
        return None, out, err


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(YGG, "target", "release", "yggdrasil"))
    a = ap.parse_args()
    tmp = os.path.join(os.path.expanduser("~/.cache/data-lock-e2e"), time.strftime("%Y%m%d-%H%M%S"))
    for d in ("work", "home", "bin"):
        os.makedirs(os.path.join(tmp, d))
    binary = os.path.join(tmp, "bin", "yggdrasil")
    shutil.copy2(a.bin, binary)  # frozen copy: a rebuild never swaps it mid-run
    data = os.path.join(tmp, "data")
    env = {"YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{MOCK}", "YGG_UPSTREAM_STYLE": "anthropic", "YGG_UPSTREAM_API_KEY": "mock",
           "YGG_UPSTREAM_MODEL": "mock", "YGG_WAKE_DEBOUNCE_MS": "400", "YGG_LISTEN": f"127.0.0.1:{PORT}",
           "YGG_DATA_DIR": data, "YGG_PROJECT_DIR": os.path.join(tmp, "work"),
           "YGG_PROFILES": os.path.join(tmp, "agents.json"), "YGG_ROOT_NAME": "datalock",
           "HOME": os.path.join(tmp, "home"), "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
    disk = lambda sid: json.load(open(os.path.join(data, "session", f"{sid}.json")))
    booted = lambda: open(os.path.join(data, ".booted")).read().strip()
    try:
        unit(UNITS[0], ["python3", os.path.join(YGG, "mock", "mock_upstream.py"), str(MOCK)], {})
        unit(UNITS[1], [binary], env)
        check("brain A up", wait(lambda: req("GET", "/root"), 10))
        a_pid = main_pid(UNITS[1])
        sid = req("POST", "/session", {"title": "[MAIN]"})["id"]  # the coordinator runs on the root: the mock
        req("POST", f"/session/{sid}/message?async=1&origin=none", {"parts": [{"type": "text", "text": "sleep 25 then Reply with exactly: A-DONE"}]})
        open_reply = lambda: [m for m in disk(sid)["messages"] if m["info"]["role"] == "assistant" and not (m["info"].get("time") or {}).get("completed")]
        check("A: a turn in flight, its reply open on disk", wait(open_reply, 10) and (time.sleep(1.5) or open_reply()), disk(sid)["messages"][-1]["info"])
        # an upload in progress (files::sweep deletes files/up at boot)
        up = os.path.join(data, "files", "up")
        os.makedirs(up, exist_ok=True)
        part = os.path.join(up, "phone-upload.part")
        open(part, "w").write("half a photo")
        a_boot = booted()
        check("A: .booted names A", a_boot.startswith("boot_"), a_boot)

        def untouched(label):
            check(f"{label}: .booted still names A", booted() == a_boot, (a_boot, booted()))
            ms = disk(sid)["messages"]
            cut = [m["info"]["id"] for m in ms if ((m["info"].get("error") or {}).get("data") or {}).get("message") == CUT]
            check(f"{label}: A's running turn was not closed as a restart cut", not cut, cut)
            resent = [m["info"]["id"] for m in ms if (m["info"].get("meta") or {}).get("resent_of")]
            check(f"{label}: nothing was resent", not resent, resent)
            check(f"{label}: the upload in progress is still there", os.path.exists(part))

        # 1. the release smoke / a session's `--version`, with A's env (the live one, on 12-05)
        code, out, err = stray(binary, ["--version"], env, 15)
        check("--version answers and exits 0", code == 0 and out.startswith("yggdrasil "), (code, out[:120], err[-300:]))
        untouched("after --version")
        # 2. a second brain on the same folder (another port, so a bind failure cannot stop it)
        code, out, err = stray(binary, [], dict(env, YGG_LISTEN=f"127.0.0.1:{PORT_B}"), 10)
        check("a second brain on the held folder is refused (exit 2)", code == 2, (code, err[-300:]))
        check("…and says who holds it", f"another brain holds the data folder {data}" in err and f"pid {a_pid} " in err, err[-300:])
        untouched("after the second brain")
        # 3. A goes on; the folder is free once A is gone
        got = wait(lambda: any(m["info"]["role"] == "assistant" and "A-DONE" in " ".join(p.get("text", "") for p in m["parts"]) for m in req("GET", f"/session/{sid}/message")), 60)
        check("A's turn ran to its end (A-DONE)", bool(got))
        subprocess.run(["systemctl", "--user", "stop", UNITS[1]], check=True)
        unit(UNITS[1], [binary], env)
        check("after A stops, a brain starts on the folder again", wait(lambda: req("GET", "/root"), 10))
        lock = open(os.path.join(data, ".lock")).read() if os.path.exists(os.path.join(data, ".lock")) else ""
        check("…and holds it (its pid in .lock)", lock.startswith(f"pid {main_pid(UNITS[1])} on 127.0.0.1:{PORT}"), lock)
    finally:
        for u in UNITS:
            subprocess.run(["systemctl", "--user", "stop", u], capture_output=True)
        if not fails:
            shutil.rmtree(tmp, ignore_errors=True)
        else:
            print(f"data kept in {tmp}")
    print(f"\nDATA-LOCK-E2E: {'GREEN' if not fails else 'RED: ' + ', '.join(fails)}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
