'use client';

/** The comment field for a whole artifact and "send back" to the session that made it (MAIN when nobody
 *  knows which one did). It stands under every artifact the app shows on its own: the page view
 *  (components/app/artifact-comment-whole) and the artifacts page's viewer. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

/** what was in the field that stood here before this one, and whether it was being typed in */
export type Typed = { words: string; focus: boolean };

export function ArtifactCommentBar({
  name,
  at: { root, session },
  to = null,
  onLoaded,
  typed,
}: {
  name: string;
  at: Where;
  /** the session the page itself names, if it does */
  to?: string | null;
  /** the box has answered: a run-out sign-in is renewed by now */
  onLoaded?: () => void;
  typed?: Typed;
}) {
  const at = useMemo<Where>(() => ({ root, session }), [root, session]);
  const field = useRef<HTMLTextAreaElement>(null);
  const store = useRef<Store>({});
  const loaded = useRef(onLoaded);
  const before = useRef(typed);
  const [text, setText] = useState('');
  /** undefined = not known yet: nothing is sent before it is */
  const [maker, setMaker] = useState<Maker | null | undefined>();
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
    const was = before.current;
    before.current = undefined;
    setText(was?.words || (store.current[WHOLE]?.t ?? ''));
    if (was?.focus) field.current?.focus();
    void loadCopy(name, at).then((d) => {
      if (!here) return;
      loaded.current?.();
      setMaker(d.maker);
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

  const goal = to ?? maker?.session ?? DEFAULT_TARGET;
  const label = targetLabel(goal, maker);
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
    <div data-testid="comment-bar">
      <div className="flex items-end gap-2">
        <textarea
          ref={field}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSaid(null);
          }}
          rows={1}
          maxLength={COMMENT_MAX}
          placeholder="your comment"
          aria-label={`comment on ${name}`}
          data-testid="comment-field"
          className="block min-h-12 min-w-0 flex-1 resize-none border border-[var(--oz-border)] bg-transparent px-3 py-2.5 text-[16px]"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={!ready}
          data-testid="comments-send"
          className="min-h-12 shrink-0 border border-current px-3 text-[15px] font-bold disabled:opacity-50"
        >
          {sending ? 'sending…' : 'send back'}
        </button>
      </div>
      <p
        className="mt-1 truncate text-[12px] opacity-70 data-[tone]:whitespace-normal data-[tone]:opacity-100"
        data-testid="comments-said"
        data-tone={said?.tone}
        role="status"
      >
        {said?.text ?? (maker === undefined ? '…' : `to ${label}`)}
      </p>
    </div>
  );
}
