#!/usr/bin/env python3
"""duplex-accept.py — hands-free DUPLEX on the real stack (12-17, spec voice-duplex-spec.md rev 2).

The root-switch rig's stack (sim/voice/stack.py: one root, the app of this worktree in a Pixel-7 Chromium
whose mic gets real speech, the REAL voice agent, the box's real STT, a private LiveKit) with a scripted
owner and a deterministic model (rs_upstream.py: a SLOW answer and a LONG answer on demand). Never the
live :7880 / :4101 / :8447 or the live line.

    duplex-accept.py [--runs 3] [--port 4700] [--out DIR] [--keep]

  R1  a long turn (≥ 15 s of speech) while the reply to an EARLIER turn lands:
      · the owner's mic is never muted (the page's mic track `enabled` events, bridge `mic-off`)
      · the reply is synthesized while he talks and HELD: the card "wants to speak" shows, no sound before his "over"
      · "… over" → the held reply plays ≤ 1.5 s after the agent's keyword commit; his long turn reaches the brain whole
  R3  a TAP ("send what you said") right after words, while an earlier reply is held (owner 12-23 21:16:29): the
      agent closes the turn (turn_state → closed after the tap), the held reply plays without ▶, and the tapped words
      reach the brain once
  R2  talk-over during a playing reply: the deck pauses once the agent has his words (its final), the words join his
      turn, "… over" → the reply goes on and the turn (both parts) reaches the brain; before that the reply's own
      echo (the speaker wired into the mic) pauses nothing
  R4  EARLY-START SPEECH (12-23): a reply WRITTEN slowly (six sentences, ~13 s) — its first sentence is heard long before
      the run completes (the brain's stored reply `completed` time), every sentence is said exactly once (none lost, none
      repeated, in order), his mic is never muted and nothing is left "wants to speak". With VSIM_EARLY_SPEECH=0 (the
      agent's EARLY_SPEECH switch off = today) the first sound comes only after the run completes and R4 is RED.
  R5  REPLAY (--cases DIR [--conv classic|new|both] [--runs N] [--only c01,c05] [--fault early0]): the owner's real conversations
      (sim/voice/replay_extract.py) spoken into the page, the coordinator's real replies served with their real run times,
      machine scores per case and mode (replay_score.py) → OUT/replay-summary.{md,json}, OUT/replay-results.json, OUT/clips/.
  R6  REACTIVE OWNER (--reactive DIR [--user-agent omlx|scripted] [--fault nocues]): for what a fixed replay cannot judge — a model plays him (qwen
      on the Mac's oMLX, $0) and only HEARS: the STT of what the phone plays + the cues as sounds (tick, two notes down/up); it decides what to say
      next (say "over" again, wait, "stop", answer a yes/no); its words go through TTS into the mic. Scenarios: missed "over", a line drop, a long
      wait after "over", a yes/no. Scores (reactive_score.py): know-sent ms, repeated overs, words into a dead line, cues per minute (flag > 2).
      → OUT/reactive-summary.{md,json}, OUT/reactive-results.json. Needs VSIM_BRAIN_BIN=<a built brain>.
Output: OUT/run-N/{report.json,report.md,audio/,logs/}, OUT/summary.md. Exit 0 = all green, 1 = a red, 3 = rig error.
"""
import argparse, importlib.util, json, os, re, subprocess, sys, threading, time, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("rsa", os.path.join(HERE, "root-switch-accept.py"))
rsa = importlib.util.module_from_spec(spec)
sys.modules["rsa"] = rsa
spec.loader.exec_module(rsa)
Run, RigError, log, now_ms, overlap, norm, stackmod, hsim, Phone, secrets = (
    rsa.Run, rsa.RigError, rsa.log, rsa.now_ms, rsa.overlap, rsa.norm, rsa.stackmod, rsa.hsim, rsa.Phone, rsa.secrets)
HOME = rsa.HOME

A_TEXT = "Please check the lab leads slowly and tell me what you find. Over."
B_TEXT = ("While that runs, here is what I want for the next part. First, the dark theme needs a contrast pass on the small grey "
          "labels. Second, the strip at the bottom should keep showing the amber bars while the assistant works. Third, please keep "
          "the reply cards short, and tell me when something is waiting for me. That is everything for now. Over.")
TAP_TEXT = "And one more thing, please keep the labels short and tidy for the phone"
C_TEXT = "Give me a long answer about the plan. Over."
C2_TEXT = "Give me a long answer about the budget. Over."
S_TEXT = "Tell me the stream answer please. Over."
T_TEXT = "Wait, actually, I meant the other one."
U_TEXT = "Use the second one instead. Over."
BADGE_JS = """(() => { const s = document.querySelector('[data-testid="free-strip"]');
  return { badge: s && s.getAttribute('data-badge'), turn: s && s.getAttribute('data-turn'),
           want: !!document.querySelector('[data-testid="wants-to-speak"]'), synth: !!document.querySelector('[data-testid="synthesizing"]'),
           deck: !!document.querySelector('.oz-rate'), paused: !!document.querySelector('[aria-label="resume speech"]') }; })()"""


