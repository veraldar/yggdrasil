"""user_agent.py — the REACTIVE owner of duplex-accept.py (R6, the reactive half of R5).

A fixed replay cannot judge what the owner does BECAUSE of what he hears: no tick → say "over" again; the line fell → wait, or say it
again; a long silence after "over"; a question → an answer. So a small model plays him. It is given ONLY what a person on the phone
has: the speech the phone plays (the STT of the speaker audio), the cues as sounds ("a soft tick", "two notes going down", "two notes
going up"), what he himself said, and the clock. It never sees the agent's log, the strip, the brain or a score.

This module is pure apart from `LLM` (one HTTP call to a local oMLX on the Mac: $0, no cloud):
  Timeline    what he heard / said, rendered as the lines the model reads
  UserAgent   when to ask the model (an event, or a silence) and what it answered (`{"say": "…"}` or `{"say": null}`)
  parse_say   the model's answer → words or None
  is_tone     a pure tone (a cue) vs speech in a chunk of speaker audio — so a tick is never sent to the STT as a "word"
  ScriptedLLM a deterministic stand-in for the tests (and `--user-agent scripted`)
"""
import json
import math
import re
import time
import urllib.request
from array import array

CUE_TEXT = {"tick": "one soft tick", "line_lost": "two notes going DOWN", "line_back": "two notes going UP"}
CUE_HZ = {"tick": (1100.0,), "line_lost": (784.0, 523.0), "line_back": (523.0, 784.0)}  # lib/tone.ts: the page's own cue tones

PERSONA = """You are a person using a hands-free voice assistant on your phone, walking around. You cannot see the screen: you only HEAR what the phone plays and you talk to it.
How it works:
- You talk; when your turn is finished you say "over". Until then the assistant waits for more.
- When the assistant has RECEIVED your turn, the phone makes one soft tick, normally within 2 seconds of your "over". If no tick comes within about 8 seconds, your "over" did not arrive — your habit then is to say "Over." again at once.
- The assistant then thinks, and answers by voice. A reply can take many seconds to start.
- If the phone's line to the assistant breaks you hear two notes going DOWN; when it is back you hear two notes going UP. The assistant did not hear anything you said while the line was down.
- You can interrupt a reply by saying "stop".
- Only speak when you have a reason. A person waits a little, is not silent forever, and does not repeat himself every second.
- Say as little as you can, like on a phone: ONE short sentence (under 15 words), ending with "over" when it is a message to the assistant. Do not repeat your whole message unless you know the assistant missed it. Do not chat: once the assistant has answered what you wanted, you are done and say nothing.
"""

ANSWER_FORMAT = """Reply with ONE JSON object and nothing else: {"why": "<five words>", "say": "<the exact words you speak now>"} or {"why": "<five words>", "say": null} if you just keep listening."""


def fmt_t(ms):
    return f"{ms / 1000:5.1f}s"


class Timeline:
    """events: {t (ms since the play began), kind: you|heard|cue, text}"""

    def __init__(self):
        import threading
        self.events = []
        self.lock = threading.Lock()  # the hearing thread adds, the owner's loop reads

    def add(self, t, kind, text):
        with self.lock:
            self.events.append({"t": int(t), "kind": kind, "text": text, "n": len(self.events)})
            self.events.sort(key=lambda e: e["t"])

    def snapshot(self):
        with self.lock:
            return list(self.events)

    def render(self, now, keep=24):
        lines = []
        for e in self.snapshot()[-keep:]:
            if e["kind"] == "you":
                lines.append(f"[{fmt_t(e['t'])}] you said: \"{e['text']}\"")
            elif e["kind"] == "heard":
                lines.append(f"[{fmt_t(e['t'])}] the phone says: \"{e['text']}\"")
            else:
                lines.append(f"[{fmt_t(e['t'])}] you hear {CUE_TEXT.get(e['text'], e['text'])}")
        if not lines:
            lines.append("(nothing yet)")
        return "\n".join(lines) + f"\n[{fmt_t(now)}] now"

    def last_t(self):
        return max([e["t"] for e in self.snapshot()] or [0])


def parse_say(raw):
    """the model's answer → the words to speak, or None (= keep listening). Anything that is not clearly words → None."""
    if not raw:
        return None
    m = re.search(r"\{.*\}", raw, re.S)
    if not m:
        return None
    try:
        v = json.loads(m.group(0)).get("say")
    except (ValueError, AttributeError):
        v = None
        mm = re.search(r'"say"\s*:\s*"([^"]*)', m.group(0))
        if mm:
            v = mm.group(1)
    if not isinstance(v, str):
        return None
    v = v.strip()
    if not v or v.lower() in ("null", "none", "nothing"):
        return None
    return v[:240]


