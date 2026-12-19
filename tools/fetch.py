#!/usr/bin/env python3
"""fetch a public page and print it as plain text. usage: fetch.py <url> [grep-regex] [context-chars]
Generic User-Agent, no personal details. Saves the raw body under probe/pages/."""
import sys, re, html, hashlib, os, urllib.request
UA = "worldtree-data/0.1 (+https://veraldar.org)"
url = sys.argv[1]; pat = sys.argv[2] if len(sys.argv) > 2 else None; ctx = int(sys.argv[3]) if len(sys.argv) > 3 else 220
req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/json,*/*"})
try:
    with urllib.request.urlopen(req, timeout=45) as r:
        body = r.read(); status = r.status; ctype = r.headers.get("content-type", "")
except urllib.error.HTTPError as e:
    print("HTTP", e.code, url); sys.exit(1)
except Exception as e:
    print("ERR", str(e)[:200], url); sys.exit(1)
os.makedirs(os.path.expanduser("~/Work/evolution-architect/probe/pages"), exist_ok=True)
fn = os.path.expanduser("~/Work/evolution-architect/probe/pages/" + hashlib.sha1(url.encode()).hexdigest()[:12])
open(fn, "wb").write(body)
t = body.decode("utf-8", "replace")
if "html" in ctype or t.lstrip()[:1] == "<":
    t = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?</\1>", " ", t)
    t = re.sub(r"(?s)<[^>]+>", " ", t); t = html.unescape(t)
t = re.sub(r"[ \t\r\f\v]+", " ", t); t = re.sub(r"\n\s*\n+", "\n", t)
print("HTTP", status, len(body), "bytes", ctype, "->", fn)
if pat:
    seen = 0
    for m in re.finditer(pat, t, flags=re.I):
        s = max(0, m.start() - ctx); e = min(len(t), m.end() + ctx)
        print("…" + t[s:e].replace("\n", " ") + "…\n"); seen += 1
        if seen >= 14: break
    if not seen: print("(no match for", pat, ")")
else:
    print(t[:6000])
