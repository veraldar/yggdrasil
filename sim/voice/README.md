# Voice rigs

`duplex-accept.py` drives hands-free duplex on the real stack (its docstring lists the arms); `replay_score.py` scores the replay.

## The number that decides whether "new" can be the default: silence inside a reply

In "new" a reply is said while it is still being written, so it can stop between two of its own parts: the next part's text is not
there yet, or its speech is not. `replay_score.inner_silences` measures, per reply, the longest silence between two stretches of
that reply's own sound in the **recording of the phone's speaker**, and splits it into `text_ms` (the next part not asked of the
voice yet), `voice_ms` (asked, not yet sounding) and `paused` (the page had the reply paused: not the voice's doing). A play's
number is its longest; report the median and the worst over counted plays.

**The plays:** case `c04-junk-cjk`, both modes, N = 8 counted each. It is one of the owner's real conversations, so it lives only in
`~/.cache/duplex-replay/cases-1224/` (public repo: never in git; made by `replay_extract.py`). Its shape: one message, then two
junk sounds, then a wait; the model starts writing after 12 s and writes a three-sentence reply (about 280 characters) until 40 s.

**Run** (one mode at a time; `CASES=~/.cache/duplex-replay/cases-1224`, `VSIM_BRAIN_BIN` = a built brain, `VSIM_CPU_WEIGHT=300`,
`VSIM_VOICE_DIR`/`VSIM_APP_DIR` = `branch/voice` and `branch` of a built worktree of the build under test):

    # new
    python3 sim/voice/duplex-accept.py --cases $CASES --only c04 --conv new --runs 8 --name dxnw --port 5100 --out OUT/new
    # classic (today's behaviour), from its own worktree
    VSIM_EARLY_SPEECH=0 python3 sim/voice/duplex-accept.py --cases $CASES --only c04 --conv classic --runs 8 --name dxcl --port 4700 --out OUT/classic

A play counts when every rig unit waited for a CPU at most 5 % of it (`score.rig_invalid` is 0). The "speech answered over 5 s"
rule throws out many "new" c04 plays even on a quiet box: the second part's speech request takes 4–6.6 s to answer. That wait is
what is being measured, so read those `voice_ms` values too and do not take them for a slow box.

**Measure** (also stored per play as `score.inner_silences`; this recomputes it from the stored trace):

    python3 - OUT/*/replay-results.json <<'EOF'
    import json, os, sys, statistics
    sys.path.insert(0, "sim/voice"); import replay_score as RS
    case = json.load(open(os.path.expanduser("~/.cache/duplex-replay/cases-1224/c04-junk-cjk.json")))
    by = {}
    for f in sys.argv[1:]:
        for r in json.load(open(f)):
            s, t = r.get("score"), r.get("trace")
            if r["case"] != case["id"] or not s or s.get("rig_invalid"):
                continue
            tr = {"tts": t["tts"], "spans": [{"a": a, "b": b} for a, b in t["spans"]], "page": t["page"]}
            by.setdefault(r["mode"], []).append(max(RS.inner_silences(case, tr), key=lambda x: x["ms"]))
    for mode, v in by.items():
        print(mode, "plays", len(v), "median s", statistics.median(x["ms"] for x in v) / 1000, "worst", max(v, key=lambda x: x["ms"]))
    EOF

**12-25, `83b57d51` ("new") vs `68e3ad08` ("classic"):** new median 11.1 s, worst 11.6 s (text about 5.6 s + voice 4.3–6.0 s);
classic 0.7 s (a sentence pause). The text part follows the case's writing times, so compare builds on this same case only; the
voice part is the speech server's.
