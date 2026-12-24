"""tests of the reactive owner (user_agent.py) and its scores (reactive_score.py): invented text only, no rig, no model."""
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import reactive_score as RX  # noqa: E402
import user_agent as UA  # noqa: E402

SCN_DIR = os.path.join(HERE, "scenarios", "reactive")


def test_parse_say():
    assert UA.parse_say('{"say": "Over."}') == "Over."
    assert UA.parse_say('sure: {"say": null}') is None
    assert UA.parse_say('{"say": "  "}') is None
    assert UA.parse_say("no json at all") is None
    assert UA.parse_say('{"say": "Yes. Over.", "why": "x"}') == "Yes. Over."
    assert UA.parse_say('{"say": "Yes. Ov') is None  # a cut-off answer is never spoken
    assert UA.parse_say("") is None


def test_timeline_render_and_order():
    tl = UA.Timeline()
    tl.add(9000, "cue", "tick")
    tl.add(1000, "you", "Hello there. Over.")
    tl.add(12000, "heard", "Good morning.")
    r = tl.render(15000)
    assert r.index("you said") < r.index("soft tick") < r.index("the phone says")
    assert "now" in r.splitlines()[-1]
    assert tl.last_t() == 12000


def test_cue_events():
    diag = [{"t": 5, "msg": "voice] cue: your turn was sent — one tick"}, {"t": 9, "msg": "voice] room connected"},
            {"t": 7, "msg": "voice] cue: the line dropped — two notes down"}, {"t": 12, "msg": "voice] cue: the line is back — two notes up"}]
    assert [(c["t"], c["kind"]) for c in UA.cue_events(diag)] == [(5, "tick"), (7, "line_lost"), (12, "line_back")]


def test_tones_are_not_speech():
    import random
    from array import array
    assert UA.is_tone(UA.sine(1100, 60), 16000) == 1100.0
    assert UA.is_tone(UA.sine(784, 150) + UA.sine(523, 150), 16000) in (784.0, 523.0)
    rnd = random.Random(3)
    noise = array("h", [int(3000 * rnd.uniform(-1, 1)) for _ in range(8000)])
    assert UA.is_tone(noise, 16000) is None
    assert UA.is_tone(UA.sine(1100, 2000), 16000) is None  # longer than a cue
    tones = UA.tone_spans(UA.sine(1100, 60, gain=0.2) + array("h", [0]) * 8000 + UA.sine(784, 150, gain=0.2), 16000)
    assert [hz for _, hz in tones] == [1100.0, 784.0]


class Fake:
    def __init__(self, answers):
        self.answers, self.calls, self.last_user = list(answers), 0, ""

    def ask(self, system, user):
        self.calls += 1
        self.last_user = user
        return self.answers.pop(0) if self.answers else '{"say": null}'


def test_asks_on_an_event_and_in_a_silence_only():
    ua = UA.UserAgent(Fake(['{"say": "Over."}']), "goal text")
    ua.tl.add(1000, "you", "Some words over")
    assert ua.due(1500) is None  # his own words are no news, not yet quiet
    assert ua.due(4000) is None
    assert ua.due(6200) == "silence"  # 5 s of nothing after he spoke
    assert ua.decide(6200, "silence", 5) == "Over."
    assert "goal text" in ua.llm.last_user and "Silence since the last sound: 5 s" in ua.llm.last_user
    assert ua.due(7000) is None and ua.due(12300) == "silence"  # then every 6 s
    ua.tl.add(13000, "heard", "Noted.")
    assert ua.due(13400) is None  # a person lets the phone finish: not 1 s of quiet yet
    assert ua.due(14100) == "event"
    assert ua.due(14100, speaking=True) is None
    assert ua.due(14100, phone_busy_until=14100) is None  # the phone is still sounding


def test_the_model_cost_is_capped():
    ua = UA.UserAgent(Fake([]), "g", max_calls=2)
    for i in range(5):
        ua.decide(i * 7000, "silence", 6)
    assert ua.llm.calls == 5  # decide always asks; `due` is what stops asking
    assert ua.due(60000) is None


