#!/usr/bin/env python3
"""cut-reply-e2e.py — R1227-10..15 on a real brain with the app's real stall watchdog.

12-26: MAIN's turn on the owner's message waited in the Mac's queue; the app's watchdog took the silence for
a hang and cut it, and the brain filed the empty cut reply as the answer. Two brains side by side, each with
the mock engine ("sleep N" = N s without a byte) and a watchdog that cuts after 4 s of silence:

  cut   the brain's sign of life is off (a real hang): the owner's message is cut, goes out again once and is
        answered; a build cut after three calls says so to MAIN; session_read shows when and why
  beat  a sign of life every second: the same silent wait is never cut

    cut-reply-e2e.py [--bin PATH] [--port-base N]     exit 0 = all green, about 30 s
An old brain is red on both legs.
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile, threading, time, urllib.request, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
YGG = os.path.join(HERE, "..", "root")
fails, procs, lock = [], [], threading.Lock()


def check(name, ok, detail=""):
    with lock:
        print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {str(detail)[:400]}"), flush=True)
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


class Brain:
    def __init__(self, leg, binary, port, mock, beat_ms):
        self.port, self.door, self.dir = port, "door-" + uuid.uuid4().hex, tempfile.mkdtemp(prefix=f"cut-reply-{leg}-")
        for d in ("work", "app"):
            os.makedirs(os.path.join(self.dir, d))
        agents = os.path.join(self.dir, "agents.json")
        with open(agents, "w") as f:
            json.dump({"agent": {"build": {"harness": "root", "model": "mock"}}}, f)
        # nothing of the live brain's env reaches the rig
        base = {k: os.environ[k] for k in ("PATH", "LANG") if k in os.environ}
        env = {**base, "HOME": self.dir, "YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{mock}", "YGG_UPSTREAM_STYLE": "anthropic",
               "YGG_UPSTREAM_API_KEY": "mock", "YGG_UPSTREAM_MODEL": "mock", "YGG_WAKE_DEBOUNCE_MS": "400", "YGG_LISTEN": f"127.0.0.1:{port}",
               "YGG_DATA_DIR": os.path.join(self.dir, "data"), "YGG_PROJECT_DIR": os.path.join(self.dir, "work"), "YGG_PROFILES": agents,
               "YGG_ROOT_NAME": "cutreply", "YGG_DOOR_TOKEN": self.door, "YGG_BEAT_MS": str(beat_ms)}
        self.log = os.path.join(self.dir, "brain.log")
        procs.append(subprocess.Popen([binary], env=env, cwd=self.dir, stdout=open(self.log, "w"), stderr=subprocess.STDOUT))
        if not wait(lambda: self.req("GET", "/root"), 15):
            sys.exit(f"the {leg} brain did not come up: {self.log}")
        self.wd_env = {**base, "HOME": self.dir, "OPENCODE_URL": f"http://127.0.0.1:{port}", "YGG_DOOR_TOKEN": self.door, "OC_STALL_MS": "4000"}

    def watchdog(self):
        out = os.path.join(self.dir, "watchdog.log")
        p = subprocess.Popen(["node", os.path.join(HERE, "cut-reply-watchdog.mjs")], env=self.wd_env, cwd=os.path.join(self.dir, "app"), stdout=open(out, "w"), stderr=subprocess.STDOUT)
        procs.append(p)
        if not wait(lambda: "event stream connected" in open(out).read(), 15):
            sys.exit(f"the watchdog did not start: {out}")
        # the run is cut when its abort is answered: the STALL line comes before the call, and a leg that
        # stops the watchdog on that line alone can stop the call with it
        return p, lambda: re.findall(r"POST /session/(ses_\w+)/abort → 200", open(out).read())

    def req(self, method, path, body=None, door=False):
        h = {"content-type": "application/json", **({"x-ygg-door": self.door} if door else {})}
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(r, timeout=30) as resp:
            t = resp.read()
            return json.loads(t) if t else None

    def session(self, title, **kw):
        return self.req("POST", "/session", {"title": title, **kw})["id"]

    def owner(self, sid, t):
        """The owner's turn as the app sends it: through the door, with its send key."""
        return self.req("POST", f"/session/{sid}/message?async=1&origin=none", {"parts": [{"type": "text", "text": t}], "meta": {"key": uuid.uuid4().hex}}, door=True)["turn_id"]

    def msgs(self, sid):
        return self.req("GET", f"/session/{sid}/message?internal=1")

    def reply(self, sid, turn):
        return next((m for m in self.msgs(sid) if m["info"]["role"] == "assistant" and m["info"].get("parentID") == turn and m["info"]["time"].get("completed")), None)

    def copies(self, sid):
        return [m for m in self.msgs(sid) if (m["info"].get("meta") or {}).get("resent_of")]


