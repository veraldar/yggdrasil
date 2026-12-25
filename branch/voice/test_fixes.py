# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --offline python test_fixes.py
#      AGENT_DIR=<dir holding another agent.py> … runs the same arms against that copy (RED on the base = the proof the arms can differ)
"""The turn-taking FIXES of brief5b: they hold in every conversation, no switch involved.
The REAL entrypoint against the fake room/session of test_keyword_buffer. One arm per fix:
  F1  a fragment cut by a line drop is never a turn, never sent; the owner hears once that the end was lost
  F4  a fragment is never an approval: a cut "Yes"/"No" never answers an armed yes/no, which stays open
  O3  "ok thanks" within 5 s after a reply, or over it, opens no turn (a yes after a question still answers)
  J1  ONE word over a playing reply (Oh. The. So. Master. Um. 嗯。 哦。 好的。) never pauses it — unless it is a command
      or the yes/no an armed question waits for; two real words still do
These arms were "new rule" arms RED in classic in the A/B build (brief5); they are fixes now, so the arms that said
"classic = today" for them were RE-BASED ON PURPOSE (see the commit message)."""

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


async def boot_as():
    RPCS.clear()
    s, rpc = await boot()
    CUR[0] = Room.last.local_participant
    return s, rpc


async def speak(rpc, on, text=REPLY):
    await call(rpc, "deck_state", json.dumps({"speaking": on, "text": text} if on else {"speaking": False}))


def st(s, v):
    s.emit("user_state_changed", types.SimpleNamespace(new_state=v))



async def o3_arm():
    """O3 thanks / noise after a reply"""
    s, rpc = await boot_as()
    await speak(rpc, True)
    await speak(rpc, False)  # the reply ended just now
    RPCS.clear()
    await emit(s, "ok thanks")
    check("O3a 'ok thanks' right after a reply opens no turn", states() == [] and s.commits == [], (states(), s.commits))
    check("O3b …the turn stays closed for the phone's own query", json.loads(await call(rpc, "turn_open"))["open"] is False)
    await emit(s, "Thank you.")
    check("O3c 'Thank you.' too", states() == [], states())
    await emit(s, "thanks, can you also check the logs")
    check("O3d a real request that starts with thanks is a turn", states() == [True], states())
    s2, rpc2 = await boot_as()
    await speak(rpc2, True)
    RPCS.clear()
    await emit(s2, "ok thanks")
    check("O3e 'ok thanks' over the playing reply: no pause", states() == [], states())
    await emit(s2, "you")
    check("O3f a one-word silence hallucination over the reply: no pause", states() == [], states())
    s3, rpc3 = await boot_as()
    await speak(rpc3, True, "I can deploy it now. Shall I go ahead?")
    await speak(rpc3, False, "")
    RPCS.clear()
    await emit(s3, "yeah")
    check("O3g after a question, 'yeah' is the owner's turn (never dropped)", states() == [True], states())
    old = agent.turn_fixes.O3_WINDOW_S
    agent.turn_fixes.O3_WINDOW_S = 0.3
    s4, rpc4 = await boot_as()
    await speak(rpc4, True)
    await speak(rpc4, False)
    await asyncio.sleep(0.5)
    RPCS.clear()
    await emit(s4, "ok thanks")
    check("O3h a minute later it is an ordinary word (the window is 5 s)", states() == [True], states())
    agent.turn_fixes.O3_WINDOW_S = old


JUNK = ["Oh.", "The.", "So.", "Master.", "You.", "Um.", "嗯。", "哦。", "好的。"]


