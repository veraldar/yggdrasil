#!/usr/bin/env python3
"""vps-eye.py LISTEN AP CERT KEY LOG MITM_FILE — the VPS's own eyes on the trunk (sim/trunk-rtc-e2e.sh).

A VPS holds the access point's TLS key, so it can read everything the ap decrypts. This stands
where a curious (or hostile) VPS operator would: between sni-443.py and the ap, terminating TLS
with the ap's own certificate and key (phones and the home bridge's pin accept it — it IS the
VPS's key), re-encrypting to the ap, and writing every decrypted byte to LOG (JSON lines:
t, conn, who = phone | bridge | root, src = the client's address (from the PROXY line), dir =
c2s | s2c, b64). The spec reads it: after pairing, no app data may appear in it; a joined root's
link (`GET /rootlink`, sim/trunk-e2e.sh) is `root`.

MITM_FILE present = an ACTIVE attack: on phone connections, every DTLS fingerprint the VPS
carries (a=fingerprint:sha-256 …, in the /offer answer) is swapped for its own — the phone
must refuse the pinned channel (lib/pinned.ts), and send nothing.

sni-443.py routes the ap's name here with `proxy`: the PROXY v1 line comes first, and is passed on.
"""
import asyncio
import faulthandler
import base64
import json
import os
import re
import ssl
import sys
import time

FP = re.compile(rb"(a=fingerprint:sha-256 )((?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})")
DIR_FP = re.compile(rb'("dtls_fp"\s*:\s*"sha-256 )((?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})')
FAKE = b":".join([b"66"] * 32)


def parse(a):
    h, p = a.rsplit(":", 1)
    return h, int(p)


async def pipe(r, w, write, mitm_file, cid, who, src, d, rewrite, first=b""):
    """One direction of one connection, every decrypted byte logged (`write`).

    A stream that died ends the pipe — including one that died with a TIMEOUT. Since Python 3.11
    asyncio.TimeoutError IS the builtin TimeoutError (an OSError): asyncio's TLS layer delivers one
    when a shutdown never completes (30 s after the phone dropped a connection at a reload). The
    old loop took it for its own 0.03 s mitm read timeout and `continue`d; the dead stream re-raised
    it at once, never yielding: 100% CPU, the ONE event loop of every connection frozen (the whole
    "VPS" silent: the pinstall rig's V3 reload failed with net::ERR_TIMED_OUT, its offers got no
    answer), and the re-raised exception's traceback growing ~80 MB/s (4.9 GB in 54 s in a VM, live
    12-07; on omarchy, the likely cause of the 17:31 freeze)."""
    carry = b""
    if first:
        write(cid, who, d, first, src)
        w.write(first)
    while True:
        try:
            if rewrite and carry:
                try:
                    b = await asyncio.wait_for(r.read(65536), 0.03)
                except TimeoutError:
                    if r.exception() is not None:  # the STREAM timed out: it is over
                        break
                    w.write(carry)  # our own short wait: quiet — flush what was held back
                    carry = b""
                    continue
            else:
                b = await r.read(65536)
        except (OSError, ssl.SSLError):  # TimeoutError included: a dead stream ends the pipe
            break
        if not b:
            break
        write(cid, who, d, b, src)
        if rewrite and os.path.exists(mitm_file):
            b = FP.sub(lambda m: m.group(1) + FAKE, carry + b)
            if b"directory" in open(mitm_file, "rb").read():
                b = DIR_FP.sub(lambda m: m.group(1) + FAKE, b)
            carry, b = b[-120:], b[:-120]  # a fingerprint may straddle two reads
        if b:
            w.write(b)
        try:
            await w.drain()
        except (OSError, ssl.SSLError):
            break
    try:
        if carry:
            w.write(carry)
        w.close()
    except (OSError, ssl.SSLError, RuntimeError):
        pass


def main(listen, ap, cert, key, logpath, mitm_file):
    log = open(logpath, "a")
    sctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    sctx.load_cert_chain(cert, key)
    sctx.set_alpn_protocols(["http/1.1"])
    cctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    cctx.check_hostname = False
    cctx.verify_mode = ssl.CERT_NONE
    cctx.set_alpn_protocols(["http/1.1"])
    seq = [0]

    def write(cid, who, d, b, src=""):
        log.write(json.dumps({"t": int(time.time() * 1000), "conn": cid, "who": who, "src": src, "dir": d,
                              "b64": base64.b64encode(b).decode()}) + "\n")
        log.flush()

    async def one(r, w):
        try:
            line = await asyncio.wait_for(r.readuntil(b"\r\n"), 10)
            await asyncio.wait_for(w.start_tls(sctx), 10)
            ur, uw = await asyncio.open_connection(*parse(ap))
            uw.write(line)
            await uw.drain()
            await asyncio.wait_for(uw.start_tls(cctx, server_hostname="ap"), 10)
            first = await asyncio.wait_for(r.read(65536), 30)
        except (OSError, ssl.SSLError, asyncio.TimeoutError, asyncio.IncompleteReadError):
            w.close()
            return
        seq[0] += 1
        cid = seq[0]
        # the first request line tells the home bridge's channel (GET /ap) and a joined root's link
        # (GET /rootlink) from a phone; the PROXY line names the client's real address
        who = ("bridge" if first.startswith((b"GET /ap ", b"GET /t/root ")) else "root"
               if first.startswith(b"GET /rootlink") else "phone")
        parts = line.split()
        src = parts[2].decode() if len(parts) >= 6 and parts[0] == b"PROXY" else ""
        await asyncio.gather(pipe(r, uw, write, mitm_file, cid, who, src, "c2s", False, first),
                             pipe(ur, w, write, mitm_file, cid, who, src, "s2c", who == "phone"))

    # ONE event loop carries every connection, the home bridge's link included. Live 12-07 (and
    # ~1 in 6-25 pinstall runs since 12-01) it froze, spinning at 100% CPU: the whole "VPS" went
    # silent, the bridge and the ap each saw the other silent, and the phone's next reload failed
    # with net::ERR_TIMED_OUT / its offers got no answer (a rig fault that looked like the app's).
    # A loop that stops ticking for 5 s leaves every thread's stack in <log>.stack (faulthandler's
    # own C thread: it needs no GIL, so a spin inside the ssl module is caught too).
    stack = open(logpath + ".stack", "a")

    async def heartbeat():
        while True:
            faulthandler.dump_traceback_later(5, file=stack)
            await asyncio.sleep(0.5)

    async def run():
        asyncio.get_running_loop().create_task(heartbeat())
        srv = await asyncio.start_server(one, *parse(listen))
        print(f"vps-eye: {listen} → {ap}, decrypted bytes → {logpath}", flush=True)
        async with srv:
            await srv.serve_forever()

    asyncio.run(run())


if __name__ == "__main__":
    if len(sys.argv) != 7:
        print(__doc__.splitlines()[0], file=sys.stderr)
        sys.exit(64)
    main(*sys.argv[1:])
