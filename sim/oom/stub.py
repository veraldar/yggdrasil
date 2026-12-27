#!/usr/bin/python3
"""A stand-in hub service: holds HOLD_MB of memory it never touches again (as the live brain: 2.8 GB of it was in swap).
On SIGUSR1 it starts a child that eats 290 MB, with the oom score /rig/pv/score (what root/src/oom.rs does: 500).
`stub.py hold MB`: just hold it."""
import os, signal, subprocess, sys, time

mb = int(sys.argv[2]) if sys.argv[1:2] == ["hold"] else int(os.environ.get("HOLD_MB", "10"))
held = [os.urandom(1 << 20) for _ in range(mb)]
print("holds", mb, flush=True)
want = []
signal.signal(signal.SIGUSR1, lambda *a: want.append(1))
while True:
    time.sleep(0.2)
    if want:
        want.clear()
        c = subprocess.Popen([sys.executable, "-c", "import time\nb=[]\nfor i in range(290): b.append(b'x'*(1<<20)); time.sleep(.003)\ntime.sleep(5)"])
        open(f"/proc/{c.pid}/oom_score_adj", "w").write(open("/rig/pv/score").read())
        print("child ended", c.wait(), flush=True)
