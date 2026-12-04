// starting-window.cjs — a phone (Chromium, Pixel 7, signed in by cookie) opens the door while the computer is
// linked but its app is still starting; the driver (starting-window.py) brings the app up a few seconds later.
// Prints one JSON line: what the phone saw first, whether and when it landed in the app by itself, the final URL.
//   NODE_PATH=<playwright> node starting-window.cjs <shot dir> <JSON {url, origin, cookies, wait_ms}>
'use strict';
const { chromium, devices } = require('playwright');

const [out, cfgJson] = process.argv.slice(2);
const cfg = JSON.parse(cfgJson);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 } });
  await ctx.addCookies(Object.entries(cfg.cookies).map(([name, value]) => ({ name, value, url: cfg.origin })));
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const t0 = Date.now();
  let first = {};
  try {
    const resp = await page.goto(cfg.url);
    first = await page.evaluate(() => ({
      page: document.body ? document.body.dataset.page || '' : '',
      text: (document.body ? document.body.innerText : '').slice(0, 300),
    }));
    first.status = resp ? resp.status() : 0;
    await page.screenshot({ path: out + '/first.png', fullPage: true });
  } catch (e) {
    problems.push('goto: ' + String(e.message || e));
  }
  let landedMs = -1;
  let landedAt = 0;
  try {
    await page.waitForFunction(() => !!document.getElementById('the-app'), null, { timeout: cfg.wait_ms, polling: 100 });
    landedMs = Date.now() - t0;
    landedAt = Date.now();
    await page.screenshot({ path: out + '/landed.png', fullPage: true });
  } catch (e) {
    problems.push('never landed in the app: ' + String(e.message || e).split('\n')[0]);
    await page.screenshot({ path: out + '/never.png', fullPage: true }).catch(() => {});
  }
  const finalUrl = page.url();
  const finalText = await page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 200)).catch(() => '');
  console.log(JSON.stringify({ first, landed_ms: landedMs, landed_at: landedAt, final_url: finalUrl, final_text: finalText, problems }));
  await browser.close();
})();
