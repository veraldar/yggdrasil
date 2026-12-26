# run: cd branch/voice && uv run python test_tts_frames.py   (or pytest; exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same scenarios against that copy (A/B)
"""The phone's speech over the room carries the piece marks (voice cursor, 12-07).

The REAL entrypoint runs against a fake room; its `tts_stream` RPC calls a fake app route on loopback.
  T1  the phone asks for frames: the ask reaches the route (words only: cut points an older phone may send
      never do), the answer says `framing: "v1"`, and the room's bytes are the route's bytes, untouched.
  T2  an old phone (no `frames`): the route gets only text + lang, the answer has no `framing`.
  T3  frames asked, but the route answers raw PCM (an old door): no `framing`, bytes untouched.
  T4  French: `frames` goes on with its language."""
import asyncio
import json
import os
import struct
import sys
import threading
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])
os.environ["AGENT_TTS"] = "off"

import agent  # noqa: E402

FAILS = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {detail}"))
    if not ok:
        FAILS.append(name)


def frame(t, payload: bytes) -> bytes:
    return struct.pack("<BI", t, len(payload)) + payload


PCM = bytes(range(256)) * 40
FRAMED = (
    frame(3, json.dumps({"i": 0, "charStart": 0, "charEnd": 18, "sample": 0, "via": "cpu"}).encode())
    + frame(1, PCM[:4000])
    + frame(3, json.dumps({"i": 1, "charStart": 19, "charEnd": 34, "sample": 2000, "via": "cpu"}).encode())
    + frame(1, PCM[4000:])
)


class Route(BaseHTTPRequestHandler):
    seen: list = []
    framed = True
    voice = ""

    def do_POST(self):  # noqa: N802
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Route.seen.append(body)
        framed = Route.framed and body.get("frames") is True
        out = FRAMED if framed else PCM
        self.send_response(200)
        self.send_header("content-type", "application/octet-stream")
        self.send_header("x-sample-rate", "24000")
        if framed:
            self.send_header("x-tts-framing", "v1")
        if Route.voice:
            self.send_header("x-tts-voice", Route.voice)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        for k in range(0, len(out), 777):  # odd-sized writes: the relay must not care
            self.wfile.write(out[k : k + 777])

    def log_message(self, *a):
        pass


class Writer:
    def __init__(self, sink):
        self.sink = sink

    async def write(self, b):
        self.sink.extend(b)

    async def aclose(self):
        self.sink.closed = True


class Sink(bytearray):
    closed = False


class FakeLocal:
    identity = "agent-test"

    def __init__(self):
        self.rpcs = {}
        self.streams = []

    async def set_attributes(self, attrs):
        pass

    def register_rpc_method(self, name, fn):
        self.rpcs[name] = fn

    async def perform_rpc(self, **kw):
        return "ok"

    async def stream_bytes(self, name, topic, destination_identities, attributes):
        s = Sink()
        self.streams.append((topic, attributes, s))
        return Writer(s)


class FakeRoom:
    def __init__(self):
        self.name = "main"
        self.local_participant = FakeLocal()
        human = types.SimpleNamespace(identity="user_main", sid="PA_human", metadata=json.dumps({"mode": "free"}), attributes={})
        self.remote_participants = {"user_main": human}

    def on(self, ev, cb=None):
        return cb if cb is not None else (lambda f: f)


class FakeSession:
    def __init__(self, **kw):
        self.input = types.SimpleNamespace(set_audio_enabled=lambda on: None)

    def on(self, ev, cb=None):
        return cb if cb is not None else (lambda f: f)

    async def start(self, **kw):
        pass

    def update_options(self, **kw):
        pass


class FakeCtx:
    def __init__(self):
        self.room = FakeRoom()

    def shutdown(self, reason=""):
        pass


async def boot():
    agent.AgentSession = FakeSession
    agent.silero.VAD.load = lambda **kw: None
    agent.openai.STT = lambda **kw: None
    agent.RoomOptions = lambda **kw: None
    agent.Agent = lambda **kw: None
    ctx = FakeCtx()
    await agent.entrypoint(ctx)
    return ctx.room.local_participant


async def ask(local, payload):
    n = len(local.streams)
    answer = json.loads(await local.rpcs["tts_stream"](types.SimpleNamespace(payload=json.dumps(payload), caller_identity="user_main")))
    for _ in range(100):
        if len(local.streams) > n and local.streams[-1][2].closed:
            break
        await asyncio.sleep(0.02)
    got = bytes(local.streams[-1][2]) if len(local.streams) > n else None
    return answer, got, Route.seen[-1]


