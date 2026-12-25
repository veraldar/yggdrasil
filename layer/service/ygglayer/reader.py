"""Loopback reads only, GET only."""
import http.client
import json
import re
import time
from urllib.parse import urlsplit

LIMIT = 32 * 1024 * 1024
# event types that can change what the layer shows (the brain writes `type` last)
EVENTS = re.compile(rb'"type":\s*"(tree\.updated|root\.updated|session\.(?:updated|created|deleted|idle|status))"\s*\}\s*$')


def _connect(url, timeout):
    u = urlsplit(url)
    cls = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
    return cls(u.hostname, u.port, timeout=timeout), (u.path or "/") + (f"?{u.query}" if u.query else "")


def get_json(url, timeout=6.0, last=None):
    """The JSON at `url`, or None. `timeout` bounds the whole read, not each packet.
    `last`: a dict kept by the caller of a large read; the same bytes are not parsed twice."""
    deadline = time.monotonic() + timeout
    conn = None
    try:
        conn, path = _connect(url, timeout)
        conn.request("GET", path, headers={"Accept": "application/json", "User-Agent": "ygg-layer"})
        sock = conn.sock
        res = conn.getresponse()
        if res.status != 200:
            return None
        chunks, size = [], 0
        while True:
            left = deadline - time.monotonic()
            if left <= 0 or size > LIMIT:
                return None
            if sock.fileno() != -1:
                sock.settimeout(left)
            chunk = res.read1(1 << 16)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        if res.length:  # the server hung up before the announced end
            return None
        body = b"".join(chunks)
        if last is None:
            return json.loads(body)
        if last.get("body") != body:
            last.update(value=json.loads(body), body=body)
        return last["value"]
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        return None
    finally:
        if conn:
            conn.close()


def follow_events(url, on_change, stopped):
    """Call `on_change` for every event that matters, until `stopped` is set. Reconnects."""
    wait = 1.0
    while not stopped.is_set():
        conn = None
        try:
            conn, path = _connect(url, 60)  # the brain sends a keep-alive well inside this
            conn.request("GET", path, headers={"Accept": "text/event-stream", "User-Agent": "ygg-layer"})
            res = conn.getresponse()
            if res.status == 200:
                wait = 1.0
                on_change()  # (re)connected: something may have happened meanwhile
                while not stopped.is_set():
                    line = res.readline(1 << 20)
                    if not line:
                        break
                    if line.startswith(b"data:") and EVENTS.search(line[-120:]):
                        on_change()
        except (OSError, http.client.HTTPException):
            pass
        finally:
            if conn:
                conn.close()
        stopped.wait(wait)
        wait = min(wait * 2, 30)
