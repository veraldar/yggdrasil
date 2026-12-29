/**
 * POST /api/session/[id]/switch-line → the brain's C3 (switch roots by voice, plan
 * PLAN-root-switch.md): the target root's MAIN writes the one line said at a switch.
 *   body `{heard_after: <ms epoch|null>, lang: "en"|"fr", from: "<root>", heard: "<words>", budget_ms}`
 *   200 `{line, root, fallback, waiting, id}` — the brain's answer, passed on as it is.
 * `[id]` = home's MAIN (its id, or `main`) or a root's MAIN proxy (the brain forwards it to that
 * root). Anything but 200 goes back as the brain's own status and body: an older root (502 with
 * `root_status: 404`), not a MAIN (400) → the phone says its own fallback; a root that did not answer
 * (502/503/504 without `root_status` — a hung root is home's 504 after ~3 s) → the phone goes back
 * with the S5a notice. This route's own failures (home's brain not answering) are 504 marked
 * `via: "app"` → the fallback. It never holds past 4 s.
 */
import { NextResponse } from 'next/server';
import { fetch as undiciFetch } from 'undici';
import { OC, PIN_HEADER, doorHeaders, resolveId, sessionGone } from '@/lib/oc';

export const dynamic = 'force-dynamic';

/** a slow brain answers past the phone's 1.5 s anyway — its line is late; the request must end */
const HOLD_MS = 4_000;

/** a session id goes straight through: one less round trip inside the 1.5 s (the brain 404s an
 *  unknown one); a slug (`main`) is looked up as everywhere else */
const isSessionId = (s: string) => /^ses{1,2}_[A-Za-z0-9]+$/.test(s);

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const pin = req.headers.get(PIN_HEADER);
    const sid = isSessionId(id) && (!pin || pin === id) ? id : await resolveId(id, pin);
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object')
      return NextResponse.json({ error: 'not json' }, { status: 400 });
    // only the contract's fields reach the brain
    const ask = {
      heard_after:
        typeof body.heard_after === 'number' && body.heard_after > 0 ? body.heard_after : null,
      lang: body.lang === 'fr' ? 'fr' : 'en',
      from: typeof body.from === 'string' ? body.from.slice(0, 64) : '',
      heard: typeof body.heard === 'string' ? body.heard.slice(0, 200) : '',
      budget_ms:
        typeof body.budget_ms === 'number' && body.budget_ms > 0
          ? Math.min(body.budget_ms, 3_000)
          : 1_800,
      // test traffic (a rig sends `x-ygg-test`; eval 12-09 SD): stored internal, never in the chat
      ...(body.test === true || req.headers.has('x-ygg-test') ? { test: true } : {}),
    };
    let r: Awaited<ReturnType<typeof undiciFetch>>;
    let text: string;
    try {
      r = await undiciFetch(`${OC}/session/${encodeURIComponent(sid)}/switch-line`, {
        method: 'POST',
        body: JSON.stringify(ask),
        headers: { 'Content-Type': 'application/json', ...doorHeaders() },
        signal: AbortSignal.timeout(HOLD_MS),
      });
      text = await r.text();
    } catch (e) {
      // home's own brain did not answer: marked via:"app" — the phone reads the BRAIN's 502/503/504
      // without `root_status` as "the ROOT is dead" (plan C3 dead-root rule) and sends the owner back
      const late = (e as { name?: string })?.name === 'TimeoutError';
      return NextResponse.json(
        {
          error: late ? 'the brain did not answer in time' : `the brain did not answer: ${e}`,
          via: 'app',
        },
        { status: 504 }
      );
    }
    console.log(`[oc] POST /session/${sid}/switch-line → ${r.status}`);
    return new NextResponse(text || JSON.stringify({ error: `brain ${r.status}` }), {
      status: r.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  } catch (e) {
    return sessionGone(e) ?? NextResponse.json({ error: String(e), via: 'app' }, { status: 504 });
  }
}
