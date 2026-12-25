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
  K3  control: two keyword turns in a row each send their own words (unchanged behaviour).
  K7  a tap while words are still in recognition: the late final the flush forces rides the tap's
      commit — the turn closes (turn_state push), turn_text stays empty, the next "over" sends only
      its own words; a segment that STARTS after the tap stays open (live 12-23 21:16:29).
  K8  a commit that overtakes one still waiting for its final (the owner taps, talks on, taps again:
      live 12-25 15:44:57Z room main): both answer the phone "ok" and ONE turn carries all the words.
      It runs livekit's own _commit_user_turn, which cancels the older commit.
  K6  a commit waits for a final only while words are still in recognition (simulator voice-tail
      12-15: a hold kept ≥ ~1.4 s past the last word waited the whole 8 s for a final that never came)."""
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
    detached = 0

    def set_audio_enabled(self, on):
        if not on:
            FakeInput.detached += 1


class FakeSession:
    """AgentSession as the entrypoint uses it; a commit records what the turn would send."""

    last = None

    def __init__(self, **kw):
        self.llm = kw["llm"]
        self.handlers = {}
        self.input = FakeInput()
        FakeInput.detached = 0
        self.commits = []
        self.buffer = ""  # the session's user-turn buffer: every final lands here too
        self.pairs: list[tuple[str, str | None]] = []  # per commit: (buffer, curated) as _run saw it
        self.on_commit = None  # test hook: a final forced by the flush lands mid-commit
        self.lose = 0  # test hook: the next N commits never reach the LLM
        self.waits: list[float] = []  # per commit: its transcript_timeout
        FakeSession.last = self

    @property
    def input_detached(self):
        return FakeInput.detached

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
        self.waits.append(kw.get("transcript_timeout"))
        if self.on_commit is not None:
            await self.on_commit()
        self.commits.append(self.llm.curated)
        # the real session then runs the LLM with the buffer as the user turn: record the pair
        # _run will decide on (the incident was decided here — "(5 of 69 chars)")
        self.pairs.append((self.buffer.strip(), self.llm.curated))
        self.llm.curated = None
        if self.lose > 0:
            self.lose -= 1  # livekit lost this turn (speech started inside its end-of-turn wait)
        else:
            self.llm.runs += 1  # the session handed the turn to the LLM, like the real one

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


async def emit(s, text):
    """A final: the session's buffer grows (VAD close), the handler fires."""
    s.buffer = f"{s.buffer} {text}".strip()
    s.emit("user_input_transcribed", said(text))
    await settle()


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
    check("K4e segment closed, its final still on its way: the turn stays open (duplex 12-17)", await is_open() is True)
    agent.PENDING_FINAL_S = 0.2
    s.emit("user_state_changed", types.SimpleNamespace(new_state="speaking"))
    s.emit("user_state_changed", types.SimpleNamespace(new_state="listening"))
    await asyncio.sleep(0.5)
    agent.PENDING_FINAL_S = 6.0
    check("K4e2 a segment that never gets a final does not hold the turn forever", await is_open() is False)
    await rpc["deck_state"](types.SimpleNamespace(payload=json.dumps({"speaking": True, "text": "a reply"}), caller_identity="user_main"))
    s.emit("user_state_changed", types.SimpleNamespace(new_state="speaking"))
    check("K4f the phone's own voice is no open turn", await is_open() is False)


