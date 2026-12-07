# run: cd branch/voice && uv run python test_speech_key.py   (exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same checks against that copy (A/B)
"""The voice agent sends the speech server's key (owner 12-07 06:51Z: "speach to txt an txt to speech
not workung").

The Mac's rebuild (12-06) dropped the old voice server on :8001: speech now comes from oMLX on :8000,
which answers 401 to any request without "Authorization: Bearer <key>". The agent hard-coded the key
"not-needed", so no SPEACHES_URL could ever reach it. The REAL entrypoint and the REAL livekit
openai.STT run here against a fake oMLX that checks the key the same way.
  S1  SPEACHES_API_KEY set: the session's STT posts the audio with that key and gets the words back.
  S2  control: the fake server refuses a wrong key (the check above is not vacuous).
  S3  SPEACHES_API_KEY empty: the STT still sends a placeholder key (a server without keys, like the
      old wrapper or the local one, keeps working as before)."""
import asyncio
import os
import socket
import sys

from aiohttp import web


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


PORT = free_port()
KEY = "test-" + "omlx-key"
os.environ["SPEACHES_URL"] = f"http://127.0.0.1:{PORT}/v1"
os.environ["SPEACHES_API_KEY"] = KEY
os.environ["STT_MODEL"] = "mlx-community--Qwen3-ASR-1.7B-8bit"
os.environ["AGENT_TTS"] = "off"
if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])

import agent  # noqa: E402
from livekit import rtc  # noqa: E402
from livekit.agents import APIConnectOptions  # noqa: E402

import test_keyword_buffer as kb  # noqa: E402  (its fake room/session; importing runs nothing)

FAILS = []
SEEN = []  # (path, authorization, model) per request the fake oMLX got


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {detail}"))
    if not ok:
        FAILS.append(name)


async def transcriptions(req: web.Request):
    form = await req.post()
    auth = req.headers.get("Authorization", "")
    SEEN.append((req.path, auth, form.get("model")))
    if auth != f"Bearer {req.app['key']}":
        return web.json_response({"error": {"message": "Invalid API key"}}, status=401)
    return web.json_response({"text": "status of the labs over", "language": "en"})


async def start_fake_omlx(key):
    app = web.Application()
    app["key"] = key
    app.router.add_post("/v1/audio/transcriptions", transcriptions)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", PORT).start()
    return runner


async def session_stt():
    """The STT the REAL entrypoint hands its AgentSession (the session itself is a fake)."""
    seen = {}

    class Capture(kb.FakeSession):
        def __init__(self, **kw):
            super().__init__(**kw)
            seen.update(kw)

    agent.AgentSession = Capture
    agent.silero.VAD.load = lambda **kw: None
    agent.RoomOptions = lambda **kw: None
    agent.Agent = lambda **kw: None
    await agent.entrypoint(kb.FakeCtx())
    return seen["stt"]


def half_second():
    sr = 16000
    return [rtc.AudioFrame(data=b"\0\0" * (sr // 2), sample_rate=sr, num_channels=1, samples_per_channel=sr // 2)]


async def recognize(stt):
    ev = await stt.recognize(half_second(), conn_options=APIConnectOptions(max_retry=0, timeout=5))
    return ev.alternatives[0].text


async def s1(key):
    runner = await start_fake_omlx(key)
    try:
        stt = await session_stt()
        SEEN.clear()
        try:
            text = await recognize(stt)
        except Exception as e:  # noqa: BLE001
            text = f"raised {type(e).__name__}: {e}"
        got = SEEN[0] if SEEN else None
        check("S1 the session's STT sends the configured key", got is not None and got[1] == f"Bearer {KEY}", got)
        check("S1 the STT asks for the configured model", got is not None and got[2] == "mlx-community--Qwen3-ASR-1.7B-8bit", got)
        check("S1 the words come back", text == "status of the labs over", text)
    finally:
        await runner.cleanup()


async def s2():
    runner = await start_fake_omlx("another-key")
    try:
        stt = await session_stt()
        try:
            await recognize(stt)
            check("S2 a wrong key is refused (fake oMLX checks keys)", False, "no error")
        except Exception as e:  # noqa: BLE001
            check("S2 a wrong key is refused (fake oMLX checks keys)", "401" in str(e) or "Invalid API key" in str(e), f"{type(e).__name__}: {e}")
    finally:
        await runner.cleanup()


async def s3():
    saved = agent.SPEACHES_API_KEY
    agent.SPEACHES_API_KEY = ""
    try:
        stt = await session_stt()
        key = getattr(getattr(stt, "_client", None), "api_key", None)
        check("S3 no key configured: a placeholder is sent (keyless servers unchanged)", key == "not-needed", key)
    finally:
        agent.SPEACHES_API_KEY = saved


async def main():
    for part in (lambda: s1(KEY), s2, s3):
        try:
            await part()
        except Exception as e:  # noqa: BLE001
            check(f"{getattr(part, '__name__', 'part')} (raised)", False, f"{type(e).__name__}: {e}")
    print(f"\n{'GREEN' if not FAILS else 'RED'}: {len(FAILS)} failure(s) {FAILS if FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
