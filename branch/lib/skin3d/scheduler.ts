/** One clock for a chain (plan §5). At each step the state's route and the emotion's fade start
 *  together; the step has "arrived" when both have settled; then it holds; then the next step.
 *  `frameAt(timeline, t)` is a pure function of t, so play, loop and seek (back or forward) are the
 *  same call. A looping chain's later cycles start from its last step, the first from `initial`. */
import { EMOS, type Emo } from '../mood-tags';
import { type ClipLib, type Route, type Segment, route } from './router';
import { type Chain, FADE_MS, type Face, type SkinState, type Step } from './types';

export type Weights = Record<Emo, number>;
/** a step's drawn face (beyond the tags) fading in / out with the emotion */
export type FaceWeights = Partial<Record<Face, number>>;
export type TimedStep = {
  step: Step;
  from: SkinState;
  fromEmo: Emo;
  fromFace: Face | null;
  start: number;
  route: Route;
  fade: number;
  arrive: number;
  end: number;
  /** the loop of step.state: started at loopT0 (seconds into the cycle) loopOff seconds in */
  loopT0: number;
  loopOff: number;
};
/** endPhase: how far into its loop the last state is when the cycle ends */
export type Cycle = { steps: TimedStep[]; total: number; endPhase: number };
export type Timeline = {
  chain: Chain;
  first: Cycle;
  later: Cycle | null;
  initial: { state: SkinState; emo: Emo; face?: Face };
  fadeMs: number;
};

export type Frame = {
  index: number;
  step: Step | null;
  phase: 'moving' | 'holding' | 'done' | 'empty';
  arrived: boolean;
  /** the state the body is in or heading to */
  state: SkinState;
  from: SkinState;
  /** clips playing now, with their local time */
  segments: (Segment & { local: number })[];
  /** seconds into the state's loop (once arrived; null when unknown): where a loop starting now
   *  starts, so the clips stay on the timeline's join keys */
  loopTime: number | null;
  weights: Weights;
  /** the drawn faces of steps that name one; such a step's emotion shows no face of its own, so
   *  Σ weights + Σ faces = 1 */
  faces: FaceWeights;
  /** seconds since this step started */
  local: number;
  cycle: number;
};

const ease = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * (3 - 2 * p));

export function oneHot(emo: Emo): Weights {
  const w = {} as Weights;
  for (const e of EMOS) w[e] = e === emo ? 1 : 0;
  return w;
}

const oneFace = (f: Face | null | undefined): FaceWeights => (f ? { [f]: 1 } : {});
const noEmo = (): Weights => {
  const w = {} as Weights;
  for (const e of EMOS) w[e] = 0;
  return w;
};

function cycle(
  steps: Step[],
  start: { state: SkinState; emo: Emo; face?: Face },
  lib: ClipLib | null,
  fadeMs: number,
  startPhase = 0
): Cycle {
  const out: TimedStep[] = [];
  let t = 0;
  let from = start.state;
  let fromEmo = start.emo;
  let fromFace: Face | null = start.face ?? null;
  // the loop the body is in: started at loopT0, loopOff seconds in (the route waits for its join key)
  let loopT0 = 0;
  let loopOff = startPhase;
  for (const step of steps) {
    const r = route(from, step.state, lib, { phase: t - loopT0 + loopOff });
    const fade = step.emo === fromEmo && (step.face ?? null) === fromFace ? 0 : fadeMs / 1000;
    const arrive = t + Math.max(r.settle, fade);
    const end = arrive + step.holdMs / 1000;
    if (from !== step.state) {
      loopT0 = arrive;
      loopOff = r.loopFrom;
    }
    out.push({
      step,
      from,
      fromEmo,
      fromFace,
      start: t,
      route: r,
      fade,
      arrive,
      end,
      loopT0,
      loopOff,
    });
    t = end;
    from = step.state;
    fromEmo = step.emo;
    fromFace = step.face ?? null;
  }
  return { steps: out, total: t, endPhase: t - loopT0 + loopOff };
}

export function timeline(
  chain: Chain,
  lib: ClipLib | null = null,
  opts: { fadeMs?: number; initial?: { state: SkinState; emo: Emo; face?: Face } } = {}
): Timeline {
  const fadeMs = opts.fadeMs ?? FADE_MS;
  const initial: Timeline['initial'] = opts.initial ?? { state: 'idle', emo: 'calm' };
  const first = cycle(chain.steps, initial, lib, fadeMs);
  const last = chain.steps[chain.steps.length - 1];
  const later =
    chain.loop && last
      ? cycle(
          chain.steps,
          { state: last.state, emo: last.emo, face: last.face },
          lib,
          fadeMs,
          first.endPhase
        )
      : null;
  return { chain, first, later, initial, fadeMs };
}

export function frameAt(tl: Timeline, t: number): Frame {
  if (!tl.chain.steps.length) {
    return {
      index: -1,
      step: null,
      phase: 'empty',
      arrived: true,
      state: tl.initial.state,
      from: tl.initial.state,
      segments: [],
      loopTime: null,
      weights: tl.initial.face ? noEmo() : oneHot(tl.initial.emo),
      faces: oneFace(tl.initial.face),
      local: 0,
      cycle: 0,
    };
  }
  let c = tl.first;
  let tt = Math.max(0, Number.isFinite(t) ? t : 0);
  let n = 0;
  if (tt >= tl.first.total && tl.later && tl.later.total > 0) {
    const rest = tt - tl.first.total;
    n = 1 + Math.floor(rest / tl.later.total);
    tt = rest - (n - 1) * tl.later.total;
    c = tl.later;
  }
  if (tt >= c.total) {
    const s = c.steps[c.steps.length - 1];
    return {
      index: c.steps.length - 1,
      step: s.step,
      phase: 'done',
      arrived: true,
      state: s.step.state,
      from: s.from,
      segments: [],
      loopTime: tt - s.loopT0 + s.loopOff,
      weights: s.step.face ? noEmo() : oneHot(s.step.emo),
      faces: oneFace(s.step.face),
      local: s.end - s.start,
      cycle: n,
    };
  }
  let i = c.steps.findIndex((s) => tt < s.end);
  if (i < 0) i = c.steps.length - 1;
  const s = c.steps[i];
  const local = tt - s.start;
  const p = s.fade > 0 ? ease(local / s.fade) : 1;
  // each side of the fade shows its face: a named drawn face, else its emotion's own
  const weights = noEmo();
  const faces: FaceWeights = {};
  const look = (emo: Emo, face: Face | null | undefined, w: number) => {
    if (w <= 0) return;
    if (face) faces[face] = (faces[face] ?? 0) + w;
    else weights[emo] += w;
  };
  look(s.fromEmo, s.fromFace, 1 - p);
  look(s.step.emo, s.step.face, p);
  const arrived = tt >= s.arrive;
  const segments = s.route.segments
    .filter((g) => local >= g.at && local < g.at + g.dur)
    .map((g) => ({ ...g, local: local - g.at }));
  return {
    index: i,
    step: s.step,
    phase: arrived ? 'holding' : 'moving',
    arrived,
    state: s.step.state,
    from: s.from,
    segments,
    loopTime: arrived ? tt - s.loopT0 + s.loopOff : null,
    weights,
    faces,
    local,
    cycle: n,
  };
}

/** Seconds of one pass (the first) and of each later loop pass. */
export const durations = (tl: Timeline) => ({ first: tl.first.total, later: tl.later?.total ?? 0 });
