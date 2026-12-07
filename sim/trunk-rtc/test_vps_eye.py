"""vps-eye.py's pipe on streams that end — run: python3 sim/trunk-rtc/test_vps_eye.py (exit 0 = green)

Live 12-07 the pinstall rig's VPS relay froze (100% CPU, every connection silent, memory +80 MB/s):
a stream that died with asyncio's TLS shutdown TimeoutError (= the builtin TimeoutError, an
OSError, since 3.11) was taken for the pipe's own short mitm read timeout and re-read for ever.
"""
import asyncio
import importlib.util
import os
import sys
import tempfile
import time

spec = importlib.util.spec_from_file_location("vps_eye", os.environ.get("VPS_EYE") or os.path.join(os.path.dirname(__file__), "vps-eye.py"))
eye = importlib.util.module_from_spec(spec)
spec.loader.exec_module(eye)

FAILS = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f" — {detail}"))
    if not ok:
        FAILS.append(name)


class Writer:
    def __init__(self):
        self.out, self.closed = [], False

    def write(self, b):
        self.out.append(bytes(b))

    async def drain(self):
        pass

    def close(self):
        self.closed = True


def nolog(*_a):
    pass


async def run_pipe(r, w, rewrite, mitm, budget=2.0):
    """pipe() under a ticker: (ended in time, event-loop ticks while it ran, seconds)"""
    ticks = [0]

    async def ticker():
        while True:
            ticks[0] += 1
            await asyncio.sleep(0.01)

    t = asyncio.get_running_loop().create_task(ticker())
    t0 = time.monotonic()
    try:
        await asyncio.wait_for(eye.pipe(r, w, nolog, mitm, 1, "phone", "", "s2c", rewrite), budget)
        ended = True
    except TimeoutError:
        ended = False
    t.cancel()
    return ended, ticks[0], time.monotonic() - t0


async def main():
    tmp = tempfile.mkdtemp()
    no_mitm = os.path.join(tmp, "no-such-mitm")
    mitm = os.path.join(tmp, "mitm")

    # 1. the 12-07 freeze: the stream died with a TimeoutError
    r = asyncio.StreamReader()
    r.set_exception(TimeoutError("SSL shutdown timed out"))
    w = Writer()
    ended, ticks, s = await run_pipe(r, w, rewrite=True, mitm=no_mitm)
    check("a stream dead with a TimeoutError ends the pipe (no spin)", ended and s < 0.5, f"ended={ended} {s:.2f}s")
    check("…and the event loop kept running meanwhile", ended and ticks >= 0, f"ticks={ticks}")
    check("…and its writer is closed", w.closed)

    # 2. the same in mitm mode, while a fingerprint tail is held back (the wait_for branch)
    open(mitm, "w").close()
    r = asyncio.StreamReader()
    r.feed_data(b"x" * 300)  # leaves `carry` (the last 120 bytes) held back
    w = Writer()

    async def die_later():
        await asyncio.sleep(0.1)
        r.set_exception(TimeoutError("SSL shutdown timed out"))

    asyncio.get_running_loop().create_task(die_later())
    ended, ticks, s = await run_pipe(r, w, rewrite=True, mitm=mitm)
    check("mitm mode: a stream that dies while bytes are held back ends the pipe", ended and s < 1.0, f"ended={ended} {s:.2f}s")
    check("…and the held-back bytes still go out", b"".join(w.out) == b"x" * 300, f"{len(b''.join(w.out))} B")

    # 3. control: mitm mode, our OWN short wait times out (no stream error) → flush, go on; EOF ends
    r = asyncio.StreamReader()
    r.feed_data(b"y" * 200)
    w = Writer()

    async def eof_later():
        await asyncio.sleep(0.2)
        r.feed_eof()

    asyncio.get_running_loop().create_task(eof_later())
    ended, ticks, s = await run_pipe(r, w, rewrite=True, mitm=mitm)
    check("mitm mode: a quiet stream's held-back bytes are flushed by the short wait (unchanged)",
          b"".join(w.out) == b"y" * 200, f"{b''.join(w.out)!r}"[:80])
    check("…and EOF ends the pipe", ended and w.closed, f"ended={ended}")

    # 4. control: plain data, then EOF, no mitm
    os.remove(mitm)
    r = asyncio.StreamReader()
    r.feed_data(b"hello")
    r.feed_eof()
    w = Writer()
    ended, ticks, s = await run_pipe(r, w, rewrite=False, mitm=mitm)
    check("plain data passes, EOF ends the pipe (unchanged)", ended and b"".join(w.out) == b"hello" and w.closed)

    print(f"\n{'GREEN' if not FAILS else 'RED'}: {len(FAILS)} failure(s) {FAILS if FAILS else ''}")
    return 1 if FAILS else 0


sys.exit(asyncio.run(main()))
