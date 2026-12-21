// the live #evolution tab at phone width: text dump + full-page screenshot (read-only GET of the public page)
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await p.goto('https://veraldar.org/world-tree.html#evolution', { waitUntil: 'networkidle', timeout: 60000 });
  await p.click('#tab-evolution').catch(()=>{});
  await p.waitForTimeout(3000);
  const txt = await p.$eval('#tp-evolution', e => e.innerText);
  require('fs').writeFileSync(process.argv[3], txt);
  await p.locator('#tp-evolution').screenshot({ path: process.argv[2] });
  console.log(txt.length);
  await b.close();
})();
