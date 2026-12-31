/** POST /api/mods/<id>/call {root, call, args, ticket?} → the home brain, which is the one judge: it checks that the app is
 *  on for that root, that its pack names the permission and that a grant or a live ticket exists, then reads and trims. */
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
  if (!MOD_ID.test(id) || !b || typeof b.root !== 'string' || !ROOT_WORD.test(b.root) || typeof b.call !== 'string' || b.call.length > 40)
    return answer({ ok: false, error: 'bad_args' }, 400);
  const shut = mayNot(req, 'post', b.root);
  if (shut) return shut;
  const body = {
    root: await canonRootId(b.root),
    call: b.call,
    args: b.args && typeof b.args === 'object' ? b.args : {},
    ...(typeof b.ticket === 'string' && b.ticket.length <= 200 ? { ticket: b.ticket } : {}),
  };
  // net.get has 8 s of its own at the brain, the sessions of every root 1.5 s each
  return pass(await modBrain(`/mods/${id}/call`, { method: 'POST', body, timeoutMs: 20_000 }));
}
