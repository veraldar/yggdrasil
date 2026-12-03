// claim-dead-link.cjs — what a phone shows on /claim for a claim link that no longer works (onboarding break #5).
// Opens each URL as a Pixel 7 and prints one JSON line per page: the claim pill, the visible block's title and
// text, and whether a raw JSON error is on screen. The verdicts are the driver's (claim-dead-link.py).
//
//   NODE_PATH=<a node_modules with playwright> node sim/trunk-v1/claim-dead-link.cjs <shot dir> <JSON [{name, url}]>
'use strict';
const { chromium, devices } = require('playwright');

const [out, listJson] = process.argv.slice(2);
const list = JSON.parse(listJson);

(async () => {
  const browser = await chromium.launch();
  const res = [];
  for (const s of list) {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const problems = [];
    page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
    let seen = {};
    try {
      await page.goto(s.url);
      // the page settles on one visible block (the dead link's, the Approve step, or the waiting one)
      await page.waitForFunction(() => ['c-dead', 'c-approve', 'c-wait'].some((id) => { const e = document.getElementById(id); return e && !e.hidden; }), null, { timeout: 10000 });
      await page.waitForTimeout(200);
      seen = await page.evaluate(() => {
        const vis = ['c-dead', 'c-approve', 'c-wait', 'c-signup'].find((id) => { const e = document.getElementById(id); return e && !e.hidden; }) || '';
        const blk = document.getElementById(vis);
        return {
          block: vis,
          pill: (document.getElementById('claim-pill') || {}).textContent || '',
          title: blk ? (blk.querySelector('h2') || {}).textContent || '' : '',
          text: blk ? blk.innerText : '',
          json_on_screen: /\{\s*"error"/.test(document.body.innerText),
          wide: document.documentElement.scrollWidth > window.innerWidth + 1,
          url: location.href,
        };
      });
      await page.screenshot({ path: out + '/' + s.name + '.png', fullPage: true });
    } catch (e) {
      problems.push(String(e.message || e));
    }
    res.push({ name: s.name, problems, ...seen });
    await ctx.close();
  }
  await browser.close();
  for (const r of res) console.log(JSON.stringify(r));
})();
