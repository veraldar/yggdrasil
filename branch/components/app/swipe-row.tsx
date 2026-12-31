'use client';

import { useRef, useState } from 'react';

/** how far a finger drags before letting go acts (the row follows it to 96 px) */
const ACT = 64;
const MAX = 96;

/** what a swipe does: the word behind the row, and the act */
export type Swipe = { word: string; act: () => void };

/** Mobile-style swipe row (12-30): left closes, right keeps or reopens — no buttons. The row
 *  follows the finger over a zone that says what letting go does; short of the threshold it snaps
 *  back. A side with nothing to do does not move. A tap still opens. A row with neither (THE MAIN
 *  session) never drags. */
export function SwipeRow({
  onOpen,
  left,
  right,
  compact,
  unread,
  rs,
  children,
}: {
  onOpen: () => void;
  left?: Swipe;
  right?: Swipe;
  compact?: boolean;
  unread?: boolean;
  /** the row's state for the UI sets (edge draws it as a 3 px edge): working · asks · failed · quiet */
  rs?: string;
  children: React.ReactNode;
}) {
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const x0 = useRef(0);
  const moved = useRef(false);
  const captured = useRef(false);
  const cls = `oz-row ${compact ? 'compact' : ''} ${unread ? 'unread' : ''}`;

  if (!left && !right) {
    return (
      <div className="oz-sw" data-locked="">
        <button onClick={onOpen} className={cls} data-rs={rs}>
          {children}
        </button>
      </div>
    );
  }

  const stop = () => {
    setDragging(false);
    captured.current = false;
    setDx(0);
  };
  return (
    <div className="oz-sw">
      {dx < 0 && left && (
        <div className="oz-zone" aria-hidden="true">
          {left.word}
        </div>
      )}
      {dx > 0 && right && (
        <div className="oz-zone keep" aria-hidden="true">
          {right.word}
        </div>
      )}
      <button
        onClick={() => {
          if (!moved.current) onOpen();
        }}
        onKeyDown={(e) => {
          // no finger, same two acts
          if (e.key === 'ArrowLeft' && left) left.act();
          else if (e.key === 'ArrowRight' && right) right.act();
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary) return;
          x0.current = e.clientX;
          moved.current = false;
          captured.current = false;
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          const raw = e.clientX - x0.current;
          const d = Math.max(left ? -MAX : 0, Math.min(right ? MAX : 0, raw));
          if (Math.abs(d) > 6) {
            // capture only once horizontal drag intent is clear — a capture
            // on pointerdown would retarget taps to the row and break inner
            // click targets (the subs pill); once captured, the drag survives
            // crossing the row/screen edge instead of dying in pointerleave
            if (!captured.current) {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* pointer may be gone — drag continues best-effort */
              }
              captured.current = true;
            }
            moved.current = true;
          }
          setDx(d);
        }}
        onPointerUp={() => {
          const d = dx;
          stop();
          if (d < -ACT) left?.act();
          else if (d > ACT) right?.act();
        }}
        onPointerCancel={stop}
        onPointerLeave={() => {
          if (dragging && !captured.current) stop();
        }}
        style={{
          transform: `translateX(${dx}px)`,
          transition: dragging ? 'none' : 'transform 150ms ease-out',
          touchAction: 'pan-y',
        }}
        className={cls}
        data-rs={rs}
      >
        {children}
      </button>
    </div>
  );
}
