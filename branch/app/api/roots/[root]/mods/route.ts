/** GET | PUT /api/roots/<root>/mods → the home brain's `/root/<name>/mods`: what that root has on and may read, and one
 *  change at a time (`on`, `off`, `grant`, `revoke`). A root whose brain has no such route answers 409 `needs_update`. */
import { MOD_ID, answer, jsonBody, modBrain, noRoute, pass, silent } from '@/lib/mod-routes';
import { needsUpdate, rootLacksRoute } from '@/lib/root-outdated';
import { badRoot, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function forward(root: string, init: { method?: string; body?: unknown }) {
  const r = await modBrain(`/root/${encodeURIComponent(root)}/mods`, { ...init, timeoutMs: 15_000 });
  if (!r) return silent();
  if (noRoute(r) || rootLacksRoute(r.status, r.body?.error))
    return answer({ error: needsUpdate(root), needs_update: true }, 409);
  return pass(r);
}

export async function GET(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  return root ? forward(root, {}) : badRoot();
}

export async function PUT(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const b = await jsonBody(req);
  const id = typeof b?.id === 'string' && MOD_ID.test(b.id) ? b.id : null;
  const perm = typeof b?.perm === 'string' && b.perm.length <= 200 ? b.perm : null;
  const sha256 = typeof b?.sha256 === 'string' && /^[0-9a-f]{64}$/.test(b.sha256) ? b.sha256 : null;
  const body =
    !id ? null
    : b!.op === 'on' && sha256 ? { op: 'on', id, sha256 }
    : b!.op === 'off' ? { op: 'off', id }
    : (b!.op === 'grant' || b!.op === 'revoke') && perm ? { op: b!.op, id, perm }
    : null;
  if (!body) return answer({ error: 'one change: on, off, grant or revoke' }, 400);
  return forward(root, { method: 'PUT', body });
}
