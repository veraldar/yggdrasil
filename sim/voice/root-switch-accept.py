#!/usr/bin/env python3
"""root-switch-accept.py — "switch to ‹root›" SPOKEN end to end (root switch by voice, slice 1, S1–S6).

A real two-root stack (sim/voice/stack.py: home `omarchy` + joined `omarchy-lab`, the app, home's voice
agent, STT, LiveKit), a Pixel-7 Chromium whose MICROPHONE gets real speech (Kokoro) and whose SPEAKER
is recorded (sim/voice/phone.mjs), and a scripted owner. No LLM anywhere: each brain's model is
sim/voice/rs_upstream.py (the mock + a switch line built from the facts), so every line is known.

    root-switch-accept.py [--runs 3] [--port 4600] [--steps 1-11] [--out DIR] [--keep] [--headed]
    root-switch-accept.py --real-upstream --steps 1,2,4      # the brains' real model (≤ 10 calls)

Steps (spec S1–S6; each graded from evidence — the phone's URL and a window marker a reload would
wipe, the phone's TTS requests and diag lines, its captured speaker audio through STT, the agent's
log, both brains' MAIN transcripts, the mock's call log):
  1  home MAIN, hands-free: "Switch to lab." → the lab MAIN page without a reload, hands-free on, a new
     room, lab's line heard soon after the command, stored in lab's MAIN with meta.switch_line
  2  "Yes." (no over) → a turn to lab's MAIN (C2 then:send), its reply spoken
  3  a normal turn on lab ("… over") → answered and spoken
  4  "Switch to main." → home MAIN, no reload, home's line with the waiting count (two replies
     typed to home meanwhile), the old replies NOT read out
  5  "Switch to lab." → lab, then again → "You're already with …", no jump
  6  back home, lab's brain stopped (its own unit) and home knows → "Switch to lab." → the
     not-answering notice, no jump, hands-free goes on
  7  lab started again, "Switch to lab." → lab; lab stopped → a turn → "… stopped answering; that
     was not sent. Back to omarchy?" → "Yes." → home MAIN
  8  "Switch to dark mode." → no jump; the words ride the next "… over" to home's MAIN
  9  hands-free off, the mic HELD while "Switch to lab." is said → the jump comes on release
  10 lab stops right after "Switch to lab." is said (before C1): the S5a notice, no jump, or — when the
     agent still said reachable — a jump, C3 refused, back home and the notice (lead 12-08). Home's live
     event feed to lab notices a STOPPED brain within ms, so here C1 mostly says reachable=False already.
     --no-grade-10 only records it
  11 lab HANGS (SIGSTOP on its unit, no connection reset — a sleeping Mac): the phone jumps on C1, home's C3
     504 (~3 s) is the dead-root verdict → back home + the S5a notice ≤ 3.5 s after C1, no line, no fallback
     (plan amendment 4851b828); --no-grade-11 only records it
A fresh stack per run. Output: OUT/run-N/{report.json,report.md,audio/,logs/} and OUT/summary.md.
Exit 0 = every step of every run green, 1 = a red, 3 = rig error (never a pass).
Env: VSIM_SPEACHES_URL / VSIM_STT_MODEL (the box's speech; default this host's speaches on :8000 —
never the Mac the live voice uses), VSIM_PERSONA_SPEECH_URL (the owner's mouth and ears, same default).
"""
import argparse, json, os, re, secrets, shutil, subprocess, sys, time, traceback, urllib.error, urllib.request
import os as _os, sys as _sys
_sys.path.insert(0, _os.path.dirname(_os.path.dirname(_os.path.abspath(__file__))))
from door import door_headers
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
SIM = os.path.dirname(HERE)
REPO = os.path.dirname(SIM)
sys.path.insert(0, HERE)
sys.path.insert(0, SIM)
os.environ.setdefault("VSIM_SPEACHES_URL", "http://127.0.0.1:8000/v1")
os.environ.setdefault("VSIM_STT_MODEL", "Systran/faster-whisper-small")
if os.environ["VSIM_SPEACHES_URL"].startswith("http://127.0.0.1:8000"):
    os.environ.setdefault("VSIM_TTS_PCM_DOOR", "speaches-ai/Kokoro-82M-v1.0-ONNX")
import hsim  # noqa: E402
import speech  # noqa: E402
import stack as stackmod  # noqa: E402
from vsim import Phone  # noqa: E402

HOME, LAB = "omarchy", "omarchy-lab"
VOICE = {"voice": "am_adam", "speed": 1.0}
# C1 (the agent sends it) → the phone asks its TTS for the line: plan "the line window" (lead 12-08 20:5x) —
# C3's line whenever it lands, the phone's own fallback only when nothing came by 3.5 s. The sound itself then
# takes this box's TTS time (reported, not graded: CPU Kokoro here is not the phone's Mac voice).
LINE_ASK_MAX_S = float(os.environ.get("RSA_LINE_ASK_MAX_S", "4.0"))  # plan "the line window": LINE_VERDICT_MAX_MS
AGENT_MAX_S = float(os.environ.get("RSA_AGENT_MAX_S", "5"))  # C1 → the agent armed in the new room
S10_STOP_AFTER_S = float(os.environ.get("RSA_S10_STOP_AFTER_S", "0.8"))  # speech end → lab stopped (step 10)
# a hung root: home's C3 504 comes ~3 s after C1 (B2: budget − hop + HOP_WAIT); the notice is asked at that verdict
S11_VERDICT_MAX_S = float(os.environ.get("RSA_S11_VERDICT_MAX_S", "4.0"))
URL_MAX_S = float(os.environ.get("RSA_URL_MAX_S", "2.0"))  # C1 at the phone → the URL moved


class RigError(Exception):
    pass


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def now_ms():
    return int(time.time() * 1000)


def ts_ms(iso):
    try:
        return int(datetime.fromisoformat(iso).timestamp() * 1000)
    except (TypeError, ValueError):
        return 0


def slugify(title):
    """branch/lib/slug.ts"""
    t = re.sub(r"[^a-z0-9_-]", "", re.sub(r"\s+", "-", title.lower().strip()))[:60]
    return t or "session"


def norm(s):
    return " ".join(speech.norm_words(re.sub(r"^\s*\[[a-z]+\]\s*", "", s or "")))


def overlap(ref, hyp):
    """share of the reference's words the hearing caught (order-free, tag and punctuation off)"""
    r, h = norm(ref).split(), set(norm(hyp).split())
    return round(sum(1 for w in r if w in h) / len(r), 2) if r else 0.0


def get(url, timeout=10):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.loads(r.read() or b"null")


def post(url, body, timeout=30):
    r = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"content-type": "application/json", **door_headers()}, method="POST")
    with urllib.request.urlopen(r, timeout=timeout) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else None


NAV_JS = """(() => {
  if (!window.__rsNav) {
    let last = location.href;
    window.__rsNav = [{ t: Date.now(), href: last }];
    setInterval(() => { if (location.href !== last) { last = location.href; window.__rsNav.push({ t: Date.now(), href: last }); } }, 40);
  }
  return true;
})()"""
STATE_JS = """(() => ({ href: location.href, mark: window.__rsMark || null, nav: window.__rsNav || [],
  body: (document.body && document.body.innerText || '').slice(0, 4000) }))()"""


