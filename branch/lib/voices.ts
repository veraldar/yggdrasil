/** The voices a root may speak in (skin-spec §13.5): a short list, crossed with what the speech server says
 *  it has (GET /v1/audio/voices → {complete, voices: [{id, lang, model, lang_code}]}).
 *
 *  A speech server without that route (today's Mac door, or the small one a Linux install brings) proves
 *  nothing, so the list is then what this computer's own settings vouch for: Kokoro's voices when its English
 *  is Kokoro, elise when its French is elise. Such a voice may still be refused; the speech route then says the
 *  words in today's voice (app/api/tts/stream). An answer that is incomplete, or none at all, keeps the last
 *  complete one: a restart of the server never makes a voice vanish.
 *
 *  Server only. */
import { fetch as undiciFetch } from 'undici';

export type VoiceLang = 'en' | 'fr';
export type Voice = { id: string; lang: VoiceLang; model: string; lang_code: string };

export const BASE = process.env.SPEACHES_URL || '';
export const MODEL_FR = process.env.TTS_MODEL_FR || 'mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-bf16';
export const VOICE_FR = process.env.TTS_VOICE_FR || 'serena';
// English: Kokoro-82M — native English female/male voices (lang codes are
// single letters: a=American, b=British, f=French — 'auto' is invalid there)
export const MODEL_EN = process.env.TTS_MODEL_EN || 'mlx-community/Kokoro-82M-bf16';
export const VOICE_EN = process.env.TTS_VOICE_EN || 'af_heart';
export const LANG_EN = process.env.TTS_LANG_EN || 'a';

/** the short list, in the order it is offered */
export const SHORT: readonly { id: string; lang: VoiceLang; code: string }[] = [
  { id: 'af_heart', lang: 'en', code: 'a' },
  { id: 'af_bella', lang: 'en', code: 'a' },
  { id: 'am_michael', lang: 'en', code: 'a' },
  { id: 'am_fenrir', lang: 'en', code: 'a' },
  { id: 'bf_emma', lang: 'en', code: 'b' },
  { id: 'bm_george', lang: 'en', code: 'b' },
  { id: 'elise', lang: 'fr', code: 'french' },
  { id: 'ff_siwis', lang: 'fr', code: 'f' },
];

export const FRESH_MS = 60_000;
const ASK_MS = 4_000;

function fixedList(): Voice[] {
  const kokoro = /kokoro/i.test(MODEL_EN) ? MODEL_EN : '';
  return SHORT.flatMap(({ id, lang, code }) => {
    const model = id === 'elise' ? (VOICE_FR === 'elise' ? MODEL_FR : '') : kokoro;
    return model ? [{ id, lang, model, lang_code: code }] : [];
  });
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/** the server's answer as the short list sees it; null = not an answer to go by (incomplete, or not a list) */
export function offeredIn(answer: unknown): Voice[] | null {
  const a = answer as { complete?: unknown; voices?: unknown } | null;
  if (!a || a.complete !== true || !Array.isArray(a.voices)) return null;
  const has = a.voices as Partial<Voice>[];
  return SHORT.flatMap(({ id, lang }) => {
    const v = has.find((x) => x?.id === id && x.lang === lang && str(x.model) && str(x.lang_code));
    return v ? [{ id, lang, model: v.model as string, lang_code: v.lang_code as string }] : [];
  });
}

let last: { at: number; list: Voice[] | null } = { at: -Infinity, list: null }; // list: the last complete one
let asking: Promise<void> | null = null;

function ask(now: () => number): Promise<void> {
  asking ??= undiciFetch(`${BASE}/audio/voices`, { signal: AbortSignal.timeout(ASK_MS) })
    .then(async (r) => {
      if (r.ok) {
        const list = offeredIn(await r.json().catch(() => null));
        if (list) last.list = list;
      } else {
        await r.body?.cancel();
        // the route is not there (a server put back to an older version): its last list proves nothing now
        if (r.status === 404 || r.status === 405) last.list = null;
      }
    })
    .catch(() => {})
    .finally(() => {
      last.at = now();
      asking = null;
    });
  return asking;
}

/** the voices on offer now. Asks the server when the list is a minute old, and waits for it `waitMs` at most
 *  (the ask goes on; its answer serves the next one). */
export async function voicesOffered(waitMs = ASK_MS, now: () => number = Date.now): Promise<Voice[]> {
  if (BASE && now() - last.at > FRESH_MS) {
    const p = ask(now);
    if (waitMs > 0) await Promise.race([p, new Promise((r) => setTimeout(r, waitMs))]);
  }
  return last.list ?? (BASE ? fixedList() : []);
}

/** tests */
export function resetVoices(): void {
  last = { at: -Infinity, list: null };
  asking = null;
}
