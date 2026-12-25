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
        env = dict(os.environ, MOCK_ROOT=HOME, MOCK_LOG=mlog, MOCK_NAP_RX="slowly", MOCK_NAP_S=str(self.a.nap), MOCK_LONG_RX="long answer", MOCK_STREAM_RX="stream answer")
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
            self.check(rec, "the deck paused within 1.5 s of the agent having his words", 0 <= (t_pause - t_open) / 1000 <= 1.5, f"{(t_pause - t_open) / 1000:.2f}s")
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


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--port", type=int, default=4700)
    ap.add_argument("--steps", default="R1,R2,R3,R4")
    ap.add_argument("--name", default="dxacc")
    ap.add_argument("--nap", type=float, default=20.0, help="seconds the model takes to answer the slow turn")
    ap.add_argument("--out", default=os.path.expanduser(f"~/.cache/rs-accept/runs/dx-{time.strftime('%Y%m%d-%H%M%S')}"))
    ap.add_argument("--conv", choices=["classic", "new"], default="classic",
                    help="the A/B chip on the hands-free dock: classic = today (R4 early speech is then RED by design), new = the new rules")
    ap.add_argument("--keep", action="store_true")
    ap.add_argument("--headed", action="store_true")
    ap.add_argument("--real-upstream", action="store_true", default=False)
    ap.add_argument("--fresh-mains", action="store_true", default=False)
    a = ap.parse_args()
    steps = a.steps.split(",")
    os.makedirs(a.out, exist_ok=True)
    log(f"duplex acceptance: {a.runs} run(s), steps {steps}, out {a.out}")
    reps, rig_err = [], None
    for k in range(1, a.runs + 1):
        out = os.path.join(a.out, f"run-{k}")
        run = DRun(a, k, out)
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
            keep, a_keep = a.keep and k == a.runs, a.keep
            a.keep = keep
            try:
                run.down()
            finally:
                a.keep = a_keep
        reps.append(rsa.write_run(run, out))
        if rig_err:
            break
    lines = [f"# duplex acceptance — {len(reps)} run(s)", ""]
    for r in reps:
        for s in r["steps"]:
            reds = [c["name"] for c in s["checks"] if not c["ok"]]
            lines.append(f"- run {r['run']} · {s['step']} {s['title']}: {'PASS' if s['ok'] else 'FAIL: ' + '; '.join(reds)[:300]}"
                         + (" · " + " · ".join(f"{k} {v}" for k, v in s["timings"].items()) if s["timings"] else ""))
    if rig_err:
        lines += ["", f"**rig error**: {rig_err}"]
    open(os.path.join(a.out, "summary.md"), "w").write("\n".join(lines) + "\n")
    print("\n".join(lines))
    sys.exit(3 if rig_err else 0 if reps and all(r["ok"] for r in reps) else 1)


if __name__ == "__main__":
    main()
