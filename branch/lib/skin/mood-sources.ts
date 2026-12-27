/** The two ways the app fills the mood queue tonight (verdict §8), the mouth level and the mouth shape.
 *  (a) a fixed event table — a skin can be driven and tested with no text and no audio;
 *  (b) the character-share estimate from a parsed reply: segment start = charStart / totalChars × duration,
 *      the duration being an assumed speaking rate until the real one is known. Times are MEDIA seconds,
 *      so the user's playback speed does not enter (the assumed 14 chars/s is at speed 1.0). */
import type { Segment } from '../mood-tags';
import type { MouthShape } from './contract/snapshot';
import type { QueueItem } from './mood-queue';

export const ASSUMED_CHARS_PER_SEC = 14;

/** (a) a fixed table: `[[seconds, emo, ms?], ...]`, in any order */
export function tableItems(rows: [number, string, number?][]): QueueItem[] {
  return rows.map(([t, emo, ms]) => ({ at_media_seconds: t, emo, ...(ms === undefined ? {} : { ms }) }));
}

/** (b) one item per tagged segment. `durationSec` = the real length once known (the app re-calls this and
 *  hands the result to MoodQueue.replaceUnfired); without it the assumed rate stands. */
export function estimateItems(
  segs: (Pick<Segment, 'emo' | 'charStart'> & { stance?: string; face?: string })[],
  totalChars: number,
  opts: { durationSec?: number; charsPerSec?: number } = {}
): QueueItem[] {
  if (!(totalChars > 0)) return [];
  const dur = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : totalChars / (opts.charsPerSec || ASSUMED_CHARS_PER_SEC);
  const out: QueueItem[] = [];
  for (const s of segs) {
    if (!s.emo) continue; // an untagged lead keeps the neutral pose
    out.push({ at_media_seconds: (s.charStart / totalChars) * dur, emo: s.emo, ...(s.stance ? { stance: s.stance } : {}), ...(s.face ? { face: s.face } : {}) });
  }
  return out;
}

/** mouth openness per window from PCM the app already holds: RMS over ~40 ms, scaled so speech spans 0..1 */
export function mouthLevels(pcm: Int16Array | Float32Array, sampleRate: number, windowMs = 40): Float32Array {
  const w = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  const n = Math.ceil(pcm.length / w);
  const out = new Float32Array(n);
  const scale = pcm instanceof Int16Array ? 1 / 32768 : 1;
  for (let k = 0; k < n; k++) {
    let sum = 0;
    const a = k * w;
    const b = Math.min(pcm.length, a + w);
    for (let i = a; i < b; i++) {
      const v = pcm[i] * scale;
      sum += v * v;
    }
    out[k] = Math.min(1, Math.sqrt(sum / Math.max(1, b - a)) * 6);
  }
  return out;
}

/** the level at media time `t` (seconds) in a list made by mouthLevels */
export function mouthAt(levels: ArrayLike<number>, t: number, windowMs = 40): number {
  const i = Math.floor((t * 1000) / windowMs);
  return i >= 0 && i < levels.length ? levels[i] : 0;
}

// ---- the mouth SHAPE (contract 1.1 `levels.shape`) --------------------------------------------------------------
// Read off the sound alone, window by window, from where its energy sits (the vowel's two resonances, F1 and F2):
//   sub    80–350 Hz   the voice itself; alone = lips together (m b n), or the F1 of "ee"/"oo"
//   low    350–600     F1 of a half-open vowel (e, o)
//   open   600–1100    F1 of "a" — the jaw is down (also F2 of "oo"/"o", far weaker)
//   mid   1100–1700    F2 of the central vowels
//   front 1700–3400    F2 of "ee"/"eh": lips spread
//   fric  3400–8000    s, sh, f: teeth close, lips a little spread
// An estimate, not phonemes: enough to tell a, ee, oo and m apart on a face.
const BAND_EDGES = [80, 350, 600, 1100, 1700, 3400, 8000];
/** 0 at `from`, 1 at `to`, straight between (`to` may be under `from`: then it falls) */
const ramp = (x: number, from: number, to: number) => Math.min(1, Math.max(0, (x - from) / (to - from)));
const db = (x: number) => 10 * Math.log10(x + 1e-12);

