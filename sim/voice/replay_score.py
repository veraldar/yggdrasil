"""replay_score.py — the machine scores of duplex-accept.py arm R5 (pure functions over a recorded trace; no I/O).

A TRACE is what the runner recorded while one replay case ran in one mode:
  t_end                      wall ms the case's last step ended
  steps  [{i, do, tag, t0, t1, text, content, over, closes}]        what the owner did (wall ms)
  spans  [{a, b}]            loud spans of the phone's speaker (the reply bus), wall ms
  tts    [{t, text}]         the app's TTS requests (one per spoken unit), wall ms
  badge  [{t, turn, want, deck, paused}]                              the strip, sampled
  agent  [(t, message)]      the voice agent's log
  brain  [{t, heard}]        the turns that reached the brain (the model's call log)
  done   [wall ms | None]    when the brain finished reply k (its stored `completed`)
  waits  [{i, t, turn}]      the strip's turn state at the end of each wait step
and the CASE (its replies and expectations). Scores (None = not applicable to this case):
  over_to_sound_ms     the case's last closing act ("over", or the tap) → the first sound of the reply it triggered
  talkover_to_silence_ms  the owner's talk-over / "stop" → the reply's sound goes quiet (None + never_silenced: it never did)
  talkover_to_duck_ms  the same start → the reply's LEVEL falls under half (−6 dB) for 0.3 s: a duck or a stop (from the recorded speaker audio)
  junk_ducked          junk / backchannel words after which the reply's level fell (a duck that comes back is fine, a pause is not)
  wer                  WER of the words the brain got against the words he said (his "over" removed)
  turns_sent / turns_expected  turns that reached the brain vs. what the case expects
  commands             "stop" / "switch to …" the agent took as a command (a log line "voice command (…)")
  held                 replies that waited > HELD_S for the speaker after the brain finished them AND his turn was closed
  unspoken             replies the brain finished that were never given to the voice
  open_at_end          1 when his turn is still open when the case ends (the strip or the agent says so)
  junk_paused          junk / backchannel words after which the strip showed the reply PAUSED
  junk_sent            junk / backchannel words that reached the brain as a turn
  sent_lost / sent_repeated  sentences of a reply that plays out which the voice never got / got more than once
"""
import difflib, re

HELD_S = 3.0
SILENCE_MS = 700  # a quiet this long is "the reply stopped"
CLOSERS_RX = re.compile(r"keyword commit \(over\)|turn_state → closed|their turn closes")


NUMBERS = {str(i): w for i, w in enumerate("zero one two three four five six seven eight nine ten eleven twelve".split())}


def norm_words(s):
    s = (s or "").lower()
    s = re.sub(r"^\s*\[[a-z]+\]\s*", "", s)
    s = s.replace("'", "").replace("’", "")
    return [NUMBERS.get(w, w) for w in re.findall(r"[a-z0-9À-ɏ一-鿿]+", s)]  # the recognizer writes "8" for "eight"


def strip_over(text):
    return re.sub(r"[\s,.!?]*\bover(\s+and\s+out)?[\s.!?]*$", "", text or "", flags=re.I).strip()


def _edits(ref, hyp):
    d = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, d[0] = d[0], i
        for j, h in enumerate(hyp, 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r != h))
            prev = cur
    return d[len(hyp)]


def wer(ref, hyp):
    r, h = norm_words(ref), norm_words(hyp)
    if not r:
        return 0.0 if not h else 1.0
    return round(_edits(r, h) / len(r), 3)


def overlap(ref, hyp):
    r, h = norm_words(ref), set(norm_words(hyp))
    return sum(1 for w in r if w in h) / len(r) if r else 0.0


def sents(text):
    return [s.strip() for s in re.split(r"(?<=[.!?…])\s+", text or "") if s.strip()]


def tts_assign(case, tts):
    """reply k → the index of the first TTS request that carries its opening (None: the voice never got it). Replies take the requests
    in order: a request is claimed once, so "Understood." at the start of two replies is told apart"""
    out, floor = [], 0
    free = bool(case.get("any_order"))  # a report's reply lands on its own time: no order between the replies, each request claimed once
    claimed = set()
    for rep in case.get("replies") or []:
        key = norm_words(re.sub(r"^\s*\[[a-z]+\]\s*", "", rep["text"]))
        hit = None
        for n in range(floor, len(tts)):
            tw = norm_words(tts[n].get("text", ""))
            if n in claimed or not tw or not key:
                continue
            head = key[:len(tw)] if len(tw) < 6 else key[:6]
            if (len(tw) < 6 and tw == head) or overlap(" ".join(key[:6]), " ".join(tw[:12])) >= 0.7:
                hit = n
                break
        if hit is None and key:  # its opening was said inside an earlier unit (early start merges / splits): the first unit made of its words
            kw = set(key)
            for n in range(floor, len(tts)):
                tw = norm_words(tts[n].get("text", ""))
                if n not in claimed and len(tw) >= 4 and sum(w in kw for w in tw) / len(tw) >= 0.9:
                    hit = n
                    break
        out.append(hit)
        if hit is not None:
            claimed.add(hit)
            floor = 0 if free else hit + 1
    return out


