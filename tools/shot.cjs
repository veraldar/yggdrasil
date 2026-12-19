// full-page screenshots at phone width; usage: node shot.cjs <out.png> <url> [width] [height]
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [out, url, w = '360', h = '800'] = process.argv.slice(2);
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1 });
  await p.goto(url, { waitUntil: 'load', timeout: 60000 });
  await p.waitForTimeout(1500);
  await p.screenshot({ path: out, fullPage: true });
  const r = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight }));
  console.log(out, JSON.stringify(r));
  await b.close();
})();
