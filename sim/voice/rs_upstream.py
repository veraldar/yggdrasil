#!/usr/bin/env python3
"""rs_upstream.py PORT — the model behind ONE root of the root-switch acceptance (root-switch-accept.py):
root/mock/mock_upstream.py with two answers on top, so a run is deterministic and a line is known.

- The switch-line ask (C3: system prompt "You are the MAIN session of the computer (root) …", the
  facts as the user message) → a line that keeps the brain's rules, built from the facts:
  no replies waiting → "[calm] ‹Root› here — quiet desk, nothing running. Want a summary?"
  N waiting          → "[happy] ‹Root› again — N replies waiting. Do you want to catch up?"
  French             → "[calm] ‹Root› ici — bureau calme, rien en cours. Un résumé ?"
  "quiet desk" / "replies waiting" mark the model's line: the brain's fallback never says them.
- A voice turn (the brain's "[voice turn]" note in the last user message) → one short spoken line,
  "‹MOCK_ROOT› got it: ‹the first words heard›." — a reply worth hearing, a few seconds long.
Everything else is the mock's own reply (typed turns, digests, roll-ups).

Every call is one JSON line in MOCK_LOG (kind switch_line | voice_turn | other, the facts read, whether
the switch line is in the history — what a "yes" answers), for the runner's checks.
Env: MOCK_ROOT (the root's name, for the voice reply), MOCK_LOG (jsonl path), MOCK_SWITCH_LATENCY_S
(seconds before the switch line, default 0: a late model → the brain's fallback).
"""
import json, os, re, sys, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
MOCK = os.path.join(HERE, "..", "..", "root", "mock", "mock_upstream.py")
src = open(MOCK).read()
head, sep, _ = src.rpartition("\nThreadingHTTPServer(")
assert sep, "mock_upstream.py no longer ends by starting its server: adapt rs_upstream.py"
ns = {"__name__": "mock_upstream", "__file__": MOCK}
exec(compile(head, MOCK, "exec"), ns)
mock_plan = ns["plan"]

ROOT = os.environ.get("MOCK_ROOT", "this root")
LOG = os.environ.get("MOCK_LOG", "")
SWITCH_SYSTEM = "You are the MAIN session of the computer (root)"


def text_of(content):
    if isinstance(content, str):
        return content
    return " ".join(str(p.get("text", "")) for p in content if isinstance(p, dict))


def said(name):
    return name[:1].upper() + name[1:]


def note(rec):
    if not LOG:
        return
    rec["t"] = int(time.time() * 1000)
    with open(LOG, "a") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


REPLAY_Q = os.environ.get("MOCK_REPLAY_Q", "")  # a json file: {"q": [{"text","ttfb_s","run_s"}, …]} — the runner fills it per case
_replay_lock = threading.Lock()


def replay_pop():
    if not REPLAY_Q:
        return None
    with _replay_lock:
        try:
            q = json.load(open(REPLAY_Q)).get("q") or []
        except (OSError, ValueError):
            return None
        if not q:
            return None
        item = q.pop(0)
        tmp = REPLAY_Q + ".tmp"
        json.dump(dict(json.load(open(REPLAY_Q)), q=q), open(tmp, "w"))
        os.replace(tmp, REPLAY_Q)
        return item


def replay_report():
    """the case's report reply (not in the queue: a report's turn is no voice turn and must not take the owner's next reply)"""
    if not REPLAY_Q:
        return None
    with _replay_lock:
        try:
            return json.load(open(REPLAY_Q)).get("report")
        except (OSError, ValueError):
            return None


REPORT_MARK = "[rig-report]"


def words_of(turn):
    """the owner's own words in a voice turn: no framing lines before, no note after"""
    lines = [l for l in text_of(turn).split("\n") if not l.startswith(("[context ", "[clock", "[inbox since", "[the user's message]", "- ", "[gap"))]
    core = "\n".join(lines)
    for marker in ("[voice turn]", "\n\n[roots]", "\n\n[tree]", "\n[roots]", "\n[tree]"):
        core = core.split(marker)[0]
    return " ".join(core.split())


def switch_line(facts):
    root = re.search(r"^Root: (.+?) \(you are its MAIN\)", facts, re.M)
    root = root.group(1).strip() if root else said(ROOT)
    fr = bool(re.search(r"^Language: French", facts, re.M))
    w = re.search(r"^Replies waiting for the owner[^:]*: (\d+)", facts, re.M)
    waiting = int(w.group(1)) if w else None
    if fr:
        line = f"[calm] {root} ici — bureau calme, rien en cours. Un résumé ?"
    elif waiting:
        line = f"[happy] {root} again — {waiting} {'reply' if waiting == 1 else 'replies'} waiting. Do you want to catch up?"
    else:
        line = f"[calm] {root} here — quiet desk, nothing running. Want a summary?"
    busy = bool(re.search(r"^You: busy", facts, re.M))
    frm = re.search(r"switched here from (\S+)", facts)
    note({"kind": "switch_line", "root": root, "waiting": waiting, "waiting_line": bool(w), "lang": "fr" if fr else "en",
          "busy": busy, "from": frm.group(1) if frm else None, "line": line, "facts": facts})
    return line