async def j1_arm():
    """J1 one word over a playing reply never pauses it"""
    for w in JUNK:
        s, rpc = await boot_as()
        await speak(rpc, True)
        RPCS.clear()
        await emit(s, w)
        check(f"J1a {w!r} over the playing reply: no pause, nothing buffered, nothing sent",
              True not in states() and s.commits == [] and json.loads(await call(rpc, "turn_open"))["open"] is False, (states(), s.commits))
    s, rpc = await boot_as()
    await speak(rpc, True)
    RPCS.clear()
    await emit(s, "stop")
    check("J1b a command is still a command ('stop' over the reply)", len(sent("voice_command", cmd="stop")) == 1, RPCS)
    await emit(s, "wait")
    check("J1c …'wait' too", len(sent("voice_command", cmd="pause")) == 1, RPCS)
    s, rpc = await boot_as()
    await speak(rpc, True)
    RPCS.clear()
    await emit(s, "wait I meant the other one")
    check("J1d two real words over the reply still pause it (his turn opens)", states() == [True], states())
    s, rpc = await boot_as()
    await speak(rpc, True)
    RPCS.clear()
    await emit(s, "请停一下")
    check("J1e a real Chinese sentence over the reply opens the turn too", states() == [True], states())
    s, rpc = await boot_as()
    RPCS.clear()
    await emit(s, "Also,")
    check("J1f nothing is playing: a real single word is an ordinary turn word (as today)", states() == [True], states())
    s, rpc = await boot_as()
    RPCS.clear()
    await emit(s, "Oh.")
    check("J1f2 (J3, replay c04) nothing is playing: pure filler opens no turn — it would hold the next reply", states() == [], states())
    # a yes / no an armed question waits for is an answer, whatever it sounds like to the filter
    for w, then in (("Yes.", "yes"), ("No.", "no")):
        s, rpc = await boot_as()
        await call(rpc, "expect_yes", json.dumps({"then": "send", "ttl_ms": 60_000}))
        await speak(rpc, True, "Shall I deploy it?")
        RPCS.clear()
        await emit(s, w)
        check(f"J1g {w!r} over the question with a yes/no armed: it answers (sent)", s.commits[-1:] == [w.rstrip(".").lower()] or s.commits[-1:] == [w], s.commits)
    s, rpc = await boot_as()
    await speak(rpc, True)
    RPCS.clear()
    await emit(s, "over")
    check("J1h 'over' alone is never swallowed", sent("voice_command") == [] and (s.commits != [] or states() == [True]), (states(), s.commits))


async def j2_arm():
    """J2 (replay rig 12-24, live Mac STT): junk the recogniser makes of a filler is never a pause and never left in the turn"""
    # a hyphenated sound is one sound: 'Ram-Mem.' 'Lam-Mem.' (replay c04 15:10, 13:43) — J1 counted it as two words
    for w in ("Ram-Mem.", "Lam-Mem.", "Ram-mim"):
        s, rpc = await boot_as()
        await speak(rpc, True)
        RPCS.clear()
        await emit(s, w)
        check(f"J2a {w!r} over the playing reply: one sound, no pause, nothing buffered",
              True not in states() and json.loads(await call(rpc, "turn_open"))["open"] is False, (states(), s.commits))
    # what the Mac STT made of a Chinese 嗯 / 哦 clip (replay c04, 6 runs): 'The same.' 'The. So.' 'Oh. The. So.' 'Oh Then So'
    for w in ("The same.", "The. So.", "Oh. The. So.", "Oh Then So", "Oh, the."):
        s, rpc = await boot_as()
        await speak(rpc, True)
        RPCS.clear()
        await emit(s, w)
        check(f"J2b {w!r} (the STT's rendering of a filler) over the playing reply: no pause, nothing buffered",
              True not in states() and json.loads(await call(rpc, "turn_open"))["open"] is False, (states(), s.commits))
    s, rpc = await boot_as()
    await speak(rpc, True)
    RPCS.clear()
    await emit(s, "The same thing again")
    check("J2c words that are not all filler ('The same thing again') still pause the reply", states() == [True], states())
    # junk left in the turn by an earlier junk (nothing was playing then): the next junk over the reply cleans it and the
    # turn closes — it never stays open on filler (replay c04: open at the end in 4/4 runs, both modes)
    s, rpc = await boot_as()
    await emit(s, "Also,")  # nothing plays: a real word, an ordinary turn word (J1f; pure filler is dropped there, J3)
    check("J2d0 …it opens a turn (nothing plays)", states() == [True], states())
    await speak(rpc, True)
    await emit(s, "The same.")
    check("J2d filler heard over the reply while the turn only holds filler: the turn is closed again, nothing buffered",
          states()[-1:] == [False] and json.loads(await call(rpc, "turn_open"))["open"] is False, states())
    # the owner's reply is on its way (the brain is still working, nothing audible yet): filler never opens a turn that
    # would hold it (replay c03 new: 'Oh. The. So.' left in the turn, the reply held — open at the end in 3/4 runs)
    for w in ("Oh.", "The.", "So.", "The same.", "嗯。"):
        s, rpc = await boot_as()
        s.llm.active = 1
        RPCS.clear()
        await emit(s, w)
        check(f"J2e {w!r} while the reply is still being made: no turn opened, nothing buffered",
              True not in states() and json.loads(await call(rpc, "turn_open"))["open"] is False, (states(), s.commits))
    s, rpc = await boot_as()
    s.llm.active = 1
    RPCS.clear()
    await emit(s, "wait I meant the other one")
    check("J2f real words while the reply is being made still open the turn", states() == [True], states())
    for w in ("Also,", "Actually.", "Ram-Mem."):
        s, rpc = await boot_as()
        s.llm.active = 1
        RPCS.clear()
        await emit(s, w)
        check(f"J2k a single non-filler word {w!r} while the reply is being made is kept (it may start a real turn)",
              states() == [True], states())
    s, rpc = await boot_as()
    s.llm.active = 0
    RPCS.clear()
    await emit(s, "Also,")
    check("J2g no reply on its way and none playing: a real single word is an ordinary turn word (as today)", states() == [True], states())
    s, rpc = await boot_as()
    s.llm.active = 1
    await call(rpc, "expect_yes", json.dumps({"then": "send", "ttl_ms": 60_000}))
    await emit(s, "Yes.")
    check("J2h …but a yes an armed question waits for is still its answer (sent), reply being made or not", s.commits != [], (states(), s.commits))

    # the exact sequences of the replay logs: c04 (two CJK fillers over the reply) and c03 (three junk words while the
    # reply is being made, nothing audible) — the turn is closed at the end, the reply never paused, nothing sent
    s, rpc = await boot_as()
    await speak(rpc, True)
    RPCS.clear()
    for w in ("The same.", "The same."):
        await emit(s, w)
    check("J2i c04 as logged: 'The same.' ×2 over the reply — never paused, turn closed, nothing buffered or sent",
          True not in states() and json.loads(await call(rpc, "turn_open"))["open"] is False and s.commits == [], (states(), s.commits))
    s, rpc = await boot_as()
    s.llm.active = 1
    RPCS.clear()
    for w in ("Oh.", "The.", "So."):
        await emit(s, w)
    check("J2j c03 as logged: 'Oh.' 'The.' 'So.' while the reply is being made — turn closed at the end, nothing buffered or sent",
          True not in states() and json.loads(await call(rpc, "turn_open"))["open"] is False and s.commits == [], (states(), s.commits))


