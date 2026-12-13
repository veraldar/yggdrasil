/**
 * POST /api/t/pair/qr — mint a pairing QR from the admin face (the trunk's /t/pair/qr): ap's own
 * registry (mintPairCode + bridgeIdentity), the trunk's shape { qr_svg, expires_in, url }. ALSO
 * the per-code GET/DELETE below (the face's countdown + regenerate). Device/admin auth
 * (adminOrDevice), never public.
 */
import { NextResponse } from 'next/server';
import { adminConsoleOrDevice } from '@/lib/console';
import { consoleQrMint } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await adminConsoleOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  const mint = await consoleQrMint();
  return NextResponse.json(mint, { headers: NO_STORE });
}
