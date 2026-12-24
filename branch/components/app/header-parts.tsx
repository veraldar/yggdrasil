'use client';

/** The header's own keys (addendum 15, rev 2.7), one drawing for MAIN, the session list and a session, in every UI set:
 *    RootsKey      the trunk drawing → the root list, first on the left
 *    SessionsIcon  the bulleted-list icon with the asks badge (MAIN only; the labelled pill is gone)
 *    MoreKey       ⋮ — the key; SessionBar is the bar it opens under the header (rev 2.9, addendum 17: icon keys, no text)
 *  The sets only restyle these (styles/brand.css, `html[data-ui]`); the structure is the same everywhere. */
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LineIcon } from '@/components/line-icon';
import { ROOTS_PATH } from '@/lib/home-path-of';
import { consumeOverlayMarker } from '@/lib/overlay-history';
import { useOverlayEntry } from '@/lib/use-overlay-entry';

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

/** ⋮ (rev 2.9 B3): toggles the session bar. `on` while the bar is open. The bar itself is `SessionBar`, the header row's next sibling. */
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

export const SESSION_BAR_ID = 'session-bar';

/** the four keys, in this order in every set (B1): what each opens is the page's (handlers), the look is the set's (brand.css `.oz-bar`) */
export function SessionBar({
  open,
  onClose,
  settingsHref,
  settingsLabel,
  headOpen,
  searchOpen,
  onDetails,
  onContext,
  onSearch,
}: {
  open: boolean;
  onClose: () => void;
  /** session settings; on MAIN the root's settings */
  settingsHref: string;
  settingsLabel: string;
  headOpen: boolean;
  searchOpen: boolean;
  onDetails: () => void;
  onContext: () => void;
  onSearch: () => void;
}) {
  const router = useRouter();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // the bar owns one history entry while it is up: the phone's back folds it and the page stays (ADDENDUM-16 c, B3)
  useOverlayEntry(open, onClose);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  if (!open) return null;
  // every key folds the bar and then does its own thing; icons only (no text node, no title: the name is the aria-label)
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <nav
      id={SESSION_BAR_ID}
      className="oz-bar"
      aria-label="session keys"
      data-testid="session-bar"
      data-skin-fade=""
    >
      <button
        type="button"
        aria-label={headOpen ? 'hide details' : 'show details'}
        aria-expanded={headOpen}
        data-testid="head-toggle"
        className={`oz-k sm ${headOpen ? 'on' : ''}`}
        onClick={act(onDetails)}
      >
        <LineIcon name="log" size={15} />
      </button>
      <button
        type="button"
        aria-label="what this session knows"
        data-testid="ctx-key"
        className="oz-k sm"
        onClick={act(onContext)}
      >
        <LineIcon name="context" size={15} />
      </button>
      <button
        type="button"
        aria-label="search transcript"
        aria-pressed={searchOpen}
        data-testid="search-key"
        className={`oz-k sm ${searchOpen ? 'on' : ''}`}
        onClick={act(onSearch)}
      >
        <LineIcon name="search" size={15} />
      </button>
      {/* it leaves the page: it takes the bar's entry over (replace), it does not stack on it */}
      <button
        type="button"
        aria-label={settingsLabel}
        data-testid="settings-key"
        className="oz-k sm"
        onClick={() => {
          consumeOverlayMarker();
          onClose();
          router.replace(settingsHref);
        }}
      >
        <LineIcon name="tune" size={15} />
      </button>
    </nav>
  );
}
