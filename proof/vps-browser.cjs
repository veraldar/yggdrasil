// vps-browser.cjs — the fix-ljoolq-ports proof on the real trunk, as a test owner in headless Chromium.
//   NODE_PATH=…/branch/node_modules node proof/vps-browser.cjs claim   <claim link> <secret dir>
//   NODE_PATH=…/branch/node_modules node proof/vps-browser.cjs approve <trunk url> <secret dir> <root name> [timeout s]
//   NODE_PATH=…/branch/node_modules node proof/vps-browser.cjs door    <trunk url> <secret dir> <label>
// The secret dir (mode 700, never committed) keeps the browser state (cookies) and the test account's
// email / password / TOTP secret / recovery codes. stdout carries only what PROOF.md may show: steps,
// status codes, content types, first bytes — never a ticket, a cookie, a password or a code.
'use strict';
const { chromium, devices } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const [cmd, a1, dir, a3, a4] = process.argv.slice(2);
const STATE = path.join(dir || '.', 'state.json');
const CREDS = path.join(dir || '.', 'creds.json');
const log = (...m) => console.log(new Date().toISOString().slice(11, 19), ...m);
const writeSecret = (f, obj) => { fs.writeFileSync(f, JSON.stringify(obj, null, 1), { mode: 0o600 }); fs.chmodSync(f, 0o600); };

