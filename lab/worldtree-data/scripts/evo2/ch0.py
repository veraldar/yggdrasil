"""Chapter 0 — `c0_claims`: every stamp and claim line of the page with its numbers read from the blocks at build time, so the page hard-codes no number.

Each entry: id · chapter · stamp (a agrees / p partly / n not as worded / q can't tell / m model) · text_template ({name} slots) ·
refs [{name, block, path}] (where each number is read; a derived number lists the path of its main input and says how in `derive`) · value {name: number} · read (the filled sentence) · date.
A number that cannot be read leaves `value` null for that name and `read` null: the page says "waiting for the data" and never prints a stale or invented number.
"""
from . import common as C

# (id, chapter, stamp, template, slots) — slot = name -> (block, path, how). how: None = the value as is; a callable gets (value, ctx) -> value; fmt in FMT.
# The words are W1's (lab/evolution-design); only the numbers are read.


def _lo_hi(ctx):
    ms = [x for x in ctx.out["c3_agent_commits"]["months"] if not x.get("partial")][-4:]
    return min(x["v"] for x in ms), max(x["v"] for x in ms)


def _year_ago(ctx):
    ms = {x["p"]: x for x in ctx.out["c3_agent_commits"]["months"] if not x.get("partial")}
    last = sorted(ms)[-1]
    y, m = int(last[:4]), int(last[5:])
    return ms[f"{y - 1}-{m:02d}"]["v"]


def _tools(ctx):
    return {x["p"]: x["v"] for x in (ctx.doc.get("tools") or {}).get("months", [])}


def _t22(ctx):
    t = _tools(ctx)
    ms = [t[f"2022-{i:02d}"] for i in range(1, 12)]
    return sum(ms) / len(ms)


def _tools_march(ctx):
    return round(_tools(ctx)["2023-03"] / _t22(ctx))


def _tools_late(ctx):
    t = _tools(ctx)
    last = sorted(t)[-1] if sorted(t)[-1] < ctx.today.strftime("%Y-%m") else sorted(t)[-2]
    return round(t[last] / t["2025-03"])


def _tools_late_months(ctx):
    t = _tools(ctx)
    last = sorted(t)[-1] if sorted(t)[-1] < ctx.today.strftime("%Y-%m") else sorted(t)[-2]
    return (int(last[:4]) - 2025) * 12 + int(last[5:]) - 3


def _papers_x(ctx):
    m = {x["p"]: x["v"] for x in ctx.out["c2_agent_papers"]["months"]}
    return m["2023-12"] / m["2023-01"]


def _yoy(key):
    """papers in the latest complete month of the chart's own series (fields.close.<key>.months) over the same month a year before."""
    def f(ctx):
        m = {x["p"]: x["v"] for x in ctx.doc["fields"]["close"][key]["months"] if not x.get("partial")}
        cur = ctx.today.strftime("%Y-%m")
        last = sorted(p for p in m if p < cur)[-1]
        return m[last] / m[f"{int(last[:4]) - 1}-{last[5:]}"]
    return f


def _labs(i):
    def f(ctx):
        labs = ctx.out["c3_reported"]["labs"]
        lo = [x.get("lo", x.get("v")) for x in labs]
        hi = [x.get("hi", x.get("v")) for x in labs]
        return min(lo) if i == 0 else max(hi)
    return f


def _due_avg(ctx):
    ex = ctx.out["c7_orange_expiry"]["expiring_pairs"]
    due = [x["v"] for x in ex if int(x["p"]) <= ctx.today.year + 9]
    return round(sum(due) / len(due))


def _last_added(ctx):
    return ctx.out["c7_drug_projection"]["observed"][-1]["v"]


def _last_added_year(ctx):
    return ctx.out["c7_drug_projection"]["observed"][-1]["p"]


