/**
 * POST /api/t/claim/ticket { ticket } — the claim face's ticket info (the trunk's claim::info):
 * 200 { code, via, state, expires_in } | 401 { error, why: 'ticket', ticket: 'expired'|…, fresh }.
 */
import { NextResponse } from 'next/server';
import { claimTicketInfo } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const info = await claimTicketInfo(String(body?.ticket || ''));
  if (!info) return NextResponse.json({ error: 'this claim link is not valid', why: 'ticket', ticket: 'unknown' }, { status: 401, headers: NO_STORE });
  const dead = info.error !== undefined;
  return NextResponse.json(info, { status: dead ? 401 : 200, headers: NO_STORE });
}
