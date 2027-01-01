#!/usr/bin/env python3
"""fake-cli.py — a deterministic stand-in for the `claude`, `agy` and `copilot` CLIs (tree-e2e).

Installed as `claude`, `agy` and `copilot` (symlinks) first on the sim brains' PATH, so a role homed on
Claude Code / Antigravity runs here instead of on a real engine (not runnable in the sim, and
the owner's policy bars the root's mock model for every role but the coordinator).

The prompt is the turn's message (claude and copilot: stdin; agy: one JSON user line on stdin):
  "Reply with exactly: X" / "reply: X"   answers X (as the root mock does)
  "reply b64: <base64>"                   answers the decoded text, newlines and all (a report that ends on
                                          a `QUESTION:` line), as the root mock does
  "sleep N"                               naps N seconds first (a long tool run)
  "BASH-SLEEP N PIDFILE=<p>"              runs `sleep N` as a child of the CLI and waits for it (a Bash tool
                                          call); pids in <p>.child and <p>.cli
  "tool:<json>" (a lead's script)         session_start steps run through the brain's HTTP API —
                                          POST /session {parentID: <the lead>, agent, ...} then
                                          POST /session/<child>/message — because a Claude Code
                                          session has no session_* tools; the nesting and the
                                          reports are still the brain's own. "PARENT-TITLE:<t>" on
                                          the first line names the lead (else the busy lead).
  anything else                           answers "OK"
Hits are appended to $FAKE_CLI_LOG (name + prompt head) when set.
"""
import base64, json, os, re, subprocess, sys, time, urllib.error, urllib.request

NAME = os.path.basename(sys.argv[0])
# the brain to call (tree-e2e sets it on the brain, which passes it down). Not a YGG_* name: a brain
# starts its harnesses without its own YGG_* settings (RN 12-06); the old name serves older brains.
API = os.environ.get("E2E_BRAIN_API") or os.environ.get("YGG_E2E_API", "")


def api(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(API + path, data=data, method=method, headers={"content-type": "application/json"})
    with urllib.request.urlopen(r, timeout=30) as f:
        raw = f.read()
    return json.loads(raw) if raw else None


def prompt_text():
    raw = sys.stdin.read()
    if NAME == "agy":
        try:
            raw = json.loads(raw.strip().splitlines()[-1])["message"]["content"]
        except Exception:
            pass
    if NAME in ("agy", "copilot"):
        # a first message carries the role's instructions: only the user's part is the prompt
        raw = re.sub(r"<instructions>.*?</instructions>\s*", "", raw, flags=re.S)
    return raw


def lead_id(text):
    m = re.search(r"PARENT-TITLE:(.+)", text)
    rows = api("GET", "/tree") or []
    if m:
        want = m.group(1).strip()
        for r in rows:
            if r.get("title") == want:
                return r["id"]
    for r in rows:
        if r.get("agent") == "lead" and r.get("busy"):
            return r["id"]
    return None


class Limited:
    """`--tools A,B --mcp-config JSON`, as Claude Code takes them (root/src/topics.rs): no other tool of its own exists
    in this turn, a PreToolUse hook of `--settings` can refuse a write, and the brain's session tools come from the MCP
    server named there, which is started and spoken to for real."""

    def __init__(self):
        self.tools = (flag("--tools") or "").split(",")
        self.hooks = [(h["matcher"], h["hooks"][0]["command"]) for h in json.loads(flag("--settings") or "{}").get("hooks", {}).get("PreToolUse", [])]
        srv = json.loads(flag("--mcp-config"))["mcpServers"]["sessions"]
        self.p = subprocess.Popen([srv["command"], *srv["args"]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.n = 0
        self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "fake", "version": "1"}})
        self.given = {t["name"] for t in self.rpc("tools/list", {})["tools"]}

    def rpc(self, method, params):
        self.n += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.n, "method": method, "params": params}) + "\n")
        self.p.stdin.flush()
        return json.loads(self.p.stdout.readline())["result"]

    def run(self, name, args):
        own = {"bash": "Bash", "write": "Write"}.get(name)
        if own is None:
            return self.rpc("tools/call", {"name": name, "arguments": args})["content"][0]["text"] if name in self.given else f"{name}: no such tool"
        if own not in self.tools:
            return f"{own}: no such tool"
        if own == "Write":
            for m, cmd in self.hooks:
                if re.fullmatch(m, own):
                    r = subprocess.run(["bash", "-c", cmd], input=json.dumps({"tool_name": own, "tool_input": {"file_path": args["filePath"]}}), capture_output=True, text=True)
                    if r.returncode == 2:
                        return r.stderr.strip()
            os.makedirs(os.path.dirname(args["filePath"]), exist_ok=True)
            with open(args["filePath"], "w") as f:
                f.write(args["content"])
        else:
            subprocess.run(["bash", "-c", args["command"]], check=False)
        return f"{own}: ran"


def run_script(text):
    spec = text[re.search(r"(^|\n)tool:", text).end():].strip()
    steps = json.loads(spec)
    if flag("--mcp-config"):
        lim = Limited()
        return "; ".join(lim.run(name, args) for step in steps for name, args in step)
    me = lead_id(text)
    out = []
    for step in steps:
        for name, args in step:
            if name == "write":
                os.makedirs(os.path.dirname(args["filePath"]), exist_ok=True)
                with open(args["filePath"], "w") as f:
                    f.write(args["content"])
                out.append(f"wrote {args['filePath']}")
                continue
            if name == "bash":
                subprocess.run(["bash", "-c", args["command"]], check=False)
                out.append("ran")
                continue
            if name != "session_start":
                out.append(f"{name}: unsupported in the fake lead")
                continue
            body = {"title": args["title"], "agent": args.get("agent", "build"), "parentID": me}
            if args.get("engine"):
                body["engine"] = args["engine"]
            try:
                child = api("POST", "/session", body)
            except urllib.error.HTTPError as e:  # the brain's no: the turn reads it, it does not crash
                out.append(e.read().decode(errors="replace"))
                continue
            api("POST", f"/session/{child['id']}/message", {"parts": [{"type": "text", "text": args["brief"]}], "meta": {"from": {"session": me}, "origin": me}})
            out.append(f"STARTED {args['title']}")
    return "; ".join(out)


