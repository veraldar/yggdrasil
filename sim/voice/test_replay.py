"""pytest for the replay arm's pieces (no stack, no speech): the extractor on an INVENTED corpus and the scores on invented traces.
    cd sim/voice && python3 -m pytest -q test_replay.py
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import replay_extract as rx  # noqa: E402
import replay_score as rs  # noqa: E402

T0 = 1_800_000_000_000
ISO = lambda ms: __import__("datetime").datetime.fromtimestamp(ms / 1000, __import__("datetime").timezone.utc).isoformat()


def write_log(path, room, rows):
    with open(path, "w") as f:
        f.write("VAAPI is supported.\n")  # a non-JSON line, as the real log has
        for t, m in rows:
            f.write(json.dumps({"message": m, "room": room, "timestamp": ISO(t)}) + "\n")


def write_session(d, sid, msgs):
    ms = []
    for role, mid, parent, t, done, text, voice in msgs:
        info = {"id": mid, "role": role, "time": {"created": t}}
        if done:
            info["time"].update(completed=done, first_delta=3000)
        if voice:
            info["modality"] = "voice"
        if parent:
            info["parentID"] = parent
        ms.append({"info": info, "parts": [{"type": "text", "text": text}]})
    json.dump({"info": {"id": sid}, "messages": ms}, open(os.path.join(d, sid + ".json"), "w"))


LONG = "The harbour survey is finished. The northern pier needs a new railing. The southern pier is fine. The ferry runs as usual. Anything else?"


def corpus(tmp_path):
    sid = "ses_abcdef0123456789"
    log = str(tmp_path / "agent.log")
    rows = [(T0 + 1000, "turn_state → open (words=0 speaking=True)"), (T0 + 21000, "keyword commit (over)"), (T0 + 21050, "turn → opencode (mode=free)"),
            (T0 + 60000, "heard over a playing reply, not a keyword — dropped: 'Okay.'"),
            (T0 + 64000, "heard over a playing reply, not a keyword — dropped: '嗯。'"),
            (T0 + 67000, "voice command (stop) from 'Stop.'"),
            (T0 + 70000, "voice command (switch → hub, home=False, reachable=True) from 'Switch to the hub.'")]
    write_log(log, sid, rows)
    d = tmp_path / "sess"
    d.mkdir()
    write_session(str(d), sid, [
        ("user", "msg_u1", None, T0 + 21000, 0, " ".join(["Please summarise the harbour survey for me."]*1 + ["I need to know about both piers and the ferry, and what it will cost."]*2 + ["Be brief about all of it, and give me the dates."]), True),
        ("assistant", "msg_a1", "msg_u1", T0 + 21100, T0 + 51100, LONG, False)])
    ev = rx.load_agent_events(log)
    ses = rx.load_sessions(str(d))
    return rx.Corpus(ev, ses, [], 420, 40)


def test_helpers():
    assert rx.clean_spoken("[calm] See **this** [link](http://x.y) `code`.") == "See this link code."
    assert rx.trim_reply("One. Two two. Three three three.", 14) == "One. Two two."
    long1 = "This is one very long sentence, with a first clause that is fine, and a second clause that runs on and on without any end in sight at all."
    assert rx.trim_reply(long1, 70) == "This is one very long sentence, with a first clause that is fine."
    segs = rx.split_segments("One two three four. Five six seven eight. Nine ten.", open_to_commit_s=20.0)
    assert [s["gap_s"] for s in segs][0] == 0 and 0.3 <= segs[1]["gap_s"] <= 6.0 and len(segs) == 3
    assert rx.split_segments("Just one thing", None)[0]["gap_s"] == 0.0
    assert rx.say_step("Hi there.", over=True)["segments"][0]["text"] == "Hi there."


def test_reader_and_cases(tmp_path):
    c = corpus(tmp_path)
    assert {k for _, k, _ in c.ev["ses_abcdef0123456789"]} >= {"open", "commit", "turn", "dropped", "stop", "switch"}
    assert c.open_to_commit("ses_abcdef0123456789", T0 + 21000) == 20.0  # open at +1 s, commit at +21 s
    cases = {x["id"]: x for x in c.build()}
    assert {"c02-backchannels", "c04-junk-cjk", "c06-stop", "c07-switch", "c01-dictation"} <= set(cases)
    bc = cases["c02-backchannels"]
    assert bc["steps"][1]["tag"] == "backchannel" and bc["steps"][1]["anchor"]["on"] == "reply_onset"
    assert bc["replies"][0]["run_s_real"] == 30.0 and bc["replies"][0]["ttfb_s"] == 3.0
    sw = cases["c07-switch"]
    assert "lab" in sw["steps"][0]["segments"][0]["text"].lower() and sw["on_main"]  # the rig's second root is the lab; a MAIN command


def test_sample_case_is_schema_valid():
    s = json.load(open(os.path.join(HERE, "scenarios", "replay-sample.json")))
    assert s["schema"] == rx.SCHEMA and s["source"]["session"] == "synthetic" and s["replies"] and s["steps"]


# ── scores ────────────────────────────────────────────────────────────────────────────────────────────────────────
CASE = {"id": "x", "replies": [{"text": "The harbour survey is finished. The northern pier needs a railing."}, {"text": "Understood. I will book it."}],
        "expect": {"turns_to_brain": 2, "reply_plays_out": True}}


def trace(**kw):
    t = {"t_end": 100_000, "steps": [], "spans": [], "tts": [], "badge": [], "agent": [], "brain": [], "done": [None, None], "waits": []}
    t.update(kw)
    return t


def test_over_to_sound_and_early_start():
    steps = [{"do": "say", "tag": "owner", "t0": 1000, "t1": 5000, "closes": True, "content": True, "segments": [{"text": "Please summarise the survey. Over."}]}]
    late = trace(steps=steps, tts=[{"t": 20_000, "text": "The harbour survey is finished."}], spans=[{"a": 21_000, "b": 24_000}])
    early = trace(steps=steps, tts=[{"t": 8_000, "text": "The harbour survey is finished."}], spans=[{"a": 9_000, "b": 12_000}])
    assert rs.score(CASE, late)["over_to_sound_ms"] == 16_000
    assert rs.score(CASE, early)["over_to_sound_ms"] == 4_000  # a broken early start would show 16 s here
    assert rs.score(CASE, trace(steps=steps))["over_to_sound_ms"] is None  # never heard


def test_talkover_silence_and_never():
    steps = [{"do": "say", "tag": "talkover", "t0": 10_000, "t1": 12_000, "content": False}]
    ducked = trace(steps=steps, spans=[{"a": 5_000, "b": 10_500}, {"a": 30_000, "b": 33_000}])
    assert rs.score(CASE, ducked)["talkover_to_silence_ms"] == 500
    stubborn = trace(steps=steps, spans=[{"a": 5_000, "b": 99_900}])
    s = rs.score(CASE, stubborn)
    assert s["talkover_to_silence_ms"] is None and s["never_silenced"]


def test_wer_and_turns():
    steps = [{"do": "say", "tag": "owner", "t0": 0, "t1": 1, "closes": True, "content": True, "segments": [{"text": "Book the railing repair for Tuesday. Over."}]}]
    ok = rs.score(CASE, trace(steps=steps, brain=[{"t": 1, "heard": "Book the railing repair for Tuesday."}]))
    lost = rs.score(CASE, trace(steps=steps, brain=[{"t": 1, "heard": "Book the repair."}]))
    assert ok["wer"] == 0.0 and lost["wer"] >= 0.4 and ok["turns_sent"] == 1
    assert rs.score(CASE, trace(agent=[(5, "voice command (stop) from 'Stop.'")]))["commands"] == 1


def test_held_and_unspoken():
    # the brain finished reply 0 at 10 s; his turn closed at 11 s; the voice got it at 20 s → waited 9 s = held
    held = trace(done=[10_000, None], agent=[(11_000, "turn_state → closed (words=0)")], tts=[{"t": 20_000, "text": "The harbour survey is finished."}])
    assert rs.score(CASE, held)["held"] == 1
    # an early start: the voice had it before the run was done → not held
    early = trace(done=[30_000, None], agent=[(11_000, "keyword commit (over)")], tts=[{"t": 15_000, "text": "The harbour survey is finished."}])
    assert rs.score(CASE, early)["held"] == 0
    # his turn was still open when it landed: the wait counts from the close, not from the finish
    open_ = trace(done=[10_000, None], agent=[(40_000, "turn_state → closed (words=0)")], tts=[{"t": 41_000, "text": "The harbour survey is finished."}])
    assert rs.score(CASE, open_)["held"] == 0
    assert rs.score(CASE, trace(done=[10_000, None]))["unspoken"] == 1


def test_junk_paused_open_and_sentences():
    steps = [{"do": "say", "tag": "junk", "t0": 10_000, "t1": 11_000, "content": False, "segments": [{"text": "The."}]}]
    paused = trace(steps=steps, badge=[{"t": 12_000, "paused": True, "turn": "open"}], brain=[{"t": 1, "heard": "The."}])
    s = rs.score(CASE, paused)
    assert s["junk_paused"] == 1 and s["junk_sent"] == 1 and s["open_at_end"] == 1
    calm = trace(steps=steps, badge=[{"t": 12_000, "paused": False, "turn": "closed"}])
    assert rs.score(CASE, calm)["junk_paused"] == 0
    tts = [{"t": 1000, "text": "The harbour survey is finished."}, {"t": 2000, "text": "The northern pier needs a railing."}, {"t": 3000, "text": "The northern pier needs a railing."}]
    s = rs.score(CASE, trace(done=[500, None], tts=tts))
    assert s["sent_repeated"] == 1 and s["sent_lost"] == 0
    s = rs.score(CASE, trace(done=[500, None], tts=tts[:1]))
    assert s["sent_lost"] == 1


def test_aggregate_and_table():
    a = rs.aggregate([{"over_to_sound_ms": 1000, "held": 1}, {"over_to_sound_ms": 3000, "held": 0}, {"over_to_sound_ms": None, "held": 0}])
    assert a["over_to_sound_ms"] == 2000 and a["held"] == 1 and a["n"] == 3 and a["over_to_sound_ms_n"] == 2
    t = rs.table({("x", "classic"): a, ("x", "new"): a}, [{"id": "x"}])
    assert "| x |" in t and "2000 / 2000" in t


def test_two_replies_that_open_alike_are_told_apart():
    case = {"replies": [{"text": "Understood: the harbour survey is closed, nothing is left to check."}, {"text": "Understood. I will go on with that instead."}]}
    tts = [{"t": 1, "text": "Understood: the harbour survey is closed, nothing is left to check."}, {"t": 9, "text": "Understood."}, {"t": 10, "text": "I will go on with that instead."}]
    assert rs.tts_assign(case, tts) == [0, 1]
    assert rs.tts_assign(case, tts[:1]) == [0, None]  # the second never reached the voice


def test_squeeze_silence_cuts_long_quiet_only():
    from array import array
    rate = 1000
    loud = array("h", [5000] * 300)
    quiet_long = array("h", [0] * 10_000)  # 10 s
    quiet_short = array("h", [0] * 1_000)  # 1 s
    a = loud + quiet_long + loud + quiet_short + loud
    r = array("h", [0] * len(a))
    sa, sr = rs.squeeze_silence(a, r, rate)
    assert len(sa) == len(sr) and len(sa) < len(a) - 8_000 and len(sa) > 300 * 3 + 1_000  # the 10 s became ~1 s, the 1 s stayed


def test_level_drop_duck_and_stop():
    env = [1000.0] * 60 + [400.0] * 30 + [1000.0] * 30  # 6 s loud, a 3 s duck to 40 %, loud again (0.1 s hops)
    assert rs.level_drop(env, 60) == 0  # the duck is on at once
    assert rs.level_drop(env, 55) == 500
    stop = [1000.0] * 60 + [0.0] * 60
    assert rs.level_drop(stop, 70) == 0
    assert rs.level_drop([1000.0] * 120, 60) is None  # nothing changed
    assert rs.level_drop([0.0] * 120, 60) == "not-playing"


def test_held_ignores_the_queue_behind_an_earlier_reply():
    case = {"replies": [{"text": "The harbour survey is finished and the pier is fine."}, {"text": "Understood, I will book the railing repair for Tuesday morning."}]}
    spans = [{"a": 2_000, "b": 30_000}]  # reply 0 is said until 30 s
    tts = [{"t": 1_500, "text": "The harbour survey is finished and the pier is fine."}, {"t": 31_000, "text": "Understood, I will book the railing repair for Tuesday morning."}]
    tr = trace(done=[1_000, 10_000], tts=tts, spans=spans, agent=[(5_000, "keyword commit (over)")])
    s = rs.score(case | {"expect": {}}, tr)
    assert s["held"] == 0 and s["reply_waits_s"][1] == 1.0  # it waited 1 s after the other finished, not 21 s


def test_assign_fallback_for_a_reply_whose_opening_was_said_in_an_earlier_unit():
    case = {"replies": [{"text": "Alpha one two three four five. Bravo six seven eight."}, {"text": "Understood the plan completely and fully. Carry on with the plan today."}]}
    tts = [{"t": 1, "text": "Alpha one two three four five."}, {"t": 5, "text": "the plan completely and fully."}]
    assert rs.tts_assign(case, tts) == [0, 1]


def _three(tts_order, done=(1, 1, 1)):
    """an invented trace of the report case: which replies the voice was asked to say, in which order"""
    case = json.load(open(os.path.join(HERE, "scenarios", "extra", "s01-report-lands.json")))
    tts, spans, t = [], [], T0
    for k in tts_order:
        t += 6000
        tts.append({"t": t, "text": case["replies"][k]["text"]})
        spans.append({"a": t + 500, "b": t + 4500})
    tr = {"t_end": t + 9000, "steps": [], "spans": spans, "tts": tts, "badge": [], "agent": [], "brain": [],
          "done": [T0 + 100 if d else None for d in done], "waits": [], "env": None}
    return case, tr, rs.score(case, tr)


def test_report_case_order_does_not_matter():
    for order in ([0, 1, 2], [0, 2, 1]):  # the report's reply before or after the answer: both are all said
        _, _, sc = _three(order)
        assert sc["unspoken"] == 0 and sc["unspoken_by_reply"] == [0, 0, 0] and sc["said_share"] == [1.0, 1.0, 1.0], (order, sc)


def test_report_case_counts_each_lost_reply():
    for lost in (0, 1, 2):
        _, _, sc = _three([k for k in (0, 2, 1) if k != lost])
        assert sc["unspoken"] == 1 and sc["unspoken_by_reply"] == [int(k == lost) for k in range(3)], (lost, sc)
        assert sc["said_share"][lost] == 0.0
    _, _, sc = _three([0, 1], done=(1, 1, 0))  # the brain never finished the report's reply: missing, not "unspoken"
    assert sc["unspoken"] == 0 and sc["replies_missing"] == 1 and sc["unspoken_by_reply"][2] is None


def test_report_reply_is_not_in_the_voice_queue(tmp_path, monkeypatch):
    import importlib
    q = tmp_path / "q.json"
    q.write_text(json.dumps({"q": [{"text": "first"}, {"text": "second"}], "report": {"text": "news"}}))
    monkeypatch.setenv("MOCK_REPLAY_Q", str(q))
    up = importlib.import_module("rs_upstream")
    monkeypatch.setattr(up, "REPLAY_Q", str(q))
    monkeypatch.setattr(up, "note", lambda rec: None)
    r = up.plan({"messages": [{"role": "user", "content": "SESSION Lighthouse crew: [rig-report] The lamp work is done."}]})
    assert r["text"] == "news"
    assert up.replay_pop()["text"] == "first" and up.replay_report()["text"] == "news"  # a pop keeps the report


def test_a_kept_report_is_not_unspoken():
    case = json.load(open(os.path.join(HERE, "scenarios", "extra", "s01-report-lands.json")))
    line = "1 older reply skipped — say 'catch up' to hear all"

    def run(said, catch_up=False):
        tts, spans, steps, t = [], [], [], T0
        for what in said:
            t += 6000
            if what == "catch":
                steps.append({"do": "say", "tag": "catchup", "t0": t, "t1": t + 800})
                continue
            tts.append({"t": t, "text": line if what == "count" else case["replies"][what]["text"]})
            spans.append({"a": t + 500, "b": t + 4500})
        tr = {"t_end": t + 9000, "steps": steps, "spans": spans, "tts": tts, "badge": [], "agent": [], "brain": [], "done": [T0 + 5900, T0 + 11900, T0 + 12000], "waits": [], "env": None}
        return rs.score(case, tr)

    sc = run([0, 1, "count", "catch", 2])
    assert sc["reply_status"] == ["said", "said", "kept"] and sc["unspoken"] == 0 and sc["held"] == 0 and sc["count_lines"] == 1
    assert run([0, 1, "count", "catch"])["reply_status"][2] == "counted-only"
    assert run([0, 1, "catch", 2])["reply_status"][2] == "kept-silent"
    lost = run([0, 1, "catch"])
    assert lost["reply_status"][2] == "unspoken" and lost["unspoken"] == 1 and lost["unspoken_by_reply"] == [0, 0, 1]


def test_a_reply_cut_off_in_the_speaker_is_not_said():
    """12-25 shakeout: the report was asked of the voice, sounded 0.3 s and was cut by the next early reply — asked is not heard"""
    case = json.load(open(os.path.join(HERE, "scenarios", "extra", "s01-report-lands.json")))
    tts = [{"t": T0 + 6000 * (i + 1), "text": case["replies"][k]["text"]} for i, k in enumerate((0, 2, 1))]
    tr = {"t_end": T0 + 60000, "steps": [{"do": "say", "tag": "catchup", "t0": T0 + 30000, "t1": T0 + 31000}], "spans": [], "tts": tts, "badge": [],
          "agent": [], "brain": [], "done": [T0 + 100] * 3, "waits": [], "env": None,
          "heard": [{"a": T0 + 7000, "text": "The harbor survey is finished."}, {"a": T0 + 13000, "text": ""},
                    {"a": T0 + 19000, "text": "Understood. I will book the railing repair for Tuesday morning."}]}
    sc = rs.score(case, tr)
    assert sc["reply_status"] == ["cut", "said", "unspoken"] and sc["unspoken"] == 1 and sc["heard_share"] == [0.25, 1.0, 0.0], sc
    tr["heard"].append({"a": T0 + 33000, "text": "News from the lighthouse crew. The new lamp is fitted and burning."})
    assert rs.score(case, tr)["reply_status"][2] == "kept-silent"  # "catch up" reached it, nothing had counted it
    assert rs.heard_sentences(["The new lamp is fitted and burning."], [{"a": 1, "text": "the railing and the pier is new"}]) == [[]]


def _ruled(heard, over=None, name="s03-report-playing", catch=50000):
    """an invented transcript of the speaker → the report rule's verdict. heard = [(ms, text)]; over = (t0, t1) of a talk-over"""
    case = json.load(open(os.path.join(HERE, "scenarios", "extra", name + ".json")))
    steps = [{"do": "say", "tag": "owner", "t0": T0, "t1": T0 + 3000}, {"do": "say", "tag": "catchup", "t0": T0 + catch, "t1": T0 + catch + 900}]
    if over:
        steps.insert(1, {"do": "say", "tag": "talkover", "t0": T0 + over[0], "t1": T0 + over[1]})
    tts = [{"t": T0 + t - 500, "text": x} for t, x in heard]
    tr = {"t_end": T0 + 90000, "steps": steps, "spans": [], "tts": tts, "badge": [], "agent": [], "brain": [], "done": [T0 + 2000] * len(case["replies"]),
          "waits": [], "env": None, "heard": [{"a": T0 + t, "b": T0 + t + 4000, "text": x} for t, x in heard]}
    sc = rs.score(case, tr)
    return sc["report_rule"], sc["talked_over_report"]


