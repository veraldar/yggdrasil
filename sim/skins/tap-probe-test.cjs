'use strict';
// The tap probe (tap-probe.cjs) against a stub page — no rig, no app. A page that brings the UI back with a 250 ms fade must
// pass, also when its frames are long (a busy machine); a page that answers late, or whose fade is slow, must fail.
//   PW=<playwright path> node tap-probe-test.cjs
const { chromium, devices } = require(process.env.PW || 'playwright');
const { tapInit, armTap, readTap, tapAnswer, tapFade, recedeArm, readRecede, recedeFade } = require('./tap-probe.cjs');

const PAGE = (answerDelay, fadeMs, frameBusy, noShow) => `<!doctype html><meta name=viewport content="width=device-width">
<style>.oz-head{opacity:0;transition:opacity ${fadeMs}ms linear;height:40px;background:#888}</style>
<main data-recede="1"><div class="oz-head">head</div></main>
<script>
const head = document.querySelector('.oz-head');
const back = () => { document.querySelector('main').removeAttribute('data-recede'); ${noShow ? '' : 'head.style.opacity = 1;'} };
window.addEventListener('pointerdown', () => ${answerDelay} ? setTimeout(back, ${answerDelay}) : back(), true);
${frameBusy ? `const spin = () => { const t = performance.now(); while (performance.now() - t < ${frameBusy}); requestAnimationFrame(spin); }; requestAnimationFrame(spin);` : ''}
</script>`;

let pass = 0, fail = 0;
const ONLY = process.env.ONLY || ''; // ONLY=recede: just the way in
const expect = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); ok ? pass++ : fail++; };

