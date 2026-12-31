/* Service worker: notification clicks focus/open the session — and, once the phone is paired
 * through a trunk, the PINNED channel's door (lib/pinned.ts): every request for the box's data
 * (/api/* except /api/pair/*, and /rtc/*) — fetch, EventSource, <img>, <audio>, <iframe> — is
 * handed to a page that holds the pinned data channel, which carries it end to end. Nothing else
 * changes: the app shell and first contact (pairing) still come from the network. */

/* which worker a phone runs (diagnostics, the update spec): bump with every change here.
 * A new sw.js takes over AT ONCE — skipWaiting + clients.claim below, registered with
 * updateViaCache 'none' (the browser fetches sw.js past its HTTP cache on every page load and
 * every update() the app's FreshReload asks for). */
const SW_VERSION = '2026-12-31.2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  self.clients.claim();
  // this SW never caches the app shell — so any cache left by an older
  // SW (a precache era) is stale weight: purge everything that isn't ours
  try {
    const keep = 'bifrost-pin';
    await Promise.all((await caches.keys()).filter((k) => k !== keep).map((k) => caches.delete(k)));
  } catch {}
})()));

/* page id → its pinned-channel state: off | connecting | pinned | fallback | reconnecting | refused */
const pinStates = new Map();
/* the ids whose LAST announcement was 'pinned' (sync — the fetch handler must
 * decide without awaiting): a window that announces any other state, or is
 * gone (pagehide), leaves the set */
const pinnedIds = new Set();
const pinWaiters = new Map();
/* the pages that left (pagehide) with the channel, or waiting for it: a read such a page still has under
 * way is answered to nobody, so it is not sent at all — it went to the trunk's TLS (12-31: `GET /api/roots`
 * in the clear at the trunk, as the phone walked from /roots to the home screen). A write still goes. */
const leftIds = new Set();
/* when each refused page refused, and when a page last checked the box's key and found it right.
 * A refused page stays refused for good, but only the NEWEST check speaks for the pages without one
 * of their own (an opened artifact): 12-30, one Safari tab refused days before made every artifact
 * the owner opened from a freshly checked tab a "pin-refused" page. */
const refusedAt = new Map();
let checkedAt = 0;
const deviceRefused = () => {
  for (const at of refusedAt.values()) if (at >= checkedAt) return true;
  return false;
};
/* THE CHANNEL THAT NEVER OPENED (12-31: a bridge without its TCP address, a browser that could reach no
 * other). Behind a v1 trunk such a page tries again for good, connecting ↔ reconnecting, and every
 * request waited for the next change of state, up to 16 s: past the app's own 8–12 s limits, so the
 * root list took seconds and a tapped root never got to its MAIN. The requests went to the network in
 * the end. Now they go there at once, from the first failed try until the channel opens:
 *   missed      the pages whose try failed and that never had the channel (their word: `opened: false`)
 *   neverPinned this browser never had one on any page, and a try failed: its next page does not wait
 *               out a first try either, only until the box's answer shows the right key (`keyOk`).
 *               Kept in the cache; the first 'pinned' ends it for good.
 * A page that HAD the channel and lost it waits, as before; `refused` sends nothing, as before. */
const missed = new Set();
const keyRight = new Set();
let neverPinned = false;
const NEVER_KEY = '/__bifrost/pin-never'; // '1' a try failed, never pinned · '0' was pinned once
let neverWord = null;
let neverRead = null;
const loadNever = () =>
  (neverRead ??= (async () => {
    try {
      const r = await (await caches.open('bifrost-pin')).match(NEVER_KEY);
      if (r) neverWord = await r.text();
    } catch {}
    neverPinned = neverWord === '1';
  })());
async function saveNever(word) {
  await loadNever();
  if (neverWord === '0' || neverWord === word) return;
  neverWord = word;
  neverPinned = word === '1';
  caches.open('bifrost-pin').then((c) => c.put(NEVER_KEY, new Response(word))).catch(() => {});
}
/** does this page's request go past the wait for the channel? */
const noChannelYet = (id) => missed.has(id) || (neverPinned && keyRight.has(id));

/* any page ever announced a pin: an unannounced page's requests wait for it (no leak at boot) */
let pinMode = null;
const MODE_KEY = '/__bifrost/pin-mode';

