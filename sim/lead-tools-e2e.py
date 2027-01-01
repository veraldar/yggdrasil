#!/usr/bin/env python3
"""lead-tools-e2e.py — a lead on Claude Code and its session tools (root/src/lead_tools.rs), on a real brain.

The brain, its MCP server and its checks are the real ones; `claude` is sim/fake-harness (it reads `--mcp-config`, starts
the server and speaks to it) and MAIN's model is root/mock. One brain, the switch turned on and off while it runs: the
first lead turn is today's (no tools), then cold and resumed turns with them.

    lead-tools-e2e.py [--bin PATH]      exit 0 = every check ok. A brain without lead_tools.rs fails the "on" checks.
"""
import argparse, base64, json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
ROLES = {r: {"harness": "claude", "model": "opus"} for r in ("lead", "build", "fix", "review", "research", "integrator")}
FAILED = []
DOOR = {"x-ygg-door": "sim-door"}  # what the app sends: a rename or a typed name through it is the user's


def port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait(fn, secs=30, step=0.2):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        time.sleep(step)
    return None


def check(what, ok, saw=""):
    print(f"  {'ok  ' if ok else 'FAIL'} {what}" + ("" if ok else f" — {str(saw)[:300]}"), flush=True)
    if not ok:
        FAILED.append(what)


def text(m):
    return " ".join(p.get("text") or "" for p in m["parts"] if p.get("type") == "text")


class Rig:
    def __init__(self, binary):
        self.tmp = tempfile.mkdtemp(prefix="lead-tools-")
        self.procs, self.port, mock = [], port(), port()
        for d in ("work", "art"):
            os.makedirs(os.path.join(self.tmp, d))
        self.data, self.log = os.path.join(self.tmp, "data"), os.path.join(self.tmp, "cli.jsonl")
        agents = os.path.join(self.tmp, "agents.json")
        json.dump({"agent": ROLES}, open(agents, "w"))
        self.spawn(["python3", os.path.join(REPO, "root", "mock", "mock_upstream.py"), str(mock)], {}, "mock")
        wait(lambda: socket.create_connection(("127.0.0.1", mock), 1).close() or True)
        self.spawn([binary], {"PATH": os.path.join(HERE, "fake-harness") + ":" + os.environ["PATH"], "LANG": "C.UTF-8", "XDG_RUNTIME_DIR": os.environ.get("XDG_RUNTIME_DIR", ""),
                              "YGG_UPSTREAM_BASE_URL": f"http://127.0.0.1:{mock}", "YGG_UPSTREAM_STYLE": "anthropic", "YGG_UPSTREAM_API_KEY": "mock", "YGG_UPSTREAM_MODEL": "mock",
                              "YGG_LISTEN": f"127.0.0.1:{self.port}", "YGG_DATA_DIR": self.data, "YGG_PROJECT_DIR": os.path.join(self.tmp, "work"), "YGG_PROFILES": agents,
                              "YGG_ROOT_NAME": "home", "YGG_DOOR_TOKEN": DOOR["x-ygg-door"], "YGG_ARTIFACTS_DIR": os.path.join(self.tmp, "art"), "YGG_WAKE_DEBOUNCE_MS": "400",
                              "E2E_BRAIN_API": f"http://127.0.0.1:{self.port}", "FAKE_CLI_LOG": self.log}, "brain")
        if not wait(lambda: self.req("GET", "/root")):
            raise RuntimeError("the brain did not come up: " + open(os.path.join(self.tmp, "brain.log")).read()[-600:])
        self.main = self.req("POST", "/session", {"title": "[MAIN]"})["id"]
        self.lead = self.make("Skins", "lead", self.main)

    def spawn(self, cmd, env, name):
        log = open(os.path.join(self.tmp, name + ".log"), "w")
        self.procs.append(subprocess.Popen(cmd, env={"PATH": os.environ["PATH"], "HOME": self.tmp, **env}, cwd=self.tmp, stdout=log, stderr=log))

    def req(self, method, path, body=None, headers=None):
        h = {"content-type": "application/json", **(headers or {})}
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, headers=h, data=json.dumps(body).encode() if body is not None else None)
        with urllib.request.urlopen(r, timeout=60) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else None

    def make(self, title, agent, parent):
        i = self.req("POST", "/session", {"title": title, "agent": agent, "parentID": parent})["id"]
        self.req("PATCH", f"/session/{i}", {"title": title})
        return i

    def switch(self, on):
        json.dump({"on": on}, open(os.path.join(self.data, "lead-tools.json"), "w"))

    def tree(self):
        return {r["title"]: r for r in self.req("GET", "/tree")}

    def msgs(self, sid):
        return self.req("GET", f"/session/{sid}/message?internal=1")

    def script(self, *steps):
        """one turn of the lead that makes these calls → (its reply, its tool parts, the CLI's argv)"""
        said = "PARENT-TITLE:Skins\ntool:" + json.dumps([[s] for s in steps])
        n = len(self.runs())
        t = self.req("POST", f"/session/{self.lead}/message?async=1&origin=none", {"parts": [{"type": "text", "text": said}]})["turn_id"]
        m = wait(lambda: next((m for m in self.msgs(self.lead) if m["info"]["role"] == "assistant" and m["info"].get("parentID") == t and m["info"]["time"].get("completed")), None), 40)
        runs = [r for r in self.runs()[n:] if r["prompt"].startswith("PARENT-TITLE") or "tool:" in r["prompt"]]
        if not m:
            return "no reply", [], []
        return text(m) + json.dumps(m["info"].get("error") or ""), [p for p in m["parts"] if p["type"] == "tool"], runs[0]["args"] if runs else []

    def runs(self):
        try:
            return [json.loads(l) for l in open(self.log)]
        except OSError:
            return []

    def idle(self):
        wait(lambda: not self.req("GET", "/session/status"), 30)

    def end(self):
        for p in reversed(self.procs):
            p.terminate()
        for p in self.procs:
            try:
                p.wait(8)
            except subprocess.TimeoutExpired:
                p.kill()
        shutil.rmtree(self.tmp, ignore_errors=True)


