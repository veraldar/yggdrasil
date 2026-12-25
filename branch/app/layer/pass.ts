/**
 * The door to the Omarchy layer (docs/spec-omarchy-layer.md §2, §5): the layer is a service of its own
 * on this computer and renders its page itself; the app only passes a fixed list of paths through,
 * behind its normal sign-in (lib/gate.ts). Nothing of the visitor's request goes on (no cookie, token,
 * header, query or body) and none of the answer's headers come back.
 */
const base = () => (process.env.YGG_LAYER_URL || 'http://127.0.0.1:4330').replace(/\/+$/, '');
const WAIT_MS = 3_000; // the whole answer, body included
export const MAX_BYTES = 2 << 20;
const GONE = 'The layer is not running on this computer';

type Kind = 'text/html' | 'application/json';

/** Scripts written in the page only, nothing from or to anywhere else, no frame around it. A service
 *  that names its scripts' hashes in a `script-src` of its own gets exactly those and no other. */
function csp(theirs: string | null): string {
  const hashes = /(?:^|;)\s*script-src\s([^;]*)/
    .exec(theirs || '')?.[1]
    .match(/'sha256-[A-Za-z0-9+/]{43}='/g);
  return [
    "default-src 'none'",
    `script-src ${hashes?.join(' ') || "'unsafe-inline'"}`,
    "style-src 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const answer = (body: BodyInit, status: number, kind: Kind, theirCsp: string | null = null) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': `${kind}; charset=utf-8`,
      'Cache-Control': 'no-store',
      'Content-Security-Policy': csp(theirCsp),
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });

const gone = (kind: Kind) =>
  answer(
    kind === 'application/json'
      ? JSON.stringify({ error: GONE })
      : `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Yggdrasil</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:2rem 1rem}</style><p>${GONE}</p></html>`,
    503,
    kind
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

/** GET `path` from the layer service; anything but a whole 200 of the expected kind is "not running". */
export async function pass(path: string, kind: Kind): Promise<Response> {
  try {
    const r = await fetch(base() + path, {
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (r.status !== 200 || !r.body || !r.headers.get('content-type')?.startsWith(kind)) {
      await r.body?.cancel();
      return gone(kind);
    }
    return answer(await capped(r.body), 200, kind, r.headers.get('content-security-policy'));
  } catch {
    return gone(kind);
  }
}
