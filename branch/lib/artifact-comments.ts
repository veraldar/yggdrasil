/** Comments on an artifact page (owner 12-26: "need to be able to add comments in it for each point
 *  and a btn send back at the end for the right session").
 *
 *  A page opts in with `<meta name="ygg-comments" content="<session>">` in its head and marks each
 *  point `data-comment="<number>"` (`data-comment-to="<session>"` when that point is another
 *  session's). The page itself stays script-free: opened on its own it sends the phone to the app's
 *  /artifacts/comments, which frames it, puts a box under each point from outside and posts what the
 *  owner typed as his own chat message. Nothing the page says goes into that message but the point
 *  numbers: a title like "Your yes is a tap" would read as his yes.
 *
 *  A point with radios of its own (`<input type="radio" data-answer="<number>" value="yes|no|none">`,
 *  anywhere in the page) is answered by a tap and gets no box. Only a change the owner makes counts: a
 *  radio the page itself sets is a picture of an answer, never one. The foot says each before it goes.
 *
 *  Every other artifact, whatever its kind, is shown there as it is with one field for the whole of it
 *  and "send back" under it. No artifact opens on its own without them: /api/artifact answers every
 *  such load with `commentsBounce` before it looks at the file (`opensOnItsOwn`), so nothing depends on
 *  what a page's writer put in it. That comment goes to the session that made the page (the brain's GET
 *  /artifacts/maker), or to MAIN when nobody knows which one did. A page on another root goes to THAT
 *  root's MAIN, and to nobody when it is not known here: never to home's (`goalOf`). */
import { ARTIFACT_ENDINGS } from '@/lib/artifact-kind';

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
/** what a tap in the page can say: a radio `data-answer="<point>"` with one of these as its value. No other
 *  word a page writes is ever sent as the owner's. TAKE_BACK is the radio that takes an answer away. */
const ANSWERS = ['yes', 'no'];
export const TAKE_BACK = 'none';
/** a session by its slug or id */
const TARGET_RE = /^[A-Za-z0-9_-]{1,60}$/;

/** the box for the page as a whole; no page can mark a point with it */
export const WHOLE = 'page';
/** the words of a message that is files alone */
export const FILES_ONLY = '(files attached)';
/** the session that made a page */
export type Maker = { session: string; title: string };
/** where a page lies when not here: another root, and the session there that gave its link */
export type Where = { root?: string; session?: string };
const ROOT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** what one can write under: every artifact there can be, by its bare name */
export const isPage = (name: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) &&
  !name.includes('..') &&
  name.includes('.') &&
  ARTIFACT_ENDINGS.includes(name.split('.').pop()!.toLowerCase());
export const whereOf = (q: URLSearchParams): Where => {
  const root = q.get('root') || '';
  const session = q.get('session') || '';
  if (!ROOT.test(root)) return {};
  return { root, ...(TARGET_RE.test(session) && { session }) };
};
const whereQuery = ({ root, session }: Where) =>
  root ? `root=${encodeURIComponent(root)}${session ? `&session=${session}` : ''}` : '';
/** the page's name as its link has it, root and all */
export const addressOf = (name: string, at: Where) =>
  at.root ? `${name}?${whereQuery(at)}` : name;

export const pointId = (v: unknown): string | null =>
  typeof v === 'string' && POINT_RE.test(v) ? v : null;
/** the words a tapped radio stands for; null = not an answer */
export const answerOf = (v: unknown): string | null =>
  v === TAKE_BACK ? '' : typeof v === 'string' && ANSWERS.includes(v) ? v : null;
/** the taps not yet sent, as the foot says them before they go: "A1 yes · A3 no" */
export const answersLine = (batches: Batch[], tapped: ReadonlySet<string>): string =>
  batches
    .flatMap((b) => b.items)
    .filter((i) => tapped.has(i.id) && ANSWERS.includes(i.text))
    .map((i) => `${i.id} ${i.text}`)
    .join(' · ');
export const targetOf = (v: unknown, or: string = DEFAULT_TARGET): string =>
  typeof v === 'string' && TARGET_RE.test(v) ? v : or;

/** what the foot calls another root's MAIN while it is not known here */
export const THEIR_MAIN = "that computer's MAIN";
/** whose page it is: another root's, or (`unsure`) nobody could say, as the look-up got no answer */
export type Whose = { root?: string; unsure?: boolean };
/** who a comment goes to; null = nobody yet: a page on another root whose MAIN is not known here, or one
 *  nobody could say whose it is. Home's MAIN is only for a page that is surely home's */
