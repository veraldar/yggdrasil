"""A fake home app and brain on one loopback port: the few GETs the layer makes, and the event stream."""
import json
import queue
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def session(sid, title, status="working", needs="", proxy=None, archived=False, **card):
    return {"id": sid, "title": title, "archived": archived, "proxy": proxy or sid, "card": {"status": status, "needs": needs, **card}}


def root(rid, name=None, **extra):
    now = int(time.time() * 1000)
    base = {
        "id": rid, "name": name or rid, "os": "linux", "arch": "aarch64", "cpus": 4, "mem_gb": 3, "host": "shelf",
        "wg_fp": "a1b2-c3d4-e5f6", "reachable": True, "seen": now, "running": 0, "theme": "control",
        "main": f"ses_main_{rid}", "main_proxy": f"ses_proxy_{rid}", "models": ["m1", "m2"],
        "build": {"id": "b1", "describe": "v1.2.1-10"}, "behind": True,
    }
    return {**base, **extra}


class Fake:
    """Change the attributes; the server answers from them."""

    def __init__(self):
        self.home = {"name": "oak", "os": "linux", "arch": "x86_64", "cpus": 16, "mem_gb": 30, "running": 2,
                     "theme": "utopia", "main": "ses_main", "models": ["m1"]}
        self.roots = [root("ash", host="studio", os="macos", mem_gb=0), root("elm")]
        self.tree = []
        self.sessions = {"ash": [], "elm": []}
        self.usage = {"claude": {"pct": 38, "resets_at": 1798286400000, "windows": [{"label": "week", "pct": 38, "resets_at": 1798286400000}]}}
        self.delay = {}  # path -> seconds
        self.fail = set()  # paths answered 500
        self.build = {"id": "b1", "ttsVoice": "serena"}  # the app's own build, with its trunk's address when it has one
        self.home_null = False  # the app is up but cannot ask its brain
        self.paired_only = False  # an app with pairing on: its overview is for a paired device
        self.refusal = 403  # what such an app answers a device that is not paired
        self.app_layer = None  # (status, html) of the app's GET /layer; None: 404
        self.hits = []
        self.streams = []
        self.server = None
        self.host = "127.0.0.1"
        self.port = 0

    def answer(self, path):
        if path == "/api/roots":
            if self.home_null:
                return {"home": None, "roots": [dict(r, reachable=False, running=0) for r in self.roots]}
            return {"home": self.home, "roots": self.roots, "joins": []}
        if path == "/api/build":
            return self.build
        if path == "/root":
            return self.brain_says()
        if path == "/tree":
            return self.tree
        if path == "/usage":
            return self.usage
        if path.startswith("/root/") and path.endswith("/sessions"):
            rid = path.split("/")[2]
            r = next((r for r in self.roots if r["id"] == rid), None)
            if r is None:
                return None
            return {"root": rid, "reachable": r["reachable"], "sessions": self.sessions.get(rid, [])}
        return None

    def brain_says(self):
        """GET /root as a v1.2.2 brain answers it: the home root and the ones joined to it."""
        home = self.home
        models = lambda names: [{"id": m, "tier": "full"} for m in names]
        return {
            "name": home["name"], "label": home["name"], "note": "", "home": None, "main": home["main"], "theme": home["theme"],
            "build": {"id": "b2", "describe": "v1.2.2-1"}, "load": {"running": home["running"], "sessions": 3},
            "hardware": {k: home[k] for k in ("os", "arch", "cpus", "mem_gb")}, "models": models(home["models"]),
            "peers": [r["id"] for r in self.roots],
            "roots": [dict({k: v for k, v in r.items() if k not in ("id", "name", "host", "wg_fp", "models")},
                           name=r["id"], label=r["name"], models=models(r["models"])) for r in self.roots],
        }

    def event(self, kind="tree.updated"):
        for q in list(self.streams):
            q.put(kind)

    def start(self):
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                fake.hits.append((time.monotonic(), self.path))
                if self.path == "/event":
                    return self.stream()
                time.sleep(fake.delay.get(self.path, 0))
                if self.path == "/layer" and fake.app_layer:
                    status, html = fake.app_layer
                    self.send_response(status)
                    self.send_header("Content-Type", "text/html")
                    self.send_header("Content-Length", str(len(html.encode())))
                    self.end_headers()
                    self.wfile.write(html.encode())
                    return
                data = None if self.path in fake.fail else fake.answer(self.path)
                status = 500 if self.path in fake.fail else 200 if data is not None else 404
                if fake.paired_only and self.path == "/api/roots":
                    status, data = fake.refusal, {"error": "a paired device sees the roots"}
                body = json.dumps(data).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except OSError:
                    pass

            def stream(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                q = queue.Queue()
                fake.streams.append(q)
                try:
                    while True:
                        kind = q.get()
                        if kind is None:
                            return
                        self.wfile.write(b'data: {"properties":{},"type":"%s"}\n\n' % kind.encode())
                        self.wfile.flush()
                except OSError:
                    pass
                finally:
                    fake.streams.remove(q)

        class Server(ThreadingHTTPServer):
            daemon_threads = True
            block_on_close = False

            def handle_error(self, *a):
                pass

        self.server = Server((self.host, self.port), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        return self

    @property
    def url(self):
        return f"http://{self.host}:{self.port}"

    def stop(self):
        if self.server:
            for q in list(self.streams):
                q.put(None)
            self.server.shutdown()
            self.server.server_close()
            self.server = None
