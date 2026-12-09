/** Owner's spoken emotion tag (Voice Lab analyzer -> voice/agent.py -> brain meta.voice_emo -> phone).
 *  Normalizes into the canonical 7-emotion vocabulary (lib/mood-tags.ts) so spoken tags share the
 *  exact per-emotion colours (spec rev 7: calm green, happy gold, proud violet, curious teal,
 *  focused blue, determined amber, frustrated red) and emit a skin-ready `ygg:user-mood` signal
 *  without interfering with the agent's speaking deck (`ygg:mood` / `--emo`). */
import { type Emo, type Mood, emoOf, moodOf } from './mood-tags';

export type Energy = 'low' | 'mid' | 'high';

export type VoiceEmo = {
  emo: Emo;
  mood: Mood;
  energy?: Energy;
  conf?: number;
  arousal?: number;
  valence?: number;
  dominance?: number;
  raw?: string;
  vanta?: string;
  normalised?: boolean;
};

const ENERGIES = new Set<string>(['low', 'mid', 'high']);
// Voice Lab classes that are not in EMO_SYNONYMS (keep mood-tags.ts vocabulary untouched)
const LAB_EXTRA: Readonly<Record<string, Emo>> = {
  disgust: 'frustrated',
  fear: 'frustrated',
  surprise: 'curious',
};

function unitFloat(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;
}

/** Validate and normalize a stored `meta.voice_emo` (or live RPC payload) into a canonical VoiceEmo. */
export function voiceEmoOf(raw: unknown): VoiceEmo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawWord = typeof (r.emo ?? r.label) === 'string' ? String(r.emo ?? r.label).trim().toLowerCase() : '';
  const emo = emoOf(rawWord) ?? (Object.prototype.hasOwnProperty.call(LAB_EXTRA, rawWord) ? LAB_EXTRA[rawWord] : null);
  if (!emo) return null;
  const mood = moodOf(emo);
  if (!mood) return null;
  const out: VoiceEmo = { emo, mood };
  if (typeof r.energy === 'string') {
    const e = r.energy.trim().toLowerCase();
    if (ENERGIES.has(e)) out.energy = e as Energy;
  }
  const conf = unitFloat(r.conf);
  if (conf !== undefined) out.conf = conf;
  const arousal = unitFloat(r.arousal);
  if (arousal !== undefined) out.arousal = arousal;
  const valence = unitFloat(r.valence);
  if (valence !== undefined) out.valence = valence;
  const dominance = unitFloat(r.dominance);
  if (dominance !== undefined) out.dominance = dominance;
  if (typeof r.raw === 'string' && r.raw.trim()) out.raw = r.raw.trim().slice(0, 32);
  if (typeof r.vanta === 'string' && r.vanta.trim()) out.vanta = r.vanta.trim().slice(0, 32);
  if (typeof r.normalised === 'boolean') out.normalised = r.normalised;
  return out;
}

/** Concise hover/accessible label summarizing the spoken emotion tag. */
export function voiceEmoTitle(v: VoiceEmo): string {
  const parts = [`spoken mood: ${v.emo}`];
  if (v.energy) parts.push(`${v.energy} energy`);
  if (typeof v.conf === 'number') parts.push(`${Math.round(v.conf * 100)}%`);
  if (v.raw && v.raw !== v.emo) parts.push(`raw: ${v.raw}`);
  return parts.join(' · ');
}

/** Publish the owner's latest spoken mood on documentElement (--user-emo / --user-mood / --user-energy)
 *  and fire `ygg:user-mood` so skins (e.g. Vanta) and skimmers can adapt to the owner's mood. */
export function emitUserMood(
  v: VoiceEmo,
  opts: { messageId?: string; source?: 'voice' | 'rpc' } = {}
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const root = document.documentElement.style;
    root.setProperty('--user-emo', v.emo);
    root.setProperty('--user-mood', v.mood);
    if (v.energy) root.setProperty('--user-energy', v.energy);
    else root.removeProperty('--user-energy');
    window.dispatchEvent(
      new CustomEvent('ygg:user-mood', {
        detail: {
          ...v,
          source: opts.source ?? 'voice',
          ...(opts.messageId ? { messageId: opts.messageId } : {}),
        },
      })
    );
  } catch {
    /* a skin listener never breaks the app */
  }
}

/** Clear the owner's spoken mood custom properties (e.g. switching to a session with no spoken mood). */
export function clearUserMood(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  try {
    const root = document.documentElement.style;
    if (!root.getPropertyValue('--user-emo')) return;
    root.removeProperty('--user-emo');
    root.removeProperty('--user-mood');
    root.removeProperty('--user-energy');
    window.dispatchEvent(new CustomEvent('ygg:user-mood-end'));
  } catch {
    /* ignore */
  }
}
