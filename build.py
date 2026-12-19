#!/usr/bin/env python3
"""evolution-architect-redesign.html: the world-tree #evolution tab as ONE story (wireframes carrying real numbers),
the data plan behind each chapter (every proposed source probed on 2026-12-19) and the owner's yes/no decisions.
Design only: nothing here touches the live page, the site repo or the nightly pipeline.
Script-free, no external fetches or fonts, under 100 KB, readable at 360 px.
Build: cat head.part body.part tail.part > build.py && python3 -I build.py [out.html]"""
import html
import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
D = HERE / "data"
J = lambda p: json.load(open(p))
EV, CP = J(D / "evolution.json"), J(D / "countries_pct.json")          # the files the live page serves (12-19) + the lead's OECD pull
EP, OAX, OAS = J(D / "epoch-series.json"), J(D / "openalex.json"), J(D / "openalex-oa.json")
PM, SO, AX, OB = J(HERE / "probe/pubmed-markers.json"), J(D / "so-questions.json"), J(D / "arxiv-terms.json"), J(D / "orange-summary.json")
OBL, RW = J(D / "orange-late.json"), J(D / "rw-summary.json")
GH, SIG = J(HERE / "probe/gh-claude-series.json"), J(HERE / "probe/gh-sigs-2026-11.json")
WIKI = {i["timestamp"][:6]: i["views"] for i in J(HERE / "probe/wiki.json")["items"]}
REV = (HERE / "REV").read_text().strip()
E = html.escape

BG, SB, TEXT, DIM, INFO, ACT, ACC, OKC, BAD = "#07080e", "#06070c", "#e9ebf5", "#8b90a8", "#7ab4e6", "#e6b35a", "#199e70", "#72d19a", "#ec7c7c"
G1, G2, G3 = "#bbbbca", "#8b8ba1", "#5e5e74"                           # the tab's own greys (GH_COL)
W = 332                                                                 # content width at 360 px


def yf(d):
    """'YYYY', 'YYYY-MM' or 'YYYY-MM-DD' -> year fraction (a month sits at its middle)."""
    p = str(d).split("-")
    y = int(p[0])
    if len(p) == 1:
        return y + .5
    m = int(p[1])
    return y + (m - 1) / 12 + ((int(p[2]) - 1) / 365.25 if len(p) > 2 else 1 / 24)


def n1(v):
    return f"{v:.1f}".rstrip("0").rstrip(".")


def k(v):
    return f"{v / 1000:.1f}k" if v >= 10000 else f"{v:,.0f}"


class Ch:
    """One line chart in the tab's grammar: dotted grid, thin lines, direct end labels, one axis."""

    def __init__(s, h, x0, x1, y0, y1, log=False, ml=30, mr=86, mt=12, mb=18, lead=True):
        s.h, s.x0, s.x1, s.y0, s.y1, s.log, s.ml, s.mr, s.mt, s.mb, s.lead = h, x0, x1, y0, y1, log, ml, mr, mt, mb, lead
        s.pw, s.ph = W - ml - mr, h - mt - mb
        s.g, s.b, s.l, s.ends, s.top = [], [], [], [], []

    def px(s, x):
        return s.ml + (x - s.x0) / (s.x1 - s.x0) * s.pw

    def py(s, y):
        if s.log:
            f = (math.log10(max(y, s.y0)) - math.log10(s.y0)) / (math.log10(s.y1) - math.log10(s.y0))
        else:
            f = (y - s.y0) / (s.y1 - s.y0)
        return s.mt + (1 - f) * s.ph

    def grid(s, yt, xt):
        for v, lab in yt:
            y = n1(s.py(v))
            s.g.append(f'<path class="gl" d="M{s.ml} {y}H{n1(s.ml + s.pw)}"/><text x="{s.ml - 5}" y="{n1(s.py(v) + 3)}" text-anchor="end">{E(lab)}</text>')
        for v, lab in xt:
            s.g.append(f'<text x="{n1(s.px(v))}" y="{s.h - 4}" text-anchor="middle">{E(lab)}</text>')
        return s

    def band(s, xa, xb, lines, cls="np"):
        """a shaded span: 'np' = the source has not published these years yet (live grammar); 'sc' = scenario (hatched)."""
        x, w = s.px(xa), s.px(xb) - s.px(xa)
        s.b.append(f'<rect class="{cls}" x="{n1(x)}" y="{s.mt}" width="{n1(w)}" height="{n1(s.ph)}"/>')
        for i, t in enumerate(lines):
            s.b.append(f'<text class="tg" x="{n1(x + w / 2)}" y="{n1(s.mt + 12 + i * 10)}" text-anchor="middle">{E(t)}</text>')
        return s

    def vmark(s, x, lab, cls="nt", dy=0, anchor="middle", dx=0):
        xx = n1(s.px(x))
        s.b.append(f'<path class="{cls}" d="M{xx} {s.mt}V{n1(s.mt + s.ph)}"/>')
        if lab:
            s.top.append(f'<text class="nl" x="{n1(s.px(x) + dx)}" y="{n1(s.mt - 3 + dy)}" text-anchor="{anchor}">{E(lab)}</text>')
        return s

    def line(s, pts, c, w=1.6, cls="", end=None, step=False, dots=None, hold=None, op=1):
        """pts [(x, y)]; step = a record that holds until beaten (hold = x to carry the last value to);
        dots 'h' hollow (reported points) or 'f' filled; end = the direct label at the line's end."""
        P = [(s.px(x), s.py(y)) for x, y in pts]
        if step:
            d = f"M{n1(P[0][0])} {n1(P[0][1])}" + "".join(f"H{n1(x)}V{n1(y)}" for x, y in P[1:])
            if hold is not None:
                d += f"H{n1(s.px(hold))}"
                P.append((s.px(hold), P[-1][1]))
        else:
            d = "M" + "L".join(f"{n1(x)} {n1(y)}" for x, y in P)
        o = f' opacity="{op}"' if op != 1 else ""
        s.l.append(f'<path class="ln {cls}" d="{d}" stroke="{c}" stroke-width="{w}"{o}/>')
        if dots:
            Q = P[:-1] if (step and hold is not None) else P
            f = SB if dots == "h" else c
            s.l.append("".join(f'<circle cx="{n1(x)}" cy="{n1(y)}" r="2.6" fill="{f}" stroke="{c}" stroke-width="1.4"/>' for x, y in Q))
        if end:
            s.ends.append([P[-1][1], P[-1][0], end, c])
        return s

    def note(s, x, y, t, anchor="start", cls="nl", dx=0, dy=0):
        s.top.append(f'<text class="{cls}" x="{n1(s.px(x) + dx)}" y="{n1(s.py(y) + dy)}" text-anchor="{anchor}">{E(t)}</text>')
        return s

    def raw(s, t):
        s.top.append(t)
        return s

    def svg(s, label):
        ends = sorted(s.ends)
        lo, hi, gap = s.mt + 4, s.mt + s.ph + 2, 10.5
        ys = [max(lo, e[0]) for e in ends]
        for i in range(1, len(ys)):                                     # push apart downwards, then pull back up from the floor
            ys[i] = max(ys[i], ys[i - 1] + gap)
        for i in range(len(ys) - 1, -1, -1):
            ys[i] = min(ys[i], hi - (len(ys) - 1 - i) * gap)
        lab = []
        for (y0, x0, t, c), y in zip(ends, ys):
            xl = s.ml + s.pw + 7
            if 13 + 6.05 * len(t) > s.mr + 12:
                print(f"WARNING end label too wide for mr={s.mr}: {t!r}", file=sys.stderr)
            if s.lead and abs(y - y0) > 3.5:
                lab.append(f'<path class="ld" d="M{n1(x0 + 1)} {n1(y0)}L{n1(xl - 2)} {n1(y)}"/>')
            lab.append(f'<path d="M{n1(xl - 1)} {n1(y)}h4" stroke="{c}" stroke-width="2"/><text class="el" x="{n1(xl + 6)}" y="{n1(y + 3)}">{E(t)}</text>')
        return (f'<svg class="ch" viewBox="0 0 {W} {s.h}" role="img" aria-label="{E(label)}">' + "".join(s.b) + "".join(s.g)
                + "".join(s.l) + "".join(lab) + "".join(s.top) + "</svg>")


# ---------------------------------------------------------------- numbers (each from a file fetched or probed on 12-19)
mser = lambda a: {x["p"]: x["v"] for x in a}
MON = {"tools": mser(EV["tools"]["months"]), "lean": mser(EV["lean"]["months"]), "papers": mser(EV["papers"]["months"]),
       "commits": mser(EV["commits"]["months"]), "models": {x["p"]: x["all"] for x in EV["models"]["by_month"]}}
mi = lambda p: int(p[:4]) * 12 + int(p[5:7]) - 1
mp = lambda i: f"{i // 12}-{i % 12 + 1:02d}"
ENDM = mp(min(max(mi(p) for p in m) for m in MON.values()))             # last month every series has
roll = lambda m, p: sum(m[mp(mi(p) - j)] for j in range(12))
FLC, GTR, LIVEGH = J(HERE / "probe/gh-flood-count.json"), J(HERE / "probe/gh-topic-raw.json"), J(HERE / "probe/live-github.json")
FLOOD = FLC["mk_2026-11"][0]                                            # entries for one bounty site among November's new "ai-agents" repos (none in October)
RAWT = dict(MON["tools"])                                               # the series as the tab draws it today
MON["tools"] = {p: v - (FLOOD if p == "2026-11" else 0) for p, v in RAWT.items()}
C12RAW = roll(RAWT, ENDM) / roll(RAWT, "2019-12")
C12 = {a: roll(m, ENDM) / roll(m, "2019-12") for a, m in MON.items()}   # the live "one global view" numbers
TOOLS = MON["tools"]
T22 = sum(TOOLS[f"2022-{i:02d}"] for i in range(1, 12)) / 11            # a month, Jan-Nov 2022 (before ChatGPT)
TY = lambda y: sum(TOOLS[f"{y}-{i:02d}"] for i in range(1, 13)) / 12

PCT = {c: {int(y): v for y, v in CP[c]["_T"].items()} for c in ("CHN", "USA")}
MED = {c: {int(y): CP[c]["WIPO_13"][y] + CP[c]["WIPO_16"][y] for y in CP[c]["_T"]} for c in ("CHN", "USA")}
PCROSS = min(y for y in PCT["CHN"] if PCT["CHN"][y] > PCT["USA"][y])
AIP = {c: {int(y): v for y, v in OAX["ai_" + c].items() if 2015 <= int(y) <= 2025} for c in ("cn", "us")}
ACROSS = max(y for y in AIP["cn"] if AIP["cn"][y] <= AIP["us"][y]) + 1   # China ahead every year from here on
USN, CNN, LAGC, LAGO, LAGO25 = EP["us_now"], EP["cn_now"], EP["lag_cn_months"], EP["lag_open_months"], EP["lag_open_2025_03"]
NOT = EP["notable"]

GHM = {}
for key, v in GH.items():
    m_, hh, lab = key.split("|")
    if v.get("n") is not None:
        GHM.setdefault(m_, {}).setdefault(hh, {})[lab] = v["n"]
SHARE = {}
for m_, hs in GHM.items():
    ok = [h for h in hs.values() if "total" in h and "claude" in h and h["total"]]
    if ok:
        SHARE[m_] = 100 * sum(h["claude"] for h in ok) / sum(h["total"] for h in ok)
