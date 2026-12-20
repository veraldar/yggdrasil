/**
 * PUT {id, sha256, look} → sets the skin this root wears (`{ id: null }` = none), on that computer, like its
 * world (../theme). Spec §7.1: the hub brain's `PUT /roots/<name>/skin`. A computer whose brain is older
 * than this route answers 409 {"error":"<root> needs an update for this"} (lib/roots-route brainSave) —
 * the look page words it "this root's brain is too old for skins".
 */
import { NextResponse } from 'next/server';
import { badRoot, brainSave, gate, rootParam } from '@/lib/roots-route';
import { readSkinChoice } from '@/lib/skin/choice';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PUT(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const b = (await req.json().catch(() => null)) as { id?: unknown } | null;
  let body: { id: string | null; sha256?: string; look?: string };
  if (b && b.id === null) body = { id: null };
  else {
    const c = readSkinChoice(b);
    if (!c) return NextResponse.json({ error: 'id, sha256 and look required' }, { status: 400 });
    body = c;
  }
  return brainSave(root, `/roots/${encodeURIComponent(root)}/skin`, {
    method: 'PUT',
    body,
    timeoutMs: 12_000,
  });
}
