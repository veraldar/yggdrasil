/** POST /api/mods/<id>/ticket {root, perm} → `{ticket}`: "allow once", held in the home brain's memory only. */
import { mayNot } from '@/lib/branch-limits';
import { MOD_ID, ROOT_WORD, answer, jsonBody, modBrain, pass } from '@/lib/mod-routes';
import { canonRootId } from '@/lib/roots';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const { id } = await ctx.params;
  const b = await jsonBody(req);
  if (!MOD_ID.test(id) || !b || typeof b.root !== 'string' || !ROOT_WORD.test(b.root) || typeof b.perm !== 'string' || b.perm.length > 200)
    return answer({ error: 'bad request' }, 400);
  const shut = mayNot(req, 'patch', b.root);
  if (shut) return shut;
  return pass(await modBrain(`/mods/${id}/ticket`, { method: 'POST', body: { root: await canonRootId(b.root), perm: b.perm } }));
}