def plan(body):
    msgs = body["messages"]
    first = msgs[0] if msgs else {}
    if first.get("role") == "system" and str(first.get("content", "")).startswith(SWITCH_SYSTEM):
        users = [m for m in msgs if m["role"] == "user"]
        line = switch_line(text_of(users[-1]["content"]) if users else "")
        lat = float(os.environ.get("MOCK_SWITCH_LATENCY_S", "0") or 0)
        return {"kind": "text", "text": line, "chunk": 64, "nap": lat}
    users = [i for i, m in enumerate(msgs) if m["role"] == "user"]
    last = text_of(msgs[users[-1]]["content"]) if users else ""
    if REPORT_MARK in last and "[voice turn]" not in last:
        item = replay_report()
        if item:
            text = item["text"]
            n = max(1, -(-len(text) // 6))
            note({"kind": "report_turn", "root": ROOT, "chars": len(text)})
            run, ttfb = float(item.get("run_s") or 2), float(item.get("ttfb_s") or 0.5)
            return {"kind": "text", "text": text, "chunk": 6, "nap": ttfb, "slow": True, "pace": max(0.02, max(0.5, run - ttfb) / n)}
    if users and "[voice turn]" in text_of(msgs[users[-1]]["content"]):
        ui = users[-1]
        heard = words_of(msgs[ui]["content"])
        prev = next((text_of(m["content"] or "") for m in reversed(msgs[:ui]) if m["role"] == "assistant" and m.get("content")), "")
        history = " ".join(text_of(m.get("content") or "") for m in msgs[:ui])
        ws = re.sub(r"[\s,.!?]*\bover(\s+and\s+out)?[\s.!?]*$", "", heard, flags=re.I).split()
        short = " ".join(ws[:8]).rstrip(".!?,;:") or "that"
        reply = f"{said(ROOT)} got it: {short}."
        note({"kind": "voice_turn", "root": ROOT, "heard": heard, "prev_assistant": prev[:200],
              "history_has_switch_line": ("quiet desk" in history) or ("replies waiting" in history) or ("reply waiting" in history)
              or ("Anything for me?" in history), "reply": reply})
        # replay (duplex-accept.py arm R5): the next scripted reply of the case — its text, the real time to first token and the
        # real run time (the text is written out over the run time); none queued → the short "got it" below
        item = replay_pop()
        if item:
            text = item["text"]
            n = max(1, -(-len(text) // 6))
            note({"kind": "voice_turn_replay", "root": ROOT, "heard": heard, "ttfb_s": item.get("ttfb_s"), "run_s": item.get("run_s"), "chars": len(text)})
            run, ttfb = float(item.get("run_s") or 4), float(item.get("ttfb_s") or 1)
            return {"kind": "text", "text": text, "chunk": 6, "nap": ttfb, "slow": True, "pace": max(0.02, max(0.5, run - ttfb) / n)}
        # duplex acceptance (duplex-accept.py): a SLOW answer for the turn that matches MOCK_NAP_RX
        # (it lands while the owner is still talking), a LONG one for MOCK_LONG_RX (long enough to talk over)
        nap_rx, long_rx = os.environ.get("MOCK_NAP_RX"), os.environ.get("MOCK_LONG_RX")
        nap = float(os.environ.get("MOCK_NAP_S", "0") or 0) if nap_rx and re.search(nap_rx, heard, re.I) else 0
        if long_rx and re.search(long_rx, heard, re.I):
            parts = ["First, we look at what changed since the last release and list every file it touched.",
                     "Second, we run the whole test ladder on a twin and read the red lines one by one.",
                     "Third, we fix what is red and run the ladder again from the top.",
                     "Fourth, we write down what we found so the next person does not have to dig for it.",
                     ]
            reply = f"{said(ROOT)} got it: {short}. Here is the plan in four parts. " + " ".join(parts)
            note({"kind": "voice_turn_long", "root": ROOT, "heard": heard})
        # early-start speech (duplex-accept.py R4): a reply WRITTEN slowly — 8 chars every 0.2 s, six sentences, ~13 s —
        # so the first one is said long before the last is written
        stream_rx = os.environ.get("MOCK_STREAM_RX")
        if stream_rx and re.search(stream_rx, heard, re.I):
            sents = ["Alpha is the first thing we check, and it looks fine so far.",
                     "Bravo comes next, where the report is read from the top to the bottom.",
                     "Charlie covers the three places that failed last time, one after the other.",
                     "Delta is the long part, and it needs the whole ladder to run on a twin.",
                     "Echo writes down what the ladder found, so that nobody has to dig for it later.",
                     "Foxtrot is the last step, and it only waits for your word to go ahead."]
            note({"kind": "voice_turn_stream", "root": ROOT, "heard": heard})
            return {"kind": "text", "text": " ".join(sents), "chunk": 8, "slow": True}
        return {"kind": "text", "text": reply, "chunk": 16, "nap": nap}
    p = mock_plan(body)
    note({"kind": "other", "root": ROOT, "first": str(first.get("content", ""))[:80]})
    return p


ns["plan"] = plan
if __name__ == "__main__":
    ns["ThreadingHTTPServer"](("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 18080), ns["H"]).serve_forever()
