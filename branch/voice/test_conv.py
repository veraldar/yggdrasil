# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --offline python test_conv.py          (CONV=new, the default: every arm GREEN)
#      CONV=classic env -u YGGDRASIL_SESSION_ID uv run --offline python test_conv.py                 (the NEW-rule arms go RED — that is the proof
#                                                              they can differ; the CLASSIC arms stay GREEN: classic is today)
#      AGENT_DIR=<dir holding another agent.py> … runs the same arms against that copy
"""The A/B switch "classic | new" for hands-free (brief5b, spec voice-duplex-conversation-spec.md rev 1).
The REAL entrypoint against the fake room/session of test_keyword_buffer; the mode is what the phone's chip tells it
(RPC conv_mode). "new" is exactly two things — the turn-taking fixes (test_fixes.py) hold in both:
  M   the switch itself: default classic, conv_mode sets it, junk is refused, the participant attribute counts
  S3  early start: the agent forwards the first sentence only in new
  T4  voice onset over a playing reply → the phone is told to duck within 0.3 s; echo / backchannel / one junk word / noise
      → back to full; real words (≥ 2) → the turn opens (the phone pauses) and the duck ends
  CL  classic = today (always run, whatever CONV says): no early start, no duck; an old phone that never says is classic"""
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

MODE = os.environ.get("CONV", "new")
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


def ducks():
    return [p["on"] for _, p in sent("duck")]


async def boot_as(mode):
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


async def m_arm():
    """M the switch"""
    s, rpc = await boot_as(None)
    check("M1 a room is classic until its phone says otherwise", agent.conv_ab.default_mode() == "classic")
    check("M2 conv_mode answers ok", await call(rpc, "conv_mode", json.dumps({"mode": "new"})) == "ok")
    check("M3 …and refuses a mode it does not know", await call(rpc, "conv_mode", json.dumps({"mode": "weird"})) == "bad-payload")
    check("M4 …and a payload that is not json", await call(rpc, "conv_mode", "{{") == "bad-payload")
    check("M5 the participant attribute counts too (a token that may set it)",
          (Room.last.fire("participant_attributes_changed", {"conv": "classic"}, HUMAN), True)[1])
    # the mode in force is seen through its effects: S3 below. A flip is live — the next turn uses it.
    check("M6 an unknown participant's attribute changes nothing", Room.last.fire("participant_attributes_changed", {"conv": "new"}, types.SimpleNamespace(identity="someone")) is None)


async def s3_arm():
    """S3 early start: only in new"""
    s, rpc = await boot_as(MODE)
    sender = s.llm.early_start()
    check("S3a early start is ON when the phone chose new (RED while it says classic)", sender is not None, MODE)
    # a flip is live, mid-conversation: the very next turn follows the chip
    await call(rpc, "conv_mode", json.dumps({"mode": "classic"}))
    check("S3b flipped to classic: the next turn is said whole", s.llm.early_start() is None)
    await call(rpc, "conv_mode", json.dumps({"mode": "new"}))
    check("S3c flipped to new: the next turn starts early", s.llm.early_start() is not None)

async def s3_arm():
    """S3 early start: only in new"""
    s, rpc = await boot_as(MODE)
    sender = s.llm.early_start()
    check("S3a early start is ON when the phone chose new (RED while it says classic)", sender is not None, MODE)
    # a flip is live, mid-conversation: the very next turn follows the chip
    await call(rpc, "conv_mode", json.dumps({"mode": "classic"}))
    check("S3b flipped to classic: the next turn is said whole", s.llm.early_start() is None)
    await call(rpc, "conv_mode", json.dumps({"mode": "new"}))
    check("S3c flipped to new: the next turn starts early", s.llm.early_start() is not None)


