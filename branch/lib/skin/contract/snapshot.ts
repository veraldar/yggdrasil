/** ygg-skin/1 — the snapshot: the types AND the state rule, as code (contract §3, §4).
 *
 *  This file is the contract's code. The app copies it at a pin (`branch/lib/skin/contract/snapshot.ts`) and the kit's
 *  tests run the very same file against `story.json`, so the app and the kit cannot disagree. Pure: no DOM, no React,
 *  no clock of its own (`now` comes in), no Node API, and only erasable TypeScript (it runs under `node --test`).
 *
 *  THE ONE STATE RULE (contract §3.2, ~ the owner's 12-20 ruling):
 *    work state, one value   error > in (file in) > out (file out) > working > delegating > done > idle
 *    holds                   error: until the next run starts · in: 2.5 s · out: 4 s · done: 3.2 s, then idle
 *    needs you               an OVERLAY on idle, done and working — never a state; it waits during error, in, out, delegating
 *    pose                    speaking > listening > the work state (the voice takes the stage; a held error stays as a badge)
 *    changes                 a 250 ms cross-fade, a cut under reduced motion (the host says which, the stage does it) */

export type State = 'idle' | 'working' | 'delegating' | 'done' | 'error' | 'in' | 'out';
export type Pose = State | 'speaking' | 'listening';
export type Emo = 'calm' | 'curious' | 'focused' | 'determined' | 'frustrated' | 'proud' | 'happy';
export type Stance = 'sarcastic' | 'deadpan';
export type Slot = 'presence' | 'home' | 'main';
export type Motion = 'full' | 'reduce';

/** holds in ms. `error` has none: it is held until the next run starts (see `nextStamps`). */
export const HOLD = { in: 2500, out: 4000, done: 3200 } as const;
/** the cross-fade between states, ms; reduced motion cuts */
export const FADE_MS = 250;
/** the work states a needs overlay may sit on */
export const NEEDS_OVER: readonly State[] = ['idle', 'done', 'working'];
/** a live stage's `levels` messages come at least this often while a level is non-zero (ms) */
export const LEVELS_EVERY_MS = 40;
/** the app's built-in UI sets (§2 `ui`, §5): the shapes are the app's code, a pack only names one; absent or unknown = plain */
export type UiSet = 'plain' | 'soft' | 'edge';
export const UI_SETS: readonly UiSet[] = ['plain', 'soft', 'edge'];
export const DEFAULT_UI: UiSet = 'plain';
export const uiSetOf = (ui: unknown): UiSet => (UI_SETS as readonly unknown[]).includes(ui) ? (ui as UiSet) : DEFAULT_UI;
/** a drawn stage's --v / --m are written quantised to 1/LEVEL_STEPS (§4.1): fewer distinct values, and the host skips writes that did not change */
export const LEVEL_STEPS = 64;
export const quantiseLevel = (x: number): number => Math.round(Math.min(1, Math.max(0, x)) * LEVEL_STEPS) / LEVEL_STEPS;

/** what the page knows right now (levels are not here: they are read per frame, never sent as events) */
export type Signals = {
  busy: boolean; // the page's own turn, or the brain's X-Run-Busy
  error: boolean; // a failed turn is on screen
  needs: number; // cards asking the owner
  subs: number; // sub-sessions working
  filesIn: number; // attachments picked so far (a count that only grows on a pick)
  filesOut: number; // artifacts the home has
  kbd: boolean; // the on-screen keyboard is open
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

/** `face` (1.1, optional): the feeling word as the model wrote it ("sad", "smug") — finer than the seven */
export type MoodSig = { emo: string | null; stance: string | null; face?: string | null };
/** the shape of the assistant voice's mouth right now (1.1): jaw open, lips spread, lips rounded, lips closed; each 0..1, on its own
 *  (they need not add up to 1) */
export type MouthShape = { open: number; wide: number; round: number; closed: number };

/** the memory the rule needs between signals */
export type Stamps = { error?: boolean; doneAt?: number; inAt?: number; outAt?: number };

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
  look: string; // the look worn ('' for a skin with no looks)
  state: { main: State; pose: Pose; since: number }; // since = ms timestamp of the last change of main
  needs: boolean; // the needs-you overlay is ON (not a state)
  kbd: boolean; // the on-screen keyboard is open
  voice: VoiceSig & { speaking: boolean; listening: boolean };
  mood: { emo: Emo | null; stance: Stance | null; face?: string }; // face absent = only the seven
  counts: { subs: number; needs: number }; // counts.needs = cards waiting, whatever the overlay does
  caps: Caps;
  text?: { caption?: string; asks?: string[]; title?: string }; // drawn skins only
};

