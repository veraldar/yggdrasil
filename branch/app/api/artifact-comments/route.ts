/** GET / PUT /api/artifact-comments?name=<page>.html — the box's copy of the words written under
 *  the page's points (lib/artifact-comments-store). Saving is not sending: what reaches a session
 *  is only the message the owner's "send back" posts. */
import { NextResponse } from 'next/server';
import { parseStore } from '@/lib/artifact-comments';
import { STORE_MAX_BYTES, readCopy, takesComments, writeCopy } from '@/lib/artifact-comments-store';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
const nameOf = (req: Request) => new URL(req.url).searchParams.get('name') || '';
const fresh = { headers: { 'Cache-Control': 'no-store' } };

export async function GET(req: Request) {
  const name = nameOf(req);
  if (!(await takesComments(name))) return no('not found', 404);
  return NextResponse.json({ store: await readCopy(name) }, fresh);
}

export async function PUT(req: Request) {
  // another site's page can neither send this type without asking first nor get a yes
  if (req.headers.get('sec-fetch-site') === 'cross-site') return no('cross-site', 403);
  if (!(req.headers.get('content-type') || '').startsWith('application/json'))
    return no('application/json only', 415);
  const name = nameOf(req);
  if (!(await takesComments(name))) return no('not found', 404);
  const raw = await req.text();
  if (Buffer.byteLength(raw) > STORE_MAX_BYTES) return no('too large', 413);
  let body: { store?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return no('not json', 400);
  }
  const incoming = parseStore(JSON.stringify(body?.store ?? {}));
  return NextResponse.json({ store: await writeCopy(name, incoming) }, fresh);
}
