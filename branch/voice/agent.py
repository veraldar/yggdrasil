"""LiveKit voice agent bridging phone audio to a local opencode server."""

import asyncio
import json
import os
import re
import time
import unicodedata
import uuid
from typing import AsyncIterable, Awaitable, Callable

import httpx
import logging
from dotenv import load_dotenv
from livekit import plugins
from livekit.agents import (
    Agent,
    AgentServer,
    AgentSession,
    JobContext,
    cli,
    llm,
)
from livekit.agents.llm import ChatContext, LLMStream
from livekit.agents.utils.audio import silence_frame
from livekit.agents.voice.room_io import RoomOptions
from livekit.plugins import openai, silero

try:  # early-start speech: a copy of agent.py without its sibling file simply has no early speech
    import early_speech
except ImportError:  # pragma: no cover
    early_speech = None  # type: ignore[assignment]

try:  # the fixes of brief5b (F1 / O3 / J1): a copy of agent.py without its sibling file simply has none
    import turn_fixes
except ImportError:  # pragma: no cover
    turn_fixes = None  # type: ignore[assignment]

try:  # E1/E2 cues: the window in which a word or two is the cue's own echo (voice/cue_window.py)
    import cue_window
except ImportError:  # pragma: no cover
    cue_window = None  # type: ignore[assignment]
try:  # the A/B switch "classic | new" (brief5b): a copy of agent.py without its sibling file is classic only
    import conv_ab
except ImportError:  # pragma: no cover
    conv_ab = None  # type: ignore[assignment]

try:  # slice 2 (W3 "send?" card, O4 rest of a talked-over reply): on hold, off unless DUPLEX_SLICE2=1 — voice/slice2.py
    import slice2
except ImportError:  # pragma: no cover
    slice2 = None  # type: ignore[assignment]

load_dotenv()

logger = logging.getLogger("opencode-bridge")

OPENCODE_URL = os.environ.get("OPENCODE_URL", "http://127.0.0.1:4096")


def door_headers() -> dict:
    """The door's secret (root/src/door.rs): the brain takes the send key / voice mark of a turn as
    the owner's only on a call that carries it — a bare local POST with the same fields is a
    script's. Same order as the brain: YGG_DOOR_TOKEN, YGG_DOOR_TOKEN_FILE,
    ~/.config/yggdrasil/door-token. Read on every call (cheap, and the file may not have existed
    when this process started)."""
    tok = os.environ.get("YGG_DOOR_TOKEN", "").strip()
    if not tok:
        path = os.environ.get("YGG_DOOR_TOKEN_FILE") or os.path.join(os.path.expanduser("~"), ".config", "yggdrasil", "door-token")
        try:
            with open(path) as f:
                tok = f.read().strip()
        except OSError:
            tok = ""
    return {"x-ygg-door": tok} if tok else {}
VOICE_MODEL = os.environ.get("VOICE_MODEL", "opencode/ling-3.0-flash-fin-free")
SPEACHES_URL = os.environ.get("SPEACHES_URL", "http://127.0.0.1:8000/v1")
STT_MODEL = os.environ.get("STT_MODEL", "Systran/faster-whisper-small")
# rooms with their own STT: "room=model,room=model" (e.g. "main-sigyn=cohere-2-nano"); every other room: STT_MODEL
STT_MODEL_ROOMS = {k.strip().lower(): v.strip() for k, _, v in
                   (p.partition("=") for p in os.environ.get("STT_MODEL_ROOMS", "").split(",")) if k.strip() and v.strip()}


def stt_model(room: str) -> str:
    return STT_MODEL_ROOMS.get((room or "").lower(), STT_MODEL)


TTS_MODEL = os.environ.get("TTS_MODEL", "speaches-ai/Kokoro-82M-v1.0-ONNX")
TTS_VOICE = os.environ.get("TTS_VOICE", "af_heart")
# the app on loopback (http://127.0.0.1:<port>): its /api/tts/stream is the phone's TTS. Set, the
# phone may ask for a reply's speech over the ROOM (RPC "tts_stream") instead of over https — over
# the trunk that keeps the spoken reply on the encrypted media path (phone ↔ box), off the VPS.
APP_URL = os.environ.get("APP_URL", "").rstrip("/")
INSTRUCTIONS = (
    "You relay the user's spoken words to a coding assistant and speak its answers. "
    "Answers arrive as text from opencode; speak them verbatim unless asked to summarize. "
    "Keep spoken replies concise: code is described, not read character by character."
)

# req 10-02 mode awareness: appended to hands-free commits so opencode's LLM
# knows the reply will be read aloud. Protocol, not content — the phone
# strips `[ctx: …]` from every rendered surface (pwa lib/oc-transcript.ts).
CTX_TAG = (
    "\n\n[ctx: mode=hands-free; the user is talking, the reply will be read "
    "aloud — keep it short, conversational, spoken-style; after the words, plan how the reply "
    "is meant (it may differ from the words, as in sarcasm) in one <feel> block that is never shown or "
    "spoken: its first line is the feeling the reply starts with; then one line per change: words copied "
    "exactly from YOUR reply where the feeling changes, in quotes, then the new feeling, optionally a stance. "
    "A feeling is one of calm, curious, focused, determined, frustrated, proud, happy — never another word; "
    "a stance is sincere (the default), sarcastic or deadpan. For the reply \"All green. But the deploy "
    "failed, so I'll fix it tonight.\" the block is "
    '<feel>\ncalm\n"But the deploy failed": frustrated\n"I\'ll fix it tonight": determined\n</feel>]'
)

# the owner's segment closed, its final not back yet: their turn stays open this long (batch STT 1–4 s)
PENDING_FINAL_S = 6.0
# …longer when the STT is slow: twice the latency last seen (segment end → its final) + 3 s, at most this
# (a slow box measured 8–22 s: a 6 s window let a reply start inside a turn whose final was still coming)
PENDING_FINAL_MAX_S = 25.0
# a keyword commit the LLM was not handed within this long was lost inside livekit: committed again
COMMIT_CONFIRM_S = 3.0
# turn_state (the push that holds a reply while his turn is open) and duck: no answer within this = lost, sent again (seconds, both
# of livekit's limits: left alone, a frozen phone is noticed after 7 s and one that never answers not at all)
TURN_ANSWER_S = 1.5
# every other call to the phone (_ask_phone): SECONDS, livekit's Python unit (4_000 here waited over an hour; the JS side
# counts in ms). The page's handlers answer at once and act after (a switch too); the one that works first (free_state on
# the roots list: the mic) is a call nobody waits for. One that answers only when a page has loaded gets its own number.
PHONE_ANSWER_S = 4.0
TURN_RETRY_S = 0.3
TURN_TRIES = 4
MUTE_SETTLE_S = 0.3  # the mute key: the last audio packets land within this after the phone said so
TAP_OWED_S = 10.0  # a tap's late finals (the commit waits up to 8 s for them) stay the tap's for this long
COMMIT_RETRIES = 2


def _norm_words(text: str) -> str:
    # punctuation → space so "over." / "over!" match
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", text.lower()).strip()


# ---- voice commands (owner 11-13): while a reply plays, a whole utterance that is only a command
# drives the phone's deck exactly like its buttons — it is never part of a message.
VOICE_COMMANDS = {
    _norm_words(w): cmd
    for cmd, words in {
        "stop": ["stop", "stop it", "stop talking", "stop stop", "quiet", "be quiet", "enough", "shut up",
                 "silence", "arrête", "arrête toi", "tais toi"],
        "faster": ["faster", "go faster", "speed up", "quicker", "plus vite", "accélère"],
        "slower": ["slower", "go slower", "slow down", "moins vite", "ralentis"],
        "pause": ["pause", "hold on", "wait"],
        "resume": ["continue", "resume", "go on", "play", "reprends", "continue s'il te plaît"],
        # the phone's capped backlog (MAIN 11-30): "N older replies skipped — say 'catch up'"
        "catchup": ["catch up", "catch me up", "rattrape moi"],
    }.items()
    for w in words
}


# politeness around a command ("okay stop", "faster please") is still just the command
FILLER = {"please", "now", "ok", "okay", "thanks", "merci", "so", "and", "um", "uh"}
# words that end too many ordinary sentences to count as a command at the END of longer speech
AMBIGUOUS = {_norm_words(w) for w in ("quiet", "enough", "silence", "wait", "hold on", "play", "continue", "go on", "catch up")}


def command_of(text: str, speaking: bool = False) -> str | None:
    """The deck command an utterance gives, or None. The whole utterance (polite words aside) is a
    command; while a reply plays it may also END with an unambiguous one — on a real phone the mic
    hears the reply's own echo before the keyword (owner 11-13 r3: "stop" on :8447 did nothing)."""
    words = _norm_words(text).split()
    while words and words[-1] in FILLER:
        words.pop()
    while words and words[0] in FILLER:
        words.pop(0)
    whole = " ".join(words)
    if whole in VOICE_COMMANDS:
        return VOICE_COMMANDS[whole]
    if speaking:
        for k in (3, 2, 1):
            tail = " ".join(words[-k:])
            if len(words) > k and tail in VOICE_COMMANDS and tail not in AMBIGUOUS:
                return VOICE_COMMANDS[tail]
    return None


def strip_commands(text: str) -> str:
    """Drops every sentence of a buffered turn that is only a voice command (the STT may have
    merged an earlier command into the turn buffer)."""
    parts = re.split(r"(?<=[.!?])\s+", text)
    return " ".join(p for p in parts if command_of(p) is None).strip()


# ---- "switch to ‹root›" (root switch by voice, slice 1, spec S1b): a whole utterance ‹verb› ‹name›
# moves the phone's chat to that root's MAIN. The name is matched by sound against home's LIVE root
# list (GET /root); a name that is no root is no command — the words stay ordinary speech.
def _fold(text: str) -> str:
    """lowercase, accents off ("passe à" → "passe a"), every non-letter a space ("thor's" → "thor s")."""
    t = "".join(c for c in unicodedata.normalize("NFKD", text.lower()) if not unicodedata.combining(c))
    return " ".join(re.sub(r"[^a-z0-9一-鿿]+", " ", t).split())


_SWITCH_VERBS_EN = ["switch to", "switch over to", "switch back to", "talk to", "go to", "go back to", "go over to",
                    "back to", "take me to", "take me back to", "bring me to", "bring me back to", "move to",
                    "jump to", "change to", "come back to", "get back to",
                    # owner 12-09 15:39 "Can you switch me to the hub?" (went to loki as text)
                    "switch me to", "switch me back to", "switch me over to", "switch us to", "move me to",
                    "send me to", "send me back to", "put me on", "put me back on", "take us to", "connect me to",
                    "get me to", "get me back to"]
_SWITCH_VERBS_FR = ["passe à", "passe sur", "va sur", "bascule sur", "bascule vers", "parle à", "retour à", "retourne sur", "reviens sur", "reviens à", "ramène moi sur", "ramène moi à",
                    "mets moi sur", "remets moi sur", "envoie moi sur", "connecte moi à", "bascule moi sur", "passe moi sur"]
# "à le" is "au" in French: "passe au lab", "retour au main"
_SWITCH_VERBS_FR += [v[: -len("à")] + "au" for v in _SWITCH_VERBS_FR if v.endswith(" à")]
SWITCH_VERBS = sorted(
    [(tuple(_fold(v).split()), "en") for v in _SWITCH_VERBS_EN] + [(tuple(_fold(v).split()), "fr") for v in _SWITCH_VERBS_FR],
    key=lambda vl: -len(vl[0]),
)
# whole utterances that mean the home root without a verb + name (spec rule 6: "back" is home)
SWITCH_HOME_PHRASES = {_fold(p) for p in ("switch back", "switch back home", "go home", "go back home", "take me home", "take me back home", "back home")}
_ARTICLES = {"en": {"the", "my", "our"}, "fr": {"le", "la", "l", "les", "mon", "ma", "notre"}}
# a polite or wanting opening before the verb ("can you switch to loki", owner 12-09 05:46) — the rest must
# still be a whole ‹verb› ‹name› command
_SWITCH_OPENERS = [tuple(_fold(o).split()) for o in (
    "can you", "could you", "would you", "will you", "can we", "could we", "let's", "lets", "let us", "i want to",
    "i'd like to", "i would like to", "i wanna", "now", "please", "peux tu", "tu peux", "est ce que tu peux",
    "pourrais tu", "on", "je veux")]
_SWITCH_OPENERS.sort(key=lambda o: -len(o))
# words after a name that only say what kind of place it is: "the main home", "thor's main session",
# "the lab root", "my home computer" — dropped before the name is resolved (an exact root name wins first)
_PLACE_WORDS = {"root", "session", "conversation", "chat", "one", "computer", "machine", "page", "screen", "brain",
                "server", "racine", "ordi", "ordinateur"}
# sound-alikes, keyed by the root's NAME: used only when that name is in the live list (spec S1b)
SWITCH_ALIASES = {
    "thor": ["tour", "tor", "four"],
    "loki": ["low key", "lucky"],
    "omarchy-lab": ["lab"],
    "debian-box": ["debian"],
}
# always the home root, whatever its name and whatever room the phone is in (spec rule 6)
HOME_ALIASES = {"main", "home", "back", "maison"}
_NUM_WORDS = {"0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five", "6": "six", "7": "seven", "8": "eight", "9": "nine"}
SWITCH_FILLER = {_fold(w) for w in FILLER} | {"euh", "hmm", "hey", "alright", "bon", "alors", "oh", "well"}


def _strip_edges(words: list[str], filler: set[str]) -> list[str]:
    """Polite words at both ends and a radio "over" (or "over and out") at the end go."""
    words = list(words)
    while True:
        n = len(words)
        if words[-3:] == ["over", "and", "out"]:
            words = words[:-3]
        while words and (words[-1] in filler or words[-1] == "over"):
            words.pop()
        while words and words[0] in filler:
            words.pop(0)
        if len(words) == n:
            return words


def parse_switch(text: str) -> tuple[str, str] | None:
    """(the spoken name, lang) when the whole utterance has the form ‹verb› ‹name›, else None.
    The name is not resolved here (match_root does that against the live list)."""
    # one STT final holding the command more than once — "Can you switch to Loki? Switch to Loki." (owner
    # 12-09 05:45) or "Switch to the main home. Switch to the main home. Switch to home." (05:47, the owner
    # repeating and rewording it when nothing moved): every sentence a switch command = the LAST one (a
    # correction wins); any other sentence among them = no command (it is speech that mentions a switch)
    parts = [p for p in re.split(r"[.?!]+", text) if _strip_edges(_fold(p).split(), SWITCH_FILLER)]
    if len(parts) > 1:
        each = [parse_switch(p) for p in parts]
        return each[-1] if all(each) else None
    words = _strip_edges(_fold(parts[0] if parts else text).split(), SWITCH_FILLER)
    stripped = True
    while stripped:
        stripped = False
        for o in _SWITCH_OPENERS:
            if len(words) > len(o) and tuple(words[: len(o)]) == o:
                words = _strip_edges(words[len(o) :], SWITCH_FILLER)
                stripped = True
                break
    if " ".join(words) in SWITCH_HOME_PHRASES:
        return "home", "en"
    for verb, lang in SWITCH_VERBS:
        if tuple(words[: len(verb)]) != verb:
            continue
        rest = words[len(verb) :]
        while rest and rest[0] in _ARTICLES[lang]:
            rest = rest[1:]
        if 1 <= len(rest) <= 4:
            return " ".join(_NUM_WORDS.get(w, w) for w in rest), lang
        return None
    return None


