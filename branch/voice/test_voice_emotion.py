# run: cd branch/voice && uv run python test_voice_emotion.py   (exit 0 = green)
"""Spoken emotion analysis in branch/voice/agent.py (Voice Lab :8770 -> brain meta.voice_emo -> phone):
  1. map_voice_emotion: canonical 7 feelings, lab classes, low-conf safe calm default, high-energy fallback.
  2. TurnAudio + pcm16k_from_buffer: 48 kHz stereo -> 16 kHz mono s16le, 25 s cap, take/clear.
  3. CapturingSTT + OpenCodeStream end-to-end against fake :8770 and fake brain:
     - spoken turn sends PCM to /analyze?speaker=owner&sr=16000 -> meta.voice_emo on brain POST + user_emo callback
     - analyzer HTTP 500 / unreachable -> fail-open: spoken turn STILL lands with modality=voice + meta.key
     - too-short audio (< 0.3 s) -> analyzer not called, turn still lands
     - noise/empty/aborted turn -> audio cleared, analyzer NOT called."""
import asyncio, json, os, sys, threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

os.environ["AGENT_STREAM_TTS"] = "0"
from livekit import rtc
from livekit.agents import stt
from livekit.agents.llm import ChatContext
from livekit.agents.types import APIConnectOptions

import agent
from agent import (
    CapturingSTT,
    OpenCodeLLM,
    OpenCodeStream,
    TurnAudio,
    analyze_voice_emotion,
    map_voice_emotion,
    pcm16k_from_buffer,
)

fails = 0


def check(name: str, ok: bool, got=None) -> None:
    global fails
    print(("ok  " if ok else "FAIL"), name, "" if ok else json.dumps(got, default=str)[:240])
    fails += 0 if ok else 1


# ---- 1. Pure mapping tests ----
m_angry = map_voice_emotion(
    {"label": "angry", "conf": 0.72, "arousal": 0.81, "valence": 0.25, "dominance": 0.77, "vanta": "angry", "normalised": True}
)
check("map angry high-conf -> frustrated/err/high", m_angry and m_angry["emo"] == "frustrated" and m_angry["mood"] == "err" and m_angry["energy"] == "high" and m_angry["raw"] == "angry" and m_angry["normalised"] is True, m_angry)

m_happy = map_voice_emotion({"label": "happy", "conf": 0.65, "arousal": 0.72, "valence": 0.78})
check("map happy -> happy/idle/high", m_happy and m_happy["emo"] == "happy" and m_happy["mood"] == "idle" and m_happy["energy"] == "high", m_happy)

m_disgust = map_voice_emotion({"label": "disgust", "conf": 0.60, "arousal": 0.50, "valence": 0.30})
check("map disgust -> frustrated/err/mid", m_disgust and m_disgust["emo"] == "frustrated" and m_disgust["mood"] == "err" and m_disgust["energy"] == "mid", m_disgust)

m_fear = map_voice_emotion({"label": "fear", "conf": 0.58, "arousal": 0.68, "valence": 0.28})
check("map fear -> frustrated/err", m_fear and m_fear["emo"] == "frustrated", m_fear)

m_sad = map_voice_emotion({"label": "sad", "conf": 0.70, "arousal": 0.22, "valence": 0.25})
check("map sad -> calm/idle/low (raw kept)", m_sad and m_sad["emo"] == "calm" and m_sad["energy"] == "low" and m_sad["raw"] == "sad", m_sad)

m_surp = map_voice_emotion({"label": "surprise", "conf": 0.61, "arousal": 0.66})
check("map surprise -> curious/work", m_surp and m_surp["emo"] == "curious" and m_surp["mood"] == "work", m_surp)

m_proud = map_voice_emotion({"label": "proud", "conf": 0.80, "arousal": 0.55})
check("map canonical proud -> proud/done", m_proud and m_proud["emo"] == "proud" and m_proud["mood"] == "done", m_proud)

m_low_calm = map_voice_emotion({"label": "angry", "conf": 0.31, "arousal": 0.42, "valence": 0.45})
check("low-conf moderate arousal defaults safely to calm", m_low_calm and m_low_calm["emo"] == "calm" and m_low_calm["mood"] == "idle", m_low_calm)