def leg_cut(b):
    main_id = b.session("[MAIN]")
    kid = b.session("Second-head build", parentID=main_id, agent="build")
    wd, cut = b.watchdog()
    turn = b.owner(main_id, "sleep 9 then Reply with exactly: OWNER-ANSWER")
    script = [[["bash", {"command": f"echo {n}"}]] for n in range(3)] + [[["bash", {"command": "sleep 40"}]]]
    b.req("POST", f"/session/{kid}/message?async=1&origin=none", {"parts": [{"type": "text", "text": "tool:" + json.dumps(script)}], "meta": {"from": {"session": main_id, "title": "[MAIN]"}}})
    check("cut: the watchdog cuts both silent runs", wait(lambda: {main_id, kid} <= set(cut()), 25), cut())
    wd.terminate()  # it has shown its part: the copy may wait its 9 s out
    first = wait(lambda: b.reply(main_id, turn), 10) or {"info": {}}
    err = (first["info"].get("error") or {}).get("data") or {}
    check("cut: the reply keeps who cut it, why and when", err.get("by") == "watchdog" and re.match(r"no events for \d+s$", err.get("reason", "")) and err.get("at"), err)
    copies = wait(lambda: b.copies(main_id), 5) or []
    check("cut: the owner's message went out again, once, as theirs", len(copies) == 1 and copies[0]["info"]["meta"]["resent_of"] == turn and "from" not in copies[0]["info"]["meta"], [text(m)[:90] for m in copies])
    got = copies and wait(lambda: b.reply(main_id, copies[0]["info"]["id"]), 25)
    check("cut: …and is answered", got and "OWNER-ANSWER" in text(got), got and text(got))
    ev = wait(lambda: [e for e in b.req("GET", f"/session/{main_id}/inbox") if e["from"] == kid], 15) or [{}]
    check("cut: the build's report to MAIN has its real tool count", "(4 tool calls made before it ended)" in ev[0].get("body", ""), ev[0].get("body"))
    check("cut: the build's brief is not sent again by the brain (MAIN heard of the cut)", not b.copies(kid))
    ask = b.owner(main_id, "tool:" + json.dumps([[["session_read", {"id": kid}]]]))
    seen = wait(lambda: b.reply(main_id, ask), 20)
    out = " ".join(p["state"].get("output", "") for p in (seen or {"parts": []})["parts"] if p.get("type") == "tool")
    check("cut: session_read says when, why and how much", re.search(r"last run: cut at [^,]+, not answered: aborted: the app's watchdog stopped the run — no events for \d+s — ran \d+s, 4 tool call", out), out)
    check("cut: still one copy", len(b.copies(main_id)) == 1)


def leg_beat(b):
    main_id = b.session("[MAIN]")
    _, cut = b.watchdog()
    turn = b.owner(main_id, "sleep 12 then Reply with exactly: LATE-ANSWER")
    got = wait(lambda: b.reply(main_id, turn), 25)
    check("beat: a turn that waits 12 s without a byte is not cut", got and not cut(), cut())
    check("beat: …and is answered in its own run", got and "LATE-ANSWER" in text(got) and not b.copies(main_id), got and got["info"].get("error"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", default=os.path.join(YGG, "target", "release", "yggdrasil"))
    ap.add_argument("--port-base", type=int, default=18310)
    a = ap.parse_args()
    dirs = []
    try:
        procs.append(subprocess.Popen(["python3", os.path.join(YGG, "mock", "mock_upstream.py"), str(a.port_base)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        legs = [(leg_cut, Brain("cut", a.bin, a.port_base + 1, a.port_base, 3_600_000)), (leg_beat, Brain("beat", a.bin, a.port_base + 2, a.port_base, 1000))]
        dirs = [b.dir for _, b in legs]

        def run(f, b):
            try:
                f(b)
            except BaseException as e:
                check(f"{f.__name__} ran to its end", False, repr(e))

        ts = [threading.Thread(target=run, args=l) for l in legs]
        [t.start() for t in ts]
        [t.join() for t in ts]
    finally:
        for p in reversed(procs):  # only what this rig started, by its handle
            p.terminate()
        for p in procs:
            try:
                p.wait(5)
            except subprocess.TimeoutExpired:
                p.kill()
    if fails:
        print("data kept in " + " ".join(dirs))
    else:
        [shutil.rmtree(d, ignore_errors=True) for d in dirs]
    print(f"\nCUT-REPLY-E2E: {'GREEN' if not fails else 'RED: ' + ', '.join(fails)}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
