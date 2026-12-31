/** Sealed live artifacts: a page named `<name>.live.html` opts in to running its own scripts, in a
 *  sandbox that leaves it no way to reach the app. Design: artifacts/artifact-scripts-review.html
 *  (rev 2), owner yes 12-05. WebRTC lock-out (prelude, below): skin-spec §11.3 phase M0.
 *
 *  Two responses, one URL (/api/artifact/<name>.live.html):
 *   · the ENVELOPE — what a top-level load gets: a small app page (its own CSP: no page scripts,
 *     frame-src 'self') holding <iframe sandbox="allow-scripts"> on the same URL with ?sealed=1;
 *   · the SEALED page — the file itself, with a CSP `sandbox allow-scripts` (no allow-same-origin: an
 *     opaque origin — no cookies, storage, service worker, no same-origin fetch), default-src 'none'
 *     (every fetch directive shut: no fetch, XHR, WebSocket, WebTransport, image, font, frame or form
 *     request), script-src limited to inline code + the shelf's fingerprints, and the lock-out PRELUDE.
 *
 *  What CSP does not shut is WebRTC: `new RTCPeerConnection({iceServers:[{urls:'stun:…'}]})` sends UDP
 *  from the browser whatever default-src says (measured 12-20, Chromium 153 and 159: 5–13 packets to an
 *  outside listener). So the server also puts one fixed script (PRELUDE_JS) at the very top of the sealed
 *  document, before any byte of the page, and names its hash in script-src. (The CSP has no
 *  `webrtc 'block'`: no shipping browser knows the directive — Chromium 153–160 logs "Unrecognized
 *  Content-Security-Policy directive" on every sealed page — so it would add a console error and close
 *  nothing. Add the one line back when a browser enforces it.) */
import { createHash } from 'crypto';
import { SHELF } from '@/lib/artifact-shelf';

export const isLiveName = (name: string) => /\.live\.html$/i.test(name);

const shelfHashes = SHELF.map((s) => `'${s.sha384}'`);

/** CSP ignores 'unsafe-inline' the moment a script-src has a hash (so the shelf's fingerprints and
 *  "any inline code" cannot both be asked for). The page's own inline code is therefore allowed the
 *  same way the shelf is: by the hash of exactly the text the browser will run. The server reads the
 *  page it is serving — every inline <script> body, and every on…= handler (with 'unsafe-hashes') —
 *  and names those hashes. Fail-closed: code this does not see (written in by script, eval'd, a
 *  `javascript:` URL, an unparsed oddity) simply does not run. The seal does not depend on this list
 *  (the page may run any code it likes: it has no origin and no network) — it only keeps the shelf
 *  pinned by fingerprint and the app origin out of script-src. */
