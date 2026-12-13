/**
 * POST /api/t/auth/refresh — rotate the CONSOLE session (the trunk's /t/auth/refresh): the
 * oz_session cookie's refresh credential → fresh access cookie + { ok, exp, access_token }.
 * NOT ap's device refresh (that is /api/pair/refresh — ap-config maps the DEVICE face's refresh
 * there; the console faces' refresh lands here).
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { consoleRefresh, takeAccess, SESSION_COOKIE } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const raw = cookieOf(req, SESSION_COOKIE);
  const r = await consoleRefresh(raw);
  if ((r.status as number) === 401) {
    return NextResponse.json({ error: r.error, reauth: 'login' }, { status: 401, headers: NO_STORE });
  }
  const access = takeAccess(r);
  const res = NextResponse.json({ ok: true, exp: r.exp, access_token: r.access_token }, { headers: NO_STORE });
  const base = { httpOnly: true, sameSite: 'strict' as const, path: '/api/t', secure: process.env.NODE_ENV === 'production' };
  if (access) res.cookies.set('oz_access', access, { ...base, maxAge: 15 * 60 });
  return res;
}
