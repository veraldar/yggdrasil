/**
 * POST /api/t/account/recovery/regenerate — fresh recovery codes, shown once (the trunk's
 * recovery_regenerate). Console law.
 */
import { NextResponse } from 'next/server';
import { cookieOf } from '@/lib/admin';
import { consoleWho, recoveryRegenerate } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await consoleWho(cookieOf(req, 'oz_access')))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'login' }, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json(await recoveryRegenerate(), { headers: NO_STORE });
}
