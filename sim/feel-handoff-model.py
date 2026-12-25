#!/usr/bin/env python3
"""feel-handoff-model.py OLD_BIN NEW_BIN — does a spoken hand-off end with its <feel> plan? (12-25)

Two sim brains (sim/brain-up.sh), the same 10 spoken orders, each one a session_send / session_start, turn by turn:
old, new, old, new… A proxy stands in front of the model: only MAIN's voice turns reach it, one request at a time;
every other call (the sub-sessions, wakes, titles, roll-ups) gets a canned answer here, so the shared Mac serves
at most --turns turns per arm. Before each turn it waits until --quiet-log has been still for --quiet-min minutes.
--dry: nothing leaves this box (a canned MAIN calls the tool, then writes a line): checks the rig itself.
Output: OUT/turns.json (scored by sim/feel-handoff-score.mjs) and OUT/requests/ (what MAIN's model was sent)."""
import argparse, http.server, json, os, re, socketserver, subprocess, sys, threading, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser("~")
CHILDREN = ["Notes app lead", "Garden site lead", "Music player fix", "Photo backup"]
ORDERS = [
    "hey can you tell the notes app lead that the search is too slow and I want it under a second",
    "um the garden site still shows the old opening hours that's really annoying ask them to fix that today",
    "the music player finally stopped skipping great work tell them thanks and to write down what the cause was",
    "ask the photo backup why it only copied half of the pictures last night",
    "tell the notes app lead to add tags to the notes but keep it simple",
    "I don't like the green on the garden site it looks cheap tell the lead to try something warmer",
    "can you start someone new on a small timer app for the kitchen just start and stop",
    "the photo backup must never delete anything on the phone tell them that is a hard rule",
    "ask the music player session if it can remember where I stopped in a song",
    "tell the garden site lead we go live on friday and I'm really looking forward to it",
]
A = None
GATE = threading.Lock()  # one request at a time on the model
STATE = {"n": 0}


def last_turn_is_voice(body):
    """MAIN's own voice turn: the coordinator's prompt, and the newest user turn ([tree] rides it) is spoken."""
    ms = body.get("messages") or []
    if not body.get("tools") or not any(m["role"] == "system" and "You are the coordinator" in str(m["content"]) for m in ms):
        return False
    turn = [str(m["content"]) for m in ms if m["role"] == "user" and "[tree] your sessions" in str(m["content"])]
    return bool(turn) and "[voice turn] This reply" in turn[-1]


class Proxy(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *a):
        pass

    def canned(self, body, delta):
        fin = "tool_calls" if delta.get("tool_calls") else "stop"
        self.send_response(200)
        if body.get("stream"):
            self.send_header("content-type", "text/event-stream")
            self.end_headers()
            for ch in ({"delta": {"role": "assistant", **delta}, "finish_reason": None}, {"delta": {}, "finish_reason": fin}):
                self.wfile.write(b"data: " + json.dumps({"id": "x", "object": "chat.completion.chunk", "model": "m", "choices": [{"index": 0, **ch}]}).encode() + b"\n\n")
            self.wfile.write(b"data: [DONE]\n\n")
        else:
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"id": "x", "object": "chat.completion", "model": "m", "choices": [{"index": 0, "message": {"role": "assistant", **delta}, "finish_reason": fin}]}).encode())

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        arm = self.path.split("/")[1]
        body = json.loads(raw or b"{}")
        if not last_turn_is_voice(body):
            mine = any("You are the coordinator" in str(m["content"]) for m in body.get("messages") or [] if m["role"] == "system")
            return self.canned(body, {"content": "(quiet)" if mine else "Read it, working on it. Nothing to report yet."})
        with GATE:
            STATE["n"] += 1
            with open(f"{A.out}/requests/{STATE['n']:03d}-{arm}.json", "wb") as f:
                f.write(raw)
            if A.dry:
                # turns alternate between the two shapes: line, then call (its feeling only in the call) · call, then line
                spoken = sum("[voice turn] This reply" in str(m["content"]) for m in body["messages"] if m["role"] == "user")
                if body["messages"][-1]["role"] == "tool":
                    return self.canned(body, {"content": 'On its way.\n\n<feel>\ncalm\n"on its way": determined\n</feel>'})
                sid = re.search(r"Notes app lead.*?(ses_[0-9a-f]+)", raw.decode())
                call = {"index": 0, "id": f"c{STATE['n']}", "type": "function", "function": {"name": "session_send", "arguments": json.dumps(
                    {"id": sid[1], "message": "please look at the search", "feel": "curious"})}}
                if spoken % 2:
                    return self.canned(body, {"content": "Asking them now.", "tool_calls": [call]})
                return self.canned(body, {"tool_calls": [call]})
            req = urllib.request.Request(A.upstream + self.path[len(arm) + 1:], data=raw, method="POST",
                                         headers={"content-type": "application/json", "authorization": self.headers.get("authorization") or ""})
            try:
                up = urllib.request.urlopen(req, timeout=600)
            except urllib.error.HTTPError as e:
                up = e
            self.send_response(up.status)
            self.send_header("content-type", up.headers.get("content-type") or "application/json")
            self.end_headers()
            while chunk := up.read1(65536):
                self.wfile.write(chunk)
                self.wfile.flush()


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


