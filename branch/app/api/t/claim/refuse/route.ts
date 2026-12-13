/**
 * POST /api/t/claim/refuse { ticket } — the claim flow's refuse (the trunk's claim::refuse):
 * kills the link → { ok: true }.
 */
import { NextResponse } from 'next/server';
import { claimRefuse } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await claimRefuse(String(body?.ticket || ''));
  return NextResponse.json({ ok: r.ok }, { status: r.ok ? 200 : 401, headers: NO_STORE });
}
