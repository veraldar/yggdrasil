#!/usr/bin/env python3
"""Crossref metadata. usage: crossref.py <out.json> doi:<doi> … q:"<title words>" …
Prints title, first author, venue, date, type. Generic User-Agent, no personal details."""
import sys, json, time, urllib.request, urllib.parse
UA = "worldtree-data/0.1 (+https://veraldar.org)"
def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=45) as r:
            return json.loads(r.read())
    except Exception as e:
        return {"error": str(e)[:160]}
def row(m):
    au = m.get("author") or []
    first = (au[0].get("family") or au[0].get("name") or "?") if au else "?"
    d = (m.get("published") or m.get("issued") or {}).get("date-parts", [[None]])[0]
    return {"doi": m.get("DOI"), "title": " ".join((m.get("title") or ["?"])[0].split()), "first": first, "n_authors": len(au),
            "venue": (m.get("container-title") or [m.get("publisher", "?")])[0], "date": "-".join(str(x) for x in d if x), "type": m.get("type"),
            "subtype": m.get("subtype"), "vol": m.get("volume"), "page": m.get("page") or m.get("article-number")}
out, args = sys.argv[1], sys.argv[2:]
res = {}
for a in args:
    kind, val = a.split(":", 1)
    if kind == "doi":
        j = get("https://api.crossref.org/works/" + urllib.parse.quote(val, safe="/"))
        r = [row(j["message"])] if "message" in j else [j]
    else:
        j = get("https://api.crossref.org/works?rows=4&query.bibliographic=" + urllib.parse.quote(val))
        r = [row(m) for m in j.get("message", {}).get("items", [])] if "message" in j else [j]
    res[a] = r
    print("##", a)
    for x in r:
        if "error" in x: print("   ERROR", x["error"]); continue
        print(f"   {x['doi']} | {x['date']} | {x['type']}{'/' + x['subtype'] if x['subtype'] else ''} | {x['venue']} {x['vol'] or ''}:{x['page'] or ''} | {x['first']} +{x['n_authors'] - 1} | {x['title'][:120]}")
    time.sleep(1.1)
json.dump(res, open(out, "w"), indent=1, ensure_ascii=False)
