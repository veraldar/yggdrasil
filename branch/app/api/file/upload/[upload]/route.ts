/** GET /api/file/upload/<upload> → the brain's GET /file/upload/<upload>: `{have, size, file?}` —
 *  where an upload stands, so a phone whose channel flapped resumes instead of restarting
 *  (the owner's 11-28 hang: the pieces landed, every answer was lost, the client gave up).
 *  PUT (the piece) is unchanged: it never passes the middleware (lib/gate.ts), it runs the
 *  device gate itself, and it is capped at one 1 MiB piece. */
import type { NextRequest } from 'next/server';
import { brainDown, passJson } from '@/lib/brain-files';
import { PIECE_MAX } from '@/lib/file-ref';
import { deviceGate, passed } from '@/lib/gate';
import { ocRaw } from '@/lib/oc';

/** a piece plus a little slack; anything above is refused whole */
const BODY_MAX = PIECE_MAX + 16 * 1024;

const tooBig = () => Response.json({ error: 'a piece is over 1 MB' }, { status: 413 });

/** the body, or null once it runs past BODY_MAX (reading stops there) */
async function readCapped(req: Request): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > BODY_MAX) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, ctx: { params: Promise<{ upload: string }> }) {
  // the middleware's matcher skips /api/file/upload/<id> for every method (the PUT's body must
  // not be copied by it): the same device gate as the PUT, here
  const gate = await deviceGate(req);
  if (!passed(gate)) return gate;
  const { upload } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(upload)) {
    return Response.json({ error: 'no such upload' }, { status: 400 });
  }
  try {
    return passJson(await ocRaw(`/file/upload/${encodeURIComponent(upload)}`));
  } catch {
    return brainDown();
  }
}

/** the piece, unchanged: PUT passes through exactly as before */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ upload: string }> }) {
  // the middleware does not run here (lib/gate.ts says why): the same gate, here
  const gate = await deviceGate(req);
  if (!passed(gate)) return gate;
  const { upload } = await ctx.params;
  const offset = new URL(req.url).searchParams.get('offset') || '';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(upload) || !/^\d{1,15}$/.test(offset)) {
    return Response.json({ error: 'no such upload' }, { status: 400 });
  }
  if (Number(req.headers.get('content-length') || 0) > BODY_MAX) return tooBig();
  const body = await readCapped(req);
  if (!body) return tooBig();
  try {
    const r = await ocRaw(`/file/upload/${encodeURIComponent(upload)}?offset=${offset}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
    });
    return passJson(r);
  } catch {
    return brainDown();
  }
}
