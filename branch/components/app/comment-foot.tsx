'use client';

/** The foot under an artifact and under the release schedule: one field and a send key on one line. Who gets the
 *  words stands in the empty field; a second line comes only with something to say (sent, not sent, or a
 *  connection that is not end to end), so the pin's own caption stays off a page with this foot
 *  (styles/brand.css § comment foot). */
import type { ReactNode } from 'react';
import { LineIcon } from '@/components/line-icon';
import { usePinFault } from '@/components/pin-state';
import type { Said } from '@/lib/artifact-comments-send';

export function CommentFoot({
  id,
  children,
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
    <div className="oz-cfoot">
      <div className="f">
        {children}
        <button
          type="button"
          onClick={onSend}
          disabled={!ready}
          aria-busy={sending}
          aria-label={n > 1 ? `send ${n} to ${to}` : `send to ${to}`}
          data-testid={`${id}-send`}
        >
          {n > 1 && <span>{n}</span>}
          <LineIcon name="send" />
        </button>
      </div>
      <p data-testid={`${id}-said`} data-tone={said?.tone} role="status">
        {line}
        {line && after}
      </p>
    </div>
  );
}
