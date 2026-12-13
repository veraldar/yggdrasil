/**
 * POST /api/t/auth/mfa { mfa_ticket, totp | recovery } — the second factor (the trunk's
 * /t/auth/mfa): 200 { ok, exp, access_token } + session cookies, 401 { error } otherwise.
 */
import { NextResponse } from 'next/server';
import { consoleMfa, takeSession, SESSION_COOKIE } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await consoleMfa(String(body?.mfa_ticket || ''), body?.totp ? String(body.totp) : undefined, body?.recovery ? String(body.recovery) : undefined);
  const status = (r.status as number) || 200;
  if (status !== 200) return NextResponse.json({ error: r.error }, { status, headers: NO_STORE });
  const session = takeSession(r);
  const res = NextResponse.json({ ok: true, exp: r.exp, access_token: r.access_token }, { headers: NO_STORE });
  const base = { httpOnly: true, sameSite: 'strict' as const, path: '/api/t', secure: process.env.NODE_ENV === 'production' };
  if (session) {
    res.cookies.set(SESSION_COOKIE, session.refresh, { ...base, maxAge: 30 * 86400 });
    res.cookies.set('oz_access', session.access, { ...base, maxAge: Math.round(session.accessExp / 1000) });
  }
  return res;
}