(async () => {
  const b = await chromium.launch({ args: ['--use-gl=swiftshader'] });
  const run = async (inj, answerDelay, fadeMs, frameBusy, noShow, fadeFlag = 0) => {
    const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 } });
    await c.addInitScript(tapInit, { delay: inj, fade: fadeFlag });
    const p = await c.newPage();
    await p.route('http://probe.test/', (r) => r.fulfill({ contentType: 'text/html', body: PAGE(answerDelay, fadeMs, frameBusy, noShow) }));
    await p.goto('http://probe.test/');
    await p.waitForTimeout(300);
    await armTap(p);
    await p.touchscreen.tap(180, 200);
    const t = await readTap(p);
    await c.close();
    if (process.env.V) console.log('   ', JSON.stringify(t));
    return { t, a: tapAnswer(t), f: tapFade(t) };
  };
  const runs = async (n, ...a) => { const o = []; for (let i = 0; i < n; i++) o.push(await run(...a)); return o; };
  // arms: run(inject ms, app answer delay ms, fade ms, busy ms per frame). Each mutant must fail the arm it belongs to and only that one.
  const seen = (r) => r.t.t0 !== null;
  const show = (rs) => rs.map((r) => `${r.t.done === null ? 'never' : r.t.done.toFixed(0)}/${r.t.gap.toFixed(0)}`).join(',');
  let busy = [];
  if (ONLY !== 'recede') {
  const good = await runs(5, 0, 0, 250, 0);
  expect('perfect page, 17 ms frames: (a) and (b) pass (5/5)  ' + show(good), good.every((r) => r.a.ok && r.f.ok));
  busy = await runs(8, 0, 0, 250, 55);
  expect('perfect page, 55 ms frames (a busy machine): (a) and (b) pass (8/8)  ' + show(busy), busy.every((r) => r.a.ok && r.f.ok));
  const injected = await runs(3, 400, 0, 250, 0);
  expect('mutant: the tap reaches the page 400 ms late (E2E_TAP_DELAY_MS style): (a) red, (b) green (3/3)  ' + show(injected), injected.every((r) => seen(r) && !r.a.ok && r.f.ok));
  const slowApp = await runs(3, 0, 400, 250, 0);
  expect('mutant: the app answers 400 ms late: (a) red, (b) green (3/3)  ' + show(slowApp), slowApp.every((r) => seen(r) && !r.a.ok && r.f.ok));
  const busyLate = await runs(3, 0, 150, 250, 55);
  expect('mutant: the app answers 150 ms late on 55 ms frames: (a) red, (b) green (3/3)  ' + show(busyLate), busyLate.every((r) => seen(r) && !r.a.ok && r.f.ok));
  const slowFade = await runs(3, 0, 0, 600, 0);
  expect('mutant: a 600 ms fade: (a) green, (b) red (3/3)  ' + show(slowFade), slowFade.every((r) => seen(r) && r.a.ok && !r.f.ok));
  const slowFadeBusy = await runs(3, 0, 0, 600, 55);
  expect('mutant: a 600 ms fade on 55 ms frames: (a) green, (b) red (3/3)  ' + show(slowFadeBusy), slowFadeBusy.every((r) => seen(r) && r.a.ok && !r.f.ok));
  const flagged = await runs(3, 0, 0, 250, 0, false, 600);
  expect('the E2E_FADE_MS=600 flag on a perfect page: (a) green, (b) red (3/3)  ' + show(flagged), flagged.every((r) => seen(r) && r.a.ok && !r.f.ok));
  const flaggedBusy = await runs(3, 0, 0, 250, 55, false, 600);
  expect('the E2E_FADE_MS=600 flag on 55 ms frames: (a) green, (b) red (3/3)  ' + show(flaggedBusy), flaggedBusy.every((r) => seen(r) && r.a.ok && !r.f.ok));
  const never = await runs(2, 0, 0, 250, 0, true);
  expect('mutant: the app answers but the header never comes back: (a) green, (b) red (2/2)', never.every((r) => seen(r) && r.a.ok && !r.f.ok));
  }
  // the way in: the page sets data-recede by itself, 200 ms after it is armed; its rule fades the header out. stallAt/stallMs = one long
  // task that many ms after data-recede (the stage starting to speak).
  const RPAGE = (fadeMs, frameBusy, stallMs, stallAt, lateMs) => `<!doctype html><meta name=viewport content="width=device-width">
<style>.oz-head{opacity:1;transition:opacity ${fadeMs}ms ease ${lateMs}ms;height:40px;background:#888}
@media all{[data-skin-main][data-recede] [data-skin-fade]{opacity:0}}</style>
<main data-skin-main=""><div class="oz-head" data-skin-fade>head</div></main>
<script>
const busy = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };
window.go = () => setTimeout(() => { document.querySelector('main').setAttribute('data-recede', '1'); ${stallMs ? `setTimeout(() => busy(${stallMs}), ${stallAt});` : ''} }, 200);
${frameBusy ? `const spin = () => { busy(${frameBusy}); requestAnimationFrame(spin); }; requestAnimationFrame(spin);` : ''}
</script>`;
  const recede = async (n, fadeMs, frameBusy = 0, stallMs = 0, stallAt = 0, red = '', lateMs = 0) => Promise.all(Array.from({ length: n }, async () => {
    const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 } });
    const p = await c.newPage();
    await p.route('http://probe.test/', (r) => r.fulfill({ contentType: 'text/html', body: RPAGE(fadeMs, frameBusy, stallMs, stallAt, lateMs) }));
    await p.goto('http://probe.test/');
    await p.evaluate(recedeArm, red);
    await p.evaluate(() => window.go());
    const t = await readRecede(p);
    await c.close();
    return { t, f: recedeFade(t) };
  }));
  const rshow = (rs) => rs.map((r) => `${r.t.done === null ? 'never' : `${(r.t.v0 - r.t.f0).toFixed(0)}+${(r.t.done - r.t.v0).toFixed(0)}`}/${r.t.gap.toFixed(0)}`).join(',');
  for (const [name, want, ...a] of [
    ['recede: a 250 ms fade is green', true, 3, 250],
    ['recede: a 250 ms fade on 55 ms frames is green', true, 3, 250, 55],
    ['recede: a 250 ms fade with a 900 ms stall in it is green', true, 3, 250, 0, 900, 60],
    ['recede mutant: a 600 ms fade is red', false, 3, 600],
    ['recede mutant: a 600 ms fade on 55 ms frames is red', false, 3, 600, 55],
    ['recede mutant: a 250 ms fade that starts 400 ms late is red', false, 3, 250, 0, 0, 0, '', 400],
    ['recede mutant: the same on 55 ms frames is red', false, 3, 250, 55, 0, 0, '', 400],
    ['recede mutant: the opacity rule taken out (E2E_RECEDE_RED=rule) is red', false, 2, 250, 0, 0, 0, 'rule'],
  ]) {
    const rs = await recede(...a);
    expect(`${name} (${rs.length}/${rs.length})  ${rshow(rs)}`, rs.every((r) => r.t.on === 0 && r.f.ok === want));
  }
  // not a guard, a note: the real frame lengths this probe sees on a perfect page
  if (busy.length) console.log('note  perfect page, 55 ms frames, total/longest frame: ' + show(busy));
  await b.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
