#!/usr/bin/env python3
"""ONLY for `walk.py --fake-app-door`: stands in for the app's /api/roots, which v1.2.2 in `devices`
mode refuses to anything but a paired device. It answers from the brain, so that the rest of the walk
can be run behind that first fault. A walk that used it says so."""
import json
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BRAIN, APP = "http://127.0.0.1:4100", "http://127.0.0.1:8082"


def get(url):
    with urllib.request.urlopen(url, timeout=5) as r:
        return json.load(r)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        try:
            if self.path == "/api/roots":
                me = get(BRAIN + "/root")
                hw = me.get("hardware") or {}
                home = {"name": me["name"], "os": hw.get("os"), "arch": hw.get("arch"), "cpus": hw.get("cpus"),
                        "mem_gb": hw.get("mem_gb"), "running": (me.get("load") or {}).get("running", 0),
                        "main": me.get("main"), "models": me.get("models") or []}
                return self.send(200, {"home": home, "roots": [], "joins": []})
            if self.path == "/api/build":
                return self.send(200, get(APP + "/api/build"))
        except Exception as error:  # the root is down: say what the app would, no home
            return self.send(502, {"error": type(error).__name__})
        self.send_response(302)
        self.send_header("Location", APP + self.path)
        self.end_headers()

    def send(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


ThreadingHTTPServer(("127.0.0.1", 8101), Handler).serve_forever()
