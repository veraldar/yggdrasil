#!/usr/bin/env python3
"""Throwaway upstream mock, both dialects on one port. Usage: mock_upstream.py [port]
OpenAI dialect: POST .../chat/completions, streams a canned reply (echoing the last user
message) as SSE chunks.
Slow mode: if the last user message starts with "slow" (or "count from 1 to"), the reply is
long and each chunk is delayed 0.2s (~10s total) so clients can abort mid-stream.
Slice 3 (bifrost e2e prompts): "sleep N" anywhere delays the first chunk N seconds
(stands in for a long tool run); "reply with exactly: X" makes the whole reply X (one word)
(echo of the instruction, as a compliant model would answer); "reply verbatim: <rest of the line>"
makes it the whole rest of the line; "reply b64: <base64>" makes it the decoded UTF-8 text, newlines
and all (a multi-line reply, e.g. words plus a <feel> plan: sim/feel-voice-e2e.sh).
Cut mode: a last user message starting with "cut" streams half its reply, then the mock
drops the connection with no end marker (no [DONE] / message_stop) — a provider dying mid-reply.
MOCK_LATENCY=<seconds> (env, default 0) delays every first chunk like a real provider's
time-to-first-token.
Slice 6a tool mode (last user message starts with "tool:"):
  "tool:forever"       every step requests bash `echo loop >> loop.txt` (never stops)
  "tool:<json>"        a script: list of steps, each a list of [name, args] calls; step k
                       = number of assistant tool_call turns since that user message. When
                       the script is exhausted, the reply is final text:
                       TOOL-FINAL: <last tool result> [tools declared: N] [tool msgs in history: K]
  Each tool step streams a short text ("step k.") before its tool_calls; arguments are split
  across two chunks so the server must reassemble them. TOOL-FINAL also reports
  [pruned: P] = tool messages whose content is the roll-up prune stub.
Slice 6b roll-up: a request whose system message starts with "[yggdrasil roll-up]" gets a
  JSON reply "MOCK-SUMMARY: <first USER line of the transcript> | <N> chars".
Slice 7 anthropic dialect: POST .../v1/messages. The request is validated the way the real
  API validates (headers x-api-key + Bearer + anthropic-version, max_tokens, strict
  user/assistant alternation starting with user, no empty text blocks, every tool_use
  answered by a tool_result first in the next user turn, tools declared when tool blocks are
  present, {name, description, input_schema} tools) -> 400 invalid_request_error otherwise.
  A valid request is mapped back to the OpenAI shape and answered by the SAME reply logic,
  encoded as block SSE (message_start, ping, content_block_start/delta/stop with text_delta
  and input_json_delta, message_delta stop_reason end_turn|tool_use, message_stop) or as a
  JSON message — so equal histories get equal replies in both dialects. tool_use ids are
  realistic `toolu_...` ids. Keys "mock-401" / "mock-429" simulate an invalid key and a
  zai-style balance rejection.
Context overflow (12-17): a chat request whose newest user turn contains "OVERFLOW-ME" and that carries
  no roll-up summary yet ("[yggdrasil roll-up: your work") is refused 400 "maximum context length ..."
  (both dialects); the summarizer call itself ("[yggdrasil roll-up]" system prompt) is never refused.
Real-upstream dry run: "use the bash tool to run `CMD`" -> one bash call, then
  "The command printed: <output>".
Spoken delegation (sim/trunk-e2e.sh — words from real STT, so no "tool:" script): a turn that says
  "start a session on <root> and <brief>" to a session that has session_start -> one
  session_start {title "on <root>", root, brief, agent lead when the brief delegates again, else
  build}, then "On its way: I started a session on <root>, and it will report back when it is
  done." — what a compliant coordinator does (plain speech: the reply is spoken).
PROVIDER-WAVE (10-28), both dialects, by key (Bearer or x-api-key): "mock-1310" -> 429 with z.ai's
  exact weekly/monthly-limit body, its reset = now + MOCK_RESET_S (default 3600) printed in UTC+8
  like z.ai; "mock-401" -> 401 authentication_error; "mock-429" -> the 1113 balance body. Every
  request counts per key at GET /keys; GET /last -> the last chat request body (history checks);
  GET .../models -> {"data":[mock, mock-b]} (the health probe; error keys answer their error).
GET /calls -> request counters: chat/summary/summary_with_tools (openai dialect), a_* (anthropic
  dialect; a_max_tokens = last max_tokens seen), disconnects (client dropped mid-stream)."""