SG = {}
for key, v in SIG.items():
    _, hh, lab = key.split("|")
    SG[lab] = SG.get(lab, 0) + (v["n"] or 0)
SHARE.setdefault("2026-11", 100 * SG["claude"] / SG["total"])          # the all-signatures pass sampled the same two hours
GLAST = max(SHARE)
CO_SHARE = 100 * SG["claude"] / SG["any_coauthor"]                      # Claude's part of all co-author trailers
HOURLY = {m_: sum(h["total"] for h in hs.values() if "total" in h) / max(1, sum(1 for h in hs.values() if "total" in h)) for m_, hs in GHM.items()}

PMS = {w: {int(y): 100 * r[w] / r["all"] for y, r in PM.items()} for w in ("delve", "underscore", "intricate", "pivotal")}
AIU = {f: {int(y): 100 * OAX["aiuse_" + f][y] / OAX["all_" + f][y] for y in OAX["all_" + f] if 2015 <= int(y) <= 2025}
       for f in ("math", "physics", "chemistry", "biology", "medicine")}
B = EP["bench"]
CLOSE = {f: mser(EV["fields"]["close"][f]["months"]) for f in ("math", "cs", "physics", "biology")}
YOYM = [mp(i) for i in range(mi("2025-01"), mi("2026-11") + 1)]
YOY = {f: [(p, CLOSE[f][p] / CLOSE[f][mp(mi(p) - 12)]) for p in YOYM if CLOSE[f].get(p) and CLOSE[f].get(mp(mi(p) - 12))] for f in CLOSE}
FLD = {x["key"]: {int(y["p"]): y["v"] for y in x["years"] if int(y["p"]) <= 2025} for x in EV["fields"]["list"]}
PW = EV["patents"]["scopes"]["world"]["rows"]
PX = {a: {int(y): v / PW[a]["v"]["2015"] for y, v in PW[a]["v"].items()} for a in ("total", "medicine", "ai")}
PLAST = int(EV["patents"]["scopes"]["world"]["last"])
SUB = {int(y): v for y, v in OB["sub_dedup"].items() if int(y) >= 2020}          # distinct drug x patent listings, by the year they were filed with FDA
EXPY = {int(y): v for y, v in OB["exp_by_year"].items()}
CAL = {int(y): v for y, v in OB["calendar"].items()}
OASH = {int(y): 100 * OAS["oa"][y] / OAS["all"][y] for y in OAS["all"] if 2015 <= int(y) <= 2025}
SOQ = {p: v for p, v in SO.items() if v}
WK = lambda p: WIKI[p.replace("-", "")] / 1e9
pct = lambda v: f"{v:.0f}%" if v >= 9.95 else f"{v:.1f}%"


# ---------------------------------------------------------------- charts (every solid line is a count from a file probed on 12-19)
YT = lambda vs, f=str: [(v, f(v)) for v in vs]


def c0():
    c = Ch(186, 2019.9, 2026.95, .5, 10000, log=True, mr=106)
    c.grid([(1, "×1"), (10, "×10"), (100, "×100"), (1000, "×1k"), (10000, "×10k")], [(2020, "2020"), (2022, "'22"), (2024, "'24"), (2026, "2026")])
    for x, lab, an, dx in ((2021.61, "Codex", "end", -3), (2022.91, "ChatGPT", "start", 3), (2025.15, "agents", "start", 3)):
        c.vmark(x, lab, "nt s", anchor=an, dx=dx)
    ms = [mp(i) for i in range(mi("2019-12"), mi(ENDM) + 1)]
    ms = [p for i, p in enumerate(ms) if i % 2 == 0 or p == ENDM]
    for a, col, w, lab in (("models", "#6f7389", 1.6, "models"), ("commits", G2, 1.6, "commits"), ("papers", "#d6dce3", 1.6, "AI papers"),
                           ("lean", G1, 1.6, "lean"), ("tools", ACC, 2.75, "ai tools")):
        m = MON[a]
        c.line([(yf(p), roll(m, p) / roll(m, "2019-12")) for p in ms], col, w, end=f"×{C12[a]:,.0f} {lab}" if C12[a] >= 100 else f"×{C12[a]:.1f} {lab}")
    return c.svg("One global view: every series as a multiple of its 2019 level, log scale, with three dated marks")


def c1a():
    c = Ch(112, 2015, 2027, 20000, 70000, mr=84, lead=False)
    c.grid([(30000, "30k"), (60000, "60k")], [(2015.5, "2015"), (2020.5, "'20"), (2023.5, "'23"), (2026.5, "2026")])
    c.band(PLAST + 1, 2027, ["not", "published", "yet"])
    c.vmark(PCROSS + .2, "")
    c.note(PCROSS + .2, 70000, f"{PCROSS}: China passes", dy=9, dx=-3, anchor="end")
    c.line([(y + .5, PCT["USA"][y]) for y in sorted(PCT["USA"])], INFO, end=f"{PCT['USA'][PLAST] / 1000:.1f}k US")
    c.line([(y + .5, PCT["CHN"][y]) for y in sorted(PCT["CHN"])], ACT, 2.2, end=f"{PCT['CHN'][PLAST] / 1000:.1f}k China")
    return c.svg("Patent filings a year by applicant country, China and United States, 2015 to 2023")


def c1b():
    c = Ch(112, 2015, 2027, 0, 60000, mr=84, lead=False)
    c.grid([(20000, "20k"), (50000, "50k")], [(2015.5, "2015"), (2020.5, "'20"), (2025.5, "'25")])
    c.band(2026, 2027, ["held"])
    c.vmark(ACROSS + .2, "")
    c.note(ACROSS + .2, 60000, f"{ACROSS}: China passes", dy=9, dx=-3, anchor="end")
    c.line([(y + .5, AIP["us"][y]) for y in sorted(AIP["us"])], INFO, end=f"{AIP['us'][2025] / 1000:.1f}k US")
    c.line([(y + .5, AIP["cn"][y]) for y in sorted(AIP["cn"])], ACT, 2.2, end=f"{AIP['cn'][2025] / 1000:.1f}k China")
    return c.svg("AI papers a year by country of the authors, China and United States, 2015 to 2025")


def c1c():
    now = yf(EP["as_of"])
    c = Ch(122, 2023, 2027, 95, 180, mr=84)
    c.grid([(100, "100"), (140, "140"), (180, "180")], [(2023, "2023"), (2024, "'24"), (2025, "'25"), (2026, "2026")])
    us = [(yf(d), v) for d, v, _ in EP["eci"]["us"] if d >= "2023"]
    cn = [(yf(d), v) for d, v, _ in EP["eci"]["cn"] if d >= "2023"]
    c.line(us, INFO, step=True, hold=now, end=f"{USN:.0f} US")
    c.line(cn, ACT, 2.2, step=True, hold=now, end=f"{CNN:.0f} China")
    x1 = next(x for x, v in us if v >= CNN)
    y = n1(c.py(CNN) + 9)
    c.raw(f'<path class="br" d="M{n1(c.px(x1))} {y}H{n1(c.px(now))}M{n1(c.px(x1))} {n1(c.py(CNN) + 6)}v6M{n1(c.px(now))} {n1(c.py(CNN) + 6)}v6"/>')
    c.note((x1 + now) / 2, CNN, f"{LAGC:.0f} months", anchor="middle", dy=21)
    return c.svg("Best model by country on Epoch's capability index, United States and China, 2023 to 2026")


QX = lambda q: int(q[:4]) + (int(q[5]) - .5) / 4


def c2():
    c = Ch(196, 2021, 2026.95, 1, 400000, log=True, mr=110)
    c.grid([(1, "1"), (10, "10"), (100, "100"), (1000, "1k"), (10000, "10k"), (100000, "100k")], [(2021, "2021"), (2022, "'22"), (2023, "'23"), (2024, "'24"), (2025, "'25"), (2026, "2026")])
    for i, x in enumerate((2021.61, 2022.47, 2022.91, 2023.45, 2024.90, 2025.15)):
        c.vmark(x, str(i + 1), "nt s" if i in (0, 2, 5) else "nt", anchor="end" if i in (1, 4) else ("start" if i in (2, 5) else "middle"))
    c.line([(QX(q), r["llm_agent"] / 3) for q, r in sorted(AX.items()) if r.get("llm_agent")], "#d6dce3", end=f"{AX['2026Q3']['llm_agent'] / 3:,.0f} agent papers")
    c.line([(yf("2026-10"), TOOLS["2026-10"]), (yf(ENDM), RAWT[ENDM])], ACC, 1.6, "sc")
    c.note(yf(ENDM), RAWT[ENDM], f"{RAWT[ENDM] / 1000:.0f}K RAW", anchor="end", dx=-7, dy=3, cls="tg")
    c.line([(yf(p), v) for p, v in sorted(TOOLS.items()) if p >= "2021-01"], ACC, 2.75, end=f"{TOOLS[ENDM] / 1000:.0f}k tool repos")
    return c.svg("New AI-tool repositories a month and arXiv papers on language-model agents a month, 2021 to 2026, log scale, six dated marks")


def c3():
    c = Ch(206, 2022, 2027, 0, 100, mr=116)
    c.grid(YT((0, 25, 50, 75, 100), lambda v: f"{v}%"), [(2022, "2022"), (2023, "'23"), (2024, "'24"), (2025, "'25"), (2026, "2026")])
    c.raw(f'<rect class="hx" x="{n1(c.px(2026))}" y="{n1(c.py(90))}" width="{n1(c.px(2027) - c.px(2026))}" height="{n1(c.py(75) - c.py(90))}"/>')
    c.note(2026.5, 90, "LABS SAY", anchor="middle", dy=-13, cls="tg")
    c.note(2026.5, 90, "75–90%", anchor="middle", dy=-4, cls="tg")
    c.line([(2024.96, 29)], G1, dots="h")
    c.note(2024.96, 29, "29% · study, US", anchor="end", dy=-8, dx=8)
    c.line([(2026.21, 17), (2026.71, 40)], TEXT, dots="h", end="40% agent PRs")
    c.note(2026.21, 17, "17%", anchor="end", dx=-5, dy=3)
    c.line([(yf(p), v) for p, v in sorted(SHARE.items())], ACC, 2.75, end=f"{SHARE[GLAST]:.0f}% signed commits")
    return c.svg("How much code AI writes, four rulers on one percent axis: signed commits, agent-started pull requests, a classifier study, and what the labs say")


def c3b():
    c = Ch(104, 2019.5, 2027, 300, 300000, log=True, mr=84)
    c.grid([(1000, "1k"), (10000, "10k"), (100000, "100k")], [(2020, "2020"), (2022, "'22"), (2024, "'24"), (2026, "2026")])
    c.vmark(2022.91, "ChatGPT", "nt s")
    pts = [(yf(p), v) for p, v in sorted(SOQ.items()) if p >= "2019-11"]
    c.line(pts, "#d6dce3", end=f"{SOQ['2026-11']:,} a month")
    return c.svg("Questions asked on Stack Overflow a month, 2019 to 2026, log scale")


