/**
 * PUT {id, sha256, look?, theme?} → sets the skin this root wears (`{ id: null }` = none), on that computer, like its
 * world (../theme). Spec §7.1: the hub brain's `PUT /roots/<name>/skin`. A computer whose brain is older
 * than this route answers 409 {"error":"<root> needs an update for this"} (lib/roots-route brainSave) —
 * the look page words it "this root's brain is too old for skins".
 */
import { NextResponse } from 'next/server';
import { badRoot, brainSave, gate, rootParam } from '@/lib/roots-route';
import { BUILTIN_SKIN, readSkinChoice } from '@/lib/skin/choice';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function PUT(req: Request, ctx: { params: Promise<{ root: string }> }) {
  const no = await gate(req);
  if (no) return no;
  const root = await rootParam(ctx);
  if (!root) return badRoot();
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = (b ? b.id : undefined) as unknown;
  const word = (v: unknown) =>
    typeof v === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(v) ? v : null;
  let body: { id: string | null; sha256?: string; look?: string | null; theme?: string | null };
  if (id === null) body = { id: null };
  else if (id === BUILTIN_SKIN)
    body = { id, theme: word(b?.theme) }; // the built-in: `PUT /root/theme` by another name
  else {
    const c = readSkinChoice(b);
    if (!c) return NextResponse.json({ error: 'id and sha256 required' }, { status: 400 });
    // `theme` null = "as the phone" for that skin; no `theme` at all = the one that skin already had on this root (per-skin themes)
    body = { id: c.id, sha256: c.sha256, look: c.look || null };
    if (b && 'theme' in b) body.theme = c.theme || null;
  }
  return brainSave(root, `/roots/${encodeURIComponent(root)}/skin`, {
    method: 'PUT',
    body,
    timeoutMs: 12_000,
  });
}
