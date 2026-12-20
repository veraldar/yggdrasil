/** The app host's half of the skin library (spec §1, §2.2, §7.1): a pack's files by pack id.
 *
 *  `GET /api/skin/<pack id>/<path>` lands here. The bytes come from the home brain's `GET /skin/<id>/<path>`
 *  (lib/oc.ts) — or, in development and tests only, from a folder named by `YGG_SKIN_LIB_DIR` holding
 *  `<id>/PACK.sha256` and `<id>/pack/<files>` (never set in production).
 *
 *  Verification: the brain checked the id when it installed the pack. The host checks again when the brain
 *  serves `PACK.sha256` (a pack file like the rest — contract §7.1): the sha256 of that text must be the id in the
 *  URL, and every file served must hash to its line; otherwise 409 and no file of the pack is served. A brain that
 *  does not serve `PACK.sha256` (older) is trusted for the files it lists (`x-skin-verified: no`). Verdicts and the
 *  files are kept per id (immutable by definition). */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SEALED_PERMISSIONS, sealedCsp } from '@/lib/live-artifact';
import { ocRaw } from '@/lib/oc';
import { type Manifest, isSha, parseManifest, safePath } from './pack';
import { parseSums, sha256hex } from './pack-hash';

export const DRAWN_CSP =
  "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'";
const PLAIN_CSP = "sandbox; default-src 'none'";

export type PackFile = { body: Buffer; type: string };
export type Pack = {
  sha: string;
  manifest: Manifest;
  /** path → sha256, from PACK.sha256; null when the brain does not serve it */
  sums: Map<string, string> | null;
  files: Map<string, Buffer>;
};
export type Loaded = { ok: true; pack: Pack } | { ok: false; status: number; error: string };

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webp: 'image/webp',
};
export const typeOf = (p: string) =>
  TYPES[p.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/** a file of pack `sha` from the library; null = not there */
async function fromBrain(sha: string, p: string): Promise<Buffer | null> {
  const dir = process.env.YGG_SKIN_LIB_DIR;
  if (dir) {
    try {
      const parts = p === 'PACK.sha256' ? ['PACK.sha256'] : ['pack', ...p.split('/')];
      return await readFile(path.join(dir, sha, ...parts));
    } catch {
      return null;
    }
  }
  const r = await ocRaw(`/skin/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`);
  if (!r.ok) {
    await r.text().catch(() => '');
    return null;
  }
  return Buffer.from(await r.arrayBuffer());
}

const MAX_PACKS = 6;
const packs = new Map<string, Pack>(); // verified, newest last
const bad = new Map<string, { at: number; status: number; error: string }>(); // refusals, short-lived
const inflight = new Map<string, Promise<Loaded>>();
const BAD_MS = 20_000;

async function open(sha: string): Promise<Loaded> {
  const mf = await fromBrain(sha, 'skin.json');
  if (!mf) return { ok: false, status: 404, error: 'no such pack' };
  const manifest = parseManifest(mf);
  if (!manifest) return { ok: false, status: 409, error: 'skin.json is not a pack manifest' };
  let sums: Map<string, string> | null = null;
  const text = await fromBrain(sha, 'PACK.sha256');
  if (text) {
    if (sha256hex(text) !== sha) return { ok: false, status: 409, error: 'pack hash mismatch' };
    sums = parseSums(text.toString('utf8'));
    if (!sums) return { ok: false, status: 409, error: 'PACK.sha256 is not a pack list' };
    if (sums.get('skin.json') !== sha256hex(mf))
      return { ok: false, status: 409, error: 'pack hash mismatch: skin.json' };
  }
  return { ok: true, pack: { sha, manifest, sums, files: new Map([['skin.json', mf]]) } };
}

/** one file of an opened pack: fetched once, checked against its line of PACK.sha256 when there is one */
async function fileOf(
  pack: Pack,
  p: string
): Promise<{ ok: true; body: Buffer } | { ok: false; status: number; error: string }> {
  const hit = pack.files.get(p);
  if (hit) return { ok: true, body: hit };
  if (pack.sums && !pack.sums.has(p)) return { ok: false, status: 404, error: 'no such file' };
  const b = await fromBrain(pack.sha, p);
  if (!b) return { ok: false, status: 404, error: 'no such file' };
  if (pack.sums && sha256hex(b) !== pack.sums.get(p)) {
    bad.set(pack.sha, { at: Date.now(), status: 409, error: `pack hash mismatch: ${p}` });
    packs.delete(pack.sha);
    return { ok: false, status: 409, error: `pack hash mismatch: ${p}` };
  }
  pack.files.set(p, b);
  return { ok: true, body: b };
}

/** the verified pack `sha`, or why not */
export async function loadPack(sha: string): Promise<Loaded> {
  if (!isSha(sha)) return { ok: false, status: 400, error: 'not a pack hash' };
  const hit = packs.get(sha);
  if (hit) return { ok: true, pack: hit };
  const no = bad.get(sha);
  if (no && Date.now() - no.at < BAD_MS) return { ok: false, status: no.status, error: no.error };
  let p = inflight.get(sha);
  if (!p) {
    p = open(sha)
      .catch((e): Loaded => ({
        ok: false,
        status: 502,
        error: `the library did not answer: ${(e as Error).message}`,
      }))
      .finally(() => inflight.delete(sha));
    inflight.set(sha, p);
  }
  const v = await p;
  // a file of this pack failed its hash while it was opening: the pack is refused, whoever was opening it
  const late = bad.get(sha);
  if (v.ok && late && Date.now() - late.at < BAD_MS)
    return { ok: false, status: late.status, error: late.error };
  if (v.ok) {
    packs.set(sha, v.pack);
    for (const k of [...packs.keys()].slice(0, Math.max(0, packs.size - MAX_PACKS)))
      packs.delete(k);
  } else bad.set(sha, { at: Date.now(), status: v.status, error: v.error });
  return v;
}

/** the response headers of one pack file (spec §1: the host adds the CSP, by kind) */
export function headersFor(pack: Pack, p: string, body: Buffer): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': typeOf(p),
    'X-Content-Type-Options': 'nosniff',
    // a hash names bytes that never change
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: `"${pack.sha.slice(0, 32)}-${sha256hex(p).slice(0, 12)}"`,
  };
  if (/\.html$/.test(p)) {
    if (pack.manifest.kind === 'live') {
      h['Content-Security-Policy'] = sealedCsp(body.toString('utf-8'));
      h['Permissions-Policy'] = SEALED_PERMISSIONS;
    } else h['Content-Security-Policy'] = DRAWN_CSP;
  } else h['Content-Security-Policy'] = PLAIN_CSP;
  return h;
}

export async function serveFile(req: Request, sha: string, p: string): Promise<Response> {
  if (!safePath(p)) return new Response('no such file', { status: 404 });
  const v = await loadPack(sha);
  const refuse = (status: number, error: string) =>
    Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
  if (!v.ok) return refuse(v.status, v.error);
  const f = await fileOf(v.pack, p);
  if (!f.ok)
    return f.status === 404
      ? new Response('no such file', { status: 404 })
      : refuse(f.status, f.error);
  const headers = headersFor(v.pack, p, f.body);
  headers['X-Skin-Verified'] = v.pack.sums ? 'yes' : 'no';
  if (req.headers.get('if-none-match') === headers.ETag)
    return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(f.body).buffer as ArrayBuffer, { headers });
}

/** test hook: forget what was verified */
export function forgetPacks() {
  packs.clear();
  bad.clear();
}