def c4a():
    c = Ch(150, 2015, 2027, 0, 4, mr=108)
    c.grid(YT((0, 1, 2, 3, 4), lambda v: f"{v}%"), [(2015.5, "2015"), (2020.5, "'20"), (2023.5, "'23"), (2026.5, "2026")])
    c.vmark(2022.91, "ChatGPT", "nt s")
    for w_, col, wd in (("intricate", G2, 1.6), ("underscore", "#d6dce3", 1.6), ("delve", ACC, 2.75)):
        s = PMS[w_]
        c.line([(y + .5, s[y]) for y in range(2015, 2026)], col, wd)
        c.line([(2025.5, s[2025]), (2026.5, s[2026])], col, wd, "pv", end=f"{s[2026]:.1f}% “{w_}”" if s[2026] >= .1 else f"{s[2026]:.2f}% “{w_}”")
    return c.svg("Share of PubMed abstracts carrying three words language models overuse, 2015 to 2026")


def c4b():
    c = Ch(140, 2015, 2026.2, 0, 8, mr=98)
    c.grid(YT((0, 2, 4, 6, 8), lambda v: f"{v}%"), [(2015.5, "2015"), (2020.5, "'20"), (2025.5, "2025")])
    for f, col, wd in (("chemistry", G3, 1.6), ("math", ACC, 2.75), ("medicine", G2, 1.6), ("biology", G1, 1.6), ("physics", INFO, 1.6)):
        s = AIU[f]
        c.line([(y + .5, s[y]) for y in sorted(s) if not (f == "biology" and y == 2022)], col, wd, end=f"{s[2025]:.1f}% {f}")
    return c.svg("Share of each field's papers that name an AI method in title or abstract, 2015 to 2025")


def c5a():
    now = yf(EP["as_of"])
    c = Ch(196, 2024, 2027, 0, 100, mr=110)
    c.grid(YT((0, 25, 50, 75, 100), lambda v: f"{v}%"), [(2024, "2024"), (2025, "'25"), (2026, "2026")])
    S = lambda a: [(yf(d), v) for d, v, _ in B[a] if d >= "2024"]
    c.line(S("code"), G1, step=True, hold=now, end=f"{B['code'][-1][1]:.0f}% code test")
    c.line(S("physics"), INFO, step=True, hold=now, end=f"{B['physics'][-1][1]:.0f}% physics test")
    c.line(S("math_t4"), ACC, 1.6, step=True, hold=now, end=f"{B['math_t4'][-1][1]:.0f}% math test")
    c.line(S("erdos"), ACC, 2.75, step=True, hold=now, end=f"{B['erdos'][-1][1]:.0f}% open problems")
    return c.svg("Best score so far on research-level tests: math, physics, software, and a set of open math problems, 2024 to 2026")


def c5m():
    c = Ch(168, 2025, 2026.95, .8, 2.4, mr=112)
    c.grid([(1, "×1"), (1.5, "×1.5"), (2, "×2")], [(2025, "2025"), (2025.5, "jul"), (2026, "2026"), (2026.5, "jul")])
    for f, col, wd, lab in (("biology", G3, 1.6, "biomedicine"), ("physics", INFO, 1.6, "physics"), ("cs", G1, 1.6, "comp. sci."), ("math", ACC, 2.75, "math")):
        c.line([(yf(p), v) for p, v in YOY[f]], col, wd, end=f"×{YOY[f][-1][1]:.2f} {lab}")
    return c.svg("Papers a month in each field as a multiple of the same month a year before, January 2025 to November 2026")


def c5y():
    c = Ch(168, 2015, 2026.2, 0, 4, mr=112)
    c.grid([(1, "×1"), (2, "×2"), (3, "×3"), (4, "×4")], [(2015.5, "2015"), (2020.5, "'20"), (2025.5, "2025")])
    for f, col, wd, lab in (("chemistry", G3, 1.6, "chemistry"), ("biology", G3, 1.6, "biology"), ("physics", INFO, 1.6, "physics"), ("math", ACC, 2.75, "math"),
                            ("cs", G1, 1.6, "comp. sci."), ("ai", "#d6dce3", 1.6, "AI")):
        s = FLD[f]
        c.line([(y + .5, s[y] / s[2015]) for y in sorted(s) if not (f == "biology" and y == 2022)], col, wd, end=f"×{s[2025] / s[2015]:.1f} {lab}")
    return c.svg("Papers a year in each field as a multiple of 2015, the chart the tab has today")


def c6a():
    c = Ch(150, 2015, 2027, 0, 5.5, mr=104, lead=False)
    c.grid([(1, "×1"), (2, "×2"), (3, "×3"), (4, "×4"), (5, "×5")], [(2015.5, "2015"), (2019.5, "'19"), (2023.5, "'23"), (2026.5, "2026")])
    c.band(PLAST + 1, 2027, ["not", "published", "yet"])
    for a, col, wd, lab in (("total", "#d6dce3", 1.6, "all"), ("medicine", ACT, 2.2, "medicine"), ("ai", ACC, 1.6, "AI-related")):
        c.line([(y + .5, PX[a][y]) for y in sorted(PX[a])], col, wd, end=f"×{PX[a][PLAST]:.1f} {lab}")
    return c.svg("Worldwide patent filings a year as a multiple of 2015: all, medicine, AI-related, 2015 to 2023")


G2025 = (SUB[2025] / SUB[2020]) ** (1 / 5)
PROJ = {y: SUB[2025] * G2025 ** (y - 2025) for y in range(2025, 2032)}


def c7a():
    c = Ch(176, 2020, 2036, 0, 1500, ml=36, mr=112)
    c.grid([(0, "0"), (500, "500"), (1000, "1,000"), (1500, "1,500")], [(2020.5, "2020"), (2025.5, "'25"), (2030.5, "'30"), (2035.5, "2035")])
    c.vmark(2026.96, "today", "nt")
    ex = [(y + .5, EXPY[y]) for y in range(2026, 2036)]
    c.line(ex, OKC, 1.6, dots="h", end=f"≈{sum(v for _, v in ex) / len(ex):,.0f} a year due")
    c.line([(y + .5, PROJ[y]) for y in range(2025, 2032)], ACT, 1.6, "pj", end=f"{PROJ[2031]:,.0f} projected")
    c.line([(y + .5, SUB[y]) for y in range(2020, 2026)], ACT, 2.2)
    c.note(2020.5, SUB[2020], "added", dy=15)
    c.note(2031, min(v for _, v in ex), "expiry dates on file", anchor="middle", dy=15)
    c.note(2029.2, PROJ[2029], "PROJECTION", anchor="end", dy=-8, cls="tg")
    return c.svg("Patents on approved US drugs: added a year (measured 2020 to 2025, then a labelled projection) against those whose expiry date falls in each year (schedule)")


DEEZ = [("2025-01", 10), ("2026-04", 44), ("2026-06", 50)]            # Deezer newsroom, read 12-19 (">50%" at the June 2026 peak)
STEAM = [("2024-01", 1.7), ("2025-10", 26.4), ("2026-10", 49.9)]        # one independent count of Steam disclosures, read 12-19


def c7c():
    c = Ch(132, 2024, 2027, 0, 60, mr=96)
    c.grid(YT((0, 20, 40, 60), lambda v: f"{v}%"), [(2024, "2024"), (2025, "'25"), (2026, "2026")])
    c.line([(yf(p), v) for p, v in DEEZ], "#d6dce3", dots="h", end="50%+ new music")
    c.line([(yf(p), v) for p, v in STEAM], G2, dots="h", end="50% new games")
    return c.svg("Reported by the platforms: share of new music uploads on Deezer that are fully AI-made, and share of new Steam games that disclose AI content")


def fork():
    """the forward view as the tree itself: one measured trunk, two labelled scenario branches."""
    t = f'<svg class="ch" viewBox="0 0 {W} 250" role="img" aria-label="A trunk measured to today that forks into two scenario branches: shared and enclosed">'
    for x, a, name, rows in ((4, "start", "SHARED", ("what AI makes alone", "stays nobody’s; open", "models keep pace; old", "patents fall on time")),
                             (328, "end", "ENCLOSED", ("a person signs what AI", "found; more patents on", "each medicine; the best", "models stay closed"))):
        t += f'<text class="el" x="{x}" y="12" text-anchor="{a}" style="letter-spacing:.2em">{name}</text><text class="tg" x="{x}" y="24" text-anchor="{a}">SCENARIO · IF, NOT WHEN</text>'
        t += "".join(f'<text x="{x}" y="{38 + i * 11}" text-anchor="{a}">{E(r)}</text>' for i, r in enumerate(rows))
    t += '<path class="gl" d="M10 178H322"/><text x="322" y="174" text-anchor="end">today · Dec 2026</text>'
    t += f'<path class="ln sc" d="M166 178C166 132 70 146 58 88" stroke="{OKC}" stroke-width="2.4"/><path class="ln sc" d="M166 178C166 132 262 146 274 88" stroke="{BAD}" stroke-width="2.4"/>'
    t += f'<path class="ln" d="M166 246V178" stroke="{TEXT}" stroke-width="2.75"/><circle cx="166" cy="178" r="4" fill="{SB}" stroke="{TEXT}" stroke-width="1.6"/>'
    t += '<text class="el" x="176" y="226">measured</text><text x="176" y="238">chapters 1–6</text>'
    t += '<text class="tg" x="156" y="214" text-anchor="end">6 TRIPWIRES</text><text x="156" y="226" text-anchor="end">say which way</text><text x="156" y="238" text-anchor="end">it leans</text>'
    return t + "</svg>"


# ---------------------------------------------------------------- page pieces
VD = {"a": "data agrees", "p": "partly", "n": "not as worded", "q": "can’t tell yet", "m": "model, not data"}
sp = lambda kd: f'<i class="sp {kd}">{"?" if kd == "q" else ""}</i>'      # the stamp: a drawn shape, never colour alone, always next to its word
mk = lambda *ks: "".join(f'<i class="mk {x[0]}">{x}</i>' for x in ks)


def vd(kind, text):
    return f'<p class="vd {kind}"><b>{sp(kind)}{VD[kind]}</b>{text}</p>'


def frame(i, key, name, marks, thesis, body, verdict, plan, nxt):
    return (f'<section class="fr" id="c{i}"><div class="fk"><span><b>{i}</b> · {name}</span><span>{mk(*marks)}</span></div>'
            f'<p class="th"><span>the thesis</span>“{thesis}”</p>{body}{verdict}'
            f'<details class="pl"><summary>data plan · chapter {i} · {plan.count("<div class=ind>")} indicators</summary>{plan}</details>'
            + (f'<a class="nx" href="#c{nxt[0]}">next · {nxt[1]} →</a>' if nxt else "") + "</section>")


TAG = {"T": ("today", "measurable today"), "R": ("rep", "reported"), "P": ("proj", "projection"), "M": ("model", "model"), "K": ("key", "needs a key"), "X": ("none", "no source")}
PRB = {"y": ("✓", "checked · works"), "n": ("✗", "checked · fails"), "h": ("◐", "checked · partly"), "u": ("·", "nothing to call")}


def ind(tag, name, src, proxy, probe, pnote):
    """one indicator: status tag · name · source line (key, licence, cadence, lag) · how honest the proxy is · probe result."""
    return (f'<div class=ind><p class="in"><i class="tg {TAG[tag][0]}">{TAG[tag][1]}</i>{name}</p><p class="is">{src}</p>'
            f'<p class="ip">{proxy}</p><p class="ic {probe}"><b>{PRB[probe][0]} {PRB[probe][1]}</b> · {pnote}</p></div>')


fig = lambda title, svg, cap, marks=(): f'<figure><h4>{title}<span>{mk(*marks)}</span></h4>{svg}<figcaption>{cap}</figcaption></figure>'


