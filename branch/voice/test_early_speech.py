# run: cd branch/voice && env -u YGGDRASIL_SESSION_ID uv run --with pytest pytest -q test_early_speech.py
"""Early-start speech, the agent's half (12-23): each completed sentence of a hands-free voice turn is
forwarded to the phone (`reply_early`) while the rest of the reply is still being written.
  F*  EarlyFilter — only what the stored reply will also hold (no plan, code, quiet, offers; the word cap)
  S*  EarlySender — ordered, one in flight, `done` last, a lost RPC is never fatal
  T*  the real OpenCodeStream against a fake brain that streams SSE: the first sentence reaches the
      sender BEFORE the brain has written the second; none of it in text mode, in an "over and out"
      turn, or with EARLY_SPEECH=0 — and the reply itself reaches the session unchanged either way
"""
import asyncio
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])
os.environ["AGENT_TTS"] = "off"

import early_speech  # noqa: E402
from early_speech import EarlyFilter, EarlySender  # noqa: E402


# ---- F* the filter

def _push(f: EarlyFilter, *sentences):
    return [f.push(s) for s in sentences]


def test_F1_plain_sentences_pass_and_tags_stay_for_the_phone():
    f = EarlyFilter()
    assert _push(f, "All green.", "[proud] Shipped it!") == ["All green.", "[proud] Shipped it!"]


def test_F2_the_feeling_plan_is_never_forwarded_even_when_its_quotes_carry_full_stops():
    f = EarlyFilter()
    out = _push(
        f,
        "All green.",
        "But the deploy failed, so I'll fix it tonight.",
        '<feel>\ncalm\n"But the deploy failed": frustrated\n"I\'ll fix it tonight.',
        '": determined\n</feel>',
    )
    assert out == ["All green.", "But the deploy failed, so I'll fix it tonight.", None, None]


def test_F3_words_before_a_plan_in_one_chunk_still_go():
    f = EarlyFilter()
    assert f.push("Okay then\n\n<feel>\ncalm\n</feel>") == "Okay then"
    assert f.push("Next sentence.") == "Next sentence."  # a closed plan leaves the filter open


def test_F4_an_offer_the_brain_drops_is_not_said_early():
    f = EarlyFilter()
    assert _push(f, "Done.", "If you want more, just ask.", "Let me know.") == ["Done.", None, None]


def test_F5_quiet_and_code_are_not_said():
    f = EarlyFilter()
    assert f.push("(quiet)") is None
    assert _push(f, "Here it is.", "```py\nprint(1)\n```", "That is all.") == ["Here it is.", None, "That is all."]
    g = EarlyFilter()
    assert _push(g, "Look:", "```", "x = 1.", "```", "Done.") == ["Look:", None, None, None, "Done."]
    # a fence that opens in one sentence and closes in a later one hides what is between
    h = EarlyFilter()
    out = _push(h, "Look at this.", "```\nx = 1.", "y = 2.", "```\nThen we are done.")
    assert out == ["Look at this.", None, None, "Then we are done."]


def test_F6_the_word_cap_stops_it_for_good_like_the_brains_cut():
    f = EarlyFilter(cap=6)
    assert _push(f, "One two three.", "Four five six.", "Seven eight.", "Nine.") == ["One two three.", "Four five six.", None, None]


# ---- S* the sender

def _run(coro):
    return asyncio.run(coro)


def test_S1_ordered_one_in_flight_done_last():
    async def go():
        got, flight, peak = [], [0], [0]

        async def send(p):
            flight[0] += 1
            peak[0] = max(peak[0], flight[0])
            await asyncio.sleep(0.02)
            got.append(p)
            flight[0] -= 1

        s = EarlySender(send, turn="t1")
        for t in ("a.", "b.", "c."):
            s.sentence(t)
        s.done()
        s.sentence("late.")  # after done: ignored
        await s.drained()
        return got, peak[0]

    got, peak = _run(go())
    assert [(p["seq"], p["text"], p["done"]) for p in got] == [(1, "a.", False), (2, "b.", False), (3, "c.", False), (4, "", True)]
    assert {p["turn"] for p in got} == {"t1"}
    assert peak == 1


