# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --with pytest pytest -q test_stt_rooms.py
"""One room may have its own speech-to-text (STT_MODEL_ROOMS); every other room keeps STT_MODEL."""
import asyncio
import os
import subprocess
import sys

import test_root_switch as rs
from test_root_switch import agent, fakes


def model_in(monkeypatch, room):
    """The model the real entrypoint hands the STT for `room`."""
    asked = []

    async def go():
        fakes()
        agent.openai.STT = lambda **kw: asked.append(kw["model"])
        await agent.entrypoint(rs.FakeCtx(room))

    asyncio.run(go())
    assert len(asked) == 1, asked
    return asked[0]


def test_only_the_named_room_has_its_own_model(monkeypatch):
    monkeypatch.setattr(agent, "STT_MODEL", "everyone")
    monkeypatch.setattr(agent, "STT_MODEL_ROOMS", {"ses_abc": "fast"})
    assert model_in(monkeypatch, "ses_abc") == "fast"
    assert model_in(monkeypatch, "ses_abcd") == "everyone"
    assert model_in(monkeypatch, "main") == "everyone"


def test_no_setting_is_todays_model(monkeypatch):
    monkeypatch.setattr(agent, "STT_MODEL", "everyone")
    monkeypatch.setattr(agent, "STT_MODEL_ROOMS", {})
    assert model_in(monkeypatch, "ses_abc") == "everyone"


def read_env(value):
    env = {**os.environ, "STT_MODEL_ROOMS": value}
    out = subprocess.run([sys.executable, "-c", "import agent; print(agent.STT_MODEL_ROOMS)"], env=env, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr[-500:]
    return eval(out.stdout.strip().splitlines()[-1])


def test_the_setting_is_read_and_a_broken_one_names_nobody():
    assert read_env("main-x=fast, Ses_ABC = org/model-1 ") == {"main-x": "fast", "ses_abc": "org/model-1"}
    assert read_env("") == {} and read_env("ses_abc=,=fast,,nonsense") == {}
