#!/usr/bin/env python3
"""load-e2e.py — "why slow?" with the real user systemd: a job that slows the machine is made to wait.

Two brains in units of their own (home, and a joined `lab`, each with its own HOME). The lab's fake harness runs a busy
loop pinned to one core; a rival loop (beside the brain's unit, at the same weight) is pinned to the same core. The lab brain is then told the machine is
over its limit (a fixture pressure folder; home reads the real one) and must move the loop into an idle slice:
the rival gets the core, the harness stays, home's tile says why, stopping the lab brain still ends the job, and then
home's tile says the lab is silent.

The slice is this run's own (YGG_LOAD_SLICE): the live one is never touched. The brains look only at this run's
processes (YGG_LOAD_PROC: a folder of links), so nothing else running on the machine can be the biggest job.

The rig's units stand in a slice of their own at the top, not in app.slice: a slice's weight is split over the cores it
is busy on, so on a busy machine a pinned rival in app.slice held a twentieth of app.slice's weight and got 0.63 of the
core where it gets 0.97 on a quiet one. Here the whole weight is on the pinned core, whatever else runs.

  sim/load-e2e.py --bin root/target/release/yggdrasil [--port-base 4460]

The red arm: a brain from before the feature must fail. Release 51 (2f50a5a0), its own binary, only read (the rig gives
it a home and a data folder of its own); any build of 2f50a5a0 does:
  sim/load-e2e.py --old ~/.local/share/yggdrasil/hub/releases/20270101-2334-2f50a5a0/bin/yggdrasil
Exit 0 = it came up, ran its job and failed the feature. With `--bin` instead the same run ends `load-e2e: FAIL (n)`.
"""
import argparse, glob, json, os, shutil, subprocess, sys, tempfile, threading, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
FAKE_BIN = os.path.join(HERE, "fake-harness")
MOCK = os.path.join(HERE, "..", "root", "mock", "mock_upstream.py")
DOOR, PEER = "load-e2e-door", "load-e2e-peer"
# this run's own slice for its units (no dash: at the top, beside app.slice), with rig-limits.sh's caps
RIG = f"yggloadrigwork{os.getpid()}.slice"
LIMITS = [f"--slice={RIG}", "-p", "MemoryMax=2G", "-p", "MemorySwapMax=512M"]
FAILS = []
PASSES = []


def check(name, ok, got=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {got}"), flush=True)
    (PASSES if ok else FAILS).append(name)
    return ok


def req(port, method, path, body=None, owner=True, timeout=30):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"content-type": "application/json", **({"x-ygg-door": DOOR} if owner else {})}
    r = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers=headers)
    with urllib.request.urlopen(r, timeout=timeout) as f:
        raw = f.read()
    return json.loads(raw) if raw else None


def wait(pred, timeout=30, step=0.3):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = pred()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        time.sleep(step)
    return None


def sysctl(*args):
    return subprocess.run(["systemctl", "--user", *args], capture_output=True, text=True).stdout.strip()


def unit(name, cmd, env, slice_args):
    args = ["systemd-run", "--user", f"--unit={name}", "--collect", "-q", *slice_args]
    subprocess.run(args + [f"--setenv={k}={v}" for k, v in env.items()] + cmd, check=True)


def read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ""


def cgroup(pid):
    return read(f"/proc/{pid}/cgroup").removeprefix("0::")


def idle(cg):
    return read(f"/sys/fs/cgroup{cg}/cpu.idle") == "1"


def cpu_s(pid):
    stat = read(f"/proc/{pid}/stat").rsplit(") ", 1)
    f = stat[1].split(" ") if len(stat) == 2 else []
    return (int(f[11]) + int(f[12])) / os.sysconf("SC_CLK_TCK") if f else 0.0


def share(a, b, secs=6):
    """a's part of what a and b got of the processor in `secs`."""
    a0, b0 = cpu_s(a), cpu_s(b)
    time.sleep(secs)
    da, db = cpu_s(a) - a0, cpu_s(b) - b0
    return da / (da + db) if da + db > 0 else 0.0