ANSWER = "The tide gate is closed. The harbour master shut it at noon."
REPORT = "News from the lighthouse crew. The new lamp is fitted and burning. The cracked glass has been replaced as well. The keeper will look at it again on Friday. The stairs were swept and the rail is painted. A spare bulb sits in the cupboard by the door. Nobody needs to climb up there before spring."
COUNTED = "1 older reply skipped. Say catch up to hear all."


def test_report_rule_not_talked_over():
    assert _ruled([(5000, REPORT), (12000, ANSWER)]) == ("pass", False)
    assert _ruled([(5000, REPORT + " " + ANSWER)]) == ("pass", False)  # one stretch of sound: the order inside it still counts
    assert _ruled([(5000, ANSWER + " " + REPORT)])[0].startswith("red: the answer did not wait")
    assert _ruled([(5000, "News from the lighthouse crew."), (9000, ANSWER)])[0] == "red: cut: 1 of 7 sentences played"
    assert _ruled([(5000, "News from the lighthouse crew."), (9000, ANSWER), (15000, COUNTED), (52000, REPORT)])[0].endswith("(catch up read it later)")
    assert _ruled([(5000, ANSWER)])[0] == "red: neither said nor kept (unspoken)"
    assert _ruled([(5000, ANSWER), (12000, COUNTED), (52000, REPORT)]) == ("pass", False)  # never started, counted, catch up read it