class DRun(Run):
    def up(self):
        base = self.a.port
        busy = subprocess.run(["ss", "-ltnH"], capture_output=True, text=True).stdout
        taken = {int(m) for m in re.findall(r":(\d+)\s", busy)}
        want = [base, base + 10, base + 20, base + 3800, base + 3801, base + 4000, base + 14000]
        clash = sorted(set(want) & taken)
        if clash:
            raise RigError(f"ports taken: {clash} — pick another --port")
        mport = base + 20
        mlog = os.path.join(self.logs, f"model-{HOME}.jsonl")
        self.mock_logs[HOME] = mlog
        env = dict(os.environ, MOCK_ROOT=HOME, MOCK_LOG=mlog, MOCK_NAP_RX="slowly", MOCK_NAP_S=str(self.a.nap), MOCK_LONG_RX="long answer", MOCK_STREAM_RX="stream answer",
                   **getattr(self, "mock_env", {}))
        self.mocks.append(subprocess.Popen([sys.executable, os.path.join(HERE, "rs_upstream.py"), str(mport)], env=env,
                                           stdout=open(os.path.join(self.logs, f"model-{HOME}.log"), "a"), stderr=subprocess.STDOUT))
        if not stackmod.wait_http(f"http://127.0.0.1:{mport}/calls", 15):
            raise RigError("the mock model did not come up")
        roots = [{"name": HOME, "note": "the main computer", "env": {"SIM_UPSTREAM_BASE_URL": f"http://127.0.0.1:{mport}"}}]
        stackmod.wipe(self.name, roots)
        log(f"[run {self.k}] stack {self.name} up on base :{base} …")
        try:
            self.stack = stackmod.up(self.name, roots, base)
        except Exception as e:  # noqa: BLE001
            raise RigError(f"stack: {e}") from e
        self.home = self.stack["roots"][0]
        self.hb = hsim.Brain(self.home["brain"])
        self.home_main = self.hb.main_id()
        self.phone = Phone("owner", self.logs, {"noiseDb": None, "echo": 0}, headed=self.a.headed)
        self.phone.call("open", tab=self.tab, url=self.home["app"] + f"/session/main?id={self.home_main}", timeout=90)
        self.handsfree_on()
        if getattr(self.a, "conv", "classic") == "new":
            # the owner's own gesture: one tap on the chip of the hands-free dock (default classic → new)
            self.phone.call("tap", tab=self.tab, testid="conv-chip")
            time.sleep(1.5)
            got = self.phone.call("eval", tab=self.tab, js="document.querySelector('[data-testid=conv-chip]')?.dataset.conv || ''")
            log(f"[run {self.k}] conversation rules chip → {got!r}")
            if "new" not in json.dumps(got):
                raise RigError(f"the chip did not flip to new: {got!r}")
        r = self.say("Good morning. Over.")
        entry, onset, last, _ = self.wait_spoken(r["t1"], self.reply_rx(HOME), 90)
        if not onset:
            raise RigError(f"setup: the morning turn's reply was never heard (said: {entry and entry.get('text')!r})")
        self.settle(30)

    # ── evidence helpers ──────────────────────────────────────────────────────
    def badge(self):
        try:
            return self.phone.call("eval", tab=self.tab, js=BADGE_JS, timeout=10)
        except Exception:  # noqa: BLE001
            return {}

    def sampled_say(self, text, pre=None):
        """say `text` (blocking in a thread) and sample the strip/card every 0.4 s meanwhile"""
        out, tl = {}, []
        th = threading.Thread(target=lambda: out.update(self.say(text)), daemon=True)
        th.start()
        while th.is_alive():
            b = self.badge()
            b["t"] = now_ms()
            tl.append(b)
            time.sleep(0.4)
        th.join()
        return out, tl

    def keyword_commits(self, since):
        return [(t, m) for t, m in self.agent_lines(since) if re.search(r"keyword commit \(over\)", m)]

    def mic_off(self, since):
        s = self.since(since)
        return [e for e in s["events"] if e["kind"] == "mic-off"]

    def voice_turns(self, since):
        return self.model_calls(HOME, since, "voice_turn")

    def diag_lines(self, since, rx):
        return [d for d in self.since(since)["diag"] if re.search(rx, d.get("msg", ""))]

    STEPS = {"R1": ("a long turn while an earlier reply lands", "r1"), "R2": ("talk over a playing reply", "r2"),
             "R3": ("tap send + late final: the held reply plays without ▶", "r3"),
             "R4": ("a streaming reply is spoken from its first sentence", "r4")}

    def go(self, steps):
        for sid in steps:
            title, fn = self.STEPS[sid]
            self.settle(20)
            t0 = now_ms()
            rec = self.step(sid, title, getattr(self, fn))
            try:  # every early-speech decision the page took since the run began (the setup's included)
                rec["evidence"]["early_diag_all"] = [f"{d['t'] - t0:+d}ms {d['msg']}" for d in self.since(0)["diag"] if re.search(r"early speech|reply is due|free|processing|mic back|listening|deck|your turn", d.get("msg", ""))][-90:]
            except Exception:  # noqa: BLE001
                pass
            try:  # the page's own diag of the step (what the page decided, and when), for the report
                rec["evidence"]["page_diag"] = [f"+{(d['t'] - t0) / 1000:.1f}s {d['msg']}" for d in self.since(t0)["diag"]][-120:]
            except Exception:  # noqa: BLE001
                pass

    # ── R1 ────────────────────────────────────────────────────────────────────
    def r1(self, rec):
        t_start = now_ms()
        a = self.say(A_TEXT)
        # this box's STT answers 8–25 s after the words: his next turn starts when the agent has taken the first
        # one (its commit), so the agent's own view of the two turns is in order (it lags the wall clock under load)
        end = time.time() + 60
        while time.time() < end and not self.keyword_commits(t_start - 500):
            time.sleep(0.3)
        b, tl = self.sampled_say(B_TEXT)
        t1b = b["t1"]
        self.check(rec, "his long turn lasts ≥ 15 s", (b["t1"] - b["t0"]) / 1000 >= 15, f"{(b['t1'] - b['t0']) / 1000:.1f}s")
        commits = []
        end = time.time() + 70
        while time.time() < end and len(commits) < 2:  # his 'over' reaches the agent as a final, 8–25 s after the speech on this box
            commits = self.keyword_commits(t_start - 500)
            x = self.badge()
            x["t"] = now_ms()
            tl.append(x)
            time.sleep(0.4)
        self.check(rec, "the agent committed both turns on their 'over'", len(commits) >= 2, f"{len(commits)} commits")
        t_commit_b = commits[-1][0] if len(commits) >= 2 else t1b
        tl_open = [x for x in tl if x["t"] < t_commit_b - 300]
        entry, onset, last, s = self.wait_spoken(t_start, r"Please check the lab", 40)
        self.check(rec, "the reply to the earlier turn was synthesized while he talked (its TTS request before his 'over')",
                   entry and entry["t"] < t_commit_b, f"request at +{((entry or {}).get('t', 0) - t_start) / 1000:.1f}s, commit at +{(t_commit_b - t_start) / 1000:.1f}s")
        badges = [x.get("badge") for x in tl_open if x.get("badge") is not None]
        rec["evidence"]["badges_during_his_turn"] = sorted(set(badges))
        want_seen = [x for x in tl_open if x.get("want")]
        self.check(rec, "the 'wants to speak' card showed while his turn was open (before his 'over')", want_seen, f"badges {sorted(set(badges))}")
        self.check(rec, "…and the working state before it (a run on this session)",
                   any(b in ("working", "synth") for b in badges), f"badges {sorted(set(badges))}")
        self.check(rec, "no sound of the reply before his 'over' (held)", onset and onset >= t_commit_b - 250,
                   f"onset {((onset or 0) - t_commit_b) / 1000:+.2f}s from the commit")
        if onset:
            dt = (onset - t_commit_b) / 1000
            rec["timings"]["commit→reply sound"] = f"{dt:.2f}s"
            self.check(rec, "the held reply plays within 1.5 s of his 'over' (the agent's keyword commit)", dt <= 1.5, f"{dt:.2f}s")
        off = self.mic_off(t_start)
        self.check(rec, "his mic was never muted (no mic-off in the whole scenario)", not off, f"{len(off)} mic-off events")
        bad = self.diag_lines(t_start, r"mic paused|arrived mid-run|echo gate: mic paused")
        self.check(rec, "the page never said it paused the mic", not bad, [d["msg"] for d in bad][:3])
        turns = self.voice_turns(t_start)
        heard_b = [t for t in turns if re.search(r"amber|contrast|strip", t["heard"], re.I)]
        self.check(rec, "his long turn reached the brain as ONE turn", len(heard_b) == 1, f"{len(heard_b)} turns carry it; all heard: {[t['heard'][:50] for t in turns]}")
        if heard_b:
            ov = overlap(B_TEXT, heard_b[0]["heard"])
            rec["timings"]["his turn, words heard"] = f"{ov:.0%}"
            self.check(rec, "…whole (≥ 85 % of its words, first and last included)",
                       ov >= 0.85 and re.search(r"dark theme", heard_b[0]["heard"], re.I) and re.search(r"waiting for me", heard_b[0]["heard"], re.I),
                       f"{ov} {heard_b[0]['heard'][:120]!r}")
        # and the reply to HIS turn comes after the held one (one at a time, oldest first)
        e2, o2, _, _ = self.wait_spoken(t_commit_b, r"While that runs", 45)
        self.check(rec, "the reply to his long turn is spoken after the held one", e2 and o2 and (not last or o2 >= last - 300), (e2 or {}).get("text"))
        rec["evidence"]["timeline"] = [{k: v for k, v in x.items() if k != "t"} for x in tl[::3]][:20]

    # ── R4 ────────────────────────────────────────────────────────────────────
    MARKS = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"]

    def r4(self, rec):
        t_start = now_ms()
        s = self.say(S_TEXT)
        entry, onset, last, snap = self.wait_spoken(s["t1"], r"Alpha", 90)
        self.check(rec, "the first sentence was spoken", entry and onset, (entry or {}).get("text"))
        # the brain's own view of when the run ended: the reply's `completed` time
        reply = None
        end = time.time() + 60
        while time.time() < end:
            ms = [m for m in self.messages(self.hb, self.home_main) if m["role"] == "assistant" and re.search(r"Alpha", m.get("text") or "")]
            if ms and ms[-1].get("completed"):
                reply = ms[-1]
                break
            time.sleep(0.5)
        self.check(rec, "the brain stored the whole reply", reply, "")
        if onset and reply:
            lead = (reply["completed"] - onset) / 1000
            rec["timings"]["first sound → run complete"] = f"{lead:.1f}s"
            rec["timings"]["his 'over' → first sound"] = f"{(onset - s['t1']) / 1000:.1f}s"
            self.check(rec, "the first sound came ≥ 2.5 s BEFORE the run completed", lead >= 2.5, f"{lead:.1f}s before the end")
        # the whole reply is said, once, in order
        self.settle(90)
        said = [x for x in self.since(s["t1"])["tts"] if x.get("text")]
        texts = [x["text"] for x in said]
        rec["evidence"]["tts_requests"] = [t[:90] for t in texts]
        counts = {m: sum(len(re.findall(m, t)) for t in texts) for m in self.MARKS}
        self.check(rec, "every sentence was asked of the voice exactly once", all(v == 1 for v in counts.values()), counts)
        order = [min((i for i, t in enumerate(texts) if m in t), default=99) for m in self.MARKS]
        self.check(rec, "…in the order they were written", order == sorted(order), order)
        self.check(rec, "the voice never got the feeling plan or a tag", not [t for t in texts if re.search(r"feel|\[mood|calm\b", t)], texts[:2])
        off = self.mic_off(t_start)
        self.check(rec, "his mic was never muted", not off, f"{len(off)} mic-off events")
        x = self.badge()
        self.check(rec, "no 'wants to speak' card left behind; the phone listens again", not x.get("want") and not x.get("deck"), x)
        turns = [t for t in self.voice_turns(t_start) if re.search(r"stream", t["heard"], re.I)]
        self.check(rec, "the turn reached the brain exactly once", len(turns) == 1, [t["heard"][:60] for t in turns])
        em = [m for _, m in self.agent_lines(t_start) if "reply_early" in m or "early speech" in m]
        rec["evidence"]["agent_early_lines"] = em[:6]
        self.settle(60)

    # ── R3 ────────────────────────────────────────────────────────────────────
    def r3(self, rec):
        t_start = now_ms()
        a = self.say(A_TEXT)
        end = time.time() + 60
        while time.time() < end and not self.keyword_commits(t_start - 500):
            time.sleep(0.3)
        # the next turn, no "over": said, then the tap lands while its segment is still in recognition (this box's
        # STT answers 8–25 s after the words) — the final arrives inside the tap's flush
        b = self.say(TAP_TEXT)
        t_tap = now_ms()
        self.phone.call("tap", tab=self.tab, testid="free-strip")
        end = time.time() + 70
        while time.time() < end and not [1 for t, m in self.agent_lines(t_tap - 200) if re.search(r"turn_state → closed", m)]:
            time.sleep(0.4)
        closed = [(t, m) for t, m in self.agent_lines(t_tap - 200) if re.search(r"turn_state → closed", m)]
        self.check(rec, "the agent pushed turn_state → closed after the tap", closed, "no closed push (the turn stayed open)")
        entry, onset, last, s_ = self.wait_spoken(t_start, r"Please check the lab", 60)
        rec["evidence"]["tts_texts"] = [(x.get("text") or "")[:90] for x in (s_ or {}).get("tts", [])]
        self.check(rec, "the held reply was spoken without a ▶ tap", onset, (entry or {}).get("text"))
        if onset:
            rec["timings"]["tap→reply sound"] = f"{(onset - t_tap) / 1000:.1f}s"
        x = self.badge()
        self.check(rec, "no 'wants to speak' card left behind, the turn reads closed", not x.get("want") and x.get("turn") == "closed", x)
        time.sleep(1)
        turns = [t for t in self.voice_turns(t_tap - 20000) if re.search(r"labels short|one more thing", t["heard"], re.I)]
        self.check(rec, "the tapped words reached the brain exactly once", len(turns) == 1, [t["heard"][:60] for t in turns])
        self.settle(60)

    # ── R2 ────────────────────────────────────────────────────────────────────
    def wait_deck(self, c, secs=90):
        end = time.time() + secs
        while time.time() < end and not any(re.search(r"Here is the plan", x.get("text") or "") for x in self.since(c["t1"])["tts"]):
            time.sleep(0.4)
        end = time.time() + 60
        while time.time() < end and not self.badge().get("deck"):
            time.sleep(0.2)
        return self.badge().get("deck")

    def r2(self, rec):
        t_start = now_ms()
        # (a) echo only: the speaker wired into the mic while a long reply plays — nothing of it pauses the reply
        self.phone.call("echo", tab=self.tab, gain=0.0)
        c1 = self.say(C_TEXT)
        self.check(rec, "the long reply is playing", self.wait_deck(c1), "")
        t_echo = now_ms()
        self.phone.call("echo", tab=self.tab, gain=0.7)
        paused_seen = False
        end = time.time() + 7
        while time.time() < end:
            paused_seen = paused_seen or bool(self.badge().get("paused"))
            time.sleep(0.2)
        self.phone.call("echo", tab=self.tab, gain=0.0)
        # …until it ends (the agent's finals of the echo come 8–15 s later, the reply still playing)
        end = time.time() + 70
        while time.time() < end and self.badge().get("deck"):
            paused_seen = paused_seen or bool(self.badge().get("paused"))
            time.sleep(0.3)
        # (a reply said in short units ends sooner than the box's STT answers: its echo's final may land after the deck
        # is gone — wait for it, the agent's line is the evidence)
        end = time.time() + 30
        while time.time() < end and not [1 for _, m in self.agent_lines(t_echo - 500) if re.search(r"echo of the reply dropped|heard over a playing reply", m)]:
            time.sleep(0.5)
        echo_lines = [m for _, m in self.agent_lines(t_echo - 500) if re.search(r"echo of the reply dropped|heard over a playing reply", m)]
        opened = [m for _, m in self.agent_lines(t_echo - 500) if "their turn opens" in m]
        rec["evidence"]["echo_lines"] = [m[:140] for m in echo_lines[:4]]
        self.check(rec, "its own echo in the mic: the agent drops it (log), never opens his turn", echo_lines and not opened, f"{echo_lines[:1]} opened={opened[:1]}")
        self.check(rec, "…and the reply was never paused by it", not paused_seen, "")
        self.settle(40)
        # (b) real words over it
        c2 = self.say(C2_TEXT)
        self.check(rec, "the second long reply is playing", self.wait_deck(c2), "")
        t = self.say(T_TEXT)
        t_open = t_pause = None
        end = time.time() + 70
        while time.time() < end:
            if t_open is None:
                ag = [(tt, m) for tt, m in self.agent_lines(t["t0"] - 500) if "their turn opens" in m]
                if ag:
                    t_open = ag[0][0]
            if self.badge().get("paused"):
                t_pause = now_ms()
                break
            time.sleep(0.15)
        self.check(rec, "his words over the reply paused it", t_pause, f"deck {self.badge()}")
        self.check(rec, "the agent opened his turn on those words (not dropped)", t_open, "")
        if t_pause and t_open:
            rec["timings"]["agent has his words→paused"] = f"{(t_pause - t_open) / 1000:.2f}s"
            # between two units the reply is silent: the time to pause starts when the next unit's audio is in
            audio = [d["t"] for d in self.diag_lines(t_start, r"tts: first audio in")]
            late = max(0, t_pause - RS.pause_from(t_open, t_pause, audio, self.since(t_start)["reply"])) / 1000
            rec["timings"]["of it, with something to pause"] = f"{late:.2f}s"
            self.check(rec, "the deck paused within 1.5 s of the later of: the agent has his words, the unit's first audio", t_pause >= t_open and late <= 1.5, f"{late:.2f}s")
        time.sleep(5)
        self.check(rec, "silence without 'over' keeps it paused (D2)", self.badge().get("paused"), self.badge())
        u = self.say(U_TEXT)
        resumed = t_commit = None
        end = time.time() + 70
        while time.time() < end:
            commits = self.keyword_commits(u["t0"] - 500)
            if commits and t_commit is None:
                t_commit = commits[-1][0]
            if t_commit and not self.badge().get("paused"):
                resumed = now_ms()
                break
            time.sleep(0.15)
        self.check(rec, "after 'over' the reply goes on", resumed, "")
        if resumed and t_commit:
            rec["timings"]["commit→resumed"] = f"{(resumed - t_commit) / 1000:.2f}s"
            self.check(rec, "…within 1.5 s of the agent's commit", (resumed - t_commit) / 1000 <= 1.5, f"{(resumed - t_commit) / 1000:.2f}s")
        off = self.mic_off(t_start)
        self.check(rec, "his mic was never muted", not off, f"{len(off)} mic-off events")
        time.sleep(1)
        turns = [x for x in self.voice_turns(t["t0"] - 500) if re.search(r"other one|second one", x["heard"], re.I)]
        self.check(rec, "both parts of his words reached the brain as ONE turn", len(turns) == 1 and re.search(r"other one", turns[0]["heard"], re.I)
                   and re.search(r"second one", turns[0]["heard"], re.I), [x["heard"] for x in turns])
        self.settle(90)


# ══ R5 — REPLAY of the owner's real conversations (architect verdict 12-24, "B") ═══════════════════════════════════
# A fixed replay, machine scored, classic vs new: his real words spoken into the phone's mic (TTS) with his real pauses,
# the coordinator's real reply text served by rs_upstream.py with its real time-to-first-token and run time. No LLM on
# either side. Cases: ~/.cache/duplex-replay/cases/*.json (sim/voice/replay_extract.py; never in git).
import hashlib
sys.path.insert(0, HERE)
import replay_score as RS  # noqa: E402
import reactive_score as RX  # noqa: E402
import user_agent as UA  # noqa: E402
OVER_RX = re.compile(r"\bover\b", re.I)
speech = rsa.speech
from array import array  # noqa: E402

CASES_DIR = os.path.expanduser("~/.cache/duplex-replay/cases")
VOICE_EN, VOICE_ZH = "am_adam", "zf_xiaobei"


