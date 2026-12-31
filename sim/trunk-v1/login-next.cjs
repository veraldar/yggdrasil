// login-next.cjs — the owner's return path in Chromium (Pixel-like 390x844): a signed-out browser asks for
// /account, lands on /login?next=/account, signs in (email + password, second factor by recovery code) and must
// end up on /account (not on /). Run by sim/trunk-v1-auth.py against its own trunk; prints one JSON line per
// check ({"check", "ok", "detail"}), then {"done": true, "last_step": N}.
//
//   NODE_PATH=branch/node_modules node sim/trunk-v1/login-next.cjs <public url> <shot dir> <params JSON>
//   params: {email, password, recovery, last_step}
'use strict';
const { chromium, devices } = require('playwright');

const [url, out, paramsJson] = process.argv.slice(2);
const P = JSON.parse(paramsJson);
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const check = (name, ok, detail) => { emit({ check: name, ok: !!ok, detail: ok ? undefined : detail }); return ok; };

(async () => {
  const browser = await chromium.launch();
  // a fresh, signed-out context: no cookies, no storage
  const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push('console: ' + m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  try {
    // 1 · the bare navigation to /account (what the owner's phone does): the server sends it to the login page
    await page.goto(url + '/account');
    await page.waitForSelector('#l-email:not([hidden])');
    let u = new URL(page.url());
    check('signed-out /account → /login?next=/account in the browser', u.pathname === '/login' && u.searchParams.get('next') === '/account', page.url());

    // 2 · the login page itself, as the next link is typed
    await page.goto(url + '/login?next=/account');
    await page.waitForSelector('#l-email:not([hidden])');
    await page.waitForTimeout(300);
    await page.screenshot({ path: out + '/login-390.png', fullPage: true });
    check('the login page at 390x844 is drawn and nothing is wider than the screen', (await noOverflow()) && await page.isVisible('#l-btn'), page.url());

    // 3 · sign in: email + password, second factor by recovery code
    await page.fill('#l-email', P.email);
    await page.fill('#l-password', P.password);
    await page.click('#l-use-recovery');
    await page.fill('#l-recovery', P.recovery);
    await Promise.all([page.waitForURL((x) => new URL(x).pathname !== '/login', { timeout: 15000 }), page.click('#l-btn')]);
    await page.waitForSelector('[data-page="account"]', { timeout: 10000 });
    u = new URL(page.url());
    check('after sign-in the page lands on /account (the ?next= return), not on /', u.pathname === '/account', page.url());
    check('the landing page is the account page', await page.isVisible('[data-page="account"]') || (await page.locator('[data-page="account"]').count()) > 0, page.url());
    await page.waitForTimeout(500);
    await page.screenshot({ path: out + '/account-390.png', fullPage: true });
    check('the landing page at 390x844: nothing wider than the screen', await noOverflow(), page.url());
    const me = await page.evaluate(async () => { const r = await fetch('/t/me', { credentials: 'same-origin' }); return { status: r.status, j: await r.json().catch(() => null) }; });
    check('the browser holds a live admin device', me.status === 200 && me.j && me.j.device && me.j.device.role === 'admin', me);
  } catch (e) {
    check('ran to the end', false, String((e && e.stack) || e) + ' @ ' + page.url());
  }
  check('no console error or page error', problems.length === 0, problems);
  await browser.close();
  emit({ done: true, last_step: P.last_step || 0 });
})();