# slot -> (fn(ctx) -> number, refs [{block, path}], derive text or None, format)
SLOTS = {
    "pct_cross": (lambda c: C.ref_get(c.out["c1_pct_country"], "lead.cn_passes_us"), ("c1_pct_country", "lead.cn_passes_us"), None, "{}"),
    "ai_cross": (lambda c: C.ref_get(c.out["c1_ai_papers_country"], "lead.cn_passes_us"), ("c1_ai_papers_country", "lead.cn_passes_us"), None, "{}"),
    "lag_cn": (lambda c: c.out["c1_best_model_country"]["lag_months"]["cn_behind_us"], ("c1_best_model_country", "lag_months.cn_behind_us"), None, "{:g}"),
    "lag_open_2025": (lambda c: c.out["c1_open_closed"]["lag_months"]["open_behind_closed_2025_03"], ("c1_open_closed", "lag_months.open_behind_closed_2025_03"), None, "{:g}"),
    "lag_open": (lambda c: c.out["c1_open_closed"]["lag_months"]["open_behind_closed"], ("c1_open_closed", "lag_months.open_behind_closed"), None, "{:g}"),
    "commit_lo": (lambda c: _lo_hi(c)[0], ("c3_agent_commits", "months"), "lowest of the last four complete months", "{:.0f}"),
    "commit_hi": (lambda c: _lo_hi(c)[1], ("c3_agent_commits", "months"), "highest of the last four complete months", "{:.0f}"),
    "commit_year_ago": (_year_ago, ("c3_agent_commits", "months"), "the same month a year before the last complete month", "{:.1f}"),
    "gh_pr_share": (lambda c: c.out["c3_reported"]["octoverse"][-1]["v"], ("c3_reported", "octoverse[-1].v"), None, "{:g}"),
    "study_share": (lambda c: c.out["c3_reported"]["daniotti"]["v"], ("c3_reported", "daniotti.v"), None, "{:g}"),
    "labs_lo": (_labs(0), ("c3_reported", "labs"), "lowest figure any lab states", "{:g}"),
    "labs_hi": (_labs(1), ("c3_reported", "labs"), "highest figure any lab states", "{:g}"),
    "zero_to_100": (lambda c: c.out["c5_research_tests"]["zero_to_100_months"], ("c5_research_tests", "zero_to_100_months"), None, "{}"),
    "physics_now": (lambda c: c.out["c5_research_tests"]["now"]["physics"], ("c5_research_tests", "now.physics"), None, "{:.0f}"),
    "tools_2022": (_t22, ("tools", "months"), "mean of Jan–Nov 2022", "{:.0f}"),
    "tools_x_mar23": (_tools_march, ("tools", "months[p=2023-03].v"), "March 2023 over the Jan–Nov 2022 mean", "{}"),
    "papers_x_2023": (_papers_x, ("c2_agent_papers", "months[p=2023-12].v"), "December 2023 over January 2023", "{:.1f}"),
    "tools_x_late": (_tools_late, ("tools", "months"), "the last complete month over March 2025", "{}"),
    "tools_late_months": (_tools_late_months, ("tools", "months"), "months from March 2025 to the last complete month", "{}"),
    "retract_machine": (lambda c: C.ref_get(c.out["c4_retractions"], "machine[p=2024].v"), ("c4_retractions", "machine[p=2024].v"), None, "{:,}"),
    "math_x": (_yoy("math"), ("fields", "close.math.months"), "latest complete month over the same month a year before", "{:.1f}"),
    "physics_x": (_yoy("physics"), ("fields", "close.physics.months"), "latest complete month over the same month a year before", "{:.1f}"),
    "bio_x": (_yoy("biology"), ("fields", "close.biology.months"), "latest complete month over the same month a year before", "{:.1f}"),
    "added_last": (_last_added, ("c7_drug_projection", "observed[-1].v"), None, "{}"),
    "added_year": (_last_added_year, ("c7_drug_projection", "observed[-1].p"), None, "{}"),
    "due_avg": (_due_avg, ("c7_orange_expiry", "expiring_pairs"), "mean of the ten schedule years from this one", "{}"),
    "lean_enclosed": (lambda c: c.out["c7_model_branches"]["lean_count"]["enclosed"], ("c7_model_branches", "lean_count.enclosed"), None, "{}"),
    "lean_shared": (lambda c: c.out["c7_model_branches"]["lean_count"]["shared"], ("c7_model_branches", "lean_count.shared"), None, "{}"),
}

