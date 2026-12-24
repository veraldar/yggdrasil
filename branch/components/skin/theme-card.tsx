'use client';

/** One theme as a card, in the shape of today's world card (components/world-picker.tsx): its picture, name, one line, six swatches
 *  and "current". yggdrasil's themes draw the tree in their own palette (the card carries data-theme, tokens.css scopes the colours);
 *  a pack's theme (Mochi, Vanta) draws the pack's own preview and its own six colours, read from the theme file the host verifies.
 *  Same `oz-world` button, same parts, in every UI set (rev 3.0, owner 12-24: "the themes keep today's cards"). */
import { useEffect, useState } from 'react';
import { YggTree } from '@/components/ygg';
import { cleanTheme } from '@/lib/skin/pack';
import { SWATCHES } from '@/lib/worlds';

type PackTheme = { desc: string; scheme: string; vars: Record<string, string> };
const seen = new Map<string, PackTheme | null>();

/** a pack's theme file (verified by hash through the host's loader): its colours and its one line */
export function usePackTheme(sha: string, id: string): PackTheme | null {
  const key = `${sha}/${id}`;
  const [t, setT] = useState<PackTheme | null>(seen.get(key) ?? null);
  useEffect(() => {
    if (seen.has(key)) {
      setT(seen.get(key) ?? null);
      return;
    }
    let live = true;
    void fetch(`/api/skin/${sha}/themes/${encodeURIComponent(id)}.json`, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        const c = cleanTheme(j, id);
        const o = (j && typeof j === 'object' ? j : {}) as { desc?: unknown };
        const v: PackTheme | null = c
          ? { desc: typeof o.desc === 'string' ? o.desc : '', scheme: c.scheme, vars: c.vars }
          : null;
        seen.set(key, v);
        if (live) setT(v);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, sha, id]);
  return t;
}

export function ThemeCard({
  skin,
  id,
  desc,
  current,
  disabled,
  onPick,
  builtin,
  preview,
  vars,
  testId = 'skin-theme',
}: {
  skin: string;
  id: string;
  desc: string;
  current: boolean;
  disabled: boolean;
  onPick: () => void;
  /** yggdrasil's own theme: the tree in that world's palette */
  builtin?: boolean;
  /** a pack's preview picture */
  preview?: { src: string };
  /** a pack's theme colours (`--oz-*`), set on the card so its swatches and ground are the theme's */
  vars?: Record<string, string>;
  testId?: string;
}) {
  const [wake, setWake] = useState(0);
  useEffect(() => {
    if (!wake) return;
    const t = setTimeout(() => setWake(0), 2500);
    return () => clearTimeout(t);
  }, [wake]);
  return (
    <button
      type="button"
      className="oz-world"
      data-testid={testId}
      data-skin={skin}
      data-theme-id={id}
      data-theme={builtin ? id : undefined}
      aria-pressed={current}
      aria-label={`${id} — ${desc}`}
      disabled={disabled}
      style={{ flex: 'none', width: 236, scrollSnapAlign: 'start', ...vars } as React.CSSProperties}
      onClick={() => {
        onPick();
        setWake((n) => n + 1);
      }}
    >
      {builtin ? (
        <span
          key={wake}
          className={`oz-ygg block ${wake ? 'wake' : ''}`}
          data-testid="theme-preview"
        >
          <YggTree />
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={preview?.src ?? ''}
          alt=""
          loading="lazy"
          data-testid="skin-preview"
          style={{
            display: 'block',
            width: '100%',
            aspectRatio: '3 / 2',
            objectFit: 'cover',
            border: '1px solid var(--oz-border)',
            background: 'var(--oz-surface)',
          }}
        />
      )}
      <span>
        <b>{id}</b>
        <small data-testid="theme-desc">{desc}</small>
        <span className="sw6" data-testid="theme-swatches">
          {SWATCHES.map((r) => (
            <i key={r} style={{ background: `var(--oz-${r})` }} />
          ))}
        </span>
        <span className="cur">current</span>
      </span>
    </button>
  );
}
