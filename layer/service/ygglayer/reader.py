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


FIRST_KEY = re.compile(rb'\[\{("(?:[^"\\]|\\.)*":)')


def parse_rows(body, cache, slim):
    """A large list of objects of which few change between two reads: only the rows that moved are
    parsed, and of each only what `slim` keeps is held. `cache`: {row bytes: kept}.

    The list is cut where one object ends and the next begins with the same first key. Inside a string
    that text cannot be (a quote is escaped there), and a cut inside a nested list leaves a piece with
    an unclosed bracket, which does not parse: then, as for any other shape, the whole list is parsed."""
    head = FIRST_KEY.match(body)
    if head and body.endswith(b"}]"):
        key = head.group(1)
        kept, out = {}, []
        try:
            for piece in body[head.end():-2].split(b"},{" + key):
                row = cache.get(piece)
                if row is None:
                    row = slim(json.loads(b"{" + key + piece + b"}"))
                kept[piece] = row
                out.append(row)
        except ValueError:
            pass
        else:
            cache.clear()
            cache.update(kept)
            return out
    cache.clear()
    value = json.loads(body)
    return [slim(row) for row in value] if isinstance(value, list) else value


def get_json(url, timeout=6.0, last=None, slim=None):
    """The JSON at `url`, or None. See `fetch`."""
    return fetch(url, timeout, last, slim)[1]


def fetch(url, timeout=6.0, last=None, slim=None):
    """(HTTP status or None, the JSON or None). `timeout` bounds the whole read, not each packet.
    `last`: a dict kept by the caller of a large read; the same bytes are not parsed twice, and with
    `slim` (a list of objects: `parse_rows`) neither is the same row."""
    status = None
    deadline = time.monotonic() + timeout
    conn = None
    try:
        conn, path = _connect(url, timeout)
        conn.request("GET", path, headers={"Accept": "application/json", "User-Agent": "ygg-layer"})
        sock = conn.sock
        res = conn.getresponse()
        status = res.status
        if res.status != 200:
            return status, None
        chunks, size = [], 0
        while True:
            left = deadline - time.monotonic()
            if left <= 0 or size > LIMIT:
                return status, None
            if sock.fileno() != -1:
                sock.settimeout(left)
            chunk = res.read1(1 << 16)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        if res.length:  # the server hung up before the announced end
            return status, None
        body = b"".join(chunks)
        if last is None:
            return status, json.loads(body)
        if last.get("body") != body:
            value = parse_rows(body, last.setdefault("rows", {}), slim) if slim else json.loads(body)
            last.update(value=value, body=body)
        return status, last["value"]
    except (OSError, ValueError, http.client.HTTPException, RecursionError):
        return status, None
    finally:
        if conn:
            conn.close()


def get_page(url, timeout=3.0):
    """(HTTP status or None, the first MB of the body)."""
    conn = None
    try:
        conn, path = _connect(url, timeout)
        conn.request("GET", path, headers={"Accept": "text/html", "User-Agent": "ygg-layer"})
        res = conn.getresponse()
        return res.status, res.read(1 << 20)
    except (OSError, ValueError, http.client.HTTPException):
        return None, b""
    finally:
        if conn:
            conn.close()


def follow_events(url, on_change, stopped):
    """Call `on_change` for every event that matters, until `stopped` is set. Reconnects.
    `url`: the address, or a function that says it ("" while it is not known)."""
    wait = 1.0
    while not stopped.is_set():
        conn, now = None, url() if callable(url) else url
        if not now:
            stopped.wait(1)
            continue
        try:
            conn, path = _connect(now, 60)  # the brain sends a keep-alive well inside this
            conn.request("GET", path, headers={"Accept": "text/event-stream", "User-Agent": "ygg-layer"})
            res = conn.getresponse()
            if res.status == 200:
                wait = 1.0
                on_change()  # (re)connected: something may have happened meanwhile
                while not stopped.is_set():
                    line = res.readline(1 << 20)
                    if callable(url) and url() != now:
                        break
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
