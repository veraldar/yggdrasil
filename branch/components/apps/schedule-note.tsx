'use client';

/** The field under the open release schedule: what the owner writes goes to home's MAIN, and one tap opens MAIN. It is
 *  bifrost's own, outside the app's sealed page: an app never sends a message in the owner's name. */
import { useEffect, useRef, useState } from 'react';
import { CommentFoot, FIELD_MAX_PX } from '@/components/app/comment-foot';
import { COMMENT_MAX, DEFAULT_TARGET, FILES_ONLY } from '@/lib/artifact-comments';
import { type Said, clock, dropKey, post, sendKey } from '@/lib/artifact-comments-send';
import { scheduleMessage } from '@/lib/schedule-note';
import { useFiles } from '@/lib/use-files';

const NAME = 'release-schedule';
const DRAFT = `ygg-comments:${NAME}:draft`;

export function ScheduleNote({ onOpenMain }: { onOpenMain: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const files = useFiles(DRAFT, (why) => setSaid({ tone: 'bad', text: why }));
  const words = text.trim();
  const ready = (!!words || files.files.length > 0) && files.ready && !sending;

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
    if (!ready) return;
    setSending(true);
    setSaid(null);
    const { refs } = files;
    const message = scheduleMessage(words || FILES_ONLY);
    const key = sendKey(NAME, DEFAULT_TARGET, message, refs);
    const r = await post(DEFAULT_TARGET, message, key, refs);
    if (r.ok) {
      dropKey(NAME, DEFAULT_TARGET);
      files.sent(refs);
      // words typed while it went stay
      if ((field.current?.value ?? '').trim() === words) write('');
      setSaid({ tone: 'ok', text: `sent to MAIN · ${clock()}` });
    } else setSaid({ tone: 'bad', text: `not sent: ${r.why}. Your words are kept, tap again.` });
    setSending(false);
  }

  return (
    <div className="oz-app-note" data-testid="schedule-note">
      <CommentFoot
        id="schedule"
        to="MAIN"
        files={files}
        ready={ready}
        sending={sending}
        onSend={() => void send()}
        said={said}
        after={
          said?.tone === 'ok' && (
            <button type="button" onClick={onOpenMain} data-testid="schedule-open-main">
              open MAIN
            </button>
          )
        }
      >
        <textarea
          ref={field}
          className="oz-ta"
          rows={1}
          value={text}
          onChange={(e) => {
            write(e.target.value);
            setSaid(null);
          }}
          maxLength={COMMENT_MAX}
          placeholder="question to MAIN"
          aria-label="ask MAIN about the schedule"
          data-testid="schedule-field"
        />
      </CommentFoot>
    </div>
  );
}
