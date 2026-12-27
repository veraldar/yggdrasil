/** A link to one message (R1227-19): the session's address plus `&msg=<its id>`. The page opens that message on top of
 *  the chat (the one-message card), however old it is. Until 12-27 the copy key gave the session's address and the id
 *  beside it: a tap opened the session, never the message.
 *
 *  No imports: it runs under `node --test`. */

export const MSG_PARAM = 'msg';
const ID = /^msg_[A-Za-z0-9]+$/;
/** messages on each side of the linked one: the card swipes through them */
export const AROUND = 20;

/** `sessionHref` is the copied address of the session: it always carries `?id=` */
export const msgLink = (sessionHref: string, id: string) => `${sessionHref}&${MSG_PARAM}=${id}`;

export const isMsgId = (id: unknown): id is string => typeof id === 'string' && ID.test(id);

/** the linked message with its neighbours, out of all of a session's (`all`) and those the phone lists (`shown`). The
 *  linked one is there even when the list hides it (a report between sessions); null: the session has no such message. */
export function around<T extends { id?: string }>(all: T[], shown: T[], id: string, n = AROUND): T[] | null {
  if (!all.some((m) => m.id === id)) return null;
  const listed = new Set(shown);
  const rows = all.filter((m) => listed.has(m) || m.id === id);
  const at = rows.findIndex((m) => m.id === id);
  return rows.slice(Math.max(0, at - n), at + n + 1);
}

/** this page's own address of a session, without its host: a link the agent wrote out in full opens in place too */
export function ownSessionPath(href: string | undefined, origin: string): string | null {
  if (href?.startsWith('/session/')) return href;
  return origin && href?.startsWith(`${origin}/session/`) ? href.slice(origin.length) : null;
}

/** The message a page was opened for. Dropping `&msg=` from the address re-keys the page (Next mounts it anew), so what
 *  it still has to open waits here, not in the page. */
let wanted: { slug: string; pin: string; msg: string } | null = null;
export const want = (w: typeof wanted) => void (wanted = w);
export const wantedFor = (slug: string) => (wanted?.slug === slug ? wanted : null);