def view(tag, into, stop):
    """`into` = a /proc of this run's processes only: links, kept up."""
    mark = f"LOADRIG={tag}".encode()
    while not stop.is_set():
        for d in glob.glob("/proc/[0-9]*"):
            link = os.path.join(into, os.path.basename(d))
            if os.path.islink(link):
                continue
            try:
                with open(d + "/environ", "rb") as f:
                    if mark in f.read().split(b"\0"):
                        os.symlink(d, link)
            except OSError:
                pass
        for link in glob.glob(into + "/*"):
            if not os.path.exists(link + "/stat"):
                os.unlink(link)
        time.sleep(0.2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(HERE, "..", "root", "target", "release", "yggdrasil"))
    ap.add_argument("--port-base", type=int, default=4460)
    ap.add_argument("--old", metavar="BIN", help="the red arm: a brain from before this feature; passes only if that one fails")
    a = ap.parse_args()
    a.bin = a.old or a.bin
    home_port, lab_port, mock_port = a.port_base, a.port_base + 1, a.port_base + 2
    tag = f"load-e2e-{a.port_base}"
    # no dash: `a-b.slice` would sit inside `a.slice`, at the normal weight
    bg = f"yggloadrig{os.getpid()}.slice"
    tmp = tempfile.mkdtemp(prefix="load-e2e-")
    procdir, pressure, pids = os.path.join(tmp, "proc"), os.path.join(tmp, "pressure"), os.path.join(tmp, "p")
    os.makedirs(procdir)

    def set_pressure(v):
        os.makedirs(os.path.join(pressure, "app.slice"), exist_ok=True)
        with open(os.path.join(pressure, "app.slice", "cpu.pressure"), "w") as f:
            f.write(f"some avg10={v} avg60={v} avg300={v} total=1\n")

    core = max(os.sched_getaffinity(0))
    stop = threading.Event()
    threading.Thread(target=view, args=(tag, procdir, stop), daemon=True).start()
    units = [f"{tag}-{n}" for n in ("mock", "home", "lab", "rival", "job", "queued")]
    mock, home, lab, rival, own_job, queued = units
    mine = []  # pids to end if a unit's stop leaves them
    try:
        for u in units:
            sysctl("stop", u)
            sysctl("reset-failed", u)
        set_pressure("0.00")
        sysctl("set-property", "--runtime", RIG, "MemoryMax=8G", "MemorySwapMax=2G", "ManagedOOMSwap=kill", "ManagedOOMMemoryPressure=kill")
        unit(mock, ["python3", MOCK, str(mock_port)], {}, LIMITS)
        for name, u, port, other, oport in (("home", home, home_port, "lab", lab_port), ("lab", lab, lab_port, "home", home_port)):
            d = os.path.join(tmp, name)
            os.makedirs(os.path.join(d, "work"))
            os.makedirs(os.path.join(d, "home"))
            with open(os.path.join(d, "agents.json"), "w") as f:
                json.dump({"agent": {"build": {"harness": "claude", "model": "opus"}}}, f)
            env = {"YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{mock_port}", "YGG_UPSTREAM_STYLE": "anthropic", "YGG_UPSTREAM_API_KEY": "mock",
                   "YGG_UPSTREAM_MODEL": "mock", "YGG_PEER_TOKEN": PEER, "YGG_DOOR_TOKEN": DOOR, "HOME": os.path.join(d, "home"),
                   "PATH": FAKE_BIN + ":" + os.environ["PATH"], "E2E_BRAIN_API": f"http://127.0.0.1:{port}", "LOADRIG": tag,
                   "YGG_LISTEN": f"127.0.0.1:{port}", "YGG_DATA_DIR": os.path.join(d, "data"), "YGG_PROFILES": os.path.join(d, "agents.json"),
                   "YGG_PROJECT_DIR": os.path.join(d, "work"), "YGG_ROOT_NAME": name, "YGG_PEERS": f"{other}=http://127.0.0.1:{oport}",
                   "YGG_JOBS_MS": "2000", "YGG_PEERS_POLL_MS": "1000", "YGG_STALE_MS": "6000", "YGG_LOAD_SLICE": bg,
                   "YGG_LOAD_PROC": procdir, "YGG_LOAD_BIG": "0.15", "YGG_LOAD_TREE": "0.15", "YGG_LOAD_REST": "0", "YGG_USAGE_ZAI_URL": "off"}
            if name == "lab":
                env.update({"YGG_ROOT_MAIN": "1", "YGG_LOAD_PRESSURE_DIR": pressure})
            else:
                # home reads the machine's real pressure (this run drives it up): a limit it cannot reach keeps it quiet
                env["YGG_LOAD_LIMIT"] = "1000"
            unit(u, [os.path.abspath(a.bin)], env, LIMITS)
        if not check("brains up", wait(lambda: req(home_port, "GET", "/root") and req(lab_port, "GET", "/root"), 20)):
            return
        machines = [req(p, "GET", "/root")["hardware"].get("machine") for p in (home_port, lab_port)]
        check("two brains with different homes say one machine", machines[0] and machines[0] == machines[1], machines)

        sid = req(lab_port, "POST", "/session", {"title": "arm simulation", "agent": "build"})["id"]
        threading.Thread(target=lambda: req(lab_port, "POST", f"/session/{sid}/message",
                                            {"parts": [{"type": "text", "text": f"BASH-BUSY {core} PIDFILE={pids}"}]}, timeout=600), daemon=True).start()
        job = wait(lambda: int(read(pids + ".job")), 30)
        if not check("the lab's harness runs its job", job, "no job pid"):
            return
        cli = int(read(pids + ".cli"))
        mine += [job]
        # the rival is the work in front: no LOADRIG, so no brain counts it as a job
        unit(rival, ["taskset", "-c", str(core), "python3", "-c", "while True: pass"], {}, LIMITS)
        other = wait(lambda: int(sysctl("show", "-p", "MainPID", "--value", rival) or 0), 10)
        time.sleep(1)
        before_cg, cli_cg = cgroup(job), cgroup(cli)
        check("the job sits in the lab brain's unit", before_cg.endswith(f"/{lab}.service"), before_cg)
        got = share(other, job)
        check(f"before: the rival gets about half the core ({got:.2f})", 0.3 < got < 0.7, f"{got:.2f}")
        check("no pill while all is well", req(home_port, "GET", "/root").get("why") is None, req(home_port, "GET", "/root").get("why"))

        delegate = sysctl("show", "-p", "Delegate", "--value", lab)
        check("the lab brain's unit is not delegated", delegate == "no", delegate)
        set_pressure("90.00")
        moved = wait(lambda: f"/{bg}/" in cgroup(job), 60)
        check("the job is moved into the idle slice", moved, cgroup(job))
        print(f"     Delegate={delegate} on {lab}.service; /proc/{job}/cgroup: {before_cg.split('user@')[-1]} → {cgroup(job).split('user@')[-1]}", flush=True)
        check("the slice is idle", moved and idle(cgroup(job).rsplit("/", 1)[0]), cgroup(job))
        got = share(other, job)
        check(f"after: the rival gets at least 0.9 of the core ({got:.2f})", got >= 0.9, f"{got:.2f}")
        check("the harness has not moved", cgroup(cli) == cli_cg, f"{cli_cg} → {cgroup(cli)}")
        for prop in ("ManagedOOMSwap", "ManagedOOMMemoryPressure"):
            check(f"systemd-oomd may still take the slice ({prop})", sysctl("show", "-p", prop, "--value", bg) == "kill", sysctl("show", "-p", prop, "--value", bg))

        # started in between: a second command of the same harness
        open(pids + ".again", "w").close()
        job2 = wait(lambda: int(read(pids + ".job2")), 20)
        mine += [job2] if job2 else []
        check("what was started in between is moved too", job2 and wait(lambda: f"/{bg}/" in cgroup(job2), 40), job2 and cgroup(job2))
        why = wait(lambda: (req(home_port, "GET", "/root") or {}).get("why"), 30)
        cores = os.cpu_count()
        ok = bool(why) and why["kind"] == "slow" and why["line"].startswith("lab's \"arm simulation\" ") \
            and why["line"].endswith(f" of {cores} cores, so it now waits behind your work.")
        check("home's tile says why, in the lab session's own title", ok, why)
        other_view = req(home_port, "GET", "/root", owner=False)
        check("without the owner's door: no why and no title", "why" not in other_view and "arm simulation" not in json.dumps(other_view.get("roots")), other_view.get("why"))
        # a job of the same session in the heavy queue's slice (scripts/heavy.sh) is left as it is
        spare = sorted(os.sched_getaffinity(0))[-2]
        unit(queued, ["taskset", "-c", str(spare), "nice", "python3", "-c", "while True: pass"], {"LOADRIG": tag, "YGG_JOB_SESSION": sid},
             ["--slice=app-heavy.slice", "-p", "MemoryMax=1G", "-p", "MemorySwapMax=256M"])
        waiting = wait(lambda: int(sysctl("show", "-p", "MainPID", "--value", queued) or 0), 10)
        # a job with a unit of its own is not moved: its unit gives way
        unit(own_job, ["taskset", "-c", str(core), "python3", "-c", "while True: pass"], {"LOADRIG": tag, "YGG_JOB_SESSION": sid}, LIMITS)
        owned = wait(lambda: int(sysctl("show", "-p", "MainPID", "--value", own_job) or 0), 10)
        went = wait(lambda: idle(cgroup(owned)), 40)
        check("a job with a unit of its own waits in that unit", went and cgroup(owned).endswith(f"/{own_job}.service"), cgroup(owned))
        # the brain has looked since both started: the other one waits by now
        time.sleep(5)
        check("a job in app-heavy.slice is not made to wait", "/app-heavy.slice/" in cgroup(waiting) and not idle(cgroup(waiting)), cgroup(waiting))
        # … and while it runs in front, the session is not said to wait
        gone_quiet = wait(lambda: (req(home_port, "GET", "/root") or {}).get("why") is None, 30)
        check("no \"it now waits\" while a job of that session still runs in front", gone_quiet, req(home_port, "GET", "/root").get("why"))

        booked = read(os.path.join(tmp, "lab", "data", "jobs.json"))
        check("the moved job is no background job of its own", "ygg-bg" not in booked, booked)
        real = [json.loads(line) for f in glob.glob(os.path.join(tmp, "home", "data", "load", "*.jsonl")) for line in open(f)]
        check("home stores a reading of the real pressure", any(isinstance(r.get("waiting"), (int, float)) and r["waiting"] > 0 for r in real), real)

        scope = cgroup(job).rsplit("/", 1)[-1]
        sysctl("stop", lab)
        gone = wait(lambda: not os.path.exists(f"/proc/{job}") or read(f"/proc/{job}/stat").rsplit(") ", 1)[-1].startswith("Z"), 20)
        check("stopping the lab brain still ends its moved job", gone, cgroup(job))
        check("the scope is gone", wait(lambda: sysctl("is-active", scope) != "active", 20), sysctl("is-active", scope))
        stale = wait(lambda: (lambda r: r.get("why") if (r.get("why") or {}).get("kind") == "stale" else None)(
            next(x for x in req(home_port, "GET", "/root")["roots"] if x["name"] == "lab")), 40)
        check("then home's tile says the lab is silent", stale and stale["line"] == "No answer for 0 min: the reason isn't known.", stale)
    finally:
        stop.set()
        for u in units:
            sysctl("stop", u)
            sysctl("reset-failed", u)
        for pid in mine:
            if f"LOADRIG={tag}".encode() in (open(f"/proc/{pid}/environ", "rb").read() if os.path.exists(f"/proc/{pid}/environ") else b""):
                os.kill(pid, 9)
        for s in (bg, RIG):
            sysctl("stop", s)
            sysctl("revert", s)
        if FAILS and not a.old:
            print(f"kept: {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    return a.old


# the red arm means something only if the old brain got as far as the feature: these pass there too …
SETUP = ("brains up", "the lab's harness runs its job", "the job sits in the lab brain's unit", "before: the rival gets about half")
# … and these are the feature, which it cannot pass
FEATURE = ("the job is moved into the idle slice", "after: the rival gets at least 0.9", "home's tile says why")


def red_arm():
    """The old brain's run: stood up and reached the feature, and failed it."""
    stood = all(any(p.startswith(s) for p in PASSES) for s in SETUP)
    return stood and all(any(f.startswith(s) for f in FAILS) for s in FEATURE)


if __name__ == "__main__":
    if main():
        red = red_arm()
        print(f"load-e2e old brain: {len(FAILS)} checks fail, {len(PASSES)} pass — " + ("red, as it must be" if red else "NOT the red arm"))
        sys.exit(0 if red else 1)
    print(f"load-e2e: {'FAIL (' + str(len(FAILS)) + ')' if FAILS else 'all ok'}")
    sys.exit(1 if FAILS else 0)
