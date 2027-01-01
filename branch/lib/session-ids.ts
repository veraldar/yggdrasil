/** A session's id in a reply (`ses_…`, written bare or as code) is the way into that session (owner 12-31: the list of
 *  sessions MAIN would close was nine ids nobody could tap). linkSessionIds makes a markdown link of each id this
 *  computer's tree knows; an id it does not know (erased, another computer's) stays text, never a dead link.
 *  An id as code loses the code: the chat's code colour would hide that it is a link.
 *  Left alone: fenced code, code with more in it than the id (`session_read id=ses_…`), links and addresses.
 *
 *  The link carries the id as its title: that is how MdLink tells it from a link the agent wrote. */
import { type RouteTarget, routeHref } from './route-tags';

const ID = 'ses_[A-Za-z0-9]+';
// in this order: what is passed over whole (fences, an unclosed one runs to the end; a link or picture; an address;
// other code), then an id as code, then a bare one
const PIECE = new RegExp(
  [
    '```[\\s\\S]*?(?:```|$)',
    '!?\\[(?:[^\\]\\\\]|\\\\.)*\\]\\([^)\\n]*\\)',
    '<[^>\\s]+>',
    '(?:https?://|/)[^\\s)]+',
    `\`(${ID})\``,
    '`[^`\\n]*`',
    `(?<![\\w=/])(${ID})(?!\\w)`,
  ].join('|'),
  'g'
);

export function linkSessionIds(text: string, sessions: RouteTarget[]): string {
  if (!text.includes('ses_') || !sessions.length) return text;
  return text.replace(PIECE, (all: string, code?: string, bare?: string) => {
    const id = code || bare;
    const to = id && sessions.find((s) => s.id === id);
    return to ? `[${id}](${routeHref(to)} "${id}")` : all;
  });
}

/** a link linkSessionIds made: its title is the id its address opens */
export const isIdLink = (href: string, title: unknown): boolean =>
  typeof title === 'string' && title.startsWith('ses_') && href.endsWith(`?id=${title}`);
