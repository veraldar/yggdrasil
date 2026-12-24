/** Which of the brain's sessions the session list carries (12-24).
 *
 *  The owner, 12-24 13:10: "I dont see it in the sesion list" — the IoT fleet lead, done on 12-17,
 *  not closed. GET /api/session kept only the brain's newest 50 sessions (`slice(0, 50)` since
 *  11-13): with 845 sessions, 711 of them closed, every open or done session whose owner turn was
 *  older than the 50th fell off the list and off search — 84 of the 134 not closed ones.
 *
 *  Now the list carries every session that is not closed, plus the closed ones among the newest
 *  `max` (the "N closed" toggle, as before). Only the newest `max` get their transcript read
 *  (preview, unread, run state): the cost per poll stays what it was. */

/** the newest sessions whose transcript the list reads */
export const ENRICH_MAX = 50;

type Pickable = { id: string; archived?: unknown };

/** `sessions` in the brain's order (the owner's newest message first) → `rich`: the newest `max`,
 *  read in full as before; `plain`: every older session that is not closed, listed from the
 *  brain's own info only */
export function pickListed<T extends Pickable>(
  sessions: T[],
  max = ENRICH_MAX
): { rich: T[]; plain: T[] } {
  return {
    rich: sessions.slice(0, max),
    plain: sessions.slice(max).filter((s) => s.archived !== true),
  };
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

/** the card fields the app reads off a list row (lib/card.ts Card, without the brief): an older
 *  row carries only these — the brief, the report ids and the wake counters stay on the brain */
const CARD_FIELDS = [
  'topic',
  'status',
  'headline',
  'summary',
  'needs',
  'updated',
  'engine',
  'model',
  'root',
  'kind',
] as const;

export function listCard(card: unknown): Record<string, unknown> | null {
  if (!card || typeof card !== 'object') return null;
  const c = card as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of CARD_FIELDS) if (c[k] !== undefined) out[k] = c[k];
  return out;
}
