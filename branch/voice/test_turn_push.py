# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --offline python test_turn_push.py   (exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same arms against that copy (RED before 12-25 evening)
"""turn_state, the push that says "his turn is open / closed", gets through or is sent again. A lost "closed" is repaired
by the page's own question (every 3 s while it holds a reply); a lost "open" by nothing: a reply played into his turn.
The REAL entrypoint against the fake room/session of test_keyword_buffer; the phone's line loses what the arm says.
  TP1  the first push is lost: it is logged and sent again, the same state and number; once it is answered, no more
  TP2  a newer state in between: the old one is never sent again
  TP3  nothing gets through: a few tries, then quiet; the phone joins again → the newest state is told, only that one
  TP4  a phone that comes back while his turn is open is told so (a fresh page starts closed); closed and told: nothing
  TP5  a loss is noticed soon: both limits of the call are about 1.5 SECONDS (livekit's unit), not 4000
The same for `duck` (the reply lowered under his voice): a lost "off" left that reply at 30 % to its end.
  DK1 the "off" is lost: sent again, and once answered no more    DK2 "off" in between: the lost "on" is never sent again
  DK3 the sound ended: a lost "on" is dropped (it would lower the next reply)
  DK4 nothing gets through; the line is back: the "off" is told, once; told already: nothing"""
import asyncio
import json
import logging
import os
import sys
import types

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])

import test_fixes as tf  # noqa: E402  (a room that keeps its handlers)
import test_keyword_buffer as kb  # noqa: E402
from test_fixes import HUMAN, Room, call, speak, st  # noqa: E402
from test_keyword_buffer import agent, check, emit, settle  # noqa: E402

agent.TURN_RETRY_S = 0.05
SENT: list[dict] = []  # every turn_state tried: {open, seq, lost, kw}
LOSE = [0]  # how many of the next ones are lost
LOG: list[str] = []
WATCH = ["turn_state"]  # the push under test


async def line(self, **kw):
    if tf.CUR[0] is not None and self is not tf.CUR[0]:
        return "ok"  # an earlier arm's room
    if kw["method"] != WATCH[0]:
        return "ok"
    lost = LOSE[0] > 0
    LOSE[0] -= lost
    SENT.append({**json.loads(kw["payload"]), "lost": lost, "kw": kw})
    if lost:
        await asyncio.sleep(0.05)
        raise RuntimeError("Connection timeout")
    return "ok"


kb.FakeLocal.perform_rpc = line


def got():
    return [(p["open"], p["seq"]) for p in SENT if not p["lost"]]


def tried():
    return [(p["open"], p["seq"]) for p in SENT]


def ducked(lost=None):
    return [(p["on"], p["seq"]) for p in SENT if lost is None or p["lost"] == lost]


async def start(lose, watch="turn_state"):
    WATCH[0] = watch
    s, rpc = await tf.boot_as()
    if watch == "duck":  # his voice over a playing reply, in the new conversation
        await call(rpc, "conv_mode", json.dumps({"mode": "new"}))
        await speak(rpc, True)
    SENT.clear()
    LOG.clear()
    LOSE[0] = lose
    return s, rpc


async def rejoin():
    room = Room.last
    room.remote_participants.pop("user_main", None)
    room.fire("participant_disconnected", HUMAN)
    room.remote_participants["user_main"] = types.SimpleNamespace(identity="user_main", sid="PA_2", metadata='{"mode": "free"}', attributes={})
    room.fire("participant_connected", types.SimpleNamespace(identity="user_main", sid="PA_2"))
    await asyncio.sleep(0.3)


async def tp1():
    s, _ = await start(1)
    await emit(s, "Tell the lead that I want")
    await asyncio.sleep(0.6)
    check("TP1a the lost 'open' is sent again and arrives, same number", tried() == [(True, 1), (True, 1)] and got() == [(True, 1)], tried())
    check("TP1b the loss is in the log", any("turn_state" in x and "Connection timeout" in x for x in LOG), LOG)


async def tp2():
    agent.TURN_RETRY_S = 0.5  # the close comes before the second try
    s, rpc = await start(1)
    await emit(s, "Tell the lead that I want")
    await call(rpc, "commit_turn")
    await asyncio.sleep(1.2)
    agent.TURN_RETRY_S = 0.05
    check("TP2 closed in between: the old 'open' is not sent again", tried() == [(True, 1), (False, 2)] and got() == [(False, 2)], tried())


async def tp3():
    s, _ = await start(10**6)
    await emit(s, "Tell the lead that I want")
    await asyncio.sleep(1.5)
    n = len(SENT)
    await asyncio.sleep(0.5)
    check("TP3a a few tries, then quiet", 2 <= n <= 6 and len(SENT) == n, n)
    LOSE[0] = 0
    SENT.clear()
    await rejoin()
    check("TP3b the phone is back: it is told, once", got() == [(True, 1)], tried())
    s, rpc = await start(10**6)
    await emit(s, "Tell the lead that I want")
    await asyncio.sleep(1.5)
    LOSE[0] = 0
    SENT.clear()
    await call(rpc, "line_back", json.dumps({"cut_ms": 4000, "why": "reconnect"}))
    await asyncio.sleep(0.3)
    check("TP3c …also when the same page says its line is back", got() == [(True, 1)], tried())


