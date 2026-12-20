// screenshot the page between two elements at phone width. usage: node region.cjs <url> <out.png> <fromSelector> [toSelector] [open-details: 0|1|selector]
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [url, out, from, to = '', open = '0'] = process.argv.slice(2);
  const b = await chromium.launch();
  const kill = setTimeout(() => b.close().finally(() => process.exit(2)), 60000);
  try {
    const p = await b.newPage({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
    await p.goto(url, { waitUntil: 'load' }); await p.waitForTimeout(400);
    const box = await p.evaluate(([from, to, open]) => {
      document.querySelectorAll('.rail').forEach(e => e.style.position = 'static');
      if (open === '1') document.querySelectorAll('details').forEach(d => d.open = true);
      else if (open !== '0') document.querySelectorAll(open).forEach(d => d.open = true);
      const y0 = document.querySelector(from).getBoundingClientRect().top + scrollY;
      const y1 = to ? document.querySelector(to).getBoundingClientRect().top + scrollY : document.documentElement.scrollHeight;
      return [Math.max(0, Math.floor(y0) - 6), Math.ceil(y1)];
    }, [from, to, open]);
    await p.screenshot({ path: out, clip: { x: 0, y: box[0], width: 360, height: Math.min(box[1] - box[0], 3200) }, fullPage: true });
    console.log('ok', out, box[1] - box[0]);
  } catch (e) { console.log('ERROR', String(e).slice(0, 300)) } finally { clearTimeout(kill); await b.close() }
})();
