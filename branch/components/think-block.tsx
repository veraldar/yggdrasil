'use client';

/** How long MAIN thinks before it answers (the MAIN block of a root's settings page): saved on the coordinator's role of that root, in force
 *  from the next message, whatever its model is. What can be picked is what `GET /api/roots/<root>/models` says of MAIN's model's server;
 *  a root whose brain is older has no block. */
import { useCallback, useEffect, useState } from 'react';
import { type Thinking, normalizeThinking, thinkNote, thinkOrder, thinkWord } from '@/lib/models-view';

export function ThinkBlock({ rootId, root, stale = false }: { rootId: string; root: string; stale?: boolean }) {
  const [t, setT] = useState<Thinking | null>(null);
  const [saving, setSaving] = useState('');
  const [no, setNo] = useState('');
  const enc = encodeURIComponent(rootId);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/roots/${enc}/models`, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
      if (r.ok) setT(normalizeThinking(await r.json().catch(() => null)));
    } catch {
      /* the block waits for the next look */
    }
  }, [enc]);

  useEffect(() => {
    void load();
    const again = () => {
      if (!document.hidden) void load();
    };
    const every = setInterval(again, 30_000);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  async function pick(level: string) {
    setSaving(level);
    setNo('');
    try {
      const r = await fetch(`/api/roots/${enc}/agent/coordinator`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ variant: level }),
      });
      const d = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) return setNo(d?.error || `${root} did not save it (${r.status})`);
      await load();
    } catch {
      setNo(`${root} did not answer`);
    } finally {
      setSaving('');
    }
  }

  if (!t) return null;
  const now = saving || t.level;
  return (
    <section className="oz-blk" data-testid="thinking" data-level={t.level}>
      <h2>think</h2>
      <div className="oz-chips">
        {thinkOrder(t.levels).map((l) => (
          <button
            key={l.id}
            type="button"
            aria-pressed={t.settable && now === l.id}
            disabled={!t.settable || !!saving || stale}
            data-level={l.id}
            onClick={() => void pick(l.id)}
          >
            {thinkWord(l.id)}
          </button>
        ))}
      </div>
      <p className="note" data-testid="thinking-note">
        {thinkNote(t)}
      </p>
      {no && (
        <p className="note" role="alert" data-testid="thinking-error">
          {no}
        </p>
      )}
    </section>
  );
}
