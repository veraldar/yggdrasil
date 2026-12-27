/** GET → the models one root runs on (`GET /root/<root>/models`): each model server it uses, what that server has in
 *  memory, what it could load, and how fast it is. A root whose brain is older answers 409 `outdated`. */
import { badRoot, brainRead, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  return brainRead(root, `/root/${encodeURIComponent(root)}/models`, 15_000);
}
