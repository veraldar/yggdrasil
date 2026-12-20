/** Skins phase 5, the phone's half: the run-event lines a brain with `caps` sends on a session's
 *  run-events stream (spec §3.2 caps; /api/run-events → the page's onRunEvent):
 *    tree|{"subs":N,"needs":N}    the sub-sessions working and the cards asking changed
 *    file|in|<name>               a user message with a file part was stored
 *    file|out|<name>              an artifact was written
 *    error|<why>                  a failed run (the page already reads it)
 *  Unknown lines are ignored (an old page ignores these; a new page ignores future ones). Pure parser + a
 *  tiny store the skin feed subscribes to. A brain that sends none of them keeps the phase-0 polling. */

export type RunLine =
  { kind: 'tree'; subs: number; needs: number } | { kind: 'file'; dir: 'in' | 'out'; name: string };

export function parseRunLine(data: string): RunLine | null {
  if (typeof data !== 'string') return null;
  if (data.startsWith('tree|')) {
    try {
      const j = JSON.parse(data.slice(5)) as { subs?: unknown; needs?: unknown };
      const n = (v: unknown) =>
        typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(99, Math.floor(v)) : null;
      const subs = n(j.subs);
      const needs = n(j.needs);
      return subs == null || needs == null ? null : { kind: 'tree', subs, needs };
    } catch {
      return null;
    }
  }
  const m = /^file\|(in|out)\|([\s\S]{0,300})$/.exec(data);
  return m ? { kind: 'file', dir: m[1] as 'in' | 'out', name: m[2] } : null;
}

/** one SSE block of the brain's /event bus → the `run.line` it carries `{ sid, line }`, or null. The brain says
 *  `{"type":"run.line","properties":{"sid":"ses_…","line":"tree|{…}"}}` (key `sid`, never `sessionID`: the
 *  watchdog reads any `sessionID` as proof that run is alive). One line only: no newline can ride along. */
export function runLineOfEvent(block: string): { sid: string; line: string } | null {
  if (typeof block !== 'string' || !block.includes('"run.line"')) return null;
  const data = block
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trimStart())
    .join('');
  try {
    const j = JSON.parse(data) as {
      type?: unknown;
      properties?: { sid?: unknown; line?: unknown };
    };
    const sid = j?.properties?.sid;
    const line = j?.properties?.line;
    if (j?.type !== 'run.line' || typeof sid !== 'string' || typeof line !== 'string') return null;
    if (!/^ses_[A-Za-z0-9]{1,64}$/.test(sid) || !line || line.length > 600 || /[\r\n]/.test(line))
      return null;
    return { sid, line };
  } catch {
    return null;
  }
}

export type RunSignals = {
  /** true once any `tree|` line has arrived: the brain sends them, the tree poll can stop */
  treeLive: boolean;
  subs: number;
  needs: number;
  /** the counts of file lines seen (only ever grow) */
  filesIn: number;
  filesOut: number;
};

let state: RunSignals = { treeLive: false, subs: 0, needs: 0, filesIn: 0, filesOut: 0 };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const runSignals = (): RunSignals => state;
export function subscribeRunSignals(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}

/** the page's onRunEvent hands every line here; returns true when it was one of ours */
export function feedRunLine(data: string): boolean {
  const l = parseRunLine(data);
  if (!l) return false;
  if (l.kind === 'tree') state = { ...state, treeLive: true, subs: l.subs, needs: l.needs };
  else if (l.dir === 'in') state = { ...state, filesIn: state.filesIn + 1 };
  else state = { ...state, filesOut: state.filesOut + 1 };
  emit();
  return true;
}

/** a new session page starts from nothing */
export function resetRunSignals(): void {
  state = { treeLive: false, subs: 0, needs: 0, filesIn: 0, filesOut: 0 };
  emit();
}