def switch_tool_root(part) -> str | None:
    """The root MAIN's `switch_root` tool asked for, from one `message.part.updated` part — only a
    completed call the brain answered as a SPOKEN turn (metadata.spoken; a typed turn moves nothing)."""
    if not isinstance(part, dict) or part.get("type") != "tool" or part.get("tool") != "switch_root":
        return None
    state = part.get("state") or {}
    meta = state.get("metadata") or {}
    if state.get("status") != "completed" or meta.get("spoken") is not True:
        return None
    root = meta.get("switch_root") or (state.get("input") or {}).get("root")
    return root.strip() if isinstance(root, str) and root.strip() else None


def _lev(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _phon(s: str) -> str:
    """A small sound key: th=t, ph=f, c/ck/ch/q=k, v=f, w=u, y=i; vowels and h after the first
    letter dropped, doubles collapsed. "tour"/"thor" → "tr", "omarki"/"omarchy" → "Amrk"."""
    s = re.sub(r"[^a-z]", "", s)
    for a, b in (("th", "t"), ("ph", "f"), ("ck", "k"), ("sch", "sk"), ("sh", "s"), ("ch", "k"), ("qu", "k"),
                 ("c", "k"), ("q", "k"), ("x", "ks"), ("z", "s"), ("v", "f"), ("w", "u"), ("y", "i")):
        s = s.replace(a, b)
    if not s:
        return ""
    key = ("A" if s[0] in "aeiou" else s[0]) + re.sub(r"[aeiouh]", "", s[1:])
    return re.sub(r"(.)\1+", r"\1", key)


def _close(spoken: str, name: str) -> bool:
    """Conservative sound match of a spoken name on a live root name (no table entry)."""
    s, t = spoken.replace(" ", ""), _fold(name).replace(" ", "")
    if len(s) < 3 or not t:
        return False
    d, same = _lev(s, t), _phon(s) == _phon(t)
    if len(t) <= 4:  # a short name: one letter off, and it sounds the same
        return d <= 1 and same
    return d <= 1 or (same and d <= len(t) // 2)


def _nearest(spoken: str, names: list[str]) -> str | None:
    """The last resort of a switch command whose name matched nothing: the ONE live name nearest to
    what the STT wrote, when it is near in letters and in sound. "Omachi" → omarchy (owner 12-23
    21:1x, 3 of 4 switches lost: letters 2 off, sound key 1 off). Names of 5+ letters only (short
    names stay with `_close`), and a tie is no guess."""
    s = spoken.replace(" ", "")
    if len(s) < 4:
        return None
    ps = _phon(s)
    scored = []
    for n in names:
        t = _fold(n).replace(" ", "")
        if len(t) < 5:
            continue
        d = _lev(s, t)
        if d <= max(2, len(t) // 3) and _lev(ps, _phon(t)) <= 1:
            scored.append((d, n))
    scored.sort()
    if not scored or (len(scored) > 1 and scored[1][0] == scored[0][0]):
        return None
    return scored[0][1]


def match_root(spoken: str, home: str | None, roots: list[str]) -> str | None:
    """The canonical root name a spoken name means, or None. `home`: home's name (GET /root `name`),
    `roots`: the joined roots' names (`roots[].name`). Exact name (a hyphen said as a space) first,
    then "main/home/back" = home, then the sound-alike table (only for live names), then a
    conservative sound match when exactly one live name is close."""
    key = " ".join(_fold(spoken).split())
    if not key:
        return None
    names = ([home] if home else []) + [n for n in roots if n and n != home]

    def one(k: str, aliases: bool) -> str | None:
        flat = k.replace(" ", "")
        for n in names:
            if _fold(n) == k or _fold(n).replace(" ", "") == flat:
                return n
        if aliases:
            if home and k in HOME_ALIASES:
                return home
            hits = {n for n in names if n != home and k in SWITCH_ALIASES.get(n, ())}
            if len(hits) == 1:
                return hits.pop()
        close = [n for n in names if _close(k, n)]
        if len(close) == 1:
            return close[0]
        return _nearest(k, names) if not close else None

    hit = one(key, True)
    if hit is not None:
        return hit
    # "the main home", "main session", "thor's main", "the lab root", "loki's": the place words go
    w = [x for x in key.split() if x not in _ARTICLES["en"] and x not in _ARTICLES["fr"]]
    while len(w) >= 2 and w[-1] in _PLACE_WORDS:
        w = w[:-1]
    if w and home and all(x in HOME_ALIASES or x == _fold(home) for x in w):
        return home  # every word left says home: "main home", "home main", "main omarchy" (spec rule 6)
    if home and any(x in HOME_ALIASES for x in w):
        # "the main O'Marchi" (owner 12-09 15:45, the STT's spelling of omarchy): the home words off,
        # what is left still sounds like home
        rest = [x for x in w if x not in HOME_ALIASES]
        if rest and one(" ".join(rest), False) == home:
            return home
    if len(w) >= 2 and w[-1] == "main":  # "thor's main", "the lab main": the root, not home's MAIN
        w = w[:-1]
    if len(w) >= 2 and w[-1] == "s":  # "thor's" → "thor s"
        w = w[:-1]
    return one(" ".join(w), True) if w and " ".join(w) != key else None


# ---- a backchannel over a playing reply (owner 12-23 21:23:43 "Yeah." paused the reply until ▶): the
# whole utterance is only an acknowledgement — the reply goes on, nothing opens his turn, nothing is
# sent. "wait", "no", "stop" are not in it (a command or a real turn).
BACKCHANNEL_CORE = {"yeah", "yes", "yep", "yup", "ya", "ok", "okay", "k", "mhm", "mm", "mmm", "hmm", "hm", "mmhmm",
                    "uh", "huh", "uhhuh", "right", "sure", "alright", "cool", "nice", "great", "good", "perfect",
                    "exactly", "true", "indeed", "interesting", "wow", "gotcha", "oui", "ouais", "voila", "daccord"}
BACKCHANNEL_PHRASES = {"got it", "i see", "all right", "uh huh", "mm hmm", "d accord", "makes sense", "fair enough",
                       "that s right", "c est vrai", "je vois"}
BACKCHANNEL_FILLERS = {"oh", "ah", "very", "so", "really", "that", "s", "yes", "okay", "ok", "and", "c", "est", "tres"}


def is_backchannel(text: str) -> bool:
    """A whole utterance that only acknowledges ("Yeah.", "Mm-hmm.", "Very cool.", "OK, got it."), ≤ 4 words."""
    k = _fold(text)
    if not k:
        return False
    for ph in BACKCHANNEL_PHRASES:
        k = re.sub(rf"\b{ph}\b", " _bc_ ", k)
    w = k.split()
    if not w or len(w) > 4:
        return False
    core = [x for x in w if x == "_bc_" or x in BACKCHANNEL_CORE]
    return bool(core) and all(x == "_bc_" or x in BACKCHANNEL_CORE or x in BACKCHANNEL_FILLERS for x in w)


def is_thanks(text: str) -> bool:
    """O3: "thanks", "ok thanks", "thank you", "merci" — a whole utterance of ≤ 4 words that closes a reply
    politely. Not a question, not a request: after a reply it opens no turn."""
    k = _fold(text)
    w = k.split()
    if not w or len(w) > 4:
        return False
    allowed = BACKCHANNEL_CORE | BACKCHANNEL_FILLERS | (turn_fixes.THANKS_WORDS if turn_fixes else set())
    return any(x in ("thanks", "thank", "merci") for x in w) and all(x in allowed for x in w)


# ---- yes / no to a question the phone just said (contract C2 expect_yes): one WHOLE utterance
YES_WORDS = {"en": ["yes", "yeah", "yep", "yup", "sure", "okay", "ok", "please do", "yes please"], "fr": ["oui", "ouais", "d'accord"]}
NO_WORDS = {"en": ["no", "nope", "not now", "no thanks"], "fr": ["non"]}
_YES_NO = {_fold(w): (yes, lang) for yes, table in ((True, YES_WORDS), (False, NO_WORDS)) for lang, ws in table.items() for w in ws}
# the single words, as strip_echo tokenizes them: a yes inside the reply's echo is the person's
YES_NO_TOKENS = {w for table in (YES_WORDS, NO_WORDS) for ws in table.values() for w in ws if " " not in w}


def yes_no_of(text: str) -> tuple[bool, str] | None:
    """(is_yes, lang) when the whole utterance is a yes or a no ("okay", "yes please", "non merci",
    "yes, over"), else None."""
    words = _fold(text).split()
    while words and words[-1] == "over":
        words.pop()
    for ws in (words, _strip_edges(words, SWITCH_FILLER)):
        if not ws:
            continue
        if len(set(ws)) == 1 and len(ws) > 1:  # "yes yes", "non non"
            ws = ws[:1]
        hit = _YES_NO.get(" ".join(ws))
        if hit is not None:
            return hit
    return None


_FR_WORDS = {"je", "tu", "il", "elle", "nous", "vous", "est", "et", "le", "la", "les", "des", "du", "un", "une", "pas",
             "que", "qui", "pour", "avec", "sur", "dans", "ce", "c", "ca", "mais", "oui", "non", "merci", "moi", "toi",
             "mon", "ma", "mes", "quoi", "fais", "peux", "veux", "au", "aux", "j", "d", "qu", "n", "s", "y", "en"}
_EN_WORDS = {"the", "a", "is", "and", "to", "you", "i", "it", "of", "what", "that", "this", "for", "with", "on", "in",
             "can", "do", "please", "my", "me", "are", "we", "how", "be", "have", "there", "about", "yes", "no"}


def guess_lang(text: str) -> str:
    """"fr" when the words look French (more French than English function words), else "en"."""
    words = _fold(text).split()
    fr = sum(w in _FR_WORDS for w in words)
    en = sum(w in _EN_WORDS for w in words)
    return "fr" if fr > en else "en"


class RootList:
    """Home's live root list (`GET {OPENCODE_URL}/root`): its own `name` and `roots[].name` with
    `roots[].reachable`. Kept TTL_S; fetched again when stale, and once more when a spoken name is
    not in it (a root that just joined). One fetch at a time, bounded by TIMEOUT_S in total; a
    failed fetch keeps the last list."""

    TTL_S = 10.0
    TIMEOUT_S = 1.0

    def __init__(self, base_url: str) -> None:
        self._base = base_url.rstrip("/")
        self.home: str | None = None
        self.roots: dict[str, bool] = {}  # name → reachable
        self.at = 0.0  # monotonic time of the last good fetch (0 = never)
        self.fetches = 0
        self._inflight: asyncio.Future | None = None

    def fresh(self) -> bool:
        return self.at > 0 and time.monotonic() - self.at <= self.TTL_S

    async def _fetch(self) -> bool:
        self.fetches += 1
        try:
            async def get() -> dict:
                async with httpx.AsyncClient(timeout=self.TIMEOUT_S, headers=door_headers()) as c:
                    r = await c.get(f"{self._base}/root")
                    r.raise_for_status()
                    return r.json()

            d = await asyncio.wait_for(get(), self.TIMEOUT_S)
            home = str(d.get("name") or "") or None
            roots = {
                str(x["name"]): bool(x.get("reachable"))
                for x in (d.get("roots") or [])
                if isinstance(x, dict) and x.get("name")
            }
        except Exception as e:  # noqa: BLE001 — the brain restarting, a slow moment: the last list stays
            why = (str(e).splitlines() or [""])[0][:120] or type(e).__name__
            logger.warning("root list: GET /root failed (%s) — keeping the last list (%d roots)", why, len(self.roots))
            return False
        self.home, self.roots, self.at = home, roots, time.monotonic()
        return True

    async def refresh(self) -> bool:
        if self._inflight is None or self._inflight.done():
            self._inflight = asyncio.ensure_future(self._fetch())
        return await asyncio.shield(self._inflight)

    def entry(self, name: str, lang: str) -> dict:
        """C1's fields for a root: home flag, reachable (home: always)."""
        home = name == self.home
        return {"root": name, "home": home, "reachable": True if home else self.roots.get(name, False), "lang": lang}

    def match(self, text: str) -> dict | None:
        """From the list as it is now (no fetch): the root a switch utterance names, or None."""
        cand = parse_switch(text)
        if cand is None:
            return None
        name = match_root(cand[0], self.home, list(self.roots))
        return self.entry(name, cand[1]) if name else None

    async def resolve(self, text: str) -> dict | None:
        """The C1 fields of the root a switch utterance names, or None (no switch form, or no live
        root sounds like it). Stale list → fetched first; a miss on a list it did not just fetch →
        fetched once more."""
        if parse_switch(text) is None:
            return None
        tried = False
        if not self.fresh():
            await self.refresh()
            tried = True
        hit = self.match(text)
        if hit is None and not tried:
            await self.refresh()
            hit = self.match(text)
        return hit


# ---- the phone's own voice (voice-fixes 11-14): while the deck speaks, the mic hears the reply
# through the speaker. A phone's echo canceller removes most of it; what it leaves (or all of it,
# when it fails: speakerphone, a cheap device) reaches the STT mixed with the person's words —
# one long segment, the reply's sentences around a barge-in. The phone tells the agent the text it
# is speaking (deck_state), and every run of words that also runs in that text is its echo.
ECHO_RUN = 3  # words in a row that must match the reply to count as its echo
ECHO_TAIL_S = 0.5  # speech that began this soon after the reply stopped still carries its tail


def _tok(w: str) -> str:
    return re.sub(r"[^a-z0-9\u4e00-\u9fff']+", "", w.lower())


def strip_echo(heard: str, spoken: str) -> str:
    """`heard` without the reply's echo: every run of >= ECHO_RUN words that also runs in `spoken`
    goes, and a single odd word inside the echo (the STT's own variant of a reply word) with it —
    never "over" or a command word: those are the person's. The person's words keep their order."""
    raw = heard.split()
    toks = [_tok(w) for w in raw]
    ref = [t for t in (_tok(w) for w in spoken.split()) if t]
    if len(ref) < ECHO_RUN or len(toks) < ECHO_RUN:
        return heard
    grams = {tuple(ref[i : i + ECHO_RUN]) for i in range(len(ref) - ECHO_RUN + 1)}
    idx = [i for i, t in enumerate(toks) if t]  # punctuation-only pieces ride along
    echo = [False] * len(raw)
    for k in range(len(idx) - ECHO_RUN + 1):
        if tuple(toks[idx[k + j]] for j in range(ECHO_RUN)) in grams:
            for j in range(ECHO_RUN):
                echo[idx[k + j]] = True
    keep_words = {"over", "out"} | {w for k in VOICE_COMMANDS for w in k.split()} | YES_NO_TOKENS
    for k in range(1, len(idx) - 1):
        i = idx[k]
        if not echo[i] and echo[idx[k - 1]] and echo[idx[k + 1]] and toks[i] not in keep_words:
            echo[i] = True
    out = [w for i, w in enumerate(raw) if not echo[i] and toks[i]]
    return " ".join(out).strip()


# whisper-small hallucinates on silence/room tone — these strings as an ENTIRE
# turn are noise, not speech (seen live: "you" and "呃" committed after a
# quiet stretch). Matched lowercase, punctuation stripped.
_SILENCE_HALLUCINATIONS = {
    "you",
    "bye",
    "uh",
    "um",
    "hmm",
    "mm",
    "mhm",
    "mm-hmm",
    "uh-huh",
    "uh huh",
    "thank you",
    "thanks for watching",
    "呃",
    "嗯",
    "啊",
}


class Presence:
    """Is the person in the room? By connection (sid), and by what they just did: a call from the
    phone in the last seconds (a hold, a commit, the deck) is a person here, whatever the lists say."""

    ALIVE_S = 8.0

    def __init__(self, sids: set[str] | None = None) -> None:
        self.sids: set[str] = set(sids or ())
        self.touched = time.monotonic() if self.sids else 0.0

    def joined(self, sid: str) -> None:
        self.sids.add(sid)
        self.touch()

    def left(self, sid: str) -> None:
        self.sids.discard(sid)

    def touch(self) -> None:
        self.touched = time.monotonic()

    def here(self, by_name: bool = False) -> bool:
        return bool(self.sids) or by_name or (self.touched > 0 and time.monotonic() - self.touched < self.ALIVE_S)


WAITING_ATTR = "bifrost.waiting"  # a job that waits for the room
SERVING_ATTR = "bifrost.serving"  # the job that has the room (the phone sends its calls to it)
DRAINING_ATTR = "bifrost.draining"  # …and its person is away: it leaves unless they come back


def sibling_verdict(me: str, others: list[tuple[str, bool, bool, bool]]) -> str:
    """One agent per room, never none. `others`: the other agents in the room as (identity,
    waits, serves, drains).
    - one serves and its person is there: "leave" at once (a job dispatched by a page load or a
      second hold is a duplicate — it used to stay 20 s, run its own speech-to-text, and take the
      phone's calls it could not answer);
    - one serves but drains, or says nothing yet (starting, or an older agent): "wait";
    - only waiting ones left, or none: "take" when this identity sorts first, else "leave"."""
    if any(serves and not drains for _, _, serves, drains in others):
        return "leave"
    if any(not waits for _, waits, _, _ in others):
        return "wait"
    return "take" if all(me < ident for ident, _, _, _ in others) else "leave"


def _is_noise_turn(text: str) -> bool:
    # punctuation → space (so "uh-huh" == "uh huh"), keep letters + CJK
    norm = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", text.lower()).strip()
    return len(norm) < 2 or norm in _SILENCE_HALLUCINATIONS


class OpenCodeLLM(llm.LLM):
    """Bridges LiveKit chat to opencode's REST server (one session per room).

    Room name = slug of the session name; the opencode session with a matching
    title is reused, or created on first use.
    """

    def __init__(self, base_url: str, room_key: str = "voice", mode_state: dict | None = None) -> None:
        super().__init__()
        self._base = base_url.rstrip("/")
        self._room_key = room_key.lower()
        self._session_id: str | None = None
        # current interaction mode, published by the phone as participant
        # metadata ('text' | 'free') — req 10-02 mode awareness: hands-free
        # commits carry a spoken-style context tag for opencode's LLM
        self.mode_state = mode_state or {"mode": "text"}
        # last full (cumulative) voice prompt posted for this room — hands-free
        # VAD re-commits turns as A, A+B, A+B+C… while the previous reply is
        # still playing; only the delta may reach opencode (see _run)
        self.last_prompt = ""
        # the stored turn `last_prompt` came from, and when it was sent (see OpenCodeStream._run)
        self.last_item: str | None = None
        self.last_sent_at = 0.0
        # the keyword commit's own words (voice-fixes 11-14): the session's user-turn buffer also
        # holds what the agent dropped (the reply's echo, speech over a reply), so a keyword commit
        # hands its curated text here and that — not the buffer — is what reaches opencode
        self.curated: str | None = None
        self.written_reply = False
        # how many times the session handed a turn to this LLM (OpenCodeStream._run entered): a
        # keyword commit that leaves it unchanged was lost inside livekit (see _confirm_commit)
        self.runs = 0
        self.active = 0  # turns being run right now (OpenCodeStream._run entered, not yet left)
        # root switch (slice 1): set by the entrypoint. `held_turn(text)` sees a held or tapped
        # turn's words before they go to the brain and answers True when it acted on them itself
        # (a switch command, an armed yes/no): nothing is posted. `on_refused(e, text)` hears a
        # turn the brain refused with a code (C4: `root_unreachable`, nothing sent).
        self.held_turn: Callable[[str], Awaitable[bool]] | None = None
        self.on_refused: Callable[["OpenCodeLLM.Delivered", str], None] | None = None
        # MAIN decided to switch the phone (its `switch_root` tool, owner 12-09: "you should assess
        # the text and decide to use the tool"): the root name it asked for → the phone (C1)
        self.on_switch_tool: Callable[[str], None] | None = None
        # early-start speech (12-23, early_speech.py): set by the entrypoint — opens the `reply_early`
        # stream of ONE hands-free voice turn (the phone says each completed sentence while the rest
        # is still being written). None = the phone hears the reply when it is whole, as before.
        self.early_start: Callable[[], "early_speech.EarlySender | None"] | None = None
        self.early_unsure = False  # the last early-capable turn was cut before its end (see _early_tee)

    @staticmethod
    def _slugify(title: str) -> str:
        import re
        return (
            re.sub(r"[^a-z0-9_-]", "", (title or "").lower().strip().replace(" ", "-"))[:60]
            or "session"
        )

    async def _ensure_session(self) -> str:
        if self._session_id is None:
            # the door on reads too: without it an incognito root's sessions are not in the answer
            async with httpx.AsyncClient(headers=door_headers()) as c:
                r = await c.get(f"{self._base}/session")
                r.raise_for_status()
                for s in r.json():
                    if self._slugify(s.get("title") or "") == self._room_key or s.get("id") == self._room_key:
                        self._session_id = s["id"]
                        break
                else:
                    r = await c.post(
                        f"{self._base}/session",
                        json={"title": self._room_key},
                    )
                    r.raise_for_status()
                    self._session_id = r.json()["id"]
                # seed the session model ONCE (only when unset): ask() no
                # longer sends a model per turn (that clobbered the session's
                # model ref, think level included), so the seed makes voice
                # sessions start on VOICE_MODEL while a settings-page switch
                # stays authoritative afterwards
                s = (await c.get(f"{self._base}/session/{self._session_id}")).json()
                if not s.get("model"):
                    provider_id, model_id = VOICE_MODEL.split("/", 1)
                    r = await c.post(
                        f"{self._base}/api/session/{self._session_id}/model",
                        json={"model": {"id": model_id, "providerID": provider_id}},
                    )
                    r.raise_for_status()
            logger.info(f"opencode session for room {self._room_key!r}: {self._session_id}")
        return self._session_id

    async def speaks_modality(self) -> bool:
        """A root (yggdrasil root-coord: it serves /tree) takes `modality: "voice"` and adds its
        own hidden voice note to the turn — no `[ctx: …]` text in what the user sees."""
        if getattr(self, "_modality", None) is None:
            try:
                async with httpx.AsyncClient(timeout=5, headers=door_headers()) as c:
                    self._modality = (await c.get(f"{self._base}/tree")).status_code == 200
            except Exception:  # noqa: BLE001 — no answer right now (the root restarting): this
                # turn goes without, and the next one asks again (an answer is remembered, a
                # silence never is — else one slow moment made every later turn unspoken)
                return False
        return self._modality

    @staticmethod
    def _body(text: str, voice: bool) -> dict:
        # every turn sent from here is the owner's own speech: it carries the door's send key, the
        # mark the app's typed sends carry (meta.key) — also when it is no voice turn: an "over and
        # out" turn answered in writing, or a turn the /tree probe could not ask about. Without a
        # mark the brain and the app take a post for a script's, never the owner's (12-08 17:31:
        # a bare post is not "(you)", lib/owner-turn.ts). One key per POST: it is never sent twice.
        body: dict = {"parts": [{"type": "text", "text": text}], "meta": {"key": uuid.uuid4().hex}}
        if voice:
            body["modality"] = "voice"
        return body

    async def ask(self, text: str, voice: bool = False) -> str:
        sid = await self._ensure_session()
        async with httpx.AsyncClient(timeout=300) as c:
            # no `model` in the body on purpose: sending one would clobber the
            # session's model every turn (opencode replaces the whole model
            # ref, think level included). Omitted → the runner uses the
            # session's current model: VOICE_MODEL seeds it once at session
            # creation (below), and a settings-page switch replaces it.
            r = await c.post(
                f"{self._base}/session/{sid}/message",
                json=self._body(text, voice),
                headers=door_headers(),
            )
            try:
                r.raise_for_status()
            except httpx.HTTPStatusError as e:
                refused = self._refusal(r, e)
                if refused.code:  # a refusal with a code (C4) is told by its code; others as before
                    raise refused from e
                raise
            data = r.json()
        parts = data.get("parts") or []
        return "\n".join(
            p.get("text", "") for p in parts if p.get("type") == "text"
        ).strip() or "(opencode returned no text)"

    def chat(
        self,
        *,
        chat_ctx: ChatContext,
        tools=None,
        conn_options=None,
        **kwargs,
    ) -> LLMStream:
        return OpenCodeStream(
            llm=self, chat_ctx=chat_ctx, tools=tools, conn_options=conn_options
        )

    class Delivered(Exception):
        """The brain answered the POST: the turn is there. Sending it again would run it twice
        (a session on another root, a link that dropped mid-answer). A refusal carries the brain's
        JSON `code` / `sent` / `root` (C4: `{"code":"root_unreachable","sent":false,"root":"thor"}`)."""

        def __init__(self, why: str = "", code: str | None = None, sent: bool | None = None, root: str | None = None) -> None:
            super().__init__(why)
            self.code, self.sent, self.root = code, sent, root

    @staticmethod
    def _refusal(r: httpx.Response, e: Exception) -> "OpenCodeLLM.Delivered":
        """The brain's refusal (an HTTP error status) as Delivered, its JSON fields carried."""
        try:
            d = r.json()
        except ValueError:
            d = None
        if not isinstance(d, dict):
            return OpenCodeLLM.Delivered(str(e)[:200])
        code = d.get("code") if isinstance(d.get("code"), str) else None
        sent = d.get("sent") if isinstance(d.get("sent"), bool) else None
        root = d.get("root") if isinstance(d.get("root"), str) else None
        return OpenCodeLLM.Delivered(str(d.get("error") or e)[:200], code=code, sent=sent, root=root)

    async def ask_stream(self, text: str, voice: bool = False) -> AsyncIterable[str]:
        """Streaming first-sound (reviewer fix 3): consume yggdrasil's SSE reply
        and yield each COMPLETED sentence as it arrives, so the TTS speaks the
        first sentence seconds before the run completes. Raises on upstream
        failure only if nothing was yielded yet."""
        sid = await self._ensure_session()
        try:
            async for sentence in self._stream(sid, text, voice):
                yield sentence
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise  # the brain was never reached: sending it again is the first time
        except OpenCodeLLM.Delivered:
            raise
        except Exception as e:  # noqa: BLE001
            # it may have reached the brain (a timeout waiting for the answer, a cut line):
            # never send it a second time
            why = "no answer in time; it may still be working" if isinstance(e, httpx.TimeoutException) else (str(e)[:200] or "the line was cut")
            raise OpenCodeLLM.Delivered(why) from e

    async def _stream(self, sid: str, text: str, voice: bool) -> AsyncIterable[str]:
        async with httpx.AsyncClient(timeout=300) as c:
            async with c.stream(
                "POST",
                f"{self._base}/session/{sid}/message",
                json=self._body(text, voice),
                headers={"Accept": "text/event-stream", **door_headers()},
            ) as r:
                try:
                    r.raise_for_status()
                except httpx.HTTPStatusError as e:
                    # the brain answered (a refusal, or "no answer from <root>"): never send it again
                    await r.aread()
                    raise OpenCodeLLM._refusal(r, e) from e
                try:
                    async for sentence in self._sse_lines(r):
                        yield sentence
                except Exception as e:  # noqa: BLE001
                    raise OpenCodeLLM.Delivered(str(e)[:200]) from e

    async def _sse_lines(self, r) -> AsyncIterable[str]:
        """The sentences of one accepted SSE reply, as they complete."""
        buf = ""
        event = ""
        async for line in r.aiter_lines():
            if line.startswith("event:"):
                event = line[6:].strip()
                continue
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if not payload:
                continue
            try:
                d = json.loads(payload)
            except ValueError:
                continue
            if event == "error":
                if not buf:
                    raise RuntimeError(str(d.get("error") if isinstance(d, dict) else d)[:200])
                break
            if event == "message.completed":
                break
            if event == "message.part.updated" and isinstance(d, dict):
                root = switch_tool_root(d.get("part"))
                if root and self.on_switch_tool is not None:
                    try:
                        self.on_switch_tool(root)
                    except Exception as e:  # noqa: BLE001 — the reply goes on whatever happens
                        logger.warning("switch_root tool: %s", e)
                continue
            if isinstance(d, dict) and "text" in d and "info" not in d:
                buf += d["text"]
                while True:
                    m = re.search(r"^(.*?[.!?])(\s|$)", buf, re.S)
                    if not m:
                        break
                    sent = m.group(1).strip()
                    buf = buf[m.end():]
                    if sent:
                        yield sent
        if buf.strip():
            yield buf.strip()


class OpenCodeStream(LLMStream):
    async def _early_tee(self, stream: AsyncIterable[str]) -> AsyncIterable[str]:
        """The turn's sentences, unchanged, and each one that may be said also goes to the phone
        (`reply_early`): it starts the reply at the first sentence. Whatever happens to the stream,
        the phone is told it is over."""
        sender = None
        try:
            sender = self._oc.early_start() if self._oc.early_start is not None else None
        except Exception as e:  # noqa: BLE001 — the reply goes on whatever happens
            logger.warning("early speech: %s", e)
        filt = early_speech.EarlyFilter()
        try:
            async for chunk in stream:
                if sender is not None:
                    say = filt.push(chunk)
                    if say:
                        sender.sentence(say)
                yield chunk
            self._oc.early_unsure = False  # this turn's reply came whole: nothing of an earlier one is still running
        except BaseException:
            # cut before its end (a tap sent the next turn over it, the line dropped): the brain may still be
            # running THIS turn, and the next one queues behind it — its first sentence would reach the phone while
            # the reply to this one is not yet in the transcript, so that turn is not started early
            self._oc.early_unsure = True
            raise
        finally:
            if sender is not None:
                sender.done()

    def _refused(self, e: "OpenCodeLLM.Delivered", text: str) -> None:
        """C4: a turn the brain refused because the root it goes to does not answer, and nothing was
        sent there (`code: root_unreachable`, `sent: false`) — the phone is told (switch_dropped)."""
        if e.code == "root_unreachable" and e.sent is False and self._oc.on_refused is not None:
            try:
                self._oc.on_refused(e, text)
            except Exception as err:  # noqa: BLE001
                logger.warning("refused-turn notice: %s", err)

    def __init__(
        self,
        *,
        llm: OpenCodeLLM,
        chat_ctx: ChatContext,
        tools=None,
        conn_options=None,
    ) -> None:
        super().__init__(llm=llm, chat_ctx=chat_ctx, tools=tools, conn_options=conn_options)
        self._oc = llm

    async def _run(self) -> None:
        self._oc.active += 1  # J2: a reply is being made — the owner's filler over this wait opens no turn
        try:
            await self._run_turn()
        finally:
            self._oc.active -= 1

    async def _run_turn(self) -> None:
        self._oc.runs += 1
        messages = self._chat_ctx.messages()
        logger.debug(
            "opencode chat_ctx: %s",
            [(m.role, (m.text_content or "")[:60]) for m in messages],
        )
        # only act on the newest turn: a PTT push with no recognized speech
        # must not re-send an earlier message to opencode
        last = messages[-1] if messages else None
        prompt = (last.text_content or "").strip() if last is not None and last.role == "user" else ""
        curated, self._oc.curated = self._oc.curated, None
        # "over and out" (the radio exit): this turn's answer comes in writing — taken here, for
        # this turn only, whatever happens to it below
        written, self._oc.written_reply = getattr(self._oc, "written_reply", False), False
        if not prompt:
            logger.info("opencode bridge: empty or absent user turn, skipping")
            return
        # the session can re-commit the SAME speech as a growing cumulative
        # turn (seen live 2026-09-25: one hands-free utterance flooded the
        # transcript with A, A+呃, A+呃+B…) — identical means already sent,
        # a strict extension means only the new tail is actually new
        prev = self._oc.last_prompt
        # identical words are "already sent" only when it is the SAME stored turn again (a hold
        # that caught nothing leaves the earlier turn newest; one utterance committed twice in a
        # burst). The same words said AGAIN are a new turn: "yes" … "yes", "next" … "next" — a
        # job stays in its room for hours, and the second one was dropped in silence (11-20).
        item = getattr(last, "id", None)
        again = item is None or item == self._oc.last_item or time.monotonic() - self._oc.last_sent_at < 2.0
        if prev and prompt == prev and again:
            logger.info("opencode bridge: duplicate cumulative turn, skipping")
            return
        send = prompt[len(prev) :].strip() if prev and prompt != prev and prompt.startswith(prev) else prompt
        # update even when dropping: a discarded noise prefix must never
        # resurface later as the "new tail" of a cumulative re-commit
        self._oc.last_prompt = prompt
        self._oc.last_item = item
        self._oc.last_sent_at = time.monotonic()
        if curated is not None:
            if curated != send:
                logger.info("keyword turn sends its own words (%d of %d chars)", len(curated), len(send))
            send = curated
        # VAD fired on room tone and whisper turned the noise into a fill word
        # ("you", "呃") — a silent send with no real speech must not reach
        # opencode (defense in depth behind the VAD thresholds)
        if _is_noise_turn(send):
            logger.info("opencode bridge: dropping silent/noise turn: %r", send)
            return
        # keyword turn-taking: the commit phrase is protocol, not content —
        # never ship "over"/"over and out" to opencode
        send = re.sub(r"\s*over(?:\s+and\s+out)?[\s.!?]*$", "", send, flags=re.I).strip()
        send = strip_commands(send)
        if not send and prompt:
            # a curated turn that strips to NOTHING while the session buffer carries words is
            # stale protocol residue, not a curation: the tap's commit_turn wiped turn_text (the
            # 11-30 duplicate fix), its flush forced a trailing "over." final whose keyword
            # commit curated just "over." — and that 5-char curation overrode a 69-char buffer of
            # real words, which then died as "only the keyword" and the phone said "nothing
            # heard" (live 12-13 16:24:32 room main: "(5 of 69 chars)" → skipping). A real
            # curation carries the handler's words (echo trimmed, or words a switch-clear took
            # out of the buffer) — it never strips to nothing over a full buffer.
            rescued = re.sub(r"\s*over(?:\s+and\s+out)?[\s.!?]*$", "", prompt, flags=re.I).strip()
            rescued = strip_commands(rescued)
            if rescued:
                logger.info("curated turn is protocol-only over a full buffer (%d chars) — the buffer's words go", len(prompt))
                send = rescued
        if not send:
            logger.info("opencode bridge: turn was only the keyword, skipping")
            return
        # a held (or tapped) turn — no curated words: the whole buffer — that is a switch command
        # or the yes/no an armed question waits for acts on release, and never reaches the brain
        # (spec S6b). Keyword turns were taken by the transcript handler already.
        if curated is None and self._oc.held_turn is not None:
            try:
                if await self._oc.held_turn(send):
                    return
            except Exception as e:  # noqa: BLE001 — a failed check never costs the turn
                logger.warning("held turn check: %s", e)
        spoken = send
        # mode context rides the payload (req 10-02): appended AFTER the
        # cumulative-dedup bookkeeping so last_prompt stays the raw speech
        mode = str(self._oc.mode_state.get("mode") or "text")
        # L16 (owner rule 11-20): a turn you speak is answered aloud — held or hands-free, every
        # turn that comes through here was spoken. A root takes it as `modality: voice` (its own
        # hidden note — nothing extra in the user's words); any other brain still gets the text
        # tag, hands-free only as before
        # (an "over and out" turn is answered in writing: not a voice turn)
        voice = (not written) and await self._oc.speaks_modality()
        if mode == "free" and not voice and not written:
            send = send + CTX_TAG
        logger.info("turn → opencode (mode=%s)", mode)
        # Streaming first-sound (AGENT_STREAM_TTS=1 default): speak sentences as
        # they arrive; AGENT_STREAM_TTS=0 restores wait-for-completion verbatim.
        if os.environ.get("AGENT_STREAM_TTS", "1") != "0":
            spoke = False
            stream = self._oc.ask_stream(send, voice)
            if voice and mode == "free" and not written and self._oc.early_start is not None and early_speech is not None:
                stream = self._early_tee(stream)
            try:
                async for chunk in stream:
                    spoke = True
                    self._event_ch.send_nowait(
                        llm.ChatChunk(id="opencode", delta=llm.ChoiceDelta(content=chunk + " "))
                    )
                if spoke:
                    return
                # stream ended with no text at all → same shape as an empty reply
                self._event_ch.send_nowait(
                    llm.ChatChunk(id="opencode", delta=llm.ChoiceDelta(content="(opencode returned no text)"))
                )
                return
            except OpenCodeLLM.Delivered as e:
                # the brain has the turn: say what went wrong, never send it a second time
                logger.warning("reply stream failed after the brain took the turn: %s", e)
                self._refused(e, spoken)
                self._event_ch.send_nowait(
                    llm.ChatChunk(id="opencode", delta=llm.ChoiceDelta(content=f"(connection lost: {e})" if spoke else f"({e})"))
                )
                return
            except Exception as e:  # noqa: BLE001
                if spoke:
                    self._event_ch.send_nowait(
                        llm.ChatChunk(id="opencode", delta=llm.ChoiceDelta(content=f"(connection lost: {e})"))
                    )
                    return
                # the POST never reached the brain (it was down): sending it now is the first time
                logger.warning("opencode stream failed before first sentence, falling back: %s", e)
        try:
            reply = await self._oc.ask(send, voice)
        except Exception as e:  # noqa: BLE001 - surface errors as speech
            if isinstance(e, OpenCodeLLM.Delivered):
                self._refused(e, spoken)
            reply = f"Sorry, talking to opencode failed: {e}"
        self._event_ch.send_nowait(
            llm.ChatChunk(id="opencode", delta=llm.ChoiceDelta(content=reply))
        )


# helpers kept ready for the next room. livekit's own count is one per CPU core (16 at home) for the one phone that
# calls: ~800 MB that the machine swapped out, so a room opened on pages read back from disk (12-27)
server = AgentServer(num_idle_processes=4)


def tts_request(req: dict, text: str, lang: str) -> dict:
    """The app route's request for a phone's tts_stream RPC: the words, and the phone's ask for piece
    marks (`frames: true`, lib/tts-frames.ts) when it made it. The bytes come back untouched."""
    body = {"text": text, "lang": lang}
    if req.get("frames") is True:
        body["frames"] = True
    # the worn skin look's voice (ygg-skin/1 §2.1): passed on as the phone asked, the route checks it
    if isinstance(req.get("voice"), str) and req["voice"]:
        body["voice"] = req["voice"]
        if isinstance(req.get("speed"), (int, float)) and not isinstance(req.get("speed"), bool):
            body["speed"] = req["speed"]
    # the root that speaks: the route looks its voice up (left out = home)
    if isinstance(req.get("root"), str) and req["root"]:
        body["root"] = req["root"]
    return body


def tts_answer(headers) -> dict:
    """The RPC answer: the stream's rate, `framing: "v1"` only when the route framed it, and `voice` only
    when a voice somebody chose says it."""
    out = {"status": 200, "rate": int(headers.get("x-sample-rate") or 24000)}
    if (headers.get("x-tts-framing") or "") == "v1":
        out["framing"] = "v1"
    if headers.get("x-tts-voice"):
        out["voice"] = headers.get("x-tts-voice")
    return out


@server.rtc_session(agent_name=os.environ.get("AGENT_NAME", "bifrost"))
async def entrypoint(ctx: JobContext) -> None:
    _api_key = "not-needed"
    # interaction mode published by the phone as participant metadata
    # ('text' | 'free') — req 10-02 mode awareness
    mode_state = {"mode": "text"}
    cues = cue_window.CueWindow() if cue_window else None  # E1/E2: when the phone's own cues sounded
    # the A/B switch "classic | new": what the phone chose for THIS room, told by RPC `conv_mode` (or the participant
    # attribute `conv`). Absent = classic = today's behaviour. `new` = S3 early start + T4 duck, nothing else.
    conv = {"mode": conv_ab.default_mode() if conv_ab else "classic"}
    meter = conv_ab.Meter() if conv_ab else None  # the owner's A/B numbers, per turn
    offer = {"on": False, "timer": None}  # W3 (slice 2, on hold): the card asks "send?" after a quiet with words unsent
    # T4: the playing reply is lowered under the owner's voice (seq, msg, told, run: as turn_push, see _tell)
    duck = {"on": False, "seq": 0, "msg": "", "told": 0, "run": 0}
    line = turn_fixes.Line() if turn_fixes else None  # F1: when the line to the phone cut
    segs = turn_fixes.Segments() if turn_fixes else None  # F1: the VAD's segments (start, end)
    lost = {"cut": None}  # F1: the cut whose fragment is waiting for the line to be back to be said
    mic = {"muted": False}  # hands-free is on, the phone's mic is off on purpose (phone_mode)
    session = AgentSession(
        # turn-taking is keyword-driven in hands-free (see below): turns never
        # auto-commit on silence — speech buffers until "over"/"over and out".
        # Manual is (re-)set after every PTT commit/abort too.
        # activation 0.35, not silero's 0.5 (voice-fixes 11-14): a soft or breathy voice sat near
        # 0.5 — a short "Hey!" was never speech, a sentence's start or end fell outside its segment,
        # and those words never reached the STT (a 37 s dictation lost most of them; the room had
        # carried every word). 60 s of pink/brown noise at -35 dBFS still makes no segment.
        vad=silero.VAD.load(min_silence_duration=0.9, activation_threshold=0.35),
        # batch whisper needs 1-2s per segment: with the 0.5s default the
        # turn commits BEFORE the STT final lands (livekit logs "transcript
        # arrives after turn has been committed") and the speech is dropped
        # manual from the very first frame (root-coord 11-13): the default turn detector ran until
        # the keyword setup below switched to manual, so speech in the first seconds after the
        # join was auto-committed AND then committed again by its "over" — a duplicate turn
        turn_handling={"endpointing": {"min_delay": 1.5}, "turn_detection": "manual"},
        stt=openai.STT(base_url=SPEACHES_URL, api_key=_api_key, model=stt_model(ctx.room.name)),
        llm=(oc_llm := OpenCodeLLM(OPENCODE_URL, room_key=ctx.room.name, mode_state=mode_state)),
        # AGENT_TTS=off: the phone speaks the replies (audio_enabled=False below), so the agent
        # synthesizes nothing — a TTS that only 500s made the session close as "unrecoverable"
        # after three replies and dropped hands-free turns until a re-dispatch (root-coord 11-13)
        tts=None if os.environ.get("AGENT_TTS", "on") == "off" else openai.TTS(base_url=SPEACHES_URL, api_key=_api_key, model=TTS_MODEL, voice=TTS_VOICE),
    )
    await session.start(
        room=ctx.room,
        # close_on_disconnect=False: the phone releases the room the moment a
        # PTT commit resolves (mic contract — capture device must go dark on
        # release), but the commit's flush → STT final → opencode handoff is
        # still in flight then. The default close killed the session mid-air
        # and dropped EVERY text-mode PTT turn (live 2026-09-29 room 'bug':
        # "closing agent session due to participant disconnect" + "skipping
        # user input, speech scheduling is paused" on each hold). We end the
        # job ourselves on human-left with a commit grace window instead.
        # ONE options object: livekit-agents 1.8 ignores room_input_options whenever room_options
        # is given — close_on_disconnect=False was silently dropped, every phone disconnect closed
        # the session, and a job closed while it waited for a sibling stayed in the room deaf;
        # every later dispatch then yielded to it (owner 11-13: "nothing goes through")
        # audio_output=False: the agent never speaks over the room — the phone speaks replies
        # itself through its own TTS and drives the mic on/off cycle (one voice path)
        room_options=RoomOptions(text_input=True, audio_output=False, close_on_disconnect=False),
        agent=Agent(instructions=INSTRUCTIONS),
    )

    # explicit dispatch can double-fire (token minted twice while an old job
    # is still draining) — two agents would both STT the mic and both reply.
    # The phone's identity is deterministic (pwa token route: user_<room>);
    # anything else already in the room is another agent → yield to it.
    # NOTE: only meaningful after start() — the room connects there, so
    # remote_participants is empty any earlier (verified live: the check at
    # entrypoint start never saw the sibling).
    human_identity = f"user_{ctx.room.name}"

    def _end_job_with_session(_ev) -> None:
        # start() returns immediately, so the job would otherwise outlive its
        # session: a zombie agent keeps answering room RPCs with "not-running"
        # and traps the phone in a reconnect loop. End the job with the
        # session — the next join dispatches a fresh one. Registered BEFORE the
        # sibling wait below: a session that closes during that wait ends the job too.
        ctx.shutdown("session closed")

    session.on("close", _end_job_with_session)
    commit_in_flight = 0  # how many commits are running: a newer one may overtake an older

    # A page refresh re-dispatches a job while the previous one is still
    # draining (its session survives the disconnect through the commit
    # grace). Yielding instantly strands the room agentless: the phone
    # already holds its token and never re-mints, so nobody dispatches a
    # replacement — live 2026-10-02 room 'review': the duplicate kill plus
    # the old job's exit left ~30s of dead air and every hold/tap failed
    # with "no voice agent in the room". Wait out the drain; only a
    # sibling that will not leave is a real duplicate.
    # Two jobs that wait at the same time used to wait for EACH OTHER: the one serving left, each
    # still saw the other, both shut down after 20 s — a room with no agent, the turn spoken into
    # it lost (11-20, both doors used back to back). A waiting job says so (an attribute); once
    # only waiting jobs are left, the one whose identity sorts first takes the room and the
    # others leave at once.
    me = ctx.room.local_participant

    async def _mark(**attrs: bool) -> None:
        try:
            await me.set_attributes({k: "1" if v else "" for k, v in attrs.items()})
        except Exception:  # noqa: BLE001 — an older server: the 20 s rule below still holds
            pass

    await _mark(**{WAITING_ATTR: True})
    for i in range(80):  # ~20s at 250ms — drain tail is commit grace + 4s
        others = [p for p in ctx.room.remote_participants.values() if p.identity != human_identity]
        attr = lambda p, k: (p.attributes or {}).get(k) == "1"  # noqa: E731
        verdict = sibling_verdict(
            me.identity, [(p.identity, attr(p, WAITING_ATTR), attr(p, SERVING_ATTR), attr(p, DRAINING_ATTR)) for p in others]
        )
        if verdict == "take":
            break
        if verdict == "leave":
            logger.info("room '%s' has its agent — leaving", ctx.room.name)
            ctx.shutdown("duplicate agent")
            return
        if i == 0:
            logger.info(
                "previous agent draining in room '%s' — waiting for it to leave", ctx.room.name
            )
        await asyncio.sleep(0.25)
    else:
        logger.warning("another agent still in room '%s' after 20s — shutting down", ctx.room.name)
        ctx.shutdown("duplicate agent")
        return
    # (it says it SERVES further down, once it can answer the phone's calls)

    # ---- mode awareness (req 10-02) ----
    # The phone publishes its interaction mode ('text' | 'free') as its
    # participant metadata on every mode switch and on room join. The mode
    # decides whether committed turns carry the spoken-style context tag —
    # it must be readable at commit time, not guessed from the turn path
    # (PTT holds and tap-to-send commits work in BOTH modes).
    # The app never publishes that metadata (its token cannot update it): it says its mode with
    # the `phone_mode` RPC (contract C5, below). Metadata without a mode therefore changes nothing —
    # it used to read as "text" and would overwrite the mode the RPC had just set.
    def _phone_mode() -> str | None:
        p = ctx.room.remote_participants.get(human_identity)
        if p is None:
            return None
        try:
            m = (json.loads(p.metadata or "{}") or {}).get("mode")
        except Exception:  # noqa: BLE001 — malformed metadata must never kill a turn
            return None
        return str(m) if m else None

    def _set_mode(mode: str | None, why: str) -> None:
        if not mode:
            return
        prev = mode_state["mode"]
        mode_state["mode"] = mode
        if mode != prev:
            logger.info("mode → %s (%s)", mode, why)

    def _new() -> bool:
        return conv["mode"] == "new"

    def _set_conv(mode, why: str) -> bool:
        m = conv_ab.parse_mode(mode) if conv_ab else None
        if m is None:
            return False
        prev = conv["mode"]
        if m != "new" and duck["on"]:
            _duck(False, "the chip went to classic")  # while it is still "new": the phone is told
        conv["mode"] = m
        if m != prev:
            logger.info("[voice] conv=%s (was %s, %s)", m, prev, why)
        return True

    def _conv_attr() -> str | None:
        p = ctx.room.remote_participants.get(human_identity)
        return ((p.attributes or {}).get("conv") or None) if p is not None else None

    def _on_attributes_changed(changed, participant) -> None:
        if participant.identity == human_identity and "conv" in (changed or {}):
            _set_conv(changed.get("conv"), "participant attribute")

    def _on_metadata_changed(participant) -> None:
        if participant.identity != human_identity:
            return
        _set_mode(_phone_mode(), "participant metadata")

    ctx.room.on("participant_metadata_changed", _on_metadata_changed)
    ctx.room.on("participant_attributes_changed", _on_attributes_changed)
    _set_mode(_phone_mode(), "participant metadata")
    _set_conv(_conv_attr(), "participant attribute")

    # Commit grace: a PTT release disconnects the human BEFORE the commit's
    # opencode handoff is done (flush silence 1.5s + slow STT final + POST).
    # With close_on_disconnect=False the session survives; this task ends the
    # job once the last commit has settled — and stays alive through
    # back-to-back holds that race the tail.
    # Who is here, by CONNECTION (sid), not by name: the phone keeps one identity, and when it
    # moves from one page to the next the new connection can arrive before the old one's goodbye —
    # the room's by-name list then drops the person who is here (11-20 22:16: the job serving a
    # room left in the middle of a hold; it logged the words and threw them away).
    presence = Presence({p.sid for p in ctx.room.remote_participants.values() if p.identity == human_identity})
    grace_running = False

    async def _human_left_grace() -> None:
        nonlocal grace_running
        if grace_running:
            return
        grace_running = True

        def _human_present() -> bool:
            by_name = human_identity in {p.identity for p in ctx.room.remote_participants.values()}
            return presence.here(by_name)

        away = False
        try:
            while True:
                # a fast re-hold rejoins the same room while this tail is
                # running — the job stays theirs until they leave for good
                if _human_present():
                    if away:
                        away = False
                        await _mark(**{DRAINING_ATTR: False})
                    await asyncio.sleep(0.5)
                    continue
                if not away:  # a job dispatched now waits for this one to leave, or to stay
                    away = True
                    await _mark(**{DRAINING_ATTR: True})
                waited = 0.0
                while commit_in_flight and waited < 15.0:  # bounded: never pin the job
                    await asyncio.sleep(0.2)
                    waited += 0.2
                await asyncio.sleep(4.0)  # tail: let the opencode POST land
                if _human_present() or commit_in_flight:  # new hold raced in
                    continue
                break
        finally:
            grace_running = False
        ctx.shutdown("session closed")

    def _on_participant_connected(participant) -> None:
        if participant.identity == human_identity:
            presence.joined(participant.sid)
            _line_back(time.monotonic(), "reconnected")
            _tell_again(joined=True)
            _set_conv(_conv_attr(), "participant attribute")

    def _on_participant_disconnected(participant) -> None:
        if participant.identity != human_identity:
            return
        presence.left(participant.sid)
        _line_cut(time.monotonic(), "disconnected")
        asyncio.ensure_future(_human_left_grace())

    ctx.room.on("participant_connected", _on_participant_connected)
    ctx.room.on("participant_disconnected", _on_participant_disconnected)
    # (a person absent HERE is not yet "left": the dispatch lands this job before the phone has
    # dialled — after a root switch the phone joins 5 s later. The check for a person who never came
    # sits after the arrival wait at the end of this function.)

    # home's live root list, for "switch to ‹root›" (its name matched by sound)
    roots = RootList(OPENCODE_URL)
    # a hold in progress (ptt_begin … commit_turn / ptt_abort): a switch command or a yes/no said
    # during it acts on release, through the commit (spec S6b), never on the transcript
    hold = {"at": 0.0}

    def _holding() -> bool:
        return hold["at"] > 0 and time.monotonic() - hold["at"] < 300.0

    # what is still in recognition: the speech segments the VAD closed (user_state speaking → not)
    # and the STT finals that came back for them — the batch STT recognizes each closed segment in
    # order, one final per segment with words. Nothing open and every segment answered: the words
    # are all in, and a commit need not wait for a final that will never come (simulator
    # voice-tail 12-15: a hold ≥ ~1.4 s past the last word waited the whole 8 s). A segment with no
    # words leaves `ended` ahead: that commit waits as before; each commit settles the count.
    speech = {"speaking": False, "ended": 0, "finals": 0}
    # A tap ("send what you said") commits the session's buffer. The finals the flush then forces
    # belong to segments that were open or closed at the tap: they ride that commit (the session
    # buffer has them) and never re-enter turn_text — left there they kept the turn open with no
    # "closed" push (the phone held the next reply until ▶; the same words rode the next "over":
    # live 12-23 21:16:29 room ses_035b73af). `owed` = how many finals the tap still waits for;
    # a segment that STARTS after the tap is not counted, so its words stay the next turn's.
    # `until` bounds it: a segment with no words never gets a final, its owed count must not eat a
    # later turn's words.
    tap = {"owed": 0, "until": 0.0}

    async def _ptt_begin_rpc(data) -> str:
        presence.touch()
        hold["at"] = time.monotonic()
        # a PTT hold must be ONE message: VAD endpointing would auto-commit
        # on every mid-sentence pause, flushing partial transcripts as
        # separate opencode messages — switch to manual turns for the hold
        try:
            session.update_options(turn_detection="manual")
        except Exception as e:  # noqa: BLE001
            logger.warning("ptt_begin: %s", e)
            return "not-running"
        return "ok"

    # The phone mutes its mic BEFORE asking for the commit (PTT release calls
    # mic(false) first; hands-free mutes on the free_state RPC) — no frames
    # flow after that, and the batch STT only ever POSTs on VAD END_OF_SPEECH,
    # which needs trailing silence that will now never arrive. commit_user_turn
    # then times out EMPTY and the whole hold is dropped (live 2026-09-29 room
    # 'bug', repro'd in room 'voicerepro1': transcript only surfaced during
    # teardown). Detaching the input flips commit_user_turn into its flush
    # path: it injects stt_flush_duration of silence itself, the VAD closes
    # the last segment, the batch POST fires, and the final lands within
    # transcript_timeout. Re-attach immediately — the phone stays muted until
    # its reply finishes, so no frames are lost in between. (Detach only gates
    # frame forwarding in room_io/_input.py; the STT stream keeps its buffer.)
    async def _commit_with_flush(detach: bool = True, transcript_timeout: float | None = None, flush: float = 1.5) -> None:
        # commit_in_flight gates the human-left grace task (it must not end
        # the job while the handoff is still running)
        nonlocal commit_in_flight
        commit_in_flight += 1
        overtaken = False
        # words still in recognition (a segment open, or closed without its final yet): wait for
        # them. transcript_timeout must cover the Mac Studio batch STT POST after the flush: the
        # final landed ~4-5s after commit start (live 2026-09-29 room 'bug') — at 3.0 the commit
        # gave up EMPTY, the late final hit the closed session and was skipped. All in: no wait.
        settled = not speech["speaking"] and speech["finals"] >= speech["ended"]
        if transcript_timeout is None:
            transcript_timeout = 0.25 if settled else 8.0
        # `detach` only when the phone's mic is shut (a PTT release): with the mic open (hands-free,
        # duplex 12-17) the audio keeps flowing, its own trailing silence ends the last segment, and
        # detaching would drop whatever the owner says during the flush — their next turn's words
        if detach:
            session.input.set_audio_enabled(False)
        try:
            # A newer commit (a second tap, an "over") cancels livekit's future of this one and takes
            # the same buffer: these words are on their way, not lost. Awaited directly, that
            # CancelledError left the RPC handler as an application error and the phone tore down a
            # healthy room ("voice session stale", live 12-25 15:44:57Z). asyncio.wait raises only
            # when this task itself is cancelled.
            fut = asyncio.ensure_future(
                session.commit_user_turn(transcript_timeout=transcript_timeout, stt_flush_duration=flush)
            )
            await asyncio.wait([fut])
            overtaken = fut.cancelled()
            if overtaken:
                logger.info("commit overtaken by a newer one — that one carries the words")
            else:
                fut.result()  # a dead session raises here
        finally:
            if detach:
                session.input.set_audio_enabled(True)
            commit_in_flight -= 1
            # what the commit took is done; a final landing after it never counts for a later segment
            # (overtaken: the newer commit still waits for those finals and settles the count itself)
            if not overtaken:
                speech["finals"] = speech["ended"]

    # A commit returns once livekit has STARTED its end-of-turn wait, not when the turn is
    # delivered. Speech that STARTS inside that wait cancels it (audio_recognition.py START_OF_SPEECH
    # -> _end_of_turn_task.cancel()) and, in manual turn detection, nothing re-arms it: the turn
    # sits in the buffer until the session closes (live 12-15 15:55:22Z room hub; the hub root's
    # branch fix/answer-turn-lost 3b0d467a found it). With the mic staying open after "over" (duplex
    # 12-17) the owner speaks right into that wait, so a commit is confirmed: the LLM not handed the
    # turn within COMMIT_CONFIRM_S → commit again, twice at most. Words the owner said since stay
    # theirs: they go to the next turn, with the lost one in front.
    async def _confirm_commit(phrase: str, words: str | None, runs0: int) -> None:
        # words None = a held / tapped turn (the session's whole buffer, no curation)
        nonlocal turn_text, keyword_busy
        loop = asyncio.get_running_loop()
        for attempt in range(1, COMMIT_RETRIES + 1):
            deadline = loop.time() + COMMIT_CONFIRM_S
            while oc_llm.runs == runs0 and loop.time() < deadline:
                if commit_in_flight:  # a newer commit still waits for its final: not lost, never overtaken from here
                    deadline = loop.time() + COMMIT_CONFIRM_S
                await asyncio.sleep(0.05)
            if oc_llm.runs != runs0:
                return
            if keyword_busy or _holding():
                return  # another commit is on its way: it carries the buffer
            logger.warning(
                "keyword commit (%s): the turn never reached the brain in %.0f s (end-of-turn lost to "
                "speech that started inside it) — committing again (%d/%d)",
                phrase, COMMIT_CONFIRM_S, attempt, COMMIT_RETRIES,
            )
            if turn_text.strip():
                if words is None:
                    return  # the session's buffer still holds the lost words: the next commit carries all
                # the owner went on talking: the lost turn goes in front of the new words
                turn_text = f"{words} {turn_text}".strip()
                _sync_turn_state()
                return
            oc_llm.curated = words
            keyword_busy = True
            try:
                await _commit_with_flush(detach=False, transcript_timeout=1.5, flush=0.4)
            finally:
                keyword_busy = False

    async def _commit_turn_rpc(data) -> str:
        nonlocal turn_text
        presence.touch()
        # the phone can call this while the session is already closing (stale
        # room, participant disconnect race) — raising here surfaces as a raw
        # RPC error/timeout on the phone; a "not-running" answer lets it
        # self-heal by reconnecting
        oc_llm.curated = None  # a held turn is the whole buffer
        was_hold = _holding()  # a PTT release: the phone's mic is shut, the flush must inject silence
        hold["at"] = 0.0
        tap["owed"] = max(0, speech["ended"] - speech["finals"]) + (1 if speech["speaking"] else 0)
        tap["until"] = time.monotonic() + TAP_OWED_S
        # …and it takes the hands-free keyword words with it: left in turn_text they rode the
        # next "over" a second time (owner 11-30 15:26:53 "send what you said", then 15:28:22
        # "over" sent the same 321 chars again + the new words: "653 of 331 chars")
        if turn_text.strip() or buffered["n"] > 0:
            _send_cue("sent")  # E1: the tap sent a turn that had words
        if meter is not None and (turn_text.strip() or buffered["n"] > 0):
            meter.over(time.monotonic())
            _vlog("turn sent by a tap")
        if _s2() and (turn_text.strip() or buffered["n"] > 0):
            turn_push["then"] = _then_of(turn_text)
        _cancel_offer("tap")
        turn_text = ""
        _sync_turn_state()
        had_words = buffered["n"] > 0
        buffered["n"] = 0
        runs0 = oc_llm.runs
        try:
            # hands-free tap with the mic open keeps its audio flowing (no detach): what the owner
            # says during the flush is their next turn
            # (muted: no audio flows, like a release — the flush must bring its own silence)
            await _commit_with_flush(detach=was_hold or mode_state["mode"] != "free" or mic["muted"])
        except Exception as e:  # noqa: BLE001
            logger.warning("commit_turn on dead session: %s", e)
            return "not-running"
        finally:
            # hold is over: keyword turn-taking resumes (never vad — silence
            # must not auto-commit in hands-free)
            try:
                session.update_options(turn_detection="manual")
            except Exception:  # noqa: BLE001
                pass
            # the flush's finals went to the commit: tell the phone the turn is closed
            _sync_turn_state()
        if had_words:
            # the owner's 12-16 16:31:12 send was a TAP: the same lost-commit confirm as "over"
            asyncio.ensure_future(_confirm_commit("tap", None, runs0))
        return "ok"

    async def _ptt_abort_rpc(data) -> str:
        nonlocal turn_text
        presence.touch()
        # Discord-style slide-to-cancel: drop the buffered turn, keep keyword
        # turn-taking, commit nothing — the keyword words too (they would ride the next "over")
        turn_text = ""
        hold["at"] = 0.0
        _cancel_offer("cancelled")
        _sync_turn_state()
        try:
            session.clear_user_turn()
        except Exception as e:  # noqa: BLE001
            logger.warning("ptt_abort: %s", e)
        finally:
            try:
                session.update_options(turn_detection="manual")
            except Exception:  # noqa: BLE001
                pass
        return "ok"

    # what the phone's deck is saying, and when it last stopped (the echo window)
    deck = {"text": "", "stopped": 0.0, "seg_over": False}

    # The owner's segment just closed and its final is still on its way (batch STT: 1–4 s): the turn
    # stays open meanwhile, or a held reply would start in that gap. Bounded: a segment with no
    # words never gets a final.
    owner_pending = {"until": 0.0, "seg_end": 0.0, "lat": 0.0}

    def _pending_window() -> float:
        lat = owner_pending["lat"]
        return min(PENDING_FINAL_MAX_S, max(PENDING_FINAL_S, 2 * lat + 3.0 if lat > 2.0 else 0.0))
    # msg: the newest push · told: the last number the phone answered · run: who may send again (the newest sender only)
    turn_push = {"open": False, "seq": 0, "msg": "", "told": 0, "run": 0}
    # finals that reached the session's buffer since the last commit: a tap with none commits nothing
    # (no LLM run to wait for), so it is not "lost"
    buffered = {"n": 0}

    # ---- the A/B switch's pieces. Every line the owner's comparison reads starts "[voice] conv=<mode>".
    def _vlog(msg: str, *args) -> None:
        logger.info("[voice] conv=%s " + msg, conv["mode"], *args)

    def _s2() -> bool:
        """slice 2 is on hold: off unless DUPLEX_SLICE2=1 (the rigs). Not a rule of "new" — new does not turn it on."""
        return slice2 is not None and slice2.enabled()

    def _cancel_offer(why: str) -> None:
        h = offer["timer"]
        if h is not None:
            h.cancel()
            offer["timer"] = None
        if offer["on"]:
            offer["on"] = False
            _vlog("send? withdrawn (%s)", why)
            _rpc_phone("send_offer", json.dumps({"on": False}))

    def _arm_offer() -> None:
        """W3: 8 s of quiet with words unsent → the card (never the voice) asks "send?"."""
        if not _s2():
            return
        h = offer["timer"]
        if h is not None:
            h.cancel()
        offer["timer"] = asyncio.get_running_loop().call_later(slice2.W3_QUIET_S, _offer_now)

    def _offer_now() -> None:
        offer["timer"] = None
        if (
            not _s2() or not turn_text.strip() or speech["speaking"] or keyword_busy or _holding()
            or mode_state.get("user_speaking") or time.monotonic() < owner_pending["until"]
        ):
            return  # not quiet after all: the next final / segment end arms it again
        offer["on"] = True
        n = len(turn_text.split())
        _vlog("send? offered silently (%d words unsent)", n)
        _rpc_phone("send_offer", json.dumps({"on": True, "words": n}))

    def _then_of(words: str) -> str:
        """O4: what the owner's closed turn, said over a reply, wants of that reply — "resume" (go on / continue,
        alone) or "answer" (a question or a correction: the rest of the old reply is not spoken)."""
        w = re.sub(r"\b(over and out|over)\s*$", "", _norm(words)).strip()
        return "resume" if w and command_of(w) == "resume" else "answer"

    def _duck(on: bool, why: str) -> None:
        """T4: the playing reply goes to 30 % under the owner's voice (the phone does it), back to full when the
        sound was its own echo, noise, a backchannel or one junk word. Real words pause it (turn_state) — the phone
        ends the duck."""
        if not _new() or duck["on"] == on or (on and mic["muted"]):
            return
        duck["on"] = on
        duck["seq"] += 1
        _vlog("duck %s (%s)", "on" if on else "off", why)
        duck["msg"] = json.dumps({"on": on, "seq": duck["seq"]})
        _push("duck", duck)  # a lost "off" would leave the reply at 30 % to its end

    # ---- F1: a line drop makes fragments. Words the line cut off are never a turn, never an answer (F4).
    def _human_here() -> bool:
        return presence.here(human_identity in {p.identity for p in ctx.room.remote_participants.values()})

    def _line_cut(at: float, why: str) -> None:
        """The line to the phone cut (it dropped, reconnected, went to the background …). Only hands-free has a line
        to cut: a push-to-talk release disconnects on purpose, its final arrives after it (the commit grace)."""
        if line is None or mode_state["mode"] != "free" or _holding() or mic["muted"]:
            return  # (muted: there was no voice on the line to cut)
        mid = bool(speech["speaking"]) or (segs is not None and segs.active_at(at, 1.0))
        line.cut(at, mid)
        _vlog("line cut (%s, mid-speech=%s)", why, mid)

    def _line_back(at: float, why: str) -> None:
        if line is None:
            return
        if line.back(at) is not None:
            _vlog("line back (%s)", why)
        if lost["cut"] is not None:  # a fragment waited for the line: said once it is up
            asyncio.get_running_loop().call_later(0.8, _say_lost)

    def _say_lost() -> None:
        """"I lost the end of that — again?", once per cut, when the line is back. Nothing was sent, no
        question was answered: whatever the agent had asked stays open."""
        c = lost["cut"]
        if c is None or c["said"] or time.monotonic() - c["at"] > 60.0:  # a cut from long ago is not news
            lost["cut"] = None
            return
        if line is not None and line.is_open() or not _human_here():
            return  # not back yet: _line_back says it
        c["said"] = True
        lost["cut"] = None
        _vlog("fragment dropped — says once that the end was lost")
        _rpc_phone("voice_command", json.dumps({"cmd": "lost_end", "lang": guess_lang(oc_llm.last_prompt or "")}))

    def _turn_is_open() -> bool:
        """The owner's turn is open: words said since the last "over" (buffered), or speaking now,
        or a word-candidate for a switch, or a segment of theirs still in recognition."""
        try:
            return (
                bool(turn_text.strip())
                or bool(mode_state.get("user_speaking"))
                or pending is not None
                or time.monotonic() < owner_pending["until"]
            )
        except NameError:  # an RPC before the keyword buffer below is set up: nothing is open yet
            return False

    def _sync_turn_state() -> None:
        """Duplex 12-17 (R7): tell the phone each time the turn opens or closes — it plays a held
        reply the moment it closes, and pauses a playing one the moment real words open it (D1).
        `turn_open` stays as the fallback query."""
        now_open = _turn_is_open()
        if now_open == turn_push["open"]:
            return
        turn_push["open"] = now_open
        turn_push["seq"] += 1
        if meter is not None:
            t = time.monotonic()
            if now_open:
                meter.opened(t)
                if mode_state.get("speaking") and not mic["muted"]:  # (muted: the reply goes on, nothing to time)
                    meter.talk_over(t)  # his words over the playing reply: the phone pauses it, the clock runs
            else:
                sent, dur = meter.closed(t)
                if not sent:
                    _vlog("turn opened without a send (%.1fs)", dur)
        logger.info(
            "turn_state → %s (words=%d speaking=%s switch-candidate=%s final-pending=%s)",
            "open" if now_open else "closed", len(turn_text.split()), bool(mode_state.get("user_speaking")), pending is not None,
            time.monotonic() < owner_pending["until"],
        )
        payload = {"open": now_open, "seq": turn_push["seq"]}
        if _s2():  # O4 (slice 2): a turn opened by words over the playing reply says, closing, what it wants of that reply
            if now_open and mode_state.get("speaking"):
                turn_push["over"] = True
            if not now_open:
                if turn_push.get("over"):
                    payload["then"] = turn_push.get("then") or "resume"  # closed with no send: the reply goes on
                turn_push["over"] = False
                turn_push["then"] = None
        turn_push["msg"] = json.dumps(payload)
        _push("turn_state", turn_push)

    def _push(method: str, state: dict) -> None:
        state["run"] += 1
        asyncio.ensure_future(_tell(method, state, state["msg"], state["seq"], state["run"]))

    async def _tell(method: str, state: dict, msg: str, seq: int, run: int) -> None:
        """A state the phone must hear (turn_state, duck), until it answers. A lost "open" is repaired by nothing else: the
        reply plays into his turn (12-25). Sent again only while it is the newest; a double one is harmless (the page is in
        that state already)."""
        for n in range(1, TURN_TRIES + 1):
            try:
                await ctx.room.local_participant.perform_rpc(
                    destination_identity=human_identity, method=method, payload=msg,
                    response_timeout=TURN_ANSWER_S, max_round_trip_latency=TURN_ANSWER_S,
                )
                state["told"] = max(state["told"], seq)
                if n > 1:
                    logger.info("%s #%d arrived at try %d", method, seq, n)
                return
            except Exception as e:  # noqa: BLE001 - the phone may be gone
                logger.warning("%s #%d: no answer, try %d of %d (%s)", method, seq, n, TURN_TRIES, str(e)[:120] or type(e).__name__)
            await asyncio.sleep(TURN_RETRY_S * n)
            if state["run"] != run:
                return  # a newer state, or a newer sender of this one

    def _tell_again(joined: bool = False) -> None:
        """The phone's line is back: the newest states, when they never arrived. A phone that JOINS may be a fresh page, which
        starts closed: "open" is told again, answered before or not (a fresh page plays nothing: no duck to tell)."""
        if turn_push["told"] < turn_push["seq"] or (joined and turn_push["open"]):
            _push("turn_state", turn_push)
        if duck["told"] < duck["seq"]:
            _push("duck", duck)

    async def _turn_open_rpc(data) -> str:
        # the phone asks before it starts a reply: none starts into the owner's open turn (12-09)
        presence.touch()
        return json.dumps({"open": _turn_is_open()})

    async def _deck_state_rpc(data) -> str:
        presence.touch()
        # the phone says when its deck speaks a reply (keywords-only window) and when it stops —
        # and, speaking, the text it speaks (its echo is dropped from what the mic heard)
        try:
            d = json.loads(data.payload)
            mode_state["speaking"] = bool(d.get("speaking"))
        except Exception:  # noqa: BLE001
            return "bad-payload"
        now = time.monotonic()
        if mode_state["speaking"]:
            if d.get("text"):
                deck["text"] = str(d["text"])[:8000]
            if meter is not None and (gap := meter.first_sound(now)) is not None:
                _vlog("over→first sound %.1fs", gap)
        else:
            deck["stopped"] = now
            # the phone ends the duck with the sound: nothing is left to tell (a late "on" would lower the next reply)
            duck["on"], duck["told"], duck["run"] = False, duck["seq"], duck["run"] + 1
            if meter is not None and (gap := meter.paused(now)) is not None:
                _vlog("talk-over→pause %.1fs", gap)
        return "ok"

    # ---- the phone's TTS over the room (trunk): the app's own /api/tts/stream bytes, as a byte
    # stream to the caller only (topic bifrost.tts, attribute id). The voice, the deck and every
    # command stay the phone's — only the transport of the audio changes. The RPC answers once the
    # synthesis has started (its sample rate), so a slow first byte never looks like a dead agent.
    async def _tts_pump(sid: str, client: httpx.AsyncClient, r: httpx.Response, who: str) -> None:
        writer = None
        try:
            writer = await ctx.room.local_participant.stream_bytes(
                f"tts-{sid}", topic="bifrost.tts", destination_identities=[who], attributes={"id": sid}
            )
            async for chunk in r.aiter_bytes():
                await writer.write(chunk)
        except Exception as e:  # noqa: BLE001 — the phone's deck ends a short stream like https's
            logger.warning("tts over the room (%s): %s", sid, e)
        finally:
            if writer is not None:
                try:
                    await writer.aclose()
                except Exception:  # noqa: BLE001
                    pass
            await r.aclose()
            await client.aclose()

    async def _tts_stream_rpc(data) -> str:
        presence.touch()
        if not APP_URL:
            return json.dumps({"status": 0, "why": "off"})
        try:
            req = json.loads(data.payload)
            sid, text, lang = str(req["id"])[:64], str(req["text"]), str(req.get("lang") or "")
        except Exception:  # noqa: BLE001
            return json.dumps({"status": 0, "why": "bad-payload"})
        client = httpx.AsyncClient(timeout=httpx.Timeout(600.0, connect=5.0))
        try:
            r = await client.send(
                client.build_request("POST", f"{APP_URL}/api/tts/stream", json=tts_request(req, text, lang)),
                stream=True,
            )
        except Exception as e:  # noqa: BLE001
            await client.aclose()
            return json.dumps({"status": 0, "why": str(e)[:200]})
        if r.status_code != 200:
            await r.aclose()
            await client.aclose()
            return json.dumps({"status": r.status_code})
        asyncio.ensure_future(_tts_pump(sid, client, r, data.caller_identity))
        return json.dumps(tts_answer(r.headers))

    # ---- C2 expect_yes (phone → agent): the phone just asked a yes/no question ("…Back to
    # omarchy?"); for ttl_ms one whole yes/no utterance acts without "over". Any other speech
    # disarms; {"then":"none"} disarms.
    expect: dict | None = None

    def _armed() -> dict | None:
        nonlocal expect
        if expect is not None and time.monotonic() > expect["until"]:
            logger.info("expect_yes (%s) ran out", expect["then"])
            expect = None
        return expect

    async def _expect_yes_rpc(data) -> str:
        nonlocal expect
        presence.touch()
        try:
            d = json.loads(data.payload or "{}")
            then = str(d.get("then") or "")
            root = str(d.get("root") or "")
            ttl = min(max(int(d.get("ttl_ms") or 20_000), 1_000), 120_000)
        except Exception:  # noqa: BLE001
            return "bad-payload"
        if then == "none":
            expect = None
            logger.info("expect_yes: disarmed by the phone")
            return "ok"
        if then not in ("switch", "send") or (then == "switch" and not root):
            return "bad-payload"
        expect = {"then": then, "root": root, "until": time.monotonic() + ttl / 1000}
        logger.info("expect_yes armed: then=%s root=%s ttl=%dms", then, root or "-", ttl)
        if then == "switch" and not roots.fresh():
            asyncio.ensure_future(roots.refresh())  # the yes then acts from a fresh list
        return "ok"

    # ---- C5 phone_mode (phone → agent): the phone's interaction mode, sent once the agent is in
    # the room and on every hands-free on/off. Hands-free decides whether a whole utterance can be a
    # command ("stop", "switch to thor"); a fresh room (hands-free start, every jump) knew it only
    # after the first "… over" (12-08 B4: "Switch to lab." was ordinary speech there).
    async def _phone_mode_rpc(data) -> str:
        presence.touch()
        try:
            d = json.loads(data.payload or "{}")
            mode = d.get("mode")
        except Exception:  # noqa: BLE001
            return "bad-payload"
        if mode not in ("free", "text"):
            return "bad-payload"
        _set_mode(mode, "phone_mode")
        _set_muted(mode == "free" and bool(d.get("muted")))
        return "ok"

    # ---- the mic off in hands-free (the owner's tap, the mute key, on "classic" a turn just sent): the phone's mic
    # goes off mid-word, so the silence that ends the last segment never comes — the owner would "speak" for ever and
    # the last words never reach the STT. The agent brings that silence itself, once: words said before it went off are
    # recognised and kept in the turn (only a tap on the bars or their own "over" sends them); a noise gives no words
    # and the turn closes.
    def _set_muted(on: bool) -> None:
        if on == mic["muted"]:
            return
        mic["muted"] = on
        logger.info("the phone's mic is %s", "off" if on else "on again")
        if on:
            _duck(False, "his mic is muted")
            if meter is not None:
                meter.talk_over_at = 0.0  # the reply plays to its end: its end is no pause
            asyncio.ensure_future(_end_segment())
        else:
            session.input.set_audio_enabled(True)  # a muted tap's flush may still hold the audio off

    async def _end_segment() -> None:
        for _ in range(6):
            await asyncio.sleep(MUTE_SETTLE_S)  # the last packets are still on their way
            if not mic["muted"]:
                return
            _push_silence(1.6)  # past the VAD's 0.9 s
            await asyncio.sleep(MUTE_SETTLE_S)
            if not speech["speaking"]:
                return
        if mic["muted"]:
            logger.warning("muted, and the last segment does not end — the owner's turn no longer waits for it")
            mode_state["user_speaking"] = False
            _sync_turn_state()

    def _push_silence(seconds: float) -> None:
        # what livekit's own commit flush does (audio_recognition.py _commit_user_turn), without committing
        activity = getattr(session, "_activity", None)
        rate = getattr(getattr(activity, "_audio_recognition", None), "_sample_rate", None)
        if not rate:
            return  # no audio ever came in: there is no segment to end
        frame = silence_frame(0.2, rate)
        for _ in range(round(seconds / 0.2)):
            activity.push_audio(frame)

    # ---- E1: one soft tick when the owner's turn is SENT (an "over" or a tap, with words). The agent says it, at the
    # commit itself — a backchannel, a junk word, an echo never reaches a commit, so never a tick. The tick is played by
    # the phone's speaker: its window keeps its echo out of the next turn (the cue window, see _on_transcript).
    def _send_cue(kind: str) -> None:
        if cues is not None:
            cues.opened()
        _rpc_phone("cue", json.dumps({"kind": kind}))
        _vlog("cue: %s", kind)

    async def _cue_played_rpc(data) -> str:
        """E2: the phone played its line-back notes (`ago_ms` ago): their echo is not the owner's voice."""
        presence.touch()
        try:
            d = json.loads(data.payload or "{}")
            ago = max(0.0, min(float(d.get("ago_ms") or 0) / 1000.0, 10.0))
        except Exception:  # noqa: BLE001
            return "bad-payload"
        if cues is not None:
            cues.opened(time.monotonic() - ago)
        return "ok"
    async def _conv_mode_rpc(data) -> str:
        """The A/B switch: the phone's chip, told on every flip and on every join of an agent."""
        presence.touch()
        try:
            mode = json.loads(data.payload or "{}").get("mode")
        except Exception:  # noqa: BLE001
            return "bad-payload"
        return "ok" if _set_conv(mode, "conv_mode") else "bad-payload"

    async def _line_back_rpc(data) -> str:
        """F1: the phone says it was cut off for `cut_ms` (a reconnect, the page in the background) and is back."""
        presence.touch()
        try:
            d = json.loads(data.payload or "{}")
            cut_ms = max(0, min(int(d.get("cut_ms") or 0), 600_000))
            why = str(d.get("why") or "phone")[:24]
        except Exception:  # noqa: BLE001
            return "bad-payload"
        now = time.monotonic()
        seen = line is not None and any(c["back"] is not None and now - c["back"] < 5.0 for c in line.cuts)
        if not seen:  # the agent saw the participant leave and come back itself: one cut, not two
            if cut_ms and line is not None and not line.is_open():
                _line_cut(now - cut_ms / 1000, why)
            _line_back(now, why)
        _tell_again()
        return "ok"

    ctx.room.local_participant.register_rpc_method("cue_played", _cue_played_rpc)
    ctx.room.local_participant.register_rpc_method("conv_mode", _conv_mode_rpc)
    ctx.room.local_participant.register_rpc_method("line_back", _line_back_rpc)
    ctx.room.local_participant.register_rpc_method("phone_mode", _phone_mode_rpc)
    ctx.room.local_participant.register_rpc_method("expect_yes", _expect_yes_rpc)
    ctx.room.local_participant.register_rpc_method("tts_stream", _tts_stream_rpc)
    ctx.room.local_participant.register_rpc_method("deck_state", _deck_state_rpc)
    ctx.room.local_participant.register_rpc_method("turn_open", _turn_open_rpc)
    ctx.room.local_participant.register_rpc_method("ptt_begin", _ptt_begin_rpc)
    ctx.room.local_participant.register_rpc_method("ptt_abort", _ptt_abort_rpc)
    ctx.room.local_participant.register_rpc_method("commit_turn", _commit_turn_rpc)

    # ---- keyword turn-taking (radio protocol) ----
    # Speech buffers as ONE turn no matter how long the user thinks; "over"
    # commits it and answers; "over and out" commits and returns the phone to
    # the keyboard (radio "out": no spoken reply expected — the answer still
    # lands as text in the session). VAD still segments audio for the STT,
    # but turn_detection stays manual so silence never commits anything.
    session.update_options(turn_detection="manual")
    turn_text = ""  # STT finals accumulated for the turn being buffered
    keyword_busy = False  # a commit cycle is running — ignore further "over"

    async def _ask_phone(method: str, payload: str) -> str:
        """One call to the phone. Raises when no answer came within PHONE_ANSWER_S: both of livekit's limits, or a frozen
        phone (nothing even acknowledged) takes its own 7 s."""
        return await ctx.room.local_participant.perform_rpc(
            destination_identity=human_identity, method=method, payload=payload,
            response_timeout=PHONE_ANSWER_S, max_round_trip_latency=PHONE_ANSWER_S,
        )

    def _notify_free_state(state: str, words: bool = True) -> None:
        async def _send() -> None:
            try:
                # "words": false = a bare "over", nothing was sent: the phone keeps its mic on ("classic")
                await _ask_phone("free_state", '{"state":"%s"%s}' % (state, "" if words else ',"words":false'))
            except Exception:  # noqa: BLE001 - phone may be gone; cosmetic
                pass

        asyncio.ensure_future(_send())

    def _norm(text: str) -> str:
        # punctuation → space so "over." / "over!" match
        return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", text.lower()).strip()

    def _rpc_phone(method: str, payload: str) -> None:
        async def _send() -> None:
            try:
                await _ask_phone(method, payload)
            except Exception:  # noqa: BLE001 - phone may be gone
                pass

        asyncio.ensure_future(_send())

    async def _rpc_phone_wait(method: str, payload: str) -> str | None:
        """The phone's answer to an RPC ("ok", "unknown" …), or None when none came (the phone gone,
        or already on its way to another page)."""
        try:
            return await _ask_phone(method, payload)
        except Exception as e:  # noqa: BLE001
            logger.info("%s rpc: no answer (%s)", method, str(e)[:120] or type(e).__name__)
            return None

    # ---- switch to ‹root› (C1): the phone's chat moves to that root's MAIN; no model turn
    async def _send_switch(hit: dict, heard: str) -> str | None:
        """C1 to the phone; its answer ("ok"; "unknown" from an app that does not know it)."""
        nonlocal expect
        expect = None  # a question asked before the jump is no longer the one a yes answers
        payload = json.dumps(
            {"cmd": "switch", "root": hit["root"], "home": hit["home"], "reachable": hit["reachable"], "heard": heard.strip(), "lang": hit["lang"]},
            ensure_ascii=False,
        )
        logger.info("voice command (switch → %s, home=%s, reachable=%s) from %r", hit["root"], hit["home"], hit["reachable"], heard[:80])
        ans = await _rpc_phone_wait("voice_command", payload)
        if ans not in (None, "ok"):
            logger.info("switch → %s: the phone answered %r", hit["root"], ans)
        return ans

    async def _switch_to(name: str, lang: str, heard: str) -> str | None:
        """C1 for a root the phone named (C2 then:"switch")."""
        if not roots.fresh():
            await roots.refresh()
        return await _send_switch(roots.entry(name, lang), heard)

    async def _held_turn(text: str) -> bool:
        """A held or tapped turn (OpenCodeStream._run): True when the agent took it itself — the yes
        or no an armed question waits for, or a switch command (spec S6b) — and nothing is posted."""
        nonlocal expect
        ex = _armed()
        if ex is not None:
            yn = yes_no_of(text)
            expect = None
            if yn is not None and ex["then"] == "switch":
                if not yn[0]:
                    logger.info("expect_yes: %r — no switch", text[:40])
                    return True
                return await _switch_to(ex["root"], yn[1], text) != "unknown"
            # then:"send" (a yes/no goes to the MAIN that asked, as any turn), or other speech
        hit = await roots.resolve(text)
        if hit is None:
            return False
        if await _send_switch(hit, text) == "unknown":
            logger.info("switch: the phone does not know it (an old app) — the held turn goes as words")
            return False
        return True

    def _on_refused(e: OpenCodeLLM.Delivered, text: str) -> None:
        """C4: the root this room's turn went to does not answer and nothing was sent — the phone
        says so ("Thor stopped answering; that was not sent. Back to omarchy?")."""
        if not e.root:
            logger.warning("root_unreachable without a root name — no switch_dropped")
            return
        lang = guess_lang(text)
        logger.info("turn refused: %s is not answering, nothing sent → switch_dropped (%s)", e.root, lang)
        _rpc_phone("voice_command", json.dumps({"cmd": "switch_dropped", "root": e.root, "lang": lang}, ensure_ascii=False))

    def _on_switch_tool(spoken: str) -> None:
        """MAIN's switch_root (its own decision on the owner's words): the name it gave → home's live
        root list (the same sound match as the standalone command) → C1 to this room's phone."""

        async def _go() -> None:
            if not roots.fresh():
                await roots.refresh()
            name = match_root(spoken, roots.home, list(roots.roots))
            if name is None:
                logger.info("switch_root: no root sounds like %r — nothing sent", spoken[:60])
                return
            lang = guess_lang(oc_llm.last_prompt or "")
            logger.info("switch_root from the model: %r → %s", spoken[:60], name)
            await _send_switch(roots.entry(name, lang), f"switch to {spoken}")

        asyncio.ensure_future(_go())

    oc_llm.held_turn = _held_turn
    oc_llm.on_refused = _on_refused
    oc_llm.on_switch_tool = _on_switch_tool

    # early-start speech (12-23): each completed sentence of a hands-free voice turn goes to the phone
    # (`reply_early`) while the rest is still being written — the phone speaks the reply, this agent's
    # own TTS is off. EARLY_SPEECH=0 restores today's behaviour verbatim; a phone without the method
    # (an older app) turns it off for this room after the first refusal.
    early_room = {"unsupported": False}

    async def _early_send(payload: dict) -> None:
        try:
            await _ask_phone("reply_early", json.dumps(payload, ensure_ascii=False))
        except Exception as e:  # noqa: BLE001
            if getattr(e, "code", None) == 1400:  # UNSUPPORTED_METHOD: an app without early speech
                early_room["unsupported"] = True
                logger.info("early speech: the phone has no reply_early — off for this room")
            raise

    def _early_start():
        if not _new():  # S3: early start is a rule of the new conversation; classic is today's (the reply is said whole)
            return None
        if early_speech is None or not early_speech.enabled(chosen=True) or early_room["unsupported"]:  # _new() above: the chip's yes
            return None
        if mode_state.get("mode") != "free":
            return None
        if oc_llm.early_unsure:
            logger.info("early speech: an earlier turn was cut and may still be running — this reply is said whole")
            return None
        return early_speech.EarlySender(_early_send)

    oc_llm.early_start = _early_start

    @session.on("user_state_changed")
    def _on_user_state(ev) -> None:
        logger.info("user_state → %s (deck speaking=%s)", ev.new_state, bool(mode_state.get("speaking")))
        was_owner = bool(mode_state.get("user_speaking"))
        if speech["speaking"] and ev.new_state != "speaking":
            speech["ended"] += 1
        speech["speaking"] = ev.new_state == "speaking"
        if segs is not None:
            (segs.speaking if speech["speaking"] else segs.listening)(time.monotonic())
        if _s2() and speech["speaking"]:
            _cancel_offer("he speaks again")
        if _new():
            if speech["speaking"] and mode_state.get("speaking"):
                _duck(True, "his voice over the reply")  # T4: within 0.3 s, before any word is known
            elif not speech["speaking"] and duck["on"]:
                n = duck["seq"]  # the segment ended: its final decides; no words in time → full volume again
                asyncio.get_running_loop().call_later(
                    _pending_window() + 0.5,
                    lambda: duck["on"] and duck["seq"] == n and not speech["speaking"] and _duck(False, "no words came"),
                )
        mode_state["user_speaking"] = ev.new_state == "speaking" and not (
            bool(mode_state.get("speaking")) or time.monotonic() - deck["stopped"] < ECHO_TAIL_S
        )  # the phone's own voice is never the owner's open turn
        # a segment that STARTS over the reply is speech over the reply until its final, even when
        # the final lands after the reply ended (the echo held the segment open to its end)
        if ev.new_state == "speaking":
            deck["seg_over"] = bool(mode_state.get("speaking")) or time.monotonic() - deck["stopped"] < ECHO_TAIL_S
        elif was_owner:
            owner_pending["seg_end"] = time.monotonic()
            win = _pending_window()
            owner_pending["until"] = time.monotonic() + win
            asyncio.get_running_loop().call_later(win + 0.05, _sync_turn_state)
        _sync_turn_state()

    def _clear_turn(why: str) -> None:
        # the utterance was taken (a command): if nothing else is buffered, the session's user
        # turn holds only it — clear it so the next "over" never carries it
        if not turn_text.strip():
            try:
                session.clear_user_turn()
            except Exception as e:  # noqa: BLE001
                logger.warning("%s clear: %s", why, e)

    # a switch candidate waits for the live root list (≤ 1 s): the finals that land meanwhile wait
    # behind it, so the words keep their order whatever it turns out to be
    pending: list | None = None

    @session.on("user_input_transcribed")
    def _on_transcript(ev) -> None:
        if not ev.is_final:
            return
        seg_start, seg_end = segs.take(time.monotonic()) if segs is not None else (None, time.monotonic())
        speech["finals"] = min(speech["finals"] + 1, speech["ended"])
        if owner_pending["until"] > 0.0 and owner_pending["seg_end"]:
            # how long the STT takes to answer: the next window follows it
            owner_pending["lat"] = max(owner_pending["lat"] * 0.5, time.monotonic() - owner_pending["seg_end"])
        owner_pending["until"] = 0.0  # a segment answered: its words are in (or dropped) by the end of this handler
        asyncio.get_running_loop().call_soon(_sync_turn_state)
        speaking = bool(mode_state.get("speaking"))
        over_reply = speaking or deck["seg_over"]
        heard = ev.transcript
        if over_reply and deck["text"]:
            heard = strip_echo(heard, deck["text"])
            raw_n, left = len(ev.transcript.split()), heard.split()
            if (
                left and len(left) <= 2 and raw_n >= 10 and command_of(heard, True) is None
                and parse_switch(heard) is None and not _norm(heard).endswith("over")
            ):
                heard = ""  # a word or two left over from a long echo is its residue, not the person
            if heard != ev.transcript.strip():
                logger.info("echo of the reply dropped: %r → %r", ev.transcript[:80], heard[:80])
            if not heard:
                if tap["owed"] > 0 and time.monotonic() < tap["until"]:
                    tap["owed"] -= 1  # the tapped turn's final, all echo: it is still the one owed
                _clear_turn("echo discard")
                _duck(False, "its own echo")
                return
        if (
            cues is not None and heard.strip() and not _norm(heard).endswith("over") and command_of(heard, over_reply) is None
            and cues.hit(seg_start, seg_end, turn_fixes.real_words(heard) if turn_fixes else len(heard.split()))
        ):
            # E1/E2: a word or two in a segment that sounded while the phone's own cue played = the cue's echo (the
            # recogniser's "you." on a click), never a turn. (Not one of the finals a tap still owes: those were counted
            # at the tap, before the cue's segment began.)
            _vlog("a sound that was the phone's own cue — dropped: %r", heard[:40])
            _clear_turn("cue echo")
            _duck(False, "its own cue")  # T4: a duck the cue's echo started is let go
            return
        if line is not None and heard.strip() and not _norm(heard).endswith("over") and mode_state["mode"] == "free" and not _holding():
            cut = line.classify(seg_start, seg_end, len(heard.split()))
            if cut is not None:
                # F1/F4: words the line cut off are never a turn and never an answer — nothing is sent, an open
                # question (an armed yes/no) stays open, and the owner hears once that the end was lost
                if tap["owed"] > 0 and time.monotonic() < tap["until"]:
                    tap["owed"] -= 1
                _vlog("a fragment cut by the line is dropped (%d words): %r", len(heard.split()), heard[:60])
                _clear_turn("fragment")
                _duck(False, "a fragment")
                if not cut["said"]:
                    lost["cut"] = cut
                    asyncio.get_running_loop().call_soon(_say_lost)
                return
        if tap["owed"] > 0 and time.monotonic() < tap["until"]:
            # a final of the tapped turn: the commit carries it (the session's buffer), the turn
            # state does not see it, and no "over" in it starts a second commit
            tap["owed"] -= 1
            logger.info("final of the tapped turn goes with the tap's commit (not a new turn): %r", heard[:80])
            return
        item = (ev.transcript, heard, speaking, over_reply)
        buffered["n"] += 1
        if pending is not None:
            pending.append(item)
            return
        _take(item)

    def _take(item: tuple) -> None:
        """One final (echo already off): an armed yes/no, a switch command, or what it was before."""
        nonlocal expect, pending
        transcript, heard, speaking, over_reply = item
        held = _holding()
        free = mode_state["mode"] == "free" and not held
        # an armed question acts whatever the mode (the phone arms it only in hands-free; a fresh
        # room may not know its mode yet — C5); only a hold leaves it to the release
        ex = _armed() if not held else None
        if ex is not None and not _is_noise_turn(heard):
            yn = yes_no_of(heard)
            expect = None
            if yn is None:
                logger.info("expect_yes (%s): other speech — disarmed", ex["then"])
            elif ex["then"] == "switch":
                _clear_turn("expect_yes")
                if yn[0]:
                    logger.info("expect_yes: %r → switch to %s", heard[:40], ex["root"])
                    asyncio.ensure_future(_switch_to(ex["root"], yn[1], heard))
                else:
                    logger.info("expect_yes: %r — no switch", heard[:40])
                return
            else:  # then:"send": the yes or the no goes to the MAIN that asked, like an "over"
                logger.info("expect_yes: %r → sent as the answer", heard[:40])
                _buffer_and_commit(heard, force=True)
                return
        if free and parse_switch(heard) is not None:
            pending = []
            asyncio.ensure_future(_switch_or_words(item))
            return
        _ordinary(item)

    async def _switch_or_words(item: tuple) -> None:
        nonlocal pending
        transcript, heard, speaking, over_reply = item
        try:
            try:
                hit = await roots.resolve(heard)
            except Exception as e:  # noqa: BLE001
                logger.warning("switch: %s", e)
                hit = None
            if hit is None:
                logger.info("no root sounds like %r — ordinary speech", heard[:80])
                _ordinary(item)
            else:
                _clear_turn("switch command")
                asyncio.ensure_future(_switch_then(hit, item))
        finally:
            _flush_pending()

    def _flush_pending() -> None:
        nonlocal pending
        queued, pending = pending or [], None
        for i, it in enumerate(queued):
            _take(it)
            if pending is not None:  # another candidate: the rest waits behind it
                pending.extend(queued[i + 1 :])
                break

    async def _switch_then(hit: dict, item: tuple) -> None:
        if await _send_switch(hit, item[1]) == "unknown":
            # an app that does not know the switch: the words are ordinary speech after all
            # (nothing lost, nothing acted) — they ride the next "over"
            logger.info("switch: the phone does not know it (an old app) — the words go back to the turn")
            _ordinary(item)

    def _ordinary(item: tuple) -> None:
        """A final as before the switch existed: a deck command, the playing-reply drop, the buffer
        and its keyword commit."""
        nonlocal turn_text
        transcript, heard, speaking, over_reply = item
        cmd = command_of(transcript, over_reply) or command_of(heard, over_reply)
        if cmd and mode_state["mode"] == "free":
            _clear_turn("voice command")
            _duck(False, "a command — the deck does it")  # "faster" / "slower" go on playing: at full volume
            logger.info("voice command (%s) from %r", cmd, transcript[:80])
            _rpc_phone("voice_command", '{"cmd":"%s"}' % cmd)
            return
        # while the phone speaks a reply, the owner's real words over it (D1, duplex 12-17) open their
        # turn: the phone pauses the reply on the turn_state push, the words join the turn, and the
        # reply goes on after their "over". What is not theirs — the reply's own echo (already
        # stripped above, with the residue rule), room noise — never opens it. Without the reply's
        # text the echo cannot be told from the owner: those words are dropped as before.
        if speaking and not deck["text"] and not _norm(heard).endswith("over"):
            _clear_turn("speaking discard")
            logger.info("heard over a playing reply (no text to tell its echo): dropped: %r", transcript[:80])
            return
        if over_reply and not turn_text.strip() and is_backchannel(heard) and not _norm(heard).endswith("over"):
            # "yeah" / "ok" / "mm-hmm" over the reply: an acknowledgement, not a turn — the reply goes on
            # (no turn_state push, so the phone never pauses it) and the word is not sent
            _clear_turn("backchannel")
            _duck(False, "a backchannel")
            logger.info("backchannel over the reply — it goes on: %r", heard[:40])
            return
        if _s2() and offer["on"] and _norm(heard) in slice2.SEND_ANSWERS:
            # W3: "yes" / "send" said to the card: the unsent words go; the answer word itself is not part of them
            _vlog("send? answered (%r) — sent", heard[:20])
            _clear_turn("send offer")
            _buffer_and_commit("", force=True)
            return
        if turn_fixes is not None and not turn_text.strip() and not _norm(heard).endswith("over"):
            # O3: "ok thanks" within 5 s after a reply ends, and noise or thanks over it, open no turn — unless the
            # reply asked a question: then a yes is the answer (an armed one was taken before this)
            asked = deck["text"].rstrip().endswith("?")
            after = bool(deck["stopped"]) and not mode_state.get("speaking") and time.monotonic() - deck["stopped"] < turn_fixes.O3_WINDOW_S
            ack = is_backchannel(heard) or is_thanks(heard)
            if (over_reply and (is_thanks(heard) or _is_noise_turn(heard))) or (after and ack and not asked):
                _clear_turn("o3")
                _duck(False, "a backchannel or noise")
                _vlog("%s — opens no turn: %r", "over the reply" if over_reply else "right after the reply", heard[:40])
                return
        if turn_fixes is not None and not _norm(heard).endswith("over"):
            # J1: ONE word heard over the playing reply that is no command (taken above) and no armed yes/no (taken
            # before this): "Oh." "The." "So." "Master." "Um." "嗯。" — junk of the recogniser, never a pause.
            # J2 (replay rig 12-24): the same for what the recogniser makes of a filler in two or three words ("The
            # same." "The. So."), a hyphenated sound ("Ram-Mem."), and while the reply is still being made (nothing
            # audible yet: the words would open a turn that holds it). Whatever junk an earlier word left in the turn
            # is dropped with it — filler is never left in turn_text, so the turn closes again.
            residue = turn_text.strip()
            if (
                (
                    (over_reply and turn_fixes.is_junk(heard) and (not residue or turn_fixes.is_junk(residue)))
                    # nothing audible yet: only true filler — a single real word may start a real turn
                    or (not over_reply and oc_llm.active > 0 and turn_fixes.is_filler(heard)
                        and (not residue or turn_fixes.is_filler(residue)))
                    # J3 (replay c04, 12-25): the same filler said into SILENCE (the reply ended a moment ago, nothing is
                    # being made): his onset opened the turn, the filler must not keep it open — it is no words, the
                    # turn closes again (hands-free only: elsewhere the buffer is the session's own)
                    or (not over_reply and oc_llm.active == 0 and mode_state["mode"] == "free" and turn_fixes.is_filler(heard)
                        and (not residue or turn_fixes.is_filler(residue)))
                )
            ):
                if residue:
                    turn_text = ""
                    buffered["n"] = 0
                    try:
                        session.clear_user_turn()
                    except Exception as e:  # noqa: BLE001
                        logger.warning("j2 clear: %s", e)
                _clear_turn("j1")
                _sync_turn_state()
                _duck(False, "filler")
                _vlog("filler over the reply — it goes on: %r", heard[:40])
                return
        if speaking:
            logger.info("owner's words over a playing reply — their turn opens, the reply pauses: %r", heard[:80])
        _buffer_and_commit(heard)
        if duck["on"]:
            _duck(False, "real words — the reply pauses")

    def _buffer_and_commit(heard: str, force: bool = False) -> None:
        """The words join the turn; "over" / "over and out" at its end — or `force` (the yes/no an
        armed question waits for) — commits it."""
        nonlocal turn_text, keyword_busy
        if heard.strip():
            _cancel_offer("more words")
        turn_text = f"{turn_text} {heard}".strip()
        _sync_turn_state()
        if keyword_busy:
            # a commit is flushing right now: the final it forced just landed (words that ended
            # mid-vowel just before the commit). turn_text stays cleared (commit_turn's own wipe)
            # or holds this residue — _run's protocol-only rescue ships the buffer's words either
            # way, so they never vanish (live 12-13 16:24:32 room main: a 69-char session buffer
            # never sent, the phone said "nothing heard").
            return
        norm = _norm(turn_text)
        out = norm.endswith("over and out")
        if not force and not out and not norm.endswith("over"):
            if turn_text.strip():
                _arm_offer()  # W3 (slice 2, on hold): quiet with these words unsent → "send?"
            return
        _cancel_offer("sent")
        if _s2():
            turn_push["then"] = _then_of(turn_text)
        phrase = "over and out" if out else "over" if norm.endswith("over") else "answer"
        keyword_busy = True
        oc_llm.curated = turn_text  # the words this turn is made of — never the dropped echo
        oc_llm.written_reply = out  # "over and out": the answer comes in writing (see _run)
        words = turn_text
        runs0 = oc_llm.runs
        had_words = bool(re.sub(r"\b(over and out|over)\s*$", "", norm).strip())
        if had_words:
            _send_cue("sent")  # E1: "over" sent a turn that had words (a bare "over" sent nothing)
        if meter is not None:
            meter.over(time.monotonic())  # before the close below: that turn was sent
        buffered["n"] = 0
        turn_text = ""
        _sync_turn_state()  # the turn is sent: closed (the mic stays open; what comes next is a new turn)
        # keyword turn-taking only exists in hands-free — authoritative mode
        # even if the metadata update has not landed yet. "over and out" is
        # the radio exit: its reply lands as text (never spoken) → no tag.
        if not out:
            mode_state["mode"] = "free"
        _vlog("keyword commit (%s)", phrase)
        if not out:
            # the phone shows the working state; on "classic" a turn with words also turns its mic off
            _notify_free_state("processing", had_words)

        async def _commit() -> None:
            nonlocal keyword_busy
            if out:
                # mic off on the phone FIRST (radio "out": nothing more is
                # coming) — fire & forget, the reply is not spoken anyway
                try:
                    await _ask_phone("end_free", "{}")
                except Exception as e:  # noqa: BLE001
                    logger.warning("end_free rpc: %s", e)
            try:
                # the final holding "over" just landed and the mic stays open: no detach (the
                # owner may already be saying their next turn)
                await _commit_with_flush(detach=False)
            except Exception as e:  # noqa: BLE001
                logger.warning("keyword commit: %s", e)
            finally:
                keyword_busy = False
            # words that land from here on are the NEXT turn (the buffer), never glued to this one
            if not out:
                await _confirm_commit(phrase, words, runs0)

        asyncio.ensure_future(_commit())

    # it can answer the phone now AND hears him: it says so (the app sends its calls to the job that serves; a job
    # dispatched later leaves at once). Never above the session handlers: livekit may take a second to confirm this, and
    # words recognised meanwhile found no listener (12-25: the first words of a room, lost)
    await _mark(**{SERVING_ATTR: True, WAITING_ATTR: False})

    # explicit dispatch lands the agent in the room BEFORE the phone connects,
    # and speech into an unlinked room is lost audio — wait for the human
    # (capped, so a never-arriving phone can't pin the job) before greeting
    deadline = asyncio.get_running_loop().time() + 30
    while human_identity not in {p.identity for p in ctx.room.remote_participants.values()}:
        if asyncio.get_running_loop().time() > deadline:
            break
        await asyncio.sleep(0.2)
    # the human may have joined after the dup check — their join carries the
    # current mode metadata; read it once now that they are in the room
    _set_mode(_phone_mode(), "participant metadata")
    # the person left while this job still waited for the room (their goodbye came before the
    # handlers above) or never came within the wait: leave after the tail too — a job that never
    # heard it stayed in its room for hours. NOT before the wait: starting the grace while the phone
    # was still dialling ended the job 4 s later, the moment the phone arrived (12-17 05:46: the
    # first agent after a voice switch closed 2.0 s after "ready"; the tap then met a fresh agent).
    if not presence.here(human_identity in {p.identity for p in ctx.room.remote_participants.values()}):
        asyncio.ensure_future(_human_left_grace())

    # (audio output is disabled — the greeting would synthesize into the
    # void; the phone's UI is the greeting now)
    logger.info("room '%s' ready — keyword turn-taking armed", ctx.room.name)


if __name__ == "__main__":
    # AGENT_HTTP_PORT: the worker's health/metrics http server (default 8081) —
    # a second lab worker on one box needs its own port.
    port = os.environ.get("AGENT_HTTP_PORT")
    if port:
        server._port = int(port)
    # the cgroup cpu monitor on this box flaps the load metric (impossible
    # delta warnings) -> brief "unavailable" windows eat dispatches; a lab
    # pin near 1.0 keeps the worker dispatchable
    lt = os.environ.get("AGENT_LOAD_THRESHOLD")
    if lt:
        server._load_threshold = float(lt)
    # AGENT_LOAD=off: report no cpu load at all. The cgroup monitor measures the whole user
    # session (every other process of this login), so a busy machine reads as a full worker and
    # LiveKit dispatches nothing — a box whose only voice job is this one can say so
    if os.environ.get("AGENT_LOAD") == "off":
        server._load_fnc = lambda: 0.0
    cli.run_app(server)
