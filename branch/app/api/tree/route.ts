/** GET /api/tree → the brain's GET /tree: one row per session
 *  {id, title, parentID, agent, model, card, archived, busy, depth, inbox,
 *  updated}, parents first. Cheap (no transcripts) — the session page reads
 *  its own card from it and links `→ <title>` route tags against it. A brain
 *  without /tree (opencode, an older yggdrasil) answers 502 — the page then
 *  simply shows nothing new. Gzipped: every session's card is over 1 MB of JSON
 *  (12-25: a third of all bytes on the phone's pinned channel), and Next does
 *  not compress what a route answers here. */
import { seenSessions } from '@/lib/branch-limits';
import { NextResponse } from 'next/server';
import { maybeGzip } from '@/lib/artifact-gzip';
import { ocFetch } from '@/lib/oc';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const all = await ocFetch('/tree');
    const rows = await seenSessions(req, Array.isArray(all) ? (all as { id: string }[]) : [], (s) => [s.id]);
    const raw = new TextEncoder().encode(JSON.stringify(rows));
    const gz = await maybeGzip(req.headers.get('accept-encoding'), 'application/json', raw);
    return new Response(new Uint8Array(gz ?? raw), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        Vary: 'Accept-Encoding',
        ...(gz ? { 'Content-Encoding': 'gzip' } : {}),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
