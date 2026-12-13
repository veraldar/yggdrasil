/**
 * GET /api/t/me — who is signed in, in the trunk's /t/me shape, under ap's TWO laws: the CONSOLE
 * account (oz_access cookie / Bearer — the claim/login faces) first, else ap's device/admin law
 * (the devices face). The shell's whoami() reads data.account on every face.
 */
import { NextResponse } from 'next/server';
import { cookieOf, signedInDevice } from '@/lib/admin';
import { consoleWho } from '@/lib/console';
import { listDevices } from '@/lib/devices';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const console_ = await consoleWho(cookieOf(req, 'oz_access'));
  if (console_) {
    return NextResponse.json(
      {
        account: { id: 'console', email: console_.email, role: 'admin' },
        device: null,
        trunk: { id: 'ap', host: process.env.BIFROST_HOST_NAME || 'ap', url: process.env.BIFROST_PUBLIC_URL || '' },
        token: { exp: 0, rgn: 'local' },
        has_roots: false,
      },
      { headers: NO_STORE }
    );
  }
  const who = await signedInDevice(req);
  if (!who.ok) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  const { devices } = await listDevices();
  const dev = devices.find((d) => d.id === who.id);
  if (!dev || dev.revoked) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401, headers: NO_STORE });
  }
  return NextResponse.json(
    {
      account: { id: 'owner', email: 'owner', role: 'admin' },
      device: {
        id: dev.id,
        name: dev.name,
        role: 'admin',
        created_via: 'pair',
        created_at: new Date(dev.created).getTime(),
        last_seen: new Date(dev.lastSeen).getTime(),
        revoked_at: dev.revokedAt ? new Date(dev.revokedAt).getTime() : null,
      },
      trunk: { id: 'ap', host: process.env.BIFROST_HOST_NAME || 'ap', url: process.env.BIFROST_PUBLIC_URL || '' },
      token: { exp: 0, rgn: 'local' },
      has_roots: false,
    },
    { headers: NO_STORE }
  );
}
