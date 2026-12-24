# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --offline python test_slice2.py
"""Slice 2 of the conversation spec — ON HOLD (architect verdict 12-24): the code is kept, not wired.
  W3  "send?" on the card after 8 s of quiet with words unsent; yes / send / over / a tap sends; W4 silence never sends
  O4  a turn closed after a talk-over says "answer" (the rest of the old reply is not spoken) or "resume" (go on, alone)
  OFF with DUPLEX_SLICE2 unset — the default, on a phone that chose "new" too — none of it happens
The arms set DUPLEX_SLICE2=1 themselves; the OFF arm is the one that proves the default."""
import asyncio
import json
import os
import sys
import time
import types

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])

import test_keyword_buffer as kb  # noqa: E402  (the same fakes)
from test_keyword_buffer import agent, boot, check, emit, settle  # noqa: E402

RPCS: list[tuple[float, str, dict]] = []


CUR = [None]  # the room under test: what an earlier boot's timers send never counts


async def record(self, **kw):
    if CUR[0] is not None and self is not CUR[0]:
        return "ok"
    try:
        RPCS.append((time.monotonic(), kw["method"], json.loads(kw["payload"])))
    except Exception:  # noqa: BLE001
        RPCS.append((time.monotonic(), kw.get("method"), {}))
    return "ok"


kb.FakeLocal.perform_rpc = record


class Room(kb.FakeRoom):
    """a fake room that keeps its event handlers: the line cut / back arrive through them"""

    last = None

    def __init__(self):
        super().__init__()
        self.handlers = {}
        Room.last = self

    def on(self, ev, cb=None):
        if cb is not None:
            self.handlers.setdefault(ev, []).append(cb)
            return cb

        def deco(f):
            self.handlers.setdefault(ev, []).append(f)
            return f

        return deco

    def fire(self, ev, *a):
        for f in self.handlers.get(ev, []):
            f(*a)


kb.FakeRoom = Room
HUMAN = types.SimpleNamespace(identity="user_main", sid="PA_human")
REPLY = "The build is green and the report is attached for you to read tonight."


def call(rpc, name, payload="{}"):
    return rpc[name](types.SimpleNamespace(payload=payload, caller_identity="user_main"))


def sent(method, **match):
    return [(t, p) for t, m, p in RPCS if m == method and all(p.get(k) == v for k, v in match.items())]


def states():
    return [p["open"] for _, p in sent("turn_state")]


async def boot_as(mode="new"):
    """a room whose phone is on `mode` (slice 2 is not a rule of it: the same either way)"""
    RPCS.clear()
    s, rpc = await boot()
    CUR[0] = Room.last.local_participant
    if mode is not None:
        assert await call(rpc, "conv_mode", json.dumps({"mode": mode})) == "ok"
    return s, rpc


async def speak(rpc, on, text=REPLY):
    await call(rpc, "deck_state", json.dumps({"speaking": on, "text": text} if on else {"speaking": False}))


def st(s, v):
    s.emit("user_state_changed", types.SimpleNamespace(new_state=v))



async def w3_arm():
    """W3 "send?" after 8 s of quiet with words unsent; W4 silence never sends by itself (both modes)"""
    old = agent.slice2.W3_QUIET_S
    agent.slice2.W3_QUIET_S = 0.4
    s, rpc = await boot_as()
    RPCS.clear()
    await emit(s, "I want to talk about the skins")
    check("W3a no card yet: he has only just stopped", sent("send_offer") == [], RPCS)
    await asyncio.sleep(0.8)
    o = sent("send_offer", on=True)
    check("W3b after the quiet the card asks 'send?' with the word count, in silence", len(o) == 1 and o[0][1].get("words") == 7, RPCS)
    check("W3c …and nothing was sent by the silence (W4)", s.commits == [], s.commits)
    await asyncio.sleep(0.8)
    check("W4 a long silence still never sends by itself", s.commits == [], s.commits)
    await emit(s, "yes")
    check("W3d 'yes' to the card sends the words, without the 'yes'", s.commits[-1:] == ["I want to talk about the skins"], s.commits)
    check("W3e …and the card goes", sent("send_offer", on=False) != [], RPCS)
    # other words carry on the same turn
    s2, rpc2 = await boot_as()
    RPCS.clear()
    await emit(s2, "first part of it")
    await asyncio.sleep(0.7)
    await emit(s2, "and a second part")
    check("W3f other words carry on the same turn: the card is withdrawn, nothing sent", sent("send_offer", on=False) != [] and s2.commits == [], (RPCS, s2.commits))
    await asyncio.sleep(0.7)
    check("W3g …and it asks again after the next quiet, with all the words", [p.get("words") for _, p in sent("send_offer", on=True)][-1:] == [8], RPCS)
    await emit(s2, "send")
    check("W3h 'send' sends them all", s2.commits[-1:] == ["first part of it and a second part"], s2.commits)
    # the tap sends too
    s3, rpc3 = await boot_as()
    await emit(s3, "tap me")
    await asyncio.sleep(0.7)
    RPCS.clear()
    await call(rpc3, "commit_turn")
    await settle()
    check("W3i a tap sends and withdraws the card", len(s3.commits) == 1 and sent("send_offer", on=False) != [], (s3.commits, RPCS))
    # he speaks again: the card is withdrawn at once
    s4, rpc4 = await boot_as()
    await emit(s4, "some words")
    await asyncio.sleep(0.7)
    RPCS.clear()
    st(s4, "speaking")
    await settle()
    check("W3j his voice again withdraws the card", sent("send_offer", on=False) != [], RPCS)
    agent.slice2.W3_QUIET_S = old


