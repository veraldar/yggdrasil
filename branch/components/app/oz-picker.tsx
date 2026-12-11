'use client';

/** The settings model picker — the ONE component every model/chain picker uses (owner, 12-11:
 *  "the role settings screen's model selection opens a huge native dropdown that is unusable on a
 *  phone. Rebuild it so the model picker is the SAME component as the model picker in session
 *  settings"). Session settings (app/session/[slug]/settings) is the reference: an `oz-pick` row
 *  (value + ▲/› caret) over an `oz-field` filter input ("/ filter…") and a scrolling `oz-mlist` —
 *  substring match, case-insensitive, the active row marked ●, `no model matches "q"` when
 *  nothing does. OzPicker is the whole thing (row + list); OzPickList is just the open list, for
 *  a picker that opens from its own row (the role page's "add fallback · N of 3"). */
import { useMemo, useState } from 'react';
import { filterItems } from './oz-list';

export type OzPickItem = {
  /** stable identity — the full id a pick hands back ("zai/glm-5.3-think-high") */
  key: string;
  /** the row's own text: "zai/glm-5.3" */
  label: string;
  /** a dim span after a " · ": LAN, no quota, unreachable, a usage %… */
  sub?: string;
  /** rendered disabled (unreachable, already in the chain) */
  disabled?: boolean;
  /** the picked row: green, with the trailing ● (the .oz-mlist CSS draws it) */
  active?: boolean;
};

/** The open picker — the filter field over the list, the session picker's own markup:
 *  autoFocus, placeholder "/ filter…", h-9 text-xs; ul.oz-mlist.mt-1.5.max-h-64 scrolling. */
export function OzPickList({
  items,
  onPick,
  empty,
}: {
  items: OzPickItem[];
  onPick: (item: OzPickItem) => void;
  /** the line when the unfiltered list is empty (loading / no models) */
  empty?: string;
}) {
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => filterItems(items, filter) as OzPickItem[], [items, filter]);
  return (
    <div className="pt-0">
      <input
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder="/ filter…"
        aria-label="filter models"
        className="oz-field h-9 text-xs"
      />
      <ul className="oz-mlist mt-1.5 max-h-64 overflow-y-auto" data-testid="picker-list">
        {shown.map((m) => (
          <li key={m.key}>
            <button aria-pressed={!!m.active} disabled={m.disabled} onClick={() => onPick(m)}>
              <span className="truncate">
                {m.label}
                {m.sub && <span className="text-[var(--oz-dim)]"> · {m.sub}</span>}
              </span>
            </button>
          </li>
        ))}
        {!shown.length && (
          <li className="px-0.5 py-2 text-[11px] text-[var(--oz-dim)]" data-testid="picker-empty">
            {filter.trim()
              ? `no model matches “${filter.trim()}”`
              : empty || 'the brain offers no models'}
          </li>
        )}
      </ul>
    </div>
  );
}

/** The whole picker as session settings draws it: the `oz-pick` row stays, its caret flips
 *  › → ▲, and the filter list opens below it. Closes when the parent flips `open` back. */
export default function OzPicker({
  value,
  note,
  open,
  onToggle,
  items,
  onPick,
  disabled,
  ariaLabel,
  testId,
  empty,
}: {
  value: string;
  /** dim text after the value on the row: " · default" */
  note?: string;
  open: boolean;
  onToggle: () => void;
  items: OzPickItem[];
  onPick: (item: OzPickItem) => void;
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
  empty?: string;
}) {
  return (
    <div>
      <button
        aria-expanded={open}
        onClick={onToggle}
        disabled={disabled}
        className="oz-pick"
        aria-label={ariaLabel}
        data-testid={testId}
      >
        <span className="truncate">
          {value}
          {note && <span className="text-[var(--oz-dim)]"> · {note}</span>}
        </span>
        <span>{open ? '▲' : '›'}</span>
      </button>
      {open && <OzPickList items={items} onPick={onPick} empty={empty} />}
    </div>
  );
}
