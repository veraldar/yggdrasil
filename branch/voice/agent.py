"""LiveKit voice agent bridging phone audio to a local opencode server."""

import asyncio
import json
import os
import re
import time
import uuid
from typing import AsyncIterable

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
from livekit.agents.voice.room_io import RoomOptions
from livekit.plugins import openai, silero

load_dotenv()

logger = logging.getLogger("opencode-bridge")

OPENCODE_URL = os.environ.get("OPENCODE_URL", "http://127.0.0.1:4096")
VOICE_MODEL = os.environ.get("VOICE_MODEL", "opencode/ling-3.0-flash-fin-free")
SPEACHES_URL = os.environ.get("SPEACHES_URL", "http://127.0.0.1:8000/v1")
STT_MODEL = os.environ.get("STT_MODEL", "Systran/faster-whisper-small")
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
    "is meant (it may differ from the words, as in sarcasm) in a <feel> block that is never shown or "
    "spoken: the emotion it starts with on its own line, then one line per change, "
    '"exact words": emotion, optionally a stance, then </feel>; only these words, no others: '
    "emotions calm, curious, focused, determined, frustrated, proud, happy; stances sincere, sarcastic, deadpan]"
)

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
    keep_words = {"over", "out"} | {w for k in VOICE_COMMANDS for w in k.split()}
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

    @staticmethod
    def _slugify(title: str) -> str:
        import re
        return (
            re.sub(r"[^a-z0-9_-]", "", (title or "").lower().strip().replace(" ", "-"))[:60]
            or "session"
        )

    async def _ensure_session(self) -> str:
        if self._session_id is None:
            async with httpx.AsyncClient() as c:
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
                async with httpx.AsyncClient(timeout=5) as c:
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
            )
            r.raise_for_status()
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
        (a session on another root, a link that dropped mid-answer)."""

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
                headers={"Accept": "text/event-stream"},
            ) as r:
                try:
                    r.raise_for_status()
                except httpx.HTTPStatusError as e:
                    # the brain answered (a refusal, or "no answer from <root>"): never send it again
                    await r.aread()
                    try:
                        why = (r.json() or {}).get("error") or str(e)
                    except ValueError:
                        why = str(e)
                    raise OpenCodeLLM.Delivered(str(why)[:200]) from e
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
        if not send:
            logger.info("opencode bridge: turn was only the keyword, skipping")
            return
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
            try:
                async for chunk in self._oc.ask_stream(send, voice):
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
            reply = f"Sorry, talking to opencode failed: {e}"
        self._event_ch.send_nowait(
            llm.ChatChunk(id="opencode", delta=llm.ChoiceDelta(content=reply))
        )


server = AgentServer()


def tts_request(req: dict, text: str, lang: str) -> dict:
    """The app route's request for a phone's tts_stream RPC: the words, and the phone's ask for piece
    marks (`frames: true`, lib/tts-frames.ts) when it made it. The bytes come back untouched."""
    body = {"text": text, "lang": lang}
    if req.get("frames") is True:
        body["frames"] = True
    return body


def tts_answer(headers) -> dict:
    """The RPC answer: the stream's rate, and `framing: "v1"` only when the route framed it."""
    out = {"status": 200, "rate": int(headers.get("x-sample-rate") or 24000)}
    if (headers.get("x-tts-framing") or "") == "v1":
        out["framing"] = "v1"
    return out


