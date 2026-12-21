"""Chapter 2 — the leap: LLM-agent papers (arXiv), METR time horizon (Epoch zip), the six dated marks (hand-kept)."""
import datetime as dt
import os
import re
import urllib.parse

from . import common as C
from . import epoch as E

AX_CAP = int(os.environ.get("EVO_V2_ARXIV_CAP", "70"))  # arXiv calls a night (it asks for one every 3 s)
AX_GAP = 3.5
M0 = "2021-01"
QUERIES = {"llm_agent": '(abs:"language model" AND abs:agent) AND cat:cs.*',
           "tool_use": '(abs:"tool use" OR abs:"tool learning" OR abs:"function calling" OR abs:"tool-augmented" OR abs:"external tools") AND cat:cs.*'}


def months_to(today):
    """complete months from M0, then the running one."""
    y, m = int(M0[:4]), int(M0[5:])
    out = []
    while (y, m) <= (today.year, today.month):
        out.append(f"{y}-{m:02d}")
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


def ax_count(q, month):
    y, m = int(month[:4]), int(month[5:])
    nxt = dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
    win = f"submittedDate:[{y}{m:02d}010000 TO {nxt:%Y%m%d}2359]"
    url = "https://export.arxiv.org/api/query?max_results=1&search_query=" + urllib.parse.quote(f"{q} AND {win}")
    t = C.http(url, timeout=60).decode("utf-8", "replace")
    return int(re.search(r"<opensearch:totalResults[^>]*>(\d+)<", t).group(1))


def fetch_arxiv_agents(ctx):
    d = ctx.data("arxiv_agents") or {k: {} for k in QUERIES}
    months = months_to(ctx.today)
    first_of = ctx.today.replace(day=1)
    recheck = {m for m in months if (first_of - dt.date.fromisoformat(m + "-01")).days < 70}  # arXiv announce lag + running month
    jobs = [(m, k) for m in reversed(months) for k in QUERIES if m not in d[k] or m in recheck]
    jobs.sort(key=lambda j: j[0] in d[j[1]])  # never fetched first, rechecks after
    done = 0
    for m, k in jobs[:AX_CAP]:
        if not ctx.ok(15):
            break
        d[k][m] = C.retry(lambda: ax_count(QUERIES[k], m), gap=8)
        done += 1
        C.sleep(AX_GAP)
        if done % 20 == 0:
            ctx.partial("arxiv_agents", d)
    if len(jobs) > done and any(m not in d[k] for m, k in jobs):
        ctx.partial("arxiv_agents", d)  # a backfill continues tomorrow
        ctx.report["deferred"].append("arxiv_agents")
        return None
    return d


SOURCES = (("arxiv_agents", 1, fetch_arxiv_agents), ("epoch_bench", 1, E.fetch_bench))


def b_agent_papers(ctx):
    d = ctx.data("arxiv_agents")
    if not d or not d["llm_agent"]:
        return None
    run = ctx.today.strftime("%Y-%m")
    mk = lambda k: C.ser(d[k], partial=run)
    ms = mk("llm_agent")
    return C.env(ctx, ["arxiv_agents"], "still-running", "papers on language-model agents",
                 "arXiv papers a month whose abstract names language models and agents", "month",
                 C.src("arXiv API", "https://export.arxiv.org/api/query", "CC0 metadata"),
                 "Counts wording in abstracts: follows fashion as well as work.", ms[-1]["p"],
                 months=ms, series_extra={"tool_use": mk("tool_use")}, queries=QUERIES)


def b_metr(ctx):
    d = ctx.data("epoch_bench")
    if not d:
        return None
    rec = [{"p": x["p"], "v": round(x["v"], 1), "model": x["model"]} for x in E.records(d["metr"])]
    return C.env(ctx, ["epoch_bench"], "measured", "how long a task the best model carries", "minutes (task length the model finishes at 50 % success)", "record",
                 C.src("METR time horizons, via Epoch AI", "https://epoch.ai/data/benchmark_data.zip", "CC BY 4.0"),
                 "Software tasks only; one lab's method.", rec[-1]["p"], record=True, series=rec, doubling_months=E.doubling_months(rec))


def b_marks(ctx):
    h = C.handkept()["c2_marks"]
    return C.env(ctx, [], "reported", "six dated marks of the leap", "event", "event", C.src("the vendors' own announcement pages", h["marks"][0]["url"], "links only"),
                 "Editorial: which dates count is a choice, so they are numbered marks, not data.", h["marks"][-1]["date"],
                 marks=[dict(m, read=h["read"]) for m in h["marks"]])


def blocks(ctx):
    return {"c2_agent_papers": b_agent_papers(ctx), "c2_metr_horizon": b_metr(ctx), "c2_marks": b_marks(ctx)}
