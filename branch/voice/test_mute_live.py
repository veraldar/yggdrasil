"""The mute key against the REAL agent, LiveKit and VAD (test_mute.py has the same rules on fakes): the phone's mic
leaves the room in the MIDDLE of a word. A private LiveKit (docker, loopback, own ports), a stand-in recogniser (it
answers every segment it is given) and a stand-in brain (it records what is sent). Skipped without docker.

  * told `phone_mode {muted: true}` the agent ends the segment itself: the words reach the recogniser, the turn is
    open, nothing is sent; a tap on the bars sends them once. (Not told — the control — the segment never ends.)
  * 20 s of a muted mic: the agent is still in the room; unmuted, it hears again.

    uv run --with pytest pytest -q test_mute_live.py
"""
import asyncio
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from test_phone_after_agent import KEY, SECRET, free_port

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "sim"))
import heavy  # noqa: E402
SPEECH = os.path.join(HERE, "..", "..", "sim", "onboarding-walk", "voice-hello.wav")
WORDS = "Tell the lead that I want the report"
pytestmark = pytest.mark.skipif(shutil.which("docker") is None, reason="needs docker (livekit-server)")


class World(BaseHTTPRequestHandler):
    """the recogniser (/v1/audio/transcriptions) and the brain (/session…) of one test run"""

    stt: list[float] = []
    sent: list[str] = []

    def log_message(self, *a):
        pass

    def _json(self, o, code=200):
        b = json.dumps(o).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == "/session":
            return self._json([])
        if re.fullmatch(r"/session/ses_x", self.path):
            return self._json({"id": "ses_x", "model": {"id": "x"}})
        return self._json({}, 404)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path.endswith("/transcriptions"):
            World.stt.append(time.monotonic())
            return self._json({"text": WORDS, "language": "en", "duration": 1.0, "segments": []})
        if self.path == "/session":
            return self._json({"id": "ses_x"})
        if self.path.endswith("/message"):
            World.sent.append(body.decode())
            b = b'event: message.completed\ndata: {"info":{}}\n\n'
            self.send_response(200)
            self.send_header("content-type", "text/event-stream")
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            return self.wfile.write(b)
        return self._json({})


@pytest.fixture(scope="module")
def stack():
    with heavy.alone_here("test_mute_live"):
        yield from _stack()


def _stack():
    if subprocess.run(["docker", "image", "inspect", "livekit/livekit-server:latest"], capture_output=True).returncode:
        pytest.skip("no livekit/livekit-server image")
    world = ThreadingHTTPServer(("127.0.0.1", 0), World)
    threading.Thread(target=world.serve_forever, daemon=True).start()
    w = f"http://127.0.0.1:{world.server_port}"
    port, tcp, udp0, http = free_port(), free_port(), free_port(), free_port()
    name = f"fmu-lk-{uuid.uuid4().hex[:8]}"
    cfg = f"port: {port}\nbind_addresses: [127.0.0.1]\nrtc:\n  tcp_port: {tcp}\n  port_range_start: {udp0}\n  port_range_end: {udp0 + 40}\n  use_external_ip: false\nkeys:\n  {KEY}: {SECRET}\n"
    subprocess.run(["docker", "run", "-d", "--rm", "--name", name, "--network", "host", "-e", f"LIVEKIT_CONFIG={cfg}", "livekit/livekit-server:latest"], check=True, capture_output=True)
    log = tempfile.NamedTemporaryFile("w+", prefix="mute-live-", suffix=".log", delete=False)
    env = dict(os.environ, LIVEKIT_URL=f"ws://127.0.0.1:{port}", LIVEKIT_API_KEY=KEY, LIVEKIT_API_SECRET=SECRET, AGENT_NAME="fae-agent",
               OPENCODE_URL=w, SPEACHES_URL=w + "/v1", AGENT_HTTP_PORT=str(http), AGENT_TTS="off", AGENT_LOAD="off")
    env.pop("YGGDRASIL_SESSION_ID", None)
    agent = None
    try:
        for _ in range(3):  # the LiveKit may still be starting
            time.sleep(1)
            agent = subprocess.Popen(heavy.capped([sys.executable, "agent.py", "start"]), cwd=os.environ.get("AGENT_DIR", HERE), env=env, stdout=log, stderr=log)
            for _ in range(120):
                if "registered worker" in open(log.name).read():
                    break
                time.sleep(0.25)
                if agent.poll() is not None:
                    break
            else:
                pytest.fail("the agent never registered with the private LiveKit")
            if agent.poll() is None:
                break
        yield f"ws://127.0.0.1:{port}", f"http://127.0.0.1:{port}", log.name
    finally:
        if agent and agent.poll() is None:
            agent.send_signal(signal.SIGTERM)  # our own child, by handle
            try:
                agent.wait(15)
            except subprocess.TimeoutExpired:
                agent.kill()
        subprocess.run(["docker", "stop", "-t", "1", name], capture_output=True)
        world.shutdown()
        log.close()