# ---------------------------------------------------------------- numbers the copy quotes
S11, S10 = SHARE[GLAST], SHARE[mp(mi(GLAST) - 12)]
onein = lambda v: f"1 in {round(100 / v):,}"
SO0, SO1 = SOQ["2022-11"], SOQ["2026-11"]
SODROP, WDROP = 100 * (1 - SO1 / SO0), 100 * (1 - WK("2026-11") / WK("2022-11"))
EXPAVG = sum(EXPY[y] for y in range(2026, 2036)) / 10
T4, ER, PH, CD = B["math_t4"], B["erdos"], B["physics"], B["code"]
T4M = round((yf(T4[-1][0]) - yf(T4[0][0])) * 12)
LATE = {int(y): v for y, v in OBL.items()}
LATE5 = 100 * sum(LATE[y]["late5"] for y in range(2020, 2027)) / sum(LATE[y]["n"] for y in range(2020, 2027))
RWM = {int(y): v for y, v in RW["machine"].items()}
yoy = lambda f: YOY[f][-1][1]
US, CN = "USA", "CHN"
import csv
_rec, _best = [], -1
for _r in sorted((r for r in csv.DictReader(open(D / "epoch/eci.csv")) if r["eci"] and r["date"] and r["Accessibility group"] == "Open weights"), key=lambda r: r["date"]):
    if float(_r["eci"]) > _best:
        _best = float(_r["eci"])
        _rec.append(_r["Country (of organization)"])
OPEN_RUN = next(i for i, c in enumerate(reversed(_rec)) if c != "China")   # record-setting open-weights models in a row that are Chinese (since DeepSeek-V3, 2024-12-26)


# ---------------------------------------------------------------- the data plan, chapter by chapter
P = {}
P[1] = (
    ind("T", "Patent filings by country (PCT)", "OECD SDMX · keyless · CC BY · yearly · lag 2–3 years",
        "Filings, not grants or worth. China’s far larger home-office filings are not in it. WIPO counts by filing date and has China ahead a year earlier.", "y", "the lead’s pull · 2015–2023 · WIPO release read")
    + ind("T", "AI papers by the authors’ country", "OpenAlex · keyless but metered ($0.10 a day per IP; a free key gives $1) · CC0 · daily",
          "A shared paper counts once per country. Volume, not quality. The newest year keeps filling for months.", "y", f"2015–2025 · China ahead from {ACROSS}")
    + ind("T", "Best model by country, and the months between", "Epoch capability index CSV · keyless · CC BY · as models are tested",
          "One index fitted over many tests. Closed Chinese models may be under-tested.", "y", f"US {USN:.0f} · China {CNN:.0f} · {LAGC} months")
    + ind("T", "Best open-weights model against best closed", "same file",
          "The cleanest ruler of what is given away. “Open” means the weights, not the training data.", "y", f"{LAGO25} months (Mar 2025) → {LAGO}")
    + ind("T", "Notable models a year by country", "Epoch notable-models CSV · keyless · CC BY", "“Notable” is Epoch’s editorial pick.", "y",
          f"2026: US {NOT['2026']['us']} · China {NOT['2026']['cn']} of {NOT['2026']['n']}")
    + ind("T", "Developers and pushes by country", "GitHub Innovation Graph CSV · keyless · CC0 · quarterly · lag 2 quarters",
          "China codes mostly on other platforms: this reads low for China.", "y", "2026 Q2 pushes: US 72 M · India 52 M · China 5 M")
    + ind("K", "Patents granted, by office and class", "USPTO Open Data Portal: unlocks with the USPTO key · WIPO statistics for the other offices",
          "Grants trail filings by 2–4 years.", "n", "USPTO answers 401 without a key · WIPO page loads, download not tried"))
P[2] = (
    ind("T", "New AI-tool repositories a month", "GitHub repo search by topic · keyless · 10 requests a minute · live on the tab",
        "Tags are self-chosen. Since 2025 agents open repositories themselves, so the line also counts machine output.", "y",
        f"live series · {FLOOD / 1000:.0f}k of November’s {RAWT[ENDM] / 1000:.0f}k are one bounty site’s entries: needs a flood guard")
    + ind("T", "Papers on language-model agents", "arXiv API · keyless · CC0 metadata · daily", "Counts wording in abstracts: follows fashion as well as work.", "y",
          f"{AX['2022Q1']['llm_agent']} a quarter (early 2022) → {AX['2026Q3']['llm_agent']:,}")
    + ind("T", "How long a task the best model carries", "METR time horizon, inside Epoch’s benchmark zip · keyless · CC BY",
          "Software tasks only; one lab’s method.", "y", f"{B['metr_min'][-1][1] / 60:.0f} hours (Apr 2026), from minutes in 2023")
    + ind("R", "Six dated marks", "the vendors’ own announcement pages · a hand-kept list",
          "Editorial: which dates count is a choice, so they are numbered marks, not data.", "y", "all six dates read at source"))
P[3] = (
    ind("T", "Commits signed by an agent, share of public commits", "GitHub commit search over complete one-hour windows · keyless · 10 a minute",
        f"A floor: only agents that sign, only public code. Claude Code alone is {CO_SHARE:.0f}% of all co-author signatures, so this is mostly one product’s footprint; Copilot and Cursor leave almost none.", "y",
        "2 hours a month sampled · month-wide queries time out and read 3× low")
    + ind("R", "Pull requests started by an agent", "GitHub Octoverse · yearly · the platform’s own count", "Cannot be recounted from outside. GitHub calls it a floor.", "y",
          "17% (Mar) → 40%+ (Sep 2026) · page read")
    + ind("R", "AI-written share of new functions", "Daniotti et al. · a classifier over 30 M commits · one-off", "Needs no signature, but Python only and it ends in 2024.", "y",
          "29% in the US at end 2024 · full text read")
    + ind("R", "What the labs say of their own code", "press · Google 75% · OpenAI 80% · Anthropic 70–90%",
          "Self-reported, undefined, uncheckable: a hatched band, never a line.", "y", "three articles read")
    + ind("T", "Questions asked on Stack Overflow", "Stack Exchange API · keyless · 300 calls a day · CC BY-SA",
          "Where developers asked each other. It was already falling before 2022.", "y", "18 months sampled · bursts get throttled")
    + ind("T", "Releases cut by bots", "GitHub releases of 12 core repos · live on the tab (“The exponential”)", "Twelve repos, hand-picked.", "y", "live series")
    + ind("X", "Private code", "none", "Most code is private. Only the vendors’ own telemetry sees it.", "u", "no public source exists"))
P[4] = (
    ind("T", "Marker words in abstracts", "PubMed E-utilities · keyless · daily", "A fingerprint that fades: it reads low after 2024. A floor only.", "y", "2015–2026 · four words")
    + ind("R", "Abstracts passed through a language model", "Kobak et al., excess-vocabulary method · same API",
          "Estimates a floor from every excess word, not four.", "h", "paper read (≥13.5% in 2024) · a monthly re-run is a build")
    + ind("T", "Papers that name an AI method, by field", "OpenAlex title and abstract search · metered", "AI as the paper’s tool, not as its writer.", "y",
          "2015–2025 · biology 2022 is a catalogue spike")
    + ind("T", "Papers a month by field against a year before", "arXiv + PubMed counts · live on the tab",
          "A jump says more is written. It does not say it is better, or true.", "y", "live series")
    + ind("T", "Retractions for machine-made text", "Retraction Watch via Crossref · open CSV, 69 MB · keyless",
          "Counts what got caught, years late. 2023 is one publisher’s purge.", "y", f"{RWM[2024]:,} in 2024 · {RWM[2025]:,} in 2025")
    + ind("X", "Papers with no human author", "none", "Journals require a human author, so the count is zero by rule.", "u", "one AI-written workshop paper (2025) is the known case"))
P[5] = (
    ind("T", "Research-level test records", "Epoch benchmark zip · keyless · CC BY · math, physics, code, open problems",
        "What AI can do on a test, not what it does in the field.", "y", "six series read")
    + ind("T", "Open problems solved, by date", "erdosproblems repo (YAML) + Epoch’s solved list",
          "No field says who solved it: AI credit has to be kept by hand.", "h", "1,221 problems read · the repo’s AI notes stop in Jun 2026")
    + ind("T", "Formal proofs: new Lean projects a month", "GitHub · live on the tab", "Counts projects, not theorems.", "y", "live series")
    + ind("T", "Biology preprints a month", "bioRxiv API · keyless", "Preprints only.", "h", "API answers · not wired")
    + ind("T", "AI-designed drugs in trials", "ClinicalTrials.gov API v2 · keyless · daily",
          "A search for “artificial intelligence” returns 4,831 studies, mostly AI as a device. A hand-kept list of molecules is needed.", "h", "API answers · list not built")
    + ind("X", "Chemistry", "none found", "No open research test in Epoch’s hub; chemRxiv refuses scripts.", "n", "403")
    + ind("X", "Share of a field’s results found by AI", "none, in any field", "The number this chapter is about. Authors are not asked.", "u", "no source exists"))
P[6] = (
    ind("T", "World patent filings: all, medicine, AI-related", "OECD · live on the tab · lag 2–3 years, drawn as a “not published yet” band",
        "“AI-related” means patents about AI, not by AI.", "y", f"live series to {PLAST}")
    + ind("K", "US patents a month by class and owner", "USPTO Open Data Portal: unlocks with the USPTO key", "Would cut the lag from three years to weeks.", "n", "401 without a key")
    + ind("T", "Patents on each approved drug", "FDA Orange Book zip · keyless · public domain · monthly",
          "US only. Rows repeat per strength, so count drug × patent. Expired listings vanish: snapshots must be kept.", "y",
          f"{OB['n_nda']:,} drugs · {OB['n_pat']:,} patents")
    + ind("T", "Late patents on old drugs", "same file: listing date against the drug’s approval date",
          "The closest open ruler of “evergreening”. Flat so far: no AI signal in it yet.", "y", f"{LATE5:.0f}% of listings since 2020 land 5+ years after approval")
    + ind("T", "Rules on AI and ownership", "Federal Register API · keyless · daily, plus court dockets by hand",
          "Law arrives as events, not as a series: dated marks.", "y", "18 USPTO notices on AI · guidance and docket read")
    + ind("R", "AI share of new music and games", "Deezer newsroom · a volunteer count of Steam disclosures · irregular",
          "Reported or self-disclosed. Two counts of Steam differ by ten points.", "y", "pages read · hollow dots only")
    + ind("T", "Copyright registrations", "US Copyright Office public records API", "Would show refusals for AI-made work.", "h", "API exists · query form not worked out")
    + ind("X", "Patents where AI did the inventing", "none", "No office asks. Words in the patent text are a weak hint.", "u", "no source exists")
    + ind("X", "AI share of new video", "none", "No platform publishes an upload count.", "u", "not found"))
