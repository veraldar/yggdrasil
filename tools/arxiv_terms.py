#!/usr/bin/env python3
"""arXiv export API (keyless, one call every 3.5 s): quarterly counts of abstracts naming Codex / tool use / agents, 2021-2023,
to see whether tool-use research took off before or after ChatGPT (2022-11-30)."""
import re, sys, time, json, urllib.parse, urllib.request
UA = "worldtree-data/0.1 (+https://veraldar.org)"
def count(q):
    url = "https://export.arxiv.org/api/query?max_results=1&search_query=" + urllib.parse.quote(q)
    for _ in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
                t = r.read().decode()
            m = re.search(r"<opensearch:totalResults[^>]*>(\d+)<", t)
            if m: return int(m.group(1))
        except Exception: pass
        time.sleep(6)
    return None
terms = {"codex": 'abs:Codex', "tooluse": '(abs:"tool use" OR abs:"tool learning" OR abs:"function calling" OR abs:"tool-augmented" OR abs:"external tools")',
         "llm_agent": '(abs:"language model" AND abs:agent)', "chatgpt": 'abs:ChatGPT', "copilot": 'abs:Copilot'}
qs = [("2021", "01", "03"), ("2021", "04", "06"), ("2021", "07", "09"), ("2021", "10", "12"), ("2022", "01", "03"), ("2022", "04", "06"), ("2022", "07", "09"), ("2022", "10", "12"),
      ("2023", "01", "03"), ("2023", "04", "06"), ("2023", "07", "09"), ("2023", "10", "12")]
last = {"03": "31", "06": "30", "09": "30", "12": "31"}
out = {}
for y, a, b in qs:
    win = f"submittedDate:[{y}{a}010000 TO {y}{b}{last[b]}2359]"
    row = {}
    for k, t in terms.items():
        row[k] = count(f"{t} AND cat:cs.* AND {win}"); time.sleep(3.5)
    out[f"{y}Q{(int(a)+2)//3}"] = row
    print(f"{y}Q{(int(a)+2)//3}", row, flush=True)
json.dump(out, open(sys.argv[1], "w"), indent=1)
