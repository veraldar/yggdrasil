'use client';

/** The comment field for a whole artifact and "send back" to the session that made it (MAIN when nobody
 *  knows which one did; for another root's page, that root's MAIN). It stands under every artifact the app
 *  shows on its own: the page view (components/app/artifact-comment-whole) and the artifacts page's viewer. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CommentFoot, FIELD_MAX_PX } from '@/components/app/comment-foot';
import {
  COMMENT_MAX,
  DEFAULT_TARGET,
  FILES_ONLY,
  type Maker,
  type Store,
  THEIR_MAIN,
  WHOLE,
  type Where,
  addressOf,
  commentsMessage,
  goalOf,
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
import { useFiles } from '@/lib/use-files';

/** the copy on the box: written once the typing has paused this long */
const SAVE_QUIET_MS = 800;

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
  /** the root whose page it is, when not this one's: a copy that lies here has no root in its link */
  const [owner, setOwner] = useState(root);
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const files = useFiles(storeKey(name, at), (text) => setSaid({ tone: 'bad', text }));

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
      setOwner(d.root ?? at.root);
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

  const goal = goalOf({ root: owner }, to, maker);
  const label = goal ? targetLabel(goal, maker) : THEIR_MAIN;
  const words = text.trim();
  const ready =
    (!!words || files.files.length > 0) && files.ready && !sending && maker !== undefined;

  async function send() {
    if (!ready) return;
    setSending(true);
    setSaid(null);
    // another root's MAIN was not found when the page opened (the brain was slow, the line was down): once more
    let target = goal;
    let where = label;
    if (!target) {
      const { maker: now } = await loadCopy(name, at);
      target = goalOf({ root: owner }, to, now);
      if (!target) {
        setSaid({
          tone: 'bad',
          text: `not sent: ${label} is not known here now. Your words are kept — tap again.`,
        });
        setSending(false);
        return;
      }
      setMaker(now);
      where = targetLabel(target, now);
    }
    const address = addressOf(name, at);
    const { refs } = files;
    const items = [{ id: WHOLE, text: words || FILES_ONLY, changed: false }];
    const go = async (who: string, gone?: string) => {
      const message = commentsMessage(address, items, gone);
      const r = await post(who, message, sendKey(address, who, message, refs), refs);
      if (r.ok) dropKey(address, who);
      return r;
    };
    let r = await go(target);
    // home's MAIN takes over for a session of home's only
    if (r.gone && !owner && target !== DEFAULT_TARGET) {
      where = targetLabel(DEFAULT_TARGET);
      r = await go(DEFAULT_TARGET, target);
    }
    if (r.ok) {
      // the field is empty for the next one; words typed while it went stay
      const left =
        (field.current?.value ?? '').trim() === words ? '' : (field.current?.value ?? '');
      files.sent(refs);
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
      <CommentFoot
        id="comments"
        files={files}
        to={label}
        ready={ready}
        sending={sending}
        onSend={() => void send()}
        said={said}
      >
        <textarea
          ref={field}
          className="oz-ta"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSaid(null);
          }}
          rows={1}
          maxLength={COMMENT_MAX}
          placeholder={maker === undefined ? 'comment' : `comment to ${label}`}
          aria-label={`comment on ${name}`}
          data-testid="comment-field"
        />
      </CommentFoot>
    </div>
  );
}
