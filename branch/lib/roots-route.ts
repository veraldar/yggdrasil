/** The roots sheet's routes, shared: the gate and the one call each makes to the hub brain. */
import { NextResponse } from 'next/server';
import { fetch as undiciFetch } from 'undici';
import { rootsGate, trunkRootsGate } from '@/lib/admin';
import { OC, doorHeaders } from '@/lib/oc';
import { NO_STORE } from '@/lib/pairing';
import { needsUpdate, rootLacksRoute } from '@/lib/root-outdated';
import { ROOT_NAME, canonRootId } from '@/lib/roots';
import { REAUTH as TRUNK_REAUTH } from '@/lib/trunk-auth';

/** null = go on; else the refusal to answer with */
export async function gate(req: Request): Promise<NextResponse | null> {
  if (process.env.BIFROST_AUTH === 'trunk') {
    const t = await trunkRootsGate(req);
    if (t === null) return null;
    return t === 403
      ? NextResponse.json({ error: 'a signed-in device sees the roots' }, { status: 403 })
      : NextResponse.json({ why: t, reauth: TRUNK_REAUTH[t] }, { status: 401 });
  }
  const g = await rootsGate(req);
  if (g === 'ok') return null;
  return g === 403
    ? NextResponse.json({ error: 'a paired device sees the roots' }, { status: 403 })
    : NextResponse.json({ error: 'device token required', reauth: 'pair' }, { status: 401 });
}

/** the [root] segment: a plain root name or id, or null — a name the root wears (/roots/thor) comes
 *  back as its id (lib/root-names.ts), the key every record and the brain's routes use */
export async function rootParam(ctx: {
  params: Promise<{ root: string }>;
}): Promise<string | null> {
  let root = (await ctx.params).root || '';
  try {
    root = decodeURIComponent(root);
  } catch {
    return null;
  }
  return ROOT_NAME.test(root) ? await canonRootId(root) : null;
}

export const badRoot = () => NextResponse.json({ error: 'not a root name' }, { status: 400 });

/** One call to the hub brain; its status and JSON body passed on as they are. Every route that
 *  uses it sits behind the device gate, so it carries the door header: the brain answers the owner
 *  (an incognito root shows to the phone alone) and takes the change as the owner's. */
export async function brain(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs: number }
): Promise<NextResponse> {
  try {
    const r = await undiciFetch(`${OC}${path}`, {
      method: init.method || 'GET',
      headers: {
        ...doorHeaders(),
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs),
    });
    const text = await r.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { error: text.slice(0, 200) || `brain ${r.status}` };
    }
    return NextResponse.json(body, { status: r.status, headers: NO_STORE });
  } catch (e) {
    return NextResponse.json(
      { error: `the brain did not answer: ${(e as Error).message}` },
      { status: 502, headers: NO_STORE }
    );
  }
}

const outdated = (root: string) =>
  NextResponse.json({ error: needsUpdate(root), outdated: true }, { status: 409, headers: NO_STORE });

/** the hub brain's own word for a root that is older than what was asked (`409 {code: "outdated"}`): the same one line */
async function saysOutdated(res: NextResponse): Promise<boolean> {
  if (res.status !== 409) return false;
  const d = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  return d?.code === 'outdated';
}

/** One save on `root` through the hub brain (its world, a role, an engine): the brain's answer
 *  as it is — except when that computer's brain is too old to have the route: then one plain
 *  line (409, `outdated`), never the bare "404 Not Found" (lib/root-outdated). */
export async function brainSave(
  root: string,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs: number }
): Promise<NextResponse> {
  const res = await brain(path, init);
  if (await saysOutdated(res)) return outdated(root);
  if (res.status !== 502) return res;
  const d = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown } | null;
  if (!rootLacksRoute(res.status, d?.error)) return res;
  return outdated(root);
}

/** The brain that was asked has no such route (it is older than the feature): its router's bare
 *  404 or 405, the hub brain's 502 "root x: 404 Not Found" for a joined root's, or the joined
 *  root's own `{unsupported: true}`. A 404 in the route's own words ("no artifact zzz") is not. */
export async function lacksRoute(res: NextResponse): Promise<boolean> {
  if (res.status < 400) {
    return false;
  }
  const d = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown; unsupported?: unknown } | null;
  if (d?.unsupported === true) return true;
  if ((res.status === 404 || res.status === 405) && !d?.error) return true;
  return rootLacksRoute(res.status, d?.error);
}

/** One read on `root` through the hub brain: as `brain`, except a computer whose brain has no such
 *  route yet — its router's bare 404, the hub brain's 502 "root x: 404 Not Found" for it, or the
 *  hub's own bare 404 before the new route shipped — answers one plain line (409 `outdated`),
 *  never a bare error. A route that answers 404 in its own words ("no agent zzz") passes as is. */
export async function brainRead(root: string, path: string, timeoutMs = 12_000): Promise<NextResponse> {
  const res = await brain(path, { timeoutMs });
  if (await saysOutdated(res)) return outdated(root);
  if (res.status !== 502 && res.status !== 404 && res.status !== 405) return res;
  const d = (await res
    .clone()
    .json()
    .catch(() => null)) as { error?: unknown } | null;
  const bare = (res.status === 404 || res.status === 405) && !d?.error;
  if (!bare && !rootLacksRoute(res.status, d?.error)) return res;
  return outdated(root);
}
