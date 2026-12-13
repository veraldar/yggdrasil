/**
 * GET /api/t/account — the account view (the trunk's account::view): the face's account page and
 * the devices face's step-up wording. Console law first, device law falls back to the honest
 * minimal view (ap's device face shows 'owner' with no email account behind it).
 */
import { NextResponse } from 'next/server';
import { cookieOf, adminOrDevice } from '@/lib/admin';
import { consoleAccountView, consoleWho } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  if (await consoleWho(cookieOf(req, 'oz_access'))) {
    return NextResponse.json(await consoleAccountView(), { headers: NO_STORE });
  }
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json(
    { account: { email: 'owner', role: 'admin' }, methods: ['password'], totp: { enabled: false }, recovery_left: 0, providers: [] },
    { headers: NO_STORE }
  );
}
