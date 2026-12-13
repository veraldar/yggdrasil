/**
 * POST /api/t/auth/login { email, password } — the trunk's /t/auth/login shape: 200
 * { ok: true, exp, access_token } + session cookies, or 401 { error, mfa_ticket } when the
 * authenticator is enrolled (the face then posts /t/auth/mfa). Public: this IS onboarding
 * (rate-limited by the device gate like /api/pair).
 */
import { NextResponse } from 'next/server';
import { consoleLogin, takeSession, SESSION_COOKIE } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await consoleLogin(String(body?.email || ''), String(body?.password || ''));
  const status = (r.status as number) || 200;
  if (status !== 200) {
    return NextResponse.json({ error: r.error, ...(r.mfa_ticket ? { mfa_ticket: r.mfa_ticket } : {}) }, { status, headers: NO_STORE });
  }
  const session = takeSession(r);
  const res = NextResponse.json({ ok: true, exp: r.exp, access_token: r.access_token }, { headers: NO_STORE });
  const base = { httpOnly: true, sameSite: 'strict' as const, path: '/api/t', secure: process.env.NODE_ENV === 'production' };
  if (session) {
    res.cookies.set(SESSION_COOKIE, session.refresh, { ...base, maxAge: 30 * 86400 });
    res.cookies.set('oz_access', session.access, { ...base, maxAge: Math.round(session.accessExp / 1000) });
  }
  return res;
}
