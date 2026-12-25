/** GET /api/skins/registry → the home brain's `GET /skins/registry`: the lines of ygg-skin's registry.json
 *  (spec §7), fetched BY THE BRAIN — never by the phone. A brain without the route answers
 *  `{ available: false, lines: [] }` (200): the look page then offers only the
 *  "paste a line" field. `reason`: why the list is empty or may be old (GitHub not reachable), in the brain's plain words. */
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
    const r = await ocRaw('/skins/registry');
    if (!r.ok) {
      await r.text().catch(() => '');
      return NextResponse.json({ available: false, lines: [] }, { headers: NO_STORE });
    }
    const d = (await r.json().catch(() => null)) as Record<string, unknown> | unknown[] | null;
    const lines = Array.isArray(d)
      ? d
      : Array.isArray((d as Record<string, unknown> | null)?.lines)
        ? (d as { lines: unknown[] }).lines
        : [];
    const why = Array.isArray(d) ? null : (d as { reason?: unknown } | null)?.reason;
    const reason = typeof why === 'string' && why ? why.slice(0, 200) : null;
    return NextResponse.json({ available: true, lines, reason }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ available: false, lines: [] }, { headers: NO_STORE });
  }
}
