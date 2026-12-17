/**
 * PUT → saves one role into my defaults (`PUT /defaults/role/<name>`); `{apply: true}` also writes the
 * new value to every reachable root whose field still equals the old default and answers
 * {role, default, applied: {<root>: "ok" | "set here" | "<error>"}}.
 * DELETE → removes it from my defaults. Home only (the brain refuses it from a peer).
 */
import { NextResponse } from 'next/server';
import { brain, gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NAME = /^[A-Za-z0-9_-]{1,40}$/;

type Ctx = { params: Promise<{ name: string }> };

export async function PUT(req: Request, ctx: Ctx) {
  const no = await gate(req);
  if (no) return no;
  const { name } = await ctx.params;
  if (!NAME.test(name)) return NextResponse.json({ error: 'bad role name' }, { status: 400 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'nothing to save' }, { status: 400 });
  }
  // `apply` walks every root through the peer links: give it time
  return brain(`/defaults/role/${encodeURIComponent(name)}`, {
    method: 'PUT',
    body,
    timeoutMs: 30_000,
  });
}

export async function DELETE(req: Request, ctx: Ctx) {
  const no = await gate(req);
  if (no) return no;
  const { name } = await ctx.params;
  if (!NAME.test(name)) return NextResponse.json({ error: 'bad role name' }, { status: 400 });
  return brain(`/defaults/role/${encodeURIComponent(name)}`, {
    method: 'DELETE',
    timeoutMs: 12_000,
  });
}
