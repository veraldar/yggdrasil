# run: cd branch/voice && uv run --with pytest pytest -q test_root_switch.py
#      or: uv run python test_root_switch.py   (exit 0 = green)
#      AGENT_DIR=<dir holding another agent.py> … runs the same scenarios against that copy (A/B)
"""Switch roots by voice, slice 1 — the voice agent's part (plan contracts C1, C2, C4; spec S1b, S5b, S6b).

Pure parts: the switch form (verbs EN/FR, fillers), the name matched by sound against the live root
list (sound-alike table keyed by live names, hyphen said as a space, "main/home/back" = home, a
conservative fuzzy match), yes/no, the language guess, and the root list cache (TTL, refetch on a
miss, a failed or slow fetch keeps the last list without blocking the loop).

Room parts: the REAL entrypoint against a fake room / AgentSession (as test_keyword_buffer.py) and a
fake brain on loopback (GET /root, POST /session/<id>/message). A commit runs the real
OpenCodeStream over the session's buffered words, so a held turn takes the agent's real path.
  S*  C1 to the phone (payload, FR, unreachable, home from a root's room, not hands-free, not a
      root, order of the words kept, while a reply plays, the reply's own echo, "unknown" → words back)
  H*  held mic: a switch command acts on release with no brain POST; other held turns go as before
  Y*  C2 expect_yes: arm / act / disarm / ttl / none / echo / held
  D*  C4: a refusal with code root_unreachable and sent:false → switch_dropped; other refusals unchanged
"""
import asyncio
import json
import os
import sys
import threading
import time
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if os.environ.get("AGENT_DIR"):
    sys.path.insert(0, os.environ["AGENT_DIR"])
os.environ["AGENT_TTS"] = "off"

import agent  # noqa: E402
from agent import RootList, guess_lang, match_root, parse_switch, strip_echo, switch_tool_root, yes_no_of  # noqa: E402
from livekit.agents.llm import ChatContext  # noqa: E402
from livekit.agents.types import APIConnectOptions  # noqa: E402

HOME = "omarchy"
LIVE = ["debian-box", "hub", "loki", "omarchy-lab", "thor"]

# ---------------------------------------------------------------- pure: the switch form + the name


def sw(text, home=HOME, roots=LIVE):
    c = parse_switch(text)
    return match_root(c[0], home, roots) if c else None


def test_sound_alikes_and_names():
    cases = {
        # every sound-alike of the spec (S1b), with a verb
        "switch to tour": "thor", "switch to tor": "thor", "switch to four": "thor", "switch to 4": "thor",
        "switch to low key": "loki", "switch to lucky": "loki",
        "switch to main": HOME, "switch to home": HOME, "go back to back": HOME, "switch to omarchy": HOME,
        "switch to lab": "omarchy-lab", "switch to debian": "debian-box",
        # canonical names, a hyphen said as a space (or written as the STT likes)
        "switch to thor": "thor", "switch to loki": "loki", "switch to hub": "hub",
        "switch to omarchy lab": "omarchy-lab", "switch to Omarchy-Lab.": "omarchy-lab",
        "switch to debian box": "debian-box", "switch to debian-box": "debian-box",
        # every EN verb
        "switch over to thor": "thor", "talk to thor": "thor", "go to thor": "thor", "go back to main": HOME,
        "back to main": HOME, "take me to the lab": "omarchy-lab",
        # every FR verb (accents or not, "au" = "à le", an article)
        "Passe à Thor.": "thor", "passe a thor": "thor", "passe au lab": "omarchy-lab", "passe sur loki": "loki",
        "va sur le lab": "omarchy-lab", "bascule sur hub": "hub", "bascule vers debian box": "debian-box",
        "parle à thor": "thor", "retour à main": HOME, "retour au main": HOME, "retourne sur thor": "thor",
        "retour à la maison": HOME,
        # fillers and the radio "over" around it
        "Okay, switch to Thor please.": "thor", "um, switch to tour, over": "thor", "so go to main now": HOME,
        "euh passe à thor merci": "thor",
        # the home root without verb + name, "thor's main"
        "go home": HOME, "switch back": HOME, "take me home": HOME, "switch to Thor's main": "thor",
        # a conservative sound match beyond the table (one live name, close)
        "switch to omarki": HOME, "switch to debian boxes": "debian-box", "switch to thore": "thor",
    }
    bad = {t: (sw(t), want) for t, want in cases.items() if sw(t) != want}
    assert not bad, bad


