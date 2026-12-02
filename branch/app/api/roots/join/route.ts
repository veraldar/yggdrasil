/**
 * POST { name, os, host, wg_pub?, model? } → a join request from a NEW machine (contract v1,
 * docs/spec-join.md). No device auth — the machine has none yet — so it is
 * rate-limited per client address (5 per 10 min) and grants nothing by
 * itself: a paired device must approve it at `approve_url`. At most
 * BIFROST_JOIN_MAX_PENDING (32) joins wait at once → 503 beyond.
 *
 * → 201 { req, secret, code, approve_url, poll_url, expires_in }
 *   `secret` is shown once (only its sha256 is kept); `code` is printed on
 *   both screens so the owner can compare them before approving. `wg_pub` is
 *   the machine's WireGuard public key: the approve page shows its fingerprint
 *   next to the code, and approving pins it (lib/roots.ts). `model: "home"` =
 *   "Same as the home root": the approve page says so, and approving it lets
 *   the home brain hand this machine its model settings inside the tunnel.
 *
 * `invite` (optional, scan-to-join): a single-use token a paired device minted (POST
 * /api/roots/invite). A good one approves this request on the spot as that device, so the
 * joiner's next poll collects its credentials and `approved: true` is in the 201; a bad,
 * used or expired one is 403 and creates nothing. An older hub ignores the field (the
 * machine then falls back to the QR + approval).
 */
import { NextResponse } from 'next/server';
import { NO_STORE } from '@/lib/pairing';
import { peerOf } from '@/lib/region';
import { approveJoin, clean, consumeInvite, createJoin, joinLimit, wgKey } from '@/lib/roots';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const rl = joinLimit(peerOf(req));
  if (!rl.ok) {
    return NextResponse.json(
      { error: 'too many join requests from this address — try again later' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter), ...NO_STORE } }
    );
  }
  const body = await req.json().catch(() => null);
  const name = clean(body?.name, 40);
  const os = clean(body?.os, 24);
  const host = clean(body?.host, 64);
  if (!name && !host) {
    return NextResponse.json({ error: 'name (or host) required' }, { status: 400 });
  }
  const wgPub = wgKey(body?.wg_pub);
  if (body?.wg_pub !== undefined && !wgPub) {
    return NextResponse.json(
      { error: 'wg_pub must be a base64 WireGuard public key (32 bytes)' },
      { status: 400 }
    );
  }
  // "Same as the home root" (L15): the machine asks for the home root's model settings
  const model = body?.model === 'home' ? ('home' as const) : undefined;
  const hasInvite = body?.invite !== undefined && body?.invite !== null && body?.invite !== '';
  const inviter = hasInvite ? await consumeInvite(body.invite) : null;
  if (hasInvite && !inviter) {
    return NextResponse.json(
      { error: 'this invite is not valid (used, expired or unknown) — ask for a new one' },
      { status: 403, headers: NO_STORE }
    );
  }
  const base = (process.env.BIFROST_PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, '');
  const j = createJoin(
    { name: name || host, os, host, wgPub, model, approveBase: base },
    peerOf(req)
  );
  if (!j) {
    return NextResponse.json(
      { error: 'too many joins waiting for approval — try again later' },
      { status: 503, headers: { 'Retry-After': '60', ...NO_STORE } }
    );
  }
  let approved = false;
  if (inviter) {
    const out = await approveJoin(j.req, inviter);
    if (out.http !== 200) {
      return NextResponse.json(out.body, { status: out.http, headers: NO_STORE });
    }
    approved = true;
  }
  return NextResponse.json(
    {
      ...(approved ? { approved: true } : {}),
      req: j.req,
      secret: j.secret,
      code: j.code,
      approve_url: `${base}/join?r=${j.req}`,
      poll_url: `${base}/api/roots/join/${j.req}`,
      expires_in: j.expires_in,
    },
    { status: 201, headers: NO_STORE }
  );
}
