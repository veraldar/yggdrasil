#!/usr/bin/env python3
"""rootjoin-v1-test — what `rootjoin-v1.py enroll` tells whoever runs it (a stand-in trunk on loopback, ~10 s).

A session that installs a root passes on what the installer prints. The 6-digit code rotates every 5 minutes, so a
code sent to a phone is dead when it is opened (12-26: 101900, 183518, 219628). The request itself waits 30 minutes
on the roots page. So with nobody at the screen (stdout is a pipe) the installer names that page and the time it
closes, and never tells to send a code. A terminal and the Windows installer's window (--qr-png) keep code + QR.

    python3 root/install/rootjoin-v1-test.py          exit 0 = all green
"""
import json, os, pty, re, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HELPER = os.environ.get("ROOTJOIN_V1") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "rootjoin-v1.py")
CODES = ["101900", "183518"]
FAILED = []


def check(name, ok, detail=""):
    print("%s %s%s" % ("ok  " if ok else "FAIL", name, "" if ok else "\n     " + str(detail)))
    if not ok:
        FAILED.append(name)


class Trunk(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, has_roots=True):
        super().__init__(("127.0.0.1", 0), Handler)
        self.has_roots, self.polls = has_roots, 0
        self.url = "http://127.0.0.1:%d" % self.server_port
        threading.Thread(target=self.serve_forever, daemon=True).start()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, body, status=200):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/t/state":
            return self.reply({"claimed": True, "has_roots": self.server.has_roots})
        self.reply({"error": "no"}, 404)

    def do_POST(self):
        self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path == "/t/roots/enroll":
            return self.reply({"id": "enr_unit", "poll_secret": "bfne-unit", "poll_every_s": 2, "code": CODES[0],
                               "approve_url": self.server.url + "/auth/root?e=enr_unit",
                               "code_expires_in": 120, "expires_in": 1800, "wg_fp": "AAAA"})
        # two polls with a rotating code, then the owner's approval
        self.server.polls += 1
        if self.server.polls <= len(CODES):
            return self.reply({"status": "pending", "code": CODES[self.server.polls - 1], "code_expires_in": 120, "expires_in": 1790})
        self.reply({"status": "approved", "root_id": "rt_unit", "name": "sif", "wg_addr": "10.0.0.2", "wg_net": "10.0.0.0/24",
                    "trunk": {"url": self.server.url, "trunk_id": "t", "trunk_key": "k" * 43}, "peer_token": "ygp-unit", "directory": {}})


def enroll(trunk, tty=False, extra=(), browser=False):
    with tempfile.TemporaryDirectory() as d:
        env = {"PATH": os.environ["PATH"], "HOME": d, "JOIN_NO_QRENCODE": "1"}
        if browser:
            env["BROWSER"] = "true"
        cmd = [sys.executable, HELPER, "enroll", "--state", d, "--trunk", trunk.url, "--name", "sif", "--os", "linux", "--host", "mac",
               "--arch", "x86_64", "--root-pub", "rp", "--wg-pub", "wp", "--dtls-fp", "sha-256 AB", *[x.replace("@", d) for x in extra]]
        if not tty:
            r = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=40)
            return r.returncode, r.stdout + r.stderr
        m, s = pty.openpty()
        p = subprocess.Popen(cmd, env=env, stdin=s, stdout=s, stderr=s, close_fds=True)
        os.close(s)
        out = b""
        while True:
            try:
                b = os.read(m, 65536)
            except OSError:
                break
            if not b:
                break
            out += b
        os.close(m)
        return p.wait(timeout=10), out.decode(errors="replace")


def main():
    if sys.platform == "darwin":
        sys.exit("run it on Linux (the Mac's `open` would start a browser)")
    runs = {
        "session": dict(t=Trunk()),
        "first": dict(t=Trunk(has_roots=False)),
        "browser": dict(t=Trunk(), browser=True),
        "tty": dict(t=Trunk(), tty=True),
        "window": dict(t=Trunk(), extra=("--qr-png", "@/qr.png")),
    }
    got = {}

    def one(k, a):
        t = a.pop("t")
        got[k] = (t.url, *enroll(t, **a))

    threads = [threading.Thread(target=one, args=(k, a)) for k, a in runs.items()]
    [t.start() for t in threads]
    [t.join() for t in threads]

    for k in runs:
        check("%s: approved, exit 0" % k, k in got and got[k][1] == 0, got.get(k))
    for k in ("session", "browser"):
        url, _, out = got[k]
        check("%s: names the roots page" % k, re.search(re.escape(url) + r"/roots(\s|$)", out), out)
        check("%s: says until when the request waits" % k, re.search(r"until \d\d:\d\d\b.*30 min", out), out)
        check("%s: says who may approve" % k, "admin device" in out and "2FA" in out, out)
        check("%s: does not send anyone to the code page" % k, "/add-root" not in out, out)
        check("%s: no link that carries a code" % k, "#c=" not in out, out)
        check("%s: says not to send the code" % k, re.search(r"do not send .*code", out, re.I), out)
        check("%s: each code comes with its end" % k, all(re.search(c + r".*until \d\d:\d\d:\d\d", out) for c in CODES), out)
    url, _, out = got["first"]
    check("first root (no app yet): the approval page itself", url + "/auth/root?e=enr_unit" in out and "/roots " not in out, out)
    check("first root: no code in the link", "#c=" not in out, out)
    for k in ("tty", "window"):
        url, _, out = got[k]
        # win/wsl-bootstrap.sh watch_join reads this very line
        check("%s: someone looks at the screen: code + QR as before" % k,
              re.search(r"code:\s+101900\s+.*admin device", out) and "#c=101900" in out and "/add-root" in out, out)
    print("rootjoin-v1-test: %d failed" % len(FAILED))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
