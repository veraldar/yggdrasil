/**
 * POST /api/t/account/totp/reset — a fresh authenticator (the trunk's totp_reset): returns the
 * enrollment QR + secret on a ticket; /api/t/account/totp/confirm pins it. Console law.
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { consoleWho, totpReset } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await consoleWho(cookieOf(req, 'oz_access')))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'login' }, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json(await totpReset(), { headers: NO_STORE });
}
