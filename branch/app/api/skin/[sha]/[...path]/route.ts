/** GET /api/skin/<sha256>/<path> — one file of an installed skin pack, by pack hash (spec §1, §7.1).
 *  The bytes are the home brain's (`GET /skin/<sha>/<path>`); the host verifies the pack hash before it
 *  serves any file and adds the CSP of the pack's kind. See lib/skin/library.ts. */
import { serveFile } from '@/lib/skin/library';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<{ sha: string; path: string[] }> }) {
  const { sha, path } = await ctx.params;
  let p: string;
  try {
    p = (path || []).map(decodeURIComponent).join('/');
  } catch {
    return new Response('bad path', { status: 400 });
  }
  return serveFile(req, sha, p);
}
