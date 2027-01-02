/**
 * The door to the Omarchy layer (docs/spec-omarchy-layer.md §2, §5): the layer is a service of its own
 * on this computer and renders its page itself; the app only passes that page's fixed paths through,
 * behind its normal sign-in (lib/gate.ts). Nothing of the visitor's request goes on (no cookie, token,
 * header, query or body) and none of the answer's headers come back. Pages only: the layer's snapshot
 * (/v1.json, with the texts of the questions) never leaves this computer.
 * One layer runs on a computer and it is one root's: it says whose (`Ygg-Layer-Brain`), and another
 * root's app on the same computer does not pass that page on. A page that does not say is not passed on
 * either: nobody could tell whose root names are in it.
 */
const base = () => (process.env.YGG_LAYER_URL || 'http://127.0.0.1:4330').replace(/\/+$/, '');
/** `host:port` of a brain's address on this computer, however it is written. */
function brainAt(url: string): string {
  try {
    const u = new URL(url);
    const local = ['localhost', '0.0.0.0', '[::]', '[::1]'].includes(u.hostname);
    return `${local ? '127.0.0.1' : u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`;
  } catch {
    return url;
  }
}
const ownBrain = () => brainAt(process.env.OPENCODE_URL || 'http://127.0.0.1:4096');
const WAIT_MS = 3_000; // the whole answer, body included
export const MAX_BYTES = 2 << 20;
const GONE = 'The layer is not running on this computer';

/** No script but those the service names by hash in a `script-src` of its own, nothing from or to
 *  anywhere else, no frame around it. */
function csp(theirs: string | null): string {
  const hashes = /(?:^|;)\s*script-src\s([^;]*)/
    .exec(theirs || '')?.[1]
    .match(/'sha256-[A-Za-z0-9+/]{43}='/g);
  return [
    "default-src 'none'",
    `script-src ${hashes?.join(' ') || "'none'"}`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const answer = (body: BodyInit, status: number, theirCsp: string | null = null) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': csp(theirCsp),
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });

const gone = () =>
  answer(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Yggdrasil</title><body style="font:16px/1.5 system-ui,sans-serif;margin:2rem 1rem"><p>${GONE}</p></body></html>`,
    503
  );

async function capped(body: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  let n = 0;
  // leaving the loop by a throw cancels the stream
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    n += part.byteLength;
    if (n > MAX_BYTES) throw new Error('too big');
    parts.push(part);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/** GET `path` from the layer service; anything but a whole 200 page is "not running". */
export async function pass(path: string): Promise<Response> {
  try {
    const r = await fetch(base() + path, {
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const whose = r.headers.get('ygg-layer-brain');
    if (
      r.status !== 200 ||
      !r.body ||
      !r.headers.get('content-type')?.startsWith('text/html') ||
      !whose ||
      brainAt(whose) !== ownBrain()
    ) {
      await r.body?.cancel();
      return gone();
    }
    return answer(await capped(r.body), 200, r.headers.get('content-security-policy'));
  } catch {
    return gone();
  }
}