def test_owner_phrasings_1209():
    # the owner's own words, 12-09 05:45-05:46 (voice-agent.log): "Can you switch to Loki? Switch to Loki."
    # worked only by luck (the second sentence), "Switch to the main home." was taken for ordinary speech
    cases = {
        "Switch to the main home.": HOME, "switch to the main home over": HOME, "switch to main home": HOME,
        "switch to home main": HOME, "switch to the home": HOME, "switch to my main": HOME, "go back to the main": HOME,
        "switch back to main": HOME, "switch back to the main home": HOME, "take me back to main": HOME,
        "switch to the main session": HOME, "switch to the home root": HOME, "switch to main omarchy": HOME,
        "switch to omarchy main": HOME, "back to the main home please": HOME, "come back to main": HOME,
        "Can you switch to Loki?": "loki", "Can you switch to Loki? Switch to Loki.": "loki",
        # the owner's 05:47:26 turn, as the STT merged it: the same wish three times, reworded
        "Switch to the main home. Switch to the main home. Switch to home.": HOME,
        "Switch to thor. No, switch to loki.": None,  # a "no" sentence is no command: stays speech
        "Switch to thor. Switch to loki.": "loki",  # the last command wins
        "Switch to loki. And then check the build.": None,
        "could you switch to thor please": "thor", "let's go to the lab": "omarchy-lab", "please switch to hub": "hub",
        "switch to thor's": "thor", "switch to loki's main session": "loki", "switch to the lab root": "omarchy-lab",
        "switch to hub's main": "hub", "Okay. Switch to thor.": "thor", "jump to loki": "loki",
        "tu peux passer sur thor": None,  # an infinitive is not one of the FR verbs: stays speech
        "reviens sur main": HOME, "ramène-moi à la maison": HOME, "on passe sur loki": "loki",
    }
    bad = {t: (sw(t), want) for t, want in cases.items() if sw(t) != want}
    assert not bad, bad


def test_owner_phrasings_1209_afternoon():
    # the owner's standalone misses at 15:39-15:45: "switch me to", "the main O'Marchi" (the STT's omarchy)
    assert sw("Can you switch me to the hub?") == "hub"
    assert sw("Switch to the main O'Marchi.") == HOME
    assert sw("Put me on thor.") == "thor"
    assert sw("Mets-moi sur loki.") == "loki"
    assert sw("switch me to the main") == HOME
    # a switch inside other speech is NOT a command for the agent (owner 12-09: MAIN reads the text
    # and decides, with its switch_root tool) — it is ordinary speech
    assert parse_switch("No, it's fine. Just leave it here. Can you switch me to the hub?") is None


def test_switch_tool_part():
    """switch_tool_root: only MAIN's completed switch_root on a SPOKEN turn moves the phone."""
    def part(**kw):
        st = {"status": kw.get("status", "completed"), "input": {"root": "hub"}, "metadata": {"switch_root": "hub", "spoken": kw.get("spoken", True)}}
        return {"type": "tool", "tool": kw.get("tool", "switch_root"), "state": st}

    assert switch_tool_root(part()) == "hub"
    assert switch_tool_root(part(spoken=False)) is None  # typed turn: the brain said nothing moved
    assert switch_tool_root(part(status="running")) is None
    assert switch_tool_root(part(tool="session_send")) is None
    assert switch_tool_root({"type": "text", "text": "switch to hub"}) is None
    assert switch_tool_root(None) is None


def test_lang_of_the_verb():
    assert parse_switch("switch to tour")[1] == "en"
    assert parse_switch("Passe à Thor.")[1] == "fr"
    assert parse_switch("retourne sur le lab")[1] == "fr"


def test_no_command():
    # ordinary speech stays ordinary speech (today's behaviour)
    for t in ["switch to dark mode", "go to sleep", "talk to me", "Switch to dark mode.", "go to bed", "go to work",
              "talk to her", "back to work", "go to the store", "switch to english", "talk to thor about the build",
              "go to line 42", "switch to light mode", "go to the lab results", "talk to luke", "go to door",
              "thor", "switch", "switch to", "tell me about thor", "can you switch to thor and check the logs",
              "switch back to work", "move to the next step", "change to english", "jump to line 42",
              "switch to the main menu", "go back to the main point", "can you tell me about loki"]:
        assert sw(t) is None, (t, sw(t))


def test_name_not_in_the_live_list():
    without_thor = [n for n in LIVE if n != "thor"]
    assert sw("switch to tour", roots=without_thor) is None  # the table is used only for live names
    assert sw("switch to thor", roots=without_thor) is None
    assert sw("switch to lab", roots=["thor"]) is None
    assert sw("switch to debian", roots=[]) is None
    # …and home is always there, whatever its name
    assert sw("switch to main", home="twin-home", roots=[]) == "twin-home"
    assert sw("go back to home", home="twin-home", roots=["thor"]) == "twin-home"


def test_nearest_root_1223():
    # owner 12-23 21:1x: the STT wrote "Omachi" 3 of 4 times — the one live name near in letters and sound
    live = ["hub", "loki", "net", "omarchy-lab", "thor-2"]
    assert sw("Switch to Omachi.", roots=live) == HOME
    assert sw("switch to omachi lab", roots=live) == "omarchy-lab"
    assert sw("Switch to Omachi.", roots=LIVE) == HOME
    # nothing near enough: still no guess
    for t in ["switch to mochi", "switch to kitchen", "switch to lokey", "switch to dark mode"]:
        assert sw(t, roots=live) is None, (t, sw(t, roots=live))
    # two names equally near: no guess
    assert sw("switch to marlo", home="h0", roots=["marco", "marla"]) is None


def test_ambiguous_fuzzy_is_none():
    # "mire" is one letter off both "mira" and "miro" and sounds like both: no guess
    assert sw("switch to mire", home="h0", roots=["mira", "miro"]) is None
    assert sw("switch to mira", home="h0", roots=["mira", "miro"]) == "mira"  # the exact name still works
    assert sw("switch to miri", home="h0", roots=["mira"]) == "mira"  # one close name: it


