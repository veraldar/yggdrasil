/* Service worker: notification clicks focus/open the session — and, once the phone is paired
 * through a trunk, the PINNED channel's door (lib/pinned.ts): every request for the box's data
 * (/api/* except /api/pair/*, and /rtc/*) — fetch, EventSource, <img>, <audio>, <iframe> — is
 * handed to a page that holds the pinned data channel, which carries it end to end. Nothing else
 * changes: the app shell and first contact (pairing) still come from the network. */

/* which worker a phone runs (diagnostics, the update spec): bump with every change here.
 * A new sw.js takes over AT ONCE — skipWaiting + clients.claim below, registered with
 * updateViaCache 'none' (the browser fetches sw.js past its HTTP cache on every page load and
 * every update() the app's FreshReload asks for). */
const SW_VERSION = '2026-12-05.1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  self.clients.claim();
  // this SW never caches the app shell — so any cache left by an older
  // SW (a precache era) is stale weight: purge everything that isn't ours
  try {
    const keep = ['bifrost-pin', SKIN_CACHE];
    await Promise.all((await caches.keys()).filter((k) => !keep.includes(k)).map((k) => caches.delete(k)));
  } catch {}
})()));

/* page id → its pinned-channel state: off | connecting | pinned | fallback | reconnecting | refused */
const pinStates = new Map();
/* the ids whose LAST announcement was 'pinned' (sync — the fetch handler must
 * decide without awaiting): a window that announces any other state, or is
 * gone (pagehide), leaves the set */
const pinnedIds = new Set();
const pinWaiters = new Map();
/* any page ever announced a pin: an unannounced page's requests wait for it (no leak at boot) */
let pinMode = null;
const MODE_KEY = '/__bifrost/pin-mode';

async function loadMode() {
  if (pinMode !== null) return pinMode;
  try {
    const r = await (await caches.open('bifrost-pin')).match(MODE_KEY);
    pinMode = r ? (await r.text()) === '1' : false;
  } catch {
    pinMode = false;
  }
  return pinMode;
}

function saveMode(on) {
  if (pinMode === on) return;
  pinMode = on;
  caches.open('bifrost-pin').then((c) => c.put(MODE_KEY, new Response(on ? '1' : '0'))).catch(() => {});
}

self.addEventListener('message', (e) => {
  if (e.data && e.data.bifrostSwVersion && e.ports && e.ports[0]) {
    e.ports[0].postMessage(SW_VERSION);
    return;
  }
  // a page of the app is up and listening (lib/diag.ts): what this worker noted since
  if (e.data && e.data.bifrostSwNotesPlease && e.source) {
    e.waitUntil(deliverNotes(e.source));
    return;
  }
  // a page stepping aside for this worker (lib/sw-swap.ts): take over now
  if (e.data && e.data.bifrostSkipWaiting) {
    self.skipWaiting();
    return;
  }
  if (e.data && e.data.bifrostPinGone && e.source) {
    // the page is going away (close, navigate): it cannot carry a tunnel any more
    pinnedIds.delete(e.source.id);
    pinStates.delete(e.source.id);
    for (const w of pinWaiters.get(e.source.id) || []) w();
    pinWaiters.delete(e.source.id);
    return;
  }
  const s = e.data && e.data.bifrostPin;
  if (!s || !e.source) return;
  pinStates.set(e.source.id, s);
  if (s === 'pinned') pinnedIds.add(e.source.id);
  else pinnedIds.delete(e.source.id);
  saveMode(s !== 'off');
  for (const w of pinWaiters.get(e.source.id) || []) w();
  pinWaiters.delete(e.source.id);
  if (s === 'pinned') for (const w of pinWaiters.get('*') || []) w();
  if (s === 'pinned') pinWaiters.delete('*');
});

/* The skin's pack files (components/skin): /api/file/<sha256>?…&cache=skin. The hash names the
 * bytes, so they are kept for good, cache-first: the second open of the skin needs no network, and
 * a 2.5 MB model never rides the pinned channel twice. lib/skin3d/pack.ts prunes the files a new
 * pack no longer names. Nothing else is cached by this worker. */
const SKIN_CACHE = 'ygg-skin-v1';
const SKIN_FILE = /^\/api\/file\/[0-9a-f]{64}$/;

async function viaSkinCache(e) {
  const c = await caches.open(SKIN_CACHE).catch(() => null);
  const hit = c && (await c.match(e.request.url).catch(() => null));
  if (hit) return hit;
  const res = await viaPinned(e);
  if (c && res.status === 200 && !res.headers.get('content-range')) {
    e.waitUntil(c.put(e.request.url, res.clone()).catch(() => {}));
  }
  return res;
}