async def t4_arm():
    """T4 duck on talk-over"""
    s, rpc = await boot_as(MODE)
    await speak(rpc, True)
    RPCS.clear()
    t0 = time.monotonic()
    st(s, "speaking")  # his voice starts over the reply
    await settle()
    d = sent("duck", on=True)
    check("T4a voice onset over the reply: the phone is told to duck", len(d) == 1, RPCS)
    check("T4b …within 0.3 s", bool(d) and d[0][0] - t0 < 0.3, d and d[0][0] - t0)
    st(s, "listening")
    await emit(s, "the build is green and the report is attached")  # its own echo
    check("T4c its echo: back to full, no pause", ducks() == [True, False] and states() == [], (ducks(), states()))
    # a backchannel
    s2, rpc2 = await boot_as(MODE)
    await speak(rpc2, True)
    RPCS.clear()
    st(s2, "speaking")
    await settle()
    st(s2, "listening")
    await emit(s2, "yeah")
    check("T4d a backchannel: back to full, no pause", ducks() == [True, False] and states() == [], (ducks(), states()))
    # real words: the turn opens (the phone pauses), then the duck ends
    s3, rpc3 = await boot_as(MODE)
    await speak(rpc3, True)
    RPCS.clear()
    st(s3, "speaking")
    await settle()
    st(s3, "listening")
    await emit(s3, "wait I meant the other one")
    order = [m for _, m, _ in RPCS if m in ("duck", "turn_state")]
    check("T4e real words: the turn opens (pause) and only then the duck ends", order == ["duck", "turn_state", "duck"] and ducks() == [True, False] and states() == [True], (order, ducks(), states()))
    # no words ever come (a cough): full volume again after the final's window
    old = agent.PENDING_FINAL_S
    agent.PENDING_FINAL_S = 0.2
    s4, rpc4 = await boot_as(MODE)
    await speak(rpc4, True)
    RPCS.clear()
    st(s4, "speaking")
    await settle()
    st(s4, "listening")
    await asyncio.sleep(1.1)
    check("T4f no words in time (noise): back to full volume by itself", ducks() == [True, False], ducks())
    agent.PENDING_FINAL_S = old
    # nothing is playing: no duck (his voice is just his turn)
    s5, rpc5 = await boot_as(MODE)
    RPCS.clear()
    st(s5, "speaking")
    await settle()
    check("T4g no reply playing: nothing to lower", ducks() == [], ducks())
    # ONE junk word over the reply: the duck ends, nothing pauses (J1 — a fix, so also in classic)
    s6, rpc6 = await boot_as(MODE)
    await speak(rpc6, True)
    RPCS.clear()
    st(s6, "speaking")
    await settle()
    st(s6, "listening")
    await emit(s6, "Oh.")
    check("T4h one junk word: back to full, never a pause", ducks() == [True, False] and states() == [], (ducks(), states()))
    # J2 in the new conversation (replay c04): what the STT makes of a Chinese filler — "The same." ×2 over the reply: the duck
    # ends each time, the reply is never paused, no turn is left open
    s7, rpc7 = await boot_as(MODE)
    await speak(rpc7, True)
    RPCS.clear()
    for _ in range(2):
        st(s7, "speaking")
        await settle()
        st(s7, "listening")
        await emit(s7, "The same.")
    check("T4k c04: 'The same.' ×2 over the reply — each duck ends, never a pause, the turn closed",
          ducks() == [True, False, True, False] and True not in states() and json.loads(await call(rpc7, "turn_open"))["open"] is False, (ducks(), states()))
    # J2 (replay c03): the owner's junk while the reply is still being made and nothing is audible — no duck (nothing to lower),
    # no turn left open that would hold the reply
    s8, rpc8 = await boot_as(MODE)
    s8.llm.active = 1
    RPCS.clear()
    for w in ("Oh.", "The.", "So.", "嗯。"):
        st(s8, "speaking")
        await settle()
        st(s8, "listening")
        await emit(s8, w)
    check("T4l c03: 'Oh.' 'The.' 'So.' '嗯' while the reply is being made — nothing ducked, the turn closed at the end",
          ducks() == [] and json.loads(await call(rpc8, "turn_open"))["open"] is False, (ducks(), states()))
    # the split (lead's J2k): while the reply is only being made a single REAL word may start a turn ("Also," "Actually.") —
    # kept, the turn opens, nothing to duck; over the playing reply the same word is one junk word: duck on, then off, no pause
    s9, rpc9 = await boot_as(MODE)
    s9.llm.active = 1
    RPCS.clear()
    st(s9, "speaking")
    await settle()
    st(s9, "listening")
    await emit(s9, "Also,")
    check("T4m only being made: 'Also,' is no filler — the turn opens (kept), nothing ducked", ducks() == [] and states() == [True], (ducks(), states()))
    s10, rpc10 = await boot_as(MODE)
    await speak(rpc10, True)
    RPCS.clear()
    st(s10, "speaking")
    await settle()
    st(s10, "listening")
    await emit(s10, "Also,")
    check("T4n over the playing reply: the same one word is junk — duck on then off, never a pause", ducks() == [True, False] and states() == [], (ducks(), states()))
    # J3 (replay c04 12-25, the turn left OPEN in 3/8 runs of "new"): the same filler said into SILENCE — the reply has ended, nothing is
    # being made. His onset opens the turn (the phone must hear him), the filler final must close it again; a fix, so in both modes
    for w in ("M M.", "Um.", "嗯。", "The same."):
        s11, rpc11 = await boot_as(MODE)
        RPCS.clear()
        st(s11, "speaking")
        await settle()
        st(s11, "listening")
        await emit(s11, w)
        await settle()
        check(f"T4o J3 {w!r} said into silence — the turn the onset opened is closed again, the next reply is never held",
              states() == [True, False] and json.loads(await call(rpc11, "turn_open"))["open"] is False, states())
    # J3: his onset into silence and NO final at all (the recogniser answers nothing for a hum): the turn the onset opened closes
    # again once the final's window is over — nothing holds the next reply
    old_w = agent.PENDING_FINAL_S
    agent.PENDING_FINAL_S = 0.2
    s13, rpc13 = await boot_as(MODE)
    RPCS.clear()
    st(s13, "speaking")
    await settle()
    st(s13, "listening")
    await asyncio.sleep(1.1)
    check("T4r J3: onset, then no final at all — the turn closes after the final's window", states() == [True, False], states())
    agent.PENDING_FINAL_S = old_w
    # …and a real word there still opens a turn and keeps it
    s12, rpc12 = await boot_as(MODE)
    RPCS.clear()
    st(s12, "speaking")
    await settle()
    st(s12, "listening")
    await emit(s12, "Also, one more thing.")
    check("T4p J3: real words into silence keep the turn open", states() == [True], states())
    # a filler in front of real words: the filler is dropped, the words stay
    st(s12, "speaking")
    await settle()
    st(s12, "listening")
    await emit(s12, "Um.")
    check("T4q J3: a filler after real words leaves their turn open", states() == [True], states())
    # a command: it is the deck's, the duck ends with the sound
    s7, rpc7 = await boot_as(MODE)
    await speak(rpc7, True)
    RPCS.clear()
    st(s7, "speaking")
    await settle()
    st(s7, "listening")
    await emit(s7, "stop")
    check("T4i 'stop' over the reply: a command (the deck stops it), no turn opens", len(sent("voice_command", cmd="stop")) == 1 and states() == [], RPCS)
    s8, rpc8 = await boot_as(MODE)
    await speak(rpc8, True)
    RPCS.clear()
    st(s8, "speaking")
    await settle()
    st(s8, "listening")
    await emit(s8, "faster")
    check("T4j 'faster' goes on playing: the duck ends, the reply is at full volume", ducks() == [True, False] and len(sent("voice_command", cmd="faster")) == 1, (ducks(), RPCS))
    # the chip flipped to classic while the reply is lowered: the phone is told to put it back, at once
    s9, rpc9 = await boot_as(MODE)
    await speak(rpc9, True)
    RPCS.clear()
    st(s9, "speaking")
    await settle()
    await call(rpc9, "conv_mode", json.dumps({"mode": "classic"}))
    await settle()
    check("T4s flipped to classic under a duck: back to full at once", ducks() == [True, False], ducks())


