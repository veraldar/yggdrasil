/** ygg-skin/1 snapshot, v0 (skins phase 0 — a spike behind a flag, lib/skin/flag.ts).
 *
 *  One module builds one snapshot from signals the session page already has and hands it to the worn
 *  skin; the skin never writes back. Pure: no React, no DOM, no clock of its own (`now` comes in), so it
 *  runs under `node --test` (lib/skin/snapshot.test.mjs).
 *
 *  Work state is ONE value with holds (rule from the vanta-3d-skin draft, + needs and delegating):
 *    error (held 4 s) > needs you > file in (2.5 s) > file out (4 s) > delegating > working > done (2 s) > idle
 *  The presence POSE a stage draws adds the voice on top: speaking and listening win over everything but
 *  error. A live (script) skin gets the snapshot WITHOUT text (`liveMessage`); a drawn skin may get text. */

export type State = 'idle' | 'working' | 'delegating' | 'done' | 'error' | 'needs' | 'in' | 'out';
export type Pose = State | 'speaking' | 'listening';

export const HOLD = { error: 4000, in: 2500, out: 4000, done: 2000 } as const;

/** what the page knows right now (levels are not here: they are read per frame, never sent as events) */
export type Signals = {
  busy: boolean; // the page's own turn, or the brain's X-Run-Busy
  error: boolean; // a failed turn is on screen (run-events error|…, the wedge, a failed send)
  needs: number; // cards asking the owner (card.needs)
  subs: number; // sub-sessions working (tree rows busy under this one)
  filesIn: number; // attachment chips picked so far (a count that only grows on a pick)
  filesOut: number; // artifacts the home has (the 10 s artifact poll)
  voice: VoiceSig;
  mood: MoodSig;
};

export type VoiceSig = {
  link: 'off' | 'connecting' | 'ready';
  mode: string; // 'text' | 'ptt' | 'free' …
  turnOpen: boolean;
  holding: boolean;
  tone: 'idle' | 'heard' | 'working' | 'speaking' | 'drop';
  badge: string; // the hands-free badge: speaking · paused · want · synth · working · ''
  speech: 'idle' | 'loading' | 'playing' | 'paused';
};

export type MoodSig = { emo: string | null; stance: string | null };

/** the edges the hold rule needs: when each one-shot last happened (ms) */
export type Stamps = { doneAt?: number; errorAt?: number; inAt?: number; outAt?: number };

export type Snapshot = {
  v: 1;
  state: { main: State; pose: Pose; since: number };
  voice: VoiceSig & { speaking: boolean; listening: boolean };
  mood: MoodSig;
  counts: { subs: number; needs: number };
  caps: {
    delegating: boolean;
    error: boolean;
    fileIn: boolean;
    fileOut: boolean;
    levels: boolean;
    mood: boolean;
  };
  text?: { caption?: string; asks?: string[] };
};

/** the message a LIVE frame gets: states, voice flags, feeling, counts — never text */
export type LiveSnap = {
  ygg: 'skin/1';
  kind: 'snap';
  state: State;
  pose: Pose;
  voice: { speaking: boolean; listening: boolean; link: VoiceSig['link'] };
  mood: MoodSig;
  counts: { subs: number; needs: number };
};
export type LiveLevels = { ygg: 'skin/1'; kind: 'levels'; mouth: number; mic: number };

/** previous signals → new stamps, at `now`. A turn that ends without an error is "done"; a pick of a file
 *  is "in"; one more artifact is "out"; an error edge restarts the error hold. */
export function nextStamps(
  prev: Signals | null,
  cur: Signals,
  stamps: Stamps,
  now: number
): Stamps {
  if (!prev) return stamps;
  const s = { ...stamps };
  const wasWorking = prev.busy || prev.subs > 0;
  const isWorking = cur.busy || cur.subs > 0;
  if (wasWorking && !isWorking && !cur.error) s.doneAt = now;
  if (!prev.error && cur.error) s.errorAt = now;
  if (cur.filesIn > prev.filesIn) s.inAt = now;
  if (cur.filesOut > prev.filesOut) s.outAt = now;
  return s;
}

