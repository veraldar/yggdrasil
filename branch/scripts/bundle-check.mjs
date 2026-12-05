#!/usr/bin/env node
// After `next build`: the 3D skin must not cost any route a byte, its lazy chunks must stay in budget,
// and no avatar art may ever land in this (public) repo.
//
//   node scripts/bundle-check.mjs                  # check against scripts/bundle-baseline.json
//   node scripts/bundle-check.mjs --write-baseline # record a build as the baseline (build the merge base)
//   node scripts/bundle-check.mjs --next-dir <dir> # another build's .next (e.g. the base's, for the baseline)
//   node scripts/bundle-check.mjs --json
//
// 1. First-load JS per app route = Next's rootMainFiles + the route's files + its ancestor layouts' files
//    (app-build-manifest.json), gzip -9 per file, summed, WITHOUT webpack's runtime file (checked in 2).
//    Every route must equal the baseline within ROUTE_SLACK bytes (webpack renumbers chunk ids when the
//    app's chunk count grows: some references get a digit longer), except the routes in ALLOW (the
//    hands-free screen's dynamic() stub + its state hook; the composer page, which is new). A route new to
//    the build and not in ALLOW fails. Re-baseline on purpose (--write-baseline on the merge base's
//    build) when a merge legitimately moves a route.
// 2. webpack's runtime (loaded by every route) maps EVERY lazy chunk in the app to its file: a new lazy
//    chunk anywhere adds an entry. It may grow by RUNTIME_PER_CHUNK bytes per added chunk, no more.
// 3. The 3D skin's cost: every file its dynamic imports load (react-loadable-manifest.json entries from
//    components/skin/ and lib/skin3d/) and every chunk holding three.js / three-vrm code, minus what the
//    hands-free page loaded already: gzip ≤ 255 KB together (plan §4, lowered from 280 by the 3D lead 12-05).
//    None of it in any route's first load.
// 4. No avatar art: no *.vrm / *.vrma / *.glb or vanta* image tracked by git, under public/,
//    artifacts-builtin/ or in .next/static.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HERE, '..');
const BASELINE = path.join(HERE, 'bundle-baseline.json');
const VANTA_BUDGET = 255 * 1024;
/** route → bytes of first-load growth allowed (null = any: a route the skin adds) */
const ALLOW = { '/session/[slug]/page': 1024, '/skin/page': null };
const ROUTE_SLACK = 64;
// a lazy chunk = a name entry + a 16-hex content hash in the map (~42 chars that hardly compress), and some
// existing chunk ids get a digit longer when the count grows: measured +340 B for the skin's 7 chunks (12-05)
const RUNTIME_PER_CHUNK = 64;
const SKIN_PAGE = '/session/[slug]/page';
const THREE_MARKERS = ['THREE.WebGLRenderer', 'VRMC_vrm', 'VRMC_springBone'];
const ART = /\.(vrm|vrma|glb)$|(^|\/)vanta[^/]*\.(png|webp|jpe?g|gif|avif)$/i;

const argv = process.argv.slice(2);
const opt = (k) => argv.includes(k);
const nextDir = path.resolve(
  APP,
  opt('--next-dir') ? argv[argv.indexOf('--next-dir') + 1] : '.next'
);

const gz = new Map();
function gzipSize(rel) {
  if (!gz.has(rel)) {
    const f = path.join(nextDir, rel);
    gz.set(rel, fs.existsSync(f) ? zlib.gzipSync(fs.readFileSync(f), { level: 9 }).length : 0);
  }
  return gz.get(rel);
}

const readJson = (f, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(nextDir, f), 'utf8'));
  } catch (e) {
    if (fallback !== undefined) return fallback;
    throw e;
  }
};
const isRuntime = (f) => /(^|\/)webpack-[0-9a-f]+\.js$/.test(f);

