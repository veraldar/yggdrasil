/** Which root each session lives on, from the brain's own list: `card.root` or `remote.root` (none = this
 *  root), and the root that placed the work here or there (`card.placed_by`). Kept a few seconds; a session
 *  it does not know is looked for once more. Only a branch held to rules asks (lib/branch-limits.ts). */
import { ocFetch } from '@/lib/oc';
import { slugify } from '@/lib/slug';

export type SessionRoots = { root: string | null; by: string | null };
type Info = {
  id: string;
  title?: string;
  card?: { root?: unknown; placed_by?: { root?: unknown } } | null;
  remote?: { root?: unknown } | null;
};

const FRESH_MS = 5_000;
type Known = { at: number; byId: Map<string, SessionRoots>; bySlug: Map<string, SessionRoots> };
const g = globalThis as unknown as {
  __ozSessionRoots?: { known: Known | null; asking: Promise<Known> | null };
};
const held = (g.__ozSessionRoots ??= { known: null, asking: null });

const word = (v: unknown) => (typeof v === 'string' && v ? v : null);

export const rootsOf = (s: Omit<Info, 'id'>): SessionRoots => ({
  root: word(s.card?.root) ?? word(s.remote?.root),
  by: word(s.card?.placed_by?.root),
});

function read(): Promise<Known> {
  held.asking ??= (async () => {
    const at = Date.now();
    const list = (await ocFetch('/session', { signal: AbortSignal.timeout(10_000) })) as Info[];
    const byId = new Map<string, SessionRoots>();
    const bySlug = new Map<string, SessionRoots>();
    for (const s of list) {
      const r = rootsOf(s);
      byId.set(s.id, r);
      // the first one wins, as lib/oc resolveId reads a name
      const slug = slugify(s.title || '');
      if (!bySlug.has(slug)) bySlug.set(slug, r);
    }
    return (held.known = { at, byId, bySlug });
  })().finally(() => {
    held.asking = null;
  });
  return held.asking;
}

/** id or name → its roots; null = no such session. Throws when the brain does not answer. */
export async function rootsOfSession(idOrSlug: string): Promise<SessionRoots | null> {
  const find = (k: Known) => k.byId.get(idOrSlug) ?? k.bySlug.get(idOrSlug) ?? null;
  const k = held.known;
  if (k && Date.now() - k.at < FRESH_MS) {
    const hit = find(k);
    if (hit) return hit;
  }
  return find(await read());
}

/** the whole map, for a list of sessions */
export async function sessionRoots(): Promise<ReadonlyMap<string, SessionRoots>> {
  const k = held.known;
  return (k && Date.now() - k.at < FRESH_MS ? k : await read()).byId;
}
