'use client';

/** The open app (APPS-BUILD, spec §11.3–11.4; drawings D3, D4, D7, D8B, D9, D11, D12): bifrost's bar and the sealed page
 *  under the header, one app at a time. The page stands in bifrost's envelope (lib/mod-envelope.ts) and talks to the broker
 *  (lib/mod-broker.ts); bifrost asks in its own sheet, says when a permission was removed, and replaces a page that does not
 *  answer with a card of its own. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AppSheet } from '@/components/apps/app-sheet';
import { AppUpdate } from '@/components/apps/app-update';
import { ScheduleNote } from '@/components/apps/schedule-note';
import { type Answer, createBroker } from '@/lib/mod-broker';
import { modEnvelope } from '@/lib/mod-envelope';
import { type RootApp, askWords, permShort, permsOf } from '@/lib/mods';
import {
  appsChanged,
  callApp,
  endTicket,
  grantedSeen,
  putRootMods,
  rememberGranted,
  ticketFor,
} from '@/lib/mods-client';
import { closeApp } from '@/lib/mods-open';
import { consumeOverlayMarker } from '@/lib/overlay-history';
import { showsPlan } from '@/lib/schedule-note';
import { cacheSessionRoot } from '@/lib/worlds';
import { openedAsMain } from '@/lib/skin/nav';
import { slugify } from '@/lib/slug';
import { MAIN_SLUG, isMainSlug } from '@/lib/tree-first';
import { useOverlayEntry } from '@/lib/use-overlay-entry';

/** how long a page may stay quiet before bifrost stops waiting (D9) */
const QUIET_MS = 10_000;
const PING_MS = 2_500;

/** the colours a page is handed (D5V: an app draws itself in them) */
const THEME_VARS = [
  '--oz-bg', '--oz-surface', '--oz-surface-hover', '--oz-border', '--oz-text', '--oz-dim',
  '--oz-success', '--oz-active', '--oz-danger', '--oz-info',
];

function look(el: Element) {
  const cs = getComputedStyle(el);
  const theme: Record<string, string> = {};
  for (const k of THEME_VARS) {
    const v = cs.getPropertyValue(k).trim();
    if (v) theme[k] = v;
  }
  // dark = light text on the ground
  const rgb = getComputedStyle(el).color.match(/\d+(\.\d+)?/g)?.map(Number) ?? [255, 255, 255];
  const dark = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 128;
  return { theme, dark, ui: document.documentElement.dataset.ui || 'plain', width: el.clientWidth };
}

