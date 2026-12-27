/** The app routes' one call to the home brain (APPS-BUILD): thin, through lib/oc.ts so the call carries the door — the
 *  brain counts a turn-on, a grant and a read as the owner's only with it. */
import { NextResponse } from 'next/server';
import { ocRaw } from '@/lib/oc';
import { NO_STORE } from '@/lib/pairing';

export const MOD_ID = /^[a-z0-9-]{1,40}$/;
export const ROOT_WORD = /^[^\u0000-\u001f/\\?#]{1,80}$/;

export const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export type BrainReply = { status: number; body: Record<string, unknown> | null };

/** null = the brain did not answer */
export async function modBrain(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {}
): Promise<BrainReply | null> {
  try {
    const r = await ocRaw(path, {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(init.timeoutMs ?? 12_000),
    });
    const text = await r.text();
    let body: Record<string, unknown> | null = null;
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      body = { error: text.slice(0, 200) };
    }
    return { status: r.status, body };
  } catch {
    return null;
  }
}

export const silent = () => answer({ error: 'the brain did not answer' }, 502);

/** a brain from before apps: its router's own answer for a route it has not got, with no words of a handler */
export const noRoute = (r: BrainReply) => (r.status === 404 || r.status === 405 || r.status === 501) && !r.body?.error;

export const pass = (r: BrainReply | null) => (r ? answer(r.body ?? {}, r.status) : silent());

/** the request's JSON object, or null (not one, or too large) */
export async function jsonBody(req: Request, max = 1 << 20): Promise<Record<string, unknown> | null> {
  const text = await req.text().catch(() => '');
  if (!text || text.length > max) return null;
  try {
    const b = JSON.parse(text) as unknown;
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
