"""Early-start speech (12-23): in hands-free the PHONE speaks the reply, and it used to start only once the
whole reply was written. The agent already receives every completed sentence of the turn it posted (SSE,
OpenCodeLLM.ask_stream) — it forwards them to the phone over the `reply_early` RPC, so the first sentence
is said while the rest is still being written. The phone says what was not yet said when the run ends.

This module is the agent's half and holds no livekit import (tested alone, test_early_speech.py):
  EarlyFilter  which sentences may be forwarded — the same shaping the brain applies to a voice reply
               (sanitize_for_speech in root/src/main.rs): no feeling plan, no fenced code, no "(quiet)",
               no "if you want more — just ask" offers, cut at the brain's word cap
  EarlySender  one ordered stream of RPCs per turn: seq 1.., never two in flight at once, done last
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import uuid
from typing import Awaitable, Callable

log = logging.getLogger("opencode-bridge")

# the brain drops these as offers (root/src/main.rs sanitize_words) — said early they would be said
# once more than the stored reply has them
OFFERS = ("if you want", "if you need", "let me know", "feel free", "hope this", "just ask")
QUIET = re.compile(r"^\s*\(quiet\)\s*$", re.I)


def enabled(chosen: bool = False) -> bool:
    """EARLY_SPEECH (default OFF until the owner's yes, 12-24): `1`/`on`/`true`/`yes` turns early-start speech on;
    anything else keeps today's behaviour verbatim (the reply speaks after the run ends).
    `chosen`: the owner's phone chose the "new" conversation (the A/B chip) — that IS the yes, for that phone: the
    default is then on, and the env var is only a kill switch (`0`/`off`/`false`/`no`)."""
    v = os.environ.get("EARLY_SPEECH", "1" if chosen else "0").strip().lower()
    return v in ("1", "on", "true", "yes") if not chosen else v not in ("0", "off", "false", "no")


def max_words() -> int:
    """The brain's voice word cap (config voice_max_words, 300): the stored reply stops there."""
    try:
        return max(1, int(os.environ.get("EARLY_SPEECH_MAX_WORDS", "300")))
    except ValueError:
        return 300


class EarlyFilter:
    """Sentences in, the words the phone may say out (or None). Stateful over one reply."""

    def __init__(self, cap: int | None = None) -> None:
        self.cap = cap if cap is not None else max_words()
        self.words = 0
        self.capped = False
        self.in_feel = False
        self.in_fence = False

    def push(self, sentence: str) -> str | None:
        if self.capped:
            return None
        s = sentence
        # the feeling plan — `<feel>…</feel>` after the words — is protocol for the phone, never speech.
        # It may span several "sentences" (its quotes carry full stops): all of it is dropped.
        if self.in_feel:
            end = s.lower().find("</feel>")
            if end < 0:
                return None
            self.in_feel = False
            s = s[end + len("</feel>"):]
        else:
            start = s.lower().find("<feel")
            if start >= 0:
                tail = s[start:]
                s = s[:start]
                if "</feel>" not in tail.lower():
                    self.in_feel = True
                else:
                    s = s + tail[tail.lower().find("</feel>") + len("</feel>"):]
        # fenced code is not read (the brain drops it)
        if "```" in s:
            parts = s.split("```")
            kept = []
            for i, p in enumerate(parts):
                if not self.in_fence:
                    kept.append(p)
                if i < len(parts) - 1:
                    self.in_fence = not self.in_fence
            s = " ".join(kept)
        elif self.in_fence:
            return None
        s = s.strip()
        if not s or QUIET.match(s):
            return None
        low = s.lower()
        if any(o in low for o in OFFERS):
            return None
        n = len(s.split())
        if self.words > 0 and self.words + n > self.cap:
            self.capped = True
            return None
        self.words += n
        return s


class EarlySender:
    """The `reply_early` RPCs of ONE turn, in order. `send(payload: dict)` performs one RPC; a failure of
    one (the phone gone, a timeout) is never fatal — the phone says whatever it did not hear when the run
    ends, so a lost sentence only costs the early start of that sentence."""

    def __init__(self, send: Callable[[dict], Awaitable[None]], turn: str | None = None) -> None:
        self.turn = turn or uuid.uuid4().hex[:12]
        self._send = send
        self._q: asyncio.Queue[dict | None] = asyncio.Queue()
        self.seq = 0
        self.sent = 0
        self._closed = False
        self._task = asyncio.ensure_future(self._pump())

    def sentence(self, text: str) -> None:
        if self._closed:
            return
        self.seq += 1
        self._q.put_nowait({"turn": self.turn, "seq": self.seq, "text": text, "done": False})

    def done(self) -> None:
        """No more sentences (the reply is complete, or the stream ended). Sent only when something
        was said before: a turn that never forwarded a sentence tells the phone nothing."""
        if self._closed:
            return
        self._closed = True
        log.info("early speech: turn %s — %d sentence(s) forwarded", self.turn, self.seq)
        if self.seq:
            self.seq += 1
            self._q.put_nowait({"turn": self.turn, "seq": self.seq, "text": "", "done": True})
        self._q.put_nowait(None)

    async def _pump(self) -> None:
        while True:
            item = await self._q.get()
            if item is None:
                return
            try:
                await self._send(item)
                self.sent += 1
            except Exception:  # noqa: BLE001 — see the class doc
                pass

    async def drained(self) -> None:
        await self._task
