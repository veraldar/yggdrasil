/** State transfers (plan §5; the motion session's switching rules, 3d/clips/body/manifest.json). idle
 *  is the hub: every state has an enter clip (from idle) and an exit clip (back to idle). A → B plays
 *  A's exit; B's enter starts when the exit is ENTER_AT done. A transfer the movie shows directly (a
 *  `direct` clip `a>b`) is played instead. A missing clip is skipped (an instant cut).
 *
 *  Join keys (packs that carry them, `keys` + `joins`): a clip starts where A's loop is.
 *  - A movie transfer starts at its join in A (A's last movie key, or key 0 for a reversed one) and
 *    leaves B's loop at its join in B (key 0, or B's last movie key for a reversed one): `loopFrom`.
 *  - An exit starts at A's key 0; an enter ends on B's key 0.
 *  So the route waits (`at` of its first clip) until A's loop, `phase` seconds in now, reaches the key,
 *  but only when that is at most JOIN_WAIT_MAX away: a state change shows within 0.4 s (the 3D lead,
 *  12-05: responsiveness beats the smoother switch); else the clip starts now, cross-fading from the
 *  pose the body has.
 *  A once-state (in / out) is held on its last key: nothing to wait for.
 *
 *  Lead-ins (packs with `leads`, the motion's joins rev 4): every loop has join keys ≤ 0.33 s apart, so a
 *  route out of a loop always waits for the NEAREST join key k ahead (within JOIN_WAIT_MAX by the data);
 *  when k is not the route's start key s, the lead-in clip `k>s` plays first (from the loop's pose at k,
 *  leaving with the loop's own velocity, to the pose at s), then the route. A held once-state leads in from
 *  its held key to a route that starts elsewhere (a reversed transfer starts on its first key).
 *  Accents (`accent:<emo>`): additive layers (blend mode 2501) weighted by the emotion.
 *  Pure: times in seconds from the transfer's start. */
import { ENTER_AT, ONCE_STATES, type SkinState } from './types';

export type ClipLib = {
  loop: Partial<Record<SkinState, string>>;
  enter: Partial<Record<SkinState, string>>;
  exit: Partial<Record<SkinState, string>>;
  /** `${a}>${b}` → clip name */
  direct: Record<string, string>;
  /** emotion → its additive accent clip */
  accent: Record<string, string>;
  /** clip name → seconds */
  dur: Record<string, number>;
  /** loop clip name → its last movie key (seconds; the closing blend back to key 0 follows) */
  keys: Record<string, number>;
  /** `${a}>${b}` → [where in A's loop it may start (one key or several), where in B's loop it ends] */
  joins: Record<string, Join>;
  /** the motion's join keys and lead-ins (absent: the routes above, as before) */
  leads?: Leads;
};

/** loops: join keys (seconds) + lead-ins `leadKey(k, s)` → clip; once: the held key + lead-ins; routes
 *  (`exit:<s>`, `enter:<s>`, `a>b`): [start key in A, end key in B] (seconds) */
export type Leads = {
  loops?: Partial<Record<SkinState, { joins: number[]; lead: Record<string, string> }>>;
  once?: Partial<Record<SkinState, { held: number; lead: Record<string, string> }>>;
  routes?: Record<string, [number, number]>;
};
/** a lead-in's name in `Leads`: from key k to key s, seconds with 3 decimals */
export const leadKey = (k: number, s: number) => `${k.toFixed(3)}>${s.toFixed(3)}`;

/** a transfer's join: its start key(s) in A's loop, its end key in B's loop (seconds) */
export type Join = [number | number[], number];

export type Segment = {
  clip: string;
  kind: 'lead' | 'exit' | 'enter' | 'direct';
  at: number;
  dur: number;
};
/** `loopFrom`: where B's loop starts once the clips are done (seconds into it) */
export type Route = {
  from: SkinState;
  to: SkinState;
  segments: Segment[];
  settle: number;
  loopFrom: number;
};

export const EMPTY_LIB: ClipLib = {
  loop: {},
  enter: {},
  exit: {},
  direct: {},
  accent: {},
  dur: {},
  keys: {},
  joins: {},
};

const dur = (lib: ClipLib, clip: string | undefined) =>
  clip && lib.dur[clip] > 0 ? lib.dur[clip] : 0;

/** seconds until A's loop, `phase` seconds in, reaches `key` (0 when unknown or A does not loop) */
/** the longest a route waits for a join key (seconds); further away, the clip starts at once */
export const JOIN_WAIT_MAX = 0.4;

export function waitFor(
  from: SkinState,
  key: number | number[],
  phase: number | null | undefined,
  lib: ClipLib
): number {
  const loop = lib.loop[from];
  const d = dur(lib, loop);
  if (phase == null || !Number.isFinite(phase) || ONCE_STATES.has(from) || !d || !loop) return 0;
  if (!(loop in lib.keys)) return 0; // a pack without join keys: start now (as before)
  // the nearest of the keys ahead (a loop may offer several), if it comes within JOIN_WAIT_MAX
  let best = Infinity;
  for (const k of ([] as number[]).concat(key)) {
    const w = (((k - phase) % d) + d) % d;
    best = Math.min(best, w > d - 1e-3 ? 0 : w);
  }
  return best > JOIN_WAIT_MAX + 1e-9 ? 0 : best;
}

