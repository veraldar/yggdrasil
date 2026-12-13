/**
 * Trunk-contract adapter: POST /api/t/step-up { totp | recovery } → { ok: true } — ap has no
 * second factor store (no step-up): the shell's step-up flow is satisfied by the fresh gate
 * (fresh: true at /api/t/devices), so this only ever confirms and clears the sheet.
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const dynamicParams = false;
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
