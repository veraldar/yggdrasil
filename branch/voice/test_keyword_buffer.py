# run: cd branch/voice && uv run python test_keyword_buffer.py   (exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same scenarios against that copy (A/B)
"""The hands-free keyword buffer never sends the owner's words twice (owner 11-30 15:26:53 → 15:28:22).

The REAL entrypoint runs against a fake room and a fake AgentSession: the transcript handler, the
phone's RPCs and the keyword commit are the agent's own code. What a turn sends is what the LLM
node reads at commit time: `oc_llm.curated` (a keyword turn's words; None = the session's whole
buffer, a held/tapped turn).
  K1  hands-free words, then the phone's "send what you said" tap (commit_turn RPC), then more words
      + "over": the second turn holds ONLY the new words. 11-30 it re-sent the first ones too
      ("keyword turn sends its own words (653 of 331 chars)").
  K2  the same after a slide-to-cancel (ptt_abort RPC): the cancelled words never ride the next "over".
  K3  control: two keyword turns in a row each send their own words (unchanged behaviour)."""
import asyncio
import json
import os
import sys
import types

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])
os.environ["AGENT_TTS"] = "off"

import agent  # noqa: E402

FAILS = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {detail}"))
    if not ok:
        FAILS.append(name)


class FakeInput:
    def set_audio_enabled(self, on):
        pass


class FakeSession:
    """AgentSession as the entrypoint uses it; a commit records what the turn would send."""

    last = None

    def __init__(self, **kw):
        self.llm = kw["llm"]
        self.handlers = {}
        self.input = FakeInput()
        self.commits = []
        FakeSession.last = self

    def on(self, ev, cb=None):
        if cb is not None:
            self.handlers.setdefault(ev, []).append(cb)
            return cb

        def deco(f):
            self.handlers.setdefault(ev, []).append(f)
            return f

        return deco

    async def start(self, **kw):
        pass

    def update_options(self, **kw):
        pass

    def clear_user_turn(self):
        pass

    async def commit_user_turn(self, **kw):
        self.commits.append(self.llm.curated)

    def emit(self, ev, obj):
        for f in self.handlers.get(ev, []):
            f(obj)


class FakeLocal:
    identity = "agent-test"

    def __init__(self):
        self.rpcs = {}

    async def set_attributes(self, attrs):
        pass

    def register_rpc_method(self, name, fn):
        self.rpcs[name] = fn

    async def perform_rpc(self, **kw):
        return "ok"


class FakeRoom:
    def __init__(self):
        self.name = "main"
        self.local_participant = FakeLocal()
        human = types.SimpleNamespace(identity="user_main", sid="PA_human", metadata=json.dumps({"mode": "free"}), attributes={})
        self.remote_participants = {"user_main": human}

    def on(self, ev, cb=None):
        return cb if cb is not None else (lambda f: f)


class FakeCtx:
    def __init__(self):
        self.room = FakeRoom()

    def shutdown(self, reason=""):
        pass


def said(text):
    return types.SimpleNamespace(is_final=True, transcript=text)


async def boot():
    agent.AgentSession = FakeSession
    agent.silero.VAD.load = lambda **kw: None
    agent.openai.STT = lambda **kw: None
    agent.RoomOptions = lambda **kw: None
    agent.Agent = lambda **kw: None
    ctx = FakeCtx()
    await agent.entrypoint(ctx)
    return FakeSession.last, ctx.room.local_participant.rpcs


async def settle():
    for _ in range(5):
        await asyncio.sleep(0.05)


async def k1():
    s, rpc = await boot()
    s.emit("user_input_transcribed", said("She needs to go. Tell the lead it's a go."))
    await rpc["commit_turn"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))
    await settle()
    s.emit("user_input_transcribed", said("I already said I don't want rules over"))
    await settle()
    check("K1 the tap-send commits the buffer (a held turn: the whole buffer)", s.commits[:1] == [None], s.commits)
    second = s.commits[1] if len(s.commits) > 1 else None
    check("K1 the next \"over\" sends ONLY its own words", second == "I already said I don't want rules over", repr(second))


async def k2():
    s, rpc = await boot()
    s.emit("user_input_transcribed", said("Scratch that thought."))
    await rpc["ptt_abort"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))
    s.emit("user_input_transcribed", said("Status of the labs over"))
    await settle()
    check("K2 a cancelled buffer never rides the next \"over\"", s.commits == ["Status of the labs over"], s.commits)


async def k3():
    s, rpc = await boot()
    s.emit("user_input_transcribed", said("First question over"))
    await settle()
    s.emit("user_input_transcribed", said("Second question over"))
    await settle()
    check("K3 two keyword turns send their own words", s.commits == ["First question over", "Second question over"], s.commits)


async def k4():
    """K4 the phone asks `turn_open` before it starts a reply (12-09): open = words since the last
    "over", or the owner speaking now; closed after "over"; the phone's own voice is not a turn."""
    s, rpc = await boot()
    async def is_open():
        return json.loads(await rpc["turn_open"](types.SimpleNamespace(payload="{}", caller_identity="user_main")))["open"]
    check("K4a idle: turn closed", await is_open() is False)
    s.emit("user_input_transcribed", said("I want to talk about the skins."))
    await settle()
    check("K4b words said, no over: turn open", await is_open() is True)
    s.emit("user_input_transcribed", said("Please do it over"))
    await settle()
    check("K4c after over: turn closed", await is_open() is False)
    s.emit("user_state_changed", types.SimpleNamespace(new_state="speaking"))
    check("K4d owner speaking: turn open", await is_open() is True)
    s.emit("user_state_changed", types.SimpleNamespace(new_state="listening"))
    check("K4e quiet again: turn closed", await is_open() is False)
    await rpc["deck_state"](types.SimpleNamespace(payload=json.dumps({"speaking": True, "text": "a reply"}), caller_identity="user_main"))
    s.emit("user_state_changed", types.SimpleNamespace(new_state="speaking"))
    check("K4f the phone's own voice is no open turn", await is_open() is False)


async def main():
    for part in (k1, k2, k3, k4):
        try:
            await part()
        except Exception as e:  # noqa: BLE001
            check(f"{part.__name__} (raised)", False, f"{type(e).__name__}: {e}")
    print(f"\n{'GREEN' if not FAILS else 'RED'}: {len(FAILS)} failure(s) {FAILS if FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