P[7] = (
    ind("T", "Medicines losing their last patent, by year", "FDA Orange Book expiry dates", "A schedule on file. Extensions and new listings move it.", "y",
        f"{CAL[2027]} (2027) → {CAL[2031]} (2031)")
    + ind("P", "Drug patents added a year, continued", f"the 2020–25 rate, +{100 * (G2025 - 1):.1f}% a year", "A straight continuation: long-dashed and tagged.", "y", "from the same file")
    + ind("T", "Open-access share of new papers", "OpenAlex · metered", "Free to read is not free to reuse.", "y", f"{OASH[2015]:.0f}% (2015) → {OASH[2023]:.0f}% (2023), flat since")
    + ind("T", "Human visits to Wikipedia", "Wikimedia REST API · keyless · CC0 · monthly", "Visits, not edits.", "y", f"−{WDROP:.0f}% since Nov 2022")
    + ind("T", "Open-weights models published", "Hugging Face API · keyless", "A count, not a quality.", "h", "API answers · not wired")
    + ind("T", "Which patents block generics, by country", "Medicines Patent Pool, MedsPaL · public database", "Poorer countries only.", "h", "page loads · export not tried")
    + ind("R", "What may be owned, field by field", "US patent manual §2106 · European Patent Convention Art. 52 · a hand-kept table",
          "Law, not data: it says what may be patented, not what is.", "y", "both texts read")
    + ind("M", "The order of the fields", "model: what it costs to check a result", "Can be proven wrong: physics has to bend before biology does.", "u", "a model")
    + ind("M", "The two branches", "model: the six tripwires", "States conditions, never dates.", "u", "a model"))
ALLP = "".join(P.values())
NTAG = {t: ALLP.count(f'class="tg {TAG[t][0]}"') for t in TAG}
NPRB = {p: ALLP.count(f'class="ic {p}"') for p in PRB}


# ---------------------------------------------------------------- small schematics
def legend():
    t = f'<svg class="ch" viewBox="0 0 {W} 112" role="img" aria-label="The six ways a value is drawn, from measured to scenario">'
    rows = (("measured", "a count anyone can redo"), ("still running", "the period is not over"), ("not published yet", "never drawn as zero"),
            ("reported", "someone else’s number"), ("PROJECTION", "the measured trend, continued"), ("SCENARIO", "a model’s “if”, never a date"))
    for i, (a, b) in enumerate(rows):
        y = 10 + i * 18
        m = (f'<path class="ln" d="M0 {y}H52" stroke="{TEXT}" stroke-width="1.6"/>', f'<path class="ln pv" d="M0 {y}H52" stroke="{TEXT}" stroke-width="1.6"/>',
             f'<rect class="np" x="0" y="{y - 7}" width="52" height="14"/>',
             f'<path class="ln" d="M4 {y}H48" stroke="{G1}" stroke-width="1.6"/>' + "".join(f'<circle cx="{x}" cy="{y}" r="2.6" fill="{SB}" stroke="{G1}" stroke-width="1.4"/>' for x in (4, 48)),
             f'<path class="ln pj" d="M0 {y}H52" stroke="{ACT}" stroke-width="1.6"/>',
             f'<rect class="sc" x="0" y="{y - 7}" width="52" height="14"/><path class="ln sc" d="M0 {y}H52" stroke="{TEXT}" stroke-width="2.2"/>')[i]
        t += m + f'<text class="el" x="62" y="{y + 3}">{a}</text><text x="{62 + len(a) * 6.1 + 8:.0f}" y="{y + 3}">{b}</text>'
    return t + "</svg>"


def law():
    t = f'<svg class="ch" viewBox="0 0 {W} 122" role="img" aria-label="Two paths in the law today: what AI makes alone belongs to nobody; what AI finds and a person signs belongs to the signer">'
    for y, c, a, b, n in ((14, OKC, "AI makes it alone", "NOBODY’S · free", "no copyright · US, final Mar 2026"),
                          (66, ACT, "AI finds it, a person signs", "THE SIGNER’S · 20 years", "patent to the human who “conceives” · USPTO, Nov 2025")):
        t += (f'<text class="el" x="0" y="{y}">{a}</text><text class="el" x="{W}" y="{y}" text-anchor="end">{b}</text>'
              f'<path class="ln" d="M0 {y + 9}H{W - 9}" stroke="{c}" stroke-width="1.6"/><path d="M{W} {y + 9}l-9 -4v8z" fill="{c}"/><text x="0" y="{y + 23}">{n}</text>')
    return t + f'<text class="tg" x="0" y="116">NO PATENT SAYS WHAT THE AI DID · SO NOBODY CAN COUNT IT</text></svg>'


def place():
    t = f'<svg class="ch" viewBox="0 0 {W} 168" role="img" aria-label="Three ways to place the story on the tab: one story, a strip on top, a second tab">'
    box = lambda x, y, w, h, c=G3, sw=.8: f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="2" fill="none" stroke="{c}" stroke-width="{sw}"/>'
    tx = lambda x, y, s: f'<text class="sm" x="{x}" y="{y}">{s}</text>'
    for j, (name, sub) in enumerate((("W1 · one story", "recommended"), ("W2 · strip on top", "order kept"), ("W3 · second tab", "cut in two"))):
        x = 4 + j * 112
        t += f'<rect x="{x}" y="4" width="100" height="132" rx="8" fill="none" stroke="{ACC if j == 0 else G3}" stroke-width="{1.8 if j == 0 else 1}"/>'
        if j == 0:
            for i, n in enumerate(("question", "who is ahead", "the leap", "code", "papers", "fields", "owners", "next")):
                t += box(x + 8, 11 + i * 15, 84, 11, G2) + tx(x + 13, 19.5 + i * 15, f"{i} {n}")
        elif j == 1:
            t += box(x + 8, 11, 84, 27, ACC, 1.2) + tx(x + 13, 22, "6 claims") + tx(x + 13, 32, "+ verdicts")
            for i, n in enumerate(("toolbox", "exponential", "tools", "zoom", "models", "global view", "fields", "patents")):
                t += box(x + 8, 42 + i * 11.2, 84, 8.6) + tx(x + 13, 49 + i * 11.2, n)
        else:
            t += box(x + 8, 11, 48, 12) + tx(x + 12, 20, "evolution") + box(x + 58, 11, 34, 12, ACC, 1.2) + tx(x + 62, 20, "owners")
            for i, n in enumerate(("6 owners", "7 next")):
                t += box(x + 8, 28 + i * 15, 84, 11, G2) + tx(x + 13, 36.5 + i * 15, n)
            t += tx(x + 13, 74, "1–5 stay on") + tx(x + 13, 84, "the other tab")
        t += f'<text class="el" x="{x + 50}" y="150" text-anchor="middle">{name}</text><text x="{x + 50}" y="162" text-anchor="middle">{sub}</text>'
    return t + "</svg>"


# ---------------------------------------------------------------- chapter 0: the question, and the six claims with their verdicts
CLAIMS = [
    (1, "p", "China is up front.", f"In volume, yes: more patent filings since {PCROSS}, more AI papers since {ACROSS}. At the frontier, no: its best model is {LAGC:.0f} months behind."),
    (2, "p", "The 2022 leap was Codex and the tools, not GPT.", "The order is right: the model came first. The date is early: nothing public bends before 2023."),
    (3, "p", "AI now produces all code.", f"A fast-rising part, not all: {onein(S11)} public commits is signed by an agent. A year before: {onein(S10)}."),
    (4, "a", "It has started on research papers.", "Yes, since 2023. And its fingerprint is already fading from view."),
    (5, "p", "Math by humans is gone. Next: physics, chemistry, biology.", f"The tests are gone: 0 → 100% in {T4M} months. The papers are not: still signed by people, and twice as many."),
    (6, "q", "Patents show AI taking knowledge that should be shared.", "No patent says what the AI did. What can be measured: the fence around medicine keeps growing."),
    (7, "m", "What is taken next? What stays free?", "A model. So far AI has taken what the law keeps free: code, math. The fence starts at the lab. Of six tripwires, four lean “enclosed”."),
]
F0 = (f'<section class="fr" id="c0"><div class="fk"><span><b>0</b> · the question</span><span>{mk("changes")}</span></div>'
      '<p class="q0">AI has started to make the knowledge. Who will own it?</p>'
      + fig("everything · 12 months against 2019 · log", c0(),
            f"The tab’s “One global view”, moved to the top, with Codex and the agents marked. To {ENDM}: AI tools <b>×{C12['tools']:,.0f}</b> (the tab says ×{C12RAW:,.0f}: see chapter 2) · Lean <b>×{C12['lean']:.0f}</b> · "
            f"AI papers <b>×{C12['papers']:.1f}</b> · models <b>×{C12['models']:.1f}</b> · commits <b>×{C12['commits']:.1f}</b>.")
      + '<p class="k">your claims · tested</p><ol class="cl">'
      + "".join(f'<li><a href="#c{i}">{sp(kd)}<b>{c}</b><span><em>{VD[kd]}</em> · {t}</span></a></li>' for i, kd, c, t in CLAIMS)
      + '</ol><a class="nx" href="#c1">next · who is ahead →</a></section>')

LEG = ('<h3 id="read">how to read every line below</h3>' + legend()
       + f'<p class="d s">{mk("today")} on the tab now &nbsp;{mk("changes")} on the tab, changed &nbsp;{mk("new")} not on the tab yet. '
         'Every chart keeps the tab’s x-axis switch (years · months · weeks · days) wherever its source is that fine.</p>')

# ---------------------------------------------------------------- chapters 1 to 7
F = [F0]
F.append(frame(1, "ahead", "who is ahead", ("new",), "China is up front.",
               fig("patent filings a year · international (PCT)", c1a(),
                   f"China passed the US in <b>{PCROSS}</b> in this count; WIPO’s own count says 2019. {PLAST}: <b>{k(PCT[CN][PLAST])}</b> against <b>{k(PCT[US][PLAST])}</b>. The years after are not zero: the source has not published them.", ("new",))
               + fig("AI papers a year · by the authors’ country", c1b(),
                     f"China passed the US in <b>{ACROSS}</b>. 2025: <b>{k(AIP['cn'][2025])}</b> against <b>{k(AIP['us'][2025])}</b>. 2026 is held back while the year fills.", ("new",))
               + fig("the best model each country has · Epoch’s index", c1c(),
                     f"The US reached China’s best score <b>{LAGC} months</b> ago. But the best <i>open-weights</i> model has been Chinese <b>{OPEN_RUN} times in a row</b>, since December 2024.", ("new",)),
               vd("a", f"In volume. More international patent filings than the US since {PCROSS}, more AI papers since {ACROSS}.")
               + vd("n", f"At the frontier. China’s best model trails the best US one by {LAGC:.0f} months. For open models the gap was {LAGO25} months in March 2025.")
               + vd("a", "In what is given away. The free frontier is Chinese. That is tripwire 1 of chapter 7."),
               P[1], (2, "the leap")))
F.append(frame(2, "leap", "the leap", ("changes",), "Around 2022 the leap was not GPT. It was Codex and the tools: the moment AI went faster than its tools.",
               fig("new AI-tool repos a month · agent papers a month · log", c2(),
                   "<b>1</b> Codex, Aug 2021 · <b>2</b> Copilot for everyone, Jun 2022 · <b>3</b> ChatGPT, Nov 2022 · <b>4</b> tool calls in the API, Jun 2023 · "
                   f"<b>5</b> MCP, Nov 2024 · <b>6</b> coding agents, Feb 2025. Dotted: the raw count the tab draws, {RAWT[ENDM] / 1000:.0f}k. Of it, <b>{FLOOD / 1000:.0f}k</b> are entries for one bounty site, "
                   "each a tiny repo written by an agent; none existed in October.", ("changes",)),
               vd("a", f"The order. The model came first: Codex in August 2021. Through 2022 the tools did not follow: about {T22:.0f} new tool repos a month, flat. A model ahead of its tools is exactly what 2022 looks like.")
               + vd("n", f"The date, and “not GPT”. Nothing public bends in 2022. The bend follows ChatGPT: tool repos ×{TOOLS['2023-03'] / T22:.0f} by March 2023, agent papers ×10 within 2023. "
                         f"The steep part is 2025–26, when agents build the tools: ×{TOOLS[ENDM] / TOOLS['2025-03']:.0f} in 20 months."),
               P[2], (3, "code")))
