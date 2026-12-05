#!/usr/bin/env node
// Installs a skin pack into a root's file store and makes it the root's skin. Generic: the pack (a VRM,
// clips, posters, 2D loops — the owner's art) lives in its own private repo and never enters this one.
//
//   node scripts/skin-pack.mjs install <pack.src.json> [--brain http://127.0.0.1:4101] [--dry-run] [--over-budget]
//   node scripts/skin-pack.mjs status [--brain …]        # the root's current skin
//   node scripts/skin-pack.mjs off [--brain …]           # takes the skin off (the app as without skins)
//
// pack.src.json (paths relative to it):
//   { "skin": "vanta3d", "version": "2026-12-05.1", "model": "vanta.vrm",
//     "clips": { "file": "clips.json", "names": { "loop:idle": "idle", "enter:work": "…" }, "durations": { … } },
//     "posters": { "idle": "poster-idle.webp", … }, "fallback2d": { "idle": "loop-idle.webp", … },
//     "expressions": { "calm": { "neutral": 1 }, … }, "mouth": "aa", "view": { "pose": { "apose_deg": 70 } },
//     "views": { "bundle": "views.bundle.json", "atlas": "views.atlas.webp" },   ← the drawn views (optional)
//     "face_films": { "bundle": "face-films.bundle.json", "strips": { "happy": "face-film-happy.webp", … } },
//     "parts": { "head": { "a": "head.a.glb" }, "hair": { "ponytail-r4": "hair.ponytail-r4.glb" },
//                "face": { "<id>": { "bundle": …, "strips": { … } }, "<id>": "face.<id>.vrm" },
//                (a rigged face's lazy extras: face.<id>.extras.json next to it, found by name)
//                "defaults": { "head": "a", "hair": null } } }   (a face: films, or a rigged face part file)
// Every file goes up through the brain's piece upload (POST /file/upload, PUT pieces ≤ 1 MiB) into
// data/files/blobs/<sha256>; the manifest (pack.json, the hashes) goes up the same way; then
// PUT /root/skin {id, pack: <manifest sha256>} — loopback only, so run it on the root's own computer.
// Budgets (plan §4): model ≤ 2.5 MB, clips ≤ 400 KB, each poster ≤ 60 KB; --over-budget for test packs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
await import(path.join(HERE, '..', 'lib', 'skin3d', '_hooks.mjs'));
const { validatePack } = await import(path.join(HERE, '..', 'lib', 'skin3d', 'pack.ts'));

export const BUDGET = {
  model: 2.5 * 1024 * 1024,
  clips: 400 * 1024,
  poster: 60 * 1024,
  viewsBundle: 64 * 1024,
  viewsAtlas: 1.5 * 1024 * 1024,
  filmsBundle: 64 * 1024,
  filmStrip: 600 * 1024,
  part: 1.5 * 1024 * 1024,
};
const MIME = {
  '.vrm': 'model/gltf-binary',
  '.glb': 'model/gltf-binary',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
};

function args(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--brain') a.brain = argv[++i];
    else if (k === '--dry-run') a.dry = true;
    else if (k === '--over-budget') a.over = true;
    else a._.push(k);
  }
  a.brain ||= process.env.SKIN_BRAIN || process.env.OPENCODE_URL || 'http://127.0.0.1:4101';
  return a;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The manifest and the files behind it, from a pack description (no network). */
