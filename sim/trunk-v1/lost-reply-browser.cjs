// lost-reply-browser.cjs — the owner's phone on 12-20 (Pixel 7, 360 px, real Chromium): signed in, a
// refresh whose reply never arrives (the trunk rotated, the phone kept the old cookie), the retry
// minutes later. Before the fix the trunk called that a theft and revoked the phone, which then got
// the plain sign-in form. Run by sim/trunk-v1-auth.py; one JSON line per check, then {"done": true}.
//
//   NODE_PATH=branch/node_modules node sim/trunk-v1/lost-reply-browser.cjs <public url> <params JSON {email, password, recovery: [a, b], wait_ms}>
//
//   1  /account without a session → 302 /login?next=/account → the plain email + password + 2FA form
//      (this trunk has no passkey for the account: no passkey button is on the page, by design)
//   2  email + password + recovery code → lands on /account (the ?next= page)
//   3  refresh; put the OLD refresh cookie back (the lost reply); wait past the 30 s grace (fast: 3 s)
//   4  the retry with the old cookie → 200, still signed in            (red before the fix: 401 revoked)
//   5  the same old cookie again → 401 revoked (a fork is a theft)
//   6  /account → /login?next=/account → sign in again → back on /account
'use strict';
const { chromium, devices } = require('playwright');

const [url, paramsJson] = process.argv.slice(2);
const P = JSON.parse(paramsJson);
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const check = (name, ok, detail) => emit({ check: name, ok: !!ok, detail: ok ? undefined : detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const cookie = async (name) => (await ctx.cookies()).find((c) => c.name === name);
  const signIn = async (code) => {
    await page.fill('#l-email', P.email);
    await page.fill('#l-password', P.password);
    await page.click('#l-use-recovery');
    await page.fill('#l-recovery', code);
    await Promise.all([page.waitForURL(url + '/account', { timeout: 20000 }), page.click('#l-btn')]);
  };

  // 1 — nobody signed in: the page he was on sends him to the sign-in form, carrying ?next=
  await page.goto(url + '/account');
  await page.waitForSelector('#l-email');
  check('phone: /account signed out → /login?next=/account', new URL(page.url()).pathname === '/login' && new URL(page.url()).searchParams.get('next') === '/account', page.url());
  check('phone: the form is email + password + 2FA (placeholder 000000), no passkey button', (await page.getAttribute('#l-code', 'placeholder')) === '000000' && !(await page.$('#l-passkey')), await page.content().then((h) => h.slice(0, 200)));

  // 2 — a fresh sign-in returns to the page he was on
  await signIn(P.recovery[0]);
  const me = await page.evaluate(async () => { const r = await fetch('/t/me'); return { s: r.status, d: await r.json() }; });
  check('phone: fresh sign-in → back on /account, signed in', me.s === 200 && new URL(page.url()).pathname === '/account', [me.s, page.url()]);

  // 3 — the lost reply: rotate, then the phone still holds the old refresh cookie
  const old = await cookie('bifrost_refresh');
  const rot = await page.evaluate(async () => (await fetch('/t/auth/refresh', { method: 'POST' })).status);
  const fresh = await cookie('bifrost_refresh');
  check('phone: the refresh rotated (a new cookie)', rot === 200 && fresh.value !== old.value, [rot]);
  await ctx.addCookies([old]);
  await sleep(P.wait_ms || 3600);

  // 4 — the retry minutes later, from the phone's old cookie
  const retry = await page.evaluate(async () => { const r = await fetch('/t/auth/refresh', { method: 'POST' }); return { s: r.status, why: (await r.json().catch(() => ({}))).why }; });
  const still = await page.evaluate(async () => (await fetch('/t/me')).status);
  check('phone: the retry with the old cookie is answered (not "revoked"), the phone stays signed in', retry.s === 200 && still === 200, [retry, still]);

  // 5 — the same old cookie again: now it IS a fork (a thief or a second retry), the device is revoked
  await ctx.addCookies([old]);
  await sleep(P.wait_ms || 3600);
  const again = await page.evaluate(async () => { const r = await fetch('/t/auth/refresh', { method: 'POST' }); return { s: r.status, why: (await r.json().catch(() => ({}))).why }; });
  check('phone: the same old cookie a second time → 401 revoked', again.s === 401 && again.why === 'revoked', again);

  // 6 — revoked: the page he opens sends him to /login?next=…, a fresh sign-in returns to it
  await page.goto(url + '/account');
  await page.waitForSelector('#l-email');
  check('phone: revoked → /login?next=/account again', new URL(page.url()).searchParams.get('next') === '/account', page.url());
  await signIn(P.recovery[1]);
  check('phone: signed in again → back on /account', new URL(page.url()).pathname === '/account' && (await page.evaluate(async () => (await fetch('/t/me')).status)) === 200, page.url());
  check('phone: no page error', problems.length === 0, problems);
  await browser.close();
  emit({ done: true, last_step: 0 });
})().catch((e) => { emit({ check: 'lost-reply-browser.cjs ran to the end', ok: false, detail: String(e && e.stack || e) }); emit({ done: true, last_step: 0 }); process.exit(1); });
