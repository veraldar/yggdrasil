'use strict';
// Tap probe for the skins e2e (test code only; nothing here is shipped). See e2e.cjs groups f, i, r.
const os = require('os');

// The tap probe (test code only, page side): every phone context gets it before the app's own scripts, so its capturing window
// listener runs first. `window.__tapArm()` arms it for the NEXT pointerdown; it stamps performance.now() at that event, then
// follows the page's own frames: the moment the app takes `data-recede` off (resp), the first frame after it (f0, where the fade
// starts), the first frame where the header is at opacity >= 0.99 (done), and the longest gap between frames over that window
// (gap, the tap → first frame wait included). Nothing in these numbers crosses to Playwright until the tap is over.
// E2E_TAP_DELAY_MS=<n> (the red-arm injection) swallows the armed tap's pointerdown and click and gives them to the page n ms
// later with smooth frames in between — a UI that comes back late, without anything else changing.
const TAP_DELAY = Number(process.env.E2E_TAP_DELAY_MS || 0);
const tapInit = (delay) => {
  const again = new WeakSet();
  let st = (window.__tap = null);
  window.__tapArm = () => {
    st = window.__tap = { armed: true, t0: null, resp: null, f0: null, done: null, gap: 0, frames: 0, deferClick: false };
  };
  const head = () => document.querySelector('.oz-head');
  const give = (ev, init) => {
    const c = new (ev.type === 'click' ? MouseEvent : PointerEvent)(ev.type, ev);
    again.add(c);
    setTimeout(() => ev.target.dispatchEvent(c), init);
  };
  window.addEventListener('pointerdown', (ev) => {
    if (again.has(ev) || !st || !st.armed) return;
    st.armed = false;
    const me = st;
    me.t0 = performance.now();
    me.deferClick = delay > 0;
    new MutationObserver((_, ob) => {
      if (me.resp === null && !document.querySelector('[data-recede="1"]')) {
        me.resp = performance.now() - me.t0;
        ob.disconnect();
      }
    }).observe(document, { attributes: true, attributeFilter: ['data-recede'], subtree: true });
    let prev = me.t0;
    // frame time (the rAF argument), not performance.now(): every callback of one frame shares it, and it is the clock the
    // fade runs on — work done by earlier callbacks of the same frame (her WebGL draw) must not read as the fade being late
    const tick = (n) => {
      me.gap = Math.max(me.gap, n - prev);
      prev = n;
      me.frames++;
      if (me.resp !== null && me.f0 === null) me.f0 = n - me.t0;
      if (me.resp !== null && head() && Number(getComputedStyle(head()).opacity) >= 0.99) me.done = n - me.t0;
      else if (n - me.t0 < 8000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    if (delay > 0) {
      ev.stopImmediatePropagation();
      give(ev, delay);
    }
  }, true);
  window.addEventListener('click', (ev) => {
    if (again.has(ev) || !st || !st.deferClick) return;
    st.deferClick = false;
    ev.stopImmediatePropagation();
    ev.preventDefault();
    give(ev, delay);
  }, true);
};
const armTap = (page) => page.evaluate(() => window.__tapArm());
// the tap is over when the page says `done` (or after 4 s): read the numbers once, plus the machine's load next to them
const readTap = async (page) => {
  await page.waitForFunction(() => window.__tap && window.__tap.done !== null, null, { timeout: 4000, polling: 'raf' }).catch(() => {});
  const t = await page.evaluate(() => window.__tap);
  return { ...t, load: Number(os.loadavg()[0].toFixed(2)), cpus: os.cpus().length };
};
// The bound: 250 ms + this renderer's own longest frame, counted twice — a 250 ms fade is seen at frame granularity at both ends:
// the first frame after the app answers (where the fade starts) and the first frame at or after its end (where the page sees
// opacity >= 0.99) each cost up to one frame, and the frame is the longest one the page itself saw in that window (software GL
// makes it long). The pieces are in the line: app answered (data-recede off), first frame, fade.
const tapVerdict = (t) => {
  if (!t || t.done === null || t.resp === null) return { ok: false, text: 'the UI never came back' };
  const g = Math.max(17, t.gap);
  const fade = t.done - t.f0;
  const ok = t.done <= 250 + 2 * g;
  return { ok, text: `${t.done.toFixed(1)} ms in all: app answered +${t.resp.toFixed(1)}, first frame +${t.f0.toFixed(1)}, fade ${fade.toFixed(1)}; longest frame ${t.gap.toFixed(1)} ms` };
};

module.exports = { TAP_DELAY, tapInit, armTap, readTap, tapVerdict };