class LLM:
    """a local oMLX chat model on the Mac (OpenAI dialect, the host's own provider key file; thinking off: a person does not deliberate)"""

    def __init__(self, base="http://192.168.50.1:8000/v1", model="qwen4-35b-uncensored", key_file="~/.config/yggdrasil/omlx.key", timeout=45):
        import os
        self.base, self.model, self.timeout = base, model, timeout
        self.key = open(os.path.expanduser(key_file)).read().strip()
        self.calls = 0

    def ask(self, system, user):
        body = {"model": self.model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                "max_tokens": 90, "temperature": 0.3, "chat_template_kwargs": {"enable_thinking": False}}
        r = urllib.request.Request(self.base + "/chat/completions", json.dumps(body).encode(),
                                   {"Authorization": "Bearer " + self.key, "Content-Type": "application/json"})
        self.calls += 1
        with urllib.request.urlopen(r, timeout=self.timeout) as resp:
            d = json.loads(resp.read())
        return d["choices"][0]["message"].get("content") or ""


class ScriptedLLM:
    """tests and `--user-agent scripted`: the owner a careful person would be, as rules — no model. Not the scoring base: a smoke of the
    plumbing that never touches the Mac's model."""

    def __init__(self):
        self.calls = 0

    def ask(self, system, user):
        self.calls += 1
        lines = [x for x in user.splitlines() if x.startswith("[")]
        said_over = [x for x in lines if "you said" in x and re.search(r"\bover\b", x, re.I)]
        tick = any("soft tick" in x for x in lines)
        heard = [x for x in lines if "the phone says" in x]
        if heard and heard[-1].rstrip('"').rstrip().endswith("?") and "answered" not in user:
            return '{"say": "Yes. Over."}'
        gap = float(re.search(r"Silence since the last sound: ([\d.]+)", user).group(1)) if re.search(r"Silence since the last sound: ([\d.]+)", user) else 0
        if said_over and not tick and not heard and gap >= 5:
            return '{"say": "Over."}'
        return '{"say": null}'


class UserAgent:
    """when to ask the model: after an event (a short reaction time, then the phone has stopped talking) or in a silence (5 s, then every
    6 s) — never at a fixed clock, so it is cheap (a handful of calls per case) and it reacts like a person."""

    def __init__(self, llm, goal, max_calls=14, react_s=1.0, quiet_s=5.0, again_s=6.0):
        self.llm, self.goal = llm, goal
        self.max_calls, self.react_s, self.quiet_s, self.again_s = max_calls, react_s, quiet_s, again_s
        self.tl = Timeline()
        self.last_ask = 0          # ms of the last decision
        self.n_asked = 0
        self.asks = []             # [{t, why, ms, said}]
        self.seen = 0              # events (by their number) taken in at the last decision
        self.spoke_end = 0         # ms: when he last stopped speaking (a silence is counted from there, not from where he began)
        self.over_end = None       # ms: when he last said "over"

    def note_spoke(self, t1, text):
        self.spoke_end = t1
        if re.search(r"\bover\b", text, re.I):
            self.over_end = t1

    def status(self, now):
        """what he knows without looking at anything: how long since his "over" and whether a tick came, the state of the line by the notes"""
        ev = self.tl.snapshot()
        out = []
        if self.over_end is not None:
            ticks = sum(1 for e in ev if e["kind"] == "cue" and e["text"] == "tick" and e["t"] >= self.over_end - 300)
            out.append(f'You last said "over" {(now - self.over_end) / 1000:.0f} s ago; ticks you have heard since then: {ticks or "none"}.')
        notes = [e["text"] for e in ev if e["kind"] == "cue" and e["text"] in ("line_lost", "line_back")]
        if notes and notes[-1] == "line_lost":
            out.append("You heard the notes go DOWN and none up since: the line is down.")
        elif notes:
            out.append("The last notes you heard were the ones going UP: the line is back (what you said while it was down was not heard).")
        return "\n".join(out)

    def due(self, now, speaking=False, phone_busy_until=0):
        """why to ask the model now (or None). `speaking`: he is talking. `phone_busy_until`: the phone's sound ended at / is going on."""
        if speaking or self.n_asked >= self.max_calls:
            return None
        last_ev = self.tl.last_t()
        fresh = [e for e in self.tl.snapshot() if e["n"] >= self.seen and e["kind"] != "you"]  # his own words are not news to him
        if fresh and now - max(e["t"] for e in fresh) >= self.react_s * 1000 and now >= phone_busy_until + self.react_s * 1000:
            return "event"
        ref = max(last_ev, self.last_ask, self.spoke_end)
        gap = self.quiet_s if self.last_ask <= max(last_ev, self.spoke_end) else self.again_s
        if now - ref >= gap * 1000 and now >= phone_busy_until + 1000:
            return "silence"
        return None

    def decide(self, now, why, silence_s):
        t0 = time.time()
        st = self.status(now)
        user = (f"{self.goal}\n\nWhat has happened so far:\n{self.tl.render(now)}\n\n{st + chr(10) if st else ''}Silence since the last sound: {silence_s:.0f} s.\n"
                f"What do you say or do now?\n{ANSWER_FORMAT}")
        try:
            raw = self.llm.ask(PERSONA, user)
        except Exception as e:  # noqa: BLE001
            raw, err = "", str(e)[:100]
        else:
            err = None
        say = parse_say(raw)
        self.n_asked += 1
        self.last_ask = now
        self.seen = len(self.tl.snapshot())
        self.asks.append({"t": int(now), "why": why, "ms": int((time.time() - t0) * 1000), "say": say, "err": err})
        return say


