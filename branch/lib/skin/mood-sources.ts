/** The two ways the app fills the mood queue tonight (verdict §8), and the mouth level.
 *  (a) a fixed event table — a skin can be driven and tested with no text and no audio;
 *  (b) the character-share estimate from a parsed reply: segment start = charStart / totalChars × duration,
 *      the duration being an assumed speaking rate until the real one is known. Times are MEDIA seconds,
 *      so the user's playback speed does not enter (the assumed 14 chars/s is at speed 1.0). */
import type { Segment } from '../mood-tags';
import type { QueueItem } from './mood-queue';

export const ASSUMED_CHARS_PER_SEC = 14;

/** (a) a fixed table: `[[seconds, emo, ms?], ...]`, in any order */
export function tableItems(rows: [number, string, number?][]): QueueItem[] {
  return rows.map(([t, emo, ms]) => ({ at_media_seconds: t, emo, ...(ms === undefined ? {} : { ms }) }));
}

/** (b) one item per tagged segment. `durationSec` = the real length once known (the app re-calls this and
 *  hands the result to MoodQueue.replaceUnfired); without it the assumed rate stands. */
export function estimateItems(
  segs: (Pick<Segment, 'emo' | 'charStart'> & { stance?: string })[],
  totalChars: number,
  opts: { durationSec?: number; charsPerSec?: number } = {}
): QueueItem[] {
  if (!(totalChars > 0)) return [];
  const dur = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : totalChars / (opts.charsPerSec || ASSUMED_CHARS_PER_SEC);
  const out: QueueItem[] = [];
  for (const s of segs) {
    if (!s.emo) continue; // an untagged lead keeps the neutral pose
    out.push({ at_media_seconds: (s.charStart / totalChars) * dur, emo: s.emo, ...(s.stance ? { stance: s.stance } : {}) });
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
