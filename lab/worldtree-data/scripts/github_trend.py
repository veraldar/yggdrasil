"""github trend: measure ai growth on github — repos created per year by topic,
star totals, top repos. unauthenticated search api (10 req/min, plenty at 6h)."""
import json, os, time, urllib.error, urllib.request

UA = {"User-Agent": "veraldar-pipeline/0.1", "Accept": "application/vnd.github+json"}
TOPICS = ["ai", "llm", "ai-agents", "rag"]
YEARS = list(range(2019, int(time.strftime("%Y", time.gmtime())) + 1))  # through the running year
# 12-19 flood guard (as wt method 0.6.1): from 2026-11 the make.fun bounty site had agents open repos by the hundred
# thousand, tagged makefun and mostly ai-agents (2026: 360k of 539k ai-agents) — counted without them
GUARD = "+-topic:makefun"
OUT = os.environ.get("VERALDAR_GITHUB", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "out", "github.json"))

CACHE = os.environ.get("VERALDAR_GH_CACHE", "/opt/veraldar-pipeline/gh-cache.json")
# 12-19 fix: the cache used to keep every answer forever, so the running year's counts and the star totals froze at
# their first fetch while "updated" kept moving (2026 ai-agents read 121,197 on 12-19; GitHub answered 538,875).
# Now only a finished year counts as final, and only if it was fetched after that year ended; the running year and
# the star totals are asked fresh every night. Entries are {"data": …, "fetched": "YYYY-MM-DD"}; old bare entries
# carry no date and are fetched once more.
def _load_cache():
    try:
        with open(CACHE) as f: return json.load(f)
    except Exception: return {}

def _today():
    return time.strftime("%Y-%m-%d", time.gmtime())

def _final(entry, year):
    """A cached answer is final iff it counts a finished year and was fetched after that year ended."""
    return (isinstance(entry, dict) and "fetched" in entry and "data" in entry and year is not None
            and year < int(_today()[:4]) and entry["fetched"] > f"{year}-12-31")

def _get(url, year=None):
    cache = _load_cache()
    if _final(cache.get(url), year): return cache[url]["data"]
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read())
            cache = _load_cache()
            cache[url] = {"data": data, "fetched": _today()}
            tmp = CACHE + ".tmp"
            with open(tmp, "w") as f: json.dump(cache, f)
            os.replace(tmp, CACHE)
            time.sleep(8)
            return data
        except urllib.error.HTTPError as e:
            if e.code == 403 or e.code == 429:
                print("rate limited, waiting 75s...", flush=True)
                time.sleep(75)
            else:
                raise
    raise RuntimeError("rate limited after retries: " + url)

def topic_year(topic, year):
    q = f"topic:{topic}{GUARD}+created:{year}-01-01..{year}-12-31"
    d = _get(f"https://api.github.com/search/repositories?q={q}&per_page=1", year)
    return d.get("total_count", 0)

def topic_stars(topic):
    q = f"topic:{topic}+stars:%3E200"
    d = _get(f"https://api.github.com/search/repositories?q={q}&sort=stars&order=desc&per_page=30")
    items = [{"name": r["full_name"], "stars": r["stargazers_count"]} for r in d.get("items", [])]
    return items, sum(i["stars"] for i in items)

def main():
    out = {"updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
           "note": "ai growth on github: repos created per year per topic (search counts, the make.fun bounty flood excluded: -topic:makefun) + current star mass; the running year is counted to date",
           "topics": {}, "top": {}}
    for t in TOPICS:
        per = {}
        for y in YEARS:
            per[str(y)] = topic_year(t, y)
        time.sleep(1)
        items, stars = topic_stars(t)
        out["topics"][t] = {"repos_per_year": per, "stars_in_top30": stars}
        out["top"][t] = items[:10]
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f: json.dump(out, f, indent=1)
    os.replace(tmp, OUT)
    print(json.dumps(out["topics"], indent=1)[:600])

if __name__ == "__main__":
    main()