m_low_hi_neg = map_voice_emotion({"label": "neutral", "conf": 0.30, "arousal": 0.78, "valence": 0.28})
check("low-conf high arousal + low valence -> frustrated", m_low_hi_neg and m_low_hi_neg["emo"] == "frustrated" and m_low_hi_neg["energy"] == "high", m_low_hi_neg)

m_low_hi_pos = map_voice_emotion({"label": "neutral", "conf": 0.30, "arousal": 0.76, "valence": 0.72})
check("low-conf high arousal + high valence -> happy", m_low_hi_pos and m_low_hi_pos["emo"] == "happy", m_low_hi_pos)

m_low_hi_mid = map_voice_emotion({"label": "neutral", "conf": 0.30, "arousal": 0.76, "valence": 0.50})
check("low-conf high arousal + mid valence -> determined", m_low_hi_mid and m_low_hi_mid["emo"] == "determined" and m_low_hi_mid["mood"] == "deleg", m_low_hi_mid)

check("invalid payloads return None", map_voice_emotion(None) is None and map_voice_emotion({}) is None)


# ---- 2. PCM conversion & TurnAudio ----
# 1.0 s of 48 kHz stereo sine wave -> 16 kHz mono s16le (~32000 bytes)
t48 = np.arange(48000, dtype=np.float32) / 48000.0
wave_mono = (np.sin(2 * np.pi * 220 * t48) * 16000).astype("<i2")
stereo = np.column_stack([wave_mono, wave_mono]).reshape(-1)
real_frame = rtc.AudioFrame(data=stereo.tobytes(), sample_rate=48000, num_channels=2, samples_per_channel=48000)
pcm16 = pcm16k_from_buffer(real_frame)
check("48k stereo 1s -> 16k mono s16le (~32000 bytes)", len(pcm16) == 32000, len(pcm16))

buf = TurnAudio(max_bytes=1000)
buf.add(b"\x01\x02" * 400)  # 800 B
buf.add(b"\x03\x04" * 300)  # +600 B -> capped to newest 1000 B
taken = buf.take()
check("TurnAudio caps to max_bytes keeping newest tail", len(taken) == 1000 and taken.endswith(b"\x03\x04" * 300), len(taken))
check("TurnAudio.take() empties buffer", buf.take() == b"")


# ---- 3. CapturingSTT + OpenCodeStream + fake :8770 + fake brain ----
ANALYZER_MODE = {"code": 200, "resp": {"label": "happy", "conf": 0.74, "arousal": 0.71, "valence": 0.82, "dominance": 0.64, "vanta": "happy", "normalised": True}}
ANALYZER_HITS = []
BRAIN_BODIES = []


class FakeAnalyzer(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n)
        ANALYZER_HITS.append((self.path, self.headers.get("Content-Type"), len(raw)))
        body = json.dumps(ANALYZER_MODE["resp"]).encode()
        self.send_response(ANALYZER_MODE["code"])
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class FakeBrain(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, code, o):
        b = json.dumps(o).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.startswith("/tree"):
            return self._json(200, [])
        self._json(200, {"id": "ses_emo", "title": "emo"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n))
        if "/message" in self.path:
            BRAIN_BODIES.append(body)
            return self._json(200, {"parts": [{"type": "text", "text": "noted."}]})
        self._json(200, {"id": "ses_emo"})


emo_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeAnalyzer)
brain_srv = ThreadingHTTPServer(("127.0.0.1", 0), FakeBrain)
threading.Thread(target=emo_srv.serve_forever, daemon=True).start()
threading.Thread(target=brain_srv.serve_forever, daemon=True).start()


class DummyInnerSTT(stt.STT):
    def __init__(self):
        super().__init__(capabilities=stt.STTCapabilities(streaming=False, interim_results=False))

    async def _recognize_impl(self, buffer, *, language=None, conn_options=None):
        return stt.SpeechEvent(
            type=stt.SpeechEventType.FINAL_TRANSCRIPT,
            alternatives=[stt.SpeechData(language="en", text="that worked great over")],
        )


