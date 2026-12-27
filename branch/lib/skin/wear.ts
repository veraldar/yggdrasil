/** Save which skin a root wears (`PUT /api/roots/<root>/skin`: the hub brain → that root), and say in one line why not.
 *  The settings' theme cards and the head page both use it. */
import { type SkinRefusal, refusalKind } from '@/lib/skin/choice';

export type Wear = { id: string; sha256: string; look: string; theme?: string | null };
/** `old`: that root's brain has no such route. `error`: one plain line for the page. */
export type Saved = { ok: true } | { ok: false; old: boolean; error: string };

export async function wearSkin(rootId: string, rootName: string, w: Wear): Promise<Saved> {
  const r = await fetch(`/api/roots/${encodeURIComponent(rootId)}/skin`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: w.id, sha256: w.sha256, look: w.look || null, theme: w.theme }),
  }).catch(() => null);
  if (!r) return { ok: false, old: false, error: `${rootName} did not answer` };
  if (r.ok) return { ok: true };
  const d = (await r.json().catch(() => null)) as SkinRefusal | null;
  const why = refusalKind(r.status, d);
  if (why === 'old') return { ok: false, old: true, error: '' };
  return {
    ok: false,
    old: false,
    error:
      why === 'update'
        ? `${rootName} needs an update before it can wear this skin`
        : d?.error || `${rootName} did not save it (${r.status})`,
  };
}