def hub_quiet_s(log_path=None):
    """seconds since the live voice agent last logged CONVERSATION activity (he spoke, a turn moved, a command); 1e9 when never"""
    path = log_path or os.path.expanduser("~/.local/share/yggdrasil/hub/logs/voice-agent.log")
    last = 0
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 600_000))
            for line in f.read().decode("utf-8", "replace").splitlines():
                # conversation, not presence: he speaks / a turn moves / a command (a phone re-joining its room every ~10 min — "received job",
                # "RoomIO linked", "user_state → away" — loads no speech model)
                if re.search(r"user_state → (speaking|listening)|turn_state|turn → opencode|keyword commit|heard over|voice command|expect_yes|failed to recognize", line):
                    mm = re.search(r'"timestamp": "([^"]+)"', line)
                    if mm:
                        last = max(last, rsa.ts_ms(mm.group(1)))
    except OSError:
        return 1e9
    return (now_ms() - last) / 1000 if last else 1e9


def wait_quiet(minutes=10.0, wait_max_min=180.0):
    """the replay shares the box's speech with the owner's live line: run only after `minutes` of no room activity in the hub's voice-agent.log"""
    end = time.time() + wait_max_min * 60
    announced = False
    while True:
        q = hub_quiet_s()
        if q >= minutes * 60:
            return q
        if time.time() > end:
            raise RigError(f"the live voice line was never quiet for {minutes:.0f} min within {wait_max_min:.0f} min")
        if not announced or int(time.time()) % 600 < 31:
            log(f"live line busy ({q / 60:.1f} min since its last room activity) — waiting for {minutes:.0f} min of quiet")
            announced = True
        time.sleep(30)


def lk_admin(stack, room, method, body):
    """one LiveKit RoomService call (twirp) on the private server, an admin token minted from the run's own key"""
    import base64, hashlib as hl, hmac, urllib.request as ur
    lk = stack["livekit"]
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    pay = b64(json.dumps({"iss": lk["key"], "nbf": int(time.time()) - 10, "exp": int(time.time()) + 600, "sub": "replay",
                          "video": {"roomAdmin": True, "roomList": True, "room": room}}).encode())
    sig = b64(hmac.new(lk["secret"].encode(), f"{head}.{pay}".encode(), hl.sha256).digest())
    r = ur.Request(f"http://127.0.0.1:{lk['port']}/twirp/livekit.RoomService/{method}", data=json.dumps(body).encode(),
                   headers={"content-type": "application/json", "authorization": f"Bearer {head}.{pay}.{sig}"})
    with ur.urlopen(r, timeout=10) as resp:
        return json.loads(resp.read() or b"{}")


