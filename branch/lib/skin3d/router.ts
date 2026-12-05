/** State transfers (plan §5). idle is the hub: every state has an enter clip (from idle) and an exit
 *  clip (back to idle). A → B plays A's exit; B's enter starts when the exit is ENTER_AT done. A
 *  transfer the movie shows directly (a `direct` clip `a>b`) is played instead. A missing clip is
 *  skipped (an instant cut). Pure: times in seconds from the transfer's start. */
import { ENTER_AT, type SkinState } from './types';

export type ClipLib = {
  loop: Partial<Record<SkinState, string>>;
  enter: Partial<Record<SkinState, string>>;
  exit: Partial<Record<SkinState, string>>;
  /** `${a}>${b}` → clip name */
  direct: Record<string, string>;
  /** clip name → seconds */
  dur: Record<string, number>;
};

export type Segment = { clip: string; kind: 'exit' | 'enter' | 'direct'; at: number; dur: number };
export type Route = { from: SkinState; to: SkinState; segments: Segment[]; settle: number };

export const EMPTY_LIB: ClipLib = { loop: {}, enter: {}, exit: {}, direct: {}, dur: {} };

const dur = (lib: ClipLib, clip: string | undefined) =>
  clip && lib.dur[clip] > 0 ? lib.dur[clip] : 0;

export function route(from: SkinState, to: SkinState, lib: ClipLib | null | undefined): Route {
  const L = lib ?? EMPTY_LIB;
  if (from === to) return { from, to, segments: [], settle: 0 };
  const direct = L.direct[`${from}>${to}`];
  if (direct && dur(L, direct) > 0) {
    const d = dur(L, direct);
    return { from, to, segments: [{ clip: direct, kind: 'direct', at: 0, dur: d }], settle: d };
  }
  const segments: Segment[] = [];
  let enterAt = 0;
  const exit = from !== 'idle' ? L.exit[from] : undefined;
  if (exit && dur(L, exit) > 0) {
    segments.push({ clip: exit, kind: 'exit', at: 0, dur: dur(L, exit) });
    enterAt = to === 'idle' ? dur(L, exit) : ENTER_AT * dur(L, exit);
  }
  const enter = to !== 'idle' ? L.enter[to] : undefined;
  if (enter && dur(L, enter) > 0)
    segments.push({ clip: enter, kind: 'enter', at: enterAt, dur: dur(L, enter) });
  const settle = segments.reduce((m, s) => Math.max(m, s.at + s.dur), 0);
  return { from, to, segments, settle };
}

/** The clip library a pack describes (`clips.names` + `clips.durations`), with names like
 *  `loop:idle`, `enter:work`, `exit:work`, `idle>work`. */
export function clipLib(
  names: Record<string, string> | undefined,
  durations: Record<string, number> | undefined
): ClipLib {
  const lib: ClipLib = { loop: {}, enter: {}, exit: {}, direct: {}, dur: { ...(durations ?? {}) } };
  for (const [key, clip] of Object.entries(names ?? {})) {
    const m = /^(loop|enter|exit):(\w+)$/.exec(key);
    if (m) (lib[m[1] as 'loop' | 'enter' | 'exit'] as Record<string, string>)[m[2]] = clip;
    else if (/^\w+>\w+$/.test(key)) lib.direct[key] = clip;
  }
  return lib;
}
