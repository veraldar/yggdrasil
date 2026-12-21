# out/evolution.json — v2 contract (the #evolution story, 7 chapters)

Status: **rev 1, 2026-12-21** · owner: the DATA builder (branch `evo-v2-data`) · reader: the page builder (`evo-v2-page`).
Sample with real numbers: `docs/evolution-v2.sample.json` (same keys, same shapes; blocks marked `"placeholder": true` are shape-only).

## 0. Rules that hold for every block

* **Additive.** `schema` stays `worldtree.evolution/1`. The existing keys (`commits papers models fields patents tools lean notes windows`) are
  untouched. The v2 blocks are new top-level keys named `c<chapter>_<name>`, plus one index key `v2` (§1). A page that ignores them works unchanged.
* **Never absent, never zero-filled.** A block either carries data or is missing from the file (first night of a source). A block whose source failed
  keeps its last good data and gets `stale` (§2). A missing period is a missing point, never `0` and never `null`.
* **Not in the realm scores.** Nothing here feeds `wt run`; the world method (`method/VERSION` 0.6.1) is not touched.
* **Hand-kept data** (`kind: reported | model`) lives in the repo (`data/evolution_v2_handkept.json`), every entry with a `url` and a `date` (the day it was read);
  the nightly copies it through unchanged.
* **Shapes.** A time series is `[{"p": period, "v": number, …flags}]`, oldest first. Periods: `"2025"` (year) · `"2025-11"` (month) · `"2025Q3"` (quarter) ·
  `"2025-11-17"` (day, for records and events). Panels by country are `{ "<ISO2 lower-case>": [{p,v}…] }` (`"eu"` for the EU where a source has it).
  Numbers are plain JSON numbers; shares are in **percent** (16.4 means 16.4 %), counts are integers unless the unit says otherwise.
* **Point flags** (absent = false): `partial` the period is still running (the page draws it dotted and never projects it) ·
  `held` withheld on purpose, `why` says why (the page skips it) · `spike` a one-year jump the source's catalogue may explain.
* **Block flag `not_yet`**: `{"from": "2024", "why": "…"}` — the source publishes with a lag; years from `from` are *not published yet* (the page draws the
  "not published yet" band there). No point exists for them.
* **Record series** (`record: true`): a step line of "the best so far", one point per new record `{p: date, v, model}`. Draw as steps.
* **File size.** All v2 blocks together stay under ~180 KB minified (the file is 49 KB today).

## 1. The envelope every block carries

```json
{
  "kind": "measured | still-running | not-published-yet | reported | projection | model",
  "what": "one line: what is counted",
  "unit": "papers a year · percent of commits · months …",
  "grain": "year | quarter | month | day | event | record",
  "source": { "name": "OECD patent statistics", "url": "https://…", "licence": "CC BY 4.0" },
  "caveat": "the line the page shows under the chart (≤ 220 characters)",
  "fetched": "2026-12-21",
  "through": "2023",
  "stale": null,
  "placeholder": false
}
```

* `kind` — what line style the page draws:
  * `measured` — counted by us from a source, complete periods only.
  * `still-running` — measured, and the **last period is `partial`** (current year / month / quarter). Used on a block whose newest point is partial.
  * `not-published-yet` — measured, but the source has not published the newest years; the block carries `not_yet`. (The block's kind is this value only
    when the not-yet band is the point of the chart; a measured series that merely lags a little stays `measured` with `through`.)
  * `reported` — someone else's number, entered by hand, each with `url` + `date`. Drawn as hollow dots. Never recounted.
  * `projection` — a measured rate continued; every point carries `proj: true`; the block names the `basis` window and rate. Dashed, tagged, **undated**:
    no calendar year is promised, the years are the arithmetic of the rate.
  * `model` — a stated model (an order, a set of conditions), not data; no numbers except references to other blocks. Dashed/dotted, tagged.
* `fetched` — day (UTC) the block's source last answered. `through` — newest period with data.
* `stale` — `null`, or `{ "since": "2026-12-20", "why": "OpenAlex 429" }` when the last attempt failed and the numbers are the last good ones. The page shows
  the stamp ("last updated 2026-12-14").
* `placeholder` — only in the sample file.

`v2` index block (top level, tiny):

```json
"v2": { "schema": "worldtree.evolution.v2/1", "built": "2026-12-21T13:41:00Z",
        "blocks": ["c1_pct_country", "…"], "missing": ["c5_ai_drugs"], "stale": ["c4_retractions"] }
```
`missing` = blocks this night could not produce at all (no last-good either); `stale` = blocks carrying a stale stamp.

