/**
 * POST /api/t/account/password { current, new } — change the console password (the trunk's
 * /t/account/password). Console law.
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { changePassword, consoleWho } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await consoleWho(cookieOf(req, 'oz_access')))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'login' }, { status: 401, headers: NO_STORE });
  }
  const body = await req.json().catch(() => ({}));
  const r = await changePassword(String(body?.current || ''), String(body?.new || ''));
  return NextResponse.json(r.ok ? { ok: true } : { error: r.error }, { status: (r.status as number) || 200, headers: NO_STORE });
}
