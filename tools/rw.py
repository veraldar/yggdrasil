#!/usr/bin/env python3
"""Retraction Watch (Crossref) CSV -> retractions a year, and those whose reason names machine-made content. Run with -I."""
import csv, sys, json, collections, re
csv.field_size_limit(10**9)
fn = sys.argv[1]
tot = collections.Counter(); ai = collections.Counter(); mill = collections.Counter(); reasons = collections.Counter()
with open(fn, newline="", encoding="utf-8", errors="replace") as f:
    for r in csv.DictReader(f):
        d = (r.get("RetractionDate") or "").strip()
        m = re.search(r"(\d{4})", d.split(" ")[0][-4:] if "/" in d else d)
        if not m: continue
        y = int(m.group(1))
        if not 2000 <= y <= 2026: continue
        if (r.get("RetractionNature") or "").strip().lower() != "retraction": continue
        tot[y] += 1
        rs = [x.strip("+ ").strip() for x in (r.get("Reason") or "").split(";") if x.strip()]
        for x in rs: reasons[x] += 1
        low = " ".join(rs).lower()
        if "computer-aided" in low or "computer-generated" in low or "generative" in low or "chatgpt" in low or "artificial intelligence" in low: ai[y] += 1
        if "paper mill" in low: mill[y] += 1
out = {"total": dict(sorted(tot.items())), "machine": dict(sorted(ai.items())), "mill": dict(sorted(mill.items()))}
json.dump(out, open(sys.argv[2], "w"))
for y in range(2015, 2027): print(y, tot[y], ai[y], mill[y])
print([(k, v) for k, v in reasons.most_common(400) if re.search(r"comput|generat|AI|artificial|mill", k, re.I)])
