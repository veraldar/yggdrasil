"""The audible cues (E1 tick, E2 line notes) come out of the phone's speaker and go back into its mic: the agent must never
take them for the owner. Each cue opens a short window; a segment of speech that overlaps one and whose words are ≤ 2
(the recogniser's "you." / "Thank you." / "." on a click) is the cue's echo, not a turn. Longer speech is always his.
No livekit import: tested alone and through the agent (test_cues.py)."""
from __future__ import annotations

import time
from collections import deque

LEAD_S = 0.3  # a window starts this much before the cue (the VAD/RPC clocks are not the speaker's)
TAIL_S = 1.2  # …and lasts this long after it: the cue's own tail, the room's, the VAD's endpointing
MAX_WORDS = 2
KEEP_S = 15.0


class CueWindow:
    def __init__(self) -> None:
        self.wins: deque[tuple[float, float]] = deque(maxlen=8)

    def opened(self, at: float | None = None) -> None:
        """A cue was (or is being) played at `at` (monotonic)."""
        t = time.monotonic() if at is None else at
        self.wins.append((t - LEAD_S, t + TAIL_S))

    def hit(self, seg_start: float | None, seg_end: float, nwords: int, now: float | None = None) -> bool:
        """The segment (start, end) of `nwords` words is a cue's echo. `seg_start` None = no segment known: never."""
        if nwords > MAX_WORDS or seg_start is None:
            return False  # no VAD segment (push-to-talk, text) = nothing shows it overlapped a cue: it is his
        n = time.monotonic() if now is None else now
        start = seg_start
        for a, b in self.wins:
            if n - b > KEEP_S:
                continue
            if start <= b and seg_end >= a:
                return True
        return False
