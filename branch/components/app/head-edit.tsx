'use client';

/** Slice H — the editable header. One component draws the header row, the ⋮ bar and (while editing) the tray, for the
 *  session list (home and a root's) and for a session (MAIN and the others), in every UI set. The pages hand it their keys;
 *  `lib/skin/header-layout.ts` decides which key sits where.
 *
 *  Edit mode exists whenever the device has not turned skins off. A long press (≥ 500 ms, held within 8 px) on a key enters it.
 *  Until it fires, this adds NO element, NO attribute and NO style: the handlers are React props and the layout reads storage
 *  after mount — the header's HTML is the same as before slice H. In edit mode every removable key wears an × badge, each row ends
 *  in a dashed "+", ✓ stands where ⋮ was, keys do not navigate, a key drags within or between the rows, and "+" opens a tray of
 *  the keys that are not shown. ✓, the phone's back and a tap outside the header, bar and tray leave edit mode; the layout is
 *  saved on this device at every change (`ygg.hdr.<skin>.<kind>`). */
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MoreKey, SESSION_BAR_ID } from '@/components/app/header-parts';
import { AppHost } from '@/components/apps/app-host';
import { AppIcon } from '@/components/apps/app-icon';
import { LineIcon, type LineIconName } from '@/components/line-icon';
import { useSkinSettled, useWornSkin } from '@/components/skin/skin-provider';
import { currentSkinOff } from '@/lib/skin/flag';
import { paintedSkin, unmarkHeader } from '@/lib/skin/paint';
import {
  type HeadKeyId,
  type HeadKind,
  KEY_LABEL,
  type KeyId,
  type Layout,
  addKey,
  defaultLayout,
  dropIndex,
  isModKey,
  maxOf,
  modKey,
  moveKey,
  parseLayout,
  removeKey,
  sameLayout,
  serializeLayout,
  shown,
  showsMore,
  storeKey,
  trayKeys,
  withApps,
  withLate,
} from '@/lib/skin/header-layout';
import type { RootApp } from '@/lib/mods';
import { useRootApps } from '@/lib/mods-client';
import { closeApp, openApp, useOpenApp } from '@/lib/mods-open';
import { useOverlayEntry } from '@/lib/use-overlay-entry';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** where a key is drawn: the header row, or the ⋮ bar (a key in the bar folds it before it acts) */
export type KeyWhere = 'head' | 'bar';
export type KeyDraw = (where: KeyWhere, close: () => void) => ReactNode;

const HOLD_MS = 500;
const HOLD_SLOP = 8;
const DRAG_SLOP = 6;
const SHAKE_MS = 450;

const TRAY_ICON: Record<KeyId, LineIconName> = {
  roots: 'roots',
  artifacts: 'artifact',
  sessions: 'list',
  requests: 'log',
  refresh: 'refresh',
  search: 'search',
  log: 'log',
  context: 'context',
  incognito: 'mist',
};

/** the layout of one header: stored per skin and kind on this device; the default until storage has been read (so the first paint is today's) */
function useStoredLayout(kind: HeadKind, enabled: boolean) {
  const worn = useWornSkin();
  const settled = useSkinSettled();
  // before the roots tree has answered, the skin this scope wore last (kept with its paint) keys the layout, so the first paint is the right one
  const [guess, setGuess] = useState<string | null>(null);
  useIsoLayoutEffect(() => setGuess(paintedSkin()), []);
  const skinId = worn?.id ?? (settled ? 'none' : (guess ?? 'none'));
  const base = useMemo(() => defaultLayout(kind), [kind]);
  const [layout, setLayout] = useState<Layout>(base);
  useIsoLayoutEffect(() => {
    if (!enabled) {
      setLayout(base);
      return;
    }
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(storeKey(skinId, kind));
    } catch {
      /* private mode */
    }
    const next = parseLayout(raw, base);
    setLayout((cur) =>
      sameLayout(cur, next) && JSON.stringify(cur) === JSON.stringify(next) ? cur : next
    );
    // in the same pre-paint pass as the layout: the next frame has the keys in their places
    unmarkHeader();
  }, [enabled, skinId, kind, base]);
  const commit = useCallback(
    (next: Layout) => {
      setLayout(next);
      try {
        if (sameLayout(next, base) && JSON.stringify(next) === serializeLayout(base))
          localStorage.removeItem(storeKey(skinId, kind));
        else localStorage.setItem(storeKey(skinId, kind), serializeLayout(next));
      } catch {
        /* private mode: the layout holds for this page only */
      }
    },
    [base, skinId, kind]
  );
  const reset = useCallback(() => {
    try {
      localStorage.removeItem(storeKey(skinId, kind));
    } catch {
      /* ignore */
    }
    setLayout(base);
  }, [base, skinId, kind]);
  return { layout, commit, reset, base };
}

