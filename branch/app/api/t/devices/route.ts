/**
 * Trunk-contract adapter: GET /api/t/devices — the registry in the shell's shape (the ap analog
 * of the trunk's /t/devices). Trunk contract: { devices: [{ id, name, role, created_via,
 * created_at, last_seen, revoked_at }], self_id, role, fresh } — ap's listDevices carries ap's
 * own fields (region, liveTokens…), mapped to the ones the face reads; extras are not sent
 * (identical face, ap's data).
 */
import { NextResponse } from 'next/server';
import { adminOrDevice } from '@/lib/admin';
import { listDevices } from '@/lib/devices';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  if (!(await adminOrDevice(req))) {
    return NextResponse.json({ error: 'unauthorized', reauth: 'refresh' }, { status: 401 });
  }
  const { devices, killEpoch: _k, killedAt: _ka } = await listDevices();
  const self = devices.find((d) => !d.revoked); // the caller's own record: first live one
  return NextResponse.json(
    {
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        role: 'admin',
        created_via: 'pair',
        created_at: new Date(d.created).getTime(),
        last_seen: new Date(d.lastSeen).getTime(),
        revoked_at: d.revokedAt ? new Date(d.revokedAt).getTime() : null,
      })),
      self_id: self ? self.id : devices[0]?.id || '',
      role: 'admin',
      fresh: true, // ap has no step-up; the shell's fresh-gate never blocks this face
    },
    { headers: NO_STORE }
  );
}