import os
import json, re, sys, time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CALLS = {"chat": 0, "summary": 0, "summary_with_tools": 0, "a_chat": 0, "a_summary": 0,
         "a_summary_with_tools": 0, "a_rejected": 0, "a_max_tokens": 0, "disconnects": 0}
OVERFLOWS = {"n": 0}  # GET /overflow: how many OVERFLOW-ME requests were refused 400 (kept out of CALLS)
DIGEST = {"on": False}  # GET /digest?on=1|0: how MAIN answers a door wake (digest_plan)
KEYS = {}  # per-key request counts — kept out of CALLS: verify.sh compares /calls whole
LAST = {"body": None}


def key_error(key):
    """(status, body) for the error keys, else None."""
    if key == "mock-1310":
        reset = datetime.now(timezone(timedelta(hours=8))) + timedelta(seconds=int(os.environ.get("MOCK_RESET_S", "3600")))
        rid = "20261029032350mock"
        return 429, {"type": "error", "error": {"type": "rate_limit_error", "code": "1310",
                     "message": f"[1310][Weekly/Monthly Limit Exhausted. Your limit will reset at {reset:%Y-%m-%d %H:%M:%S}][{rid}]"},
                     "request_id": rid}
    if key == "mock-401":
        return 401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}}
    if key == "mock-429":
        return 429, {"error": {"code": "1113", "message": "Insufficient balance or no resource package. Please recharge."}}
    return None
NL_TOOL = re.compile(r"use the bash tool to run `([^`]+)`", re.I)
TOOL_ID = re.compile(r"^[a-zA-Z0-9_-]+$")
# a spoken delegation (sim/trunk-e2e.sh: the words reach MAIN through real STT, no "tool:" script)
NL_DELEGATE = re.compile(r"\bstart (?:a |an |one )?(?:new )?session on (?:the )?([a-z][a-z0-9-]*)\b[\s,.;:]*(?:and |to |that )?(.*)",
                         re.I | re.S)


def delegate_plan(msgs, ui, m):
    """NL delegation: "start a session on <root> and <brief>" → session_start {root, brief} (agent
    lead when the brief delegates again, else build), then the coordinator's one line."""
    root = m.group(1).lower()
    # the brief is the rest of what was said — not the brain's framing after it ([voice turn] …)
    rest = re.split(r"\s*\[(?:voice turn|roots|tree|inbox)\b", m.group(2))[0]
    brief = re.sub(r"\s+", " ", rest).strip().rstrip(".!?,") or "say done"
    results = [x for x in msgs[ui + 1:] if x["role"] == "tool"]
    if not results:
        args = {"title": f"on {root}", "agent": "lead" if NL_DELEGATE.search(brief) else "build",
                "brief": brief, "root": root}
        return {"kind": "tools", "text": "", "calls": [("call_nl_delegate", "session_start", json.dumps(args))]}
    r = results[-1]["content"]
    if r.startswith("STARTED"):
        return {"kind": "text", "text": f"On its way: I started a session on {root}, and it will report back when it is done.",
                "chunk": 8}
    return {"kind": "text", "text": f"Could not start it on {root}: {r.strip()[:200]}", "chunk": 8}


