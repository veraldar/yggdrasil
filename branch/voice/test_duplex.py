# run: cd branch/voice && uv run python test_duplex.py   (exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same scenarios against that copy (A/B)
"""Hands-free duplex turn-taking (12-17): the agent never makes the owner wait to talk again.
  D1  turn_state is pushed to the phone each time the owner's turn opens / closes (seq rising).
  D2  after "over" the agent keeps listening: the next words are a NEW turn, never glued to the sent one.
  D3  a commit livekit loses (the LLM was not handed the turn) is committed again; a delivered one never is.
  D4  words that came in after a lost commit go in front of... the lost turn leads the next turn.
  D5  the reply's own echo over a playing reply opens nothing; the owner's real words open the turn
      (the phone pauses on that push), join it, and "over" sends them.
  D8  tap "send what you said" + the late final the flush forces → the turn is pushed CLOSED (the phone
      plays a held reply without ▶); words of a segment that starts after the tap stay open.
  D9  a backchannel ("Yeah.", "Mm-hmm.", "Very cool.") over a playing reply opens no turn: the reply goes on
      (no pause push), nothing is buffered or sent; real words and "stop" still act as before.
  D6  a free_state RPC is no longer the end of the world: keyword commit keeps the audio attached."""
import asyncio
import json
import os
import sys
import types

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])

import test_keyword_buffer as kb  # noqa: E402  (the same fakes)
from test_keyword_buffer import agent, boot, check, emit, settle  # noqa: E402

RPCS: list[tuple[str, dict]] = []


async def record(self, **kw):
    try:
        RPCS.append((kw["method"], json.loads(kw["payload"])))
    except Exception:  # noqa: BLE001
        RPCS.append((kw.get("method"), {}))
    return "ok"


kb.FakeLocal.perform_rpc = record


def states():
    return [(p["open"], p["seq"]) for m, p in RPCS if m == "turn_state"]


def call(rpc, name, payload="{}"):
    return rpc[name](types.SimpleNamespace(payload=payload, caller_identity="user_main"))


async def d1():
    RPCS.clear()
    s, rpc = await boot()
    await emit(s, "I want to talk about the skins")
    await emit(s, "and the colours over")
    st = states()
    check("D1a turn_state open pushed on the first words, closed on 'over'", [o for o, _ in st] == [True, False], st)
    check("D1b seq rises", [q for _, q in st] == [1, 2], st)
    s.emit("user_state_changed", types.SimpleNamespace(new_state="speaking"))
    await settle()
    check("D1c the owner speaking opens the turn at once", states()[-1][0] is True, states())
    s.emit("user_state_changed", types.SimpleNamespace(new_state="listening"))
    await emit(s, "thanks over")
    check("D1d and the final that carries 'over' closes it", states()[-1][0] is False, states())


async def d2():
    RPCS.clear()
    s, rpc = await boot()
    await emit(s, "First question over")
    await emit(s, "and then the second thing")  # the mic stayed open: new words after the commit
    check("D2a the first turn went alone", s.commits == ["First question over"], s.commits)
    check("D2b words after 'over' open a NEW turn", states()[-1][0] is True, states())
    await emit(s, "which is this over")
    check("D2c the next 'over' sends only the new turn's words", s.commits[-1] == "and then the second thing which is this over", s.commits)
    check("D2d the audio is never detached for a keyword commit while the mic is open", s.input_detached == 0, s.input_detached)


async def d3():
    agent.COMMIT_CONFIRM_S = 0.4
    s, rpc = await boot()
    s.lose = 1
    await emit(s, "Tell the lead it is a go over")
    await asyncio.sleep(1.3)
    check("D3a a lost commit is committed again (once)", s.commits == ["Tell the lead it is a go over"] * 2, s.commits)
    check("D3b …and the retry reaches the LLM", s.llm.runs == 1, s.llm.runs)
    s2, _ = await boot()
    await emit(s2, "A delivered turn over")
    await asyncio.sleep(1.3)
    check("D3c a delivered commit is never repeated", s2.commits == ["A delivered turn over"], s2.commits)
    s3, _ = await boot()
    s3.lose = 9
    await emit(s3, "Never gets through over")
    await asyncio.sleep(2.5)
    check("D3d a turn that never gets through is retried twice, no more", len(s3.commits) == 3, s3.commits)
    agent.COMMIT_CONFIRM_S = 3.0


