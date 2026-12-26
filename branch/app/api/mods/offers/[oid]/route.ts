/** PUT /api/mods/offers/<oid> {state:"dismissed"} → the home brain (the owner's "not now"). */
import { answer, jsonBody, modBrain, pass } from '@/lib/mod-routes';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PUT(req: Request, ctx: { params: Promise<{ oid: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const { oid } = await ctx.params;
  const b = await jsonBody(req);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(oid) || b?.state !== 'dismissed') return answer({ error: 'bad request' }, 400);
  return pass(await modBrain(`/mods/offers/${oid}`, { method: 'PUT', body: { state: 'dismissed' } }));
}
