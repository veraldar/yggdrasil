/**
 * DELETE → drops one provider on a root (`DELETE /root/<root>/provider/<name>`). The key lived on
 * that root only; nothing is kept at home.
 */
import { NextResponse } from 'next/server';
import { badRoot, brainSave, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ root: string; name: string }> }
) {
  const no = await gate(req);
  if (no) return no;
  const { root: rawRoot, name } = await ctx.params;
  const root = await rootParam({ params: Promise.resolve({ root: rawRoot }) });
  if (!root) return badRoot();
  if (!NAME.test(name)) {
    return NextResponse.json({ error: 'bad provider name' }, { status: 400 });
  }
  return brainSave(root, `/root/${encodeURIComponent(root)}/provider/${encodeURIComponent(name)}`, {
    method: 'DELETE',
    timeoutMs: 12_000,
  });
}