function b32decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const out = [];
  for (const ch of s.replace(/[\s=]/g, '').toUpperCase()) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret, skew = 0) {
  const step = Math.floor(Date.now() / 30000) + skew;
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', b32decode(secret)).update(buf).digest();
  const off = mac[19] & 15;
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const first = (s, n = 120) => String(s).replace(/\s+/g, ' ').slice(0, n);

(async () => {
  const browser = await chromium.launch();
  const opts = { ...devices['Pixel 7'] };
  if (cmd !== 'claim') opts.storageState = STATE;
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  let rc = 0;
  try {
    if (cmd === 'claim') {
      const link = a1, origin = new URL(link).origin;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const email = `proof-${crypto.randomBytes(3).toString('hex')}@example.org`;
      const password = 'proof ' + crypto.randomBytes(12).toString('base64url') + ' 7';
      const r0 = await page.goto(link);
      log('claim: GET /claim#t=<ticket> →', r0.status());
      await page.waitForSelector('#c-approve', { state: 'visible', timeout: 15000 });
      await page.click('#c-approve-btn');
      await page.waitForSelector('#c-signup', { state: 'visible', timeout: 15000 });
      log('claim: approved the claim (2a) → create admin (2b)');
      await page.fill('#c-email', email);
      await page.fill('#c-password', password);
      await page.click('#c-signup-btn');
      await page.waitForSelector('#c-totp', { state: 'visible', timeout: 15000 });
      await page.click('details.manual summary');
      const secret = (await page.textContent('#c-secret')).replace(/\s/g, '');
      writeSecret(CREDS, { origin, email, password, totp_secret: secret });
      log('claim: account made (email + password) → authenticator step (2c)');
      await page.fill('#c-code', totp(secret));
      await page.click('#c-totp-btn');
      await page.waitForSelector('#c-codes', { state: 'visible', timeout: 15000 });
      const codesText = ((await page.textContent('#c-codes')) || '').trim();
      const codes = codesText.split(/\s+/).filter((w) => /\d/.test(w) && w.length >= 8);
      writeSecret(CREDS, { origin, email, password, totp_secret: secret, recovery_codes: codes, recovery_text: codesText, claimed_at: Date.now() });
      log(`claim: TOTP confirmed → ${codes.length} recovery codes shown`);
      await page.click('#c-done');
      await page.waitForURL(origin + '/', { timeout: 15000 });
      const st = await page.evaluate(async () => (await fetch('/t/state')).json());
      log('claim: signed in, landed on / ; /t/state', JSON.stringify(st));
      await ctx.storageState({ path: STATE }); fs.chmodSync(STATE, 0o600);
    } else if (cmd === 'approve') {
      const url = a1.replace(/\/$/, ''), name = a3, until = Date.now() + 1000 * Number(a4 || 300);
      const creds = JSON.parse(fs.readFileSync(CREDS));
      // the trunk's API through the context's own cookies (a JSON page's CSP blocks fetch from it)
      const api = async (method, p, body) => {
        const r = await ctx.request.fetch(url + p, { method, headers: { origin: url, 'content-type': 'application/json' }, data: body === undefined ? undefined : JSON.stringify(body) });
        let j = null; try { j = JSON.parse(await r.text()); } catch (e) { /* not json */ }
        return { s: r.status(), j };
      };
      let done = false;
      while (!done && Date.now() < until) {
        const p = await api('GET', '/t/roots/pending');
        if (p.s === 401) { log('approve: 401 on /t/roots/pending → refresh via /login'); await page.goto(url + '/login'); await page.waitForTimeout(2500); continue; }
        const item = Array.isArray(p.j) ? p.j.find((e) => !name || e.name === name || (e.host || '').startsWith(name)) || null : null;
        if (!item) { await page.waitForTimeout(1000); continue; }
        log(`approve: pending enrolment "${item.name}" (${item.os || '?'}, host ${item.host || '?'}) → approving`);
        const ap = async () => api('POST', `/t/roots/enroll/${item.id}/approve`, {});
        let r = await ap();
        if (r.s === 403 && r.j && r.j.step_up) {
          log('approve: 403 step-up asked → POST /t/auth/step-up {totp}');
          const su = await api('POST', '/t/auth/step-up', { totp: totp(creds.totp_secret) });
          log('approve: step-up →', su.s);
          r = await ap();
        }
        log('approve: POST /t/roots/enroll/<id>/approve →', r.s, r.j && r.j.root_id ? 'root ' + r.j.root_id : first(JSON.stringify(r.j)));
        if (r.s !== 200) rc = 1;
        done = true;
      }
      if (!done) { log('approve: no pending enrolment named', name, 'in time'); rc = 1; }
      await ctx.storageState({ path: STATE }); fs.chmodSync(STATE, 0o600);
    } else if (cmd === 'door') {
      const url = a1.replace(/\/$/, ''), label = a3 || 'door';
      const resp = await page.goto(url + '/', { waitUntil: 'domcontentloaded', timeout: 45000 });
      const body = resp ? await resp.text().catch(() => '') : '';
      const title = await page.title().catch(() => '');
      log(`${label}: GET ${url}/ (signed-in browser) → ${resp && resp.status()} ${resp && resp.headers()['content-type']} · final ${page.url().replace(url, '')} · title "${title}" · first bytes: ${first(body)}`);
      const br = await ctx.request.get(url + '/api/build', { headers: { 'cache-control': 'no-store' } });
      const b = { s: br.status(), ct: br.headers()['content-type'], t: await br.text() };
      log(`${label}: GET ${url}/api/build (signed-in browser) → ${b.s} ${b.ct} · ${first(b.t)}`);
      const isApp = b.s === 200 && /"auth":"trunk"/.test(b.t) && !/not allowed/.test(b.t + body);
      log(`${label}: verdict → ${isApp ? 'the APP answers the door' : 'NOT the app'}`);
      if (!isApp) rc = 1;
      // 12-03: the door's own /api calls ride the pinned channel (lib/pinned.ts, trunk mode: never the trunk's
      // TLS). GET / and /api/build above pass without it — the owner's door still said "your computer did not
      // answer" because the root's only reachable candidate (tcp <trunk>:443) went to another ICE-TCP backend.
      // The channel must pin, and the door's loadBox() (GET /api/onboard, 8 s) must answer over it.
      const pinned = await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 20000 })
        .then(() => true, () => false);
      const st = await page.getAttribute('[data-testid="pin-state"]', 'data-state').catch(() => '(no indicator)');
      const box = await page.evaluate(async () => {
        const t0 = performance.now();
        try {
          const r = await fetch('/api/onboard', { signal: AbortSignal.timeout(8000) });
          return { s: r.status, via: r.headers.get('x-bifrost-via') || '', ms: Math.round(performance.now() - t0) };
        } catch (e) { return { s: 0, via: String(e && e.name), ms: Math.round(performance.now() - t0) }; }
      });
      log(`${label}: pinned channel → ${st}; the door's loadBox() GET /api/onboard → ${box.s} in ${box.ms} ms`);
      const channelOk = pinned && box.s === 200;
      log(`${label}: verdict → ${channelOk ? 'the pinned channel opens and carries the door'
        : 'the pinned channel NEVER opens: ICE-TCP at the trunk\'s :443 does not reach this trunk (sni-443 v2 ice_owner + listen_ice) — the door says "your computer did not answer"'}`);
      if (!channelOk) rc = 1;
      await ctx.storageState({ path: STATE }); fs.chmodSync(STATE, 0o600);
    } else {
      console.error('usage: claim|approve|door …'); rc = 64;
    }
  } catch (e) {
    log('ERROR', cmd, e.message.split('\n')[0]); rc = 1;
  }
  if (problems.length) log('page problems:', problems.join(' | '));
  await browser.close();
  process.exit(rc);
})();
