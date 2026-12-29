/** The envelope of a live stage. The stage's own CSP (lib/live-artifact.ts sealedCsp) shuts every fetch, but nothing a page
 *  says about itself stops it from navigating ITSELF (location, a link, meta refresh) to an outside address with data in the
 *  link: that is the embedder's to say, in `frame-src`. So the stage sits in a frame of a small document of ours, and that
 *  document's CSP names the pack file's own URL and nothing else — not 'self', which would allow /api/….
 *
 *  It is a `srcdoc`, not a route: no request, no header to get right behind a proxy, and `location.origin` is exactly the
 *  origin the file comes from. Its one script (RELAY_JS, fixed, named by hash) passes the ygg-skin/1 messages between the two
 *  windows it knows: stage → host `ready` and `perf`, host → stage `hello`, `snap`, `mood` and `levels`. Anything else stops here. */

export const RELAY_JS =
  `(function(){var H=parent,O=self.origin,Y='skin/1',D=['hello','snap','mood','levels'];` +
  `addEventListener('message',function(e){` +
  `var f=document.getElementById('s'),w=f&&f.contentWindow,d=e.data;` +
  `if(!w||!d||d.ygg!==Y)return;` +
  `if(e.source===w){` +
  `if(d.kind==='ready')H.postMessage({ygg:Y,kind:'ready'},O);` +
  `else if(d.kind==='perf'&&typeof d.fps==='number')H.postMessage({ygg:Y,kind:'perf',fps:d.fps},O)}` +
  `else if(e.source===H&&e.origin===O&&D.indexOf(d.kind)>=0)w.postMessage(d,'*')})})()`;
/** sha256 of RELAY_JS, for script-src (envelope.test.mjs holds the two together) */
export const RELAY_HASH = 'sha256-aWit6AUJkMV6QKYkNpjOzew5YJl3rssbE7TOU/4iKzM=';

/** the id of the stage's frame inside the envelope */
export const STAGE_FRAME_ID = 's';

/** the envelope's CSP: this one file may be framed, the relay may run, nothing else */
export const envelopeCsp = (url: string) =>
  [
    "default-src 'none'",
    `frame-src ${url}`,
    `script-src '${RELAY_HASH}'`,
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

/** The document for `srcdoc`. `path` is the pack file's path on this origin; one that is not a plain pack path (it goes into
 *  a CSP and an attribute) gives an envelope with no stage in it — the slot then falls back as for any stage that never draws. */
/* `color-scheme: normal` on the stage's frame: the envelope wears the page's scheme (skin-stage.tsx, `dress`), a stage mostly names none,
 * and a browser paints a frame whose scheme is not its document's on an opaque white ground: a glow round the figure on a dark theme. */
export function stageEnvelope(origin: string, path: string): string {
  const ok =
    /^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin) &&
    /^\/api\/skin\/[0-9a-f]{64}\/[a-z0-9./-]+$/.test(path) &&
    !path.includes('..');
  const url = ok ? origin + path : '';
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${envelopeCsp(url || "'none'")}">` +
    `<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}` +
    `iframe{display:block;width:100%;height:100%;border:0;background:transparent;color-scheme:normal;pointer-events:none}</style></head>` +
    `<body><script>${RELAY_JS}</script>` +
    (ok
      ? `<iframe id="${STAGE_FRAME_ID}" sandbox="allow-scripts" referrerpolicy="no-referrer" tabindex="-1" src="${url}"></iframe>`
      : '') +
    `</body></html>`
  );
}

/** Calls `then` once every message that already waits for the envelope has gone through it and come out at the host. A stage's `ready`
 *  takes two hops (stage → envelope → host); after a stall of the page both are still to come when the host's late 3 s timer runs, and
 *  one task later only the first may be done. So a word of the host's own takes the same way, behind them: into the envelope's queue,
 *  from there into the host's. Nobody else reads it (it has no `ygg`). An envelope that is gone answers nothing: `then` after `ms`. */
export function behindRelay(host: Window, envelope: Window, then: () => void, ms = 1000): void {
  const word = `behind-relay ${Math.random()}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const atEnvelope = (e: MessageEvent) => {
    if (e.data === word) host.postMessage(word, '*');
  };
  const done = () => {
    clearTimeout(timer);
    envelope.removeEventListener('message', atEnvelope);
    host.removeEventListener('message', atHost);
    then();
  };
  const atHost = (e: MessageEvent) => {
    if (e.data === word) done();
  };
  timer = setTimeout(done, ms);
  host.addEventListener('message', atHost);
  envelope.addEventListener('message', atEnvelope);
  envelope.postMessage(word, '*');
}
