/**
 * POST /api/t/claim/approve { ticket } — the claim flow's approve (the trunk's claim::approve):
 * the person at the browser confirms the link the console minted → { ok: true } | 401.
 */
import { NextResponse } from 'next/server';
import { claimApprove } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await claimApprove(String(body?.ticket || ''));
  return NextResponse.json(r.ok ? { ok: true } : { error: 'the ticket is not open' }, { status: r.ok ? 200 : 401, headers: NO_STORE });
}