def test_report_rule_talked_over():
    good = [(5000, "News from the lighthouse crew."), (12000, ANSWER), (18000, COUNTED), (52000, REPORT)]
    assert _ruled(good, over=(6000, 9000)) == ("pass", True)
    assert _ruled([x for x in good if x[1] != COUNTED], over=(6000, 9000))[0] == "red: not kept: kept-silent"
    assert _ruled(good[:2] + [(52000, REPORT)] + [(18000, COUNTED), (22000, COUNTED)], over=(6000, 9000))[0] == "red: counted aloud 2 times"
    assert _ruled(good[:3], over=(6000, 9000))[0] == "red: not kept: cut"  # it started, was counted, and catch up never read it
    assert _ruled([(12000, ANSWER), (18000, COUNTED)])[0] == "red: neither said nor kept (counted-only)"
    assert _ruled([(5000, ANSWER), (12000, REPORT)], over=(13000, 15000))[0] == "red: the answer did not wait for the report to end"


def test_report_rule_talked_over_but_it_played_whole():
    """the lead's correction (12-25): a report he talked over that resumes and plays to its end, then the answer, is a pass —
    classic by design, and "new" whenever the answer is slower than the report's rest; so is one his words only brushed at its end"""
    head, tail = "News from the lighthouse crew. The new lamp is fitted and burning.", "The cracked glass has been replaced as well. The keeper will look at it again on Friday. The stairs were swept and the rail is painted. A spare bulb sits in the cupboard by the door. Nobody needs to climb up there before spring."
    assert _ruled([(5000, head), (12000, tail), (20000, ANSWER)], over=(6000, 9000)) == ("pass", True)  # paused for his words, resumed
    assert _ruled([(5000, REPORT), (12000, ANSWER)], over=(8800, 11000)) == ("pass", True)  # his words touch its end only
    assert _ruled([(5000, REPORT), (12000, ANSWER), (18000, COUNTED)], over=(6000, 9000))[0] == "red: said twice: read whole and counted as well"
    assert _ruled([(5000, REPORT), (12000, ANSWER), (52000, REPORT)], over=(6000, 9000))[0] == "red: said twice: read whole and read again"


