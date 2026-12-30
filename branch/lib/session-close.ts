/** The sessions page's close / keep / reopen (12-30). A swipe closes a session — it never erases
 *  it: the closed ones stay under "closed" at the bottom of the list and open again from there.
 *  Pure: which rows are suggested, which are closed, and in what order. */
import type { Pickable } from './session-list-pick';

/** MAIN's mark on a session it would close (the brain's `close_suggested`) */
export type Suggested = { by: string; at: number; why: string };

/** how many closed rows one page carries */
export const CLOSED_PAGE = 30;

type Marked = Pickable & {
  close_suggested?: unknown;
  time?: Pickable['time'] & { archived?: number };
};

/** the mark, unless the session is closed or the owner wrote in it since */
export function suggestedOf(s: Marked): Suggested | null {
  const m = s.close_suggested as Partial<Suggested> | null | undefined;
  if (!m || typeof m !== 'object' || s.archived === true) return null;
  const at = Number(m.at) || 0;
  if ((s.time?.user || 0) > at) return null;
  return { by: String(m.by || 'MAIN'), at, why: String(m.why || '') };
}

/** the closed rows: one per close (what closed with a parent comes back with it, so it is no row
 *  of its own), the latest close first; another root's MAIN is never one */
export function closedRows<T extends Marked>(sessions: T[]): T[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  return sessions
    .filter((s) => {
      if (s.archived !== true) return false;
      if ((s.card as { kind?: unknown } | null)?.kind === 'root-main') return false;
      return byId.get(s.parentID || '')?.archived !== true;
    })
    .sort((a, b) => closedAt(b) - closedAt(a));
}

export const closedAt = (s: Marked) => s.time?.archived || s.time?.updated || s.time?.created || 0;

/** how many closed sessions lie under each closed one (what closed with it) */
export function closedUnder<T extends Marked>(sessions: T[]): (id: string) => number {
  const kids = new Map<string, string[]>();
  for (const s of sessions) {
    if (s.archived !== true || !s.parentID) continue;
    const l = kids.get(s.parentID);
    if (l) l.push(s.id);
    else kids.set(s.parentID, [s.id]);
  }
  return (id) => {
    const seen = new Set([id]);
    const stack = [id];
    while (stack.length) {
      for (const k of kids.get(stack.pop()!) || []) {
        if (seen.has(k)) continue;
        seen.add(k);
        stack.push(k);
      }
    }
    return seen.size - 1;
  };
}