async def cl_arm():
    """CL classic = today (always run, mode set explicitly)"""
    s, rpc = await boot_as("classic")
    check("CL1 classic: no early start", s.llm.early_start() is None)
    await speak(rpc, True)
    RPCS.clear()
    st(s, "speaking")
    await settle()
    check("CL2 classic: his voice over the reply lowers nothing", sent("duck") == [], RPCS)
    st(s, "listening")
    await emit(s, "wait I meant the other one")
    check("CL3 classic: real words over the reply open the turn (the phone pauses it), no duck", states() == [True] and sent("duck") == [], (states(), RPCS))
    s2, rpc2 = await boot_as(None)  # an old phone: it never says
    check("CL4 an old phone (no conv_mode ever): classic — no early start, no duck", s2.llm.early_start() is None and sent("duck") == [])
    check("CL5 the default of the agent is classic (CONV_DEFAULT unset)", agent.conv_ab.default_mode() == "classic")


async def main():
    for part in (m_arm, s3_arm, t4_arm, cl_arm):
        try:
            await part()
        except Exception as e:  # noqa: BLE001
            import traceback

            traceback.print_exc()
            check(f"{part.__name__} (raised)", False, f"{type(e).__name__}: {e}")
    print(f"\nCONV={MODE}  {'GREEN' if not kb.FAILS else 'RED'}: {len(kb.FAILS)} failure(s) {kb.FAILS if kb.FAILS else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    return 1 if kb.FAILS else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