def test_yes_no():
    yes = ["yes", "Yes.", "yeah", "yep", "sure", "okay", "OK.", "please do", "yes please", "Yes, over.", "okay yes",
           "oui", "Ouais.", "d'accord", "oui merci"]
    no = ["no", "nope", "not now", "No thanks.", "non", "Non merci."]
    for t in yes:
        assert yes_no_of(t) is not None and yes_no_of(t)[0] is True, t
    for t in no:
        assert yes_no_of(t) is not None and yes_no_of(t)[0] is False, t
    assert yes_no_of("oui")[1] == "fr" and yes_no_of("d'accord")[1] == "fr" and yes_no_of("yes")[1] == "en"
    for t in ["yes I think so", "no idea what you mean", "so", "please", "tell me more", ""]:
        assert yes_no_of(t) is None, t


def test_yes_survives_the_echo():
    reply = "Thor here, two jobs running, both quiet. Want a summary?"
    assert strip_echo("want a summary yes", reply) == "yes"
    # a single word between two echo runs is the person's when it is a yes/no (else the STT's variant)
    assert strip_echo("two jobs running yes quiet want a summary", reply) == "yes"


def test_guess_lang():
    assert guess_lang("est-ce que tu peux regarder le build") == "fr"
    assert guess_lang("can you look at the build") == "en"
    assert guess_lang("") == "en"


# ---------------------------------------------------------------- the fake brain

ROOT = {"name": HOME, "roots": [{"name": n, "reachable": n != "loki"} for n in LIVE]}
BRAIN = {"root": "ok", "msg": "ok"}  # root: ok | fail | hang · msg: ok | unreachable | refuse | sent_true
GETS: list = []
POSTS: list = []
MODALITY: list = []  # each POST's `modality` ("voice" = the brain answers it aloud)

UNREACHABLE = {"error": "thor is not answering", "code": "root_unreachable", "root": "thor", "sent": False}