def overflow(body):
    """12-17: the newest user turn says OVERFLOW-ME and no roll-up summary is in the request yet."""
    msgs = body.get("messages") or []
    sysp = body.get("system") if isinstance(body.get("system"), str) else json.dumps(body.get("system") or "")
    if (msgs and msgs[0].get("role") == "system" and str(msgs[0].get("content")).startswith("[yggdrasil roll-up]")) or "[yggdrasil roll-up]" in sysp[:200]:
        return False
    users = [m for m in msgs if m.get("role") == "user"]
    if not users:
        return False
    last = users[-1].get("content")
    text = last if isinstance(last, str) else json.dumps(last)
    return "OVERFLOW-ME" in text and "[yggdrasil roll-up: your work" not in json.dumps(msgs)


def digest_plan(msgs):
    """GET /digest?on=1: MAIN answers a door wake the way it did on 12-25 (#8998, #9006): every report in one
    message, then every question it can see (the wake's and the [tree]'s), asked or not, then a choice nobody
    asked for. Asked to write it again, it writes the same."""
    wake = next((str(m["content"]) for m in reversed(msgs) if m["role"] == "user" and "[inbox] Reports from your sessions" in str(m["content"])), None)
    last = str(next((m["content"] for m in reversed(msgs) if m["role"] == "user"), ""))
    if wake is None or not ("[inbox] Reports from your sessions" in last or last.startswith(("Your reply asks the user again", "(quiet) is not an option"))):
        return None
    news, asks = [], {}
    for title, status, rest in re.findall(r'^- "(.+?)" \((\w+)[^)]*\): (.*?)(?: \(id=\S+\))?$', wake, re.M):
        head, _, q = rest.partition(" — QUESTION for the user")
        news.append(f"- **{title}** ({status}): {head}")
        if ": " in q:
            asks[q.split(": ", 1)[1]] = title
    for title, q in re.findall(r'"([^"\n]+)"[^\n]*? NEEDS: ([^\n]*?)(?: \((?:already put|id=)[^\n]*)?$', wake, re.M):
        asks.setdefault(q, title)
    out = "Here is where everything stands:\n" + "\n".join(news)
    if asks:
        out += "\n\nStill waiting on your word:\n" + "\n".join(f'- **{t}** asks "{q}"' for q, t in asks.items()) + '\n\nSay "yes both", or just which one you take.'
    return {"kind": "text", "text": out, "chunk": 64}


def scripted_plan(msgs):
    """MOCK_SCRIPT=<file>: {"turns": [{"say", "reply", "nap"?, "pace"?, "tools"?, "fail"?}]} (sim/skins/emotions.cjs writes it):
    the newest user turn that holds a line's `say` is answered with that line, so a conversation can be played in plain words.
    `tools`: [[name, args], …] run one after the other first; `nap`: seconds before the first word; `pace`: seconds per
    chunk; `fail`: the request is refused. No file, or no such line: None (the mock answers as ever)."""
    try:
        with open(os.environ.get("MOCK_SCRIPT") or os.devnull) as f:
            turns = json.loads(f.read() or "{}").get("turns", [])
    except (OSError, ValueError):
        return None
    ui = next((i for i in range(len(msgs) - 1, -1, -1) if msgs[i]["role"] == "user"), None)
    if ui is None:
        return None
    said = str(msgs[ui]["content"])
    hit = max((t for t in turns if t["say"] in said), key=lambda t: len(t["say"]), default=None)
    if hit is None:
        return None
    if hit.get("fail"):
        return {"kind": "refuse", "text": ""}
    tools = hit.get("tools") or []
    step = sum(1 for m in msgs[ui + 1:] if m["role"] == "assistant" and m.get("tool_calls"))
    if step < len(tools):
        name, args = tools[step]
        return {"kind": "tools", "text": "", "calls": [(f"call_scene_{ui}_{step}", name, json.dumps(args))]}
    return {"kind": "text", "text": hit["reply"], "chunk": 8, "nap": hit.get("nap", 0), "pace": hit.get("pace", 0)}