async function loadMode() {
  if (pinMode !== null) return pinMode;
  try {
    const r = await (await caches.open('bifrost-pin')).match(MODE_KEY);
    const on = r ? (await r.text()) === '1' : false;
    pinMode ??= on; // a page may have announced its state meanwhile: its word is the newer one
  } catch {
    pinMode ??= false;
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
  if (e.data && typeof e.data.bifrostSpeechDrop === 'string') {
    dropSpeech(e.data.bifrostSpeechDrop);
    return;
  }
  if (e.data && e.data.bifrostPinGone && e.source) {
    for (const s of speeches.values()) if (s.page === e.source.id) s.ac.abort();
    // the page is going away (close, navigate): it cannot carry a tunnel any more
    if (/^(pinned|connecting|reconnecting)$/.test(pinStates.get(e.source.id) || '')) {
      leftIds.add(e.source.id);
      if (leftIds.size > 50) leftIds.delete(leftIds.values().next().value);
    }
    pinnedIds.delete(e.source.id);
    pinStates.delete(e.source.id);
    refusedAt.delete(e.source.id);
    missed.delete(e.source.id);
    keyRight.delete(e.source.id);
    for (const w of pinWaiters.get(e.source.id) || []) w();
    pinWaiters.delete(e.source.id);
    return;
  }
  const s = e.data && e.data.bifrostPin;
  if (!s || !e.source) return;
  silentPins.delete(e.source.id);
  leftIds.delete(e.source.id); // it came back (the browser kept the page): it says its state again
  const before = pinStates.get(e.source.id);
  pinStates.set(e.source.id, s);
  // `at`: when the page came to this state, not when it says so again to a new worker. A page from
  // before it said when: a refusal of unknown age, never newer than a check that names its time
  const at = Number(e.data.at) || 0;
  if (s === 'refused') refusedAt.set(e.source.id, at);
  else refusedAt.delete(e.source.id);
  if (s === 'pinned') checkedAt = Math.max(checkedAt, at);
  if (s === 'pinned' || s === 'refused' || e.data.opened) {
    missed.delete(e.source.id);
    keyRight.delete(e.source.id);
    if (s !== 'refused') void saveNever('0');
  } else if (e.data.opened === false) {
    if (e.data.keyOk) keyRight.add(e.source.id);
    if (s === 'reconnecting') {
      missed.add(e.source.id);
      void saveNever('1');
    }
  }
  if (s === 'pinned') pinnedIds.add(e.source.id);
  else pinnedIds.delete(e.source.id);
  saveMode(s !== 'off');
  // still connecting, said again (it dials now; the box's key is right): what waits for the channel goes on waiting
  if (s === 'connecting' && before === s && !noChannelYet(e.source.id)) return;
  for (const w of pinWaiters.get(e.source.id) || []) w();
  pinWaiters.delete(e.source.id);
  if (s === 'pinned') for (const w of pinWaiters.get('*') || []) w();
  if (s === 'pinned') pinWaiters.delete('*');
});

const tunnelled = (p) =>
  (p.startsWith('/api/') && !p.startsWith('/api/pair') && p !== '/api/home/prove' && p !== '/api/home/door') ||
  p === '/rtc' ||
  p.startsWith('/rtc/');

function waitState(id, ms) {
  return new Promise((done) => {
    const list = pinWaiters.get(id) || [];
    list.push(done);
    pinWaiters.set(id, list);
    setTimeout(done, ms);
  });
}

/* the asking page is gone: it said so, or (no word of it reached this worker) no window has its id any more */
async function left(id) {
  if (!id) return false;
  if (leftIds.has(id)) return true;
  return /^(pinned|connecting|reconnecting)$/.test(pinStates.get(id) || '') && !(await self.clients.get(id));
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
    await loadNever();
    // a page still opening its channel: its requests wait (bounded) — never the network first
    for (let i = 0; i < 2 && !noChannelYet(id) && !leftIds.has(id); i++) {
      const s = pinStates.get(id);
      if (s === 'connecting' || s === 'reconnecting' || (s === undefined && id && i === 0))
        await waitState(id, 10000);
      else break;
    }
  }
  const own = pinStates.get(id);
  const u = new URL(e.request.url);
  if (!channelless && e.request.method === 'GET' && (await left(e.clientId)) && !(await pinnedClient(id))) return reconnecting();
  if (own === 'refused') return refused('the box key did not match the pairing QR');
  if (!channelless && own === 'reconnecting' && !noChannelYet(id) && !(await pinnedClient(id))) return reconnecting();
  const c = await pinnedClient(id);
  if (!c) {
    if (deviceRefused())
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
  // A PIECE OF A FILE takes as long as the line needs: a busy channel is not a silent one (owner
  // 12-26, 60 MB: every piece took over 4 s, so each went a second time over the trunk's TLS — twice
  // the bytes on the phone's uplink, and the file readable at the trunk). The carrier page beats
  // while the piece moves (lib/pinned.ts pulse); 4 s without a beat is a silent channel, as before.
  const piece = e.request.method === 'PUT' && u.pathname.startsWith('/api/file/upload/');
  const ch = new MessageChannel();
  const answer = new Promise((done) => {
    let hush;
    const listen = () => {
      clearTimeout(hush);
      hush = setTimeout(() => done({ state: 'no-answer' }), CARRIER_MS);
    };
    ch.port1.onmessage = (m) => {
      if (m.data && m.data.beat) return listen();
      clearTimeout(hush);
      done(m.data);
    };
    listen();
  });
  const t0 = Date.now();
  c.postMessage(
    { bifrostTunnel: { method: e.request.method, url: u.pathname + u.search, headers, body, ...(piece && { piece }) } },
    [ch.port2]
  );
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
  if (!channelless && e.request.method === 'GET' && (await left(e.clientId))) return reconnecting(); // left while it was carried
  // the channel could not carry it: the trunk's TLS, as before — the same request id with it
  if (idem && e.request.mode !== 'navigate') {
    const h = new Headers(e.request.headers);
    h.set('x-bifrost-idem', idem);
    return fetch(new Request(e.request, { headers: h }));
  }
  return fetch(e.request);
}

