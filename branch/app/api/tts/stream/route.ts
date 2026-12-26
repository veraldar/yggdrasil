/**
 * Streaming TTS: POST { text, lang } → raw PCM stream (int16 LE, X-Sample-Rate
 * header, 24kHz). With `frames: true` the ask goes on to the Mac's door; a
 * door that frames answers `X-Tts-Framing: v1` and the body is v1 frames
 * (lib/tts-frames.ts: PCM + PIECE marks of its own sentence pieces), passed
 * through untouched with that header. An old door ignores the ask and answers
 * raw PCM: no header, as before. Only words go to the voice: the reply's
 * feeling track stays on the phone (spec rev 4). ONE continuous generation on the Mac for the whole message
 * (wrapper /v1/audio/speech_stream) — the speaker is physically constant, no
 * chunk boundaries. Pure pass-through; the phone never touches the LAN.
 *
 * Stutter diagnostics (M0): the pass-through is tapped — every chunk's
 * arrival gap (Mac→box) and write time (box→phone) is recorded; one JSON
 * summary line lands in .diag/tts-YYYY-MM-DD.log keyed by the client's sid
 * (same id in the client's tts-chunk diag events) so both legs of one reply
 * can be correlated. 24k int16 = 48,000 bytes of audio per second.
 */
import { NextResponse } from 'next/server';
import { appendFile, mkdir } from 'fs/promises';
import os from 'os';
import path from 'path';
import { IDEM_HEADER } from '@/lib/idem';
import { FrameDecoder, FRAMING } from '@/lib/tts-frames';
import { voiceOfRoot } from '@/lib/voice-of-root';
import { BASE, LANG_EN, MODEL_EN, MODEL_FR, VOICE_EN, VOICE_FR, type Voice, voicesOffered } from '@/lib/voices';

export const dynamic = 'force-dynamic';

const BYTES_PER_SEC = 48_000; // 24kHz × 2 bytes (int16 LE mono)
const DIAG_DIR = path.join(process.cwd(), '.diag');

/**
 * The Mac's speech_stream wrapper runs ONE generation at a time: a second
 * incoming request RESETS the in-flight one (reproduced 10-03: 4 parallel
 * streams → 3 connections reset, the survivor truncated after one chunk).
 * Any concurrent speaker — a replay while a reply streams, a second device,
 * an e2e probe — therefore kills the playing reply mid-air: the audible
 * stutter/stop. The route is the single door all TTS traffic passes, so the
 * serialization lives here: FIFO queue, each stream holds the slot until its
 * BODY has fully streamed (not merely until the Response is constructed —
 * that released too early and kept the mutual kill alive). The Mac
 * synthesizes 3-30× realtime, so a queued reply typically starts within
 * ~1-2s. Bounded: a wedged holder blocks at most LOCK_WAIT_CAP_MS, then the
 * next stream goes anyway; a queued client that disconnects gives its slot
 * back immediately.
 */
const LOCK_WAIT_CAP_MS = 30_000;
let ttsTail: Promise<unknown> = Promise.resolve();

/**
 * ONE SPEECH, ONE GENERATION (12-25 16:36, live: a reply asked for twice was made twice, one after
 * the other, and stopped before it made a sound). The phone's service worker asks again over the
 * trunk's TLS when its pinned channel is lost (public/sw.js), with the SAME id. Not lib/idem.ts: it
 * keeps whole answers, and the first answer went to a road nobody listens on. Here the later copy
 * TAKES OVER: the older one's upstream is aborted and its place in the queue — or the slot itself —
 * is the newer one's at once. `x-bifrost-try` orders the copies: the first ask, stuck in a stalled
 * channel, can arrive after the second and must not take the speech back from it.
 */
const TRY_HEADER = 'x-bifrost-try';
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const ASKED_KEEP_MS = 10 * 60_000;

