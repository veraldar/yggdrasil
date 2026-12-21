// crop one element of the page at phone width; usage: node crop.cjs <url> <out.png> <css selector> [index]
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [url, out, sel, idx = '0'] = process.argv.slice(2);
  const b = await chromium.launch();
  const kill = setTimeout(() => b.close().finally(() => process.exit(2)), 60000);
  try {
    const p = await b.newPage({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
    await p.goto(url, { waitUntil: 'load' }); await p.waitForTimeout(500);
    await p.evaluate(() => document.querySelectorAll('.rail').forEach(e => e.style.position = 'static'));
    const el = p.locator(sel).nth(+idx);
    await el.scrollIntoViewIfNeeded(); await el.screenshot({ path: out });
    console.log('ok', out);
  } catch (e) { console.log('ERROR', String(e).slice(0, 300)) } finally { clearTimeout(kill); await b.close() }
})();
