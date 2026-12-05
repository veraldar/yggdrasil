/** `#chain=happy/work,confused/idle,angry/idle` ⇄ a Chain.
 *  A step is tokens joined by `/` (an emotion and/or a state, any order, owner words allowed) with an
 *  optional hold: `@2s`, `@1500ms` or `@2` (seconds). A step without a state keeps the previous one
 *  (idle at first); without an emotion it is calm. `&loop=1` loops. */
import type { Emo } from '../mood-tags';
import { readToken } from './aliases';
import { type Chain, DEFAULT_HOLD_MS, type SkinState, type Step } from './types';

export type ParsedChain = { chain: Chain; errors: string[] };

const MAX_STEPS = 64;
const MAX_HOLD_MS = 60_000;

export function parseChain(input: string): ParsedChain {
  const errors: string[] = [];
  let s = (input || '').trim().replace(/^#/, '');
  let loop = false;
  // a whole hash (`chain=…&loop=1`) or just the steps
  if (/(^|&)chain=/.test(s)) {
    const params = new URLSearchParams(s);
    s = params.get('chain') ?? '';
    loop = /^(1|true|yes)$/i.test(params.get('loop') ?? '');
  } else {
    // bare steps, maybe with parameters after them: `happy/work,angry/err&loop=1`
    const amp = s.indexOf('&');
    if (amp >= 0) {
      loop = /^(1|true|yes)$/i.test(new URLSearchParams(s.slice(amp + 1)).get('loop') ?? '');
      s = s.slice(0, amp);
    }
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep it as it is */
    }
  }
  const steps: Step[] = [];
  let state: SkinState = 'idle';
  for (const raw of s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)) {
    if (steps.length >= MAX_STEPS) {
      errors.push(`more than ${MAX_STEPS} steps: the rest is ignored`);
      break;
    }
    const at = raw.indexOf('@');
    const body = at >= 0 ? raw.slice(0, at) : raw;
    let holdMs = DEFAULT_HOLD_MS;
    if (at >= 0) {
      const m = /^(\d+(?:\.\d+)?)(ms|s)?$/i.exec(raw.slice(at + 1).trim());
      if (!m) errors.push(`"${raw}": hold must look like @1.5s or @1500ms`);
      else
        holdMs = Math.min(
          MAX_HOLD_MS,
          Math.round(Number(m[1]) * (m[2]?.toLowerCase() === 'ms' ? 1 : 1000))
        );
    }
    let emo: Emo = 'calm';
    let gotState = false;
    let gotEmo = false;
    for (const w of body
      .split('/')
      .map((x) => x.trim())
      .filter(Boolean)) {
      const t = readToken(w);
      if (!t) errors.push(`"${w}" is neither a state nor an emotion`);
      else if (t.kind === 'state') {
        if (gotState) errors.push(`"${raw}": two states`);
        state = t.state;
        gotState = true;
      } else {
        if (gotEmo) errors.push(`"${raw}": two emotions`);
        emo = t.emo;
        gotEmo = true;
      }
    }
    if (!gotState && !gotEmo) continue;
    steps.push({ state, emo, holdMs });
  }
  return { chain: { steps, loop }, errors };
}

/** Canonical text: `emo/state` per step, the hold only when not the default. */
export function formatChain(c: Chain): string {
  const steps = c.steps.map(
    (st) =>
      `${st.emo}/${st.state}${st.holdMs !== DEFAULT_HOLD_MS ? `@${+(st.holdMs / 1000).toFixed(3)}s` : ''}`
  );
  return `chain=${steps.join(',')}${c.loop ? '&loop=1' : ''}`;
}

export const chainHash = (c: Chain) => `#${formatChain(c)}`;
