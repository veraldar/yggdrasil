/**
 * POST /api/t/pair/redeem { token } — the PHONE side of the QR (the trunk's pair::redeem): the
 * fragment's credential is redeemed against ap's OWN registry (claimPairCode — one-time, expired
 * 410, replay 410), device cookies set, the trunk's shape returned:
 * { device: { name, role }, next } (the face then opens `next` — ap: `/`, the tree, after the
 * app's own gate; the trunk names its own next the same way).
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { claimPairCode } from '@/lib/devices';
import { NO_STORE, ensureMain, setDeviceCookies } from '@/lib/pairing';
import { regionOfReq } from '@/lib/region';
import { handOverRoots } from '@/lib/roots';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const r = await claimPairCode(
    String(body?.token || ''),
    'phone',
    regionOfReq(req),
    cookieOf(req, 'bifrost_refresh') || undefined,
    handOverRoots
  );
  if (!r.ok) {
    return NextResponse.json(
      { error: r.why === 'used' ? 'This QR is not valid any more.' : r.why === 'expired' ? 'This QR expired.' : 'This QR is not valid.' },
      { status: 410, headers: NO_STORE }
    );
  }
  const main = await ensureMain();
  const res = NextResponse.json(
    {
      device: { name: r.name, role: 'admin' },
      next: '/',
      main,
    },
    { headers: NO_STORE }
  );
  return setDeviceCookies(req, res, r);
}
