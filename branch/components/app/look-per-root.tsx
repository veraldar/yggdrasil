'use client';

/** /settings, first block "look · per root" (rev 2.9, addendum 17 L1): one row per root — a swatch of its theme, its name,
 *  `skin · theme`, › — opening that root's settings (whose first block is its look). The row's words and swatch are read from the
 *  roots tree the same way the root list's tiles are (a stored theme the pack lacks is worn as the pack's default). */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { Tree } from '@/components/roots-sheet';
import { useTileSkin } from '@/components/skin/tile-skin';
import { rootHref, rowsOfTree } from '@/lib/root-names';
import { readSkinChoice, skinDisplayName } from '@/lib/skin/choice';
import { chosenWorld } from '@/lib/worlds';

type Row = {
  id: string;
  name: string;
  skin: unknown;
  theme?: string | null;
  theme_rev?: number;
  home: boolean;
};

function LookRow({ r, href, installed }: { r: Row; href: string; installed: unknown }) {
  const tile = useTileSkin(r.skin, r.id);
  const choice = readSkinChoice(r.skin);
  // yggdrasil (the built-in): its world is the root's theme; no pick yet → the app's default world
  const world = chosenWorld(r.theme, r.theme_rev) ?? r.theme ?? 'aether';
  const skinWord = choice ? skinDisplayName(choice, installed) : 'yggdrasil';
  const themeWord = choice
    ? tile?.worn.theme || tile?.worn.look || choice.theme || choice.look || '—'
    : world;
  return (
    <li>
      <Link href={href} className="oz-srw" data-testid="look-row" data-root={r.id}>
        <span
          className="sw"
          data-testid="look-swatch"
          data-theme={choice ? undefined : world}
          style={choice ? tile?.vars : undefined}
        />
        <span className="nm">
          {r.name}
          <small data-testid="look-words">
            {skinWord} · {themeWord}
          </small>
        </span>
        <span className="cv" aria-hidden="true">
          ›
        </span>
      </Link>
    </li>
  );
}

export function LookPerRoot() {
  const [tree, setTree] = useState<Tree | null>(null);
  const [installed, setInstalled] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    void fetch('/api/roots', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<Tree>) : null))
      .then((t) => live && t && setTree(t))
      .catch(() => {});
    void fetch('/api/skins', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { skins?: unknown }) => live && setInstalled(d.skins ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const rows: Row[] = [];
  if (tree?.home) {
    const h = tree.home;
    rows.push({
      id: h.name,
      name: h.name,
      skin: h.skin,
      theme: h.theme,
      theme_rev: h.theme_rev,
      home: true,
    });
  }
  for (const r of tree?.roots ?? [])
    rows.push({
      id: r.id,
      name: r.name || r.id,
      skin: (r as { skin?: unknown }).skin,
      theme: r.theme,
      theme_rev: r.theme_rev,
      home: false,
    });
  const named = tree ? rowsOfTree(tree) : [];
  return (
    <section className="oz-blk" data-testid="look-block">
      <h2>look · per root</h2>
      <ul className="oz-srl">
        {rows.map((r) => (
          <LookRow
            key={r.id}
            r={r}
            href={
              r.home
                ? `/roots/${encodeURIComponent(r.id)}/settings`
                : rootHref(r.id, named, '/settings')
            }
            installed={installed}
          />
        ))}
        {!tree && <li className="oz-srw">…</li>}
      </ul>
    </section>
  );
}
