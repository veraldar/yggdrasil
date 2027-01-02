/** Which voice says a reply (skin-spec §13.3): the speaking root's own choice for the language, else home's,
 *  else none (null) and the speech route goes its old way, a worn skin's voice included. A choice counts only
 *  while the voice is on offer (lib/voices.ts), so a voice that is gone is home's voice, never an error.
 *
 *  Home's brain keeps every root's choice (`voice` in GET /root), so this is one loopback read. The copy is good
 *  for 5 s; after that a fresh one is waited for, WAIT_MS at most, then the old copy speaks. The old copy is not
 *  used while a fresh one is on its way: two app processes run, and the one that did not take a save would say
 *  the next reply in the old voice.
 *
 *  Server only. */
import { fetch as undiciFetch } from 'undici';
import { OC, doorHeaders } from '@/lib/oc';
import { type Voice, type VoiceLang, voicesOffered } from '@/lib/voices';

export type Choice = { en?: string; fr?: string };
/** `old`: its brain says nothing about voices (or home has not heard from it since) */
type Row = { id: string; name: string; voice: Choice; old: boolean };
type Choices = { home: string; voice: Choice; old: boolean; roots: Row[] };

export const KEEP_MS = 5_000;
export const WAIT_MS = 500;
const ASK_MS = 10_000;

const isOld = (v: unknown) => !v || typeof v !== 'object';
const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** `voice` as a brain says it; null / absent (an older brain) and anything odd = nothing chosen */
export function choiceOf(v: unknown): Choice {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  return { ...(s(o.en) ? { en: s(o.en) } : {}), ...(s(o.fr) ? { fr: s(o.fr) } : {}) };
}

function choicesIn(d: Record<string, unknown>): Choices {
  const rows = Array.isArray(d.roots) ? (d.roots as Record<string, unknown>[]) : [];
  return {
    home: s(d.name),
    voice: choiceOf(d.voice),
    old: isOld(d.voice),
    roots: rows.map((r) => ({ id: s(r?.id), name: s(r?.name), voice: choiceOf(r?.voice), old: isOld(r?.voice) })),
  };
}

let kept: { at: number; c: Choices } | null = null;
let asking: Promise<void> | null = null;
let epoch = 0; // a save makes an answer already on its way an old one

function ask(now: () => number): Promise<void> {
  if (asking) return asking;
  const mine = epoch;
  const p = undiciFetch(`${OC}/root`, { headers: doorHeaders(), signal: AbortSignal.timeout(ASK_MS) })
    .then(async (r) => {
      const d = r.ok ? ((await r.json()) as Record<string, unknown>) : null;
      if (d && typeof d === 'object' && mine === epoch) kept = { at: now(), c: choicesIn(d) };
    })
    .catch(() => {})
    .finally(() => {
      if (asking === p) asking = null;
    });
  asking = p;
  return p;
}

const within = (p: Promise<unknown>, ms: number) => {
  let t!: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise((r) => (t = setTimeout(r, ms)))]).finally(() => clearTimeout(t));
};

/** this process just saved a choice: the next reply asks again */
export function choiceSaved(): void {
  epoch++;
  asking = null;
  if (kept) kept.at = -Infinity;
}

async function choices(waitMs: number, now: () => number): Promise<Choices | null> {
  if (!kept || now() - kept.at > KEEP_MS) await within(ask(now), waitMs);
  return kept?.c ?? null;
}

const rowOf = (c: Choices, root: string): Row | undefined =>
  root === c.home ? undefined : (c.roots.find((r) => r.id === root) ?? c.roots.find((r) => r.name === root));

/** the voice `root` speaks `lang` in (no root, an unknown one: home), or null = today's path */
export async function voiceOfRoot(
  root: unknown,
  lang: VoiceLang,
  now: () => number = Date.now
): Promise<Voice | null> {
  const t0 = now();
  const c = await choices(WAIT_MS, now);
  if (!c) return null;
  const own = typeof root === 'string' && root ? rowOf(c, root)?.voice[lang] : undefined;
  const wanted = [own, c.voice[lang]].filter((v): v is string => !!v);
  if (!wanted.length) return null; // nobody chose: the speech server is not asked anything new
  const list = await voicesOffered(Math.max(0, WAIT_MS - (now() - t0)), now);
  for (const id of wanted) {
    const v = list.find((x) => x.id === id && x.lang === lang);
    if (v) return v;
  }
  return null;
}

/** what the settings block shows: home's choice and `root`'s (null: its brain has no voices, or is not known here) */
export async function choicesFor(
  root: string
): Promise<{ home: Choice; own: Choice | null; isHome: boolean; name: string }> {
  choiceSaved(); // a settings page is read rarely and must show what is stored now
  const c = await choices(ASK_MS, Date.now);
  if (!c) return { home: {}, own: null, isHome: !root, name: root };
  const isHome = !root || root === c.home;
  const at = isHome ? c : rowOf(c, root);
  const name = isHome ? c.home : (rowOf(c, root)?.name ?? root);
  return { home: c.voice, own: at && !at.old ? at.voice : null, isHome, name };
}

/** tests */
export function resetChoices(): void {
  kept = null;
  asking = null;
  epoch++;
}
