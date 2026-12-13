/**
 * GET /api/t/state — the trunk's public state probe (the login/claim/walk faces read it): which
 * sign-in methods this install has, which OAuth providers (ap: none — the trunk's own login.html
 * ships them commented out; that precedent), and whether the admin claim exists (drives /walk's
 * first-claim setup). No credential: this IS onboarding surface.
 */
import { NextResponse } from 'next/server';
import { consoleState } from '@/lib/console';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  return NextResponse.json(await consoleState(), { headers: NO_STORE });
}