def plan(body):
    """Dialect-neutral reply for an OpenAI-shaped body."""
    msgs = body["messages"]
    s = scripted_plan(msgs)
    if s:
        return s
    if DIGEST["on"]:
        d = digest_plan(msgs)
        if d:
            return d
    if os.environ.get("MOCK_DUMP"):
        with open(os.environ["MOCK_DUMP"], "w") as f:
            json.dump(msgs[:2], f, indent=1)
    first = msgs[0]
    if first["role"] == "system" and str(first["content"]).startswith("[yggdrasil roll-up]"):
        tr = msgs[-1]["content"]
        head = next((l for l in tr.splitlines() if l.startswith("USER: ")), "")
        return {"kind": "summary", "text": f"MOCK-SUMMARY: {head} | {len(tr)} chars"}
    users = [i for i, m in enumerate(msgs) if m["role"] == "user"]
    # root-coord: scripted prompts (tool:/reply with exactly:) still work behind the brain's
    # framing — the clock header line(s) before, the [roots]/[tree] view after
    scripted = False
    if users:
        # the newest turn opens with the session's own size (awareness line, 11-13): not part of the script
        c0 = str(msgs[users[-1]]["content"])
        if c0.startswith("[context "):
            msgs[users[-1]] = dict(msgs[users[-1]], content=c0.split("\n", 1)[1] if "\n" in c0 else "")
        core = str(msgs[users[-1]]["content"])
        lines = core.split("\n")
        while lines and lines[0].startswith("[clock"):
            lines.pop(0)
        if lines and lines[0].startswith("[inbox since"):  # frozen report lines ride first
            lines.pop(0)
            while lines and lines[0].startswith("- "):
                lines.pop(0)
            if lines and lines[0].startswith("[the user's message]"):  # his own words start under it
                lines.pop(0)
        core = "\n".join(lines)
        for marker in ("\n\n[roots]", "\n\n[tree]"):
            core = core.split(marker)[0]
        if re.search(r"(?:^|\n)tool:", core) or re.search(r"reply (?:with exactly|verbatim|b64):", core, re.I):
            msgs[users[-1]] = dict(msgs[users[-1]], content=core)
            scripted = True
        elif NL_DELEGATE.search(core) and "session_start" in json.dumps(body.get("tools") or []):
            return delegate_plan(msgs, users[-1], NL_DELEGATE.search(core))
    # TIME-AWARENESS sim, cache-law edition: the header rides INSIDE the
    # LAST user turn (users[-1]; static system preamble sits at position 0). Same gap
    # logic as before: >4h → acknowledge + refresh; ≤60m → no preamble.
    hdr = None
    if users and not scripted and str(msgs[users[-1]]["content"]).startswith("[clock "):
        hdr = str(msgs[users[-1]]["content"])  # CURRENT turn's header (last user slice)
    if hdr:
        m = re.search(r"\[gap since last user turn ([^]]+)\]", hdr)
        gap = m.group(1).strip() if m else None
        units = re.findall(r"(\d+)d", gap or "")
        hours = re.findall(r"(\d+)h", gap or "")
        minutes = re.findall(r"(\d+)m", gap or "")
        long_gap = bool(units) or (hours and int(hours[0]) >= 1)
        if long_gap:
            if "[meanwhile]" in hdr:
                mw = hdr.split("[meanwhile]")[1].replace("\n[clock] ", "; ").strip()
                reply = f"CLOCK-GAP: welcome back after {gap} away. Meanwhile-summary refreshed: {mw}"
            else:
                reply = f"CLOCK-GAP: welcome back after {gap} away — state re-anchored."
        elif minutes and int(minutes[0]) <= 60 and not hours:
            reply = f"MOCK-REPLY: you said '{msgs[-1]['content']}' ({len(msgs)} msgs)"
        else:  # fallback: default shape, but never a meanwhile-preamble
            reply = f"MOCK-REPLY: you said '{msgs[-1]['content']}' ({len(msgs)} msgs)"
        # slice-3 nap honored here too: the brain ALWAYS injects the clock
        # header, so this branch is the main path — "sleep N" must still
        # delay the first chunk (latency-sim slow leg).
        nap = re.search(r"\bsleep (\d+)", msgs[-1]["content"])
        return {"kind": "text", "text": reply, "chunk": 8,
                "nap": int(nap.group(1)) if nap else 0}
    if users and re.search(r"(?:^|\n)tool:", str(msgs[users[-1]]["content"])):
        return tool_plan(body, users[-1])
    if users and NL_TOOL.search(msgs[users[-1]]["content"]):
        cmd = NL_TOOL.search(msgs[users[-1]]["content"]).group(1)
        results = [m for m in msgs[users[-1] + 1:] if m["role"] == "tool"]
        if not results:
            return {"kind": "tools", "text": "", "calls": [("call_nl_0", "bash", json.dumps({"command": cmd}))]}
        return {"kind": "text", "text": f"The command printed: {results[-1]['content'].strip()}", "chunk": 8}
    last = msgs[-1]["content"]
    if last == "ctx?":  # OG-ctx: echo the injected system message's first line (or none)
        sysm = [m for m in msgs if m["role"] == "system"]
        return {"kind": "text", "text": f"CTX: {' | '.join(str(sysm[0]['content']).splitlines()[:2]) if sysm else 'none'} [system msgs: {len(sysm)}]", "chunk": 8}
    reply = f"MOCK-REPLY: you said '{last}' ({len(msgs)} msgs)"
    slow = last.startswith("slow") or bool(re.match(r"count from 1 to", last, re.I))
    cut = last.startswith("cut")
    exact = re.search(r"reply(?: with exactly)?:\s*(\S+)", last, re.I)
    # "reply verbatim: <the rest of the line>" — a whole sentence, e.g. a "→ <session>: …" relay line
    # (sim/tree-e2e.py visibility: the app must show it when it answers the owner's own turn)
    verbatim = re.search(r"reply verbatim:\s*(.+)", last, re.I)
    b64 = re.search(r"reply b64:\s*([A-Za-z0-9+/=]+)", last)
    if b64:
        import base64
        reply = base64.b64decode(b64.group(1)).decode("utf-8")
    elif verbatim:
        reply = verbatim.group(1).strip()
    elif exact:
        reply = exact.group(1).rstrip(".")
    nap = re.search(r"\bsleep (\d+)", last)
    if slow:
        reply += " " + "lorem ipsum " * 30 + "SLOW-END"
    return {"kind": "text", "text": reply, "chunk": 8, "slow": slow, "cut": cut, "latency": True,
            "nap": int(nap.group(1)) if nap else 0}