def test_a_sentence_cut_before_its_end_is_not_heard():
    """12-25 s03 tuning: the early answer took the deck two words before the report's end — most of the sentence had been heard"""
    cut = [{"a": 1, "text": "The keeper will look at it again. The tide gate is closed."}]
    assert rs.heard_sentences(["The keeper will look at it again on Friday.", "The tide gate is closed."], cut) == [[], [1]]
    assert rs.heard_sentences(["The keeper will look at it again on Friday."], [{"a": 1, "text": "the keeper will look at it again on Friday"}]) == [[1]]


def test_a_report_cut_in_its_first_sentence_still_counts_as_playing():
    """12-25 s03 tuning, a real play's times: the report sounded 1 s, the answer's first unit was asked for, the report was gone"""
    case = json.load(open(os.path.join(HERE, "scenarios", "extra", "s03-report-playing.json")))
    report, answer = case["replies"][1]["text"], case["replies"][0]["text"]
    tr = {"tts": [{"t": T0 + 2551, "text": report}, {"t": T0 + 14061, "text": "The tide gate is closed."}],
          "spans": [{"a": T0 + 13005, "b": T0 + 13986}, {"a": T0 + 15607, "b": T0 + 16887}], "brain": [{"t": T0 + 6533, "heard": "x"}], "done": [T0 + 17537, T0 + 2516],
          "steps": [{"do": "say", "tag": "owner", "t0": T0 + 500, "t1": T0 + 5200}],
          "heard": [{"a": T0 + 12949, "b": T0 + 14000, "text": "news from the lighthouse"}, {"a": T0 + 15549, "b": T0 + 21000, "text": answer}]}
    assert rs.answer_during_report(case, tr, "new") == (True, 1056)
    assert rs.answer_during_report(case, tr, "classic") == (False, 4532)  # classic waits for the whole answer: it came after
    st = rs.reply_status(case, tr, rs.tts_assign(case, tr["tts"]))
    assert rs.report_rule(case, tr, st)["verdict"] == "red: neither said nor kept (it was cut before one whole sentence)"