def reply_tts_index(case, tts, k, after=0):
    a = tts_assign(case, [x for x in tts if x["t"] >= after])
    n = a[k] if k < len(a) else None
    if n is None:
        return None
    flt = [i for i, x in enumerate(tts) if x["t"] >= after]
    return flt[n]


def reply_onset(case, tr, k):
    """wall ms of reply k's first sound: the first loud span at/after its first TTS request"""
    n = reply_tts_index(case, tr["tts"], k)
    if n is None:
        return None
    t = tr["tts"][n]["t"]
    sp = [s for s in tr["spans"] if s["b"] >= t - 50]
    began = [s for s in sp if s["a"] >= t - 50]  # sound that was already going when this reply was asked for is not its start
    return min(s["a"] for s in began or sp) if sp else None


def playing_until(spans, onset, gap_ms=1500):
    """wall ms the sound that began at `onset` ends: the end of the chain of loud spans with gaps < gap_ms"""
    sp = sorted((x for x in spans if x["b"] >= onset), key=lambda x: x["a"])
    end = onset
    for x in sp:
        if x["a"] - end > gap_ms and end > onset:
            break
        end = max(end, x["b"])
    return end


def pause_from(t_open, t_pause, first_audios, spans, slack_ms=300):
    """R2: where the time to pause starts — the later of the agent having his words and the first audio of the unit the page pauses
    (lead, 12-25). With the reply sounding at t_open that audio is already in; between two units, silent, there is nothing to pause
    until the next unit's audio comes"""
    if any(x["a"] <= t_open <= x["b"] for x in spans):
        return t_open
    later = [t for t in first_audios if t_open < t <= t_pause + slack_ms]
    return min(later) if later else t_open


def inner_silences(case, tr, t0=0):
    """per reply, its longest silence between two stretches of its own sound → {ms, text_ms (the next unit was not asked for yet),
    voice_ms (asked, not yet sounding), paused (the page had the deck paused in it)}. t0 = what the page lines' seconds count from"""
    tts, spans = tr["tts"], sorted(tr["spans"], key=lambda x: x["a"])
    reps = case.get("replies") or []
    words = [set(norm_words(re.sub(r"^\s*\[[a-z]+\]\s*", "", r["text"]))) for r in reps]
    onsets = [reply_onset(case, tr, k) for k in range(len(reps))]
    stops = [(int(m.group(1)), "it pauses until" in line) for line in tr.get("page") or []
             for m in [re.match(r"(\d+)s .*(it pauses until you say over|the paused reply goes on)", line)] if m]
    out = []
    for k in range(len(reps)):
        none = {"ms": 0, "text_ms": 0, "voice_ms": 0, "paused": False}
        if onsets[k] is None:
            out.append(none)
            continue
        member = []
        for x in tts:
            w = norm_words(x.get("text", ""))
            member.append(bool(w) and sum(v in words[k] for v in w) / len(w) >= 0.8)
        # the reply's sound ends where another reply, or anything else the voice was asked for, begins to sound
        others = [o for j, o in enumerate(onsets) if j != k and o is not None]
        others += [a["a"] for x, m in zip(tts, member) if not m for a in [next((y for y in spans if y["a"] >= x["t"] + (x.get("head_ms") or 0) - 200), None)] if a]
        end = min([o for o in others if o > onsets[k] + 200], default=float("inf"))
        own = [x for x in spans if onsets[k] - 100 <= x["a"] < end - 100]
        best = none
        for a, b in zip(own, own[1:]):
            lo, hi = a["b"], b["a"]
            if hi - lo <= best["ms"]:
                continue
            nxt = [x for x, m in zip(tts, member) if m and x["t"] + (x.get("head_ms") or 0) <= hi + 200 and x["t"] + (x.get("head_ms") or 0) > lo]
            asked = max((x["t"] for x in nxt), default=None)
            paused = any(p and lo - 1000 <= t0 + sec * 1000 <= hi for sec, p in stops)
            voice = 0 if asked is None else int(hi - max(lo, asked))
            # no new request in it, yet longer than a sentence pause, and he was not speaking: the next piece of a request
            # already answered had not come (the phone starts a reply at its first piece)
            spoke = any(x.get("do") == "say" and x["t0"] < hi and x.get("t1", x["t0"]) > lo for x in tr.get("steps") or [])
            if asked is None and hi - lo >= 1000 and not paused and not spoke and any(m and x["t"] < lo for x, m in zip(tts, member)):
                voice = int(hi - lo)
            best = {"ms": int(hi - lo), "text_ms": 0 if asked is None else int(max(0, asked - lo)), "voice_ms": voice, "paused": paused}
        out.append(best)
    return out


