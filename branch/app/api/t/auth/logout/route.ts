/**
 * POST /api/t/auth/logout — retire the console session (the trunk's /t/auth/logout):
 * { ok: true, next: '/pair' } (ap's sign-in face IS the pair/claim onboarding) + cookie clears.
 */
import { NextResponse } from 'next/server';
import { consoleLogout, SESSION_COOKIE } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const r = await consoleLogout();
  const res = NextResponse.json({ ok: true, next: '/pair' }, { headers: NO_STORE });
  const base = { httpOnly: true, sameSite: 'strict' as const, path: '/api/t', secure: process.env.NODE_ENV === 'production' };
  res.cookies.set(SESSION_COOKIE, '', { ...base, maxAge: 0 });
  res.cookies.set('oz_access', '', { ...base, maxAge: 0 });
  return res;
}
