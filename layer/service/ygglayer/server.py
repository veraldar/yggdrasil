"""127.0.0.1 only: the snapshot and the page. GET and HEAD, nothing else."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from . import page
from .config import page_url, read_json

LOOPBACK = ("127.0.0.1", "localhost", "[::1]")
DOOR_PATHS = ("/roots/", "/session/", "/trunk")


def host_ok(header, cfg):
    """Only loopback or a configured name: a page elsewhere must not read this through DNS tricks."""
    host = (header or "").strip().lower()
    name = host[: host.find("]") + 1] if host.startswith("[") else host.split(":")[0]
    configured = {h.lower() for h in cfg["hosts"] if isinstance(h, str)}
    configured |= {urlsplit(u).netloc.lower() for u in (cfg["door"], page_url(cfg))}
    return name in LOOPBACK or host in configured or name in configured


class Handler(BaseHTTPRequestHandler):
    timeout = 30

    def version_string(self):
        return "ygg-layer"

    def log_message(self, *args):
        pass

    def reply(self, status, body=b"", kind="text/plain; charset=utf-8", headers=()):
        self.send_response(status)
        for name, value in (
            ("Content-Type", kind), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
            ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"), *headers,
        ):
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        cfg, paths = self.server.cfg, self.server.paths
        if not host_ok(self.headers.get("Host"), cfg):
            return self.reply(403, b"this host name is not allowed\n")
        path = urlsplit(self.path).path
        view = path[len("/layer"):].strip("/") if path == "/layer" or path.startswith("/layer/") else None
        if path == "/v1.json":
            try:
                return self.reply(200, paths.snapshot.read_bytes(), "application/json")
            except OSError:
                return self.reply(503, json.dumps({"error": "nothing read yet"}).encode(), "application/json")
        if view in page.VIEWS:
            chosen = read_json(paths.chosen) or {}
            snapshot = read_json(paths.snapshot)
            # the snapshot of a root the layer was of before is not shown as this one's
            if not any(r.get("home") and r.get("id") == chosen.get("name") for r in (snapshot or {}).get("roots", [])):
                snapshot = None
            html = page.render(snapshot, view, cfg["door"])
            # which brain this page is of, always: an app passes it on only when that is its own
            whose = [("Ygg-Layer-Brain", chosen.get("brain") or cfg["brain"] or "unknown")]
            return self.reply(200, html.encode("utf-8", "replace"), "text/html; charset=utf-8", [("Content-Security-Policy", page.CSP), *whose])
        # the page's links are the door's paths; asked for here (no door in front) they go there
        if self.path.startswith(DOOR_PATHS) and urlsplit(cfg["door"]).netloc != self.headers.get("Host"):
            return self.reply(302, headers=[("Location", cfg["door"] + self.path)])
        return self.reply(404, b"not found\n")

    do_HEAD = do_GET


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, paths, cfg):
        self.paths, self.cfg = paths, cfg
        super().__init__(("127.0.0.1", cfg["port"]), Handler)

    def handle_error(self, request, client_address):
        pass  # a reader that hung up