async def tp4():
    s, rpc = await start(0)
    await rejoin()
    check("TP4a nothing said yet: nothing to tell", tried() == [], tried())
    await emit(s, "Tell the lead that I want")
    SENT.clear()
    await rejoin()
    check("TP4b his turn is open: a phone that comes back hears it", got() == [(True, 1)], tried())
    SENT.clear()
    await call(rpc, "line_back", json.dumps({"cut_ms": 100, "why": "background"}))
    await asyncio.sleep(0.3)
    check("TP4d the same page back from the background knows it: nothing", tried() == [], tried())
    await call(rpc, "commit_turn")
    await settle()
    SENT.clear()
    await rejoin()
    await call(rpc, "line_back", json.dumps({"cut_ms": 100, "why": "background"}))
    await asyncio.sleep(0.3)
    check("TP4c closed, and told: nothing more", tried() == [], tried())


async def tp5():
    s, _ = await start(0)
    await emit(s, "Tell the lead that I want")
    kw = SENT[0]["kw"]
    check("TP5 a loss is noticed within ~1.5 s", all(0 < (kw.get(k) or 7) <= 2 for k in ("response_timeout", "max_round_trip_latency")), {k: kw.get(k) for k in ("response_timeout", "max_round_trip_latency")})


async def dk1():
    s, rpc = await start(0, "duck")
    st(s, "speaking")
    await settle()
    LOSE[0] = 1
    st(s, "listening")
    await emit(s, "yeah")  # a backchannel: back to full
    await asyncio.sleep(0.5)
    check("DK1a the lost 'off' is sent again and arrives, same number", ducked() == [(True, 1), (False, 2), (False, 2)] and ducked(False)[-1] == (False, 2), ducked())
    check("DK1b the loss is in the log", any("duck #2" in x and "Connection timeout" in x for x in LOG), LOG)
    kw = SENT[-1]["kw"]
    check("DK1c noticed within ~1.5 s", all(0 < (kw.get(k) or 7) <= 2 for k in ("response_timeout", "max_round_trip_latency")), kw)


async def dk2():
    s, _ = await start(1, "duck")
    agent.TURN_RETRY_S = 0.6  # the off comes before the second try
    st(s, "speaking")
    await settle()
    st(s, "listening")
    await emit(s, "yeah")
    await asyncio.sleep(1)
    agent.TURN_RETRY_S = 0.05
    check("DK2 let go in between: the old 'on' is not sent again", ducked() == [(True, 1), (False, 2)], ducked())


async def dk3():
    s, rpc = await start(10**6, "duck")
    agent.TURN_RETRY_S = 0.4
    st(s, "speaking")
    await asyncio.sleep(0.15)
    await speak(rpc, False)  # the reply ended before the second try
    LOSE[0] = 0
    await asyncio.sleep(0.9)
    await call(rpc, "line_back", json.dumps({"cut_ms": 100, "why": "background"}))
    await asyncio.sleep(0.2)
    agent.TURN_RETRY_S = 0.05
    check("DK3 the sound ended: the lost 'on' is dropped, also when the line is back", ducked() == [(True, 1)], ducked())


async def dk4():
    s, rpc = await start(0, "duck")
    st(s, "speaking")
    await settle()
    LOSE[0] = 10**6
    st(s, "listening")
    await emit(s, "yeah")
    await asyncio.sleep(1.5)
    n = len(SENT)
    LOSE[0] = 0
    SENT.clear()
    await call(rpc, "line_back", json.dumps({"cut_ms": 4000, "why": "reconnect"}))
    await asyncio.sleep(0.3)
    check("DK4a a few tries, then the line is back: 'off', once", 3 <= n <= 7 and ducked() == [(False, 2)], (n, ducked()))
    SENT.clear()
    await call(rpc, "line_back", json.dumps({"cut_ms": 100, "why": "background"}))
    await asyncio.sleep(0.3)
    check("DK4b told: nothing more", ducked() == [], ducked())


async def main():
    h = logging.Handler()
    h.emit = lambda r: LOG.append(r.getMessage())
    agent.logger.addHandler(h)
    agent.logger.setLevel(logging.INFO)
    for part in (tp1, tp2, tp3, tp4, tp5, dk1, dk2, dk3, dk4):
        try:
            await part()
        except Exception as e:  # noqa: BLE001
            check(f"{part.__name__} (raised)", False, f"{type(e).__name__}: {e}")
    print(f"\n{'GREEN' if not kb.FAILS else 'RED'}: {len(kb.FAILS)} failure(s) {kb.FAILS if kb.FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    return 1 if kb.FAILS else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