/* THE SPOKEN REPLY (owner 12-25 16:36: "synthesizing…", never a sound). Its first byte is the speech
 * server's first audio — p50 4.3 s that week — so viaPinned's 4 s dropped an answer that was
 * arriving, and asked for the whole speech again over the trunk's TLS. Its own rules:
 *   · a slow answer on a LIVING channel is waited for: the carrier page says every second that a
 *     byte came in over it (lib/pinned.ts pulse);
 *   · the channel lost, or no such word for CARRIER_MS (a dead radio, a frozen page): the trunk's
 *     TLS at once, never a 503 (nothing asks for a speech again: a 503 was silence);
 *   · a copy nobody listens to any more (a stop, the switch) is cancelled down to the speech server.
 *     The page says so (lib/speech-ask.ts): Chromium never fires e.request.signal here. */
const SPEECH = '/api/tts/stream';
const CARRIER_MS = 4_000;
/* speech id → { page, ac }, the last few; and the ids given up before their request got here */
const speeches = new Map();
const givenUp = new Set();
/* page id → until when its channel is not asked again: it was just found silent, and the page's own stall
 * watch may need seconds more to say so. Its next word about the channel (bifrostPin) clears it */
const silentPins = new Map();
const SILENT_MS = 15_000;
const few = (m) => {
  if (m.size > 32) m.delete(m.keys().next().value);
};
function dropSpeech(id) {
  givenUp.add(id);
  few(givenUp);
  speeches.get(id)?.ac.abort();
}

function speak(e) {
  const id = e.request.headers.get('x-bifrost-idem') || newIdem();
  const ac = new AbortController();
  speeches.set(id, { page: e.clientId, ac });
  few(speeches);
  if (givenUp.has(id)) ac.abort();
  return speechAnswer(e, id, ac.signal).catch((err) => {
    if (ac.signal.aborted) return Response.error(); // nobody waits for it
    throw err;
  });
}

/* the page's word to the box that a speech is given up: a random id, nothing else. Never over the
 * pinned channel: it is said when that one may just have died, and a word that waits there and gets
 * a 503 leaves the box making a reply nobody waits for */
async function giveUp(e) {
  if (deviceRefused())
    return refused('the box key did not match the pairing QR');
  return fetch(e.request);
}