export function planPack(srcFile, { over = false } = {}) {
  const dir = path.dirname(path.resolve(srcFile));
  const src = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
  const files = new Map(); // hash -> {path, name, mime, bytes}
  const problems = [];
  const add = (rel, where, budget) => {
    const p = path.resolve(dir, rel);
    if (!fs.existsSync(p)) throw new Error(`${where}: no file ${p}`);
    const buf = fs.readFileSync(p);
    const mime = MIME[path.extname(p).toLowerCase()];
    if (!mime) throw new Error(`${where}: unknown file type ${p}`);
    if (budget && buf.length > budget)
      problems.push(`${where}: ${buf.length} bytes is over the budget ${Math.round(budget)}`);
    const hash = sha256(buf);
    files.set(hash, { path: p, name: path.basename(p), mime, bytes: buf.length });
    return { hash, bytes: buf.length, mime };
  };
  const manifest = {
    format: 1,
    skin: src.skin,
    version: src.version,
    model: add(src.model, 'model', BUDGET.model),
    posters: {},
    expressions: src.expressions ?? {},
  };
  if (src.clips) {
    const f = add(src.clips.file, 'clips', BUDGET.clips);
    manifest.clips = {
      ...f,
      kind: 'json',
      ...(src.clips.names ? { names: src.clips.names } : {}),
      ...(src.clips.durations ? { durations: src.clips.durations } : {}),
      // the router's join keys (lib/skin3d/router.ts): loops' last movie keys, transfers' joins
      ...(src.clips.keys ? { keys: src.clips.keys } : {}),
      ...(src.clips.joins ? { joins: src.clips.joins } : {}),
    };
  }
  for (const [s, rel] of Object.entries(src.posters ?? {}))
    manifest.posters[s] = add(rel, `posters.${s}`, BUDGET.poster);
  if (src.views) {
    // the drawn views (view-dependent texturing): the bundle (matrices, atlas rects) and its atlas image
    manifest.views = {
      bundle: add(src.views.bundle, 'views.bundle', BUDGET.viewsBundle),
      atlas: add(src.views.atlas, 'views.atlas', BUDGET.viewsAtlas),
    };
  }
  if (src.face_films) {
    // the face films: the bundle (grids, fps, uv matrices) and one frame strip per face
    manifest.face_films = {
      bundle: add(src.face_films.bundle, 'face_films.bundle', BUDGET.filmsBundle),
      strips: Object.fromEntries(
        Object.entries(src.face_films.strips).map(([f, rel]) => [
          f,
          add(rel, `face_films.strips.${f}`, BUDGET.filmStrip),
        ])
      ),
    };
  }
  // a rigged face part and its lazy extras (face.<id>.extras.json next to it: a face-films bundle, one
  // strip per face, fetched when that face first shows)
  const rigFace = (id, rel) => {
    const f = add(rel, `parts.face.${id}`, BUDGET.part);
    const ex = rel.replace(/\.(vrm|glb)$/i, '.extras.json');
    if (!fs.existsSync(path.resolve(dir, ex))) return f;
    const b = JSON.parse(fs.readFileSync(path.resolve(dir, ex), 'utf8'));
    const exDir = path.dirname(ex);
    return {
      ...f,
      extras: {
        bundle: add(ex, `parts.face.${id}.extras`, BUDGET.filmsBundle),
        strips: Object.fromEntries(
          Object.entries(b.films ?? {}).map(([face, v]) => [
            face,
            add(path.join(exDir, v.strip), `parts.face.${id}.extras.${face}`, BUDGET.filmStrip),
          ])
        ),
      },
    };
  };
  if (src.parts) {
    // swappable parts: heads / hairs (glTF) and faces (face-films bundles or rigged face parts) by id
    const P = src.parts;
    manifest.parts = {};
    for (const slot of ['head', 'hair'])
      if (P[slot])
        manifest.parts[slot] = Object.fromEntries(
          Object.entries(P[slot]).map(([id, rel]) => [
            id,
            add(rel, `parts.${slot}.${id}`, BUDGET.part),
          ])
        );
    if (P.face)
      manifest.parts.face = Object.fromEntries(
        Object.entries(P.face).map(([id, ff]) => [
          id,
          typeof ff === 'string'
            ? rigFace(id, ff)
            : {
                bundle: add(ff.bundle, `parts.face.${id}.bundle`, BUDGET.filmsBundle),
                strips: Object.fromEntries(
                  Object.entries(ff.strips).map(([f, rel]) => [
                    f,
                    add(rel, `parts.face.${id}.strips.${f}`, BUDGET.filmStrip),
                  ])
                ),
              },
        ])
      );
    if (P.defaults) manifest.parts.defaults = P.defaults;
  }
  if (src.fallback2d) {
    manifest.fallback2d = {};
    for (const [s, rel] of Object.entries(src.fallback2d))
      manifest.fallback2d[s] = add(rel, `fallback2d.${s}`, 0);
  }
  if (src.mouth) manifest.mouth = src.mouth;
  if (src.view) manifest.view = src.view;
  const { errors } = validatePack(manifest);
  if (errors.length) throw new Error(`pack manifest: ${errors.join('; ')}`);
  if (problems.length && !over)
    throw new Error(
      `over budget (plan §4) — --over-budget for a test pack:\n  ${problems.join('\n  ')}`
    );
  const body = Buffer.from(JSON.stringify(manifest, null, 1));
  return { manifest, body, manifestHash: sha256(body), files, problems };
}

