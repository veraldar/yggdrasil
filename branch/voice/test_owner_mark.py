# run: cd branch/voice && uv run python test_owner_mark.py   (exit 0 = green)
"""Every turn the voice agent sends is the owner's own speech, and says so: its POST carries the
door's send key (meta.key), the mark the app's typed sends carry. Since 12-08 a user turn with no
mark is taken for a script's — never "(you)", hidden on MAIN, no owner ask (lib/owner-turn.ts,
asks.rs). Three ways a spoken turn goes WITHOUT `modality: voice`, so the key is its only mark:
  1. a hands-free turn the brain takes as voice (the /tree probe answers)  → voice + key
  2. an "over and out" turn: its answer comes in writing                    → key, no voice
  3. the /tree probe gets no answer (the brain restarting)                  → key, no voice
Since 12-15 the marks count only on a call that carries the door's secret (x-ygg-door): each turn sends it.
Fake brain: GET /tree answers 200 or 500 (MODE), POST …/message records the body and answers JSON."""
import asyncio, json, os, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ["YGG_DOOR_TOKEN"] = "door-for-the-test"  # the door's secret (root/src/door.rs)
os.environ["AGENT_STREAM_TTS"] = "0"  # the plain POST (the streamed one sends the same body)
from livekit.agents.llm import ChatContext
from livekit.agents.types import APIConnectOptions
from agent import OpenCodeLLM, OpenCodeStream

MODE = {"tree": 200}
BODIES = []
DOORS = []

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _json(self, code, o):
        self.send_response(code); self.send_header("content-type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps(o).encode())
    def do_GET(self):
        if self.path.startswith("/tree"):
            return self._json(MODE["tree"], [] if MODE["tree"] == 200 else {"error": "restarting"})
        self._json(200, {"id": "ses_x", "title": "x"})
    def do_POST(self):
        n = int(self.headers.get("content-length") or 0); body = self.rfile.read(n)
        if "/message" in self.path:
            BODIES.append(json.loads(body)); DOORS.append(self.headers.get("x-ygg-door"))
            return self._json(200, {"parts": [{"type": "text", "text": "noted."}]})
        self._json(200, {"id": "ses_x"})

srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()

async def turn(words, *, written=False, tree=200):
    MODE["tree"] = tree
    oc = OpenCodeLLM(f"http://127.0.0.1:{srv.server_port}")
    async def sid(): return "ses_x"
    oc._ensure_session = sid
    oc.mode_state["mode"] = "free"
    oc.written_reply = written
    ctx = ChatContext(); ctx.add_message(role="user", content=words)
    s = OpenCodeStream(llm=oc, chat_ctx=ctx, tools=[], conn_options=APIConnectOptions(max_retry=0))
    async for _ in s:
        pass
    return BODIES[-1]

fails = 0
def check(name, ok, got):
    global fails
    print(("ok  " if ok else "FAIL"), name, "" if ok else json.dumps(got))
    fails += 0 if ok else 1

key = lambda b: isinstance(b.get("meta"), dict) and isinstance(b["meta"].get("key"), str) and 8 <= len(b["meta"]["key"]) <= 64
b1 = asyncio.run(turn("what is the lab lead doing over"))
check("1 a hands-free turn: voice and the owner's send key", b1.get("modality") == "voice" and key(b1), b1)
b2 = asyncio.run(turn("write me the summary over and out", written=True))
check("2 an 'over and out' turn (answered in writing): no voice, still the owner's key", "modality" not in b2 and key(b2), b2)
b3 = asyncio.run(turn("are you there over", tree=500))
check("3 the /tree probe unanswered: no voice, still the owner's key", "modality" not in b3 and key(b3), b3)
check("one key per turn (the brain runs a key it has seen once)", len({b["meta"]["key"] for b in BODIES if key(b)}) == len(BODIES), [b.get("meta") for b in BODIES])
check("every turn carries the door's secret (the brain counts the key as the owner's only with it)", DOORS and all(d == "door-for-the-test" for d in DOORS), DOORS)
srv.shutdown()
print("GREEN" if not fails else f"RED: {fails}")
sys.exit(1 if fails else 0)
