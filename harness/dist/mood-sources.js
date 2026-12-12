export const ASSUMED_CHARS_PER_SEC = 14;
/** (a) a fixed table: `[[seconds, emo, ms?], ...]`, in any order */
export function tableItems(rows) {
    return rows.map(([t, emo, ms]) => ({ at_media_seconds: t, emo, ...(ms === undefined ? {} : { ms }) }));
}
/** (b) one item per tagged segment. `durationSec` = the real length once known (the app re-calls this and
 *  hands the result to MoodQueue.replaceUnfired); without it the assumed rate stands. */
export function estimateItems(segs, totalChars, opts = {}) {
    if (!(totalChars > 0))
        return [];
    const dur = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : totalChars / (opts.charsPerSec || ASSUMED_CHARS_PER_SEC);
    const out = [];
    for (const s of segs) {
        if (!s.emo)
            continue; // an untagged lead keeps the neutral pose
        out.push({ at_media_seconds: (s.charStart / totalChars) * dur, emo: s.emo });
    }
    return out;
}
/** mouth openness per window from PCM the app already holds: RMS over ~40 ms, scaled so speech spans 0..1 */
export function mouthLevels(pcm, sampleRate, windowMs = 40) {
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
export function mouthAt(levels, t, windowMs = 40) {
    const i = Math.floor((t * 1000) / windowMs);
    return i >= 0 && i < levels.length ? levels[i] : 0;
}
