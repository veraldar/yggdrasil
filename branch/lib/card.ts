/** root-coord: the card the brain keeps on every session it manages (the
 *  coordinator's children and theirs) — shared by the home tree and the
 *  session page. Sessions without one (MAIN, a hand-made session, opencode)
 *  read exactly as before. */
export type Card = {
  topic?: string;
  brief?: string;
  status?: string; // working | done | blocked | failed | unknown | archived | aborted
  headline?: string;
  summary?: string;
  needs?: string; // a question for the user ('' = none)
  updated?: number;
  /** which harness/engine + model actually served the last turn */
  engine?: string;
  model?: string;
  /** the computer (root) it runs on — set on a proxy of a session that lives on another root */
  root?: string;
  /** 'root-main' = the proxy of another root's MAIN (it lives in the roots sheet, not the list) */
  kind?: string;
};

/** one row of the brain's GET /tree (via /api/tree) */
export type TreeRow = {
  id: string;
  title: string;
  /** what it was called before it renamed itself */
  formerTitles?: string[];
  parentID?: string | null;
  agent?: string;
  engine?: string;
  model?: { id?: string } | null;
  card?: Card | null;
  archived?: boolean;
  busy?: boolean;
  depth?: number;
  /** what effectively runs it, as the brain says (12-01) */
  runs?: Runs | null;
  /** a lead's kept to-do list (lib/todo.ts); the key is absent on a brain without it */
  todo?: unknown;
};

/** what runs a session, as the brain answers it on every /tree and /session row (12-01):
 *  the role, the engine and model that EFFECTIVELY serve it — the pair that served its latest
 *  turn, or what its own root reported for a proxy — and `held_until` while its turn waits for
 *  a quota reset. Never the stand-in stamp of a proxy (the lab's MAIN read "build ·
 *  gemini-4-neon-high · working" while it ran root · glm-5.3-flash) */
export type Runs = {
  role?: string | null;
  engine?: string | null;
  model?: string | null;
  held_until?: number | null;
  /** Claude Code: the exact model id that answered (`claude-opus-5-6` for a role's `opus`) */
  exact?: string | null;
  /** the exact model before it, and when it changed (epoch ms) */
  was?: string | null;
  since?: number | null;
};

/** a model id as the tag says it: `claude-opus-5-6` → opus-5.6 · `opus-think-high` → opus ·
 *  `omlx/qwen4-35b` → qwen4-35b */
export function modelName(id?: string | null): string {
  const base = (id || '').split('/').pop()!.replace(/-think-[a-z]+$/, '');
  if (base === 'default') return '';
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-(?:\d{8}|low|medium|high))?$/.exec(base);
  return m ? `${m[1]}-${m[2]}${m[3] ? `.${m[3]}` : ''}` : base;
}

/** how long a row shows "opus-5.5 → opus-5.6" before the new name stands alone */
export const SWITCH_SHOWN_MS = 24 * 3600_000;

/** the model tag of a list row or a card (owner 12-25: see when a session goes from 5.5 to 5.6):
 *  the model it runs on, and for a day after a switch the one before it. null = not known */
export function modelTag(
  row: { runs?: Runs | null; model?: { id?: string } | null },
  now = Date.now()
): { name: string; was: string } | null {
  const r = row.runs;
  const name = modelName(r ? r.exact || r.model : row.model?.id);
  if (!name) return null;
  const was = r?.was && r.since && now - r.since < SWITCH_SHOWN_MS ? modelName(r.was) : '';
  return { name, was: was === name ? '' : was };
}

type RowLike = {
  agent?: string | null;
  engine?: string | null;
  model?: { id?: string } | null;
  card?: Card | null;
  runs?: Runs | null;
  pending?: boolean;
  busy?: boolean;
  archived?: boolean;
};

const heldOf = (runs: Runs | null | undefined, now: number) =>
  runs?.held_until && runs.held_until > now ? runs.held_until : null;

/** the session card's line: role · model · status · engine — what runs it. A brain that answers
 *  `runs` says it; an older one: the card's pair (who served the latest turn), and a proxy of
 *  another root's MAIN is its coordinator, never this root's stand-in role or model */
export function cardLine(row: RowLike, now = Date.now()) {
  const card = row.card || null;
  const held = heldOf(row.runs, now);
  const status = held ? 'held' : card?.status || '';
  if (row.runs) {
    return {
      role: row.runs.role || row.agent || '',
      model: row.runs.model || '',
      engine: row.runs.engine || '',
      status,
      held,
    };
  }
  const rootMain = card?.kind === 'root-main';
  const pair = !!card?.engine || rootMain;
  return {
    role: rootMain ? 'coordinator' : row.agent || '',
    model: pair ? card?.model || '' : row.model?.id || '',
    engine: pair ? card?.engine || '' : row.engine || '',
    status,
    held,
  };
}

/** a list row's state: working (a run in flight, or the card says so and nothing holds it) and
 *  the CARD_ST key its dot wears — `held` while a quota reset holds its turn */
export function rowState(row: RowLike, now = Date.now()) {
  const held = !row.pending && !row.busy && heldOf(row.runs, now);
  const working = !!row.pending || !!row.busy || (!held && row.card?.status === 'working');
  const key = row.archived ? 'archived' : held ? 'held' : row.card?.status || '';
  return { working, key, held: held || null };
}

/** card.status → its color and word. Working is the state law's green
 *  breath (no word on a row); blocked is amber and asks for you; stalled
 *  (said it would go on, stopped) is amber too; failed is red; done /
 *  stopped / closed are calm (dim) */
export const CARD_ST: Record<string, { c: string; w: string; dot?: boolean }> = {
  working: { c: 'var(--oz-success)', w: '' },
  blocked: { c: 'var(--oz-active)', w: 'needs you', dot: true },
  stalled: { c: 'var(--oz-active)', w: 'stalled', dot: true },
  failed: { c: 'var(--oz-danger)', w: 'failed', dot: true },
  // the link to its root dropped: it may still run there (R1227-25)
  unknown: { c: 'var(--oz-active)', w: 'unknown', dot: true },
  // its turn waits for a quota reset: not working, and not a failure (12-01)
  held: { c: 'var(--oz-active)', w: 'held', dot: true },
  done: { c: 'var(--oz-dim)', w: 'done' },
  aborted: { c: 'var(--oz-dim)', w: 'stopped' },
  archived: { c: 'var(--oz-dim)', w: 'closed' },
};