const sha256 = (t: string) => `'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`;
// the browser normalizes newlines before it hashes a script's text
const nl = (t: string) => t.replace(/\r\n?/g, '\n');
const SCRIPT_RE =
  /<script((?:\s+[^\s>=\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>([\s\S]*?)<\/script[\s>\/]/gi;
const HANDLER_RE = /\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const unent = (t: string) =>
  t
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

export function pageHashes(html: string): { scripts: string[]; handlers: string[] } {
  const scripts = new Set<string>();
  const handlers = new Set<string>();
  for (const m of html.matchAll(SCRIPT_RE)) {
    const attrs = m[1] || '';
    if (/\ssrc\s*=/i.test(' ' + attrs) || !m[2]) continue; // external (the shelf) or empty
    const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(' ' + attrs)?.[1]?.toLowerCase();
    if (type && !/^(module|text\/javascript|application\/javascript)$/.test(type)) continue; // data block
    scripts.add(sha256(nl(m[2])));
  }
  for (const m of html.matchAll(HANDLER_RE)) handlers.add(sha256(nl(unent(m[1] ?? m[2] ?? m[3] ?? ''))));
  return { scripts: [...scripts].slice(0, 200), handlers: [...handlers].slice(0, 200) };
}

/** The lock-out prelude: runs first in every sealed document, before the page's own first byte.
 *  It replaces every WebRTC entry point on window with a non-configurable, non-writable `undefined`
 *  (the page cannot delete, redefine or restore it) and shuts `navigator.mediaDevices`. A new frame or
 *  window would carry a fresh copy of the names, but it cannot be reached: a child about:blank frame is
 *  cross-origin to the sealed page (SecurityError, measured in the G1 rig), and the sandbox allows no popup.
 *  The text is fixed: its hash is `PRELUDE_HASH`, in script-src. */
export const PRELUDE_JS =
  `(function(){var d=Object.defineProperty,w=window,n=['RTCPeerConnection','webkitRTCPeerConnection',` +
  `'RTCDataChannel','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver','RTCIceTransport','RTCDtlsTransport',` +
  `'RTCSctpTransport','RTCIceCandidate','RTCSessionDescription','RTCCertificate','RTCPeerConnectionIceEvent',` +
  `'RTCDataChannelEvent','RTCTrackEvent','RTCStatsReport'];` +
  `try{Object.getOwnPropertyNames(w).forEach(function(k){if(/^(webkit)?RTC/.test(k)&&n.indexOf(k)<0)n.push(k)})}catch(e){}` +
  `n.forEach(function(k){try{d(w,k,{value:undefined,writable:false,configurable:false,enumerable:false})}catch(e){}});` +
  `try{d(Navigator.prototype,'mediaDevices',{get:function(){},set:undefined,configurable:false,enumerable:true})}catch(e){}` +
  `})()`;
export const PRELUDE_HASH = sha256(PRELUDE_JS);
const PRELUDE_TAG = `<script>${PRELUDE_JS}</script>`;
// a leading BOM, whitespace and comments, then the doctype: the prelude goes right after it (a script before
// the doctype would put the page in quirks mode); with no doctype it goes at the very first byte
const DOCTYPE_RE = /^(?:\uFEFF)?(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i;

/** the sealed page as served: the prelude, then the file — nothing of the file comes before it but its doctype */
export function sealedBody(html: string): string {
  const m = DOCTYPE_RE.exec(html);
  const at = m ? m[0].length : 0;
  return html.slice(0, at) + PRELUDE_TAG + html.slice(at);
}

/** on every response for a .live.html (document, frame or fetch): the seal. `html` = the page's text */
export function sealedCsp(html: string): string {
  const { scripts, handlers } = pageHashes(html);
  return [
    'sandbox allow-scripts',
    "default-src 'none'",
    // wasm (meshopt) + blob workers; external scripts only by shelf fingerprint; inline by hash
    `script-src 'wasm-unsafe-eval' blob: ${[PRELUDE_HASH, ...shelfHashes, ...scripts].join(' ')}`,
    handlers.length
      ? `script-src-attr 'unsafe-hashes' ${handlers.join(' ')}`
      : "script-src-attr 'none'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'media-src data: blob:',
    'font-src data:',
    'connect-src data: blob:',
    'worker-src blob:',
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

export const SEALED_PERMISSIONS =
  'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), ' +
  'display-capture=(), payment=(), usb=(), serial=(), bluetooth=(), ' +
  'publickey-credentials-get=(), publickey-credentials-create=()';

const BACK_JS = `document.getElementById('b').addEventListener('click',function(e){e.preventDefault();history.length>1?history.back():location.href='/'})`;
const BACK_HASH = `'sha256-${createHash('sha256').update(BACK_JS).digest('base64')}'`;

/** the envelope's own CSP. frame-src names the sealed file's own URL and nothing else — NOT 'self':
 *  with 'self' the frame could navigate itself to any same-origin URL (/api/…), a request the server
 *  would hear (no cookie goes with it, but on the tailnet door none is needed). A path with no query
 *  matches that exact path, any query, so the page can at most reload itself. `host` is the Host the
 *  browser used (x-forwarded-host from the trunk edge, else Host); both schemes are named because a
 *  tailnet hop may not say which it was. No host to go by: 'self' (the frame is then only as tight as
 *  the seal itself). The envelope runs one fixed script (the back key). */
export function envelopeCsp(name: string, host: string | null): string {
  const h = host && /^[A-Za-z0-9.:\[\]-]{1,255}$/.test(host) ? host : null;
  const p = `/api/artifact/${name}`;
  return [
    "default-src 'none'",
    `frame-src ${h ? `https://${h}${p} http://${h}${p}` : "'self'"}`,
    `script-src ${BACK_HASH}`,
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** `search` = the request's own query (?root=&session= for another root's artifact), kept so the
 *  frame asks for the same file; sealed=1 tells the route this load is the frame, never an envelope.
 *  `comment` = where the page's comment field is (lib/artifact-comments) */
export function envelopeHtml(name: string, search: string, comment?: string): string {
  const q = new URLSearchParams(search);
  q.set('sealed', '1');
  const src = `/api/artifact/${encodeURIComponent(name)}?${q.toString()}`;
  return (
    `<!doctype html><html lang="en"><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<title>${esc(name)}</title>` +
    `<style>` +
    `@font-face{font-family:"Commit Mono";src:url(/commit-mono-400-regular.woff) format("woff")}` +
    `html,body{height:100%;margin:0;background:#080810;color:#fff}` +
    `body{display:flex;flex-direction:column;font:13px/1.4 "Commit Mono",ui-monospace,Menlo,monospace}` +
    `header{display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid #ffffff22}` +
    `header a{color:#fff;text-decoration:none;padding:4px 10px;border:1px solid #ffffff44;border-radius:6px}` +
    `header span{flex:1;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}` +
    `iframe{flex:1;width:100%;border:0;background:#080810}` +
    `</style>` +
    `<header><a id="b" href="/" aria-label="back">←</a><span>${esc(name)} · sealed</span>` +
    (comment ? `<a id="ygg-comment-key" href="${esc(comment)}">comment</a>` : '') +
    `</header>` +
    `<iframe sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" src="${esc(src)}" title="${esc(name)}"></iframe>` +
    `<script>${BACK_JS}</script></html>`
  );
}
