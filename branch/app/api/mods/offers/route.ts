/** GET /api/mods/offers[?root=<root>] → the home brain's offers (all of them, or those made for one root): what the card
 *  under a root's message is drawn from. */
import { mayNot, seen } from '@/lib/branch-limits';
import { ROOT_WORD, answer, modBrain, noRoute, pass, silent } from '@/lib/mod-routes';
import { canonRootId } from '@/lib/roots';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const root = new URL(req.url).searchParams.get('root') ?? '';
  if (root && !ROOT_WORD.test(root)) return answer({ error: 'not a root name' }, 400);
  const id = root && (await canonRootId(root));
  const shut = id && mayNot(req, 'get', id);
  if (shut) return shut;
  const r = await modBrain(id ? `/mods/offers?root=${encodeURIComponent(id)}` : '/mods/offers');
  if (!r) return silent();
  if (noRoute(r)) return answer({ offers: [] });
  if (r.status !== 200 || !Array.isArray(r.body?.offers)) return pass(r);
  // an offer is made for one root: only those of the roots this branch sees
  return answer({ ...r.body, offers: seen(req, r.body.offers as Array<{ for?: string }>, (o) => o.for) });
}