# (id, chapter, stamp, template). Claims: ch 0 · stamps: the chapter's own, in W1's order.
ENTRIES = [
    ("claim.1", 0, "p", "In volume, yes: more patent filings than the US since {pct_cross}, more AI papers since {ai_cross}. At the frontier, no: its best model is {lag_cn} months behind."),
    ("claim.2", 0, "p", "The order is right: the model came first. The date is early: nothing public bends before 2023."),
    ("claim.3", 0, "p", "A fast-rising part, not all: between {commit_lo}% and {commit_hi}% of public commits are signed by an agent in the last four samples. A year before: {commit_year_ago}%."),
    ("claim.4", 0, "a", "Yes, since 2023. And its fingerprint is already fading from view."),
    ("claim.5", 0, "p", "The tests are gone: 0 → 100% in {zero_to_100} months. The papers are not: still signed by people, and twice as many."),
    ("claim.6", 0, "q", "No patent says what the AI did. What can be measured: the fence around medicine keeps growing."),
    ("claim.7", 0, "m", "A model. So far AI has taken what the law keeps free: code, math. The fence starts at the lab. Of six tripwires, {lean_enclosed} lean “enclosed”."),
    ("ch1.1", 1, "a", "In volume. More international patent filings than the US since {pct_cross}, more AI papers since {ai_cross}."),
    ("ch1.2", 1, "n", "At the frontier. China’s best model trails the best US one by {lag_cn} months. For open models the gap was {lag_open_2025} months in March 2025."),
    ("ch1.3", 1, "a", "In what is given away. The free frontier is Chinese. That is tripwire 1 of chapter 7."),
    ("ch2.1", 2, "a", "The order. The model came first: Codex in August 2021. Through 2022 the tools did not follow: about {tools_2022} new tool repos a month, flat. A model ahead of its tools is exactly what 2022 looks like."),
    ("ch2.2", 2, "n", "The date, and “not GPT”. Nothing public bends in 2022. The bend follows ChatGPT: tool repos ×{tools_x_mar23} by March 2023, agent papers ×{papers_x_2023} within 2023. "
                      "The steep part is 2025–26, when agents build the tools: ×{tools_x_late} in {tools_late_months} months."),
    ("ch3.1", 3, "a", "The trend. Commits signed by an agent went from {commit_year_ago}% to between {commit_lo}% and {commit_hi}% in a year (the last four samples). GitHub counts {gh_pr_share}%+ of pull requests as started by an agent."),
    ("ch3.2", 3, "n", "“All”. The measured floor is {commit_lo}–{commit_hi}% of public commits. The last independent study says {study_share}% (US, end 2024). Only the labs say {labs_lo}–{labs_hi}%, and only of their own code."),
    ("ch3.3", 3, "q", "Private code, which is most code. No public ruler exists."),
    ("ch4.1", 4, "a", "Started, and dated: 2023. One study puts at least 13.5% of 2024 biomedical abstracts through a language model. Retractions for machine-made text: {retract_machine} in 2024."),
    ("ch4.2", 4, "q", "How much today. The marker words fall after 2024 while the writing goes on, so this ruler now reads low. The better the model, the less it shows."),
    ("ch5.1", 5, "a", "The tests. Research-level math went from 0 to 100% in {zero_to_100} months, physics is at {physics_now}%, and open problems are falling."),
    ("ch5.2", 5, "p", "The order, so far. Papers a month against a year before: math ×{math_x}, physics ×{physics_x}, biomedicine ×{bio_x}. Math first."),
    ("ch5.3", 5, "n", "“Gone”. Every one of those papers carries human names, and there are twice as many, not fewer. The exam is gone. The mathematician is not."),
    ("ch5.4", 5, "q", "Chemistry and biology. Each has a published test, and chemistry a public board. Nothing is wired yet, so no score is drawn."),
    ("ch6.1", 6, "q", "What AI invented. No patent office asks and no patent says. The one number this thesis needs is collected by nobody."),
    ("ch6.2", 6, "a", "The old system still applies. What AI makes alone is nobody’s (in the US); what AI finds and a person signs is owned for 20 years."),
    ("ch6.3", 6, "p", "Medicine. The fence grows: {added_last} patent listings added in {added_year}, about {due_avg} fall due a year. But it is not more concentrated, and it shows no AI effect yet."),
    ("ch7.1", 7, "m", "Nothing in this chapter is a forecast. The order is a model. The branches are “if”, never “when”. Only the tripwires and the expiry calendar are counted."),
]
LITERAL = {"ch4.1": ["13.5%"]}  # a number that is a citation, not read from a block
# words that claim a number: the line waits (read null) unless the numbers bear them out. id -> (extra slots to read, test over the values, what it says)
GUARDS = {
    "ch5.2": (("math_x", "physics_x", "bio_x"), lambda v: v["math_x"] >= max(v["physics_x"], v["bio_x"]), "“Math first” only when math's ratio is the largest"),
    "claim.5": (("math_x",), lambda v: v["math_x"] >= 1.8, "“twice as many” only when math papers a month are at least ×1.8 a year before"),
    "ch5.3": (("math_x",), lambda v: v["math_x"] >= 1.8, "“twice as many” only when math papers a month are at least ×1.8 a year before"),
}
NEEDS = {"fields", "tools"}  # refs into the file's older top-level keys