def test_S2_a_turn_that_said_nothing_sends_nothing():
    async def go():
        got = []

        async def send(p):
            got.append(p)

        s = EarlySender(send)
        s.done()
        await s.drained()
        return got

    assert _run(go()) == []


def test_S3_a_lost_rpc_is_not_fatal_and_the_next_still_goes():
    async def go():
        got = []

        async def send(p):
            if p["seq"] == 1:
                raise RuntimeError("timeout")
            got.append(p["seq"])

        s = EarlySender(send)
        s.sentence("a.")
        s.sentence("b.")
        s.done()
        await s.drained()
        return got

    assert _run(go()) == [2, 3]


def test_S4_switch(monkeypatch):
    monkeypatch.delenv("EARLY_SPEECH", raising=False)
    assert not early_speech.enabled()  # off by default until the owner's yes (12-24)
    for off in ("0", "off", "False", "no"):
        monkeypatch.setenv("EARLY_SPEECH", off)
        assert not early_speech.enabled()
    monkeypatch.setenv("EARLY_SPEECH", "1")
    assert early_speech.enabled()


# ---- T* the real stream against a fake brain

SENTENCES = ["First sentence is ready.", "Then a tool runs for a while.", "Last one."]
GAP = 0.6  # the brain takes this long to write each next sentence
POSTED = []


class Brain(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, code, o):
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(o).encode())

    def do_GET(self):
        if self.path.startswith("/tree"):
            return self._json(200, {"root": "x"})
        return self._json(200, [{"id": "ses_x", "title": "x"}])

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        self.rfile.read(n)
        POSTED.append(self.path)
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        for i, s in enumerate(SENTENCES):
            if i:
                time.sleep(GAP)
            self.wfile.write(f'event: message.part.delta\ndata: {json.dumps({"sessionID": "ses_x", "text": s + " "})}\n\n'.encode())
            self.wfile.flush()
        self.wfile.write(b'event: message.completed\ndata: {"info":{"id":"m"}}\n\n')
        self.wfile.flush()


SRV = ThreadingHTTPServer(("127.0.0.1", 0), Brain)
threading.Thread(target=SRV.serve_forever, daemon=True).start()


async def _turn(mode: str, *, written=False, early=True, text="hello there over"):
    from agent import OpenCodeLLM, OpenCodeStream
    from livekit.agents.llm import ChatContext
    from livekit.agents.types import APIConnectOptions

    ctx = ChatContext()
    ctx.add_message(role="user", content=text)
    oc = OpenCodeLLM(f"http://127.0.0.1:{SRV.server_port}", mode_state={"mode": mode})
    oc._session_id = "ses_x"
    oc.written_reply = written
    seen = []  # (seconds after the turn started, payload)
    t0 = time.monotonic()

    async def send(p):
        seen.append((time.monotonic() - t0, p))

    senders = []
    if early:
        def start():
            s = EarlySender(send, turn="T")
            senders.append(s)
            return s

        oc.early_start = start
    said = []
    s = OpenCodeStream(llm=oc, chat_ctx=ctx, tools=[], conn_options=APIConnectOptions(max_retry=0))
    async for c in s:
        said.append((time.monotonic() - t0, c.delta.content))
    for x in senders:
        await x.drained()
    return seen, said


def test_T1_the_first_sentence_reaches_the_phone_before_the_second_is_written():
    seen, said = _run(_turn("free"))
    sentences = [(t, p) for t, p in seen if not p["done"]]
    assert [p["text"] for _, p in sentences] == SENTENCES
    assert [p["seq"] for _, p in seen] == [1, 2, 3, 4] and seen[-1][1]["done"] is True
    # sentence 1 went out long before the brain wrote sentence 2 (GAP later) — not at the end
    assert sentences[0][0] < GAP * 0.7, sentences[0][0]
    assert sentences[1][0] >= GAP * 0.9
    # the session still gets every sentence (the agent's own path is unchanged)
    assert [c.strip() for _, c in said] == SENTENCES