const tunnelled = (p) =>
  (p.startsWith('/api/') && !p.startsWith('/api/pair')) || p === '/rtc' || p.startsWith('/rtc/');

function waitState(id, ms) {
  return new Promise((done) => {
    const list = pinWaiters.get(id) || [];
    list.push(done);
    pinWaiters.set(id, list);
    setTimeout(done, ms);
  });
}

async function pinnedClient(id) {
  if (pinStates.get(id) === 'pinned') {
    const c = await self.clients.get(id);
    if (c) return c;
  }
  for (const c of await self.clients.matchAll({ type: 'window' })) {
    if (pinStates.get(c.id) === 'pinned') return c;
  }
  return null;
}

const refused = (why) =>
  new Response(JSON.stringify({ error: 'pin-refused', why }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'x-bifrost-via': 'refused' },
  });
/* the page had the channel and lost it (the box restarting): the request is not sent at all —
 * never to the trunk's TLS; the page opens the channel again and the app retries */
const reconnecting = () =>
  new Response(JSON.stringify({ error: 'pin-reconnecting', why: 'the pinned channel is coming back' }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'x-bifrost-via': 'reconnecting', 'retry-after': '1' },
  });

/** a load whose client cannot own a pin channel — waiting for its state is a 10 s burn
 *  for an announcement that will never come:
 *   · a frame (destination 'iframe'; sandboxed artifact frames run no scripts), or a
 *     sub-resource of one (the frame's own clientId, frameType 'nested');
 *   · a top-level page under /api/* — an opened artifact (new tab, address bar, the
 *     preview's corner button): its document is the artifact's, the app never loads
 *     there, so its client (the navigation's resultingClientId) never posts bifrostPin —
 *     and the media inside it (its clientId, frameType 'top-level', url under /api/*).
 *  These ride any pinned window's channel at once; with none (fallback, unpaired, a
 *  first load before any announcement) the network, as ever. */
async function isChannelless(e) {
  const d = e.request.destination;
  if (d === 'iframe') return true;
  if (d === 'document') {
    try {
      return new URL(e.request.url).pathname.startsWith('/api/');
    } catch {
      return false;
    }
  }
  if (!e.clientId) return false;
  try {
    const c = await self.clients.get(e.clientId);
    if (!c) return false;
    if (c.frameType === 'nested') return true;
    if (c.frameType === 'top-level') {
      try {
        return new URL(c.url).pathname.startsWith('/api/');
      } catch {
        return false;
      }
    }
  } catch {
    /* fall through */
  }
  return false;
}