def test_scripted_owner_repeats_over_without_a_tick_and_answers_a_question():
    ua = UA.UserAgent(UA.ScriptedLLM(), "g")
    ua.tl.add(1000, "you", "Remember the tide charts. Over.")
    assert ua.decide(7000, "silence", 6) == "Over."
    ua.tl.add(2000, "cue", "tick")
    assert ua.decide(8000, "silence", 6) is None  # the tick told him
    ua2 = UA.UserAgent(UA.ScriptedLLM(), "g")
    ua2.tl.add(9000, "heard", "Should I use the shared folder?")
    assert ua2.decide(11000, "event", 1).startswith("Yes")


def trace(ua, cues=(), brain=(), t_end=60000, drop=None, onset=None, asks=()):
    spans = [{"a": onset, "b": onset + 4000}] if onset else []
    tts = [{"t": onset - 500, "text": "Noted. The crew meets at the pier."}] if onset else []
    return {"t_end": t_end, "ua": ua, "cues": list(cues), "tones": [], "drop": drop or {}, "asks": list(asks), "spans": spans, "tts": tts, "badge": [],
            "agent": [], "done": [onset - 1500] if onset else [None], "waits": [], "env": None, "brain": list(brain)}


SCN = {"id": "t1", "replies": [{"text": "Noted. The crew meets at the pier.", "ttfb_s": 1, "run_s": 3}], "expect": {"turns_to_brain": 1}}


def u(t0, t1, text, closes=True):
    return {"t0": t0, "t1": t1, "text": text, "closes": closes, "missed_over": False, "played_over": closes}


def test_a_missed_over_is_a_slow_know_and_a_repeat():
    ua = [u(1000, 9000, "The crew meets at the pier on Thursday. Over.", closes=False), u(17000, 18000, "Over.")]
    s = RX.score_reactive(SCN, trace(ua, cues=[{"t": 19500, "kind": "tick"}], brain=[{"t": 19000, "heard": "The crew meets at the pier on Thursday."}], onset=24000))
    assert s["overs_said"] == 2 and s["repeated_overs"] == 1
    assert s["know_sent_ms"] == 19500 - 9000  # from his FIRST closing act, the one that was lost
    assert s["turns_sent"] == 1 and s["dup_turns"] == 0 and s["lost_word_share"] == 0.0
    assert s["cue_tick"] == 1 and s["cues_per_min"] == 1.0 and s["cue_noise"] == 0


def test_no_tick_and_no_reply_is_never_knowing():
    s = RX.score_reactive(SCN, trace([u(1000, 5000, "Something. Over.")]))
    assert s["never_knew"] == 1 and s["know_sent_ms"] is None and s["cues"] == 0


def test_the_reply_also_tells_him_when_no_tick_came():
    s = RX.score_reactive(SCN, trace([u(1000, 5000, "Something. Over.")], brain=[{"t": 6000, "heard": "Something."}], onset=12000))
    assert s["know_sent_ms"] == 7000 and s["never_knew"] == 0


def test_impatience_after_the_tick_is_counted():
    ua = [u(1000, 5000, "Look this up. Over."), u(14000, 15000, "Hello? Are you there?", closes=False)]
    s = RX.score_reactive(SCN, trace(ua, cues=[{"t": 6000, "kind": "tick"}], brain=[{"t": 6000, "heard": "Look this up."}, {"t": 16000, "heard": "Hello are you there"}], onset=30000))
    assert s["spoke_while_pending"] == 1 and s["dup_turns"] == 1 and s["know_sent_ms"] == 1000


def test_words_into_a_dead_line():
    ua = [u(1000, 13000, "One two three four five six seven eight nine ten eleven twelve", closes=False)]
    drop = {"t_drop": 5000, "t_restore": 12000, "t_cue_lost": 7100, "t_cue_back": 13800, "t_back": 13800}
    s = RX.score_reactive(SCN, trace(ua, drop=drop, cues=[{"t": 7100, "kind": "line_lost"}, {"t": 13800, "kind": "line_back"}], brain=[{"t": 20000, "heard": "One two three"}]))
    assert s["dead_ms"] == 8800 and s["cue_lost_ms"] == 2100 and s["cue_back_ms"] == 1800
    assert s["dead_words"] == 8  # words 4–11 fall between the drop and the return
    assert s["lost_word_share"] == 0.75
    assert s["cue_lost"] == 1 and s["cue_back"] == 1