class RRun(DRun):
    """one stack, many (case, mode) plays: the page is reloaded per play (a fresh room), the mode is the page's own `oz-conv`"""

    def __init__(self, a, k, out):
        super().__init__(a, k, out)
        self.replay_q = os.path.join(self.logs, "replay-queue.json")
        json.dump({"q": []}, open(self.replay_q, "w"))
        self.mock_env = {"MOCK_REPLAY_Q": self.replay_q}
        self.url = None
        self.sid = None
        self.wavcache = {}

    def up(self):
        """two roots as the root-switch rig has them (home + a lab brain only): "switch to lab" needs a root to switch to"""
        base = self.a.port
        busy = subprocess.run(["ss", "-ltnH"], capture_output=True, text=True).stdout
        taken = {int(m) for m in re.findall(r":(\d+)\s", busy)}
        want = [base, base + 1, base + 10, base + 20, base + 21, base + 3800, base + 3801, base + 4000, base + 14000]
        clash = sorted(set(want) & taken)
        if clash:
            raise RigError(f"ports taken: {clash} — pick another --port")
        roots = []
        for i, n in enumerate((HOME, rsa.LAB)):
            mport = base + 20 + i
            mlog = os.path.join(self.logs, f"model-{n}.jsonl")
            self.mock_logs[n] = mlog
            env = dict(os.environ, MOCK_ROOT=n, MOCK_LOG=mlog, **(self.mock_env if i == 0 else {}))
            self.mocks.append(subprocess.Popen([sys.executable, os.path.join(HERE, "rs_upstream.py"), str(mport)], env=env,
                                               stdout=open(os.path.join(self.logs, f"model-{n}.log"), "a"), stderr=subprocess.STDOUT))
            if not stackmod.wait_http(f"http://127.0.0.1:{mport}/calls", 15):
                raise RigError("the mock model did not come up")
            roots.append({"name": n, "note": "the lab machine" if n == rsa.LAB else "the main computer",
                          "env": {"SIM_UPSTREAM_BASE_URL": f"http://127.0.0.1:{mport}"}, "no_ui": n == rsa.LAB})
        stackmod.wipe(self.name, roots)
        log(f"[run {self.k}] stack {self.name} up on base :{base} …")
        try:
            self.stack = stackmod.up(self.name, roots, base)
        except Exception as e:  # noqa: BLE001
            raise RigError(f"stack: {e}") from e
        self.home, self.lab = self.stack["roots"][0], self.stack["roots"][1]
        self.hb, self.lb = hsim.Brain(self.home["brain"]), hsim.Brain(self.lab["brain"])
        self.home_main, self.lab_main = self.hb.main_id(), self.lb.main_id()
        self.lb.req("POST", f"/session/{self.lab_main}/message", {"parts": [{"type": "text", "text": "Morning, lab machine here."}]}, timeout=90)
        if not self.wait_reachable(True, 60):
            raise RigError(f"home never saw {rsa.LAB} answer: {self.root_entry()}")
        self.lab_proxy = self.root_entry().get("main_proxy") or rsa.post(self.home["brain"] + f"/root/{rsa.LAB}/adopt", {"id": self.lab_main}).get("proxy")
        self.phone = Phone("owner", self.logs, {"noiseDb": None, "echo": 0, "captureCues": True}, headed=self.a.headed)
        self.url = self.home["app"] + f"/session/main?id={self.home_main}"
        self.phone.call("open", tab=self.tab, url=self.url, timeout=90)
        self.handsfree_on()
        r = self.say("Good morning. Over.")
        entry, onset, last, _ = self.wait_spoken(r["t1"], self.reply_rx(HOME), 90)
        if not onset:
            raise RigError(f"setup: the morning turn's reply was never heard (said: {entry and entry.get('text')!r})")
        self.settle(30)

    def room_ready(self, since, secs, room=None):
        """a page that opens a room whose agent is still in it (the MAIN's) gets no new 'ready' line: the agent answering the page's mode is the same"""
        r = super().room_ready(since, 2, room)
        if r:
            return r
        end = time.time() + secs
        while time.time() < end:
            if any("mode → free" in m for _, m in self.agent_lines(since - 500)):
                return room or self.sid or self.home_main
            time.sleep(0.4)
        return None

    # ── the owner's mouth: his sentences with his gaps ────────────────────────────────────────────────────────────
    def seg_wav(self, text):
        key = hashlib.sha1(text.encode()).hexdigest()[:12]
        if key not in self.wavcache:
            path = os.path.join(self.audio, f"seg-{key}.wav")
            cjk = bool(re.search(r"[一-鿿]", text))
            try:
                speech.tts(text, path, voice=VOICE_ZH if cjk else VOICE_EN, speed=1.0)
            except Exception as e:  # noqa: BLE001
                if not cjk:
                    raise RigError(f"the owner's mouth (TTS) failed on {text[:30]!r}: {e}") from e
                speech.tts("mm", path, voice=VOICE_EN, speed=0.8)  # no zh voice on this box: a hum stands for the filler
            self.wavcache[key] = path
        return self.wavcache[key]

    def say_wav(self, step, cut=None):
        segs = [dict(g) for g in step["segments"]]
        if step.get("over") and segs:
            segs[-1]["text"] = segs[-1]["text"].rstrip() + " Over."
        key = hashlib.sha1(json.dumps([segs, cut]).encode()).hexdigest()[:12]
        path = os.path.join(self.audio, f"say-{key}.wav")
        if os.path.isfile(path):
            return path
        rate, acc = None, array("h")
        for i, g in enumerate(segs):
            r, a = speech.read_wav(self.seg_wav(g["text"]))
            if rate is None:
                rate = r
                acc.extend(array("h", [0]) * int(0.3 * rate))
            elif g.get("gap_s"):
                acc.extend(array("h", [0]) * int(g["gap_s"] * rate))
            acc.extend(a)
        if cut:
            n = int(len(acc) * cut["keep"])
            acc = acc[:n]
            for j in range(min(n, int(0.05 * rate))):  # a 50 ms fade: the line went, not a click
                acc[n - 1 - j] = int(acc[n - 1 - j] * j / (0.05 * rate))
            acc.extend(array("h", [0]) * int(0.2 * rate))
        else:
            acc.extend(array("h", [0]) * int(0.4 * rate))
        speech.write_wav(path, rate, acc)
        return path

    # ── a play ─────────────────────────────────────────────────────────────────────────────────────────────────────
    def set_mode(self, mode):
        """the dock's own chip (data-testid conv-chip): one tap flips it, the page tells the agent by RPC conv_mode, mid-conversation too"""
        js = "(document.querySelector('[data-testid=\"conv-chip\"]')||{getAttribute:()=>null}).getAttribute('data-conv')"
        cur = self.phone.call("eval", tab=self.tab, js=js)
        if cur is None:  # a build without the switch IS classic: only "new" cannot be played on it
            if mode == "new":
                raise RigError("no conv chip on the hands-free dock: this build has no classic|new switch, `--conv new` cannot run on it")
            return
        if cur != mode:
            t = now_ms()
            self.phone.call("tap", tab=self.tab, testid="conv-chip")
            end = time.time() + 20
            while time.time() < end and not any(f"conv={mode}" in m and "was" in m for _, m in self.agent_lines(t - 500)):
                time.sleep(0.4)
            if self.phone.call("eval", tab=self.tab, js=js) != mode:
                raise RuntimeError(f"the chip did not flip to {mode}")  # a play that failed, not a rig that is down: the run goes on
            if not any(f"conv={mode}" in m and "was" in m for _, m in self.agent_lines(t - 500)):
                raise RuntimeError(f"the agent never took conv={mode} from the page (the chip's RPC)")
        self.settle(20)

    def new_session(self, title):
        """a fresh session per play: its own voice room → a fresh agent (no half-open turn of the last case), its own brain history"""
        self.sid = self.hb.req("POST", "/session", {"title": title, "agent": "coordinator", "engine": "root"})["id"]
        self.url = self.home["app"] + f"/session/{rsa.slugify(title)}?id={self.sid}"
        self.phone.call("open", tab=self.tab, url=self.url, timeout=90)
        self.handsfree_on()
        self.settle(15)

    def reset_room(self):
        """a fresh agent for every play (its turn state, a half-open turn of the last case): hands-free off, the agent leaves, hands-free on"""
        t = now_ms()
        try:
            self.phone.call("tap", tab=self.tab, testid="free-exit")
        except RuntimeError:
            pass
        end = time.time() + 45
        while time.time() < end and not any(re.search(r"process exiting|session closed", m) for _, m in self.agent_lines(t - 200)):
            time.sleep(0.5)
        time.sleep(1.5)
        self.handsfree_on()

    def wait_reply_onset(self, case, k, since, secs):
        end = time.time() + secs
        while time.time() < end:
            sn = self.since(since)
            on = RS.reply_onset(case, {"tts": sn["tts"], "spans": sn["reply"]}, k)
            if on is not None:
                return on
            time.sleep(0.3)
        return None

    def wait_reply_end(self, case, k, since, secs):
        """the reply's sound began and has been quiet for 1.8 s (or `secs` ran out): (onset, end)"""
        end_by = time.time() + secs
        onset = last = None
        while time.time() < end_by:
            sn = self.since(since)
            on = RS.reply_onset(case, {"tts": sn["tts"], "spans": sn["reply"]}, k)
            if on is not None:
                onset = onset or on
                sp = [x for x in sn["reply"] if x["b"] >= onset]
                last = max([x["b"] for x in sp] or [onset])
                if not sn["playing"] and sn["now"] - last > 1800:
                    return onset, last
            time.sleep(0.3)
        return onset, last

    def transcribe(self, path, t0, quiet_s=0.8):
        """what the speaker played, stretch by stretch (quiet ≥ quiet_s splits them), recognised: [{"a","b" (wall ms),"text"}]"""
        rate, am = speech.read_wav(path)
        env = RS.rms_env(am, rate, 0.1)
        stretches, start, last = [], None, None
        for i, v in enumerate(env + [0] * 20):
            if v > 150:
                start = i if start is None else start
                last = i
            elif start is not None and (i - last) * 0.1 >= quiet_s:
                stretches.append((start, last))
                start = None
        out = []
        for a_, b_ in stretches:
            seg = os.path.join(self.audio, "heard.wav")
            speech.write_wav(seg, rate, am[max(0, int((a_ * 0.1 - 0.2) * rate)):int(((b_ + 1) * 0.1 + 0.2) * rate)])
            try:
                text = speech.stt(seg)
            except Exception as e:  # noqa: BLE001
                raise RigError(f"the recogniser failed on the speaker's audio: {e}") from e
            out.append({"a": t0 + a_ * 100, "b": t0 + (b_ + 1) * 100, "text": text})
        return out

    def transcribe_joined(self, path, pad_s=0.1):
        """the speaker's recording with its silences taken out, recognised in one go: a sentence a pause split is whole again"""
        rate, am = speech.read_wav(path)
        env = RS.rms_env(am, rate, 0.1)
        h, keep = int(rate * 0.1), array("h")
        for i in range(len(env)):
            if any(v > 150 for v in env[max(0, i - int(pad_s * 10)):i + int(pad_s * 10) + 1]):
                keep.extend(am[i * h:(i + 1) * h])
        if not keep:
            return ""
        seg = os.path.join(self.audio, "joined.wav")
        speech.write_wav(seg, rate, keep)
        try:
            return speech.stt(seg)
        except Exception as e:  # noqa: BLE001
            raise RigError(f"the recogniser failed on the speaker's audio: {e}") from e

    def wait_reply_asked(self, case, k, since, secs):
        """when the page asks the voice for reply k (its first sentence): the wall ms of that request"""
        end = time.time() + secs
        while time.time() < end:
            tts = self.since(since)["tts"]
            n = RS.reply_tts_index(case, tts, k)
            if n is not None:
                return tts[n]["t"]
            time.sleep(0.1)
        return None

    def wait_still(self, since, quiet_s, secs):
        """nothing playing, and nothing new asked of the voice or heard for quiet_s: every reply that was going to come has come
        (a wait on one reply's sound can take another's for it, and "catch up" then came before the answer)"""
        end = time.time() + secs
        while time.time() < end:
            if RS.still(self.since(since), since, quiet_s * 1000):
                return True
            time.sleep(0.4)
        return False

    def wait_kept(self, case, k, since, secs):
        """until reply k was asked of the voice, or the page said it keeps one for "catch up" — and the speaker has gone quiet"""
        end = time.time() + secs
        while time.time() < end:
            sn = self.since(since)
            known = RS.reply_tts_index(case, sn["tts"], k) is not None or any(RS.COUNT_RX.search(x.get("text") or "") for x in sn["tts"])
            last = max([x["b"] for x in sn["reply"]] or [since])
            if known and not sn["playing"] and sn["now"] - last > 2500:
                return True
            time.sleep(0.4)
        return False

    def prepare(self, case):
        """his words as audio BEFORE the clock starts: a first play must not lose seconds to the box's TTS inside a timed step"""
        for st in case["steps"]:
            if st["do"] == "say":
                self.say_wav(st)
            elif st["do"] == "cut":
                self.say_wav(st, cut={"keep": st["keep"]})

    def play(self, case, mode, clip=False, tts_repeated=False):
        a = self.a
        self.prepare(case)
        if case.get("on_main"):
            self.sid, self.url = self.home_main, self.home["app"] + f"/session/main?id={self.home_main}"
            self.phone.call("open", tab=self.tab, url=self.url, timeout=90)
            self.handsfree_on()
            self.settle(15)
        else:
            self.new_session(f"replay {case['id']} {mode}")
        self.set_mode(mode)
        lean = lambda r: {"text": r["text"], "ttfb_s": r["ttfb_s"], "run_s": r["run_s"]}
        rq = {"q": [lean(r) for r in case["replies"] if not r.get("report")]}
        rq.update({"report": lean(r) for r in case["replies"] if r.get("report")})
        json.dump(rq, open(self.replay_q, "w"))
        hold = os.path.join(stackmod.CACHE, self.name, "hold.json")  # the gate reads it once (speech_gate.hold_for)
        if case.get("tts_hold"):
            h = case["tts_hold"]
            json.dump({"starts": RS.sents(case["replies"][h["reply"]]["text"])[0], "s": h["s"]}, open(hold, "w"))
        elif os.path.exists(hold):
            os.remove(hold)
        for bus in ("reply", "mic"):
            self.phone.call("pull", tab=self.tab, bus=bus, path=os.path.join(self.audio, "discard.wav"))
        cgs = rig_cgroups(self)
        t_case, psi0 = now_ms(), psi_read(cgs)
        stop, badge = threading.Event(), []
        loads = [os.getloadavg()[0]]

        def sampler():
            while not stop.is_set():
                loads.append(os.getloadavg()[0])
                b = self.badge()
                if b:
                    b["t"] = now_ms()
                    badge.append(b)
                stop.wait(0.3)

        threading.Thread(target=sampler, daemon=True).start()
        steps, waits, prev_end, fault = [], [], now_ms(), {}
        try:
            for i, st in enumerate(case["steps"]):
                an = st.get("anchor") or {"on": "prev_end", "dt_s": 0.5}
                if st.get("if_unsaid") is not None and RS.reply_tts_index(case, self.since(t_case)["tts"], st["if_unsaid"]) is not None:
                    continue  # "catch up" is only what he says when the report was not read out
                if st["do"] == "wait_still":
                    self.wait_still(t_case, st.get("quiet_s", 8), st.get("s", 60))
                    prev_end = now_ms()
                    continue
                if st["do"] == "wait_kept":
                    self.wait_kept(case, st["reply"], t_case, st.get("s", 30))
                    prev_end = now_ms()
                    continue
                if st["do"] in ("wait", "wait_reply"):
                    if st["do"] == "wait":
                        time.sleep(st["s"])
                        waits.append({"i": i, "t": now_ms(), "turn": (self.badge() or {}).get("turn")})
                        prev_end = now_ms()
                    else:
                        onset, last = self.wait_reply_end(case, st["reply"], t_case, st.get("s", 90))
                        prev_end = last or now_ms()
                    continue
                on = an.get("on", "prev_end")
                if on == "reply_onset":
                    ts = self.wait_reply_onset(case, an.get("reply", 0), t_case, 150)
                    if ts is None:
                        fault["anchor-missed"] = fault.get("anchor-missed", 0) + 1
                    at = (ts or now_ms()) + an.get("dt_s", 0) * 1000
                elif on == "reply_asked":  # the reply is loading: its speech has been asked for, nothing of it heard yet
                    ta = self.wait_reply_asked(case, an.get("reply", 0), t_case, 150)
                    if ta is None:
                        fault["anchor-missed"] = fault.get("anchor-missed", 0) + 1
                    at = (ta or now_ms()) + an.get("dt_s", 0) * 1000
                elif on == "reply_end":
                    onset, last = self.wait_reply_end(case, an.get("reply", 0), t_case, 150)
                    at = (last or now_ms()) + an.get("dt_s", 0) * 1000
                elif on == "start":
                    at = now_ms() + an.get("dt_s", 0) * 1000
                else:
                    at = prev_end + an.get("dt_s", 0) * 1000
                time.sleep(max(0.0, (at - now_ms()) / 1000))
                rec = {"i": i, "do": st["do"], "tag": st.get("tag"), "content": bool(st.get("content")), "over": bool(st.get("over")), "t0": now_ms()}
                if st["do"] == "say":
                    rec["segments"] = st["segments"]
                    wav = self.say_wav(st)
                    th = None
                    if st.get("report_after_s") is not None:  # a report from another session lands WHILE he says this
                        th = threading.Timer(st["report_after_s"], lambda: self._land_report(st["report"], rec, fault))
                        th.start()
                    r = self.phone.call("say", tab=self.tab, wav=wav, timeout=240)
                    if th:
                        th.join()
                    rec["t0"], rec["t1"] = r["t0"], r["t1"]
                    rec["closes"] = bool(st.get("over")) or (len(st["segments"]) == 1 and st["segments"][0]["text"].strip(" .!").lower() == "over")
                elif st["do"] == "cut":
                    rec["segments"] = st["segments"]
                    wav = self.say_wav(st, cut={"keep": st["keep"]})
                    dur = speech.duration(wav)
                    th = threading.Timer(max(0.0, dur - 0.5), lambda: self._drop_line(fault))
                    th.start()
                    r = self.phone.call("say", tab=self.tab, wav=wav, timeout=240)
                    th.join()
                    rec["t0"], rec["t1"], rec["closes"] = r["t0"], r["t1"], False
                    time.sleep(st.get("tail_s", 6.0))
                    if fault.get("dropped"):
                        self.handsfree_on()  # what he does: switch it on again
                    rec["t1"] = now_ms()
                elif st["do"] == "tap":
                    self.phone.call("tap", tab=self.tab, testid="free-strip")
                    rec["t1"] = now_ms()
                    rec["closes"] = True
                elif st["do"] == "echo":
                    self.phone.call("echo", tab=self.tab, gain=st.get("gain", 0.7))
                    time.sleep(st.get("dur_s", 6))
                    self.phone.call("echo", tab=self.tab, gain=0.0)
                    rec["t1"] = now_ms()
                    rec["closes"] = False
                steps.append(rec)
                prev_end = rec["t1"]
            # let his last words be recognised, the brain finish and the speaker go quiet
            self.stt_drain(t_case, max([x.get("t1", 0) for x in steps] or [t_case]))
            self.wait_idle(case, t_case, 70)
        finally:
            stop.set()
        t_end = now_ms()
        pressure = RS.pressure_pct(psi0, psi_read(cgs), (t_end - t_case) / 1000)
        sn = self.since(t_case)
        env = clip_paths = heard = None
        finals, joined = [], None
        try:  # what the speaker played, from the case's start: its level envelope scores a duck (a −6 dB drop) as well as a stop
            pr = self.phone.call("pull", tab=self.tab, bus="reply", path=os.path.join(self.audio, f"reply-{case['id']}-{mode}.wav"))
            pm = self.phone.call("pull", tab=self.tab, bus="mic", path=os.path.join(self.audio, f"mic-{case['id']}-{mode}.wav"))
            if pr.get("n"):
                rr, ar_ = speech.read_wav(pr["path"])
                env = {"t0": pr["t0"], "hop_s": 0.1, "v": RS.rms_env(ar_, rr, 0.1)}
                finals = self.stt_finals(t_case)  # read before the transcript below: what the recogniser gave the agent
                heard = self.transcribe(pr["path"], pr["t0"])
                joined = self.transcribe_joined(pr["path"])
            clip_paths = (pm, pr)
        except Exception as e:  # noqa: BLE001
            fault["pull-failed"] = str(e)[:100]
        msgs = [m for m in self.messages(self.hb, self.sid) if m["role"] == "assistant" and m["created"] >= t_case - 2000]
        done = []
        for rep in case["replies"]:
            m = next((m for m in msgs if m["completed"] and RS.overlap(rep["text"][:160], m["text"]) >= 0.8), None)
            done.append(m["completed"] if m else None)
        agent = [(t, m) for t, m in self.agent_lines(t_case - 500) if re.search(r"turn_state →|keyword commit|turn → opencode|heard over|echo of|their turn|voice command|conv=|line cut|line back|duck|paused|early|thanks", m)]
        tr = {"t_end": t_end, "steps": steps, "spans": sn["reply"], "tts": sn["tts"], "badge": badge, "agent": agent,
              "brain": [{"t": c["t"], "heard": c["heard"]} for c in self.model_calls(HOME, t_case, "voice_turn") if "Good morning" not in c["heard"]],
              "done": done, "waits": waits, "env": env, "heard": heard, "joined": joined}
        tail_badge = [{"t": b["t"] - t_case, "turn": b.get("turn"), "paused": b.get("paused"), "deck": b.get("deck"), "want": b.get("want")} for b in badge[-3:]]
        sc = RS.score(case, tr)
        # this box's CPU voice: a reply whose first audio takes > 20 s makes the app give up ("tts: no first audio after 20000ms") — the play
        # measures the box, not the rules: flagged, kept out of the medians (replies are cut at --max-reply-chars to keep this rare)
        sc["tts_giveups"] = sum(1 for d in sn["diag"] if "no first audio" in d["msg"])
        sc["rig_invalid"] = int(sc["tts_giveups"] > 0)
        for x in steps:  # did the case happen as written: the report's reply finished while he was still talking over the first one
            if x.get("report_t"):
                k = next((i for i, rep in enumerate(case["replies"]) if rep.get("report")), None)
                at = done[k] if k is not None else None
                sc["report_done_ms_after_talk_start"] = None if at is None else int(at - x["t0"])
                sc["report_landed_in_talk"] = int(at is not None and x["t0"] <= at <= x["t1"] + 1000)
                if at is None:
                    sc["rig_invalid"] = 1
                    fault["report-never-answered"] = True
        if case.get("second_before_reply"):  # the case is "he speaks again before the first sound": else it did not happen
            says = [x for x in steps if x["do"] == "say"]
            on = RS.reply_onset(case, {"tts": sn["tts"], "spans": sn["reply"]}, 0)
            sc["second_before_sound_ms"] = None if on is None or len(says) < 2 else int(on - says[1]["t1"])
            # a first reply that exists and never sounds is the product's doing, not a late second message
            if len(says) < 2 or (on is None and done[0] is None) or (on is not None and on < says[1]["t1"]):
                sc["rig_invalid"] = 1
                fault["second-message-late"] = True
        if case.get("second_while_loading"):  # s04: message 2 lands while reply 1 is loading or has just begun
            ok, sc["second_message"] = RS.second_while_loading(case, tr, mode)
            if not ok:
                sc["rig_invalid"] = 1
                fault["second-message-not-while-loading"] = sc["second_message"]
        # the page's own word that a turn of his was not over what sounds (counted from the whole diag, the trace keeps only its tail)
        sc["not_over_reply"] = [int(d["t"] - t_case) for d in sn["diag"] if "your turn was not over the reply" in d["msg"]]
        sc["gate_waited_ms"] = RS.gate_waits(sn["diag"])
        sc["inner_silences"] = RS.inner_silences(case, dict(tr, page=[f"{(d['t'] - t_case) // 1000}s {d['msg']}" for d in sn["diag"]]), t0=t_case)
        if case.get("answer_during_report"):  # s03: the answer must reach the phone while the report sounds
            ok, sc["answer_arrives_after_report_start_ms"] = RS.answer_during_report(case, tr, mode)
            # no time = the report never sounded though the answer is there: the product's doing, judged by the report rule
            if not ok and (sc["answer_arrives_after_report_start_ms"] is not None or all(d is None for i, d in enumerate(done) if not case["replies"][i].get("report"))):
                sc["rig_invalid"] = 1
                fault["answer-not-during-report"] = sc["answer_arrives_after_report_start_ms"]
        sc["load_max"] = round(max(loads), 1)
        if heard is None:  # no recording of the speaker: nothing about what was said can be judged
            sc["rig_invalid"] = 1
            fault.setdefault("no-speaker-audio", True)
        if fault:
            sc["rig_notes"] = fault
        RS.play_checks(sc, pressure, RS.slow_tts(sn["tts"], sn["now"]), tts_repeated)
        out = {"case": case["id"], "mode": mode, "t": t_case, "score": sc,
               "trace": {"stt": [[t - t_case, x] for t, x in finals], "joined": joined, "badge_tail": tail_badge, "heard": [{"a": x["a"] - t_case, "text": x["text"]} for x in heard or []], "steps": [{k: v for k, v in x.items() if k != "segments"} for x in steps], "waits": waits, "brain": tr["brain"], "done": done,
                         "tts": [{"t": x["t"] - t_case, "text": x["text"][:100], "status": x.get("status"), "head_ms": (x.get("tHead") or x["t"]) - x["t"]} for x in sn["tts"]][:30],
                         "spans": [[x["a"] - t_case, x["b"] - t_case] for x in sn["reply"]][:60],
                         "env": ({"t0": env["t0"] - t_case, "hop_s": env["hop_s"], "v": [round(v) for v in env["v"]]} if env else None),
                         "page": [f"{(d['t'] - t_case) // 1000}s {d['msg'][:110]}" for d in sn["diag"] if re.search(r"voice\]|early|reply|deck|hold|turn|speak|tts|mic|echo|pause|duck", d["msg"])][-90:],
                         "agent": [[t - t_case, m[:140]] for t, m in agent][:80]}}
        if clip and clip_paths:
            out["clip"] = self.save_clip(case["id"], mode, *clip_paths, tag=clip)
        for pth in (clip_paths or ()):
            try:
                os.remove(pth["path"]) if pth.get("path") else None
            except OSError:
                pass
        return out

    def _land_report(self, rep, rec, fault):
        """a report as the tree sends it: a message into the session with a sender (never marked test: test turns are never said)"""
        rec["report_t"] = now_ms()
        try:
            self.hb.req("POST", f"/session/{self.sid}/message", {"parts": [{"type": "text", "text": "[rig-report] " + rep["text"]}],
                        "meta": {"from": {"session": "ses_rigreport000001", "title": rep.get("from") or "Harbour crew"}}}, timeout=60)
        except Exception as e:  # noqa: BLE001
            fault["report-failed"] = str(e)[:120]

    def _drop_line(self, fault):
        try:
            for p in lk_admin(self.stack, self.sid, "ListParticipants", {"room": self.sid}).get("participants", []):
                if p["identity"].startswith("user") or "agent" not in p["identity"].lower():
                    lk_admin(self.stack, self.sid, "RemoveParticipant", {"room": self.sid, "identity": p["identity"]})
                    fault["dropped"] = p["identity"]
        except Exception as e:  # noqa: BLE001
            fault["drop-failed"] = str(e)[:120]

    def stt_finals(self, since):
        """what the recogniser answered the stack since then: [(wall ms, text)] — local only, never committed"""
        d = os.path.join(stackmod.CACHE, self.name, "stt")
        out = []
        for f in sorted(os.listdir(d)) if os.path.isdir(d) else []:
            if f.endswith(".json"):
                try:
                    j = json.load(open(os.path.join(d, f)))
                except (OSError, ValueError):
                    continue
                if j.get("t", 0) * 1000 >= since:
                    out.append((j["t"] * 1000, j.get("text", "")))
        return sorted(out)

    def stt_times(self, since):
        d = os.path.join(stackmod.CACHE, self.name, "stt")
        out = []
        try:
            for f in os.listdir(d):
                if f.endswith(".json"):
                    t = json.load(open(os.path.join(d, f))).get("t", 0) * 1000
                    if t >= since:
                        out.append(t)
        except (OSError, ValueError):
            pass
        return sorted(out)

    def stt_drain(self, since, last_say_end, max_s=75, quiet_s=6):
        """this box's STT answers 8–25 s after the words: wait until an answer for his LAST sound has come (one asked after it ended)
        and no more follow — the agent's decision (command / drop / turn) is logged when that final lands"""
        end = time.time() + max_s
        last_new = time.time()
        n = len(self.stt_times(since))
        while time.time() < end:
            ts = self.stt_times(since)
            if len(ts) != n:
                n, last_new = len(ts), time.time()
            if ts and ts[-1] >= last_say_end - 800 and time.time() - last_new >= quiet_s:
                return n
            time.sleep(0.5)
        return n

    def wait_idle(self, case, since, secs):
        """every reply the brain was queued is finished, no sentence is still being synthesised and nothing sounds for 4 s"""
        end = time.time() + secs
        n = len(case["replies"])
        while time.time() < end:
            sn = self.since(since)
            msgs = [m for m in self.messages(self.hb, self.sid) if m["role"] == "assistant" and m["created"] >= since - 2000 and m["completed"]]
            q = json.load(open(self.replay_q)).get("q") or []
            if len(msgs) >= n - len(q) and not q and RS.still(sn, since, 4000):
                return
            time.sleep(0.7)

    def save_clip(self, cid, mode, pm, pr, tag=None):
        d = os.path.join(self.a.out, "clips")
        os.makedirs(d, exist_ok=True)
        if not (pm.get("n") and pr.get("n")):
            return
        rm, am = speech.read_wav(pm["path"])
        rr, ar = speech.read_wav(pr["path"])
        t0 = min(pm["t0"], pr["t0"])
        am = array("h", [0]) * int((pm["t0"] - t0) / 1000 * rm) + am  # align the two buses on one clock
        ar = array("h", [0]) * int((pr["t0"] - t0) / 1000 * rr) + ar
        n = max(len(am), len(ar))
        am.extend(array("h", [0]) * (n - len(am)))
        ar.extend(array("h", [0]) * (n - len(ar)))
        am, ar = RS.squeeze_silence(am, ar, rm)  # the waits for STT and the brain cut to a second: a clip of what was said and heard
        st = array("h")  # owner on the left, the reply on the right: one stereo file per (case, mode)
        for x, y in zip(am, ar):
            st.append(x)
            st.append(y)
        import wave
        path = os.path.join(d, f"{cid}--{mode}" + (f"--{tag}" if isinstance(tag, str) else "") + ".wav")
        with wave.open(path, "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(rm)
            w.writeframes(st.tobytes())
        return path


# ── R6: the reactive owner (a model that only hears) ───────────────────────────────────────────────────────────────
class Hearing(threading.Thread):
    """what a person on the phone hears: the phone's speaker, pulled every 0.4 s. Speech is cut at a 0.9 s quiet and sent to the STT (the
    same Mac STT the agent uses) → "the phone says: …"; a short chunk made of the cue tones only is a cue, never a word; the page's own
    cue lines (diag) give the cues their time. The whole speaker recording is kept (its level envelope, the clips, the tone cross-check)."""
    HOP_S, LOUD, QUIET_MS, MAX_S = 0.05, 250, 900, 8.0

    def __init__(self, run, t0, tl):
        super().__init__(daemon=True)
        self.r, self.t0, self.tl = run, t0, tl
        self.stop_ev = threading.Event()
        self.rate = 16000
        self.rec, self.rec_t0 = array("h"), None
        self.cue_rec, self.cue_t0 = array("h"), None  # the page's own WebAudio (the cue tones) — a third bus, never the reply bus
        self.acc, self.acc_t = array("h"), None
        self.quiet_ms, self.last_loud = 0, 0
        self.jobs, self.pending = __import__("queue").Queue(), 0
        self.heard, self.cues, self.err = [], [], None
        self.seen_cues = set()
        threading.Thread(target=self._stt_worker, daemon=True).start()

    def busy_until(self, now_rel):
        """the phone is (or may still be) sounding: now, while a chunk is open or being recognised; else when its last sound ended"""
        if self.acc_t is not None or self.pending:
            return now_rel
        return self.last_loud - self.t0 if self.last_loud else 0

    def run(self):
        tmp = os.path.join(self.r.audio, "hear.wav")
        next_cues = 0
        while not self.stop_ev.is_set():
            try:
                r = self.r.phone.call("pull", tab=self.r.tab, bus="reply", path=tmp)
                if r.get("n"):
                    rate, smp = speech.read_wav(r["path"])
                    self.rate = rate
                    self._feed(r["t0"], smp)
                rc = self.r.phone.call("pull", tab=self.r.tab, bus="cue", path=os.path.join(self.r.audio, "hear-cue.wav"))
                if rc.get("n"):
                    _, csmp = speech.read_wav(rc["path"])
                    if self.cue_t0 is None:
                        self.cue_t0 = rc["t0"]
                    want = int((rc["t0"] - self.cue_t0) / 1000 * self.rate)
                    if want > len(self.cue_rec):
                        self.cue_rec.extend(array("h", [0]) * (want - len(self.cue_rec)))
                    self.cue_rec.extend(csmp)
                if time.time() >= next_cues:
                    next_cues = time.time() + 1.0
                    for c in UA.cue_events(self.r.since(self.t0)["diag"]):
                        key = (c["t"], c["kind"])
                        if key not in self.seen_cues:
                            self.seen_cues.add(key)
                            self.cues.append(c)
                            self.tl.add(c["t"] - self.t0, "cue", c["kind"])
            except Exception as e:  # noqa: BLE001
                self.err = f"{type(e).__name__}: {e}"[:120]
            self.stop_ev.wait(0.4)

    def _feed(self, t_ms, smp):
        if self.rec_t0 is None:
            self.rec_t0 = t_ms
        want = int((t_ms - self.rec_t0) / 1000 * self.rate)
        if want > len(self.rec):
            self.rec.extend(array("h", [0]) * (want - len(self.rec)))
        base = len(self.rec)
        self.rec.extend(smp)
        hop = int(self.HOP_S * self.rate)
        for i in range(0, len(smp) - hop + 1, hop):
            seg = smp[i:i + hop]
            rms = (sum(x * x for x in seg) / hop) ** 0.5
            t = self.rec_t0 + (base + i) / self.rate * 1000
            if rms > self.LOUD:
                if self.acc_t is None:
                    self.acc_t, self.acc = t, array("h")
                self.quiet_ms, self.last_loud = 0, t + self.HOP_S * 1000
                self.acc.extend(seg)
            elif self.acc_t is not None:
                self.acc.extend(seg)
                self.quiet_ms += self.HOP_S * 1000
            if self.acc_t is not None and (self.quiet_ms >= self.QUIET_MS or len(self.acc) >= self.MAX_S * self.rate):
                self._flush()

    def _flush(self):
        chunk = self.acc[:max(0, len(self.acc) - int(self.quiet_ms / 1000 * self.rate))] if self.quiet_ms else self.acc
        t_start, t_end = self.acc_t, self.acc_t + len(chunk) / self.rate * 1000
        self.acc_t, self.acc, self.quiet_ms = None, array("h"), 0
        if len(chunk) < 0.15 * self.rate or UA.is_tone(chunk, self.rate):
            return  # a click, or a cue (the cue's own event comes from the page)
        self.pending += 1
        self.jobs.put((t_start, t_end, chunk))

    def _stt_worker(self):
        while True:
            t_start, t_end, chunk = self.jobs.get()
            try:
                path = os.path.join(self.r.audio, f"hear-{int(t_start)}.wav")
                speech.write_wav(path, self.rate, chunk)
                text = speech.stt(path).strip()
                os.remove(path)
                if len(re.findall(r"\w", text)) >= 2:
                    self.heard.append({"t": t_start, "t1": t_end, "text": text})
                    self.tl.add(t_end - self.t0, "heard", text)
            except Exception as e:  # noqa: BLE001
                self.err = f"stt {type(e).__name__}: {e}"[:120]
            finally:
                self.pending -= 1

    def stop(self):
        self.stop_ev.set()
        self.join(8)
        if self.acc_t is not None:
            self._flush()
        end = time.time() + 20
        while self.pending and time.time() < end:
            time.sleep(0.2)


def app_pids(name):
    """the pids of this rig's own app unit (a transient user unit this run made): its cgroup's processes"""
    unit = f"vsim-app-{name}-{HOME}.service"
    cg = subprocess.run(["systemctl", "--user", "show", "-p", "ControlGroup", "--value", unit], capture_output=True, text=True).stdout.strip()
    try:
        return [int(x) for x in open(f"/sys/fs/cgroup{cg}/cgroup.procs").read().split()] if cg else []
    except OSError:
        return []


def run_reactive_play(self, scn, mode, llm, nocues=False, clip=False):
    """one reactive scenario in one mode: his opening is fixed, everything after is decided by the model-owner from what the phone plays"""
    import signal
    self.say_wav({"segments": scn["opening"]["segments"], "over": scn["opening"].get("over")})  # his opening is synthesized before the clock
    self.new_session(f"reactive {scn['id']} {mode}")
    self.set_mode(mode)
    self.phone.call("eval", tab=self.tab, js=f"(localStorage.setItem('oz-cues', '{'0' if nocues else '1'}'), 1)")
    q = [{"text": r["text"], "ttfb_s": r["ttfb_s"], "run_s": r["run_s"]} for r in scn["replies"] + scn.get("spare", [])]
    json.dump({"q": q}, open(self.replay_q, "w"))
    for bus in ("reply", "mic"):
        self.phone.call("pull", tab=self.tab, bus=bus, path=os.path.join(self.audio, "discard.wav"))
    t0 = now_ms()
    tl = UA.Timeline()
    agent = UA.UserAgent(llm, scn["goal"])
    agent.tl = tl
    hear = Hearing(self, t0, tl)
    stop, badge = threading.Event(), []

    def sampler():
        while not stop.is_set():
            b = self.badge()
            if b:
                b["t"] = now_ms()
                badge.append(b)
            stop.wait(0.3)

    ua, drop, fault_note, stopped = [], {}, {}, []
    miss_left = scn["opening"].get("miss_over", 0)
    dspec = (scn.get("fault") or {}).get("drop")

    def dead_line(dead_s):
        drop["t_drop"] = now_ms()
        try:
            for pid in app_pids(self.name):  # the phone's way to the app is gone: no new token, no speech — what a dead network is
                os.kill(pid, signal.SIGSTOP)
                stopped.append(pid)
            self._drop_line(fault_note)
            time.sleep(dead_s)
        finally:
            for pid in stopped:
                try:
                    os.kill(pid, signal.SIGCONT)
                except OSError:
                    pass
            stopped.clear()
            drop["t_restore"] = now_ms()

    def speak(text, segments=None, opening=False):
        nonlocal miss_left
        idx = len(ua)
        segs = segments or [{"text": text}]
        step = {"segments": segs}
        intended = " ".join(g["text"] for g in segs)
        missed = False
        if opening and scn["opening"].get("over"):
            intended += " Over."
            if miss_left > 0:  # the page plays his words, the agent never hears the "over": a lost keyword
                miss_left -= 1
                missed = True
            else:
                step["over"] = True
        wav = self.say_wav(step)
        if dspec and idx == dspec.get("utt", 0) and not drop:
            threading.Timer(dspec["after_s"], dead_line, (dspec["dead_s"],)).start()
        r = self.phone.call("say", tab=self.tab, wav=wav, timeout=240)
        rec = {"t0": r["t0"], "t1": r["t1"], "text": intended, "played_over": not missed and bool(OVER_RX.search(intended)), "missed_over": missed}
        rec["closes"] = rec["played_over"] or bool(RX.ANSWER_RX.search(intended))
        ua.append(rec)
        tl.add(r["t0"] - t0, "you", intended)
        agent.note_spoke(r["t1"] - t0, intended)
        return rec

    timed_out = False
    try:
        threading.Thread(target=sampler, daemon=True).start()
        hear.start()
        speak("", segments=scn["opening"]["segments"], opening=True)
        end_by = t0 + scn.get("max_s", 120) * 1000
        while True:
            now_a = now_ms()
            now = now_a - t0
            if now_a > end_by:
                timed_out = True
                break
            popped = len(q) - len(json.load(open(self.replay_q)).get("q") or [])
            msgs = [m for m in self.messages(self.hb, self.sid) if m["role"] == "assistant" and m["created"] >= t0 - 2000]
            ncomp = sum(1 for m in msgs if m["completed"])
            # what he wanted is answered (every written reply of the case was served and finished): he is done — a model-owner would otherwise
            # answer every "Okay." with another turn, a spiral that scores itself, not the system
            wanted_done = popped >= len(scn["replies"]) and ncomp >= popped
            why = None if wanted_done else agent.due(now, False, hear.busy_until(now))
            if why:
                last_you = max([u["t1"] - t0 for u in ua] or [0])
                say = agent.decide(now, why, (now - max(tl.last_t(), last_you)) / 1000)
                if say:
                    speak(say)
                    continue
            # the replies are all written, and the speaker has been quiet for 6 s and ≥ 10 s after the last was finished (its sentences are spoken one by one)
            fin = max([m["completed"] for m in msgs if m["completed"]] or [0]) - t0
            if wanted_done and now >= hear.busy_until(now) + 6000 and now >= fin + 10000 and now >= max([u["t1"] - t0 for u in ua] or [0]) + 6000:
                break
            time.sleep(0.3)
    finally:
        stop.set()
        for pid in stopped:
            try:
                os.kill(pid, signal.SIGCONT)
            except OSError:
                pass
        hear.stop()
    self.stt_drain(t0, max([u["t1"] for u in ua] or [t0]), max_s=30, quiet_s=4)
    t_end = now_ms()
    sn = self.since(t0)
    env = None
    rec_wav = os.path.join(self.audio, f"reply-{scn['id']}-{mode}.wav")
    if hear.rec_t0 is not None and len(hear.rec):
        speech.write_wav(rec_wav, hear.rate, hear.rec)
        env = {"t0": hear.rec_t0, "hop_s": 0.1, "v": RS.rms_env(hear.rec, hear.rate, 0.1)}
    try:
        pm = self.phone.call("pull", tab=self.tab, bus="mic", path=os.path.join(self.audio, f"mic-{scn['id']}-{mode}.wav"))
    except Exception as e:  # noqa: BLE001
        pm, fault_note["pull-failed"] = {}, str(e)[:100]
    cues = UA.cue_events(sn["diag"])
    if drop.get("t_drop"):
        lost = [c["t"] for c in cues if c["kind"] == "line_lost" and c["t"] >= drop["t_drop"]]
        back = [c["t"] for c in cues if c["kind"] == "line_back" and c["t"] >= drop.get("t_restore", 0)]
        rj = [d["t"] for d in sn["diag"] if "room connected" in d["msg"] and d["t"] >= drop.get("t_restore", 0)]
        drop["t_cue_lost"], drop["t_cue_back"] = (lost or [None])[0], (back or [None])[0]
        drop["t_back"] = (back or rj or [None])[0]
    msgs = [m for m in self.messages(self.hb, self.sid) if m["role"] == "assistant" and m["created"] >= t0 - 2000]
    done = []
    for rep in scn["replies"]:
        m = next((m for m in msgs if m["completed"] and RS.overlap(rep["text"][:160], m["text"]) >= 0.8), None)
        done.append(m["completed"] if m else None)
    agent_lines = [(t, m) for t, m in self.agent_lines(t0 - 500) if re.search(r"turn_state →|keyword commit|turn → opencode|heard over|echo of|their turn|voice command|conv=|line cut|line back|duck|paused|early|thanks|cue", m)]
    tones = [(round(a_ * 1000 + (hear.cue_t0 or 0)), hz) for a_, hz in UA.tone_spans(hear.cue_rec, hear.rate)] if len(hear.cue_rec) else []
    tr = {"t_end": t_end, "ua": ua, "cues": cues, "tones": tones, "drop": drop, "asks": agent.asks, "spans": sn["reply"], "tts": sn["tts"], "badge": badge,
          "agent": agent_lines, "done": done, "waits": [], "env": env,
          "brain": [{"t": c["t"], "heard": c["heard"]} for c in self.model_calls(HOME, t0, "voice_turn") if "Good morning" not in c["heard"]]}
    sc = RX.score_reactive(scn, tr)
    sc["tts_giveups"] = sum(1 for d in sn["diag"] if "no first audio" in d["msg"])
    sc["rig_invalid"] = int(sc["tts_giveups"] > 0)
    sc["timed_out"] = int(timed_out)
    if hear.err:
        fault_note["hearing"] = hear.err
    if fault_note:
        sc["rig_notes"] = fault_note
    rel = lambda x: None if x is None else int(x - t0)
    out = {"scenario": scn["id"], "case": scn["id"], "mode": mode, "t": t0, "score": sc,
           "trace": {"ua": [{"t0": rel(u["t0"]), "t1": rel(u["t1"]), "text": u["text"], "missed_over": u["missed_over"]} for u in ua],
                     "heard": [{"t": rel(h["t"]), "text": h["text"]} for h in hear.heard], "cues": [{"t": rel(c["t"]), "kind": c["kind"]} for c in cues],
                     "tones": [[rel(t), hz] for t, hz in tones], "drop": {k: rel(v) for k, v in drop.items()}, "asks": agent.asks,
                     "brain": [{"t": rel(b["t"]), "heard": b["heard"]} for b in tr["brain"]], "done": [rel(d) for d in done],
                     "badge_tail": [{"t": b["t"] - t0, "turn": b.get("turn"), "paused": b.get("paused"), "want": b.get("want")} for b in badge[-3:]],
                     "tts": [{"t": x["t"] - t0, "text": x["text"][:100]} for x in sn["tts"]][:30], "spans": [[x["a"] - t0, x["b"] - t0] for x in sn["reply"]][:60],
                     "agent": [[t - t0, m[:140]] for t, m in agent_lines][:80],
                     "page": [f"{(d['t'] - t0) // 1000}s {d['msg'][:110]}" for d in sn["diag"] if re.search(r"voice\]|cue|room|reconnect|signal|hold|turn|tts", d["msg"])][-50:],
                     "env": ({"t0": env["t0"] - t0, "hop_s": env["hop_s"], "v": [round(v) for v in env["v"]]} if env else None)}}
    if clip and pm.get("n") and env:
        self.save_clip(scn["id"], mode, pm, {"path": rec_wav, "n": len(hear.rec), "t0": hear.rec_t0})
    for pth in (pm.get("path"), rec_wav):
        try:
            os.remove(pth) if pth else None
        except OSError:
            pass
    # the next play gets a FRESH tab: a page that lived through a dead line holds a pile of requests it queued to the stopped app, and the
    # browser then refuses the next navigation in that tab (net::ERR_INSUFFICIENT_RESOURCES)
    try:
        self.phone.call("eval", tab=self.tab, js="(location.href = 'about:blank', 1)")
    except Exception:  # noqa: BLE001
        pass
    self.tab_n = getattr(self, "tab_n", 0) + 1
    self.tab = f"owner-{self.tab_n}"
    return out


RRun.play_reactive = run_reactive_play


def stray_cgroups(root, own):
    """cgroups other than `own` that our descendants moved into: Chromium puts its browser process into a scope of its own"""
    kids, cg = {}, {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                with open(f"/proc/{d}/stat") as f:
                    kids.setdefault(int(f.read().rsplit(")", 1)[1].split()[1]), []).append(int(d))
                with open(f"/proc/{d}/cgroup") as f:
                    cg[int(d)] = f.read().strip().split("::", 1)[-1]
            except (OSError, IndexError, ValueError):
                pass
    out, todo = set(), [root]
    while todo:
        p = todo.pop()
        todo += kids.get(p, [])
        if p in cg and cg[p] != own:
            out.add(cg[p])
    return sorted(out)


def rig_cgroups(run):
    """the units of a play: the page's (this process: its renderer and the model are in it), the browser's own scope, the agent's, the app's"""
    def of(unit):
        return subprocess.run(["systemctl", "--user", "show", "-p", "ControlGroup", "--value", unit], capture_output=True, text=True).stdout.strip()
    with open("/proc/self/cgroup") as f:
        own = f.read().strip().split("::", 1)[-1]
    cgs = {"page": own, "agent": of(f"vsim-agent-{run.name}-{HOME}.service"), "app": of(f"vsim-app-{run.name}-{HOME}.service")}
    weight = os.environ.get("VSIM_CPU_WEIGHT")
    for i, stray in enumerate(stray_cgroups(os.getpid(), own)):
        cgs[f"browser{i or ''}"] = stray
        if weight and stray.endswith(".scope") and "chromium" in stray.lower():  # ours by descent: give it the rig's priority too
            subprocess.run(["systemctl", "--user", "set-property", "--runtime", os.path.basename(stray), f"CPUWeight={weight}"], capture_output=True)
    return cgs


def psi_read(cgs):
    """cpu.pressure `some total` (µs) of each unit; None where there is none"""
    out = {}
    for k, cg in cgs.items():
        try:
            with open(f"/sys/fs/cgroup{cg}/cpu.pressure") as f:
                out[k] = int(f.readline().rsplit("total=", 1)[1]) if cg else None
        except (OSError, IndexError, ValueError):
            out[k] = None
    return out


def wait_calm(cgs, window_s=20, wait_max_s=300):
    """a soft gate only: the rig's own pressure over 20 s above the limit → wait, five minutes at most, then play (the play's own check decides)"""
    end = time.time() + wait_max_s
    while True:
        before = psi_read(cgs)
        time.sleep(window_s)
        p = RS.pressure_pct(before, psi_read(cgs), window_s)
        if all(v is not None and v <= RS.PSI_MAX for v in p.values()):
            return p
        if time.time() > end:
            log(f"the rig's own pressure stayed over {RS.PSI_MAX}% ({p}) — playing anyway")
            return p


def load_cases(dirs, only=None):
    """one directory, or several joined by commas (the owner's cases outside git, a synthetic one in it)"""
    cs = []
    for d, f in ((d, f) for d in dirs.split(",") for f in sorted(os.listdir(d))):
        if f.endswith(".json"):
            c = json.load(open(os.path.join(d, f)))
            if c.get("schema") == "duplex-replay/1" and (not only or any(c["id"].startswith(o) for o in only)):
                cs.append(c)
    return cs


def choose_speech(which):
    """the box's own CPU speech (faster-whisper-small + Kokoro on :8000: slow, 8–25 s per recognition) or the live line's: the Mac's STT/TTS
    (Qwen3-ASR + Kokoro-MLX, ~1 s) — what the owner really has. The replay runs only when the live line is quiet, so sharing it is safe.
    auto = the Mac when it answers /health. Returns a one-line description; sets the env stack.py reads."""
    import urllib.request as ur
    env = stackmod.env_file("~/.cache/root-sim/preview-agent.env")
    url, model = env.get("SPEACHES_URL"), env.get("STT_MODEL")
    mac_ok = False
    if which in ("auto", "mac") and url and model:
        try:
            with ur.urlopen(url.rsplit("/v1", 1)[0] + "/health", timeout=3) as r:
                mac_ok = r.status == 200
        except Exception:  # noqa: BLE001
            mac_ok = False
    if which == "mac" and not mac_ok:
        raise RigError(f"--speech mac: {url} does not answer")
    if mac_ok:
        os.environ["VSIM_SPEACHES_URL"], os.environ["VSIM_STT_MODEL"] = url, model
        os.environ.pop("VSIM_TTS_PCM_DOOR", None)
        return f"the Mac's: STT {model} @ {url}"
    return f"this box's CPU speech: STT {os.environ.get('VSIM_STT_MODEL')} @ {os.environ.get('VSIM_SPEACHES_URL')} (slow: timings are the box's)"


def run_replay(a):
    cases = load_cases(a.cases, a.only.split(",") if a.only else None)
    if not cases:
        raise RigError(f"no cases in {a.cases} (python3 sim/voice/replay_extract.py writes them)")
    modes = ["classic", "new"] if a.conv in (None, "both") else [a.conv]
    sp = choose_speech(a.speech)
    log(f"replay speech: {sp}")
    if a.fault == "early0":
        os.environ["VSIM_EARLY_SPEECH"] = "0"  # the agent's EARLY_SPEECH off: a deliberate fault — `new` must lose its early start
    os.makedirs(a.out, exist_ok=True)
    log(f"replay R5: {len(cases)} case(s) × {modes} × {a.runs} run(s), fault={a.fault}, out {a.out}")
    results = []
    rig_err = None
    for k in range(1, a.runs + 1):
        if not a.no_quiet:
            q = wait_quiet(a.quiet_min, a.quiet_wait_min)
            log(f"live line quiet for {min(q / 60, 999):.0f} min — go")
        out = os.path.join(a.out, f"run-{k}")
        run = RRun(a, k, out)
        order = modes if k % 2 else list(reversed(modes))  # the order alternates: no mode always goes first on a warm box
        try:
            run.up()
            for case in cases:
                for mode in order:
                    if not a.no_quiet and hub_quiet_s() < a.quiet_min * 60:
                        wait_quiet(a.quiet_min, a.quiet_wait_min)
                    tts_repeated = False
                    for attempt in (1, 2, 3):
                        wait_calm(rig_cgroups(run))
                        log(f"[run {k}] {case['id']} · {mode}" + (f" (again, attempt {attempt})" if attempt > 1 else ""))
                        try:
                            r = run.play(case, mode, clip=f"{os.path.basename(a.out.rstrip('/'))}-run{k}-try{attempt}", tts_repeated=tts_repeated)
                        except RigError:
                            raise
                        except Exception as e:  # noqa: BLE001
                            log(f"[run {k}] {case['id']} · {mode} failed: {type(e).__name__}: {e}")
                            r = {"case": case["id"], "mode": mode, "error": f"{type(e).__name__}: {e}", "score": None}
                        r["run"] = k
                        results.append(r)
                        json.dump(results, open(os.path.join(a.out, "replay-results.json"), "w"), indent=1)
                        s = r.get("score")
                        if s:
                            log(f"    over→sound {s['over_to_sound_ms']} · talk-over→silence {s['talkover_to_silence_ms']} · wer {s['wer']} · held {s['held']} · open {s['open_at_end']} "
                                f"· junk paused {s['junk_paused']}/{s['junk_steps']} · lost/rep {s['sent_lost']}/{s['sent_repeated']} · sent {s['turns_sent']}/{s['turns_expected']} "
                                f"· replies {','.join(s['reply_status'])} · load {s['load_max']} · pressure {s['pressure_pct']}" + (f" · NOT COUNTED {s.get('rig_notes') or ''}" if s.get("rig_invalid") else ""))
                        if s and not s.get("rig_invalid"):  # a play thrown out for any reason is played again, three tries at most
                            break
                        tts_repeated = tts_repeated or bool(s and s.get("tts_slow_ms"))
        except RigError as e:
            rig_err = f"run {k}: {e}"
            log(f"RIG ERROR {rig_err}")
        except Exception as e:  # noqa: BLE001
            rig_err = f"run {k}: {type(e).__name__}: {e}"
            log(f"RIG ERROR {rig_err}\n{traceback.format_exc()}")
        finally:
            try:
                run.down()
            except Exception as e:  # noqa: BLE001
                log(f"down: {e}")
        if rig_err:
            break
    summary = replay_summary(results, cases, modes, a, rig_err)
    return summary, rig_err


def fmtv(v):
    return str(int(v)) if isinstance(v, float) and v == int(v) else (f"{v:.2f}" if isinstance(v, float) else str(v))


def replay_summary(results, cases, modes, a, rig_err):
    by = {}
    for r in results:
        if r.get("score"):
            by.setdefault((r["case"], r["mode"]), []).append(r["score"])
    invalid = [(r["case"], r["mode"], r["run"]) for r in results if r.get("score") and r["score"].get("rig_invalid")]
    by = {k: [x for x in v if not x.get("rig_invalid")] for k, v in by.items()}
    by = {k: v for k, v in by.items() if v}
    agg = {key: RS.aggregate(v) for key, v in by.items()}
    diffs = []
    if len(modes) == 2:
        for c in cases:
            x, y = agg.get((c["id"], modes[0])), agg.get((c["id"], modes[1]))
            if not (x and y):
                continue
            for key in RS.NUMERIC:
                if x[key] is not None and y[key] is not None:
                    tol = max(1000, 0.15 * abs(x[key])) if key.endswith("_ms") else 0.1
                    if abs(x[key] - y[key]) >= tol:
                        diffs.append({"case": c["id"], "score": key, modes[0]: x[key], modes[1]: y[key]})
            for key in RS.COUNTS:
                if x[key] != y[key]:
                    diffs.append({"case": c["id"], "score": key, modes[0]: x[key], modes[1]: y[key]})
    md = ["# duplex replay (R5) — " + ", ".join(modes), "",
          f"{len(cases)} cases × {a.runs} run(s) · fault: {a.fault} · speech: {os.environ.get('VSIM_STT_MODEL')} @ {os.environ.get('VSIM_SPEACHES_URL')} · built {time.strftime('%Y-%m-%d %H:%M')}", "",
          "Timings and WER are medians over the runs; the counts are sums over the runs.", "", RS.table(agg, cases, tuple(modes)), ""]
    if diffs:
        md += ["## scores that differ " + " vs ".join(modes), ""] + [f"- {d['case']} · {d['score']}: {modes[0]} {fmtv(d[modes[0]])} → {modes[1]} {fmtv(d[modes[1]])}" for d in diffs] + [""]
    per = []
    for c in cases:
        if not (c.get("any_order") or c.get("by_reply")):
            continue
        for m in modes:
            sc = by.get((c["id"], m)) or []
            if not sc:
                continue
            cells = []
            for i, rep in enumerate(c["replies"]):
                seen = {}
                for x in sc:
                    seen[x["reply_status"][i]] = seen.get(x["reply_status"][i], 0) + 1
                cells.append(f"{rep.get('name') or f'reply {i + 1}'}: " + ", ".join(f"{v} {n}/{len(sc)}" for v, n in sorted(seen.items()))
                             + f" (share of its sentences heard: {RS.median([(x.get('heard_share') or x['said_share'])[i] for x in sc])})")
            extra = (f" · report landed while he talked {sum(x.get('report_landed_in_talk') or 0 for x in sc)}/{len(sc)}" if any(r.get("report") for r in c["replies"]) else
                     f" · in order {sum(x['replies_in_order'] for x in sc)}/{len(sc)} · a sentence heard twice {sum(any(n > 1 for n in (x.get('heard_max_times') or [])) for x in sc)}/{len(sc)}")
            if any(r.get("report") for r in c["replies"]):
                seen = {}
                for x in sc:
                    key = f"{x.get('report_rule')}" + (" [he talked over it]" if x.get("talked_over_report") else "")
                    seen[key] = seen.get(key, 0) + 1
                extra += " · REPORT RULE: " + "; ".join(f"{v} {n}/{len(sc)}" for v, n in sorted(seen.items()))
            per.append(f"- {c['id']} · {m}: " + " · ".join(cells) + extra)
    if per:
        md += ["## reply by reply", ""] + per + [""]
    if invalid:
        md += ["## plays left out of the medians (the rig's own CPU pressure over 5 %, a TTS answer over 5 s, no first audio in 20 s, or the case did not happen as written)", ""] + [f"- run {k} {c} {m}" for c, m, k in invalid] + [""]
    errs = [r for r in results if r.get("error")]
    if errs:
        md += ["## plays that failed", ""] + [f"- run {r['run']} {r['case']} {r['mode']}: {r['error']}" for r in errs] + [""]
    if rig_err:
        md += [f"**rig error**: {rig_err}", ""]
    open(os.path.join(a.out, "replay-summary.md"), "w").write("\n".join(md))
    json.dump({"modes": modes, "runs": a.runs, "fault": a.fault, "speech": os.environ.get("VSIM_SPEACHES_URL"), "agg": {f"{k[0]}|{k[1]}": v for k, v in agg.items()}, "diffs": diffs, "invalid_plays": invalid, "rig_error": rig_err},
              open(os.path.join(a.out, "replay-summary.json"), "w"), indent=1)
    print("\n".join(md))
    return {"agg": agg, "diffs": diffs}


def load_scenarios(d, only=None):
    out = []
    for f in sorted(os.listdir(d)):
        if f.endswith(".json"):
            c = json.load(open(os.path.join(d, f)))
            if c.get("schema") == "duplex-reactive/1" and (not only or any(c["id"].startswith(o) for o in only)):
                out.append(c)
    return out


def run_reactive(a):
    scns = load_scenarios(a.reactive, a.only.split(",") if a.only else None)
    if not scns:
        raise RigError(f"no reactive scenarios in {a.reactive}")
    modes = ["classic", "new"] if a.conv in (None, "both") else [a.conv]
    sp = choose_speech(a.speech)
    log(f"reactive speech: {sp}")
    if a.user_agent == "omlx":
        llm = UA.LLM()
        llm.ask("Answer with one JSON object.", 'Reply {"say": null}')  # fail early (and warm the Mac's model) rather than inside a play
        log(f"the owner is a model: {llm.model} on the Mac's oMLX ($0, no cloud)")
    else:
        llm = UA.ScriptedLLM()
        log("the owner is the scripted stand-in (no model): a plumbing smoke, not a score")
    if a.fault == "early0":
        os.environ["VSIM_EARLY_SPEECH"] = "0"
    os.makedirs(a.out, exist_ok=True)
    log(f"reactive R6: {len(scns)} scenario(s) × {modes} × {a.runs} run(s), fault={a.fault}, out {a.out}")
    results, rig_err = [], None
    for k in range(1, a.runs + 1):
        if not a.no_quiet:
            q = wait_quiet(a.quiet_min, a.quiet_wait_min)
            log(f"live line quiet for {min(q / 60, 999):.0f} min — go")
        run = RRun(a, k, os.path.join(a.out, f"run-{k}"))
        order = modes if k % 2 else list(reversed(modes))
        try:
            run.up()
            for scn in scns:
                for mode in order:
                    if not a.no_quiet and hub_quiet_s() < a.quiet_min * 60:
                        wait_quiet(a.quiet_min, a.quiet_wait_min)
                    log(f"[run {k}] {scn['id']} · {mode}")
                    try:
                        r = run.play_reactive(scn, mode, llm, nocues=(a.fault == "nocues"), clip=(k == 1))
                    except RigError:
                        raise
                    except Exception as e:  # noqa: BLE001
                        log(f"[run {k}] {scn['id']} · {mode} failed: {type(e).__name__}: {e}\n{traceback.format_exc()[-600:]}")
                        r = {"case": scn["id"], "scenario": scn["id"], "mode": mode, "error": f"{type(e).__name__}: {e}", "score": None}
                    r["run"] = k
                    results.append(r)
                    json.dump(results, open(os.path.join(a.out, "reactive-results.json"), "w"), indent=1)
                    s = r.get("score")
                    if s:
                        log(f"    know-sent {s['know_sent_ms']} ms · overs {s['overs_said']} · dead words {s['dead_words']} · lost words {s['lost_word_share']} · turns {s['turns_sent']}/{s['turns_expected']} "
                            f"· cues {s['cue_tick']}/{s['cue_lost']}/{s['cue_back']} · held {s['held']} · open {s['open_at_end']} · model calls {s['ua_calls']}")
        except RigError as e:
            rig_err = f"run {k}: {e}"
            log(f"RIG ERROR {rig_err}")
        except Exception as e:  # noqa: BLE001
            rig_err = f"run {k}: {type(e).__name__}: {e}"
            log(f"RIG ERROR {rig_err}\n{traceback.format_exc()}")
        finally:
            try:
                run.down()
            except Exception as e:  # noqa: BLE001
                log(f"down: {e}")
        if rig_err:
            break
    return reactive_summary(results, scns, modes, a, rig_err), rig_err


def reactive_summary(results, scns, modes, a, rig_err):
    by = {}
    for r in results:
        if r.get("score"):
            by.setdefault((r["case"], r["mode"]), []).append(r["score"])
    invalid = [(r["case"], r["mode"], r["run"]) for r in results if r.get("score") and r["score"].get("rig_invalid")]
    by = {k: [x for x in v if not x.get("rig_invalid")] for k, v in by.items()}
    by = {k: v for k, v in by.items() if v}
    agg = {key: RX.r_aggregate(v) for key, v in by.items()}
    md = ["# duplex reactive owner (R6) — " + ", ".join(modes), "",
          f"{len(scns)} scenarios × {a.runs} run(s) · owner: {'a model (qwen on the Mac oMLX, hears only the STT of the speaker + the cues)' if a.user_agent == 'omlx' else 'scripted stand-in'} "
          f"· fault: {a.fault} · speech: {os.environ.get('VSIM_STT_MODEL')} @ {os.environ.get('VSIM_SPEACHES_URL')} · built {time.strftime('%Y-%m-%d %H:%M')}", "",
          "Timings are medians over the runs; the counts are sums over the runs. cues/min counts the page's tick + line-lost + line-back over the case (at least one minute); noise = more than 2 a minute.", "",
          RX.r_table(agg, scns, tuple(modes)), ""]
    for s in scns:
        md += [f"- **{s['id']}** — {s['title']}"]
    md += [""]
    if invalid:
        md += ["## plays left out of the medians (the rig's own CPU pressure over 5 %, a TTS answer over 5 s, no first audio in 20 s, or the case did not happen as written)", ""] + [f"- run {k} {c} {m}" for c, m, k in invalid] + [""]
    errs = [r for r in results if r.get("error")]
    if errs:
        md += ["## plays that failed", ""] + [f"- run {r['run']} {r['case']} {r['mode']}: {r['error']}" for r in errs] + [""]
    if rig_err:
        md += [f"**rig error**: {rig_err}", ""]
    open(os.path.join(a.out, "reactive-summary.md"), "w").write("\n".join(md))
    json.dump({"modes": modes, "runs": a.runs, "fault": a.fault, "owner": a.user_agent, "agg": {f"{k[0]}|{k[1]}": v for k, v in agg.items()}, "invalid_plays": invalid, "rig_error": rig_err},
              open(os.path.join(a.out, "reactive-summary.json"), "w"), indent=1)
    print("\n".join(md))
    return {"agg": agg}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--port", type=int, default=4700)
    ap.add_argument("--steps", default="R1,R2,R3,R4")
    ap.add_argument("--name", default="dxacc")
    ap.add_argument("--nap", type=float, default=20.0, help="seconds the model takes to answer the slow turn")
    ap.add_argument("--out", default=os.path.expanduser(f"~/.cache/rs-accept/runs/dx-{time.strftime('%Y%m%d-%H%M%S')}"))
    ap.add_argument("--conv", choices=["classic", "new", "both"], default=None,
                    help="the A/B chip on the hands-free dock: classic = today (R4 early speech is then RED by design), new = the new rules; "
                         "R1–R4 default classic; R5 (--cases) default both = the replay plays every case in each mode")
    ap.add_argument("--keep", action="store_true")
    ap.add_argument("--cases", help="R5: a directory of replay cases (sim/voice/replay_extract.py) — runs the replay instead of R1–R4")
    ap.add_argument("--only", help="R5: comma-separated case id prefixes (c01,c05)")
    ap.add_argument("--fault", choices=["none", "early0", "nocues"], default="none",
                    help="R5/R6: a deliberate fault — early0 = the agent's EARLY_SPEECH off; nocues (R6) = the page's cues off (localStorage oz-cues=0): no tick, no notes")
    ap.add_argument("--reactive", metavar="DIR", help="R6: a directory of reactive scenarios (sim/voice/scenarios/reactive): a model plays the owner from what the phone plays")
    ap.add_argument("--user-agent", choices=["omlx", "scripted"], default="omlx", help="R6: who plays the owner — omlx = a qwen on the Mac's oMLX ($0), scripted = rules, no model (a smoke)")
    ap.add_argument("--speech", choices=["auto", "mac", "box"], default="auto", help="R5: whose STT/TTS the agent and the app use (auto = the Mac's when it answers)")
    ap.add_argument("--merge", nargs="+", metavar="DIR", help="R5: no run — merge the replay-results.json of these OUT dirs (runs renumbered) into --out and write the summary")
    ap.add_argument("--quiet-min", type=float, default=10.0, help="R5: minutes the live voice line must have been quiet")
    ap.add_argument("--quiet-wait-min", type=float, default=180.0)
    ap.add_argument("--no-quiet", action="store_true", help="R5: skip the live-line check (a rig with its own speech server only)")
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--real-upstream", action="store_true", default=False)
    ap.add_argument("--fresh-mains", action="store_true", default=False)
    a = ap.parse_args()
    if a.merge:
        cases = load_cases(a.cases, a.only.split(",") if a.only else None)
        results, k0 = [], 0
        for d in a.merge:
            rs_ = json.load(open(os.path.join(d, "replay-results.json")))
            for r in rs_:
                r["run"] = r["run"] + k0
                results.append(r)
            k0 = max([r["run"] for r in results] or [0])
        os.makedirs(a.out, exist_ok=True)
        a.runs = k0
        a.fault = a.fault if a.fault != "none" else json.load(open(os.path.join(a.merge[0], "replay-summary.json"))).get("fault", "none")
        choose_speech(a.speech)  # the header names the speech the runs used (the merged dirs were played on the same)
        modes = ["classic", "new"] if a.conv in (None, "both") else [a.conv]
        json.dump(results, open(os.path.join(a.out, "replay-results.json"), "w"), indent=1)
        replay_summary(results, cases, modes, a, None)
        sys.exit(0)
    if a.reactive:
        try:
            _, rig_err = run_reactive(a)
        except RigError as e:
            print(f"RIG ERROR {e}")
            sys.exit(3)
        sys.exit(3 if rig_err else 0)
    if a.cases:
        try:
            _, rig_err = run_replay(a)
        except RigError as e:
            print(f"RIG ERROR {e}")
            sys.exit(3)
        sys.exit(3 if rig_err else 0)
    steps = a.steps.split(",")
    os.makedirs(a.out, exist_ok=True)
    log(f"duplex acceptance: {a.runs} run(s), steps {steps}, out {a.out}")
    reps, rig_err = [], None
    for k in range(1, a.runs + 1):
        tts_repeated = False
        for attempt in (1, 2, 3):
            out = os.path.join(a.out, f"run-{k}" + (f"-try{attempt}" if attempt > 1 else ""))
            run = DRun(a, k, out)
            chk = {"rig_invalid": 0, "try": attempt}
            try:
                run.up()
                cgs = rig_cgroups(run)
                wait_calm(cgs)
                t0, psi0, loads = now_ms(), psi_read(cgs), [os.getloadavg()[0]]
                run.go(steps)
                t1, sn = now_ms(), run.since(t0)
                RS.play_checks(chk, RS.pressure_pct(psi0, psi_read(cgs), (t1 - t0) / 1000), RS.slow_tts(sn["tts"], sn["now"]), tts_repeated)
                chk["load"] = [round(x, 1) for x in loads + [os.getloadavg()[0]]]
            except RigError as e:
                rig_err = f"run {k}: {e}"
                log(f"RIG ERROR {rig_err}")
            except Exception as e:  # noqa: BLE001
                rig_err = f"run {k}: {type(e).__name__}: {e}"
                log(f"RIG ERROR {rig_err}\n{traceback.format_exc()}")
            finally:
                keep, a_keep = a.keep and k == a.runs, a.keep
                a.keep = keep
                try:
                    run.down()
                finally:
                    a.keep = a_keep
            rep = rsa.write_run(run, out)
            rep["rig"] = chk
            log(f"run {k} try {attempt}: rig {chk}")
            if rig_err or not chk["rig_invalid"]:
                break
            tts_repeated = tts_repeated or bool(chk.get("tts_slow_ms"))
        reps.append(rep)
        if rig_err:
            break
    lines = [f"# duplex acceptance — {len(reps)} run(s)", ""]
    for r in reps:
        for s in r["steps"]:
            reds = [c["name"] for c in s["checks"] if not c["ok"]]
            lines.append(f"- run {r['run']} · {s['step']} {s['title']}: {'PASS' if s['ok'] else 'FAIL: ' + '; '.join(reds)[:300]}"
                         + (" · " + " · ".join(f"{k} {v}" for k, v in s["timings"].items()) if s["timings"] else "") + f" · rig {r['rig']}")
    if rig_err:
        lines += ["", f"**rig error**: {rig_err}"]
    open(os.path.join(a.out, "summary.md"), "w").write("\n".join(lines) + "\n")
    print("\n".join(lines))
    sys.exit(3 if rig_err else 0 if reps and all(r["ok"] for r in reps) else 1)


if __name__ == "__main__":
    main()
