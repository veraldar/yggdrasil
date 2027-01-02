/** GET / PUT /api/artifact-comments?name=<page> — which session gets the comment, and the box's copy of
 *  the words written under it (lib/artifact-comments-store). Saving is not sending: what reaches a session
 *  is only the message the owner's "send back" posts. A page on another root (?root=) goes to
 *  that root's MAIN and keeps no copy here: its name may be another page's on this one. So does a page that
 *  lies here but is another root's (`GET /artifacts/copies`), opened by its bare name: `root` says whose.
 *  `unsure`: the brain did not say, so it may be another root's and nothing is sent before it does. */
import { NextResponse } from 'next/server';
import { type Maker, isPage, parseStore, whereOf } from '@/lib/artifact-comments';
import { STORE_MAX_BYTES, readCopy, takesComments, writeCopy } from '@/lib/artifact-comments-store';
import { here } from '@/lib/artifact-owners';
import { ocFetch } from '@/lib/oc';
import { resolveRoot } from '@/lib/root-names';

export const dynamic = 'force-dynamic';

/** the brain reads its sessions for the page's link; a slow or older one: nobody knows, so MAIN */
const MAKER_MS = 4_000;
const asMaker = (d: { session?: unknown; title?: unknown } | null | undefined): Maker | null =>
  typeof d?.session === 'string' && typeof d.title === 'string'
    ? { session: d.session, title: d.title }
    : null;
async function makerOf(name: string): Promise<Maker | null> {
  const q = `name=${encodeURIComponent(name)}`;
  return ocFetch(`/artifacts/maker?${q}`, { signal: AbortSignal.timeout(MAKER_MS) })
    .then(asMaker)
    .catch(() => null);
}
/** That root's MAIN, as this brain's list has it: a row of its own here, under its own id. Never looked up by
 *  the session in the page's link: that id is the other root's, no row here wears it, and every comment
 *  fell to home's MAIN. */
async function mainOf(root: string): Promise<Maker | null> {
  type Row = {
    id: string;
    title?: string;
    remote?: { root?: string } | null;
    card?: { kind?: string } | null;
  };
  const list = (await ocFetch('/session', { signal: AbortSignal.timeout(MAKER_MS) }).catch(
    () => []
  )) as Row[];
  const mains = list.filter((r) => r.card?.kind === 'root-main' && r.remote?.root);
  const id = resolveRoot(
    root,
    mains.map((r) => ({ id: r.remote!.root!, name: r.title?.replace(/^\[MAIN\]\s*/, '') }))
  );
  const s = mains.find((r) => r.remote!.root === id);
  return s ? { session: s.id, title: s.title || s.id } : null;
}

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
const nameOf = (req: Request) => new URL(req.url).searchParams.get('name') || '';
const fresh = { headers: { 'Cache-Control': 'no-store' } };

export async function GET(req: Request) {
  const name = nameOf(req);
  const at = whereOf(new URL(req.url).searchParams);
  if (at.root && isPage(name))
    return NextResponse.json({ store: {}, maker: await mainOf(at.root) }, fresh);
  if (!(await takesComments(name))) return no('not found', 404);
  const [store, h, maker] = await Promise.all([readCopy(name), here(), makerOf(name)]);
  if (!h) return NextResponse.json({ store, maker: null, unsure: true }, fresh);
  const root = Object.hasOwn(h.copies, name) ? h.copies[name] : null;
  if (root) return NextResponse.json({ store, maker: await mainOf(root), root }, fresh);
  return NextResponse.json({ store, maker }, fresh);
}

export async function PUT(req: Request) {
  // another site's page can neither send this type without asking first nor get a yes
  if (req.headers.get('sec-fetch-site') === 'cross-site') return no('cross-site', 403);
  if (!(req.headers.get('content-type') || '').startsWith('application/json'))
    return no('application/json only', 415);
  const name = nameOf(req);
  if (!(await takesComments(name))) return no('not found', 404);
  const raw = await req.text();
  if (Buffer.byteLength(raw) > STORE_MAX_BYTES) return no('too large', 413);
  let body: { store?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return no('not json', 400);
  }
  const incoming = parseStore(JSON.stringify(body?.store ?? {}));
  return NextResponse.json({ store: await writeCopy(name, incoming) }, fresh);
}
