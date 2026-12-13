/**
 * POST /api/t/claim/totp { ticket } — the authenticator enrollment view (the trunk's
 * /t/claim/totp): { qr_svg, secret } for the ticket's mandatory enrollment.
 */
import { NextResponse } from 'next/server';
import { enrollTotp } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const v = await enrollTotp(String(body?.ticket || ''));
  if (!v) return NextResponse.json({ error: 'this claim link no longer carries an enrollment' }, { status: 401, headers: NO_STORE });
  return NextResponse.json(v, { headers: NO_STORE });
}