async def d4():
    agent.COMMIT_CONFIRM_S = 0.4
    s, rpc = await boot()
    s.lose = 1
    await emit(s, "Lost one over")
    await emit(s, "and the next words")  # said inside the wait the lost commit never ended
    await asyncio.sleep(1.0)
    check("D4a no second commit over the owner's new words", len(s.commits) == 1, s.commits)
    await emit(s, "end of it over")
    check("D4b the lost turn leads the next one", s.commits[-1] == "Lost one over and the next words end of it over", s.commits)
    agent.COMMIT_CONFIRM_S = 3.0


async def d5():
    RPCS.clear()
    s, rpc = await boot()
    reply = "The build is green and the report is attached for you to read tonight."
    await call(rpc, "deck_state", json.dumps({"speaking": True, "text": reply}))
    await emit(s, "the build is green and the report is attached")
    check("D5a the reply's own echo opens no turn (no pause)", states() == [], states())
    await emit(s, "wait I meant the other one")
    check("D5b the owner's real words over the reply open the turn (the phone pauses)", states() and states()[-1][0] is True, states())
    check("D5c …they are buffered, not dropped", (await call(rpc, "turn_open")) and json.loads(await call(rpc, "turn_open"))["open"] is True)
    await emit(s, "use the second one over")
    check("D5d 'over' sends their words only; the turn closes (the phone goes on with the reply)", s.commits[-1] == "wait I meant the other one use the second one over" and states()[-1][0] is False, (s.commits, states()))
    # no deck text → the echo cannot be told from the owner → still dropped
    s2, rpc2 = await boot()
    RPCS.clear()
    await call(rpc2, "deck_state", json.dumps({"speaking": True}))
    await emit(s2, "something said over a reply with no text")
    check("D5e a reply with no text to tell its echo by: words dropped as before", states() == [] and s2.commits == [], (states(), s2.commits))
    await emit(s2, "stop")
    check("D5f a deck keyword (stop) still goes to the phone", ("voice_command", {"cmd": "stop"}) in RPCS, RPCS[-3:])


async def d6():
    """D6 the TAP commit (commit_turn RPC — the owner's 12-16 16:31:12 send) has the same lost-commit confirm."""
    agent.COMMIT_CONFIRM_S = 0.4
    s, rpc = await boot()
    s.lose = 1
    await emit(s, "Tell the lead it is a go")
    await call(rpc, "commit_turn")
    await asyncio.sleep(1.3)
    check("D6a a tap the session lost is committed again (once)", s.commits == [None, None], s.commits)
    check("D6b …and the retry reaches the LLM", s.llm.runs == 1, s.llm.runs)
    s2, rpc2 = await boot()
    await emit(s2, "A delivered tap")
    await call(rpc2, "commit_turn")
    await asyncio.sleep(1.3)
    check("D6c a delivered tap is never repeated", s2.commits == [None], s2.commits)
    s3, rpc3 = await boot()
    s3.lose = 9
    await call(rpc3, "commit_turn")  # nothing said: nothing to lose
    await asyncio.sleep(1.3)
    check("D6d an empty tap is not 'lost': no re-commit", s3.commits == [None], s3.commits)
    s4, rpc4 = await boot()
    s4.lose = 1
    await emit(s4, "First part of it")
    await call(rpc4, "commit_turn")
    await emit(s4, "and more words, no over yet")  # the owner went on: the buffer carries the lost words
    await asyncio.sleep(1.3)
    check("D6e new words after a lost tap: no early re-commit over them", s4.commits == [None], s4.commits)
    agent.COMMIT_CONFIRM_S = 3.0