---

## 2. Chapter 1 — who is ahead

### `c1_pct_country` — patent filings by applicant country
* kind `not-published-yet` (OECD publishes 2–3 years late) · grain year · unit *PCT international applications, fractional count, by applicant's country, by filing year*
* source OECD patent statistics, SDMX `OECD.STI.PIE,DSD_PATENTS@DF_PATENTS_WIPO`, CC BY 4.0 · cache: year × country, refreshed monthly
* shape: `{ …envelope, "by_country": { "cn": { "total": [{p,v}], "medicine": [{p,v}], "ai": [{p,v}] }, "us": {…}, "jp","kr","de","gb","fr","in","ch" }, "lead": {"cn_passes_us": "2020"}, "not_yet": {"from":"2024","why":"OECD publishes PCT counts 2–3 years late"} }`
* `medicine` = WIPO fields 13 + 16; `ai` = OECD AI domain (overlaps the fields: patents *about* AI, not *by* AI).
* caveat: "Filings, not grants or worth. China's far larger home-office filings are not in it. WIPO counts by filing date and has China ahead a year earlier (2019)."

### `c1_ai_papers_country` — AI papers by the authors' country
* kind `still-running` (newest year partial) · grain year · unit *papers a year with ≥ 1 author in the country* · from 2012
* source OpenAlex `works?group_by=publication_year`, filter `primary_topic.subfield.id:subfields/1702` + `authorships.countries`, CC0 · metered ($0.10 a day per IP, shared with the nightly): **weekly** pull, cached
* shape: `{ …, "by_country": { "cn": [{p,v}], "us", "in", "gb", "de" }, "lead": {"cn_passes_us": "2021"} }` — the running year has `partial: true`.
* caveat: "A shared paper counts once for each country. Volume, not quality. The newest year keeps filling for months."

