/**
 * Trunk-contract adapter: PATCH /api/t/roots/:id { name } — rename a computer (admin-only on
 * the trunk; every ap device is admin). ap's rename surface is the roots file + the brain: lib/
 * roots removeRoot marks revoked in the file then asks the brain; the same pattern here (name in
 * the file first, brain PATCH best-effort). DELETE /api/t/roots/:id {} — removeRoot (exactly
 * ap's remove surface: revoke + brain peer delete). Shapes: 200 {} | 404 | 502 { error }.
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { removeRoot, renameRootFile, ROOT_NAME } from '@/lib/roots';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const name = String(body?.name || '').trim();
  if (!name || !ROOT_NAME.test(name)) {
    return NextResponse.json({ error: 'a name is letters, digits, . _ - (≤ 64)' }, { status: 400 });
  }
  const out = await renameRootFile(id, name);
  return NextResponse.json(out.ok ? {} : { error: out.error || 'no such root' }, {
    status: out.ok ? 200 : 404,
    headers: NO_STORE,
  });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const { id } = await ctx.params;
  const { http, body } = await removeRoot(id);
  return NextResponse.json(body, { status: http, headers: NO_STORE });
}
