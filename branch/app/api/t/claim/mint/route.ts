/**
 * POST /api/t/claim/mint — the box console mints a claim link (ap's analog of `trunk-ctl
 * claim-link`): admin law only (BIFROST_ADMIN_TOKEN / loopback console — lib/admin adminOk).
 * { ticket, url, expires_in } — the URL opens /claim#t=… (the trunk's own shape).
 */
import { NextResponse } from 'next/server';
import { adminOk } from '@/lib/admin';
import { mintClaim } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!adminOk(req)) {
    return NextResponse.json({ error: 'claim links come from the box console (or BIFROST_ADMIN_TOKEN)' }, { status: 403, headers: NO_STORE });
  }
  return NextResponse.json(await mintClaim(), { headers: NO_STORE });
}
