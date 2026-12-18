/** The server's word on a computer's world, for the pre-paint (lib/world-seed.ts): what the
 *  segment layouts of /roots/[root] and /session/[slug] write into the page. The same truth
 *  GET /api/roots and GET /api/tree serve the page a moment later — asked here, on the box,
 *  in a few ms; a brain that does not answer within WAIT_MS leaves the field out (the page then
 *  paints this phone's cache, and its own fetch corrects it). */
import { ocFetch } from '@/lib/oc';
import { rootsOverview } from '@/lib/roots';
import { resolveRoot, rootLabel, rootSlug, rowsOfTree } from '@/lib/root-names';
import { slugify } from '@/lib/slug';
import { isMainSlug } from '@/lib/tree-first';
import { type WorldSeed, worldInTree } from '@/lib/world-seed';

// /tree answers in 6 ms (p50) and 48 ms (p95) on the live box (app.log, 12-03): a page waits
// at most this long for the brain before it goes out without the world
const WAIT_MS = 400;

function within<T>(p: Promise<T>): Promise<T | undefined> {
  let t: Parameters<typeof clearTimeout>[0];
  return Promise.race([
    p.catch(() => undefined),
    new Promise<undefined>((ok) => {
      t = setTimeout(() => ok(undefined), WAIT_MS);
    }),
  ]).finally(() => clearTimeout(t));
}

/** the tree's word, or undefined: the brain did not answer in time (rootsOverview answers
 *  `home: null` when it could not reach it) */
async function tree() {
  const t = await within(rootsOverview());
  return t?.home ? t : undefined;
}

/** a computer's page (/roots/<root>/…): its picked world; home's is the app's */
export async function rootSeed(root: string): Promise<WorldSeed> {
  const t = await tree();
  return t ? { root, world: worldInTree(t, root) } : { root };
}

/** Who a /roots/<segment> is: its id, the segment it wears (its name), what the owner reads —
 *  `resolved` false when the brain did not answer in time (the segment then stands for the id and
 *  the page asks again). */
export type RootIdentity = { id: string; slug: string; label: string; resolved: boolean };

/** a computer's page, by the word in its URL — the name it wears or its id (old links, bookmarks):
 *  its identity and its world seed, from one answer of the tree */
export async function rootPage(segment: string): Promise<{ ident: RootIdentity; seed: WorldSeed }> {
  const t = await tree();
  if (!t) return { ident: { id: segment, slug: segment, label: segment, resolved: false }, seed: { root: segment } };
  const rows = rowsOfTree(t);
  const id = resolveRoot(segment, rows);
  const known = rows.some((r) => r.id === id);
  return {
    ident: { id, slug: rootSlug(id, rows), label: rootLabel(id, rows), resolved: known },
    seed: { root: id, world: worldInTree(t, id) },
  };
}

type TreeRow = { title?: string; card?: { root?: unknown } | null };

/** a session's page (/session/<slug>): the computer it lives on and that computer's world — the
 *  row the page itself picks from GET /api/tree (the first whose title makes this slug) */
export async function sessionSeed(slug: string): Promise<WorldSeed> {
  if (!slug || isMainSlug(slug)) return { slug, root: null, world: null }; // MAIN is home's
  const [rows, t] = await Promise.all([within(ocFetch('/tree')), tree()]);
  if (!Array.isArray(rows)) return { slug };
  const me = (rows as TreeRow[]).find((r) => slugify(r?.title || '') === slug);
  const root = typeof me?.card?.root === 'string' && me.card.root ? me.card.root : null;
  if (!root) return { slug, root: null, world: null };
  if (!t) return { slug, root }; // where it lives, but not whether that is home or its world
  if (t.home?.name === root) return { slug, root: null, world: null };
  return { slug, root, world: worldInTree(t, root) };
}
