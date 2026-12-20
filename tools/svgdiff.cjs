// compare the drawn charts of two builds: every shape's box, length, stroke, fill, dash, anchor, font size. usage: node svgdiff.cjs <urlA> <urlB>
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [ua, ub] = process.argv.slice(2);
  const b = await chromium.launch();
  const kill = setTimeout(() => b.close().finally(() => process.exit(2)), 90000);
  const grab = async (u) => {
    const p = await b.newPage({ viewport: { width: 360, height: 800 } });
    await p.goto(u, { waitUntil: 'load' }); await p.waitForTimeout(400);
    await p.evaluate(() => document.querySelectorAll('.sw .py').forEach(e => e.style.display = 'block'));
    const r = await p.evaluate(() => [...document.querySelectorAll('svg.ch')].map(svg => {
      const q = v => Math.round(v * 2) / 2;
      return { label: svg.getAttribute('aria-label'), items: [...svg.querySelectorAll('path:not(.gl),rect,circle,text')].map(e => {
        const c = getComputedStyle(e); let bb = { x: 0, y: 0, width: 0, height: 0 }; try { bb = e.getBBox() } catch (_) {}
        const len = e.tagName === 'path' ? Math.round(e.getTotalLength()) : '';
        return [e.tagName, q(bb.x), q(bb.y), q(bb.width), q(bb.height), len, c.stroke, c.stroke === 'none' ? '' : c.strokeWidth, c.fill, c.strokeDasharray, c.opacity,
          e.tagName === 'text' ? c.textAnchor + ' ' + c.fontSize + ' ' + c.letterSpacing + ' ' + e.textContent : ''].join('|');
      }).sort() };
    }));
    await p.close(); return r;
  };
  try {
    const A = await grab(ua), B = await grab(ub);
    console.log('charts', A.length, B.length);
    for (let i = 0; i < Math.max(A.length, B.length); i++) {
      const a = (A[i] || { items: [] }).items, bb = (B[i] || { items: [] }).items;
      const sa = new Map(), sb = new Map(); a.forEach(x => sa.set(x, (sa.get(x) || 0) + 1)); bb.forEach(x => sb.set(x, (sb.get(x) || 0) + 1));
      const onlyA = [], onlyB = [];
      sa.forEach((n, x) => { const d = n - (sb.get(x) || 0); for (let k = 0; k < d; k++) onlyA.push(x) });
      sb.forEach((n, x) => { const d = n - (sa.get(x) || 0); for (let k = 0; k < d; k++) onlyB.push(x) });
      console.log(`#${i} ${(A[i] || B[i]).label.slice(0, 44)} · shapes ${a.length}/${bb.length} · only old ${onlyA.length} · only new ${onlyB.length}`);
      onlyA.slice(0, 6).forEach(x => console.log('   - ' + x.slice(0, 170))); onlyB.slice(0, 6).forEach(x => console.log('   + ' + x.slice(0, 170)));
    }
  } catch (e) { console.log('ERROR', String(e).slice(0, 400)) } finally { clearTimeout(kill); await b.close() }
})();
