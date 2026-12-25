'use client';

/** The header's own keys (addendum 15, rev 2.7), one drawing for MAIN, the session list and a session, in every UI set:
 *    RootsKey      the trunk drawing → the root list, first on the left
 *    SessionsIcon  the bulleted-list icon with the asks badge (MAIN and every session; the labelled pill is gone)
 *    SearchKey     the magnifier: the transcript search (in the row by default, addendum 22 C1)
 *    MoreKey       ⋮ — the key; the bar it opens under the header is row 2 of the layout, drawn by HeadRows (head-edit.tsx):
 *                  icon keys, no text (default: HEADER_DEFAULT.row2)
 *  The sets only restyle these (styles/brand.css, `html[data-ui]`); the structure is the same everywhere. */
import Link from 'next/link';
import { LineIcon } from '@/components/line-icon';
import { ROOTS_PATH } from '@/lib/home-path-of';

export function RootsKey({
  joins = 0,
  behind = 0,
}: {
  /** computers waiting to join (the badge) */
  joins?: number;
  /** computers that run another build than home (a square mark) */
  behind?: number;
}) {
  return (
    <Link
      href={ROOTS_PATH}
      aria-label="roots"
      className={`oz-k sm ${joins > 0 ? 'text-[var(--oz-text)]' : ''} ${behind > 0 ? 'mark' : ''}`}
      data-testid="roots-key"
      data-behind={behind || undefined}
    >
      <LineIcon name="roots" size={15} />
      {joins > 0 && (
        <span data-testid="joins-badge" className="oz-badge">
          {joins}
        </span>
      )}
    </Link>
  );
}

/** the sessions key as an icon: the asks count is the badge (the app's, never a skin's) */
export function SessionsIcon({
  needs,
  href,
  testId,
  onClick,
}: {
  needs: number;
  href: string;
  testId: string;
  onClick?: () => void;
}) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className="oz-k sm oz-sessions-key"
      aria-label={needs > 0 ? `sessions, ${needs} ask for you` : 'sessions'}
      data-testid={testId}
    >
      <LineIcon name="list" size={14} />
      {needs > 0 && (
        <span className="oz-badge" data-testid="sessions-badge">
          {needs}
        </span>
      )}
    </Link>
  );
}

/** ⋮ (rev 2.9 B3): toggles the session bar. `on` while the bar is open. The bar itself is drawn by `HeadRows`, the header row's next sibling. */
export function MoreKey({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label="more keys"
      aria-expanded={open}
      aria-controls={SESSION_BAR_ID}
      data-testid="more-key"
      className={`oz-k sm ${open ? 'on' : ''}`}
      onClick={onToggle}
    >
      <LineIcon name="more" size={14} />
    </button>
  );
}

/** the transcript search, in the header row since addendum 22 C1: a toggle, `on` while the search box is up */
export function SearchKey({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label="search transcript"
      aria-pressed={open}
      data-testid="search-key"
      className={`oz-k sm ${open ? 'on' : ''}`}
      onClick={onToggle}
    >
      <LineIcon name="search" size={15} />
    </button>
  );
}

/** the ⋮ bar's id (the bar itself is drawn by HeadRows, components/app/head-edit.tsx) */
export const SESSION_BAR_ID = 'session-bar';
