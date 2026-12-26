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

/** the small picture of a pack's theme card, drawn from the theme's own tokens (rev 3.3, owner 12-24 16:54: the tree is yggdrasil's alone):
 *  soft = a round bead on a round ground, edge = a bar on the info edge with two spaced lines; no pack bytes, no tree. */
function Mark({ ui, halves }: { ui: 'soft' | 'edge'; halves?: boolean }) {
  return ui === 'soft' ? (
    <span
      data-testid="card-mark"
      data-ui-card="soft"
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        aspectRatio: '1 / 1',
        borderRadius: 18,
        background: halves
          ? 'linear-gradient(90deg, var(--oz-day-surface) 50%, var(--oz-night-surface) 50%)'
          : 'var(--oz-surface)',
        border: '1px solid var(--oz-border)',
      }}
    >
      <i
        style={{
          width: '46%',
          aspectRatio: '1 / 1',
          borderRadius: '50%',
          background: halves
            ? 'linear-gradient(90deg, var(--oz-day-info) 50%, var(--oz-night-info) 50%)'
            : 'var(--oz-info)',
          boxShadow: '0 0 0 4px color-mix(in srgb, var(--oz-info) 22%, transparent)',
        }}
      />
    </span>
  ) : (
    <span
      data-testid="card-mark"
      data-ui-card="edge"
      aria-hidden="true"
      style={{
        display: 'block',
        position: 'relative',
        aspectRatio: '1 / 1',
        background: 'var(--oz-surface)',
        borderLeft: '3px solid var(--oz-info)',
        clipPath: 'polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%)',
      }}
    >
      <i
        style={{
          position: 'absolute',
          left: 8,
          top: '34%',
          width: '58%',
          height: 2,
          background: 'var(--oz-text)',
        }}
      />
      <i
        style={{
          position: 'absolute',
          left: 8,
          top: '56%',
          width: '36%',
          height: 2,
          background: 'var(--oz-dim)',
        }}
      />
    </span>
  );
}

export function ThemeCard({
  skin,
  id,
  desc,
  current,
  mark,
  disabled,
  onPick,
  builtin,
  preview,
  vars,
  ui = 'plain',
  halves,
  testId = 'skin-theme',
}: {
  skin: string;
  id: string;
  desc: string;
  current: boolean;
  /** `kept`: not worn on this root, but the theme this skin keeps there (the word shows instead of `current`) */
  mark?: 'kept' | null;
  disabled: boolean;
  onPick: () => void;
  /** the UI set the card is drawn in (a pack's `ui`): soft = rounded with a bead, edge = cut corner with a line on the info edge; plain keeps
   *  the pack's picture; null = not known yet: a neutral box of the set cards' size (no picture, no look of any set, no swatches) */
  ui?: 'plain' | 'soft' | 'edge' | null;
  /** "as the phone": the card is split day | night (the two themes' tokens as `--oz-day-*` / `--oz-night-*`) */
  halves?: { day: Record<string, string>; night: Record<string, string> };
  /** yggdrasil's own theme: the tree in that world's palette */
  builtin?: boolean;
  /** a pack's preview picture */
  preview?: { src: string };
  /** a pack's theme colours (`--oz-*`), set on the card so its swatches and ground are the theme's */
  vars?: Record<string, string>;
  testId?: string;
}) {
  const [wake, setWake] = useState(0);
  const split: Record<string, string> = {};
  if (halves) {
    for (const [k, v] of Object.entries(halves.day)) split[k.replace('--oz-', '--oz-day-')] = v;
    for (const [k, v] of Object.entries(halves.night)) split[k.replace('--oz-', '--oz-night-')] = v;
  }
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
      data-ui-card={builtin ? undefined : (ui ?? 'wait')}
      data-theme={builtin ? id : undefined}
      aria-pressed={current}
      aria-label={`${id} — ${desc}`}
      disabled={disabled}
      style={
        {
          flex: 'none',
          width: 236,
          scrollSnapAlign: 'start',
          ...(ui === 'soft' && !builtin ? { borderRadius: 18 } : {}),
          ...(ui === 'edge' && !builtin
            ? { clipPath: 'polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% 100%, 0 100%)' }
            : {}),
          ...vars,
          ...split,
          ...(halves
            ? { background: 'linear-gradient(90deg, var(--oz-day-bg) 47%, var(--oz-night-bg) 47%)' }
            : {}),
        } as React.CSSProperties
      }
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
      ) : ui === 'soft' || ui === 'edge' ? (
        <Mark ui={ui} halves={!!halves} />
      ) : ui === null ? (
        <span
          data-testid="card-wait"
          aria-hidden="true"
          style={{ display: 'block', aspectRatio: '1 / 1', background: 'var(--oz-surface)' }}
        />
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
      {/* a split card's words stand on its night half (the picture on the day half; the line between runs through the gap at 47 %), so they
          wear the night theme's colours: the day's are dark on dark there */}
      <span
        data-testid="theme-words"
        style={
          halves
            ? ({ ...halves.night, color: 'var(--oz-text)' } as React.CSSProperties)
            : undefined
        }
      >
        <b
          style={
            builtin
              ? undefined
              : {
                  // one line box in every set, and for a card whose set is not known yet: nothing moves when it lands
                  lineHeight: '20px',
                  ...(ui === 'edge'
                    ? { letterSpacing: '.16em', textTransform: 'uppercase', fontSize: 11 }
                    : {}),
                }
          }
        >
          {id}
        </b>
        <small data-testid="theme-desc">{desc}</small>
        <span
          className="sw6"
          data-testid="theme-swatches"
          data-swatch-ui={builtin ? 'plain' : (ui ?? 'wait')}
          style={
            builtin ? undefined : { minHeight: 14, visibility: ui === null ? 'hidden' : undefined }
          }
        >
          {SWATCHES.map((r, i) => (
            <i
              key={r}
              style={{
                background: halves ? `var(--oz-${i < 3 ? 'day' : 'night'}-${r})` : `var(--oz-${r})`,
                ...(ui === 'soft' && !builtin
                  ? { borderRadius: '50%', width: 10, height: 10 }
                  : {}),
                ...(ui === 'edge' && !builtin ? { width: 4, height: 14, border: 0 } : {}),
              }}
            />
          ))}
        </span>
        {mark === 'kept' && !current ? (
          <span className="cur" data-mark="kept" style={{ visibility: 'visible' }}>
            kept
          </span>
        ) : (
          <span className="cur">current</span>
        )}
      </span>
    </button>
  );
}
