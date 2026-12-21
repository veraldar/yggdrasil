"""Chapter 4 — papers: marker words (PubMed), AI-method papers by field (OpenAlex), retractions for machine-made text (Retraction Watch)."""
import csv
import io
import re
import urllib.parse

from . import common as C
from .ch1 import oa_group

WORDS = {"delve": "(delve[tiab] OR delves[tiab] OR delved[tiab] OR delving[tiab])",
         "underscore": "(underscores[tiab] OR underscoring[tiab] OR underscored[tiab])",
         "showcasing": "(showcasing[tiab] OR showcases[tiab])",
         "intricate": "(intricate[tiab] OR intricacies[tiab])",
         "pivotal": "pivotal[tiab]"}
FIELDS = (("math", 26), ("physics", 31), ("chemistry", 16), ("biology", 13), ("medicine", 27))
AI_TERMS = '"machine learning" OR "deep learning" OR "neural network" OR "large language model" OR "artificial intelligence"'
RW_URL = "https://gitlab.com/crossref/retraction-watch-data/-/raw/main/retraction_watch.csv"
M_MACHINE = ("computer-aided", "computer-generated", "generative", "chatgpt", "artificial intelligence")


def pm_count(term):
    url = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&rettype=count&retmode=json&term=" + urllib.parse.quote(term)
    n = int(C.http_json(url, timeout=40)["esearchresult"]["count"])
    C.sleep(0.4)
    return n


def fetch_pubmed(ctx):
    d = ctx.data("pubmed_markers") or {}
    cur = ctx.today.year
    for y in range(2015, cur + 1):
        if str(y) in d and y < cur - 1:
            continue  # finished years are fixed (the previous one still gets late indexing: refetched)
        base = f"hasabstract AND {y}[dp]"
        row = {"all": C.retry(lambda: pm_count(base), gap=4)}
        for k, w in WORDS.items():
            row[k] = C.retry(lambda: pm_count(f"{w} AND {base}"), gap=4)
        d[str(y)] = row
    return d


def fetch_oa_method(ctx):
    out = {}
    for name, fid in FIELDS:
        out[name] = {"ai": oa_group(f"primary_topic.field.id:fields/{fid},title_and_abstract.search:{AI_TERMS},publication_year:2015-{ctx.today.year}"),
                     "all": oa_group(f"primary_topic.field.id:fields/{fid},publication_year:2015-{ctx.today.year}")}
    return out


def rw_year(r):
    d = (r.get("RetractionDate") or "").strip()
    m = re.search(r"(\d{4})", d.split(" ")[0][-4:] if "/" in d else d)
    return int(m.group(1)) if m else None


def summarise_rw(fh):
    csv.field_size_limit(10 ** 9)
    tot, ai, mill = {}, {}, {}
    for r in csv.DictReader(fh):
        y = rw_year(r)
        if not y or not 2000 <= y <= 2100 or (r.get("RetractionNature") or "").strip().lower() != "retraction":
            continue
        low = " ".join(x.strip("+ ").strip() for x in (r.get("Reason") or "").split(";") if x.strip()).lower()
        y = str(y)
        tot[y] = tot.get(y, 0) + 1
        if any(k in low for k in M_MACHINE):
            ai[y] = ai.get(y, 0) + 1
        if "paper mill" in low:
            mill[y] = mill.get(y, 0) + 1
    if sum(tot.values()) < 10000:
        raise ValueError(f"Retraction Watch: only {sum(tot.values())} retractions read")
    return {"total": tot, "machine": ai, "mill": mill}


def fetch_rw(ctx):
    with C.open_url(RW_URL, timeout=300) as r:
        return summarise_rw(io.TextIOWrapper(r, encoding="utf-8", errors="replace", newline=""))


SOURCES = (("pubmed_markers", 7, fetch_pubmed), ("oa_ai_method", 7, fetch_oa_method), ("rw_csv", 28, fetch_rw))


def b_markers(ctx):
    d = ctx.data("pubmed_markers")
    if not d:
        return None
    cur = str(ctx.today.year)
    words = {w: [dict({"p": y, "v": round(100 * r[w] / r["all"], 3), "n": r[w]}, **({"partial": True} if y == cur else {}))
                 for y, r in sorted(d.items()) if r.get("all") and r.get(w) is not None] for w in WORDS}
    return C.env(ctx, ["pubmed_markers"], "still-running", "words language models overuse", "percent of PubMed abstracts containing the word family", "year",
                 C.src("PubMed E-utilities", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi", "public domain"),
                 "A fingerprint that fades: it reads low after 2024. A floor only.", max(d),
                 words=words, all=[{"p": y, "n": r["all"]} for y, r in sorted(d.items()) if r.get("all")],
                 families={k: v for k, v in WORDS.items()})


def flag_spikes(rows):
    """a year more than 1.6x both neighbours is flagged (a catalogue change, not science); the running year is never judged."""
    done = [x for x in rows if not x.get("partial")]
    for i, x in enumerate(done):
        nb = [done[j]["v"] for j in (i - 1, i + 1) if 0 <= j < len(done)]
        if len(nb) == 2 and all(v and x["v"] > 1.6 * v for v in nb):
            x["spike"] = True


def b_method(ctx):
    d = ctx.data("oa_ai_method")
    if not d:
        return None
    cur = str(ctx.today.year)
    by = {}
    for f, x in d.items():
        rows = [dict({"p": y, "v": round(100 * x["ai"].get(y, 0) / n, 2), "n": x["ai"].get(y, 0), "all": n}, **({"partial": True} if y == cur else {}))
                for y, n in sorted(x["all"].items()) if y <= cur and n]
        flag_spikes(rows)
        by[f] = rows
    return C.env(ctx, ["oa_ai_method"], "still-running", "papers that name an AI method, by field",
                 "percent of the field's papers whose title or abstract names an AI method", "year",
                 C.src("OpenAlex", "https://api.openalex.org/works", "CC0"),
                 "AI as the paper's tool, not as its writer. The running year keeps filling.", cur, by_field=by, terms=AI_TERMS)


def b_retractions(ctx):
    d = ctx.data("rw_csv")
    if not d:
        return None
    cur = str(ctx.today.year)
    ys = sorted(y for y in d["total"] if "2015" <= y <= cur)
    mk = lambda m: [dict({"p": y, "v": m.get(y, 0)}, **({"partial": True} if y == cur else {})) for y in ys]
    return C.env(ctx, ["rw_csv"], "still-running", "retractions for machine-made text", "retraction notices a year", "year",
                 C.src("Retraction Watch database via Crossref", "https://gitlab.com/crossref/retraction-watch-data", "CC0"),
                 "Counts what got caught, years late. 2023 is one publisher's purge.", ys[-1],
                 total=mk(d["total"]), machine=mk(d["machine"]), mill=mk(d["mill"]), note_2023="one publisher's purge",
                 machine_reasons=list(M_MACHINE))


def blocks(ctx):
    return {"c4_marker_words": b_markers(ctx), "c4_ai_method_field": b_method(ctx), "c4_retractions": b_retractions(ctx)}