def tool_plan(body, ui):
    msgs = body["messages"]
    # (a person's words may stand above the script: sim/tree-e2e.py one_decision)
    spec = re.split(r"(?:^|\n)tool:", msgs[ui]["content"], maxsplit=1)[1].strip()
    step = sum(1 for m in msgs[ui + 1:] if m["role"] == "assistant" and m.get("tool_calls"))
    if spec == "forever":
        calls = [["bash", {"command": "echo loop >> loop.txt"}]]
    else:
        script = json.loads(spec)
        calls = script[step] if step < len(script) else None
    if calls is None:
        last_tool = next((m["content"] for m in reversed(msgs) if m["role"] == "tool"), "")
        n_tools = len(body.get("tools") or [])
        k = sum(1 for m in msgs if m["role"] == "tool")
        pruned = sum(1 for m in msgs if m["role"] == "tool" and m["content"].startswith("[old tool output pruned"))
        reply = f"TOOL-FINAL: {last_tool} [tools declared: {n_tools}] [tool msgs in history: {k}] [pruned: {pruned}]"
        return {"kind": "text", "text": reply, "chunk": 64}
    return {"kind": "tools", "text": f"step {step}.",
            "calls": [(f"call_{step}_{j}", n, json.dumps(a)) for j, (n, a) in enumerate(calls)]}