def bash_child(text):
    """"BASH-SLEEP N PIDFILE=<path>": what claude's Bash tool does on a long command — a child of this process
    (same process group), waited for in the foreground; its pid and ours are written to <path>.child / <path>.cli
    so a rig can tell whether either outlived an abort (12-18 hold proof: a held claude lead must not leave
    its `sleep 600` — a deploy's stand-in — running)."""
    m = re.search(r"BASH-SLEEP (\d+) PIDFILE=(\S+)", text)
    if not m:
        return
    child = subprocess.Popen(["sleep", m.group(1)])
    with open(m.group(2) + ".child", "w") as f:
        f.write(str(child.pid))
    with open(m.group(2) + ".cli", "w") as f:
        f.write(str(os.getpid()))
    child.wait()


def answer(text):
    bash_child(text)
    nap = re.search(r"\bsleep (\d+)", text)
    if nap:
        time.sleep(int(nap.group(1)))
    if re.search(r"(^|\n)tool:", text) and API:
        return run_script(text)
    b64 = re.search(r"reply b64:\s*([A-Za-z0-9+/=]+)", text, re.I)
    if b64:
        return base64.b64decode(b64.group(1)).decode("utf-8")
    exact = re.search(r"reply(?: with exactly)?:\s*(\S+)", text, re.I)
    if exact:
        return exact.group(1)
    return "OK"


AGY_MODELS = [("gemini-4-neon-high", "Gemini 4 Neon (high)"), ("gemini-4-neon-medium", "Gemini 4 Neon (medium)"),
              ("gemini-4-carbon-high", "Gemini 4 Carbon (high)"), ("gemini-3.8-flash", "Gemini 3.8 Flash")]


COPILOT_MODELS = [{"id": "auto", "name": "Auto"}, {"id": "gpt-6-astra", "name": "GPT-6 Astra"},
                  {"id": "blocked", "name": "Blocked", "policy": {"state": "disabled"}}, {"id": "claude-haiku-4.5", "name": "Claude Haiku 4.5"}]


def copilot_server():
    """`copilot --headless --stdio`: JSON-RPC with Content-Length frames, until the caller goes away."""
    answers = {"auth.getStatus": {"isAuthenticated": True, "authType": "gh-cli", "login": "sim"}, "models.list": {"models": COPILOT_MODELS}}
    inp, out = sys.stdin.buffer, sys.stdout.buffer
    while line := inp.readline():
        n = int(line.split(b":")[1])
        inp.readline()
        q = json.loads(inp.read(n))
        body = json.dumps({"jsonrpc": "2.0", "id": q["id"], "result": answers[q["method"]]}).encode()
        out.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
        out.flush()


def flag(name):
    """The value after a CLI flag, or None."""
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv[:-1] else None


def main():
    if NAME == "agy" and sys.argv[1:2] == ["models"]:
        for m, label in AGY_MODELS:
            print(f"{m}\t{label}")
        return
    if NAME == "copilot" and "--headless" in sys.argv:
        return copilot_server()
    text = prompt_text()
    log = os.environ.get("FAKE_CLI_LOG")
    if log:
        with open(log, "a") as f:
            f.write(json.dumps({"cli": NAME, "args": sys.argv[1:], "prompt": text[:200]}) + "\n")
    reply = answer(text)
    # like the real CLIs, a resumed conversation keeps its id (only claude's --fork-session makes a new one):
    # an invented id took the session off the terminal's conversation as soon as its turn ended (12-25)
    if NAME == "agy":
        cid = flag("--conversation") or "agy-fake-1"
        print(json.dumps({"event": "init", "conversation_id": cid}), flush=True)
        for i in range(0, len(reply), 8):  # agy streams its answer in text_delta chunks
            print(json.dumps({"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": reply[i:i + 8]}}), flush=True)
            time.sleep(0.05)
        print(json.dumps({"event": "result", "result": {"conversation_id": cid, "status": "SUCCESS", "response": reply}}), flush=True)
    elif NAME == "copilot":
        cid = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--resume=")), None)
        if not cid:
            cid = "cop-fake-" + str(abs(hash(text)) % 10**8)
            print(json.dumps({"type": "session.start", "data": {"sessionId": cid}}), flush=True)
        for i in range(0, len(reply), 8):
            print(json.dumps({"type": "assistant.message_delta", "data": {"deltaContent": reply[i:i + 8]}}), flush=True)
        print(json.dumps({"type": "assistant.message", "data": {"content": reply, "toolRequests": []}}), flush=True)
        print(json.dumps({"type": "result", "sessionId": cid, "exitCode": 0}), flush=True)
    else:
        sid = flag("--resume") if "--fork-session" not in sys.argv else None
        sid = sid or "cc-fake-" + str(abs(hash(text)) % 10**8)
        # like the real CLI, init names the exact model: a full id as is, an alias as its latest
        asked = flag("--model") or "opus"
        model = asked if asked.startswith("claude-") else f"claude-{asked}-5-6"
        print(json.dumps({"type": "system", "subtype": "init", "session_id": sid, "model": model}), flush=True)
        print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": reply, "session_id": sid}), flush=True)


if __name__ == "__main__":
    main()
