/** Comments on an artifact page (owner 12-26: "need to be able to add comments in it for each point
 *  and a btn send back at the end for the right session").
 *
 *  A page opts in with `<meta name="ygg-comments" content="<session>">` in its head and marks each
 *  point `data-comment="<number>"` (`data-comment-to="<session>"` when that point is another
 *  session's). The page itself stays script-free: opened on its own it sends the phone to the app's
 *  /artifacts/comments, which frames it, puts a box under each point from outside and posts what the
 *  owner typed as his own chat message. Nothing the page says goes into that message but the point
 *  numbers: a title like "Your yes is a tap" would read as his yes. */

export type Point = { id: string; to: string };
/** what one box holds: the words now, the words last delivered, and when either last changed (ms;
 *  none = from before the box's own copy, lib/artifact-comments-store: older than anything dated) */
export type Saved = { t: string; sent?: string; at?: number };
export type Store = Record<string, Saved>;
export type Item = { id: string; text: string; changed: boolean };
export type Batch = { to: string; ids: string[]; items: Item[] };

export const DEFAULT_TARGET = 'main';
export const COMMENT_MAX = 4000;
/** a point is a number, or a letter and a number: an id can never carry words into the message */
const POINT_RE = /^[A-Za-z]?\d{1,3}$/;
/** a session by its slug or id */
const TARGET_RE = /^[A-Za-z0-9_-]{1,60}$/;

export const pointId = (v: unknown): string | null =>
  typeof v === 'string' && POINT_RE.test(v) ? v : null;
export const targetOf = (v: unknown, or: string = DEFAULT_TARGET): string =>
  typeof v === 'string' && TARGET_RE.test(v) ? v : or;

/** the session an opted-in page sends to; null = the page takes no comments */
export function commentsTarget(html: string): string | null {
  const head = html.slice(0, 8192);
  const end = head.search(/<\/head>|<body[\s>]/i);
  const m = /<meta\s+name=["']ygg-comments["']\s+content=["']([^"']*)["']/i.exec(
    end < 0 ? head : head.slice(0, end)
  );
  return m ? targetOf(m[1]) : null;
}

export const commentsHref = (name: string) =>
  `/artifacts/comments?name=${encodeURIComponent(name)}`;

/** what a top-level load of an opted-in page gets: on to the app's view of it (`name` is a
 *  sanitized artifact name). A refresh, not a 302: it reads the same through the pinned channel,
 *  and at 0 s it replaces the history entry, so back returns to the chat. */
export function commentsBounce(name: string): string {
  const href = commentsHref(name);
  return (
    `<!doctype html><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta http-equiv="refresh" content="0;url=${href}">` +
    `<title>${name}</title>` +
    `<style>html{background:#080810}body{font:13px/1.6 monospace;padding:16px}a{color:#fff}</style>` +
    `<body><a href="${href}">open ${name} with comments</a>`
  );
}

/** the boxes with words not yet delivered, by the session they go to, in page order */
export function pendingBatches(points: Point[], store: Store): Batch[] {
  const by = new Map<string, Batch>();
  for (const p of points) {
    const saved = store[p.id];
    const text = saved?.t.trim();
    if (!text || text === saved.sent) continue;
    const b = by.get(p.to) ?? { to: p.to, ids: [], items: [] };
    b.ids.push(p.id);
    b.items.push({ id: p.id, text, changed: saved.sent !== undefined });
    by.set(p.to, b);
  }
  return [...by.values()];
}

/** the owner's message: the page's address, then his words under each point's number. `gone` = the
 *  session they were meant for, when it no longer exists. */
export function commentsMessage(name: string, items: Item[], gone?: string): string {
  return [
    `Comments on /api/artifact/${name}`,
    ...(gone ? [`(meant for the session ${gone}, which is gone)`] : []),
    ...items.map((i) => `Point ${i.id}${i.changed ? ' (changed)' : ''}: ${i.text}`),
  ].join('\n\n');
}

export function parseStore(raw: string | null): Store {
  const out: Store = {};
  try {
    const d = JSON.parse(raw || '{}') as Record<
      string,
      { t?: unknown; sent?: unknown; at?: unknown }
    >;
    for (const [id, v] of Object.entries(d)) {
      if (!pointId(id) || typeof v?.t !== 'string') continue;
      out[id] = {
        t: v.t.slice(0, COMMENT_MAX),
        ...(typeof v.sent === 'string' && { sent: v.sent.slice(0, COMMENT_MAX) }),
        ...(typeof v.at === 'number' && Number.isFinite(v.at) && v.at > 0 && { at: v.at }),
      };
    }
  } catch {
    /* a broken record is an empty one */
  }
  return out;
}

/** two copies of one page's words, point by point: the later change wins, a tie stays with `mine`.
 *  A point only one copy holds is kept: a fresh phone takes nothing away. */
export function mergeStores(mine: Store, theirs: Store): Store {
  const out: Store = { ...theirs };
  for (const [id, m] of Object.entries(mine)) {
    const t = theirs[id];
    out[id] = t && (t.at ?? 0) > (m.at ?? 0) ? t : m;
  }
  return out;
}

/** every point of `a` is in `b` with the same words */
export const storeWithin = (a: Store, b: Store): boolean =>
  Object.entries(a).every(([id, v]) => b[id]?.t === v.t && b[id]?.sent === v.sent);

/** "MAIN" for the home MAIN, else the slug as words */
export const targetLabel = (to: string) => (to === 'main' ? 'MAIN' : to.replace(/[-_]+/g, ' '));