### `c1_best_model_country` — best model each country has
* kind `measured` · grain record · unit *Epoch Capabilities Index (ECI) points* · source Epoch AI `eci_scores.csv`, CC BY 4.0 · refreshed each night (one file)
* shape: `{ …, "record": true, "by_country": { "us": [{p: date, v: eci, model}], "cn": […] }, "now": {"us": 174.7, "cn": 161.1, "as_of": "2026-12-11"}, "lag_months": {"cn_behind_us": 7.8} }`
  (`lag_months` = months since the US record first reached China's current best).
* caveat: "One index fitted over many tests. Closed Chinese models may be under-tested."

### `c1_open_closed` — best open-weights model against best closed
* kind `measured` · same file and shape as above: `{ …, "record": true, "series": { "open": […], "closed": […] }, "lag_months": {"open_behind_closed": 7.8, "open_behind_closed_2025_03": 3.4}, "open_cn_streak": {"n": 15, "since": "2024-12"} }`
* `open_cn_streak` = how many of the successive best-open records since Dec 2024 were from a Chinese organisation.
* caveat: "The cleanest ruler of what is given away. “Open” means the weights, not the training data."

### `c1_notable_country` — notable models a year by country
* kind `still-running` · grain year · unit *models* · source Epoch `notable_ai_models.csv`, CC BY 4.0 · from 2015
* shape: `{ …, "by_country": {"us": [{p,v}], "cn": […] }, "all": [{p,v}] }` (all countries; newest year `partial`).
* caveat: "“Notable” is Epoch's editorial pick. Epoch adds models after release, so the newest year fills in."

### `c1_dev_country` — developers and pushes by country
* kind `measured` · grain quarter · unit *git pushes* and *developers* · source GitHub Innovation Graph CSVs (`git_pushes.csv`, `developers.csv`), CC0 · lag ≈ 2 quarters
* shape: `{ …, "pushes": {"us":[{p:"2025Q4",v}], "cn", "in", "gb", "de", "br", "jp", "eu"}, "developers": {…same keys…}, "not_yet": {"from":"2026Q3","why":"GitHub publishes with a lag of about two quarters"} }`
* caveat: "China codes mostly on other platforms: this reads low for China."

*(Patents granted by office and class: needs the USPTO key — **not built**, per owner decision 4.)*

## 3. Chapter 2 — the leap

### `c2_agent_papers` — papers on language-model agents
* kind `still-running` · grain month · unit *arXiv papers a month whose abstract names language models and agents* · from 2021-01 · source arXiv API (`abs:"language model" AND abs:agent`, cs.*), CC0 metadata
* shape: `{ …, "months": [{p:"2021-01", v}], "series_extra": { "tool_use": [{p,v}] }, "query": "…" }`; the running month `partial`.
* caveat: "Counts wording in abstracts: follows fashion as well as work."
* The existing `tools` block (new AI-tool repos a month, flood-guarded) is the other line of this chapter; unchanged.

### `c2_metr_horizon` — how long a task the best model carries
* kind `measured` · grain record · unit *minutes (50 %-success time horizon)* · source METR time horizons inside Epoch's `benchmark_data.zip`, CC BY 4.0
* shape: `{ …, "record": true, "series": [{p: date, v: minutes, model}], "doubling_months": 7.0 }` (doubling time fitted on the records of the last 3 years, rounded).
* caveat: "Software tasks only; one lab's method."

### `c2_marks` — six dated marks
* kind `reported` (hand-kept) · grain event · shape `{ …, "marks": [ {"n":1, "date":"2021-08-10", "label":"Codex", "what":"…", "url":"…", "read":"2026-12-19"} ×6 ] }`
* caveat: "Editorial: which dates count is a choice, so they are numbered marks, not data."

## 4. Chapter 3 — code

### `c3_agent_commits` — commits signed by an agent, share of public commits
* kind `still-running` · grain month · unit *percent of public GitHub commits whose message carries a Claude co-author trailer* · from 2023-01 (quarterly points before 2025-01)
* source GitHub commit search (keyless, 10 a minute) over **complete one-hour windows**: per month the Wednesday nearest the 15th, 03:00Z and 15:00Z, total and signed
* shape: `{ …, "months": [{p:"2026-11", v: 15.76, "signed": 184913, "total": 1173161, "windows": 2, "day": "2026-11-18"}], "signatures_latest": {"p":"2026-11","claude":184913,"copilot":…,"cursor":…,"codex":…,"gemini":…,"aider":…,"any_coauthor":…}, "claude_share_of_signatures": 88 }`
* `v` = 100 × Σsigned ÷ Σtotal over the month's windows. Only `incomplete_results:false` windows count; a month with none is missing.
* caveat: "A floor: only agents that sign, only public code. Claude Code alone is most of all co-author signatures, so this is mostly one product's footprint. Two hours a month are sampled."

### `c3_stackoverflow` — questions asked on Stack Overflow
* kind `still-running` · grain month · unit *questions asked in the month* · from 2020-01 · source Stack Exchange API `questions?site=stackoverflow&fromdate&todate` (keyless, 300 calls a day), CC BY-SA
* shape: `{ …, "months": [{p,v}], "change": {"from":"2022-11","to":"2026-11","pct":-99.3} }`
* caveat: "Where developers asked each other. It was already falling before 2022."

### `c3_reported` — what others report (hollow dots)
* kind `reported` · shape `{ …, "octoverse": [{date, v, unit:"percent of pull requests started by an agent", note, url}], "daniotti": {date:"2024-12", v:29, unit:"percent of new Python functions, US", url}, "labs": [{who:"Google", v:75, unit:"percent of new code", date, url}…, {who:"Anthropic", lo:70, hi:90, …}] }`
* caveat: "Reported by the platforms and the labs: not our count, not checkable."

## 5. Chapter 4 — papers

### `c4_marker_words` — words language models overuse
* kind `still-running` · grain year · unit *percent of PubMed abstracts containing the word family* · 2015– · source NCBI E-utilities esearch (keyless, ≤ 3/s), public domain
* shape: `{ …, "words": { "delve": [{p,v: percent, "n": count}], "underscore", "showcasing", "intricate", "pivotal" }, "all": [{p, n}] }`; running year `partial`.
* caveat: "A fingerprint that fades: it reads low after 2024. A floor only."

### `c4_ai_method_field` — papers that name an AI method, by field
* kind `still-running` · grain year · unit *percent of the field's papers whose title or abstract names an AI method* · 2015– · fields math, physics, chemistry, biology, medicine · source OpenAlex (metered; weekly), CC0
* shape: `{ …, "by_field": { "physics": [{p, v: percent, "n": ai_papers, "all": papers}], … }, "terms": "machine learning OR deep learning OR …" }`; the running year `partial`; an all-fields catalogue jump carries `spike`.
* caveat: "AI as the paper's tool, not as its writer. The running year keeps filling."

### `c4_retractions` — retractions for machine-made text
* kind `measured` · grain year · unit *retraction notices a year* (all · reason names machine-made content · reason names a paper mill) · source Retraction Watch database via Crossref (GitLab CSV), CC0 · monthly pull
* shape: `{ …, "total": [{p,v}], "machine": [{p,v}], "mill": [{p,v}], "note_2023": "one publisher's purge" }`; running year `partial`.
* caveat: "Counts what got caught, years late. 2023 is one publisher's purge."

## 6. Chapter 5 — fields

### `c5_research_tests` — best score on research-level tests
* kind `measured` · grain record · unit *percent* (minutes for METR is in `c2`) · source Epoch `benchmark_data.zip`, CC BY 4.0
* shape: `{ …, "record": true, "tests": { "math_t13": {"label":"FrontierMath tiers 1–3","series":[{p,v,model}]}, "math_t4", "erdos", "physics", "code", "gpqa" }, "now": {"math_t4": 100.0, …}, "zero_to_100_months": 20 }`
* caveat: "What AI can do on a test, not what it does in the field."

### `c5_erdos` — open problems solved, by date
* kind `measured` · grain month · unit *Erdős problems whose status is solved/proved/disproved, cumulative* · source `teorth/erdosproblems` `data/problems.yaml` (the licence is read from the repo's LICENSE at build time and written into `source.licence`) + Epoch's solved list
* shape: `{ …, "cumulative": [{p:"2026-09", v}], "total_problems": 1221, "by_state": {"open": …, "solved": …}, "ai_credit": "hand-kept: see ai_notes", "ai_notes": [{date, text, url}] }`
* caveat: "No field in the data says who solved a problem: AI credit is kept by hand and stops where the repo's notes stop."

### `c5_ai_drugs` — AI-designed drugs in trials
* kind `measured` (count) + `reported` (the list) · grain event · source ClinicalTrials.gov API v2 (keyless), public domain
* shape: `{ …, "trials": [{"molecule":"rentosertib (INS018_055)","sponsor":"Insilico Medicine","nct":"NCT…","phase":"PHASE2","status":"…","start":"2024-…","url":"https://clinicaltrials.gov/study/NCT…", "listed_by":"hand-kept"}], "search_total": 4831, "search_note": "the query \"artificial intelligence\" returns mostly AI as a device" }`
* caveat: "A search for “artificial intelligence” returns mostly AI as a device. The list of molecules is kept by hand; the trial records come from the registry."

## 7. Chapter 6 — owners

### `c6_orange_patents` — patents on each approved drug (US)
* kind `measured` · grain snapshot (monthly) · unit *distinct drug × patent pairs* (rows repeat per strength; they are not counted) · source FDA Orange Book zip, public domain
* shape: `{ …, "now": {"drugs": 1366, "patents": 6646, "listings": 8002, "median_per_drug": 4, "mean_per_drug": 5.9, "p90_per_drug": 13, "top10_holder_share": 21.0}, "snapshots": [{p:"2026-12", drugs, patents, listings}], "holders_top": [{"holder": "…", "patents": n}] }`
* The nightly keeps the monthly snapshot (`state/orange-book/<yyyy-mm>.json`, small summaries, not the zip): expired listings vanish from the FDA file, snapshots are the only history.
* caveat: "US only. Rows repeat per strength, so we count drug × patent. Expired listings vanish: snapshots are kept from December 2026."

### `c6_orange_late` — late patents on old drugs
* kind `measured` · grain year (by listing year) · unit *distinct drug × patent listings added in the year* · same zip
* shape: `{ …, "years": [{p:"2025", "n": 891, "late5": 181, "first_year": 470, "median_lag_years": 0.7}], "late_share_since_2020": 19 }`; the running year `partial`.
* caveat: "Late = listed 5 or more years after the drug's approval: the closest open ruler of “evergreening”. No AI signal in it yet."

### `c6_ai_rules` — rules on AI and ownership
* kind `measured` (the federal register) + `reported` (court dockets, hand-kept) · grain event · source Federal Register API v1 (keyless), public domain
* shape: `{ …, "documents": [{"date":"2025-11-28","title":"Revised Inventorship Guidance for AI-Assisted Inventions","type":"Notice","agency":"Patent and Trademark Office","url":"https://www.federalregister.gov/documents/…"}], "count_by_year": [{p,v}], "dockets": [{"date","text","url","read"}] }`
* caveat: "Law arrives as events, not as a series: dated marks."

### `c6_reported_media` — AI share of new music and games
* kind `reported` · grain event · shape `{ …, "music": [{"date":"2026-04","v":44,"unit":"percent of new uploaded tracks","who":"Deezer","url","read"}], "games": [{"date","v","unit","who","url","read"}], "steam_counts_disagree": "50 % of October 2026 releases (one count) against 31 % of January–July 2026 (the other); one is drawn, both are named" }`
* caveat: "Reported or self-disclosed, not our count. Two counts of Steam differ by ten points."

## 8. Chapter 7 — what is next

### `c7_orange_expiry` — medicines losing their last patent, by year
* kind `measured` (a schedule on file) · grain year · unit *drugs whose last listed patent expires in the year* · source Orange Book, as `c6`
* shape: `{ …, "years": [{p:"2027", v: 67}], "expiring_listings": [{p,v}] }`
* caveat: "A schedule on file. Extensions and new listings move it."

### `c7_drug_projection` — drug patents added a year, continued
* kind `projection` · grain year · unit *distinct drug × patent listings added in the year*
* shape: `{ …, "observed": [{p:"2025", v:909}], "projected": [{p:"2026", v, "proj": true}…], "basis": {"from":"2020","to":"2025","rate_pct_a_year": 6.7}, "method": "compound growth of the 2020–25 yearly count, continued" }`
* undated promise: the page tags it "projection" and draws it dashed; no event is dated.
* caveat: "A straight continuation of the 2020–25 rate: a projection, not a forecast."

### `c7_oa_share` — open-access share of new papers
* kind `still-running` · grain year · unit *percent of articles that are free to read* · 2012– · source OpenAlex `is_oa`, CC0 (metered; weekly)
* shape: `{ …, "years": [{p, v: percent, "oa": n, "all": n}] }` running year `partial`.
* caveat: "Free to read is not free to reuse."

### `c7_wiki_visits` — human visits to Wikipedia
* kind `still-running` · grain month · unit *page views, human users (agent=user), English Wikipedia, all access* · 2015-07– · source Wikimedia REST pageviews, CC0 · monthly
* shape: `{ …, "months": [{p, v}], "change": {"from":"2022-11","to":"2026-11","pct": -25.0} }`
* caveat: "Visits, not edits."

### `c7_may_be_owned` — what may be owned, field by field
* kind `reported` (hand-kept law table) · shape `{ …, "rows": [{"field":"code","patent":"…","copyright":"…","basis":"US: …","url":"…","read":"2026-12-19"}…] }`
* caveat: "Law, not data: it says what may be patented, not what is."

### `c7_model_order` — the order of the fields
* kind `model` · shape `{ …, "rule": "what a machine can check, AI takes first", "fields": [{"key":"code","check":"a test run","cost":"seconds","status":"falling","law":"…","today_ref":{"block":"c5_research_tests","key":"code"}}, …6] }` (status: falling · next · unmeasured · not yet · last)
* caveat: "Can be proven wrong: physics has to bend before biology does."

### `c7_model_branches` — the two branches and six tripwires
* kind `model` · shape `{ …, "tripwires": [{"n":1,"name":"the open gap","lean":"enclosed|shared","ref":{"block":"c1_open_closed","path":"lag_months"},"text":"…","kind":"measured|reported"}…6], "branches": {"shared":[…], "enclosed":[…]}, "lean_count": {"enclosed":4,"shared":2} }`
* The tripwire `text` and `lean` are rewritten by the build from the referenced blocks (numbers move, the rule does not); the two `reported` tripwires (copyright for works AI makes alone; USPTO inventorship) are hand-kept with url + date.
* caveat: "States conditions, never dates. A reading of six counts, not a forecast."

---

## 9. Not built (and why)
* US patents by month and class — needs the USPTO key (owner decision 4).
* Items marked "h" by the architect (bioRxiv, ChemBench, Hugging Face open-weights count, MedsPaL, copyright registrations) — skipped unless cheap; the page shows them as "no source yet".
* Share of a field's results found by AI, patents where AI did the inventing, AI share of new video, private code: no source exists; the page says "nobody counts this" — no block.

## 10. Nightly behaviour
* The v2 build runs inside `scripts/evolution_data.py` after the existing blocks, every part inside its own try/except: a failed source keeps its last good block (from `state/evolution-v2-cache.json`) and sets `stale`; the cycle never fails.
* Weekly sources (OpenAlex) run on Mondays or when the cache is older than 7 days; monthly (Orange Book snapshot, Retraction Watch, Wikimedia months, Innovation Graph) when a new month is due; the rest every night. A v2 time budget (900 s) stops the optional fetches; what is left waits a night.
