"""The A/B switch "classic | new" for hands-free (build brief5b; spec voice-duplex-conversation-spec.md rev 1).

The phone says which rules it wants (RPC `conv_mode`, or the participant attribute `conv` when a token
allows it). `classic` is today's behaviour — fixes included (voice/turn_fixes.py: F1 F4 O3 S2 J1 hold in both).
`new` is two things the owner notices in an ordinary conversation, nothing else:
  S3 early start: the reply's first sentence is spoken while the run is still going
  T4 duck: his voice over a playing reply lowers it to 30 % at once; real words (≥ 2, or a command) pause it
An agent that never hears from its phone stays classic (an old app with a new agent behaves as today).
This module holds no livekit import: the pure parts, tested alone and through the agent (test_conv.py).
"""
from __future__ import annotations

import os
import time

MODES = ("classic", "new")
DEFAULT = "classic"  # what a room is until its phone says otherwise — an app from before the chip never says


def default_mode() -> str:
    """CONV_DEFAULT overrides it for the rigs; production keeps DEFAULT (the phone's own default is a constant in lib/conv.ts)."""
    m = os.environ.get("CONV_DEFAULT", DEFAULT).strip().lower()
    return m if m in MODES else DEFAULT


def parse_mode(value) -> str | None:
    m = str(value or "").strip().lower()
    return m if m in MODES else None


class Meter:
    """Per-turn numbers for the owner's A/B comparison (`[voice] conv=… ` lines): over→first sound,
    talk-over→pause, turns opened without a send."""

    def __init__(self) -> None:
        self.over_at = 0.0
        self.talk_over_at = 0.0
        self.opened_at = 0.0
        self.sent = False

    def over(self, now: float) -> None:
        self.over_at = now
        self.sent = True

    def first_sound(self, now: float) -> float | None:
        if not self.over_at:
            return None
        d, self.over_at = now - self.over_at, 0.0
        return d

    def talk_over(self, now: float) -> None:
        self.talk_over_at = now

    def paused(self, now: float) -> float | None:
        if not self.talk_over_at:
            return None
        d, self.talk_over_at = now - self.talk_over_at, 0.0
        return d

    def opened(self, now: float) -> None:
        self.opened_at = now
        self.sent = False

    def closed(self, now: float) -> tuple[bool, float]:
        """(was it sent, how long it was open)"""
        return self.sent, (now - self.opened_at) if self.opened_at else 0.0


def now() -> float:
    return time.monotonic()
