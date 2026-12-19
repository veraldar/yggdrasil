#!/usr/bin/env python3
"""OpenAlex keyless (metered: $0.10 a day per IP, a search costs $0.001): a handful of grouped counts."""
import json, sys, time, urllib.parse, urllib.request
UA = "worldtree-data/0.1 (+https://veraldar.org)"
def get(params):
    url = "https://api.openalex.org/works?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=60) as r:
        d = json.load(r); rem = r.headers.get("x-ratelimit-remaining")
    return {g["key"]: g["count"] for g in d.get("group_by", [])}, rem
out = {}
for cc in ("cn", "us", "in", "gb", "de"):
    out["ai_" + cc], rem = get({"filter": f"primary_topic.subfield.id:subfields/1702,authorships.countries:countries/{cc},publication_year:2012-2026", "group_by": "publication_year"})
    print("ai papers", cc, dict(sorted(out["ai_" + cc].items())), "rem", rem, flush=True); time.sleep(1)
AI = '"machine learning" OR "deep learning" OR "neural network" OR "large language model" OR "artificial intelligence"'
for name, fid in (("math", 26), ("physics", 31), ("chemistry", 16), ("biology", 13), ("medicine", 27)):
    out["aiuse_" + name], rem = get({"filter": f"primary_topic.field.id:fields/{fid},title_and_abstract.search:{AI},publication_year:2015-2026", "group_by": "publication_year"})
    out["all_" + name], rem = get({"filter": f"primary_topic.field.id:fields/{fid},publication_year:2015-2026", "group_by": "publication_year"})
    a, b = out["aiuse_" + name], out["all_" + name]
    print("ai-method share", name, {y: round(100 * a.get(y, 0) / b[y], 2) for y in sorted(b)}, "rem", rem, flush=True); time.sleep(1)
json.dump(out, open(sys.argv[1], "w"), indent=1)