export function AppHost({
  root,
  label,
  app,
  onRemoveKey,
}: {
  root: string;
  /** the root's name, for bifrost's words */
  label: string;
  app: RootApp;
  onRemoveKey: () => void;
}) {
  const router = useRouter();
  const [gen, setGen] = useState(0);
  const [state, setState] = useState<'starting' | 'on' | 'dead'>('starting');
  // why it stopped: it threw, or it said nothing for QUIET_MS
  const [broke, setBroke] = useState(false);
  const [asking, setAsking] = useState<{ perm: string; done: (a: Answer) => void } | null>(null);
  const [removed, setRemoved] = useState<string[]>([]);
  const [once, setOnce] = useState<string[]>([]);
  const [always, setAlways] = useState<string[]>(() => Object.keys(app.grants));
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLElement>(null);
  const heard = useRef(0);
  // the phone's back closes the page (D7)
  useOverlayEntry(true, closeApp);
  // a chat stays open for days: whether a newer version waits is asked when the app is opened
  useEffect(() => void appsChanged(), []);

  const envelope = useMemo(() => (typeof location === 'undefined' ? '' : modEnvelope(location.origin, app.page)), [app.page]);

  const post = useCallback((m: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage(m, location.origin);
  }, []);

  /** another page of bifrost's instead of this one */
  const go = useCallback(
    (url: string) => {
      closeApp();
      if (consumeOverlayMarker()) router.replace(url);
      else router.push(url);
    },
    [router]
  );

  /** `ui.open`: a session the app was given, opened as from any list */
  const openSession = useCallback(
    async (r: string, id: string, title: string) => {
      const tree = (await fetch('/api/roots', { cache: 'no-store' })
        .then((x) => (x.ok ? x.json() : null))
        .catch(() => null)) as { home?: { name?: string } } | null;
      const slug = slugify(title || id);
      if (tree?.home?.name === r) return go(isMainSlug(slug) ? `/session/${MAIN_SLUG}` : `/session/${slug}?id=${encodeURIComponent(id)}`);
      // another root's session opens through its proxy here, as a tap on its row does
      const res = await fetch(`/api/roots/${encodeURIComponent(r)}/adopt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      }).catch(() => null);
      const p = res?.ok ? ((await res.json().catch(() => null)) as { proxy?: string; title?: string } | null) : null;
      if (!p?.proxy) return;
      const t = slugify(p.title || title || id);
      if (isMainSlug(t)) openedAsMain(t);
      cacheSessionRoot(t, r);
      go(`/session/${t}?id=${encodeURIComponent(p.proxy)}`);
    },
    [go]
  );

  // one broker per opening: its "allow once" tickets live exactly as long
  const broker = useRef<ReturnType<typeof createBroker> | null>(null);
  const askRef = useRef<(perm: string) => Promise<Answer>>(async () => 'no');
  /** one sheet at a time: a second permission asked meanwhile waits for the first answer */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  askRef.current = (perm) => {
    const show = () =>
      new Promise<Answer>((done) => {
        setAsking({
          perm,
          done: (a) => {
            setAsking(null);
            if (a === 'once') setOnce((x) => [...new Set([...x, perm])]);
            if (a !== 'no') setRemoved((x) => x.filter((p) => p !== perm));
            done(a);
          },
        });
      });
    const next = queue.current.then(show);
    queue.current = next;
    return next;
  };
  useEffect(() => {
    const b = createBroker({
      app,
      root,
      call: (c) => callApp(app.id, c),
      ticket: (perm) => ticketFor(app.id, root, perm),
      endTicket,
      grant: async (perm) => {
        const a = await putRootMods(root, { op: 'grant', id: app.id, perm });
        if (a.ok) setAlways((x) => [...new Set([...x, perm])]);
        return a.ok;
      },
      ask: (perm) => askRef.current(perm),
      removed: (perm) => grantedSeen(root, app.id).includes(perm),
      onRemoved: (perm) => {
        setRemoved((x) => [...new Set([...x, perm])]);
        setAlways((x) => x.filter((p) => p !== perm));
      },
      onReady: () => {
        heard.current = Date.now();
        setState('on');
        if (box.current) post({ ygg: 'mod/1', kind: 'hello', app: app.id, root, ...look(box.current) });
      },
      open: (r, id, title) => void openSession(r, id, title),
      openNote: (name) => {
        // a page of its own, as from the artifacts list; back = the chat this app was opened over
        const url = `/api/artifact/${encodeURIComponent(name)}`;
        if (consumeOverlayMarker()) window.location.replace(url);
        else window.location.assign(url);
      },
      send: post,
    });
    broker.current = b;
    rememberGranted(root, app.id, Object.keys(app.grants));
    return () => b.dispose();
    // the app is the same opening for as long as this component is mounted (keyed by id and pack)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, app.id, app.sha, post, openSession]);

  // the page's messages; a page that never says ready, stops answering or throws is replaced by bifrost's card
  useEffect(() => {
    if (state === 'dead') return;
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== location.origin) return;
      const d = e.data as { ygg?: string; kind?: string } | null;
      if (!d || d.ygg !== 'mod/1') return;
      if (d.kind === 'pong') heard.current = Date.now();
      else if (d.kind === 'error') {
        setBroke(true);
        setState('dead');
      }
      else broker.current?.handle(d);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [state, gen]);
  useEffect(() => {
    if (state !== 'starting') return;
    const t = setTimeout(() => setState('dead'), QUIET_MS);
    return () => clearTimeout(t);
  }, [state, gen]);
  useEffect(() => {
    if (state !== 'on') return;
    heard.current = Date.now();
    let last = Date.now();
    const tick = () => {
      const t = Date.now();
      // a page in the background (or a phone asleep) is not asked and not judged
      if (document.hidden || t - last > PING_MS * 2) heard.current = t;
      else if (t - heard.current > QUIET_MS) return setState('dead');
      last = t;
      if (!document.hidden) post({ ygg: 'mod/1', kind: 'ping' });
    };
    const id = setInterval(tick, PING_MS);
    return () => clearInterval(id);
  }, [state, gen, post]);

  // the colours change under it (theme, UI set)
  useEffect(() => {
    if (state !== 'on') return;
    let was = JSON.stringify(box.current && look(box.current));
    const again = () => {
      const now = box.current && look(box.current);
      if (!now || JSON.stringify(now) === was) return;
      was = JSON.stringify(now);
      post({ ygg: 'mod/1', kind: 'theme', ...now });
    };
    const mo = new MutationObserver(again);
    mo.observe(document.documentElement, { attributes: true });
    const t = setInterval(again, 1000);
    return () => {
      mo.disconnect();
      clearInterval(t);
    };
  }, [state, post]);

  const reload = () => {
    setBroke(false);
    setState('starting');
    setGen((g) => g + 1);
  };
  const allowAgain = async (perm: string) => {
    if (await broker.current?.again(perm)) reload();
  };

  const perms = permsOf(app)
    .map((p) => {
      const how = removed.includes(p) ? 'removed' : always.includes(p) ? 'always' : once.includes(p) ? 'once' : '';
      return how ? `${permShort(p)}: ${how}` : '';
    })
    .filter(Boolean);
  const gone = removed[0];
  const words = asking ? askWords(app.name, asking.perm, label) : null;

  return (
    <>
      {gone && (
        <p className="oz-app-abar" data-testid="app-removed">
          {app.name}: {permShort(gone)} removed ·{' '}
          <button type="button" data-testid="app-allow-again" onClick={() => void allowAgain(gone)}>
            allow again
          </button>
        </p>
      )}
      <section
        ref={box}
        className="oz-app"
        data-testid="app-page"
        data-app={app.id}
        data-state={state}
        aria-label={`${app.name}, an app`}
      >
        <div className="oz-app-bar" data-testid="app-bar">
          <b>{app.name}</b>
          <span className="oz-app-tag">app</span>
          {app.next && <AppUpdate root={root} label={label} id={app.id} name={app.name} next={app.next} />}
          <small>
            {['built by ' + app.builtBy, app.version, 'sealed', ...(state === 'dead' ? ['stopped'] : perms)].join(' · ')}
          </small>
        </div>
        {state === 'dead' ? (
          <div className="oz-app-dead" data-testid="app-dead">
            <b>{app.name} didn’t answer</b>
            <p>
              {broke ? 'Its page broke, so bifrost stopped it.' : 'Nothing for 10 s, so bifrost stopped waiting.'} Its page can’t
              hold up the header or the rest of bifrost.
            </p>
            <div className="pbs">
              <button type="button" className="oz-k sm ok" data-testid="app-reload" onClick={reload}>
                reload
              </button>
              <button type="button" className="oz-k sm" data-testid="app-remove-key" onClick={onRemoveKey}>
                remove the key
              </button>
            </div>
          </div>
        ) : (
          <div className="oz-app-body">
            {state === 'starting' && <p className="oz-app-wait">starting…</p>}
            <iframe
              key={gen}
              ref={frame}
              title={`${app.name} app`}
              srcDoc={envelope}
              sandbox="allow-scripts allow-same-origin"
              allow=""
              data-testid="app-frame"
              style={{ opacity: state === 'on' ? 1 : 0 }}
            />
          </div>
        )}
        {showsPlan(app) && <ScheduleNote onOpenMain={() => go(`/session/${MAIN_SLUG}`)} />}
      </section>
      {asking && words && (
        <AppSheet label={`${app.name} asks`} testId="app-ask" onClose={() => asking.done('no')}>
          <p className="pq">
            <b>{app.name}</b> wants to <b>{words.what}</b>
          </p>
          <p className="pw">{words.detail}</p>
          <div className="pbs">
            <button type="button" className="oz-k sm" data-testid="ask-once" onClick={() => asking.done('once')}>
              allow once
            </button>
            <button type="button" className="oz-k sm ok" data-testid="ask-always" onClick={() => asking.done('always')}>
              always
            </button>
            <button type="button" className="oz-k sm" data-testid="ask-no" onClick={() => asking.done('no')}>
              no
            </button>
          </div>
          <p className="pn">{words.note}</p>
        </AppSheet>
      )}
    </>
  );
}
