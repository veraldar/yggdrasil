/**
 * POST /api/t/claim/begin { code } — the box console's code redeem (the trunk's claim::begin):
 * 200 { ticket, url, expires_in } | 401 { error }. The console mints (mintClaim); this redeems.
 */
import { NextResponse } from 'next/server';
import { redeemClaimCode } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await redeemClaimCode(String(body?.code || ''));
  return NextResponse.json(r.ok ? { ok: true } : { error: 'that claim code is not valid any more' }, { status: r.ok ? 200 : 401, headers: NO_STORE });
}
