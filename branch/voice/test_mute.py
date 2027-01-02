# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --offline python test_mute.py   (exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same arms against that copy (RED on the base)
"""The mic off in hands-free, the agent's half (the phone says `phone_mode {mode: free, muted: true}`): off on
purpose — the owner's tap, the mute key, or on "classic" a turn that was just sent. The REAL entrypoint against the fake room/session of test_keyword_buffer, with a fake VAD: a segment
ends only when silence reaches it — which a dead mic never sends.
  MA1  words in recognition when he mutes: the agent ends the segment itself, the final is kept in the turn, nothing is
       sent; a tap on the bars sends them (once), with the flush that brings its own silence
  MA2  a noise (no final): the turn closes, nothing is sent
  MA3  a cut of the line while muted makes no fragment and says nothing; the kept words stay
  MA4  a mute with nothing open changes nothing; unmuted, a turn works as ever; an app without the key is as before
  MA5  words + "over" said just before the tap are his own send: they go
  MA6  a segment that never ends (another livekit) does not hold the turn for ever
  MA7  the "new" conversation: a reply lowered under his voice is let go at the mute, none is lowered while muted, and
       words kept over a reply that goes on are no "talk-over→pause" in the A/B numbers
  MA8  a bare "over" tells the phone that nothing was sent (`free_state` words: false); a real one does not
  MA9  the phone mutes right after "over": the turn goes once and whole, and what was still being said is ended by
       the agent and kept for the next turn
  MA10 the phone mutes while its tapped commit is still unanswered: the commit keeps the audio attached (the tail
       of the words is not dropped) and the turn goes once"""
import asyncio
import json
import logging
import os
import sys
import types

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])

import test_fixes as tf  # noqa: E402  (a room that keeps its handlers, the RPC record)
import test_keyword_buffer as kb  # noqa: E402
from test_fixes import HUMAN, RPCS, Room, boot_as, call, sent, st, states  # noqa: E402
from test_keyword_buffer import agent, check, emit, settle  # noqa: E402

agent.MUTE_SETTLE_S = 0.05


class FakeActivity:
    """the VAD behind push_audio: 0.9 s of silence in a row ends an open segment"""

    def __init__(self, session, works=True):
        self.s, self.works, self.quiet, self.open = session, works, 0.0, False
        self._audio_recognition = types.SimpleNamespace(_sample_rate=24000)

    def push_audio(self, frame):
        self.quiet += frame.duration
        if self.works and self.open and self.quiet >= 0.9:
            self.open = False
            st(self.s, "listening")


async def start(works=True):
    s, rpc = await boot_as()
    s._activity = FakeActivity(s, works)
    await mode(rpc)
    RPCS.clear()
    return s, rpc


async def mode(rpc, **kw):
    return await call(rpc, "phone_mode", json.dumps({"mode": "free", **kw}))


def talk(s):
    s._activity.open, s._activity.quiet = True, 0.0
    st(s, "speaking")


async def is_open(rpc):
    return json.loads(await call(rpc, "turn_open"))["open"]


async def ma1():
    s, rpc = await start()
    talk(s)
    await settle()
    await mode(rpc, muted=True)
    await settle()
    check("MA1a the open segment is ended by the agent (its silence), not left speaking", s._activity.open is False)
    await emit(s, "Tell the lead that I want")
    check("MA1b the late final is kept: the turn is open, nothing is sent", await is_open(rpc) is True and s.commits == [], s.commits)
    await asyncio.sleep(0.4)
    check("MA1c …and it stays unsent", s.commits == [] and s.llm.runs == 0, s.commits)
    before = s.input_detached
    await call(rpc, "commit_turn")
    check("MA1d a tap on the bars sends it once; the turn closes", len(s.commits) == 1 and s.pairs[0][0] == "Tell the lead that I want" and await is_open(rpc) is False, s.pairs)
    check("MA1e …with the flush that needs no mic", s.input_detached == before + 1, s.input_detached)


async def ma2():
    old, agent.PENDING_FINAL_S = agent.PENDING_FINAL_S, 0.3
    s, rpc = await start()
    talk(s)
    await settle()
    check("MA2a a noise opened the turn", states() == [True], states())
    await mode(rpc, muted=True)
    await asyncio.sleep(0.8)
    check("MA2b muted with no words in it: the turn closes, nothing is sent", states() == [True, False] and s.commits == [], (states(), s.commits))
    agent.PENDING_FINAL_S = old


async def ma3():
    s, rpc = await start()
    talk(s)
    await settle()
    await mode(rpc, muted=True)
    await settle()
    await call(rpc, "line_back", json.dumps({"cut_ms": 100, "why": "background"}))  # the screen went off and on
    room = Room.last
    room.remote_participants.pop("user_main")
    room.fire("participant_disconnected", HUMAN)
    room.remote_participants["user_main"] = types.SimpleNamespace(identity="user_main", sid="PA_human2", metadata="{}", attributes={})
    room.fire("participant_connected", types.SimpleNamespace(identity="user_main", sid="PA_human2"))
    await emit(s, "Go ahead")  # ≤ 3 words, a heartbeat before the cut: a fragment, were the mic on
    await asyncio.sleep(1.0)
    check("MA3a no 'lost the end of that' while muted", sent("voice_command", cmd="lost_end") == [], RPCS)
    check("MA3b the words said before the tap are kept", await is_open(rpc) is True and s.commits == [], (states(), s.commits))