export function workStateOf(
  sig: Pick<Signals, 'busy' | 'error' | 'needs' | 'subs'>,
  st: Stamps,
  now: number
): State {
  const since = (t?: number) => (t == null ? Infinity : now - t);
  if (sig.error || since(st.errorAt) < HOLD.error) return 'error';
  if (sig.needs > 0) return 'needs';
  if (since(st.inAt) < HOLD.in) return 'in';
  if (since(st.outAt) < HOLD.out) return 'out';
  if (sig.subs > 0) return 'delegating';
  if (sig.busy) return 'working';
  if (since(st.doneAt) < HOLD.done) return 'done';
  return 'idle';
}

/** ms until a hold runs out (the state may change with no new signal), or null */
export function nextChangeIn(st: Stamps, now: number): number | null {
  let best: number | null = null;
  for (const [t, hold] of [
    [st.errorAt, HOLD.error],
    [st.inAt, HOLD.in],
    [st.outAt, HOLD.out],
    [st.doneAt, HOLD.done],
  ] as const) {
    if (t == null) continue;
    const left = t + hold - now;
    if (left > 0 && (best == null || left < best)) best = left;
  }
  return best;
}

export function isSpeaking(v: VoiceSig): boolean {
  return v.speech === 'playing' || v.badge === 'speaking';
}

/** the owner is being heard: a held mic, or hands-free with the floor open and nothing playing */
export function isListening(v: VoiceSig): boolean {
  if (v.tone === 'heard') return true;
  return v.mode === 'free' && v.link === 'ready' && v.turnOpen && v.speech === 'idle' && !v.badge;
}

export function poseOf(main: State, v: VoiceSig): Pose {
  if (main === 'error') return 'error';
  if (isSpeaking(v)) return 'speaking';
  if (isListening(v)) return 'listening';
  return main;
}

export function buildSnapshot(
  sig: Signals,
  st: Stamps,
  now: number,
  since: number,
  text?: Snapshot['text']
): Snapshot {
  const main = workStateOf(sig, st, now);
  const snap: Snapshot = {
    v: 1,
    state: { main, pose: poseOf(main, sig.voice), since },
    voice: { ...sig.voice, speaking: isSpeaking(sig.voice), listening: isListening(sig.voice) },
    mood: { ...sig.mood },
    counts: { subs: sig.subs, needs: sig.needs },
    caps: { delegating: true, error: true, fileIn: true, fileOut: true, levels: true, mood: true },
  };
  if (text) snap.text = text;
  return snap;
}

/** what crosses into a script-running frame: built field by field, so no text can ride along */
export function liveMessage(s: Snapshot): LiveSnap {
  return {
    ygg: 'skin/1',
    kind: 'snap',
    state: s.state.main,
    pose: s.state.pose,
    voice: { speaking: s.voice.speaking, listening: s.voice.listening, link: s.voice.link },
    mood: { emo: s.mood.emo, stance: s.mood.stance },
    counts: { subs: s.counts.subs, needs: s.counts.needs },
  };
}

const DRAWN_POSE: Record<Pose, string> = {
  idle: 'idle',
  working: 'work',
  delegating: 'deleg',
  done: 'done',
  error: 'err',
  needs: 'needs',
  in: 'in',
  out: 'out',
  speaking: 'speak',
  listening: 'listen',
};
const DRAWN_EMOS = new Set([
  'calm',
  'curious',
  'focused',
  'determined',
  'frustrated',
  'proud',
  'happy',
]);
const DRAWN_STANCES: Record<string, string> = {
  sarcastic: 'sarc',
  sarc: 'sarc',
  deadpan: 'dead',
  dead: 'dead',
};

/** the classes a drawn stage reads on its <html>: s-<pose>, and e-<feeling> / t-<stance> while speaking */
export function drawnClasses(s: Snapshot): string {
  const out = ['s-' + DRAWN_POSE[s.state.pose]];
  if (s.state.pose === 'speaking') {
    const emo = s.mood.emo && DRAWN_EMOS.has(s.mood.emo) ? s.mood.emo : 'calm';
    out.push('e-' + emo);
    const t = s.mood.stance ? DRAWN_STANCES[s.mood.stance] : undefined;
    if (t) out.push('t-' + t);
  }
  return out.join(' ');
}

/** a stable key: the frame is written only when this changes */
export function snapKey(s: Snapshot): string {
  return JSON.stringify(liveMessage(s));
}
