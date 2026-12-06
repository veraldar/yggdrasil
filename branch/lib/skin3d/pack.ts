/** A skin pack: the private data a skin is made of (a VRM model, clips, posters, 2D fallback loops)
 *  installed into the root's file store (`data/files/blobs/<sha256>`) and named by a manifest that is
 *  itself a blob; the root's `skin` setting holds `{id, pack: <sha256 of the manifest>}`. Every file
 *  is served under its hash (`/api/file/<hash>`, immutable) and cached by the service worker
 *  (`?cache=skin`). Nothing of a pack is ever in this repo. Pure apart from fetch/localStorage/caches. */
import { EMOS, type Emo } from '../mood-tags';
import type { Leads } from './router';
import { EXTRA_FACES, SKIN_STATES, type SkinState } from './types';

export type PackFile = { hash: string; bytes: number; mime: string };
export type PackClips = PackFile & {
  /** 'json': `{clips: {<name>: three AnimationClip JSON}}` (tracks on humanoid bones / `expression:<name>`) */
  kind: 'json';
  /** `loop:<state>`, `enter:<state>`, `exit:<state>`, `<a>><b>` → clip name in the file */
  names?: Record<string, string>;
  /** clip name → seconds */
  durations?: Record<string, number>;
  /** loop clip name → its last movie key (seconds), and `a>b` → [its join in A, its join in B]: the
   *  router starts a clip where A's loop is (lib/skin3d/router.ts); absent = start at once */
  keys?: Record<string, number>;
  joins?: Record<string, [number | number[], number]>;
  /** the motion's join keys + lead-ins (router.ts `Leads`): a route waits for the nearest join key and
   *  plays the lead-in from it to its start key */
  leads?: Leads;
};
export type PackManifest = {
  format: 1;
  skin: string;
  version: string;
  model: PackFile;
  clips?: PackClips;
  /** still pictures painted first, one per state (≤ 60 KB WebP each) */
  posters: Partial<Record<SkinState, PackFile>>;
  /** the 2D look when 3D cannot run (animated WebP loops), one per state */
  fallback2d?: Partial<Record<SkinState, PackFile>>;
  /** tag → VRM expression weights (the face cells live in the model); empty = derived from the face
   *  that is on (tagTable), so a pack with face parts follows the face */
  expressions: Partial<Record<Emo, Record<string, number>>>;
  /** the drawn views of the head and hair (view-dependent texturing, lib/skin3d/views.ts): the
   *  bundle (matrices, atlas rects, materials) and its atlas image */
  views?: { bundle: PackFile; atlas: PackFile };
  /** the face films (expressions as the 2D's films on the face plate, lib/skin3d/faces.ts): the bundle
   *  (grids, fps, uv matrices) and one frame strip per face, loaded when that face first shows */
  face_films?: { bundle: PackFile; strips: Record<string, PackFile> };
  /** swappable parts (plan rev 2 §7; lib/skin3d/parts.ts): heads and hairs (glTF on the body model's
   *  bones by humanoid bone name) and faces — face-films bundles (on the head's plate) or rigged face
   *  parts (a VRM with its own expressions, plan rev 3) — by id; the defaults a user who picked nothing
   *  gets (hair null = none) */
  parts?: PackParts;
  /** the expression the loudness mouth drives (default `aa`) */
  mouth?: string;
  /** how the phone frames her */
  view?: {
    fov?: number;
    margin?: number;
    look?: 'camera' | null;
    pose?: 'rest' | 'apose' | { apose_deg: number };
  };
};
export type PackFaceFilms = { bundle: PackFile; strips: Record<string, PackFile> };
/** a rigged face part: a glTF / VRM with its own expressions, and its lazy extras (the faces beyond the
 *  celled ones as films on the rig, fetched when each first shows: face.<id>.extras.json) */