async function viaPinned(e) {
  const id = e.clientId || e.resultingClientId || '';
  if (!(await loadMode())) return fetch(e.request);
  const channelless = await isChannelless(e);
  if (channelless) {
    if (!(await pinnedClient(id))) {
      // a live window held the channel and is gone (or was never announced to
      // this worker): its ids are stale — drop them. A DOCUMENT must not ride a
      // synthetic fetch from here: its SameSite=Strict cookie is withheld (the
      // client is no document — Chromium only sends it on the browser's own
      // navigation), so the gate answers 401 and the tab dies at /pair (the
      // owner's 11-28 artifact hang). A 302 back to itself hands the load to
      // the browser: the retry is a fresh navigation with the cookie — and
      // with the stale ids cleared this worker does not intercept it again.
      for (const cid of [...pinnedIds]) pinnedIds.delete(cid);
      if (e.request.mode === 'navigate') {
        const url = new URL(e.request.url);
        return Response.redirect(new URL(url.pathname + url.search, self.location.origin).href, 302);
      }
      return fetch(e.request);
    }
  } else {
    // a page still opening its channel: its requests wait (bounded) — never the network first
    for (let i = 0; i < 2; i++) {
      const s = pinStates.get(id);
      if (s === 'connecting' || s === 'reconnecting' || (s === undefined && id && i === 0))
        await waitState(id, 10000);
      else break;
    }
  }
  const own = pinStates.get(id);
  const u = new URL(e.request.url);
  if (own === 'refused') return refused('the box key did not match the pairing QR');
  if (!channelless && own === 'reconnecting' && !(await pinnedClient(id))) return reconnecting();
  const c = await pinnedClient(id);
  if (!c) {
    if ([...pinStates.values()].includes('refused'))
      return refused('the box key did not match the pairing QR');
    // the set said pinned, but no live window holds a channel (a crash ate the
    // pagehide): the ids are stale — drop them, and hand a DOCUMENT back to the
    // browser as a redirect: the retry is a fresh navigation the worker does not
    // intercept (pinnedIds now empty), so the browser fetches it itself — with
    // the SameSite cookie a synthetic fetch here can never carry.
    for (const cid of [...pinnedIds]) pinnedIds.delete(cid);
    if (e.request.mode === 'navigate')
      return Response.redirect(new URL(u.pathname + u.search, self.location.origin).href, 302);
    return fetch(e.request);
  }
  const headers = [];
  e.request.headers.forEach((v, k) => headers.push([k, v]));
  // sec-fetch-dest is unreadable in a fetch event (Chromium hides it from
  // request.headers) — stamp e.request.destination so the route distinguishes
  // document opens from iframe loads over the pinned tunnel.
  if (e.request.destination) headers.push(['x-bifrost-dest', e.request.destination]);
  // THE BODY IS READ FROM A CLONE (owner 11-29, 10:01): the tunnel carrier
  // can stay silent (the pinned channel is flapping) and this worker then
  // hands the request to the network — with a CONSUMED body that fetch dies
  // instantly ("TypeError: Failed to fetch" ~4s after the tap: upload,
  // fix-it PATCH and prompt, everything with a body). The fallback must get
  // the request UNREAD — so the original is never touched here.
  const raw = e.request.clone();
  const hasBody = !['GET', 'HEAD'].includes(e.request.method);
  const body = hasBody ? await raw.arrayBuffer() : null;
  // ONE ID FOR BOTH COPIES (integrator 11-29): a tunnel that delivered the request but lost its
  // answer, then the network fallback below, would run it twice (a message twice, a second
  // session). The app runs an id once and answers the copy with the first result (lib/idem.ts).
  const idem = hasBody && !e.request.headers.has('x-bifrost-idem') ? newIdem() : '';
  if (idem) headers.push(['x-bifrost-idem', idem]);
  const ch = new MessageChannel();
  const answer = new Promise((done) => {
    ch.port1.onmessage = (m) => done(m.data);
    setTimeout(() => done({ state: 'no-answer' }), 4_000);
  });
  const t0 = Date.now();
  c.postMessage({ bifrostTunnel: { method: e.request.method, url: u.pathname + u.search, headers, body } }, [
    ch.port2,
  ]);
  const a = await answer;
  const doc = e.request.mode === 'navigate' && e.request.destination === 'document';
  if (a && typeof a.status === 'number') {
    const init = { status: a.status, statusText: a.statusText || '', headers: a.headers };
    if (doc && a.body) {
      const head = Date.now() - t0;
      const bytes = await whole(a.body, DOC_BODY_MS);
      if (!bytes) {
        await note(`doc ${u.pathname} ${a.status}: the pinned channel did not bring the whole body (head ${head} ms, ${Date.now() - t0} ms) — the browser's own load`);
        return ownNavigation(u);
      }
      await note(`doc ${u.pathname} ${a.status} ${bytes.byteLength} B via pinned: head ${head} ms, whole ${Date.now() - t0} ms`);
      return new Response(bytes, init);
    }
    return new Response(a.body || null, init);
  }
  if (a && a.state === 'refused') return refused('the box key did not match the pairing QR');
  if (a && a.state === 'reconnecting') return reconnecting();
  if (doc) {
    await note(`doc ${u.pathname}: the pinned channel did not answer (${a && a.state}, ${Date.now() - t0} ms) — the browser's own load`);
    return ownNavigation(u);
  }
  // the channel could not carry it: the trunk's TLS, as before — the same request id with it
  if (idem && e.request.mode !== 'navigate') {
    const h = new Headers(e.request.headers);
    h.set('x-bifrost-idem', idem);
    return fetch(new Request(e.request, { headers: h }));
  }
  return fetch(e.request);
}

/* A TOP-LEVEL DOCUMENT is answered only once its body is here WHOLE (owner 12-04 08:09:13: the
 * gallery's "open skins-pitch.html", 53 KB, never came up; the bridge meter: the page streamed in
 * 456 ms `via tunnel`, and in the same millisecond the phone's pinned channel ended). The carrier
 * is a window holding the pinned channel — when the tap was in that window (every in-place open:
 * the gallery's and the chat's corner keys, a chat link), the navigation REPLACES the carrier. A
 * navigation commits on its answer's head: the carrier unloads, closes its channel, and the body —
 * a stream it was still feeding — never completes. Read here, whole, while the carrier still lives
 * (nothing commits before this answers), then answered: the document no longer depends on it.
 * A ~70 B page rode in with its head, which is why only big pages hung. */
