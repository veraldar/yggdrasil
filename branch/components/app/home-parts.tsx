'use client';

/** The home screen's own parts, one drawing for every computer (owner 11-24: "the button should
 *  be at the same place … I want the same layout"): `/` is the home screen of the tree, and
 *  `/roots/<name>` is the home screen of that computer — the same header and the same band,
 *  from here, so they cannot drift apart.
 *    HomeHead  the name (tap → its settings) · roots (a mark: a computer is not up to date) ·
 *              requests (home) · artifacts (unseen count) · refresh
 *    HomeBand  the tree as a quiet band; its chip counts the working and filters to them */
import Link from 'next/link';
import { HeadRows, type KeyDraw } from '@/components/app/head-edit';
import { RootsKey } from '@/components/app/header-parts';
import { IncognitoKey, IncognitoMark } from '@/components/perms/incognito';
import { LineIcon } from '@/components/line-icon';
import { BAND_VIEWBOX, YggTree } from '@/components/ygg';
import { ROOTS_PATH } from '@/lib/home-path-of';
import type { KeyId } from '@/lib/skin/header-layout';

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

/** slice H: the keys a list header can draw, by id (what each does is what it always did; where each sits is the header layout's).
 *  `requests` only where the page has the board (the tree's home); `sessions`, `search`, `log` and `context` belong to a session and are not here. */
function listKeyDraws({
  joins,
  behind,
  requestsHref,
  artifactsHref,
  unseen,
  loading,
  onRefresh,
  typed,
  root,
  label,
}: {
  /** the root this list is of ('' = not known yet) */
  root: string;
  label: string;
  joins: number;
  behind: number;
  requestsHref?: string;
  artifactsHref: string;
  unseen: number;
  loading: boolean;
  onRefresh: () => void;
  typed: boolean;
}): Partial<Record<KeyId, KeyDraw>> {
  return {
    // not in a list's default header: the owner may add it from the tray (slice H)
    ...(root ? { incognito: () => <IncognitoKey root={root} label={label} /> } : {}),
    roots: () => <RootsKey joins={joins} behind={behind} />,
    ...(requestsHref
      ? {
          requests: () => (
            <Link
              href={requestsHref}
              aria-label="requests"
              className="oz-k sm"
              data-testid="requests-key"
            >
              <LineIcon name="log" size={15} />
            </Link>
          ),
        }
      : {}),
    artifacts: () => <ArtifactsKey href={artifactsHref} unseen={unseen} />,
    refresh: () => (
      <button
        type={typed ? 'button' : undefined}
        onClick={onRefresh}
        aria-label="refresh sessions"
        className={`oz-k sm ${loading ? 'ok' : ''}`}
        data-testid="refresh-key"
      >
        <LineIcon name="refresh" size={15} className={loading ? 'animate-spin' : ''} />
      </button>
    ),
  };
}

/** A list's name in its header, in every UI set: placed and set as the name on MAIN and a session (session/[slug]/page.tsx,
 *  session-title) — beside the roots key, same type (owner 12-25: "should have same css as main session page"). Full caps, no sign
 *  before it; only the name is the link (into settings), not the space after it. */
