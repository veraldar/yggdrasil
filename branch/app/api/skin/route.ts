/**
 * GET → the skin this app wears: the home root's `skin` setting `{id, pack}` and the user's pick of
 * its parts (`parts`: {head?, hair?, face?}, the root's `skinParts`) (pack = sha256 of the
 * pack manifest in the root's file store, served by /api/file/<hash>), or `{skin: null}` — no skin
 * installed, or a brain older than the setting (404): the app looks exactly as without skins.
 * Set by the pack installer on this computer (`PUT /root/skin` on the brain, loopback only).
 */
import { NextResponse } from 'next/server';
import { fetch as undiciFetch } from 'undici';
import { OC } from '@/lib/oc';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const res = await undiciFetch(`${OC}/root/skin`, { signal: AbortSignal.timeout(5_000) }).catch(
    () => null
  );
  // 502, not {skin: null}: a phone keeps its cached skin through a brain restart
  if (!res)
    return NextResponse.json(
      { error: 'the brain did not answer' },
      { status: 502, headers: NO_STORE }
    );
  if (res.status === 404)
    return NextResponse.json({ skin: null }, { status: 200, headers: NO_STORE });
  const d = (await res.json().catch(() => ({}))) as { skin?: unknown; skinParts?: unknown };
  return NextResponse.json(
    { skin: d.skin ?? null, parts: d.skinParts ?? {} },
    { status: res.ok ? 200 : res.status, headers: NO_STORE }
  );
}