class Brain(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        GETS.append(self.path)
        if self.path == "/root":
            if BRAIN["root"] == "hang":
                time.sleep(3)
                return self._json(200, ROOT)
            if BRAIN["root"] == "fail":
                return self._json(500, {"error": "boom"})
            return self._json(200, ROOT)
        return self._json(200, {"id": "ses_x"})

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        if "/message" not in self.path:
            return self._json(200, {"id": "ses_x"})
        POSTS.append(" ".join(p.get("text", "") for p in body.get("parts", [])))
        MODALITY.append(body.get("modality"))
        m = BRAIN["msg"]
        if m == "unreachable":
            return self._json(503, UNREACHABLE)
        if m == "sent_true":
            return self._json(503, {**UNREACHABLE, "sent": True})
        if m == "refuse":
            return self._json(502, {"error": "no answer from lab"})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        if isinstance(m, dict) and "switch_root" in m:  # MAIN decided to switch (its tool)
            part = {"type": "tool", "tool": "switch_root", "state": {"status": m.get("status", "completed"), "input": {"root": m["switch_root"]},
                    "metadata": {"switch_root": m["switch_root"], "spoken": m.get("spoken", True)}}}
            self.wfile.write(b"event: message.part.updated\ndata: " + json.dumps({"sessionID": "ses_x", "part": part}).encode() + b"\n\n")
            self.wfile.write(b'event: message.part.delta\ndata: {"sessionID":"ses_x","text":"(quiet)"}\n\n')
        else:
            self.wfile.write(b'event: message.part.delta\ndata: {"sessionID":"ses_x","text":"ok."}\n\n')
        self.wfile.flush()
        self.connection.shutdown(2)


class Quiet(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        pass  # a client that hangs up early (the SSE reply is cut on purpose)


SRV = Quiet(("127.0.0.1", 0), Brain)
threading.Thread(target=SRV.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{SRV.server_port}"


def reset_brain():
    BRAIN.update(root="ok", msg="ok")
    ROOT["name"] = HOME
    ROOT["roots"] = [{"name": n, "reachable": n != "loki"} for n in LIVE]
    GETS.clear()
    POSTS.clear()
    MODALITY.clear()


# ---------------------------------------------------------------- the root list cache


def test_root_list_ttl_and_refetch_on_miss():
    reset_brain()

    async def run():
        rl = RootList(BASE)
        hit = await rl.resolve("switch to tour")
        assert hit == {"root": "thor", "home": False, "reachable": True, "lang": "en"}, hit
        assert rl.fetches == 1
        assert (await rl.resolve("go to lucky")) == {"root": "loki", "home": False, "reachable": False, "lang": "en"}
        assert rl.fetches == 1, "fresh (≤ 10 s): no second fetch"
        assert (await rl.resolve("switch to main"))["home"] is True
        assert rl.fetches == 1
        # stale → fetched again
        rl.at = time.monotonic() - RootList.TTL_S - 1
        await rl.resolve("switch to thor")
        assert rl.fetches == 2
        # a root that joined a moment ago: a miss on the fresh list fetches once more
        ROOT["roots"].append({"name": "vanta", "reachable": True})
        assert (await rl.resolve("switch to vanta"))["root"] == "vanta"
        assert rl.fetches == 3
        # a miss that is no root: one refetch, then no
        assert (await rl.resolve("switch to dark mode")) is None
        assert rl.fetches == 4
        # not the switch form: no fetch at all
        assert (await rl.resolve("tell me about thor")) is None
        assert rl.fetches == 4

    asyncio.run(run())


def test_root_list_failure_keeps_the_last_list():
    reset_brain()

    async def run():
        rl = RootList(BASE)
        assert (await rl.resolve("switch to thor"))["root"] == "thor"
        BRAIN["root"] = "fail"
        rl.at = time.monotonic() - RootList.TTL_S - 1
        hit = await rl.resolve("switch to tour")
        assert hit is not None and hit["root"] == "thor", hit
        assert rl.home == HOME and "thor" in rl.roots
        # never fetched and the brain fails: nothing to match, no command
        rl2 = RootList(BASE)
        assert (await rl2.resolve("switch to thor")) is None

    asyncio.run(run())


def test_root_list_slow_brain_never_blocks():
    reset_brain()

    async def run():
        rl = RootList(BASE)
        await rl.refresh()
        BRAIN["root"] = "hang"
        rl.at = time.monotonic() - RootList.TTL_S - 1
        ticks = 0

        async def ticker():
            nonlocal ticks
            while True:
                await asyncio.sleep(0.05)
                ticks += 1

        t = asyncio.ensure_future(ticker())
        t0 = time.monotonic()
        hit = await rl.resolve("switch to thor")
        took = time.monotonic() - t0
        t.cancel()
        assert hit is not None and hit["root"] == "thor", hit  # the last list
        assert took < 1.6, took  # one bounded fetch (~1 s), never the brain's 3 s
        assert ticks >= 10, ticks  # the loop kept running meanwhile

    asyncio.run(run())


# ---------------------------------------------------------------- the room (real entrypoint, fakes)

RPC_ANSWERS: dict = {}  # method → answer ("ok" default) or an Exception to raise


class FakeInput:
    def set_audio_enabled(self, on):
        pass


class FakeSession:
    """AgentSession as the entrypoint uses it. Its user turn buffers every final it hears (as the
    real one does, whatever the agent's handler does with it); a commit runs the real LLM node."""

    last = None

    def __init__(self, **kw):
        self.llm = kw["llm"]
        self.handlers = {}
        self.input = FakeInput()
        self.commits = []
        self.buffer = []
        self.clears = 0
        self.ctx = ChatContext()
        FakeSession.last = self

    def on(self, ev, cb=None):
        if cb is not None:
            self.handlers.setdefault(ev, []).append(cb)
            return cb

        def deco(f):
            self.handlers.setdefault(ev, []).append(f)
            return f

        return deco

    async def start(self, **kw):
        pass

    def update_options(self, **kw):
        pass

    def clear_user_turn(self):
        self.buffer = []
        self.clears += 1

    async def commit_user_turn(self, **kw):
        text, self.buffer = " ".join(self.buffer).strip(), []
        curated = self.llm.curated
        self.commits.append(curated)
        if not text and curated is None:
            return  # a hold that caught nothing
        self.ctx.add_message(role="user", content=text or curated)
        s = agent.OpenCodeStream(llm=self.llm, chat_ctx=self.ctx, tools=[], conn_options=APIConnectOptions(max_retry=0))
        async for _ in s:
            pass

    def emit(self, ev, obj):
        if ev == "user_input_transcribed" and obj.is_final:
            self.buffer.append(obj.transcript)
        for f in self.handlers.get(ev, []):
            f(obj)


class FakeLocal:
    identity = "agent-test"

    def __init__(self):
        self.rpcs = {}
        self.sent = []  # (method, payload) the agent sent to the phone

    async def set_attributes(self, attrs):
        pass

    def register_rpc_method(self, name, fn):
        self.rpcs[name] = fn

    async def perform_rpc(self, **kw):
        self.sent.append((kw["method"], kw["payload"]))
        ans = RPC_ANSWERS.get(kw["method"], "ok")
        if isinstance(ans, Exception):
            raise ans
        return ans


class FakeRoom:
    """The app's room: the person's participant carries NO metadata (the app never sets it; its
    token cannot) unless a test gives one. `present=False`: the person joins later (`join()`)."""

    def __init__(self, name, metadata=None, present=True):
        self.name = name
        self.local_participant = FakeLocal()
        meta = json.dumps({"mode": metadata}) if metadata else ""
        self.human = types.SimpleNamespace(identity=f"user_{name}", sid="PA_human", metadata=meta, attributes={})
        self.remote_participants = {}
        if present:
            self.join()

    def join(self):
        self.remote_participants[self.human.identity] = self.human

    def on(self, ev, cb=None):
        return cb if cb is not None else (lambda f: f)


class FakeCtx:
    def __init__(self, name, metadata=None, present=True):
        self.room = FakeRoom(name, metadata, present)

    def shutdown(self, reason=""):
        pass


class Rig:
    def __init__(self, s, local):
        self.s, self.local = s, local

    def say(self, text):
        self.s.emit("user_input_transcribed", types.SimpleNamespace(is_final=True, transcript=text))

    async def rpc(self, method, payload=None, raw=None):
        data = types.SimpleNamespace(payload=raw if raw is not None else json.dumps(payload or {}), caller_identity="user_x")
        return await self.local.rpcs[method](data)

    def to_phone(self, method="voice_command"):
        return [json.loads(p) for m, p in self.local.sent if m == method]

    def states(self):
        return [json.loads(p)["state"] for m, p in self.local.sent if m == "free_state"]


def fakes():
    reset_brain()
    RPC_ANSWERS.clear()
    agent.OPENCODE_URL = BASE
    agent.AgentSession = FakeSession
    agent.silero.VAD.load = lambda **kw: None
    agent.openai.STT = lambda **kw: None
    agent.RoomOptions = lambda **kw: None
    agent.Agent = lambda **kw: None


def rig_of(ctx):
    s = FakeSession.last

    async def sid():
        return "ses_x"

    s.llm._ensure_session = sid
    return Rig(s, ctx.room.local_participant)


async def boot(room="main", mode="free", stream=True, metadata=None):
    """A FRESH room, as the app makes it (no metadata); `mode`: what the phone then says with the
    phone_mode RPC (C5) — None: nothing said."""
    fakes()
    os.environ["AGENT_STREAM_TTS"] = "1" if stream else "0"
    ctx = FakeCtx(room, metadata)
    await agent.entrypoint(ctx)
    r = rig_of(ctx)
    if mode is not None:
        assert await r.rpc("phone_mode", {"mode": mode}) == "ok"
    return r


async def settle(cond=None, timeout=3.0):
    """Until `cond` holds (True) or `timeout` (False); no `cond`: a moment for whatever is on its way."""
    if cond is None:
        await asyncio.sleep(0.3)
        return True
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        await asyncio.sleep(0.03)
        if cond is not None and cond():
            await asyncio.sleep(0.05)
            return True
    return cond is None


def C1(root, home, reachable, heard, lang="en"):
    return {"cmd": "switch", "root": root, "home": home, "reachable": reachable, "heard": heard, "lang": lang}


def room_test(fn):
    def run():
        asyncio.run(fn())

    run.__name__ = fn.__name__
    run.__doc__ = fn.__doc__
    return run


@room_test
async def test_S1_hands_free_switch_sends_C1():
    """hands-free "Switch to tour." → C1 thor; the user turn cleared; no model turn."""
    r = await boot()
    r.say("Switch to tour.")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1("thor", False, True, "Switch to tour.")], r.to_phone()
    assert r.s.buffer == [] and r.s.clears >= 1
    r.say("next question over")
    await settle(lambda: POSTS)
    assert POSTS == ["next question"], POSTS  # the command never rides the next "over"
    assert r.s.commits == ["next question over"], r.s.commits


@room_test
async def test_T1_main_decides_to_switch_with_its_tool():
    """12-09 15:39: "No, it's fine. Just leave it here. Can you switch me to the hub?" said inside a
    conversation → it goes to MAIN as a turn (the agent no longer guesses); MAIN calls switch_root
    (the hub) → the reply stream carries the tool → C1 hub to THIS phone."""
    r = await boot()
    BRAIN["msg"] = {"switch_root": "the hub"}
    r.say("No, it's fine. Just leave it here. Can you switch me to the hub? over")
    assert await settle(lambda: r.to_phone())
    assert POSTS == ["No, it's fine. Just leave it here. Can you switch me to the hub?"], POSTS
    assert r.to_phone() == [C1("hub", False, True, "switch to the hub")], r.to_phone()


@room_test
async def test_T2_typed_or_unknown_switch_tool_moves_nothing():
    r = await boot()
    BRAIN["msg"] = {"switch_root": "hub", "spoken": False}
    r.say("tell me how to switch over")
    await settle(lambda: POSTS)
    await asyncio.sleep(0.3)
    assert r.to_phone() == [], r.to_phone()
    POSTS.clear()
    BRAIN["msg"] = {"switch_root": "dark mode"}  # MAIN named no root: nothing is sent
    r.say("whatever over")
    await settle(lambda: POSTS)
    await asyncio.sleep(0.3)
    assert r.to_phone() == [], r.to_phone()


@room_test
async def test_S1_switch_in_the_middle_stays_speech():
    r = await boot()
    r.say("Switch to thor and ask it about the logs over")
    await settle(lambda: POSTS)
    assert r.to_phone() == [], r.to_phone()
    assert POSTS == ["Switch to thor and ask it about the logs"], POSTS


@room_test
async def test_S1_french_and_unreachable():
    r = await boot()
    r.say("Passe à Thor.")
    r.say("Switch to Loki.")  # loki is off: the phone says so, no jump (its own job; the flag is the brain's)
    assert await settle(lambda: len(r.to_phone()) == 2)
    assert r.to_phone() == [C1("thor", False, True, "Passe à Thor.", "fr"), C1("loki", False, False, "Switch to Loki.")], r.to_phone()


@room_test
async def test_S1_home_from_a_root_room():
    """On thor's MAIN (its proxy room at home), "main" / "back" / "omarchy" still mean home."""
    r = await boot(room="ses_proxy_thor")
    r.say("Switch to main.")
    r.say("go back to omarchy")
    assert await settle(lambda: len(r.to_phone()) == 2)
    assert r.to_phone() == [C1(HOME, True, True, "Switch to main."), C1(HOME, True, True, "go back to omarchy")]


@room_test
async def test_S1_not_a_root_is_ordinary_speech():
    r = await boot()
    r.say("switch to dark mode")
    r.say("and make it blue over")  # lands while the list is fetched: its words wait behind
    await settle(lambda: POSTS)
    assert r.to_phone() == [], r.to_phone()
    assert r.s.commits == ["switch to dark mode and make it blue over"], r.s.commits
    assert POSTS == ["switch to dark mode and make it blue"], POSTS
    for t in ["go to sleep over", "talk to me over"]:
        POSTS.clear()
        r.say(t)
        await settle(lambda: POSTS)
        assert POSTS == [t[: -len(" over")]], POSTS
    assert r.to_phone() == []


@room_test
async def test_S1_text_mode_transcripts_do_not_switch():
    r = await boot(mode="text")
    r.say("switch to thor")
    await settle()
    assert r.to_phone() == [], "outside hands-free a final is no command (a held turn decides on release)"


@room_test
async def test_S1_while_a_reply_plays_and_its_echo():
    r = await boot()
    await r.rpc("deck_state", {"speaking": True, "text": "You can switch to Thor any time, it is idle and waiting for you."})
    # the reply's own words through the speaker: echo, never a command
    r.say("switch to thor any time")
    await settle()
    assert r.to_phone() == [], r.to_phone()
    # the person, over the reply: acts (the phone stops the reply)
    r.say("go back to main")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1(HOME, True, True, "go back to main")]
    # two words left after a long echo are no residue when they are a switch command
    r.say("You can switch to Thor any time, it is idle and waiting go home")
    assert await settle(lambda: len(r.to_phone()) == 2)
    assert r.to_phone()[1] == C1(HOME, True, True, "go home"), r.to_phone()


@room_test
async def test_S1_old_app_unknown_puts_the_words_back():
    r = await boot()
    RPC_ANSWERS["voice_command"] = "unknown"
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    await settle()
    r.say("please over")
    await settle(lambda: POSTS)
    assert r.s.commits == ["switch to thor please over"], r.s.commits
    assert POSTS == ["switch to thor please"], POSTS


@room_test
async def test_S1_phone_gone_is_not_unknown():
    """No answer (the phone already on its way to the other page) is not "unknown": nothing goes back."""
    r = await boot()
    RPC_ANSWERS["voice_command"] = TimeoutError("rpc timeout")
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    r.say("over")
    await settle()
    assert POSTS == [], POSTS


@room_test
async def test_H1_held_switch_acts_on_release():
    """A held turn whose words are a switch command: C1 on release, no POST to the brain."""
    for mode in ("text", "free"):
        r = await boot(mode=mode)
        await r.rpc("ptt_begin")
        r.say("Switch to tour.")
        await settle()
        assert r.to_phone() == [], (mode, "nothing acts while the mic is held")
        assert await r.rpc("commit_turn") == "ok"
        assert r.to_phone() == [C1("thor", False, True, "Switch to tour.")], (mode, r.to_phone())
        assert POSTS == [], (mode, POSTS)


@room_test
async def test_H2_held_other_turns_go_as_before():
    r = await boot(mode="text")
    await r.rpc("ptt_begin")
    r.say("tell me about thor")
    await r.rpc("commit_turn")
    assert POSTS == ["tell me about thor"], POSTS
    await r.rpc("ptt_begin")
    r.say("switch to dark mode")
    await r.rpc("commit_turn")
    assert POSTS == ["tell me about thor", "switch to dark mode"], POSTS
    assert r.to_phone() == []
    # an old app does not know the switch: the held turn goes as words
    RPC_ANSWERS["voice_command"] = "unknown"
    await r.rpc("ptt_begin")
    r.say("switch to thor")
    await r.rpc("commit_turn")
    assert POSTS[-1] == "switch to thor" and len(POSTS) == 3, POSTS


@room_test
async def test_H3_tap_after_a_hands_free_switch_sends_nothing():
    r = await boot()
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    await r.rpc("commit_turn")  # "send what you said": the command was taken, nothing is left
    assert POSTS == [] and len(r.to_phone()) == 1, (POSTS, r.to_phone())


@room_test
async def test_Y1_expect_switch_yes_no():
    r = await boot(room="ses_proxy_thor")
    assert await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000}) == "ok"
    r.say("Yes.")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1(HOME, True, True, "Yes.")], r.to_phone()
    assert r.s.commits == [], "no model turn"
    # French yes
    await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000})
    r.say("Oui.")
    assert await settle(lambda: len(r.to_phone()) == 2)
    assert r.to_phone()[1] == C1(HOME, True, True, "Oui.", "fr")
    # no: disarmed, nothing sent; a later yes is plain speech
    await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000})
    r.say("no")
    await settle()
    r.say("yes")
    await settle()
    assert len(r.to_phone()) == 2 and r.s.commits == [] and POSTS == [], (r.to_phone(), r.s.commits)


