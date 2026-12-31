'use client';

/** /artifacts/comments?name=<page>.html — an artifact page with a box under each point and one
 *  "send back" at its end (lib/artifact-comments says which pages and which points).
 *
 *  The page stays in a script-free frame (sandbox="allow-same-origin"): the boxes are put into its
 *  document from here and read from here on a short timer, so nothing has to run inside it. The frame
 *  is as tall as the page, so the screen scrolls as one page and the send key, which is the app's own,
 *  sits at its end. The words are kept in localStorage as they are typed, and a copy on the box
 *  (/api/artifact-comments), so a phone with an emptied cache — or the other address of the app —
 *  shows them again. A page that marks no points of its own gets one field for the whole of it
 *  (components/app/artifact-comment-whole). */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArtifactCommentWhole } from '@/components/app/artifact-comment-whole';
import {
  type Batch,
  COMMENT_MAX,
  DEFAULT_TARGET,
  type Point,
  type Store,
  type Where,
  commentsMessage,
  commentsTarget,
  isPage,
  marksPoints,
  mergeStores,
  parseStore,
  pendingBatches,
  pointId,
  storeWithin,
  targetLabel,
  targetOf,
  whereOf,
} from '@/lib/artifact-comments';
import {
  type Said,
  clock,
  copyUrl,
  dropKey,
  loadCopy,
  post,
  sendKey,
  storeKey,
} from '@/lib/artifact-comments-send';

/** how often the boxes are read and the frame's height set */
const TICK_MS = 250;
/** the box's copy: written once the typing has paused this long; after a failed write, this long */
const SAVE_QUIET_MS = 800;
const SAVE_RETRY_MS = 5_000;

/** the boxes' look, in the page's own colours. On each element, not as a stylesheet: brand.css does
 *  not reach into the frame, and the app builds none at run time (lib/skin/css-scope.test.mjs) */
const WRAP_CSS = 'margin:-4px 0 16px';
const BOX_CSS =
  'display:block;width:100%;box-sizing:border-box;min-height:46px;resize:none;overflow:hidden;margin:0;' +
  'padding:10px 12px;font:inherit;line-height:1.45;color:var(--ink,CanvasText);' +
  'background:var(--p,Canvas);border:1px solid var(--l,GrayText);border-radius:12px';
const NOTE_CSS = 'display:block;text-align:right;font-size:12px;color:var(--m,GrayText)';

type Skin = { bg: string; ink: string; font: string };

