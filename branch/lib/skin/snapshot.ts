/** ygg-skin/1 snapshot (spec §3, §4) — the one module that builds what a worn skin is told.
 *
 *  It builds one snapshot from signals the session page already has and hands it to the worn skin; the
 *  skin never writes back. Pure: no React, no DOM, no clock of its own (`now` comes in), so it runs under
 *  `node --test` (lib/skin/snapshot.test.mjs).
 *
 *  Work state is ONE value with holds (spec §3.2):
 *    error (held 4 s) > needs you > file in (2.5 s) > file out (4 s) > delegating > working > done (2 s) > idle
 *  The presence POSE a stage draws adds the voice on top: speaking and listening win over everything but
 *  error. A drawn stage gets attributes on its <html> (`drawnAttrs`, §4.1) and may get text (§4.4); a live
 *  (script) stage gets exactly the §4.2 messages (`liveMessage`, `liveLevels`) and never any text. */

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

export type Emo = 'calm' | 'curious' | 'focused' | 'determined' | 'frustrated' | 'proud' | 'happy';
export type Stance = 'sarcastic' | 'deadpan';

export type Caps = {
  delegating: boolean;
  error: boolean;
  fileIn: boolean;
  fileOut: boolean;
  levels: boolean;
  mood: boolean;
};

export type Snapshot = {
  v: 1;
  look: string; // the look worn (spec §3.1)
  state: { main: State; pose: Pose; since: number };
  voice: VoiceSig & { speaking: boolean; listening: boolean };
  mood: { emo: Emo | null; stance: Stance | null };
  counts: { subs: number; needs: number };
  caps: Caps;
  text?: { caption?: string; asks?: string[]; title?: string }; // drawn skins only
};

/** the message a LIVE frame gets: states, voice flags, feeling, counts — never text */
export type LiveSnap = {
  ygg: 'skin/1';
  kind: 'snap';
  look: string;
  state: State;
  pose: Pose;
  voice: { speaking: boolean; listening: boolean; link: VoiceSig['link'] };
  mood: { emo: Emo | null; stance: Stance | null };
  counts: { subs: number; needs: number };
};
export type LiveHello = { ygg: 'skin/1'; kind: 'hello' };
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

export const ALL_CAPS: Caps = {
  delegating: true,
  error: true,
  fileIn: true,
  fileOut: true,
  levels: true,
  mood: true,
};

const EMOS = new Set<string>([
  'calm',
  'curious',
  'focused',
  'determined',
  'frustrated',
  'proud',
  'happy',
]);
const STANCES: Record<string, Stance> = {
  sarcastic: 'sarcastic',
  sarc: 'sarcastic',
  deadpan: 'deadpan',
  dead: 'deadpan',
};

/** what the app's mood source says → the spec's words (anything else is null) */
export function normMood(m: MoodSig): Snapshot['mood'] {
  return {
    emo: m.emo && EMOS.has(m.emo) ? (m.emo as Emo) : null,
    stance: m.stance ? (STANCES[m.stance] ?? null) : null,
  };
}

export function buildSnapshot(
  sig: Signals,
  st: Stamps,
  now: number,
  since: number,
  opts: { look: string; caps?: Caps; text?: Snapshot['text'] }
): Snapshot {
  const main = workStateOf(sig, st, now);
  const caps = opts.caps ?? ALL_CAPS;
  const snap: Snapshot = {
    v: 1,
    look: opts.look,
    state: { main, pose: poseOf(main, sig.voice), since },
    voice: { ...sig.voice, speaking: isSpeaking(sig.voice), listening: isListening(sig.voice) },
    mood: normMood(sig.mood),
    // a root that cannot pass sub-session events says delegating:false and a skin never sees `delegating`
    counts: { subs: caps.delegating ? sig.subs : 0, needs: sig.needs },
    caps,
  };
  if (!caps.delegating && snap.state.main === 'delegating') {
    snap.state.main = sig.busy ? 'working' : 'idle';
    snap.state.pose = poseOf(snap.state.main, sig.voice);
  }
  if (opts.text) snap.text = opts.text;
  return snap;
}

/** what crosses into a script-running frame: built field by field (spec §4.2), so no text can ride along */
export function liveMessage(s: Snapshot): LiveSnap {
  return {
    ygg: 'skin/1',
    kind: 'snap',
    look: s.look,
    state: s.state.main,
    pose: s.state.pose,
    voice: { speaking: s.voice.speaking, listening: s.voice.listening, link: s.voice.link },
    mood: { emo: s.mood.emo, stance: s.mood.stance },
    counts: { subs: s.counts.subs, needs: s.counts.needs },
  };
}

export const liveHello = (): LiveHello => ({ ygg: 'skin/1', kind: 'hello' });
export const liveLevels = (mouth: number, mic: number): LiveLevels => ({
  ygg: 'skin/1',
  kind: 'levels',
  mouth,
  mic,
});

/** what a drawn stage's <html> carries (spec §4.1): data-* attributes and the two counts as variables.
 *  `data-emo` / `data-stance` only while speaking, else absent (the key is missing: the writer removes it). */
export type DrawnWrite = { attrs: Record<string, string>; vars: Record<string, string> };
export function drawnAttrs(s: Snapshot): DrawnWrite {
  const attrs: Record<string, string> = {
    'data-look': s.look,
    'data-pose': s.state.pose,
    'data-state': s.state.main,
    'data-link': s.voice.link,
  };
  if (s.state.pose === 'speaking') {
    attrs['data-emo'] = s.mood.emo ?? 'calm';
    if (s.mood.stance) attrs['data-stance'] = s.mood.stance;
  }
  return { attrs, vars: { '--subs': String(s.counts.subs), '--needs': String(s.counts.needs) } };
}

/** the attribute names the host owns on a drawn <html> (it never touches `data-kind`: that is the skin's) */
export const DRAWN_ATTR_KEYS = [
  'data-look',
  'data-pose',
  'data-state',
  'data-emo',
  'data-stance',
  'data-link',
];

/** the drawn text channel (spec §4.4): the elements' textContent, from a snapshot's `text` */
export function drawnText(s: Snapshot): { caption?: string; title?: string; asks?: string[] } {
  return s.text ?? {};
}

/** a stable key: the frame is written only when this changes */
export function snapKey(s: Snapshot): string {
  return JSON.stringify(liveMessage(s));
}
