#!/usr/bin/env python3
"""Paced keyless GitHub search probes. usage: gh.py <kind commits|issues|repositories> <out.json> <label=query>...
Keeps under the keyless 10 search requests a minute (one request every 7 s). Generic User-Agent, no personal details."""
import json, sys, time, urllib.parse, urllib.request
UA = "worldtree-data/0.1 (+https://veraldar.org)"
kind, out, items = sys.argv[1], sys.argv[2], sys.argv[3:]
try: res = json.load(open(out))
except Exception: res = {}
for it in items:
    label, q = it.split("=", 1)
    if label in res and res[label].get("total") is not None: continue
    url = f"https://api.github.com/search/{kind}?per_page=1&q=" + urllib.parse.quote(q)
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            d = json.load(r); rem = r.headers.get("x-ratelimit-remaining")
            res[label] = {"q": q, "total": d.get("total_count"), "incomplete": d.get("incomplete_results"), "rem": rem}
    except urllib.error.HTTPError as e:
        res[label] = {"q": q, "total": None, "err": e.code, "body": e.read().decode()[:200]}
        if e.code in (403, 429): time.sleep(30)
    except Exception as e:
        res[label] = {"q": q, "total": None, "err": str(e)[:200]}
    print(label, json.dumps(res[label]), flush=True)
    json.dump(res, open(out, "w"), indent=1)
    time.sleep(float(__import__("os").environ.get("GH_PACE","21")))
