'use client';

/** The home screen's own parts, one drawing for every computer (owner 11-24: "the button should
 *  be at the same place … I want the same layout"): `/` is the home screen of the tree, and
 *  `/roots/<name>` is the home screen of that computer — the same header and the same band,
 *  from here, so they cannot drift apart.
 *    HomeHead  the name (tap → its settings) · roots (a mark: a computer is not up to date) ·
 *              requests (home) · artifacts (unseen count) · refresh
 *    HomeBand  the tree as a quiet band; its chip counts the working and filters to them */
import Link from 'next/link';
import { RootsKey } from '@/components/app/header-parts';
import { LineIcon } from '@/components/line-icon';
import { BAND_VIEWBOX, YggTree } from '@/components/ygg';
import { ROOTS_PATH } from '@/lib/home-path-of';

/** The artifacts key (home header, MAIN's session header): the runestone and the unseen count */
export function ArtifactsKey({ href, unseen }: { href: string; unseen: number }) {
  return (
    <Link
      href={href}
      aria-label={`artifacts — ${unseen} unseen`}
      className={`oz-k sm ${unseen > 0 ? 'text-[var(--oz-text)]' : ''}`}
      data-testid="artifacts-key"
    >
      <LineIcon name="artifact" size={15} />
      {unseen > 0 && (
        <span data-testid="artifact-badge" className="oz-badge">
          {unseen}
        </span>
      )}
    </Link>
  );
}

export function HomeHead({
  title,
  settingsHref,
  artifactsHref,
  requestsHref,
  unseen,
  joins,
  behind = 0,
  loading,
  gone = false,
  onRefresh,
  newHead = false,
}: {
  /** what sits top left: the root's own display name — the home root's on the tree's home screen (never "BIFROST", owner 12-24 14:39), a computer's on its own */
  title: string;
  /** where the name leads: the home root's name → /settings, a computer's name → /roots/<it>/settings (rev 3.0: the title is a link again) */
  settingsHref: string;
  artifactsHref: string;
  /** the requests board (what you asked, and where it stands); only the tree's home shows its key */
  requestsHref?: string;
  /** artifacts not opened yet (the badge) */
  unseen: number;
  /** computers waiting to join (the badge on the roots key) */
  joins: number;
  /** computers that run another build than home (a square mark on the roots key) */
  behind?: number;
  loading: boolean;
  /** that computer is off: its name greys */
  gone?: boolean;
  onRefresh: () => void;
  /** rev 2.7 (addendum 15): roots first on the left and the roots key leaves the right group (no back key: back is the phone's, rev 2.8) */
  newHead?: boolean;
}) {
  return (
    <header className={`oz-head ${newHead ? 'oz-head2' : ''}`}>
      {newHead && (
        <div className="oz-hl">
          <RootsKey joins={joins} behind={behind} />
        </div>
      )}
      {/* the name alone, full caps, no sign before it — it is the way into settings (rev 3.0: as on tree-next) */}
      {/* placed and set as the name on MAIN and a session (session/[slug]/page.tsx, session-title): beside the roots key, same type
          (owner 12-25: "should have same css as main session page"); only the name is the link, not the space after it */}
      <div className="oz-slug min-w-0 flex-1 truncate text-[13px]">
        <Link
          href={settingsHref}
          className={`hover:opacity-80 ${gone ? 'oz-gone' : ''}`}
          aria-label={`${title} — settings`}
          data-testid="home-title"
        >
          <h1 className="inline uppercase">{title}</h1>
        </Link>
      </div>
      <div className="flex flex-none items-center gap-1.5">
        {/* a real link: a desktop browser can copy its address and open it in a new tab */}
        {!newHead && (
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
        )}
        {requestsHref && (
          <Link
            href={requestsHref}
            aria-label="requests"
            className="oz-k sm"
            data-testid="requests-key"
          >
            <LineIcon name="log" size={15} />
          </Link>
        )}
        <ArtifactsKey href={artifactsHref} unseen={unseen} />
        <button
          onClick={onRefresh}
          aria-label="refresh sessions"
          className={`oz-k sm ${loading ? 'ok' : ''}`}
          data-testid="refresh-key"
        >
          <LineIcon name="refresh" size={15} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
    </header>
  );
}

