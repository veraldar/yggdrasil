// These rigs draw with software GL, on a machine that also builds: a live figure can fall under the app's 15 fps for 10 s, and then the app
// rightly drops her and the check looks at an empty chat. How fast she draws is judged by the skin kit (run.perf), not here: her frame rate
// is told to the app as at least 30, everything else she says passes unchanged. The slowest rate she really had stays in `window.__fps`.
//   await context.addInitScript(softGl)   before the page is opened
//   await shown(page)                     throws when the figure is not in the page (any more): no colour is read off an empty spot
const softGl = () => {
  if (window !== top) return;
  window.__fps = null;
  addEventListener('message', (e) => {
    const d = e.data;
    if (d?.ygg !== 'skin/1' || d.kind !== 'perf' || typeof d.fps !== 'number' || !e.isTrusted) return;
    window.__fps = Math.min(window.__fps ?? Infinity, d.fps);
    if (d.fps >= 30) return;
    e.stopImmediatePropagation();
    dispatchEvent(new MessageEvent('message', { data: { ...d, fps: 30 }, origin: e.origin, source: e.source }));
  }, true);
};
const shown = async (p) => {
  const s = await p.evaluate(() => ({ on: !!document.querySelector('[data-testid="skin-main"][data-state="ready"]'), fps: window.__fps }));
  if (!s.on) throw new Error(`the figure is not in the page any more (slowest second: ${s.fps} fps)`);
  return s;
};
module.exports = { softGl, shown };