async def ma4():
    s, rpc = await start()
    await mode(rpc, muted=True)
    await settle()
    check("MA4a muted with nothing said: no turn, nothing sent", states() == [] and s.commits == [], (states(), s.commits))
    await mode(rpc)
    await emit(s, "Now I can talk over")
    check("MA4b unmuted: a turn goes as ever", s.commits == ["Now I can talk over"], s.commits)
    await emit(s, "one more thing")
    before = s.input_detached
    await call(rpc, "commit_turn")
    check("MA4c unmuted: the tap keeps his audio flowing", s.input_detached == before, s.input_detached)


async def ma5():
    s, rpc = await start()
    talk(s)
    await settle()
    await mode(rpc, muted=True)
    await settle()
    await emit(s, "Check the backup over")
    check("MA5 'over' said before the tap is his own send", s.commits == ["Check the backup over"], s.commits)


async def ma6():
    s, rpc = await start(works=False)
    talk(s)
    await settle()
    await mode(rpc, muted=True)
    await asyncio.sleep(1.2)
    check("MA6 a segment nothing can end does not hold his turn", await is_open(rpc) is False and s.commits == [], (states(), s.commits))


async def ma7():
    if getattr(agent, "conv_ab", None) is None:
        return  # an agent from before the switch
    lines: list[str] = []
    h = logging.Handler()
    h.emit = lambda r: lines.append(r.getMessage())
    level = agent.logger.level
    agent.logger.addHandler(h)
    agent.logger.setLevel(logging.INFO)

    def ducks():
        return [p["on"] for _, m, p in RPCS if m == "duck"]

    async def deck(rpc, on):
        await call(rpc, "deck_state", json.dumps({"speaking": on, "text": "The build is green and the report is attached."}))

    async def over_a_reply(muted):
        s, rpc = await start()
        await call(rpc, "conv_mode", json.dumps({"mode": "new"}))
        await deck(rpc, True)
        lines.clear()
        talk(s)
        await settle()
        check(f"MA7a his voice over the reply lowers it (muted later: {muted})", ducks() == [True], ducks())
        if muted:
            await mode(rpc, muted=True)
            await settle()
            check("MA7b the mute lets it go at once, before any word is known", ducks() == [True, False], ducks())
        await emit(s, "Tell the lead that I want")
        check(f"MA7c the words are kept (muted: {muted})", await is_open(rpc) is True and s.commits == [], s.commits)
        if muted:
            st(s, "speaking")  # a last packet's sound
            await settle()
            check("MA7d muted: nothing lowers a reply", ducks() == [True, False], ducks())
        await deck(rpc, False)
        return [x for x in lines if "talk-over→pause" in x]

    try:
        told = await over_a_reply(False)
        check("MA7e not muted: the pause under his words is timed", len(told) == 1, told)
        told = await over_a_reply(True)
        check("MA7f muted: the reply's own end is not timed as a pause", told == [], told)
    finally:
        agent.logger.removeHandler(h)
        agent.logger.setLevel(level)


async def ma8():
    s, rpc = await start()
    await emit(s, "over")
    got = [p for _, p in sent("free_state")]
    check("MA8a a bare 'over': the phone is told nothing was sent", got == [{"state": "processing", "words": False}], got)
    RPCS.clear()
    await emit(s, "check the backup over")
    got = [p for _, p in sent("free_state")]
    check("MA8b 'over' with words: sent", got == [{"state": "processing"}], got)


async def ma9():
    s, rpc = await start()
    talk(s)
    await settle()
    await emit(s, "Check the backup over")
    talk(s)  # he goes on as the phone is about to mute
    await settle()
    await mode(rpc, muted=True)
    await settle()
    check("MA9a the segment the mute cut is ended by the agent", s._activity.open is False)
    await emit(s, "and the photos")
    await asyncio.sleep(0.4)
    check("MA9b the sent turn went once, whole", s.commits == ["Check the backup over"] and s.llm.runs == 1, (s.commits, s.llm.runs))
    check("MA9c what came after is kept for the next turn", await is_open(rpc) is True, states())


async def ma10():
    s, rpc = await start()
    talk(s)
    await settle()
    await emit(s, "Did the backup run last night")
    before = s.input_detached
    tap = asyncio.ensure_future(call(rpc, "commit_turn"))
    await asyncio.sleep(0)  # the tap is being committed; the phone's mute comes after it
    await mode(rpc, muted=True)
    answer = await tap
    await settle()
    check("MA10a the tapped commit kept the audio attached", s.input_detached == before, s.input_detached)
    check("MA10b the turn went once", answer == "ok" and len(s.commits) == 1 and s.llm.runs == 1, (answer, s.commits, s.llm.runs))


async def main():
    for part in (ma1, ma2, ma3, ma4, ma5, ma6, ma7, ma8, ma9, ma10):
        try:
            await part()
        except Exception as e:  # noqa: BLE001
            import traceback

            traceback.print_exc()
            check(f"{part.__name__} (raised)", False, f"{type(e).__name__}: {e}")
    print(f"\n{'GREEN' if not kb.FAILS else 'RED'}: {len(kb.FAILS)} failure(s) {kb.FAILS if kb.FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    return 1 if kb.FAILS else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
