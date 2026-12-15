#!/usr/bin/env python3
"""bg-job-restart-e2e.py — which background jobs a brain deploy kills.

A real brain process (scratch unit, the same unit kind as hub-brain: default KillMode=control-group)
runs its bash tool on a model request. The tool starts three jobs the ways sessions do:
  NOHUP    `nohup bash hb.sh nohup &`                    (the 12-14 08:38 "restart-proof" watcher v1)
  SETSID   `setsid nohup bash hb.sh setsid &`            (the 12-14 20:41 "restart-proof" watcher v2)
  UNIT     scripts/detach-job.sh UNIT -- bash hb.sh unit (systemd-run --user: its own cgroup)
Then the brain is restarted the way hub-units.sh deploy does it (drain, stop, start). Expected:
NOHUP and SETSID are dead (cgroup kill — that is the trap), UNIT keeps the SAME pid and keeps
beating. Fails if detach-job.sh stops protecting, or if the brain ever stops killing its cgroup
(then the rule in the docs would be out of date).

    bg-job-restart-e2e.py [--bin PATH]     exit 0 = all green
"""
import argparse, json, os, subprocess, sys, tempfile, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
YGG = os.path.join(HERE, "..", "root")
DETACH = os.path.join(HERE, "..", "scripts", "detach-job.sh")
MOCK, PORT = 18199, 4191
JOB_UNIT = "bgjob-e2e-job"
fails = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {str(detail)[:300]}"), flush=True)
    if not ok:
        fails.append(name)


def req(method, path, body=None, timeout=30):
    r = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", method=method,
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
        time.sleep(0.2)
    return None


def unit(name, cmd, env):
    subprocess.run(["systemctl", "--user", "stop", name], capture_output=True)
    subprocess.run(["systemctl", "--user", "reset-failed", name], capture_output=True)
    subprocess.run(["systemd-run", "--user", f"--unit={name}", "--collect", "-q"] + [f"--setenv={k}={v}" for k, v in env.items()] + cmd, check=True)


def alive(pid):
    try:
        return open(f"/proc/{pid}/stat").read().split(")")[-1].split()[0] != "Z"
    except OSError:
        return False


