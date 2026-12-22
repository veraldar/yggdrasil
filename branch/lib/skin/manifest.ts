/** A pack's manifest, read once per pack hash (the bytes never change) through the host's verified route. Client only. */
import { type Manifest, parseManifest } from '@/lib/skin/pack';

const manifests = new Map<string, Manifest | 'bad'>();

/** The root list's tiles are painted from what this phone saw of each pack before (addendum 14, R): a pack's bytes never change
 *  under its hash, so its manifest text and its theme files are kept on the device (a few small strings) and a tile wears its
 *  root's set and colours on its first frame, not after the fetch. The fetch still runs and refreshes what is kept. */
const KEPT = 'oz-tile-cache';
const KEEP_MAX = 16;
type Kept = { m: Record<string, string>; t: Record<string, string>; order: string[] };
let kept: Kept | null = null;
function keptNow(): Kept {
  if (kept) return kept;
  kept = { m: {}, t: {}, order: [] };
  try {
    const v = JSON.parse(localStorage.getItem(KEPT) || 'null') as Partial<Kept> | null;
    if (v && typeof v === 'object' && v.m && v.t && Array.isArray(v.order)) {
      kept = { m: v.m, t: v.t, order: v.order.filter((x) => typeof x === 'string') };
    }
  } catch {
    /* no storage or a broken entry: nothing kept */
  }
  return kept;
}
function keep(kind: 'm' | 't', key: string, text: string) {
  const k = keptNow();
  if (k[kind][key] === text) return;
  k[kind][key] = text;
  k.order = [`${kind}:${key}`, ...k.order.filter((x) => x !== `${kind}:${key}`)];
  for (const old of k.order.splice(KEEP_MAX * 2)) {
    const [kd, ...rest] = old.split(':');
    delete k[kd === 'm' ? 'm' : 't'][rest.join(':')];
  }
  try {
    localStorage.setItem(KEPT, JSON.stringify(k));
  } catch {
    /* quota: skip */
  }
}

/** a pack's manifest as this device last saw it (sync; null: never seen) */
export function peekManifest(sha: string): Manifest | null {
  const hit = manifests.get(sha);
  if (hit) return hit === 'bad' ? null : hit;
  const text = keptNow().m[sha];
  const m = text ? parseManifest(text) : null;
  if (m) manifests.set(sha, m);
  return m;
}
/** a theme file's text as this device last saw it (sync) */
export const peekThemeText = (key: string): string | null => keptNow().t[key] ?? null;
export const keepThemeText = (key: string, text: string) => keep('t', key, text);

export async function manifestOf(sha: string): Promise<Manifest | null> {
  const hit = manifests.get(sha);
  if (hit) return hit === 'bad' ? null : hit;
  try {
    const r = await fetch(`/api/skin/${sha}/skin.json`, { signal: AbortSignal.timeout(15_000) });
    const text = r.ok ? await r.text() : '';
    const m = r.ok ? parseManifest(text) : null;
    if (m) {
      manifests.set(sha, m);
      keep('m', sha, text);
    } else if (r.status === 409 || r.ok) manifests.set(sha, 'bad'); // the host refused the pack or it is no manifest
    return m;
  } catch {
    return null; // not cached: the next poll tries again
  }
}