async def o4_arm():
    """O4 talk over a reply, then close the turn: a question/correction is answered and the rest of the old reply is
    not spoken ("then":"answer" on the closing turn_state); "go on" alone resumes ("resume")"""
    s, rpc = await boot_as()
    await speak(rpc, True)
    await emit(s, "wait I meant the other one")  # real words over the reply: the turn opens, the phone pauses
    await speak(rpc, False)
    RPCS.clear()
    await emit(s, "use the second one over")
    closed = [p for _, p in sent("turn_state") if p["open"] is False]
    check("O4a closing a talk-over turn with a question/correction says 'answer' (the rest is not spoken)", closed and closed[-1].get("then") == "answer", RPCS)
    s2, rpc2 = await boot_as()
    await speak(rpc2, True)
    RPCS.clear()
    await emit(s2, "go on over")
    closed = [p for _, p in sent("turn_state") if p["open"] is False]
    check("O4b 'go on' as the whole closing words says 'resume' (the old reply goes on)", closed and closed[-1].get("then") == "resume", RPCS)
    # a turn that did not talk over a reply says nothing of the kind
    s3, rpc3 = await boot_as()
    RPCS.clear()
    await emit(s3, "a plain question over")
    closed = [p for _, p in sent("turn_state") if p["open"] is False]
    check("O4c a turn not said over a reply carries no 'then'", closed and "then" not in closed[-1], RPCS)
    # the open question after a tap
    s4, rpc4 = await boot_as()
    await speak(rpc4, True)
    await emit(s4, "no wait what about the logs")
    await speak(rpc4, False)
    RPCS.clear()
    await call(rpc4, "commit_turn")
    await settle()
    closed = [p for _, p in sent("turn_state") if p["open"] is False]
    check("O4d a tap that closes a talk-over turn says 'answer' too", closed and closed[-1].get("then") == "answer", RPCS)



async def off_arm():
    """OFF: slice 2 is not wired by default, and "new" does not turn it on"""
    os.environ.pop("DUPLEX_SLICE2", None)
    old = agent.slice2.W3_QUIET_S
    agent.slice2.W3_QUIET_S = 0.3
    for mode in ("new", "classic", None):
        s, rpc = await boot_as(mode)
        RPCS.clear()
        await emit(s, "words nobody sends")
        await asyncio.sleep(0.8)
        check(f"OFF1 ({mode}) no 'send?' card, nothing sent by silence", sent("send_offer") == [] and s.commits == [], (RPCS, s.commits))
        s2, rpc2 = await boot_as(mode)
        await speak(rpc2, True)
        await emit(s2, "wait I meant the other one")
        await speak(rpc2, False)
        RPCS.clear()
        await emit(s2, "use the second one over")
        closed = [p for _, p in sent("turn_state") if p["open"] is False]
        check(f"OFF2 ({mode}) the closing turn_state carries no 'then' (the old reply resumes, as today)", closed and "then" not in closed[-1], RPCS)
    agent.slice2.W3_QUIET_S = old
    os.environ["DUPLEX_SLICE2"] = "1"


async def main():
    os.environ["DUPLEX_SLICE2"] = "1"
    for part in (w3_arm, o4_arm, off_arm):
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
