#!/usr/bin/env python3
"""restart-told-e2e.py — R1227-38 and R1229-29 on a real brain in a systemd unit of its own.

  kill   the brain is killed (SIGKILL) while it writes a reply: after the start MAIN's inbox has one report that says
         when it went down, how, and which session's reply was cut
  stop   a stop somebody meant (SIGTERM) files nothing
  job    a background job of a session ends with "exit 7" and tells nobody: the session is woken once, with the unit,
         the exit and the log; a job that wakes its session itself is not told a second time
  guest  a job runs something that carries another session's id, as a replay of real sessions does: that session
         waits for nothing and is told nothing, neither when the process goes nor while the unit winds down; the job's
         own session is told of its end

    restart-told-e2e.py [--bin PATH] [--port-base N]     exit 0 = all green, about 70 s
A brain from before these is red on kill and job, or on guest. Needs systemd (a user manager).
"""
import argparse, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
YGG = os.path.join(HERE, "..", "root")
fails = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {str(detail)[:600]}"), flush=True)
    if not ok:
        fails.append(name)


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


def text(m):
    return " ".join(p.get("text", "") for p in m["parts"] if p.get("type") == "text")


def ctl(*a):
    return subprocess.run(["systemctl", "--user", *a], capture_output=True, text=True)


class Brain:
    def __init__(self, binary, port, mock, tmp):
        self.bin, self.port, self.dir, self.unit = binary, port, tmp, f"restart-told-{uuid.uuid4().hex[:8]}.service"
        os.makedirs(os.path.join(tmp, "work"))
        agents = os.path.join(tmp, "agents.json")
        with open(agents, "w") as f:
            json.dump({"agent": {"build": {"harness": "root", "model": "mock"}}}, f)
        self.env = {"HOME": tmp, "PATH": os.environ["PATH"], "YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{mock}", "YGG_UPSTREAM_STYLE": "anthropic",
                    "YGG_UPSTREAM_API_KEY": "mock", "YGG_UPSTREAM_MODEL": "mock", "YGG_WAKE_DEBOUNCE_MS": "400", "YGG_LISTEN": f"127.0.0.1:{port}",
                    "YGG_DATA_DIR": os.path.join(tmp, "data"), "YGG_PROJECT_DIR": os.path.join(tmp, "work"), "YGG_PROFILES": agents,
                    "YGG_ROOT_NAME": "restarttold", "YGG_JOBS_MS": "1000"}
        self.log = os.path.join(tmp, "brain.log")

    def start(self):
        # `env -i`: nothing of the live brain's environment, nor of this session's, reaches the rig
        cmd = ["env", "-i", *[f"{k}={v}" for k, v in self.env.items()], self.bin]
        subprocess.run(["systemd-run", "--user", "-q", "--collect", "--unit", self.unit, "-p", f"WorkingDirectory={self.dir}",
                        "-p", f"StandardOutput=append:{self.log}", "-p", f"StandardError=append:{self.log}", "--", *cmd], check=True)
        if not wait(lambda: self.req("GET", "/root"), 15):
            sys.exit(f"the brain did not come up: {open(self.log).read()[-1500:]}")

    def end(self, sig):
        ctl("kill", "-s", sig, self.unit)
        if not wait(lambda: ctl("is-active", self.unit).stdout.strip() not in ("active", "deactivating"), 15):
            sys.exit(f"the brain did not end on {sig}")

    def req(self, method, path, body=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers={"content-type": "application/json"}, data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(r, timeout=30) as resp:
            t = resp.read()
            return json.loads(t) if t else None

    def session(self, title, **kw):
        return self.req("POST", "/session", {"title": title, **kw})["id"]

    def send(self, sid, t):
        return self.req("POST", f"/session/{sid}/message?async=1&origin=none", {"parts": [{"type": "text", "text": t}]})["turn_id"]

    def msgs(self, sid):
        return self.req("GET", f"/session/{sid}/message?internal=1")

    def answered(self, sid, turn):
        return any(m["info"]["role"] == "assistant" and m["info"].get("parentID") == turn and m["info"]["time"].get("completed") for m in self.msgs(sid))

    def told(self, main_id):
        return [e for e in self.req("GET", f"/session/{main_id}/inbox") if str(e.get("from", "")).startswith("restart-")]


def leg_restart(b, main_id):
    kid = b.session("Oven build", parentID=main_id, agent="build")
    b.send(kid, "sleep 20 then Reply with exactly: BAKED")
    time.sleep(3)  # the reply is being written, and the brain has left its sign of life
    b.end("KILL")
    b.start()
    ev = wait(lambda: b.told(main_id), 12) or []
    body = ev[0]["body"] if ev else ""
    check("kill: MAIN is told once", len(ev) == 1, ev)
    check("kill: …that the brain went down and how it ended", body.startswith("Unplanned restart: the brain went down at about ") and "killed (signal KILL)" in body, body)
    check("kill: …and whose reply was cut", "1 running reply was cut." in body and '"Oven build"' in body, body)
    time.sleep(2)
    b.end("TERM")
    b.start()
    time.sleep(3)
    check("stop: a stop that was meant files nothing", len(b.told(main_id)) == len(ev), b.told(main_id))


def job(b, sid, name, cmd):
    unit, log = f"{name}-{uuid.uuid4().hex[:8]}", os.path.join(b.dir, f"{name}.log")
    subprocess.run(["systemd-run", "--user", "-q", "--collect", "--unit", unit, f"--setenv=YGG_JOB_SESSION={sid}", "-p", f"StandardOutput=append:{log}", "--", "bash", "-c", cmd], check=True)
    return unit, log


def leg_job(b, main_id):
    lost, told = (b.session(t, parentID=main_id, agent="build") for t in ("Lost job", "Told job"))
    for sid in (lost, told):
        turn = b.send(sid, "Reply with exactly: STARTED")
        wait(lambda: b.answered(sid, turn), 10)
    unit, log = job(b, lost, "rig-lost", "echo work; sleep 5; exit 7")
    # as the prompts say: the job's last step but one is scripts/self-wake.sh, and it runs on for a moment
    wake = os.path.join(HERE, "..", "scripts", "self-wake.sh")
    job(b, told, "rig-told", f"echo work; sleep 5; YGG_BRAIN_URL=http://127.0.0.1:{b.port} {wake} --session {told} 'the job is done: Reply with exactly: READ'; sleep 2")
    notes = lambda sid: [text(m) for m in b.msgs(sid) if m["info"]["role"] == "user" and "[brain note]" in text(m)]
    got = wait(lambda: notes(lost), 25) or [""]
    check("job: its session is woken with the unit, the exit and the log", unit in got[0] and "FAILED (exit 7)" in got[0] and log in got[0], got)
    time.sleep(8)
    check("job: …once", len(notes(lost)) == 1, notes(lost))
    check("job: one that told its session (self-wake.sh) is not told again", any("the job is done" in text(m) for m in b.msgs(told)) and not notes(told), notes(told))


def leg_guest(b, main_id):
    owner, guest, late = (b.session(t, parentID=main_id, agent="build") for t in ("Replay lead", "Copied session", "Copied late"))
    for sid in (owner, guest, late):
        turn = b.send(sid, "Reply with exactly: STARTED")
        wait(lambda: b.answered(sid, turn), 10)
    # a copy as a rig starts it: another session's id, no YGG_JOB_SESSION. The first goes while the job runs; the second
    # outlives the job's own process, it ignores the stop for a few seconds
    copy = lambda sid, cmd: f"env -i PATH=$PATH YGGDRASIL_SESSION_ID={sid} bash -c '{cmd}'"
    unit, _ = job(b, owner, "rig-replay", f"{copy(guest, 'sleep 5; true')}; sleep 9; {copy(late, 'trap : TERM; for i in 1 2 3 4 5 6 7 8; do sleep 0.5; done')} & sleep 1; exit 7")
    notes = lambda sid: [text(m) for m in b.msgs(sid) if m["info"]["role"] == "user" and "[brain note]" in text(m)]
    time.sleep(1.5)
    # what the coordinator sees of the two while both ids run in the unit
    turn = b.send(main_id, "tool:" + json.dumps([[["session_read", {"id": owner}], ["session_read", {"id": guest}]]]))
    wait(lambda: b.answered(main_id, turn), 10)
    seen = [str(p["state"].get("output")) for m in b.msgs(main_id) if m["info"].get("parentID") == turn for p in m["parts"] if p["type"] == "tool"]
    waits = ["its own background job runs" in s for s in seen]
    check("guest: the job's own session waits for it, the copied one does not", waits == [True, False], seen)
    time.sleep(10)
    check("guest: the job still runs", ctl("is-active", unit).stdout.strip() == "active", unit)
    check("guest: a session whose id was in there for a moment is told nothing", not notes(guest), notes(guest))
    got = wait(lambda: notes(owner), 30) or [""]
    check("guest: the job's own session is told of its end", unit in got[0] and "FAILED (exit 7)" in got[0], got)
    time.sleep(8)
    check("guest: …and nobody else, also when a copy outlived the job's own process", not notes(guest) and not notes(late), (notes(guest), notes(late)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(YGG, "target", "release", "yggdrasil"))
    ap.add_argument("--port-base", type=int, default=18330)
    a = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix="restart-told-")
    mock = subprocess.Popen(["python3", os.path.join(YGG, "mock", "mock_upstream.py"), str(a.port_base)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    b = Brain(os.path.abspath(a.bin), a.port_base + 1, a.port_base, tmp)
    try:
        # a brain that is up first has its first request refused: no reply is being written when the kill comes
        if not wait(lambda: socket.create_connection(("127.0.0.1", a.port_base), 1).close() or True, 20):
            sys.exit("the mock did not come up")
        b.start()
        main_id = b.session("[MAIN]")
        for leg in (leg_restart, leg_job, leg_guest):
            try:
                leg(b, main_id)
            except Exception as e:
                check(f"{leg.__name__} ran to its end", False, repr(e))
    finally:
        ctl("stop", b.unit)
        mock.terminate()
        if fails:
            print(f"kept: {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    print(f"\n{'GREEN' if not fails else 'RED'}: {len(fails)} failure(s) {fails or ''}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
