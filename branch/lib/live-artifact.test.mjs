// Sealed live artifacts: serving rules + the shelf's fingerprints.
// Run: node --test lib/live-artifact.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import vm from 'node:vm';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@/lib/')) return next(new URL(`./${spec.slice(6)}.ts`, import.meta.url).href, ctx);
    if (spec === 'next/server') return next('next/server.js', ctx);
    return next(spec, ctx);
  },
});

const dir = mkdtempSync(path.join(tmpdir(), 'live-artifact-'));
process.env.ARTIFACTS_DIR = dir;
process.env.ARTIFACTS_MAIN_DIR = '';
const PAGE = '<!doctype html><script>window.__ran=1</script><noscript>poster</noscript>';
writeFileSync(path.join(dir, 'cube.live.html'), PAGE);
writeFileSync(path.join(dir, 'plain.html'), PAGE);
writeFileSync(path.join(dir, 'evil.js'), 'window.__pwn=1');
after(() => rmSync(dir, { recursive: true, force: true }));

const route = await import('../app/api/artifact/[name]/route.ts');
const { SHELF } = await import('./artifact-shelf.ts');
const { sealedCsp, pageHashes, envelopeCsp, sealedBody, PRELUDE_JS, PRELUDE_HASH } = await import('./live-artifact.ts');
const ENVELOPE_CSP = envelopeCsp('cube.live.html', 'hub.test');
const SEALED_CSP = sealedCsp(PAGE);
const sha = (t) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`;

const get = (name, headers = {}, query = '') =>
  route.GET(new Request(`https://hub.test/api/artifact/${name}${query}`, { headers }), {
    params: Promise.resolve({ name }),
  });
const DOC = { 'sec-fetch-dest': 'document', accept: 'text/html,*/*;q=0.8', 'x-forwarded-host': 'hub.test' };

test('shelf fingerprints match the files on disk', () => {
  assert.ok(SHELF.length >= 2);
  for (const s of SHELF) {
    const b = readFileSync(new URL(`../public/shelf/${s.file}`, import.meta.url));
    assert.equal(s.sha384, 'sha384-' + createHash('sha384').update(b).digest('base64'), s.file);
  }
});

test('the seal: sandbox without allow-same-origin, no network, scripts only inline or by shelf hash', () => {
  assert.match(SEALED_CSP, /^sandbox allow-scripts;/);
  assert.ok(!SEALED_CSP.includes('allow-same-origin'));
  assert.match(SEALED_CSP, /default-src 'none'/);
  assert.match(SEALED_CSP, /frame-src 'none'/);
  const script = SEALED_CSP.split('; ').find((d) => d.startsWith('script-src'));
  assert.ok(!script.includes("'self'") && !script.includes('http') && !script.includes('*'));
  assert.ok(!script.includes("'unsafe-inline'") && !script.includes("'unsafe-eval'"));
  assert.ok(script.includes(sha('window.__ran=1')), 'the page\'s own inline script is named by hash');
  for (const s of SHELF) assert.ok(script.includes(`'${s.sha384}'`));
  assert.ok(!/connect-src[^;]*('self'|http|\*)/.test(SEALED_CSP));
});

