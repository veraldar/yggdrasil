/**
 * Who may use voice: ONE gate for /api/token (mint a token + dispatch the agent) and
 * /api/dispatch (re-arm the agent into the room the phone is already in), so the two
 * cannot drift. They did: devices mode (the public door, a phone paired through the trunk)
 * reached the token route on 11-14, the dispatch route kept its tailnet-only copy and
 * threw on the public door — every re-arm a 500, "voice agent missing from the room"
 * (phone diag 2026-11-30 06:46Z).
 *
 * Voice works where the network is the gate (the tailnet), on a dev server, or — devices
 * mode — for a PAIRED DEVICE only: the middleware's device gate is the auth (a live,
 * region-bound access token), and the routes name the device they act for. The box's own
 * console and the admin token pass the middleware without one, and get no voice.
 */
import { NextResponse } from 'next/server';
import { bearerOf, cookieOf } from '@/lib/admin';
import { checkAccess } from '@/lib/devices';
import { regionOfReq } from '@/lib/region';

export const NO_STORE = { 'Cache-Control': 'no-store' };

export const devicesMode = () => process.env.BIFROST_AUTH === 'devices';

/** why this server serves no voice in its auth mode, or null when it may */
export function voiceModeWhy(): string | null {
  if (
    process.env.NODE_ENV !== 'development' &&
    process.env.BIFROST_AUTH !== 'tailnet' &&
    !devicesMode()
  ) {
    return `voice needs BIFROST_AUTH=tailnet or devices (now: ${process.env.BIFROST_AUTH || 'unset'})`;
  }
  return null;
}

export const NOT_PAIRED =
  'voice is for paired devices — pair this browser first (scan the QR from the box)';

/** devices mode: the paired device this request speaks for (the same credential and
 *  region the middleware just checked), or null — the console and the admin token. */
export async function voiceDeviceOf(req: Request): Promise<string | null> {
  const raw = bearerOf(req) || cookieOf(req, 'bifrost_device');
  const gate = await checkAccess(raw, regionOfReq(req));
  return gate.ok ? gate.device.id : null;
}

/** `… | bash -s -- --voice`: the trunk's own installer, asked for voice only (root.sh --voice).
 *  Where voice is simply not installed on this computer, the answer carries the one command
 *  that installs it (lib/voice-token.ts reads it; voice-off-note shows it). */
export function voiceInstallCmd(): string {
  const trunk = (process.env.BIFROST_TRUNK_URL || process.env.BIFROST_PUBLIC_URL || '')
    .trim()
    .replace(/\/+$/, '');
  return trunk
    ? `curl -fsSL ${trunk}/install/root.sh | bash -s -- --voice`
    : 'bash root.sh --voice';
}

/** Voice is a state of the connection, not an error (lib/voice-token.ts): the app shows
 *  one calm line and stops asking. Always JSON — an empty 500 used to surface on the
 *  phone as "Unexpected end of JSON input". */
export function voiceUnavailable(why: string, fix?: string) {
  return NextResponse.json(
    { error: 'voice-unavailable', why, ...(fix ? { fix } : {}) },
    { status: 503, headers: NO_STORE }
  );
}