def _two_replies(heard, brain, talkover=True):
    """the second reply's first sentence is also the first reply's first word — an invented pair of that shape"""
    case = {"replies": [{"text": "Understood: the second ferry is cancelled and the harbour office has the answer."},
                        {"text": "Understood. I will go on with that instead."}],
            "steps": [{"tag": "talkover", "anchor": {"on": "reply_onset", "reply": 0, "dt_s": 3.0}}] if talkover else []}
    steps = [{"do": "say", "tag": "owner", "content": True, "t0": T0, "t1": T0 + 3000}]
    if talkover:
        steps.append({"do": "say", "tag": "talkover", "content": True, "t0": T0 + 9000, "t1": T0 + 12000})
    tts = [{"t": T0 + 4000, "text": case["replies"][0]["text"]}, {"t": T0 + 15000, "text": "Understood."}]
    tr = {"t_end": T0 + 30000, "steps": steps, "spans": [{"a": T0 + 5000, "b": T0 + 8500}], "tts": tts, "badge": [], "agent": [],
          "brain": [{"t": T0 + b, "heard": "x"} for b in brain], "done": [T0 + 4500, T0 + 16000], "waits": [], "env": None,
          "heard": [{"a": T0 + a, "b": T0 + b, "text": x} for a, b, x in heard]}
    return rs.score(case, tr)


