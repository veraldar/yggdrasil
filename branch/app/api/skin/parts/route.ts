/**
 * PUT {head?, hair?, face?} → the user's pick of the skin's parts (a part id of the pack per slot,
 * null = none; a slot left out takes the pack's default), saved as the home root's `skinParts`
 * (brain `PUT /root/skin/parts`, loopback: this server runs on the root's own computer).
 */
import { type NextRequest, NextResponse } from 'next/server';
import { fetch as undiciFetch } from 'undici';
import { OC } from '@/lib/oc';
import { NO_STORE } from '@/lib/pairing';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SLOTS = new Set(['head', 'hair', 'face']);
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export async function PUT(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return NextResponse.json(
      { error: '{head?, hair?, face?}' },
      { status: 400, headers: NO_STORE }
    );
  for (const [k, v] of Object.entries(body))
    if (!SLOTS.has(k) || !(v === null || (typeof v === 'string' && ID.test(v))))
      return NextResponse.json(
        { error: `${k}: a part id or null (slots head, hair, face)` },
        { status: 400, headers: NO_STORE }
      );
  const res = await undiciFetch(`${OC}/root/skin/parts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (!res)
    return NextResponse.json(
      { error: 'the brain did not answer' },
      { status: 502, headers: NO_STORE }
    );
  const d = (await res.json().catch(() => ({}))) as { skinParts?: unknown; error?: string };
  return NextResponse.json(
    res.ok ? { parts: d.skinParts ?? {} } : { error: d.error ?? 'refused' },
    {
      status: res.status,
      headers: NO_STORE,
    }
  );
}
