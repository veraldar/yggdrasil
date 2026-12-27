'use client';

/** bifrost's own bottom sheet for apps (turn on, first use, what an update adds). It is bifrost's, never the app's: it
 *  stands over the page, outside every frame. The phone's back and a tap beside it close it. */
import { type ReactNode, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useOverlayEntry } from '@/lib/use-overlay-entry';

export function AppSheet({
  label,
  testId,
  onClose,
  children,
}: {
  label: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  useEffect(() => setBody(document.body), []);
  useOverlayEntry(true, onClose);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  if (!body) return null;
  return createPortal(
    <>
      <div className="oz-app-scrim" data-testid={`${testId}-scrim`} onClick={onClose} />
      <div className="oz-app-sheet" role="dialog" aria-modal="true" aria-label={label} data-testid={testId}>
        <span className="oz-htray-grab" aria-hidden="true" />
        {children}
      </div>
    </>,
    body
  );
}
