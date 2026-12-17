/** A root's NAME is what the owner sees and types; its trunk ID (`thor-2`, `rt_mNHY_…`) is the key
 *  every route, record and session keeps. These helpers pick the URL segment a root wears
 *  (`/roots/thor`) and resolve a segment — name or id, any case — back to the id. Pure: the server
 *  (layout, API routes) and the phone (roots sheet, links) must agree, so both use this. */

export type NamedRoot = { id: string; name?: string | null };

/** the name as a URL segment: lowercase, spaces → dashes, only [a-z0-9._-]; '' when nothing is left */
export function nameSlug(name: string | null | undefined): string {
  return (name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64);
}

/** The segment root `id` wears in /roots/<segment>: its name's slug — unless it has no name, the name
 *  is its id, or another root already answers to that word (its id, or the same name): then only the
 *  id works, for both. */
export function rootSlug(id: string, rows: readonly NamedRoot[]): string {
  const me = rows.find((r) => r.id === id);
  const s = nameSlug(me?.name);
  if (!s || s === id.toLowerCase()) return id;
  const taken = rows.some(
    (r) => r.id !== id && (r.id.toLowerCase() === s || nameSlug(r.name) === s)
  );
  return taken ? id : s;
}

/** The root id a /roots/<segment> means: the exact id; else the root whose segment it is (names are
 *  matched in any case); else an id in another case; else the segment as typed (a root this list does
 *  not know — the brain may). */
export function resolveRoot(segment: string, rows: readonly NamedRoot[]): string {
  if (rows.some((r) => r.id === segment)) return segment;
  const low = segment.toLowerCase();
  const byName = rows.filter((r) => rootSlug(r.id, rows) === low);
  if (byName.length === 1) return byName[0].id;
  const byId = rows.filter((r) => r.id.toLowerCase() === low);
  return byId.length === 1 ? byId[0].id : segment;
}

/** what the owner reads for root `id`: its name, else the id */
export function rootLabel(id: string, rows: readonly NamedRoot[]): string {
  return rows.find((r) => r.id === id)?.name?.trim() || id;
}

/** a root's page, by the name it wears: /roots/thor (home: its own /<name> page is the caller's) */
export function rootHref(id: string, rows: readonly NamedRoot[], rest = ''): string {
  return `/roots/${encodeURIComponent(rootSlug(id, rows))}${rest}`;
}

/** the rows a tree answer (GET /api/roots) names: home, then every other root */
export function rowsOfTree(t: {
  home?: { name?: string | null } | null;
  roots?: Array<{ id?: string; name?: string | null }>;
}): NamedRoot[] {
  const out: NamedRoot[] = [];
  if (t.home?.name) out.push({ id: t.home.name, name: t.home.name });
  for (const r of t.roots ?? [])
    if (r.id || r.name) out.push({ id: (r.id || r.name) as string, name: r.name });
  return out;
}