def beats(path):
    try:
        return len(open(path).read().splitlines())
    except OSError:
        return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(YGG, "target", "release", "yggdrasil"))
    a = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix="bgjob-e2e-")
    work = os.path.join(tmp, "work")
    os.makedirs(work)
    hb = os.path.join(tmp, "hb.sh")  # heartbeat: "<epoch> <pid>" twice a second
    open(hb, "w").write('#!/usr/bin/env bash\nwhile :; do echo "$(date +%s.%N) $$" >> "' + tmp + '/hb-$1.log"; sleep 0.5; done\n')
    launch = os.path.join(tmp, "launch.sh")
    open(launch, "w").write(f"""#!/usr/bin/env bash
nohup bash {hb} nohup >/dev/null 2>&1 &
echo $! > {tmp}/pid-nohup
setsid nohup bash {hb} setsid >/dev/null 2>&1 &
echo $! > {tmp}/pid-setsid
bash {DETACH} {JOB_UNIT} -- bash {hb} unit > {tmp}/detach.out 2>&1
""")
    units = ["bgjob-e2e-mock", "bgjob-e2e-brain"]
    env = {"YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{MOCK}", "YGG_UPSTREAM_STYLE": "anthropic", "YGG_UPSTREAM_API_KEY": "mock",
           "YGG_UPSTREAM_MODEL": "mock", "YGG_WAKE_DEBOUNCE_MS": "400", "YGG_LISTEN": f"127.0.0.1:{PORT}",
           "YGG_DATA_DIR": os.path.join(tmp, "data"), "YGG_PROJECT_DIR": work,
           "YGG_PROFILES": os.path.join(tmp, "agents.json"), "YGG_ROOT_NAME": "bgjob",
           "HOME": os.path.expanduser("~"), "PATH": os.environ["PATH"],
           "XDG_RUNTIME_DIR": os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")}
    subprocess.run(["systemctl", "--user", "stop", JOB_UNIT], capture_output=True)
    try:
        unit(units[0], ["python3", os.path.join(YGG, "mock", "mock_upstream.py"), str(MOCK)], {})
        unit(units[1], [a.bin], env)
        check("brain up", wait(lambda: req("GET", "/root"), 10))
        sid = req("POST", "/session", {"title": "job", "agent": "build"})["id"]
        req("POST", f"/session/{sid}/message", {"parts": [{"type": "text", "text": "tool:" + json.dumps([[["bash", {"command": f"bash {launch}"}]]])}]}, 60)
        tool_out = json.dumps([p for m in req("GET", f"/session/{sid}/message?internal=1") for p in m["parts"] if p.get("type") == "tool"])[:600]
        pid = {k: (open(f"{tmp}/pid-{k}").read().strip() if os.path.exists(f"{tmp}/pid-{k}") else "0") for k in ("nohup", "setsid")}
        check("the bash tool ran the launcher", all(v != "0" for v in pid.values()), tool_out)
        det = open(f"{tmp}/detach.out").read() if os.path.exists(f"{tmp}/detach.out") else ""
        check("detach-job.sh reports the unit active and in its own cgroup", f"{JOB_UNIT} active" in det and f"/{JOB_UNIT}.service" in det, det)
        upid = subprocess.run(["systemctl", "--user", "show", "-p", "MainPID", "--value", JOB_UNIT], capture_output=True, text=True).stdout.strip()
        if fails:
            return
        cg = lambda p: open(f"/proc/{p}/cgroup").read().strip()
        brain_cg = f"/{units[1]}.service"
        check("before: nohup job sits in the brain's cgroup", cg(pid["nohup"]).endswith(brain_cg), cg(pid["nohup"]))
        check("before: setsid job sits in the brain's cgroup too", cg(pid["setsid"]).endswith(brain_cg), cg(pid["setsid"]))
        check("before: unit job is outside the brain's cgroup", upid not in ("", "0") and brain_cg not in cg(upid), cg(upid))
        time.sleep(1.5)
        before = {k: beats(f"{tmp}/hb-{k}.log") for k in ("nohup", "setsid", "unit")}
        check("before: all three beat", all(v >= 2 for v in before.values()), before)

        # the deploy: drain, stop, start the next process (hub-units.sh deploy / restart-e2e.py)
        req("POST", "/admin/drain", {"max_s": 2}, 10)
        subprocess.run(["systemctl", "--user", "stop", units[1]], check=True)
        unit(units[1], [a.bin], env)
        check("brain back", wait(lambda: req("GET", "/root"), 10))
        time.sleep(2)
        after = {k: beats(f"{tmp}/hb-{k}.log") for k in ("nohup", "setsid", "unit")}
        time.sleep(2)
        later = {k: beats(f"{tmp}/hb-{k}.log") for k in ("nohup", "setsid", "unit")}
        check("after: nohup job is dead (the cgroup kill)", not alive(pid["nohup"]) and later["nohup"] == after["nohup"], (pid["nohup"], after, later))
        check("after: setsid job is dead too (setsid does not leave the cgroup)", not alive(pid["setsid"]) and later["setsid"] == after["setsid"], (pid["setsid"], after, later))
        upid2 = subprocess.run(["systemctl", "--user", "show", "-p", "MainPID", "--value", JOB_UNIT], capture_output=True, text=True).stdout.strip()
        check("after: the unit job is alive with the SAME pid", alive(upid) and upid2 == upid, (upid, upid2))
        check("after: the unit job keeps beating through and after the restart", later["unit"] > after["unit"] >= before["unit"] + 3, (before, after, later))
        last = open(f"{tmp}/hb-unit.log").read().split()[-2]
        check("after: its newest heartbeat is fresh (< 2 s old)", time.time() - float(last) < 2, last)
    finally:
        subprocess.run(["systemctl", "--user", "stop", JOB_UNIT], capture_output=True)
        for u in units:
            subprocess.run(["systemctl", "--user", "stop", u], capture_output=True)
        print(f"data kept in {tmp}" if fails else "", end="")
    print(f"\nBG-JOB-RESTART-E2E: {'GREEN' if not fails else 'RED: ' + ', '.join(fails)}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
