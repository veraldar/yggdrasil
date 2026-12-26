/** GET /api/mods/offers[?root=<root>] → the home brain's offers (all of them, or those made for one root): what the card
 *  under a root's message is drawn from. */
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
  const r = await modBrain(root ? `/mods/offers?root=${encodeURIComponent(await canonRootId(root))}` : '/mods/offers');
  if (!r) return silent();
  if (noRoute(r)) return answer({ offers: [] });
  return pass(r);
}
