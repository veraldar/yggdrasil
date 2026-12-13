/**
 * Trunk-contract adapter (owner ruling 12-13: the SAME face as the trunk install's /trunk,
 * separate instance): GET /api/t/me — who is signed in, in the shell's shape. The ap analog of
 * the trunk's /t/me: the device credential from the bifrost_device cookie / Bearer (deviceGate
 * passed it already), resolved through ap's own registry (lib/devices); the "account" label is
 * the owner's word (ap has no email accounts).
 */
import { NextResponse } from 'next/server';
import { signedInDevice } from '@/lib/admin';
import { listDevices } from '@/lib/devices';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const who = await signedInDevice(req);
  if (!who.ok) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const { devices } = await listDevices();
  const dev = devices.find((d) => d.id === who.id);
  if (!dev || dev.revoked) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  return NextResponse.json(
    {
      device: {
        id: dev.id,
        name: dev.name,
        role: 'admin',
        created_via: 'pair',
        created_at: new Date(dev.created).getTime(),
        last_seen: new Date(dev.lastSeen).getTime(),
        revoked_at: dev.revokedAt ? new Date(dev.revokedAt).getTime() : null,
      },
      account: { email: 'owner' },
    },
    { headers: NO_STORE }
  );
}
