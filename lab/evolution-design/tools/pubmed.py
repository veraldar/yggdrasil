#!/usr/bin/env python3
"""PubMed eutils (keyless, <=3 req/s): yearly counts of abstracts carrying LLM marker words vs all abstracts."""
import json, time, urllib.parse, urllib.request, sys
UA = "worldtree-data/0.1 (+https://veraldar.org)"
def count(term):
    url = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&rettype=count&retmode=json&term=" + urllib.parse.quote(term)
    for _ in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r:
                return int(json.load(r)["esearchresult"]["count"])
        except Exception as e:
            time.sleep(2)
    return None
words = {"delve": "(delve[tiab] OR delves[tiab] OR delved[tiab] OR delving[tiab])",
         "underscore": "(underscores[tiab] OR underscoring[tiab] OR underscored[tiab])",
         "showcasing": "(showcasing[tiab] OR showcases[tiab])",
         "intricate": "(intricate[tiab] OR intricacies[tiab])",
         "pivotal": "pivotal[tiab]"}
out = {}
for y in range(2015, 2027):
    base = f"hasabstract AND {y}[dp]"
    row = {"all": count(base)}; time.sleep(0.4)
    for k, w in words.items():
        row[k] = count(f"{w} AND {base}"); time.sleep(0.4)
    out[y] = row
    print(y, row, flush=True)
json.dump(out, open(sys.argv[1], "w"), indent=1)
