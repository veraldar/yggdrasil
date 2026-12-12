/** One request, one effect (integrator 11-29, round 2): the phone's service worker hands a
 *  request to the pinned tunnel; when no answer comes within 4 s it sends the SAME request again
 *  over the trunk's TLS (public/sw.js). If the tunnel did deliver it and only the answer was
 *  lost, the app would run it twice — a message twice, a second session, a second token.
 *
 *  The worker stamps both copies with one id (`x-bifrost-idem`); a route wrapped here runs a
 *  given id once and answers every copy with that first result — also a copy that arrives
 *  while the first is still running. Only a 2xx is kept (a failure may be tried again under its
 *  id); kept 10 minutes. A request without the header (no worker, no tunnel: :8447, a
 *  joining computer, the tests' own calls) is untouched. No Next imports. */

export const IDEM_HEADER = 'x-bifrost-idem';
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const KEEP_MS = 10 * 60_000;
const MAX = 1000;

type Kept = { at: number; out: Promise<Response> };
const g = globalThis as unknown as { __ozIdem?: Map<string, Kept> };
const SEEN = (g.__ozIdem ??= new Map());

/** wrap a route handler: a repeat of the same request id gets the first result */
export function idem<A extends unknown[]>(
  handler: (req: Request, ...rest: A) => Promise<Response>
): (req: Request, ...rest: A) => Promise<Response> {
  return async (req: Request, ...rest: A) => {
    const id = req.headers.get(IDEM_HEADER) || '';
    if (!ID_RE.test(id)) return handler(req, ...rest);
    let path = '';
    try {
      path = new URL(req.url).pathname;
    } catch {
      /* a relative url (tests): the id alone */
    }
    const key = `${req.method} ${path} ${id}`;
    const now = Date.now();
    for (const [k, v] of SEEN) if (now - v.at > KEEP_MS) SEEN.delete(k);
    const seen = SEEN.get(key);
    if (seen) {
      console.log(`[idem] again ${key.slice(0, 80)}: the first result, not a second run`);
      return (await seen.out).clone();
    }
    const out = handler(req, ...rest);
    SEEN.set(key, { at: now, out });
    if (SEEN.size > MAX) SEEN.delete(SEEN.keys().next().value as string);
    let r: Response;
    try {
      r = await out;
    } catch (e) {
      SEEN.delete(key);
      throw e;
    }
    if (!r.ok) SEEN.delete(key);
    return r.clone();
  };
}
