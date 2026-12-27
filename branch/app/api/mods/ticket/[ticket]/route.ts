/** DELETE /api/mods/ticket/<ticket>: the page that was allowed once has closed. */
import { answer, modBrain, pass } from '@/lib/mod-routes';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function DELETE(req: Request, ctx: { params: Promise<{ ticket: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const { ticket } = await ctx.params;
  if (!/^[A-Za-z0-9._~-]{1,200}$/.test(ticket) || ticket === '.' || ticket === '..') return answer({ error: 'bad request' }, 400);
  return pass(await modBrain(`/mods/ticket/${ticket}`, { method: 'DELETE' }));
}
