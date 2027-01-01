/** Browser only: the page in a comment view's frame stays the view's own page. The boxes, the field, the name in the
 *  message and the session it goes to are all that page's, so a link opened inside the frame had the owner answer the
 *  next page under this one's name, to this one's session. Both comment views read their frame through here. */

const seen = new WeakSet<Document>();
const bare = (url: string) => url.split('#')[0];

/** a link leaves the view: another page opens in a view of its own. A place in this page is the frame's own affair */
function onClick(ev: MouseEvent) {
  // by its attributes: a link in a drawing (svg) has no address of its own to read
  const a = (ev.target as Element | null)?.closest?.('a, area');
  const href = a?.getAttribute('href') ?? a?.getAttribute('xlink:href');
  if (!a || !href || href.startsWith('#')) return;
  const to = new URL(href, a.baseURI);
  if (!/^https?:$/.test(to.protocol)) return;
  ev.preventDefault();
  if (a.getAttribute('target') === '_blank' || ev.ctrlKey || ev.metaKey)
    window.open(to.href, '_blank', 'noopener');
  else location.assign(to.href);
}

/** the view's page in its frame, its links held; null = not there yet, or the frame holds another page (a tap quicker
 *  than this look): then the whole view goes to that one */
export function framedPage(frame: HTMLIFrameElement | null): Document | null {
  const doc = frame?.contentDocument;
  if (!frame || !doc || doc.URL === 'about:blank') return null;
  const own = bare(doc.URL) === bare(frame.src);
  if (!seen.has(doc)) {
    seen.add(doc);
    if (own) doc.addEventListener('click', onClick);
    else location.replace(doc.URL);
  }
  return own ? doc : null;
}
