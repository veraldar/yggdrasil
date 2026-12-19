# Method changelog

## 0.6.1 — 2026-12-19 (flood guard on the tool-repo counts)
- Patch: a data defect, no new indicator. From 2026-11 one bounty site, make.fun, had agents open public repos by the
  hundred thousand, each tagged `makefun` and mostly `ai-agents`: 180,691 of the 209,993 new ai-agents repos of
  2026-11 (2026-10: 0; make.fun 2026-12-01..18: 256,249; probes 12-19, keyless search). Counted, the tool-repo
  series read 260,341 for 2026-11 (×3.6 on October) where the rest of the ecosystem grew 11 %, and it fed
  divergence (+1 w2) and transcendence (+1 w1) through `github.tool_repos_month`.
- From `FLOOD_FROM` = 2026-11 every tool-topic month is asked with the site excluded in the query
  (`topic:<t>+-topic:makefun+created:<month>`; search negation checked: 29,302 + 180,691 = 209,993). A snapshot of
  such a month asked without the guard is no longer counted (`github.counted`), so the month is a hole until the
  guarded count arrives (the next night's fetch: missing months come first in the budget), never the flood.
  Months before 2026-11 carry none of it and keep their snapshots. `github.all_repos_month` (the denominator)
  still counts the site's repos — about 2 % of a month's new repos; disclosed in the notes.
- Fixture 0.6.1 = fixture 0.6.0 with the version strings (as-of 2026-10-08 predates the flood): byte-identical
  numbers. Outside the method, scripts/github_trend.py (the evolution tab's repos-per-year) gets the same guard and
  no longer caches the running year or the star totals forever (2026 ai-agents read 121,197 on 12-19, frozen at its
  first fetch).

## 0.6.0 — 2026-10-08 (M8: the honesty review — briefs/M8-review.md, docs/worldtree/honesty-review.md)
- Minor: the review judged what a visitor could misread and fixed what was a defect, not a taste.
  World-tree numbers move only through the GitHub normalisation below; everything else is additive
  or country-panel only.
- `catalog/series.csv` gains column `measures` (`ai` | `world` | `norm`): whether a series measures AI
  itself (it would not exist without machine intelligence), a condition of the world AI lands in, or a
  denominator. Catalog gate: every series declares it; `norm` series are never mapped.
- realms.json gains `modes` — the page's three pertinence lenses, real numbers again: `strict` = the same
  aggregation over the `measures=ai` indicators only (W_map restricted to them; a realm with none rests at
  e = 0.5), `wide` = `weights`, `strict_top` = `top` over the AI indicators; provenance `realms.<r>.strict`
  (weight, evidence, coverage, mass, w_used, w_map, series). Feeds gain `tier` (= `measures`). Why: since the
  news pipeline was retired the lens showed identical numbers at every level while saying "the switch changes
  the numbers", and its name regexes filed 25 of 28 indicators as "news plumbing", hidden by default. Today:
  terminus leads the headline (17.6) on war deaths; with AI indicators only it is neutral (14.1, its one AI
  indicator excluded for short history) and control leads (17.9) — bias B18.
- GitHub normaliser: new series `github.all_repos_month` (every new public repo a month, forks excluded,
  `q=is:public+created:<month>`, keyless search, 93 months backfilled 10-08 13:32–13:43 UTC, search bucket
  only; +1 search a night after). GitHub's own growth: ×1.14 a year 2023→24, ×1.40 2024→25, ×2.25 to
  2026-09 (5.35 M → 12.03 M). `norm=` now takes a series id besides `total`; the tool-repo rows (divergence,
  transcendence) and the Lean row (utopia) score per million new repos, as Wikipedia attention is scored per
  million en.wiki views (B1). Tool repos 0.97 → 0.75 (share growth ×5.9 a year vs raw ×13.4), Lean stays 1.00.
- Releases gain `n_bot` / `bot_releases`: releases cut by GitHub App bots (author type Bot) or the
  stainless-bot machine account — 2025: 265 of 362 (73 %). github-trends.json notes say how to read the ×;
  `tools.all_repos_by_month` added. Counted, not removed: they are real releases.
- Country panel (countries.json): (1) sign defect fixed — the three stagnation rows (R&D % GDP, researchers
  per million, resident patents) had direction +1 while their rationales call them evidence against the
  stall; the atlas ranked South Korea, Sweden, Japan, Germany, the US as the most stagnant. Now −1.
  (2) per-capita rule `percap=wb.SP_POP_TOTL` (World Bank population, new `norm` geo series) on the 8 rows
  that rank absolute totals (patents, high-tech exports, solar/nuclear TWh, terrorism and disaster deaths) —
  transcendence ranked China, Germany, the US first by export volume; now Ireland, Switzerland, the
  Netherlands per person. (3) +1 indicator `owid_geo.deaths_in_armed_conflicts_by_country` (UCDP via OWID,
  where deaths occurred, per person) → terminus w2: the world tree's terminus driver is now visible per
  country (Ukraine, Sudan, Palestine). (4) the note says none of these indicators measures AI. (5) the
  nightly now recomputes it (`scripts/nightly.sh`); before, only gate runs did — live was 0.4.1 / 10-07.
- Bias register: B17 (lag-1 rebound reads as beyond-trend: life expectancy 2022–23), B18 (world-condition
  indicators in AI realms; `measures`, `modes.strict`); B14–B16 copied into prediction.md §7.1. Mapping
  rationale of conflict deaths no longer calls war "the weapons arm of the leash breaking".
- Robustness: a core series with no snapshot on/before the as-of builds as an empty series (it crashed an
  older fixture's replay); a missing normaliser excludes the row, never scores it raw.
- Fixture weights: before (`tests/fixtures/0.5.0`, as-of 2026-10-08) — 15.0 · 13.3 · 15.4 · 16.0 · 17.2 ·
  9.7 · 13.4; after (`tests/fixtures/0.6.0`, as-of 2026-10-08) — 15.2 · 12.5 · 15.7 · 16.4 · 17.6 · 9.9 ·
  12.7; STRICT AI 15.7 · 12.9 · 16.2 · 17.9 · 14.1 · 10.1 · 13.1. The 0.6.0 fixture with the three `norm=`
  params removed reproduces 0.5.0 exactly, so the whole move is the GitHub normalisation: utopia +0.2,
  divergence −0.8, drift +0.3, control +0.4, terminus +0.4, stagnation +0.2, transcendence −0.7.
- Erratum (found by this review, history not rewritten): 0.3.1 and 0.4.1 are labelled "Patch" below but each
  added mapped rows and moved numbers (control +3.3; 0.4.0 → 0.4.1 every realm) — by §6 they were minor
  releases. Their fixtures and entries stand as written.

## 0.5.0 — 2026-10-08 (M10: the tools evolve with the models)
- Minor: a new indicator family — the tool ecosystem co-evolving with the models, the
  variable the tree under-weighted (briefs/M10-tools.md: "humans evolved with their
  tools, so is AI"). Same source (`github`, keyless), same nightly budget (≤ 45 core +
  ≤ 150 search), same retry-across-nights machinery; +4 series, +3 mapping rows
  (W_map utopia 9 → 10, divergence 9 → 11, transcendence 5 → 6), bias B16.
- `github.tool_repos_month` (extract `github:tool_repos`): new public repos created per
  month carrying an AI-tool topic — `topic:llm`, `topic:ai-agents`, `topic:mcp`,
  `topic:ai-tools` — one search `total_count` per topic-month since 2019-01; value = the
  sum (no OR across topics in keyless search: a repo with two tracked topics counts
  twice — probe 2025-06: 175 carry both mcp and llm vs 1,082 mcp, 1,931 llm); columns
  `topic_*`. Mapped `divergence +1 w2` (anyone building, not the few) and
  `transcendence +1 w1` (the unlock), `rank_delta lag=12;diff=log;h=60`.
- `github.lean_repos_month` (`github:lean_repos`): new repos whose primary language is
  Lean, per month — formal mathematics, the medium AI provers work in. Mapped
  `utopia +1 w1`, same transform (tools for attacking hard problems spreading; the
  science/maths signal the brief asked utopia to consider).
- `github.mathlib_commits_month` (`github:mathlib`): leanprover-community/mathlib4
  commits per month (search total_count, the commits_month rule). Page velocity only,
  not mapped: the 2023 mathlib3 → 4 port dominates its own trend, so a rank against
  that history would read the port, not the field.
- `github.tool_stars_snapshot` (`github:tool_stars`): nightly stars of 15 tool-layer
  repos (MCP servers/SDKs/registry, agent frameworks, tool-use benchmarks BFCL ·
  τ²-bench · SWE-bench, mathlib4) — not mapped (no history; growth observed from
  2026-10, the stars_snapshot rule).
- Fetch order inside the shared buckets: stars, tool stars (snapshots first), releases,
  commits, then tool repos → Lean → mathlib (mapped before page-only). Per-month count
  kinds share one generic rule (`COUNTS`: missing months newest first, then the last
  complete month re-checked; a month enters a series only once every key has a count).
- Bias B16 (self-tagged topics): topics are added by owners at any time; counts are as
  retrieved (each month once + last complete month nightly) — older months have had
  longer to be tagged (understates growth), deleted repos vanish; `topic:mcp` repos
  created before 2024-11 are older AI projects that added MCP later (372 created
  2021–2023: dify, open-webui, LibreChat…). B15 stays on the repo-set series.
- `github-trends.json` (schema `worldtree.github/1`, additive): new `tools` block —
  topics + why, `tool_repos_by_month` (with `by_topic`), `tool_repos_by_year` (`months`
  < 12 = year in progress), `lean_repos_by_month`, `mathlib_commits_by_month`, tool
  repos + stars + stars_by_night, notes; every tools raw file joins the same
  `github-trends.provenance.json` (sha256 each), and `provenance.series` lists the 4
  new series.
- Backfill 2026-10-08: supervised passes (env budget override, search bucket only, core
  0, ≥ 6.5 s apart, kept clear of the 14:30 nightly) plus that nightly's own 150-search
  budget — 570 search requests for 2019-01 → 2026-09. From then on the tools add 6
  search requests a night (the last complete month re-checked; 6 more once per new
  month) and 15 core (tool stars) — inside ≤ 45 core + ≤ 150 search.
- Dropped after probing: the official MCP registry (keyless, but no count endpoint —
  sizing needs a full cursor crawl: ≥ 23,000 servers, 230 pages in 23 min, then an
  HTTP 500); topic OR queries (HTTP 422: one request per topic instead); mathlib3 (a
  different repo — splicing it on would draw the port as growth); tool-use benchmark
  release cadence (10-08 probe: BFCL/gorilla 8 releases 2023–25, τ²-bench 5 since
  2025-07, SWE-bench 0 — too sparse for a cadence; their stars ride `tool_stars`).
- Ops fix shipped with it (9859e83): the 2026-10-08 14:30 nightly was killed by the
  unit's 1800 s timeout before run/publish — `nightly.sh` fetched twice (`wt fetch`,
  then `wt run`'s own) and, with the backfill deferred, each fetch spent a full
  150-search budget. Now one fetch a night (`run --no-fetch`, so the documented ≤ 45
  core + ≤ 150 search a night holds) and a 480 s wall-clock cap on the search bucket per
  fetch (`WT_GH_SEARCH_WALL`). Live kept the 10-07 numbers; no partial run was written.
- Fixture weights: before (`tests/fixtures/0.4.1`, as-of 2026-10-04) — 14.4 · 11.1 ·
  16.4 · 17.1 · 18.4 · 10.5 · 12.1; after (`tests/fixtures/0.5.0`, as-of 2026-10-08) —
  15.0 · 13.3 · 15.4 · 16.0 · 17.2 · 9.7 · 13.4. The tools' own move, isolated on the same
  raws (0.5.0 fixture with the 3 tool rows removed → 14.5 · 11.2 · 16.4 · 17.1 · 18.4 ·
  10.3 · 12.1): utopia +0.5 · divergence +2.1 · drift −1.0 · control −1.1 · terminus
  −1.2 · stagnation −0.6 · transcendence +1.3. Tool repos score 0.97 (2026-09 vs 2025-09
  log growth 2.59 = ×13.4, 97th percentile of its last 60 months); Lean repos 1.00
  (×9.6, the highest in 60 months). Terminus still leads.

## 0.4.1 — 2026-10-04 (M6 GitHub; entry backfilled 2026-10-08 from commit 9baaa9c)
- Patch: +1 source `github` (api.github.com, keyless: 60 core req/h + 10 search
  req/min, no token by design), +3 series (`github.releases_year`,
  `github.commits_month`, `github.stars_snapshot`), +3 mapping rows (releases →
  divergence w1 + transcendence w1 `rank_delta lag=1;diff=log;h=30`; commits →
  divergence w1 `rank_delta lag=12;diff=log;h=60`; stars not mapped), bias B15
  (survivorship: the repo set is 2026's winners picked in 2026), nightly budget guard
  (≤ 45 core + ≤ 150 search, deferred requests retried next night), output
  `github-trends.json` (schema `worldtree.github/1`) + provenance.
- Fixture weights: before (`tests/fixtures/0.4.0`) — 14.2 · 10.5 · 16.1 · 16.8 · 18.0 ·
  10.2 · 14.2; after (`tests/fixtures/0.4.1`, as-of 2026-10-04) — 14.4 · 11.1 · 16.4 ·
  17.1 · 18.4 · 10.5 · 12.1.

## 0.3.1 — 2026-10-04
- Patch (one new indicator; method rules unchanged for every existing series):
  +1 source `ari` (Mac Studio ARI pipeline — the Agent Restriction Index
  report, tailnet, keyless, rebuilt daily), +1 series `ari.index` (weekly,
  date = week end, value = ARI 0-100, meta columns s, n, p + per-component
  weighted points `pts_*` and event counts `n_*`), +1 mapping row
  `control,ari.index,+1,2,rank_level,h=104;unborn=drop` (W_map control 4 → 6).
- Provenance per the report's own methodology (report §method): ARI =
  100 × (1 − e^(−S/K)), S = Σ component weight over deduplicated events of
  the week — OS & app-store walls ×3, platform bans ×3, datacenter backlash
  ×2, safety exits ×2, legal & regulatory walls ×1; K = 5.77 frozen
  2026-10-04 so the calibration window's median week scores 50; trend =
  Mann-Kendall on complete weeks. Every raw sidecar carries
  `methodology_url`, the component weights (from the embedded `cats`), K and
  its freeze date. Bias B14: event-sourced from news headlines (attention
  bias, keyword classification, judgment-call weights, one curator).
- Transform `level`: ARI is already a calibrated index, so it is ranked as a
  level (`rank_level`, no delta, no log) against its own history like every
  other indicator. New cadence `weekly`: period = week-end date,
  pidx = ordinal // 7 (consecutive weeks = consecutive integers), floor 24
  reference points (same as monthly), h = 104 points (two years of weeks).
  Today ref_n = 25 ≥ 24 → ARI passes the short_history gate (for contrast,
  wiki.ai_xrisk stays excluded at 22/24) and only gains points as weeks
  accumulate.
- Mapping param `unborn=drop`: at a cut before the series' first observation
  the row is left out of the mapping (not in W_map, no exclusion, feed state
  "not yet started"). ARI's first week ends 2026-04-12, so history years
  2015 … 2025 are byte-identical to 0.3.0 (per-year provenance sha256
  unchanged, verified); only the as-of year moves. Rows dated after the
  as-of (the in-progress week) are never read; weeks flagged `p` are left
  out of the series.
- Fixture weights: before (`tests/fixtures/0.3.0`) — 14.7 · 10.9 · 16.7 ·
  13.5 · 18.7 · 10.7 · 14.8; after (`tests/fixtures/0.3.1`, as-of
  2026-10-04) — 14.2 · 10.5 · 16.1 · 16.8 · 18.0 · 10.2 · 14.2 (control
  +3.3: ARI 79/100, score 0.90, rank 0.90 of 25 prior weeks).

## 0.3.0 — 2026-10-04
- Minor (additive; no weight changes): new output `realms-history.json`
  (schema `worldtree.history/1`) + `realms-history.provenance.json` — the
  unchanged 0.2.0 method recomputed per year 2015 … as-of year, cut at Dec-31
  (the as-of date for the current year). `compute(cut=…)` drops every
  observation dated after the cut before any transform (no lookahead);
  staleness is judged at the cut, snapshot choice/age at the as-of. Per year:
  weights (Σ 100.0, largest remainder), coverage, `provisional` (coverage
  < 0.5), `ref_n_min` (rank transforms), run gates, provenance key + sha256.
  New cmd `python3 -m wt history --as-of D [--now ISO] [--out PATH]`; `run`
  emits it every night. Exclusion reason `no_data` (no observation on/before
  the cut; never hit at today's as-of).
- realms.json gains additive blocks `refresh` (method/refresh.json: nightly
  14:30 Europe/Berlin via worldtree-fetch.timer, what each source fetch pulls),
  `geography` (method/geography.json: curated per-source region coverage,
  cited) and `history` ({file, sha256} of realms-history.json).
- Why: M5 — the page needs the trend (per-year percentages) and the reader
  needs to know when numbers refresh and which parts of the world they see.
- Honesty: raw files are today's vintage (revisions included, publication lag
  not modelled); pre-2018 years are thin on AI series (arXiv/PubMed/FedReg
  from 2019-01, Wikimedia 2015-07, Epoch 2015-01; 12-month deltas need ≥ 24
  reference points) → those realms are flagged provisional.
- Fixture weights: before (`tests/fixtures/0.2.0`) — 14.7 · 10.9 · 16.7 ·
  13.5 · 18.7 · 10.7 · 14.8; after (`tests/fixtures/0.3.0`, as-of 2026-10-04)
  — identical (additive release); history 2015 → 2026 in
  `tests/fixtures/0.3.0/realms-history.json`.

## 0.2.0 — 2026-10-04
- Minor: +4 core sources (arXiv, PubMed, Federal Register, NOAA GML), +4
  series (`arxiv.cs_ai`, `pubmed.ai_biomed`, `fedreg.ai_documents`,
  `noaa.co2`), +4 mapping rows (pubmed → utopia w2, fedreg → control w2,
  noaa.co2 → terminus w1, arxiv → stagnation w2; W_map 7·7·3·2·5·5·4 →
  9·7·3·4·6·7·4), new extract kinds `arxiv|pubmed|fedreg:monthly` (one raw
  file per month, month from sidecar url, newest snapshot per month wins) and
  `noaa:monthly` (−99.99 sentinel dropped), bias ids B12 (query-shaped counts)
  and B13 (single-station CO₂) (prediction.md §1, §1.1, §2, §7.1).
- arXiv requests use `https` + `max_results=1` (`max_results=0` returns HTTP
  500 since 10-04; count = `opensearch:totalResults`, unchanged), ≥ 6 s apart.
- Why: M3 — raise the evidence mass of the weakly-proxied realms (control,
  terminus) with structured counts instead of attention alone (B10).
- Fixture weights: before (`tests/fixtures/0.1.0`, as-of 2026-10-03) — utopia
  13.7 · divergence 11.1 · drift 16.9 · control 12.9 · terminus 20.0 ·
  stagnation 10.4 · transcendence 15.0; after (`tests/fixtures/0.2.0`, as-of
  2026-10-04) — 14.7 · 10.9 · 16.7 · 13.5 · 18.7 · 10.7 · 14.8.

## 0.1.0 — 2026-10-03
- First method: 4 core sources (OWID, World Bank, Epoch AI, Wikimedia), 20
  series, 20 mapping rows (prediction.md §1–§2), transforms `rank_delta`,
  `rank_level`, `logistic_delta` (§3), mass-shrunk evidence share with
  largest-remainder rounding to 100.0 (§4), gates + per-number provenance (§5).
- Why: replaces the news/lexicon scorer (prediction.md §7.2) with
  reproducible, snapshot-traced structured indicators.
- Fixture weights: before — (none, first version); after — see
  `tests/fixtures/0.1.0/realms.json`.

## 0.4.0 — 2026-10-04 (expansion E2/E3)
- Country panel added (expansion-ceiling.md §3): 25 geo indicators (World Bank country=all ×11,
  OWID grapher country-level ×11, UN SDG ×1, WHO GHO ×2) scored cross-sectionally
  (`rank_geo`: country vs all reporting countries, per year; no lookahead; latest value
  within 7y counts, older = missing). Output: out/countries.json (worldtree.countries/1),
  per-country realm levels 0-100 + coverage + provisional (<0.5). World tree method unchanged.
- Sources added: unsdg→core, who_gho, ne (map outlines, public domain; data/countries-paths.json).
- Honest drops: WB WGI (.EST — not served by API v2), SM.POP.REFG(_OR) (archived),
  SDG 2.1.2 severe-FI (code returns 0 rows), WHO MMR_4 (404). See expansion-ceiling.md §4.
- Realm-sign fix in geo rows: terminus death indicators are +1 (more deaths = more terminus);
  utopia deprivation indicators stay -1.