async function speechAnswer(e, id, gone) {
  const t0 = Date.now();
  const page = e.clientId;
  const network = (headers = {}) => {
    const h = new Headers(e.request.headers);
    for (const [k, v] of Object.entries({ 'x-bifrost-idem': id, ...headers })) h.set(k, v);
    return fetch(new Request(e.request, { headers: h, signal: gone }));
  };
  /* the second copy, and the one that counts: x-bifrost-try — the route ends the first and gives it
   * its place. One line in the phone's diag. */
  const byEdge = async (why) => {
    const line = `${new Date().toISOString()} speech ${id.slice(0, 8)} goes over the edge after ${Date.now() - t0} ms: ${why}`;
    const w = await self.clients.get(page).catch(() => null);
    if (w) w.postMessage({ bifrostSwNotes: [line] });
    else await note(line);
    return network({ 'x-bifrost-try': '2' });
  };
  if (!(await loadMode())) return network();
  await loadNever();
  // a page still opening its first channel waits for it, as every request does (viaPinned)
  if (!(await isChannelless(e)))
    for (let i = 0; i < 2 && !noChannelYet(page); i++) {
      const s = pinStates.get(page);
      if (s === 'connecting' || (s === undefined && page && i === 0)) await waitState(page, 10000);
      else break;
    }
  if (pinStates.get(page) === 'refused') return refused('the box key did not match the pairing QR');
  const c = await pinnedClient(page);
  if (!c) {
    if (deviceRefused())
      return refused('the box key did not match the pairing QR');
    return pinStates.get(page) === 'reconnecting' ? byEdge('the pinned channel is lost') : network();
  }
  if (Date.now() < (silentPins.get(c.id) || 0)) return byEdge('the pinned channel was just found silent');

  const headers = [['x-bifrost-idem', id]];
  e.request.headers.forEach((v, k) => k !== 'x-bifrost-idem' && headers.push([k, v]));
  const body = await e.request.clone().arrayBuffer(); // a clone: the edge may need the original
  const ch = new MessageChannel();
  const drop = () => ch.port1.postMessage({ bifrostTunnelDrop: true });
  let hush;
  let open = true; // the wait for this speech's first sound is still on
  const quiet = () => {
    open = false;
    clearTimeout(hush);
  };
  const stopped = new Promise((_, fail) => {
    const stop = () => {
      quiet();
      drop();
      fail(new DOMException('given up', 'AbortError'));
    };
    if (gone.aborted) stop();
    else gone.addEventListener('abort', stop, { once: true });
  });
  stopped.catch(() => {});
  // the wait is for the first SOUND, not the head: some doors send the head seconds before it
  let answered;
  const answer = new Promise((done) => (answered = done));
  let silent;
  const silence = new Promise((done) => (silent = done));
  const listen = () => {
    clearTimeout(hush);
    if (!open) return; // a beat that was on its way when the wait ended
    hush = setTimeout(() => {
      silentPins.set(c.id, Date.now() + SILENT_MS);
      few(silentPins);
      silent({ state: 'silent' });
    }, CARRIER_MS);
  };
  ch.port1.onmessage = (m) => (m.data && m.data.beat ? listen() : answered(m.data || {}));
  listen();
  const heard = () => {
    quiet();
    ch.port1.postMessage({ bifrostTunnelHeard: true });
  };
  c.postMessage(
    { bifrostTunnel: { method: 'POST', url: SPEECH + new URL(e.request.url).search, headers, body, beats: true } },
    [ch.port2]
  );
  const a = await Promise.race([answer, silence, stopped]);
  if (typeof a.status !== 'number') quiet();
  if (a.state === 'refused') return refused('the box key did not match the pairing QR');
  let why = 'the pinned channel was lost';
  if (a.state === 'silent') why = `nothing came over the pinned channel for ${CARRIER_MS / 1000} s`;
  else if (a.state === 'pinned') why = 'the box ended the pinned copy without an answer';
  if (typeof a.status === 'number') {
    const init = { status: a.status, statusText: a.statusText || '', headers: a.headers };
    if (a.status !== 200 || !a.body) {
      heard();
      return new Response(a.body || null, init);
    }
    // a head is not a sound: an answer that ends before its first byte is a lost one
    const reader = a.body.getReader();
    const first = await Promise.race([
      reader.read().catch(() => ({ done: true })),
      silence.then(() => ({ done: true })),
      stopped,
    ]);
    if (!first.done) {
      heard();
      let over;
      e.waitUntil(new Promise((done) => (over = done))); // this worker lives until the last byte
      const stream = new ReadableStream({
        start: (ctl) => ctl.enqueue(first.value),
        async pull(ctl) {
          try {
            const r = await reader.read();
            if (!r.done) return ctl.enqueue(r.value);
            ctl.close();
          } catch (err) {
            ctl.error(err);
          }
          over();
        },
        cancel(reason) {
          drop();
          over();
          return reader.cancel(reason).catch(() => {});
        },
      });
      return new Response(stream, init);
    }
    why = 'the pinned channel was lost before the first sound';
  }
  quiet();
  drop();
  return byEdge(why);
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
   * A phone whose newest key check refused stays refused: nothing goes to the network. */
  if (e.request.mode === 'navigate') {
    if (deviceRefused())
      return e.respondWith(refused('the box key did not match the pairing QR'));
    if (!pinnedIds.size) return;
  }
  if (u.pathname === SPEECH && e.request.method === 'POST') return e.respondWith(speak(e));
  if (u.pathname === SPEECH && e.request.method === 'DELETE') return e.respondWith(giveUp(e));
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
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png', // the status bar's small mark: without it Android takes the installed app's icon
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