def a2o(body):
    """Anthropic request -> the OpenAI-shaped body the reply logic reads."""
    msgs = []
    system = body.get("system")
    if isinstance(system, list):
        system = "".join(b.get("text", "") for b in system)
    if system:
        msgs.append({"role": "system", "content": system})
    for m in body["messages"]:
        blocks = m["content"] if isinstance(m["content"], list) else [{"type": "text", "text": m["content"]}]
        if m["role"] == "user":
            for b in blocks:
                if b["type"] == "tool_result":
                    c = b.get("content", "")
                    if isinstance(c, list):
                        c = "".join(x.get("text", "") for x in c)
                    msgs.append({"role": "tool", "tool_call_id": b["tool_use_id"], "content": c})
                elif b["type"] == "text":
                    msgs.append({"role": "user", "content": b["text"]})
        else:
            text = "".join(b["text"] for b in blocks if b["type"] == "text")
            calls = [{"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": json.dumps(b["input"])}}
                     for b in blocks if b["type"] == "tool_use"]
            o = {"role": "assistant", "content": text or None}
            if calls:
                o["tool_calls"] = calls
            msgs.append(o)
    out = {"model": body.get("model"), "messages": msgs, "stream": body.get("stream", False)}
    if body.get("tools"):
        out["tools"] = [{"type": "function", "function": {"name": t["name"], "description": t.get("description", ""),
                                                          "parameters": t["input_schema"]}} for t in body["tools"]]
    return out


