"""The dispatch lands the agent BEFORE the phone has dialled (a voice switch: the phone joins ~5 s
later). The agent used to start its "person left" grace (4 s tail) at that moment and ended the job
the second the phone arrived — 2.0 s after "ready", the phone alone in an agent-less room.

Runs a private LiveKit server (docker, loopback, own ports) and the real agent.py against it; a
fake phone joins DELAY seconds after the dispatch and must still find its agent 10 s later.
Skipped without docker or the livekit server image.

    uv run --with pytest pytest -q test_phone_after_agent.py
"""

import asyncio
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "sim"))
import heavy  # noqa: E402  (12-25: ten of these side by side filled the machine, and the home brain was killed)
KEY, SECRET = "fae", "faesecretfaesecretfaesecretfaesecret"

pytestmark = pytest.mark.skipif(shutil.which("docker") is None, reason="needs docker (livekit-server)")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(scope="module")
def stack():
    with heavy.alone_here("test_phone_after_agent"):
        yield from _stack()


def _stack():
    if subprocess.run(["docker", "image", "inspect", "livekit/livekit-server:latest"], capture_output=True).returncode:
        pytest.skip("no livekit/livekit-server image")
    port, tcp, udp0, http = free_port(), free_port(), free_port(), free_port()
    name = f"fae-lk-{uuid.uuid4().hex[:8]}"
    cfg = f"port: {port}\nrtc:\n  tcp_port: {tcp}\n  port_range_start: {udp0}\n  port_range_end: {udp0 + 40}\n  use_external_ip: false\nkeys:\n  {KEY}: {SECRET}\n"
    subprocess.run(["docker", "run", "-d", "--name", name, "--network", "host", "-e", f"LIVEKIT_CONFIG={cfg}",
                    "livekit/livekit-server:latest"], check=True, capture_output=True)
    agent = None
    log = tempfile.NamedTemporaryFile("w+", prefix="phone-after-agent-", suffix=".log", delete=False)
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port), 0.2).close()
                break
            except OSError:
                time.sleep(0.2)
        env = dict(os.environ, LIVEKIT_URL=f"ws://127.0.0.1:{port}", LIVEKIT_API_KEY=KEY, LIVEKIT_API_SECRET=SECRET,
                   AGENT_NAME="fae-agent", OPENCODE_URL="http://127.0.0.1:9", SPEACHES_URL="http://127.0.0.1:9/v1",
                   AGENT_HTTP_PORT=str(http), AGENT_TTS="off",
                   AGENT_LOAD="off")  # as live: on a busy box livekit calls the worker full and dispatches nothing
        agent = subprocess.Popen(heavy.capped([sys.executable, "agent.py", "start"]), cwd=HERE, env=env, stdout=log, stderr=log)
        for _ in range(120):
            if "registered worker" in open(log.name).read():
                break
            time.sleep(0.25)
        else:
            pytest.fail("the agent never registered with the private LiveKit")
        yield f"ws://127.0.0.1:{port}", f"http://127.0.0.1:{port}", log.name
    finally:
        if agent:
            agent.send_signal(signal.SIGTERM)  # our own child, by handle
            try:
                agent.wait(15)
            except subprocess.TimeoutExpired:
                agent.kill()
        subprocess.run(["docker", "rm", "-f", name], capture_output=True)
        log.close()


async def phone_after(ws: str, http: str, room_name: str, delay: float, stay: float):
    """dispatch, dial `delay` s later, return (agent identities at join, still there after `stay` s)"""
    from livekit import api, rtc

    lk = api.LiveKitAPI(http, KEY, SECRET)
    await lk.agent_dispatch.create_dispatch(api.CreateAgentDispatchRequest(agent_name="fae-agent", room=room_name))
    await asyncio.sleep(delay)
    tok = (api.AccessToken(KEY, SECRET).with_identity("user_" + room_name)
           .with_grants(api.VideoGrants(room_join=True, room=room_name)).to_jwt())
    room = rtc.Room()
    await room.connect(ws, tok)

    async def agents() -> list[str]:
        # the SERVER's list (ground truth): the phone-side list can lag a join that races its own
        res = await lk.room.list_participants(api.ListParticipantsRequest(room=room_name))
        return sorted(p.identity for p in res.participants if p.identity.startswith("agent-"))

    at_join: list[str] = []
    for _ in range(100):  # the agent may still be starting when the phone is already in
        at_join = await agents()
        if at_join:
            break
        await asyncio.sleep(0.1)
    await asyncio.sleep(stay)
    later = await agents()
    await room.disconnect()
    await lk.aclose()
    return at_join, later


@pytest.mark.parametrize("delay", [1.0, 5.0])
def test_agent_stays_when_the_phone_dials_after_the_dispatch(stack, delay):
    ws, http, logname = stack
    at_join, later = asyncio.run(phone_after(ws, http, f"room-{uuid.uuid4().hex[:6]}", delay, stay=10.0))
    tail = "\n".join(
        d["timestamp"][11:23] + " " + d["message"][:150]
        for d in (json.loads(l) for l in open(logname) if l.startswith("{"))
        if d.get("name") in ("opencode-bridge", "livekit.agents") and "worker" not in d["message"]
    )
    assert at_join, "the agent never joined the room\n" + tail
    assert later == at_join, f"the agent left {delay}s-late phone's room: at join {at_join}, 10 s later {later}\n" + tail
