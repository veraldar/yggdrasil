/**
 * PATCH {name} → rename one of a root's files; DELETE → remove it. The owner's: the brain that
 * holds the file does it (and refuses a delete until it is turned on for that root, or anything
 * from anyone else — lib/permissions.ts). Home's files are the brain's /artifacts/<file>, another
 * root's go through it. The app's own built-in pages are not a root's files and stay as they are.
 */
import { NextResponse } from 'next/server';
import { resolveArtifact, safeArtifactName } from '@/lib/artifacts';
import { NO_STORE } from '@/lib/pairing';
import { hubBrainName } from '@/lib/roots';
import { badRoot, brain, gate, lacksRoute, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Ctx = { params: Promise<{ root: string; file: string }> };

const refuse = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: NO_STORE });

async function change(req: Request, ctx: Ctx, method: 'PATCH' | 'DELETE') {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const { file } = await ctx.params;
  if (!safeArtifactName(file)) return refuse(400, 'bad name');
  let body: { name: string } | undefined;
  if (method === 'PATCH') {
    const name = ((await req.json().catch(() => null)) as { name?: unknown } | null)?.name;
    if (typeof name !== 'string' || !safeArtifactName(name)) return refuse(400, 'bad name');
    body = { name };
  }
  const home = root === (await hubBrainName());
  if (home && (await resolveArtifact(file))?.source === 'builtin') {
    return refuse(403, `${file} is part of the app`);
  }
  const enc = encodeURIComponent(file);
  const res = await brain(
    home ? `/artifacts/${enc}` : `/root/${encodeURIComponent(root)}/artifacts/${enc}`,
    { method, body, timeoutMs: 15_000 }
  );
  return (await lacksRoute(res))
    ? NextResponse.json(
        { error: 'it needs an update for this', unsupported: true },
        { status: 409, headers: NO_STORE }
      )
    : res;
}

export const PATCH = (req: Request, ctx: Ctx) => change(req, ctx, 'PATCH');
export const DELETE = (req: Request, ctx: Ctx) => change(req, ctx, 'DELETE');