/** `still`: over its own place, where the key's empty old place IS the gap */
type Drag = { id: HeadKeyId; dx: number; dy: number; row: 1 | 2; at: number; ok: boolean; still: boolean };
/** what a drag keeps from its first move, before the drop slot has moved anything: the dragged wrapper, its place and size,
 *  the row and index it came from, and the centres of the other keys of each row */
type Grip = {
  el: HTMLElement;
  left: number;
  top: number;
  w: number;
  home: 1 | 2;
  own: number;
  rows: Record<1 | 2, { x: number; y: number }[]>;
};

export function HeadRows({
  kind,
  keys,
  headerClass,
  headerProps,
  leftClass = 'oz-hl',
  rightClass,
  barLabel,
  title,
  mid,
  extra,
  appsRoot = '',
  appsLabel,
}: {
  kind: HeadKind;
  /** the keys this page has: a missing id does not apply here (skipped, never deleted from storage) */
  keys: Partial<Record<KeyId, KeyDraw>>;
  headerClass: string;
  headerProps?: Record<string, string | undefined>;
  leftClass?: string;
  rightClass: string;
  /** the bar's aria-label ("session keys" on a session) */
  barLabel: string;
  /** the fixed title: draggable never, no ×, keeps its place and link */
  title: ReactNode;
  /** what sits between the title and the right group (the figure, the test-room chip) */
  mid?: ReactNode;
  /** the page's own control at the end of the ⋮ bar, not one of the keys that can be arranged (hands-free: classic | new) */
  extra?: ReactNode;
  /** the root this page belongs to: the apps on for it are keys too (`mod:<id>`), and their page opens under the header.
   *  '' = not known yet */
  appsRoot?: string;
  /** that root's name, for the words (its id is what the brain is asked by) */
  appsLabel?: string;
}) {
  // the device's off switch: unknown until the client has looked, so the server HTML and the first paint carry no edit handler
  const [on, setOn] = useState(false);
  useIsoLayoutEffect(() => {
    const off = currentSkinOff();
    setOn(!off);
    if (off) unmarkHeader(); // the script marked nothing for such a device; should they ever disagree, the keys show
  }, []);
  const { layout: stored, commit, reset, base } = useStoredLayout(kind, on);
  // the apps on for this root (none = nothing here differs from a page without apps)
  const { apps, loaded: appsLoaded } = useRootApps(on ? appsRoot : '');
  const appOf = useMemo(() => new Map<string, RootApp>(apps.map((a) => [modKey(a.id), a])), [apps]);
  const avail = useMemo(
    () => new Set<string>([...Object.keys(keys).filter((k) => keys[k as KeyId]), ...appOf.keys()]),
    [keys, appOf]
  );
  // turned on = in the header: an app no row names yet stands at the end of the ⋮ bar
  const layout = useMemo(() => withApps(withLate(stored, base, avail), avail), [stored, base, avail]);
  const openState = useOpenApp();
  const openOne = openState && openState.root === appsRoot ? (appOf.get(modKey(openState.id)) ?? null) : null;
  // turned off under the page, or the page left: the app closes
  useEffect(() => {
    if (openState && openState.root === appsRoot && appsLoaded && !appOf.has(modKey(openState.id))) closeApp();
  }, [openState, appsRoot, appsLoaded, appOf]);
  useEffect(() => () => closeApp(), []);
  const s = shown(layout, avail);
  const more = showsMore(s) || !!extra;

  const [editing, setEditing] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [tray, setTray] = useState<null | 1 | 2>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [shake, setShake] = useState<0 | 1 | 2>(0);
  const edit = editing && on;
  const barOpen = !edit && moreOpen && more;
  const closeBar = useCallback(() => setMoreOpen(false), []);
  const leave = useCallback(() => {
    setEditing(false);
    setTray(null);
    setDrag(null);
  }, []);

  const headRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);

  // history: the bar, edit mode and its tray each take one entry while up — the phone's back closes the top one (ADDENDUM-16 c)
  useOverlayEntry(barOpen, closeBar);
  useOverlayEntry(edit, leave);
  useOverlayEntry(edit && tray != null, () => setTray(null));
  useEffect(() => {
    if (!barOpen) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [barOpen]);
  // the bar was closed by the layout (row 2 emptied)
  useEffect(() => {
    if (!more) setMoreOpen(false);
  }, [more]);

  // ── the long press ──
  const hold = useRef<{
    x: number;
    y: number;
    t: ReturnType<typeof setTimeout>;
    id: number;
    /** when the finger went down (the event's own time) */
    at: number;
  } | null>(null);
  const fired = useRef(false);
  const firedT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelHold = () => {
    if (hold.current) clearTimeout(hold.current.t);
    hold.current = null;
  };
  useEffect(
    () => () => {
      cancelHold();
      clearTimeout(firedT.current);
    },
    []
  );
  /** the press has been held: edit mode (the release that follows is not a tap) */
  const fire = () => {
    closeApp();
    cancelHold();
    fired.current = true;
    clearTimeout(firedT.current);
    firedT.current = setTimeout(() => (fired.current = false), 900);
    setMoreOpen(false);
    setEditing(true);
  };
  const holdProps = on
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if (edit) return;
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          if (!(e.target as Element).closest('.oz-k')) return;
          cancelHold();
          const x = e.clientX;
          const y = e.clientY;
          hold.current = {
            x,
            y,
            id: e.pointerId,
            at: e.timeStamp,
            t: setTimeout(fire, HOLD_MS),
          };
        },
        onPointerMove: (e: React.PointerEvent) => {
          const h = hold.current;
          if (h && h.id === e.pointerId && Math.hypot(e.clientX - h.x, e.clientY - h.y) > HOLD_SLOP)
            cancelHold();
        },
        // a page that was busy when the finger went down starts its timer late: how long it was held is the events' to say,
        // or a long press would count as a tap and open the key's page
        onPointerUp: (e: React.PointerEvent) => {
          const h = hold.current;
          if (h && h.id === e.pointerId && e.timeStamp - h.at >= HOLD_MS) fire();
          else cancelHold();
        },
        onPointerCancel: () => cancelHold(),
        // the release after a fired hold is not a tap; in edit mode keys never navigate
        onClickCapture: (e: React.MouseEvent) => {
          const t = e.target as Element;
          if (fired.current && t.closest('.oz-k')) {
            fired.current = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (edit && t.closest('.oz-hkw') && !t.closest('.oz-hx')) {
            e.preventDefault();
            e.stopPropagation();
          }
        },
        // the phone's long-press menu (a link's "open in a new tab…") must not open over the press
        onContextMenu: (e: React.MouseEvent) => {
          if (!(e.target as Element).closest('.oz-k, .oz-hkw')) return;
          // some phones raise the menu at about the time the hold ends: that is the hold
          if (hold.current) fire();
          if (hold.current === null && (fired.current || edit)) e.preventDefault();
        },
      }
    : {};

  // a tap outside the header, the bar and the tray leaves edit mode (and is not a tap on whatever is there)
  useEffect(() => {
    if (!edit) return;
    const down = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-hzone]')) return;
      leave();
      const swallow = (c: Event) => {
        c.preventDefault();
        c.stopPropagation();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(
        () =>
          window.removeEventListener('click', swallow, { capture: true } as EventListenerOptions),
        600
      );
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [edit, leave]);

  const shakeRow = (row: 1 | 2) => {
    setShake(row);
    setTimeout(() => setShake(0), SHAKE_MS);
  };

  // ── arranging ──
  const dragRef = useRef<{
    id: HeadKeyId;
    pid: number;
    x0: number;
    y0: number;
    grip: Grip | null;
  } | null>(null);
  const gripOf = (el: HTMLElement, id: HeadKeyId): Grip => {
    const centres = (row: HTMLElement | null) =>
      [...(row?.querySelectorAll<HTMLElement>('.oz-hkw') ?? [])]
        .filter((w) => w.dataset.hkey !== id)
        .map((w) => {
          const r = w.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
    const home = barRef.current?.contains(el) ? 2 : 1;
    const rows = { 1: centres(headRef.current), 2: centres(barRef.current) };
    const r = el.getBoundingClientRect();
    return {
      el,
      left: el.offsetLeft,
      top: el.offsetTop,
      w: el.offsetWidth,
      home,
      own: dropIndex(rows[home], r.left + r.width / 2, r.top + r.height / 2),
      rows,
    };
  };
  /** where the pointer is over: the row, and how many of that row's other keys come before it */
  const hit = (x: number, y: number, grip: Grip): { row: 1 | 2; at: number } => {
    const bar = barRef.current?.getBoundingClientRect();
    const row: 1 | 2 = bar && y >= bar.top ? 2 : 1;
    return { row, at: dropIndex(grip.rows[row], x, y) };
  };
  // the dragged key stays under the finger while the slot moves it about in the row; `--hx/--hy` carry the shift back to its old place,
  // where the empty (dotted) box stays until the drop (frame YE2)
  useLayoutEffect(() => {
    const grip = dragRef.current?.grip;
    if (!drag || !grip) return;
    const x = drag.dx - (grip.el.offsetLeft - grip.left);
    const y = drag.dy - (grip.el.offsetTop - grip.top);
    grip.el.style.transform = `translate(${x}px, ${y}px)`;
    grip.el.style.setProperty('--hx', `${-x}px`);
    grip.el.style.setProperty('--hy', `${-y}px`);
    return () => {
      grip.el.style.transform = '';
      grip.el.style.removeProperty('--hx');
      grip.el.style.removeProperty('--hy');
    };
  }, [drag]);
  const wrapProps = (id: HeadKeyId) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if ((e.target as Element).closest('.oz-hx')) return;
      dragRef.current = { id, pid: e.pointerId, x0: e.clientX, y0: e.clientY, grip: null };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* a synthetic pointer */
      }
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const d = dragRef.current;
      if (!d || d.pid !== e.pointerId) return;
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      if (!d.grip && Math.hypot(dx, dy) < DRAG_SLOP) return;
      d.grip ??= gripOf(e.currentTarget, id);
      const { row, at } = hit(e.clientX, e.clientY, d.grip);
      const still = row === d.grip.home && at === d.grip.own;
      setDrag({ id, dx, dy, row, at, ok: moveKey(layout, avail, id, row, at).ok, still });
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      const d = dragRef.current;
      if (!d || d.pid !== e.pointerId) return;
      dragRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      setDrag(null);
      if (!d.grip) return;
      const { row, at } = hit(e.clientX, e.clientY, d.grip);
      const c = moveKey(layout, avail, id, row, at);
      if (c.ok) commit(c.layout);
      else shakeRow(row);
    },
    onPointerCancel: () => {
      dragRef.current = null;
      setDrag(null);
    },
  });

  const nameOf = (id: HeadKeyId) => (isModKey(id) ? `${appOf.get(id)?.name ?? id.slice(4)} · app` : KEY_LABEL[id]);
  const drawKey = (id: HeadKeyId, where: KeyWhere): ReactNode => {
    if (!isModKey(id)) return keys[id]?.(where, closeBar) ?? null;
    const app = appOf.get(id);
    if (!app) return null;
    // its key is lit while its page is open, and the bar stays (D7); a second tap closes the page
    const lit = openOne?.id === app.id;
    return (
      <button
        type="button"
        className={`oz-k sm oz-app-key ${lit ? 'on' : ''}`}
        aria-label={nameOf(id)}
        aria-pressed={lit}
        data-testid={`app-key-${app.id}`}
        onClick={() => (lit ? closeApp() : openApp(appsRoot, app.id, app.sites.length > 0))}
      >
        <AppIcon src={app.icon} />
      </button>
    );
  };
  /** a key that acts on the page under an open app puts the app away first */
  const pageKey = (e: React.MouseEvent) => {
    const k = (e.target as Element).closest('.oz-k');
    if (k && !edit && openOne && k.tagName !== 'A' && !k.matches('.oz-app-key, [data-testid="more-key"]')) closeApp();
  };
  const appProps = openOne ? { onClick: pageKey } : {};
  /** edit mode: a key in its wrapper (× badge, drag). `order` is its place in the row's flex container, so the drop slot can sit anywhere
   *  without a DOM node being moved — a captured pointer is lost when its node is re-inserted. */
  const wrapped = (id: HeadKeyId, where: KeyWhere, order: number): ReactNode => {
    const dragging = drag?.id === id;
    return (
      <span
        key={id}
        className="oz-hkw"
        data-hkey={id}
        data-dragging={dragging ? '' : undefined}
        style={{ order }}
        {...wrapProps(id)}
      >
        {drawKey(id, where)}
        <button
          type="button"
          className="oz-hx"
          aria-label={`remove ${nameOf(id)}`}
          data-testid={`hx-${id}`}
          onClick={() => {
            const c = removeKey(layout, id, avail);
            if (c.ok) commit(c.layout);
          }}
        >
          ×
        </button>
      </span>
    );
  };
  /** the key the dragged one would land before: the `at`-th key of the row but the dragged one (null: at the end) */
  const dropBefore = (all: HeadKeyId[]): HeadKeyId | null => {
    if (!drag) return null;
    let n = 0;
    for (const id of all) {
      if (id === drag.id) continue;
      if (n === drag.at) return id;
      n++;
    }
    return null;
  };
  /** one flex container's keys (`ids`, of the row's `all`): drawn as today outside edit mode; in edit mode wrapped, with the live drop slot
   *  as the container's LAST child placed by `order` (`last`: this container is where an end-of-row drop shows) */
  const part = (ids: HeadKeyId[], all: HeadKeyId[], row: 1 | 2, where: KeyWhere, last: boolean): ReactNode[] => {
    if (!edit) return ids.map((id) => <KeyFrag key={id}>{drawKey(id, where)}</KeyFrag>);
    const out: ReactNode[] = ids.map((id, i) => wrapped(id, where, 2 * i));
    // addendum 22 C7: a drop the row refuses (full) opens no gap; the key goes back to where it came from
    if (drag && drag.ok && !drag.still && drag.row === row) {
      const before = dropBefore(all);
      const at = before ? ids.indexOf(before) : -1;
      const slot = (order: number) => (
        <span
          key="slot"
          className="oz-hslot"
          data-testid="hslot"
          style={{ order, width: dragRef.current?.grip?.w }}
          aria-hidden="true"
        />
      );
      if (at >= 0) out.push(slot(2 * at - 1));
      else if (!before && last) out.push(slot(2 * ids.length + 1));
    }
    return out;
  };
  const plusFor = (row: 1 | 2) => {
    const count = (row === 1 ? s.row1 : s.row2).length;
    if (count >= maxOf(row)) return null;
    return (
      <button
        key="plus"
        type="button"
        className="oz-hplus"
        style={{ order: 1000 }}
        aria-label={`add a key to row ${row}`}
        data-testid={`hplus-${row}`}
        onClick={() => setTray(row)}
      >
        <LineIcon name="plus" size={13} />
      </button>
    );
  };

  // the title sits after the row's first place, as the roots key has it today
  const left = part(s.row1.slice(0, 1), s.row1, 1, 'head', false);
  const rightItems = part(s.row1.slice(1), s.row1, 1, 'head', true);
  const barShown = edit || barOpen;
  const barItems = part(s.row2, s.row2, 2, 'bar', true);
  const tk = tray ? trayKeys(layout, avail) : [];

  return (
    <>
      <header
        ref={headRef}
        className={[headerClass, edit && shake === 1 && 'oz-hshake'].filter(Boolean).join(' ')}
        {...headerProps}
        {...(edit ? { 'data-hedit': '1', 'data-hzone': '' } : {})}
        {...holdProps}
        {...appProps}
      >
        <div className={leftClass}>{left}</div>
        {title}
        {mid}
        <div className={rightClass}>
          {rightItems}
          {edit && plusFor(1)}
          {edit ? (
            <button
              type="button"
              className="oz-k sm on oz-hdone"
              style={{ order: 1001 }}
              aria-label="done editing the header"
              data-testid="hedit-done"
              onClick={leave}
            >
              <LineIcon name="check" size={14} />
            </button>
          ) : (
            more && <MoreKey open={moreOpen} onToggle={() => setMoreOpen((o) => !o)} />
          )}
        </div>
      </header>
      {barShown && (
        <nav
          ref={barRef}
          id={SESSION_BAR_ID}
          className={['oz-bar', edit && shake === 2 && 'oz-hshake'].filter(Boolean).join(' ')}
          aria-label={barLabel}
          data-testid="session-bar"
          {...(edit ? { 'data-hedit': '1', 'data-hzone': '' } : {})}
          {...holdProps}
          {...appProps}
        >
          {barItems}
          {edit ? plusFor(2) : extra}
        </nav>
      )}
      {openOne && (
        <AppHost
          key={`${appsRoot} ${openOne.id} ${openOne.sha}`}
          root={appsRoot}
          label={appsLabel || appsRoot}
          app={openOne}
          onRemoveKey={() => {
            const c = removeKey(layout, modKey(openOne.id), avail);
            if (c.ok) commit(c.layout);
            closeApp();
          }}
        />
      )}
      {edit && tray != null && (
        <div
          className="oz-htray"
          role="dialog"
          aria-label="add a key"
          data-testid="hedit-tray"
          data-hzone=""
        >
          <span className="oz-htray-grab" aria-hidden="true" />
          <h2 className="oz-htray-h">add a key · to row {tray}</h2>
          {tk.length === 0 && <p className="oz-htray-none">every key is in the header</p>}
          <div className="oz-htray-list">
            {tk.map((id) => (
              <button
                key={id}
                type="button"
                className="oz-htray-key"
                data-testid={`htray-${id}`}
                onClick={() => {
                  const c = addKey(layout, avail, id, tray);
                  if (c.ok) {
                    commit(c.layout);
                    setTray(null);
                  } else {
                    setTray(null);
                    shakeRow(tray);
                  }
                }}
              >
                <span className="oz-htray-ic">
                  {isModKey(id) ? <AppIcon src={appOf.get(id)?.icon ?? ''} /> : <LineIcon name={TRAY_ICON[id]} size={15} />}
                </span>
                {isModKey(id) ? (
                  <>
                    <span>{appOf.get(id)?.name}</span>
                    <span className="oz-app-tag">app</span>
                  </>
                ) : (
                  <span>{KEY_LABEL[id]}</span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="oz-htray-reset"
            data-testid="htray-reset"
            disabled={sameLayout(stored, base) && JSON.stringify(stored) === serializeLayout(base)}
            onClick={() => {
              reset();
              setTray(null);
            }}
          >
            back to the skin&apos;s layout
          </button>
          <button
            type="button"
            className="oz-htray-close"
            aria-label="close the tray"
            data-testid="htray-close"
            onClick={() => setTray(null)}
          >
            <LineIcon name="close" size={14} />
          </button>
        </div>
      )}
    </>
  );
}

/** a key drawn as it is today: no wrapper (the fragment is not an element) */
function KeyFrag({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