export type PackFaceRig = PackFile & { extras?: PackFaceFilms };
/** a face part: films on the head's plate, or a rigged face */
export type PackFace = PackFaceFilms | PackFaceRig;
export const isFaceRig = (f: PackFace | null | undefined): f is PackFaceRig => !!f && 'hash' in f;
export type PackParts = {
  head?: Record<string, PackFile>;
  hair?: Record<string, PackFile>;
  face?: Record<string, PackFace>;
  defaults?: { head?: string | null; hair?: string | null; face?: string | null };
};
/** the user's pick (the root setting `skinParts`): a part id per slot, null = none; unset = default */
export type SkinParts = { head?: string | null; hair?: string | null; face?: string | null };
export type SkinPointer = { id: string; pack: string };

export const HASH_RE = /^[a-f0-9]{64}$/;
export const SKIN_CACHE = 'ygg-skin-v1';
const LS_KEY = 'oz-skin-pack';
/** sanity caps the app enforces (the plan's budgets are enforced when a pack is built and installed) */
export const CAPS = {
  model: 32 << 20,
  clips: 8 << 20,
  poster: 1 << 20,
  fallback: 8 << 20,
  viewsBundle: 256 << 10,
  viewsAtlas: 8 << 20,
  filmsBundle: 256 << 10,
  filmStrip: 4 << 20,
  part: 8 << 20,
} as const;

const isObj = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);

function checkFile(
  f: unknown,
  where: string,
  cap: number,
  errors: string[],
  mime?: RegExp
): f is PackFile {
  if (!isObj(f)) return (errors.push(`${where}: missing`), false);
  if (typeof f.hash !== 'string' || !HASH_RE.test(f.hash))
    return (errors.push(`${where}.hash: not a sha256`), false);
  if (typeof f.bytes !== 'number' || !(f.bytes > 0))
    return (errors.push(`${where}.bytes: not a size`), false);
  if (f.bytes > cap) return (errors.push(`${where}: ${f.bytes} bytes is over ${cap}`), false);
  if (typeof f.mime !== 'string' || (mime && !mime.test(f.mime)))
    return (errors.push(`${where}.mime: ${String(f.mime)}`), false);
  return true;
}

