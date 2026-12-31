/** Which of the brain's sessions the session list carries, and in what order (12-24).
 *
 *  13:10 — the owner: "I dont see it in the sesion list" (the IoT fleet lead, done 12-17, not
 *  closed). The list kept the brain's newest 50 sessions, closed ones included, so a lead older
 *  than the 50th fell off.
 *  13:13 — "lead shoyld stay lomguer than other sessions".
 *  13:29 — the list carried every session not closed: 168 rows.
 *  14:xx — "show all list without limit needs a limit like befor you need to order topics and not
 *  keepmall session open with leads having a differwnt priority to stay".
 *  Then: "50 is too much max 25".
 *
 *  So: the list holds at most LIST_MAX sessions again, but who stays is decided by a retention
 *  priority, not by age alone. When the limit has to drop sessions it drops the lowest tier first,
 *  the least recently active first within a tier:
 *
 *    0  a lead (not closed)                        — the project itself; the LAST thing dropped
 *       (12-30: and one MAIN suggests closing — the owner decides on it)
 *    1  a session holding a question for the owner — `needs` on its card, or blocked on him
 *    2  a session running right now                — a working card or a run in flight
 *    3  every other open session                   — build / fix / review / done / idle, newest first
 *    4  a closed session                           — behind the "N closed" key
 *
 *  A kept session keeps its parents (a sub-session never shows without its topic). MAIN and the
 *  proxies of other roots' MAINs are no rows of the list (the MAIN bar, the roots sheet): always
 *  carried, never counted.
 *
 *  Only the kept sessions get their transcript read (preview, unread, run state). */

/** the most sessions the list carries: "a limit like befor" (50), then "50 is too much max 25" */
export const LIST_MAX = 25;

/** the newest sessions whose transcript search reads; older ones match by name */
export const ENRICH_MAX = 50;

/** a brain session, as far as the pick reads it */
export type Pickable = {
  id: string;
  title?: string;
  parentID?: string | null;
  agent?: unknown;
  runs?: unknown;
  card?: unknown;
  archived?: unknown;
  close_suggested?: unknown;
  time?: { created?: number; updated?: number; user?: number };
};

export const TIER = { lead: 0, asks: 1, running: 2, open: 3, closed: 4 } as const;

const cardOf = (s: Pickable): Record<string, unknown> =>
  s.card && typeof s.card === 'object' ? (s.card as Record<string, unknown>) : {};

/** the role: what the brain says ran it (`runs.role`), else the session's own `agent` */
export function roleOf(s: Pickable): string {
  const runs = s.runs && typeof s.runs === 'object' ? (s.runs as Record<string, unknown>) : null;
  const r = runs?.role ?? s.agent;
  return typeof r === 'string' ? r : '';
}

/** never a row: MAIN (the MAIN bar) and another root's MAIN (the roots sheet) */
export function alwaysCarried(s: Pickable): boolean {
  const c = cardOf(s);
  if (c.kind === 'root-main') return true;
  const t = (s.title || '').trim().toLowerCase();
  return !s.parentID && (t === '[main]' || t === 'main' || t === 'voice-test');
}

/** the retention tier (lower stays longer); `live` = a run in flight the app tracks itself */
export function retentionTier(s: Pickable, live = false): number {
  if (s.archived === true) return TIER.closed;
  if (roleOf(s) === 'lead') return TIER.lead;
  // MAIN suggests closing it (12-30): the owner's swipe decides, so the limit never hides it
  if (s.close_suggested && typeof s.close_suggested === 'object') return TIER.lead;
  const c = cardOf(s);
  const needs = typeof c.needs === 'string' ? c.needs.trim() : '';
  if (needs || c.status === 'blocked') return TIER.asks;
  if (live || c.status === 'working') return TIER.running;
  return TIER.open;
}

/** when it last moved: the brain's `updated`, else the owner's last word, else its birth */
export const activeAt = (s: Pickable) => s.time?.updated || s.time?.user || s.time?.created || 0;

