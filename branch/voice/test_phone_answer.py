# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --with pytest pytest -q test_phone_answer.py
"""A phone that takes a call and never answers (a page that froze) costs the agent seconds, never the turn.
livekit's Python limits are SECONDS: `response_timeout=4_000` (until 12-25) waited over an hour, and an "over and out"
that waits for the phone before it commits never sent its words. The REAL entrypoint on the rig of test_root_switch."""
import ast
import asyncio
import pathlib

import test_root_switch as rs
from test_root_switch import POSTS, agent, boot, room_test, settle

HERE = pathlib.Path(__file__).parent
LIMITS = ("response_timeout", "max_round_trip_latency")
SILENT: set[str] = set()  # methods the phone takes and never answers


async def _perform(self, **kw):
    self.sent.append((kw["method"], kw["payload"]))
    if kw["method"] in SILENT:
        await asyncio.sleep(kw["response_timeout"])  # as livekit: the caller hears nothing until its own limit
        raise TimeoutError("Response timeout")
    return rs.RPC_ANSWERS.get(kw["method"], "ok")


def silent(*methods):
    """The arm's phone never answers these; the limit is short here (its real value: test_every_limit_is_seconds)."""

    def deco(fn):
        async def body():
            old = rs.FakeLocal.perform_rpc, getattr(agent, "PHONE_ANSWER_S", None)
            rs.FakeLocal.perform_rpc, agent.PHONE_ANSWER_S = _perform, 0.4
            SILENT.update(methods)
            try:
                await fn()
            finally:
                SILENT.clear()
                rs.FakeLocal.perform_rpc, agent.PHONE_ANSWER_S = old

        body.__name__, body.__doc__ = fn.__name__, fn.__doc__
        return room_test(body)

    return deco


def limits_of(src: str) -> list[tuple[int, str, object]]:
    """(line, limit, its value or None when missing / not a plain number or a constant of the module)."""
    tree = ast.parse(src)
    const = {
        t.id: n.value.value
        for n in tree.body
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.Constant)
        for t in n.targets
        if isinstance(t, ast.Name)
    }
    out = []
    for n in ast.walk(tree):
        if not isinstance(n, ast.Call):
            continue
        kw = {k.arg: k.value for k in n.keywords}
        named = isinstance(n.func, ast.Attribute) and n.func.attr == "perform_rpc"
        for lim in LIMITS:
            if lim not in kw and not named:
                continue
            v = kw.get(lim)
            out.append((n.lineno, lim, v.value if isinstance(v, ast.Constant) else const.get(v.id) if isinstance(v, ast.Name) else None))
    return out


def test_every_limit_is_seconds():
    """Every call to the phone says both limits, as a number of seconds: above 30 somebody meant milliseconds."""
    seen = 0
    for p in sorted(HERE.glob("*.py")):
        if p.name.startswith("test_"):
            continue
        for line, lim, v in limits_of(p.read_text()):
            seen += 1
            assert isinstance(v, (int, float)) and 0 < v <= 30, f"{p.name}:{line} {lim}={v!r} (seconds)"
    assert seen >= 4, seen
    assert agent.PHONE_ANSWER_S == 4.0
    # the guard itself sees the old call
    assert limits_of("x.perform_rpc(method='m', response_timeout=4_000)") == [(1, LIMITS[0], 4000), (1, LIMITS[1], None)]


@silent("end_free")
async def test_over_and_out_sends_its_words():
    r = await boot()
    r.say("write me the summary over and out")
    assert await settle(lambda: POSTS), "the words were never sent"
    assert len(POSTS) == 1 and POSTS[0].startswith("write me the summary"), POSTS
    await r.rpc("phone_mode", {"mode": "free"})
    r.say("and the next one over")
    assert await settle(lambda: len(POSTS) == 2), POSTS  # the keyword is not left busy


@silent("voice_command")
async def test_held_switch_ends_and_is_never_posted():
    """No answer is not "unknown": the phone may be jumping, so the words do not go to the root it leaves. The turn ends."""
    r = await boot(mode="text")
    await r.rpc("ptt_begin")
    r.say("switch to thor")
    await asyncio.wait_for(r.rpc("commit_turn"), 3)
    assert POSTS == [] and len(r.to_phone()) == 1, (POSTS, r.to_phone())
    await r.rpc("ptt_begin")
    r.say("tell me about the build")
    await asyncio.wait_for(r.rpc("commit_turn"), 3)
    assert await settle(lambda: POSTS)
    assert POSTS == ["tell me about the build"], POSTS


@silent("voice_command")
async def test_hands_free_switch_holds_nothing():
    r = await boot()
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    r.say("tell me about the build over")  # while the switch still waits for its answer
    assert await settle(lambda: POSTS)
    await asyncio.sleep(0.5)
    assert len(POSTS) == 1 and POSTS[0].startswith("tell me about the build"), POSTS
    assert len(r.to_phone()) == 1, r.to_phone()


@silent("reply_early")
async def test_an_early_sentence_without_an_answer_lets_the_next_go():
    r = await boot()
    assert await r.rpc("conv_mode", {"mode": "new"}) == "ok"  # early speech is a rule of the new conversation
    tx = r.s.llm.early_start()
    assert tx is not None
    tx.sentence("The build is green.")
    tx.sentence("The report is attached.")
    tx.done()
    assert await settle(lambda: len(r.to_phone("reply_early")) == 3), r.to_phone("reply_early")
    assert [p["seq"] for p in r.to_phone("reply_early")] == [1, 2, 3]
    await asyncio.wait_for(tx.drained(), 2)
    assert r.s.llm.early_start() is not None  # a silence is no "this app has no early speech"


@silent("free_state", "cue", "duck", "turn_state")
async def test_what_nobody_waits_for_leaves_nothing_behind():
    r = await boot()
    before = set(asyncio.all_tasks())
    r.say("hello there over")
    assert await settle(lambda: POSTS)  # the turn does not wait for the phone
    assert r.states() == ["processing"]
    await asyncio.sleep(0.8)
    left = [t for t in asyncio.all_tasks() - before if "_send" in getattr(t.get_coro(), "__qualname__", "")]
    assert left == [], left