// ---- messages to and from a live (script) stage — contract §4.2 --------------------------------------------------
export type LiveHello = { ygg: 'skin/1'; kind: 'hello'; slot: Slot | 'dock'; w: number; h: number; motion: Motion; look?: string; theme?: string };
export type LiveSnap = {
  ygg: 'skin/1';
  kind: 'snap';
  look: string;
  state: State;
  since: number;
  pose: Pose;
  needs: boolean;
  kbd: boolean;
  voice: { speaking: boolean; listening: boolean; link: VoiceSig['link'] };
  mood: Snapshot['mood'];
  counts: { subs: number; needs: number };
};
export type LiveMood = { ygg: 'skin/1'; kind: 'mood'; emo: Emo | null; stance: Stance | null; weights: Partial<Record<Emo, number>>; face?: string };
export type LiveLevels = { ygg: 'skin/1'; kind: 'levels'; mouth: number; mic: number; shape?: MouthShape }; // 0..1
export type StageReady = { ygg: 'skin/1'; kind: 'ready' };
export type StagePerf = { ygg: 'skin/1'; kind: 'perf'; fps: number };

// ---- the rule -----------------------------------------------------------------------------------------------------
/** previous signals → new stamps, at `now`. Call it on every change of signals, in order. */
export function nextStamps(prev: Signals | null, cur: Signals, stamps: Stamps, now: number): Stamps {
  if (!prev) return { ...stamps, error: cur.error || stamps.error || false }; // a failed turn already on screen
  const s = { ...stamps };
  const wasWorking = prev.busy || prev.subs > 0;
  const isWorking = cur.busy || cur.subs > 0;
  const runStarted = (cur.busy && !prev.busy) || (cur.subs > 0 && prev.subs === 0 && !prev.busy);
  if (runStarted) s.error = false; // error is held until the next run starts
  if (!prev.error && cur.error) s.error = true; // a failed turn
  if (wasWorking && !isWorking && !s.error && !cur.error) s.doneAt = now; // a turn that ends without an error is "done"
  if (cur.filesIn > prev.filesIn) s.inAt = now;
  if (cur.filesOut > prev.filesOut) s.outAt = now;
  return s;
}

/** the work state: error > in > out > working > delegating > done > idle */
export function workStateOf(sig: Pick<Signals, 'busy' | 'subs'>, st: Stamps, now: number): State {
  const within = (t: number | undefined, hold: number) => t != null && now - t < hold;
  if (st.error) return 'error';
  if (within(st.inAt, HOLD.in)) return 'in';
  if (within(st.outAt, HOLD.out)) return 'out';
  if (sig.busy) return 'working';
  if (sig.subs > 0) return 'delegating'; // the main turn ended while sub-sessions still work
  if (within(st.doneAt, HOLD.done)) return 'done';
  return 'idle';
}

/** needs-you is an overlay: on while a card asks the owner and the work state is idle, done or working */
export function needsOverlay(main: State, needs: number): boolean {
  return needs > 0 && NEEDS_OVER.includes(main);
}

