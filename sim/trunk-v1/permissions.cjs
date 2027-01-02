// permissions.cjs — what an admin taps on /trunk/permissions, what a user branch sees there, and what the
// trunk then holds. Run by permissions.py: node permissions.cjs <url> <out dir> <ctl argv as JSON>, the
// claimed admin (claim-admin.py) as JSON on stdin. Exit 1 on a red check, a console error or a page wider
// than the phone.
'use strict';
const { chromium, devices } = require('playwright');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');

const [url, out, ctlJson] = process.argv.slice(2);
const ctl = JSON.parse(ctlJson);
const who = JSON.parse(fs.readFileSync(0, 'utf8'));
let red = 0;
const check = (name, ok, got) => {
  if (!ok) red++;
  console.log((ok ? 'ok   ' : 'RED  ') + name + (ok ? '' : '  got ' + JSON.stringify(got)));
};

function totp(secret, after) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/[\s=]/g, '').toUpperCase()) bits += A.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = Math.max(Math.floor(Date.now() / 30000), after + 1);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', key).update(buf).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

(async () => {
  const browser = await chromium.launch();
  const open = async () => {
    const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) check('console: ' + m.text(), false); });
    page.on('pageerror', (e) => check('pageerror: ' + e.message, false));
    return page;
  };
  let n = 0;
  const shot = async (page, name) => {
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/${String(++n).padStart(2, '0')}-${name}.png`, fullPage: true });
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    check(`${name}: fits the phone`, w <= 360, w);
  };
  const go = async (page) => { await page.goto(url + '/trunk/permissions'); await page.waitForSelector('#m-branches .oz-perm-row'); };
  const cell = (page, label) => page.locator(`button.oz-cell[aria-label="${label}"]`);
  const row = (page, name) => page.$$eval('#m-roots .oz-cell', (all, name) => all.filter((b) => b.getAttribute('aria-label').startsWith(name + ' ')).map((b) => b.textContent + ('changed' in b.dataset ? '*' : '')).join(' '), name);
  const said = (page) => page.locator('#m-say').textContent();
  const roles = (page) => page.evaluate(() => fetch('/t/roles').then((r) => r.json()));
  const save = async (page, code) => {
    const answer = page.waitForResponse((r) => r.url().endsWith('/t/roles') && r.request().method() === 'PUT');
    await page.fill('#m-code', code);
    await page.click('#m-save');
    return (await answer).status();
  };
  const codes = who.recovery_codes.slice();

  // the claimed browser, a second browser signed in with password + 2FA, a phone that came by QR
  const admin = await open();
  await admin.context().addCookies(Object.entries(who.cookies).map(([name, value]) => ({ name, value, url })));
  const second = await open();
  await second.goto(url + '/login');
  const signed = await second.evaluate(async ([email, password, code]) => {
    const post = (p, b) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ s: r.status, d: await r.json() }));
    const a = await post('/t/auth/login', { email, password });
    return post('/t/auth/mfa', { mfa_ticket: a.d.mfa_ticket, totp: code });
  }, [who.email, who.password, totp(who.totp_secret, who.last_step)]);
  check('a second browser signs in', signed.s === 200, signed);
  const phone = await open();
  await phone.goto(JSON.parse(execFileSync(ctl[0], [...ctl.slice(1), 'pair-qr']).toString()).url);
  await phone.waitForURL(url + '/offline', { timeout: 15000 });

  // ---- before the first save
  await admin.goto(url + '/trunk');
  await admin.waitForSelector('#d-list .dev-row');
  await shot(admin, 'trunk');
  await admin.click('#d-perms');
  await admin.waitForSelector('#m-branches .oz-perm-row');
  check('nothing saved: the bar says so and offers the save', (await said(admin)) === 'not in force yet' && (await admin.isVisible('#m-save')), await said(admin));
  check('every root: see and add', (await row(admin, 'every root')) === 'on on off off', await row(admin, 'every root'));
  await shot(admin, 'first');

  // ---- a phone that came by QR is made admin, before any rule is saved
  const list = await admin.evaluate(() => fetch('/t/devices').then((r) => r.json()));
  const phoneId = list.devices.find((d) => d.created_via === 'qr').id;
  const secondId = signed.d.device;
  const branch = (id) => admin.locator(`#m-branches .oz-perm-row[data-id="${id}"]`);
  const pick = (r) => admin.locator('#m-branches .oz-chips button', { hasText: r }).click();
  const may = (p) => p.evaluate(() => fetch('/t/devices').then((r) => r.json()).then((d) => d.role + ' ' + d.devices.length));
  await branch(phoneId).click();
  const which = await admin.locator('#m-branches .m-hint').textContent();
  check('the phone says how and when it came', /^came by QR · .*\d{4}.*\d\d:\d\d/.test(which), which);
  await pick('admin');
  check('it is one change', (await said(admin)) === '1 change', await said(admin));
  await shot(admin, 'qr-admin');
  check('a wrong code does not raise it', (await save(admin, '000000')) !== 200 && (await may(phone)) === 'member 1', await may(phone));
  check('a good code does', (await save(admin, codes.pop())) === 200 && (await may(phone)) === 'admin 3', await may(phone));
  check('a role alone puts no rule in force', (await roles(admin)).state === 'never', (await roles(admin)).state);
  await go(phone);
  check('the phone may change the page now', await phone.isVisible('#m-role-blk'));
  await shot(phone, 'phone-is-admin');
  await go(admin);
  await branch(phoneId).click();
  await pick('user');
  check('and back to user', (await save(admin, codes.pop())) === 200 && (await may(phone)) === 'member 1', await may(phone));
  await go(admin);

  // ---- the taps
  await cell(admin, 'thor see').click();
  check('see off on one root shuts that root', (await row(admin, 'thor')) === 'off* off* off off', await row(admin, 'thor'));
  await cell(admin, 'hub change').click();
  check('one root may differ', (await row(admin, 'hub')) === 'on on on* off', await row(admin, 'hub'));
  check('three changes are counted', (await said(admin)) === '3 changes', await said(admin));
  await cell(admin, 'every root see').click();
  check('every root unseen: all rows are off', (await row(admin, 'every root')) === 'off off off off' && (await row(admin, 'sigyn')) === 'off off off off', await row(admin, 'sigyn'));
  await cell(admin, 'every root add').click();
  check('add brings see back, and thor stays hidden', (await row(admin, 'every root')) === 'on on off off' && (await row(admin, 'thor')) === 'off* off* off off' && (await row(admin, 'hub')) === 'on on on* off', [await row(admin, 'thor'), await row(admin, 'hub')]);
  await cell(admin, 'branches remove').click({ force: true });
  check('an admin-only cell says so', (await said(admin)) === 'Only an admin can have this one.', await said(admin));
  await cell(admin, 'join a root').click();
  check('join a root is switched off', (await cell(admin, 'join a root').textContent()) === 'off');
  await admin.locator('#m-role button', { hasText: 'admin' }).click();
  check('admin: everything on, nothing marked', (await row(admin, 'thor')) === 'on on on on', await row(admin, 'thor'));
  await cell(admin, 'thor see').click({ force: true });
  check('admin cannot be locked out', (await said(admin)).startsWith('Admin is always on'), await said(admin));
  await shot(admin, 'admin');
  await admin.locator('#m-role button', { hasText: 'user' }).click();

  // ---- branches
  await branch(secondId).click();
  await pick('user');
  await branch(list.self_id).click();
  await pick('user');
  check('one admin stays', (await said(admin)) === 'One admin has to stay.', await said(admin));
  await admin.waitForTimeout(2800);
  check('the count comes back', (await said(admin)) === '5 changes', await said(admin));
  await shot(admin, 'changed');

  // ---- the save
  check('a wrong code saves nothing', (await save(admin, '000000')) !== 200 && (await roles(admin)).state === 'never', (await roles(admin)).state);
  await shot(admin, 'wrong-code');
  check('a recovery code saves', (await save(admin, codes.pop())) === 200);
  await admin.waitForTimeout(400);
  await shot(admin, 'saved');
  await go(admin);
  const held = await roles(admin);
  check('the trunk holds what was tapped', held.state === 'saved' && !held.user.join && !held.user.branches && JSON.stringify(held.user.roots) === JSON.stringify({ rt_hub: { patch: true }, rt_thor: { get: false, post: false } }), held.user);
  check('after a reload: the same, and no bar', (await row(admin, 'thor')) === 'off* off* off off' && !(await admin.isVisible('#m-bar')), await row(admin, 'thor'));

  // ---- a user branch
  for (const [name, p] of [['phone', phone], ['second', second]]) {
    await go(p);
    check(`${name}: read-only`, (await p.isVisible('#m-read')) && !(await p.isVisible('#m-role-blk')) && !(await p.isVisible('#m-bar')) && (await p.locator('.oz-cell:enabled').count()) === 0);
    check(`${name}: the hidden root is not named`, !(await p.locator('main').textContent()).includes('thor'));
    check(`${name}: only itself among the branches`, (await p.locator('#m-branches .oz-perm-row').count()) === 1);
  }
  await shot(phone, 'user');
  const forced = await second.evaluate((code) => fetch('/t/roles', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: { every: { get: true, post: true, patch: true, delete: true }, roots: {}, join: true, branches: true }, recovery: code }) }).then((r) => r.status), codes[0]);
  check('a browser that was admin a minute ago cannot save, even with a good code', forced === 403, forced);

  // ---- undo
  await cell(admin, 'every root remove').click();
  await admin.click('#m-undo');
  check('undo', (await row(admin, 'every root')) === 'on on off off' && !(await admin.isVisible('#m-bar')), await row(admin, 'every root'));

  await browser.close();
  console.log(red ? `${red} red` : 'permissions: all green');
  process.exit(red ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
