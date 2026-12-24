"""reactive_score.py — the machine scores of the REACTIVE half of R5 (arm R6: a model plays the owner, see user_agent.py).

Pure functions over a recorded trace; the fixed-replay scores of replay_score.py are reused for the common ones (over→sound, held,
open_at_end, turns sent, lost/repeated sentences, commands) and these are added:

  overs_said / repeated_overs   how many times he said "over" (what he INTENDED; a lost one counts) / beyond the first
  know_sent_ms                  his FIRST closing act ("over", or a yes/no answer) → the first thing that tells him it arrived: the tick, else the
                                reply's first sound. None + never_knew=1 when nothing ever did.
  dead_words                    words he spoke while the line was dead (the drop → the cue "line back" / the room joined again)
  lost_word_share               the share of his words (his "over" removed) that never reached the brain in any turn
  spoke_while_pending           utterances he began after the tick (or after his closing act) and before the reply's first sound — the impatience
  dup_turns                     turns that reached the brain beyond what the case expects
  cues / cues_per_min / cue_noise   the page's cues (tick, line lost, line back) and their rate over the case (at least one minute); noise = > 2 a minute
  tick_audible / notes_audible  cue tones found in the recorded speaker audio (a cross-check that the cues really sound, not only a log line)
  ua_calls / ua_ms              the model's calls and their median latency (not a score of the system: the cost of the reader)
"""
import re

import replay_score as RS

OVER_RX = re.compile(r"\bover\b", re.I)
ANSWER_RX = re.compile(r"^\W*(yes|no|yeah|yep|nope|sure|okay|ok|please do|go ahead)\b", re.I)
NOISE_PER_MIN = 2.0


def ua_closing(u):
    return bool(OVER_RX.search(u["text"]) or ANSWER_RX.search(u["text"]))


def words_of(text):
    return RS.norm_words(OVER_RX.sub(" ", text))


def effective_case(scn, ua):
    """the fixed-replay scorer's CASE + steps for what the model-owner actually did"""
    steps = []
    for i, u in enumerate(ua):
        steps.append({"i": i, "do": "say", "tag": None, "content": True, "over": bool(OVER_RX.search(u["text"])), "t0": u["t0"], "t1": u["t1"],
                      "segments": [{"text": u["text"]}], "closes": bool(u.get("closes"))})
    case = {"id": scn["id"], "replies": scn.get("replies") or [], "expect": scn.get("expect") or {}}
    return case, steps