@room_test
async def test_Y2_expect_send_commits_the_answer():
    r = await boot()
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    r.say("Yes please.")
    await settle(lambda: POSTS)
    assert r.s.commits == ["Yes please."], r.s.commits
    assert POSTS == ["Yes please."], POSTS
    assert "processing" in r.states(), "the phone hears the turn is on its way, like an over"
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    r.say("Nope.")
    await settle(lambda: len(POSTS) == 2)
    assert POSTS == ["Yes please.", "Nope."], POSTS


@room_test
async def test_Y3_other_speech_disarms_and_goes_on():
    r = await boot()
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    r.say("hmm")  # noise: still armed
    r.say("tell me more")
    r.say("yes")
    await settle()
    assert r.s.commits == [] and POSTS == [], (r.s.commits, POSTS)
    r.say("over")
    await settle(lambda: POSTS)
    assert POSTS == ["tell me more yes"], POSTS  # J3: the "hmm" is filler said into silence — dropped, never part of the turn
    # a switch command while armed: disarms, and switches
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    r.say("yes")
    await settle()
    assert len(POSTS) == 1 and r.to_phone() == [C1("thor", False, True, "switch to thor")], (POSTS, r.to_phone())


@room_test
async def test_Y4_ttl_and_none():
    r = await boot()
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 1000})
    await asyncio.sleep(1.1)
    r.say("yes")
    await settle()
    assert r.s.commits == [], "the question ran out: a yes is plain speech"
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    assert await r.rpc("expect_yes", {"then": "none"}) == "ok"
    r.say("no")
    await settle()
    assert r.s.commits == [] and POSTS == []
    assert await r.rpc("expect_yes", {"then": "switch"}) == "bad-payload"  # a switch needs its root
    assert await r.rpc("expect_yes", {"then": "maybe"}) == "bad-payload"


