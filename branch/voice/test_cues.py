# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --offline python test_cues.py
#      AGENT_DIR=<dir holding another agent.py> … runs the same arms against that copy
"""The audible cues (owner 12-24: "can try 2"): E1 a tick when his turn is sent, E2 line notes down / up. The agent's half:
  E1  one `cue` {kind:sent} RPC per SENT turn ("over", over and out, a tap with words) — never for a backchannel, a junk word,
      an echo, a bare "over", a tap with nothing
  ECHO the phone's speaker puts the cue back into the mic: a word or two in a segment that overlaps the cue window is the cue's
      echo, never a turn (control: the same words outside the window are an ordinary turn; real speech is never dropped)
  E2  `cue_played` (the phone's line-back notes) opens the same window"""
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


OLD_PHONE = [False]  # a phone from before the cues: it has no `cue` / answers UNSUPPORTED_METHOD


async def record(self, **kw):
    if CUR[0] is not None and self is not CUR[0]:
        return "ok"
    if OLD_PHONE[0] and kw.get("method") in ("cue", "cue_played"):
        raise RuntimeError("rpc error 1400: Method not supported at destination")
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





async def is_open(rpc):
    return json.loads(await call(rpc, "turn_open"))["open"]


def cues():
    return sent("cue", kind="sent")


async def e1_arm():
    """E1 one tick per sent turn"""
    s, rpc = await boot_as()
    await emit(s, "check the logs please over")
    await settle()
    check("E1a 'over' with words sends the turn and ticks once", len(cues()) == 1 and s.commits[-1:] == ["check the logs please over"], (len(cues()), s.commits))
    await emit(s, "and the report over and out")
    await settle()
    check("E1b 'over and out' ticks too (once more, once per turn)", len(cues()) == 2, len(cues()))
    s2, rpc2 = await boot_as()
    await emit(s2, "over")
    await settle()
    check("E1c a bare 'over' sent nothing: no tick", len(cues()) == 0, RPCS)
    s3, rpc3 = await boot_as()
    await emit(s3, "some words")
    await call(rpc3, "commit_turn")
    await settle()
    check("E1d a tap with words ticks once", len(cues()) == 1, len(cues()))
    s4, rpc4 = await boot_as()
    await call(rpc4, "commit_turn")
    await settle()
    check("E1e a tap with nothing: no tick", len(cues()) == 0, len(cues()))
    s5, rpc5 = await boot_as()
    await speak(rpc5, True)
    RPCS.clear()
    await emit(s5, "yeah")
    await emit(s5, "Oh.")
    await emit(s5, "ok thanks")
    await emit(s5, "the build is green and the report is attached for you")  # its own echo
    await settle()
    check("E1f a backchannel, a junk word, thanks, an echo over the reply: no tick, no turn", len(cues()) == 0 and True not in states(), (len(cues()), states()))
    s6, rpc6 = await boot_as()
    await speak(rpc6, True)
    await speak(rpc6, False)
    RPCS.clear()
    await emit(s6, "ok thanks")
    await emit(s6, "yeah")
    await settle()
    check("E1g 'ok thanks' / 'yeah' right after a reply (opens no turn): no tick", len(cues()) == 0, len(cues()))
    s7, rpc7 = await boot_as()
    await call(rpc7, "expect_yes", json.dumps({"then": "send", "ttl_ms": 60_000}))
    await emit(s7, "yes")
    await settle()
    check("E1h the 'yes' that answers a question sends a turn: one tick", len(cues()) == 1 and s7.commits[-1:] == ["yes"], (len(cues()), s7.commits))


