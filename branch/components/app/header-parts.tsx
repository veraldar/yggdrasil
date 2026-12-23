'use client';

/** The header's own keys (addendum 15, rev 2.7), one drawing for MAIN, the session list and a session, in every UI set:
 *    RootsKey      the trunk drawing → the root list, first on the left
 *    BackKey       one level up (a link or a button)
 *    SessionsIcon  the bulleted-list icon with the asks badge (MAIN only; the labelled pill is gone)
 *    MoreMenu      ⋮ — a session's four keys behind one key, closed by default
 *  The sets only restyle these (styles/brand.css, `html[data-ui]`); the structure is the same everywhere. */
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { LineIcon, type LineIconName } from '@/components/line-icon';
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

export function BackKey({
  label,
  href,
  onBack,
  onTap,
  testId = 'back-key',
}: {
  /** where it goes, for the screen reader: "back to MAIN", "back to the session list" */
  label: string;
  href?: string;
  onBack?: () => void;
  /** a tap on the link form (it still navigates) */
  onTap?: () => void;
  testId?: string;
}) {
  const inner = <LineIcon name="back" size={14} />;
  return href ? (
    <Link
      href={href}
      aria-label={label}
      className="oz-k sm oz-backkey"
      data-testid={testId}
      onClick={onTap}
    >
      {inner}
    </Link>
  ) : (
    <button
      type="button"
      aria-label={label}
      className="oz-k sm oz-backkey"
      data-testid={testId}
      onClick={onBack}
    >
      {inner}
    </button>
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

export type MoreEntry = {
  id: string;
  testId: string;
  icon: LineIconName;
  label: string;
  sub?: string;
  /** a link (session settings) or an action */
  href?: string;
  onSelect?: () => void;
  /** a pressed look (details open, search open) */
  on?: boolean;
  /** `on` is an open / closed state of a region (aria-expanded, as the old key said), not a pressed look */
  expands?: boolean;
  ariaLabel?: string;
};

/** ⋮: closed by default; a tap on it again, a tap outside (the shade), Esc or a choice closes it. The entries keep their own testids. */
export function MoreMenu({
  open,
  onOpen,
  onClose,
  entries,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  entries: MoreEntry[];
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  return (
    <>
      <button
        type="button"
        aria-label="more — details, context, search, settings"
        aria-haspopup="true"
        aria-expanded={open}
        data-testid="more-key"
        className={`oz-k sm ${open ? 'on' : ''}`}
        onClick={() => (open ? onClose() : onOpen())}
      >
        <LineIcon name="more" size={14} />
      </button>
      {open && (
        <>
          <div className="oz-mshade" data-testid="more-shade" onClick={onClose} />
          <div className="oz-mn" data-testid="more-menu" role="group" aria-label="session menu">
            {entries.map((e) => {
              const body = (
                <>
                  <LineIcon name={e.icon} size={15} />
                  <span>
                    {e.label}
                    {e.sub && <small>{e.sub}</small>}
                  </span>
                </>
              );
              return e.href ? (
                <Link
                  key={e.id}
                  href={e.href}
                  aria-label={e.ariaLabel}
                  data-testid={e.testId}
                  className={e.on ? 'on' : ''}
                  onClick={onClose}
                >
                  {body}
                </Link>
              ) : (
                <button
                  key={e.id}
                  type="button"
                  aria-label={e.ariaLabel}
                  aria-pressed={e.on === undefined || e.expands ? undefined : e.on}
                  aria-expanded={e.on === undefined || !e.expands ? undefined : e.on}
                  data-testid={e.testId}
                  className={e.on ? 'on' : ''}
                  onClick={() => {
                    onClose();
                    e.onSelect?.();
                  }}
                >
                  {body}
                </button>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}
