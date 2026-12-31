/**
 * GET → the whole tree: `home` (this hub's own root: name, os, cpus, mem_gb, running, main — the
 * brain's GET /root) and `roots`, the others: the machines joined to this hub (id, name, os, host,
 * joined_at, delivered_at, wg_fp; removed ones left out) with the brain's word on each merged in
 * (reachable, seen, running, models, main, main_proxy, build, behind: it runs another build than
 * the hub brain), then the roots only the brain knows
 * (static peers). The gate: lib/admin.ts rootsGate.
 */
import { seen } from '@/lib/branch-limits';
import { NextResponse } from 'next/server';
import { NO_STORE } from '@/lib/pairing';
import { listPendingJoins, rootsOverview } from '@/lib/roots';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const tree = await rootsOverview();
  return NextResponse.json(
    { ...tree, roots: seen(req, tree.roots, (r) => r.id), joins: listPendingJoins() },
    { headers: NO_STORE }
  );
}