/** Where the route's first clip may start and what plays before it: the wait (to the nearest join key, or
 *  to the route's own start key as before) and a lead-in when that key is not the start key. */
function leadIn(
  from: SkinState,
  start: number,
  phase: number | null | undefined,
  L: ClipLib
): { segs: Segment[]; at: number } {
  const old = () => ({ segs: [], at: waitFor(from, start, phase, L) });
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  const once = L.leads?.once?.[from];
  if (ONCE_STATES.has(from)) {
    if (!once || near(once.held, start)) return { segs: [], at: 0 };
    const clip = once.lead[leadKey(once.held, start)];
    const d = dur(L, clip);
    return clip && d
      ? { segs: [{ clip, kind: 'lead', at: 0, dur: d }], at: d }
      : { segs: [], at: 0 };
  }
  const lp = L.leads?.loops?.[from];
  const loop = L.loop[from];
  const D = dur(L, loop);
  if (!lp || !lp.joins.length || !D || phase == null || !Number.isFinite(phase)) return old();
  // the nearest join key ahead (cyclic)
  let k = lp.joins[0];
  let w = Infinity;
  for (const j of lp.joins) {
    let x = (((j - phase) % D) + D) % D;
    if (x > D - 1e-3) x = 0;
    if (x < w) {
      w = x;
      k = j;
    }
  }
  if (w > JOIN_WAIT_MAX + 1e-9) return old();
  if (near(k, start)) return { segs: [], at: w };
  const clip = lp.lead[leadKey(k, start)];
  const d = dur(L, clip);
  if (!clip || !d) return old(); // no lead-in for that pair: wait for the start key as before
  return { segs: [{ clip, kind: 'lead', at: w, dur: d }], at: w + d };
}

export function route(
  from: SkinState,
  to: SkinState,
  lib: ClipLib | null | undefined,
  opts: { phase?: number | null } = {}
): Route {
  const L = lib ?? EMPTY_LIB;
  if (from === to) return { from, to, segments: [], settle: 0, loopFrom: 0 };
  const loopA = L.loop[from];
  const lastA = loopA && loopA in L.keys ? L.keys[loopA] : null;
  const direct = L.direct[`${from}>${to}`];
  if (direct && dur(L, direct) > 0) {
    const d = dur(L, direct);
    const join = L.joins[`${from}>${to}`];
    const r = L.leads?.routes?.[`${from}>${to}`];
    const pre = r
      ? leadIn(from, r[0], opts.phase, L)
      : { segs: [], at: waitFor(from, join ? join[0] : (lastA ?? 0), opts.phase, L) };
    return {
      from,
      to,
      segments: [...pre.segs, { clip: direct, kind: 'direct', at: pre.at, dur: d }],
      settle: pre.at + d,
      loopFrom: r ? r[1] : join ? join[1] : 0,
    };
  }
  const segments: Segment[] = [];
  let t0 = 0;
  let enterAt = 0;
  const exit = from !== 'idle' ? L.exit[from] : undefined;
  const enter = to !== 'idle' ? L.enter[to] : undefined;
  if (exit && dur(L, exit) > 0) {
    const pre = leadIn(from, L.leads?.routes?.[`exit:${from}`]?.[0] ?? 0, opts.phase, L);
    segments.push(...pre.segs);
    t0 = pre.at;
    segments.push({ clip: exit, kind: 'exit', at: t0, dur: dur(L, exit) });
    enterAt = t0 + (to === 'idle' ? dur(L, exit) : ENTER_AT * dur(L, exit));
  } else if (from === 'idle') {
    const pre = leadIn(
      from,
      (enter ? L.leads?.routes?.[`enter:${to}`]?.[0] : undefined) ?? 0,
      opts.phase,
      L
    );
    segments.push(...pre.segs);
    enterAt = pre.at;
  }
  if (enter && dur(L, enter) > 0)
    segments.push({ clip: enter, kind: 'enter', at: enterAt, dur: dur(L, enter) });
  const settle = segments.reduce((m, s) => Math.max(m, s.at + s.dur), 0);
  return { from, to, segments, settle, loopFrom: 0 };
}

/** The clip library a pack describes (`clips.names` + `durations` + `keys` + `joins`), with names
 *  like `loop:idle`, `enter:work`, `exit:work`, `idle>work`, `accent:happy`. */
export function clipLib(
  names: Record<string, string> | undefined,
  durations: Record<string, number> | undefined,
  more: { keys?: Record<string, number>; joins?: Record<string, Join>; leads?: Leads } = {}
): ClipLib {
  const lib: ClipLib = {
    loop: {},
    enter: {},
    exit: {},
    direct: {},
    accent: {},
    dur: { ...(durations ?? {}) },
    keys: { ...(more.keys ?? {}) },
    joins: { ...(more.joins ?? {}) },
    ...(more.leads ? { leads: more.leads } : {}),
  };
  for (const [key, clip] of Object.entries(names ?? {})) {
    const m = /^(loop|enter|exit|accent):(\w+)$/.exec(key);
    if (m)
      (lib[m[1] as 'loop' | 'enter' | 'exit' | 'accent'] as Record<string, string>)[m[2]] = clip;
    else if (/^\w+>\w+$/.test(key)) lib.direct[key] = clip;
  }
  return lib;
}
