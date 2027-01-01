'use client';

/** /artifacts/comments?name=<page>.html — an artifact page with a box under each point and one
 *  "send back" at its end (lib/artifact-comments says which pages and which points).
 *
 *  The page stays in a script-free frame (sandbox="allow-same-origin"): the boxes are put into its
 *  document from here and read from here on a short timer, so nothing has to run inside it. The frame
 *  is as tall as the page, so the screen scrolls as one page; the app's own bar, a field for the page as
 *  a whole and the send key, stays at the foot of the screen. The words are kept in localStorage as they
 *  are typed, and a copy on the box (/api/artifact-comments), so a phone with an emptied cache — or the
 *  other address of the app — shows them again. A page that marks no points of its own gets the bar alone
 *  (components/app/artifact-comment-whole). */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Typed } from '@/components/app/artifact-comment-bar';
import { ArtifactCommentWhole } from '@/components/app/artifact-comment-whole';
import { CommentFoot, FIELD_MAX_PX } from '@/components/app/comment-foot';
import {
  type Batch,
  COMMENT_MAX,
  DEFAULT_TARGET,
  FILES_ONLY,
  type Maker,
  type Point,
  type Store,
  WHOLE,
  type Where,
  type Whose,
  answerOf,
  answersLine,
  commentsMessage,
  commentsTarget,
  goalLabel,
  goalOf,
  isPage,
  marksPoints,
  mergeStores,
  notSent,
  parseStore,
  pendingBatches,
  pointId,
  storeWithin,
  targetOf,
  whereOf,
} from '@/lib/artifact-comments';
import { framedPage } from '@/lib/artifact-comments-frame';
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
import { useFiles } from '@/lib/use-files';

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

