/**
 * Trunk-contract adapter: PATCH /api/t/devices/:id { name } | { role } — rename via
 * renameDevice (any live device — the shell lets everyone rename theirs); role moves are
 * admin-only on the trunk, and every ap device IS admin → accepted with a no-op. DELETE
 * /api/t/devices/:id {} — revokeDevice (adminOrDevice, like ap's own DELETE /api/pair/devices).
 * Shapes: 200 {} | 404 { error } — the shell reads the status and refreshes the list.
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { renameDevice, revokeDevice } from '@/lib/devices';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  if (typeof body?.name === 'string') {
    const name = body.name.trim().slice(0, 40);
    if (!name) return NextResponse.json({ error: 'name required' }, { status: 400 });
    const ok = await renameDevice(id, name);
    return NextResponse.json(ok ? {} : { error: 'no such device' }, {
      status: ok ? 200 : 404,
      headers: NO_STORE,
    });
  }
  // role: every ap device is admin (ap has no member roles) — accepted, nothing to change
  return NextResponse.json({}, { headers: NO_STORE });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const { id } = await ctx.params;
  const ok = await revokeDevice(id);
  return NextResponse.json(ok ? { revoked: true } : { error: 'no such device' }, {
    status: ok ? 200 : 404,
    headers: NO_STORE,
  });
}
