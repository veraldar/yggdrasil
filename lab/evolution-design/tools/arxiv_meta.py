#!/usr/bin/env python3
"""arXiv metadata for a list of ids (title, first author, n authors, published, journal_ref, comment, doi).
usage: arxiv_meta.py <out.json> <id> [<id> …]   Generic User-Agent, no personal details."""
import sys, json, re, time, urllib.request, xml.etree.ElementTree as ET
UA = "worldtree-data/0.1 (+https://veraldar.org)"
out, ids = sys.argv[1], sys.argv[2:]
NS = {"a": "http://www.w3.org/2005/Atom", "x": "http://arxiv.org/schemas/atom"}
res = {}
for i in range(0, len(ids), 20):
    chunk = ids[i:i + 20]
    url = "https://export.arxiv.org/api/query?max_results=50&id_list=" + ",".join(chunk)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        root = ET.fromstring(r.read())
    for e in root.findall("a:entry", NS):
        aid = re.sub(r"v\d+$", "", e.findtext("a:id", "", NS).rsplit("/abs/", 1)[-1])
        au = [a.findtext("a:name", "", NS) for a in e.findall("a:author", NS)]
        res[aid] = {"title": " ".join(e.findtext("a:title", "", NS).split()), "first": au[0] if au else "", "n_authors": len(au),
                    "published": e.findtext("a:published", "", NS)[:10], "updated": e.findtext("a:updated", "", NS)[:10],
                    "journal_ref": e.findtext("x:journal_ref", None, NS), "comment": e.findtext("x:comment", None, NS), "doi": e.findtext("x:doi", None, NS),
                    "cat": (e.find("x:primary_category", NS).get("term") if e.find("x:primary_category", NS) is not None else None)}
    time.sleep(3.2)
json.dump(res, open(out, "w"), indent=1, ensure_ascii=False)
for k in ids:
    v = res.get(k)
    if not v: print("MISSING", k); continue
    print(f"{k} | {v['published']} | {v['first']} +{v['n_authors'] - 1} | {v['title'][:110]}\n      jref={v['journal_ref']} | doi={v['doi']} | comment={(v['comment'] or '')[:140]}")
