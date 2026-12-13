/**
 * Trunk-contract adapter: GET /api/t/roots — THIS ap's computers in the shell's shape (the ap
 * analog of the trunk's /t/roots). Trunk contract: a bare array of
 * { id, name, hostname, os, arch, version, door, online, last_seen, enrolled_at, revoked_at } —
 * ap's rootsOverview is { home, roots } with its own fields; home (the hub itself) leads the
 * list, mapped like the rest. ap's own gate (roots-route's gate) stays: who may READ the tree
 * here is ap's law, not the face's.
 */
import { NextResponse } from 'next/server';
import { rootsOverview } from '@/lib/roots';
import { gate } from '@/lib/roots-route';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  const { home, roots } = await rootsOverview();
  const seen = new Set<string>();
  const rows: Array<Record<string, unknown>> = [];
  for (const r of [home, ...roots].filter(Boolean) as Array<Record<string, unknown> & {
    id: string;
    name: string;
    os?: string;
    host?: string;
    joined_at?: string | null;
    wg_fp?: string | null;
    reachable?: boolean;
    seen?: string | number | null;
    revoked_at?: string | null;
    build?: string;
  }>) {
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    rows.push({
      id: r.id,
      name: r.name,
      hostname: (r.host as string) || '',
      os: (r.os as string) || '',
      arch: (r.arch as string) || '',
      version: (r.build as string) || '',
      door: true, // ap serves the door itself — every listed computer has one
      online: r.reachable === true,
      last_seen: r.seen ? new Date(r.seen as string | number).getTime() : null,
      enrolled_at: r.joined_at ? new Date(r.joined_at as string).getTime() : null,
      revoked_at: r.revoked_at ? new Date(r.revoked_at as string).getTime() : null,
      wg_fp: r.wg_fp || null,
    });
  }
  return NextResponse.json(rows, { headers: NO_STORE });
}
