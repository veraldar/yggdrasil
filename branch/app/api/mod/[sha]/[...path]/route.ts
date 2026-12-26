/** GET /api/mod/<sha256>/<path> — one file of an app's pack. The bytes are the home brain's (`GET /mod/<sha>/<path>`: only
 *  files the pack's PACK.sha256 lists); a page gets the seal (lib/mod-page.ts), any other file may run and fetch nothing. */
import { createHash } from 'crypto';
import { appPage } from '@/lib/mod-page';
import { SEALED_PERMISSIONS } from '@/lib/live-artifact';
import { ocRaw } from '@/lib/oc';
import { safePath } from '@/lib/skin/pack';
import { typeOf } from '@/lib/skin/library';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX = 16 << 20;
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: Request, ctx: { params: Promise<{ sha: string; path: string[] }> }) {
  const { sha, path } = await ctx.params;
  let p: string;
  try {
    p = (path || []).map(decodeURIComponent).join('/');
  } catch {
    return refuse(400, 'bad path');
  }
  if (!/^[0-9a-f]{64}$/.test(sha) || !safePath(p)) return refuse(404, 'no such file');
  let body: Buffer;
  try {
    const r = await ocRaw(`/mod/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) {
      await r.text().catch(() => '');
      return refuse(r.status === 404 ? 404 : 502, 'no such file');
    }
    if (Number(r.headers.get('content-length') ?? 0) > MAX) return refuse(413, 'too large');
    body = Buffer.from(await r.arrayBuffer());
  } catch {
    return refuse(502, 'the library did not answer');
  }
  if (body.length > MAX) return refuse(413, 'too large');
  const h: Record<string, string> = {
    // the icon is drawn as a CSS mask: with `nosniff` the browser takes it only under its own type (skins have no svg,
    // so their table does not name it). Its sandbox below holds if anyone opens it as a page.
    'Content-Type': /\.svg$/i.test(p) ? 'image/svg+xml' : typeOf(p),
    'X-Content-Type-Options': 'nosniff',
    // a hash names bytes that never change
    'Cache-Control': 'private, max-age=31536000, immutable',
  };
  let out: Buffer | string = body;
  if (/\.html$/i.test(p)) {
    const page = appPage(body.toString('utf-8'));
    out = page.body;
    h['Content-Security-Policy'] = page.csp;
    h['Permissions-Policy'] = SEALED_PERMISSIONS;
    // the page carries bifrost's own scripts: it is asked for again (the tag answers 304)
    h['Cache-Control'] = 'private, no-cache';
  } else h['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  // the tag covers bifrost's own scripts too: a new build serves a new page
  h.ETag = `"${createHash('sha256').update(out).digest('hex').slice(0, 32)}"`;
  if (req.headers.get('if-none-match') === h.ETag) return new Response(null, { status: 304, headers: h });
  return new Response(typeof out === 'string' ? out : new Uint8Array(out), { headers: h });
}
