"""The turn-taking fixes that hold in every conversation (build brief5b; spec voice-duplex-conversation-spec.md rev 1):

  F1  a fragment cut by a line drop is never sent, never an answer (and never an approval: F4)
  O3  "thanks" / "ok thanks" after a reply (and noise over one) opens no turn
  J1  a single word over a playing reply that is no command and no armed yes/no never pauses it
      ("Oh." "The." "So." "Master." "Um." "嗯。" "哦。" "好的。")
  J2  …and neither does what the recogniser makes of a filler in two or three words ("The same." "The. So."
      "Oh. The. So."), a hyphenated sound ("Ram-Mem."), nor — while the reply is still being made — any of these:
      it opens no turn, and filler never stays in the turn (replay rig 12-24, Mac STT)
This module holds no livekit import: the pure parts, tested alone and through the agent (test_fixes.py).
"""
from __future__ import annotations

import re
from collections import deque

O3_WINDOW_S = 5.0  # a backchannel / thanks this soon after a reply ends opens no turn
THANKS_WORDS = {"thanks", "thank", "you", "merci", "beaucoup", "cheers", "ta"}
_CJK = re.compile(r"[\u4e00-\u9fff]+")
# J2: what the Mac STT writes for a Chinese 嗯 / 哦 clip or a hum (replay c03/c04 logs): function words and fillers
JUNK_WORDS = {"oh", "the", "so", "then", "a", "uh", "um", "umm", "er", "eh", "ah", "huh", "hm", "hmm", "mm", "mmm", "m", "mhm",
              "嗯", "哦", "啊", "呃", "额"}
JUNK_PHRASES = {"the same"}
JUNK_MAX_WORDS = 3


def real_words(text: str) -> int:
    """How many words an utterance has, for J1: spaced words count one each; a run of CJK characters (no spaces
    between words) counts one per two characters, at least one ("嗯" "好的" = 1, "请停一下" = 2)."""
    n = 0
    for tok in re.sub(r"[^\w'\-]+", " ", text.lower()).replace("-", "").split():  # "Ram-Mem." is one sound
        runs = _CJK.findall(tok)
        if not runs:
            n += 1
            continue
        n += sum(max(1, len(r) // 2) for r in runs)
        n += len(_CJK.sub(" ", tok).split())
    return n


def is_junk(text: str) -> bool:
    """J1/J2: one real word, or at most three words that are all filler / function words, or a known rendering of a
    filler ("The same."): what the recogniser makes of a hum, a cough, a click, a short non-English sound."""
    n = real_words(text)
    if n <= 1:
        return True
    if n > JUNK_MAX_WORDS:
        return False
    words = re.sub(r"[^\w' ]+", " ", text.lower()).split()
    if " ".join(words) in JUNK_PHRASES:
        return True
    return bool(words) and all(w in JUNK_WORDS for w in words)


def is_filler(text: str) -> bool:
    """J2 while the reply is still being made (nothing audible): stricter than is_junk — only filler words or a known
    rendering of one, never an arbitrary single word ("Also," "Actually," can start a real turn and must not be lost)."""
    words = re.sub(r"[^\w' ]+", " ", text.lower()).split()
    if not words or len(words) > JUNK_MAX_WORDS:
        return False
    return " ".join(words) in JUNK_PHRASES or all(w in JUNK_WORDS for w in words)


class Line:
    """When the line to the phone cut, and which speech segments the cut made fragments (spec F1).

    A fragment is words the line cut off: a segment the cut fell inside of, a short utterance (≤ 3 words)
    that a cut followed within 2 s, or the continuation that starts right after the line is back when the
    cut interrupted the owner mid-speech (12-23 22:24 "No, I'm speaking" was the cut end of an 11 s turn)."""

    FRAG_WORDS = 3
    TAIL_S = 2.0
    CONT_S = 2.0
    KEEP_S = 120.0

    def __init__(self) -> None:
        self.cuts: list[dict] = []
        self.n = 0

    def cut(self, at: float, mid: bool) -> dict:
        """The line cut at `at` (monotonic); `mid` = the owner was speaking, or a segment was still being recognised."""
        self.n += 1
        c = {"id": self.n, "at": at, "back": None, "mid": bool(mid), "said": False}
        self.cuts = [x for x in self.cuts if at - x["at"] < self.KEEP_S][-4:] + [c]
        return c

    def back(self, at: float) -> dict | None:
        """The line is back: closes the newest cut still open."""
        for c in reversed(self.cuts):
            if c["back"] is None:
                c["back"] = at
                return c
        return None

    def is_open(self) -> bool:
        return any(c["back"] is None for c in self.cuts)

    def classify(self, seg_start: float | None, seg_end: float, nwords: int) -> dict | None:
        """The cut a segment (start, end) of `nwords` words belongs to, or None: it is whole."""
        start = seg_end if seg_start is None else seg_start
        for c in reversed(self.cuts):
            if start <= c["at"] <= seg_end + 0.3:
                return c
            if nwords <= self.FRAG_WORDS and 0 <= c["at"] - seg_end <= self.TAIL_S:
                return c
            if c["mid"] and c["back"] is not None and 0 <= start - c["back"] <= self.CONT_S:
                return c
        return None


class Segments:
    """The speech segments the VAD closed, in order: the batch STT answers each with one final."""

    def __init__(self) -> None:
        self.open_at: float | None = None
        self.closed: deque[tuple[float, float]] = deque(maxlen=16)
        self.history: deque[list] = deque(maxlen=32)  # [start, end | None], every segment, never consumed

    def speaking(self, now: float) -> None:
        if self.open_at is None:
            self.open_at = now
            self.history.append([now, None])

    def listening(self, now: float) -> None:
        if self.open_at is not None:
            self.closed.append((self.open_at, now))
            self.open_at = None
            if self.history:
                self.history[-1][1] = now

    def active_at(self, t: float, slack: float = 0.0) -> bool:
        """The owner was speaking at `t` (or stopped within `slack` s before it)."""
        return any(s <= t and (e is None or t <= e + slack) for s, e in self.history)

    def take(self, now: float) -> tuple[float | None, float]:
        """The segment a final belongs to: the oldest closed one (finals come in order), else the open one."""
        if self.closed:
            return self.closed.popleft()
        if self.open_at is not None:
            return self.open_at, now
        return None, now
