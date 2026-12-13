/**
 * POST /api/t/auth/signup { ticket, email, password } — the claim flow's account creation (the
 * trunk's /t/auth/signup): the claim link was approved, the admin sets email + password.
 * 200 { ok: true } — the authenticator enrollment rides the same ticket (claim/totp →
 * auth/totp/confirm, mandatory like the trunk's).
 */
import { NextResponse } from 'next/server';
import { consoleSignup } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await consoleSignup(String(body?.ticket || ''), String(body?.email || ''), String(body?.password || ''));
  return NextResponse.json(r.ok ? { ok: true } : { error: r.error }, { status: (r.status as number) || 200, headers: NO_STORE });
}
