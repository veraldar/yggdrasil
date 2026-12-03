#!/usr/bin/env python3
"""stun-tcp.py ADDR:PORT… — the far end of an ICE-TCP candidate (RFC 4571 framing): accepts, answers every STUN
Binding request with a Binding Success (XOR-MAPPED-ADDRESS, MESSAGE-INTEGRITY with the rig's ice-pwd, FINGERPRINT),
and logs one JSON line per event to stdout: {"ev": "listen|conn|bind", "at": "ADDR:PORT", …}."""
import hashlib, hmac, json, socket, struct, sys, threading, zlib

PWD = b"rigpasswordrigpassword12"   # the answer SDP's a=ice-pwd (page.cjs)
lock = threading.Lock()


def log(**k):
    with lock:
        print(json.dumps(k), flush=True)


def xor_addr(ip, port, tid):
    fam = socket.AF_INET6 if ":" in ip else socket.AF_INET
    raw = socket.inet_pton(fam, ip)
    key = struct.pack(">I", 0x2112A442) + tid
    x = bytes(b ^ key[i] for i, b in enumerate(raw))
    return struct.pack(">BBH", 0, 1 if fam == socket.AF_INET else 2, port ^ 0x2112) + x


def success(tid, peer):
    attrs = [(0x0020, xor_addr(peer[0], peer[1], tid))]
    body = b"".join(struct.pack(">HH", t, len(v)) + v for t, v in attrs)
    head = struct.pack(">HHI", 0x0101, len(body) + 24, 0x2112A442) + tid
    body += struct.pack(">HH", 0x0008, 20) + hmac.new(PWD, head + body, hashlib.sha1).digest()
    head = struct.pack(">HHI", 0x0101, len(body) + 8, 0x2112A442) + tid
    body += struct.pack(">HHI", 0x8028, 4, (zlib.crc32(head + body) ^ 0x5354554E) & 0xFFFFFFFF)
    return struct.pack(">HHI", 0x0101, len(body), 0x2112A442) + tid + body


def serve(conn, peer, at):
    log(ev="conn", at=at, peer="%s:%d" % peer[:2])
    buf = b""
    try:
        while True:
            d = conn.recv(4096)
            if not d:
                return
            buf += d
            while len(buf) >= 2 and len(buf) >= 2 + struct.unpack(">H", buf[:2])[0]:
                n = struct.unpack(">H", buf[:2])[0]
                msg, buf = buf[2:2 + n], buf[2 + n:]
                if len(msg) >= 20 and msg[4:8] == b"\x21\x12\xa4\x42" and struct.unpack(">H", msg[:2])[0] == 0x0001:
                    log(ev="bind", at=at)
                    r = success(msg[8:20], peer)
                    conn.sendall(struct.pack(">H", len(r)) + r)
    except OSError:
        return


def listen(at):
    host, port = at.rsplit(":", 1)
    host = host.strip("[]")
    s = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((host, int(port)))
    s.listen(16)
    log(ev="listen", at=at)
    while True:
        c, p = s.accept()
        threading.Thread(target=serve, args=(c, p, at), daemon=True).start()


for a in sys.argv[1:]:
    threading.Thread(target=listen, args=(a,), daemon=True).start()
threading.Event().wait()