def test_T2_no_early_speech_in_text_mode_a_written_reply_or_with_the_switch_off(monkeypatch):
    seen, said = _run(_turn("text"))
    assert seen == [] and len(said) == 3
    seen, said = _run(_turn("free", written=True))
    assert seen == [] and len(said) == 3
    seen, said = _run(_turn("free", early=False))
    assert seen == [] and len(said) == 3


def test_T3_a_failed_post_still_closes_the_stream_with_done(monkeypatch):
    # the brain is down: nothing was said, so nothing is sent at all
    import agent
    from livekit.agents.llm import ChatContext
    from livekit.agents.types import APIConnectOptions

    async def go():
        ctx = ChatContext()
        ctx.add_message(role="user", content="hello there over")
        oc = agent.OpenCodeLLM("http://127.0.0.1:9", mode_state={"mode": "free"})
        oc._session_id = "ses_x"
        seen = []

        async def send(p):
            seen.append(p)

        oc.early_start = lambda: EarlySender(send)
        oc._modality = True
        out = []
        async for c in agent.OpenCodeStream(llm=oc, chat_ctx=ctx, tools=[], conn_options=APIConnectOptions(max_retry=0)):
            out.append(c.delta.content)
        return seen

    assert _run(go()) == []


def test_T4_a_turn_cut_before_its_end_marks_the_next_one_unsure_until_a_turn_completes():
    """A tap sends the next turn over a streaming one: livekit cancels the stream while the brain goes on with the
    turn (the next queues behind it). The agent must not start the NEXT turn early — its first sentence would reach
    the phone before the cut turn's reply is in the transcript. A turn that completes clears it."""
    from agent import OpenCodeLLM, OpenCodeStream
    from livekit.agents.llm import ChatContext
    from livekit.agents.types import APIConnectOptions

    async def go():
        oc = OpenCodeLLM(f"http://127.0.0.1:{SRV.server_port}", mode_state={"mode": "free"})
        oc._session_id = "ses_x"
        got = []

        async def send(p):
            got.append(p)

        oc.early_start = lambda: EarlySender(send, turn="C")
        assert oc.early_unsure is False

        streams = []

        async def one():
            ctx = ChatContext()
            ctx.add_message(role="user", content="hello there over")
            st = OpenCodeStream(llm=oc, chat_ctx=ctx, tools=[], conn_options=APIConnectOptions(max_retry=0))
            streams.append(st)
            async for _ in st:
                pass

        t = asyncio.ensure_future(one())
        for _ in range(100):  # the first sentence has gone out…
            if got:
                break
            await asyncio.sleep(0.02)
        assert got and got[0]["text"] == SENTENCES[0]
        await streams[0].aclose()  # …and the stream is cut (the tap's next commit: livekit closes the LLM stream)
        try:
            await t
        except BaseException:  # noqa: BLE001
            pass
        cut = oc.early_unsure
        await asyncio.sleep(0.1)
        oc.last_prompt = ""  # a new, different turn
        await one()  # completes normally
        return cut, oc.early_unsure

    cut, after = _run(go())
    assert cut is True
    assert after is False


def test_S4b_the_chip_is_the_yes(monkeypatch):
    """the phone chose "new": early start is on by default; the env var is then only a kill switch"""
    monkeypatch.delenv("EARLY_SPEECH", raising=False)
    assert early_speech.enabled(chosen=True) and not early_speech.enabled()
    for off in ("0", "off", "False", "no"):
        monkeypatch.setenv("EARLY_SPEECH", off)
        assert not early_speech.enabled(chosen=True)
    monkeypatch.setenv("EARLY_SPEECH", "1")
    assert early_speech.enabled(chosen=True) and early_speech.enabled()
