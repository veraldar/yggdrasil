/** GET /api/mods → the home brain's `GET /mods`: the app library. A brain from before apps answers
 *  `{ available: false, mods: [] }` with 200, and no page shows anything of apps. */
import { limitsOf } from '@/lib/branch-limits';
import { may } from '@/lib/branch-rules';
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
  // an app says on which roots it is on: only those this branch sees
  const l = limitsOf(req);
  type Mod = { roots?: Record<string, unknown> };
  const mods = (Array.isArray(r.body?.mods) ? (r.body.mods as Mod[]) : []).map((m) =>
    l && m.roots && typeof m.roots === 'object'
      ? { ...m, roots: Object.fromEntries(Object.entries(m.roots).filter(([id]) => may(l, 'get', id))) }
      : m
  );
  return answer({ available: true, mods });
}