F.append(frame(3, "code", "code", ("new",), "AI now produces all code. You can see it in the GitHub commit trend.",
               fig("how much code AI writes · four rulers, one axis", c3(),
                   f"Four rulers that do not agree, so all four are shown. <b>Signed commits</b> is the floor we can count ourselves: {S10:.1f}% → <b>{S11:.0f}%</b> in a year. "
                   "The hatched band is what the labs say of their own code: a claim, not a count.", ("new",))
               + fig("where developers used to ask · Stack Overflow questions a month · log", c3b(),
                     f"<b>{SO0:,}</b> in Nov 2022 → <b>{SO1:,}</b> in Nov 2026: −{SODROP:.0f}%. The asking moved from a public page to a private chat.", ("new",)),
               vd("a", f"The trend. Commits signed by an agent went from {onein(S10)} to {onein(S11)} in twelve months. GitHub counts 40%+ of pull requests as started by an agent.")
               + vd("n", f"“All”. The measured floor is {S11:.0f}% of public commits. The last independent study says 29% (US, end 2024). Only the labs say 75–90%, and only of their own code.")
               + vd("q", "Private code, which is most code. No public ruler exists."),
               P[3], (4, "papers")))
F.append(frame(4, "papers", "papers", ("new",), "And it has started on research papers. You can see the trend increasing.",
               fig("words language models overuse · share of PubMed abstracts", c4a(),
                   f"The fingerprint moves. “delve”: ×{PMS['delve'][2024] / PMS['delve'][2022]:.0f} by 2024, then nearly gone. “underscore”: still {PMS['underscore'][2026]:.0f}%. A marker stops marking once it is known.", ("new",))
               + fig("papers that name an AI method · share of each field", c4b(),
                     f"AI as the tool inside the paper. Physics <b>{AIU['physics'][2025]:.1f}%</b>, math <b>{AIU['math'][2025]:.1f}%</b> in 2025, from under 0.4% in 2015.", ("new",)),
               vd("a", f"Started, and dated: 2023. One study puts at least 13.5% of 2024 biomedical abstracts through a language model. Retractions for machine-made text: {RWM[2024]:,} in 2024.")
               + vd("q", "How much today. The marker words fall after 2024 while the writing goes on, so this ruler now reads low. The better the model, the less it shows."),
               P[4], (5, "fields")))
SW5 = ('<figure class="sw"><input type="radio" name="x5" id="xm" checked><input type="radio" name="x5" id="xy">'
       f'<h4>what gets published · papers in each field<span>{mk("changes")}</span></h4>'
       '<div class="gseg"><label for="xy">years</label><label for="xm">months</label><i class="no">weeks</i><i class="no">days</i></div>'
       f'<div class="pm">{c5m()}<figcaption>Each month against the same month a year before. Nov 2026: math <b>×{yoy("math"):.2f}</b> · comp. sci. <b>×{yoy("cs"):.2f}</b> · '
       f'physics <b>×{yoy("physics"):.2f}</b> · biomedicine <b>×{yoy("biology"):.2f}</b>.</figcaption></div>'
       f'<div class="py">{c5y()}<figcaption>The tab’s chart today: each year against 2015. At this zoom math is <b>×{FLD["math"][2025] / FLD["math"][2015]:.1f}</b> and nothing seems to happen. '
       'The switch works here: the same fields, months against years.</figcaption></div></figure>')
F.append(frame(5, "fields", "fields", ("changes",), "It is taking the fields one by one. Math done by humans is gone. Tomorrow physics, chemistry, biology.",
               fig("what AI can do · best score on research-level tests", c5a(),
                   f"Research math: 0 → <b>100%</b> in {T4M} months. Physics <b>{PH[-1][1]:.0f}%</b>. Of 68 open math problems, one model run solved <b>{ER[-1][1] * 68 / 100:.0f}</b>; "
                   "26 have fallen since August, by anyone (Epoch’s list).", ("new",))
               + SW5,
               vd("a", f"The tests. Research-level math went from 0 to 100% in {T4M} months, physics is at {PH[-1][1]:.0f}%, and open problems are falling.")
               + vd("p", f"The order, so far. Papers a month against a year before: math ×{yoy('math'):.1f}, physics ×{yoy('physics'):.1f}, biomedicine ×{yoy('biology'):.1f}. Math first, as you said.")
               + vd("n", "“Gone”. Every one of those papers carries human names, and there are twice as many, not fewer. The exam is gone. The mathematician is not.")
               + vd("q", "Chemistry and biology. No open research test, and no monthly count we could reach."),
               P[5], (6, "owners")))
F.append(frame(6, "owners", "owners", ("changes",), "If AI makes everything, as with games and video now, how can copyright and patents still apply? Patents show AI taking knowledge that should be shared.",
               fig("the law today · two paths", law(), "The old system still applies, through the signature. An AI cannot be an author or an inventor; a person who signs what it found can own it.", ("new",))
               + fig("patent filings · world · against 2015", c6a(),
                     f"{PLAST}: all <b>×{PX['total'][PLAST]:.2f}</b> · medicine <b>×{PX['medicine'][PLAST]:.2f}</b> · AI-related <b>×{PX['ai'][PLAST]:.1f}</b>. “AI-related” is patents <i>about</i> AI, not <i>by</i> AI.", ("today",))
               + f'<div class="st"><p><b>{OB["mean"]:.1f}</b>patents on a patented US drug, on average</p><p><b>1 in 10</b>drugs carries 13 or more</p>'
                 f'<p><b>{OB["top10"]:.0f}%</b>of listings sit with the ten largest holders</p></div>'
               + fig("reported by the platforms · AI share of what is new", c7c(),
                     "Hollow dots: not our count. Deezer: over half of the music delivered in June 2026 was fully AI-made, and 1–3% of what people play. Steam: games that disclose AI content.", ("new",)),
               vd("q", "What AI invented. No patent office asks and no patent says. The one number this thesis needs is collected by nobody.")
               + vd("a", "The old system still applies. What AI makes alone is nobody’s (in the US); what AI finds and a person signs is owned for 20 years.")
               + vd("p", f"Medicine. The fence grows: {SUB[2025]} patent listings added in 2025, about {EXPAVG:.0f} fall due a year. But it is not more concentrated, and it shows no AI effect yet."),
               P[6], (7, "what is next")))
ORDER = (("code", "a test run · seconds", f"test {CD[-1][1]:.0f}% · {S11:.0f}–40% of the work", "what AI writes alone has no copyright (US)", "falling"),
         ("math", "a proof checker · minutes", f"test {T4[-1][1]:.0f}% · papers ×{yoy('math'):.1f}", "a theorem cannot be patented", "falling"),
         ("physics", "a derivation, then an experiment", f"test {PH[-1][1]:.0f}% · papers ×{yoy('physics'):.1f}", "a law of nature cannot be patented", "next"),
         ("chemistry", "a lab · weeks", "no open test · no count", "a new molecule can be patented", "unmeasured"),
         ("biology", "a lab · months", f"no open test · papers ×{yoy('biology'):.1f}", "engineered sequences and methods can be patented", "not yet"),
         ("medicine", "a trial · years", "first AI-designed drug in phase III · none approved", "a patent, plus years of market exclusivity", "last"))
TW = (("the open gap", f"best open model behind the best closed: {LAGO25} → {LAGO} months", "e"),
      ("the medicine fence", f"drug patents added a year: {SUB[2020]} → {SUB[2025]} · falling due: about {EXPAVG:.0f}", "e"),
      ("works AI makes alone", "no copyright · US, final Mar 2026", "s"),
      ("inventions AI finds", "patent to the person who signs · USPTO, Nov 2025", "e"),
      ("the commons people wrote", f"Stack Overflow questions −{SODROP:.0f}% · Wikipedia visits −{WDROP:.0f}% since Nov 2022", "e"),
      ("open papers", f"free to read: {OASH[2015]:.0f}% → {OASH[2023]:.0f}% of articles, flat since", "s"))
LEAN = {"e": "→ enclosed", "s": "→ shared"}
B7 = ('<figure><h4>the order · what falls next' + f'<span>{mk("new")}</span></h4><p class="mt"><i class="sp m"></i>MODEL · what a machine can check, AI takes first</p><ol class="ls">'
      + "".join(('<li class="fz">from here down, the result can be patented</li>' if i == 3 else "")
                + f'<li><em>{st}</em><b>{i + 1} {n}</b><span>checked by {by}</span><span>today: {now}</span><span class="lw">the law: {lw}</span></li>' for i, (n, by, now, lw, st) in enumerate(ORDER))
      + '</ol><figcaption>So far AI has taken what the law keeps free. The fence starts where the lab starts, and there a person signs. Medicine comes last: discovery gets cheap, '
        'the trial and its patent stay. Where a result cannot be owned, ownership moves to the machine that makes it: tripwire 1.</figcaption></figure>'
      + '<figure><h4>six tripwires · measured today' + f'<span>{mk("new")}</span></h4><ol class="ls">'
      + "".join(f'<li><em class="{ln}">{LEAN[ln]}</em><b>{i + 1} {n}</b><span>{t}</span></li>' for i, (n, t, ln) in enumerate(TW))
      + '</ol><figcaption>Today <b>4 lean enclosed, 2 lean shared</b>. A reading of six counts, not a forecast.</figcaption></figure>'
      + fig("patents on US medicines · added a year against falling due", c7a(),
            f"Solid: added that year, counted. Hollow: the expiry dates on file, a schedule. Long dash: the 2020–25 rate continued, a projection. "
            f"Medicines losing their last patent: {CAL[2027]} in 2027 · {CAL[2029]} in 2029 · {CAL[2031]} in 2031.", ("new",))
      + fig("where it forks", fork(), "The trunk is measured. The branches are conditions: each tripwire that moves pushes toward one of them.", ("new",))
      + '<div class="two"><div><p class="k">free today</p><ul><li>what AI makes alone (US)</li>'
        f'<li>models {LAGO:.0f} months behind the best</li><li>{OASH[2025]:.0f}% of new papers, to read</li><li>{CAL[2027]}–{CAL[2031]} medicines a year leaving patent</li></ul></div>'
        '<div><p class="k">taken today</p><ul><li>what AI finds and a person signs</li><li>the best models</li><li>the questions people asked in public</li>'
        f'<li>+{SUB[2025] - EXPAVG:.0f} drug-patent listings a year, net</li></ul></div></div>')
F.append(frame(7, "next", "what is next", ("new",), "What will be taken next, and what will be free? If the old system stays and companies patent everything, medicine above all, where are we heading?",
               B7, vd("m", "Nothing in this chapter is a forecast. The order is a model. The branches are “if”, never “when”. Only the tripwires and the expiry calendar are counted."),
               P[7], None))

# ---------------------------------------------------------------- today -> after, placement, plan summary, decisions
MAPL = (("The toolbox", "2 · the leap", "the four drawers, under the tools line"), ("The exponential", "3 · code", "how fast the stack ships, bots counted"),
        ("The tools are evolving too", "2 · the leap", "becomes the chapter’s chart, six marks added"), ("Zoom the x-axis", "every chapter", "the switch each chart carries"),
        ("Models, as lines", "1 · who is ahead", "gains the split by country"), ("One global view", "0 · the question", "moves to the top"),
        ("Science, field by field", "5 · fields", "opens on months, not years"), ("Patents, all and by field", "6 · owners", "joined by the law and the medicine fence"))