@room_test
async def test_Y5_echo_cannot_answer():
    """A yes inside a long echo of the reply is no whole utterance; the person's own yes right after
    the question's echo is."""
    r = await boot()
    reply = "Thor stopped answering and that was not sent, so the message is still with you here. Back to omarchy?"
    await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000})
    await r.rpc("deck_state", {"speaking": True, "text": reply})
    r.say("Thor stopped answering and that was not sent yes so the message is still with you here")
    await settle()
    assert r.to_phone() == [], r.to_phone()
    await r.rpc("deck_state", {"speaking": False})
    r.s.emit("user_state_changed", types.SimpleNamespace(new_state="speaking"))  # began over the reply's tail
    r.say("Back to omarchy? Yes.")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1(HOME, True, True, "Yes.")], r.to_phone()


@room_test
async def test_Y6_held_yes():
    r = await boot(room="ses_proxy_thor", mode="text")
    await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000})
    await r.rpc("ptt_begin")
    r.say("yes")
    await r.rpc("commit_turn")
    assert r.to_phone() == [C1(HOME, True, True, "yes")] and POSTS == [], (r.to_phone(), POSTS)
    await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000})
    await r.rpc("ptt_begin")
    r.say("no thanks")
    await r.rpc("commit_turn")
    assert len(r.to_phone()) == 1 and POSTS == [], (r.to_phone(), POSTS)
    # then:"send": a held yes is the normal turn
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    await r.rpc("ptt_begin")
    r.say("yes do it")
    await r.rpc("commit_turn")
    assert POSTS == ["yes do it"], POSTS


