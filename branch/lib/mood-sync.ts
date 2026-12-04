/** Mood marks on the media clock (vanta emotion sync, verdict §7.3 / §8).
 *
 *  A mark is a mood change pinned to a place in the reply's AUDIO (absolute sample, resolved to
 *  (piece, offset in piece) against the playlist). The speech deck's requestAnimationFrame loop asks
 *  `due()` with the PLAYING element's `currentTime` — media time, so pause and playbackRate never
 *  skew it — and dispatches what comes back. Pure: no DOM, no timers (dispatch at the bottom is
 *  guarded). Sources: `wrapper` (a MARK frame: sample-exact) or `estimate` (character share of the
 *  audio length known so far; re-anchored when the length grows and when the stream ends). */
import { type Mood, type Segment, moodOf } from '@/lib/mood-tags';

export type MarkVia = 'wrapper' | 'estimate';
export type Mark = { id: number; at: number; emo: string; mood: Mood; via: MarkVia; fired: boolean };
export type PieceSpan = { startSample: number; samples: number };

/** a mark older than this behind the play position is stale: skipped (only the latest one still applies) */
const STALE_SEC = 1.5;

export class MarkTable {
  marks: Mark[] = [];

  clear(): void {
    this.marks = [];
  }

  /** an unknown emo is no mark at all: the skin keeps its look */
  add(id: number, at: number, emo: unknown, via: MarkVia): void {
    const mood = moodOf(emo);
    if (!mood || typeof emo !== 'string' || !Number.isFinite(at) || at < 0) return;
    const e = emo.toLowerCase();
    const same = this.marks.find((m) => m.id === id);
    if (same) {
      if (same.fired) return;
      same.at = at;
      same.via = via;
      same.emo = e;
      same.mood = mood;
    } else this.marks.push({ id, at, emo: e, mood, via, fired: false });
    this.marks.sort((a, b) => a.at - b.at || a.id - b.id);
  }

  /** the estimate: segment k starts at charStart/totalChars of the audio (`totalSamples`). Unfired marks only. */
  estimate(segs: Pick<Segment, 'emo' | 'charStart'>[], totalChars: number, totalSamples: number): void {
    if (totalChars <= 0) return;
    segs.forEach((s, i) => {
      if (!s.emo) return;
      const have = this.marks.find((m) => m.id === i);
      if (have && have.via === 'wrapper') return; // a sample-exact mark is never re-guessed
      this.add(i, Math.round((s.charStart / totalChars) * totalSamples), s.emo, 'estimate');
    });
  }

  /** after a seek / piece restart: marks ahead of `posSample` re-arm; the latest one behind it applies now */
  rearm(posSample: number): void {
    let last: Mark | null = null;
    for (const m of this.marks) {
      if (m.at > posSample) m.fired = false;
      else {
        m.fired = true;
        last = m;
      }
    }
    if (last) last.fired = false; // fires on the next poll: the current look for this place
  }

  /** Marks to fire now. `idx` = the playing piece, `currentTime` = its element's media time (s). */
  due(pieces: PieceSpan[], idx: number, currentTime: number, rate: number, leadSec = 0): Mark[] {
    const p = pieces[idx];
    if (!p || !this.marks.length) return [];
    const nowAbs = p.startSample + currentTime * rate;
    const out: Mark[] = [];
    for (const m of this.marks) {
      if (m.fired) continue;
      if (m.at >= p.startSample + p.samples) break; // a later piece (or not received yet): its turn comes
      if (m.at < p.startSample) out.push(m); // an earlier piece we skipped past (seek): catch up
      else if (currentTime >= (m.at - p.startSample) / rate - leadSec) out.push(m);
    }
    if (!out.length) return out;
    const cut = nowAbs - STALE_SEC * rate;
    const fresh = out.filter((m) => m.at >= cut);
    for (const m of out) m.fired = true;
    return fresh.length ? fresh : [out[out.length - 1]];
  }
}

export type MoodEvent = {
  emo: string;
  mood: Mood;
  source: 'tag';
  /** seconds into the reply's audio (the mark's place) */
  t: number;
  /** crossfade the skin should use, ms */
  ms: number;
  /** debug: where the mark came from, the media position when it fired, the wall clock (s) */
  via: MarkVia;
  ct: number;
  at: number;
};

export function moodEvent(m: Mark, rate: number, playedSec: number, now = Date.now()): MoodEvent {
  return { emo: m.emo, mood: m.mood, source: 'tag', t: m.at / rate, ms: 250, via: m.via, ct: playedSec, at: now / 1000 };
}

/** window CustomEvent `ygg:mood`, and `--emo` / `--mood` on the document root (every skin below inherits them) */
export function dispatchMood(e: MoodEvent): void {
  if (typeof window === 'undefined') return;
  try {
    const root = document.documentElement;
    root.style.setProperty('--emo', e.emo);
    root.style.setProperty('--mood', e.mood);
    window.dispatchEvent(new CustomEvent('ygg:mood', { detail: e }));
  } catch {
    /* a skin must never break the voice */
  }
}

/** the reply ended or was stopped / barged in on: the brain's own state rules again */
export function endMood(reason: string): void {
  if (typeof window === 'undefined') return;
  try {
    const root = document.documentElement;
    if (root.style.getPropertyValue('--emo')) {
      root.style.removeProperty('--emo');
      root.style.removeProperty('--mood');
      window.dispatchEvent(new CustomEvent('ygg:mood-end', { detail: { reason } }));
    }
  } catch {
    /* ignore */
  }
}
