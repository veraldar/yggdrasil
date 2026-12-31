'use client';

/** /artifacts — everything the agents dropped (this checkout's artifacts/,
 *  plus the main tree's when served from a worktree — tagged "main") and
 *  the app's built-ins (tagged), newest first, day-grouped. Unread = file mtime newer than the version
 *  you last opened (phone-local watermarks, lib/artifact-read). Tapping a
 *  row opens the artifact right here — same rendering rules as the chat —
 *  and marks it seen, which drops the home bell badge.
 *
 *  Defaults to an html-only gallery with live thumbnails (the design
 *  mockups are what you come here for); "all" shows every file.
 *
 *  One screen for every computer (owner 11-24: a computer's artifacts open the way /artifacts
 *  opens from home): `/artifacts` is the tree's, `/roots/<name>/artifacts` shows `root`'s files
 *  — the same page, its list from GET /api/roots/<name>/artifacts, its files fetched from that
 *  computer (`?root=`), back to that computer's own page. A computer that is off keeps its
 *  last known list, greyed: nothing opens.
 *
 *  Each computer lists its own files only, and every file says whose it is (R1227-33). "all roots"
 *  puts every computer's files in one list (GET /api/artifacts) — except an incognito root's: those
 *  wait behind one line. A file's ⋮ key opens its own keys (components/perms/file-panel): open,
 *  link, rename, and delete once that is turned on for its root. */
import { ArtifactCommentBar } from '@/components/app/artifact-comment-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Streamdown } from 'streamdown';
import { ColdSeed } from '@/components/cold-seed';
import { LineIcon } from '@/components/line-icon';
import { FilePanel } from '@/components/perms/file-panel';
import { IncognitoMark } from '@/components/perms/incognito';
import { glyphOf, kindOf } from '@/lib/artifact-kind';
import {
  countUnseen,
  forRoot,
  lastSeen,
  markAllSeen,
  markSeen,
  seenInit,
} from '@/lib/artifact-read';
import { openLabel } from '@/lib/artifact-refs';
import { useCopyLink } from '@/lib/copy-link';
import { useHomeHref } from '@/lib/home-path';
import { useHomeRootName } from '@/lib/permissions-client';
import { useOverlayEntry } from '@/lib/use-overlay-entry';
import { useQueuedMount } from '@/lib/use-queued-mount';
import { useRootWorld } from '@/lib/worlds';

/** a row of the gallery: the home list's ArtifactEntry, or what another computer lists */
type Entry = {
  name: string;
  mtime: number;
  size: number;
  type?: string;
  source?: string;
  label?: string;
};

/** one computer's files, as its list answers them; `there` = its id, null = the home root (files as they are).
 *  `rootId`: its id either way ('' = the answer did not say); `incognito`: closed to the other roots */
type Shelf = {
  there: string | null;
  rootId?: string;
  label: string;
  off: boolean;
  incognito?: boolean;
  files: Entry[];
};

/** a file on the screen: where it is, and whose */
type Row = Entry & { there: string | null; rootId: string; label: string; off: boolean };

// instant paint on back-navigation, same trick as the sessions list
/** the grid card's copy key: tap = the full artifact URL on the clipboard, check for 2 s */
function CopyKey({ name, src }: { name: string; src: string }) {
  const { copied, copy } = useCopyLink(src);
  return (
    <button
      onClick={copy}
      aria-label={copied ? `${name} link copied` : `copy link to ${name}`}
      data-testid="artifact-copy-key"
      className={`oz-k sm ${copied ? 'ok' : 'text-[var(--oz-text)]'}`}
    >
      <LineIcon name={copied ? 'check' : 'copy'} size={12} />
    </button>
  );
}

/** a file's ⋮: its own keys (rename, delete); not greyed with its root, so what is read-only can be seen */
function FileKey({ name, onClick, row = false }: { name: string; onClick: () => void; row?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`keys of ${name}`}
      data-testid="artifact-file-key"
      className={`oz-k sm text-[var(--oz-text)] ${row ? 'h-auto self-stretch' : ''}`}
    >
      <LineIcon name="more" size={12} />
    </button>
  );
}

