/** GET /api/mods → the home brain's `GET /mods`: the app library. A brain from before apps answers
 *  `{ available: false, mods: [] }` with 200, and no page shows anything of apps. */
import { answer, modBrain, noRoute, pass, silent } from '@/lib/mod-routes';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const r = await modBrain('/mods');
  if (!r) return silent();
  if (noRoute(r)) return answer({ available: false, mods: [] });
  if (r.status !== 200) return pass(r);
  return answer({ available: true, mods: Array.isArray(r.body?.mods) ? r.body.mods : [] });
}
