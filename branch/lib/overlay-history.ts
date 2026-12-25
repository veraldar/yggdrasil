/** Back closes what is open on top of the page (rev 2.8, ADDENDUM-16 c): the ⋮ menu, its sheets (details,
 *  context, search) and the artifacts viewer each take ONE history entry while they are up. The phone's
 *  back pops that entry and closes the topmost overlay; the page stays where it is.
 *
 *  One shared marker entry serves all open overlays (menu → sheet keeps it): it is pushed when the first
 *  overlay opens (same URL, the current state copy + `ozOv`, so Next's own popstate handler treats it as
 *  one of its entries and does not reload). A popstate that leaves the marker closes the topmost overlay
 *  and, if others are still open, pushes the marker again. An overlay that closes by itself (its own
 *  key, Esc, a choice) pops the marker with history.back() when it is still on top. Pure state machine
 *  at the top, browser glue below; `overlayCount()` / `overlayMarkerOn()` are for the e2e. */

type Closer = { id: number; close: () => void };
const stack: Closer[] = [];
let nextId = 1;
let markerOn = false;
let listening = false;
let pending = false;
/** our own history.back() is on its way: a marker is not pushed under it (the pop would take the new one) */
let backing = false;
let backTimer: ReturnType<typeof setTimeout> | undefined;

/** the marker entry is the one whose state says so */
export const OVERLAY_KEY = 'ozOv';

const onMarker = () => {
  try {
    return !!(
      window.history.state && (window.history.state as Record<string, unknown>)[OVERLAY_KEY]
    );
  } catch {
    return false;
  }
};

function pushMarker() {
  try {
    const st = (window.history.state ?? {}) as Record<string, unknown>;
    // `__NA` kept: Next lets such a push through and traverses to this same URL when it is popped (a no-op render)
    window.history.pushState({ ...st, [OVERLAY_KEY]: 1 }, '', window.location.href);
    markerOn = true;
  } catch {
    markerOn = false;
  }
}

/** after a burst of opens/closes: one marker while any overlay is up, none when all are closed */
function settle() {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    if (backing) return; // onPop settles again once the pop has landed
    if (stack.length > 0 && !markerOn) pushMarker();
    else if (stack.length === 0 && markerOn) {
      markerOn = false;
      // only pop what is still ours: a navigation that already moved on left its marker below (handled in onPop)
      if (onMarker()) {
        backing = true;
        clearTimeout(backTimer);
        backTimer = setTimeout(() => {
          backing = false;
          settle();
        }, 500);
        window.history.back();
      }
    }
  });
}

function onPop() {
  if (backing) {
    // the pop we asked for has landed
    backing = false;
    clearTimeout(backTimer);
    settle();
    return;
  }
  if (markerOn) {
    // we were on the marker and left it by back: close the topmost overlay
    markerOn = false;
    const top = stack.pop();
    if (top) {
      top.close();
      if (stack.length > 0) pushMarker();
    }
    return;
  }
  // forward onto a stale marker with nothing open (or a navigation that left it below): step over it
  if (onMarker() && stack.length === 0) window.history.back();
}

function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('popstate', onPop);
}

/** register an open overlay; returns the unregister (idempotent) */
export function registerOverlay(close: () => void): () => void {
  listen();
  const c: Closer = { id: nextId++, close };
  stack.push(c);
  settle();
  return () => {
    const i = stack.indexOf(c);
    if (i >= 0) stack.splice(i, 1);
    settle();
  };
}

/** a link inside an overlay leaves the page: it replaces the marker entry instead of stacking on it.
 *  Call from its click, before the navigation starts; returns true when a marker is there to replace. */
export function consumeOverlayMarker(): boolean {
  if (!markerOn || !onMarker()) return false;
  markerOn = false;
  return true;
}

export function overlayCount(): number {
  return stack.length;
}
export function overlayMarkerOn(): boolean {
  return markerOn;
}