def validate(body, headers):
    errs = []
    key, auth = headers.get("x-api-key"), headers.get("Authorization") or ""
    if not key:
        errs.append("x-api-key header missing")
    if auth != f"Bearer {key}":
        errs.append("Authorization: Bearer <same key> missing")
    if not headers.get("anthropic-version"):
        errs.append("anthropic-version header missing")
    if not isinstance(body.get("max_tokens"), int) or body["max_tokens"] < 1:
        errs.append("max_tokens: required positive integer")
    msgs = body.get("messages") or []
    if not msgs or msgs[0].get("role") != "user":
        errs.append("messages: first message must use the user role")
    pending, any_tool = None, False
    for i, m in enumerate(msgs):
        role = m.get("role")
        if role not in ("user", "assistant"):
            errs.append(f"messages.{i}.role: {role!r} not allowed")
            continue
        if i and msgs[i - 1].get("role") == role:
            errs.append(f"messages.{i}: roles must alternate")
        blocks = m["content"] if isinstance(m["content"], list) else [{"type": "text", "text": m["content"]}]
        if not blocks:
            errs.append(f"messages.{i}: empty content")
        for b in blocks:
            if b.get("type") == "text" and not str(b.get("text", "")).strip():
                errs.append(f"messages.{i}: text content blocks must contain non-whitespace text")
        results = [b for b in blocks if b.get("type") == "tool_result"]
        uses = [b for b in blocks if b.get("type") == "tool_use"]
        any_tool |= bool(results or uses)
        if role == "user":
            if pending is not None:
                if sorted(b["tool_use_id"] for b in results) != sorted(pending):
                    errs.append(f"messages.{i}: tool_use ids {pending} need tool_result blocks")
                if blocks[:len(results)] != results:
                    errs.append(f"messages.{i}: tool_result blocks must come first")
            elif results:
                errs.append(f"messages.{i}: tool_result without a preceding tool_use")
            pending = None
        else:
            if results:
                errs.append(f"messages.{i}: tool_result in an assistant turn")
            for b in uses:
                if not TOOL_ID.match(b.get("id", "")) or not isinstance(b.get("input"), dict):
                    errs.append(f"messages.{i}: bad tool_use {b}")
            pending = [b["id"] for b in uses] or None
    if pending:
        errs.append("last assistant tool_use has no tool_result")
    if any_tool and not body.get("tools"):
        errs.append("requests with tool_use/tool_result blocks must define tools")
    for t in body.get("tools") or []:
        if not t.get("name") or not isinstance(t.get("input_schema"), dict) or "function" in t:
            errs.append(f"bad tool definition {str(t)[:80]}")
    return errs


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/last":
            return self.json(200, LAST["body"] or {})
        if self.path.startswith("/digest?on="):
            DIGEST["on"] = self.path.endswith("=1")
            return self.json(200, DIGEST)
        if self.path == "/overflow":
            return self.json(200, OVERFLOWS)
        if self.path == "/keys":
            return self.json(200, KEYS)
        if self.path.endswith("/models"):  # the provider health probe (both dialects)
            key = self.headers.get("x-api-key") or (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
            err = key_error(key)
            return self.json(*err) if err else self.json(200, {"data": [{"id": "mock"}, {"id": "mock-b"}]})
        if self.path != "/calls":
            self.send_error(404); return
        self.json(200, CALLS)

    def json(self, code, obj):
        out = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out))); self.end_headers(); self.wfile.write(out)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        key = self.headers.get("x-api-key") or (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        KEYS[key] = KEYS.get(key, 0) + 1
        # snapshot BEFORE the handlers run: plan() mutates the body (it strips the
        # awareness/clock/inbox framing of the newest turn to find its script markers), and
        # /last must answer with the bytes that actually arrived (G1 byte-equality proof)
        LAST["body"] = json.loads(json.dumps(body))
        if key == "mock-1310":
            return self.json(*key_error(key))
        if overflow(body):
            OVERFLOWS["n"] += 1
            return self.json(400, {"error": {"message": "This model's maximum context length is 1048576 tokens. However, you requested 1498383 tokens (1498383 in the messages, 0 in the completion). Please reduce the length of the messages.", "code": "context_length_exceeded"}})
        if self.path.endswith("/v1/messages"):
            return self.anthropic(body)
        if not self.path.endswith("/chat/completions"):
            self.send_error(404); return
        if key in ("mock-401", "mock-429"):
            return self.json(*key_error(key))
        p = plan(body)
        if p["kind"] == "summary":
            CALLS["summary"] += 1
            CALLS["summary_with_tools"] += bool(body.get("tools"))
            return self.json(200, {"choices": [{"message": {"role": "assistant", "content": p["text"]}}]})
        CALLS["chat"] += 1
        stream = body.get("stream")
        if p["kind"] == "text":
            if not stream:
                return self.json(200, {"choices": [{"message": {"role": "assistant", "content": p["text"]}}]})
            chunks = [{"content": p["text"][i:i + p["chunk"]]} for i in range(0, len(p["text"]), p["chunk"])]
        else:
            tcs = [{"id": cid, "type": "function", "function": {"name": n, "arguments": a}} for cid, n, a in p["calls"]]
            if not stream:
                return self.json(200, {"choices": [{"message": {"role": "assistant", "content": p["text"], "tool_calls": tcs},
                                                    "finish_reason": "tool_calls"}]})
            chunks = [{"content": p["text"]}] if p["text"] else []
            for j, tc in enumerate(tcs):
                args = tc["function"]["arguments"]; h = len(args) // 2
                chunks.append({"tool_calls": [{"index": j, "id": tc["id"], "type": "function",
                                               "function": {"name": tc["function"]["name"], "arguments": args[:h]}}]})
                chunks.append({"tool_calls": [{"index": j, "function": {"arguments": args[h:]}}]})
        frames = [f"data: {json.dumps({'choices': [{'index': 0, 'delta': d}]})}\n\n" for d in chunks]
        self.stream(p, frames + ["data: [DONE]\n\n"], range(len(frames)))

    def stream(self, p, frames, paced):
        """Writes SSE frames; in slow mode each frame index in `paced` is followed by 0.2s."""
        self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
        try:
            if p.get("latency"):
                time.sleep(float(os.environ.get("MOCK_LATENCY", "0")))
            time.sleep(p.get("nap", 0))
            for i, f in enumerate(frames):
                if p.get("cut") and i >= len(frames) // 2:
                    self.close_connection = True
                    return  # dropped mid-reply: no end marker ever comes
                self.wfile.write(f.encode()); self.wfile.flush()
                if p.get("slow") and i in paced: time.sleep(0.2)
                elif p.get("pace") and i in paced: time.sleep(p["pace"])
        except (BrokenPipeError, ConnectionResetError):
            CALLS["disconnects"] += 1
            print("mock: client disconnected mid-stream", file=sys.stderr)

    def anthropic(self, body):
        key = self.headers.get("x-api-key")
        if key == "mock-401":
            return self.json(401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}})
        if key == "mock-429":
            return self.json(429, {"error": {"code": "1113", "message": "Insufficient balance or no resource package. Please recharge."}})
        if key == "mock-400":
            return self.json(400, {"type": "error", "error": {"type": "invalid_request_error",
                                                             "message": "model needs id + providerID (mocked)"}})
        errs = validate(body, self.headers)
        if errs:
            CALLS["a_rejected"] += 1
            print("mock: anthropic request rejected: " + "; ".join(errs), file=sys.stderr)
            return self.json(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "; ".join(errs)}})
        CALLS["a_max_tokens"] = body["max_tokens"]
        p = plan(a2o(body))
        if p["kind"] == "refuse":
            return self.json(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "refused by the scene"}})
        msg = {"id": "msg_mock", "type": "message", "role": "assistant", "model": body.get("model"),
               "stop_sequence": None, "usage": {"input_tokens": len(json.dumps(body)) // 4, "output_tokens": 1}}
        if p["kind"] == "summary":
            CALLS["a_summary"] += 1
            CALLS["a_summary_with_tools"] += bool(body.get("tools"))
            return self.json(200, {**msg, "content": [{"type": "text", "text": p["text"]}], "stop_reason": "end_turn"})
        CALLS["a_chat"] += 1
        if p["kind"] == "text":
            content, stop = [{"type": "text", "text": p["text"]}], "end_turn"
        else:
            content = [{"type": "text", "text": p["text"]}] if p["text"] else []
            content += [{"type": "tool_use", "id": f"toolu_01Mock{cid.replace('_', '')}", "name": n, "input": json.loads(a)}
                        for cid, n, a in p["calls"]]
            stop = "tool_use"
        if not body.get("stream"):
            return self.json(200, {**msg, "content": content, "stop_reason": stop})
        ev = lambda t, d: f"event: {t}\ndata: {json.dumps({'type': t, **d})}\n\n"
        frames = [ev("message_start", {"message": {**msg, "content": [], "stop_reason": None}}), ev("ping", {})]
        paced = range(0)
        for i, b in enumerate(content):
            if b["type"] == "text":
                frames.append(ev("content_block_start", {"index": i, "content_block": {"type": "text", "text": ""}}))
                step = p.get("chunk", 64)
                deltas = [ev("content_block_delta", {"index": i, "delta": {"type": "text_delta", "text": b["text"][k:k + step]}})
                          for k in range(0, len(b["text"]), step)]
                paced = range(len(frames), len(frames) + len(deltas))
                frames += deltas
            else:
                args = json.dumps(b["input"]); h = len(args) // 2
                frames.append(ev("content_block_start", {"index": i, "content_block": {**b, "input": {}}}))
                frames += [ev("content_block_delta", {"index": i, "delta": {"type": "input_json_delta", "partial_json": s}})
                           for s in (args[:h], args[h:])]
            frames.append(ev("content_block_stop", {"index": i}))
        frames += [ev("message_delta", {"delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 1}}),
                   ev("message_stop", {})]
        self.stream(p, frames, paced)  # slow mode paces the text deltas


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1]) if len(sys.argv) > 1 else 18080), H).serve_forever()