def test_cue_noise_flag_over_two_a_minute():
    cues = [{"t": 1000 * i, "kind": "tick"} for i in range(1, 4)]
    s = RX.score_reactive(SCN, trace([u(500, 900, "Hi. Over.")], cues=cues, t_end=30000))
    assert s["cues_per_min"] == 3.0 and s["cue_noise"] == 1  # three in a (floored) minute
    s2 = RX.score_reactive(SCN, trace([u(500, 900, "Hi. Over.")], cues=cues[:2], t_end=30000))
    assert s2["cue_noise"] == 0


def test_yes_is_a_closing_answer():
    assert RX.ua_closing({"text": "Yes, please."}) and RX.ua_closing({"text": "Sure, go ahead."}) and RX.ua_closing({"text": "Please, over."})
    assert not RX.ua_closing({"text": "Hello? Are you there?"})


def test_aggregate_and_table():
    sc = RX.score_reactive(SCN, trace([u(1000, 5000, "Hi. Over.")], cues=[{"t": 6000, "kind": "tick"}], brain=[{"t": 6000, "heard": "Hi"}], onset=9000))
    agg = {("t1", "classic"): RX.r_aggregate([sc, sc]), ("t1", "new"): RX.r_aggregate([sc])}
    assert agg[("t1", "classic")]["n"] == 2 and agg[("t1", "classic")]["cue_tick"] == 2 and agg[("t1", "classic")]["know_sent_ms"] == 1000
    t = RX.r_table(agg, [{"id": "t1"}])
    assert t.startswith("| case |") and "t1 | 1000 / 1000" in t


def test_the_scenarios_in_git_are_invented_and_whole():
    files = sorted(glob.glob(os.path.join(SCN_DIR, "*.json")))
    assert len(files) >= 4
    ids = set()
    for f in files:
        s = json.load(open(f))
        assert s["schema"] == "duplex-reactive/1" and s["synthetic"] is True
        assert s["id"] not in ids
        ids.add(s["id"])
        assert s["goal"] and s["opening"]["segments"] and s["replies"] and s["expect"]["turns_to_brain"] >= 1
        for r in s["replies"] + s.get("spare", []):
            assert r["text"] and r["ttfb_s"] >= 0 and r["run_s"] >= r["ttfb_s"]
    assert {"u1-missed-over", "u2-line-drop", "u3-long-wait", "u4-yesno"} <= ids


def _env_tone(hz, ms, gain, rate=16000):
    """lib/tone.ts: a 12 ms attack to `gain`, then an exponential fall to 0.0001 — a tick is mostly attack"""
    import math
    from array import array
    n, att = int(rate * ms / 1000), int(rate * 0.012)
    out = array("h")
    for i in range(n):
        g = gain * (i / att) if i < att else gain * math.exp(math.log(0.0001 / gain) * (i - att) / max(1, n - att))
        out.append(int(32767 * g * math.sin(2 * math.pi * hz * i / rate)))
    return out


def test_the_page_cues_are_found_on_the_cue_bus():
    from array import array
    q = array("h", [0]) * 8000
    rec = q + _env_tone(1100, 60, 0.04) + q + _env_tone(784, 150, 0.05) + _env_tone(523, 150, 0.05) + q
    assert [hz for _, hz in UA.tone_spans(rec, 16000)] == [1100.0, 784.0, 523.0]
    assert UA.tone_spans(q * 3, 16000) == []


def test_a_silence_is_counted_from_where_he_stopped_speaking():
    ua = UA.UserAgent(Fake([]), "g")
    ua.tl.add(1000, "you", "A long dictation. Over.")
    ua.spoke_end = 16000  # he talked for 15 s
    assert ua.due(17000) is None and ua.due(20000) is None
    assert ua.due(21200) == "silence"