function HeadName({
  title,
  href,
  gone = false,
  root = '',
}: {
  title: string;
  href: string;
  gone?: boolean;
  root?: string;
}) {
  return (
    <div className="oz-slug min-w-0 flex-1 truncate text-[13px]">
      {root && <IncognitoMark root={root} label={title} />}
      <Link
        href={href}
        className={`hover:opacity-80 ${gone ? 'oz-gone' : ''}`}
        aria-label={`${title} — settings`}
        data-testid="home-title"
      >
        <h1 className="inline uppercase">{title}</h1>
      </Link>
    </div>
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
  appsRoot,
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
  /** the root this list is of, for its apps' keys */
  appsRoot?: string;
}) {
  const keys = listKeyDraws({
    joins,
    behind,
    requestsHref,
    artifactsHref,
    unseen,
    loading,
    onRefresh,
    typed: false,
    root: appsRoot ?? '',
    label: title,
  });
  if (newHead)
    return (
      <HeadRows
        kind="list"
        keys={keys}
        headerClass="oz-head oz-head2"
        rightClass="flex flex-none items-center gap-1.5"
        barLabel="list keys"
        appsRoot={appsRoot}
        appsLabel={title}
        title={<HeadName title={title} href={settingsHref} gone={gone} root={appsRoot} />}
      />
    );
  return (
    <header className={`oz-head ${newHead ? 'oz-head2' : ''}`}>
      {newHead && (
        <div className="oz-hl">
          <RootsKey joins={joins} behind={behind} />
        </div>
      )}
      <HeadName title={title} href={settingsHref} gone={gone} root={appsRoot} />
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
  working,
  asks,
  settingsHref,
  artifactsHref,
  requestsHref,
  unseen,
  onRefresh,
  loading = false,
  joins = 0,
  behind = 0,
  appsRoot,
}: {
  ui: 'soft' | 'edge';
  appsRoot?: string;
  /** sessions working now (the same busy state the rows show): the band's motif */
  working: number;
  /** sessions that ask the owner: a steady dot in the band */
  asks: number;
  joins?: number;
  behind?: number;
  title: string;
  /** the counts line ("N sessions · M asks you"): in the band under the header (slice H, B1), no longer in the header */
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
    <>
      <HeadRows
        kind="list"
        keys={listKeyDraws({
          joins,
          behind,
          requestsHref,
          artifactsHref,
          unseen,
          loading,
          onRefresh,
          typed: true,
          root: appsRoot ?? '',
          label: title,
        })}
        headerClass="oz-head oz-head2 oz-listhead"
        headerProps={{ 'data-testid': 'list-head', 'data-ui-head': ui }}
        rightClass="oz-hk"
        barLabel="list keys"
        appsRoot={appsRoot}
        appsLabel={title}
        title={<HeadName title={title} href={settingsHref} root={appsRoot} />}
      />
      <ListBand ui={ui} working={working} asks={asks} sub={sub} />
    </>
  );
}

/** Slice H, B1–B4: the counts line and a skin motif for the sessions working now, in a band right under the header (and row 2, when
 *  there is one). soft: beads that bob out of phase; edge: thin bars with a slow sweep; one per working session (at most 5, then "+N"),
 *  one still bead / bar when nothing works. Drawn from the theme's tokens, CSS animation only (brand.css `.oz-listband`), not editable. */
export function ListBand({
  ui,
  working,
  asks,
  sub,
}: {
  ui: 'soft' | 'edge';
  working: number;
  asks: number;
  sub: string;
}) {
  const shown = Math.min(working, 5);
  const more = working - shown;
  return (
    <div
      className="oz-listband"
      data-testid="list-band"
      data-ui-band={ui}
      data-working={working}
      aria-label={working > 0 ? `${working} working` : 'nothing working'}
    >
      <span className="oz-lb-motif" data-testid="band-motif" aria-hidden="true">
        {Array.from({ length: Math.max(shown, 1) }, (_, i) => (
          <i
            key={i}
            style={{ '--i': i } as React.CSSProperties}
            data-still={working === 0 ? '' : undefined}
            data-testid="band-unit"
          />
        ))}
      </span>
      {more > 0 && (
        <span className="oz-lb-more" data-testid="band-more">
          +{more}
        </span>
      )}
      <span className="oz-lb-sub" data-testid="list-sub">
        {sub}
      </span>
      {asks > 0 && <i className="oz-lb-ask" data-testid="band-ask" aria-hidden="true" />}
    </div>
  );
}

/** "5 sessions · 1 asks you": the quiet line under a list's title (soft / edge) */
export const listSub = (n: number, asks: number): string =>
  `${n} ${n === 1 ? 'session' : 'sessions'}${asks > 0 ? ` · ${asks} asks you` : ''}`;