def score_reactive(scn, tr):
    ua = tr["ua"]
    case, steps = effective_case(scn, ua)
    base = RS.score(case, {**tr, "steps": steps})
    out = {k: base.get(k) for k in ("over_to_sound_ms", "held", "unspoken", "open_at_end", "open_agent", "open_badge", "turns_sent", "turns_expected",
                                    "commands", "sent_lost", "sent_repeated", "reply_waits_s", "wer")}
    exp = scn.get("expect") or {}
    # "over" said, and again
    out["overs_said"] = sum(1 for u in ua if OVER_RX.search(u["text"]))
    out["repeated_overs"] = max(0, out["overs_said"] - 1)
    out["utterances"] = len(ua)
    out["words_said"] = sum(len(words_of(u["text"])) for u in ua)
    # what tells him it arrived
    cues = tr.get("cues") or []
    ticks = sorted(c["t"] for c in cues if c["kind"] == "tick")
    onsets = []
    if scn.get("replies"):
        on0 = RS.reply_onset(case, tr, 0)
        if on0 is not None:
            onsets.append(on0)
    closing = [u for u in ua if ua_closing(u)]
    out["know_sent_ms"], out["never_knew"] = None, 0
    if closing:
        c0 = closing[0]["t1"]
        known = [t for t in ticks + onsets if t >= c0 - 200]
        if known:
            out["know_sent_ms"] = int(min(known) - c0)
        else:
            out["never_knew"] = 1
    # after the tick told him it was sent and before the reply's first sound: what he still says is impatience
    out["spoke_while_pending"] = 0
    if closing:
        after = [t for t in ticks if t >= closing[0]["t1"] - 200]
        if after:
            pend_to = min(onsets) if onsets else tr["t_end"]
            out["spoke_while_pending"] = sum(1 for u in ua if after[0] < u["t0"] < pend_to)
    # a dead line
    drop = tr.get("drop") or {}
    out["dead_words"], out["dead_ms"] = 0, None
    if drop.get("t_drop"):
        t_back = drop.get("t_back") or drop.get("t_restore") or tr["t_end"]
        out["dead_ms"] = int(t_back - drop["t_drop"])
        for u in ua:
            ws = words_of(u["text"])
            if not ws:
                continue
            span = max(1, u["t1"] - u["t0"])
            for j in range(len(ws)):
                t = u["t0"] + (j + 0.5) / len(ws) * span
                out["dead_words"] += drop["t_drop"] <= t <= t_back
        out["cue_lost_ms"] = int(drop["t_cue_lost"] - drop["t_drop"]) if drop.get("t_cue_lost") else None
        out["cue_back_ms"] = int(drop["t_cue_back"] - drop["t_restore"]) if drop.get("t_cue_back") and drop.get("t_restore") else None
    # words that never reached the brain
    heard = set()
    for b in tr["brain"]:
        heard |= set(words_of(b["heard"]))
    said = [w for u in ua for w in words_of(u["text"])]
    out["lost_word_share"] = round(sum(w not in heard for w in said) / len(said), 3) if said else None
    out["dup_turns"] = max(0, base["turns_sent"] - (exp.get("turns_to_brain") if exp.get("turns_to_brain") is not None else base["turns_sent"]))
    # the cues
    n = {k: sum(1 for c in cues if c["kind"] == k) for k in ("tick", "line_lost", "line_back")}
    out["cues"] = sum(n.values())
    out.update({"cue_tick": n["tick"], "cue_lost": n["line_lost"], "cue_back": n["line_back"]})
    t_first = ua[0]["t0"] if ua else tr["t_end"]
    minutes = max(1.0, (tr["t_end"] - t_first) / 60000)
    out["cues_per_min"] = round(out["cues"] / minutes, 2)
    out["cue_noise"] = int(out["cues_per_min"] > NOISE_PER_MIN)
    tones = tr.get("tones") or []
    out["tick_audible"] = sum(1 for t in tones if t[1] == 1100.0)
    out["notes_audible"] = sum(1 for t in tones if t[1] != 1100.0)
    asks = tr.get("asks") or []
    out["ua_calls"] = len(asks)
    out["ua_ms"] = RS.median([a["ms"] for a in asks if a.get("ms") is not None])
    out["ua_errors"] = sum(1 for a in asks if a.get("err"))
    return out


R_NUMERIC = ("know_sent_ms", "over_to_sound_ms", "ua_ms")
R_COUNTS = ("overs_said", "repeated_overs", "words_said", "dead_words", "never_knew", "spoke_while_pending", "turns_sent", "dup_turns", "held", "open_at_end",
            "unspoken", "cues", "cue_tick", "cue_lost", "cue_back", "cue_noise", "tick_audible", "notes_audible", "ua_calls", "ua_errors", "commands")


def r_aggregate(scores):
    out = {"n": len(scores)}
    for k in R_NUMERIC:
        out[k] = RS.median([s.get(k) for s in scores])
    for k in R_COUNTS:
        out[k] = sum(int(s.get(k) or 0) for s in scores)
    for k in ("lost_word_share", "cues_per_min"):
        out[k] = RS.median([s.get(k) for s in scores])
    out["turns_expected"] = scores[0].get("turns_expected") if scores else None
    return out


def r_table(agg, scns, modes=("classic", "new")):
    cols = [("know-sent ms", "know_sent_ms"), ("over→sound ms", "over_to_sound_ms"), ("overs said", "overs_said"), ("repeated", "repeated_overs"),
            ("dead-line words", "dead_words"), ("lost words", "lost_word_share"), ("turns sent", "turns_sent"), ("dup turns", "dup_turns"),
            ("spoke while pending", "spoke_while_pending"), ("held", "held"), ("open at end", "open_at_end"), ("cues t/lost/back", None),
            ("cues/min", "cues_per_min"), ("noise", "cue_noise"), ("runs", "n")]
    lines = ["| case | " + " | ".join(f"{c[0]} ({modes[0]} / {modes[1]})" if len(modes) > 1 else c[0] for c in cols) + " |", "|---|" + "---|" * len(cols)]

    def fmt(a, key):
        if a is None:
            return "–"
        if key is None:
            return f"{a['cue_tick']}/{a['cue_lost']}/{a['cue_back']}"
        v = a.get(key)
        if v is None:
            return "–"
        if key.endswith("_ms"):
            return str(int(round(v)))
        return f"{v:.2f}" if isinstance(v, float) else str(v)

    for c in scns:
        lines.append("| " + " | ".join([c["id"]] + [" / ".join(fmt(agg.get((c["id"], m)), key) for m in modes) for _, key in cols]) + " |")
    return "\n".join(lines)
