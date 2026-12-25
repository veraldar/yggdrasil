# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --with pytest pytest -q test_serving.py
"""The job says "I serve this room" (bifrost.serving) only once it hears him. The phone starts at that word; livekit may
take a second to confirm it to the agent, and a final recognised meanwhile must be kept."""
import asyncio
import json

import pytest

import test_root_switch as rs
from test_root_switch import POSTS, agent, fakes, rig_of, settle


@pytest.mark.parametrize("confirm_s", [0.0, 1.0])
def test_words_said_as_soon_as_it_serves_are_kept(monkeypatch, confirm_s):
    async def go():
        up = asyncio.Event()

        async def set_attributes(self, attrs):
            if attrs.get(agent.SERVING_ATTR) == "1":
                up.set()
                await asyncio.sleep(confirm_s)

        monkeypatch.setattr(rs.FakeLocal, "set_attributes", set_attributes)
        fakes()
        ctx = rs.FakeCtx("main")
        job = asyncio.ensure_future(agent.entrypoint(ctx))
        await asyncio.wait_for(up.wait(), 5)
        r = rig_of(ctx)
        if confirm_s == 0:
            await job  # the control: confirmed at once
        assert await r.rpc("phone_mode", {"mode": "free"}) == "ok"  # as the phone does the moment it sees it
        r.say("tell the lead that I want the report")
        await job
        assert json.loads(await r.rpc("turn_open"))["open"], "his turn does not count as open: a reply would play into it"
        r.say("and the tests too over")  # (a bare "over" would be rescued from livekit's own buffer)
        assert await settle(lambda: POSTS)
        assert POSTS[0].startswith("tell the lead that I want the report and the tests too"), POSTS

    asyncio.run(go())
