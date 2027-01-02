/** GET → which model does which job on one root (`GET /root/<root>/uses`): answered from the brain's memory, so the settings page never
 *  waits for a model server. A root whose brain is older answers 409 `outdated`. */
import { badRoot, brainRead, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  return brainRead(root, `/root/${encodeURIComponent(root)}/uses`, 10_000);
}