/** a radix-2 FFT of one size (a power of two), in place, its turns worked out once */
function fftOf(n: number): (re: Float64Array, im: Float64Array) => void {
  const cos = new Float64Array(n >> 1);
  const sin = new Float64Array(n >> 1);
  for (let k = 0; k < n >> 1; k++) {
    cos[k] = Math.cos((-2 * Math.PI * k) / n);
    sin[k] = Math.sin((-2 * Math.PI * k) / n);
  }
  const rev = new Uint32Array(n);
  for (let i = 1; i < n; i++) rev[i] = (rev[i >> 1] >> 1) | (i & 1 ? n >> 1 : 0);
  return (re, im) => {
    for (let i = 1; i < n; i++) {
      const j = rev[i];
      if (i < j) {
        const r = re[i];
        const m = im[i];
        re[i] = re[j];
        im[i] = im[j];
        re[j] = r;
        im[j] = m;
      }
    }
    for (let half = 1; half < n; half <<= 1) {
      const step = n / (half * 2);
      for (let a = 0; a < n; a += half * 2) {
        for (let k = 0; k < half; k++) {
          const i = a + k;
          const j = i + half;
          const tr = re[j] * cos[k * step] - im[j] * sin[k * step];
          const ti = re[j] * sin[k * step] + im[j] * cos[k * step];
          re[j] = re[i] - tr;
          im[j] = im[i] - ti;
          re[i] += tr;
          im[i] += ti;
        }
      }
    }
  };
}

/** silence: the lips are together and nothing else */
export const SHUT: MouthShape = Object.freeze({ open: 0, wide: 0, round: 0, closed: 1 });
const two = (x: number) => Math.round(x * 100) / 100;

/** The mouth shape of one stretch of audio, at media time `t` (seconds): the same ~40 ms windows as mouthLevels, past its
 *  ends shut. A window is worked out when it is first asked for and kept, so audio that no skin draws costs nothing
 *  (it keeps its own 16-bit copy: the deck reuses the buffer it hands in). */
export function mouthShaper(audio: Int16Array | Float32Array, sampleRate: number, windowMs = 40): (t: number) => MouthShape {
  const pcm =
    audio instanceof Int16Array ? audio.slice() : Int16Array.from(audio, (v) => Math.max(-1, Math.min(1, v)) * 32767);
  const w = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  let size = 1;
  while (size < w) size <<= 1;
  const fft = fftOf(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const hann = Float64Array.from({ length: w }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, w - 1)));
  const bins = BAND_EDGES.map((hz) => Math.min(size >> 1, Math.round((hz * size) / sampleRate)));
  const done: MouthShape[] = [];

  const read = (a: number): MouthShape => {
    const part = pcm.subarray(a, a + w);
    const level = mouthLevels(part, sampleRate, windowMs)[0];
    if (level < 0.04) return SHUT;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < part.length; i++) re[i] = (part[i] / 32768) * hann[i];
    fft(re, im);
    const [sub, low, open, mid, front, fric] = bins.slice(1).map((end, b) => {
      let sum = 0;
      for (let i = bins[b]; i < end; i++) sum += re[i] * re[i] + im[i] * im[i];
      return sum;
    });
    const all = sub + low + open + mid + front + fric + 1e-12;
    // lips together: (almost) all of it is the voice's own low hum, with no upper resonance ("ee" has one), or next to no
    // sound at all
    const hum = ramp(db(sub) - db(low + open + mid + front + fric), 9, 16) * ramp(db(front) - db(sub), -24, -32);
    const closed = Math.max(hum, ramp(level, 0.14, 0.04));
    const hiss = ramp(fric / all, 0.35, 0.7);
    const vowel = (1 - closed) * (1 - hiss);
    const jaw = vowel * ramp((open + 0.45 * low) / (sub + low + open + 1e-12), 0.08, 0.6);
    // the upper resonance against the lower ones: high and loud = spread; next to nothing up there = pursed
    const upper = db(mid + front) - db(sub + low + open);
    const spread = ramp(front / (open + mid + front + 1e-12), 0.2, 0.7) * ramp(upper, -34, -24);
    const dark = ramp(upper, -14, -24) * (1 - spread);
    return {
      open: two(jaw),
      wide: two(Math.max(vowel * spread, (1 - closed) * hiss * 0.6)),
      round: two(vowel * dark * (1 - 0.8 * jaw)),
      closed: two(closed),
    };
  };

  return (t) => {
    const i = Math.floor((t * 1000) / windowMs);
    if (!(i >= 0 && i * w < pcm.length)) return SHUT;
    return (done[i] ??= read(i * w));
  };
}