/** Checks a manifest's shape; unknown states/emotions are errors, so a typo never fails silently. */
export function validatePack(x: unknown): { pack: PackManifest | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(x)) return { pack: null, errors: ['not an object'] };
  if (x.format !== 1) errors.push(`format: ${String(x.format)} (this app reads 1)`);
  if (typeof x.skin !== 'string' || !/^[a-z0-9-]{1,32}$/.test(x.skin))
    errors.push('skin: a-z 0-9 -');
  if (typeof x.version !== 'string') errors.push('version: missing');
  checkFile(x.model, 'model', CAPS.model, errors, /^model\/gltf-binary$/);
  if (x.clips !== undefined) {
    if (checkFile(x.clips, 'clips', CAPS.clips, errors) && (x.clips as PackClips).kind !== 'json')
      errors.push('clips.kind: json');
    const c = x.clips as PackClips;
    const secs = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
    if (c.keys !== undefined && (!isObj(c.keys) || !Object.values(c.keys).every(secs)))
      errors.push('clips.keys: {clip: seconds}');
    if (
      c.joins !== undefined &&
      (!isObj(c.joins) ||
        !Object.entries(c.joins).every(
          ([k, v]) =>
            /^\w+>\w+$/.test(k) &&
            Array.isArray(v) &&
            v.length === 2 &&
            secs(v[1]) &&
            (secs(v[0]) || (Array.isArray(v[0]) && v[0].length > 0 && v[0].every(secs)))
        ))
    )
      errors.push('clips.joins: {"a>b": [seconds, seconds]}');
    if (c.leads !== undefined) {
      const L = c.leads as Leads;
      const leadMap = (m: unknown) =>
        isObj(m) &&
        Object.entries(m).every(
          ([k, v]) => /^\d+\.\d{3}>\d+\.\d{3}$/.test(k) && typeof v === 'string'
        );
      const ok =
        isObj(L) &&
        (L.loops === undefined ||
          (isObj(L.loops) &&
            Object.values(L.loops).every(
              (l) => isObj(l) && Array.isArray(l.joins) && l.joins.every(secs) && leadMap(l.lead)
            ))) &&
        (L.once === undefined ||
          (isObj(L.once) &&
            Object.values(L.once).every((o) => isObj(o) && secs(o.held) && leadMap(o.lead)))) &&
        (L.routes === undefined ||
          (isObj(L.routes) &&
            Object.values(L.routes).every(
              (r) => Array.isArray(r) && r.length === 2 && secs(r[0]) && secs(r[1])
            )));
      if (!ok) errors.push('clips.leads: {loops: {joins, lead}, once: {held, lead}, routes}');
    }
  }
  for (const [key, cap] of [
    ['posters', CAPS.poster],
    ['fallback2d', CAPS.fallback],
  ] as const) {
    const m = x[key];
    if (m === undefined && key === 'fallback2d') continue;
    if (!isObj(m)) {
      errors.push(`${key}: missing`);
      continue;
    }
    for (const [s, f] of Object.entries(m)) {
      if (!(SKIN_STATES as readonly string[]).includes(s)) errors.push(`${key}.${s}: not a state`);
      else checkFile(f, `${key}.${s}`, cap, errors, /^image\//);
    }
  }
  if (x.views !== undefined) {
    if (!isObj(x.views)) errors.push('views: {bundle, atlas}');
    else {
      checkFile(x.views.bundle, 'views.bundle', CAPS.viewsBundle, errors, /^application\/json$/);
      checkFile(x.views.atlas, 'views.atlas', CAPS.viewsAtlas, errors, /^image\//);
    }
  }
  if (x.face_films !== undefined) {
    if (!isObj(x.face_films) || !isObj(x.face_films.strips))
      errors.push('face_films: {bundle, strips: {face: file}}');
    else {
      checkFile(
        x.face_films.bundle,
        'face_films.bundle',
        CAPS.filmsBundle,
        errors,
        /^application\/json$/
      );
      for (const [f, file] of Object.entries(x.face_films.strips))
        if (!/^[a-z][a-z0-9_]*$/.test(f)) errors.push(`face_films.strips.${f}: a face name`);
        else checkFile(file, `face_films.strips.${f}`, CAPS.filmStrip, errors, /^image\//);
    }
  }
  if (x.parts !== undefined) {
    const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
    if (!isObj(x.parts)) errors.push('parts: {head?, hair?, face?, defaults?}');
    else {
      const parts = x.parts;
      for (const slot of ['head', 'hair'] as const) {
        const m = parts[slot];
        if (m === undefined) continue;
        if (!isObj(m)) errors.push(`parts.${slot}: {id: file}`);
        else
          for (const [id, f] of Object.entries(m))
            if (!ID.test(id)) errors.push(`parts.${slot}.${id}: a part id`);
            else checkFile(f, `parts.${slot}.${id}`, CAPS.part, errors, /^model\/gltf-binary$/);
      }
      if (parts.face !== undefined) {
        if (!isObj(parts.face)) errors.push('parts.face: {id: {bundle, strips} | file}');
        else
          for (const [id, ff] of Object.entries(parts.face)) {
            if (ID.test(id) && isObj(ff) && 'hash' in ff) {
              checkFile(ff, `parts.face.${id}`, CAPS.part, errors, /^model\/gltf-binary$/);
              const ex = ff.extras;
              if (ex !== undefined) {
                if (!isObj(ex) || !isObj(ex.strips)) {
                  errors.push(`parts.face.${id}.extras: {bundle, strips}`);
                  continue;
                }
                checkFile(
                  ex.bundle,
                  `parts.face.${id}.extras.bundle`,
                  CAPS.filmsBundle,
                  errors,
                  /^application\/json$/
                );
                for (const [f, file] of Object.entries(ex.strips))
                  checkFile(
                    file,
                    `parts.face.${id}.extras.strips.${f}`,
                    CAPS.filmStrip,
                    errors,
                    /^image\//
                  );
              }
              continue;
            }
            if (!ID.test(id) || !isObj(ff) || !isObj(ff.strips)) {
              errors.push(`parts.face.${id}: {bundle, strips} | a glTF file`);
              continue;
            }
            checkFile(
              ff.bundle,
              `parts.face.${id}.bundle`,
              CAPS.filmsBundle,
              errors,
              /^application\/json$/
            );
            for (const [f, file] of Object.entries(ff.strips))
              checkFile(file, `parts.face.${id}.strips.${f}`, CAPS.filmStrip, errors, /^image\//);
          }
      }
      if (parts.defaults !== undefined) {
        if (!isObj(parts.defaults)) errors.push('parts.defaults: {head?, hair?, face?}');
        else
          for (const [slot, id] of Object.entries(parts.defaults)) {
            const m = (parts as Record<string, unknown>)[slot];
            if (!['head', 'hair', 'face'].includes(slot))
              errors.push(`parts.defaults.${slot}: a slot`);
            else if (id !== null && !(isObj(m) && typeof id === 'string' && id in m))
              errors.push(
                `parts.defaults.${slot}: ${String(id)} is not one of the pack's ${slot} parts`
              );
          }
      }
    }
  }
  if (!isObj(x.expressions)) errors.push('expressions: missing');
  else
    for (const [e, w] of Object.entries(x.expressions)) {
      if (!(EMOS as readonly string[]).includes(e))
        errors.push(`expressions.${e}: not one of the 7 tags`);
      else if (!isObj(w) || Object.values(w).some((v) => typeof v !== 'number' || v < 0 || v > 1))
        errors.push(`expressions.${e}: {name: 0..1}`);
    }
  return { pack: errors.length ? null : (x as PackManifest), errors };
}

/** The URL of a pack file: the immutable hash route, marked for the service worker's skin cache. */
export const packUrl = (f: Pick<PackFile, 'hash' | 'mime'>) =>
  `/api/file/${f.hash}?mime=${encodeURIComponent(f.mime)}&cache=skin`;

export function posterFor(pack: PackManifest, state: SkinState): PackFile | null {
  return pack.posters[state] ?? pack.posters.idle ?? Object.values(pack.posters)[0] ?? null;
}

export function fallbackFor(pack: PackManifest, state: SkinState): PackFile | null {
  const f = pack.fallback2d;
  return f ? (f[state] ?? f.idle ?? Object.values(f)[0] ?? null) : null;
}

/** Every hash a pack uses (to keep in the SW cache; the rest is pruned). */
export function packHashes(pack: PackManifest, manifestHash: string): Set<string> {
  const out = new Set([manifestHash, pack.model.hash]);
  if (pack.clips) out.add(pack.clips.hash);
  if (pack.views) out.add(pack.views.bundle.hash).add(pack.views.atlas.hash);
  if (pack.face_films) {
    out.add(pack.face_films.bundle.hash);
    for (const f of Object.values(pack.face_films.strips)) out.add(f.hash);
  }
  for (const m of [pack.posters, pack.fallback2d ?? {}])
    for (const f of Object.values(m)) if (f) out.add(f.hash);
  for (const f of Object.values(pack.parts?.head ?? {})) out.add(f.hash);
  for (const f of Object.values(pack.parts?.hair ?? {})) out.add(f.hash);
  for (const ff of Object.values(pack.parts?.face ?? {})) {
    if (isFaceRig(ff)) {
      out.add(ff.hash);
      if (ff.extras) {
        out.add(ff.extras.bundle.hash);
        for (const f of Object.values(ff.extras.strips)) out.add(f.hash);
      }
      continue;
    }
    out.add(ff.bundle.hash);
    for (const f of Object.values(ff.strips)) out.add(f.hash);
  }
  return out;
}

/** The parts to wear: the user's pick (an id the pack lacks → the default), else the pack's default.
 *  head / hair → a glTF file or null; face → `rig` (a rigged face part) and `file` the films to play
 *  `on` it (its extras), or no rig and `file` the plate's films (a face-films part, else the pack's own
 *  face_films). */
export function resolveParts(pack: PackManifest, pick?: SkinParts | null) {
  const P = pack.parts ?? {};
  const choose = <T>(slot: 'head' | 'hair' | 'face', m: Record<string, T> | undefined) => {
    const want = pick && slot in pick ? pick[slot] : undefined;
    // hair null = none; face null = the head's own face (its plate, the pack's face films)
    if (want === null && (slot === 'hair' || slot === 'face')) return { id: null, file: null };
    if (typeof want === 'string' && m && want in m) return { id: want, file: m[want] };
    const d = P.defaults?.[slot];
    if (typeof d === 'string' && m && d in m) return { id: d, file: m[d] };
    return { id: null, file: null };
  };
  const head = choose('head', P.head);
  const hair = choose('hair', P.hair);
  const face = choose('face', P.face);
  const ff = face.file;
  return {
    head,
    hair,
    face: isFaceRig(ff)
      ? { id: face.id, file: ff.extras ?? null, rig: ff as PackFile, on: 'rig' as const }
      : ff
        ? { id: face.id, file: ff, rig: null, on: 'plate' as const }
        : { id: null, file: pack.face_films ?? null, rig: null, on: 'plate' as const },
  };
}

/** the 2D's tag → drawn face (vanta tools/pack_expr.py): focused is the "Serious / Determined" face
 *  (`determined` on the face part, `serious` on older models), the tag determined the smug face */
export const TAG_FACES: Record<Emo, string[]> = {
  calm: ['neutral'],
  curious: ['skeptical'],
  focused: ['serious', 'determined'],
  determined: ['smug'],
  frustrated: ['angry'],
  proud: ['pride'],
  happy: ['happy'],
};
/** with only VRM presets: a blend that reads as the tag */
export const TAG_PRESETS: Record<Emo, Record<string, number>> = {
  calm: { neutral: 1 },
  curious: { surprised: 0.5 },
  focused: { angry: 0.25 },
  determined: { happy: 0.3, angry: 0.3 },
  frustrated: { angry: 1 },
  proud: { happy: 0.5, relaxed: 0.5 },
  happy: { happy: 1 },
};

/** The tag table for the face that is on: the pack's own when it gives one; else from the names the
 *  face has — the 7 tags by name when it has all of them, else per tag the 2D's drawn face, else the
 *  presets' blend. A face swap changes the names, so the [mood] tags drive whichever face is on. */
export function tagTable(
  pack: Pick<PackManifest, 'expressions'>,
  has: (name: string) => boolean
): Partial<Record<Emo, Record<string, number>>> {
  if (Object.keys(pack.expressions ?? {}).length) return pack.expressions;
  if (EMOS.every((t) => has(t))) return Object.fromEntries(EMOS.map((t) => [t, { [t]: 1 }]));
  const out: Partial<Record<Emo, Record<string, number>>> = {};
  for (const t of EMOS) {
    const f = TAG_FACES[t].find(has);
    out[t] = f
      ? { [f]: 1 }
      : Object.fromEntries(Object.entries(TAG_PRESETS[t]).filter(([n]) => has(n)));
  }
  return out;
}

/** Emotion weights (the mood queue's, summing to 1) → VRM expression weights via the pack's table.
 *  Every expression the table names is set (0 when unused), so a fading face never sticks. `faces`:
 *  a chain's drawn faces by expression name (the scheduler gives Σ emotions + Σ faces = 1); a face
 *  the model does not have shows the base face for its share. */
export function faceWeights(
  pack: PackManifest,
  emo: Partial<Record<Emo, number>>,
  known?: (name: string) => boolean,
  faces?: Partial<Record<string, number>>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const table of Object.values(pack.expressions))
    for (const n of Object.keys(table ?? {})) if (!known || known(n)) out[n] = 0;
  // the drawn faces the model has are set too (0 when not shown), so a chain's face never sticks
  if (known) for (const n of EXTRA_FACES) if (known(n)) out[n] = 0;
  for (const [e, w] of Object.entries(emo)) {
    if (!w) continue;
    for (const [n, v] of Object.entries(pack.expressions[e as Emo] ?? {}))
      if (n in out) out[n] = Math.min(1, out[n] + w * v);
  }
  for (const [n, w] of Object.entries(faces ?? {}))
    if ((w ?? 0) > 0 && (!known || known(n))) out[n] = Math.min(1, (out[n] ?? 0) + (w ?? 0));
  return out;
}

// ---- the pointer + manifest, cached so the poster paints before any round trip ----

/** the cached pointer + manifest, and the user's pick of parts with them: a warm visit starts the 3D on the
 *  parts the user wears, not the pack's defaults (which it would swap away a moment later) */
export function readCachedSkin(): {
  pointer: SkinPointer;
  pack: PackManifest;
  parts?: SkinParts;
} | null {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null;
    if (!raw) return null;
    const v = JSON.parse(raw) as { pointer?: SkinPointer; pack?: unknown; parts?: unknown };
    const { pack } = validatePack(v.pack);
    if (!pack || !v.pointer || !HASH_RE.test(v.pointer.pack)) return null;
    return { pointer: v.pointer, pack, parts: isObj(v.parts) ? (v.parts as SkinParts) : {} };
  } catch {
    return null;
  }
}

function writeCachedSkin(
  v: { pointer: SkinPointer; pack: PackManifest; parts?: SkinParts } | null
) {
  try {
    if (v) localStorage.setItem(LS_KEY, JSON.stringify(v));
    else localStorage.removeItem(LS_KEY);
  } catch {
    /* private mode */
  }
}

export type SkinLookup = {
  pointer: SkinPointer | null;
  pack: PackManifest | null;
  /** the user's pick of parts (the root setting `skinParts`) */
  parts?: SkinParts;
  error?: string;
};

/** The skin this app wears: the home root's setting (`GET /api/skin`) and its manifest. No skin → nulls
 *  (and the cache is cleared): the app looks exactly as without skins. */
export async function fetchSkin(signal?: AbortSignal): Promise<SkinLookup> {
  const r = await fetch('/api/skin', { cache: 'no-store', signal });
  if (!r.ok) return { pointer: null, pack: null, error: `skin ${r.status}` };
  const d = (await r.json().catch(() => null)) as {
    skin?: SkinPointer | null;
    parts?: SkinParts | null;
  } | null;
  const ptr = d?.skin;
  const parts = isObj(d?.parts) ? (d.parts as SkinParts) : {};
  if (!ptr || typeof ptr.pack !== 'string' || !HASH_RE.test(ptr.pack)) {
    writeCachedSkin(null);
    return { pointer: null, pack: null };
  }
  const cached = readCachedSkin();
  if (cached && cached.pointer.pack === ptr.pack) {
    if (JSON.stringify(cached.parts ?? {}) !== JSON.stringify(parts))
      writeCachedSkin({ ...cached, parts });
    return { ...cached, parts };
  }
  const m = await fetch(packUrl({ hash: ptr.pack, mime: 'application/json' }), { signal });
  if (!m.ok) return { pointer: ptr, pack: null, error: `pack manifest ${m.status}` };
  const { pack, errors } = validatePack(await m.json().catch(() => null));
  if (!pack)
    return { pointer: ptr, pack: null, error: `pack manifest: ${errors.slice(0, 3).join('; ')}` };
  const v = { pointer: { id: ptr.id, pack: ptr.pack }, pack };
  writeCachedSkin({ ...v, parts });
  void pruneSkinCache(packHashes(pack, ptr.pack));
  return { ...v, parts };
}

/** Drops cached skin files no longer in the current pack. */
export async function pruneSkinCache(keep: Set<string>): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  try {
    const c = await caches.open(SKIN_CACHE);
    let n = 0;
    for (const req of await c.keys()) {
      const m = /\/api\/file\/([a-f0-9]{64})/.exec(req.url);
      if (!m || !keep.has(m[1])) n += (await c.delete(req)) ? 1 : 0;
    }
    return n;
  } catch {
    return 0;
  }
}
