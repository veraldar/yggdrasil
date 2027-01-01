/** Shared opencode REST helpers for the Next API proxy. */

import { Agent, fetch as undiciFetch } from 'undici';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const OC = process.env.OPENCODE_URL || 'http://127.0.0.1:4096';

// ported from v0.6.1 (40c6037) by RULER-V07 10-27 — the fork never had it (drift-guard: oc-headers-timeout)
/** undici's global fetch defaults to a 300s headersTimeout — and POST
 *  /session/:id/message only returns headers when the WHOLE run finishes, so
 *  every run over 5 minutes died mid-flight with "TypeError: fetch failed"
 *  (diag 10-05: three consecutive runs each killed at ~300.8s, the phone
 *  showing "no reply — the run seemed stuck"). A dedicated Agent with 0
 *  disables both timeouts; OC_HEADERS_TIMEOUT_MS re-arms one for tests.
 *  undici's own fetch instead of the global one: Next patches global fetch
 *  and its wrappers have eaten/blocked requests before (oc-watchdog went raw
 *  node:http for the same reason). One shared agent: pooled, no per-call cost. */
/** The door's secret (root/src/door.rs): the brain counts a send key / voice mark as the owner's
 *  only on a call that carries it — a bare local POST with the same fields is a script's. Same
 *  order as the brain: YGG_DOOR_TOKEN, YGG_DOOR_TOKEN_FILE, ~/.config/yggdrasil/door-token. Read
 *  once it exists (the brain makes it at its start); never cached empty. */
let doorToken = '';
export function doorHeaders(): Record<string, string> {
  if (!doorToken) {
    const env = (process.env.YGG_DOOR_TOKEN || '').trim();
    if (env) doorToken = env;
    else {
      const file =
        process.env.YGG_DOOR_TOKEN_FILE || join(homedir(), '.config', 'yggdrasil', 'door-token');
      try {
        doorToken = readFileSync(file, 'utf8').trim();
      } catch {
        /* the brain has not made it yet: no mark this call */
      }
    }
  }
  return doorToken ? { 'x-ygg-door': doorToken } : {};
}

const ocAgent = new Agent({
  headersTimeout: Number(process.env.OC_HEADERS_TIMEOUT_MS) || 0,
  bodyTimeout: 0,
});

export async function ocFetch(path: string, init?: RequestInit) {
  return (await ocFetchH(path, init)).data;
}

/** [`ocFetch`] and the brain's answer headers: the messages route reads `x-peer-offline` (the
 *  brain served the last known copy of a transcript whose root it cannot reach). */
export async function ocFetchH(path: string, init?: RequestInit) {
  const t0 = Date.now();
  const r = await undiciFetch(`${OC}${path}`, {
    method: init?.method,
    body: init?.body as any,
    signal: init?.signal as AbortSignal | undefined,
    headers: { 'Content-Type': 'application/json', ...doorHeaders(), ...(init?.headers || {}) },
    dispatcher: ocAgent,
  } as Parameters<typeof undiciFetch>[1]);
  console.log(`[oc] ${init?.method || 'GET'} ${path} → ${r.status} ${Date.now() - t0}ms`);
  if (!r.ok) {
    // the brain says why ({error}): kept on the error for whoever shows it (a failed run's reason,
    // e.g. "Antigravity is not signed in"); the message stays the same for everything else
    const d = (await r.json().catch(() => null)) as {
      error?: unknown;
      draining?: unknown;
      retry_after?: unknown;
      stalled?: unknown;
    } | null;
    const why = typeof d?.error === 'string' ? d.error : '';
    // "brain", never "opencode": OC is the root brain (:4101) — 11-23 a deploy's drain read
    // "opencode 503" and was taken for MAIN being wired to the opencode engine.
    // status/draining/retryAfter: the brain's C5 drain (503 {draining, retry_after}) is a wait,
    // not a failure — forward() holds the turn through it
    // stalled: the C4 refusal's verdict that the root's brain is alive but wedged behind an up
    // tunnel (12-13 main-loki) — it answers again on its own, so forward() may hold the turn too
    throw Object.assign(new Error(`brain ${r.status} on ${path}`), {
      brainError: why,
      status: r.status,
      draining: r.status === 503 && d?.draining === true,
      retryAfter: Number(d?.retry_after) || 0,
      stalled: d?.stalled === true,
    });
  }
  // 204s (v2 switch endpoints) have no body — null, not a JSON parse error
  const text = await r.text();
  return { data: text ? JSON.parse(text) : null, headers: r.headers };
}

/** The brain's own answer, unread (status, headers, a body to stream): the file routes pass
 *  bytes and the brain's error text on as they are. Throws only when the brain is unreachable. */
export async function ocRaw(
  path: string,
  init?: { method?: string; body?: Uint8Array | string; headers?: Record<string, string>; signal?: AbortSignal }
) {
  const r = await undiciFetch(`${OC}${path}`, {
    method: init?.method,
    body: init?.body,
    signal: init?.signal,
    headers: { ...doorHeaders(), ...(init?.headers || {}) },
    dispatcher: ocAgent,
  } as Parameters<typeof undiciFetch>[1]);
  console.log(`[oc] ${init?.method || 'GET'} ${path.split('?')[0]} → ${r.status}`);
  return r;
}

/** The header a session page sends with the session id it opened. */
export const PIN_HEADER = 'x-session-pin';

/** Accepts a real session id (sess_*) or a room slug (title with dashes).
 *  `pin` (the page's PIN_HEADER) wins over the name (herdr §1.4 — pin the
 *  occupant, never the name): it resolves only to that session, so a page
 *  that opened one session is never served another one wearing the same
 *  slug (a duplicate name, or the replacement of a deleted session); a
 *  rename elsewhere keeps reaching it. Nothing found throws a `session_gone`
 *  error (see sessionGone). */
export async function resolveId(idOrSlug: string, pin?: string | null): Promise<string> {
  if (!pin && idOrSlug.startsWith('sess_')) return idOrSlug;
  type Sess = { id: string; title?: string; formerTitles?: string[] };
  const sessions = (await ocFetch('/session')) as Sess[];
  const hit = pin
    ? sessions.find((s) => s.id === pin)
    : (sessions.find((s) => slugify(s.title || '') === idOrSlug || s.id === idOrSlug) ??
      // an address made before the session renamed itself
      sessions.find((s) => s.formerTitles?.some((t) => slugify(t) === idOrSlug)));
  if (!hit) {
    throw Object.assign(new Error(`no session for ${idOrSlug}`), { code: 'session_gone' });
  }
  return hit.id;
}

/** The typed answer for a request whose session is gone (deleted, or never
 *  was): 404 `session_gone` — never a 500, never another session's data.
 *  null when `e` is any other failure. */
export function sessionGone(e: unknown): Response | null {
  if ((e as { code?: string })?.code !== 'session_gone') return null;
  return Response.json(
    { error: 'this session is gone — it was deleted', code: 'session_gone' },
    { status: 404 }
  );
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .trim()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 60) || 'session'
  );
}
