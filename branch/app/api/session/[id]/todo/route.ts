/** GET /api/session/[id]/todo → {items}: a lead's kept to-do list, each worker under what it is called now
 *  (lib/todo.ts). The brain's own `/session/:id/todo` answers for any list its own engine keeps; only a record
 *  that says `todo` (the lead tools) is shown here. */
import { NextResponse } from 'next/server';
import { seenSessions } from '@/lib/branch-limits';
import { PIN_HEADER, ocFetch, resolveId, sessionGone } from '@/lib/oc';
import { todoCount, todoItems } from '@/lib/todo';

export const dynamic = 'force-dynamic';

type Info = { id: string; title?: string };

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const sid = await resolveId(id, req.headers.get(PIN_HEADER));
    const me = (await ocFetch(`/session/${sid}`)) as { todo?: unknown };
    if (!todoCount(me.todo)) return NextResponse.json({ items: [] });
    const [list, all] = await Promise.all([
      ocFetch(`/session/${sid}/todo`),
      ocFetch('/session') as Promise<Info[]>,
    ]);
    // a branch held to some roots: a worker it may not see is not named
    const seen = new Set((await seenSessions(req, all, (s) => [s.id])).map((s) => s.id));
    const titles = new Map(all.map((s) => [s.id, s.title || '']));
    const unseen = new Set(all.filter((s) => !seen.has(s.id)).map((s) => s.id));
    return NextResponse.json(
      { items: todoItems(list, titles, unseen) },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (e) {
    return sessionGone(e) ?? NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
