/**
 * POST /api/t/auth/totp/confirm { ticket, code } — confirm the enrollment (the trunk's
 * claim_totp_confirm): the authenticator is ON, recovery codes exist → { ok, recovery_codes }.
 */
import { NextResponse } from 'next/server';
import { confirmTotpEnroll } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await confirmTotpEnroll(String(body?.ticket || ''), String(body?.code || ''));
  return NextResponse.json(r.ok ? r : { error: r.error }, { status: (r.status as number) || (r.ok ? 200 : 401), headers: NO_STORE });
}
