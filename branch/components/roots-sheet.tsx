'use client';

/** The roots sheet (E2 · the whole tree): every computer of the tree, this one first.
 *    list   one row per computer: name, home tag, state (on · last seen … · off),
 *           os, how many run, "not up to date" (it runs another build than home)
 *    tap    opens that computer's home screen: `/<name>` for the home root (omarchy →
 *           /omarchy), /roots/<id> for another
 *    page   it is the page `/roots/` (plain white, wears no root's theme); each row wears its
 *           own root's palette (the world picked for it, else the app's own) — no swatches
 *    why    a root that is over its limit or stopped answering says so by itself: a "why slow?" / "why stale?"
 *           pill on its tile, a tap shows the brain's one line under it; all well: nothing
 *    hold   (not home) → "Remove <name>?" · Remove / Keep
 *  Labels and state only (the owner's rule: no help text). */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { useRouter } from 'next/navigation';
import { LineIcon } from '@/components/line-icon';
import { MistSign } from '@/components/perms/incognito';
import { useUiSet, useWornSkin } from '@/components/skin/skin-provider';
import { TileFace, TileHost, type TileSkin } from '@/components/skin/tile-skin';
import { trunkHref, useBuildInfo, useTrunkMode } from '@/lib/auth-mode';
import { HOME_ROOT_KEY } from '@/lib/home-path';
import { countAsks } from '@/lib/needs-count';
import {
  type PendingJoin,
  TRUNK_ID,
  mayApprove,
  pendingFromTrunk,
  secondsLeft,
} from '@/lib/pending-joins';
import { rootHref } from '@/lib/root-names';
import type { RootWhy } from '@/lib/root-why';
import { readSkinChoice, skinDisplayName } from '@/lib/skin/choice';
import { currentSkinOff } from '@/lib/skin/flag';
import { clearListFromMain } from '@/lib/skin/nav';
import { cacheTreeThemes, chosenWorld, isWorld } from '@/lib/worlds';

/** a press this long on a row (not home) asks to remove it */
const HOLD_MS = 500;
export { HOME_ROOT_KEY };
const POLL_MS = 5000;

/** "skin <name>": the pack's display name (installed on the home brain), the id only while it is unknown here */
const skinWord = (v: unknown, installed: unknown): string => {
  const c = readSkinChoice(v);
  return c ? `skin ${skinDisplayName(c, installed)}` : '';
};

type Home = {
  name: string;
  os?: string | null;
  arch?: string | null;
  cpus?: number | null;
  mem_gb?: number | null;
  running?: number;
  theme?: string | null;
  /** how many times a world was picked for it (0: `theme` is the brain's unpicked default) */
  theme_rev?: number;
  main?: string | null;
  /** closed to every other root (lib/permissions): the tile says so; it is not switched here */
  incognito?: boolean;
  /** the skin this root wears (skins: `{id, sha256, look, theme}`); only its name is read here */
  skin?: unknown;
  why?: RootWhy | null;
};
type Root = {
  id: string;
  name: string;
  os?: string | null;
  arch?: string | null;
  cpus?: number | null;
  mem_gb?: number | null;
  reachable?: boolean;
  seen?: number | null;
  running?: number;
  theme?: string | null;
  theme_rev?: number;
  main?: string | null;
  main_proxy?: string | null;
  skin?: unknown;
  incognito?: boolean;
  /** it runs another build than home (an older brain too); null: never answered */
  behind?: boolean | null;
  why?: RootWhy | null;
};
export type Tree = { home: Home | null; roots: Root[]; joins?: PendingJoin[] };

type Row = Root & { home?: boolean };

const msOf = (t?: number | null) => (!t ? 0 : t < 1e12 ? t * 1000 : t);

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

const stateOf = (r: Row) =>
  r.reachable
    ? r.incognito
      ? 'incognito'
      : 'on'
    : r.seen
      ? `last seen ${ago(msOf(r.seen))}`
      : 'off';

const NO_SELECT = {
  userSelect: 'none',
  WebkitUserSelect: 'none',
  WebkitTouchCallout: 'none',
} as const;

