'use client';

/** The field under the open release schedule: what the owner writes goes to home's MAIN, and one tap opens MAIN. It is
 *  bifrost's own, outside the app's sealed page: an app never sends a message in the owner's name. */
import { useEffect, useRef, useState } from 'react';
import { COMMENT_MAX, DEFAULT_TARGET } from '@/lib/artifact-comments';
import { type Said, clock, dropKey, post, sendKey } from '@/lib/artifact-comments-send';
import { scheduleMessage } from '@/lib/schedule-note';

const NAME = 'release-schedule';
const DRAFT = `ygg-comments:${NAME}:draft`;
/** the field grows with the words up to this, then scrolls */
const FIELD_MAX_PX = 120;

export function ScheduleNote({ onOpenMain }: { onOpenMain: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const words = text.trim();

  const write = (t: string) => {
    setText(t);
    try {
      localStorage.setItem(DRAFT, t);
    } catch {
      /* no storage: the words last as long as this page */
    }
  };
  useEffect(() => {
    try {
      setText(localStorage.getItem(DRAFT) || '');
    } catch {
      /* no storage */
    }
  }, []);
  useEffect(() => {
    const f = field.current;
    if (!f) return;
    f.style.height = 'auto';
    f.style.height = `${Math.min(f.scrollHeight + 2, FIELD_MAX_PX)}px`;
  }, [text]);

  async function send() {
    if (!words || sending) return;
    setSending(true);
    setSaid(null);
    const message = scheduleMessage(words);
    const r = await post(DEFAULT_TARGET, message, sendKey(NAME, DEFAULT_TARGET, message));
    if (r.ok) {
      dropKey(NAME, DEFAULT_TARGET);
      // words typed while it went stay
      if ((field.current?.value ?? '').trim() === words) write('');
      setSaid({ tone: 'ok', text: `sent to MAIN · ${clock()}` });
    } else setSaid({ tone: 'bad', text: `not sent: ${r.why}. Your words are kept, tap again.` });
    setSending(false);
  }

  return (
    <div className="oz-app-note" data-testid="schedule-note">
      <div className="f">
        <textarea
          ref={field}
          rows={1}
          value={text}
          onChange={(e) => {
            write(e.target.value);
            setSaid(null);
          }}
          maxLength={COMMENT_MAX}
          placeholder="ask about the schedule"
          aria-label="ask MAIN about the schedule"
          data-testid="schedule-field"
        />
        <button
          type="button"
          className="oz-k ok"
          onClick={() => void send()}
          disabled={!words || sending}
          data-testid="schedule-send"
        >
          {sending ? 'sending…' : 'send back'}
        </button>
      </div>
      <p data-testid="schedule-said" data-tone={said?.tone} role="status">
        {said?.text ?? 'to MAIN'}
        {said?.tone === 'ok' && (
          <button type="button" onClick={onOpenMain} data-testid="schedule-open-main">
            open MAIN
          </button>
        )}
      </p>
    </div>
  );
}
