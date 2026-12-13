/**
 * POST /api/t/auth/mfa/options { mfa_ticket } — what second factor a pending sign-in wants (the
 * trunk's account::mfa_options): { via, enroll? }. ap: the authenticator (totp).
 */
import { NextResponse } from 'next/server';
import { readStore } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const s = await readStore();
  const t = s.mfaTicket;
  if (!t || t.ticket !== String(body?.mfa_ticket || '') || t.exp <= Date.now()) {
    return NextResponse.json({ error: 'that sign-in expired — start again' }, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json({ via: t.via, enroll: t.enroll || null }, { headers: NO_STORE });
}