/** a tile's state word (addendum 14, R): a root whose sessions ask the owner reads "asks N" (amber), else working / resting */
const runningWord = (r: Row, working: boolean, asks = 0) =>
  asks > 0 ? 'asks' : working ? 'working' : 'resting';
const tileState = (working: boolean, asks: number) =>
  asks > 0 ? 'asks' : working ? 'working' : 'resting';
const sub = (r: Row) =>
  [r.os, r.running ? `${r.running} running` : '', r.home ? 'home' : ''].filter(Boolean).join(' · ');

/** the flat square (rev 2.8): dot + state, the name and home tag, then os · running · the skin word (a root on a plain-set skin names it) */
function PlainTile({ r, on, installedSkins }: { r: Row; on: boolean; installedSkins: unknown }) {
  // skins off (?skin=off, the device key): today's row, no skin word
  const skinsOff = typeof window !== 'undefined' && currentSkinOff();
  return (
    <>
      <div className="oz-r1">
        {r.incognito ? (
          <MistSign />
        ) : (
          <span
            aria-hidden="true"
            data-testid="root-dot"
            style={{
              color: r.why?.kind === 'slow' ? '#d97706' : on ? 'var(--oz-success)' : 'var(--oz-dim)',
            }}
          >
            ●
          </span>
        )}
        <span
          className="oz-st"
          data-testid="root-state"
          style={{
            color: !on ? 'var(--oz-dim)' : r.incognito ? 'var(--oz-text)' : 'var(--oz-success)',
          }}
        >
          {stateOf(r)}
        </span>
      </div>
      <div className="oz-sq-mid">
        <span className="t oz-sq-name">{r.name || r.id}</span>
        {r.home && <span className="oz-subs">home</span>}
      </div>
      <div className="oz-r2">
        {[
          r.os,
          on && r.running ? `${r.running} running` : '',
          // a root that wears a skin whose set is plain still names it with one plain word
          skinsOff ? '' : skinWord(r.skin, installedSkins),
        ]
          .filter(Boolean)
          .join(' · ') || (r.behind ? '' : '\u00a0')}
        {r.behind && (
          <>
            {r.os || (on && r.running) ? ' · ' : ''}
            <span data-testid="root-behind" style={{ color: 'var(--oz-active)' }}>
              not up to date
            </span>
          </>
        )}
      </div>
    </>
  );
}

/** why this root is slow or stale: the pill on its tile (a sibling of the tile's button, so a tap never opens the
 *  root) and, once tapped, the brain's line under it. It is drawn only while the answer says so; no timer here. */
function WhyPill({ why }: { why: RootWhy }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="oz-why"
        data-testid="root-why"
        data-kind={why.kind}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>why {why.kind}?</span>
      </button>
      {open && (
        <p className="oz-why-line" data-testid="root-why-line">
          {why.line}
        </p>
      )}
    </>
  );
}

/** soft (addendum 14, P): a rounded square with the root's face (its `home` stage, 56 px), the name,
 *  one quiet line and the state as a word chip. The face is the skin's; if it fails the tile stays as it is. */
function SoftTile({
  r,
  tile,
  working,
  asks,
}: {
  r: Row;
  tile: TileSkin;
  working: boolean;
  asks: number;
}) {
  return (
    <>
      <span className="oz-tile-face" aria-hidden="true">
        <TileFace skin={tile} working={working} asks={asks} size={56} />
      </span>
      <span className="oz-tile-body">
        <span className="t oz-tile-name">{r.name || r.id}</span>
        <span className="oz-tile-sub">{sub(r)}</span>
        <span className="oz-chip" data-testid="root-state" data-s={runningWord(r, working, asks)}>
          {asks > 0 ? `asks ${asks}` : r.incognito ? 'incognito' : runningWord(r, working)}
        </span>
      </span>
      {r.incognito && (
        <span className="oz-tile-mist">
          <MistSign />
        </span>
      )}
    </>
  );
}