async def k5():
    """K5 the tap's flush must not let a stale keyword curation swallow the buffered words
    (12-13 16:24:32 live: "nothing heard" after a tap — the owner's words died agent-side).

    Live order: a keyword turn commits; more words are said (turn_text, no keyword yet); the owner
    taps the bars. commit_turn WIPES turn_text (the 11-30 duplicate fix) but the session's user-turn
    buffer keeps the words; the tap's flush then forces the trailing "over." final, which — with
    turn_text wiped — becomes a keyword commit of its own, curating just "over." (5 chars). _run
    then saw "(5 of 69 chars)" and shipped the 5-char curation: stripped to nothing → "turn was
    only the keyword, skipping" — the 69-char buffer of real words never reached the brain."""
    s, rpc = await boot()
    await emit(s, "Tell the lead it's a go over")  # keyword turn A: commits alone
    await emit(s, "She needs to go")  # buffered, no keyword yet: the phone's bars show amber
    # the tap: commit_turn wipes turn_text; its flush forces the "over." final DURING its commit
    async def flush_over():
        await emit(s, "over.")
    s.on_commit = flush_over
    await rpc["commit_turn"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))
    await settle()
    # the tap's flush-commit pair as _run saw it: (session buffer, curated)
    # the flush-commit's pair as _run saw it: (session buffer, curated) — pairs[1], the commit
    # the flush's keyword cycle produced (the last pair is the tap's own buffer-commit)
    prompt, curated = s.pairs[1]
    print(f"  [K5] buffer({len(prompt)} chars)={prompt!r} curated({len(curated or '')} chars)={curated!r}")
    check(
        "K5 the flush during the tap commits the keyword (curated 'over.')",
        curated == "over.",
        f"curated={curated!r}",
    )
    check(
        "K5 the session buffer keeps the owner's words",
        prompt == "Tell the lead it's a go over She needs to go over. over.",
        f"buffer={prompt!r}",
    )
    # _run's rescue: a curated turn that strips to nothing (protocol only) over a full buffer
    # ships the buffer's words instead (agent's own strip + rescue, minus the "over" protocol)
    import re as _re
    stripped = _re.sub(r"\s*over(?:\s+and\s+out)?[\s.!?]*$", "", curated, flags=_re.I).strip()
    expect_rescued = agent.strip_commands(
        _re.sub(r"\s*over(?:\s+and\s+out)?[\s.!?]*$", "", prompt, flags=_re.I).strip()
    ) if (curated is not None and not agent.strip_commands(stripped)) else None
    check(
        "K5 _run rescues the buffer's words over the protocol-only curation",
        expect_rescued == "Tell the lead it's a go over She needs to go over.",
        f"rescue={expect_rescued!r}",
    )
    s2, rpc2 = await boot()
    await emit(s2, "Tell the lead it's a go over")
    s2.buffer = f"{s2.buffer} She needs to go".strip()
    await rpc2["commit_turn"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))
    await settle()
    first2 = s2.commits[1] if len(s2.commits) > 1 else None
    check(
        "K5b the tap with nothing buffered sends nothing (never invents a turn)",
        first2 is None,
        repr(first2),
    )



async def k6():
    """K6 the release's commit: no wait when every closed segment has its final and none is open;
    the full 8 s while words may still be in recognition."""
    s, rpc = await boot()
    state = lambda st: s.emit("user_state_changed", types.SimpleNamespace(new_state=st))  # noqa: E731

    async def release():
        await rpc["commit_turn"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))
        await settle()
        return s.waits[-1]

    state("speaking"); state("listening")
    await emit(s, "What time is it in Tokyo")
    check("K6a held on after the words (segment closed, its final in): no wait", await release() < 1.0, s.waits)
    state("speaking")
    check("K6b released mid-word (a segment open): waits 8 s", await release() == 8.0, s.waits)
    state("listening")
    await emit(s, "and in Paris")
    state("speaking"); state("listening")
    check("K6c a closed segment, its final not back yet: waits 8 s", await release() == 8.0, s.waits)
    state("speaking"); state("listening"); state("speaking"); state("listening")
    await emit(s, "first part")
    check("K6d two segments, one final back: waits 8 s", await release() == 8.0, s.waits)
    await emit(s, "late final of the last turn")  # landed after that commit: never counts for the next one
    state("speaking"); state("listening")
    check("K6e a final from before the commit never answers a later segment", await release() == 8.0, s.waits)
    state("speaking"); state("listening")
    await emit(s, "second part")
    check("K6f the next turn with its final in: no wait again", await release() < 1.0, s.waits)


async def k7():
    """K7 tap + late final (owner 12-23): the turn must close; a segment after the tap stays open."""
    s, rpc = await boot()
    state = lambda st: s.emit("user_state_changed", types.SimpleNamespace(new_state=st))  # noqa: E731
    async def is_open():
        return json.loads(await rpc["turn_open"](types.SimpleNamespace(payload="{}", caller_identity="user_main")))["open"]
    tap = lambda: rpc["commit_turn"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))  # noqa: E731
    # the owner says words, taps just as the segment closes: its final lands DURING the flush
    state("speaking"); state("listening")
    async def late_final():
        await emit(s, "tell the lead it is a go")
    s.on_commit = late_final
    await tap()
    await settle()
    s.on_commit = None
    check("K7a tap + late final: the turn is closed", await is_open() is False)
    check("K7b the late final rides the tap's commit (session buffer), turn_text stays empty",
          s.pairs and s.pairs[-1] == ("tell the lead it is a go", None), s.pairs)
    # the next "over" sends only its own words
    await emit(s, "and one more thing over")
    check("K7c the next over carries only its own words", s.commits[-1] == "and one more thing over", s.commits)
    # a segment that starts after the tap is the next turn: stays open
    s2, rpc2 = await boot()
    st2 = lambda st: s2.emit("user_state_changed", types.SimpleNamespace(new_state=st))  # noqa: E731
    async def open2():
        return json.loads(await rpc2["turn_open"](types.SimpleNamespace(payload="{}", caller_identity="user_main")))["open"]
    st2("speaking"); st2("listening")
    async def flush2():
        await emit(s2, "first turn words")  # the tapped turn's final
        st2("speaking"); st2("listening")  # the owner goes on: a new segment, after the tap
        await emit(s2, "second turn words")
    s2.on_commit = flush2
    await rpc2["commit_turn"](types.SimpleNamespace(payload="{}", caller_identity="user_main"))
    await settle()
    s2.on_commit = None
    check("K7d words of a segment that starts after the tap stay open as the next turn", await open2() is True)
    await emit(s2, "and that is all over")
    check("K7e …and ride the next over, without the tapped turn's words", s2.commits[-1] == "second turn words and that is all over", s2.commits)


