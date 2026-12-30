import { mayNotSession } from '@/lib/branch-limits';
import { NextResponse } from 'next/server';
import { AgentDispatchClient } from 'livekit-server-sdk';
import { idem } from '@/lib/idem';
import {
  NOT_PAIRED,
  devicesMode,
  voiceDeviceOf,
  voiceModeWhy,
  voiceUnavailable,
} from '@/lib/voice-gate';

// same default as the token route (must match branch/voice/agent.py's agent_name)
const AGENT_NAME = process.env.AGENT_NAME || 'bifrost';

// Re-arm the voice agent for a room the phone is ALREADY connected to.
// A room's dispatch dies with its first agent job; when the phone's link
// flaps, the LiveKit SDK self-reconnects into a fresh server-side room
// without re-minting a token — so no dispatch exists there and every
// client-side agent wait runs out ("voice agent missing from the room",
// diag 2026-10-06 14:35 hands-free + tap-to-send, lk-agent healthy the
// whole time). Dispatching into the existing room heals it without a
// re-dial (the link was the flaky part).
async function post(req: Request) {
  // the token route's gate, shared (lib/voice-gate.ts): the tailnet, a dev
  // server, or — devices mode, the public door — a paired device. A copy of
  // its tailnet-only past threw here on the public door: every re-arm a 500
  // (phone diag 2026-11-30 06:46Z, lib/dispatch-gate.test.mjs).
  const why = voiceModeWhy() ?? (devicesMode() && !(await voiceDeviceOf(req)) ? NOT_PAIRED : null);
  if (why) return voiceUnavailable(why);
  const API_KEY = process.env.LIVEKIT_API_KEY;
  const API_SECRET = process.env.LIVEKIT_API_SECRET;
  if (API_KEY === undefined || API_SECRET === undefined) {
    return NextResponse.json({ error: 'livekit not configured' }, { status: 500 });
  }

  const body = await req.json().catch(() => ({}));
  const roomName = String(body?.room || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 60);
  if (!roomName) {
    return NextResponse.json({ error: 'room required' }, { status: 400 });
  }
  const shut = await mayNotSession(req, 'post', roomName);
  if (shut) return shut;

  try {
    // same seam as the token route: LIVEKIT_URL is the phone-facing TLS
    // alias (proxied websockets only); the server API needs the direct host
    const apiHost = (process.env.LIVEKIT_API_URL || 'http://127.0.0.1:7880').replace(
      /^ws(s):/,
      'http$1:'
    );
    await new AgentDispatchClient(apiHost, API_KEY, API_SECRET).createDispatch(
      roomName,
      AGENT_NAME
    );
  } catch (e) {
    console.error(`agent re-dispatch failed for room ${roomName}:`, e);
    return NextResponse.json({ error: 'dispatch failed' }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}

/** a request the phone's worker sent twice (tunnel, then TLS) runs once (lib/idem.ts) */
export const POST = idem(post);
