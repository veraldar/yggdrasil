/** GET /api/artifacts → every root's artifacts, for the "all roots" view of /artifacts:
 *  `{roots: [{root, label, home, reachable, artifacts}]}`, the home root first, each file under the one root it belongs
 *  to. Home's rows are its own gallery's (GET /api/artifact), the others' come from the brain (`GET /artifacts`). */
import { NextResponse } from 'next/server';
import { maybeGzip } from '@/lib/artifact-gzip';
import { ownRows } from '@/lib/artifact-owners';
import { listArtifacts } from '@/lib/artifacts';
import { ocFetch } from '@/lib/oc';
import { NO_STORE } from '@/lib/pairing';
import { gate } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Shelf = { root: string; label: string; reachable: boolean; artifacts: unknown[] };
type All = { root: string; roots: Shelf[]; copies: Record<string, string> };

export async function GET(req: Request) {
  const no = await gate(req);
  if (no) return no;
  let all: All;
  try {
    all = (await ocFetch('/artifacts', { signal: AbortSignal.timeout(10_000) })) as All;
  } catch (e) {
    return NextResponse.json(
      { error: `the brain did not answer: ${(e as Error).message}` },
      { status: 502, headers: NO_STORE }
    );
  }
  const list = await listArtifacts();
  const roots = all.roots.map((r) => {
    const home = r.root === all.root;
    const artifacts = home ? ownRows(list, { ...r, copies: all.copies }) : r.artifacts;
    return { ...r, home, artifacts };
  });
  const raw = new TextEncoder().encode(JSON.stringify({ roots }));
  const headers: Record<string, string> = {
    ...NO_STORE,
    'Content-Type': 'application/json',
    Vary: 'Accept-Encoding',
  };
  const gz = await maybeGzip(req.headers.get('accept-encoding'), 'application/json', raw);
  if (gz) headers['Content-Encoding'] = 'gzip';
  return new Response(new Uint8Array(gz ?? raw).buffer as ArrayBuffer, { headers });
}
