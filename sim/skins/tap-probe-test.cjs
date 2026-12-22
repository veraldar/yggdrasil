'use strict';
// The tap probe (tap-probe.cjs) against a stub page — no rig, no app. A page that brings the UI back with a 250 ms fade must
// pass, also when its frames are long (a busy machine); a page that answers late, or whose fade is slow, must fail.
//   PW=<playwright path> node tap-probe-test.cjs
const { chromium, devices } = require(process.env.PW || 'playwright');
const { tapInit, armTap, readTap, tapVerdict } = require('./tap-probe.cjs');

const PAGE = (answerDelay, fadeMs, frameBusy) => `<!doctype html><meta name=viewport content="width=device-width">
<style>.oz-head{opacity:0;transition:opacity ${fadeMs}ms linear;height:40px;background:#888}</style>
<main data-recede="1"><div class="oz-head">head</div></main>
<script>
const head = document.querySelector('.oz-head');
const back = () => { document.querySelector('main').removeAttribute('data-recede'); head.style.opacity = 1; };
window.addEventListener('pointerdown', () => ${answerDelay} ? setTimeout(back, ${answerDelay}) : back(), true);
${frameBusy ? `const spin = () => { const t = performance.now(); while (performance.now() - t < ${frameBusy}); requestAnimationFrame(spin); }; requestAnimationFrame(spin);` : ''}
</script>`;

let pass = 0, fail = 0;
const expect = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); ok ? pass++ : fail++; };

(async () => {
  const b = await chromium.launch({ args: ['--use-gl=swiftshader'] });
  const run = async (inj, answerDelay, fadeMs, frameBusy) => {
    const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 } });
    await c.addInitScript(tapInit, inj);
    const p = await c.newPage();
    await p.route('http://probe.test/', (r) => r.fulfill({ contentType: 'text/html', body: PAGE(answerDelay, fadeMs, frameBusy) }));
    await p.goto('http://probe.test/');
    await p.waitForTimeout(300);
    await armTap(p);
    await p.touchscreen.tap(180, 200);
    const t = await readTap(p);
    await c.close();
    if (process.env.V) console.log('   ', JSON.stringify(t));
    return { t, v: tapVerdict(t) };
  };
  const runs = async (n, ...a) => { const o = []; for (let i = 0; i < n; i++) o.push(await run(...a)); return o; };
  // arms: [inject ms, app answer delay ms, fade ms, busy ms per frame]
  const good = await runs(5, 0, 0, 250, 0);
  expect('a 250 ms fade answered at once passes (5/5)  ' + good.map((r) => r.t.done && r.t.done.toFixed(0)).join(','), good.every((r) => r.v.ok));
  const busy = await runs(5, 0, 0, 250, 55);
  expect('the same page with 55 ms frames (a busy machine) still passes (5/5)  ' + busy.map((r) => `${r.t.done && r.t.done.toFixed(0)}/${r.t.gap.toFixed(0)}`).join(','), busy.every((r) => r.v.ok));
  // not a guard, an illustration: with long frames a perfect page often needs more than 250 ms + ONE frame (the red this replaces: 312 ms vs 307)
  console.log('note  55 ms frames, perfect page: ' + busy.map((r) => `${r.t.done.toFixed(0)} ms vs 250 + 1 frame = ${(250 + Math.max(17, r.t.gap)).toFixed(0)}, 250 + 2 frames = ${(250 + 2 * Math.max(17, r.t.gap)).toFixed(0)}`).join(' | '));
  const busyLate = await runs(3, 0, 150, 250, 55);
  expect('mutant: the app answers 150 ms late on 55 ms frames fails (3/3)  ' + busyLate.map((r) => `${r.t.done && r.t.done.toFixed(0)}/${r.t.gap.toFixed(0)}`).join(','), busyLate.every((r) => !r.v.ok && r.t.done !== null));
  const late = await runs(3, 0, 400, 250, 0);
  expect('mutant: the UI is given the tap 400 ms late (E2E_TAP_DELAY_MS style) fails (3/3)  ' + late.map((r) => r.t.done && r.t.done.toFixed(0)).join(','), late.every((r) => !r.v.ok && r.t.t0 !== null && r.t.done !== null));
  const slowApp = await runs(3, 0, 400, 250, 0).then(() => runs(3, 400, 0, 250, 0));
  expect('mutant: the app itself answers 400 ms late fails (3/3)  ' + slowApp.map((r) => r.t.done && r.t.done.toFixed(0)).join(','), slowApp.every((r) => !r.v.ok && r.t.t0 !== null && r.t.done !== null));
  const slowFade = await runs(3, 0, 0, 600, 0);
  expect('mutant: a 600 ms fade fails (3/3)  ' + slowFade.map((r) => r.t.done && r.t.done.toFixed(0)).join(','), slowFade.every((r) => !r.v.ok && r.t.t0 !== null && r.t.done !== null));
  const never = await run(0, 0, 250, 0).then(async () => {
    const c = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 } });
    await c.addInitScript(tapInit, 0);
    const p = await c.newPage();
    await p.route('http://probe.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<main data-recede="1"><div class="oz-head" style="opacity:0">h</div></main>' }));
    await p.goto('http://probe.test/');
    await armTap(p);
    await p.touchscreen.tap(180, 200);
    const t = await readTap(p);
    await c.close();
    return { ...tapVerdict(t), seen: t.t0 !== null };
  });
  expect('mutant: the UI never comes back fails (the tap was seen, nothing came back)', !never.ok && never.seen && never.text === 'the UI never came back');
  await b.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