def test_a_cut_reply_is_not_taken_for_the_next_one_that_opens_the_same():
    """12-25, case c05: "Understood." opens both replies — the cut first one must not count as the second, nor as said twice"""
    cut = (5000, 8500, "Understood, the second ferry is")
    lost = _two_replies([cut], [3500, 13000])
    assert lost["reply_status"][1] == "unspoken" and lost["heard_max_times"][1] == 0
    good = _two_replies([cut, (16000, 19000, "Understood. I will go on with that instead.")], [3500, 13000])
    assert good["reply_status"][1] == "said" and good["heard_max_times"][1] == 1
    twice = _two_replies([cut, (16000, 19000, "Understood. I will go on with that instead."), (22000, 25000, "I will go on with that instead.")], [3500, 13000])
    assert twice["heard_max_times"][1] == 2


def test_the_reply_he_talked_over_is_cut_not_unspoken():
    """its rest is dropped on purpose: he heard it begin. One that never sounded stays unspoken"""
    heard = [(5000, 8500, "Understood, the second ferry is"), (16000, 19000, "Understood. I will go on with that instead.")]
    assert _two_replies(heard, [3500, 13000])["reply_status"] == ["cut", "said"]
    assert _two_replies(heard, [3500, 13000])["unspoken"] == 0
    assert _two_replies(heard, [3500, 13000], talkover=False)["reply_status"][0] == "unspoken"


def test_the_play_does_not_end_while_a_sentence_is_still_being_synthesised():
    """12-25, final pass: at load 22 the third sentence's first audio took 4.7 s; the recording was taken before it played — a false "cut\""""
    sn = {"playing": False, "now": T0 + 60000, "reply": [{"a": T0 + 49000, "b": T0 + 55600}], "tts": [{"t": T0 + 53700, "text": "x", "status": None}]}
    assert not rs.still(sn, T0, 4000)  # asked of the voice, nothing back yet
    sn["tts"][0].update(status=200, tHead=T0 + 58400)
    assert not rs.still(sn, T0, 4000)  # the audio has only just started to arrive
    assert rs.still(dict(sn, now=T0 + 63000), T0, 4000)
    assert not rs.still(dict(sn, now=T0 + 63000, playing=True), T0, 4000)
    lost = dict(sn, now=T0 + 120000, tts=[{"t": T0 + 53700, "text": "x", "status": None}])
    assert rs.still(lost, T0, 4000)  # a request that never answers does not hold the play for ever


def test_a_play_is_judged_by_what_the_rig_felt_not_by_the_load():
    """12-25, the lead: several sessions build today, the load says nothing — CPU pressure of the rig's own units does; a slow TTS answer is played again once"""
    before = {"page": 1_000_000, "agent": 2_000_000, "app": 0}
    after = {"page": 6_000_000, "agent": 2_900_000, "app": 100_000}
    assert rs.pressure_pct(before, after, 100) == {"page": 5.0, "agent": 0.9, "app": 0.1}
    assert rs.pressure_pct(before, dict(after, app=None), 100)["app"] is None
    ok = {"rig_invalid": 0}
    rs.play_checks(ok, {"page": 5.0, "agent": 0.9, "app": 0.1}, [], False)
    assert not ok["rig_invalid"] and "rig_notes" not in ok
    for p in ({"page": 5.1, "agent": 0.0, "app": 0.0}, {"page": 0.0, "agent": None, "app": 0.0}, {}):
        sc = {"rig_invalid": 0}
        rs.play_checks(sc, p, [], True)
        assert sc["rig_invalid"] and "pressure" in sc["rig_notes"]
    now = T0 + 20000
    tts = [{"t": T0, "tHead": T0 + 900, "status": 200}, {"t": T0 + 2000, "tHead": T0 + 7600, "status": 200}, {"t": T0 + 14000, "status": None}, {"t": T0 + 19000, "status": None}]
    assert rs.slow_tts(tts, now) == [5600, 6000]
    first, again = {"rig_invalid": 0}, {"rig_invalid": 0}
    fine = {"page": 0.0, "agent": 0.0, "app": 0.0}
    rs.play_checks(first, fine, [5600], False)
    rs.play_checks(again, fine, [5600], True)  # already played again for it: kept, and marked
    assert first["rig_invalid"] and not again["rig_invalid"] and again["rig_notes"]["tts-slow"] == [5600]


