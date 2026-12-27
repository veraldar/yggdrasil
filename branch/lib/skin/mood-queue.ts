/** The skin's mood queue (verdict vanta-emotion-transport §8). Framework-free, no DOM reads, no timers.
 *
 *  The skin consumes ONLY a queue of `{at_media_seconds, emo, ms}`; it never parses text and never reads
 *  audio timing. The app feeds the items (lib/skin/mood-sources.ts) and calls `tick(nowSeconds)` with the
 *  reply's MEDIA clock (pause and playback speed are therefore free).
 *
 *    enqueue(items)         add items (an unknown or missing emo is dropped: the expression is held)
 *    replaceUnfired(items)  re-anchor the not-yet-fired items (the estimate, once the real length is known)
 *    clear()                reply stopped / barged in: queue empty, back to neutral, `ygg:mood-end`
 *    tick(now)              fires what is due, returns { weights, active, lastFired, mouth }
 *    setMouth(level 0..1)   the app's amplitude estimate; the skin only reads it back from tick()
 *
 *  weights: one number per emotion, 0..1, summing to 1; calm = 1 is the neutral pose. A fired item cross-fades
 *  from the weights AT ITS OWN TIME to a single emotion over `ms` (default 250, smoothstep in-out); a new item
 *  during a fade starts from wherever the fade is. A `tick` with an earlier time than the last one is a
 *  seek: the queue replays silently and only the look that applies at that time is fired. */
import { EMOS, type Emo, type Mood, moodOf } from '../mood-tags';

/** stance (voice cursor spec rev 4): how the words are meant — sincere (default), sarcastic, deadpan */
export type Stance = 'sincere' | 'sarcastic' | 'deadpan';
const STANCES: readonly string[] = ['sincere', 'sarcastic', 'deadpan'];
/** `face`: the model's own feeling word (contract 1.1 `mood.face`): carried beside `emo`, never read by the queue */
export type QueueItem = { at_media_seconds: number; emo: string; ms?: number; stance?: string; face?: string };
export type Weights = Record<Emo, number>;
export type Fired = { emo: Emo; mood: Mood; stance: Stance; t: number; ms: number; face?: string };
export type Tick = { weights: Weights; active: Emo | null; lastFired: Fired | null; mouth: number };
/** what the skin root receives when an item becomes active (default: window event + CSS properties) */
export type Sink = { fire(e: Fired): void; end(): void };

export const DEFAULT_MS = 250;

type Entry = { at: number; emo: Emo; mood: Mood; stance: Stance; face?: string; ms: number; fired: boolean };

const neutral = (): Weights => {
  const w = {} as Weights;
  for (const e of EMOS) w[e] = e === 'calm' ? 1 : 0;
  return w;
};
const ease = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p));

/** window CustomEvent `ygg:mood` + `--emo` / `--mood` / `--stance` on document.documentElement; guarded for SSR and tests */
export const domSink: Sink = {
  fire(e) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    try {
      document.documentElement.style.setProperty('--emo', e.emo);
      document.documentElement.style.setProperty('--mood', e.mood);
      document.documentElement.style.setProperty('--stance', e.stance);
      window.dispatchEvent(
        new CustomEvent('ygg:mood', { detail: { emo: e.emo, mood: e.mood, stance: e.stance, face: e.face ?? null, source: 'tag', t: e.t, ms: e.ms } })
      );
    } catch {
      /* a skin never breaks the voice */
    }
  },
  end() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    try {
      if (!document.documentElement.style.getPropertyValue('--emo')) return;
      document.documentElement.style.removeProperty('--emo');
      document.documentElement.style.removeProperty('--mood');
      document.documentElement.style.removeProperty('--stance');
      window.dispatchEvent(new CustomEvent('ygg:mood-end'));
    } catch {
      /* ignore */
    }
  },
};

