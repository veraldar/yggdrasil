/** Browser only: how the comments on an artifact page are loaded and sent, for the page with a box per
 *  point (components/app/artifact-comments-screen) and the one with a field for the whole page. */
import {
  type Maker,
  type Store,
  type Where,
  type Whose,
  addressOf,
  commentsHref,
  parseStore,
} from '@/lib/artifact-comments';
import type { FileRef } from '@/lib/file-ref';

/** a box slow to give its copy must not hold the page: the phone's own words show without it */
const LOAD_MS = 6_000;

export type Said = { tone: 'ok' | 'bad'; text: string } | null;

/** another root's page of the same name is another page */
export const storeKey = (name: string, at: Where = {}) =>
  `ygg-comments:${addressOf(name, { root: at.root })}`;
export const copyUrl = (name: string, at: Where = {}) =>
  commentsHref(name, at).replace('/artifacts/comments', '/api/artifact-comments');

/** the box's copy, whose page it is, and the session its comments go to. No answer = not sure whose */
export async function loadCopy(
  name: string,
  at: Where = {}
): Promise<{ store: Store; maker: Maker | null; of: Whose }> {
  const none = { store: {}, maker: null, of: at.root ? { root: at.root } : { unsure: true } };
  try {
    const r = await fetch(copyUrl(name, at), {
      cache: 'no-store',
      signal: AbortSignal.timeout(LOAD_MS),
    });
    if (!r.ok) return none;
    const d = (await r.json()) as {
      store?: unknown;
      maker?: Maker | null;
      root?: string;
      unsure?: boolean;
    };
    return {
      store: parseStore(JSON.stringify(d.store ?? {})),
      maker: d.maker ?? null,
      of: { root: d.root || at.root, unsure: d.unsure },
    };
  } catch {
    return none;
  }
}
export const clock = () => new Date().toTimeString().slice(0, 5);

const keySlot = (name: string, to: string) => `${storeKey(name)}:key:${to}`;
/** it arrived: the same words later are a new message */
export const dropKey = (name: string, to: string) => localStorage.removeItem(keySlot(name, to));

/** one delivery's key: the same words and files to the same session keep it, so a try again after a lost
 *  answer is the same message to the app (POST /messages runs a key once) */
export function sendKey(name: string, to: string, words: string, refs: FileRef[] = []): string {
  const text = [words, ...refs.map((r) => r.hash)].join('\n');
  const slot = keySlot(name, to);
  try {
    const kept = JSON.parse(localStorage.getItem(slot) || 'null') as {
      k: string;
      t: string;
    } | null;
    if (kept?.t === text) return kept.k;
  } catch {
    /* a new key below */
  }
  const k = `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    localStorage.setItem(slot, JSON.stringify({ k, t: text }));
  } catch {
    /* no storage: the key lasts this try */
  }
  return k;
}

export async function post(
  to: string,
  text: string,
  key: string,
  refs: FileRef[] = []
): Promise<{ ok: boolean; gone: boolean; why: string }> {
  try {
    const r = await fetch(`/api/session/${encodeURIComponent(to)}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, async: true, key, ...(refs.length && { refs }) }),
    });
    if (r.ok) return { ok: true, gone: false, why: '' };
    const d = (await r.json().catch(() => null)) as { error?: string; code?: string } | null;
    return { ok: false, gone: d?.code === 'session_gone', why: d?.error || `error ${r.status}` };
  } catch {
    return { ok: false, gone: false, why: 'no connection' };
  }
}
