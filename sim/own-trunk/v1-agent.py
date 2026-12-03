#!/usr/bin/env python3
"""v1-agent.py — scripted agent for G4.1 (sim/own-trunk-e2e.sh).

Subcommands:
  claim   --url https://trunk --code 123456 --cookies cookies.json [--cacert CA]
          POST /t/claim/begin → approve → signup → totp/confirm; writes cookies.json (0600).
  approve --url https://trunk --cookies cookies.json [--name NAME] [--timeout 60] [--cacert CA]
          Polls GET /t/roots/pending until an enrollment appears, approves it (with Origin),
          prints the approved enrollment id.
  roots   --url https://trunk --cookies cookies.json [--cacert CA]
          GET /t/roots → prints JSON.
  door    --url https://trunk --cookies cookies.json [--path /api/build] [--tries 20] [--cacert CA]
  ice     --url https://trunk --cookies cookies.json [--tries 5] [--cacert CA]
          a phone's direct channel up to DTLS: POST /offer through the trunk (the device cookie), then an ICE
          Binding request (USERNAME, PRIORITY, ICE-CONTROLLING, MESSAGE-INTEGRITY, FINGERPRINT), RFC 4571-framed,
          to the root's advertised TCP candidate (<trunk>:443) — exit 0 when the ROOT answers Binding Success.
          GET PATH as the signed-in device: what the trunk's door relays from the root. Prints
          "<status> <content-type> <first 120 bytes>"; retries (1 s) until 200 or --tries run out.
"""
import argparse, base64, hashlib, hmac, json, os, ssl, struct, sys, time, urllib.error, urllib.parse, urllib.request


def totp_now(secret_b32):
    pad = "=" * ((8 - len(secret_b32) % 8) % 8)
    key = base64.b32decode(secret_b32.upper() + pad)
    step = int(time.time()) // 30
    mac = hmac.new(key, struct.pack(">Q", step), hashlib.sha1).digest()
    off = mac[-1] & 0x0F
    num = struct.unpack(">I", mac[off : off + 4])[0] & 0x7FFFFFFF
    return "%06d" % (num % 1_000_000)


