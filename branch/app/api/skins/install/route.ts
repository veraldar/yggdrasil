/** POST /api/skins/install { line } → the home brain's `POST /skins/install` (home only): installs one
 *  registry line (spec §7). The brain fetches the pinned commit with its own git credentials — the phone
 *  never fetches anything. The registry itself is read by the brain too (GET /api/skins/registry). */
import { NextResponse } from 'next/server';
import { brain, gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const body = (await req.json().catch(() => null)) as { line?: unknown } | null;
  let line: unknown = body?.line;
  if (typeof line === 'string') {
    try {
      line = JSON.parse(line);
    } catch {
      return NextResponse.json({ error: 'the registry line is not JSON' }, { status: 400 });
    }
  }
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    return NextResponse.json({ error: 'a registry line is required' }, { status: 400 });
  }
  return brain('/skins/install', { method: 'POST', body: { line }, timeoutMs: 120_000 });
}
