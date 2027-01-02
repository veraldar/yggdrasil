/** GET → one use of a model on a root, and the models that can do it (`GET /root/<root>/uses/<use>` asks the model server).
 *  PUT {model: "<id>" | null} → picks it; null = the same as MAIN (`stt`: the voice agent's own). */
import { NextResponse } from 'next/server';
import { badRoot, brainRead, brainSave, gate, rootParam } from '@/lib/roots-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const USES = new Set(['main', 'decision', 'rollup', 'card', 'hello', 'stt']);
const unknown = () => NextResponse.json({ error: 'not a use' }, { status: 404 });

type Ctx = { params: Promise<{ root: string; use: string }> };

async function asked(ctx: Ctx) {
  const { root, use } = await ctx.params;
  return { root: await rootParam({ params: Promise.resolve({ root }) }), use };
}

export async function GET(req: Request, ctx: Ctx) {
  const no = await gate(req);
  if (no) return no;
  const { root, use } = await asked(ctx);
  if (!root) return badRoot();
  if (!USES.has(use)) return unknown();
  return brainRead(root, `/root/${encodeURIComponent(root)}/uses/${use}`, 20_000);
}

export async function PUT(req: Request, ctx: Ctx) {
  const no = await gate(req);
  if (no) return no;
  const { root, use } = await asked(ctx);
  if (!root) return badRoot();
  if (!USES.has(use)) return unknown();
  const body = (await req.json().catch(() => null)) as { model?: unknown } | null;
  const model = body?.model;
  if (model !== null && (typeof model !== 'string' || !model || model.length > 300)) {
    return NextResponse.json({ error: 'model required' }, { status: 400 });
  }
  return brainSave(root, `/root/${encodeURIComponent(root)}/uses/${use}`, {
    method: 'PUT',
    body: { model },
    timeoutMs: 20_000,
  });
}
