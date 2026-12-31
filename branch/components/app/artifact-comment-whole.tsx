'use client';

/** An artifact page as it is, with one comment field under it and "send back" to the session that made
 *  the page (MAIN when nobody knows which one did). Reached by the "comment" key every page carries when
 *  it is opened on its own (lib/artifact-comments, withCommentKey).
 *
 *  The page keeps a screen of its own above the field, so a slide deck or a page sized by the screen
 *  looks as it does alone. Its frame runs nothing (html, md) or is the sealed one (.live.html). */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  COMMENT_MAX,
  DEFAULT_TARGET,
  type Maker,
  type Store,
  WHOLE,
  type Where,
  addressOf,
  commentsMessage,
  mergeStores,
  parseStore,
  storeWithin,
  targetLabel,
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

/** the copy on the box: written once the typing has paused this long */
const SAVE_QUIET_MS = 800;
/** the field grows with the words up to this, then scrolls */
const FIELD_MAX_PX = 160;

function srcOf(name: string, at: Where, live: boolean): string {
  const [file, query = ''] = addressOf(name, at).split('?');
  const q = new URLSearchParams(query);
  q.set(live ? 'sealed' : 'plain', '1');
  if (/\.md$/i.test(name)) q.set('page', '1');
  return `/api/artifact/${file}?${q}`;
}

export function ArtifactCommentWhole({
  name,
  at,
  to,
}: {
  name: string;
  at: Where;
  /** the session the page itself names, if it does */
  to: string | null;
}) {
  const live = /\.live\.html$/i.test(name);
  const field = useRef<HTMLTextAreaElement>(null);
  const store = useRef<Store>({});
  const [text, setText] = useState('');
  /** undefined = not known yet: nothing is sent before it is */
  const [maker, setMaker] = useState<Maker | null | undefined>(to ? null : undefined);
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>(null);

  const keep = useCallback(
    (words: string, sent?: string) => {
      const was = store.current[WHOLE];
      const kept = sent ?? was?.sent;
      store.current[WHOLE] = {
        t: words,
        ...(kept !== undefined && { sent: kept }),
        at: Date.now(),
      };
      try {
        localStorage.setItem(storeKey(name, at), JSON.stringify(store.current));
      } catch {
        setSaid({ tone: 'bad', text: 'this phone did not let the page keep your words' });
      }
    },
    [name, at]
  );

  const save = useCallback(() => {
    if (at.root) return; // no copy here of another root's page
    void fetch(copyUrl(name), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ store: store.current }),
      keepalive: true,
    }).catch(() => {});
  }, [name, at]);

  useEffect(() => {
    let here = true;
    store.current = parseStore(localStorage.getItem(storeKey(name, at)));
    setText(store.current[WHOLE]?.t ?? '');
    document.title = name;
    void loadCopy(name, at).then((d) => {
      if (!here) return;
      if (!to) setMaker(d.maker);
      const mine = store.current;
      store.current = mergeStores(mine, d.store);
      // words typed while the copy was on its way are newer than it
      setText(store.current[WHOLE]?.t ?? '');
      if (!storeWithin(store.current, d.store)) save();
    });
    return () => {
      here = false;
    };
  }, [name, at, to, save]);

  useEffect(() => {
    const f = field.current;
    if (f) {
      f.style.height = 'auto';
      f.style.height = `${Math.min(f.scrollHeight + 2, FIELD_MAX_PX)}px`;
    }
    if (text === (store.current[WHOLE]?.t ?? '')) return;
    keep(text);
    const t = setTimeout(save, SAVE_QUIET_MS);
    return () => clearTimeout(t);
  }, [text, keep, save]);

  /** a link in the page leaves this view: inside the frame it would open under a field that still
   *  belongs to the page before it */
  const links = useCallback((e: React.SyntheticEvent<HTMLIFrameElement>) => {
    const doc = e.currentTarget.contentDocument; // null: the sealed frame, whose links lead nowhere
    doc?.addEventListener('click', (ev) => {
      const a = (ev.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.getAttribute('href')?.startsWith('#') || !/^https?:$/.test(a.protocol)) return;
      ev.preventDefault();
      if (a.target === '_blank') window.open(a.href, '_blank', 'noopener');
      else location.assign(a.href);
    });
  }, []);

  const goal = to ?? maker?.session ?? DEFAULT_TARGET;
  const label = to ? targetLabel(to) : (maker?.title ?? targetLabel(DEFAULT_TARGET));
  const words = text.trim();
  const ready = !!words && !sending && maker !== undefined;

  async function send() {
    if (!ready) return;
    setSending(true);
    setSaid(null);
    const address = addressOf(name, at);
    const items = [{ id: WHOLE, text: words, changed: false }];
    let where = label;
    const go = async (target: string, gone?: string) => {
      const message = commentsMessage(address, items, gone);
      const r = await post(target, message, sendKey(address, target, message));
      if (r.ok) dropKey(address, target);
      return r;
    };
    let r = await go(goal);
    if (r.gone && goal !== DEFAULT_TARGET) {
      where = targetLabel(DEFAULT_TARGET);
      r = await go(DEFAULT_TARGET, goal);
    }
    if (r.ok) {
      // the field is empty for the next one; words typed while it went stay
      const left =
        (field.current?.value ?? '').trim() === words ? '' : (field.current?.value ?? '');
      keep(left, words);
      setText(left);
      save();
      setSaid({ tone: 'ok', text: `sent to ${where} · ${clock()}` });
    } else {
      setSaid({
        tone: 'bad',
        text: `not sent to ${where}: ${r.why}. Your words are kept — tap again.`,
      });
    }
    setSending(false);
  }

  return (
    <main className="flex h-dvh w-full flex-col" data-testid="comment-whole">
      <iframe
        data-testid="comments-page"
        sandbox={live ? 'allow-scripts' : 'allow-same-origin'}
        allow=""
        referrerPolicy={live ? 'no-referrer' : undefined}
        src={srcOf(name, at, live)}
        title={name}
        onLoad={links}
        className="min-h-0 w-full flex-1 border-0 bg-white"
        style={{ colorScheme: 'light dark' }}
      />
      <div className="border-t border-[var(--oz-border)] px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <textarea
          ref={field}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSaid(null);
          }}
          rows={1}
          maxLength={COMMENT_MAX}
          placeholder="your comment on this page"
          aria-label="comment on this page"
          data-testid="comment-field"
          className="block w-full resize-none border border-[var(--oz-border)] bg-transparent px-3 py-2.5 text-[16px]"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={!ready}
          data-testid="comments-send"
          className="mt-2 block min-h-12 w-full truncate border border-current px-3 text-[15px] font-bold disabled:opacity-50"
        >
          {sending ? 'sending…' : maker === undefined ? 'send back' : `send back to ${label}`}
        </button>
        {said && (
          <p
            className="mt-1.5 text-[13px]"
            data-testid="comments-said"
            data-tone={said.tone}
            role="status"
          >
            {said.text}
          </p>
        )}
      </div>
    </main>
  );
}