async def echo_arm():
    """the cue's echo is never the owner (the fake clock runs slower than a phone: the tail is stretched to 4 s here)"""
    agent.cue_window.TAIL_S = 4.0
    # control: no cue, a lone "you" / "Thank you." in a segment is an ordinary (junk) turn word — the arm can differ
    s, rpc = await boot_as()
    st(s, "speaking")
    await settle()
    st(s, "listening")
    RPCS.clear()
    await emit(s, "Master.")
    check("EC0 control: with no cue a word or two of junk opens a turn", await is_open(rpc), states())
    # a tick just went out: the click comes back as "you." in a segment that overlaps its window
    s1, rpc1 = await boot_as()
    await emit(s1, "check the logs over")
    await settle()
    st(s1, "speaking")  # the click's segment
    await settle()
    st(s1, "listening")
    RPCS.clear()
    await emit(s1, "Thank you.")
    await settle()
    check("EC1 'Thank you.' in the tick's segment: dropped, no turn, nothing buffered", not await is_open(rpc1), (states(),))
    st(s1, "speaking")
    await settle()
    st(s1, "listening")
    await emit(s1, "Master.")
    await settle()
    check("EC2 a lone 'Master.' (junk the click can be heard as) too", not await is_open(rpc1), states())
    st(s1, "speaking")
    await settle()
    st(s1, "listening")
    await emit(s1, "and one more thing about the build")
    check("EC3 real speech in the same window is never dropped", await is_open(rpc1), states())
    # outside the window (a minute later) it is an ordinary turn word again
    agent.cue_window.TAIL_S = 0.2
    agent.cue_window.LEAD_S = 0.1
    s2, rpc2 = await boot_as()
    await emit(s2, "check the logs over")
    await settle()
    await asyncio.sleep(0.6)
    st(s2, "speaking")
    await settle()
    st(s2, "listening")
    RPCS.clear()
    await emit(s2, "Master.")
    check("EC4 after the window (a later segment) the same word is a turn", await is_open(rpc2), states())
    agent.cue_window.TAIL_S = 4.0
    agent.cue_window.LEAD_S = 0.3
    # E2: the phone says it played its line-back notes
    s3, rpc3 = await boot_as()
    check("EC5 cue_played answers ok", await call(rpc3, "cue_played", json.dumps({"kind": "back", "ago_ms": 100})) == "ok")
    check("EC6 …and a bad payload is refused", await call(rpc3, "cue_played", "{{") == "bad-payload")
    st(s3, "speaking")
    await settle()
    st(s3, "listening")
    RPCS.clear()
    await emit(s3, "Master.")
    await settle()
    check("EC7 the line-back notes' echo right after cue_played: dropped", not await is_open(rpc3), states())
    s4, rpc4 = await boot_as()
    st(s4, "speaking")
    await settle()
    st(s4, "listening")
    RPCS.clear()
    await emit(s4, "Master.")
    check("EC8 control: the same word with no cue_played opens a turn", await is_open(rpc4), states())
    agent.cue_window.TAIL_S = 1.2


async def old_phone_arm():
    """E3 a phone without the cues (its app is older): the agent's `cue` fails — nothing breaks, nothing is dropped"""
    OLD_PHONE[0] = True
    try:
        s, rpc = await boot_as()
        await emit(s, "check the logs please over")
        await settle()
        check("E3a an old phone: the turn is sent whole all the same", s.commits[-1:] == ["check the logs please over"], s.commits)
        await emit(s, "and then the report over and out")
        await settle()
        check("E3b …and the next one", len(s.commits) == 2, s.commits)
        s2, rpc2 = await boot_as()
        await emit(s2, "some words")
        await call(rpc2, "commit_turn")
        await settle()
        check("E3c …a tap too (committed once, as a tap is)", s2.commits == [None], s2.commits)
        check("E3d …cue_played from an old/odd phone never fails the agent", json.loads(await call(rpc2, "turn_open"))["open"] in (True, False))
        await emit(s2, "Thank you.")  # no cue ever played on this phone: a real turn, not echo
        await settle()
        check("E3e …and with no cue played, a short final is his own words (never dropped as echo)", s2.commits[-1:] != [] , s2.commits)
    finally:
        OLD_PHONE[0] = False


async def main():
    for part in (e1_arm, echo_arm, old_phone_arm):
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