SEGS = [{"charStart": 0, "emo": None, "mood": None}, {"charStart": 19, "emo": "proud", "mood": "done"}]
TEXT = "The build is done. All tests pass."


async def scenarios():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Route)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    agent.APP_URL = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        local = await boot()
        Route.framed = True
        a, got, req = await ask(local, {"id": "t1", "text": TEXT, "lang": "en", "frames": True, "segments": SEGS})
        check("T1 frames reach the route, words only (no cut points)", req == {"text": TEXT, "lang": "en", "frames": True}, req)
        check("T1 the answer says framing v1", a == {"status": 200, "rate": 24000, "framing": "v1"}, a)
        check("T1 the room's bytes are the route's bytes", got == FRAMED, (len(got or b""), len(FRAMED)))
        check("T1 the byte stream is the phone's (topic + id)", local.streams[-1][:2] == ("bifrost.tts", {"id": "t1"}), local.streams[-1][:2])

        a, got, req = await ask(local, {"id": "t2", "text": TEXT, "lang": "en"})
        check("T2 an old phone: text + lang only", req == {"text": TEXT, "lang": "en"}, req)
        check("T2 no framing in the answer", a == {"status": 200, "rate": 24000}, a)
        check("T2 raw PCM, untouched", got == PCM, len(got or b""))

        Route.framed = False
        a, got, req = await ask(local, {"id": "t3", "text": TEXT, "lang": "en", "frames": True, "segments": SEGS})
        check("T3 an old door: no framing in the answer", "framing" not in a, a)
        check("T3 raw PCM, untouched", got == PCM, len(got or b""))

        Route.framed = True
        a, got, req = await ask(local, {"id": "t4", "text": TEXT, "lang": "fr", "frames": True})
        check("T4 French: frames with its language", req == {"text": TEXT, "lang": "fr", "frames": True}, req)
        check("T4 framed answer", a.get("framing") == "v1" and got == FRAMED, a)

        # a worn skin look's voice (ygg-skin/1 §2.1) is passed on as asked; junk types are not
        a, got, req = await ask(local, {"id": "t5", "text": TEXT, "lang": "en", "voice": "am_onyx", "speed": 0.95})
        check("T5 the look's voice and speed reach the route", req == {"text": TEXT, "lang": "en", "voice": "am_onyx", "speed": 0.95}, req)
        a, got, req = await ask(local, {"id": "t6", "text": TEXT, "lang": "en", "voice": 7, "speed": 0.95})
        check("T6 a voice that is not a string is dropped (and its speed with it)", req == {"text": TEXT, "lang": "en"}, req)
        a, got, req = await ask(local, {"id": "t7", "text": TEXT, "lang": "en", "voice": "af_heart", "speed": True})
        check("T7 a boolean is no speed", req == {"text": TEXT, "lang": "en", "voice": "af_heart"}, req)

        # the root that speaks (voice per root): passed on, and the voice the route chose comes back
        Route.voice = "bf_emma"
        a, got, req = await ask(local, {"id": "t8", "text": TEXT, "lang": "en", "root": "thor-2"})
        check("T8 the root reaches the route", req == {"text": TEXT, "lang": "en", "root": "thor-2"}, req)
        check("T8 the answer names the chosen voice", a.get("voice") == "bf_emma", a)
        Route.voice = ""
        a, got, req = await ask(local, {"id": "t9", "text": TEXT, "lang": "en", "root": 7})
        check("T9 a root that is not a string is dropped", req == {"text": TEXT, "lang": "en"}, req)
        check("T9 today's voice: no voice named", "voice" not in a, a)
    finally:
        srv.shutdown()


def check_job_entrypoint():
    """T0 the worker's job runs `entrypoint` (12-07: helpers placed under the @server.rtc_session decorator
    made LiveKit run tts_request as the job — every dispatch crashed; the fake room never saw it)."""
    fn = getattr(agent.server, "_entrypoint_fnc", None)
    check("T0 the worker's job entrypoint is entrypoint()", getattr(fn, "__name__", "") == "entrypoint", fn)


def test_tts_frames():
    FAILS.clear()
    check_job_entrypoint()
    assert not FAILS, FAILS


def test_room_rpc():
    FAILS.clear()
    asyncio.run(scenarios())
    assert not FAILS, FAILS


if __name__ == "__main__":
    check_job_entrypoint()
    asyncio.run(scenarios())
    print(f"\n{'GREEN' if not FAILS else 'RED'}: {len(FAILS)} failure(s) {FAILS if FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    sys.exit(1 if FAILS else 0)