/** ms until a hold runs out (the state may change with no new signal), or null */
export function nextChangeIn(st: Stamps, now: number): number | null {
  let best: number | null = null;
  for (const [t, hold] of [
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

/** the pose: the voice on top of the work state. A held error stays as a badge (state.main is still 'error'). */
export function poseOf(main: State, v: VoiceSig): Pose {
  if (isSpeaking(v)) return 'speaking';
  if (isListening(v)) return 'listening';
  return main;
}

export const ALL_CAPS: Caps = { delegating: true, error: true, fileIn: true, fileOut: true, levels: true, mood: true };

const EMOS = new Set<string>(['calm', 'curious', 'focused', 'determined', 'frustrated', 'proud', 'happy']);
const STANCES: Record<string, Stance> = { sarcastic: 'sarcastic', sarc: 'sarcastic', deadpan: 'deadpan', dead: 'deadpan' };

/** a feeling word (1.1 `mood.face`): one lowercase word. The host passes any such word on; a stage ignores the ones it does not know */
export const FACE_WORD = /^[a-z]{1,24}$/;

/** what the app's mood source says → the contract's words (anything else, "sincere" included, is null; a `face` that is not one
 *  lowercase word is left out) */
export function normMood(m: MoodSig): Snapshot['mood'] {
  const out: Snapshot['mood'] = { emo: m.emo && EMOS.has(m.emo) ? (m.emo as Emo) : null, stance: m.stance ? (STANCES[m.stance] ?? null) : null };
  if (typeof m.face === 'string' && FACE_WORD.test(m.face)) out.face = m.face;
  return out;
}

export function buildSnapshot(
  sig: Signals,
  st: Stamps,
  now: number,
  since: number,
  opts: { look: string; caps?: Caps; text?: Snapshot['text'] }
): Snapshot {
  const caps = opts.caps ?? ALL_CAPS;
  // a root that cannot pass sub-session events says delegating:false and a skin never sees `delegating`
  const subs = caps.delegating ? sig.subs : 0;
  const main = workStateOf({ busy: sig.busy, subs }, st, now);
  const snap: Snapshot = {
    v: 1,
    look: opts.look,
    state: { main, pose: poseOf(main, sig.voice), since },
    needs: needsOverlay(main, sig.needs),
    kbd: sig.kbd,
    voice: { ...sig.voice, speaking: isSpeaking(sig.voice), listening: isListening(sig.voice) },
    mood: normMood(sig.mood),
    counts: { subs, needs: sig.needs },
    caps,
  };
  if (opts.text) snap.text = opts.text;
  return snap;
}

// ---- what crosses into a stage ------------------------------------------------------------------------------------
/** the `snap` message a LIVE frame gets: built field by field, so no text can ride along */
export function liveMessage(s: Snapshot): LiveSnap {
  return {
    ygg: 'skin/1',
    kind: 'snap',
    look: s.look,
    state: s.state.main,
    since: s.state.since,
    pose: s.state.pose,
    needs: s.needs,
    kbd: s.kbd,
    voice: { speaking: s.voice.speaking, listening: s.voice.listening, link: s.voice.link },
    mood: { emo: s.mood.emo, stance: s.mood.stance, ...(s.mood.face ? { face: s.mood.face } : {}) },
    counts: { subs: s.counts.subs, needs: s.counts.needs },
  };
}

export const liveHello = (slot: LiveHello['slot'], w: number, h: number, motion: Motion, look = '', theme = ''): LiveHello => ({ ygg: 'skin/1', kind: 'hello', slot, w, h, motion, ...(look ? { look } : {}), ...(theme ? { theme } : {}) });
export const liveLevels = (mouth: number, mic: number, shape?: MouthShape | null): LiveLevels => ({ ygg: 'skin/1', kind: 'levels', mouth, mic, ...(shape ? { shape } : {}) });
export const liveMood = (m: Snapshot['mood'], weights: LiveMood['weights'] = m.emo ? { [m.emo]: 1 } : {}): LiveMood => ({ ygg: 'skin/1', kind: 'mood', emo: m.emo, stance: m.stance, weights, ...(m.face ? { face: m.face } : {}) });

/** what a drawn stage's <html> carries (contract §4.1): data-* attributes and the counts as variables.
 *  `data-needs` / `data-kbd` are `1` or absent; `data-emo` / `data-stance` only while speaking, else absent. */
export type DrawnWrite = { attrs: Record<string, string>; vars: Record<string, string> };
export function drawnAttrs(s: Snapshot, o: { slot: LiveHello['slot']; motion: Motion }): DrawnWrite {
  const attrs: Record<string, string> = {
    'data-slot': o.slot,
    'data-motion': o.motion,
    'data-look': s.look,
    'data-pose': s.state.pose,
    'data-state': s.state.main,
    'data-link': s.voice.link,
  };
  if (s.needs) attrs['data-needs'] = '1';
  if (s.kbd) attrs['data-kbd'] = '1';
  if (s.state.pose === 'speaking') {
    attrs['data-emo'] = s.mood.emo ?? 'calm';
    if (s.mood.stance) attrs['data-stance'] = s.mood.stance;
  }
  return { attrs, vars: { '--subs': String(s.counts.subs), '--needs': String(s.counts.needs) } };
}

/** the attribute names the host owns on a drawn <html> (it never touches `data-kind`: that is the skin's) */
export const DRAWN_ATTR_KEYS = ['data-slot', 'data-motion', 'data-look', 'data-pose', 'data-state', 'data-needs', 'data-kbd', 'data-emo', 'data-stance', 'data-link'];

/** a stable key: the frame is written only when this changes */
export function snapKey(s: Snapshot): string {
  return JSON.stringify(liveMessage(s));
}
