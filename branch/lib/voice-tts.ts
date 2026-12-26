/**
 * The spoken reply's transport: over the voice ROOM when the phone talks through the trunk, over
 * https otherwise.
 *
 * The phone speaks MAIN's replies itself (lib/speech.ts — the deck: playback, stop, faster, pause;
 * the agent's audio output is off). Its audio comes from the app's /api/tts/stream. Through the
 * trunk that https request ends at the VPS (the access point terminates the app's TLS), so the
 * reply's sound would cross the VPS readable while the microphone's does not. When the token came
 * with the trunk's ICE (`iceTcp`) and a voice room is up with its agent in it, the deck asks the
 * agent instead (RPC `tts_stream`): the agent fetches the same /api/tts/stream on the box's
 * loopback and streams the bytes back as a LiveKit byte stream — DTLS between this phone and the
 * box, like the mic. Same bytes, same deck; only the road changes. Anything else (no room, no
 * agent yet, an old agent, a slow start) falls back to https, so speech never waits on this.
 */
import { type ByteStreamReader, type Room, RoomEvent } from 'livekit-client';
import { askSpeech } from '@/lib/speech-ask';
import { trunkActive } from '@/lib/trunk-ice';

const TOPIC = 'bifrost.tts';
// the agent answers once the box's synthesis has STARTED (a whole reply on a small CPU voice takes
// seconds before its first byte — over https the deck waits that long too); then its stream opens
const SYNTH_MS = 60_000;
const OPEN_MS = 5_000;
const MAX_RPC = 14_000; // LiveKit RPC payloads stop at 15 KiB (UTF-8 bytes)

type Waiter = (reader: ByteStreamReader) => void;
let room: Room | null = null;
const waiting = new Map<string, Waiter>();

/** this room carries the phone's voice now (the session page and the roots call it on connect) */
export function voiceRoom(r: Room): void {
  room = r;
  r.registerByteStreamHandler(TOPIC, (reader) => {
    const id = reader.info.attributes?.id || '';
    const w = waiting.get(id);
    if (!w) return; // nobody asked (a stopped reply): dropped
    waiting.delete(id);
    w(reader);
  });
  r.on(RoomEvent.Disconnected, () => {
    if (room === r) room = null;
  });
}

function agentOf(r: Room): string | null {
  // the job that serves the room (lib/voice-room.ts), else any agent in it
  const agents = Array.from(r.remoteParticipants.values()).filter(
    (p) => p.isAgent || p.identity.startsWith('agent-')
  );
  const serving = agents.find((p) => p.attributes?.['bifrost.serving'] === '1');
  return (serving || agents[0])?.identity ?? null;
}

/** test hook: a harness may watch the bytes that arrived over the room (never set in the app) */
type Tap = (chunk: Uint8Array, rate: number) => void;
const tap = () => (globalThis as unknown as { __bifrostTtsTap?: Tap }).__bifrostTtsTap;

/** the request: the words and the ask for piece marks (lib/tts-frames.ts) */
/** `voice`/`speed`: the worn skin look's speech voice (spec §2.1), sent only while a skin asks for one */
export type TtsBody = {
  text: string;
  lang?: string;
  sid?: string;
  frames?: boolean;
  voice?: string;
  speed?: number;
  /** the root that speaks (the route looks its voice up); left out = home */
  root?: string;
  /** "hear it" (settings): this voice, for this line only. Never in the room: an agent drops what it does not know */
  sample?: string;
};

/** the RPC payload, within LiveKit's cap (UTF-8 bytes); null = too big for the room, https takes it */
export function roomPayload(id: string, body: TtsBody): string | null {
  const p = JSON.stringify({
    id,
    text: body.text,
    lang: body.lang || '',
    ...(body.frames ? { frames: true } : {}),
    ...(body.voice ? { voice: body.voice, ...(body.speed ? { speed: body.speed } : {}) } : {}),
    ...(body.root ? { root: body.root } : {}),
  });
  return new TextEncoder().encode(p).length <= MAX_RPC ? p : null;
}

async function overRoom(body: TtsBody, signal: AbortSignal): Promise<Response | null> {
  const r = room;
  const agent = r && r.state === 'connected' ? agentOf(r) : null;
  if (!r || !agent || !trunkActive() || body.sample) return null;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = roomPayload(id, body);
  if (!payload) return null;
  // the stream may open the moment the agent answers: listen before asking
  let open: (r: ByteStreamReader | null) => void = () => {};
  const opened = new Promise<ByteStreamReader | null>((done) => (open = done));
  waiting.set(id, (reader) => open(reader));
  let rate = 0;
  let framing = '';
  let voice = '';
  try {
    const answer = JSON.parse(
      await r.localParticipant.performRpc({
        destinationIdentity: agent,
        method: 'tts_stream',
        payload,
        responseTimeout: SYNTH_MS,
      })
    ) as { status?: number; rate?: number; framing?: string; voice?: string };
    if (answer.status !== 200) throw new Error(`agent tts ${answer.status}`);
    rate = Number(answer.rate) || 24000;
    voice = typeof answer.voice === 'string' ? answer.voice : ''; // a chosen voice says it (never from an older agent)
    framing = typeof answer.framing === 'string' ? answer.framing : ''; // 'v1' only when the stream is framed
  } catch {
    waiting.delete(id);
    return null; // an agent without tts_stream, gone, or its TTS failed: https
  }
  const t = setTimeout(() => {
    waiting.delete(id);
    open(null);
  }, OPEN_MS);
  const reader = await opened;
  clearTimeout(t);
  if (!reader || signal.aborted) return null;
  const got = { reader, rate };
  const it = got.reader[Symbol.asyncIterator]();
  signal.addEventListener('abort', () => void it.return?.(), { once: true });
  const stream = new ReadableStream<Uint8Array>({
    async pull(ctl) {
      const { done, value } = await it.next();
      if (done) return ctl.close();
      tap()?.(value, got.rate);
      ctl.enqueue(value);
    },
    async cancel() {
      await it.return?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      'X-Sample-Rate': String(got.rate),
      'X-Bifrost-Tts': 'room',
      ...(framing ? { 'X-Tts-Framing': framing } : {}),
      ...(voice ? { 'X-Tts-Voice': voice } : {}),
    },
  });
}

/** the reply's PCM stream (int16 LE, X-Sample-Rate; framed when X-Tts-Framing says so): over the voice
 *  room when it can, else https */
export async function ttsStream(body: TtsBody, signal: AbortSignal): Promise<Response> {
  const viaRoom = await overRoom(body, signal).catch(() => null);
  if (viaRoom) return viaRoom;
  return askSpeech(body, signal);
}