def still(sn, since, quiet_ms, pending_ms=40000):
    """the phone has nothing more coming: nothing playing, no sentence still being synthesised, quiet for quiet_ms"""
    if sn["playing"] or any(x.get("status") is None and sn["now"] - x["t"] < pending_ms for x in sn["tts"]):
        return False
    last = max([x["b"] for x in sn["reply"]] + [x.get("tHead") or x["t"] for x in sn["tts"]] + [since])
    return sn["now"] - last > quiet_ms


PSI_MAX = 5.0  # % of a play a unit of the rig may spend waiting for a CPU
TTS_SLOW_MS = 5000


def pressure_pct(before, after, secs):
    """{unit: % of secs that unit's tasks waited for a CPU} from cpu.pressure's `some total` (µs); None = not readable"""
    return {k: None if before.get(k) is None or after.get(k) is None else round((after[k] - before[k]) / (secs * 1e4), 1) for k in before}


def slow_tts(tts, now, limit_ms=TTS_SLOW_MS):
    """ms of each TTS request that was answered (or is still unanswered) later than limit_ms"""
    ms = [(x.get("tHead") or now) - x["t"] for x in tts if x.get("status") is not None or x.get("tHead") is None]
    return [int(v) for v in ms if v > limit_ms]


def play_checks(sc, pressure, slow, tts_repeated):
    """is this play the product's, or the box's? Over PSI_MAX on any unit (or unreadable) → thrown out. A slow TTS answer → marked, and
    thrown out the first time: a play already repeated for it is kept"""
    sc["pressure_pct"], sc["tts_slow_ms"] = pressure, slow
    if not pressure or any(v is None or v > PSI_MAX for v in pressure.values()):
        sc["rig_invalid"] = 1
        sc.setdefault("rig_notes", {})["pressure"] = pressure
    if slow:
        sc.setdefault("rig_notes", {})["tts-slow"] = slow
        if not tts_repeated:
            sc["rig_invalid"] = 1


def second_while_loading(case, tr, mode, begun_ms=4000):
    """s04's validity: he began message 2 before reply 1 made a sound, and its text reached the brain while reply 1 existed and had
    not gone past its beginning. Reply 1 starting over his words afterwards is the product's doing and is judged, not thrown out → (happened, times). A reply 1 that never sounds, or a message 2 never sent, is the product's doing"""
    says = [x for x in tr["steps"] if x["do"] == "say"]
    if len(says) < 2:
        return False, {}
    on = reply_onset(case, tr, 0)
    calls = [c["t"] for c in tr["brain"]]
    r = case["replies"][0]
    landed = calls[1] if len(calls) > 1 else None
    ready = calls[0] + (r["run_s"] if mode == "classic" else r["ttfb_s"]) * 1000 if calls else None
    ms = {"sound_after_second_start_ms": None if on is None else int(on - says[1]["t0"]),
          "second_landed_after_reply_ready_ms": None if landed is None or ready is None else int(landed - ready),
          "second_landed_after_sound_ms": None if landed is None or on is None else int(landed - on),
          "sound_before_he_finished_ms": None if on is None else max(0, int(says[1]["t1"] - 400 - on))}
    ok = (on is None or says[1]["t0"] + 300 < on) and (landed is None or (landed >= ready - 500 and (on is None or landed <= on + begun_ms)))
    return ok, ms


def rms_env(samples, rate, hop_s=0.1):
    """RMS of each hop_s window of an int16 mono recording"""
    h = max(1, int(hop_s * rate))
    out = []
    for i in range(0, len(samples) - h + 1, h):
        seg = samples[i:i + h]
        out.append((sum(x * x for x in seg) / len(seg)) ** 0.5)
    return out


