'use client';

/** The foot under an artifact and under the release schedule. It is a session's footer: the same classes
 *  (styles/brand.css: .oz-dock, .oz-k, .oz-ta) for the paper clip, the field and the send key, so what
 *  changes there changes here. Who gets the words stands in the empty field; a line under it comes only
 *  with something to say (sent, not sent, or a connection that is not end to end), so the pin's own caption
 *  stays off a page with this foot (§ comment foot). The view around it pads its sides by 12 px, as a
 *  session does. */
import type { ReactNode } from 'react';
import { AttachChips, AttachKey, filesOf } from '@/components/app/attach';
import { LineIcon } from '@/components/line-icon';
import { usePinFault } from '@/components/pin-state';
import type { Said } from '@/lib/artifact-comments-send';
import type { Files } from '@/lib/use-files';

/** the field grows with the words up to this, then scrolls: a session's field */
export const FIELD_MAX_PX = 96;

export function CommentFoot({
  id,
  children,
  files,
  to,
  n = 1,
  ready,
  sending,
  onSend,
  said,
  after,
}: {
  /** the test ids: `<id>-send`, `<id>-said` */
  id: string;
  /** the field */
  children: ReactNode;
  /** what goes with the words */
  files: Files;
  /** who gets it, as the key's name says it */
  to: string;
  /** how many comments go with one tap */
  n?: number;
  ready: boolean;
  sending: boolean;
  onSend: () => void;
  said: Said;
  after?: ReactNode;
}) {
  const fault = usePinFault();
  const line = said?.text ?? fault;
  return (
    <div
      className="oz-cfoot"
      onPaste={(e) => {
        const pasted = filesOf(e.clipboardData);
        if (!pasted.length) return;
        e.preventDefault();
        files.add(pasted);
      }}
    >
      <div className={files.files.length ? 'pt-2' : undefined}>
        <AttachChips files={files.files} onRetry={files.retry} onDrop={files.drop} />
      </div>
      <div className="oz-dock -mx-3 px-3">
        <AttachKey onFiles={files.add} disabled={!files.open} />
        {children}
        <button
          type="button"
          className="oz-k ok"
          onClick={onSend}
          disabled={!ready || !files.ready}
          aria-busy={sending}
          aria-label={n > 1 ? `send ${n} to ${to}` : `send to ${to}`}
          data-testid={`${id}-send`}
        >
          {n > 1 && <span>{n}</span>}
          <LineIcon name="send" size={16} />
        </button>
      </div>
      <p data-testid={`${id}-said`} data-tone={said?.tone} role="status">
        {line}
        {line && after}
      </p>
    </div>
  );
}