def out(parts, n=0):
    return (parts[n]["state"].get("output") or parts[n]["state"].get("error") or "") if len(parts) > n else "no such call"


def after(args, flag):
    return args[args.index(flag) + 1] if flag in args[:-1] else ""


def start(title, brief, agent="fix"):
    return ["session_start", {"title": title, "agent": agent, "brief": brief}]


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--bin", default=os.path.join(REPO, "root", "target", "release", "yggdrasil"))
    a = a.parse_args()
    r = Rig(os.path.abspath(a.bin))
    try:
        print("switch off: a lead turn is as today")
        reply, parts, args = r.script(["session_start", {"title": "Old way", "agent": "fix", "brief": "Reply with exactly: DONE"}], ["session_send", {"id": "Old way", "message": "more"}])
        check("no MCP config in the argv", args and "--mcp-config" not in args, args)
        check("today's instructions", "Do small parts yourself" in after(args, "--append-system-prompt"), after(args, "--append-system-prompt")[-300:])
        check("session_send is not there", "session_send: unsupported" in reply, reply)
        r.idle()

        print("switch on: a cold turn of the same lead (its conversation exists, so it is resumed) and a new lead's first one")
        r.switch(True)
        reply, parts, args = r.script(["tools", {}], start("Pin fix", "sleep 2 then Reply with exactly: PIN-FIXED"))
        config = after(args, "--mcp-config")
        check("the turn resumes its conversation", "--resume" in args, args)
        check("it is given the brain's MCP server", bool(config), args)
        check("nothing is taken from it", "--tools" not in args and "--strict-mcp-config" not in args, args)
        system = after(args, "--append-system-prompt")
        check("the delegating instructions", "You lead a topic" in system and "Do small parts yourself" not in system, system[-400:])
        check("beside them only the title: the tools speak for themselves", system.rstrip().endswith('This session is titled "Skins".') and "mcp__tree__" not in system, system[-400:])
        want = {"session_start", "session_send", "session_read", "sessions_find", "session_hold", "session_close", "session_rename", "todowrite", "ask_user", "report_result"}
        check("exactly the ten tools", want == {w.split(";")[0] for w in reply.split() if w.startswith(("session", "switch", "route", "todo", "ask", "report"))} & (want | {"switch_root", "route_skip", "route_answered"}), reply)
        check("stored under the names every engine uses", [p["tool"] for p in parts] == ["session_start"], [p.get("tool") for p in parts])
        check("the start answer speaks to a lead, not to MAIN", "its report wakes you" in out(parts) and "Tell the user" not in out(parts), out(parts))
        kid = wait(lambda: r.tree().get("Pin fix"), 15) or {}
        check("a session under the lead", kid.get("parentID") == r.lead, (out(parts), kid))
        got = wait(lambda: [e for e in r.req("GET", f"/session/{r.lead}/inbox") if e["from"] == kid.get("id")], 25)
        check("its report reaches the lead", bool(got), got)
        check("the run's config file is gone with the run", config and not os.path.exists(config), config)
        r.idle()

        other = r.make("Voice", "lead", r.main)
        said = "PARENT-TITLE:Voice\ntool:" + json.dumps([[start("Voice fix", "Reply with exactly: DONE")]])
        r.req("POST", f"/session/{other}/message?async=1&origin=none", {"parts": [{"type": "text", "text": said}]})
        kid = wait(lambda: r.tree().get("Voice fix"), 25) or {}
        cold = [x for x in r.runs() if "PARENT-TITLE:Voice" in x["prompt"]]
        check("a first turn has them too", kid.get("parentID") == other and cold and "--resume" not in cold[0]["args"] and "--mcp-config" in cold[0]["args"], (kid, cold))
        r.idle()

        print("the other tools, and the checks behind them")
        _, parts, _ = r.script(["session_send", {"id": "Pin fix", "message": "Reply with exactly: AGAIN"}], ["session_read", {"id": "Pin fix"}], ["sessions_find", {"query": "pin fix"}])
        check("session_send reaches its worker", out(parts, 0).startswith(("SENT", "QUEUED")), out(parts, 0))
        check("session_read reads it", "Pin fix" in out(parts, 1), out(parts, 1))
        check("sessions_find finds it", "Pin fix" in out(parts, 2), out(parts, 2))
        r.idle()
        _, parts, _ = r.script(["session_send", {"id": "Voice fix", "message": "mine"}], ["session_hold", {"id": "Pin fix", "reason": "not ordered"}], ["session_hold", {"id": "Pin fix", "release": True}],
                               ["session_close", {"id": "Pin fix", "reason": "finished", "cancel": True}])
        check("another lead's worker is out of reach", "not in your subtree" in out(parts, 0), out(parts, 0))
        check("hold and lift", out(parts, 1).startswith("HELD") and "lifted" in out(parts, 2), (out(parts, 1), out(parts, 2)))
        check("close only suggests", out(parts, 3).startswith("NOT closed") and not r.tree()["Pin fix"]["archived"], out(parts, 3))
        r.idle()
        # two parts of one order name the same spec and commit: a lead's start is not held as related work
        brief = "Your part of skin-pin-spec.md, from commit 6a877a4a. Reply with exactly: DONE"
        _, parts, _ = r.script(start("Pin runtime", brief), start("Pin tests", brief))
        check("a lead's parts on one spec and commit both start", all(out(parts, n).startswith("STARTED") for n in (0, 1)), (out(parts, 0), out(parts, 1)))
        r.idle()

        print("the kept list")
        items = [{"content": "arguments", "status": "completed"}, {"content": "config", "status": "in_progress", "session": "Pin fix"}, {"content": "app", "status": "pending", "waiting_on": "config"}]
        _, parts, _ = r.script(["todowrite", {"todos": items}])
        kept = r.req("GET", f"/session/{r.lead}/todo")
        check("it is the session's list", [t["content"] for t in kept] == ["arguments", "config", "app"], (out(parts), kept))
        check("an item names its session by id", len(kept) == 3 and (kept[1].get("session") or {}).get("id") == r.tree()["Pin fix"]["id"], kept)
        check("the row's count", r.req("GET", f"/session/{r.lead}").get("todo") == {"done": 1, "total": 3, "now": "config"}, r.req("GET", f"/session/{r.lead}"))
        r.idle()

        print("a lead's own title")
        wide = "Skins · every phone"
        _, parts, _ = r.script(["session_rename", {"title": wide}])
        me = r.req("GET", f"/session/{r.lead}")
        check("renamed, the id the same, the old name kept", me["title"] == wide and me.get("formerTitles") == ["Skins"], (out(parts), me))
        row = next(x for x in r.req("GET", "/tree") if x["id"] == r.lead)
        check("the tree row carries both names", row["title"] == wide and row.get("formerTitles") == ["Skins"], row)
        r.idle()
        _, parts, args = r.script(["sessions_find", {"query": "skins"}], ["tools", {}])
        check("the next turn knows its new title", f'This session is titled "{wide}"' in after(args, "--append-system-prompt"), after(args, "--append-system-prompt")[-300:])
        r.idle()
        r.req("PATCH", f"/session/{r.lead}", {"title": "Skins, mine"}, DOOR)
        _, parts, args = r.script(["session_rename", {"title": "Something else"}])
        me = r.req("GET", f"/session/{r.lead}")
        check("the user's rename stays", me["title"] == "Skins, mine" and "the user named this session" in out(parts), (out(parts), me["title"]))
        check("and both older names are kept", me.get("formerTitles") == ["Skins", wide], me.get("formerTitles"))
        r.idle()

        def named(title, headers=None):
            return r.req("POST", "/session", {"title": title, "agent": "lead"}, headers).get("nameByUser") is True
        check("a name typed into the app is the user's", named("Holiday photos", DOOR), "not marked")
        check("the app's stand-in name is not", not named("session 1/1/2027, 9:00:00 PM", DOOR), "marked")
        check("a script's name is not", not named("From a script"), "marked")

        print("three levels: a question the middle one does not repeat")
        ask = "Colour part done except one thing.\nQUESTION: which accent colour? I suggest blue"
        sub = [[start("Colour part", "reply b64: " + base64.b64encode(ask.encode()).decode(), "build")]]
        r.script(start("Theme lead", "PARENT-TITLE:Theme lead\ntool:" + json.dumps(sub), "lead"))
        theme = wait(lambda: r.tree().get("Theme lead"), 20) or {}

        def told(sid, needle="which accent colour"):
            return next((text(m) for m in r.msgs(sid) if m["info"]["role"] == "user" and "Still unanswered under it" in text(m) and needle in text(m)), "")
        up = wait(lambda: told(r.lead), 30) or ""
        reports = [e for e in r.req("GET", f"/session/{r.lead}/inbox") if e["from"] == theme.get("id")]
        colour = r.tree().get("Colour part", {})
        check("the middle one reports done, the worker's question open", any(e["status"] == "done" for e in reports) and (colour.get("card") or {}).get("needs"), (reports, colour.get("card")))
        check("its parent gets the question word for word, with the asker's name and id", f'"Colour part" (id={colour.get("id")}) asks QUESTION: which accent colour? I suggest blue' in up, up or reports)
        check("and so does MAIN, one level further", wait(lambda: told(r.main), 30), [text(m)[-300:] for m in r.msgs(r.main) if m["info"]["role"] == "user"][-2:])
        r.idle()

        print("a question and a result by tool, not by a written line")
        reply, _, _ = r.script(["ask_user", {"question": "Which accent colour?", "recommendation": "blue"}], ["report_result", {"result": "the export works on main"}])
        check("the reply ends on the two lines the brain reads", "RESULT: the export works on main" in reply and "QUESTION: Which accent colour? I suggest blue" in reply, reply[-300:])
        up = wait(lambda: next((e for e in r.req("GET", f"/session/{r.main}/inbox") if e["from"] == r.lead and "accent colour" in (e.get("needs") or "")), None), 30) or {}
        check("MAIN gets the question and the result", up.get("status") == "blocked" and "export works" in (up.get("news") or ""), up)
        r.idle()

        print("nobody else calls")
        for token in ("", "run-nobody", r.lead):
            got = r.req("POST", "/run-tools", {"name": "session_start", "input": {"title": "x", "agent": "fix", "brief": "x"}}, {"x-ygg-run": token})
            check(f"token {token[:12]!r} is refused", got["ok"] is False and "permission denied" in got["output"], got)

        print("switched off again, no restart")
        r.switch(False)
        reply, parts, args = r.script(["tools", {}])
        check("no MCP config, today's instructions", "--mcp-config" not in args and "Do small parts yourself" in after(args, "--append-system-prompt"), args)
    except Exception as e:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        FAILED.append(f"stopped: {e}")
    finally:
        r.end()
    print("GREEN" if not FAILED else f"RED: {len(FAILED)} — {FAILED}")
    sys.exit(1 if FAILED else 0)


if __name__ == "__main__":
    main()
