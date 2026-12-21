#!/usr/bin/env python3
"""Does a year-wide topic search agree with the same topic counted month by month? Keyless repo search, paced. usage: gh_topic_check.py out.json"""
import json, sys, time, urllib.request, urllib.error
UA = {"User-Agent": "worldtree-data/0.1 (+https://veraldar.org)", "Accept": "application/vnd.github+json"}
def q(s):
    url = "https://api.github.com/search/repositories?q=" + s + "&per_page=1"
    for _ in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=40) as r:
                d = json.loads(r.read()); time.sleep(8)
                return {"n": d.get("total_count"), "incomplete": d.get("incomplete_results")}
        except urllib.error.HTTPError as e:
            print("HTTP", e.code, "waiting 70 s", flush=True); time.sleep(70)
    return {"n": None, "incomplete": None}
out = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
out["year"] = q("topic:ai-agents+created:2026-01-01..2026-12-31")
print("year 2026", out["year"], flush=True)
import calendar
out["months"] = {}
for m in range(1, 13):
    last = calendar.monthrange(2026, m)[1]
    out["months"][f"2026-{m:02d}"] = q(f"topic:ai-agents+created:2026-{m:02d}-01..2026-{m:02d}-{last:02d}")
    print(f"2026-{m:02d}", out["months"][f"2026-{m:02d}"], flush=True)
for a, b in (("2026-11-01", "2026-11-10"), ("2026-11-11", "2026-11-20"), ("2026-11-21", "2026-11-30")):
    out[f"{a}..{b}"] = q(f"topic:ai-agents+created:{a}..{b}"); print(a, b, out[f"{a}..{b}"], flush=True)
for t in ("llm", "mcp", "ai-tools"):
    out[f"{t} 2026-11"] = q(f"topic:{t}+created:2026-11-01..2026-11-30"); print(t, "2026-11", out[f"{t} 2026-11"], flush=True)
    out[f"{t} 2026-10"] = q(f"topic:{t}+created:2026-10-01..2026-10-31"); print(t, "2026-10", out[f"{t} 2026-10"], flush=True)
json.dump(out, open(sys.argv[1], "w"), indent=1)
