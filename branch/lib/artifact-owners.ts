/** Whose artifact is it (R1227-33). This box's folder also holds copies of other roots' pages (a lab's page is put in
 *  both, so its link opens while the lab is off). The brain knows every root's list and says which files here are
 *  another root's (`GET /artifacts/copies`, root/src/artifact_owners.rs): this root's list leaves them out, their
 *  links still open. Every row says its root. */
import { type ArtifactEntry, listArtifacts } from '@/lib/artifacts';
import { ocFetch } from '@/lib/oc';

export type Here = { root: string; label: string; copies: Record<string, string> };
export type OwnArtifact = ArtifactEntry & { root?: string; label?: string };

const FRESH_MS = 4_000;
// the brain asks the other roots before it answers about a new file (2.5 s at most)
const WAIT_MS = 5_000;
let known: { here: Here; at: number } | null = null;
let asking: Promise<Here | null> | null = null;

/** the brain's answer, kept a few seconds; when it does not answer, its last one (null: never one) */
export async function here(): Promise<Here | null> {
  if (known && Date.now() - known.at < FRESH_MS) return known.here;
  asking ??= ocFetch('/artifacts/copies', { signal: AbortSignal.timeout(WAIT_MS) })
    .then((d: Partial<Here> | null) => {
      if (!d || typeof d.root !== 'string' || !d.copies) return known?.here ?? null;
      known = {
        here: { root: d.root, label: d.label || d.root, copies: d.copies },
        at: Date.now(),
      };
      return known.here;
    })
    .catch(() => known?.here ?? null)
    .finally(() => {
      asking = null;
    });
  return asking;
}

/** this root's rows: without the copies, each with its root's name. The app's own films are never a copy. */
export function ownRows(list: ArtifactEntry[], h: Here | null): OwnArtifact[] {
  if (!h) return list;
  return list
    .filter((a) => a.source === 'builtin' || !Object.hasOwn(h.copies, a.name))
    .map((a) => ({ ...a, root: h.root, label: h.label }));
}

/** what the home root's list shows */
export async function ownArtifacts(): Promise<OwnArtifact[]> {
  const [list, h] = await Promise.all([listArtifacts(), here()]);
  return ownRows(list, h);
}