async def run_e2e():
    emo_url = f"http://127.0.0.1:{emo_srv.server_port}"
    brain_url = f"http://127.0.0.1:{brain_srv.server_port}"
    ta = TurnAudio()
    cstt = CapturingSTT(DummyInnerSTT(), ta.add)
    ev = await cstt.recognize(real_frame)
    check("CapturingSTT delegates transcript & captures PCM", ev.alternatives[0].text == "that worked great over" and ta._total == 32000, ta._total)

    oc = OpenCodeLLM(brain_url)
    async def sid():
        return "ses_emo"
    oc._ensure_session = sid
    oc.mode_state["mode"] = "free"
    oc.take_turn_audio = ta.take
    oc.clear_turn_audio = ta.clear
    oc.analyze_audio = lambda pcm: analyze_voice_emotion(pcm, url=emo_url, speaker="owner", timeout_s=2.0)
    rpc_seen = []
    oc.on_user_emo = rpc_seen.append

    ctx = ChatContext()
    ctx.add_message(role="user", content="that worked great over")
    s = OpenCodeStream(llm=oc, chat_ctx=ctx, tools=[], conn_options=APIConnectOptions(max_retry=0))
    async for _ in s:
        pass

    check("analyzer called once with 16k audio/L16", len(ANALYZER_HITS) == 1 and "sr=16000" in ANALYZER_HITS[0][0] and "speaker=owner" in ANALYZER_HITS[0][0] and ANALYZER_HITS[0][1] == "audio/L16" and ANALYZER_HITS[0][2] == 32000, ANALYZER_HITS)
    b1 = BRAIN_BODIES[-1]
    ve1 = (b1.get("meta") or {}).get("voice_emo")
    check("brain POST carries modality=voice + meta.voice_emo", b1.get("modality") == "voice" and ve1 and ve1["emo"] == "happy" and ve1["mood"] == "idle" and ve1["energy"] == "high", b1)
    check("on_user_emo callback fired with mapped tag", len(rpc_seen) == 1 and rpc_seen[0]["emo"] == "happy", rpc_seen)

    # Fail-open when analyzer returns 500: turn still ships!
    ANALYZER_MODE["code"] = 500
    ta.add(pcm16)
    ctx2 = ChatContext()
    ctx2.add_message(role="user", content="still checking the build over")
    s2 = OpenCodeStream(llm=oc, chat_ctx=ctx2, tools=[], conn_options=APIConnectOptions(max_retry=0))
    async for _ in s2:
        pass
    b2 = BRAIN_BODIES[-1]
    check("analyzer 500 fails open: turn still lands without voice_emo", b2.get("modality") == "voice" and "voice_emo" not in (b2.get("meta") or {}) and "key" in (b2.get("meta") or {}), b2)

    # Too-short audio (< 0.3s) skips analyzer cleanly
    ANALYZER_MODE["code"] = 200
    hits_before = len(ANALYZER_HITS)
    ta.add(b"\x00\x00" * 1000)  # 2000 B < 9600 B
    ctx3 = ChatContext()
    ctx3.add_message(role="user", content="short clip over")
    s3 = OpenCodeStream(llm=oc, chat_ctx=ctx3, tools=[], conn_options=APIConnectOptions(max_retry=0))
    async for _ in s3:
        pass
    check("audio < 0.3s skips analyzer call", len(ANALYZER_HITS) == hits_before, len(ANALYZER_HITS) - hits_before)

    # Noise turn drops audio without calling analyzer
    ta.add(pcm16)
    ctx4 = ChatContext()
    ctx4.add_message(role="user", content="uh")
    s4 = OpenCodeStream(llm=oc, chat_ctx=ctx4, tools=[], conn_options=APIConnectOptions(max_retry=0))
    async for _ in s4:
        pass
    check("noise turn clears audio and skips analyzer", len(ANALYZER_HITS) == hits_before and ta.take() == b"", (len(ANALYZER_HITS) - hits_before, ta._total))

    # Disabled analyzer returns None immediately
    res_off = await analyze_voice_emotion(pcm16, url="off")
    check("EMO_ANALYZER_URL=off returns None", res_off is None, res_off)


asyncio.run(run_e2e())
emo_srv.shutdown()
brain_srv.shutdown()
print("GREEN" if not fails else f"RED: {fails}")
sys.exit(1 if fails else 0)