def call(port, path, data=None, tok="", timeout=900):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method="POST" if data is not None else "GET",
                                 data=json.dumps(data).encode() if data is not None else None,
                                 headers={"content-type": "application/json", "x-ygg-door": tok})
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read() or b"null")


def wait_quiet():
    while not A.dry and (left := A.quiet_min * 60 - (time.time() - os.stat(A.quiet_log).st_mtime)) > 0:
        time.sleep(min(left + 1, 60))


def main():
    global A
    p = argparse.ArgumentParser()
    p.add_argument("old"), p.add_argument("new")
    p.add_argument("--out", required=True)
    p.add_argument("--dry", action="store_true")
    p.add_argument("--turns", type=int, default=10)
    p.add_argument("--port", type=int, default=27790)
    p.add_argument("--upstream", default="http://192.168.50.1:8000")
    p.add_argument("--model", default="qwen4-35b-uncensored")
    p.add_argument("--key-file", default=f"{HOME}/.config/yggdrasil/omlx.key")
    p.add_argument("--arms", default="old,new", help="which arms to run (a later try of the new brain alone: new)")
    p.add_argument("--quiet-log", default=f"{HOME}/.local/share/yggdrasil/hub/logs/voice-agent.log")
    p.add_argument("--quiet-min", type=float, default=10)
    A = p.parse_args()
    os.makedirs(f"{A.out}/requests", exist_ok=True)
    threading.Thread(target=Server(("127.0.0.1", A.port), Proxy).serve_forever, daemon=True).start()
    # MAIN as it runs live (12-25): qwen4, thinking high; the sub-sessions never reach a model
    role = {"model": A.model, "variant": "high", "harness": "root"}
    json.dump({"default_agent": "build", "agent": {k: role for k in ("coordinator", "lead", "build", "fix", "research")}}, open(f"{A.out}/agents.json", "w"))
    arms, rows = {}, []
    try:
        for k, (arm, binary) in enumerate((("old", A.old), ("new", A.new))):
            if arm not in A.arms.split(","):
                continue
            name, port = f"feelhand-{arm}-{A.port}", A.port + 1 + k
            subprocess.run(["rm", "-rf", f"{HOME}/.cache/root-sim/{name}"], check=True)  # this rig's own scratch brain
            env = {**os.environ, "SIM_HARNESS": "0", "SIM_UPSTREAM_BASE_URL": f"http://127.0.0.1:{A.port}/{arm}/v1", "SIM_UPSTREAM_STYLE": "openai",
                   "SIM_UPSTREAM_KEY_FILE": A.key_file, "SIM_MODEL": A.model, "SIM_MODELS": A.model, "SIM_PROFILES": f"{A.out}/agents.json"}
            arms[arm] = {"name": name, "port": port}
            subprocess.run(["bash", f"{HERE}/brain-up.sh", name, str(port), binary], env=env, check=True)
            tok = open(f"{HOME}/.cache/root-sim/{name}/door-token").read().strip()
            main_id = call(port, "/session", {"title": "[MAIN]", "agent": "coordinator"}, tok)["id"]
            for t in CHILDREN:
                call(port, "/session", {"title": t, "parentID": main_id, "agent": "lead" if t.endswith("lead") else "build", "engine": "root"}, tok)
            arms[arm].update(tok=tok, main=main_id)
        for i, order in enumerate(ORDERS[: A.turns]):
            for arm, a in arms.items():
                wait_quiet()
                r = call(a["port"], f"/session/{a['main']}/message", {"parts": [{"type": "text", "text": order}], "modality": "voice"}, a["tok"])
                parts = r["parts"]
                rows.append({"arm": arm, "turn": i + 1, "order": order, "latency": r["info"]["time"].get("latency"), "error": r["info"].get("error"),
                             "shape": [q["tool"] + ":" + q["state"]["status"] if q["type"] == "tool" else "text" for q in parts if q["type"] in ("tool", "text")],
                             "out": [str(q["state"].get("output"))[:120] for q in parts if q["type"] == "tool"],
                             "texts": [q["text"] for q in parts if q["type"] == "text"]})
                json.dump(rows, open(f"{A.out}/turns.json", "w"), indent=1)
                print(time.strftime("%T"), arm, i + 1, rows[-1]["shape"], "plan" if any("<feel>" in t for t in rows[-1]["texts"]) else "NO PLAN", flush=True)
    finally:
        for a in arms.values():
            subprocess.run(["bash", f"{HERE}/brain-up.sh", a["name"], "down"])


main()
