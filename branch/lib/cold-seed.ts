/** Cold entry (rev 2.8, ADDENDUM-16 c): a page opened with nothing behind it (a link, a notification, the
 *  installed app's start) still walks back through its parents — session → list → MAIN → roots — because the
 *  phone's back is the only back there is.
 *
 *  The parent is seeded ONCE, on the entry the page stands on: replaceState turns that entry into the parent
 *  (a *seed*: state without Next's `__NA`), then pushState puts the page back on top, with the state it had.
 *  Both go through the raw `History.prototype` methods, because Next's patched ones copy `__NA` and the
 *  router tree into whatever they are given. A popstate onto a seed is caught first (capture) and turned into
 *  a soft `router.replace` of the parent, which makes that entry a real one — no reload; that page, standing
 *  at index 0 now, seeds ITS parent the same way, so the chain builds itself one step at a time.
 *
 *  Cold = the Navigation API says index 0 (history.length ≤ 1 where it is missing). A reload keeps its index
 *  ≥ 1 and so never seeds twice. */

export const SEED_KEY = 'ozSeed';

type Nav = { currentEntry?: { index: number } | null };

export function isColdEntry(): boolean {
  const nav = (globalThis as { navigation?: Nav }).navigation;
  const idx = nav?.currentEntry?.index;
  if (typeof idx === 'number') return idx === 0;
  return window.history.length <= 1;
}

const here = () => window.location.pathname + window.location.search + window.location.hash;

/** seed `parent` under the current entry; false when it was not possible (not an app entry yet, or not cold) */
export function seedParent(parent: string): boolean {
  const h = window.history;
  const st = h.state as Record<string, unknown> | null;
  if (!st || !st.__NA || st[SEED_KEY] || !isColdEntry()) return false;
  const proto = History.prototype;
  const url = here();
  notePage();
  proto.replaceState.call(h, { [SEED_KEY]: 1 }, '', parent);
  proto.pushState.call(h, st, '', url);
  return true;
}

/** the page the listener belongs to: its URL and its Next history state, as they stood when it was last looked at */
let page: { state: unknown; url: string } | null = null;
export function notePage() {
  const st = window.history.state as { __NA?: boolean } | null;
  if (st?.__NA) page = { state: st, url: here() };
}

let handler: ((href: string) => void) | null = null;

/** The ONE popstate listener, bound when this module loads — before Next's own (bound in an effect at hydration), and at
 *  the target window listeners run in the order they were bound, so Next would see a seed first and reload.
 *  A popstate onto a seed → `handler(href)` (the soft replace); with no page to take it, Next's own reload stands.
 *  The browser has already moved the document to the parent while Next still stands on the page: Next's router then takes
 *  the navigation for a hard one. So the entry is put back to the page's own URL and state first (raw), and the router replaces
 *  it with the parent the ordinary way. */
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (e: PopStateEvent) => {
    const st = e.state as Record<string, unknown> | null;
    if (!st || !st[SEED_KEY] || !handler) return;
    e.stopImmediatePropagation();
    const target = here();
    if (page) History.prototype.replaceState.call(window.history, page.state, '', page.url);
    handler(target);
  });
}

/** the page that can turn a seed pop into a soft replace; returns the release */
export function onSeedPop(go: (href: string) => void): () => void {
  handler = go;
  return () => {
    if (handler === go) handler = null;
  };
}
