'use strict';
// The tap probe (tap-probe.cjs) against a stub page — no rig, no app. A page that brings the UI back with a 250 ms fade must
// pass, also when its frames are long (a busy machine); a page that answers late, or whose fade is slow, must fail.
//   PW=<playwright path> node tap-probe-test.cjs
const { chromium, devices } = require(process.env.PW || 'playwright');
const { tapInit, armTap, readTap, tapAnswer, tapFade } = require('./tap-probe.cjs');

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
  const good = await runs(5, 0, 0, 250, 0);
  expect('perfect page, 17 ms frames: (a) and (b) pass (5/5)  ' + show(good), good.every((r) => r.a.ok && r.f.ok));
  const busy = await runs(8, 0, 0, 250, 55);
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
  // not a guard, a note: the real frame lengths this probe sees on a perfect page
  console.log('note  perfect page, 55 ms frames, total/longest frame: ' + show(busy));
  await b.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