function routes(build, app) {
  const pages = app.pages ?? {};
  const root = build.rootMainFiles ?? [];
  const out = {};
  for (const [route, files] of Object.entries(pages)) {
    if (!route.endsWith('/page')) continue; // route handlers ship no JS
    const parts = route.split('/').slice(1, -1);
    const layouts = [
      '/layout',
      ...parts.map((_, i) => `/${parts.slice(0, i + 1).join('/')}/layout`),
    ];
    const all = [...new Set([...root, ...files, ...layouts.flatMap((l) => pages[l] ?? [])])].filter(
      (f) => f.endsWith('.js')
    );
    out[route] = {
      bytes: all.filter((f) => !isRuntime(f)).reduce((s, f) => s + gzipSize(f), 0),
      files: all,
    };
  }
  return out;
}

/** webpack's runtime: its gzip size and how many lazy chunks its file map knows */
function runtime(build) {
  const f = (build.rootMainFiles ?? []).find(isRuntime);
  if (!f) return { bytes: 0, chunks: 0 };
  const src = fs.readFileSync(path.join(nextDir, f), 'utf8');
  // the chunk ids its url function knows: the name map, the hash map and the special-cased ones
  const ids = new Set(
    [...src.matchAll(/(\d+):"[0-9a-f]{8,20}"|(\d+)===e\?/g)].map((m) => m[1] ?? m[2])
  );
  return { file: f, bytes: gzipSize(f), chunks: ids.size };
}

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else acc.push(p);
  }
  return acc;
}

function skinChunks(loadable, alreadyLoaded) {
  const files = new Set();
  for (const [k, v] of Object.entries(loadable)) {
    if (/components\/skin\/|lib\/skin3d\//.test(k))
      for (const f of v.files ?? []) if (f.endsWith('.js')) files.add(f);
  }
  for (const f of walk(path.join(nextDir, 'static', 'chunks'))) {
    if (f.endsWith('.js') && THREE_MARKERS.some((m) => fs.readFileSync(f, 'latin1').includes(m)))
      files.add(path.relative(nextDir, f));
  }
  return [...files]
    .filter((f) => !alreadyLoaded.has(f))
    .map((f) => ({
      file: f,
      gzip: gzipSize(f),
      three: THREE_MARKERS.some((m) =>
        fs.readFileSync(path.join(nextDir, f), 'latin1').includes(m)
      ),
    }));
}

function artFiles() {
  const hits = [];
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: APP })
      .toString()
      .trim();
    for (const f of execFileSync('git', ['ls-files'], { cwd: top, maxBuffer: 64 << 20 })
      .toString()
      .split('\n'))
      if (ART.test(f)) hits.push(`git: ${f}`);
  } catch {
    /* not a git checkout (a release folder): the folders below still count */
  }
  for (const d of [
    'public',
    'artifacts-builtin',
    path.relative(APP, path.join(nextDir, 'static')),
  ]) {
    for (const f of walk(path.join(APP, d))) if (ART.test(f)) hits.push(path.relative(APP, f));
  }
  return hits;
}

const build = readJson('build-manifest.json');
const app = readJson('app-build-manifest.json');
const now = routes(build, app);
const rt = runtime(build);

if (opt('--write-baseline')) {
  let sha = null;
  try {
    sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.dirname(nextDir) })
      .toString()
      .trim();
  } catch {
    /* no git */
  }
  const base = {
    made_from: sha,
    made: new Date().toISOString().slice(0, 10),
    note: 'gzip -9 bytes of first-load JS per route, without the webpack runtime (scripts/bundle-check.mjs)',
    runtime: { bytes: rt.bytes, chunks: rt.chunks },
    routes: Object.fromEntries(Object.entries(now).map(([r, v]) => [r, v.bytes])),
  };
  fs.writeFileSync(BASELINE, JSON.stringify(base, null, 1) + '\n');
  console.log(
    `baseline written: ${Object.keys(base.routes).length} routes, runtime ${rt.bytes} B / ${rt.chunks} chunks (${sha?.slice(0, 8)})`
  );
  process.exit(0);
}

const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : null;
const failures = [];
if (!base)
  failures.push(
    `no baseline (${path.relative(APP, BASELINE)}): run with --write-baseline on the merge base's build`
  );
