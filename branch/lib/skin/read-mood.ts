/** The feelings of a reply that is READ, not spoken. A spoken reply's feelings reach a figure on the audio clock
 *  (mood-queue.ts); a reply that only arrives as text had none, so in a typed chat the figure never showed one.
 *
 *    readingPlan(raw)   the reply's own cues (its <feel> plan, or its tags) laid on a reading clock
 *    ReadMood.see(now)  told what the page shows on every change; plays a reply once, when it arrives finished
 *
 *  Only a reply that a run on this page brought is played: never the one already there when the page opens. A new run, or
 *  the voice (which has the better clock), ends it at once. No DOM here: the caller gives the sink and may give a clock. */
import type { Emo } from '../mood-tags';
import { buildSpeechRequest } from '../speech-request';

const CHARS_PER_SEC = 25; // silent reading, about twice the speaking rate
const FACE_MIN_MS = 2200; // under this a face is a twitch
const FACE_MAX_MS = 6000; // a long passage does not freeze one face
const TOTAL_MAX_MS = 20_000;

export type ReadFace = { atMs: number; emo: Emo; stance: string; face?: string };
export type ReadPlan = { faces: ReadFace[]; endMs: number };

export function readingPlan(raw: string): ReadPlan {
  const req = buildSpeechRequest(raw);
  const faces: ReadFace[] = [];
  let t = 0;
  for (const [i, c] of req.cues.entries()) {
    if (t >= TOTAL_MAX_MS) break;
    const chars = (req.cues[i + 1]?.charStart ?? req.text.length) - c.charStart;
    faces.push({ atMs: t, emo: c.emo, stance: c.stance, ...(c.face ? { face: c.face } : {}) });
    t += Math.min(FACE_MAX_MS, Math.max(FACE_MIN_MS, (chars / CHARS_PER_SEC) * 1000));
  }
  return { faces, endMs: Math.min(t, TOTAL_MAX_MS) };
}

export type PageNow = {
  /** the last reply on the page, as the model wrote it */
  reply: { id: string; raw: string; done: boolean } | null;
  /** the page shows messages: with no reply among them, the next one is the chat's first answer, not one that was there */
  shown: boolean;
  busy: boolean;
  /** the voice has the reply (loading, playing or paused), or hands-free is on and will have it */
  voice: boolean;
};
export type ReadSink = { fire(f: ReadFace): void; end(): void };
type Clock = { set(fn: () => void, ms: number): unknown; clear(t: unknown): void };
const realClock: Clock = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export class ReadMood {
  private seen: string | null = null;
  private ran = false; // a run was seen since the last reply: the next new one is its answer
  private timers: unknown[] = [];
  private sink: ReadSink;
  private clock: Clock;

  constructor(sink: ReadSink, clock: Clock = realClock) {
    this.sink = sink;
    this.clock = clock;
  }

  see({ reply, shown, busy, voice }: PageNow): void {
    if (busy) this.ran = true;
    if (busy || voice) this.stop();
    if (this.seen === null && (reply ? !reply.done : shown)) this.seen = ''; // its answer is still to come
    if (!reply?.done) return;
    if (this.seen === null) {
      this.seen = reply.id; // what the page opened with
      return;
    }
    if (reply.id === this.seen) return;
    // the page may still call the run busy when its last words are in: the reply waits for the next look
    if (busy) return;
    this.seen = reply.id;
    const answer = this.ran;
    this.ran = false;
    if (answer && !voice) this.play(readingPlan(reply.raw));
  }

  /** let the face go, if it was ours */
  stop(): void {
    if (!this.timers.length) return;
    for (const t of this.timers) this.clock.clear(t);
    this.timers = [];
    this.sink.end();
  }

  private play({ faces, endMs }: ReadPlan): void {
    this.stop();
    if (!faces.length) return;
    this.timers = faces.map((f) => this.clock.set(() => this.sink.fire(f), f.atMs));
    this.timers.push(this.clock.set(() => this.stop(), endMs));
  }
}

/** the same window events the voice's queue sends, without its `--emo` marks: those say "this is being spoken" */
export const readSink: ReadSink = {
  fire: (f) =>
    window.dispatchEvent(
      new CustomEvent('ygg:mood', {
        detail: { emo: f.emo, stance: f.stance, face: f.face ?? null, source: 'read' },
      })
    ),
  end: () => window.dispatchEvent(new CustomEvent('ygg:mood-end')),
};