/** edge: a full-width dark bar with a cut corner, a 3 px state edge, the name in spaced caps and a big two-digit count. No image. */
function EdgeTile({ r, working, asks }: { r: Row; working: boolean; asks: number }) {
  return (
    <>
      <span className="oz-tile-body">
        <span className="t oz-tile-name">{r.name || r.id}</span>
        <span className="oz-tile-sub">{sub(r) || '\u00a0'}</span>
        <span
          className="oz-tile-state"
          data-testid="root-state"
          data-s={runningWord(r, working, asks)}
        >
          {asks > 0 ? `${asks} asks you` : r.incognito ? 'incognito' : working ? 'working' : 'quiet'}
        </span>
      </span>
      {r.incognito && (
        <span className="oz-tile-mist">
          <MistSign />
        </span>
      )}
      <span className="oz-tile-count">
        <b>{String(r.running ?? 0).padStart(2, '0')}</b>
        <i>running</i>
      </span>
    </>
  );
}

export function RootsSheet({
  onClose,
  onTree,
  page = false,
}: {
  onClose: () => void;
  /** the page `/roots/`, not an overlay: plain white, the close key leaves for home */
  page?: boolean;
  /** every fresh answer of GET /api/roots (the home list learns the home root's name + themes) */
  onTree?: (t: Tree) => void;
}) {
  const router = useRouter();
  const { theme: appTheme, resolvedTheme } = useTheme();
  const appWorld = [resolvedTheme, appTheme].find(isWorld) ?? 'aether';
  const [tree, setTree] = useState<Tree | null>(null);
  const [ask, setAsk] = useState<string | null>(null); // "Remove <name>?"
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [joins, setJoins] = useState<PendingJoin[]>([]);
  // trunk joins: may this device add them? (null: not known yet, so no buttons and no advice)
  const [mayAdd, setMayAdd] = useState<boolean | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [installedSkins, setInstalledSkins] = useState<unknown>(null); // GET /api/skins → names for the skin word
  const skinsAsked = useRef('');
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const held = useRef(false);
  const treeCb = useRef(onTree);
  treeCb.current = onTree;
  // v1: behind a trunk the pending roots and the remove go to the trunk (pendingFromTrunk above);
  // the trunk key (owner 12-12: from every computer) targets the trunk's own address when the door
  // knows it (BIFROST_TRUNK_URL via /api/build), else same-origin /trunk (trunk mode: the app is
  // served from the trunk itself). Without either, no key — devices/tailnet doors have no trunk.
  const trunk = useTrunkMode();
  // the set this page wears (the home root's skin, R): the page is white only while it wears none
  const skinsOff = typeof window !== 'undefined' && currentSkinOff();
  const pageUi = useUiSet();
  const pageSkin = useWornSkin();
  const dressed = !!pageSkin;
  const { trunkUrl } = useBuildInfo();
  const href = trunkHref(trunk, trunkUrl);
  const trunkRef = useRef(trunk);
  trunkRef.current = trunk;

  const loadTree = useCallback(async () => {
    try {
      const r = await fetch('/api/roots', {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return;
      const t = (await r.json()) as Tree;
      setTree(t);
      if (!trunkRef.current) setJoins(t.joins ?? []);
      cacheTreeThemes(t);
      treeCb.current?.(t);
      // a root wears a skin: ask the library for its name once per set of worn packs (the id would read "blob", not "Mochi")
      const worn = [t.home, ...(t.roots ?? [])]
        .map((x) => readSkinChoice((x as { skin?: unknown } | null | undefined)?.skin)?.sha256)
        .filter(Boolean)
        .sort()
        .join();
      if (worn && skinsAsked.current !== worn) {
        skinsAsked.current = worn;
        fetch('/api/skins', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
          .then((r) => r.json())
          .then((d: { skins?: unknown }) => setInstalledSkins(d.skins ?? null))
          .catch(() => {
            skinsAsked.current = '';
          });
      }
    } catch {
      /* transient — keep the last answer */
    }
  }, []);

  const loadPending = useCallback(async () => {
    try {
      const r = await fetch('/t/roots/pending', {
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) return;
      const waiting = pendingFromTrunk(await r.json());
      setJoins(waiting);
      if (!waiting.length) return;
      // asked again with each list: signing in as an admin, or losing the role, shows without a reload
      const me = await fetch('/t/me', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      const may = me.ok ? mayApprove(await me.json()) : null;
      if (may !== null) setMayAdd(may);
    } catch {
      /* transient — keep the last answer */
    }
  }, []);

  useEffect(() => {
    const load = () => {
      void loadTree();
      if (trunk) void loadPending();
    };
    load();
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [loadTree, loadPending, trunk]);

  // how many sessions ask the owner, per computer (the tree carries only how many run): read from each reachable computer's own
  // session list while a skinned tile is drawn (plain tiles do not show it). Kept on the device so a tile never starts at "0".
  const [asks, setAsks] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('oz-root-asks') || '{}') as Record<string, number>;
    } catch {
      return {};
    }
  });
  const asksFor = useMemo(() => {
    if (skinsOff || !tree) return '';
    const all = [tree.home, ...(tree.roots ?? [])];
    if (!all.some((x) => x && readSkinChoice((x as { skin?: unknown }).skin))) return '';
    return [tree.home?.name, ...(tree.roots ?? []).filter((x) => x.reachable).map((x) => x.id)]
      .filter(Boolean)
      .join('|');
  }, [tree, skinsOff]);
  // the kept counts are shown only while they are polled: with the flag off, or no skinned root, nothing reads "asks" (a stale
  // count from an earlier visit must not show, and flag off stays today's page)
  const asksOf = (r: { id: string; reachable?: boolean }) =>
    asksFor && r.reachable ? (asks[r.id] ?? 0) : 0;
  useEffect(() => {
    if (!asksFor) return;
    const ids = asksFor.split('|');
    const home = tree?.home?.name;
    let live = true;
    const load = async () => {
      const next: Record<string, number> = {};
      await Promise.all(
        ids.map(async (id) => {
          try {
            const isHome = id === home;
            const r = await fetch(
              isHome ? '/api/session' : `/api/roots/${encodeURIComponent(id)}/sessions`,
              {
                cache: 'no-store',
                signal: AbortSignal.timeout(10_000),
              }
            );
            if (!r.ok) return;
            const v = (await r.json()) as unknown;
            next[id] = countAsks(isHome ? v : (v as { sessions?: unknown })?.sessions);
          } catch {
            /* transient — keep the last answer */
          }
        })
      );
      if (!live) return;
      setAsks((old) => {
        const merged = { ...old, ...next };
        try {
          localStorage.setItem('oz-root-asks', JSON.stringify(merged));
        } catch {
          /* quota */
        }
        return JSON.stringify(merged) === JSON.stringify(old) ? old : merged;
      });
    };
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS * 2);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [asksFor, tree?.home?.name]);

  /** Approve or refuse a pending machine join in-app; on a tailnet origin without a paired
   *  device cookie, hand off to the join's paired public approve URL instead of failing dead. */
  const decideJoin = useCallback(
    async (j: PendingJoin, what: 'approve' | 'refuse') => {
      if (j.trunk && what === 'approve' && j.approve_url) {
        window.location.assign(j.approve_url); // the trunk's card: step-up, then Connect root
        return;
      }
      setBusy(true);
      setFailed('');
      if (j.trunk) {
        try {
          const r = await fetch(`/t/roots/enroll/${encodeURIComponent(j.req)}/refuse`, {
            method: 'POST',
          });
          if (!r.ok) setFailed(r.status === 403 ? 'the admin refuses roots' : 'refuse failed');
          else setJoins((js) => js.filter((x) => x.req !== j.req));
          void loadPending();
        } catch {
          setFailed('could not reach the trunk');
        } finally {
          setBusy(false);
        }
        return;
      }
      try {
        const r = await fetch(`/api/roots/join/${encodeURIComponent(j.req)}/${what}`, {
          method: 'POST',
        });
        const v = (await r.json().catch(() => ({}))) as { error?: string };
        if (r.status === 401 && j.approve_url) {
          try {
            if (new URL(j.approve_url).origin !== window.location.origin) {
              window.location.assign(j.approve_url);
              return;
            }
          } catch {
            /* fall through to error */
          }
        }
        if (!r.ok) {
          setFailed(v.error || `${what} failed`);
          if (r.status === 404 || r.status === 409 || r.status === 410) void loadTree();
        } else {
          setJoins((js) => {
            const next = js.filter((x) => x.req !== j.req);
            if (tree) treeCb.current?.({ ...tree, joins: next });
            return next;
          });
          void loadTree();
        }
      } catch {
        setFailed('could not reach the box');
      } finally {
        setBusy(false);
      }
    },
    [loadTree, loadPending, tree]
  );

  const hasJoins = joins.length > 0;
  useEffect(() => {
    if (!hasJoins) return;
    setNow(Date.now());
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(c);
  }, [hasJoins]);

  const rows: Row[] = [
    ...(tree?.home?.name
      ? [
          {
            id: tree.home.name,
            name: tree.home.name,
            os: tree.home.os,
            arch: tree.home.arch,
            cpus: tree.home.cpus,
            mem_gb: tree.home.mem_gb,
            reachable: true,
            running: tree.home.running,
            theme: tree.home.theme,
            theme_rev: tree.home.theme_rev,
            main: tree.home.main,
            incognito: tree.home.incognito,
            skin: tree.home.skin,
            why: tree.home.why,
            home: true,
          },
        ]
      : []),
    ...(tree?.roots ?? []),
  ];
  /** the row being removed, by its name (the id stays the key: names repeat, v1 ids are unreadable) */
  const askName = (ask && rows.find((x) => x.id === ask)?.name) || ask;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (ask) setAsk(null);
      else if (!page) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ask, onClose, page]);

  async function go(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailed('');
    try {
      await fn();
    } catch {
      setFailed('failed');
    } finally {
      setBusy(false);
    }
  }

  const remove = (id: string) =>
    go(async () => {
      const r = trunk
        ? await removeOnTrunk(id)
        : await fetch(`/api/roots/${encodeURIComponent(id)}/remove`, { method: 'POST' });
      if (!r.ok)
        return setFailed(
          'code' in r && r.code
            ? 'removing asks a 2FA code: use the trunk page'
            : r.status === 403
              ? 'the admin removes roots'
              : 'failed'
        );
      setAsk(null);
      setTree((t) => (t ? { ...t, roots: t.roots.filter((x) => x.id !== id) } : t));
      void loadTree();
    });

  /** v1: revoke the root on the trunk — by the row's id as GET /t/me/roots (C6) lists it; by name only
   *  when the id is not there and exactly one live root carries the name (thor-2 is named "thor"). */
  async function removeOnTrunk(
    id: string
  ): Promise<{ ok: boolean; status: number; code?: boolean }> {
    const m = await fetch('/t/me/roots', { cache: 'no-store' });
    if (!m.ok) return { ok: false, status: m.status };
    const list = (await m.json().catch(() => [])) as Array<{ id?: string; name?: string }>;
    const all = Array.isArray(list) ? list : [];
    // the row's id is the trunk id (an imported root keeps its v0 id); a row whose id the trunk does not
    // list (a hub roots.json id beside a trunk rt_ id) is matched by name only when one live root has it
    const name = rows.find((x) => x.id === id)?.name ?? id;
    const named = all.filter(
      (x) =>
        x?.name === name &&
        !(x as { revoked?: unknown }).revoked &&
        (x as { state?: unknown }).state !== 'revoked'
    );
    const hit = all.find((x) => x?.id === id) ?? (named.length === 1 ? named[0] : undefined);
    if (!hit?.id || !TRUNK_ID.test(hit.id)) return { ok: false, status: 404 };
    const r = await fetch(`/t/roots/${encodeURIComponent(hit.id)}`, { method: 'DELETE' });
    const why = r.ok ? null : ((await r.json().catch(() => null)) as { step_up?: unknown } | null);
    return { ok: r.ok, status: r.status, code: why?.step_up === true };
  }

  // ── press: tap opens the computer's page; hold (not home) asks to remove it ──
  function down(e: React.PointerEvent, r: Row) {
    held.current = false;
    if (!e.isPrimary || r.home) return;
    const x = e.clientX;
    const y = e.clientY;
    hold.current = {
      x,
      y,
      timer: setTimeout(() => {
        hold.current = null;
        held.current = true;
        navigator.vibrate?.(12);
        setAsk(r.id);
      }, HOLD_MS),
    };
  }
  function up() {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  }
  function move(e: React.PointerEvent) {
    const h = hold.current;
    if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > 10) up(); // a scroll, not a hold
  }

  const dim = { color: 'var(--oz-dim)' };
  const grey = (on?: boolean) => (on ? undefined : { opacity: 0.5 });

  return (
    <div
      className={`oz-film ctx-sheet ${page && !dressed ? 'oz-white' : ''}`}
      role={page ? 'main' : 'dialog'}
      aria-label="roots"
      data-testid="roots-sheet"
      data-page={page ? '' : undefined}
    >
      <header className="flex items-center gap-2 px-3 pt-[calc(10px+env(safe-area-inset-top))]">
        {/* the page has no back arrow (rev 2.8, owner 12-23: back is the phone's); only the overlay form keeps its close */}
        {!page && (
          <button
            type="button"
            className="oz-k sm"
            aria-label="close"
            data-testid="roots-close"
            onClick={onClose}
          >
            <LineIcon name="close" size={14} />
          </button>
        )}
        <h1 className="min-w-0 flex-1 truncate text-[13px] font-medium" data-testid="roots-title">
          roots
        </h1>
        {href && (
          <a
            href={href}
            className="oz-k sm"
            data-testid="trunk-link"
            aria-label="trunk · computers, devices, owner"
          >
            trunk
          </a>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {joins.length > 0 && (
          <div className="mb-3" data-testid="joins-list">
            <p className="px-1 pb-1 text-[10px]" style={dim}>
              wants to join
            </p>
            <ul className="flex flex-col gap-1">
              {joins.map((j) => {
                const left = secondsLeft(j, now);
                return (
                  <li
                    key={j.req}
                    className="oz-box p-2.5"
                    data-testid="join-row"
                    data-join={j.name}
                    data-req={j.req}
                  >
                    <div className="oz-r1">
                      <span aria-hidden="true" style={{ color: 'var(--oz-warn, #e6a23c)' }}>
                        ●
                      </span>
                      <span className="t">{j.name}</span>
                      <span
                        className="oz-st"
                        data-testid="join-left"
                        style={{ color: left === 0 ? 'var(--oz-danger)' : undefined }}
                      >
                        {left === null
                          ? ''
                          : left > 0
                            ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
                            : 'expired'}
                      </span>
                    </div>
                    <div className="oz-r2">
                      {[j.os, j.host, j.wg_fp ? `key ${j.wg_fp}` : ''].filter(Boolean).join(' · ')}
                    </div>
                    {j.model === 'home' && (
                      <div className="oz-r2" data-testid="join-model">
                        shares home model &amp; key
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1.5">
                      <span
                        className="font-mono text-[15px] tracking-[0.15em]"
                        data-testid="join-code"
                      >
                        {j.code}
                      </span>
                      {(!j.trunk || mayAdd) && (
                        <span className="flex gap-1.5">
                          <button
                            type="button"
                            className="oz-k"
                            disabled={busy}
                            data-testid="join-add"
                            onClick={() => decideJoin(j, 'approve')}
                          >
                            Add to my tree
                          </button>
                          <button
                            type="button"
                            className="oz-k red"
                            disabled={busy}
                            data-testid="join-refuse"
                            onClick={() => decideJoin(j, 'refuse')}
                          >
                            Refuse
                          </button>
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {mayAdd === false && joins.some((j) => j.trunk) && (
              <p className="px-1 pt-1.5 text-[11px]" style={dim} data-testid="join-needs-admin">
                Only an admin device can add or refuse a computer. To make this one an admin device,{' '}
                <a href="/account" className="underline">
                  sign out
                </a>{' '}
                and sign in with your password and 2FA, not a QR code.
              </p>
            )}
            {failed && (
              <p role="alert" className="px-1 pt-1.5 text-[11px] text-[var(--oz-danger)]">
                {failed}
              </p>
            )}
          </div>
        )}
        {pageUi !== 'plain' && (
          <p className="oz-roots-sub" data-testid="roots-sub">
            {rows.length} {rows.length === 1 ? 'root' : 'roots'}
            {rows.reduce((n, x) => n + asksOf(x), 0) > 0 && (
              <span className="oz-asks" data-testid="roots-asks">
                {` · ${rows.reduce((n, x) => n + asksOf(x), 0)} asks you`}
              </span>
            )}
          </p>
        )}
        <ul className="oz-tiles" data-testid="roots-list">
          {!tree && (
            <li className="oz-tiles-wait pt-6 text-center text-xs" style={dim}>
              …
            </li>
          )}
          {rows.map((r) => {
            const on = !!r.reachable;
            // a computer's own world only if one was picked for it; else (and always for
            // home, whose world IS the app's) the app's own
            const theme = r.home ? null : chosenWorld(r.theme, r.theme_rev);
            // the row's own palette: its picked world, else the app's own (home's IS the app's)
            const rowWorld = theme ?? appWorld;
            return (
              <li key={r.id} data-why={r.why?.kind}>
                <TileHost skin={on && !skinsOff ? r.skin : null} rootId={r.home ? null : r.id}>
                  {(tile) => {
                    // each tile wears ITS root's skin: its UI set and theme (addendum 14, R); an off root, a root with no skin
                    // (yggdrasil) and a pack that does not load are today's row
                    const set = tile ? tile.ui : 'plain';
                    const dressedTile = set !== 'plain';
                    const working = on && !!r.running;
                    return (
                      <button
                        type="button"
                        className="oz-row oz-sq"
                        data-testid="root-row"
                        data-root={r.id}
                        data-state={on ? 'on' : 'off'}
                        data-root-theme={theme ?? undefined}
                        data-theme={page && !dressedTile ? rowWorld : undefined}
                        data-tile-ui={dressedTile ? set : undefined}
                        data-tile-s={dressedTile ? tileState(working, asksOf(r)) : undefined}
                        data-asks={dressedTile && asksOf(r) > 0 ? asksOf(r) : undefined}
                        style={{
                          ...NO_SELECT,
                          ...(page && !dressedTile ? { color: 'var(--oz-text)' } : {}),
                          ...(dressedTile ? tile?.vars : {}),
                          ...grey(on),
                        }}
                        onPointerDown={(e) => down(e, r)}
                        onPointerUp={up}
                        onPointerCancel={up}
                        onPointerLeave={up}
                        onPointerMove={move}
                        onContextMenu={(e) => e.preventDefault()}
                        onClick={() => {
                          if (held.current) {
                            held.current = false;
                            return;
                          }
                          if (!page) onClose(); // the page's onClose would push home first: one forward step only
                          clearListFromMain();
                          // the one walk (addendum 14, Q): a root opens on its MAIN, whatever skin it wears, none included
                          if (r.home) router.push('/session/main');
                          else router.push(`${rootHref(r.id, rows)}?open=main`);
                        }}
                      >
                        {set === 'soft' && tile ? (
                          <SoftTile r={r} tile={tile} working={working} asks={asksOf(r)} />
                        ) : set === 'edge' ? (
                          <EdgeTile r={r} working={working} asks={asksOf(r)} />
                        ) : (
                          <PlainTile r={r} on={on} installedSkins={installedSkins} />
                        )}
                      </button>
                    );
                  }}
                </TileHost>
                {r.why && <WhyPill key={r.why.kind} why={r.why} />}
              </li>
            );
          })}
        </ul>
      </div>

      {ask && (
        <div
          className="oz-box mx-3 mb-[calc(10px+env(safe-area-inset-bottom))] p-3"
          role="alertdialog"
          aria-label={`Remove ${askName}?`}
          data-testid="root-confirm"
        >
          <p className="mb-2.5 truncate text-[13px]">Remove {askName}?</p>
          <div className="flex gap-1.5">
            <button
              type="button"
              className="oz-k red flex-1"
              disabled={busy}
              data-testid="root-remove"
              onClick={() => remove(ask)}
            >
              Remove
            </button>
            <button
              type="button"
              className="oz-k flex-1"
              data-testid="root-keep"
              onClick={() => setAsk(null)}
            >
              Keep
            </button>
          </div>
          {failed && (
            <p role="alert" className="pt-2 text-[11px] text-[var(--oz-danger)]">
              {failed}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
