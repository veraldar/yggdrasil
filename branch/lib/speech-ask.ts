/** One spoken reply asked of the box over https (lib/voice-tts.ts, lib/onboard-voice.ts), under one id.
 *
 *  The id is what makes one speech ONE: the service worker may have to ask again on the other road
 *  (public/sw.js speak), and the route then ends the first copy instead of making both.
 *
 *  And it is how a speech is GIVEN UP while it is being made. An aborted fetch does not say so to
 *  anyone (measured 12-25): Chromium does not tell the service worker (its request.signal stays
 *  silent), and the app server cannot tell a phone that hung up from the bridge's usual half-close
 *  (server.mjs httpAllowHalfOpen) until it next writes — with the first sound. So a stopped reply
 *  went on being made, and the next one queued behind it. The page says it: to the worker, which
 *  drops its copy, and to the route. */
import { IDEM_HEADER } from '@/lib/idem';

const SPEECH = '/api/tts/stream';

export async function askSpeech(body: unknown, signal: AbortSignal): Promise<Response> {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  let over = false; // answered to the end (or failed): nothing left to give up
  signal.addEventListener(
    'abort',
    () => {
      if (over) return;
      over = true;
      try {
        navigator.serviceWorker?.controller?.postMessage({ bifrostSpeechDrop: id });
      } catch {
        /* no worker */
      }
      void fetch(SPEECH, { method: 'DELETE', headers: { [IDEM_HEADER]: id } }).catch(() => {});
    },
    { once: true }
  );
  try {
    const r = await fetch(SPEECH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [IDEM_HEADER]: id },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok || !r.body) {
      over = true;
      return r;
    }
    const whole = new TransformStream<Uint8Array, Uint8Array>({
      flush() {
        over = true;
      },
    });
    return new Response(r.body.pipeThrough(whole), { status: r.status, headers: r.headers });
  } catch (e) {
    over = true;
    throw e;
  }
}
