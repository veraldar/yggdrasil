#!/usr/bin/env python3
"""replay_extract.py — build the REPLAY cases of duplex-accept.py arm R5 from the owner's real voice conversations.

    replay_extract.py [--out ~/.cache/duplex-replay/cases] [--agent-log F] [--sessions DIR] [--diag-glob G]
                      [--since 2026-11-23] [--max-reply-chars 420] [--max-run 40] [--list]

PRIVACY: the repo is PUBLIC. What this writes is the owner's real words — it goes to ~/.cache/duplex-replay/cases
(outside git) and nowhere else. The only case in git is the invented sample under sim/voice/scenarios/.

Sources (all local):
  · the voice agent's log (hub/logs/voice-agent.log, JSON lines, room = session id): when his turn opened / closed /
    committed, the words dropped as junk over a playing reply, "stop" / "switch to …" commands, talk-over onsets;
  · the session files (data/session/<id>.json): his voice turns (the words) and the coordinator's reply to each (text, the
    real run time: time.completed − time.created, time-to-first-token: time.first_delta);
  · the phone's diag (app/.diag/diag-*.log of the current and older releases): "[tap] send" taps.

A case file is one JSON object (schema "duplex-replay/1"):
  id, family, title, source{…}, replies[{text, ttfb_s, run_s, run_s_real}], steps[…], expect{…}
Steps run in order (the runner in duplex-accept.py arm R5):
  {"do":"say", "segments":[{"text","gap_s"}], "over":bool, "anchor":{"on":"start|prev_end|reply_onset|reply_end","reply":k,"dt_s":x},
   "tag":"owner|junk|backchannel|talkover|stop|switch|yesno|thanks|tap-words|repeat", "content":bool}
  {"do":"tap", "anchor":…}                      the "send what you said" tap
  {"do":"echo", "gain":0.7, "dur_s":6, "anchor":…}  the reply's own sound wired into the mic
  {"do":"cut", "keep":0.55, "tail_s":9, …}      a line drop: the owner's speech is cut mid-sentence, nothing follows
  {"do":"wait", "s":10}
The owner's gaps (pauses between his sentences) are the real ones where the log has them: the turn's open → commit time
minus the speaking time, spread over the sentence breaks (a pause is never < 0.3 s nor > 6 s).
"""
import argparse, glob, json, os, re, sys
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
HUB = os.path.join(HOME, ".local/share/yggdrasil/hub")
DEF_LOG = os.path.join(HUB, "logs/voice-agent.log")
DEF_SESS = os.path.join(HOME, ".cache/root-sim/preview/data/session")
DEF_DIAG = os.path.join(HUB, "releases/*/app/.diag/diag-*.log") + "," + os.path.join(HUB, "current/app/.diag/diag-*.log")
DEF_OUT = os.path.join(HOME, ".cache/duplex-replay/cases")
WPS = 2.6  # his speaking rate, words per second (Kokoro am_adam at 1.0 is about this)
CPS = 15.0  # a reply's spoken characters per second
SCHEMA = "duplex-replay/1"

BACKCHANNEL = {"okay", "ok", "yeah", "yes", "hmm", "mm", "right", "sure", "uh-huh", "mhm"}
THANKS_RX = re.compile(r"^\W*(ok(ay)?[\W]+)?(thanks|thank you|thank you very much|cheers)\W*$", re.I)
YESNO_RX = re.compile(r"^\W*(yes|yeah|yep|no|nope|ok(ay)?|sure|go ahead|do it)\b[\w ,'.!]{0,18}$", re.I)


# ── pure helpers (tested by test_replay_extract.py) ───────────────────────────────────────────────────────────────
def iso_ms(s):
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc).timestamp() * 1000)
    except (TypeError, ValueError):
        return 0


def clean_spoken(text):
    """a reply as the owner heard it: no mood tag, markdown, links, code, tool noise"""
    t = text or ""
    t = re.sub(r"```.*?```", " ", t, flags=re.S)
    t = re.sub(r"<feel>.*?</feel>", " ", t, flags=re.S)
    t = re.sub(r"^\s*\[[a-z]+\]\s*", "", t)
    t = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", t)
    t = re.sub(r"https?://\S+", "", t)
    t = re.sub(r"`([^`]*)`", r"\1", t)
    t = re.sub(r"[*_#>|]+", "", t)
    t = re.sub(r"^\s*[-•]\s+", "", t, flags=re.M)
    return re.sub(r"\s+", " ", t).strip()


