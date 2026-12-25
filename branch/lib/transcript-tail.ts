/** The transcript of a session, read from the brain a tail at a time.
 *
 *  The phone polls /api/session/<id>/messages about every 3 s for the last 60 rows. The route needs
 *  the whole transcript for them (the total, the turn a reply answers, a resent turn's original, and
 *  on MAIN the rows it hides), so it read it whole on every poll: 27.8 MB of JSON for MAIN on 12-25,
 *  5828 messages, to answer 77 KB (owner: "the trunk is slow").
 *
 *  The app now keeps the last transcript it read, and asks only for what may have changed
 *  (`?from=<id>`: that message and the ones after it), as the brain itself reads another root's
 *  (root/src/transcript_pull.rs). The copy never drifts from the brain's:
 *  - the tail starts OVERLAP messages before the end, and never after a reply that is still open: a
 *    running step fills in where it stands, whatever was stored behind it meanwhile;
 *  - the brain says how many messages stand before the tail (`x-transcript-at`). A roll-up writes
 *    its summary into the middle, a migration takes messages out: the count no longer fits, and the
 *    whole transcript is read again at once;
 *  - it is read whole every FULL_EVERY_MS anyway.
 *
 *  No imports of its own (the fetch is handed in): it runs under `node --test`. */

export const OVERLAP = 20;
/** an open reply further back than this is debris of a crash, not a run: it does not hold the tail */
export const OPEN_WITHIN = 300;
export const FULL_EVERY_MS = 5 * 60_000;
/** transcripts kept (the least recently read goes first) */
export const KEEP = 12;
/** how many messages stand before the first one of the answer (root/src/main.rs list_messages) */
export const AT_HEADER = 'x-transcript-at';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Msg = any;
type Read = { data: Msg[]; headers: Headers };
type Fetch = (path: string) => Promise<{ data: any; headers: any }>;

const cache = new Map<string, { msgs: Msg[]; fullAt: number }>();

const idOf = (m: Msg): string => m?.info?.id || '';

/** what the route reads of a message: a tool's output never (20 of MAIN's 27.8 MB), its call only
 *  for the full log */
function slim(m: Msg, log: boolean): Msg {
  if (!Array.isArray(m?.parts) || !m.parts.some((p: any) => p?.type === 'tool')) return m;
  const parts = log
    ? m.parts.map((p: any) => {
        if (p?.type !== 'tool') return p;
        const { status, input, title } = p.state || {};
        return { type: 'tool', tool: p.tool, state: { status, input, title } };
      })
    : m.parts.filter((p: any) => p?.type !== 'tool');
  return { ...m, parts };
}

/** where the next tail starts: an index into `msgs` (0: read it whole) */
export function tailStart(msgs: Msg[]): number {
  let at = Math.max(0, msgs.length - OVERLAP);
  for (let i = Math.max(0, msgs.length - OPEN_WITHIN); i < at; i++) {
    const info = msgs[i]?.info;
    if (info?.role === 'assistant' && !info.time?.completed && !info.error) at = i;
  }
  return at;
}

/** the answer joined to the copy; null when it does not fit (the caller reads it whole) */
export function join(copy: Msg[], start: number, answer: Msg[], at: number | null): Msg[] | null {
  // the whole transcript: the brain no longer has the cursor, or does not know `from`
  if (at === 0) return answer;
  if (at === null && answer.length && idOf(answer[0]) === idOf(copy[0])) return answer;
  if (at !== null && at !== start) return null;
  if (!answer.length || idOf(answer[0]) !== idOf(copy[start])) return null;
  return [...copy.slice(0, start), ...answer];
}

/** the whole transcript of `sid` (tool parts slimmed), and the headers of the brain's answer. The
 *  messages are the copy's own: read them, never write to them. */
export async function readTranscript(fetch: Fetch, sid: string, log: boolean): Promise<Read> {
  const key = `${sid}|${log ? 1 : 0}`;
  const path = `/session/${sid}/message`;
  const keep = (msgs: Msg[], fullAt: number) => {
    cache.delete(key); // to the end of the map: the first one is the least recently read
    cache.set(key, { msgs, fullAt });
    if (cache.size > KEEP) cache.delete(cache.keys().next().value as string);
  };
  const lean = (d: any): Msg[] => (Array.isArray(d) ? d.map((m) => slim(m, log)) : []);
  const c = cache.get(key);
  const start = c && Date.now() - c.fullAt < FULL_EVERY_MS ? tailStart(c.msgs) : 0;
  const cursor = c && start > 0 ? idOf(c.msgs[start]) : '';
  if (c && cursor) {
    const r = await fetch(`${path}?from=${encodeURIComponent(cursor)}${log ? '&internal=1' : ''}`);
    const h = r.headers.get(AT_HEADER);
    const answer = lean(r.data);
    const msgs = join(c.msgs, start, answer, h === null ? null : Number(h));
    if (msgs) {
      keep(msgs, msgs === answer ? Date.now() : c.fullAt);
      return { data: msgs, headers: r.headers };
    }
  }
  const r = await fetch(`${path}${log ? '?internal=1' : ''}`);
  const msgs = lean(r.data);
  keep(msgs, Date.now());
  return { data: msgs, headers: r.headers };
}

/** tests only */
export function clearTranscripts(): void {
  cache.clear();
}