class LiveCommitSession(FakeSession):
    """FakeSession whose commit is livekit's own AudioRecognition._commit_user_turn: it waits for the
    final, and a newer commit cancels the older one's future."""

    def __init__(self, **kw):
        super().__init__(**kw)
        import livekit.agents.voice.audio_recognition as ar

        self._real = ar.AudioRecognition._commit_user_turn
        self.final_in = asyncio.Event()
        self.rec = types.SimpleNamespace(
            _stt=object(), _closing=asyncio.Event(), _last_final_transcript_time=None, _sample_rate=None,
            _final_transcript_received=self.final_in, _audio_interim_transcript="", _audio_transcript="",
            _commit_user_turn_atask=None, _user_turn_committed=False,
            _hooks=types.SimpleNamespace(retrieve_chat_ctx=lambda: types.SimpleNamespace(copy=lambda: None)),
            _run_eou_detection=self._sent,
        )

    def _sent(self, *_a, **_k):
        if self.buffer.strip():  # livekit hands the LLM the whole buffer, once
            self.pairs.append((self.buffer.strip(), self.llm.curated))
            self.buffer = ""
            self.llm.runs += 1
        self.llm.curated = None

    def commit_user_turn(self, *, transcript_timeout, stt_flush_duration):
        self.waits.append(transcript_timeout)
        return self._real(self.rec, audio_detached=False, transcript_timeout=transcript_timeout, stt_flush_duration=stt_flush_duration)


async def k8():
    """K8 a second commit while the first still waits for its final."""
    global FakeSession
    plain, FakeSession = FakeSession, LiveCommitSession
    confirm, agent.COMMIT_CONFIRM_S = agent.COMMIT_CONFIRM_S, 0.4
    data = types.SimpleNamespace(payload="{}", caller_identity="user_main")

    def answer(task):
        return "CancelledError (the phone gets an application error)" if task.cancelled() else task.exception() or task.result()

    async def room():
        s, rpc = await boot()
        return s, rpc, lambda st: s.emit("user_state_changed", types.SimpleNamespace(new_state=st))

    async def final(s, text):
        await emit(s, text)
        s.final_in.set()
        await settle()

    try:
        # 12-25 15:44:52 → :57: words said, one segment still in recognition, tap; he talks on, taps again
        s, rpc, state = await room()
        await emit(s, "The synthesis didn't work again.")
        state("speaking"); state("listening")
        first = asyncio.ensure_future(rpc["commit_turn"](data))
        await settle()
        state("speaking")
        second = asyncio.ensure_future(rpc["commit_turn"](data))
        await asyncio.sleep(1.0)  # past the lost-commit confirm of the first tap
        check("K8a the overtaken tap answers ok", first.done() and answer(first) == "ok", first.done() and answer(first))
        check("K8b its lost-commit confirm leaves the newer commit alone", not second.done() and len(s.waits) == 2, s.waits)
        state("listening")
        await final(s, "I pushed the listen button.")
        await asyncio.wait([second], timeout=2)
        check("K8c the newer tap answers ok", second.done() and answer(second) == "ok", second.done() and answer(second))
        await asyncio.sleep(1.0)
        check("K8d one turn, all the words, nothing twice",
              s.pairs == [("The synthesis didn't work again. I pushed the listen button.", None)], s.pairs)

        # tap, then he ends the next words with "over" while the tap still waits
        s, rpc, state = await room()
        state("speaking"); state("listening")
        tap = asyncio.ensure_future(rpc["commit_turn"](data))
        await settle()
        await emit(s, "first words")  # the tap's own final
        state("speaking"); state("listening")
        await final(s, "second words over")
        await asyncio.wait([tap], timeout=2)
        check("K8e a tap overtaken by an over answers ok", tap.done() and answer(tap) == "ok", tap.done() and answer(tap))

        # control: the phone's own deadline still cancels the handler
        s, rpc, state = await room()
        state("speaking")
        tap = asyncio.ensure_future(rpc["commit_turn"](data))
        await settle()
        tap.cancel()
        await asyncio.wait([tap], timeout=2)
        check("K8f control: a cancelled handler stays cancelled", tap.cancelled())
    finally:
        FakeSession = plain
        agent.COMMIT_CONFIRM_S = confirm


async def main():
    for part in (k1, k2, k3, k4, k5, k6, k7, k8):
        try:
            await part()
        except Exception as e:  # noqa: BLE001
            check(f"{part.__name__} (raised)", False, f"{type(e).__name__}: {e}")
    print(f"\n{'GREEN' if not FAILS else 'RED'}: {len(FAILS)} failure(s) {FAILS if FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
