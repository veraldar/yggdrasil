/**
 * Trunk-contract adapter: POST /api/t/unclaim { confirm } — NO ap analog: unclaiming the whole
 * hub (account + registry + day-one state) is the SERVER's own action (trunk-ctl on ljoolq).
 * The face's button stays disabled-shaped honest here: 403 { error, why: 'server-side' }.
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  return NextResponse.json(
    { error: 'unclaiming this hub is done on the server (trunk-ctl), not from a device', why: 'server-side' },
    { status: 403, headers: NO_STORE }
  );
}