const DOC_BODY_MS = 20_000;
async function whole(body, ms) {
  const reader = body.getReader();
  const parts = [];
  let n = 0;
  let timer;
  const late = new Promise((done) => (timer = setTimeout(() => done('late'), ms)));
  try {
    for (;;) {
      const r = await Promise.race([reader.read(), late]);
      if (r === 'late') {
        reader.cancel().catch(() => {});
        return null;
      }
      if (r.done) break;
      parts.push(r.value);
      n += r.value.byteLength;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/* what this worker did with a document it was asked for, for the phone's diag log (lib/diag.ts
 * writes it; the box keeps it under .diag/): the next "it never opened" reads from there. Kept here
 * — and in the cache: an idle worker is stopped — until a page of the app asks for them (diag's
 * init): the window that tapped is leaving, and what it sends on its way out rides the very channel
 * it is closing. Each carries its own time. */
const NOTES_KEY = '/__bifrost/notes';
let notes = null;
async function loadNotes() {
  if (notes) return notes;
  try {
    const r = await (await caches.open('bifrost-pin')).match(NOTES_KEY);
    notes = r ? await r.json() : [];
  } catch {
    notes = [];
  }
  return notes;
}
function saveNotes() {
  const copy = JSON.stringify(notes || []);
  caches.open('bifrost-pin').then((c) => c.put(NOTES_KEY, new Response(copy))).catch(() => {});
}
async function note(text) {
  const n = await loadNotes();
  n.push(`${new Date().toISOString()} ${text}`);
  if (n.length > 20) n.splice(0, n.length - 20);
  saveNotes();
}
async function deliverNotes(c) {
  const n = await loadNotes();
  if (!n.length) return;
  c.postMessage({ bifrostSwNotes: n.splice(0) });
  saveNotes();
}

/* the browser's own navigation, which carries the page's cookie (a synthetic fetch from here never
 * does: the gate answers 401): the stale ids go, so the retry is not intercepted again */
function ownNavigation(u) {
  for (const cid of [...pinnedIds]) pinnedIds.delete(cid);
  return Response.redirect(new URL(u.pathname + u.search, self.location.origin).href, 302);
}

function newIdem() {
  try {
    return self.crypto.randomUUID().replace(/-/g, '');
  } catch {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin || !tunnelled(u.pathname)) return;
  /* A top-level document under /api/* (a tapped artifact, a corner-button tab):
   * intercepted ONLY while a live window holds the pinned channel — the tunnel
   * injects its own credential. With none, the event is left alone and the
   * browser fetches the document ITSELF: a navigation carries the
   * SameSite=Strict cookie; a synthetic fetch from the worker does not (its
   * client is not a document — Chromium withholds the cookie), so the gate
   * answered 401 and the tap died at a /pair dead end (the owner's 11-28 hang:
   * the bridge meter's `stream api.artifact missing … via edge` rows beside
   * happy `via tunnel` rows).
   * A phone in the refused state stays refused: nothing goes to the network. */
  if (e.request.mode === 'navigate') {
    if ([...pinStates.values()].includes('refused'))
      return e.respondWith(refused('the box key did not match the pairing QR'));
    if (!pinnedIds.size) return;
  }
  if (e.request.method === 'GET' && SKIN_FILE.test(u.pathname) && u.searchParams.get('cache') === 'skin')
    return e.respondWith(viaSkinCache(e));
  e.respondWith(viaPinned(e));
});

/* Web Push: the proxy fires this the moment a run finishes — works even
 * when Chrome froze the page (in-page Notification() can't). */
self.addEventListener('push', (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    /* plain-text or empty payload */
  }
  e.waitUntil(
    self.registration.showNotification(data.title || 'bifrost', {
      body: data.body || 'replied',
      tag: data.tag || 'oz-reply',
      icon: '/favicon.ico',
      data: { slug: data.slug },
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const slug = (e.notification.data || {}).slug;
  e.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) {
        if (slug && c.url.includes(`/session/${slug}`)) return c.focus();
      }
      for (const c of all) {
        if ('focus' in c) {
          // c.navigate() PUSHES an entry: from the artifacts gallery, back out of the session then
          // landed on the gallery (owner 11-29). The app page walks its own history (lib/back-nav.ts
          // openSessionFrom); a page that does not answer (an artifact document) is navigated.
          if (slug) {
            const ch = new MessageChannel();
            const acked = new Promise((res) => {
              ch.port1.onmessage = () => res(true);
              setTimeout(() => res(false), 800);
            });
            try {
              c.postMessage({ bifrostOpenSession: slug }, [ch.port2]);
            } catch {
              /* falls to navigate */
            }
            if (!(await acked)) c.navigate(`/session/${slug}`).catch(() => {});
          }
          return c.focus();
        }
      }
      return self.clients.openWindow(slug ? `/session/${slug}` : '/');
    })()
  );
});
