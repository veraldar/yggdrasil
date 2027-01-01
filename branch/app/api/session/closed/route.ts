import { seenSessions } from '@/lib/branch-limits';
import { NextResponse } from 'next/server';
import { ocFetch } from '@/lib/oc';
import { sharedClosed } from '@/lib/oc-cache';
import { CLOSED_PAGE, closedAt, closedRows, closedUnder } from '@/lib/session-close';
import type { Pickable } from '@/lib/session-list-pick';
import { treeFields } from '@/lib/session-tree-fields';

export const dynamic = 'force-dynamic';

type Closed = Pickable & { time?: { archived?: number }; engine?: unknown; harness?: unknown; todo?: unknown };

async function readClosed() {
  const all = (await ocFetch('/session')) as Closed[];
  const under = closedUnder(all);
  return closedRows(all).map((s) => ({
    id: s.id,
    title: s.title || s.id,
    parentId: null,
    ...treeFields(s),
    preview: '',
    updated: s.time?.updated || 0,
    // the row shows, and is ordered by, when it was closed
    userAt: closedAt(s),
    closedBelow: under(s.id),
  }));
}

/** GET /api/session/closed?limit=N → {total, rows}: the closed sessions, the latest close first
 *  (12-30). The list itself carries at most 25 rows and open ones win them, so the closed ones
 *  have their own call, made with the list and again when more are asked for. `limit=0`: the count. */
export async function GET(req: Request) {
  try {
    const n = Number(new URL(req.url).searchParams.get('limit') ?? CLOSED_PAGE);
    const limit = Number.isInteger(n) && n >= 0 ? Math.min(n, 2000) : CLOSED_PAGE;
    const rows = await seenSessions(req, await sharedClosed(readClosed), (s) => [s.id]);
    return NextResponse.json({ total: rows.length, rows: rows.slice(0, limit) });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
