/** A pack's manifest, read once per pack hash (the bytes never change) through the host's verified route. Client only. */
import { type Manifest, parseManifest } from '@/lib/skin/pack';

const manifests = new Map<string, Manifest | 'bad'>();

export async function manifestOf(sha: string): Promise<Manifest | null> {
  const hit = manifests.get(sha);
  if (hit) return hit === 'bad' ? null : hit;
  try {
    const r = await fetch(`/api/skin/${sha}/skin.json`, { signal: AbortSignal.timeout(15_000) });
    const m = r.ok ? parseManifest(await r.text()) : null;
    if (m) manifests.set(sha, m);
    else if (r.status === 409 || r.ok) manifests.set(sha, 'bad'); // the host refused the pack or it is no manifest
    return m;
  } catch {
    return null; // not cached: the next poll tries again
  }
}
