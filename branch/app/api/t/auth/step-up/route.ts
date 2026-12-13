/**
 * POST /api/t/auth/step-up — ap has no step-up (the device face's fresh gate is always true);
 * for the CONSOLE faces this is a no-op confirmation: { ok: true } when a session is present.
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { consoleWho } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const who = await consoleWho(cookieOf(req, 'oz_access'));
  if (!who) return NextResponse.json({ error: 'unauthorized', reauth: 'login' }, { status: 401, headers: NO_STORE });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