@room_test
async def test_C5_fresh_room_switches_after_phone_mode():
    """12-08 B4: in a fresh room (hands-free start, every jump) the agent's mode was "text" until
    the first "… over" — "Switch to lab." was ordinary speech. The phone now says its mode (C5)."""
    r = await boot(mode=None)
    r.say("Switch to lab.")
    await settle()
    assert r.to_phone() == [], "no mode said yet: ordinary speech, as before"
    assert await r.rpc("phone_mode", {"mode": "free"}) == "ok"
    r.say("Switch to lab.")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1("omarchy-lab", False, True, "Switch to lab.")], r.to_phone()
    # hands-free off, then on again
    assert await r.rpc("phone_mode", {"mode": "text"}) == "ok"
    r.say("switch to thor")
    await settle()
    assert len(r.to_phone()) == 1, r.to_phone()
    assert await r.rpc("phone_mode", {"mode": "free"}) == "ok"
    r.say("go to thor")
    assert await settle(lambda: len(r.to_phone()) == 2)
    assert r.to_phone()[1] == C1("thor", False, True, "go to thor")
    # the words said while no command could be heard were ordinary speech: they ride the next over
    r.say("over")
    await settle(lambda: POSTS)
    assert POSTS == ["Switch to lab. switch to thor"], POSTS
    # what is no mode is refused, and changes nothing
    assert await r.rpc("phone_mode", {"mode": "maybe"}) == "bad-payload"
    assert await r.rpc("phone_mode", raw="not json") == "bad-payload"
    assert await r.rpc("phone_mode", raw="[1]") == "bad-payload"
    r.say("switch to hub")
    assert await settle(lambda: len(r.to_phone()) == 3)


@room_test
async def test_C5_phone_mode_before_the_join_read_is_kept():
    """The phone's phone_mode can land while the job still waits for the person's join; the read of
    their (absent) metadata at the join must not turn it back to text."""
    fakes()
    ctx = FakeCtx("main", present=False)
    job = asyncio.ensure_future(agent.entrypoint(ctx))
    await asyncio.sleep(0.3)
    assert not job.done() and "phone_mode" in ctx.room.local_participant.rpcs
    r = rig_of(ctx)
    assert await r.rpc("phone_mode", {"mode": "free"}) == "ok"
    ctx.room.join()
    await asyncio.wait_for(job, 5)
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1("thor", False, True, "switch to thor")]


@room_test
async def test_C5_metadata_mode_still_works():
    """The old path (participant metadata {"mode":"free"}) still sets hands-free."""
    r = await boot(mode=None, metadata="free")
    r.say("switch to thor")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1("thor", False, True, "switch to thor")]