# ── a pure tone vs speech ───────────────────────────────────────────────────────────────────────────────────
def goertzel_amp(samples, rate, hz):
    """the amplitude of the sine at `hz` in `samples` (int16)"""
    n = len(samples)
    if n == 0:
        return 0.0
    w = 2 * math.pi * hz / rate
    c = 2 * math.cos(w)
    s1 = s2 = 0.0
    for x in samples:
        s = x + c * s1 - s2
        s2, s1 = s1, s
    p = s1 * s1 + s2 * s2 - c * s1 * s2
    return 2 * math.sqrt(max(p, 0.0)) / n


def _window_tone(seg, rate, hz_list, min_share):
    n = len(seg)
    e = sum(x * x for x in seg) / n
    for hz in hz_list:
        a = goertzel_amp(seg, rate, hz)
        if (a * a / 2) / e >= min_share:
            return hz
    return None


def is_tone(samples, rate, hz_list=(523.0, 784.0, 1100.0), min_share=0.6, max_s=0.9, win_s=0.05, min_rms=60):
    """a short chunk of speaker audio that is the cue tones only (one tick, or the two notes): every 50 ms window that carries sound is one
    pure sine of the page's tones → the first Hz, else None. Speech never puts 60% of a window's energy into one narrow line."""
    n, w = len(samples), int(win_s * rate)
    if n == 0 or n > max_s * rate:
        return None
    first, loud = None, 0
    for i in range(0, max(1, n - w + 1), w):
        seg = samples[i:i + w]
        if len(seg) < w // 2:
            break
        if (sum(x * x for x in seg) / len(seg)) < min_rms * min_rms:
            continue
        loud += 1
        hz = _window_tone(seg, rate, hz_list, min_share)
        if hz is None:
            return None
        first = first or hz
    return first if loud else None


def tone_spans(samples, rate, hz_list=(523.0, 784.0, 1100.0), win_s=0.05, min_share=0.25, min_rms=60):
    """cue tones in a recording of the CUE bus (the page's own WebAudio: nothing but the cues): [(t_s, hz)] — consecutive windows of the same
    tone are one. The tick is 60 ms with a fast decay, so its energy is spread: a share of 0.25 of a 50 ms window at one of the three lines
    is a tone here (on a bus that carries only tones)."""
    w = int(win_s * rate)
    out, last = [], None
    for i in range(0, len(samples) - w, w // 2):
        seg = samples[i:i + w]
        e = sum(x * x for x in seg) / w
        if e < min_rms * min_rms:
            last = None
            continue
        shares = [(((goertzel_amp(seg, rate, h) ** 2) / 2) / e, h) for h in hz_list]
        sh, hz = max(shares)
        if sh < min_share:
            last = None
        elif last != hz:
            out.append((round(i / rate, 2), hz))
            last = hz
    return out


def sine(hz, ms, rate=16000, gain=0.05):
    n = int(rate * ms / 1000)
    return array("h", [int(32767 * gain * math.sin(2 * math.pi * hz * i / rate)) for i in range(n)])


def cue_events(diag):
    """the page's own diag lines of its cues → [{t, kind}] (kind: tick | line_lost | line_back); the page logs them as it plays the tone"""
    out = []
    for d in diag:
        m = d.get("msg", "")
        k = ("tick" if "cue: your turn was sent" in m else "line_lost" if "cue: the line dropped" in m
             else "line_back" if "cue: the line is back" in m else None)
        if k:
            out.append({"t": d["t"], "kind": k})
    return sorted(out, key=lambda c: c["t"])