def _cut_and_back(s, room):
    """the line drops mid-speech and comes back: a cut with the owner speaking, the tail a segment of its own"""
    room.remote_participants.pop("user_main")
    room.fire("participant_disconnected", HUMAN)
    room.remote_participants["user_main"] = types.SimpleNamespace(identity="user_main", sid="PA_human2", metadata=json.dumps({"mode": "free"}), attributes={})
    room.fire("participant_connected", types.SimpleNamespace(identity="user_main", sid="PA_human2"))


async def f1_arm():
    """F1 a fragment cut by the line"""
    s, rpc = await boot_as()
    room = Room.last
    await call(rpc, "expect_yes", json.dumps({"then": "send", "ttl_ms": 60_000}))  # a question is open
    st(s, "speaking")  # an 11 s turn…
    await settle()
    room.remote_participants.pop("user_main")
    room.fire("participant_disconnected", HUMAN)  # …the line drops
    await settle()
    st(s, "listening")
    await settle()
    room.remote_participants["user_main"] = types.SimpleNamespace(identity="user_main", sid="PA_human2", metadata=json.dumps({"mode": "free"}), attributes={})
    room.fire("participant_connected", types.SimpleNamespace(identity="user_main", sid="PA_human2"))
    st(s, "speaking")  # the tail comes in as a segment of its own, right after the line is back
    await settle()
    st(s, "listening")
    RPCS.clear()
    await emit(s, "No, I'm speaking")
    await asyncio.sleep(1.0)
    check("F1a the cut end is not a turn (nothing buffered, nothing open)", True not in states() and s.commits == [] and json.loads(await call(rpc, "turn_open"))["open"] is False, (states(), s.commits))
    check("F1b …and the owner hears once that the end was lost", len(sent("voice_command", cmd="lost_end")) == 1, RPCS)
    await emit(s, "I can't hear you")  # a second piece of the same cut: said once, not twice
    await asyncio.sleep(1.0)
    check("F1c said ONCE per cut", len(sent("voice_command", cmd="lost_end")) == 1, RPCS)
    await asyncio.sleep(2.2)  # a whole utterance, well after the line is back
    st(s, "speaking")
    await settle()
    st(s, "listening")
    await emit(s, "yes")
    check("F1d the open question stays open: the whole 'yes' answers it", s.commits[-1:] == ["yes"], s.commits)
    s2, rpc2 = await boot_as()
    st(s2, "speaking")
    await settle()
    st(s2, "listening")
    RPCS.clear()
    await emit(s2, "No, I'm speaking")
    check("F1e with no cut anywhere the same words are a normal turn", json.loads(await call(rpc2, "turn_open"))["open"] is True and sent("voice_command") == [], RPCS)
    s3, rpc3 = await boot_as()
    st(s3, "speaking")
    await settle()
    st(s3, "listening")
    RPCS.clear()
    await asyncio.sleep(0.5)  # the line drops half a second after the words…
    await call(rpc3, "line_back", json.dumps({"cut_ms": 450, "why": "reconnected"}))  # …and the phone says so once it is back
    await emit(s3, "go on then")
    await asyncio.sleep(1.0)
    check("F1f short words followed by a cut (the phone reports it) are a fragment", True not in states() and len(sent("voice_command", cmd="lost_end")) == 1, (states(), RPCS))
    s5, rpc5 = await boot_as()
    st(s5, "speaking")
    await settle()
    await asyncio.sleep(0.6)
    await call(rpc5, "line_back", json.dumps({"cut_ms": 500, "why": "background"}))  # cut inside the segment that is still open
    st(s5, "listening")
    RPCS.clear()
    await emit(s5, "so the thing I wanted to say is that the build needs another look before tonight")
    await asyncio.sleep(1.0)
    check("F1h a long segment the cut fell inside of is a fragment, whatever its length", True not in states() and len(sent("voice_command", cmd="lost_end")) == 1, (states(), RPCS))
    s4, rpc4 = await boot_as()
    st(s4, "speaking")
    await settle()
    await asyncio.sleep(0.3)
    await call(rpc4, "line_back", json.dumps({"cut_ms": 200, "why": "reconnected"}))
    st(s4, "listening")
    await emit(s4, "send it now over")
    check("F1g words that end in 'over' were said whole: sent", s4.commits[-1:] == ["send it now over"], s4.commits)


