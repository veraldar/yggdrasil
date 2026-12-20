#!/usr/bin/env python3
"""DBLP lookup by title words: where a computer-science paper was published. usage: dblp.py <out.json> "<query>" …"""
import sys, json, time, urllib.request, urllib.parse
UA = "worldtree-data/0.1 (+https://veraldar.org)"
out, qs = sys.argv[1], sys.argv[2:]
res = {}
for q in qs:
    url = "https://dblp.org/search/publ/api?format=json&h=6&q=" + urllib.parse.quote(q)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=45) as r:
            j = json.loads(r.read())
        hits = j.get("result", {}).get("hits", {}).get("hit", []) or []
    except Exception as e:
        hits = []; print("ERROR", q, str(e)[:120])
    rows = []
    for h in hits:
        i = h.get("info", {})
        au = i.get("authors", {}).get("author", [])
        if isinstance(au, dict): au = [au]
        rows.append({"title": i.get("title"), "venue": i.get("venue"), "year": i.get("year"), "type": i.get("type"), "first": au[0].get("text") if au else "?", "ee": i.get("ee"), "key": i.get("key")})
    res[q] = rows
    print("##", q)
    for x in rows:
        print(f"   {x['year']} | {x['venue']} | {x['type']} | {x['first']} | {str(x['title'])[:90]} | {x['key']}")
    time.sleep(2.5)
json.dump(res, open(out, "w"), indent=1, ensure_ascii=False)
