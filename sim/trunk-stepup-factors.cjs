// The approve-root page's "confirm it's you" screen (/auth/root), the trunk API mocked: which second
// factors it offers. 12-02 18:39: it asked a passkey-only owner for a 6-digit authenticator code —
// one that can never pass — and five tries locked them out of approving a root.
//   node sim/trunk-stepup-factors.cjs [auth-root.html ui.js]   (default: this tree's trunk assets)
// Playwright from branch/node_modules (PW_MOD overrides). Exit 0 = every check passed.
const fs = require('fs');
const path = require('path');
const A = path.join(__dirname, '..', 'trunk', 'src', 'v1', 'roots', 'assets');
const { chromium } = require(process.env.PW_MOD || path.join(__dirname, '..', 'branch', 'node_modules', 'playwright'));
const [html, js] = [fs.readFileSync(process.argv[2] || path.join(A, 'auth-root.html'), 'utf8'), fs.readFileSync(process.argv[3] || path.join(A, 'ui.js'), 'utf8')];
const page = `<!doctype html><html><head><meta charset="utf-8"></head><body>${html.replace(/\{\{HOST\}\}/g, 't.test')}<script src="/t/roots/ui.js"></script></body></html>`;
let fails = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' — got ' + JSON.stringify(got)}`); if (!ok) fails++; };

async function run(browser, totpEnrolled) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const p = await ctx.newPage();
  const posts = [];
  const J = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await p.route('http://localhost:9/**', async (route) => {
    const u = new URL(route.request().url()), m = route.request().method();
    if (u.pathname === '/auth/root') return route.fulfill({ status: 200, contentType: 'text/html', body: page });
    if (u.pathname === '/t/roots/ui.js') return route.fulfill({ status: 200, contentType: 'text/javascript', body: js });
    if (u.pathname === '/t/me') return J(route, 200, { account: { email: 'owner@example.org' } });
    if (u.pathname === '/t/state') return J(route, 200, { claimed: true, methods: ['passkey'] });
    if (u.pathname === '/t/account') return J(route, 200, { account: { email: 'owner@example.org' }, methods: ['passkey'], totp: { enrolled: totpEnrolled }, passkeys: [{ id: 'k' }] });
    if (u.pathname === '/t/roots/enroll/enr1' && m === 'GET') return J(route, 200, { id: 'enr1', name: 'box', os: 'linux', arch: 'x86_64', wg_fp: 'fp', status: 'pending', expires_in: 600 });
    if (u.pathname === '/t/roots/enroll/enr1/approve') return J(route, 403, { error: 'step up', step_up: true });
    if (u.pathname === '/t/auth/step-up') { posts.push(route.request().postDataJSON()); return J(route, 400, { error: 'this account has no authenticator app — use your passkey or a recovery code', why: 'no-authenticator' }); }
    return J(route, 404, {});
  });
  await p.goto('http://localhost:9/auth/root?e=enr1');
  await p.locator('#r-connect').click();
  await p.locator('#r-stepup').waitFor({ state: 'visible' });
  await p.waitForTimeout(300);
  const v = await p.evaluate(() => ({
    lead: document.getElementById('r-stepup-lead').textContent,
    ph: document.getElementById('r-stepup-code').placeholder,
    im: document.getElementById('r-stepup-code').getAttribute('inputmode'),
    pk: !document.getElementById('r-stepup-passkey').hidden,
    pkMain: document.getElementById('r-stepup-passkey').classList.contains('ok'),
    focusCode: document.activeElement && document.activeElement.id === 'r-stepup-code',
  }));
  const who = totpEnrolled ? 'passkey + authenticator' : 'passkey only';
  if (totpEnrolled) {
    check(`${who}: the authenticator is offered`, /a code from your authenticator/.test(v.lead) && v.ph === '000000' && v.im === 'numeric', v);
    check(`${who}: the code box has the focus`, v.focusCode, v);
  } else {
    check(`${who}: no authenticator offered — passkey or a recovery code`, !/authenticator/.test(v.lead) && /your passkey, or a recovery code\.$/.test(v.lead), v.lead);
    check(`${who}: the box asks for a recovery code, not 6 digits`, v.ph === 'XXXX-XXXX-XXXX-XXXX' && v.im === 'text', v);
    check(`${who}: the passkey is the main button, no keyboard over it`, v.pk && v.pkMain && !v.focusCode, v);
    await p.fill('#r-stepup-code', '123456');
    await p.locator('#r-stepup-form button[type=submit]').click();
    await p.locator('#r-stepup-err').waitFor({ state: 'visible' });
    const err = await p.locator('#r-stepup-err').textContent();
    check(`${who}: 6 digits typed anyway → the trunk's plain answer is shown`, /no authenticator app/.test(err), err);
  }
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  try { await run(browser, false); await run(browser, true); } finally { await browser.close(); }
  console.log(fails ? `FAILED: ${fails}` : 'OK: 0 failures');
  process.exit(fails ? 1 : 0);
})();