export class MoodQueue {
  private items: Entry[] = [];
  private from: Weights = neutral();
  private to: Weights = neutral();
  private fadeAt = 0; // media time the current fade started
  private fadeMs = 0;
  private lastNow = -Infinity;
  private last: Fired | null = null;
  private level = 0;

  private sink: Sink | null;

  constructor(sink: Sink | null = domSink) {
    this.sink = sink;
  }

  private static entry(i: QueueItem): Entry | null {
    const mood = moodOf(i?.emo);
    const at = Number(i?.at_media_seconds);
    if (!mood || !Number.isFinite(at) || at < 0) return null;
    const ms = Number(i.ms);
    const st = typeof i.stance === 'string' ? i.stance.toLowerCase() : '';
    const stance = (STANCES.includes(st) ? st : 'sincere') as Stance;
    const face = typeof i.face === 'string' && i.face ? { face: i.face.toLowerCase() } : {};
    return { at, emo: (i.emo as string).toLowerCase() as Emo, mood, stance, ...face, ms: Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_MS, fired: false };
  }

  enqueue(items: QueueItem[]): void {
    for (const i of Array.isArray(items) ? items : []) {
      const e = MoodQueue.entry(i);
      if (e) this.items.push(e);
    }
    this.items.sort((a, b) => a.at - b.at);
  }

  /** The estimate corrected against the real length: `items` is the WHOLE re-made list (same order, new
   *  times). The first N, N = how many already fired, are those same items and are skipped; the rest
   *  replace the unfired ones. */
  replaceUnfired(items: QueueItem[]): void {
    const fired = this.items.filter((e) => e.fired);
    const sorted = (Array.isArray(items) ? items : [])
      .filter((i) => MoodQueue.entry(i))
      .sort((a, b) => a.at_media_seconds - b.at_media_seconds);
    this.items = fired;
    this.enqueue(sorted.slice(fired.length));
  }

  clear(): void {
    this.items = [];
    this.from = neutral();
    this.to = neutral();
    this.fadeAt = 0;
    this.fadeMs = 0;
    this.lastNow = -Infinity;
    this.last = null;
    this.level = 0;
    this.sink?.end();
  }

  setMouth(level: number): void {
    this.level = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;
  }

  private at(t: number): Weights {
    const e = this.fadeMs > 0 ? ease((t - this.fadeAt) / (this.fadeMs / 1000)) : 1;
    const w = {} as Weights;
    for (const k of EMOS) w[k] = this.from[k] * (1 - e) + this.to[k] * e;
    return w;
  }

  private apply(e: Entry, emit: boolean): void {
    e.fired = true;
    this.from = this.at(e.at);
    this.to = {} as Weights;
    for (const k of EMOS) this.to[k] = k === e.emo ? 1 : 0;
    this.fadeAt = e.at;
    this.fadeMs = e.ms;
    this.last = { emo: e.emo, mood: e.mood, stance: e.stance, ...(e.face ? { face: e.face } : {}), t: e.at, ms: e.ms };
    if (emit) this.sink?.fire(this.last);
  }

  tick(now: number): Tick {
    const t = Number.isFinite(now) ? Math.max(0, now) : 0;
    if (t < this.lastNow) {
      // a seek back: replay from the start, silently, and announce only the look that applies at `t`
      for (const e of this.items) e.fired = false;
      this.from = neutral();
      this.to = neutral();
      this.fadeMs = 0;
      this.last = null;
      let last: Entry | null = null;
      for (const e of this.items) {
        if (e.at > t) break;
        this.apply(e, false);
        last = e;
      }
      if (last) this.sink?.fire(this.last!);
      else this.sink?.end();
    } else {
      for (const e of this.items) {
        if (e.at > t) break;
        if (!e.fired) this.apply(e, true);
      }
    }
    this.lastNow = t;
    return { weights: this.at(t), active: this.last?.emo ?? null, lastFired: this.last, mouth: this.level };
  }
}

/** the one queue the app feeds and the skins read */
export const moodQueue = new MoodQueue();
