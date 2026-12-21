# out/evolution.json — v2 contract (the #evolution story, 7 chapters)

Status: **rev 3, 2026-12-21** (rev 1 = 2db604a3, rev 2 = d09ae82b; what changed is listed in §11 and §12) · owner: the DATA builder (branch `evo-v2-data`) · reader: the page builder (`evo-v2-page`).
Sample: `docs/evolution-v2.sample.json` = a real `evolution_v2.py` output: every block, real numbers, produced from the real sources on the day in `v2.built`.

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

## 1b. `c0_claims` — every stamp and claim line, with its numbers read from the blocks (rev 3)
* kind `model` (a reading of the other blocks, not data) · grain event · built **last**, from `ctx.out` (the blocks above) and the file's older top-level keys `tools` and `fields` · no source of its own.
* Why: the page must hard-code no number in a stamp or claim line. The words are W1's (hand-written, in `evo2/ch0.py`); the numbers are filled at build time. A number that cannot be read leaves `value.<name>` `null` and `read` `null`: the page says "waiting for the data" for that line and prints no number. If a block the claims need is missing, `c0_claims` is still built; only its lines wait (`waiting` counts them).
* shape: `{ …, "items": [{"id":"claim.1","chapter":0,"stamp":"p","text_template":"In volume, yes: more patent filings than the US since {pct_cross}, … its best model is {lag_cn} months behind.","refs":[{"name":"pct_cross","block":"c1_pct_country","path":"lead.cn_passes_us"}, …],"value":{"pct_cross":"2020",…}|null,"read":"In volume, yes: more patent filings than the US since 2020, …"|null,"date":"2026-12-21"}], "stamps": {"a":"data agrees","p":"partly","n":"not as worded","q":"can’t tell yet","m":"model, not data"}, "waiting": 0 }`
* `stamp` is the verdict letter (a/p/n/q/m, W1's `VD`). `text_template` has `{name}` slots; `value` has the raw number per slot; `read` is the sentence with the slots filled (numbers formatted as W1 prints them) — **the page prints `read`** (or fills `text_template` from `value` itself) and shows `date` as the reading date. `refs[]` names, per slot, the block and path the number comes from (path grammar in §12); a derived number (a range over four months, a ratio) points at its main input and says how in `derive`. `literal` (rare) lists numbers in the words that are citations, not read from a block: ch4.1 "13.5%" (Kobak et al.).
* **Guards** (rev 3.1): words that claim a number wait (`read: null`) unless the numbers bear them out. `guard: {says, holds}` is on those entries. `ch5.2` "Math first" holds only when `math_x` is the largest of the three; `claim.5` and `ch5.3` "twice as many" hold only when `math_x` ≥ 1.8 (their `value`/`refs` carry `math_x` although the sentence prints no number). A guard that fails leaves `value` filled and `read` null: the page says "waiting for the data".
* **Ids** (stable; the page looks them up by id):
  * ch0 claims: `claim.1` … `claim.7` — 1 China is up front · 2 the 2022 leap · 3 AI produces all code · 4 research papers · 5 math by humans / next fields · 6 patents show AI taking knowledge · 7 what is taken next.
  * stamps, in W1's order per chapter: `ch1.1` volume (a) · `ch1.2` frontier (n) · `ch1.3` given away (a) · `ch2.1` order (a) · `ch2.2` date, "not GPT" (n) · `ch3.1` trend (a) · `ch3.2` "all" (n) · `ch3.3` private code (q) · `ch4.1` started (a) · `ch4.2` how much today (q) · `ch5.1` tests (a) · `ch5.2` order so far (p) · `ch5.3` "gone" (n) · `ch5.4` chemistry and biology (q) · `ch6.1` what AI invented (q) · `ch6.2` the old system (a) · `ch6.3` medicine (p) · `ch7.1` nothing is a forecast (m).
* **Slots** (name → block.path, how): `pct_cross` c1_pct_country.lead.cn_passes_us · `ai_cross` c1_ai_papers_country.lead.cn_passes_us · `lag_cn` c1_best_model_country.lag_months.cn_behind_us · `lag_open_2025` c1_open_closed.lag_months.open_behind_closed_2025_03 · `commit_lo` / `commit_hi` min / max of `c3_agent_commits.months` over the last four complete months · `commit_year_ago` the month 12 before the last complete one · `gh_pr_share` c3_reported.octoverse[-1].v · `study_share` c3_reported.daniotti.v · `labs_lo` / `labs_hi` lowest / highest figure in c3_reported.labs (70–90) · `zero_to_100` c5_research_tests.zero_to_100_months · `physics_now` c5_research_tests.now.physics · `tools_2022` mean of the top-level `tools.months` Jan–Nov 2022 · `tools_x_mar23` tools March 2023 ÷ that mean · `papers_x_2023` c2_agent_papers Dec 2023 ÷ Jan 2023 (×8.4: rev 2's stamp said ×10) · `tools_x_late` / `tools_late_months` last complete month ÷ March 2025, and the months between · `retract_machine` c4_retractions.machine[p=2024].v · `math_x` / `physics_x` / `bio_x` papers a month in the chart's own series (top-level `fields.close.{math,physics,biology}.months`): the latest complete month ÷ the same month a year before (today 9,884/4,363 = ×2.3 · 10,977/7,454 = ×1.5 · 145,311/145,967 = ×1.0; the page's chart and the ch7 ladder read the same series) · `added_last` / `added_year` c7_drug_projection.observed[-1] · `due_avg` mean of c7_orange_expiry.expiring_pairs over the ten schedule years from this one (554) · `lean_enclosed` / `lean_shared` c7_model_branches.lean_count.
* The numbers the architect's review found disagreeing with the charts are now read, so they cannot drift: ch6.3 says 891 and 554 (not 909 / 551), ch2.2 says ×8.4, ch3.2 says the labs' 70–90, and the commit lines say a **range** over the last four samples (8–16%, a year before 1.1%) instead of "1 in 6".
* Not in `c0_claims` (they are chart captions and tiles, not stamps): the `c6_orange_patents.now` tile numbers. Note for the tile: **8002 = drug × patent pairs, 6646 = distinct patents**; "6,646 distinct drug × patent" was wrong.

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
* shape: `{ …, "months": [{p:"2021-01", v}], "series_extra": { "tool_use": [{p,v}] }, "queries": {"llm_agent": "…", "tool_use": "…"} }`; the running month `partial`.
* caveat: "Counts wording in abstracts: follows fashion as well as work."
* The existing `tools` block (new AI-tool repos a month, flood-guarded) is the other line of this chapter; unchanged.

### `c2_metr_horizon` — how long a task the best model carries
* kind `measured` · grain record · unit *minutes (50 %-success time horizon)* · source METR time horizons inside Epoch's `benchmark_data.zip`, CC BY 4.0
* shape: `{ …, "record": true, "series": [{p: date, v: minutes, model}], "doubling_months": 3.5 }` (least-squares doubling time of the record points of the last 3 years, one decimal; it moves as records are added).
* caveat: "Software tasks only; one lab's method."

### `c2_marks` — six dated marks
* kind `reported` (hand-kept) · grain event · shape `{ …, "marks": [ {"n":1, "date":"2021-08-10", "label":"Codex", "what":"…", "url":"…", "read":"2026-12-19"} ×6 ] }`
* caveat: "Editorial: which dates count is a choice, so they are numbered marks, not data."

## 4. Chapter 3 — code

### `c3_agent_commits` — commits signed by an agent, share of public commits
* kind `still-running` · grain month · unit *percent of public GitHub commits whose message carries a Claude co-author trailer* · from 2023-01 (quarterly points before 2025-01)
* source GitHub commit search (keyless, 10 a minute) over **complete one-hour windows**: per month the Wednesday nearest the 15th, 03:00Z and 15:00Z, total and signed
* shape: `{ …, "months": [{p:"2026-11", v: 15.76, "signed": 184913, "total": 1173161, "windows": 2, "day": "2026-11-18"}], "signatures_latest": {"p":"2026-12","claude":n,"anthropic_mail":n,"claudecode_line":n,"copilot":n,"cursor":n,"codex":n,"gemini":n,"aider":n,"opencode":n,"amp":n,"openhands":n,"any_coauthor":n}, "claude_share_of_signatures": 88, "sampling": "…" }`
* `v` = 100 × Σsigned ÷ Σtotal over the month's windows. Only `incomplete_results:false` windows count; a month without both windows of both counts is missing. `partial: true` only while the month's sample windows are not all taken (`windows` < 2): a month whose two windows are both in is complete, even when it is the running month (the sample day is one day of it; the month's share is a sample, not a total). Rev 3: 2026-12 (2 of 2, taken 12-16) is no longer partial. Months before 2025 are quarterly samples (Jan/Apr/Jul/Oct). `claude_share_of_signatures` = Claude trailers ÷ all `Co-authored-by` trailers in the latest month's windows (our own count of trailers, humans included).
* caveat: "A floor: only agents that sign, only public code. Claude Code alone is most of all co-author signatures, so this is mostly one product's footprint. Two hours a month are sampled."

### `c3_stackoverflow` — questions asked on Stack Overflow
* kind `still-running` · grain month · unit *questions asked in the month* · from 2020-01 · source Stack Exchange API `questions?site=stackoverflow&fromdate&todate` (keyless, 300 calls a day), CC BY-SA
* shape: `{ …, "months": [{p,v}], "change": {"from":"2022-11","to":"2026-11","pct":-99.3} }`
* caveat: "Where developers asked each other. It was already falling before 2022."

### `c3_reported` — what others report (hollow dots)
* kind `reported` · shape `{ …, "octoverse": [{date, v, unit, url, read}] ×2 (2026-03: 17, 2026-09: 40), "daniotti": {date:"2024-12", v:29, unit, url, read, note}, "labs": [{who:"Google", v:75, unit, date, url, read}, {who:"OpenAI", v:80, …}, {who:"Anthropic", lo:70, hi:90, …}] }`; every figure was re-read at its source on 2026-12-21
* caveat: "Reported by the platforms and the labs: not our count, not checkable."

## 5. Chapter 4 — papers

### `c4_marker_words` — words language models overuse
* kind `still-running` · grain year · unit *percent of PubMed abstracts containing the word family* · 2015– · source NCBI E-utilities esearch (keyless, ≤ 3/s), public domain
* shape: `{ …, "words": { "delve": [{p,v: percent, "n": count}], "underscore", "showcasing", "intricate", "pivotal" }, "all": [{p, n}], "families": {"delve": "<the PubMed query of the word family>", …} }`; running year `partial`.
* caveat: "A fingerprint that fades: it reads low after 2024. A floor only."

### `c4_ai_method_field` — papers that name an AI method, by field
* kind `still-running` · grain year · unit *percent of the field's papers whose title or abstract names an AI method* · 2015– · fields math, physics, chemistry, biology, medicine · source OpenAlex (metered; weekly), CC0
* shape: `{ …, "by_field": { "physics": [{p, v: percent, "n": ai_papers, "all": papers}], … }, "terms": "…" }`; the running year `partial`; a finished year more than 1.6× both neighbours carries `spike: true` (a catalogue change, not science).
* caveat: "AI as the paper's tool, not as its writer. The running year keeps filling."

### `c4_retractions` — retractions for machine-made text
* kind `measured` · grain year · unit *retraction notices a year* (all · reason names machine-made content · reason names a paper mill) · source Retraction Watch database via Crossref (GitLab CSV), CC0 · monthly pull
* shape: `{ …, "total": [{p,v}], "machine": [{p,v}], "mill": [{p,v}], "note_2023": "one publisher's purge", "machine_reasons": [the reason words matched] }`; running year `partial`. Reason words (case-insensitive) for `machine`: computer-aided, computer-generated, generative, chatgpt, artificial intelligence; for `mill`: paper mill.
* caveat: "Counts what got caught, years late. 2023 is one publisher's purge."

## 6. Chapter 5 — fields

### `c5_research_tests` — best score on research-level tests
* kind `measured` · grain record · unit *percent* (minutes for METR is in `c2`) · source Epoch `benchmark_data.zip`, CC BY 4.0
* shape: `{ …, "record": true, "tests": { "math_t13": {"label":"FrontierMath tiers 1–3","series":[{p,v,model}]}, "math_t4", "erdos", "physics", "code", "gpqa" }, "now": {"math_t4": 100.0, …}, "zero_to_100_months": 20 }` (`tests.<key>.label` is the test name; the months run from the first FrontierMath tier-4 record to the first record at 100 %)
* caveat: "What AI can do on a test, not what it does in the field."

### `c5_erdos` — open problems solved, by date
* kind `measured` · grain month · unit *Erdős problems whose status is proved, disproved or solved (cumulative)* · source `teorth/erdosproblems` `data/problems.yaml` + the repo's AI wiki (markdown) · weekly / monthly
* shape: `{ …, "cumulative": [{p:"2025-08", v:256, "baseline": true}, {p:"2025-09", v}…], "total_problems": 1221, "solved": 588, "by_state": {"open": …, "proved": …}, "ai": {"full_solutions": [{p:"2026-05", v: cumulative distinct problems}], "n": 28, "note": "<the wiki's own freshness line>", "wiki": "https://github.com/…/wiki/…"} }`
* The date is when the repo last recorded the problem's informal status, not when it was solved; everything solved before 2025-08 sits in the first point (`baseline: true`). `ai.full_solutions` counts distinct problems with a "full solution" row in the wiki's section 1 (primary contributions), dated by their earliest row; the wiki **stopped on 2026-06-30**, so that line ends there.
* **Rev 3 — what the slope is.** `cumulative` is the repo's own bookkeeping, not a count of discoveries: *marked solved, by month recorded* (`series_label`). It rises when a maintainer updates a status, so it can jump on a clean-up. The page titles the line that way and does not tag it as a count of solutions. `ai.full_solutions` stays (2 → 28, last point 2026-06 because the wiki stopped on `ai.stopped` = 2026-06-30) and is drawn as hollow dots under its own label `ai.label`.
* caveat: "Dated by when the repo last recorded the status, not when it was solved; earlier solves sit in the first point. AI credit comes from the repo's AI wiki, which stopped on 30 June 2026."

### `c5_ai_drugs` — AI-designed drugs in trials
* kind `measured` (registry records) over a **hand-kept list** of molecules · grain event · source ClinicalTrials.gov API v2 (keyless), public domain
* shape: `{ …, "molecules": [{"molecule":"rentosertib","company":"Insilico Medicine","claim":"…","claim_url":"…","claim_date":"2026-09-01"}], "trials": [{"molecule","nct","title","phase":"PHASE3","status":"RECRUITING","start":"2026-09-09","sponsor","url":"https://clinicaltrials.gov/study/NCT…","listed_by":"hand-kept"}], "n_molecules": 1, "n_trials": 4, "furthest_phase": "PHASE3", "search_total": 4842, "search_note": "…", "list_note": "…" }` (rev 3: `n_molecules` / `n_trials` / `furthest_phase` so the page counts molecules, not trials: 1 molecule in 4 registered trials, furthest phase 3; "none approved" is the page's own hand-written words)
* The list is short on purpose: only molecules for which a source we read says AI designed them (today: rentosertib). `through` = the newest trial start.
* caveat: "A search for “artificial intelligence” returns mostly AI as a device. The list of molecules is kept by hand; the trial records come from the registry."

## 7. Chapter 6 — owners

### `c6_orange_patents` — patents on each approved drug (US)
* kind `measured` · grain snapshot (monthly) · unit *distinct drug × patent pairs* (rows repeat per strength; they are not counted) · source FDA Orange Book zip, public domain · weekly pull
* shape: `{ …, "now": {"drugs": 1366, "patents": 6646, "pairs": 8002, "median_per_drug": 4.0, "mean_per_drug": 5.86, "p90_per_drug": 13, "top10_holder_share": 21.0}, "snapshots": [{p:"2026-12", drugs, patents, pairs}], "holders_top": [{"holder": "…", "pairs": n}] }`
* `drugs` = new drug applications (type N) with a listed patent; `pairs` = distinct drug × patent; `patents` = distinct patent numbers (one patent can sit on several drugs). `top10_holder_share` = percent of pairs held by the ten largest applicants.
* The nightly writes one small summary a month to `data/orange-snapshots/<yyyy-mm>.json` (tracked in git): expired listings vanish from the FDA file, so the snapshots are the only history. `snapshots` lists them.
* caveat: "US only. Rows repeat per strength, so we count drug × patent. Expired listings vanish: snapshots are kept from December 2026."

### `c6_orange_late` — late patents on old drugs
* kind `still-running` · grain year (the year a pair was first listed) · unit *distinct drug × patent pairs* · same zip
* shape: `{ …, "years": [{p:"2025", "n": 891, "late5": 181, "first_year": 470, "median_lag_years": 0.7}], "late_share_since_2020": 19 }`; the running year `partial`. `late5` = first listed 5 or more years after the drug's approval; `first_year` = within a year of it.
* The year is the pair's **earliest** listing date (the architect's probe took the first file row, which differs by about 2 %: 2025 = 891 here, 909 there).
* caveat: "Late = listed 5 or more years after the drug's approval: the closest open ruler of “evergreening”. No AI signal in it yet."

### `c6_ai_rules` — rulings and notices on who owns what an AI makes
* kind `measured` (Federal Register documents) + hand-kept court rows · grain event · source Federal Register API v1 (keyless), public domain
* shape (rev 3): `{ …, "documents": [{"date":"2025-11-28","title":"…","type":"Notice|Rule|Proposed Rule|Court","agency":"Patent and Trademark Office"|null,"url":"https://…","source":"federal-register|hand-kept","via":"rule|allow|hand-kept","read":"2026-12-21" (court rows only)}], "raw_hits": 52, "federal_register_kept": 20, "count_by_year": [{p,v}], "relevance_rule": "…" }`
* **One list, sorted by date, oldest first.** Court decisions (hand-kept: US Supreme Court Thaler v. Perlmutter, petition denied 2026-03-02; EPO J 8/20 2021-12-21; UK Supreme Court Thaler v Comptroller 2023-12-20) sit among the agency rows with `type: "Court"`, `agency: null`, `title` = the one-line holding. `dockets` is gone. `raw_hits` = how many documents the raw keyword search returned (one number for the page's "N documents mention AI; these are the ones about ownership"). `count_by_year` counts the kept Federal Register rows only.
* **Relevance rule** (applied to the document's *title*, in `evo2/ch6.py: relevant()`): keep a document when the title names **artificial intelligence** (the words, `AI`, or `machine learning`) **and** a right: *inventor / invention / patent / copyright / authorship / intellectual property / ownership / prior art / IP*. The agency's own name ("Patent and Trademark Office", "Copyright Office", "patent cases") does not count as a right. Two hand-kept lists in `data/evolution_v2_handkept.json › c6_ai_rules` settle what a title cannot: `allow` (kept although the title names no right: today the Jan 2023 "Public Meeting on Innovation Driven by Artificial Intelligence") and `deny` (dropped although the rule keeps it: today the 2024-04-11 guidance on using AI tools in practice before the office). Each entry has a url and a `why`; `via` says which path kept a row. Result today: 52 raw → 20 kept (+ 3 court rows); gone are "Patent Examiner Technical Training Program" (2010), fee setting, music licensing, "Community Outreach Office Locations", "Anti-Piracy Symposium".
* caveat: "Law arrives as events, not as a series. Kept: titles that name AI and a right (patent, copyright, inventorship). The raw search is raw_hits."

### `c6_reported_media` — AI share of new music and games
* kind `reported` · grain event · shape `{ …, "music": [{"date":"2026-04","v":44,"unit":"percent of daily uploads that are fully AI-generated","who":"Deezer","url","read","note"}, {"date":"2026-06","v":50,…"over 50%"}], "music_streams": {"date":"2026-04","lo":1,"hi":3,"unit":"percent of all streams","who":"Deezer",…}, "games": [{"date":"2024-01","v":1.7,…}, {"date":"2025-10","v":26.4}, {"date":"2026-10","v":49.9}], "games_other_count": {"who","url","read","drawn":false,"points":[{date,v,unit}]}, "steam_counts_disagree": "…" }`
* Both Steam counts are named: `games` is the one to draw (Gadget Review); `games_other_count` (PC Gamer: 10.9 % in 2024, 19.9 % in 2025, 30.8 % in Jan–Jul 2026) has `drawn: false`. Deezer publishes no share between 2025-01 and 2026-04, so none is drawn there. All figures re-read at source 2026-12-21.
* caveat: "Reported or self-disclosed, not our count. Two counts of Steam differ by about ten points."

## 8. Chapter 7 — what is next

### `c7_orange_expiry` — medicines losing their last patent, by year
* kind `measured` (a schedule on file) · grain year · unit *drugs whose last listed patent expires in the year* · source Orange Book, as `c6`
* shape (rev 3): `{ …, "years": [{p:"2026", v:48, "partial": true}, {p:"2027", v:67}…2035], "expiring_pairs": [{p, v}…2035], "horizon": {"last_measured":"2025","years_ahead":10,"to":"2035"}, "beyond": {"years": [{p,v}] (2036 on), "expiring_pairs": [{p,v}], "drugs": 589, "pairs": 2458} }`
* `years` = **drugs** whose *last* patent expires that year (48–96 a year: the number the page's caption says); `expiring_pairs` = **drug × patent pairs** expiring that year (426–659: the number that sits on the same axis as listings *added*, 891). The page draws `expiring_pairs` against `c7_drug_projection.observed`, and says the drug count in its caption. Both are cut at **last measured year + 10** (`horizon.to`; the schedule's long tail is thin and moves with every extension); what lies beyond is kept whole in `beyond` (not drawn by default). The running year is `partial`: only what is still on file.
* caveat: "A schedule on file. Extensions and new listings move it. Drawn to ten years past the last measured year; the rest is in beyond."

### `c7_drug_projection` — drug patents added a year, continued
* kind `projection` · grain year · unit *distinct drug × patent pairs first listed in the year*
* shape: `{ …, "observed": [{p:"2014", v}…{p:"2025", v:891}], "projected": [{"ahead": 1, "v": 945, "proj": true}…"ahead": 6], "last_measured": "2025", "basis": {"from":"2020","to":"2025","rate_pct_a_year": 6.0}, "method": "…" }`
* **Projected points carry `ahead` (years after `last_measured`), never a calendar year, and have no `p`.** The page draws them as "n years on", dashed, tagged "projection".
* caveat: "A straight continuation of the last five years' rate: a projection, not a forecast."

### `c7_oa_share` — open-access share of new papers
* kind `still-running` · grain year · unit *percent of journal articles (OpenAlex type=article) that are free to read* · 2012– · source OpenAlex `is_oa`, CC0 (metered; weekly)
* shape: `{ …, "years": [{p, v: percent, "oa": n, "all": n}] }` running year `partial`.
* caveat: "Free to read is not free to reuse."

### `c7_wiki_visits` — human visits to Wikipedia
* kind `still-running` · grain month · unit *page views, human users (agent=user), English Wikipedia, all access* · 2015-07– · source Wikimedia REST pageviews, CC0 · monthly
* shape: `{ …, "months": [{p, v}], "change": {"from":"2022-11","to":"2026-11","pct": -25.0} }`
* caveat: "Visits, not edits."

### `c7_may_be_owned` — what may be owned, field by field
* kind `reported` (hand-kept law table) · shape `{ …, "rows": [{"field":"code","patent":"…","copyright":"…","basis":"US MPEP §2106; EPC Art. 52(2)(c)","url":"…","url2":"…","read":"2026-12-21"} ×6: code, math, physics, chemistry, biology, medicine] }`
* caveat: "Law, not data: it says what may be patented, not what is."

### `c7_model_order` — the order of the fields
* kind `model` · shape `{ …, "rule": "what a machine can check, AI takes first", "fields": [{"key":"code","check":"a test run","cost":"seconds","status":"falling","law":"…","today_ref":{"block":"c5_research_tests","key":"code"}|null} ×6] }` (status: falling · next · unmeasured · not yet · last)
* caveat: "Can be proven wrong: physics has to bend before biology does."

### `c7_model_branches` — the two branches and six tripwires
* kind `model` · shape `{ …, "tripwires": [{"n":1,"name":"the open gap","lean":"enclosed|shared","kind":"measured|reported","text":"…","ref":{"block":"c1_open_closed","path":"lag_months"}} …6; the reported ones carry "url" + "date" instead of "ref"], "sides": {…}, "branches": {"shared":[…], "enclosed":[…]}, "lean_count": {"enclosed":3,"shared":3}, "rule": "…" }`
* **`sides` (rev 3)** — one object per side, `shared` and `enclosed`: `{ "conditions": [{"text":"what AI makes alone stays nobody’s","tripwires":[3]}, …3], "today": [{"text","value","ref"} …], "today_title": "free today" | "taken today" }`. `conditions` are W1's fork heads, said as conditions (shared: *what AI makes alone stays nobody’s · open models keep pace · old patents fall on time*; enclosed: *a person signs what AI found · more patents on each medicine · the best models stay closed*); `tripwires` = the numbers of the tripwires that push toward it. `today[]` is W1's "free today / taken today" list, each number read from a block: `value` is the raw number (a `[lo, hi]` pair for a range, `null` for a hand-kept law line), `ref` = `{block, path}` where it is read (grammar in §12), and a derived number adds `refs` (all inputs) and `derive`. Today — shared: *what AI makes alone (US)* (ref tripwire 3) · *models 7.8 months behind the best* · *74% of new papers, to read* · *67–96 medicines a year leaving patent* (the next five years, `c7_orange_expiry.years[p=2027..2031]`); enclosed: *what AI finds and a person signs* (ref tripwire 4) · *the best models* · *the questions people asked in public (−99% since Nov 2022)* · *+337 drug-patent listings a year, net* (891 added in 2025 − 554 expiring pairs a year over the ten schedule years). The page prints `conditions` as the fork heads and `today[]` as the two lists; it does not print one list twice.
* `branches` (rev 2: two plain lists of words) stays for this rev and **goes in rev 4**: use `sides`.
* `text` and `lean` are recomputed each night from the referenced blocks (numbers move, the rule does not): 1 open gap leans enclosed when the gap is wider than in March 2025; 2 medicine fence enclosed when drug-patent pairs added a year exceed those expiring a year (mean of the next 10 years); 5 commons enclosed when both Stack Overflow questions and Wikipedia visits are down by more than 10 % since 2022-11; 6 open papers shared when ≥ 50 % of articles are free to read. 3 and 4 are hand-kept (url + date). A tripwire whose source block is missing is left out (the count is then under six).
* caveat: "States conditions, never dates. A reading of six counts, not a forecast."

---

## 9. Not built (and why)
* US patents by month and class — needs the USPTO key (owner decision 4).
* Items marked "h" by the architect (bioRxiv, ChemBench, Hugging Face open-weights count, MedsPaL, copyright registrations) — skipped unless cheap; the page shows them as "no source yet".
* Share of a field's results found by AI, patents where AI did the inventing, AI share of new video, private code: no source exists; the page says "nobody counts this" — no block.

## 10. Nightly behaviour
* The v2 build runs inside `scripts/evolution_data.py` after the existing blocks, every part inside its own try/except: a failed source keeps its last good block (from `state/evolution-v2-cache.json`) and sets `stale`; the cycle never fails.
* Weekly sources (OpenAlex) run on Mondays or when the cache is older than 7 days; monthly (Orange Book snapshot, Retraction Watch, Wikimedia months, Innovation Graph) when a new month is due; the rest every night. A v2 time budget (900 s) stops the optional fetches; what is left waits a night.

## 11. Changes since rev 1 (2db604a3), for the page builder
* `c7_drug_projection.projected[]` is `{ahead, v, proj}` — years ahead of `last_measured`, no `p` (the lead's ruling: undated). Values changed: 2020 = 665, 2025 = 891, **6.0 % a year** (earliest listing date; rev 1 had 658 → 909, 6.7 %, from the first file row).
* `c6_orange_patents.now`: `listings` removed → `pairs` (drug × patent pairs, 8002) and `patents` (distinct patent numbers, 6646); `holders_top[].patents` → `pairs`; `snapshots[]` carries `pairs`.
* `c6_orange_late` is `still-running` (running year partial).
* `c7_orange_expiry`: `years` starts at the running year (partial); `expiring_listings` → `expiring_pairs`.
* `c5_erdos`: new shape (`cumulative` with `baseline`, `solved`, `by_state`, `ai`). `c5_ai_drugs`: `molecules` + `trials`.
* `c6_reported_media`: the Deezer 2025-01 "10 %" placeholder is gone (no share is published then); `music_streams` and `games_other_count` added.
* `c7_oa_share`: journal articles only (type=article).
* `c1_dev_country.developers` is filled (same keys as `pushes`).
* `c3_agent_commits`: the running month is `partial`; `sampling` added. `c2_agent_papers.query` → `queries`.

## 12. Rev 3 (2026-12-21, after the architect's review) — changes for the page builder
1. **`c3_agent_commits`**: `partial` only while a month's sample windows are not all taken. 2026-12 (2 of 2 windows, taken 12-16) has no `partial`. Draw it as a finished sample; word the stamp as a range (see `c0_claims`).
2. **`c6_ai_rules`**: `documents` is now **one list, sorted by date**: only titles that name AI and a right (rule in the block's section), plus the court rows (`type:"Court"`). New `raw_hits` (52) and `federal_register_kept`; **`dockets` removed**; new `relevance_rule`, and `documents[].source` / `via`. `count_by_year` counts kept Federal Register rows only.
3. **`c7_model_branches`**: new `sides.{shared,enclosed}.{conditions, today[], today_title}`; `today[]` items are `{text, value, ref}` (derived ones add `refs`, `derive`). `branches` (plain lists) is kept for this rev and goes in rev 4.
4. **New block `c0_claims`** (§1b): ids `claim.1`–`claim.7` and `chN.k` stamps, `text_template` + `refs` + `value` + `read`. `v2.blocks` now lists 30 blocks.
5. **`c7_orange_expiry`**: `expiring_pairs` (already there since rev 2) is the series to draw against listings added; both series are cut at last measured year + 10 (`horizon`); the rest is `beyond`.
6. **`c5_erdos`**: `series_label: "marked solved, by month recorded"`; `ai.label`, `ai.stopped`. The slope is the repo's own bookkeeping, not a count of discoveries (see the block). **`c5_ai_drugs`**: `n_molecules`, `n_trials`, `furthest_phase`.
7. **Rev 3.1** — `c0_claims` `ch5.2` reads papers *a month* against the same month a year before from the chart's series (math ×2.3, physics ×1.5, biomedicine ×1.0), slots renamed `math_x` / `physics_x` / `bio_x`; guards on "Math first" and "twice as many" (§1b).

**Ref path grammar** (used by `refs`, `ref`): `a.b` keys · `[p=2025]` the item whose `p` is 2025 · `[p=2027..2031]` the items from 2027 to 2031 (a key after it, `.v`, reads that key from each) · `[last]` the last item not flagged `partial` / `held` · `[-1]` the last item · `[n=3]` the item whose `n` is 3 · `[key=math]` the item whose `key` is math. A `block` that is not a `c…` block (`tools`, `fields`) is a top-level key of the older file. `evo2/common.py: ref_get()` resolves them; the tests resolve every ref in the built file.

