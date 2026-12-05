/** One clock for a chain (plan §5). At each step the state's route and the emotion's fade start
 *  together; the step has "arrived" when both have settled; then it holds; then the next step.
 *  `frameAt(timeline, t)` is a pure function of t, so play, loop and seek (back or forward) are the
 *  same call. A looping chain's later cycles start from its last step, the first from `initial`. */
import { EMOS, type Emo } from '../mood-tags';
import { type ClipLib, type Route, type Segment, route } from './router';
import { type Chain, FADE_MS, type SkinState, type Step } from './types';

export type Weights = Record<Emo, number>;
export type TimedStep = {
  step: Step;
  from: SkinState;
  fromEmo: Emo;
  start: number;
  route: Route;
  fade: number;
  arrive: number;
  end: number;
};
export type Cycle = { steps: TimedStep[]; total: number };
export type Timeline = {
  chain: Chain;
  first: Cycle;
  later: Cycle | null;
  initial: { state: SkinState; emo: Emo };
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
  weights: Weights;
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

function cycle(
  steps: Step[],
  start: { state: SkinState; emo: Emo },
  lib: ClipLib | null,
  fadeMs: number
): Cycle {
  const out: TimedStep[] = [];
  let t = 0;
  let from = start.state;
  let fromEmo = start.emo;
  for (const step of steps) {
    const r = route(from, step.state, lib);
    const fade = step.emo === fromEmo ? 0 : fadeMs / 1000;
    const arrive = t + Math.max(r.settle, fade);
    const end = arrive + step.holdMs / 1000;
    out.push({ step, from, fromEmo, start: t, route: r, fade, arrive, end });
    t = end;
    from = step.state;
    fromEmo = step.emo;
  }
  return { steps: out, total: t };
}

export function timeline(
  chain: Chain,
  lib: ClipLib | null = null,
  opts: { fadeMs?: number; initial?: { state: SkinState; emo: Emo } } = {}
): Timeline {
  const fadeMs = opts.fadeMs ?? FADE_MS;
  const initial = opts.initial ?? { state: 'idle', emo: 'calm' };
  const first = cycle(chain.steps, initial, lib, fadeMs);
  const last = chain.steps[chain.steps.length - 1];
  const later =
    chain.loop && last
      ? cycle(chain.steps, { state: last.state, emo: last.emo }, lib, fadeMs)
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
      weights: oneHot(tl.initial.emo),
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
      weights: oneHot(s.step.emo),
      local: s.end - s.start,
      cycle: n,
    };
  }
  let i = c.steps.findIndex((s) => tt < s.end);
  if (i < 0) i = c.steps.length - 1;
  const s = c.steps[i];
  const local = tt - s.start;
  const p = s.fade > 0 ? ease(local / s.fade) : 1;
  const from = oneHot(s.fromEmo),
    to = oneHot(s.step.emo);
  const weights = {} as Weights;
  for (const e of EMOS) weights[e] = from[e] * (1 - p) + to[e] * p;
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
    weights,
    local,
    cycle: n,
  };
}

/** Seconds of one pass (the first) and of each later loop pass. */
export const durations = (tl: Timeline) => ({ first: tl.first.total, later: tl.later?.total ?? 0 });