def test_a_reply_does_not_start_with_the_sound_already_playing_when_it_was_asked():
    """12-25 s01: the report was still sounding when the answer was asked of the voice — its start was taken for the answer's (over→sound 1.5 s instead of 4.3)"""
    case = {"replies": [{"text": "Understood."}]}
    tr = {"tts": [{"t": T0 + 20700, "text": "Understood."}], "spans": [{"a": T0 + 19200, "b": T0 + 20750}, {"a": T0 + 22000, "b": T0 + 22700}]}
    assert rs.reply_onset(case, tr, 0) == T0 + 22000
    assert rs.reply_onset(case, dict(tr, spans=tr["spans"][:1]), 0) == T0 + 19200  # one unbroken stretch: all there is to go by


def test_s04_happened_only_if_the_second_message_landed_while_the_first_reply_was_loading():
    """12-25, the lead's s04: he sends message 2 before reply 1 has made a sound; its text lands while reply 1 is loading or just begun"""
    case = {"replies": [{"text": "One.", "ttfb_s": 2.0, "run_s": 2.5}, {"text": "Two.", "ttfb_s": 1.5, "run_s": 3.0}]}
    def tr(second_start, landed, sound):
        return {"steps": [{"do": "say", "t0": T0, "t1": T0 + 3000}, {"do": "say", "t0": T0 + second_start, "t1": T0 + second_start + 4000}],
                "brain": [{"t": T0 + 4000}] + ([{"t": T0 + landed}] if landed else []), "tts": [{"t": T0 + 7000, "text": "One."}] if sound else [],
                "spans": [{"a": T0 + sound, "b": T0 + sound + 3000}] if sound else []}
    assert rs.second_while_loading(case, tr(4500, 9800, 9000), "new")[0]
    assert rs.second_while_loading(case, tr(4500, 6200, 9000), "new")[0]  # still loading
    assert rs.second_while_loading(case, tr(4500, 9800, None), "new")[0]  # reply 1 never sounded: the product's doing, judged
    assert rs.second_while_loading(case, tr(4500, None, None), "new")[0]  # message 2 never sent: lost, judged
    assert not rs.second_while_loading(case, tr(9500, 14000, 9000), "new")[0]  # it sounded before he began message 2
    assert not rs.second_while_loading(case, tr(4500, 5000, 9000), "new")[0]  # nothing of reply 1 existed yet: that is s02
    assert not rs.second_while_loading(case, tr(4500, 14000, 9000), "new")[0]  # well into reply 1
    assert not rs.second_while_loading(case, tr(4500, 6200, 9000), "classic")[0] is False  # classic: the reply exists when the run ends


def test_a_number_the_recogniser_writes_as_digits_is_still_the_word():
    """12-25 s04's red arm: "at eight." came back as "at 8." and a whole sentence was scored unheard — a false "cut\""""
    assert rs.heard_sentences(["It opens on Saturday at eight."], [{"a": 1, "text": "It opens on Saturday at 8."}]) == [[1]]
    assert rs.heard_sentences(["It opens at 8."], [{"a": 1, "text": "it opens at eight"}]) == [[1]]


def test_s04_keeps_a_play_where_reply_1_barges_into_message_2():
    """12-25: he had begun message 2 before reply 1 made a sound and reply 1 then started over his words — the product's doing, judged, never thrown out"""
    case = {"replies": [{"text": "One.", "ttfb_s": 2.0, "run_s": 2.5}, {"text": "Two.", "ttfb_s": 1.5, "run_s": 3.0}]}
    tr = {"steps": [{"do": "say", "t0": T0, "t1": T0 + 3000}, {"do": "say", "t0": T0 + 7000, "t1": T0 + 11500}],
          "brain": [{"t": T0 + 4800}, {"t": T0 + 13300}], "tts": [{"t": T0 + 6900, "text": "One."}], "spans": [{"a": T0 + 10100, "b": T0 + 11400}]}
    ok, ms = rs.second_while_loading(case, tr, "new")
    assert ok and ms["sound_before_he_finished_ms"] == 1000
    assert not rs.second_while_loading(case, dict(tr, spans=[{"a": T0 + 7200, "b": T0 + 9000}]), "new")[0]  # it sounded before he began


def test_the_gate_holds_one_named_sentence_once(tmp_path):
    """s04: reply 1 must still be loading when message 2 opens his turn — its first sentence's speech is held back, once"""
    import speech_gate as gate
    hold = tmp_path / "hold.json"
    hold.write_text(json.dumps({"starts": "The bakery order", "s": 2.0}))
    body = lambda text: json.dumps({"input": text}).encode()
    assert gate.hold_for(str(hold), body("The flour arrived.")) == 0.0
    assert gate.hold_for(str(hold), body("The bakery order is ready.")) == 2.0
    assert gate.hold_for(str(hold), body("The bakery order is ready.")) == 0.0  # once
    assert gate.hold_for(None, body("x")) == 0.0 and gate.hold_for(str(tmp_path / "none.json"), b"not json") == 0.0