export const goalOf = (of: Whose, to: string | null, maker?: Maker | null): string | null =>
  of.unsure ? null : of.root ? (maker?.session ?? null) : (to ?? maker?.session ?? DEFAULT_TARGET);
export const goalLabel = (of: Whose, to: string | null, maker?: Maker | null): string => {
  const goal = goalOf(of, to, maker);
  return goal ? targetLabel(goal, maker) : of.unsure ? 'whoever made it' : THEIR_MAIN;
};
export const notSent = (of: Whose): string =>
  `not sent: ${of.unsure ? 'could not look up who made this page' : `${THEIR_MAIN} is not known here now`}. Your words are kept — tap again.`;

/** the session an opted-in page sends to; null = the page takes no comments */
export function commentsTarget(html: string): string | null {
  const head = html.slice(0, 8192);
  const end = head.search(/<\/head>|<body[\s>]/i);
  const m = /<meta\s+name=["']ygg-comments["']\s+content=["']([^"']*)["']/i.exec(
    end < 0 ? head : head.slice(0, end)
  );
  return m ? targetOf(m[1]) : null;
}

/** the page marks points of its own: a box under each, not one for the whole */
export const marksPoints = (html: string) =>
  commentsTarget(html) !== null && /\sdata-comment=/.test(html);

export const commentsHref = (name: string, at: Where = {}) =>
  `/artifacts/comments?name=${encodeURIComponent(name)}${at.root ? `&${whereQuery(at)}` : ''}`;

/** This load is the artifact opened on its own (a tap, the address bar, a new tab), not a frame, a picture
 *  or a fetch of the app's. A browser that says it is one is believed whatever the address asks for; one
 *  that says nothing is taken by what it accepts, unless the address is one of the comment view's own.
 *  Through the pinned channel the worker says it (x-bifrost-dest). The one way past: a pdf from its link in
 *  the comment view, which no phone draws inside a page. */
export function opensOnItsOwn(headers: Headers, q: URLSearchParams, name: string): boolean {
  const dest = headers.get('x-bifrost-dest') || headers.get('sec-fetch-dest');
  if (dest === 'document') return !(q.has('plain') && /\.pdf$/i.test(name));
  if (dest && dest !== 'empty') return false;
  const own = q.has('plain') || q.has('framed') || q.has('sealed');
  return !own && (headers.get('accept') || '').includes('text/html');
}

/** what a live page's address says to the page itself (?mode=…): all of the query but the app's own words */
export function askOf(q: URLSearchParams): string {
  const rest = new URLSearchParams(q);
  for (const k of ['root', 'session', 'plain', 'page', 'framed', 'sealed']) rest.delete(k);
  return rest.toString();
}

/** what that load gets: on to the app's view of it (`name` is a sanitized artifact name). Not a 302: it
 *  reads the same through the pinned channel, and it replaces the history entry, so back returns to the
 *  chat. The script carries the place in the page (#…) over; without it, the refresh. `whole` = the page
 *  marks no points and names no session: the view need not read it first. `ask` = a live page's own
 *  question (`askOf`). */
export function commentsBounce(name: string, at: Where = {}, whole = false, ask = ''): string {
  const more = ask ? `&ask=${encodeURIComponent(ask)}` : '';
  const href = `${commentsHref(name, at)}${whole ? '&whole=1' : ''}${more}`;
  const attr = href.replace(/&/g, '&amp;');
  return (
    `<!doctype html><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<script>location.replace(${JSON.stringify(href)}+location.hash)</script>` +
    `<noscript><meta http-equiv="refresh" content="0;url=${attr}"></noscript>` +
    `<title>${name}</title>` +
    `<style>html{background:#080810}body{font:13px/1.6 monospace;padding:16px}a{color:#777}</style>` +
    `<body><a href="${attr}">open ${name} with comments</a>`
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
    ...items.map((i) =>
      i.id === WHOLE ? i.text : `Point ${i.id}${i.changed ? ' (changed)' : ''}: ${i.text}`
    ),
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
      if ((id !== WHOLE && !pointId(id)) || typeof v?.t !== 'string') continue;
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

/** "MAIN" for the home MAIN, the title of the page's maker, else the slug as words; an id says nothing */
export function targetLabel(to: string, maker?: Maker | null): string {
  if (to === 'main') return 'MAIN';
  if (maker?.session === to) return maker.title;
  return /^ses_/.test(to) ? 'its session' : to.replace(/[-_]+/g, ' ');
}
