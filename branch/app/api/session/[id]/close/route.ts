import { NextResponse } from 'next/server';
import { OC, doorHeaders, ocFetch, resolveId } from '@/lib/oc';
import { bustCache } from '@/lib/oc-cache';
import { slugify } from '@/lib/slug';
import { MAIN_SLUG } from '@/lib/tree-first';

export const dynamic = 'force-dynamic';

/** The sessions page's swipes (12-30): `{do: close | reopen | keep, undo?}`. A close keeps the
 *  session (the brain archives it with its sub-sessions and stops their runs); nothing here
 *  deletes. `undo` takes back the act just made: of a close it is a reopen that also brings the
 *  "suggested to close" mark back, of a keep the mark. */
const ACTS: Record<string, { path: string; body: (undo: boolean) => object }> = {
  close: { path: 'close', body: () => ({ reason: 'by you, on the sessions page' }) },
  reopen: { path: 'reopen', body: (undo) => ({ undo }) },
  keep: { path: 'suggest-close', body: (undo) => ({ keep: true, undo }) },
};

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const body = await req.json().catch(() => ({}));
    const act = Object.hasOwn(ACTS, String(body?.do)) ? ACTS[String(body.do)] : null;
    if (!act) return NextResponse.json({ error: 'close, reopen or keep' }, { status: 400 });
    const sid = await resolveId(id);
    const s = (await ocFetch(`/session/${sid}`)) as { title?: string };
    if (id === MAIN_SLUG || slugify(s.title || '') === MAIN_SLUG) {
      return NextResponse.json({ error: 'MAIN is never closed' }, { status: 403 });
    }
    const r = await fetch(`${OC}/session/${sid}/${act.path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...doorHeaders() },
      body: JSON.stringify(act.body(body.undo === true)),
      signal: AbortSignal.timeout(20_000),
    });
    const d = await r.json().catch(() => ({}));
    bustCache();
    if (!r.ok) {
      const why = d?.error || `brain ${r.status}`;
      return NextResponse.json({ error: String(why) }, { status: r.status < 500 ? r.status : 502 });
    }
    return NextResponse.json(d);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
