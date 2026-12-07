/**
 * The speech server behind /api/tts and /api/tts/stream (SPEACHES_URL), in one place.
 *
 * Two kinds of server answer there:
 *  - the voice wrapper (trunk/deploy/mlx_wrapper.py, edge/voice_server.py, and the Mac's old :8001
 *    server): no key, and its own /audio/speech_stream that streams raw int16 PCM with an
 *    X-Sample-Rate header;
 *  - a plain OpenAI-style server — oMLX on the Mac since its 12-06 rebuild: every call needs
 *    "Authorization: Bearer <key>" (401 without), there is no /audio/speech_stream (404), and the
 *    stream is /audio/speech with stream:true, which sends ONE WAV header and then the PCM.
 * Until 12-07 the routes only spoke the first kind, so the owner's spoken replies died with the
 * Mac's old server ("tts 500", owner 12-07 06:51Z: "speach to txt an txt to speech not workung").
 *
 * The key is SPEACHES_API_KEY (the voice agent reads the same variable for its STT).
 */

/** JSON headers for a speech-server call, with the bearer key when one is configured. */
export function speechHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = (process.env.SPEACHES_API_KEY || '').trim();
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

/**
 * The request body for an OpenAI-style server: the wrapper's `lang_code` becomes `language`
 * (oMLX ignores unknown fields, so the wrapper-only knobs can stay).
 */
export function openAiSpeechBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  if (out.language === undefined && typeof out.lang_code === 'string') out.language = out.lang_code;
  return out;
}

type WavInfo = { sampleRate: number; channels: number; bits: number; dataOffset: number };

/** Parse a RIFF/WAVE header far enough to find the PCM; null while more bytes are needed. */
export function parseWavHeader(b: Uint8Array): WavInfo | 'not-wav' | null {
  if (b.length < 12) return null;
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return 'not-wav';
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let pos = 12;
  let fmt: Omit<WavInfo, 'dataOffset'> | null = null;
  while (pos + 8 <= b.length) {
    const id = tag(pos);
    const size = dv.getUint32(pos + 4, true);
    if (id === 'data') {
      if (!fmt) return 'not-wav';
      return { ...fmt, dataOffset: pos + 8 };
    }
    if (id === 'fmt ') {
      if (pos + 8 + 16 > b.length) return null;
      fmt = {
        channels: dv.getUint16(pos + 10, true),
        sampleRate: dv.getUint32(pos + 12, true),
        bits: dv.getUint16(pos + 22, true),
      };
    }
    pos += 8 + size + (size % 2);
    if (pos > 64 * 1024) return 'not-wav'; // no data chunk in any sane header
  }
  return null;
}

/**
 * A WAV byte stream → its raw PCM, plus the format read from the header. A stream that is not
 * WAV (already raw PCM) passes through untouched with a null format. Cancelling the result
 * cancels the source.
 */
export async function wavStreamToPcm(
  src: ReadableStream<Uint8Array>
): Promise<{ body: ReadableStream<Uint8Array>; format: Omit<WavInfo, 'dataOffset'> | null }> {
  const reader = src.getReader();
  let head = new Uint8Array(0);
  let info: WavInfo | 'not-wav' | null = null;
  let ended = false;
  while (info === null) {
    const { done, value } = await reader.read();
    if (done) {
      ended = true;
      info = parseWavHeader(head);
      if (info === null) info = 'not-wav';
      break;
    }
    const joined = new Uint8Array(head.length + value.byteLength);
    joined.set(head, 0);
    joined.set(value, head.length);
    head = joined;
    info = parseWavHeader(head);
  }
  const rest = info === 'not-wav' ? head : head.subarray(info.dataOffset);
  const format =
    info === 'not-wav'
      ? null
      : { sampleRate: info.sampleRate, channels: info.channels, bits: info.bits };
  let first = rest.byteLength > 0 ? rest : null;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (first) {
        controller.enqueue(first);
        first = null;
        return;
      }
      if (ended) {
        controller.close();
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (e) {
        controller.error(e);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { body, format };
}

export type SpeechStream =
  | {
      ok: true;
      body: ReadableStream<Uint8Array>;
      sampleRate: string;
      spkEmb: string | null;
      via: 'wrapper' | 'openai';
    }
  | { ok: false; status: number; detail: string; via: 'wrapper' | 'openai' };

/**
 * Which stream door the server has, learned on the first call (per process): the wrapper's
 * /audio/speech_stream until it answers 404/405, then /audio/speech with stream:true.
 */
let streamDoor: 'wrapper' | 'openai' = 'wrapper';

/** For tests: forget what was learned about the server. */
export function resetSpeechStreamDoor(): void {
  streamDoor = 'wrapper';
}

/**
 * One streamed synthesis: raw int16 PCM out, whichever kind of server answers. `body` is the
 * wrapper-style request (model, voice, lang_code, …, input).
 */
export async function openSpeechStream(
  base: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<SpeechStream> {
  if (streamDoor === 'wrapper') {
    const up = await fetchImpl(`${base}/audio/speech_stream`, {
      method: 'POST',
      headers: speechHeaders(),
      body: JSON.stringify(body),
      signal,
    });
    if (up.status !== 404 && up.status !== 405) {
      if (!up.ok || !up.body) {
        const detail = await up.text().catch(() => '');
        return { ok: false, status: up.status, detail, via: 'wrapper' };
      }
      return {
        ok: true,
        body: up.body,
        sampleRate: up.headers.get('X-Sample-Rate') || '24000',
        spkEmb: up.headers.get('X-Spk-Emb'),
        via: 'wrapper',
      };
    }
    await up.body?.cancel().catch(() => {});
    streamDoor = 'openai';
  }
  const up = await fetchImpl(`${base}/audio/speech`, {
    method: 'POST',
    headers: speechHeaders(),
    body: JSON.stringify({ ...openAiSpeechBody(body), stream: true, response_format: 'wav' }),
    signal,
  });
  if (!up.ok || !up.body) {
    const detail = await up.text().catch(() => '');
    return { ok: false, status: up.status, detail, via: 'openai' };
  }
  const { body: pcm, format } = await wavStreamToPcm(up.body);
  return {
    ok: true,
    body: pcm,
    sampleRate: String(format?.sampleRate || up.headers.get('X-Sample-Rate') || '24000'),
    spkEmb: up.headers.get('X-Spk-Emb'),
    via: 'openai',
  };
}
