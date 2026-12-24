'use strict';
// Tap probe for the skins e2e (test code only; nothing here is shipped). See e2e.cjs groups f, i, r.
const os = require('os');

// The tap probe (test code only, page side): every phone context gets it before the app's own scripts, so its capturing window
// listener runs first. `window.__tapArm()` arms it for the NEXT pointerdown; it stamps performance.now() at that event, then
// follows the page's own frames: the moment the app takes `data-recede` off (resp), the first frame after it (f0, where the fade
// starts), the first frame where the header is at opacity >= 0.99 (done), and the longest gap between frames over that window
// (gap, the tap → first frame wait included). Nothing in these numbers crosses to Playwright until the tap is over.
// E2E_TAP_DELAY_MS=<n> (the red-arm injection for (a)) swallows the armed tap's pointerdown and click and gives them to the page n ms
// later with smooth frames in between — a UI that comes back late, without anything else changing.
const TAP_DELAY = Number(process.env.E2E_TAP_DELAY_MS || 0);
const FADE_MS = Number(process.env.E2E_FADE_MS || 0);
const tapInit = ({ delay, fade }) => {
  const again = new WeakSet();
  // E2E_FADE_MS=<n>: the fade that brings the UI back (the header, list and composer carry data-skin-fade; the header is .oz-head) takes n ms
  // instead of the app's 250 — a style override in the page, on only from the armed tap to the end of that fade, and not under reduced
  // motion. Nothing in the app changes.
  if (fade > 0) {
    const css = `@media (prefers-reduced-motion: no-preference) { html[data-e2e-fade] [data-skin-fade], html[data-e2e-fade] .oz-head { transition-duration: ${fade}ms !important; } }`;
    const add = () => {
      const el = document.createElement('style');
      el.textContent = css;
      document.documentElement.appendChild(el);
    };
    if (document.documentElement) add();
    else new MutationObserver((_, ob) => { if (document.documentElement) { ob.disconnect(); add(); } }).observe(document, { childList: true });
  }
  let st = (window.__tap = null);
  window.__tapArm = () => {
    st = window.__tap = { armed: true, t0: null, resp: null, f0: null, v0: null, done: null, gap: 0, frames: 0, deferClick: false };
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
    if (fade > 0) document.documentElement.setAttribute('data-e2e-fade', '1');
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
      const o = me.resp !== null && head() ? Number(getComputedStyle(head()).opacity) : 0;
      if (o > 0.001 && me.v0 === null) me.v0 = n - me.t0;
      if (o >= 0.99) me.done = n - me.t0;
      else if (n - me.t0 < 8000) requestAnimationFrame(tick);
      if (me.done !== null || n - me.t0 >= 8000) document.documentElement.removeAttribute('data-e2e-fade');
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
// Two strict arms per tap, each with ONE longest frame of allowance (the frame is the longest one the page itself saw in the window,
// the tap → first frame wait included; software GL makes it long). `f0` = the first frame where data-recede is off, `v0` = the first
// frame where the header is visibly coming back (opacity > 0), `done` = the first frame at >= 0.99. All are frame times from the tap.
//  (a) the app answers: tap → f0 <= one frame. A slow app path, or E2E_TAP_DELAY_MS, goes red here.
//  (b) the fade: v0 → done <= 250 ms + one frame. v0 is a frame at which the fade has started, so only its end is quantised.
const g1 = (t) => Math.max(17, t.gap);
const tapStats = (t) => `${t.done === null ? 'never' : t.done.toFixed(1)} ms in all: app answered +${t.resp === null ? 'never' : t.resp.toFixed(1)} (frame +${t.f0 === null ? 'never' : t.f0.toFixed(1)}), visible +${t.v0 === null ? 'never' : t.v0.toFixed(1)}; longest frame ${t.gap.toFixed(1)} ms`;
const tapAnswer = (t) => {
  const ok = !!t && t.resp !== null && t.f0 !== null && t.f0 <= g1(t);
  return { ok, text: `${tapStats(t)}; answer frame ${t && t.f0 !== null ? t.f0.toFixed(1) : 'never'} <= ${t ? g1(t).toFixed(1) : '?'}` };
};
const tapFade = (t) => {
  const fade = t && t.done !== null && t.v0 !== null ? t.done - t.v0 : null;
  const ok = fade !== null && fade <= 250 + g1(t);
  return { ok, text: `${tapStats(t)}; fade ${fade === null ? 'never' : fade.toFixed(1)} <= ${t ? (250 + g1(t)).toFixed(1) : '?'}` };
};

module.exports = { TAP_DELAY, FADE_MS, tapInit, armTap, readTap, tapAnswer, tapFade };
