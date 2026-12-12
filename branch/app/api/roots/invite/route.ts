/**
 * POST → mint an invite: a single-use, short-lived (BIFROST_INVITE_TTL_S, 900 s) token with which a
 * NEW machine joins WITHOUT the second approval tap (scan-to-join). A live paired DEVICE only —
 * never the admin token or the box console: the device becomes the approver of the join, exactly
 * as if it had tapped "Add to my tree". The token is shown once and is a live credential.
 *
 * → 200 { invite, expires_in, url, command }
 *   url     <hub>/join?invite=<token>   (what the QR encodes; `join.sh --invite <url>` takes it)
 *   command bash join.sh --invite '<url>'
 */
import { NextResponse } from 'next/server';
import { deviceOf } from '@/lib/admin';
import { idem } from '@/lib/idem';
import { NO_STORE } from '@/lib/pairing';
import { mintInvite } from '@/lib/roots';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function post(req: Request) {
  const dev = await deviceOf(req);
  if (!dev) {
    return NextResponse.json(
      { error: 'a paired device mints invites', reauth: 'pair' },
      { status: 401, headers: NO_STORE }
    );
  }
  const out = await mintInvite(dev.id);
  if (out.http !== 200) return NextResponse.json(out.body, { status: out.http, headers: NO_STORE });
  const base = (process.env.BIFROST_PUBLIC_URL || new URL(req.url).origin).replace(/\/$/, '');
  const url = `${base}/join?invite=${out.body.invite}`;
  return NextResponse.json(
    { ...out.body, url, command: `bash join.sh --invite '${url}'` },
    { headers: NO_STORE }
  );
}

export const POST = idem(post);
