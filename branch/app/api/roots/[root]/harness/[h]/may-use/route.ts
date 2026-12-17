/**
 * PUT {on} → whether a root may use a harness (`PUT /root/<root>/harness/<h>/may-use`). Off = no
 * session on that root starts on it; the program's own sign-in is not touched. `root` cannot go off.
 */
import { NextResponse } from 'next/server';
import { badRoot, brainSave, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NAME = /^[a-z0-9_-]{1,32}$/;

export async function PUT(req: Request, ctx: { params: Promise<{ root: string; h: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const { root: rawRoot, h } = await ctx.params;
  const root = await rootParam({ params: Promise.resolve({ root: rawRoot }) });
  if (!root) return badRoot();
  if (!NAME.test(h)) return NextResponse.json({ error: 'bad harness name' }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { on?: unknown } | null;
  if (!body || typeof body.on !== 'boolean') {
    return NextResponse.json({ error: 'nothing to save: {on: true|false}' }, { status: 400 });
  }
  return brainSave(
    root,
    `/root/${encodeURIComponent(root)}/harness/${encodeURIComponent(h)}/may-use`,
    { method: 'PUT', body: { on: body.on }, timeoutMs: 12_000 }
  );
}