@room_test
async def test_C5_armed_yes_acts_in_any_mode():
    """The phone arms a question only in hands-free: an armed yes acts even when the room never
    heard its mode; then:"send" is an "… over" commit (hands-free from then on, processing, voice)."""
    r = await boot(room="ses_proxy_thor", mode=None)
    await r.rpc("expect_yes", {"then": "switch", "root": HOME, "ttl_ms": 20000})
    r.say("Yes.")
    assert await settle(lambda: r.to_phone())
    assert r.to_phone() == [C1(HOME, True, True, "Yes.")], r.to_phone()
    r = await boot(mode=None)
    await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
    r.say("Yes please.")
    await settle(lambda: POSTS)
    assert POSTS == ["Yes please."] and MODALITY == ["voice"], (POSTS, MODALITY)
    assert r.s.commits == ["Yes please."] and r.states() == ["processing"], (r.s.commits, r.states())
    r.say("switch to thor")  # hands-free now, as after any "… over"
    assert await settle(lambda: r.to_phone())
    # …exactly what "… over" gives
    r = await boot(mode=None)
    r.say("Yes please, over.")
    await settle(lambda: POSTS)
    assert POSTS == ["Yes please,"] and MODALITY == ["voice"] and r.states() == ["processing"], (POSTS, MODALITY, r.states())


@room_test
async def test_C5_a_hold_blocks_both():
    """A hold leaves a switch command and an armed yes to its release (spec S6b), in any mode."""
    r = await boot(mode="free")
    await r.rpc("ptt_begin")
    r.say("switch to thor")
    await settle()
    assert r.to_phone() == [], r.to_phone()
    await r.rpc("commit_turn")
    assert r.to_phone() == [C1("thor", False, True, "switch to thor")] and POSTS == []
    for mode in (None, "free"):
        r = await boot(mode=mode)
        await r.rpc("expect_yes", {"then": "send", "ttl_ms": 20000})
        await r.rpc("ptt_begin")
        r.say("yes")
        await settle()
        assert r.s.commits == [] and POSTS == [], (mode, r.s.commits)
        await r.rpc("commit_turn")
        assert POSTS == ["yes"], (mode, POSTS)  # the held yes goes to the MAIN that asked, as a turn


@room_test
async def test_D1_root_unreachable_says_switch_dropped():
    for stream in (True, False):
        r = await boot(room="ses_proxy_thor", stream=stream)
        BRAIN["msg"] = "unreachable"
        r.say("how is the build going over")
        assert await settle(lambda: r.to_phone()), stream
        assert r.to_phone() == [{"cmd": "switch_dropped", "root": "thor", "lang": "en"}], (stream, r.to_phone())
        assert POSTS == ["how is the build going"], (stream, POSTS)  # one POST, never sent again
        r.say("est-ce que le build est fini over")
        assert await settle(lambda: len(r.to_phone()) == 2), stream
        assert r.to_phone()[1] == {"cmd": "switch_dropped", "root": "thor", "lang": "fr"}, r.to_phone()


@room_test
async def test_D2_held_turn_refused_too():
    r = await boot(room="ses_proxy_thor", mode="text")
    BRAIN["msg"] = "unreachable"
    await r.rpc("ptt_begin")
    r.say("what is running")
    await r.rpc("commit_turn")
    assert r.to_phone() and r.to_phone()[0]["cmd"] == "switch_dropped" and len(POSTS) == 1, (r.to_phone(), POSTS)


@room_test
async def test_D3_other_refusals_unchanged():
    for msg in ("refuse", "sent_true"):
        r = await boot(room="ses_proxy_thor")
        BRAIN["msg"] = msg
        r.say("how is the build going over")
        await settle(lambda: POSTS)
        await settle()
        assert r.to_phone() == [], (msg, r.to_phone())
        assert len(POSTS) == 1, (msg, POSTS)


def test_refusal_fields():
    import httpx

    req = httpx.Request("POST", "http://x/session/s/message")
    r = httpx.Response(503, json=UNREACHABLE, request=req)
    e = agent.OpenCodeLLM._refusal(r, httpx.HTTPStatusError("503", request=req, response=r))
    assert (str(e), e.code, e.sent, e.root) == ("thor is not answering", "root_unreachable", False, "thor")
    r = httpx.Response(502, json={"error": "no answer from lab"}, request=req)
    e = agent.OpenCodeLLM._refusal(r, httpx.HTTPStatusError("502", request=req, response=r))
    assert (str(e), e.code, e.sent, e.root) == ("no answer from lab", None, None, None)
    r = httpx.Response(500, text="oops", request=req)
    e = agent.OpenCodeLLM._refusal(r, httpx.HTTPStatusError("500 oops", request=req, response=r))
    assert str(e) == "500 oops" and e.code is None


if __name__ == "__main__":
    fails = []
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok   {name}")
            except Exception as e:  # noqa: BLE001
                fails.append(name)
                print(f"FAIL {name} — {type(e).__name__}: {e}")
    print(f"\n{'GREEN' if not fails else 'RED'}: {len(fails)} failure(s) {fails if fails else ''}  [agent.py from {os.path.dirname(agent.__file__)}]")
    sys.exit(1 if fails else 0)