const rows = [];
for (const [route, v] of Object.entries(now).sort()) {
  const was = base?.routes?.[route];
  const allow = Object.prototype.hasOwnProperty.call(ALLOW, route) ? ALLOW[route] : 0;
  const delta = was == null ? null : v.bytes - was;
  let ok;
  if (was == null) ok = allow === null;
  else if (allow === null) ok = true;
  else ok = Math.abs(delta) <= ROUTE_SLACK || (delta > 0 && delta <= allow + ROUTE_SLACK);
  if (!ok)
    failures.push(
      `${route}: first-load JS ${was == null ? 'new route' : `${was} -> ${v.bytes} B gzip (${delta > 0 ? '+' : ''}${delta})`}`
    );
  rows.push({ route, bytes: v.bytes, baseline: was ?? null, delta, ok });
}
for (const route of Object.keys(base?.routes ?? {}))
  if (!now[route])
    rows.push({
      route,
      bytes: null,
      baseline: base.routes[route],
      delta: null,
      ok: true,
      gone: true,
    });

const rtBase = base?.runtime ?? null;
const rtNew = rtBase ? Math.max(0, rt.chunks - rtBase.chunks) : 0;
const rtDelta = rtBase ? rt.bytes - rtBase.bytes : null;
if (base && !rtBase) failures.push('the baseline has no webpack runtime entry: re-baseline');
if (rtBase && rtDelta > rtNew * RUNTIME_PER_CHUNK)
  failures.push(
    `webpack runtime: ${rtBase.bytes} -> ${rt.bytes} B gzip (+${rtDelta}) for ${rtNew} more lazy chunks: over ${RUNTIME_PER_CHUNK} B a chunk`
  );

const loaded = new Set(now[SKIN_PAGE]?.files ?? []);
const skin = skinChunks(readJson('react-loadable-manifest.json', {}), loaded);
const skinGz = skin.reduce((s, c) => s + c.gzip, 0);
if (skinGz > VANTA_BUDGET)
  failures.push(`the 3D skin loads ${skinGz} B gzip, over ${VANTA_BUDGET}`);
for (const [route, v] of Object.entries(now)) {
  // three.js / three-vrm stay lazy everywhere; the composer page (/skin) is the skin: its slot loads with it
  const up = skin.filter((c) => v.files.includes(c.file) && (c.three || route !== '/skin/page'));
  if (up.length)
    failures.push(
      `${route}: loads the skin's chunk(s) up front: ${up.map((c) => c.file).join(', ')}`
    );
}
const art = artFiles();
for (const a of art) failures.push(`avatar art in the repo/build: ${a}`);

if (opt('--json')) {
  console.log(
    JSON.stringify(
      {
        routes: rows,
        runtime: { ...rt, baseline: rtBase },
        skin: { chunks: skin, gzip: skinGz, budget: VANTA_BUDGET },
        art,
        failures,
      },
      null,
      1
    )
  );
} else {
  for (const r of rows) {
    const d = r.gone
      ? 'gone'
      : r.delta == null
        ? 'new'
        : r.delta === 0
          ? '='
          : `${r.delta > 0 ? '+' : ''}${r.delta}`;
    console.log(
      `${r.ok ? 'ok  ' : 'FAIL'} ${String(r.bytes ?? '-').padStart(7)} B  ${d.padStart(6)}  ${r.route}`
    );
  }
  console.log(
    `webpack runtime: ${rtBase ? `${rtBase.bytes} -> ` : ''}${rt.bytes} B gzip${rtBase ? ` (${rtDelta >= 0 ? '+' : ''}${rtDelta}; ${rtNew} more lazy chunks in its map, allowed +${rtNew * RUNTIME_PER_CHUNK})` : ''}`
  );
  console.log(
    `3D skin (lazy): ${skin.length} files, ${(skinGz / 1024).toFixed(1)} KB gzip of ${VANTA_BUDGET / 1024} KB`
  );
  for (const c of [...skin].sort((a, b) => b.gzip - a.gzip))
    console.log(`    ${(c.gzip / 1024).toFixed(1).padStart(6)} KB  ${c.file}`);
  console.log(`art guard: ${art.length ? art.join(', ') : 'clean'}`);
  console.log(failures.length ? `\nFAILED:\n  ${failures.join('\n  ')}` : '\nbundle check: green');
}
process.exit(failures.length ? 1 : 0);
