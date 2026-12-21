#!/usr/bin/env python3
"""Semantic Scholar batch lookup: venue/journal/DOI for arXiv ids. usage: s2.py <out.json> <arxiv id> …  (keyless, generic UA)"""
import sys, json, time, urllib.request
UA = "worldtree-data/0.1 (+https://veraldar.org)"
out, ids = sys.argv[1], sys.argv[2:]
body = json.dumps({"ids": ["ARXIV:" + i for i in ids]}).encode()
url = "https://api.semanticscholar.org/graph/v1/paper/batch?fields=title,venue,year,publicationVenue,journal,publicationTypes,externalIds,publicationDate"
for attempt in range(6):
    try:
        req = urllib.request.Request(url, data=body, headers={"User-Agent": UA, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            j = json.loads(r.read()); break
    except Exception as e:
        print("retry", attempt, str(e)[:100]); time.sleep(8 + attempt * 10); j = None
if j is None: sys.exit("no answer")
json.dump(j, open(out, "w"), indent=1, ensure_ascii=False)
for i, p in zip(ids, j):
    if not p: print(i, "NOT FOUND"); continue
    pv = p.get("publicationVenue") or {}
    print(f"{i} | {p.get('year')} | venue={p.get('venue')!r} | pv={pv.get('name')!r} ({pv.get('type')}) | journal={(p.get('journal') or {}).get('name')!r} | types={p.get('publicationTypes')} | doi={(p.get('externalIds') or {}).get('DOI')} | {p.get('title')[:60]}")