class Client:
    def __init__(self, url, cacert=None, cookies=None):
        self.url = url.rstrip("/")
        o = urllib.parse.urlsplit(self.url)
        self.origin = f"{o.scheme}://{o.netloc}"
        self.cookies = dict(cookies or {})
        self.ctx = ssl.create_default_context(cafile=cacert) if cacert else ssl.create_default_context()

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        h = {"accept": "application/json", "user-agent": "own-trunk-e2e/1"}
        if data is not None:
            h["content-type"] = "application/json"
            h["origin"] = self.origin
        if self.cookies:
            h["cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, context=self.ctx, timeout=20) as r:
                st, raw, hdrs = r.status, r.read(), r.headers
        except urllib.error.HTTPError as e:
            st, raw, hdrs = e.code, e.read(), e.headers
        for sc in hdrs.get_all("Set-Cookie") or []:
            kv = sc.split(";", 1)[0]
            if "=" in kv:
                k, v = kv.split("=", 1)
                self.cookies[k.strip()] = v.strip()
        try:
            js = json.loads(raw.decode() or "{}")
        except ValueError:
            js = {"raw": raw.decode(errors="replace")}
        return st, js


def cmd_claim(args):
    c = Client(args.url, args.cacert)
    st, r = c.req("POST", "/t/claim/begin", {"code": args.code.replace("-", "").strip()})
    if st != 200 or "ticket" not in r:
        sys.exit(f"claim/begin failed: {st} {r}")
    ticket = r["ticket"]
    st, r = c.req("POST", "/t/claim/approve", {"ticket": ticket})
    if st != 200:
        sys.exit(f"claim/approve failed: {st} {r}")
    st, r = c.req("POST", "/t/auth/signup", {
        "ticket": ticket,
        "email": args.email,
        "password": args.password,
    })
    if st != 200 or "secret" not in r:
        sys.exit(f"auth/signup failed: {st} {r}")
    code = totp_now(r["secret"])
    st, r = c.req("POST", "/t/auth/totp/confirm", {"ticket": ticket, "code": code})
    if st != 200 or len(r.get("recovery_codes", [])) != 10:
        sys.exit(f"auth/totp/confirm failed: {st} {r}")
    fd = os.open(args.cookies, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(c.cookies, f)
    print(json.dumps({"claimed": True, "recovery_count": len(r["recovery_codes"])}))


def cmd_approve(args):
    cookies = json.load(open(args.cookies))
    c = Client(args.url, args.cacert, cookies)
    deadline = time.time() + args.timeout
    while time.time() < deadline:
        st, pending = c.req("GET", "/t/roots/pending")
        if st == 200 and isinstance(pending, list) and pending:
            item = pending[0]
            eid = item["id"]
            body = {}
            if args.name:
                body["name"] = args.name
            st2, r2 = c.req("POST", f"/t/roots/enroll/{eid}/approve", body)
            if st2 == 200:
                print(json.dumps({"approved": eid, "result": r2}))
                return
            sys.exit(f"approve {eid} failed: {st2} {r2}")
        time.sleep(0.5)
    sys.exit("timeout waiting for pending root enrollment")


def cmd_roots(args):
    cookies = json.load(open(args.cookies))
    c = Client(args.url, args.cacert, cookies)
    st, r = c.req("GET", "/t/roots")
    if st != 200:
        sys.exit(f"GET /t/roots failed: {st} {r}")
    print(json.dumps(r))


def cmd_door(args):
    cookies = json.load(open(args.cookies))
    ctx = ssl.create_default_context(cafile=args.cacert) if args.cacert else ssl.create_default_context()
    h = {"user-agent": "own-trunk-e2e/1", "cookie": "; ".join(f"{k}={v}" for k, v in cookies.items())}
    line = ""
    for i in range(max(1, args.tries)):
        req = urllib.request.Request(args.url.rstrip("/") + args.path, headers=h)
        try:
            with urllib.request.urlopen(req, context=ctx, timeout=20) as r:
                st, raw, ct = r.status, r.read(), r.headers.get("content-type", "")
        except urllib.error.HTTPError as e:
            st, raw, ct = e.code, e.read(), e.headers.get("content-type", "")
        except Exception as e:  # noqa: BLE001 — a rig probe: say what happened
            st, raw, ct = 0, str(e).encode(), ""
        line = "%s %s %s" % (st, ct.split(";")[0] or "-", raw[:120].decode(errors="replace").replace("\n", " "))
        if st == 200:
            break
        time.sleep(1)
    print(line)


def _stun(kind, tid, attrs, pwd=None):
    """A STUN message: attrs [(type, value)], then MESSAGE-INTEGRITY (key = pwd) and FINGERPRINT."""
    body = b""
    for t, v in attrs:
        body += struct.pack(">HH", t, len(v)) + v + b"\0" * ((4 - len(v) % 4) % 4)
    if pwd is not None:
        head = struct.pack(">HHI", kind, len(body) + 24, 0x2112A442) + tid
        mi = hmac.new(pwd.encode(), head + body, hashlib.sha1).digest()
        body += struct.pack(">HH", 0x0008, 20) + mi
    head = struct.pack(">HHI", kind, len(body) + 8, 0x2112A442) + tid
    import zlib
    fp = (zlib.crc32(head + body) ^ 0x5354554E) & 0xFFFFFFFF
    body += struct.pack(">HHI", 0x8028, 4, fp)
    return struct.pack(">HHI", kind, len(body), 0x2112A442) + tid + body


def _read_exact(sock, n):
    b = b""
    while len(b) < n:
        chunk = sock.recv(n - len(b))
        if not chunk:
            raise ConnectionError("closed after %d of %d bytes" % (len(b), n))
        b += chunk
    return b


def cmd_ice(args):
    import random, socket, string
    cookies = json.load(open(args.cookies))
    c = Client(args.url, args.cacert, cookies)
    last = "no try"
    for attempt in range(max(1, args.tries)):
        uf = "".join(random.choice(string.ascii_letters + string.digits) for _ in range(8))
        pw = "".join(random.choice(string.ascii_letters + string.digits) for _ in range(24))
        fpr = ":".join("%02X" % random.randrange(256) for _ in range(32))
        offer = "\r\n".join([
            "v=0", "o=- %d 2 IN IP4 127.0.0.1" % random.randrange(1 << 40), "s=-", "t=0 0", "a=group:BUNDLE 0",
            "a=msid-semantic: WMS", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
            "a=ice-ufrag:" + uf, "a=ice-pwd:" + pw, "a=ice-options:trickle", "a=fingerprint:sha-256 " + fpr,
            "a=setup:actpass", "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144", ""])
        st, ans = c.req("POST", "/offer", {"sdp": offer})
        sdp = ans.get("sdp", "") if isinstance(ans, dict) else ""
        if st != 200 or not sdp:
            last = "POST /offer → %s %s" % (st, json.dumps(ans)[:200])
            time.sleep(1)
            continue
        ruf = next((l.split(":", 1)[1].strip() for l in sdp.splitlines() if l.startswith("a=ice-ufrag:")), "")
        rpw = next((l.split(":", 1)[1].strip() for l in sdp.splitlines() if l.startswith("a=ice-pwd:")), "")
        tcp = [l for l in sdp.splitlines() if l.startswith("a=candidate:") and " tcp " in l.lower() and "passive" in l]
        if not (ruf and rpw and tcp):
            last = "the answer has no ufrag/pwd/passive TCP candidate: %s" % sdp.replace("\r\n", " | ")[:300]
            break
        f = tcp[0].split()
        host, port = f[4], int(f[5])
        tid = os.urandom(12)
        req = _stun(0x0001, tid, [(0x0006, ("%s:%s" % (ruf, uf)).encode()), (0x0024, struct.pack(">I", 1853824767)),
                                  (0x802A, os.urandom(8))], pwd=rpw)
        t0 = time.time()
        try:
            with socket.create_connection((host, port), timeout=10) as sk:
                sk.settimeout(10)
                sk.sendall(struct.pack(">H", len(req)) + req)
                n = struct.unpack(">H", _read_exact(sk, 2))[0]
                resp = _read_exact(sk, n)
        except Exception as e:  # noqa: BLE001 — a rig probe: say what happened
            last = "ICE-TCP to the root's candidate %s:%d: %s: %s" % (host, port, type(e).__name__, e)
            time.sleep(1)
            continue
        kind = struct.unpack(">H", resp[:2])[0]
        if resp[8:20] != tid:
            last = "a STUN answer for another transaction"
            continue
        if kind != 0x0101:
            last = "STUN answer 0x%04x, not Binding Success" % kind
            continue
        print(json.dumps({"ok": True, "candidate": "%s:%d" % (host, port), "root_ufrag": ruf, "ms": int((time.time() - t0) * 1000), "try": attempt + 1}))
        return
    sys.exit("ice: " + last)


def main():
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    p1 = sub.add_parser("claim")
    p1.add_argument("--url", required=True)
    p1.add_argument("--code", required=True)
    p1.add_argument("--cookies", required=True)
    p1.add_argument("--cacert")
    p1.add_argument("--email", default="owner@tree.test")
    p1.add_argument("--password", default="correct-horse-battery-staple-99!")
    p1.set_defaults(fn=cmd_claim)

    p2 = sub.add_parser("approve")
    p2.add_argument("--url", required=True)
    p2.add_argument("--cookies", required=True)
    p2.add_argument("--name")
    p2.add_argument("--timeout", type=int, default=60)
    p2.add_argument("--cacert")
    p2.set_defaults(fn=cmd_approve)

    p3 = sub.add_parser("roots")
    p3.add_argument("--url", required=True)
    p3.add_argument("--cookies", required=True)
    p3.add_argument("--cacert")
    p3.set_defaults(fn=cmd_roots)

    p4 = sub.add_parser("door")
    p4.add_argument("--url", required=True)
    p4.add_argument("--cookies", required=True)
    p4.add_argument("--path", default="/api/build")
    p4.add_argument("--tries", type=int, default=20)
    p4.add_argument("--cacert")
    p4.set_defaults(fn=cmd_door)

    p5 = sub.add_parser("ice")
    p5.add_argument("--url", required=True)
    p5.add_argument("--cookies", required=True)
    p5.add_argument("--tries", type=int, default=5)
    p5.add_argument("--cacert")
    p5.set_defaults(fn=cmd_ice)

    args = p.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