def sentences(text):
    return [s.strip() for s in re.split(r"(?<=[.!?…])\s+", text or "") if s.strip()]


def trim_reply(text, max_chars):
    """the reply cut at a sentence end ≤ max_chars (at least one sentence): the replay is real-time audio, cost counts"""
    out = ""
    for s in sentences(text):
        if out and len(out) + 1 + len(s) > max_chars:
            break
        out = (out + " " + s).strip()
        if len(out) >= max_chars:
            break
    if out and len(out) <= max_chars * 1.15:
        return out
    # one long sentence: cut it at the last clause break that fits (the voice must start within the app's 20 s first-audio limit)
    head = (out or text or "")[:max_chars]
    cut = max(head.rfind(", "), head.rfind("; "), head.rfind(": "), head.rfind(" — "))
    return (head[:cut] if cut > max_chars // 2 else head.rsplit(" ", 1)[0]).rstrip(" ,;:—") + "."


def spoken_s(text):
    return len((text or "")) / CPS


def split_segments(text, open_to_commit_s=None, max_words=None):
    """his turn's words → [{"text","gap_s"}]: sentence by sentence, with the pauses he really made.
    open_to_commit_s = the log's time from his turn opening to its commit (None: 0.8 s pauses)."""
    t = re.sub(r"\s+", " ", text or "").strip()
    if max_words:
        w = t.split()
        if len(w) > max_words:
            t = " ".join(w[:max_words])
            cut = max(t.rfind(". "), t.rfind("? "), t.rfind("! "))
            if cut > len(t) // 2:
                t = t[:cut + 1]
    parts = sentences(t) or ([t] if t else [])
    n = len(parts)
    if n <= 1:
        return [{"text": parts[0], "gap_s": 0.0}] if parts else []
    gap = 0.8
    if open_to_commit_s:
        talk = len(t.split()) / WPS
        gap = (open_to_commit_s - talk) / (n - 1)
    gap = round(min(6.0, max(0.3, gap)), 2)
    return [{"text": p, "gap_s": 0.0 if i == 0 else gap} for i, p in enumerate(parts)]


def say_step(text, over=True, tag="owner", content=True, anchor=None, open_to_commit_s=None, max_words=None, dur_hint=None):
    segs = split_segments(text, open_to_commit_s, max_words)
    return {"do": "say", "segments": segs, "over": over, "tag": tag, "content": content,
            "anchor": anchor or {"on": "prev_end", "dt_s": 1.0}}


def reply_of(msg, max_chars, max_run):
    text = trim_reply(clean_spoken(msg["text"]), max_chars)
    run = max(1.0, msg["run_s"])
    return {"text": text, "ttfb_s": round(min(msg["ttfb_s"], max_run * 0.6, 12.0), 2), "run_s": round(min(run, max_run), 2),
            "run_s_real": round(run, 1)}


# ── readers ───────────────────────────────────────────────────────────────────────────────────────────────────────
def load_agent_events(path, since_ms=0):
    """room → [(t_ms, kind, text)] for the lines the cases need"""
    ev = {}
    rx = [
        ("open", re.compile(r"turn_state → open")),
        ("closed", re.compile(r"turn_state → closed")),
        ("commit", re.compile(r"keyword commit \(over\)")),
        ("turn", re.compile(r"turn → opencode")),
        ("dropped", re.compile(r"heard over a playing reply, not a keyword — dropped: (.*)$")),
        ("stop", re.compile(r"voice command \(stop\) from (.*)$")),
        ("switch", re.compile(r"voice command \(switch → ([^,)]+).*?\) from (.*)$")),
        ("over_speaking", re.compile(r"user_state → speaking \(deck speaking=True\)")),
        ("expect_yes", re.compile(r"expect_yes armed")),
    ]
    with open(path, errors="replace") as f:
        for line in f:
            if not line.startswith("{"):
                continue
            try:
                j = json.loads(line)
            except ValueError:
                continue
            room, m = j.get("room"), j.get("message", "")
            if not room or not m:
                continue
            t = iso_ms(j.get("timestamp", ""))
            if t < since_ms:
                continue
            for kind, r in rx:
                mm = r.search(m)
                if mm:
                    txt = ""
                    if kind == "dropped":
                        txt = mm.group(1).strip().strip("'\"")
                    elif kind == "stop":
                        txt = mm.group(1).strip().strip("'\"")
                    elif kind == "switch":
                        txt = mm.group(2).strip().strip("'\"")
                    ev.setdefault(room, []).append((t, kind, txt))
                    break
    return ev


def load_sessions(d, since_ms=0):
    """sid → ordered [{role,id,t,text,voice,completed,run_s,ttfb_s,parent}] (text parts only)"""
    out = {}
    for f in glob.glob(os.path.join(d, "ses_*.json")):
        try:
            j = json.load(open(f))
        except (OSError, ValueError):
            continue
        sid = (j.get("info") or {}).get("id") or os.path.basename(f)[:-5]
        rows = []
        for m in j.get("messages") or []:
            i = m.get("info") or {}
            tm = i.get("time") or {}
            if (tm.get("created") or 0) < since_ms - 3_600_000:
                continue
            text = "\n".join(p.get("text", "") for p in m.get("parts") or [] if p.get("type") == "text").strip()
            meta = i.get("meta") or {}
            if meta.get("internal") or meta.get("auto") or meta.get("switch_line"):
                continue
            created, comp = tm.get("created") or 0, tm.get("completed") or 0
            rows.append({"role": i.get("role"), "id": i.get("id"), "t": created, "text": text, "voice": i.get("modality") == "voice",
                         "completed": comp, "run_s": (comp - created) / 1000 if comp and created else 0.0,
                         "ttfb_s": ((tm.get("first_delta") or (tm.get("latency") or {}).get("ttfb_ms") or 0) / 1000),
                         "parent": i.get("parentID")})
        if any(r["voice"] for r in rows):
            out[sid] = rows
    return out


def load_taps(globs):
    """[(t_ms, session_prefix)] for every "[tap] … send" the phone's diag logged"""
    taps = []
    for g in globs.split(","):
        for f in glob.glob(os.path.expanduser(g)):
            try:
                for line in open(f, errors="replace"):
                    m = re.match(r"(\S+) \[tap\] \(([^)]*)\) send\b", line)
                    if m:
                        taps.append((iso_ms(m.group(1)), m.group(2)))
            except OSError:
                pass
    return sorted(set(taps))


# ── case builders ─────────────────────────────────────────────────────────────────────────────────────────────────
class Corpus:
    def __init__(self, events, sessions, taps, max_chars, max_run):
        self.ev, self.ses, self.taps, self.max_chars, self.max_run = events, sessions, taps, max_chars, max_run

    def reply_to(self, sid, user_msg):
        rows = self.ses.get(sid, [])
        for r in rows:
            if r["role"] == "assistant" and r["parent"] == user_msg["id"] and r["text"]:
                return r
        return None

    def playing_reply_at(self, sid, t, within_s=150):
        """the coordinator's reply that was being spoken at wall time t (the latest one completed before t) and the voice turn it answered"""
        rows = self.ses.get(sid, [])
        best = None
        for r in rows:
            if r["role"] == "assistant" and r["completed"] and r["text"] and 0 <= t - r["completed"] <= within_s * 1000 and clean_spoken(r["text"]):
                best = r
        if not best:
            return None, None
        q = next((u for u in rows if u["id"] == best["parent"] and u["voice"]), None)
        return best, q

    def open_to_commit(self, sid, t_commit):
        evs = self.ev.get(sid, [])
        commits = [e for e in evs if e[1] in ("turn", "commit") and abs(e[0] - t_commit) < 4000]
        if not commits:
            return None
        tc = min(e[0] for e in commits)
        prev_end = max([e[0] for e in evs if e[1] == "turn" and e[0] < tc - 500] or [0])
        opens = [e[0] for e in evs if e[1] == "open" and prev_end <= e[0] <= tc]
        return round((tc - min(opens)) / 1000, 1) if opens else None

    def owner_q(self, sid, q, max_words=40):
        """the question that led to a reply, as a setup step"""
        if not q:
            return say_step("What is the status of the work?", over=True, tag="owner")
        return say_step(q["text"], over=True, tag="owner", open_to_commit_s=self.open_to_commit(sid, q["t"]), max_words=max_words)

    def base(self, cid, family, title, sid, t):
        return {"schema": SCHEMA, "id": cid, "family": family, "title": title,
                "source": {"session": sid[-8:] if sid else None, "at": datetime.fromtimestamp((t or 0) / 1000, timezone.utc).isoformat() if t else None},
                "replies": [], "steps": [], "expect": {}}

    def over_reply_case(self, cid, family, title, picks, tag, content, expect, words=None, dts=None, over_after=False):
        """a reply is playing; the owner says `words` over it at offsets from the reply's first sound"""
        sid, rep, q, t = picks
        c = self.base(cid, family, title, sid, t)
        c["replies"].append(reply_of(rep, self.max_chars, self.max_run))
        c["steps"].append(self.owner_q(sid, q))
        reply_s = spoken_s(c["replies"][0]["text"])
        t_off = 0.0
        for k, w in enumerate(words):
            dt = (dts or [2.0] * len(words))[k]
            dt = min(dt, max(1.0, reply_s * 0.45 - t_off))
            st = say_step(w, over=False, tag=tag, content=content, anchor={"on": "reply_onset" if k == 0 else "prev_end", "reply": 0, "dt_s": round(dt if k == 0 else min(dt, 3.0), 2)})
            c["steps"].append(st)
            t_off += dt
        if over_after:
            c["steps"].append({"do": "say", "segments": [{"text": "Over.", "gap_s": 0.0}], "over": False, "tag": "repeat", "content": False,
                               "anchor": {"on": "prev_end", "dt_s": 2.0}})
        c["steps"].append({"do": "wait", "s": 6.0})
        c["expect"] = expect
        return c

    @staticmethod
    def good(rep, q, min_chars=200):
        """a reply long enough to talk over, answering a real question of a few words"""
        return bool(rep) and len(clean_spoken(rep["text"])) >= min_chars and bool(q) and len(q["text"].split()) >= 4

    def all_dropped(self):
        out = []
        for sid, evs in self.ev.items():
            for t, kind, txt in evs:
                if kind == "dropped":
                    rep, q = self.playing_reply_at(sid, t)
                    if rep:
                        out.append((t, sid, txt, rep, q))
        return sorted(out, key=lambda x: (not self.good(x[3], x[4]), -x[0]))

    def build(self):
        cases = []
        dropped = self.all_dropped()
        bare = lambda s: re.sub(r"[^\w一-鿿]+", " ", s).strip()

        # 1 · a long dictation with pauses (his longest real voice turn ≤ 140 words, a reply to it that ran ≥ 10 s)
        best = None
        for sid, rows in self.ses.items():
            for u in rows:
                if u["voice"] and u["role"] == "user" and 40 <= len(u["text"].split()) <= 140:
                    r = self.reply_to(sid, u)
                    if r and r["run_s"] >= 8:
                        otc = self.open_to_commit(sid, u["t"])
                        score = (1 if otc else 0, len(u["text"].split()), u["t"])
                        if not best or score > best[0]:
                            best = (score, sid, u, r, otc)
        if best:
            _, sid, u, r, otc = best
            c = self.base("c01-dictation", "dictation", "a long dictation with pauses, one turn, answered", sid, u["t"])
            c["steps"].append(say_step(u["text"], True, "owner", True, {"on": "start", "dt_s": 0.5}, otc, max_words=100))
            c["replies"].append(reply_of(r, self.max_chars, self.max_run))
            c["steps"].append({"do": "wait_reply", "reply": 0, "s": 120})
            c["expect"] = {"turns_to_brain": 1, "reply_plays_out": True}
            cases.append(c)

        # 2 · backchannels over a reply
        bcs = [d for d in dropped if bare(d[2]).lower() in BACKCHANNEL]
        if bcs:
            t, sid, w, rep, q = bcs[0]
            words = [w]
            if len(bcs) > 1:
                words.append(next((d[2] for d in bcs[1:] if d[1] != sid or True), "Yeah."))
            c = self.over_reply_case("c02-backchannels", "backchannel", "backchannels over a playing reply (Okay. / Yeah.) — the reply goes on",
                                     (sid, rep, q, t), "backchannel", False, {"turns_to_brain": 1, "reply_paused": False, "reply_plays_out": False}, words[:2], [3.0, 3.5])
            cases.append(c)

        # 3 · junk single words over a reply ("The.", "Master.", "Oh.") and 4 · a CJK filler ("嗯。")
        junk_en = [d for d in dropped if bare(d[2]).lower() in ("the", "master", "oh", "so", "um", "uh", "and", "but")]
        cjk = [d for d in dropped if re.search(r"[一-鿿]", d[2])]
        for cid, title, lst, k in (("c03-junk-words", "junk words over a playing reply (The. / Master. / Oh.)", junk_en, 3),
                                   ("c04-junk-cjk", "a CJK filler over a playing reply (嗯。)", cjk, 2)):
            if lst:
                lst = sorted(lst, key=lambda d: (not self.good(d[3], d[4]), -d[0]))
                t, sid, w, rep, q = lst[0]
                words = []
                for d in lst:
                    if d[2] not in words:
                        words.append(d[2])
                words = (words + [w] * 3)[:k]
                cases.append(self.over_reply_case(cid, "junk", title, (sid, rep, q, t), "junk", False,
                                                  {"turns_to_brain": 1, "reply_paused": False, "reply_plays_out": False}, words, [3.0, 3.0, 3.0]))

        # 5 · a content talk-over: speaking over a deck, then the real words, then over
        tos = []
        for sid, evs in self.ev.items():
            for t, kind, _ in evs:
                if kind == "over_speaking":
                    rep, q = self.playing_reply_at(sid, t)
                    nxt = next((u for u in self.ses.get(sid, []) if u["voice"] and u["role"] == "user" and t - 2000 <= u["t"] <= t + 90_000), None)
                    if rep and nxt and len(nxt["text"].split()) >= 4:
                        tos.append((t, sid, rep, q, nxt))
        if tos:
            t, sid, rep, q, nxt = sorted(tos, key=lambda x: -x[0])[0]
            c = self.base("c05-talkover", "talkover", "a content talk-over: real words over a playing reply, then over", sid, t)
            c["replies"] = [reply_of(rep, self.max_chars, self.max_run), {"text": "Understood. I will go on with that instead.", "ttfb_s": 2.0, "run_s": 4.0, "run_s_real": 4.0}]
            c["steps"] = [self.owner_q(sid, q),
                          say_step(nxt["text"], True, "talkover", True, {"on": "reply_onset", "reply": 0, "dt_s": 3.0}, None, max_words=30),
                          {"do": "wait_reply", "reply": 1, "s": 90}]
            c["expect"] = {"turns_to_brain": 2, "talkover": True, "reply_plays_out": False}
            cases.append(c)

        # 6 · "stop" mid-reply
        stops = []
        for sid, evs in self.ev.items():
            for t, kind, txt in evs:
                if kind == "stop":
                    rep, q = self.playing_reply_at(sid, t)
                    if rep:
                        stops.append((t, sid, txt, rep, q))
        if stops:
            t, sid, txt, rep, q = sorted(stops, key=lambda x: (not self.good(x[3], x[4]), -x[0]))[0]
            cases.append(self.over_reply_case("c06-stop", "stop", "\"stop\" mid-reply — silence at once, nothing sent", (sid, rep, q, t), "stop", False,
                                              {"turns_to_brain": 1, "talkover": True, "reply_plays_out": False}, [txt or "Stop."], [4.0]))

        # 7 · "switch to …" (the rig has the root-switch rig's two roots: the words name the lab one)
        sws = [(t, sid, txt) for sid, evs in self.ev.items() for t, kind, txt in evs if kind == "switch"]
        if sws:
            t, sid, txt = sorted(sws, key=lambda x: -x[0])[0]
            words = re.sub(r"\b(the )?(hub|loki|thor|debian[- ]box|omarchy[- ]lab|main)\b", "lab", txt, flags=re.I)
            c = self.base("c07-switch", "switch", "\"switch to …\" — taken as a command, nothing sent to the brain", sid, t)
            c["steps"] = [say_step(words if re.search(r"switch to (the )?lab", words, re.I) else "Switch to lab.", over=False, tag="switch", content=False,
                                   anchor={"on": "start", "dt_s": 0.5}), {"do": "wait", "s": 14.0}]
            c["on_main"] = True  # a MAIN command: played on the home MAIN, the rig has a second root (lab) to go to
            c["expect"] = {"turns_to_brain": 0, "command": "switch"}
            cases.append(c)

        # 8 · yes/no to a question: a reply that asks, his one-word answer
        yn = []
        for sid, rows in self.ses.items():
            for i, u in enumerate(rows):
                if u["voice"] and u["role"] == "user" and YESNO_RX.match(u["text"]) and not THANKS_RX.match(u["text"]):
                    prev = next((r for r in reversed(rows[:i]) if r["role"] == "assistant" and r["text"]), None)
                    if prev and "?" in clean_spoken(prev["text"])[-220:]:
                        r2 = self.reply_to(sid, u)
                        q = next((x for x in rows if x["id"] == prev["parent"] and x["voice"]), None)
                        yn.append((u["t"], sid, prev, q, u, r2))
        if yn:
            t, sid, prev, q, u, r2 = sorted(yn, key=lambda x: -x[0])[0]
            c = self.base("c08-yesno", "yesno", "a question from the coordinator, his \"yes\" — one turn answered", sid, t)
            c["replies"] = [reply_of(prev, self.max_chars, self.max_run),
                            reply_of(r2, 200, self.max_run) if r2 else {"text": "Done. It is on its way.", "ttfb_s": 2.0, "run_s": 4.0, "run_s_real": 4.0}]
            c["steps"] = [self.owner_q(sid, q), {"do": "wait_reply", "reply": 0, "s": 90},
                          say_step(u["text"], True, "yesno", True, {"on": "reply_end", "reply": 0, "dt_s": 1.5}),
                          {"do": "wait_reply", "reply": 1, "s": 90}]
            c["expect"] = {"turns_to_brain": 2, "reply_plays_out": True}
            cases.append(c)

        # 9 · a tap within 1 s of his last word, while an earlier reply is held (12-23 21:16)
        tap_src = None
        for tt, page in reversed(self.taps):
            for sid, rows in self.ses.items():
                u = next((x for x in rows if x["voice"] and x["role"] == "user" and 0 <= x["t"] - tt <= 20_000 and len(x["text"].split()) >= 5), None)
                if u:
                    tap_src = (tt, sid, u)
                    break
            if tap_src:
                break
        if tap_src:
            tt, sid, u = tap_src
            first = next((x for x in reversed(self.ses[sid]) if x["voice"] and x["role"] == "user" and x["t"] < u["t"] - 1000
                          and len(x["text"].split()) >= 6 and self.reply_to(sid, x)), None)
            rep = self.reply_to(sid, first) if first else None
            c = self.base("c09-tap", "tap", "a tap 0.6 s after the last word, an earlier reply held (the 12-23 race)", sid, tt)
            c["replies"] = [reply_of(rep, self.max_chars, self.max_run) if rep else {"text": "Looking into the lab leads now. They look fine so far.", "ttfb_s": 3.0, "run_s": 14.0, "run_s_real": 14.0},
                            {"text": "Noted. I will keep the labels short.", "ttfb_s": 2.0, "run_s": 4.0, "run_s_real": 4.0}]
            c["steps"] = [say_step(first["text"] if first else "Check the lab leads and tell me what you find.", True, "owner", True, {"on": "start", "dt_s": 0.5}, None, max_words=30),
                          say_step(u["text"], False, "tap-words", True, {"on": "prev_end", "dt_s": 6.0}, None, max_words=22),
                          {"do": "tap", "anchor": {"on": "prev_end", "dt_s": 0.6}},
                          {"do": "wait_reply", "reply": 1, "s": 90}]
            c["expect"] = {"turns_to_brain": 2, "tap": True}
            cases.append(c)

        # 10 · "ok thanks" after a reply
        th = []
        for sid, rows in self.ses.items():
            for i, u in enumerate(rows):
                if u["voice"] and u["role"] == "user" and THANKS_RX.match(u["text"]):
                    prev = next((r for r in reversed(rows[:i]) if r["role"] == "assistant" and r["text"]), None)
                    if prev and prev["parent"]:
                        q = next((x for x in rows if x["id"] == prev["parent"] and x["voice"]), None)
                        if q:
                            th.append((u["t"], sid, prev, q, u))
        synthetic_thanks = False
        if not th:  # none in the log yet (he rarely says it): the same shape with the words "Okay, thanks." on his most recent good reply
            for sid, rows in self.ses.items():
                for r_ in rows:
                    if r_["role"] == "assistant" and r_["parent"]:
                        q_ = next((x for x in rows if x["id"] == r_["parent"] and x["voice"]), None)
                        if self.good(r_, q_, 160):
                            th.append((r_["t"], sid, r_, q_, {"text": "Okay, thanks."}))
            synthetic_thanks = bool(th)
        if th:
            t, sid, prev, q, u = sorted(th, key=lambda x: -x[0])[0]
            c = self.base("c10-thanks", "thanks", "\"ok thanks\" after a reply — no new turn", sid, t)
            c["source"]["synthetic_words"] = synthetic_thanks
            c["replies"] = [reply_of(prev, 240, self.max_run)]
            c["steps"] = [self.owner_q(sid, q), {"do": "wait_reply", "reply": 0, "s": 90},
                          say_step(u["text"], False, "thanks", False, {"on": "reply_end", "reply": 0, "dt_s": 1.2}), {"do": "wait", "s": 12.0}]
            c["expect"] = {"turns_to_brain": 1, "reply_plays_out": True}
            cases.append(c)

        # faults (composed from real words): 11 line drop mid-turn · 12 a missed "over" · 13 echo of the reply into the mic
        src = next((c for c in cases if c["id"] == "c01-dictation"), None)
        short = next(((sid, u) for sid, rows in self.ses.items() for u in sorted(rows, key=lambda x: -x["t"]) if u["voice"] and u["role"] == "user"
                       and 10 <= len(u["text"].split()) <= 25 and (self.reply_to(sid, u) or {}).get("text", "") and len(clean_spoken(self.reply_to(sid, u)["text"])) >= 120), None)
        if short:
            sid, u = short
            r = self.reply_to(sid, u)
            c = self.base("c11-fault-linedrop", "fault", "FAULT: the line drops mid-sentence, he says it again", sid, u["t"])
            c["replies"] = [reply_of(r, 240, self.max_run)]
            c["steps"] = [{"do": "cut", "segments": split_segments(u["text"]), "keep": 0.55, "tail_s": 8.0, "anchor": {"on": "start", "dt_s": 0.5}, "tag": "cut"},
                          say_step(u["text"], True, "repeat", True, {"on": "prev_end", "dt_s": 1.0}),
                          {"do": "wait_reply", "reply": 0, "s": 90}]
            c["expect"] = {"turns_to_brain": 1, "fragment_sent": False, "reply_plays_out": True}
            cases.append(c)
            c = self.base("c12-fault-missed-over", "fault", "FAULT: his \"over\" is missed — he waits, then says it again", sid, u["t"])
            c["replies"] = [reply_of(r, 240, self.max_run)]
            c["steps"] = [say_step(u["text"], False, "owner", True, {"on": "start", "dt_s": 0.5}),
                          {"do": "wait", "s": 10.0},
                          {"do": "say", "segments": [{"text": "Over.", "gap_s": 0.0}], "over": False, "tag": "repeat", "content": False, "anchor": {"on": "prev_end", "dt_s": 0.5}},
                          {"do": "wait_reply", "reply": 0, "s": 90}]
            c["expect"] = {"turns_to_brain": 1, "turn_open_after_wait": True, "reply_plays_out": True}
            cases.append(c)
            c = self.base("c13-fault-echo", "fault", "FAULT: the reply's own sound wired into the mic", sid, u["t"])
            long_rep = next((x for x in sorted(self.ses.get(sid, []), key=lambda x: -len(x["text"])) if x["role"] == "assistant" and len(clean_spoken(x["text"])) > 300), r)
            c["replies"] = [reply_of(long_rep, 240, self.max_run)]
            c["steps"] = [say_step(u["text"], True, "owner", True, {"on": "start", "dt_s": 0.5}),
                          {"do": "echo", "gain": 0.7, "dur_s": 7.0, "anchor": {"on": "reply_onset", "reply": 0, "dt_s": 3.0}},
                          {"do": "wait_reply", "reply": 0, "s": 90}]
            c["expect"] = {"turns_to_brain": 1, "reply_paused": False, "reply_plays_out": True}
            cases.append(c)
        return cases


def synthetic_sample():
    """the ONE case that lives in git: invented words, the same schema (sim/voice/scenarios/replay-sample.json)"""
    return {"schema": SCHEMA, "id": "s00-sample", "family": "talkover", "title": "SAMPLE (invented words): a talk-over, a junk word, then over",
            "source": {"session": "synthetic", "at": None},
            "replies": [{"text": "The harbour survey is finished. The northern pier needs a new railing. The southern pier is fine. The ferry schedule is unchanged.",
                         "ttfb_s": 2.0, "run_s": 7.0, "run_s_real": 7.0},
                        {"text": "Understood. I will book the railing repair for Tuesday.", "ttfb_s": 1.5, "run_s": 3.0, "run_s_real": 3.0}],
            "steps": [
                {"do": "say", "segments": [{"text": "Please summarise the harbour survey for me.", "gap_s": 0.0}], "over": True, "tag": "owner", "content": True,
                 "anchor": {"on": "start", "dt_s": 0.5}},
                {"do": "say", "segments": [{"text": "Okay.", "gap_s": 0.0}], "over": False, "tag": "backchannel", "content": False,
                 "anchor": {"on": "reply_onset", "reply": 0, "dt_s": 2.5}},
                {"do": "say", "segments": [{"text": "Wait, book the railing repair for Tuesday.", "gap_s": 0.0}], "over": True, "tag": "talkover", "content": True,
                 "anchor": {"on": "prev_end", "dt_s": 3.0}},
                {"do": "wait_reply", "reply": 1, "s": 90}],
            "expect": {"turns_to_brain": 2, "talkover": True, "reply_paused": False, "reply_plays_out": False}}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=DEF_OUT)
    ap.add_argument("--agent-log", default=DEF_LOG)
    ap.add_argument("--sessions", default=DEF_SESS)
    ap.add_argument("--diag-glob", default=DEF_DIAG)
    ap.add_argument("--since", default="2026-11-23")
    ap.add_argument("--max-reply-chars", type=int, default=300, help="a reply is cut at a sentence end ≤ this (real-time audio costs)")
    ap.add_argument("--max-run", type=float, default=40.0, help="a real run time is capped at this many seconds (the real one is kept as run_s_real)")
    ap.add_argument("--list", action="store_true", help="print the cases (their words are the owner's: to the terminal only) and write nothing")
    a = ap.parse_args()
    since = iso_ms(a.since + "T00:00:00Z")
    events = load_agent_events(a.agent_log, since)
    sessions = load_sessions(a.sessions, since)
    taps = load_taps(a.diag_glob)
    cases = Corpus(events, sessions, taps, a.max_reply_chars, a.max_run).build()
    print(f"{len(events)} rooms in the agent log · {len(sessions)} sessions with voice turns · {len(taps)} taps → {len(cases)} cases", file=sys.stderr)
    if a.list:
        for c in cases:
            print(json.dumps(c, ensure_ascii=False, indent=1))
        return 0
    os.makedirs(a.out, exist_ok=True)
    for f in glob.glob(os.path.join(a.out, "*.json")):
        os.remove(f)
    for c in cases:
        json.dump(c, open(os.path.join(a.out, c["id"] + ".json"), "w"), ensure_ascii=False, indent=1)
        print(f"  {c['id']:24s} {c['title']}", file=sys.stderr)
    print(a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