class Run:
    def __init__(self, a, k, out):
        self.a, self.k, self.out = a, k, out
        self.audio = os.path.join(out, "audio")
        self.logs = os.path.join(out, "logs")
        os.makedirs(self.audio, exist_ok=True)
        os.makedirs(self.logs, exist_ok=True)
        self.name = f"{a.name}{k}"
        self.mocks = []  # (Popen, log path)
        self.mock_logs = {}
        self.phone = None
        self.steps = []
        self.tab = HOME
        self.wavs = {}
        self.pulled = 0
        self.last_switch = 0
        self.last_mode_seen = 0

    # ── the stack ─────────────────────────────────────────────────────────────
    def up(self):
        base = self.a.port
        busy = subprocess.run(["ss", "-ltnH"], capture_output=True, text=True).stdout
        taken = {int(m) for m in re.findall(r":(\d+)\s", busy)}
        want = [base, base + 1, base + 10, base + 20, base + 21, base + 3800, base + 3801, base + 4000, base + 4001, base + 14000, base + 14001]
        clash = sorted(set(want) & taken)
        if clash:
            raise RigError(f"ports taken: {clash} — pick another --port")
        roots = []
        for i, n in enumerate((HOME, LAB)):
            env = {}
            if not self.a.real_upstream:
                mport = base + 20 + i
                mlog = os.path.join(self.logs, f"model-{n}.jsonl")
                self.mock_logs[n] = mlog
                p = subprocess.Popen([sys.executable, os.path.join(HERE, "rs_upstream.py"), str(mport)],
                                     env=dict(os.environ, MOCK_ROOT=n, MOCK_LOG=mlog), stdout=open(os.path.join(self.logs, f"model-{n}.log"), "a"),
                                     stderr=subprocess.STDOUT)
                self.mocks.append(p)
                env["SIM_UPSTREAM_BASE_URL"] = f"http://127.0.0.1:{mport}"
            # the phone only talks to home's app: lab runs its brain alone (no app, no voice agent of its own)
            roots.append({"name": n, "note": "the lab machine" if n == LAB else "the main computer", "env": env, "no_ui": n == LAB})
        if not self.a.real_upstream:
            for i in range(2):
                if not stackmod.wait_http(f"http://127.0.0.1:{base + 20 + i}/calls", 15):
                    raise RigError("the mock model did not come up")
        stackmod.wipe(self.name, roots)
        log(f"[run {self.k}] stack {self.name} up on base :{base} …")
        try:
            self.stack = stackmod.up(self.name, roots, base)
        except Exception as e:  # noqa: BLE001
            raise RigError(f"stack: {e}") from e
        self.home = self.stack["roots"][0]
        self.lab = self.stack["roots"][1]
        self.hb, self.lb = hsim.Brain(self.home["brain"]), hsim.Brain(self.lab["brain"])
        self.home_main = self.hb.main_id()
        self.lab_main = self.lb.main_id()
        if not self.a.fresh_mains:
            # a live root's MAIN has a history: one earlier exchange, typed at the lab machine. (A brand-new
            # MAIN whose first message is the switch line → the next turn's request starts with an assistant
            # message: `--fresh-mains` keeps that case, see the report.)
            self.lb.req("POST", f"/session/{self.lab_main}/message", {"parts": [{"type": "text", "text": "Morning, lab machine here."}]}, timeout=90)
        # home must know lab before the first switch (its peer poll: at boot, then every 30 s)
        if not self.wait_reachable(True, 60):
            raise RigError(f"home never saw {LAB} answer: {self.root_entry()}")
        ent = self.root_entry()
        self.lab_proxy = ent.get("main_proxy")
        if not self.lab_proxy:
            # lab's MAIN was made after home's first poll of it: home makes its stand-in now (the app's
            # own way, POST /root/‹name›/adopt) — on a live home it exists since the root joined
            self.lab_proxy = post(self.home["brain"] + f"/root/{LAB}/adopt", {"id": self.lab_main}).get("proxy")
        log(f"[run {self.k}] home MAIN {self.home_main} · lab MAIN {self.lab_main} · lab proxy at home {self.lab_proxy}")
        self.phone = Phone("owner", self.logs, {"noiseDb": None, "echo": 0}, headed=self.a.headed)
        url = self.home["app"] + f"/session/main?id={self.home_main}"
        self.phone.call("open", tab=self.tab, url=url, timeout=90)
        self.handsfree_on()
        # an owner has heard home's MAIN before: one spoken exchange gives this device its "heard"
        # watermark there (step 4's waiting count is counted from it)
        r = self.say("Good morning. Over.")
        entry, onset, last, _ = self.wait_spoken(r["t1"], self.reply_rx(HOME), 90)
        if not onset:
            raise RigError(f"setup: the morning turn's reply was never heard (said: {entry and entry.get('text')!r})")
        self.settle(30)
        self.mark = "rs-" + secrets.token_hex(6)
        self.phone.call("eval", tab=self.tab, js=f"window.__rsMark = {json.dumps(self.mark)}; true")
        self.phone.call("eval", tab=self.tab, js=NAV_JS)
        self.pull("setup")

    def handsfree_on(self):
        for attempt in range(3):
            t = self.phone.call("since", tab=self.tab, t=0)["now"]
            # a page opened with hands-free remembered (oz-mode) restores it by itself: a tap then would
            # switch it OFF — wait a moment for the restore before tapping
            end = time.time() + 5
            ui = self.since(t)["uiState"]
            while time.time() < end and not ui.startswith(("listening", "connecting", "speaking", "working")):
                time.sleep(0.3)
                ui = self.since(t)["uiState"]
            if ui.startswith("off"):
                try:
                    r = self.phone.call("handsfree", tab=self.tab, timeout=90, settle=1500)
                except RuntimeError as e:
                    raise RigError(f"hands-free: {e}") from e
            else:
                r = {"ms": f"(restored: {ui})"}
            room = self.room_ready(t, 45)
            if room:
                log(f"[run {self.k}] hands-free on in {r['ms']} ms, agent armed in room {room}")
                return room
            log(f"[run {self.k}] no agent armed — hands-free off and on again")
            try:
                self.phone.call("tap", tab=self.tab, testid="free-exit")
            except RuntimeError:
                pass
            time.sleep(3)
        raise RigError("the voice agent never armed a room")

    def down(self):
        if self.phone:
            self.phone.close()
        st = os.path.join(stackmod.CACHE, self.name)
        with open(os.path.join(self.logs, "livekit.log"), "w") as f:
            subprocess.run(["docker", "logs", "-t", f"vsim-lk-{self.name}"], stdout=f, stderr=subprocess.STDOUT)
        for f in ("gate.log",):
            if os.path.isfile(os.path.join(st, f)):
                shutil.copy(os.path.join(st, f), os.path.join(self.logs, f))
        if os.path.isdir(os.path.join(st, "stt")):
            shutil.copytree(os.path.join(st, "stt"), os.path.join(self.logs, "stt"), dirs_exist_ok=True,
                            ignore=shutil.ignore_patterns("*.wav"))
        for r in self.stack["roots"] if getattr(self, "stack", None) else []:
            for f in (r["agent_log"], os.path.expanduser(f"~/.cache/root-sim/{r['sim']}/brain.log"),
                      os.path.join(stackmod.CACHE, self.name, f"app-{r['name']}.log")):
                if f and os.path.isfile(f):
                    shutil.copy(f, os.path.join(self.logs, f"{r['name']}-{os.path.basename(f)}"))
        if not self.a.keep:
            stackmod.down(self.name)
        for p in self.mocks:
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(5)
                except subprocess.TimeoutExpired:
                    p.kill()

    # ── evidence ──────────────────────────────────────────────────────────────
    def root_entry(self, name=LAB):
        try:
            d = get(self.home["brain"] + "/root")
        except Exception:  # noqa: BLE001
            return {}
        return next((r for r in d.get("roots") or [] if r.get("name") == name), {})

    def wait_reachable(self, want, secs):
        end = time.time() + secs
        while time.time() < end:
            if bool(self.root_entry().get("reachable")) == want:
                return True
            time.sleep(1)
        return False

    def agent_lines(self, since):
        out = []
        try:
            for line in open(self.home["agent_log"], errors="replace"):
                try:
                    j = json.loads(line)
                except ValueError:
                    continue
                t = ts_ms(j.get("timestamp"))
                if t >= since:
                    out.append((t, j.get("message", "")))
        except OSError:
            pass
        return out

    def agent_find(self, since, pat):
        rx = re.compile(pat)
        return next(((t, m) for t, m in self.agent_lines(since) if rx.search(m)), None)

    def room_ready(self, since, secs, room=None):
        end = time.time() + secs
        while time.time() < end:
            for t, m in self.agent_lines(since - 1500):
                mm = re.search(r"room '([^']+)' ready", m)
                if mm and (room is None or mm.group(1) == room):
                    return mm.group(1)
            time.sleep(0.4)
        return None

    def box_heard(self, since):
        """what the box's STT (the agent's) heard since a wall time: the speech gate keeps each answer"""
        d = os.path.join(stackmod.CACHE, self.name, "stt")
        out = []
        try:
            for f in sorted(os.listdir(d)):
                if f.endswith(".json"):
                    j = json.load(open(os.path.join(d, f)))
                    if j.get("t", 0) * 1000 >= since:
                        out.append(j.get("text"))
        except OSError:
            pass
        return out

    def model_calls(self, root, since, kind=None):
        out = []
        try:
            for line in open(self.mock_logs.get(root, "/nonexistent")):
                j = json.loads(line)
                if j["t"] >= since and (kind is None or j["kind"] == kind):
                    out.append(j)
        except OSError:
            pass
        return out

    def since(self, t):
        return self.phone.call("since", tab=self.tab, t=t)

    def page(self):
        return self.phone.call("eval", tab=self.tab, js=STATE_JS)

    def messages(self, brain, sid):
        out = []
        # ?internal=1: since 7422966e (eval 12-09 SD) the rig's own switch lines are test traffic —
        # stored internal + test, out of the plain list (never in the owner's chat)
        for m in brain.req("GET", f"/session/{sid}/message?internal=1"):
            info = m.get("info", {})
            out.append({"id": info.get("id"), "role": info.get("role"), "meta": info.get("meta") or {},
                        "voice": info.get("modality") == "voice", "created": (info.get("time") or {}).get("created") or 0,
                        "completed": (info.get("time") or {}).get("completed"),
                        "text": "\n".join(p.get("text", "") for p in m.get("parts", []) if p.get("type") == "text").strip()})
        return out

    def reply_rx(self, root):
        """a spoken reply of that root's MAIN: the mock's "‹Root› got it: …", the real model's anything"""
        if self.a.real_upstream:
            return r"\S"
        return r"Omarchy-lab got it" if root == LAB else r"Omarchy got it"

    def wav(self, text):
        if text not in self.wavs:
            p = os.path.join(self.audio, f"say-{len(self.wavs) + 1:02d}-{re.sub(r'[^a-z]+', '-', text.lower()).strip('-')[:30]}.wav")
            try:
                speech.speak(text, p, voice=VOICE["voice"], speed=VOICE["speed"])
            except Exception as e:  # noqa: BLE001
                raise RigError(f"the owner's mouth (TTS) failed: {e}") from e
            self.wavs[text] = p
        return self.wavs[text]

    def say(self, text):
        log(f"[run {self.k}] SAYS: {text}")
        r = self.phone.call("say", tab=self.tab, wav=self.wav(text), timeout=120)
        return r  # {t0, t1, dur}

    def pull(self, tag):
        path = os.path.join(self.audio, f"heard-{tag}.wav")
        r = self.phone.call("pull", tab=self.tab, bus="reply", path=path)
        return r if r.get("n") else None

    def hear(self, tag, t_from, t_to):
        """what the owner heard on the phone's speaker between two wall times (the reply bus, STT)"""
        r = self.pull(tag)
        if not r:
            return ""
        try:
            sub = os.path.join(self.audio, f"heard-{tag}-cut.wav")
            a = max(0.0, (t_from - r["t0"]) / 1000)
            b = (t_to - r["t0"]) / 1000 if t_to else None
            speech.trim(r["path"], sub, a, b)
            if speech.duration(sub) < 0.3:
                return ""
            return speech.stt(sub)
        except Exception as e:  # noqa: BLE001
            return f"(stt failed: {e})"

    def wait_spoken(self, t_from, match, secs=25, quiet_ms=1800):
        """the phone speaks a line matching `match` (its TTS request) after t_from, and its sound plays
        out: (tts entry, onset, end, the whole since-snapshot). None parts when it never came."""
        rx = re.compile(match, re.I)
        end_by = time.time() + secs
        entry = onset = last = None
        s = None
        while time.time() < end_by:
            s = self.since(t_from)
            if entry is None:
                entry = next((x for x in s["tts"] if rx.search(x.get("text") or "")), None)
            if entry is not None:
                sp = [x for x in s["reply"] if x["a"] >= entry["t"] - 50]
                if sp:
                    onset = onset or sp[0]["a"]
                    last = sp[-1]["b"]
                    if not s["playing"] and s["now"] - last > quiet_ms:
                        break
                elif s["now"] - entry["t"] > 30000:  # this box's CPU TTS can take 10+ s under load
                    break
            time.sleep(0.25)
        return entry, onset, last, s

    def wait_url(self, t_from, pred, secs=10):
        end = time.time() + secs
        st = None
        while time.time() < end:
            st = self.page()
            hit = next((n for n in st["nav"] if n["t"] >= t_from and pred(n["href"])), None)
            if hit:
                return hit, st
            time.sleep(0.15)
        return None, st

    def lab_url(self):
        """lab's MAIN page as the app opens it by hand (roots/[root] openRemoteMain): the proxy's title
        slugged — the voice room is minted from that slug (a wrong slug = a room of its own)"""
        title = (self.hb.req("GET", f"/session/{self.lab_proxy}") or {}).get("title") or f"[MAIN] {LAB}"
        if slugify(title) == "main":
            title = f"[MAIN] {LAB}"
        return self.home["app"] + f"/session/{slugify(title)}?id={self.lab_proxy}"

    # ── what a page is ────────────────────────────────────────────────────────
    def on_lab(self, href):
        from urllib.parse import urlparse, parse_qs
        u = urlparse(href)
        sid = (parse_qs(u.query).get("id") or [None])[0]
        if not u.path.startswith("/session/") or not sid:
            return False
        if self.lab_proxy:
            return sid == self.lab_proxy
        try:
            card = (self.hb.req("GET", f"/session/{sid}") or {}).get("card") or {}
        except Exception:  # noqa: BLE001
            return False
        return card.get("kind") == "root-main"

    def on_home(self, href):
        from urllib.parse import urlparse, parse_qs
        u = urlparse(href)
        sid = (parse_qs(u.query).get("id") or [None])[0]
        return u.path == "/session/main" and sid in (None, self.home_main)

    # ── one graded step ───────────────────────────────────────────────────────
    def step(self, sid, title, fn):
        rec = {"step": sid, "title": title, "checks": [], "timings": {}, "evidence": {}}
        log(f"[run {self.k}] ── step {sid}: {title}")
        t = time.time()
        try:
            fn(rec)
        except RigError:
            raise
        except Exception as e:  # noqa: BLE001
            rec["checks"].append({"name": "step ran", "ok": False, "detail": f"{type(e).__name__}: {e}"})
            rec["evidence"]["traceback"] = traceback.format_exc()[-2000:]
        rec["ok"] = all(c["ok"] for c in rec["checks"]) and bool(rec["checks"])
        rec["secs"] = round(time.time() - t, 1)
        for c in rec["checks"]:
            log(f"[run {self.k}]    {'ok ' if c['ok'] else 'RED'} {c['name']}" + (f" — {c['detail']}" if c.get("detail") else ""))
        if rec["timings"]:
            log(f"[run {self.k}]    timings: " + " · ".join(f"{k} {v}" for k, v in rec["timings"].items()))
        self.steps.append(rec)
        return rec

    @staticmethod
    def check(rec, name, ok, detail=""):
        rec["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
        return ok

    def settle(self, secs=12):
        """the phone is quiet and listening again (between steps)"""
        end = time.time() + secs
        while time.time() < end:
            s = self.since(now_ms())
            # the deck gone too: a reply still being fetched from a slow TTS shows the deck, not sound
            if not s["playing"] and s["uiState"].startswith(("listening", "off")) and "nodeck" in s["uiState"]:
                return s["uiState"]
            time.sleep(0.5)
        return self.since(now_ms())["uiState"]

    # the switch, graded the same way each time it lands (steps 1, 4, 5a, 6a, 7a, 7c, 9)
    def switch_lands(self, rec, words, target, t_cmd, t_said, expect_line=None, expect_waiting=None, handsfree=True):
        self.last_switch = t_cmd
        on = self.on_lab if target == LAB else self.on_home
        brain, main = (self.lb, self.lab_main) if target == LAB else (self.hb, self.home_main)
        c1 = None
        end = time.time() + 12
        while time.time() < end and not c1:
            c1 = self.agent_find(t_cmd - 500, rf"voice command \(switch → {re.escape(target)}\b")
            if not c1:
                time.sleep(0.25)
        heard_box = self.box_heard(t_cmd)
        rec["evidence"]["box_heard"] = heard_box
        # C5: the phone tells a fresh room's agent its mode (phone_mode); its lines are kept as evidence
        rec["evidence"]["mode_lines"] = [m[:120] for _, m in self.agent_lines(self.last_mode_seen) if re.search(r"phone_mode|mode →", m)][:8]
        self.check(rec, f"the agent took {words!r} as a switch to {target} (C1)", c1,
                   c1[1][:160] if c1 else f"no C1 in the agent log; the box's STT heard {heard_box}")
        # no C1: nothing can move — short waits, the reds come fast
        hit, st = self.wait_url(t_cmd, on, 12 if c1 else 3)
        self.check(rec, f"the page moved to {target}'s MAIN", hit, st["href"] if st else "")
        self.check(rec, "no reload (the window marker survived)", st and st["mark"] == self.mark, f"marker {st and st['mark']!r}")
        root_rx = r"\bOmarchy[- ]lab\b" if target == LAB else r"\bOmarchy\b(?![- ]lab)"
        entry, onset, last, s = self.wait_spoken(t_said, expect_line or root_rx, 25 if c1 else 4)
        line = (entry or {}).get("text", "")
        heard = self.hear(rec["step"], (onset or 0) - 300, (last or 0) + 400) if onset else ""
        rec["evidence"].update({"c1": c1 and c1[1], "url": st and st["href"], "line_said": line, "heard": heard,
                                "tts": [x.get("text") for x in (s or {}).get("tts", [])][:8],
                                "diag": [d.get("msg") for d in (s or {}).get("diag", [])][-30:],
                                "ui": [u["state"] for u in (s or {}).get("ui", [])][-12:]})
        self.check(rec, f"{target}'s line said by the phone", entry, line or "no TTS request for the line")
        self.check(rec, "the line heard on the speaker (STT of the captured audio)", entry and overlap(line, heard) >= 0.6,
                   f"heard {heard!r} (overlap {overlap(line, heard) if entry else 0})")
        t_c1 = c1[0] if c1 else None
        tim = rec["timings"]
        if t_c1:
            tim["said→C1"] = f"{(t_c1 - t_said) / 1000:.2f}s"
        if hit:
            tim["said→URL"] = f"{(hit['t'] - t_said) / 1000:.2f}s"
            if t_c1:
                tim["C1→URL"] = f"{(hit['t'] - t_c1) / 1000:.2f}s"
                self.check(rec, f"the jump within {URL_MAX_S:.1f} s of the command (spec S2a: about 0.3 s)",
                           (hit["t"] - t_c1) / 1000 <= URL_MAX_S, f"{(hit['t'] - t_c1) / 1000:.2f}s")
        if entry and t_c1:
            ask = (entry["t"] - t_c1) / 1000
            tim["C1→line asked"] = f"{ask:.2f}s"
            self.check(rec, f"the phone started the line within {LINE_ASK_MAX_S:.1f} s of the command (plan: the line window)",
                       ask <= LINE_ASK_MAX_S, f"{ask:.2f}s")
        if onset:
            tim["said→heard"] = f"{(onset - t_said) / 1000:.2f}s"
            if entry:
                tim["asked→heard (TTS)"] = f"{(onset - entry['t']) / 1000:.2f}s"
            if t_c1:
                tim["C1→heard"] = f"{(onset - t_c1) / 1000:.2f}s"
        # stored in that MAIN, as said at the switch
        msgs = self.messages(brain, main)
        stored = [m for m in msgs if m["role"] == "assistant" and m["meta"].get("switch_line") and m["created"] >= t_cmd - 2000]
        self.check(rec, f"the line stored in {target}'s MAIN with meta.switch_line", stored and (not line or norm(stored[-1]["text"]) == norm(line)),
                   (f"{stored[-1]['text']!r} fallback={stored[-1]['meta'].get('fallback')}" if stored else "none since the command"))
        rec["evidence"]["stored"] = stored[-1] if stored else None
        if not self.a.real_upstream:
            calls = self.model_calls(target, t_cmd - 500, "switch_line")
            self.check(rec, f"the line is {target}'s model's (not the fallback)", calls and stored and not stored[-1]["meta"].get("fallback"),
                       (calls[-1]["line"] if calls else "the model was never asked"))
            if expect_waiting is not None and calls:
                self.check(rec, f"the model was told {expect_waiting} replies wait", calls[-1]["waiting"] == expect_waiting,
                           f"waiting={calls[-1]['waiting']}")
        self.last_mode_seen = t_cmd
        if handsfree and c1:
            want = self.lab_proxy if target == LAB else self.home_main
            arm = self.agent_find(t_c1, rf"room '{re.escape(want)}' ready") if want else None
            end_by = time.time() + 25
            while not arm and time.time() < end_by:
                time.sleep(0.5)
                arm = self.agent_find(t_c1, rf"room '{re.escape(want)}' ready")
            if arm:
                tim["C1→agent armed in the new room"] = f"{(arm[0] - t_c1) / 1000:.2f}s"
            self.check(rec, f"the agent back in the new room within {AGENT_MAX_S:.0f} s (S2b: the mic open again in 1-3 s; C2 needs it)",
                       arm and (arm[0] - t_c1) / 1000 <= AGENT_MAX_S, f"{(arm[0] - t_c1) / 1000:.2f}s" if arm else "never")
        if handsfree:
            room = self.room_ready(t_cmd, 15 if c1 else 2, (self.lab_proxy if target == LAB and self.lab_proxy else (self.home_main if target == HOME else None)))
            self.check(rec, "a new voice room, the agent armed in it", room, room or "no 'room … ready' after the command")
            ui = self.settle(12)
            self.check(rec, "hands-free still on after the line (listening)", ui.startswith("listening"), ui)
        return line, onset

    # ── the steps ─────────────────────────────────────────────────────────────
    def s1(self, rec):
        r = self.say("Switch to lab.")
        self.switch_lands(rec, "switch to lab", LAB, r["t0"], r["t1"])
        st = self.page()
        rec["evidence"]["dock_line_seen"] = bool(re.search(r"switch to lab.{0,6}omarchy-lab", st["body"], re.I))

    def s2(self, rec):
        armed = self.agent_find(self.last_switch, r"expect_yes armed: then=send")
        self.check(rec, "the phone armed C2 then:send after the line", armed, armed[1] if armed else "no 'expect_yes armed: then=send'")
        r = self.say("Yes.")
        self.answer_turn(rec, r, LAB, r"^\s*yes\b", expect_line=True)

    def answer_turn(self, rec, r, target, user_rx, expect_line=False, words_rx=None):
        brain, main = (self.lb, self.lab_main) if target == LAB else (self.hb, self.home_main)
        end = time.time() + 30
        um = None
        while time.time() < end and not um:
            um = next((m for m in self.messages(brain, main) if m["role"] == "user" and m["created"] >= r["t0"] - 1000
                       and re.search(user_rx, m["text"], re.I | re.M)), None)
            if not um:
                time.sleep(0.5)
        self.check(rec, f"the words reached {target}'s MAIN as a turn", um, (um["text"][:120] if um else "no such user message"))
        if um:
            self.check(rec, "… as a voice turn", um["voice"], f"voice={um['voice']}")
        entry, onset, last, s = self.wait_spoken(r["t1"], self.reply_rx(target), (90 if self.a.real_upstream else 40) if um else 4)
        heard = self.hear(rec["step"], onset - 300, last + 400) if onset else ""
        line = (entry or {}).get("text", "")
        rec["evidence"].update({"user_msg": um and um["text"][:300], "reply_said": line, "heard": heard,
                                "tts": [x.get("text") for x in (s or {}).get("tts", [])][:8]})
        self.check(rec, "the reply spoken and heard", entry and overlap(line, heard) >= 0.6, f"said {line!r} · heard {heard!r}")
        if onset:
            rec["timings"]["said→reply heard"] = f"{(onset - r['t1']) / 1000:.2f}s"
        if expect_line and not self.a.real_upstream:
            calls = self.model_calls(target, r["t0"] - 1000, "voice_turn")
            # a rig's switch line is test traffic since 7422966e: stored, never read back by the model
            # (the brain's harness note and history skip meta.test) — the answer still reaches that MAIN
            self.check(rec, f"{target}'s model got the answer (a test switch line is never read back — eval 12-09 SD)",
                       bool(calls), calls[-1]["prev_assistant"][:100] if calls else "no voice turn at the model")
        self.settle(30)
        return um

    def s3(self, rec):
        r = self.say("What is on the lab today? Over.")
        self.answer_turn(rec, r, LAB, r"lab today")

    def s4(self, rec):
        # two replies on home while the owner is on lab: typed from another device
        t_notes = now_ms()
        for q in ("Note one for later.", "Note two for later."):
            self.hb.req("POST", f"/session/{self.home_main}/message", {"parts": [{"type": "text", "text": q}]}, timeout=60)
        end = time.time() + 30
        done = []
        while time.time() < end:
            done = [m for m in self.messages(self.hb, self.home_main) if m["role"] == "assistant" and m["completed"] and m["text"]
                    and m["created"] >= t_notes and not m["meta"].get("switch_line")]
            if len(done) >= 2:
                break
            time.sleep(0.5)
        if len(done) < 2:
            raise RigError(f"home's MAIN did not answer the two typed notes ({len(done)})")
        old = [m["text"] for m in done]
        r = self.say("Switch to main.")
        self.switch_lands(rec, "switch to main", HOME, r["t0"], r["t1"], expect_waiting=2)
        line = rec["evidence"].get("line_said") or ""
        self.check(rec, "the line counts the waiting replies", re.search(r"\b(2|two)\b", line + " " + rec["evidence"].get("heard", ""), re.I),
                   line)
        time.sleep(4)
        s = self.since(r["t0"])
        read = [x["text"] for x in s["tts"] if any(o[:20] in (x.get("text") or "") for o in old)]
        self.check(rec, "the old replies were not read out on arrival", not read, f"read: {read[:2]}" if read else "")

    def s5(self, rec):
        r = self.say("Switch to lab.")
        self.switch_lands(rec, "switch to lab", LAB, r["t0"], r["t1"])
        t_lines = now_ms()
        r2 = self.say("Switch to lab.")
        entry, onset, last, s = self.wait_spoken(r2["t1"], r"already with", 15)
        heard = self.hear(f"{rec['step']}b", onset - 300, last + 400) if onset else ""
        line = (entry or {}).get("text", "")
        self.check(rec, "already there: \"You're already with …\" said", entry and re.search(r"already with omarchy[- ]lab", line, re.I), line)
        self.check(rec, "… and heard", entry and overlap(line, heard) >= 0.6, heard)
        if onset:
            rec["timings"]["said→already heard"] = f"{(onset - r2['t1']) / 1000:.2f}s"
        st = self.page()
        moved = [n for n in st["nav"] if n["t"] >= r2["t0"]]
        self.check(rec, "no jump", not moved and self.on_lab(st["href"]), st["href"])
        if not self.a.real_upstream:
            self.check(rec, "no new switch line asked", not self.model_calls(LAB, t_lines, "switch_line"))
        rec["evidence"]["already"] = {"said": line, "heard": heard}
        self.settle(10)

    def s6(self, rec):
        r = self.say("Switch to main.")
        self.switch_lands(rec, "switch to main", HOME, r["t0"], r["t1"])
        stackmod.brain_stop(self.lab)
        t0 = time.time()
        known = self.wait_reachable(False, 60)
        rec["timings"]["lab stopped→home knows"] = f"{time.time() - t0:.1f}s"
        if not known:
            raise RigError("home never marked the stopped lab unreachable")
        time.sleep(11)  # the agent's root list (cached ≤ 10 s) catches up too
        r2 = self.say("Switch to lab.")
        entry, onset, last, s = self.wait_spoken(r2["t1"], r"isn.?t answering|not answering", 15)
        heard = self.hear(rec["step"] + "b", onset - 300, last + 400) if onset else ""
        line = (entry or {}).get("text", "")
        c1 = self.agent_find(r2["t0"] - 500, r"voice command \(switch → omarchy-lab")
        rec["evidence"].update({"c1": c1 and c1[1], "notice": line, "heard": heard})
        self.check(rec, "the agent sent C1 with reachable=False", c1 and "reachable=False" in c1[1], c1[1] if c1 else "no C1")
        self.check(rec, "the notice said (… isn't answering — you're still on omarchy)",
                   entry and re.search(r"omarchy[- ]lab isn.?t answering", line, re.I) and re.search(r"still on omarchy", line, re.I), line)
        self.check(rec, "… and heard", entry and overlap(line, heard) >= 0.6, heard)
        if onset:
            rec["timings"]["said→notice heard"] = f"{(onset - r2['t1']) / 1000:.2f}s"
        time.sleep(2)
        st = self.page()
        moved = [n for n in st["nav"] if n["t"] >= r2["t0"]]
        self.check(rec, "no jump", not moved and self.on_home(st["href"]), st["href"])
        ui = self.settle(10)
        self.check(rec, "hands-free goes on (listening)", ui.startswith("listening"), ui)

    def s7(self, rec):
        stackmod.brain_start(self.lab)
        t0 = time.time()
        if not self.wait_reachable(True, 60):
            raise RigError("home never saw the restarted lab answer")
        rec["timings"]["lab started→home knows"] = f"{time.time() - t0:.1f}s"
        time.sleep(11)
        r = self.say("Switch to lab.")
        self.switch_lands(rec, "switch to lab", LAB, r["t0"], r["t1"])
        stackmod.brain_stop(self.lab)
        time.sleep(1)
        r2 = self.say("Anything new over there? Over.")
        entry, onset, last, s = self.wait_spoken(r2["t1"], r"stopped answering", 25)
        heard = self.hear(rec["step"] + "b", onset - 300, last + 400) if onset else ""
        line = (entry or {}).get("text", "")
        dropped = self.agent_find(r2["t0"] - 500, r"switch_dropped")
        rec["evidence"].update({"dropped": dropped and dropped[1], "notice": line, "notice_heard": heard})
        self.check(rec, "the refused turn became switch_dropped (C4 → C1)", dropped, dropped[1] if dropped else "none in the agent log")
        self.check(rec, "the notice said (… stopped answering; that was not sent. Back to omarchy?)",
                   entry and re.search(r"omarchy[- ]lab stopped answering", line, re.I) and re.search(r"not sent", line, re.I)
                   and re.search(r"back to omarchy\s*\?", line, re.I), line)
        self.check(rec, "… and heard", entry and overlap(line, heard) >= 0.6, heard)
        if onset:
            rec["timings"]["said→dropped heard"] = f"{(onset - r2['t1']) / 1000:.2f}s"
        st = self.page()
        self.check(rec, "still on lab's page until the answer", self.on_lab(st["href"]), st["href"])
        self.settle(10)
        armed = self.agent_find(r2["t0"], r"expect_yes armed: then=switch root=omarchy\b")
        self.check(rec, "the phone armed C2 then:switch to home", armed, armed[1] if armed else "no 'expect_yes armed: then=switch root=omarchy'")
        r3 = self.say("Yes.")
        sub = {"step": rec["step"] + "c", "checks": [], "timings": {}, "evidence": {}}
        self.switch_lands(sub, "yes", HOME, r3["t0"], r3["t1"])
        rec["checks"] += [dict(c, name="yes → home: " + c["name"]) for c in sub["checks"]]
        rec["timings"].update({"yes:" + k: v for k, v in sub["timings"].items()})
        rec["evidence"]["yes"] = sub["evidence"]
        stackmod.brain_start(self.lab)  # the lab back for the steps after

    def s8(self, rec):
        st0 = self.page()
        if not self.on_home(st0["href"]):
            raise RigError(f"step 8 must start on home's MAIN, the page is {st0['href']}")
        r = self.say("Switch to dark mode.")
        time.sleep(5)
        st = self.page()
        moved = [n for n in st["nav"] if n["t"] >= r["t0"]]
        c1 = self.agent_find(r["t0"] - 500, r"voice command \(switch")
        self.check(rec, "no switch command", not c1, c1[1] if c1 else "")
        self.check(rec, "no jump", not moved, json.dumps(moved)[:200])
        r2 = self.say("And what time is it? Over.")
        um = self.answer_turn(rec, dict(r2, t0=r["t0"]), HOME, r"dark mode")
        self.check(rec, "the words rode the next turn (\"dark mode\" … \"what time\")", um and re.search(r"what time", um["text"], re.I),
                   um["text"][:160] if um else "")

    def s9(self, rec):
        st0 = self.page()
        if not self.on_home(st0["href"]):
            raise RigError(f"step 9 must start on home's MAIN, the page is {st0['href']}")
        try:
            self.phone.call("tap", tab=self.tab, testid="free-exit")
        except RuntimeError as e:
            raise RigError(f"hands-free off: {e}") from e
        time.sleep(2)
        ui = self.since(now_ms())["uiState"]
        self.check(rec, "hands-free off before the hold", ui.startswith("off"), ui)
        w = self.wav("Switch to lab.")
        t_before = now_ms()
        log(f"[run {self.k}] HOLDS the mic and SAYS: Switch to lab.")
        h = self.phone.call("hold", tab=self.tab, testid="composer-mic", wav=w, pre=1200, post=900, timeout=60)
        rec["evidence"]["hold"] = h
        st = self.page()
        early = [n for n in st["nav"] if t_before <= n["t"] < h["tUp"]]
        self.check(rec, "no jump while the mic is held", not early, json.dumps(early)[:200])
        c1_early = self.agent_find(t_before - 500, r"voice command \(switch")
        if c1_early:
            self.check(rec, "C1 only after the release", c1_early[0] >= h["tUp"] - 300, f"C1 at {(c1_early[0] - h['tUp']) / 1000:+.2f}s from the release")
        self.switch_lands(rec, "switch to lab (held)", LAB, t_before, h["tUp"], handsfree=False)
        home_after = [m for m in self.messages(self.hb, self.home_main) if m["role"] == "user" and m["created"] >= t_before]
        self.check(rec, "nothing posted to home's MAIN", not home_after, json.dumps([m["text"][:60] for m in home_after]))

    def s10(self, rec):
        """lab stops and the owner speaks before home's peer poll (every 30 s) has noticed: GET /root still
        says reachable, the agent sends reachable=True, the phone may jump. Lead ruling 12-08 (plan "C3 says
        the root is dead"): C3 answers 502/503 without root_status → the phone goes back to where the owner
        was and speaks the S5a notice; the fallback line is never said for a dead root."""
        if not self.root_entry().get("reachable"):
            stackmod.brain_start(self.lab)
            self.wait_reachable(True, 60)
        st0 = self.page()
        # stopped while the box is still transcribing the command: home's flag (and the agent's root list)
        # still say reachable when C1 goes out — the window this step is about
        r = self.say("Switch to lab.")
        time.sleep(S10_STOP_AFTER_S)
        stackmod.brain_stop(self.lab)
        t_stop = now_ms()
        flag = self.root_entry().get("reachable")
        entry, onset, last, s = self.wait_spoken(r["t1"], r"isn.?t answering|not answering", 15)
        heard = self.hear(rec["step"], onset - 300, last + 400) if onset else ""
        line = (entry or {}).get("text", "")
        time.sleep(1.5)
        s = self.since(r["t0"])
        st = self.page()
        c1 = self.agent_find(r["t0"] - 500, r"voice command \(switch")
        said = [x.get("text") for x in s["tts"]]
        moves = [n["href"] for n in st["nav"] if n["t"] >= r["t0"]]
        rec["evidence"].update({"said→stopped": f"{(t_stop - r['t1']) / 1000:.1f}s", "home_flag_at_command": flag, "c1": c1 and c1[1],
                                "said": said, "heard": heard, "moves": moves, "url": st["href"],
                                "diag": [d["msg"] for d in s["diag"]][-15:]})
        log(f"[run {self.k}]    home's flag at the command: reachable={flag} · C1: {c1 and c1[1]} · moves: {moves} · said: {said}")
        if c1 and "reachable=True" not in c1[1]:
            rec["evidence"]["note"] = "home already knew (the 30 s window was missed): this ran as step 6"
        if self.a.grade_10:
            self.check(rec, "the notice said (… isn't answering — you're still on omarchy)",
                       entry and re.search(r"omarchy[- ]lab isn.?t answering", line, re.I) and re.search(r"still on omarchy", line, re.I), line)
            self.check(rec, "… and heard", entry and overlap(line, heard) >= 0.6, heard)
            self.check(rec, "no fallback line for a dead root", not any(re.search(r"anything for me", x or "", re.I) for x in said), json.dumps(said))
            self.check(rec, "back where the owner was (home's MAIN)", self.on_home(st["href"]) and self.on_home(st0["href"]), st["href"])
            self.check(rec, "no reload (the window marker survived)", st["mark"] == self.mark, f"marker {st['mark']!r}")
            if onset:
                rec["timings"]["said→notice heard"] = f"{(onset - r['t1']) / 1000:.2f}s"
            ui = self.settle(10)
            self.check(rec, "hands-free goes on (listening)", ui.startswith("listening"), ui)
        stackmod.brain_start(self.lab)
        self.wait_reachable(True, 60)

    def s11(self, rec):
        """lab HANGS (its brain frozen with SIGSTOP: no connection reset, like a sleeping Mac or a link that died
        silently): home's flag stays true, C1 says reachable, the phone jumps; home's C3 answers 504 "did not
        answer in time" (~3 s after C1). Plan amendment 12-08 (root-switch 4851b828): a brain 504 = dead → back
        where the owner was + the S5a notice, said at the verdict, never held back by the transcript poll; no
        line, no fallback. --no-grade-11 only records it."""
        if not self.root_entry().get("reachable"):
            stackmod.brain_start(self.lab)
            self.wait_reachable(True, 60)
        st0 = self.page()
        unit = f"rootsim-{self.lab['sim']}.service"
        subprocess.run(["systemctl", "--user", "kill", "--signal=SIGSTOP", unit], capture_output=True)
        try:
            r = self.say("Switch to lab.")
            entry, onset, last, _ = self.wait_spoken(r["t1"], r"isn.?t answering|not answering", 30)
            heard = self.hear(rec["step"], onset - 300, last + 400) if onset else ""
            time.sleep(3)  # anything said after the notice (a late line or fallback) counts too
            s = self.since(r["t0"])
            st = self.page()
            c1 = self.agent_find(r["t0"] - 500, r"voice command \(switch")
        finally:
            subprocess.run(["systemctl", "--user", "kill", "--signal=SIGCONT", unit], capture_output=True)
        line = (entry or {}).get("text", "")
        said = [(round((x["t"] - r["t1"]) / 1000, 2), x.get("text")) for x in s["tts"]]
        moves = [(round((n["t"] - r["t1"]) / 1000, 2), n["href"]) for n in st["nav"] if n["t"] >= r["t0"]]
        rec["evidence"].update({"c1": c1 and c1[1], "said (s after speech)": said, "moves": moves, "url": st["href"], "heard": heard,
                                "diag": [d["msg"] for d in s["diag"]][-20:]})
        log(f"[run {self.k}]    frozen lab · C1: {c1 and c1[1]} · moves: {moves} · said: {said}")
        if c1 and "reachable=False" in c1[1]:
            rec["evidence"]["note"] = "home already knew lab was not there (C1 reachable=False): no jump case"
        tim = rec["timings"]
        if c1 and entry:
            tim["C1→notice asked (verdict)"] = f"{(entry['t'] - c1[0]) / 1000:.2f}s"
        if c1 and moves:
            back = [n for n in st["nav"] if n["t"] >= r["t0"] and self.on_home(n["href"])]
            if back:
                tim["C1→back home"] = f"{(back[-1]['t'] - c1[0]) / 1000:.2f}s"
        if onset:
            tim["said→notice heard"] = f"{(onset - r['t1']) / 1000:.2f}s"
        if self.a.grade_11:
            self.check(rec, "the agent sent C1 (switch → omarchy-lab)", c1, c1[1] if c1 else "no C1")
            self.check(rec, "the notice said (Omarchy-lab isn't answering — you're still on omarchy.)",
                       entry and re.search(r"omarchy[- ]lab isn.?t answering", line, re.I) and re.search(r"still on omarchy", line, re.I), line)
            self.check(rec, "… and heard", entry and overlap(line, heard) >= 0.6, heard)
            self.check(rec, f"the verdict within {S11_VERDICT_MAX_S:.1f} s of the command (C1 → notice asked)",
                       c1 and entry and (entry["t"] - c1[0]) / 1000 <= S11_VERDICT_MAX_S,
                       tim.get("C1→notice asked (verdict)", "no notice"))
            others = [t for _, t in said if not re.search(r"isn.?t answering", t or "", re.I)]
            self.check(rec, "nothing else said (no switch line, no fallback)", not others, json.dumps(others, ensure_ascii=False))
            self.check(rec, "back on home's MAIN page", self.on_home(st["href"]) and self.on_home(st0["href"]), st["href"])
            self.check(rec, "no reload (the window marker survived)", st["mark"] == self.mark, f"marker {st['mark']!r}")
            ui = self.settle(15)
            self.check(rec, "hands-free goes on (listening)", ui.startswith("listening"), ui)
        self.wait_reachable(True, 60)

    STEPS = {"1": ("switch to lab, hands-free", "s1"), "2": ("\"yes\" answers lab's line", "s2"), "3": ("a normal turn on lab", "s3"),
             "4": ("switch to main, waiting count", "s4"), "5": ("switch to lab, then already there", "s5"),
             "6": ("a dead root: notice, no jump", "s6"), "7": ("lab drops after the jump: notice, yes → home", "s7"),
             "8": ("switch to dark mode = words", "s8"), "9": ("held mic: acts on release", "s9"),
             "10": ("a root that JUST stopped: back + notice", "s10"),
             "11": ("a root that HANGS (frozen brain): back + notice", "s11")}

    def go(self, steps):
        for sid in steps:
            title, fn = self.STEPS[sid]
            # each step starts where the earlier ones left the phone; a step that needs another place
            # gets there first (a red earlier must not hide the later steps)
            self.place_for(sid)
            rec = self.step(sid, title, getattr(self, fn))
            if ((sid == "11" and not self.a.grade_11) or (sid == "10" and not self.a.grade_10)) \
                    and not any(c["name"] == "step ran" for c in rec["checks"]):
                rec["ok"] = None  # recorded, not graded

    def place_for(self, sid):
        need = {"1": HOME, "2": LAB, "3": LAB, "4": LAB, "5": HOME, "6": LAB, "7": HOME, "8": HOME, "9": HOME, "10": HOME, "11": HOME}[sid]
        st = self.page()
        here = LAB if self.on_lab(st["href"]) else HOME if self.on_home(st["href"]) else None
        if sid in ("1", "5", "8", "9") and not self.root_entry().get("reachable"):
            stackmod.brain_start(self.lab)
            self.wait_reachable(True, 60)
        if here == need and st["mark"] == self.mark:
            ui = self.settle(10)
            if ui.startswith("listening"):
                return
        log(f"[run {self.k}] (placing the phone on {need} for step {sid}: it is on {st['href']}, ui {self.since(now_ms())['uiState']})")
        url = (self.home["app"] + f"/session/main?id={self.home_main}") if need == HOME else self.lab_url()
        self.phone.call("open", tab=self.tab, url=url, timeout=90)
        self.handsfree_on()
        self.mark = "rs-" + secrets.token_hex(6)
        self.phone.call("eval", tab=self.tab, js=f"window.__rsMark = {json.dumps(self.mark)}; true")
        self.phone.call("eval", tab=self.tab, js=NAV_JS)
        self.steps.append({"step": f"{sid}-placed", "title": f"rig placed the phone on {need} (reload) before step {sid}", "checks": [],
                           "ok": None, "timings": {}, "evidence": {"from": st["href"]}})


def steps_of(spec):
    out = []
    for part in spec.split(","):
        if "-" in part:
            a, b = part.split("-")
            out += [str(i) for i in range(int(a), int(b) + 1)]
        elif part:
            out.append(part)
    return out


def write_run(run, out):
    rep = {"run": run.k, "steps": run.steps, "ok": all(s["ok"] for s in run.steps if s["ok"] is not None)}
    json.dump(rep, open(os.path.join(out, "report.json"), "w"), indent=1, default=str)
    lines = [f"# root-switch acceptance — run {run.k}: {'PASS' if rep['ok'] else 'FAIL'}", ""]
    for s in run.steps:
        mark = "·" if s["ok"] is None else ("PASS" if s["ok"] else "**FAIL**")
        lines.append(f"## step {s['step']} · {s['title']} · {mark}")
        for c in s["checks"]:
            lines.append(f"- {'ok' if c['ok'] else '**RED**'} {c['name']}" + (f" — `{str(c['detail'])[:220]}`" if c.get("detail") else ""))
        if s["timings"]:
            lines.append("- timings: " + " · ".join(f"{k} {v}" for k, v in s["timings"].items()))
        lines.append("")
    open(os.path.join(out, "report.md"), "w").write("\n".join(lines))
    return rep


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--port", type=int, default=4600)
    ap.add_argument("--steps", default="1-11")
    ap.add_argument("--name", default="rsacc")
    ap.add_argument("--out", default=os.path.expanduser(f"~/.cache/rs-accept/runs/{time.strftime('%Y%m%d-%H%M%S')}"))
    ap.add_argument("--keep", action="store_true", help="leave the last stack up")
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--real-upstream", action="store_true", help="the brains' real model (keep it to ≤ 10 calls)")
    ap.add_argument("--fresh-mains", action="store_true",
                    help="no earlier exchange in lab's MAIN (a brand-new MAIN: its first message is the switch line)")
    ap.add_argument("--no-grade-11", dest="grade_11", action="store_false",
                    help="record step 11 (a hung root) without grading it (plan amendment 4851b828 grades it)")
    ap.add_argument("--no-grade-10", dest="grade_10", action="store_false",
                    help="record step 10 (a root that just stopped) without grading it (lead ruling 12-08 grades it)")
    a = ap.parse_args()
    steps = steps_of(a.steps)
    os.makedirs(a.out, exist_ok=True)
    log(f"root-switch acceptance: {a.runs} run(s), steps {','.join(steps)}, out {a.out}")
    reps, rig_err = [], None
    for k in range(1, a.runs + 1):
        out = os.path.join(a.out, f"run-{k}")
        run = Run(a, k, out)
        try:
            run.up()
            run.go(steps)
        except RigError as e:
            rig_err = f"run {k}: {e}"
            log(f"RIG ERROR {rig_err}")
        except Exception as e:  # noqa: BLE001
            rig_err = f"run {k}: {type(e).__name__}: {e}"
            log(f"RIG ERROR {rig_err}\n{traceback.format_exc()}")
        finally:
            keep = a.keep and k == a.runs
            a_keep, a.keep = a.keep, keep
            try:
                run.down()
            finally:
                a.keep = a_keep
        reps.append(write_run(run, out))
        if rig_err:
            break
    # summary across runs
    lines = [f"# root-switch acceptance — {len(reps)} run(s)", "", "| step | " + " | ".join(f"run {r['run']}" for r in reps) + " |",
             "|---|" + "---|" * len(reps)]
    for sid in steps:
        row = [f"{sid} {Run.STEPS[sid][0]}"]
        for r in reps:
            s = next((x for x in r["steps"] if x["step"] == sid), None)
            if s is None:
                row.append("—")
            else:
                reds = [c["name"] for c in s["checks"] if not c["ok"]]
                verdict = "info: " + json.dumps({k: s["evidence"].get(k) for k in ("c1", "moves", "said", "said (s after speech)") if k in s["evidence"]},
                                                 ensure_ascii=False)[:300] \
                    if s["ok"] is None else ("PASS" if s["ok"] else "FAIL: " + "; ".join(reds)[:200])
                row.append(verdict + ("<br>" + " · ".join(f"{k} {v}" for k, v in s["timings"].items()) if s["timings"] else ""))
        lines.append("| " + " | ".join(row) + " |")
    if rig_err:
        lines += ["", f"**rig error**: {rig_err}"]
    open(os.path.join(a.out, "summary.md"), "w").write("\n".join(lines) + "\n")
    print("\n".join(lines))
    if rig_err:
        sys.exit(3)
    sys.exit(0 if reps and all(r["ok"] for r in reps) else 1)


if __name__ == "__main__":
    main()