class _Fmt(dict):
    def __missing__(self, k):
        raise KeyError(k)


def build_entry(ctx, eid, ch, stamp, tpl):
    import re
    names = re.findall(r"\{(\w+)\}", tpl)
    extra, test, says = GUARDS.get(eid, ((), None, None))
    names += [n for n in extra if n not in names]
    values, refs, shown, ok = {}, [], {}, True
    for n in names:
        fn, (blk, path), derive, fmt = SLOTS[n]
        r = {"name": n, "block": blk, "path": path}
        if derive:
            r["derive"] = derive
        refs.append(r)
        try:
            v = fn(ctx)
        except Exception:  # noqa: BLE001 — a block is missing or short: this number waits
            v = None
        ok = ok and v is not None
        values[n] = v
        if v is not None:
            shown[n] = fmt.format(v)
    guard = None
    if test:
        passed = ok and bool(test(values))
        guard = {"says": says, "holds": passed}
        ok = ok and passed
    e = {"id": eid, "chapter": ch, "stamp": stamp, "text_template": tpl, "refs": refs, "value": values or None,
         "read": tpl.format_map(shown) if ok else None, "date": ctx.today.isoformat()}
    if guard:
        e["guard"] = guard
    if eid in LITERAL:
        e["literal"] = LITERAL[eid]
    return e


def b_claims(ctx):
    items = [build_entry(ctx, *x) for x in ENTRIES]
    return C.env(ctx, [], "model", "the page's stamps and claim lines, each number read from its block", "sentences", "event",
                 C.src("this page's own blocks", "https://veraldar.org/world-tree.html#evolution", "CC BY 4.0"),
                 "The words are hand-written; every number in them is read from the block named in refs when the file is built. Not data: a reading of the other blocks.",
                 ctx.today.isoformat(), items=items,
                 stamps={"a": "data agrees", "p": "partly", "n": "not as worded", "q": "can’t tell yet", "m": "model, not data"},
                 waiting=sum(1 for x in items if x["read"] is None))


def blocks(ctx):
    need = {"c1_pct_country", "c7_model_branches"}
    return {"c0_claims": b_claims(ctx) if need <= set(ctx.out) else None}