test('inline code is named by hash: scripts, handlers, CRLF; data blocks and src scripts are not', () => {
  const h = pageHashes(
    '<script>a()</script><script type="module">b()</script><script src="/x.js"></script>' +
      '<script type="application/json">{"k":1}</script><script>\r\nc()\r\n</script>' +
      '<button onclick="go(&quot;x&quot;)" onmouseover=\'m()\'>'
  );
  assert.deepEqual(h.scripts, [sha('a()'), sha('b()'), sha('\nc()\n')]);
  assert.deepEqual(h.handlers, [sha('go("x")'), sha('m()')]);
  const csp = sealedCsp('<button onclick="go()">');
  assert.match(csp, /script-src-attr 'unsafe-hashes' 'sha256-/);
  assert.match(sealedCsp(PAGE), /script-src-attr 'none'/);
});

const FRAME = { ...DOC, 'sec-fetch-dest': 'iframe' };
const VIEW = /location\.replace\("\/artifacts\/comments\?name=cube\.live\.html/;
test('the comment view frames a .live.html: the envelope, not the file', async () => {
  const res = await get('cube.live.html', FRAME, '?framed=1');
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /<iframe sandbox="allow-scripts"[^>]*src="\/api\/artifact\/cube\.live\.html\?sealed=1"/);
  assert.ok(!body.includes('__ran'));
  assert.equal(res.headers.get('content-security-policy'), ENVELOPE_CSP); // Request host = hub.test
  assert.match(ENVELOPE_CSP, /frame-src https:\/\/hub\.test\/api\/artifact\/cube\.live\.html http:\/\/hub\.test\/api\/artifact\/cube\.live\.html;/);
  assert.ok(!ENVELOPE_CSP.includes("'self'") || ENVELOPE_CSP.includes("font-src 'self'"));
  assert.match(envelopeCsp('a.live.html', null), /frame-src 'self'/);
  assert.match(envelopeCsp('a.live.html', 'x; script-src *'), /frame-src 'self'/); // a hostile Host header
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('envelope keeps the query, escaped', async () => {
  const res = await get('cube.live.html', FRAME, '?session=a%22b&x=1&framed=1');
  const body = await res.text();
  assert.match(body, /src="\/api\/artifact\/cube\.live\.html\?session=a%22b&amp;x=1&amp;sealed=1"/);
});

test('the frame load (dest iframe, or ?sealed=1) gets the file with the seal', async () => {
  for (const [h, q] of [
    [{ 'sec-fetch-dest': 'iframe', accept: 'text/html' }, ''],
    [{ accept: 'text/html,*/*' }, '?sealed=1'],
    [{ accept: '*/*' }, ''],
  ]) {
    const res = await get('cube.live.html', h, q);
    assert.equal(await res.text(), sealedBody(PAGE));
    assert.equal(res.headers.get('content-security-policy'), SEALED_CSP);
    assert.match(res.headers.get('permissions-policy'), /camera=\(\)/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('an explicit document load is the comment view whatever it asks for (the page is never top-level)', async () => {
  for (const q of ['', '?sealed=1', '?framed=1', '?plain=1']) {
    const body = await (await get('cube.live.html', DOC, q)).text();
    assert.match(body, VIEW, q);
    assert.ok(!body.includes('__ran'), q);
  }
  // what its address says to the page itself goes along
  assert.ok((await (await get('cube.live.html', DOC, '?mode=a%26b')).text()).includes('ask=mode%3Da%2526b'));
});

test('through the pinned tunnel the SW stamps x-bifrost-dest', async () => {
  const env = await (await get('cube.live.html', { 'x-bifrost-dest': 'document' })).text();
  assert.match(env, VIEW);
  const fr = await get('cube.live.html', { 'x-bifrost-dest': 'iframe', accept: 'text/html' });
  assert.equal(await fr.text(), sealedBody(PAGE));
});

test('normal artifacts are unchanged (plus nosniff)', async () => {
  const doc = await get('plain.html', FRAME, '?plain=1');
  assert.equal(await doc.text(), PAGE);
  assert.equal(doc.headers.get('content-security-policy'), 'sandbox allow-same-origin');
  const fr = await get('plain.html', { 'sec-fetch-dest': 'iframe', accept: 'text/html' });
  assert.equal(fr.headers.get('content-security-policy'), null);
  for (const r of [doc, fr, await get('evil.js', { accept: '*/*' })])
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('the lock-out prelude: first thing after the doctype, hash in script-src', async () => {
  const served = await (await get('cube.live.html', { accept: '*/*' })).text();
  assert.ok(served.startsWith(`<!doctype html><script>${PRELUDE_JS}</script><script>window.__ran=1`), 'prelude right after the doctype, before the page\'s first script');
  assert.equal(served.split(PRELUDE_JS).length, 2, 'once');
  const script = SEALED_CSP.split('; ').find((d) => d.startsWith('script-src'));
  assert.ok(script.includes(PRELUDE_HASH) && PRELUDE_HASH === sha(PRELUDE_JS));
  assert.ok(!script.includes("'unsafe-inline'"));
  // no webrtc directive: browsers log it as unrecognized (a console error on every sealed page) and none enforces it
  assert.ok(!/webrtc/.test(SEALED_CSP));
  // the page's own hashes are those of its own text (the prelude is a separate script)
  assert.ok(script.includes(sha('window.__ran=1')));
  // the prelude is the same fixed text for every page, and a page cannot make the server skip it
  assert.equal(PRELUDE_HASH, sealedCsp('<p>other</p>').match(/'sha256-[^']+'/)[0]);
});

test('the prelude goes after a doctype (BOM, comments, case) and at byte 0 when there is none', () => {
  const T = `<script>${PRELUDE_JS}</script>`;
  assert.equal(sealedBody('<!DOCTYPE html>\n<html>x'), `<!DOCTYPE html>${T}\n<html>x`);
  assert.equal(sealedBody('\uFEFF<!-- c --> \n<!doctype html><meta charset=utf-8>'), `\uFEFF<!-- c --> \n<!doctype html>${T}<meta charset=utf-8>`);
  assert.equal(sealedBody('<script>a()</script>'), `${T}<script>a()</script>`);
  assert.equal(sealedBody(''), T);
  // a page that merely MENTIONS a doctype later is not given one: the prelude is still first
  assert.ok(sealedBody('<p>x</p><!doctype html>').startsWith(T));
  for (const p of ['<!doctype html><p>x', '<p>x', '<!doctype html PUBLIC "-//W3C//DTD HTML 4.01//EN">x']) assert.equal(sealedBody(p).replace(T, ''), p);
});

test('the prelude, run: WebRTC names are undefined and cannot be restored; mediaDevices is shut', () => {
  const ctx = vm.createContext({});
  vm.runInContext(
    `globalThis.window = globalThis;
     function Navigator(){} Object.defineProperty(Navigator.prototype,'mediaDevices',{get(){return {}},configurable:true});
     globalThis.Navigator = Navigator;
     for (const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCRtpSender','RTCRtpReceiver','RTCIceTransport','RTCSctpTransport','RTCFutureThing'])
       Object.defineProperty(globalThis, k, { value: function(){}, writable: true, configurable: true });`,
    ctx
  );
  vm.runInContext(PRELUDE_JS, ctx);
  const r = vm.runInContext(
    `(function(){ var out = {}; var names = ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCRtpSender','RTCRtpReceiver','RTCIceTransport','RTCSctpTransport','RTCFutureThing'];
      names.forEach(function(k){
        var d = Object.getOwnPropertyDescriptor(window, k);
        out[k] = [typeof window[k], d.configurable, d.writable];
        try { delete window[k]; } catch(e){}
        try { Object.defineProperty(window, k, { value: function(){}, configurable: true }); } catch(e){ out[k].push('redefine threw'); }
        try { window[k] = function(){}; } catch(e){}
        out[k].push(typeof window[k]);
      });
      var md = Object.getOwnPropertyDescriptor(Navigator.prototype, 'mediaDevices');
      out.md = [typeof new Navigator().mediaDevices, md.configurable];
      try { Object.defineProperty(Navigator.prototype, 'mediaDevices', { get(){ return {}; } }); } catch(e){ out.md.push('redefine threw'); }
      out.md.push(typeof new Navigator().mediaDevices);
      return JSON.stringify(out); })()`,
    ctx
  );
  const o = JSON.parse(r);
  for (const k of Object.keys(o).filter((k) => k !== 'md')) assert.deepEqual(o[k], ['undefined', false, false, 'redefine threw', 'undefined'], k);
  assert.deepEqual(o.md, ['undefined', false, 'redefine threw', 'undefined']);
});
