/** GET /api/skins → the home brain's `GET /skins`: the installed packs
 *  `[{ id, sha256, kind, name, looks, version, … }]`. An older brain (no route) answers
 *  `{ available: false, skins: [] }` with 200, so the look page can say so in one plain line. */
import { NextResponse } from 'next/server';
import { ocRaw } from '@/lib/oc';
import { NO_STORE } from '@/lib/pairing';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  try {
    const r = await ocRaw('/skins');
    if (r.status === 404 || r.status === 405 || r.status === 501) {
      await r.text().catch(() => '');
      return NextResponse.json({ available: false, skins: [] }, { headers: NO_STORE });
    }
    const d = (await r.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
    if (!r.ok)
      return NextResponse.json(d ?? { error: `brain ${r.status}` }, {
        status: r.status,
        headers: NO_STORE,
      });
    const skins = Array.isArray(d)
      ? d
      : Array.isArray((d as Record<string, unknown> | null)?.skins)
        ? (d as { skins: unknown[] }).skins
        : [];
    return NextResponse.json({ available: true, skins }, { headers: NO_STORE });
  } catch {
    return NextResponse.json(
      { error: 'the brain did not answer' },
      { status: 502, headers: NO_STORE }
    );
  }
}