async def ptt_arm():
    """F1 guard: a push-to-talk release disconnects the phone on purpose and its final comes after — never a fragment"""
    s, rpc = await boot_as()
    room = Room.last
    await call(rpc, "phone_mode", json.dumps({"mode": "text"}))
    await call(rpc, "ptt_begin")
    st(s, "speaking")
    await settle()
    st(s, "listening")
    room.remote_participants.pop("user_main")
    room.fire("participant_disconnected", HUMAN)  # the release
    await settle()
    RPCS.clear()
    await emit(s, "yes please")  # ≤ 3 words, a heartbeat after the cut: a fragment by the line rules — but this is no line
    await asyncio.sleep(0.8)
    check("F1j a push-to-talk release is no line drop: its words are kept, nothing says 'lost the end'", sent("voice_command", cmd="lost_end") == [] and json.loads(await call(rpc, "turn_open"))["open"] is True, (RPCS,))
    s2, rpc2 = await boot_as()
    room2 = Room.last
    await call(rpc2, "phone_mode", json.dumps({"mode": "text"}))  # text mode, no hold: the same
    room2.remote_participants.pop("user_main")
    room2.fire("participant_disconnected", HUMAN)
    await settle()
    RPCS.clear()
    await emit(s2, "yes please")
    await asyncio.sleep(0.8)
    check("F1k …in text mode too (no hands-free line to cut)", sent("voice_command", cmd="lost_end") == [], RPCS)


async def f4_arm():
    """F4 a fragment is never an approval"""
    for w in ("Yes.", "No."):
        s, rpc = await boot_as()
        room = Room.last
        await call(rpc, "expect_yes", json.dumps({"then": "send", "ttl_ms": 60_000}))
        st(s, "speaking")  # the word is said as the line drops
        await settle()
        room.remote_participants.pop("user_main")
        room.fire("participant_disconnected", HUMAN)
        st(s, "listening")
        await settle()
        room.remote_participants["user_main"] = types.SimpleNamespace(identity="user_main", sid="PA_human2", metadata=json.dumps({"mode": "free"}), attributes={})
        room.fire("participant_connected", types.SimpleNamespace(identity="user_main", sid="PA_human2"))
        await settle()  # a phone that joins is told the turn as it stands (its final is still out: open) — before the word
        RPCS.clear()
        await emit(s, w)
        await asyncio.sleep(0.5)
        check(f"F4a a cut {w!r} answers nothing: nothing sent, no turn", s.commits == [] and True not in states(), (s.commits, states()))
        await asyncio.sleep(2.2)
        st(s, "speaking")
        await settle()
        st(s, "listening")
        await emit(s, w)
        check(f"F4c the whole {w!r} said afterwards still answers it (the question stayed open)", len(s.commits) == 1, s.commits)


async def main():
    for part in (o3_arm, j1_arm, j2_arm, f1_arm, ptt_arm, f4_arm):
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
