/**
 * GET → what can run a session on one root: `root` (built-in) first, then Claude Code ·
 * Antigravity · Copilot · Codex · opencode, each installed / signed in / may use (`GET /root/<root>/harness`).
 * A root whose brain is older answers 409 `outdated`: the page falls back to that root's settings.
 */
import { badRoot, brainRead, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  return brainRead(root, `/root/${encodeURIComponent(root)}/harness`);
}
