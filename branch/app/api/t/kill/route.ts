/**
 * Trunk-contract adapters: POST /api/t/kill { lockdown } — ap's own kill-switch (lib/devices
 * killSwitch: every device revoked, every code burned, epoch bumped — the bridge severs the
 * live peers), response shape the shell reads: { killed: true } on 200, 403 { step_up: true }
 * never (ap has no step-up — the shell's fresh gate is satisfied at /api/t/devices). POST
 * /api/t/unclaim { confirm } — NO ap analog: unclaiming this hub is the server's own action
 * (out of scope here, the danger row is hidden below); the shape is still honest: 404 with the
 * plain word.
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { killSwitch } from '@/lib/devices';
import { NO_STORE, clearDeviceCookies } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const out = await killSwitch();
  return clearDeviceCookies(NextResponse.json({ killed: true, ...out }, { headers: NO_STORE }));
}