export function ArtifactCommentsScreen() {
  const frame = useRef<HTMLIFrameElement>(null);
  const wholeBox = useRef<HTMLTextAreaElement>(null);
  const store = useRef<Store>({});
  /** the box's copy as it was at the load */
  const kept = useRef<Store>({});
  /** words the box's copy does not hold yet; when to write them */
  const owed = useRef({ dirty: false, busy: false, due: 0 });
  const points = useRef<Point[]>([]);
  const boxes = useRef(new Map<string, { box: HTMLTextAreaElement; note: HTMLElement | null }>());
  /** the points answered by a tap: their radios, the one that was on when last looked at, and the one the
   *  page itself had on */
  const taps = useRef(
    new Map<string, { radios: HTMLInputElement[]; on?: HTMLInputElement; own?: HTMLInputElement }>()
  );
  const [name, setName] = useState('');
  const [main, setMain] = useState(DEFAULT_TARGET);
  const [maker, setMaker] = useState<Maker | null>(null);
  /** a page that lies here but is another root's names sessions of that root: all of it goes to that root's MAIN
   *  (`maker`), and to nobody while that, or whose page it is, is not known here (goalOf) */
  const [of, setOf] = useState<Whose>({});
  const label = (to: string) => goalLabel(of, to, maker);
  const [problem, setProblem] = useState('');
  const [whole, setWhole] = useState<{
    name: string;
    at: Where;
    to: string | null;
    ask?: string;
    typed?: Typed;
  } | null>(null);
  /** the other view takes over the field: what was typed in this one goes along */
  const openWhole = useCallback(
    (w: { name: string; at: Where; to: string | null; ask?: string }) => {
      const f = wholeBox.current;
      setWhole({
        ...w,
        typed: { words: f?.value ?? '', focus: !!f && document.activeElement === f },
      });
    },
    []
  );
  /** the page's own ground, for a page shorter than the screen */
  const [ground, setGround] = useState('');
  const [waiting, setWaiting] = useState<Batch[]>([]);
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  /** the page is there and its points are known: until then another view may still take over the foot */
  const [dressed, setDressed] = useState(false);
  const files = useFiles(dressed ? storeKey(name) : '', (text) => setSaid({ tone: 'bad', text }));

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
      return openWhole({ name: n, at, to: null, ask: q.get('ask') || '' });
    let live = true;
    fetch(`/api/artifact/${n}?plain=1`, { headers: { accept: '*/*' }, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? 'no such page' : `error ${r.status}`);
        const text = await r.text();
        const to = commentsTarget(text);
        if (!to || !marksPoints(text)) return live && openWhole({ name: n, at, to });
        const copy = await loadCopy(n);
        if (!live) return;
        kept.current = copy.store;
        setMaker(copy.maker);
        setOf(copy.of);
        setMain(to);
        setName(n);
      })
      .catch((e: Error) => live && setProblem(e.message || 'no connection'));
    return () => {
      live = false;
    };
  }, [openWhole]);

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
      if (note && note.textContent !== word) note.textContent = word;
      const h = `${box.scrollHeight + 2}px`;
      if (box.scrollHeight + 2 > box.offsetHeight) box.style.height = h;
    }
    for (const [id, tap] of taps.current) {
      let on = tap.radios.find((r) => r.checked);
      if (on === tap.on) continue;
      const sent = store.current[id]?.sent;
      if (!answerOf(on?.value)) {
        // taken back: what he sent last, else what the page had
        on = tap.radios.find((r) => r.value === sent) ?? tap.own ?? on;
        if (on) on.checked = true;
      }
      tap.on = on;
      // back on what the page had, with nothing sent since: no news
      const t = on === tap.own && sent === undefined ? '' : (answerOf(on?.value) ?? '');
      store.current[id] = { ...store.current[id], t, at: Date.now() };
      changed = true;
    }
    if (changed) {
      keep();
      owe();
    }
    const next = pendingBatches(points.current, store.current);
    // the page says "send" at the points that wait for it
    const root = frame.current?.contentDocument?.documentElement;
    if (root) root.dataset.pending = next.flatMap((b) => b.ids).join(' ');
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
    const doc = framedPage(frame.current);
    // half a page (a slow line, a busy phone): boxes put in now would leave the points still to come
    // without one for good. The timer and the load event come back.
    if (!doc?.body || !name || doc.readyState === 'loading') return;
    const marked = [...doc.querySelectorAll<HTMLElement>('[data-comment]')];
    if (doc.documentElement.dataset.taps) return; // done
    // it says it marks points and none of them is one: the field for the whole page
    if (!marked.some((el) => pointId(el.dataset.comment)))
      return openWhole({ name, at: {}, to: main });
    store.current = mergeStores(parseStore(localStorage.getItem(storeKey(name))), kept.current);
    keep();
    // words this phone holds and the box does not (written before the box kept any, or offline)
    if (!storeWithin(store.current, kept.current)) owe();
    points.current = [];
    boxes.current.clear();
    taps.current.clear();
    // the page can say "send" where it would say "write" to an app that takes no taps
    doc.documentElement.dataset.taps = 'on';
    // the frame is as tall as the page: a page sized by the screen (height:100%, min-height:100vh)
    // would be cut, or grow the frame for ever
    for (const el of [doc.documentElement, doc.body]) {
      el.style.setProperty('height', 'auto', 'important');
      el.style.setProperty('min-height', '0', 'important');
    }
    const drafts: [id: string, words: string][] = [];
    for (const el of marked) {
      const id = pointId(el.dataset.comment);
      if (!id || boxes.current.has(id) || taps.current.has(id)) continue;
      const to = targetOf(el.dataset.commentTo, main);
      const radios = [
        ...doc.querySelectorAll<HTMLInputElement>(`input[type=radio][data-answer="${id}"]`),
      ].filter((r) => answerOf(r.value) !== null);
      if (radios.length) {
        const own = radios.find((r) => r.defaultChecked);
        const was = store.current[id];
        const kept = was?.t ? radios.find((r) => r.value === was.t) : undefined;
        if (kept) kept.checked = true;
        // words typed here before the point had keys: into the foot's field, where he sees them
        else if (was?.t.trim() && was.t.trim() !== was.sent) drafts.push([id, was.t]);
        // what is on now is the page's own or already kept: not a tap
        taps.current.set(id, { radios, on: radios.find((r) => r.checked), own });
        points.current.push({ id, to });
        continue;
      }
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
      points.current.push({ id, to });
    }
    // the foot names a tap before a quick thumb can send it
    doc.addEventListener('change', () => read());
    const css = doc.defaultView!.getComputedStyle(doc.body);
    setGround(css.backgroundColor);
    setDressed(true);
    if (wholeBox.current) {
      // words typed before the page was there stay
      const field = wholeBox.current;
      field.value ||= store.current[WHOLE]?.t ?? '';
      for (const [id, words] of drafts) {
        field.value += `${field.value && '\n'}${id}: ${words}`;
        store.current[id] = { ...store.current[id], t: '', at: Date.now() };
      }
      boxes.current.set(WHOLE, { box: wholeBox.current, note: null });
      points.current.push({ id: WHOLE, to: main });
    }
    read();
    fit();
    // the place the link named (#…), now that the boxes have their room
    if (location.hash) doc.location.replace(doc.URL.split('#')[0] + location.hash);
  }, [name, main, read, fit, keep, owe, openWhole]);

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
    const { refs } = files;
    if (!(pendingBatches(points.current, store.current).length || refs.length) || !files.ready)
      return;
    setSending(true);
    setSaid(null);
    // whose page it is, or that root's MAIN, was not found when the page opened: once more
    let now = { of, maker };
    if (!goalOf(of, main, maker)) {
      now = await loadCopy(name);
      setOf(now.of);
      setMaker(now.maker);
    }
    const goal = goalOf(now.of, main, now.maker);
    if (!goal) {
      setSaid({ tone: 'bad', text: notSent(now.of) });
      setSending(false);
      return;
    }
    const label = (to: string) => goalLabel(now.of, to, now.maker);
    const batches = pendingBatches(
      points.current.map((p) => ({ ...p, to: goalOf(now.of, p.to, now.maker) ?? goal })),
      store.current
    );
    // the files go where the page as a whole goes
    if (refs.length && !batches.some((b) => b.to === goal))
      batches.push({ to: goal, ids: [], items: [] });
    const done: string[] = [];
    let failed = '';
    for (const b of batches) {
      let to = b.to;
      const own = b.to === goal ? refs : [];
      const words = b.items.length ? b.items : [{ id: WHOLE, text: FILES_ONLY, changed: false }];
      let text = commentsMessage(name, words);
      let r = await post(to, text, sendKey(name, to, text, own), own);
      if (r.gone && !now.of.root && to !== DEFAULT_TARGET) {
        text = commentsMessage(name, words, to);
        to = DEFAULT_TARGET;
        r = await post(to, text, sendKey(name, to, text, own), own);
      }
      if (!r.ok) {
        failed = `not sent to ${label(to)}: ${r.why}`;
        continue;
      }
      files.sent(own);
      // what went, not what the box holds by now
      for (const i of b.items) {
        // a key tapped while it was on its way is weighed against what went, not against what was sent before
        const tap = taps.current.get(i.id);
        const t = tap ? (answerOf(tap.on?.value) ?? '') : (store.current[i.id]?.t ?? i.text);
        store.current[i.id] = { t, sent: i.text, at: Date.now() };
      }
      // the bar's field is empty for the next one, as under any other artifact
      const bar = wholeBox.current;
      const went = b.items.find((i) => i.id === WHOLE);
      if (bar && went && bar.value.trim() === went.text) {
        bar.value = '';
        bar.style.height = '';
        store.current[WHOLE] = { t: '', at: Date.now() };
      }
      dropKey(name, to);
      done.push(label(to));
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

  const targets = [...new Set((waiting.length ? waiting.map((b) => b.to) : [main]).map(label))];
  const tapped = answersLine(waiting, new Set(taps.current.keys()));
  const n = waiting.reduce((sum, b) => sum + b.items.length, 0);
  return (
    <main
      className="flex min-h-dvh w-full flex-col"
      data-testid="comments-view"
      style={{ background: ground || undefined }}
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
      {/* the same bar as under any other artifact, always on the screen: its field is for the page as a
          whole, its key sends that and every box */}
      <div
        className="sticky bottom-0 mt-auto bg-[var(--oz-bg)] px-3 pb-[max(var(--oz-gap),env(safe-area-inset-bottom))] text-[var(--oz-text)]"
        data-testid="comment-bar"
      >
        <CommentFoot
          id="comments"
          to={targets.join(', ')}
          n={n}
          files={files}
          ready={!sending && (n > 0 || files.files.length > 0)}
          sending={sending}
          onSend={() => void send()}
          said={
            tapped
              ? { tone: said?.tone ?? 'ok', text: said ? `${said.text} · ${tapped}` : tapped }
              : said
          }
        >
          <textarea
            ref={wholeBox}
            className="oz-ta"
            style={{ maxHeight: FIELD_MAX_PX }}
            rows={1}
            maxLength={COMMENT_MAX}
            placeholder={`comment to ${targets.join(', ')}`}
            aria-label={`comment on ${name}`}
            data-testid="comment-field"
          />
        </CommentFoot>
      </div>
    </main>
  );
}