class Phone:
    """a phone in the room: its mic track, and the RPCs of the app"""

    def __init__(self, ws, http):
        self.ws, self.http, self.name = ws, http, f"room-{uuid.uuid4().hex[:6]}"

    async def __aenter__(self):
        from livekit import api, rtc

        self.rtc, self.api, self.lk = rtc, api, api.LiveKitAPI(self.http, KEY, SECRET)
        tok = api.AccessToken(KEY, SECRET).with_identity("user_" + self.name).with_grants(api.VideoGrants(room_join=True, room=self.name)).to_jwt()
        self.room = rtc.Room()
        await self.room.connect(self.ws, tok)
        for m in ("turn_state", "voice_command", "free_state", "cue", "reply_early"):
            self.room.local_participant.register_rpc_method(m, lambda d: "ok")
        await self.lk.agent_dispatch.create_dispatch(api.CreateAgentDispatchRequest(agent_name="fae-agent", room=self.name))
        for _ in range(150):
            a = [p for p in self.room.remote_participants.values() if p.attributes.get("bifrost.serving") == "1"]
            if a:
                break
            await asyncio.sleep(0.1)
        assert a, "no agent serves the room"
        self.agent = a[0].identity
        await self.rpc("phone_mode", {"mode": "free"})
        return self

    async def __aexit__(self, *a):
        await self.room.disconnect()
        await self.lk.aclose()

    async def rpc(self, method, payload=None):
        return await self.room.local_participant.perform_rpc(destination_identity=self.agent, method=method, payload=json.dumps(payload or {}), response_timeout=15)

    async def turn_open(self):
        return json.loads(await self.rpc("turn_open"))["open"]

    async def here(self):
        ps = await self.lk.room.list_participants(self.api.ListParticipantsRequest(room=self.name))
        return self.agent in {p.identity for p in ps.participants}

    async def talk(self, secs, tail=0.0):
        """open the mic, say `secs` of the clip (then `tail` s of silence), and take the mic out of the room at once"""
        rtc = self.rtc
        with wave.open(SPEECH) as f:
            rate, ch, pcm = f.getframerate(), f.getnchannels(), f.readframes(f.getnframes())
        src = rtc.AudioSource(rate, ch, queue_size_ms=100)
        track = rtc.LocalAudioTrack.create_audio_track("mic", src)
        pub = await self.room.local_participant.publish_track(track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE))
        await asyncio.sleep(0.6)  # the agent subscribes
        n = rate // 50
        size = n * ch * 2
        start = int(rate * 0.2) * ch * 2
        pcm = pcm[start : start + int(rate * secs) * ch * 2] + b"\0" * (int(rate * tail) * ch * 2)
        for i in range(0, len(pcm) - size, size):
            await src.capture_frame(rtc.AudioFrame(pcm[i : i + size], rate, ch, n))
        await self.room.local_participant.unpublish_track(pub.sid)


async def until(ok, secs):
    end = time.monotonic() + secs
    while time.monotonic() < end:
        r = ok()
        if asyncio.iscoroutine(r):
            r = await r
        if r:
            return True
        await asyncio.sleep(0.1)
    return False


def tail(log):
    return "\n".join(l[:240] for l in open(log).read().splitlines()[-40:])


@pytest.mark.parametrize("told", [True, False], ids=["told", "not-told"])
def test_words_cut_by_the_mute_key_are_kept(stack, told):
    async def go():
        World.stt.clear(), World.sent.clear()
        async with Phone(*stack[:2]) as p:
            await p.talk(1.6)  # …mid-sentence
            if told:
                await p.rpc("phone_mode", {"mode": "free", "muted": True})
            heard = await until(lambda: World.stt, 4)
            if not told:
                assert not heard, "the control: with nobody ending it the segment never reaches the recogniser"
                return
            assert heard, "the words cut by the tap never reached the recogniser\n" + tail(stack[2])
            await asyncio.sleep(3)
            assert await p.turn_open(), "the words are not kept\n" + tail(stack[2])
            assert not World.sent, "sent by itself"
            await p.rpc("commit_turn")
            assert await until(lambda: World.sent, 6), "the tap on the bars sent nothing\n" + tail(stack[2])
            await asyncio.sleep(1)
            assert len(World.sent) == 1 and World.sent[0].count(WORDS) == 1, World.sent
            assert not await p.turn_open()

    asyncio.run(go())


def test_a_muted_mic_keeps_its_agent_and_is_heard_again(stack):
    async def go():
        World.stt.clear(), World.sent.clear()
        async with Phone(*stack[:2]) as p:
            await p.rpc("phone_mode", {"mode": "free", "muted": True})
            await asyncio.sleep(20)  # past livekit's 15 s "away"
            assert await p.here(), "the agent left a muted phone\n" + tail(stack[2])
            await p.rpc("phone_mode", {"mode": "free"})
            await p.talk(2.5, tail=1.5)
            assert await until(lambda: World.stt, 5), "unmuted, it hears nothing\n" + tail(stack[2])
            assert await until(p.turn_open, 3)

    asyncio.run(go())


def test_a_turn_push_the_phone_never_answers_is_sent_again(stack):
    """the real livekit call: its limits are in seconds, and a lost push is noticed while a reply is still being made"""

    async def go():
        World.stt.clear(), World.sent.clear()
        async with Phone(*stack[:2]) as p:
            got = []

            async def turn_state(d):
                got.append((time.monotonic(), d.payload))
                if len(got) == 1:
                    await asyncio.sleep(30)  # it never answers this one
                return "ok"

            p.room.local_participant.register_rpc_method("turn_state", turn_state)
            await p.talk(2.5, tail=1.5)
            assert await until(lambda: len(got) >= 2, 4), f"never sent again: {got}\n" + tail(stack[2])
            assert got[1][1] == got[0][1] and json.loads(got[0][1])["open"] is True, got
            assert got[1][0] - got[0][0] < 2.5, got
            await asyncio.sleep(2)
            assert len([g for g in got if g[1] == got[0][1]]) == 2, f"answered, and still sent: {got}"

    asyncio.run(go())
