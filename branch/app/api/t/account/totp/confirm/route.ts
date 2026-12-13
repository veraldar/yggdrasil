/**
 * POST /api/t/account/totp/confirm { ticket, code } — pin the fresh authenticator (the trunk's
 * totp_reset_confirm): { ok, recovery_codes } (shown once). Console law.
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { consoleWho, totpResetConfirm } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await consoleWho(cookieOf(req, 'oz_access')))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'login' }, { status: 401, headers: NO_STORE });
  }
  const body = await req.json().catch(() => ({}));
  const r = await totpResetConfirm(String(body?.ticket || ''), String(body?.code || ''));
  return NextResponse.json(r.ok ? r : { error: r.error }, { status: (r.status as number) || (r.ok ? 200 : 401), headers: NO_STORE });
}
