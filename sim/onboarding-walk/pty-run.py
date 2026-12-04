#!/usr/bin/env python3
"""pty-run.py TRANSCRIPT META_JSON -- CMD [ARGS…]

Run a command on a real pty (so `read </dev/tty` in root.sh / model-step.sh works as at a person's
terminal). When the command pauses for >= 0.35 s with a prompt ending in `:` (optional space/tab),
feed the next line from PTY_INPUTS (newline-separated, optional trailing END sentinel).

Writes the raw terminal transcript to TRANSCRIPT and a JSON summary to META_JSON:
  {"rc": int, "prompts": [str, ...], "sent": int, "echoed": bool}
"""
import json
import os
import pty
import re
import select
import sys
import time

if "--" not in sys.argv:
    sys.stderr.write("usage: pty-run.py TRANSCRIPT META_JSON -- CMD [ARGS...]\n")
    sys.exit(64)
sep = sys.argv.index("--")
transcript_path, meta_path = sys.argv[1], sys.argv[2]
argv = sys.argv[sep + 1 :]
if not argv:
    sys.exit(64)

raw_inputs = os.environ.get("PTY_INPUTS", "")
inputs = raw_inputs.split("\n") if raw_inputs else []
if inputs and inputs[-1] == "END":
    inputs = inputs[:-1]

out = open(transcript_path, "w", buffering=1)
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)

buf = ""
after_send = ""
sent = 0
prompts = []
prev_prompt = ""
deadline = time.time() + int(os.environ.get("PTY_TIMEOUT", "180"))
status = None


def reap():
    global status
    try:
        p, st = os.waitpid(pid, os.WNOHANG)
        if p:
            status = st
            return True
    except ChildProcessError:
        status = 0
        return True
    return False


while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.35)
    if r:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        s = chunk.decode("utf-8", "replace")
        buf += s
        if sent > 0:
            after_send += s
        out.write(s)
        continue
    # Quiet for 0.35 s: if the command is sitting on a prompt ending with `:` (e.g. `API key (not shown): `),
    # type the next answer. Waiting for quiet avoids firing on a split normal output line.
    if sent < len(inputs) and buf.rstrip() != prev_prompt and re.search(r":[ \t]?\Z", buf):
        plain = re.sub(r"\x1b\[[0-9;]*m", "", buf)
        last_line = plain.splitlines()[-1].strip() if plain.splitlines() else plain.strip()
        prompts.append(last_line)
        os.write(fd, (inputs[sent] + "\r").encode())
        sent += 1
        prev_prompt = buf.rstrip()
        buf = ""
        continue
    if reap():
        break

# Drain any last bytes left in the pty buffer
while True:
    r, _, _ = select.select([fd], [], [], 0.1)
    if not r:
        break
    try:
        chunk = os.read(fd, 4096)
    except OSError:
        break
    if not chunk:
        break
    s = chunk.decode("utf-8", "replace")
    if sent > 0:
        after_send += s
    out.write(s)

if status is None:
    if not reap():
        try:
            os.kill(pid, 9)
        except ProcessLookupError:
            pass
        try:
            _, status = os.waitpid(pid, 0)
        except ChildProcessError:
            status = -1

rc = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else status
out.close()

# Did a typed secret echo back to the terminal?
sent_vals = [x for x in inputs[:sent] if x]
plain_after = re.sub(r"\x1b\[[0-9;]*m", "", after_send)
echoed = any(v in plain_after for v in sent_vals)

with open(meta_path, "w") as mf:
    json.dump({"rc": rc, "prompts": prompts, "sent": sent, "echoed": echoed}, mf, indent=1)
sys.exit(0)
