/** The app host's half of the skin library (spec §1, §7.1): a pack's files by hash.
 *
 *  `GET /api/skin/<sha256>/<path>` lands here. The bytes come from the home brain's `GET /skin/<sha>/<path>`
 *  (lib/oc.ts) — or, in development and tests only, from a folder named by `YGG_SKIN_LIB_DIR` holding
 *  `<sha256>/<pack files>` (never set in production). Before the host serves any file of a pack it reads the
 *  manifest and every file the manifest lists, computes the pack hash (spec §2.2) and compares it with the hash
 *  in the URL: a pack whose bytes do not hash to its name is never served (409). The verdict and the verified
 *  files are kept per hash (immutable by definition). Only files the manifest lists are served: the brain's
 *  folder may hold anything else. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SEALED_PERMISSIONS, sealedCsp } from '@/lib/live-artifact';
import { ocRaw } from '@/lib/oc';
import { type Manifest, isSha, packPaths, parseManifest, safePath } from './pack';
import { packHash, sha256hex } from './pack-hash';

export const DRAWN_CSP =
  "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'";
const PLAIN_CSP = "sandbox; default-src 'none'";

export type PackFile = { body: Buffer; type: string };
export type Pack = { sha: string; manifest: Manifest; files: Map<string, Buffer> };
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
      return await readFile(path.join(dir, sha, ...p.split('/')));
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

async function verify(sha: string): Promise<Loaded> {
  const mf = await fromBrain(sha, 'skin.json');
  if (!mf) return { ok: false, status: 404, error: 'no such pack' };
  const manifest = parseManifest(mf);
  if (!manifest) return { ok: false, status: 409, error: 'skin.json is not a pack manifest' };
  const paths = packPaths(manifest);
  const files = new Map<string, Buffer>([['skin.json', mf]]);
  for (const p of paths) {
    if (p === 'skin.json') continue;
    const b = await fromBrain(sha, p);
    if (!b) return { ok: false, status: 409, error: `pack file missing: ${p}` };
    files.set(p, b);
  }
  if (packHash([...files]) !== sha) return { ok: false, status: 409, error: 'pack hash mismatch' };
  return { ok: true, pack: { sha, manifest, files } };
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
    p = verify(sha)
      .catch((e): Loaded => ({
        ok: false,
        status: 502,
        error: `the library did not answer: ${(e as Error).message}`,
      }))
      .finally(() => inflight.delete(sha));
    inflight.set(sha, p);
  }
  const v = await p;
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
  if (!v.ok)
    return Response.json(
      { error: v.error },
      { status: v.status, headers: { 'Cache-Control': 'no-store' } }
    );
  const body = v.pack.files.get(p);
  if (!body) return new Response('no such file', { status: 404 });
  const headers = headersFor(v.pack, p, body);
  if (req.headers.get('if-none-match') === headers.ETag)
    return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(body).buffer as ArrayBuffer, { headers });
}

/** test hook: forget what was verified */
export function forgetPacks() {
  packs.clear();
  bad.clear();
}
