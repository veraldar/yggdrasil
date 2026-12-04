#!/usr/bin/env python3
"""mlx_wrapper_frames_test.py — the framed speech_stream of mlx_wrapper.py with a MOCKED generate (mlx cannot
run off the Mac). Needs numpy only:
    ~/Work/skin-concepts/render/tts/.venv/bin/python trunk/deploy/mlx_wrapper_frames_test.py
Checks: the raw stream is unchanged by default; frames carry a MARK before each segment's PCM with the exact
running sample count; one generate() per segment with the same voice/model/options; the same seed set before
EVERY segment; bad cut points fall back to the raw stream; empty segments keep their index."""
import importlib.util
import json
import os
import struct
import sys
import threading
import types
import unittest
from unittest import mock

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SEEDS: list = []
CALLS: list = []


class _Resp:
    def __init__(self, content=None, status_code=200, media_type=None, headers=None):
        self.content, self.status_code, self.headers = content, status_code, headers or {}


def _stub_modules():
    fastapi = types.ModuleType("fastapi")

    class FastAPI:
        def post(self, *a, **k):
            return lambda f: f

        get = post

    fastapi.FastAPI, fastapi.File, fastapi.Form, fastapi.UploadFile = FastAPI, lambda *a, **k: None, lambda *a, **k: None, object
    resp = types.ModuleType("fastapi.responses")
    resp.JSONResponse = lambda c, status_code=200: _Resp(c, status_code)
    resp.Response = _Resp
    resp.StreamingResponse = lambda it, media_type=None, headers=None: _Resp(it, 200, media_type, headers)
    mx = types.ModuleType("mlx")
    core = types.ModuleType("mlx.core")
    core.random = types.SimpleNamespace(seed=lambda n: SEEDS.append(n))
    mx.core = core
    for name, mod in {
        "fastapi": fastapi, "fastapi.responses": resp, "mlx": mx, "mlx.core": core,
        "mlx_audio": types.ModuleType("mlx_audio"), "mlx_audio.stt": types.ModuleType("mlx_audio.stt"),
        "mlx_audio.tts": types.ModuleType("mlx_audio.tts"),
    }.items():
        sys.modules[name] = mod
    g = types.ModuleType("mlx_audio.stt.generate"); g.generate_transcription = lambda **k: None
    t = types.ModuleType("mlx_audio.tts.generate"); t.generate_audio = lambda **k: None
    u = types.ModuleType("mlx_audio.tts.utils"); u.load_model = lambda model_path: FakeModel()
    sys.modules.update({"mlx_audio.stt.generate": g, "mlx_audio.tts.generate": t, "mlx_audio.tts.utils": u})


class FakeModel:
    sample_rate = 24000

    def generate(self, text, **kw):
        CALLS.append((text, kw))
        n = 1000 * len(text)  # samples, deterministic from the text
        half = n // 2
        for k in (half, n - half):  # two stream pieces per segment
            yield types.SimpleNamespace(audio=np.full(k, 0.25, dtype=np.float32))


def load():
    _stub_modules()
    spec = importlib.util.spec_from_file_location("mlx_wrapper_under_test", os.path.join(HERE, "mlx_wrapper.py"))
    mod = importlib.util.module_from_spec(spec)
    with mock.patch.object(os, "chdir"), mock.patch.object(threading, "Thread"):
        spec.loader.exec_module(mod)
    return mod


W = load()


def frames(it):
    buf = b"".join(it)
    out, pos = [], 0
    while pos < len(buf):
        kind, n = struct.unpack_from("<BI", buf, pos)
        out.append((kind, buf[pos + 5 : pos + 5 + n]))
        pos += 5 + n
    assert pos == len(buf)
    return out


TEXT = "Look at it. Found the bug. All done."
SEGS = [{"emo": "curious", "mood": "work", "charStart": 0},
        {"emo": "proud", "mood": "done", "charStart": 12},
        {"emo": "happy", "mood": "idle", "charStart": 26}]


class T(unittest.TestCase):
    def setUp(self):
        SEEDS.clear(); CALLS.clear()

    def test_default_is_the_raw_stream_even_with_segments(self):
        r = W.speech_stream({"input": TEXT, "segments": SEGS})  # no frames flag: old behaviour
        self.assertNotIn("X-Tts-Framing", r.headers)
        raw = b"".join(r.content)
        self.assertEqual(len(raw), 2 * 1000 * len(TEXT))
        self.assertEqual(len(CALLS), 1)
        self.assertEqual(CALLS[0][0], TEXT)

    def test_frames_mark_before_each_segment_with_exact_sample(self):
        r = W.speech_stream({"input": TEXT, "segments": SEGS, "frames": True, "seed": 7, "voice": "af_heart"})
        self.assertEqual(r.headers["X-Tts-Framing"], "v1")
        self.assertEqual(r.headers["X-Sample-Rate"], "24000")
        fr = frames(r.content)
        kinds = [k for k, _ in fr]
        self.assertEqual(kinds, [2, 1, 1, 2, 1, 1, 2, 1, 1])  # MARK, PCM, PCM per segment
        marks = [json.loads(p) for k, p in fr if k == 2]
        self.assertEqual([m["i"] for m in marks], [0, 1, 2])
        self.assertEqual([m["emo"] for m in marks], ["curious", "proud", "happy"])
        texts = [TEXT[0:12].strip(), TEXT[12:26].strip(), TEXT[26:].strip()]
        want, run = [], 0
        for t in texts:
            want.append(run); run += 1000 * len(t)
        self.assertEqual([m["sample"] for m in marks], want)
        # the running count equals the PCM really emitted before each MARK
        got, emitted = [], 0
        for k, p in fr:
            if k == 2: got.append(emitted)
            else: emitted += len(p) // 2
        self.assertEqual(got, want)
        self.assertTrue(all(len(p) % 2 == 0 for k, p in fr if k == 1))

    def test_same_voice_model_options_and_seed_at_every_seam(self):
        r = W.speech_stream({"input": TEXT, "segments": SEGS, "frames": True, "seed": 7, "voice": "af_heart", "temperature": 0.2})
        SEEDS.clear(); CALLS.clear()
        b"".join(r.content)
        self.assertEqual(len(CALLS), 3)
        self.assertEqual([c[0] for c in CALLS], ["Look at it.", "Found the bug.", "All done."])
        first = CALLS[0][1]
        for _, kw in CALLS:
            self.assertEqual(kw, first)
        self.assertEqual(first["voice"], "af_heart")
        self.assertEqual(first["temperature"], 0.2)
        self.assertEqual(SEEDS, [7, 7, 7])  # the up-front seed ran before the clear; then once per segment

    def test_bad_cut_points_fall_back_to_raw(self):
        for bad in ([], [{"charStart": 5}], [{"charStart": 0}, {"charStart": 0}], [{"charStart": 0}, {"charStart": 999}],
                    "x", [{"charStart": "a"}], [{"charStart": 0}] * 65):
            r = W.speech_stream({"input": TEXT, "segments": bad, "frames": True})
            self.assertNotIn("X-Tts-Framing", r.headers, bad)

    def test_empty_segment_keeps_its_index(self):
        t = "One two.    Three four."
        segs = [{"emo": "calm", "charStart": 0}, {"emo": "happy", "charStart": 8}, {"emo": "proud", "charStart": 12}]
        out = W._segment_texts(t, segs)
        self.assertEqual([(i, s) for i, _, _, s in out], [(0, "One two."), (2, "Three four.")])


if __name__ == "__main__":
    unittest.main(verbosity=2)