def test_a_sentence_split_by_a_pause_is_heard_in_the_joined_recording():
    """12-25 classic s04: a reply paused after "The Bakery Order" and resumed; the recogniser dropped the resumed "is ready" — scored "cut"
    though every word sounded. The recording with its silences removed, recognised whole, decides"""
    case = {"replies": [{"text": "The bakery order is ready. The flour arrived this morning."}]}
    tr = {"t_end": T0 + 30000, "steps": [], "spans": [{"a": T0 + 5000, "b": T0 + 9000}], "tts": [{"t": T0 + 4000, "text": case["replies"][0]["text"]}],
          "badge": [], "agent": [], "brain": [], "done": [T0 + 4500], "waits": [], "env": None,
          "heard": [{"a": T0 + 5000, "b": T0 + 5800, "text": "The Bakery Order"}, {"a": T0 + 8000, "b": T0 + 9000, "text": "The flour arrived this morning."}]}
    assert rs.score(case, tr)["reply_status"] == ["cut"]
    assert rs.score(case, dict(tr, joined="The bakery order is ready. The flour arrived this morning."))["reply_status"] == ["said"]
    assert rs.score(case, dict(tr, joined="The bakery order. The flour arrived this morning."))["reply_status"] == ["cut"]  # really gone


def test_gate_waits_are_read_from_the_page_log():
    diag = [{"t": T0 + 9000, "msg": "quiet gate: the reply starts 379 ms from now (0.4 s after your last sound)"},
            {"t": T0 + 12000, "msg": "quiet gate: the reply waited 2410 ms in all — you went on speaking"},
            {"t": T0 + 30000, "msg": "quiet gate: the reply waited 15000 ms in all — still a voice, it starts anyway"}]
    assert rs.gate_waits(diag) == [2410, 15000]


def test_r2_the_pause_is_timed_from_the_later_of_his_words_and_the_units_first_audio():
    """12-25 R2: the reply was between two units, silent, when the agent had his words; the next unit's audio came 2.3 s later and the page paused it that instant"""
    spans = [{"a": T0, "b": T0 + 4000}]
    assert rs.pause_from(T0 + 6000, T0 + 8300, [T0 + 8300], spans) == T0 + 8300  # silent: nothing to pause before the audio
    assert rs.pause_from(T0 + 2000, T0 + 4500, [T0 + 4400], spans) == T0 + 2000  # sounding when he was heard: the late pause stays late
    assert rs.pause_from(T0 + 6000, T0 + 8300, [], spans) == T0 + 6000  # no audio came: as before
    assert rs.pause_from(T0 + 6000, T0 + 8300, [T0 + 12000], spans) == T0 + 6000  # audio after the pause explains nothing


def test_the_longest_silence_inside_a_reply_and_what_it_waited_for():
    case = {"replies": [{"text": "The bakery order is ready. The flour arrived this morning."}, {"text": "Yes, the market stall is booked."}]}
    tr = {"tts": [{"t": T0, "head_ms": 800, "text": "The bakery order is ready."}, {"t": T0 + 8000, "head_ms": 4000, "text": "The flour arrived this morning."},
                  {"t": T0 + 20000, "head_ms": 900, "text": "Yes, the market stall is booked."}],
          "spans": [{"a": T0 + 900, "b": T0 + 3000}, {"a": T0 + 12100, "b": T0 + 14000}, {"a": T0 + 21000, "b": T0 + 23000}], "page": []}
    got = rs.inner_silences(case, tr)
    # reply 1: silent 3.0 → 12.1 s; the next unit was asked at 8.0 (5.0 s the text was not there), then 4.1 s for the voice. The gap between the replies is not one
    assert got[0] == {"ms": 9100, "text_ms": 5000, "voice_ms": 4100, "paused": False}
    assert got[1] == {"ms": 0, "text_ms": 0, "voice_ms": 0, "paused": False}
    paused = rs.inner_silences(case, dict(tr, page=["3s your words over the reply — it pauses until you say over", "12s turn closed (asked) — the paused reply goes on"]), t0=T0)
    assert paused[0]["paused"] and paused[0]["ms"] == 9100


def test_a_stall_inside_one_request_is_the_voice_unless_he_was_speaking():
    """12-26 first-piece: a reply starts with its first piece, so it can now wait for the next piece of the SAME request"""
    case = {"replies": [{"text": "The bakery order is ready. The flour arrived this morning."}]}
    tr = {"tts": [{"t": T0, "head_ms": 800, "text": case["replies"][0]["text"]}], "spans": [{"a": T0 + 900, "b": T0 + 3000}, {"a": T0 + 6000, "b": T0 + 8000}], "page": []}
    assert rs.inner_silences(case, tr)[0] == {"ms": 3000, "text_ms": 0, "voice_ms": 3000, "paused": False}
    spoke = dict(tr, steps=[{"do": "say", "t0": T0 + 3500, "t1": T0 + 5000}])
    assert rs.inner_silences(case, spoke)[0] == {"ms": 3000, "text_ms": 0, "voice_ms": 0, "paused": False}