/** The tree, once, as a quiet band — one thought walks it at a time while something works; it
 *  falls still when nothing does. The chip in its corner taps to a working-only list, again to
 *  clear (11-23); with the filter on the band's square goes amber — a held state. */
export function HomeBand({
  name,
  working,
  walk,
  shared = false,
  only,
  onToggle,
  testId,
}: {
  /** whose band: "your box" on the tree's home screen, a computer's name on its own */
  name: string;
  working: number;
  /** a branch works: the crown walks */
  walk: boolean;
  /** the roots walk too (MAIN works): the band shares their clock */
  shared?: boolean;
  only: boolean;
  onToggle: () => void;
  testId?: string;
}) {
  return (
    <figure
      className={`oz-band oz-ygg -mx-3 mb-2.5 ${working ? 'live' : ''} ${walk ? 'walk' : ''}`}
      data-shared={shared ? '' : undefined}
      aria-label={working ? `${name} — ${working} working` : `${name} — nothing working`}
      data-testid={testId}
    >
      <YggTree viewBox={BAND_VIEWBOX} slice />
      <button
        type="button"
        onClick={() => working > 0 && onToggle()}
        aria-pressed={only}
        aria-label={
          working
            ? `${working} working — ${only ? 'show every session' : 'show only the working'}`
            : `${name} — nothing working`
        }
        data-testid="working-filter"
        className={`oz-cap ${only ? 'on' : ''}`}
      >
        <i />
        {working ? `${working} working` : 'all quiet'}
      </button>
    </figure>
  );
}

/** The session list's header in a skin's UI set (addendum 14, P; wireframes M3 / V3): the roots key, the root's name (a link to its
 *  settings, rev 3.0) with one quiet line, and the search, requests (home), artifacts and refresh keys. No back key or pill (rev 2.8, owner 12-23): back is the phone's. Plain keeps HomeHead. */
export function ListHead({
  ui,
  title,
  sub,
  settingsHref,
  artifactsHref,
  requestsHref,
  unseen,
  onRefresh,
  loading = false,
  joins = 0,
  behind = 0,
}: {
  ui: 'soft' | 'edge';
  joins?: number;
  behind?: number;
  title: string;
  sub: string;
  /** the name is a link (rev 3.0): home → /settings, a computer → /roots/<it>/settings */
  settingsHref: string;
  artifactsHref: string;
  /** the requests board; the tree's home only (as HomeHead) */
  requestsHref?: string;
  unseen: number;
  onRefresh: () => void;
  loading?: boolean;
}) {
  return (
    <header className="oz-head oz-head2 oz-listhead" data-testid="list-head" data-ui-head={ui}>
      <div className="oz-hl">
        <RootsKey joins={joins} behind={behind} />
      </div>
      <Link
        href={settingsHref}
        className="oz-listtitle"
        aria-label={`${title} — settings`}
        data-testid="home-title"
      >
        {/* a root's name: caps in every set (addendum 22 C2), by CSS alone */}
        <h1 className="t uppercase">{title}</h1>
        <span className="sub" data-testid="list-sub">
          {sub}
        </span>
      </Link>
      <div className="flex flex-none items-center gap-1.5">
        {requestsHref && (
          <Link
            href={requestsHref}
            aria-label="requests"
            className="oz-k sm"
            data-testid="requests-key"
          >
            <LineIcon name="log" size={15} />
          </Link>
        )}
        <ArtifactsKey href={artifactsHref} unseen={unseen} />
        <button
          type="button"
          onClick={onRefresh}
          aria-label="refresh sessions"
          className={`oz-k sm ${loading ? 'ok' : ''}`}
          data-testid="refresh-key"
        >
          <LineIcon name="refresh" size={15} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
    </header>
  );
}

/** "5 sessions · 1 asks you": the quiet line under a list's title (soft / edge) */
export const listSub = (n: number, asks: number): string =>
  `${n} ${n === 1 ? 'session' : 'sessions'}${asks > 0 ? ` · ${asks} asks you` : ''}`;