type Turn = {
  attempt: number;
  at: number;
  /** the turn before this one in the queue (it only ever resolves) */
  prev: Promise<unknown>;
  /** lets the turn behind this one go */
  free: () => void;
  /** it got the slot; and it still owns its place (false: done, given up or taken over) */
  started: boolean;
  live: boolean;
  /** aborted when a later copy takes over */
  stop: AbortController;
};
/** the newest copy of each request id (no bodies: a few numbers each, kept 10 min) */
const asked = new Map<string, Turn>();

const superseded = () =>
  NextResponse.json(
    { error: 'superseded', why: 'given up, or a later copy of this request makes the speech' },
    { status: 409, headers: { 'Cache-Control': 'no-store' } }
  );

function withTtsGenerationLock(
  req: Request,
  fn: (queuedMs: number, release: () => void, stop: AbortSignal) => Promise<Response>
): Promise<Response> {
  const t0 = performance.now();
  const given = req.headers.get(IDEM_HEADER) || '';
  const id = ID_RE.test(given) ? given : '';
  const attempt = Number(req.headers.get(TRY_HEADER)) || 1;
  const now = Date.now();
  for (const [k, v] of asked) if (!v.live && now - v.at > ASKED_KEEP_MS) asked.delete(k);
  const old = id ? asked.get(id) : undefined;
  if (old && attempt < old.attempt) return Promise.resolve(superseded());

  const me: Turn = {
    attempt,
    at: now,
    prev: ttsTail,
    free: () => {},
    started: false,
    live: true,
    stop: new AbortController(),
  };
  if (old?.live) {
    me.prev = old.started ? Promise.resolve() : old.prev;
    me.free = old.free;
    old.live = false; // its release() frees nothing any more: the place is ours
    old.stop.abort(new DOMException('a later copy took over', 'AbortError'));
    console.log(`[tts] ${id.slice(0, 8)}: copy ${attempt} takes over from copy ${old.attempt} (${now - old.at} ms old)`);
  } else {
    ttsTail = new Promise<void>((r) => {
      me.free = r;
    });
  }
  if (id) asked.set(id, me);

  const release = () => {
    if (!me.live) return;
    me.live = false;
    me.free();
  };
  let capTimer!: ReturnType<typeof setTimeout>;
  const capped = new Promise<void>((r) => {
    capTimer = setTimeout(r, LOCK_WAIT_CAP_MS);
  });
  const over = AbortSignal.any([req.signal, me.stop.signal]);
  const aborted = new Promise<never>((_, rej) => {
    if (over.aborted) rej(new DOMException('aborted', 'AbortError'));
    else
      over.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')), {
        once: true,
      });
  });
  return Promise.race([me.prev, capped, aborted])
    .catch((e) => {
      // never got the slot: the turn behind may go once the one AHEAD is done, not now — a
      // generation started beside a running one resets it (above)
      void me.prev.then(release);
      throw e;
    })
    .then(() => {
      me.started = true;
      return fn(performance.now() - t0, release, me.stop.signal).catch((e) => {
        release(); // fn failed before its body could own the slot
        throw e;
      });
    })
    .catch((e) => {
      if (me.stop.signal.aborted) return superseded();
      throw e;
    })
    .finally(() => clearTimeout(capTimer));
}

/** the phone gave this speech up (lib/speech-ask.ts): every copy of it, running, queued or still on
 *  its way. Said out loud because a hang-up is not heard here before the next write (server.mjs
 *  httpAllowHalfOpen): req.signal stays silent through the whole synthesis. */
export async function DELETE(req: Request) {
  const id = req.headers.get(IDEM_HEADER) || '';
  if (!ID_RE.test(id)) return NextResponse.json({ error: 'no id' }, { status: 400 });
  const t = asked.get(id);
  if (t) {
    t.attempt = Infinity;
    if (t.live) t.stop.abort(new DOMException('given up', 'AbortError'));
  } else
    asked.set(id, {
      attempt: Infinity,
      at: Date.now(),
      prev: Promise.resolve(),
      free: () => {},
      started: false,
      live: false,
      stop: new AbortController(),
    });
  return new Response(null, { status: 204 });
}