def level_drop(env, i0, hop_s=0.1, ref_s=3.0, ratio=0.5, hold_s=0.3, within_s=6.0, floor=250):
    """ms from env index i0 (the owner's first sound) until the reply's level falls under `ratio` of what it was just before and stays so for
    hold_s — a duck (−6 dB) or a stop. None = it never did within within_s; 'not-playing' = nothing was loud before i0."""
    ref_n = int(ref_s / hop_s)
    before = sorted(v for v in env[max(0, i0 - ref_n):i0] if v > floor)
    if len(before) < 5:
        return "not-playing"
    ref = before[len(before) // 2]
    hold = max(1, int(hold_s / hop_s))
    for i in range(max(0, i0), min(len(env) - hold + 1, i0 + int(within_s / hop_s))):
        if all(v < ratio * ref for v in env[i:i + hold]):
            return int((i - i0) * hop_s * 1000)
    return None


def smooth(env, n=6):
    """trailing RMS over n hops: the pauses between words and sentences (0.2–0.8 s) are not a duck, a lowered gain is"""
    out = []
    for i in range(len(env)):
        seg = env[max(0, i - n + 1):i + 1]
        out.append((sum(v * v for v in seg) / len(seg)) ** 0.5)
    return out


def silence_after(spans, t0, t_end, gap_ms=SILENCE_MS):
    """wall ms the sound went quiet after t0 (a span covering t0, or one ending just before it): the end of the first span
    chain whose next span starts ≥ gap_ms later. None = never quiet before t_end; 'not-playing' = nothing was playing at t0."""
    sp = sorted((s for s in spans if s["b"] >= t0 - 400), key=lambda s: s["a"])
    if not sp or sp[0]["a"] > t0 + 400:
        return "not-playing"
    end = sp[0]["b"]
    for s in sp[1:]:
        if s["a"] - end >= gap_ms:
            break
        end = max(end, s["b"])
    return end if end < t_end - 300 else None


def step_text(s):
    return " ".join(g["text"] for g in s["segments"]) if s.get("segments") else s.get("text", "")


def closers(tr):
    """the owner's acts that close a turn, in order: a say with over / the word 'over', or a tap"""
    return [s for s in tr["steps"] if s.get("closes")]


# the page's one line for replies it keeps for "catch up" (lib/unheard.ts skippedLine)
COUNT_RX = re.compile(r"older repl(y|ies) skipped", re.I)


def heard_positions(sentences, heard):
    """each sentence against what the speaker PLAYED, transcribed: → [[(word index in the transcript, stretch start, stretch end) of each
    time it was heard]]. A sentence is heard where a run of the transcript holds ≥ 60 % of its words in order (the recognizer's slips
    allowed, a few common words are not enough) and its LAST word: a unit cut off two words early was not said"""
    words = [(w, seg["a"], seg.get("b", seg["a"])) for seg in heard for w in norm_words(seg["text"])]
    flat = [w for w, _, _ in words]
    out = []
    for s in sentences:
        key, hits, i = norm_words(s), [], 0
        n = len(key)
        while n and i < len(flat):
            window = flat[i:i + n + 1]
            got = sum(b.size for b in difflib.SequenceMatcher(None, key, window, autojunk=False).get_matching_blocks())
            if got / n >= 0.6 and window[0] in key and key[-1] in window:  # a sentence cut off loses its end: its last word is required
                hits.append((i, words[i][1], words[i][2]))
                i += n
            else:
                i += 1
        out.append(hits)
    return out


def heard_sentences(sentences, heard):
    """→ [[wall ms of each time the sentence was heard]]"""
    return [[a for _, a, _ in x] for x in heard_positions(sentences, heard)]


def answer_during_report(case, tr, mode):
    """s03's validity: did the answer reach the phone while the report sounded? → (yes, ms from the report's first sound) — judged from
    the SOUND (a report cut inside its first sentence still played), and from what each mode reacts to: classic to the finished answer,
    "new" to the first sentence as written, or the page's own request for it when that came sooner"""
    reps = case["replies"]
    k = next(i for i, r in enumerate(reps) if r.get("report"))
    ai = next(i for i, r in enumerate(reps) if not r.get("report"))
    lo = reply_onset(case, tr, k)
    if lo is None:
        return False, None
    hi = playing_until(tr["spans"], lo)
    if mode == "classic":
        first = tr["done"][ai]
    else:
        r = reps[ai]
        share = len(sents(r["text"])[0]) / len(r["text"])
        calls = [c["t"] for c in tr["brain"]]
        n = reply_tts_index(case, tr["tts"], ai)
        seen = ([calls[-1] + (r["ttfb_s"] + (r["run_s"] - r["ttfb_s"]) * share) * 1000] if calls else []) + ([tr["tts"][n]["t"]] if n is not None else [])
        first = min(seen) if seen else None
    if first is None:
        return False, None
    return lo <= first <= hi + 500, int(first - lo)


def report_rule(case, tr, status):
    """the lead's rule for a report (12-25), the same in both modes: read whole → the answer starts after its end, and it is neither counted
    nor read again (talked over or not). He talked over it and it did not play whole → kept: counted aloud once, the answer first,
    "catch up" reads it whole. Not talked over and not whole → red. Cut, or neither said nor kept = red.
    "talked over" is what happened in the room (his voice while the report sounded), not what the page concluded."""
    k = next((i for i, r in enumerate(case.get("replies") or []) if r.get("report")), None)
    if k is None or tr.get("heard") is None:
        return None
    catch = next((s["t0"] for s in tr["steps"] if s.get("tag") == "catchup"), None)
    split = lambda rep: sents(re.sub(r"^\s*\[[a-z]+\]\s*", "", rep["text"]))
    pos = [heard_positions(split(r), tr["heard"]) for r in case["replies"]]
    early = [[h for h in x if catch is None or h[1] < catch] for x in pos[k]]  # the report's sentences heard before "catch up"
    heard_early = [h for x in early for h in x]
    over = False
    if heard_early:
        lo, hi = min(h[1] for h in heard_early), max(h[2] for h in heard_early)
        over = any(s.get("do") == "say" and s.get("tag") != "catchup" and s["t0"] < hi and s["t1"] - 400 > lo for s in tr["steps"])
    counted = sum(1 for x in tr["tts"] if COUNT_RX.search(x.get("text") or ""))
    whole_early = bool(early) and all(early)
    # the answer: the reply to his last turn (the last one that is no report), where it was first heard
    ai = max(i for i, r in enumerate(case["replies"]) if not r.get("report"))
    ans = [h[0] for x in pos[ai] for h in x]
    st = status[k]
    later = [h[0] for x in pos[k] for h in x if catch is not None and h[1] >= catch]  # heard (again) after "catch up"
    asked = tts_assign(case, tr["tts"])[k] is not None
    if st == "unspoken" and asked:
        red = "neither said nor kept (it was cut before one whole sentence)"
    elif st in ("unspoken", "counted-only", "missing"):
        red = f"neither said nor kept ({st})"
    elif whole_early:  # read whole, talked over or not (it resumed and ran to its end, or his words only brushed it): the answer follows it
        ends = max(min(h[0] for h in x) for x in early)  # where its last sentence begins in the transcript
        if ans and min(ans) < ends:
            red = "the answer did not wait for the report to end"
        elif counted:
            red = "said twice: read whole and counted as well"
        elif later:
            red = "said twice: read whole and read again"
        else:
            red = None
    elif over:
        if st != "kept":
            red = f"not kept: {st}"
        elif counted != 1:
            red = f"counted aloud {counted} times"
        elif ans and later and min(ans) > min(later):
            red = "the answer did not come before the report"
        else:
            red = None
    elif heard_early:
        red = f"cut: {sum(map(bool, early))} of {len(early)} sentences played" + (" (catch up read it later)" if st.startswith("kept") else "")
    else:  # it never started: it may wait for "catch up" (the reply before it was talked over), but then it is counted
        red = None if st == "kept" and counted == 1 else f"never played before the answer and {st}, counted {counted} times"
    return {"over_report": over, "verdict": "pass" if red is None else "red: " + red}


def reply_heard(case, tr):
    """per reply: (sentences, when each was heard) — None without a transcript of the speaker"""
    if tr.get("heard") is None:
        return None
    out = []
    calls = [c["t"] for c in tr.get("brain") or []]
    for k, rep in enumerate(case.get("replies") or []):
        ss = sents(re.sub(r"^\s*\[[a-z]+\]\s*", "", rep["text"]))
        # replies in turn order: reply k cannot sound before the k-th model call (an earlier reply opening with the same words
        # is not this one); a report's reply lands on its own, so no floor there
        lo = calls[k] if not case.get("any_order") and 0 < k < len(calls) else None
        out.append((ss, heard_sentences(ss, [h for h in tr["heard"] if lo is None or h.get("b", h["a"]) >= lo])))
    return out


def talked_over(case, tr, k):
    """he spoke a real message over reply k while it sounded: it began, and its rest is dropped on purpose"""
    if not any(st.get("tag") == "talkover" and (st.get("anchor") or {}).get("on") == "reply_onset" and st["anchor"].get("reply", 0) == k
               for st in case.get("steps") or []):
        return False
    on = reply_onset(case, tr, k)
    return on is not None and any(s.get("tag") == "talkover" and s["t1"] > on for s in tr["steps"])


def gate_waits(diag):
    """ms each reply that wanted to start while he went on speaking waited in all (the page's own line, lib/speech.ts)"""
    return [int(m.group(1)) for d in diag for m in [re.search(r"quiet gate: the reply waited (\d+) ms in all", d.get("msg", ""))] if m]


def reply_status(case, tr, tts_idx):
    """what became of each reply: said · kept (counted aloud, said after "catch up") · kept-silent (said after "catch up", never
    counted) · counted-only (counted aloud but "catch up" did not say it) · unspoken (none of these) · missing (the brain never
    finished it, so there was nothing to say)"""
    catch = next((s["t0"] for s in tr["steps"] if s.get("tag") == "catchup"), None)
    counted_at = [x["t"] for x in tr["tts"] if COUNT_RX.search(x.get("text") or "")]
    heard = reply_heard(case, tr)
    out = []
    for k in range(len(case.get("replies") or [])):
        done = tr["done"][k] if k < len(tr["done"]) else None
        if done is None:
            out.append("missing")
            continue
        counted = any(t >= done - 500 for t in counted_at)
        if heard is not None:  # what was PLAYED decides, not what the voice was asked for (a unit cut off after 0.3 s is not said)
            times = heard[k][1]
            before = [bool([t for t in x if catch is None or t < catch]) for x in times]
            if times and all(before):
                out.append("said")
            elif times and all(times):
                out.append("kept" if counted else "kept-silent")
            elif any(times) and catch is None and tr.get("joined") and all(heard_sentences(heard[k][0], [{"a": 0, "text": tr["joined"]}])):
                out.append("said")  # split by a pause, and every word of it is in the recording recognised whole
            elif any(times):
                out.append("cut")
            else:
                out.append("counted-only" if counted else "cut" if talked_over(case, tr, k) else "unspoken")
            continue
        n = tts_idx[k]
        if n is None:
            out.append("counted-only" if counted else "unspoken")
        elif catch is not None and tr["tts"][n]["t"] >= catch:
            out.append("kept" if counted else "kept-silent")
        else:
            out.append("said")
    return out


def score(case, tr):
    exp = case.get("expect") or {}
    out = {}
    steps, replies = tr["steps"], case.get("replies") or []
    # over → first sound: the LAST closing act and the reply it triggers (the k-th closing ↔ the k-th reply)
    cl = closers(tr)
    out["over_to_sound_ms"] = None
    if cl and replies:
        k = min(len(cl), len(replies)) - 1
        on = reply_onset(case, tr, k)
        if on is not None and on >= cl[k]["t1"] - 200:
            out["over_to_sound_ms"] = int(on - cl[k]["t1"])
    # talk-over → silence
    tos = [s for s in steps if s.get("tag") in ("talkover", "stop")]
    out["talkover_to_silence_ms"], out["never_silenced"] = None, False
    if tos:
        r = silence_after(tr["spans"], tos[0]["t0"], tr["t_end"])
        if r is None:
            out["never_silenced"] = True
        elif r != "not-playing":
            out["talkover_to_silence_ms"] = int(max(0, r - tos[0]["t0"]))
    # the reply's LEVEL after each owner sound over it (a duck is a −6 dB drop, a stop is silence): from the recorded speaker
    out["levels"], out["talkover_to_duck_ms"], out["junk_ducked"] = [], None, 0
    env = tr.get("env")
    if env:
        for s_ in steps:
            if s_.get("tag") in ("talkover", "stop", "junk", "backchannel"):
                i0 = int((s_["t0"] - env["t0"]) / 1000 / env["hop_s"])
                d = level_drop(smooth(env["v"]), i0, env["hop_s"], hold_s=0.4)
                out["levels"].append({"tag": s_["tag"], "drop_ms": d})
                if s_["tag"] in ("junk", "backchannel") and isinstance(d, int):
                    out["junk_ducked"] += 1
        tod = [x["drop_ms"] for x in out["levels"] if x["tag"] in ("talkover", "stop")]
        out["talkover_to_duck_ms"] = tod[0] if tod and isinstance(tod[0], int) else None
    # lost words
    said = " ".join(strip_over(step_text(s)) for s in steps if s.get("do") == "say" and s.get("content"))
    heard = " ".join(strip_over(b["heard"]) for b in tr["brain"])
    out["wer"] = wer(said, heard) if said else None
    out["turns_sent"], out["turns_expected"] = len(tr["brain"]), exp.get("turns_to_brain")
    out["commands"] = sum(1 for t, m in tr["agent"] if "voice command (" in m)  # "stop" / "switch to …" taken as a command by the agent
    # held replies / unspoken replies
    closed_at = sorted(t for t, m in tr["agent"] if CLOSERS_RX.search(m))
    tts_idx = tts_assign(case, tr["tts"])
    held, unspoken, waits = 0, 0, []
    status = reply_status(case, tr, tts_idx)
    for k, rep in enumerate(replies):
        done = tr["done"][k] if k < len(tr["done"]) else None
        if done is None:
            continue
        n = reply_tts_index(case, tr["tts"], k)
        if n is None or status[k] == "unspoken":
            unspoken += status[k] == "unspoken"
            continue
        if status[k].startswith("kept"):  # it waited for "catch up", as it should: not a hold
            continue
        t_req = tr["tts"][n]["t"]
        t_closed = max([t for t in closed_at if t <= t_req] or [0])
        t_free = 0  # one reply at a time, oldest first: waiting behind the earlier reply's sound is the queue, not a hold
        before = [k - 1] if k > 0 else []
        if case.get("any_order"):  # "earlier" is by what the voice was asked first, not by the case's list
            before = [j for j, x in enumerate(tts_idx) if j != k and x is not None and tr["tts"][x]["t"] < t_req]
        for j in before:
            if tts_idx[j] is not None:
                on = reply_onset(case, tr, j)
                if on is not None:
                    t_free = max(t_free, playing_until(tr["spans"], on))
        if case.get("any_order") or case.get("by_reply"):  # the voice does not talk over him: the wait starts when he stops
            t_free = max([t_free] + [s["t1"] for s in steps if s.get("do") == "say" and s["t0"] < t_req and s["t1"] > done and s["t1"] <= t_req + 1500])
        w = (t_req - max(done, t_closed, t_free)) / 1000
        waits.append(round(w, 1))
        held += w > HELD_S
    out["held"], out["unspoken"], out["reply_waits_s"] = held, unspoken, waits
    # per reply: never sent to the voice at all (a reply the brain never finished is not "unspoken": it is missing), and the share of
    # its sentences the voice was asked to say (a talked-over reply may rightly stop short; a reply nobody talked over may not)
    asked = [" ".join(norm_words(x.get("text", ""))) for x in tr["tts"]]
    per, share, missing = [], [], 0
    for k, rep in enumerate(replies):
        keys = [" ".join(norm_words(s)[:4]) for s in sents(re.sub(r"^\s*\[[a-z]+\]\s*", "", rep["text"]))]
        keys = [x for x in keys if x]
        done = tr["done"][k] if k < len(tr["done"]) else None
        missing += done is None
        per.append(None if done is None else int(status[k] == "unspoken"))
        share.append(round(sum(any(x in t for t in asked) for x in keys) / len(keys), 2) if keys else None)
    out["unspoken_by_reply"], out["said_share"], out["replies_missing"] = per, share, missing
    out["reply_status"] = status
    rule = report_rule(case, tr, status)
    out["report_rule"], out["talked_over_report"] = (rule["verdict"], rule["over_report"]) if rule else (None, None)
    hd = reply_heard(case, tr)
    out["heard_share"] = None if hd is None else [round(sum(map(bool, t)) / len(t), 2) if t else None for _, t in hd]
    out["heard_max_times"] = None if hd is None else [max([len(x) for x in t] or [0]) for _, t in hd]
    firsts = ([min(x for x in t if x) for _, t in hd if any(t)] if hd is not None else [n for n in tts_idx if n is not None])
    out["replies_in_order"] = int(firsts == sorted(firsts))
    out["count_lines"] = sum(1 for x in tr["tts"] if COUNT_RX.search(x.get("text") or ""))
    # a turn left open
    last_agent = [m for t, m in tr["agent"] if "turn_state →" in m]
    agent_open = bool(last_agent) and "→ open" in last_agent[-1]
    badge_open = bool(tr["badge"]) and tr["badge"][-1].get("turn") == "open"
    switched = any("voice command (switch" in m for t, m in tr["agent"])  # the page moved to another room: this agent's last state is of the room it left
    out["open_at_end"] = int(badge_open or (agent_open and not switched))
    out["open_agent"], out["open_badge"] = int(agent_open), int(badge_open)  # the agent's last turn_state / the phone's strip (what holds replies)
    out["open_after_wait"] = [w["turn"] for w in tr.get("waits", [])]
    # junk / backchannel
    js = [s for s in steps if s.get("tag") in ("junk", "backchannel")]
    paused = 0
    for s in js:
        paused += any(b.get("paused") for b in tr["badge"] if s["t0"] - 300 <= b["t"] <= s["t1"] + 5000)
    out["junk_steps"], out["junk_paused"] = len(js), paused
    jw = {" ".join(norm_words(step_text(s))) for s in js}
    out["junk_sent"] = sum(" ".join(norm_words(b["heard"])) in jw for b in tr["brain"]) if jw else 0
    out["reply_paused_any"] = int(any(b.get("paused") for b in tr["badge"]))
    # sentences lost / repeated, for replies that play out
    lost = rep_ = 0
    if exp.get("reply_plays_out"):
        for k, rep in enumerate(replies):
            if k >= len(tr["done"]) or tr["done"][k] is None or reply_tts_index(case, tr["tts"], k) is None:
                continue
            texts = [" ".join(norm_words(x.get("text", ""))) for x in tr["tts"] if x["t"] >= tr["tts"][reply_tts_index(case, tr["tts"], k)]["t"] - 50]
            for s in sents(re.sub(r"^\s*\[[a-z]+\]\s*", "", rep["text"])):
                key = " ".join(norm_words(s)[:4])
                if not key:
                    continue
                c = sum(t.count(key) for t in texts)
                lost += c == 0
                rep_ += max(0, c - 1)
    out["sent_lost"], out["sent_repeated"] = lost, rep_
    return out


NUMERIC = ("over_to_sound_ms", "talkover_to_silence_ms", "talkover_to_duck_ms", "wer")
COUNTS = ("commands", "held", "unspoken", "open_at_end", "junk_paused", "junk_sent", "sent_lost", "sent_repeated", "turns_sent", "never_silenced", "reply_paused_any")


def median(xs):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return None
    m = len(xs) // 2
    return xs[m] if len(xs) % 2 else round((xs[m - 1] + xs[m]) / 2, 3)


def aggregate(scores):
    """one (case, mode)'s scores over N runs → medians of the timings / WER, sums of the counts, and N"""
    out = {"n": len(scores)}
    for k in NUMERIC:
        out[k] = median([s.get(k) for s in scores])
        out[k + "_n"] = sum(1 for s in scores if s.get(k) is not None)
    for k in COUNTS:
        out[k] = sum(int(s.get(k) or 0) for s in scores)
    out["turns_expected"] = scores[0].get("turns_expected") if scores else None
    return out


def table(agg, cases, modes=("classic", "new")):
    """markdown: one row per case, classic | new for each score"""
    cols = [("over→sound ms", "over_to_sound_ms"), ("talk-over→duck ms", "talkover_to_duck_ms"), ("talk-over→silence ms", "talkover_to_silence_ms"), ("WER", "wer"), ("held", "held"),
            ("unspoken", "unspoken"), ("open at end", "open_at_end"), ("junk paused", "junk_paused"), ("lost / repeated", None), ("turns sent", "turns_sent"), ("cmds", "commands"), ("runs", "n")]
    lines = ["| case | " + " | ".join(f"{c[0]} ({modes[0]} / {modes[1]})" if len(modes) > 1 else c[0] for c in cols) + " |",
             "|---|" + "---|" * len(cols)]

    def fmt(a, key):
        if a is None:
            return "–"
        if key is None:
            return f"{a['sent_lost']}/{a['sent_repeated']}"
        v = a.get(key)
        if key == "never_silenced":
            return str(v)
        if key == "talkover_to_silence_ms" and v is None and a.get("never_silenced"):
            return "never"
        if v is None:
            return "–"
        if key and key.endswith("_ms"):
            return str(int(round(v)))
        return f"{v:.2f}" if isinstance(v, float) else str(v)

    for c in cases:
        row = [c["id"]]
        for _, key in cols:
            row.append(" / ".join(fmt(agg.get((c["id"], m)), key) for m in modes))
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def squeeze_silence(am, ar, rate, thr=250, max_quiet_s=2.5, keep_s=1.0, win_s=0.05):
    """the two channels of a clip (int16 arrays: owner, reply) with every stretch where BOTH are quiet for > max_quiet_s cut down to keep_s
    (the replay waits for STT and the brain: a clip of the whole case is mostly silence). Returns the two shorter arrays."""
    from array import array
    w = max(1, int(win_s * rate))
    n = min(len(am), len(ar))
    loud = [max(max(map(abs, am[i:i + w]), default=0), max(map(abs, ar[i:i + w]), default=0)) > thr for i in range(0, n, w)]
    out_a, out_r = array("h"), array("h")
    i, nw = 0, len(loud)
    while i < nw:
        j = i
        while j < nw and loud[j] == loud[i]:
            j += 1
        a, b = i * w, min(n, j * w)
        if not loud[i] and (b - a) / rate > max_quiet_s:
            half = int(keep_s / 2 * rate)
            out_a.extend(am[a:a + half]); out_r.extend(ar[a:a + half])
            out_a.extend(am[b - half:b]); out_r.extend(ar[b - half:b])
        else:
            out_a.extend(am[a:b]); out_r.extend(ar[a:b])
        i = j
    return out_a, out_r
