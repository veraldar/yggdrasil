'use client';

/**
 * The pinned channel's state, in one small honest line (lib/pinned.ts): is this phone's app
 * traffic end to end with the box, or on the trunk's TLS (the VPS can read it), or refused
 * (the box key did not match the pairing QR — someone in the middle; nothing is sent)?
 * Hidden when there is no pin (the box's own network, the tailnet).
 */
import { useEffect, useState } from 'react';
import { diagEvent } from '@/lib/diag';
import {
  PIN_CHANGED_ALARM,
  type PinState,
  RELOAD_KEY,
  bootPinned,
  onPinState,
  pinState,
  usePinState,
} from '@/lib/pinned';

// as early as the page's code runs: requests wait for the channel instead of leaking ahead of it
if (typeof window !== 'undefined') {
  bootPinned();
  // the channel's story in the phone's diagnostics: live 12-07 14:49–15:09Z it sat 20 min in
  // "reconnecting" and nothing said why (every retry's reason is the state's `why`)
  let last = '';
  onPinState((s, why) => {
    const line = why ? `${s} — ${why}` : s;
    if (line !== last) diagEvent('pin', line);
    last = line;
  });
  try {
    const r = JSON.parse(localStorage.getItem(RELOAD_KEY) || '{}');
    if (r.at && Date.now() - r.at < 60_000) diagEvent('pin', `reloaded by itself: ${r.why}`);
  } catch {
    /* nothing to say */
  }
}

const SAY: Record<PinState, string> = {
  off: '',
  connecting: 'pinning…',
  pinned: 'end to end',
  fallback: "via the trunk's TLS",
  reconnecting: 'reconnecting — nothing sent meanwhile',
  refused: 'box key mismatch — nothing sent',
};
/** the channel never opened on this page: the worker sends its requests over the trunk's TLS meanwhile */
const SAY_MISSED = "no channel yet — via the trunk's TLS";
/** only with the worker in charge: without it the page itself holds its requests (lib/pinned.ts inPage) */
const byWorker = () => typeof navigator !== 'undefined' && !!navigator.serviceWorker?.controller;

const wordsOf = (s: ReturnType<typeof usePinState>) =>
  s.state === 'refused' && s.why === PIN_CHANGED_ALARM
    ? PIN_CHANGED_ALARM
    : s.missed && byWorker()
      ? SAY_MISSED
      : SAY[s.state];

/** what is wrong with the road, or nothing: a page whose foot says it itself (components/app/comment-foot) */
export function usePinFault(): string {
  const s = usePinState();
  const fault = ['refused', 'reconnecting', 'fallback'].includes(s.state) || (s.missed && byWorker());
  return fault ? wordsOf(s) : '';
}

export function PinStateLine() {
  const s = usePinState();
  // /pair found this visitor is not paired (a phone that was, once, still holds its old pin): no road to name
  const [unpaired, setUnpaired] = useState(false);
  useEffect(() => {
    const on = () => setUnpaired(true);
    if (document.documentElement.dataset.unpaired) on();
    window.addEventListener('bifrost:unpaired', on);
    return () => window.removeEventListener('bifrost:unpaired', on);
  }, []);
  const text = wordsOf(s);
  return (
    // the look and the place are styles/brand.css § pin (a caption like the band's, and a spot
    // no page's chrome uses — on the front page, the roots' top-right corner)
    <div
      className="oz-pin"
      data-testid="pin-state"
      data-state={s.state}
      role={s.state === 'refused' ? 'alert' : undefined}
      title={s.why}
      hidden={s.state === 'off' || unpaired}
    >
      <i aria-hidden="true" />
      {text}
    </div>
  );
}