function installCmd(): string {
  const trunk = (process.env.BIFROST_TRUNK_URL || process.env.BIFROST_PUBLIC_URL || '')
    .trim()
    .replace(/\/+$/, '');
  return trunk
    ? `curl -fsSL ${trunk}/install/root.sh | bash -s -- --voice`
    : 'bash root.sh --voice';
}

export async function POST(req: Request) {
  if (!BASE) {
    return NextResponse.json(
      {
        error: 'voice-unavailable',
        why: 'voice is not installed on this computer',
        fix: installCmd(),
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  try {
    const { text, lang, seed, sid, frames, voice, speed, root, sample } = (await req.json()) as {
      text?: string;
      lang?: 'fr' | 'en';
      seed?: number;
      sid?: string;
      frames?: unknown;
      voice?: unknown;
      speed?: unknown;
      /** the root that speaks; left out = home (lib/voice-of-root.ts) */
      root?: unknown;
      /** "hear it" on a settings page: this voice, for this line only */
      sample?: unknown;
    };
    const input = (text || '').slice(0, 4000);
    // piece marks (lib/tts-frames.ts): only when the phone asks
    const framing = frames === true ? { frames: true } : {};
    if (!input.trim()) return NextResponse.json({ error: 'empty text' }, { status: 400 });
    const french = lang === 'fr' ? true : lang === 'en' ? false : true; // franglais → French
    const body = french
      ? {
          model: MODEL_FR,
          voice: VOICE_FR,
          lang_code: 'french',
          temperature: 0.2,
          top_k: 20,
          repetition_penalty: 1.3,
          streaming_interval: 4.0,
          seed: typeof seed === 'number' ? seed : undefined,
          input,
          ...framing,
        }
      : {
          model: MODEL_EN,
          // a worn skin look's voice (spec §2.1), English only; anything that is not a plain voice id is the app's own
          voice:
            typeof voice === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(voice) ? voice : VOICE_EN,
          ...(typeof speed === 'number' && speed >= 0.5 && speed <= 2 ? { speed } : {}),
          lang_code: LANG_EN,
          temperature: 0.2,
          top_k: 20,
          repetition_penalty: 1.3,
          streaming_interval: 4.0,
          input,
          ...framing,
        };
    // a voice somebody chose brings its own model and language code; the skin look's voice and speed give way
    const said = (v: Voice) => ({
      model: v.model,
      voice: v.id,
      lang_code: v.lang_code,
      temperature: 0.2,
      top_k: 20,
      repetition_penalty: 1.3,
      streaming_interval: 4.0,
      seed: french && typeof seed === 'number' ? seed : undefined,
      input,
      ...framing,
    });
    const l = french ? 'fr' : 'en';
    let choice: Promise<Voice | null>;
    if (sample !== undefined) {
      const v = (await voicesOffered()).find((x) => x.id === sample && x.lang === l);
      if (!v) return NextResponse.json({ error: 'not a voice on offer' }, { status: 400 });
      choice = Promise.resolve(v);
    } else choice = voiceOfRoot(root, l).catch(() => null); // asked now, read once it is our turn: the queue keeps its order
    return withTtsGenerationLock(req, async (queuedMs, release, stop) => {
      let chosen = await choice;
      // stop: given up (DELETE) or taken over by a later copy — cancel the upstream generation
      // NOW, or it holds the lock for the full synthesis while the next queued reply waits behind
      // a corpse. req.signal: the phone's hang-up, where the server hears it
      const signal = AbortSignal.any([req.signal, stop, AbortSignal.timeout(600_000)]);
      const ask = (b: unknown) =>
        fetch(`${BASE}/audio/speech_stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(b),
          signal,
        });
      const first = chosen
        ? await ask(said(chosen)).catch((e) => {
            if (signal.aborted) throw e;
            return null;
          })
        : null;
      if (chosen && !first?.ok) {
        // the server will not say it in the chosen voice: the words matter more than the voice
        console.warn(`[tts] ${chosen.id} refused (${first?.status ?? 'no answer'}): today's voice says it`);
        await first?.body?.cancel().catch(() => {});
        chosen = null;
      }
      const up = chosen && first ? first : await ask(body);
      if (!up.ok || !up.body) {
        release(); // upstream failed before a body existed — free the lock immediately
        const detail = await up.text().catch(() => '');
        return NextResponse.json(
          { error: `tts upstream ${up.status}${detail ? `: ${detail.slice(0, 120)}` : ''}` },
          { status: 502 }
        );
      }
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Sample-Rate': up.headers.get('X-Sample-Rate') || '24000',
      };
      // a door that framed says so; the phone reads the header, so the same bytes mean the same
      // thing on both sides (an old door: no header, raw PCM, as before)
      const framed = up.headers.get('X-Tts-Framing') === FRAMING;
      if (framed) headers['X-Tts-Framing'] = FRAMING;
      if (chosen) headers['X-Tts-Voice'] = chosen.id; // absent: today's voice
      let frameCount = framed ? new FrameDecoder() : null; // metrics: PCM payload bytes only
      let pieces = 0;
      const spk = up.headers.get('X-Spk-Emb');
      if (spk) headers['X-Spk-Emb'] = spk;
      if (sid) headers['X-Tts-Sid'] = sid;
      // ---- pass-through with metrics; the lock holds until the BODY ends ----
      const t0 = performance.now();
      let ttfc = 0;
      let last = 0;
      let bytes = 0;
      const gaps: number[] = [];
      const reader = up.body!.getReader();
      let closed = false;
      const logSummary = () => {
        if (closed) return;
        closed = true;
        // fire & forget: the summary must never delay/destroy the stream tail
        const totalMs = Math.round(performance.now() - t0);
        const audioSec = +(bytes / BYTES_PER_SEC).toFixed(2);
        const maxGap = gaps.length ? Math.max(...gaps) : 0;
        const avgGap = gaps.length
          ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length)
          : 0;
        // rtf > 1 ⇒ the Mac produced audio slower than realtime ⇒ playback
        // underruns regardless of the network; load = box loadavg[0] for context
        const rtf = audioSec > 0 ? +(totalMs / 1000 / audioSec).toFixed(2) : 0;
        const line = JSON.stringify({
          ts: new Date().toISOString(),
          sid: sid || '-',
          lang: lang || 'auto',
          ...(framed ? { framed: 1, pieces } : {}),
          ...(chosen ? { root: typeof root === 'string' ? root.slice(0, 64) : '-', voice: chosen.id } : {}),
          chars: input.length,
          bytes,
          audioSec,
          queuedMs: Math.round(queuedMs),
          fetchMs: Math.round(ttfc || 0),
          totalMs,
          rtf,
          chunks: gaps.length + 1,
          avgGap,
          maxGap,
          load: +os.loadavg()[0].toFixed(2),
          gaps: gaps.slice(0, 120),
        });
        void mkdir(DIAG_DIR, { recursive: true })
          .then(() =>
            appendFile(
              path.join(DIAG_DIR, `tts-${new Date().toISOString().slice(0, 10)}.log`),
              line + '\n'
            )
          )
          .catch(() => {});
        console.log(`[tts-metrics] ${line}`);
      };
      const out = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              release(); // body finished — the Mac is free for the next reply
              logSummary();
              controller.close();
              return;
            }
            const now = performance.now();
            if (!ttfc) {
              ttfc = now - t0; // first body byte: synthesis of the first chunk + fetch
            } else {
              gaps.push(Math.round(now - last));
            }
            last = now;
            if (frameCount) {
              try {
                const before = frameCount.pcmBytes;
                frameCount.push(value);
                bytes += frameCount.pcmBytes - before;
                pieces = frameCount.pieces;
              } catch {
                frameCount = null; // not v1 after all: count the rest whole, pass it on as is
                bytes += value.byteLength;
              }
            } else bytes += value.byteLength;
            controller.enqueue(value);
          } catch (e) {
            release(); // upstream died/reset — free the slot, log what arrived
            logSummary();
            controller.error(e);
          }
        },
        cancel(reason) {
          // phone hung up mid-stream (stopSpeech abort, nav) — free the Mac
          release();
          logSummary();
          void reader.cancel(reason).catch(() => {});
        },
      });
      return new Response(out, { headers });
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