async function call(brain, method, p, body, type = 'application/json') {
  const r = await fetch(`${brain}${p}`, {
    method,
    headers: body ? { 'content-type': type } : {},
    body: body && type === 'application/json' ? JSON.stringify(body) : body,
  });
  const text = await r.text();
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: r.status, json: j, text };
}

/** One file up through the brain's piece upload; returns the hash the brain computed. */
export async function upload(brain, { name, mime, buf }) {
  const st = await call(brain, 'POST', '/file/upload', { name, size: buf.length, mime });
  if (st.status !== 200) throw new Error(`upload ${name}: ${st.status} ${st.text}`);
  if (st.json.file) return st.json.file.hash;
  const piece = st.json.piece || 1 << 20;
  let have = st.json.have || 0;
  for (let tries = 0; have < buf.length;) {
    const r = await call(
      brain,
      'PUT',
      `/file/upload/${st.json.upload}?offset=${have}`,
      buf.subarray(have, have + piece),
      'application/octet-stream'
    );
    if (r.status === 409 && typeof r.json?.have === 'number') {
      have = r.json.have;
      continue;
    }
    if (r.status !== 200) {
      if (++tries > 3) throw new Error(`upload ${name} at ${have}: ${r.status} ${r.text}`);
      continue;
    }
    if (r.json.file) return r.json.file.hash;
    have = r.json.have;
  }
  throw new Error(`upload ${name}: ended without a file`);
}

export async function install(
  srcFile,
  { brain, dry = false, over = false, log = console.log } = {}
) {
  const plan = planPack(srcFile, { over });
  log(
    `pack ${plan.manifest.skin} ${plan.manifest.version}: ${plan.files.size} files, manifest ${plan.manifestHash}`
  );
  for (const pr of plan.problems) log(`  over budget (allowed): ${pr}`);
  if (dry) return plan;
  for (const [hash, f] of plan.files) {
    const got = await upload(brain, { name: f.name, mime: f.mime, buf: fs.readFileSync(f.path) });
    if (got !== hash) throw new Error(`${f.name}: the brain stored ${got}, expected ${hash}`);
    log(`  ${f.name} ${f.bytes} B -> ${hash.slice(0, 12)}`);
  }
  const mh = await upload(brain, {
    name: `skin-pack-${plan.manifest.skin}.json`,
    mime: 'application/json',
    buf: plan.body,
  });
  if (mh !== plan.manifestHash)
    throw new Error(`manifest: the brain stored ${mh}, expected ${plan.manifestHash}`);
  const set = await call(brain, 'PUT', '/root/skin', {
    id: plan.manifest.skin,
    pack: plan.manifestHash,
  });
  if (set.status !== 200) throw new Error(`PUT /root/skin: ${set.status} ${set.text}`);
  log(`skin on: ${JSON.stringify(set.json.skin)}`);
  return plan;
}

async function main() {
  const a = args(process.argv.slice(2));
  const [cmd, src] = a._;
  if (cmd === 'install' && src) await install(src, { brain: a.brain, dry: a.dry, over: a.over });
  else if (cmd === 'status')
    console.log(JSON.stringify((await call(a.brain, 'GET', '/root/skin')).json));
  else if (cmd === 'off') {
    const r = await call(a.brain, 'PUT', '/root/skin', { skin: null });
    if (r.status !== 200) throw new Error(`${r.status} ${r.text}`);
    console.log('skin off');
  } else {
    console.error(
      'usage: node scripts/skin-pack.mjs install <pack.src.json> [--brain URL] [--dry-run] [--over-budget] | status | off'
    );
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`skin-pack: ${e.message}`);
    process.exit(1);
  });
}