@server.rtc_session(agent_name=os.environ.get("AGENT_NAME", "bifrost"))
async def entrypoint(ctx: JobContext) -> None:
    _api_key = "not-needed"
    # interaction mode published by the phone as participant metadata
    # ('text' | 'free') — req 10-02 mode awareness
    mode_state = {"mode": "text"}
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
        stt=openai.STT(base_url=SPEACHES_URL, api_key=_api_key, model=STT_MODEL),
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
    commit_in_flight = False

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
    def _phone_mode() -> str:
        p = ctx.room.remote_participants.get(human_identity)
        if p is None:
            return "text"
        try:
            return str((json.loads(p.metadata or "{}") or {}).get("mode") or "text")
        except Exception:  # noqa: BLE001 — malformed metadata must never kill a turn
            return "text"

    def _on_metadata_changed(participant) -> None:
        if participant.identity != human_identity:
            return
        prev = mode_state["mode"]
        mode_state["mode"] = _phone_mode()
        if mode_state["mode"] != prev:
            logger.info("mode → %s (participant metadata)", mode_state["mode"])

    ctx.room.on("participant_metadata_changed", _on_metadata_changed)
    mode_state["mode"] = _phone_mode()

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

    def _on_participant_disconnected(participant) -> None:
        if participant.identity != human_identity:
            return
        presence.left(participant.sid)
        asyncio.ensure_future(_human_left_grace())

    ctx.room.on("participant_connected", _on_participant_connected)
    ctx.room.on("participant_disconnected", _on_participant_disconnected)
    # the person left while this job still waited for the room (their goodbye came before this
    # line): leave after the tail too — a job that never heard it stayed in its room for hours
    if not presence.here(human_identity in {p.identity for p in ctx.room.remote_participants.values()}):
        asyncio.ensure_future(_human_left_grace())

    async def _ptt_begin_rpc(data) -> str:
        presence.touch()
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
    async def _commit_with_flush() -> None:
        # commit_in_flight gates the human-left grace task (it must not end
        # the job while the handoff is still running)
        nonlocal commit_in_flight
        commit_in_flight = True
        session.input.set_audio_enabled(False)
        try:
            # transcript_timeout must cover the Mac Studio batch STT POST after
            # the flush: the final landed ~4-5s after commit start (live
            # 2026-09-29 room 'bug') — at 3.0 the commit gave up EMPTY, the
            # late final hit the closed session and was skipped
            await session.commit_user_turn(transcript_timeout=8.0, stt_flush_duration=1.5)
        finally:
            session.input.set_audio_enabled(True)
            commit_in_flight = False

    async def _commit_turn_rpc(data) -> str:
        nonlocal turn_text
        presence.touch()
        # the phone can call this while the session is already closing (stale
        # room, participant disconnect race) — raising here surfaces as a raw
        # RPC error/timeout on the phone; a "not-running" answer lets it
        # self-heal by reconnecting
        oc_llm.curated = None  # a held turn is the whole buffer
        # …and it takes the hands-free keyword words with it: left in turn_text they rode the
        # next "over" a second time (owner 11-30 15:26:53 "send what you said", then 15:28:22
        # "over" sent the same 321 chars again + the new words: "653 of 331 chars")
        turn_text = ""
        try:
            await _commit_with_flush()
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
        return "ok"

    async def _ptt_abort_rpc(data) -> str:
        nonlocal turn_text
        presence.touch()
        # Discord-style slide-to-cancel: drop the buffered turn, keep keyword
        # turn-taking, commit nothing — the keyword words too (they would ride the next "over")
        turn_text = ""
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

    async def _deck_state_rpc(data) -> str:
        presence.touch()
        # the phone says when its deck speaks a reply (keywords-only window) and when it stops —
        # and, speaking, the text it speaks (its echo is dropped from what the mic heard)
        try:
            d = json.loads(data.payload)
            mode_state["speaking"] = bool(d.get("speaking"))
        except Exception:  # noqa: BLE001
            return "bad-payload"
        if mode_state["speaking"]:
            if d.get("text"):
                deck["text"] = str(d["text"])[:8000]
        else:
            deck["stopped"] = time.monotonic()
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

    ctx.room.local_participant.register_rpc_method("tts_stream", _tts_stream_rpc)
    ctx.room.local_participant.register_rpc_method("deck_state", _deck_state_rpc)
    ctx.room.local_participant.register_rpc_method("ptt_begin", _ptt_begin_rpc)
    ctx.room.local_participant.register_rpc_method("ptt_abort", _ptt_abort_rpc)
    ctx.room.local_participant.register_rpc_method("commit_turn", _commit_turn_rpc)
    # it can answer the phone now: it says so (the app sends its calls to the job that serves;
    # a job dispatched later leaves at once)
    await _mark(**{SERVING_ATTR: True, WAITING_ATTR: False})

    # ---- keyword turn-taking (radio protocol) ----
    # Speech buffers as ONE turn no matter how long the user thinks; "over"
    # commits it and answers; "over and out" commits and returns the phone to
    # the keyboard (radio "out": no spoken reply expected — the answer still
    # lands as text in the session). VAD still segments audio for the STT,
    # but turn_detection stays manual so silence never commits anything.
    session.update_options(turn_detection="manual")
    turn_text = ""  # STT finals accumulated for the turn being buffered
    keyword_busy = False  # a commit cycle is running — ignore further "over"

    def _notify_free_state(state: str) -> None:
        async def _send() -> None:
            try:
                await ctx.room.local_participant.perform_rpc(
                    destination_identity=human_identity,
                    method="free_state",
                    payload='{"state":"%s"}' % state,
                    response_timeout=4_000,
                )
            except Exception:  # noqa: BLE001 - phone may be gone; cosmetic
                pass

        asyncio.ensure_future(_send())

    def _norm(text: str) -> str:
        # punctuation → space so "over." / "over!" match
        return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", text.lower()).strip()

    def _rpc_phone(method: str, payload: str) -> None:
        async def _send() -> None:
            try:
                await ctx.room.local_participant.perform_rpc(
                    destination_identity=human_identity, method=method, payload=payload, response_timeout=4_000
                )
            except Exception:  # noqa: BLE001 - phone may be gone
                pass

        asyncio.ensure_future(_send())

    @session.on("user_state_changed")
    def _on_user_state(ev) -> None:
        # a segment that STARTS over the reply is speech over the reply until its final, even when
        # the final lands after the reply ended (the echo held the segment open to its end)
        if ev.new_state == "speaking":
            deck["seg_over"] = bool(mode_state.get("speaking")) or time.monotonic() - deck["stopped"] < ECHO_TAIL_S

    @session.on("user_input_transcribed")
    def _on_transcript(ev) -> None:
        nonlocal turn_text, keyword_busy
        if not ev.is_final:
            return
        speaking = bool(mode_state.get("speaking"))
        over_reply = speaking or deck["seg_over"]
        heard = ev.transcript
        if over_reply and deck["text"]:
            heard = strip_echo(heard, deck["text"])
            raw_n, left = len(ev.transcript.split()), heard.split()
            if left and len(left) <= 2 and raw_n >= 10 and command_of(heard, True) is None and not _norm(heard).endswith("over"):
                heard = ""  # a word or two left over from a long echo is its residue, not the person
            if heard != ev.transcript.strip():
                logger.info("echo of the reply dropped: %r → %r", ev.transcript[:80], heard[:80])
            if not heard:
                if not turn_text.strip():
                    try:
                        session.clear_user_turn()
                    except Exception as e:  # noqa: BLE001
                        logger.warning("echo discard: %s", e)
                return
        cmd = command_of(ev.transcript, over_reply) or command_of(heard, over_reply)
        if cmd and mode_state["mode"] == "free":
            # the command was the whole utterance: if nothing else is buffered, the session's
            # user turn holds only it — clear it so the next "over" never carries it
            if not turn_text.strip():
                try:
                    session.clear_user_turn()
                except Exception as e:  # noqa: BLE001
                    logger.warning("voice command clear: %s", e)
            logger.info("voice command (%s) from %r", cmd, ev.transcript[:80])
            _rpc_phone("voice_command", '{"cmd":"%s"}' % cmd)
            return
        # while the phone speaks a reply only keywords count (owner 11-13 r2): speech that is
        # neither a command nor ends in "over" is room noise or the reply's own echo — dropped
        # (a segment that began over the reply but ends after it keeps its words, echo removed:
        # the person may have started their next turn over the reply's last words)
        if speaking and not _norm(heard).endswith("over"):
            if not turn_text.strip():
                try:
                    session.clear_user_turn()
                except Exception as e:  # noqa: BLE001
                    logger.warning("speaking discard: %s", e)
            logger.info("heard over a playing reply, not a keyword — dropped: %r", ev.transcript[:80])
            return
        turn_text = f"{turn_text} {heard}".strip()
        if keyword_busy:
            return
        norm = _norm(turn_text)
        out = norm.endswith("over and out")
        if not out and not norm.endswith("over"):
            return
        phrase = "over and out" if out else "over"
        keyword_busy = True
        oc_llm.curated = turn_text  # the words this turn is made of — never the dropped echo
        oc_llm.written_reply = out  # "over and out": the answer comes in writing (see _run)
        turn_text = ""
        # keyword turn-taking only exists in hands-free — authoritative mode
        # even if the metadata update has not landed yet. "over and out" is
        # the radio exit: its reply lands as text (never spoken) → no tag.
        if not out:
            mode_state["mode"] = "free"
        logger.info("keyword commit (%s)", phrase)
        if not out:
            # phone mutes the mic NOW and shows the working animation; the
            # phone itself unmutes when it has finished SPEAKING the reply
            # (playback end → mic back — agent audio output is off)
            _notify_free_state("processing")

        async def _commit() -> None:
            nonlocal keyword_busy
            if out:
                # mic off on the phone FIRST (radio "out": nothing more is
                # coming) — fire & forget, the reply is not spoken anyway
                try:
                    await ctx.room.local_participant.perform_rpc(
                        destination_identity=human_identity,
                        method="end_free",
                        payload="{}",
                        response_timeout=4_000,
                    )
                except Exception as e:  # noqa: BLE001
                    logger.warning("end_free rpc: %s", e)
            try:
                await _commit_with_flush()
            except Exception as e:  # noqa: BLE001
                logger.warning("keyword commit: %s", e)
            finally:
                keyword_busy = False

        asyncio.ensure_future(_commit())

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
    mode_state["mode"] = _phone_mode()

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