MAP = ('<h2 id="map">Today → after</h2><p class="d">Nothing on the tab is removed. Eight sections become seven questions; ten charts are new.</p><ul class="mp">'
       + "".join(f'<li><span>{a}</span><span><b>{b}</b><br>{c}</span></li>' for a, b, c in MAPL) + '</ul>'
       + '<figure><h4>three ways to place it</h4>' + place()
       + '<figcaption><b>W1</b> rebuilds the tab as the story. <b>W2</b> keeps today’s order and adds the claims on top. <b>W3</b> moves chapters 6 and 7 to their own tab.</figcaption></figure>')

PLAN = (f'<h2 id="plan">The data plan in one screen</h2><p class="d">{sum(NTAG.values())} indicators, each inside its chapter above (“data plan”). Every source was called today. The tab measures how fast. The plan adds what it lacks: who, how much of the work, who owns it, what stays open.</p><ul class="mp pn">'
        f'<li><span><i class="tg today">measurable today</i></span><span><b>{NTAG["T"]}</b> · no key · ready for the nightly job</span></li>'
        f'<li><span><i class="tg rep">reported</i></span><span><b>{NTAG["R"]}</b> · someone else’s number, entered by hand, drawn hollow</span></li>'
        f'<li><span><i class="tg key">needs a key</i></span><span><b>{NTAG["K"]}</b> · US patents by month wait for the USPTO key; nothing else waits on it</span></li>'
        f'<li><span><i class="tg proj">projection</i></span><span><b>{NTAG["P"]}</b> · a measured rate, continued and tagged</span></li>'
        f'<li><span><i class="tg model">model</i></span><span><b>{NTAG["M"]}</b> · the order of the fields, the two branches</span></li>'
        f'<li><span><i class="tg none">no source</i></span><span><b>{NTAG["X"]}</b> · said on the page as “nobody counts this”</span></li></ul>'
        f'<p class="d s">Probes: {NPRB["y"]} work · {NPRB["h"]} work partly · {NPRB["n"]} fail · {NPRB["u"]} have nothing to call.</p>'
        '<p class="k">found on the way · for the build</p><ul class="fd">'
        '<li>Month-wide commit searches time out and read 3× low. Complete one-hour windows do not.</li>'
        f'<li>The Toolbox’s 2026 numbers are frozen: its GitHub cache never expires. The tab shows <b>{LIVEGH["topics"]["ai-agents"]["repos_per_year"]["2026"]:,}</b> ai-agents repos for 2026; GitHub answers <b>{GTR["year"]["n"]:,}</b> today.</li>'
        f'<li>November’s jump is one bounty site: <b>{FLOOD:,}</b> of the {GTR["months"]["2026-11"]["n"]:,} new ai-agents repos are make.fun entries written by agents. Without them the tools line grows '
        f'{100 * (TOOLS[ENDM] / TOOLS["2026-10"] - 1):.0f}% that month, not {100 * (RAWT[ENDM] / RAWT["2026-10"] - 1):.0f}%. The series needs a flood guard.</li>'
        '<li>Orange Book rows repeat per strength: raw rows overstate patents 3×. Expired listings vanish, so nightly snapshots are the only history.</li>'
        '<li>OpenAlex is keyless but metered per IP, shared with the nightly job. Weekly pulls fit; daily ones do not.</li>'
        '<li>Marker words and signatures are floors that sink as models improve. Volume and test records do not depend on anyone confessing.</li></ul>')

QS = (("The tab today is eight sections in the order they were built. The frames above put the same charts, and ten new ones, into one argument of seven questions (W1).",
       "Should the tab be rebuilt as that one story?", "yes", "You asked for one argument. A strip on top (W2) keeps the pile; a second tab (W3) cuts the argument where it starts to matter."),
      ("Each chapter opens with your claim as a sentence and ends with stamps. Of the six claims, four come out “partly”, one “agrees”, one “can’t tell”.",
       "Should visitors see the stamps?", "yes", "A page that grades its own thesis is harder to wave away than one that only shows curves going up."),
      ("Chapter 7 holds what the tab has never shown: a projection, an order-of-fields model and two scenario branches. All are dashed or dotted, tagged, and carry no dates.",
       "Should the public page carry them?", "yes", "It is the question you asked. The line grammar keeps a model from ever looking like a count."),
      (f"{NTAG['T']} indicators need no key and can be wired now. US patents by month wait for the USPTO key.",
       "Should the build start without the key?", "yes", "Chapter 6 stands on OECD and FDA meanwhile. The key adds one series, not a redesign."),
      ("Music and games have no open count. The only numbers are a platform’s own (Deezer) and a volunteer count of disclosures (Steam).",
       "Should chapter 6 show them as hollow “reported” dots?", "yes", "They are where people already see “everything is generated”. Tagged as reported, they stay honest."))
ASK = ('<h2 id="ask">Five decisions</h2><p class="d">The chips only mark a choice on this page; they send nothing. Answers go to MAIN in chat, for example “1 yes · 2 yes · 3 no”.</p>'
       + "".join(f'<div class="dq"><p><b>{i + 1}</b> · {st} <b>{q}</b></p><input type="radio" name="q{i}" id="q{i}y"><label for="q{i}y">yes</label>'
                 f'<input type="radio" name="q{i}" id="q{i}n"><label for="q{i}n">no</label><p class="rc"><b>architect · {r}</b> {why}</p></div>' for i, (st, q, r, why) in enumerate(QS)))


# ---------------------------------------------------------------- what could not be verified, sources, assembly
NV = ("The 2026 Math Olympiad result for AI: not found.",
      "Allen v. Perlmutter (copyright on an AI-assisted image): no ruling found after January 2026.",
      "OpenAI’s “over 700 proofs” of October 2026: stated on Epoch’s page; the release itself was not read.",
      "UK: the government report of 18 March 2026 exists; that it leans to ending protection for computer-generated works comes from a law-firm note that blocks scripts.",
      "China: court rulings on AI-made works point both ways; no primary source read.",
      "The coding study: full text read on arXiv. Its 2022 starting value and China’s share were not found there, so neither is drawn.",
      "Steam: two counts disagree (50% of October 2026 releases against 31% of January–July 2026). One is drawn, the other is named here.",
      "Deezer: no share found at source between January 2025 and April 2026, so none is drawn.",
      "Video: no platform publishes how much of what is uploaded is AI-made.",
      "Chemistry and biology: no research-level test found in Epoch’s hub.",
      "AI Index 2026 country figures: seen second-hand only, not used.")
SRC = (("the live tab", "https://veraldar.org/world-tree.html"), ("its data file", "https://veraldar.org/evolution.json"),
       ("Epoch · benchmarks", "https://epoch.ai/benchmarks"), ("Epoch · open math problems", "https://epoch.ai/benchmarks/frontiermath-erdos"),
       ("GitHub Octoverse 2026", "https://github.blog/news-insights/octoverse/octoverse-commits-pushes-reach-new-highs-in-2026-as-developers-build-with-agents/"),
       ("GitHub Innovation Graph", "https://github.com/github/innovationgraph"),
       ("WIPO · China top filer, 2019", "https://www.wipo.int/pressroom/en/articles/2020/article_0005.html"),
       ("Daniotti et al. · who is using AI to code", "https://arxiv.org/abs/2506.08945"), ("Kobak et al. · excess words in abstracts", "https://arxiv.org/abs/2406.07016"),
       ("Google · 75%", "https://www.semafor.com/article/04/24/2026/google-ceo-says-75-of-companys-new-code-is-ai-generated"),
       ("OpenAI · 80%", "https://thenextweb.com/news/openai-brockman-80-percent-code-ai-productivity-claim"),
       ("Anthropic · 70–90%", "https://fortune.com/2026/01/29/100-percent-of-code-at-anthropic-and-openai-is-now-ai-written-boris-cherny-roon/"),
       ("AI Scientist in Nature", "https://www.cs.ubc.ca/news/2026/03/ai-scientist"), ("Retraction Watch data", "https://gitlab.com/crossref/retraction-watch-data"),
       ("Erdős problems repo", "https://github.com/teorth/erdosproblems"),
       ("US Supreme Court · docket 25-449", "https://www.supremecourt.gov/docket/docketfiles/html/public/25-449.html"),
       ("USPTO guidance · 28 Nov 2025", "https://www.federalregister.gov/documents/2025/11/28/2025-21457/revised-inventorship-guidance-for-ai-assisted-inventions"),
       ("UK Supreme Court · Thaler", "https://www.supremecourt.uk/cases/uksc-2021-0201"), ("EPO · J 8/20", "https://www.epo.org/en/boards-of-appeal/decisions/j200008eu1"),
       ("US Copyright Office · AI", "https://www.copyright.gov/ai/"),
       ("what may be patented · US manual §2106", "https://www.uspto.gov/web/offices/pac/mpep/s2106.html"), ("what may be patented · EPC Art. 52", "https://www.epo.org/en/legal/epc/2020/a52.html"),
       ("UK report on copyright and AI", "https://www.gov.uk/government/publications/report-and-impact-assessment-on-copyright-and-artificial-intelligence"),
       ("FDA Orange Book files", "https://www.fda.gov/drugs/drug-approvals-and-databases/orange-book-data-files"),
       ("AI-designed drug, human inventors", "https://www.steptoe.com/en/news-publications/step-into-ip-blog/the-weekly-inference-an-ai-designed-drug-enters-phase-iii-its-patents-name-only-people.html"),
       ("Deezer · over 50%", "https://newsroom-deezer.com/2026/07/ai-music-exceeds-50-percent-daily-uploads-deezer/"),
       ("Deezer · 44%", "https://newsroom-deezer.com/2026/04/ai-generated-tracks-represent-44-of-new-uploaded-music/"),
       ("Steam disclosures · one count", "https://www.gadgetreview.com/49-9-of-all-new-games-released-on-steam-in-october-disclosed-using-ai-content-up-from-1-7-of-games-in-january-2024"),
       ("Steam disclosures · another", "https://www.pcgamer.com/gaming-industry/steam-week-in-review-take-cover-because-it-looks-like-more-than-half-of-steam-games-will-have-an-ai-disclosure-by-2027-2028/"),
       ("Stack Exchange API", "https://api.stackexchange.com/docs"), ("Wikimedia API", "https://wikimedia.org/api/rest_v1/"),
       ("ClinicalTrials.gov API", "https://clinicaltrials.gov/data-api/api"), ("Federal Register API", "https://www.federalregister.gov/developers/documentation/api/v1"),
       ("mark 1 · Codex", "https://openai.com/index/openai-codex/"),
       ("mark 2 · Copilot for everyone", "https://github.blog/news-insights/product-news/github-copilot-is-generally-available-to-all-developers/"),
       ("mark 3 · ChatGPT", "https://openai.com/index/chatgpt/"), ("mark 4 · tool calls", "https://openai.com/index/function-calling-and-other-api-updates/"),
       ("mark 5 · MCP", "https://www.anthropic.com/news/model-context-protocol"), ("mark 6 · coding agents", "https://www.anthropic.com/news/claude-3-7-sonnet"))
