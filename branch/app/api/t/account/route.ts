/**
 * Trunk-contract adapter: GET /api/t/account — the sign-in methods this install has, in the
 * shell's shape (drives the step-up wording and the unclaim proof label). ap has no email
 * accounts and no TOTP: methods: ['password'] is the honest minimal shape; account:
 * { email: 'owner' } labels the face's owner pill.
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  return NextResponse.json(
    { account: { email: 'owner' }, methods: ['password'] },
    { headers: NO_STORE }
  );
}
