/** Canonical slug used for rooms, routes and opencode session matching. */
export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 60) || 'session'
  );
}

// A lead renames itself when its topic outgrows its title (the brain's `formerTitles`): what finds a
// session by its name also finds it by the names it had.

type Named = { title?: string; formerTitles?: unknown };

export function formerTitles(s: Named): string[] {
  return Array.isArray(s.formerTitles)
    ? s.formerTitles.filter((t): t is string => typeof t === 'string')
    : [];
}

/** the session whose name makes `slug`; with none, the one that was called that */
export function bySlug<S extends Named>(rows: S[], slug: string): S | undefined {
  return (
    rows.find((r) => slugify(r.title || '') === slug) ??
    rows.find((r) => formerTitles(r).some((t) => slugify(t) === slug))
  );
}

/** search: the sessions that were once called something holding the words */
export function formerNameHits<S extends Named>(sessions: S[], q: string): S[] {
  const low = q.trim().toLowerCase();
  if (low.length < 2) return [];
  return sessions.filter((s) => formerTitles(s).some((t) => t.toLowerCase().includes(low)));
}
