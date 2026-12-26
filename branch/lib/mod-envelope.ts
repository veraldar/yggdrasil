/** The envelope of an app page (APPS-BUILD, spec §11.3). The page is a sealed frame (lib/live-artifact.ts sealedCsp), and the
 *  seal does not stop a document from navigating ITSELF to an outside address: that is the embedder's to say, in `frame-src`.
 *  So the page sits in a small `srcdoc` document of ours whose CSP names that one page and nothing else (as a live skin's
 *  stage does, lib/skin/envelope.ts, with its own relay). Its one script passes `ygg:'mod/1'` messages between the page and
 *  bifrost. Everything else stops here. */
export const APP_FRAME_ID = 'a';

export const MOD_RELAY_JS =
  `(function(){var H=parent,O=self.origin,Y='mod/1';` +
  `addEventListener('message',function(e){` +
  `var f=document.getElementById('${APP_FRAME_ID}'),w=f&&f.contentWindow,d=e.data;` +
  `if(!w||!d||d.ygg!==Y)return;` +
  `if(e.source===w)H.postMessage(d,O);` +
  `else if(e.source===H&&e.origin===O)w.postMessage(d,'*')})})()`;
/** sha256 of MOD_RELAY_JS, for script-src (mod-envelope.test.mjs holds the two together) */
export const MOD_RELAY_HASH = 'sha256-0nQtSrcLtVsVtGg7IRk04/fyFv/srN8EMhnGJYdo7Tg=';

const csp = (url: string) =>
  [
    "default-src 'none'",
    `frame-src ${url}`,
    `script-src '${MOD_RELAY_HASH}'`,
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');

/** The document for `srcdoc`. `path` is the page's path on this origin; one that is not a plain pack page gives an envelope
 *  with no frame in it (the app page then says it did not answer). */
export function modEnvelope(origin: string, path: string): string {
  const ok =
    /^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(origin) &&
    /^\/api\/mod\/[0-9a-f]{64}\/[A-Za-z0-9._/-]+\.html$/.test(path) &&
    !path.includes('..');
  const url = ok ? origin + path : '';
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${csp(url || "'none'")}">` +
    `<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style></head>` +
    `<body><script>${MOD_RELAY_JS}</script>` +
    (ok
      ? `<iframe id="${APP_FRAME_ID}" sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" title="app" src="${url}"></iframe>`
      : '') +
    `</body></html>`
  );
}
