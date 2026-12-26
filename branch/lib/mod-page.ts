/** An app's page as served (APPS-BUILD): the seal of a `.live.html` page (lib/live-artifact.ts: the WebRTC lock-out first,
 *  `sandbox allow-scripts`, every fetch shut), and one more fixed script of bifrost's right after it, which answers the
 *  app page's `ping` and says when the page throws. Without it "the page stopped answering" (D9) cannot be told from a
 *  page that is only quiet: the sealed page cannot be looked into. */
import { PRELUDE_JS, sealedBody, sealedCsp } from './live-artifact';

export const HEART_JS =
  `(function(){var P=parent,say=function(k){P.postMessage({ygg:'mod/1',kind:k},'*')};` +
  `addEventListener('message',function(e){var d=e.data;` +
  `if(e.source===P&&d&&d.ygg==='mod/1'&&d.kind==='ping'){e.stopImmediatePropagation();say('pong')}},true);` +
  `addEventListener('error',function(e){if(e.error!=null)say('error')},true)})()`;

export function appPage(html: string): { body: string; csp: string } {
  const prelude = `<script>${PRELUDE_JS}</script>`;
  const body = sealedBody(html).replace(prelude, () => `${prelude}<script>${HEART_JS}</script>`);
  // the hashes are read off the body as served, so bifrost's two scripts and the page's own are all named
  return { body, csp: sealedCsp(body) };
}