export function ArtifactCommentsScreen() {
  const frame = useRef<HTMLIFrameElement>(null);
  const store = useRef<Store>({});
  /** the box's copy as it was at the load */
  const kept = useRef<Store>({});
  /** words the box's copy does not hold yet; when to write them */
  const owed = useRef({ dirty: false, busy: false, due: 0 });
  const points = useRef<Point[]>([]);
  const boxes = useRef(new Map<string, { box: HTMLTextAreaElement; note: HTMLElement }>());
  const [name, setName] = useState('');
  const [main, setMain] = useState(DEFAULT_TARGET);
  const [problem, setProblem] = useState('');
  const [whole, setWhole] = useState<{
    name: string;
    at: Where;
    to: string | null;
    ask?: string;
  } | null>(null);
  const [skin, setSkin] = useState<Skin | null>(null);
  const [waiting, setWaiting] = useState<Batch[]>([]);
  const [count, setCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>(null);

  // the page's text first, through fetch: a run-out sign-in is renewed there (components/device-auth),
  // which a frame's own load cannot do
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const n = q.get('name') || '';
    if (!isPage(n)) return setProblem('no such page');
    const at = whereOf(q);
    // only a page of this box that runs nothing marks points of its own; the server may have said it does
    // not (lib/artifact-comments, commentsBounce)
    if (q.get('whole') || at.root || !/\.html$/i.test(n) || /\.live\.html$/i.test(n))
      return setWhole({ name: n, at, to: null, ask: q.get('ask') || '' });
    let live = true;
    fetch(`/api/artifact/${n}?plain=1`, { headers: { accept: '*/*' }, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? 'no such page' : `error ${r.status}`);
        const text = await r.text();
        const to = commentsTarget(text);
        if (!to || !marksPoints(text)) return live && setWhole({ name: n, at, to });
        kept.current = (await loadCopy(n)).store;
        if (!live) return;
        setMain(to);
        setName(n);
      })
      .catch((e: Error) => live && setProblem(e.message || 'no connection'));
    return () => {
      live = false;
    };
  }, []);

  /** the store into localStorage */
  const keep = useCallback(() => {
    try {
      localStorage.setItem(storeKey(name), JSON.stringify(store.current));
    } catch {
      setSaid({ tone: 'bad', text: 'this phone did not let the page keep your words' });
    }
  }, [name]);

  /** the store into the box's copy. The box merges: a write never takes a point away */
  const save = useCallback(
    async (leaving = false) => {
      const o = owed.current;
      if (!name || !o.dirty || o.busy) return;
      o.dirty = false;
      o.busy = true;
      try {
        const r = await fetch(copyUrl(name), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ store: store.current }),
          keepalive: leaving,
        });
        if (!r.ok) throw new Error(`${r.status}`);
      } catch {
        o.dirty = true;
        o.due = Date.now() + SAVE_RETRY_MS;
      }
      o.busy = false;
    },
    [name]
  );

  const owe = useCallback(() => {
    owed.current.dirty = true;
    owed.current.due = Date.now() + SAVE_QUIET_MS;
  }, []);

  /** read every box into the store, keep it, and say what still waits */
  const read = useCallback(() => {
    if (!name || !boxes.current.size) return;
    let changed = false;
    for (const [id, { box, note }] of boxes.current) {
      const t = box.value;
      const was = store.current[id];
      if (t !== (was?.t ?? '')) {
        store.current[id] = { ...was, t, at: Date.now() };
        changed = true;
      }
      const sent = store.current[id]?.sent;
      const word =
        sent === undefined
          ? ''
          : t.trim() === sent
            ? 'sent ✓'
            : t.trim()
              ? 'changed, not sent'
              : '';
      if (note.textContent !== word) note.textContent = word;
      const h = `${box.scrollHeight + 2}px`;
      if (box.scrollHeight + 2 > box.offsetHeight) box.style.height = h;
    }
    if (changed) {
      keep();
      owe();
    }
    const next = pendingBatches(points.current, store.current);
    setWaiting((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    if (changed) setSaid(null);
  }, [name, keep, owe]);

  const fit = useCallback(() => {
    const f = frame.current;
    const root = f?.contentDocument?.documentElement;
    if (!f || !root) return;
    const h = `${Math.ceil(root.getBoundingClientRect().height)}px`;
    if (f.style.height !== h) f.style.height = h;
  }, []);

  /** the frame has the page: put the boxes in */
  const dress = useCallback(() => {
    const doc = frame.current?.contentDocument;
    // half a page (a slow line, a busy phone): boxes put in now would leave the points still to come
    // without one for good. The timer and the load event come back.
    if (!doc?.body || !name || doc.readyState === 'loading') return;
    const marked = [...doc.querySelectorAll<HTMLElement>('[data-comment]')];
    if (doc.URL === 'about:blank' || doc.querySelector('.ygg-c')) return; // not the page yet, or done
    // it says it marks points and none of them is one: the field for the whole page
    if (!marked.some((el) => pointId(el.dataset.comment)))
      return setWhole({ name, at: {}, to: main });
    store.current = mergeStores(parseStore(localStorage.getItem(storeKey(name))), kept.current);
    keep();
    // words this phone holds and the box does not (written before the box kept any, or offline)
    if (!storeWithin(store.current, kept.current)) owe();
    points.current = [];
    boxes.current.clear();
    // the frame is as tall as the page: a page sized by the screen (height:100%, min-height:100vh)
    // would be cut, or grow the frame for ever
    for (const el of [doc.documentElement, doc.body]) {
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('min-height', '0', 'important');
    }
    for (const el of marked) {
      const id = pointId(el.dataset.comment);
      if (!id || boxes.current.has(id)) continue;
      const wrap = doc.createElement('div');
      wrap.className = 'ygg-c';
      wrap.style.cssText = WRAP_CSS;
      const box = doc.createElement('textarea');
      box.style.cssText = BOX_CSS;
      box.rows = 1;
      box.maxLength = COMMENT_MAX;
      box.placeholder = `your comment on ${id}`;
      box.setAttribute('aria-label', `comment on point ${id}`);
      box.dataset.point = id;
      box.value = store.current[id]?.t ?? '';
      const note = doc.createElement('small');
      note.style.cssText = NOTE_CSS;
      wrap.append(box, note);
      el.after(wrap);
      boxes.current.set(id, { box, note });
      points.current.push({ id, to: targetOf(el.dataset.commentTo, main) });
    }
    const css = doc.defaultView!.getComputedStyle(doc.body);
    setSkin({ bg: css.backgroundColor, ink: css.color, font: css.fontFamily });
    setCount(boxes.current.size);
    read();
    fit();
  }, [name, main, read, fit, keep, owe]);

  useEffect(() => {
    if (!name) return;
    const tick = () => {
      dress(); // the load event can come before this component listens: the timer catches it up
      read();
      fit();
      if (Date.now() >= owed.current.due) void save();
    };
    const t = setInterval(tick, TICK_MS);
    // a reload or a tap away between two ticks
    const away = () => {
      read();
      void save(true);
    };
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', away);
    return () => {
      clearInterval(t);
      window.removeEventListener('pagehide', away);
      document.removeEventListener('visibilitychange', away);
      away();
    };
  }, [name, dress, read, fit, save]);

  async function send() {
    read();
    const batches = pendingBatches(points.current, store.current);
    if (!batches.length) return;
    setSending(true);
    setSaid(null);
    const done: string[] = [];
    let failed = '';
    for (const b of batches) {
      let to = b.to;
      let text = commentsMessage(name, b.items);
      let r = await post(to, text, sendKey(name, to, text));
      if (r.gone && to !== DEFAULT_TARGET) {
        text = commentsMessage(name, b.items, to);
        to = DEFAULT_TARGET;
        r = await post(to, text, sendKey(name, to, text));
      }
      if (!r.ok) {
        failed = `not sent to ${targetLabel(to)}: ${r.why}`;
        continue;
      }
      // what went, not what the box holds by now
      for (const i of b.items)
        store.current[i.id] = { t: store.current[i.id]?.t ?? i.text, sent: i.text, at: Date.now() };
      dropKey(name, to);
      done.push(targetLabel(to));
    }
    keep();
    if (done.length) {
      owe();
      owed.current.due = 0;
    }
    read();
    setSaid(
      failed
        ? { tone: 'bad', text: `${failed}. Your words are kept — tap again.` }
        : { tone: 'ok', text: `sent to ${[...new Set(done)].join(', ')} · ${clock()}` }
    );
    setSending(false);
  }

  if (whole) return <ArtifactCommentWhole {...whole} />;
  if (problem)
    return (
      <main className="mx-auto max-w-md px-3 py-6 text-[13px]" data-testid="comments-problem">
        {problem}
      </main>
    );

  const targets = [
    ...new Set((waiting.length ? waiting.map((b) => b.to) : [main]).map(targetLabel)),
  ];
  const n = waiting.reduce((sum, b) => sum + b.items.length, 0);
  return (
    <main
      className="min-h-dvh w-full"
      data-testid="comments-view"
      style={{
        background: skin?.bg,
        color: skin?.ink,
        fontFamily: skin?.font,
        colorScheme: 'light dark',
      }}
    >
      {name && (
        <iframe
          ref={frame}
          data-testid="comments-page"
          // allow-same-origin and NOT allow-scripts: the page's own code never runs; the load rides
          // the pinned channel (as the chat's previews)
          sandbox="allow-same-origin"
          src={`/api/artifact/${name}?plain=1`}
          title={name}
          scrolling="no"
          onLoad={() => {
            dress();
            fit();
          }}
          className="block h-dvh w-full border-0"
          style={{ colorScheme: 'light dark' }}
        />
      )}
      {skin && count > 0 && (
        <div className="mx-auto max-w-[640px] px-[14px] pb-16">
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || n === 0}
            data-testid="comments-send"
            className="block min-h-12 w-full rounded-xl border px-3 text-[16px] font-bold"
            style={
              n && !sending
                ? { background: skin.ink, color: skin.bg, borderColor: skin.ink }
                : { borderColor: 'currentColor', opacity: 0.55 }
            }
          >
            {sending
              ? 'sending…'
              : n
                ? `send back ${n} ${n === 1 ? 'comment' : 'comments'} to ${targets.join(', ')}`
                : `send back to ${targets.join(', ')}`}
          </button>
          <p
            className="mt-2 text-[13px]"
            data-testid="comments-said"
            data-tone={said?.tone}
            role="status"
          >
            {said?.text ?? (n ? '' : 'Write under a point, then send.')}
          </p>
        </div>
      )}
    </main>
  );
}