END = ('<h2 id="nv">Could not verify</h2><ul class="fd">' + "".join(f"<li>{x}</li>" for x in NV) + "</ul>"
       + '<details><summary>sources · ' + str(len(SRC)) + ' links, each answered today</summary><ul class="sr">'
       + "".join(f'<li>{a} <a href="{u}">{u.split("/")[2].replace("www.", "")}</a></li>' for a, u in SRC) + "</ul></details>"
       + f'<p class="k">what changed</p><p class="d s">{REV}: first version. Nothing earlier to compare with.</p>')

CSS = """:root{--bg:#07080e;--sb:#06070c;--sf:#0d0f18;--hv:#161a26;--bd:rgba(196,204,255,.13);--tx:#e9ebf5;--dm:#8b90a8;--ok:#72d19a;--act:#e6b35a;--bad:#ec7c7c;--inf:#7ab4e6;--acc:#199e70;color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--tx);font:12.5px/1.5 "CommitMono","Commit Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;-webkit-text-size-adjust:100%;overflow-wrap:break-word}
main{max-width:360px;margin:0 auto;padding:0 14px 56px}
a{color:var(--inf);text-decoration:none}
p{margin:6px 0}
ul,ol{margin:8px 0 0;padding:0;list-style:none}
h1{font-size:22px;line-height:1.2;font-weight:600;margin:4px 0 8px}
h2{font-size:16px;line-height:1.3;font-weight:600;margin:30px 0 6px}
h3,.k{font-size:10.5px;letter-spacing:.24em;text-transform:uppercase;font-weight:400;color:var(--dm);margin:22px 0 6px}
.d{color:var(--dm)}.s{font-size:11px}
.rail{position:sticky;top:0;z-index:9;display:flex;justify-content:space-between;background:var(--bg);border-bottom:1px solid var(--bd);margin:0 -14px;padding:7px 12px;font-size:11px}
.rail a{color:var(--dm);padding:2px 4px}
.fr{background:var(--sb);margin:24px -14px 0;padding:14px 14px 12px;border-top:1px solid var(--bd);border-bottom:1px solid var(--bd)}
.fk{display:flex;justify-content:space-between;align-items:center;font-size:10.5px;letter-spacing:.24em;text-transform:uppercase;color:var(--dm)}
.fk b{color:var(--tx)}
.th,.q0{font-size:16px;line-height:1.35;margin:10px 0 2px}
.q0{font-size:20px;line-height:1.25;font-weight:600}
.th span{display:block;font-size:9.5px;letter-spacing:.28em;text-transform:uppercase;color:var(--dm);margin-bottom:3px}
.mk{font-style:normal;font-size:8.5px;letter-spacing:.12em;text-transform:uppercase;border:1px solid var(--bd);border-radius:3px;padding:1px 4px;margin-left:4px;color:var(--dm);white-space:nowrap}
.mk.n{color:var(--ok);border-color:var(--ok)}.mk.c{color:var(--act);border-color:var(--act)}
figure{margin:16px 0 0}
figure h4{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:11px;font-weight:400;color:var(--dm);margin:0 0 5px}
figcaption{font-size:11px;color:var(--dm);margin-top:4px}
figcaption b,figcaption i{color:var(--tx);font-weight:400}
.ch{display:block;width:100%;height:auto;overflow:visible}
.ch text{font:9.5px "CommitMono","Commit Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;fill:var(--dm)}
.ch .el,.ch .nl{fill:var(--tx)}
.ch .el{font-size:10px}
.ch .tg{font-size:7.5px;letter-spacing:.14em}
.ch .sm{font-size:8px}
.gl{stroke:rgba(196,204,255,.3);stroke-dasharray:1 3;fill:none}
.ln{fill:none;stroke-linejoin:round;stroke-linecap:round}
.ln.pv{stroke-dasharray:3 4;opacity:.6}
.ln.pj{stroke-dasharray:7 4}
.ln.sc{stroke-dasharray:.5 4.5}
.np{fill:rgba(196,204,255,.06)}
rect.sc,rect.hx{fill:url(#hx)}
.hx{stroke:var(--dm);stroke-width:.7;stroke-dasharray:2 3}
.ld{stroke:var(--dm);stroke-width:.6;fill:none}
.br{stroke:var(--tx);stroke-width:1;fill:none}
.nt{stroke:var(--dm);stroke-dasharray:2 3;fill:none;opacity:.75}
.nt.s{stroke:var(--tx);opacity:.5}
.vd{margin:8px 0 0;padding:6px 9px;border-left:2px solid var(--dm);background:var(--sf);font-size:12px}
.vd b{display:block;font-size:9.5px;letter-spacing:.2em;text-transform:uppercase;font-weight:400;margin-bottom:1px}
.vd.a{border-color:var(--ok)}.vd.a b,.sp.a{color:var(--ok)}
.vd.n{border-color:var(--bad)}.vd.n b,.sp.n{color:var(--bad)}
.vd.p{border-color:var(--act)}.vd.p b,.sp.p{color:var(--act)}
.vd.q{border-color:var(--inf)}.vd.q b,.sp.q{color:var(--inf)}
.vd.m{border-left-style:dotted;border-color:var(--tx)}
.sp{display:inline-block;width:9px;height:9px;border:1.5px solid;border-radius:50%;margin-right:7px;font-style:normal;vertical-align:-1px}
.sp.a{background:currentColor}
.sp.p{background:linear-gradient(90deg,currentColor 50%,transparent 50%)}
.sp.q{border:0;width:auto;height:auto;font-weight:600;vertical-align:0}
.sp.m{border-radius:0;transform:rotate(45deg) scale(.82)}
.cl li{border-top:1px solid var(--bd)}
.cl a{display:grid;grid-template-columns:20px 1fr;padding:7px 0;color:var(--tx)}
.cl .sp{grid-row:1/3;margin:5px 0 0}
.cl .sp.q{margin:0}
.cl b{font-weight:400}
.cl span{color:var(--dm);font-size:11px}
.cl em{font-style:normal;font-size:9.5px;letter-spacing:.16em;text-transform:uppercase}
details{margin-top:12px;border:1px solid var(--bd);border-radius:4px}
summary{cursor:pointer;padding:7px 9px;font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--dm)}
.ind{padding:8px 9px;border-top:1px solid var(--bd)}
.ind p{margin:0}
i.tg{font-style:normal;font-size:8.5px;letter-spacing:.1em;text-transform:uppercase;padding:1px 4px;border:1px solid var(--bd);border-radius:3px;margin-right:6px;color:var(--dm);white-space:nowrap}
i.tg.today{color:var(--ok);border-color:var(--ok)}
i.tg.proj{color:var(--act);border-color:var(--act);border-style:dashed}
i.tg.model{color:var(--tx);border-color:var(--tx);border-style:dotted}
i.tg.key{color:var(--inf);border-color:var(--inf)}
i.tg.none{color:var(--bad);border-color:var(--bad)}
.is,.ic{font-size:11px;color:var(--dm)}
.ip{font-size:11.5px}
.ic b{font-weight:400}
.ic.y b{color:var(--ok)}.ic.n b{color:var(--bad)}.ic.h b{color:var(--act)}
.gseg{display:inline-flex;border:1px solid var(--bd);border-radius:4px;overflow:hidden;font-size:10.5px;margin-bottom:6px}
.gseg i,.gseg label{font-style:normal;padding:3px 9px;color:var(--dm);cursor:pointer}
.gseg .no{opacity:.4;cursor:default}
.sw input,.dq input{position:absolute;opacity:0;pointer-events:none}
.sw .py,#xy:checked~.pm{display:none}
#xy:checked~.py{display:block}
#xm:checked~.gseg label[for=xm],#xy:checked~.gseg label[for=xy]{background:var(--hv);color:var(--tx)}
.nx{display:block;margin-top:12px;font-size:11px;text-align:right;color:var(--dm)}
.mt{font-size:9.5px;letter-spacing:.08em;color:var(--tx);margin:0}
.ls{font-size:11.5px;margin-top:6px}
.ls li{border-top:1px solid var(--bd);padding:6px 0}
.ls b{font-weight:400;display:block}
.ls span{display:block;color:var(--dm);font-size:11px}
.ls em{float:right;font-style:normal;font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:var(--dm)}
.ls em.e{color:var(--bad)}.ls em.s{color:var(--ok)}
.st,.two{display:grid;gap:10px;margin-top:14px;font-size:11px;color:var(--dm)}
.st{grid-template-columns:1fr 1fr 1fr}
.st p{margin:0}
.st b{display:block;font-size:18px;font-weight:400;color:var(--tx)}
.two{grid-template-columns:1fr 1fr}
.two .k{margin:0 0 2px}
.two li{border-top:1px solid var(--bd);padding:4px 0;color:var(--tx)}
.mp li{display:grid;grid-template-columns:38% 1fr;gap:8px;border-top:1px solid var(--bd);padding:6px 0;font-size:11.5px;color:var(--dm)}
.mp li>span:first-child{color:var(--tx)}
.mp b{color:var(--tx);font-weight:400}
.pn i.tg{margin:0}
.fd li,.sr li{border-top:1px solid var(--bd);padding:5px 0;font-size:11.5px}
.fd b{font-weight:400}
.sr li{padding:5px 9px;font-size:11px;color:var(--dm)}
.dq{border:1px solid var(--bd);border-radius:4px;padding:9px;margin-top:10px}
.dq p{margin:0}
.dq p b{font-weight:400;color:var(--tx)}
.dq>p:first-child{color:var(--dm)}
.dq label{display:inline-block;border:1px solid var(--bd);border-radius:12px;padding:3px 16px;margin:8px 8px 6px 0;color:var(--dm);cursor:pointer}
.dq input:checked+label{border-color:var(--tx);color:var(--tx);background:var(--hv)}
.rc{font-size:11px;color:var(--dm)}
.dq .rc b{color:var(--ok)}
.fr,h2,h3{scroll-margin-top:38px}
i.tg.rep{color:var(--tx);border-color:var(--dm)}
.ls .lw{color:var(--tx)}
.ls .fz{border-top:1px dashed var(--act);padding:3px 0;font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:var(--act)}
.ls .fz+li{border-top:0}"""

RAIL = '<nav class="rail">' + "".join(f'<a href="#c{i}">{i}</a>' for i in range(8)) + '<a href="#map">map</a><a href="#plan">plan</a><a href="#ask">ask</a></nav>'
DOC = ('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
       f'<title>World-tree #evolution · one story, seven questions</title><style>{CSS}</style></head><body>'
       '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><pattern id="hx" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">'
       f'<path d="M0 0V5" stroke="{DIM}" stroke-width="1" opacity=".55"/></pattern></defs></svg><main>'
       '<p class="k">world-tree · #evolution · architect review</p><h1>One story, seven questions</h1>'
       f'<p class="d s">{REV} · design only: nothing here is live</p>'
       '<p>The tab, redrawn as one argument. Below: the new tab as eight frames carrying today’s real numbers, the data behind each frame, and five yes/no decisions.</p>'
       + RAIL + F[0] + LEG + "".join(F[1:]) + MAP + PLAN + ASK + END + "</main></body></html>")

out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / "Work/root-coord-pwa/artifacts/evolution-architect-redesign.html"
out.write_text(DOC, encoding="utf-8")
print(f"{out} · {len(DOC.encode()) / 1024:.1f} KB · {DOC.count('<svg class=')} charts · {sum(NTAG.values())} indicators {NTAG} · probes {NPRB} · signed-commit months {len(SHARE)} (last {GLAST} {S11:.2f}%)")