const CACHE_KEY = 'oz-artifacts';
/** every computer's files (no root is named ':all') */
const ALL_KEY = `${CACHE_KEY}::all`;

function cached(key: string): Shelf[] {
  try {
    const raw = sessionStorage.getItem(key);
    const v = raw ? (JSON.parse(raw) as Shelf[]) : [];
    // a list kept by the app before the shelves (12-27) is a plain list of files
    return Array.isArray(v) && v.every((s) => Array.isArray(s?.files)) ? v : [];
  } catch {
    return [];
  }
}

/** provenance tag — this checkout's own files go untagged */
const SOURCE_TAG: Record<string, string> = { main: 'main', builtin: 'built-in' };

function SourceTag({ f }: { f: Entry }) {
  const tag = SOURCE_TAG[f.source || ''];
  if (!tag) return null;
  return (
    <span data-testid="artifact-source" className="shrink-0 text-[10px] text-[var(--oz-dim)]">
      {tag}
    </span>
  );
}

/** whose file it is */
function RootTag({ f }: { f: Row }) {
  if (!f.label) return null;
  return (
    <span
      data-testid="artifact-root"
      className="max-w-[9rem] shrink-0 truncate text-[10px] text-[var(--oz-dim)]"
    >
      {f.label}
      {f.off ? ' · off' : ''}
    </span>
  );
}

function fmtTime(t: number): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

function fmtSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} kB`;
  return `${n} B`;
}

function dayLabel(t: number): string {
  const d = new Date(t).toDateString();
  if (d === new Date().toDateString()) return 'today';
  if (d === new Date(Date.now() - 86400e3).toDateString()) return 'yesterday';
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Full-page viewer for the non-html artifacts — rendering rules match the
 *  chat (session-message ArtifactView): md rendered, text fetched and
 *  capped, pdf a tap-out card, audio inline. Html goes to its own address
 *  (/api/artifact/<name>). Either way the comment field stands under it. */
function Viewer({ file, src }: { file: Entry; src: string }) {
  const kind = kindOf(file.name);
  const [text, setText] = useState<string | null>(null);
  const needsText = kind === 'md' || kind === 'text';

  useEffect(() => {
    if (!needsText) return;
    let live = true;
    fetch(src)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => live && setText(t))
      .catch(() => live && setText(null));
    return () => {
      live = false;
    };
  }, [src, needsText]);

  if (kind === 'image') {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={file.name}
        className="max-h-[calc(100dvh-10rem)] w-full border border-[var(--oz-border)] object-contain"
      />
    );
  }
  if (kind === 'audio') {
    return <audio controls src={src} className="w-full" preload="metadata" />;
  }
  if (kind === 'video') {
    // a film plays here (it fell to the text path: "loading…" for ever — owner 12-02, "so do other artifacts")
    return (
      <video
        controls
        playsInline
        preload="metadata"
        src={src}
        className="max-h-[calc(100dvh-10rem)] w-full border border-[var(--oz-border)]"
      />
    );
  }
  if (kind === 'pdf') {
    return (
      // in this window: a new tab on the phone holds none of the app's cookies (owner 12-02)
      <a href={src} className="oz-chip text-[var(--oz-info)]">
        <LineIcon name="artifact" size={13} />
        {file.name} — tap to view
      </a>
    );
  }
  if (text === null) return <div className="text-xs text-[var(--oz-dim)]">loading…</div>;
  const body = text.length > 20000 ? `${text.slice(0, 20000)}…` : text;
  return (
    <div className="oz-box max-h-[calc(100dvh-10rem)] overflow-auto px-2 py-1">
      {kind === 'md' ? (
        <div className="text-sm">
          <Streamdown>{body}</Streamdown>
        </div>
      ) : (
        <pre className="text-xs break-words whitespace-pre-wrap text-[var(--oz-text)]/85">
          {body}
        </pre>
      )}
    </div>
  );
}

/** Live thumbnail for an html artifact: the real page in a scriptless
 *  iframe, scaled into a 3:2 card (top-left corner at 25%).
 *
 *  Viewport-gated (IntersectionObserver, 120px lookahead) + bounded concurrency
 *  (thumbQueue, max 4 in flight): Chromium's native loading="lazy" uses a
 *  ~2500px margin, which eagerly fired all 45+ cards (6.7 MB) at once on a
 *  360px phone and jammed the single ordered pinned DataChannel for 10+ s.
 *  Now only visible/imminent cards mount their iframe, 4 at a time, and cards
 *  scrolled past before starting drop out of the queue.
 *
 *  sandbox="allow-same-origin" keeps scripts off while letting sw.js carry the
 *  load over the pinned channel end-to-end. */
function HtmlThumb({ name, src }: { name: string; src: string }) {
  const { hostRef, mounted, finish } = useQueuedMount<HTMLDivElement>();

  return (
    <div
      ref={hostRef}
      data-testid="artifact-thumb"
      data-thumb-mounted={mounted ? '1' : '0'}
      className="relative aspect-[3/2] w-full overflow-hidden bg-[var(--oz-surface-hover)]"
    >
      {mounted && (
        <iframe
          sandbox="allow-same-origin"
          scrolling="no"
          aria-hidden="true"
          tabIndex={-1}
          src={src}
          title={`${name} preview`}
          onLoad={finish}
          onError={finish}
          className="pointer-events-none absolute top-0 left-0 h-[400%] w-[400%] origin-top-left scale-[.25] border-0 bg-white"
        />
      )}
    </div>
  );
}

/** `root` is the computer's id; `name` what the owner reads and `slug` the word its page wears */
export function ArtifactsScreen({
  root = '',
  name,
  slug,
}: {
  root?: string;
  name?: string;
  slug?: string;
}) {
  // a computer's own page wears the world picked for it; the tree's page the app's
  return root ? <RootWorld root={root} name={name} slug={slug} /> : <Gallery root="" />;
}

function RootWorld({ root, name, slug }: { root: string; name?: string; slug?: string }) {
  useRootWorld(root);
  return <Gallery root={root} name={name} slug={slug} />;
}

function Gallery({ root, name, slug }: { root: string; name?: string; slug?: string }) {
  // opened from a session header's key (`?from=main`, `?from=<a session's slug>` — a session on
  // another root, 12-01): back returns to that session, not to the home screen or the root's page
  const [fromSession, setFromSession] = useState('');
  const [fromRead, setFromRead] = useState(false);
  useEffect(() => {
    const f = new URLSearchParams(window.location.search).get('from') || '';
    setFromSession(/^[a-z0-9_-]{1,60}$/.test(f) ? f : '');
    setFromRead(true);
  }, []);
  const homeHref = useHomeHref();
  const cacheKey = root ? `${CACHE_KEY}:${root}` : CACHE_KEY;
  // this computer's files, or every computer's; kept for the way back from an opened page
  const [scope, setScope] = useState<'one' | 'all'>('one');
  useEffect(() => {
    try {
      if (sessionStorage.getItem(`${cacheKey}:scope`) !== 'all') return;
      setScope('all');
      setShelves(cached(ALL_KEY));
    } catch {
      /* private mode */
    }
  }, [cacheKey]);
  const listKey = scope === 'all' ? ALL_KEY : cacheKey;
  // a shelf per computer: another computer's files come from there, its watermarks are its own; one
  // that is off keeps its last known list, greyed — nothing opens (never true for the home root)
  const [shelves, setShelves] = useState<Shelf[]>(() => cached(cacheKey));
  const [failed, setFailed] = useState(false);
  const listKeyRef = useRef(listKey);
  listKeyRef.current = listKey;
  const pickScope = (to: 'one' | 'all') => {
    if (to === scope) return;
    setScope(to);
    setFailed(false);
    setShelves(cached(to === 'all' ? ALL_KEY : cacheKey));
    try {
      sessionStorage.setItem(`${cacheKey}:scope`, to);
    } catch {
      /* private mode */
    }
  };
  const [open, setOpen] = useState<Row | null>(null);
  // the viewer is an overlay: it owns one history entry, the phone's back closes it (ADDENDUM-16 c)
  useOverlayEntry(!!open, () => setOpen(null));
  // html-only gallery is the default — that's what agents make for you;
  // "all" reveals everything else (md, png, wav, diffs…)
  const [filter, setFilter] = useState<'html' | 'all'>('html');
  const loadInFlightRef = useRef('');
  // bumped by a rename or a delete: a list asked before it must not put the old file back
  const changedRef = useRef(0);
  const srcOf = (f: Row) =>
    `/api/artifact/${encodeURIComponent(f.name)}${f.there ? `?root=${encodeURIComponent(f.there)}` : ''}`;
  /** the watermark's name for a file (lib/artifact-read forRoot) */
  const seenName = (f: Row) => (f.there ? `${f.there}/${f.name}` : f.name);

  const load = useCallback(async () => {
    if (loadInFlightRef.current === listKey) return;
    loadInFlightRef.current = listKey;
    const changed = changedRef.current;
    try {
      const r = await fetch(
        scope === 'all'
          ? '/api/artifacts'
          : root
            ? `/api/roots/${encodeURIComponent(root)}/artifacts`
            : '/api/artifact',
        {
          cache: 'no-store',
          signal: AbortSignal.timeout(12_000),
        }
      );
      type One = {
        root?: string;
        label?: string;
        home?: boolean;
        reachable?: boolean;
        incognito?: boolean;
        artifacts?: (Entry & { root?: string })[];
      };
      const d = (await r.json()) as (Entry & { root?: string })[] | (One & { roots?: One[] });
      // the other list was picked meanwhile: this answer is not what is on the screen
      if (listKeyRef.current !== listKey || changedRef.current !== changed) return;
      if (!r.ok) return setFailed(true);
      const shelf = (o: One): Shelf => {
        const there = o.home === true ? null : o.root || root || null;
        return {
          there,
          rootId: o.root || root,
          label: o.label || (there && there === root ? name : '') || o.root || '',
          off: !!there && o.reachable === false,
          incognito: o.incognito === true,
          files: o.artifacts ?? [],
        };
      };
      const list = Array.isArray(d)
        ? [{ there: null, rootId: d[0]?.root || '', label: d[0]?.label || '', off: false, files: d }]
        : (d.roots ?? [d]).map(shelf);
      setShelves(list);
      setFailed(false);
      // first run mercy: everything already on disk counts as seen
      for (const s of list) seenInit(forRoot(s.there, s.files));
      try {
        sessionStorage.setItem(listKey, JSON.stringify(list));
      } catch {
        /* quota — skip cache */
      }
    } catch {
      /* transient — keep showing the stale list */
      if (listKeyRef.current === listKey) setFailed(true);
    } finally {
      if (loadInFlightRef.current === listKey) loadInFlightRef.current = '';
    }
  }, [root, name, scope, listKey]);

  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden && !open) void load();
    }, 8000);
    const onVis = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load, open]);

  // recompute unread after every seen-marking — watermarks live in
  // localStorage, so a tick is all the render needs
  const [, setTick] = useState(0);
  const touch = useCallback(() => setTick((n) => n + 1), []);
  // html goes to its raw URL — the browser IS the full-screen page; the
  // in-page viewer only handles the kinds the browser wouldn't render well
  const openArtifact = (f: Row) => {
    if (f.off) return;
    markSeen(seenName(f), f.mtime);
    touch();
    if (kindOf(f.name) === 'html') window.location.assign(srcOf(f));
    else setOpen(f);
  };
  const backHref = fromSession
    ? `/session/${fromSession}`
    : root
      ? `/roots/${encodeURIComponent(slug || root)}`
      : homeHref;
  const home = useHomeRootName();
  // in the mix of every root, an incognito one's files are left out and said in one line
  const closed = scope === 'all' ? shelves.filter((s) => s.incognito) : [];
  const mixed = scope === 'all' ? shelves.filter((s) => !s.incognito) : shelves;
  const files: Row[] = mixed
    .flatMap((s) =>
      s.files.map((f) => ({
        ...f,
        there: s.there,
        rootId: s.rootId || s.there || home,
        label: s.label || home,
        off: s.off,
      }))
    )
    .sort((a, b) => b.mtime - a.mtime);
  // the whole list is one computer's, and that is off
  const off = shelves.length > 0 && shelves.every((s) => s.off);
  const seen = mixed.flatMap((s) => forRoot(s.there, s.files));
  const unread = countUnseen(seen);
  const isHtml = (f: Entry) => kindOf(f.name) === 'html';
  const rows = files.map((f) => ({ f, isUnread: f.mtime > lastSeen(seenName(f)) }));
  const viewRows = filter === 'html' ? rows.filter((r) => isHtml(r.f)) : rows;
  // a computer that is off shows its html files as plain rows: no page to draw a thumbnail from
  const grid = filter === 'html' && !off;
  // the word for this computer on its tab: what its rows say, else the page's own name for it
  const own = shelves.find((s) => s.there === (root || null))?.label || name || root;
  // whose page this is, for incognito: the computer's, or home's while its own files are up
  const pageRoot = root || (scope === 'one' ? home : '');
  // the file whose keys are up, by its row's name (it follows the list: gone there, gone here)
  const [picked, setPicked] = useState<string | null>(null);
  const file = picked ? (files.find((f) => seenName(f) === picked) ?? null) : null;
  useOverlayEntry(!!file, () => setPicked(null));
  // a rename or delete whose answer was lost: said from the list as read again, not from a guess
  const [lost, setLost] = useState<{
    there: string | null;
    label: string;
    name: string;
    to?: string;
  } | null>(null);
  const lostLine = () => {
    if (!lost) return '';
    const shelf = shelves.find((s) => s.there === lost.there);
    const names = shelf && !shelf.off && !failed ? shelf.files.map((f) => f.name) : null;
    const gone = !!names && !names.includes(lost.name);
    const cannot = `${lost.label} did not answer — cannot tell if ${lost.name} was`;
    if (!lost.to) {
      return gone
        ? `${lost.label} did not answer, but ${lost.name} is no longer in its list.`
        : `${cannot} deleted.`;
    }
    return gone && names!.includes(lost.to)
      ? `${lost.label} did not answer, but its list now shows ${lost.to}.`
      : `${cannot} renamed.`;
  };
  /** the root did it: the list says so at once, and is read again */
  const changeFiles = (of: Row, to: Entry[]) => {
    changedRef.current += 1;
    loadInFlightRef.current = '';
    setShelves((all) =>
      all.map((s) =>
        s.there === of.there
          ? { ...s, files: s.files.flatMap((x) => (x.name === of.name ? to : [x])) }
          : s
      )
    );
    void load();
  };
  const emptyMsg = failed
    ? 'no answer yet — trying again'
    : filter === 'html'
      ? 'no html artifacts yet — switch to all for the rest'
      : 'no artifacts yet — agents drop files here and they show up in chat';

  return (
    <main
      className="mx-auto flex min-h-dvh max-w-md flex-col px-3 pb-6"
      data-testid="artifacts-view"
      data-root={root || undefined}
      data-reachable={off ? 'off' : 'on'}
    >
      {/* cold entry: the gallery walks back to where it was opened from (ADDENDUM-16 c) */}
      <ColdSeed parent={backHref} ready={fromRead} />
      <header className="oz-head">
        {/* one file's keys are a view of their own: its name heads the page */}
        {file ? (
          <h1
            className={`min-w-0 text-[13px] [overflow-wrap:anywhere] ${file.off ? 'oz-gone' : ''}`}
            data-testid="file-title"
          >
            {pageRoot && <IncognitoMark root={pageRoot} label={(root ? name : own) || pageRoot} />}
            {file.name}
          </h1>
        ) : (
          <h1 className="min-w-0 truncate text-[13px]">
            {pageRoot && <IncognitoMark root={pageRoot} label={(root ? name : own) || pageRoot} />}
            artifacts
            {root && (
              <span className="text-[var(--oz-dim)]">
                {' '}
                · <span className="uppercase">{name || root}</span>
              </span>
            )}
          </h1>
        )}
        {!file && unread > 0 && (
          <button
            onClick={() => {
              markAllSeen(seen);
              touch();
            }}
            className="oz-k sm"
          >
            mark all read
          </button>
        )}
      </header>

      <div className={file ? 'hidden' : 'mb-2 flex items-center gap-2'}>
        <div className="oz-tabs min-w-0" role="group" aria-label="whose artifacts">
          <button
            onClick={() => pickScope('one')}
            aria-pressed={scope === 'one'}
            data-testid="artifacts-this-root"
            className="max-w-[12rem] truncate"
          >
            {own || 'this root'}
          </button>
          <button
            onClick={() => pickScope('all')}
            aria-pressed={scope === 'all'}
            data-testid="artifacts-all-roots"
            className="shrink-0"
          >
            all roots
          </button>
        </div>
      </div>

      <div className={file ? 'hidden' : 'mb-2 flex items-center gap-2'}>
        <div className="oz-tabs" role="group" aria-label="filter">
          {(['html', 'all'] as const).map((f) => {
            const n = f === 'html' ? countUnseen(seen.filter(isHtml)) : countUnseen(seen);
            return (
              <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f}>
                {f}
                {n > 0 && <span className="font-bold text-[var(--oz-text)]"> {n}</span>}
              </button>
            );
          })}
        </div>
        <span className="ml-auto text-[10px] text-[var(--oz-dim)]">
          {viewRows.length} shown · {unread} unseen
        </span>
      </div>

      {!open &&
        !file &&
        closed.map((s) => (
          <Link
            key={s.rootId}
            href={`/roots/${encodeURIComponent(s.rootId || '')}/artifacts`}
            className="oz-inc-line"
            data-testid="incognito-files"
            data-root={s.rootId}
          >
            <LineIcon name="mist" size={14} />
            <span>
              {s.label} is incognito · {s.files.length} {s.files.length === 1 ? 'file' : 'files'}
            </span>
            <span className="e">open {s.label} ›</span>
          </Link>
        ))}

      {file ? (
        <FilePanel
          key={seenName(file)}
          file={{
            name: file.name,
            root: file.rootId,
            label: file.label,
            off: file.off,
            builtin: file.source === 'builtin',
          }}
          src={srcOf(file)}
          onOpen={() => {
            setLost(null);
            setPicked(null);
            openArtifact(file);
          }}
          onRenamed={(to) => {
            setLost(null);
            const next = { ...file, name: to };
            markSeen(seenName(next), file.mtime);
            changeFiles(file, [
              { name: to, mtime: file.mtime, size: file.size, type: file.type, source: file.source },
            ]);
            setPicked(seenName(next));
          }}
          onDeleted={() => {
            setLost(null);
            setPicked(null);
            changeFiles(file, []);
          }}
          onLost={(to) => {
            setLost({ there: file.there, label: file.label, name: file.name, to });
            // a list asked before the write says nothing about it: read a fresh one
            changedRef.current += 1;
            loadInFlightRef.current = '';
            void load();
          }}
        />
      ) : open ? (
        <div className="flex flex-col gap-2" data-testid="artifact-viewer">
          <div className="truncate px-0.5 text-xs text-[var(--oz-dim)]">
            {open.name} · {open.label && `${open.label} · `}
            {fmtTime(open.mtime)} · {fmtSize(open.size)}
          </div>
          <Viewer file={open} src={srcOf(open)} />
          <ArtifactCommentBar
            key={srcOf(open)}
            name={open.name}
            at={open.there ? { root: open.there } : {}}
          />
        </div>
      ) : viewRows.length === 0 ? (
        <div className="pt-6 text-center text-xs text-[var(--oz-dim)]">{emptyMsg}</div>
      ) : grid ? (
        /* thumbnail cards — the design mockups speak for themselves.
           unseen = weight + a text-colored dot, same law as the session list */
        <div className="grid grid-cols-2 gap-1.5" data-testid="artifact-grid">
          {viewRows.map(({ f, isUnread }) => (
            <div
              key={seenName(f)}
              className="relative"
              data-testid="artifact-card"
              data-name={f.name}
            >
              <button
                onClick={() => openArtifact(f)}
                aria-label={f.name}
                disabled={f.off}
                className={`oz-row overflow-hidden p-0 ${f.off ? 'oz-gone' : ''}`}
              >
                {f.off ? (
                  <div className="aspect-[3/2] w-full bg-[var(--oz-surface-hover)]" />
                ) : (
                  <HtmlThumb name={f.name} src={srcOf(f)} />
                )}
                <div className="flex items-center gap-1.5 border-t border-[var(--oz-border)] px-2 py-1.5">
                  {isUnread && (
                    <span className="text-[9px]" aria-label="unseen">
                      ●
                    </span>
                  )}
                  <span className={`truncate text-xs ${isUnread ? 'font-bold' : 'opacity-80'}`}>
                    {f.name}
                  </span>
                  <span className="ml-auto" />
                  <SourceTag f={f} />
                </div>
                <div className="flex px-2 pb-1.5">
                  <RootTag f={f} />
                </div>
              </button>
              {/* tap = here; corner keys = the file itself full screen (this window — a new tab
                  on the phone holds none of the app's cookies, owner 12-02), copy link. Sibling
                  overlays — nested buttons are invalid and break the tap */}
              <div className="absolute top-1.5 right-1.5 z-10 flex gap-1">
                <button
                  disabled={f.off}
                  onClick={() => {
                    markSeen(seenName(f), f.mtime);
                    touch();
                    window.location.assign(srcOf(f));
                  }}
                  aria-label={openLabel(f.name)}
                  className="oz-k sm text-[var(--oz-text)]"
                >
                  <LineIcon name="external" size={12} />
                </button>
                <CopyKey name={f.name} src={srcOf(f)} />
                <FileKey name={f.name} onClick={() => setPicked(seenName(f))} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="flex flex-col gap-1" data-testid="artifact-list">
          {(() => {
            const out: React.ReactNode[] = [];
            let day = '';
            viewRows.forEach(({ f, isUnread }, i) => {
              const d = dayLabel(f.mtime);
              if (d !== day) {
                day = d;
                out.push(
                  <li key={`day-${i}`} className="oz-hd mt-3 mb-0.5 px-0.5 first:mt-0.5">
                    {d}
                  </li>
                );
              }
              out.push(
                <li key={seenName(f)} className="flex items-stretch gap-1">
                  <button
                    onClick={() => openArtifact(f)}
                    disabled={f.off}
                    data-testid="artifact-row"
                    data-name={f.name}
                    className={`oz-row min-w-0 flex-1 ${isUnread ? 'unread' : ''} ${f.off ? 'oz-gone' : ''}`}
                  >
                    <div className="oz-r1">
                      <span
                        className="w-4 shrink-0 text-center text-[var(--oz-dim)]"
                        aria-hidden="true"
                      >
                        {glyphOf(f.name)}
                      </span>
                      {isUnread && <span aria-label="unseen">●</span>}
                      <span className={`t ${isUnread ? '' : 'opacity-80'}`}>{f.name}</span>
                      <SourceTag f={f} />
                      <RootTag f={f} />
                      <time>
                        {fmtTime(f.mtime)} · {fmtSize(f.size)}
                      </time>
                    </div>
                  </button>
                  <FileKey name={f.name} onClick={() => setPicked(seenName(f))} row />
                </li>
              );
            });
            return out;
          })()}
        </ul>
      )}
      {lost &&
        createPortal(
          <button
            type="button"
            role="alert"
            data-testid="file-lost"
            className="oz-perms-note"
            onClick={() => setLost(null)}
          >
            {lostLine()}
          </button>,
          document.body
        )}
    </main>
  );
}