async def d7():
    """D7 a slow STT (its final comes > 2 s after the segment closed) widens the 'final still coming' window:
    a reply must not start inside a turn whose final is on its way (rig box: 8–22 s)."""
    agent.PENDING_FINAL_S = 0.2
    s, rpc = await boot()
    st = lambda v: s.emit("user_state_changed", types.SimpleNamespace(new_state=v))  # noqa: E731
    async def is_open():
        return json.loads(await call(rpc, "turn_open"))["open"]
    st("speaking"); st("listening")
    await asyncio.sleep(2.3)  # the STT takes 2.3 s
    await emit(s, "a first thought over")
    check("D7a the first segment: window short (nothing known yet)", True)
    st("speaking"); st("listening")
    await asyncio.sleep(0.8)
    check("D7b after a slow answer the window follows it: still open at 0.8 s (> PENDING_FINAL_S 0.2)", await is_open() is True)
    agent.PENDING_FINAL_S = 6.0


async def d8():
    """D8 tap send + late final → the reply plays without ▶ (owner 12-23 21:16:29: open pushed, never closed)."""
    RPCS.clear()
    s, rpc = await boot()
    st = lambda v: s.emit("user_state_changed", types.SimpleNamespace(new_state=v))  # noqa: E731
    st("speaking")  # the owner speaks…
    await settle()
    check("D8a speaking opens the turn", states()[-1][0] is True, states())
    st("listening")  # …taps just as the segment closes: its final is still on its way
    async def late_final():
        await emit(s, "tell the lead it is a go")  # forced by the flush, lands inside the tap's commit
    s.on_commit = late_final
    await call(rpc, "commit_turn")
    await settle()
    s.on_commit = None
    check("D8b the last push says CLOSED (a held reply plays, no ▶ needed)", states()[-1][0] is False, states())
    check("D8c …and the phone's own query agrees", json.loads(await call(rpc, "turn_open"))["open"] is False)
    check("D8d the late final rode the tap's commit, not a second turn", s.pairs and s.pairs[-1] == ("tell the lead it is a go", None) and len(s.commits) == 1, (s.pairs, s.commits))
    st("speaking")  # a segment that starts AFTER the tap is the next turn
    await settle()
    check("D8e a segment after the tap opens a new turn", states()[-1][0] is True, states())
    st("listening")
    await emit(s, "and another thing")
    check("D8f its words keep it open (they are not the tap's)", states()[-1][0] is True and json.loads(await call(rpc, "turn_open"))["open"] is True, states())
    await emit(s, "that is it over")
    check("D8g the next over sends only the new words", s.commits[-1] == "and another thing that is it over", s.commits)


async def d9():
    RPCS.clear()
    s, rpc = await boot()
    reply = "The build is green and the report is attached for you to read tonight."
    await call(rpc, "deck_state", json.dumps({"speaking": True, "text": reply}))
    for bc in ("Yeah.", "Mm-hmm.", "Very cool.", "OK, got it."):
        await emit(s, bc)
    check("D9a a backchannel over the reply pushes no turn_state (the phone never pauses it)", states() == [], states())
    check("D9b …the turn stays closed", json.loads(await call(rpc, "turn_open"))["open"] is False)
    check("D9c …and nothing is sent", s.commits == [], s.commits)
    await emit(s, "wait I meant the other one")
    check("D9d real words over the reply still open the turn (D1 pause)", states() and states()[-1][0] is True, states())
    await emit(s, "use the second one over")
    check("D9e 'over' sends only the real words (no backchannel glued in front)", s.commits[-1:] == ["wait I meant the other one use the second one over"], s.commits)
    RPCS.clear()
    await emit(s, "stop")
    check("D9f 'stop' over the reply is still the deck command", ("voice_command", {"cmd": "stop"}) in RPCS, RPCS[-3:])
    # no reply playing: "yeah" is an ordinary word of a turn, as before
    s2, rpc2 = await boot()
    RPCS.clear()
    await emit(s2, "yeah")
    check("D9g with no reply playing, 'yeah' opens the turn as before", states() and states()[-1][0] is True, states())


async def main():
    for part in (d1, d2, d3, d4, d5, d6, d7, d8, d9):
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
