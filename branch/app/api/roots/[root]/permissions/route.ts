/**
 * GET → one root's permissions and incognito (lib/permissions.ts; the root's brain owns and enforces
 * them). PATCH → one change, the owner's: the call carries the door header (lib/roots-route brain),
 * and the brain refuses anyone else. Home's are the brain's own (/permissions), another root's go
 * through it (/root/<root>/permissions). A root that is off answers its last known rules
 * (`offline`), and a change there is a 503 that keeps nothing. A root whose brain is older than
 * permissions answers `unsupported`, never a bare error.
 */
import { NextResponse } from 'next/server';
import { NO_STORE } from '@/lib/pairing';
import { hubBrainName } from '@/lib/roots';
import { badRoot, brain, gate, lacksRoute, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ root: string }> };

const pathOf = async (root: string) =>
  root === (await hubBrainName())
    ? '/permissions'
    : `/root/${encodeURIComponent(root)}/permissions`;

const unsupported = () =>
  NextResponse.json({ unsupported: true }, { status: 200, headers: NO_STORE });

export async function GET(req: Request, ctx: Ctx) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const res = await brain(await pathOf(root), { timeoutMs: 9_000 });
  return (await lacksRoute(res)) ? unsupported() : res;
}

export async function PATCH(req: Request, ctx: Ctx) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
  if (!keys.length || keys.some((k) => !['incognito', 'phone', 'every', 'roots'].includes(k))) {
    return NextResponse.json({ error: 'not a permissions change' }, { status: 400 });
  }
  const res = await brain(await pathOf(root), { method: 'PATCH', body, timeoutMs: 12_000 });
  if (await lacksRoute(res)) {
    return NextResponse.json(
      { error: 'it needs an update for this', unsupported: true },
      { status: 409, headers: NO_STORE }
    );
  }
  return res;
}
