/** Skins phase 0: the stage pages a worn skin draws in (no registry yet: the files sit in branch/skins/).
 *    drawn (mochi, deep): no script — CSP `sandbox allow-same-origin; default-src 'none'` + inline style;
 *      the app writes classes and CSS variables into the frame's document.
 *    live (vanta): today's sealed frame (lib/live-artifact.ts sealedCsp) — fed by postMessage, never text.
 *  Only names in lib/skin/flag.ts SKINS are served; nothing else in the folder is reachable. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SEALED_PERMISSIONS, sealedCsp } from '@/lib/live-artifact';
import { SKINS, type SkinId } from '@/lib/skin/flag';

export const dynamic = 'force-dynamic';

const DIR = path.join(process.cwd(), 'skins');
const DRAWN_CSP =
  "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'";

// a stage is read once per server and kept (Vanta is 13 MB; its seal hashes its scripts)
const cache = new Map<string, { body: Buffer; csp: string; etag: string }>();

async function load(id: SkinId) {
  const hit = cache.get(id);
  if (hit) return hit;
  const live = SKINS[id].kind === 'live';
  const body = await readFile(path.join(DIR, live ? `${id}.live.html` : `${id}.html`));
  const csp = live ? sealedCsp(body.toString('utf-8')) : DRAWN_CSP;
  const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 32) + '"';
  const v = { body, csp, etag };
  cache.set(id, v);
  return v;
}

export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  if (!Object.prototype.hasOwnProperty.call(SKINS, name))
    return new Response('no such skin', { status: 404 });
  const id = name as SkinId;
  let s;
  try {
    s = await load(id);
  } catch {
    return new Response('stage missing', { status: 404 });
  }
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': s.csp,
    'X-Content-Type-Options': 'nosniff',
    // fetched once and reused while its bytes are the same (spec §2: Vanta's 13 MB loads once)
    'Cache-Control': 'private, max-age=86400',
    ETag: s.etag,
  };
  if (SKINS[id].kind === 'live') headers['Permissions-Policy'] = SEALED_PERMISSIONS;
  if (req.headers.get('if-none-match') === s.etag)
    return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(s.body).buffer as ArrayBuffer, { headers });
}