/** `sessions` (the brain's list) → the sessions the list carries: every always-carried one, then
 *  up to `max` rows picked by retention tier, then recency, each with its parents. The result
 *  keeps the brain's order. */
export function pickListed<T extends Pickable>(
  sessions: T[],
  max = LIST_MAX,
  isLive: (id: string) => boolean = () => false
): T[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const keep = new Set<string>();
  const carried = new Set(sessions.filter(alwaysCarried).map((s) => s.id));
  const ranked = sessions
    .filter((s) => !carried.has(s.id))
    .map((s) => ({ s, tier: retentionTier(s, isLive(s.id)), at: activeAt(s) }))
    .sort((a, b) => a.tier - b.tier || b.at - a.at);
  let rows = 0;
  for (const { s } of ranked) {
    if (rows >= max) break;
    if (keep.has(s.id)) continue;
    // the session and every parent not yet kept (MAIN is carried anyway, uncounted)
    const chain: string[] = [];
    const seen = new Set<string>();
    for (
      let cur: T | undefined = s;
      cur && !seen.has(cur.id);
      cur = cur.parentID ? byId.get(cur.parentID) : undefined
    ) {
      seen.add(cur.id);
      if (carried.has(cur.id) || keep.has(cur.id)) break;
      chain.push(cur.id);
    }
    for (const id of chain) keep.add(id);
    rows += chain.length;
  }
  return sessions.filter((s) => carried.has(s.id) || keep.has(s.id));
}

/** the preview line of a session listed without its transcript: its card's headline (what it
 *  last reported), the words only */
export function plainPreview(card: unknown): string {
  if (!card || typeof card !== 'object') return '';
  const c = card as Record<string, unknown>;
  const h = typeof c.headline === 'string' ? c.headline : '';
  return h.replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** search: the sessions past the newest `max` (their transcripts are not searched) whose name
 *  holds the words — "find that session" by its name works on every session */
export function nameHits<T extends { id: string; title?: string }>(
  sessions: T[],
  q: string,
  max = ENRICH_MAX
): T[] {
  const low = q.trim().toLowerCase();
  if (low.length < 2) return [];
  return sessions.slice(max).filter((s) => (s.title || '').toLowerCase().includes(low));
}

/** "order topics": a top row is a topic — the session and everything under it. The topic's time is
 *  the owner's newest word anywhere in it (the 11-17 order law, per topic: a reply, a report or a
 *  running dot never moves it up), so a project whose sub-session he just spoke to comes first. */
export function topicAt<S extends { id: string }>(
  s: S,
  kidsOf: (id: string) => S[] | undefined,
  at: (s: S) => number
): number {
  let best = at(s);
  const seen = new Set<string>([s.id]);
  const stack = [...(kidsOf(s.id) || [])];
  while (stack.length) {
    const k = stack.pop()!;
    if (seen.has(k.id)) continue;
    seen.add(k.id);
    best = Math.max(best, at(k));
    stack.push(...(kidsOf(k.id) || []));
  }
  return best;
}

/** a topic's time over the WHOLE brain list (12-24, the 25 limit): the newest owner-side time
 *  (`time.user`, else birth) anywhere in each session's sub-tree — sub-sessions the limit leaves
 *  out included — so a project whose dropped sub-session just moved does not sink */
export function subtreeAt<T extends Pickable>(sessions: T[]): Map<string, number> {
  const byId = new Map(sessions.map((x) => [x.id, x]));
  const out = new Map<string, number>();
  for (const x of sessions) {
    const at = x.time?.user || x.time?.created || 0;
    const seen = new Set<string>();
    for (
      let cur: T | undefined = x;
      cur && !seen.has(cur.id);
      cur = cur.parentID ? byId.get(cur.parentID) : undefined
    ) {
      seen.add(cur.id);
      if ((out.get(cur.id) || 0) < at) out.set(cur.id, at);
    }
  }
  return out;
}
