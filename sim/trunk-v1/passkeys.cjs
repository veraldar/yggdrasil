// passkeys.cjs — G3.7 passkey cases in Chromium (Pixel 7, 360 px) with a CDP virtual authenticator
// (WebAuthn.addVirtualAuthenticator: CTAP2, internal, user verification). Run by
// sim/trunk-v1-auth.py against its own trunk; prints one JSON line per check
// ({"check", "ok", "detail"}), then {"done": true, "last_step": N}.
//
//   NODE_PATH=branch/node_modules node sim/trunk-v1/passkeys.cjs <public url> <shot dir> <params JSON>
//   params: {email, password, secret, last_step}
//
// Besides the real authenticator, it signs assertions itself with the credential's private key
// (WebAuthn.getCredentials hands it out): that is how each server-side check is proven — another
// origin, another RP ID, no user verification, a counter that did not move, a replayed or
// wrong-kind challenge, a create-type client data, a bad signature (×5 → lockout).
'use strict';
const { chromium, devices } = require('playwright');
const crypto = require('crypto');

const [url, out, paramsJson] = process.argv.slice(2);
const P = JSON.parse(paramsJson);
const problems = [];
let lastStep = P.last_step || 0;

const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const check = (name, ok, detail) => { emit({ check: name, ok: !!ok, detail: ok ? undefined : detail }); return ok; };
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function b32decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0;
  const o = [];
  for (const ch of s.replace(/[\s=]/g, '').toUpperCase()) {
    val = (val << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) { o.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(o);
}
async function totp() {
  // a step the trunk will still take (now-1 … now+1, newer than the last one used)
  for (;;) {
    const now = Math.floor(Date.now() / 30000);
    for (const step of [now - 1, now, now + 1]) {
      if (step > lastStep) {
        lastStep = step;
        const buf = Buffer.alloc(8);
        buf.writeBigUInt64BE(BigInt(step));
        const mac = crypto.createHmac('sha1', b32decode(P.secret)).update(buf).digest();
        const off = mac[19] & 15;
        return String((mac.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0');
      }
    }
    await sleep(30000 - (Date.now() % 30000) + 200);
  }
}

// v1.1 (claim-flow-spec): the server rules of the passkey claim, the console's recovery link, the
// backup flags and the unclaim — `params.mode = "v11"` runs them instead (v11() below), on a trunk of
// sim/trunk-v1-auth.py's t_v11.
if (P.mode === 'v11') {
  v11().catch((e) => { emit({ check: 'passkeys.cjs v11 ran to the end', ok: false, detail: String(e && e.stack || e) }); emit({ done: true, last_step: lastStep }); process.exit(1); });
  return;
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push('console: ' + m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  // the page's own fetch (same origin, cookies, Origin header) — what the shell script does
  // /t/audit answers newest first. (an expired access token — 20 s on a rig — is refreshed once, as the shell's authed() does)
  const api = (method, path, body, xff) => page.evaluate(async ([m, p, b, x]) => {
    const go = async () => {
      const init = { method: m, credentials: 'same-origin', headers: x ? { 'x-forwarded-for': x } : {} };
      if (b !== null) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(b); }
      const r = await fetch(p, init);
      let d = null;
      try { d = await r.json(); } catch (e) { /* not json */ }
      return { status: r.status, data: d };
    };
    let r = await go();
    if (r.status === 401 && r.data && r.data.reauth === 'refresh') {
      const f = await fetch('/t/auth/refresh', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (f.status === 200) r = await go();
    }
    return r;
  }, [method, path, body === undefined ? null : body, xff || null]);
  const me = () => api('GET', '/t/me');
  const audit = async (n) => ((await api('GET', '/t/audit?limit=' + (n || 5))).data || {}).entries || [];
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  const shot = async (name) => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: out + '/' + name + '.png', fullPage: true });
    check('shot ' + name + ': nothing wider than 360 px', await noOverflow(), name);
  };

  // 1 · sign in with password + TOTP (no passkey yet)
  await page.goto(url + '/login');
  // v1.1 M5.1: was visible for every account. The sign-in page follows /t/state.methods: a password-only
  // account gets the email + password form and no passkey button (spec rev 2 §2 "Existing checks":
  // which elements the sign-in page shows). Step 3 checks that the button is back once a passkey exists.
  await page.waitForLoadState('networkidle');
  await page.waitForSelector('#l-email:not([hidden])');
  const st1 = await page.evaluate(async () => (await fetch('/t/state')).json());
  check('login: a password-only account (methods ["password"]) gets the email + password form and no passkey button (v1.1 M5.1)',
    JSON.stringify(st1.methods) === '["password"]' && !(await page.isVisible('#l-passkey')) && await page.isVisible('#l-email'), [st1.methods, await page.isVisible('#l-passkey')]);
  await page.fill('#l-email', P.email);
  await page.fill('#l-password', P.password);
  await page.fill('#l-code', await totp());
  await Promise.all([page.waitForURL(url + '/'), page.click('#l-btn')]);
  let m = await me();
  check('login: password + TOTP → admin device', m.status === 200 && m.data.device.role === 'admin', m);
  const firstDevice = m.data.device.id;

  // 2 · enrol on /account (step-up first when 2FA is not fresh any more)
  await page.goto(url + '/account');
  await page.waitForSelector('#a-pk-form:not([hidden])');
  check('account: the passkey section offers "Add a passkey" to an admin', await page.isVisible('#a-pk-add'));
  await page.fill('#a-pk-name', 'Pixel 7 (virtual)');
  await page.click('#a-pk-add');
  const stepUpFirst = await Promise.race([
    page.waitForSelector('#a-stepup:not([hidden])', { timeout: 8000 }).then(() => true).catch(() => false),
    page.waitForSelector('.pk-row', { timeout: 8000 }).then(() => false).catch(() => false),
  ]);
  if (stepUpFirst) {
    await page.fill('#a-stepup-code', await totp());
    await page.click('#a-stepup-form button[type=submit]');
  }
  await page.waitForSelector('.pk-row', { timeout: 10000 });
  let a = await api('GET', '/t/account');
  check('account: passkey enrolled (listed, no key material in the answer)', a.status === 200 && a.data.passkeys.length === 1 && a.data.passkeys[0].name === 'Pixel 7 (virtual)' && !JSON.stringify(a.data.passkeys).includes('cred'), a.data && a.data.passkeys);
  let creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
  check('account: the authenticator holds one credential for rp ' + new URL(url).hostname, creds.length === 1 && creds[0].rpId === new URL(url).hostname, creds.map((c) => c.rpId));
  let rows = await audit(5);
  check('audit: passkey.add', rows.some((e) => e.action === 'passkey.add'), rows.map((e) => e.action));
  const again = await api('POST', '/t/account/passkeys/begin', { name: 'x' });
  check('account: enrolling again excludes the registered credential', again.status !== 200 || (again.data.options.publicKey.excludeCredentials || []).length === 1, again);
  await shot('m4-account-passkeys');

  // 3 · sign out, sign in with the passkey alone (both factors)
  await Promise.all([page.waitForURL(/\/login/), page.click('#a-logout')]);
  await page.waitForSelector('#l-passkey:not([hidden])');
  const st3 = await page.evaluate(async () => (await fetch('/t/state')).json());
  check('login: once the account has a passkey (methods gains "passkey") the passkey button shows again (v1.1 M5.1)',
    JSON.stringify(st3.methods) === '["password","passkey"]' && await page.isVisible('#l-passkey') && await page.isVisible('#l-email'), st3.methods);
  await shot('m4-login-passkey');
  await Promise.all([page.waitForURL(url + '/'), page.click('#l-passkey')]);
  m = await me();
  check('passkey login: a new admin device (the admin\'s own passkey on it), fresh', m.status === 200 && m.data.device.role === 'admin' && m.data.device.id !== firstDevice && m.data.device.fresh === true, m.data);
  rows = await audit(5);
  const login = rows.find((e) => e.action === 'auth.login');
  check('audit: auth.login first=passkey second=passkey', login && login.detail.first === 'passkey' && login.detail.second === 'passkey', login);
  a = await api('GET', '/t/account');
  check('passkey login: the counter and last use are stored', a.data.passkeys[0].sign_count >= 1 && a.data.passkeys[0].last_used > 0, a.data.passkeys);

  // 4 · password + passkey as the second factor
  await page.goto(url + '/account');
  await Promise.all([page.waitForURL(/\/login/), page.click('#a-logout')]);
  await page.fill('#l-email', P.email);
  await page.fill('#l-password', P.password);
  await page.click('#l-btn');
  await page.waitForSelector('#l-mfa-passkey:not([hidden])');
  await Promise.all([page.waitForURL(url + '/'), page.click('#l-mfa-passkey')]);
  rows = await audit(3);
  const l2 = rows.find((e) => e.action === 'auth.login');
  check('password + passkey (second factor) → signed in, audited first=password second=passkey', l2 && l2.detail.first === 'password' && l2.detail.second === 'passkey', l2);

  // 5 · forged assertions, signed with the credential's own key: each server check on its own
  creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
  const cred = creds[0];
  const key = crypto.createPrivateKey({ key: Buffer.from(cred.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
  const credId = b64u(Buffer.from(cred.credentialId, 'base64'));
  let counter = cred.signCount;
  const rpHash = (id) => crypto.createHash('sha256').update(id).digest();
  const forge = (challenge, o) => {
    const flags = o.flags === undefined ? 0x05 : o.flags; // UP | UV
    const ctr = Buffer.alloc(4);
    ctr.writeUInt32BE(o.counter >>> 0);
    const authData = Buffer.concat([rpHash(o.rpId || new URL(url).hostname), Buffer.from([flags]), ctr]);
    const cd = Buffer.from(JSON.stringify({ type: o.type || 'webauthn.get', challenge: b64u(unb64u(challenge)), origin: o.origin || url, crossOrigin: false }));
    const sig = o.badSig ? crypto.randomBytes(70) : crypto.sign('sha256', Buffer.concat([authData, crypto.createHash('sha256').update(cd).digest()]), key);
    return { id: credId, rawId: credId, type: 'public-key', extensions: {},
      response: { authenticatorData: b64u(authData), clientDataJSON: b64u(cd), signature: b64u(sig), userHandle: cred.userHandle ? b64u(Buffer.from(cred.userHandle, 'base64')) : null } };
  };
  // refusals come from their own /24 (x-forwarded-for; the rig trusts 127.0.0.1) so they do not
  // add up on the browser's network lock (20 failures/h)
  let netN = 10;
  const elsewhere = () => '100.70.' + (netN++) + '.1';
  const tryForge = async (o, intent, xff, extra) => {
    intent = intent || 'login';
    const b = await api('POST', '/t/auth/passkey/begin', Object.assign({ intent }, extra || {}), xff);
    if (b.status !== 200) return { begin: b };
    const ch = b.data.options.publicKey.challenge;
    const f = await api('POST', '/t/auth/passkey/finish', Object.assign({ intent, challenge: b.data.challenge, credential: forge(ch, o) }, extra || {}), xff);
    return { f, handle: b.data.challenge, ch };
  };
  const whyOf = async () => { const r = (await audit(3)).find((e) => e.action === 'auth.passkey_fail'); return r && r.detail.why; };
  let r = await tryForge({ counter: ++counter });
  check('forged-but-correct assertion (the harness itself) → 200', r.f && r.f.status === 200, r);
  const good = r;
  for (const [name, o, why] of [
    ['another origin', { counter: counter + 1, origin: 'http://evil.example:' + new URL(url).port }, 'origin'],
    ['another RP ID', { counter: counter + 1, rpId: 'evil.example' }, 'rp_id'],
    ['no user verification (UP only)', { counter: counter + 1, flags: 0x01 }, 'uv'],
    ['a counter that did not move (cloned authenticator)', { counter }, 'counter'],
  ]) {
    r = await tryForge(o, 'login', elsewhere());
    const w = await whyOf();
    check('passkey refused: ' + name + ' → 401, audited (' + why + ')', r.f && r.f.status === 401 && r.f.data.why === 'passkey' && w === why, [r.f, w]);
  }
  // clear the failure count with a good one, then the challenge cases
  r = await tryForge({ counter: ++counter });
  check('a good assertion after refusals → 200 (and resets the failure count)', r.f && r.f.status === 200, r.f);
  let f = await api('POST', '/t/auth/passkey/finish', { intent: 'login', challenge: good.handle, credential: forge(good.ch, { counter: ++counter }) }, elsewhere());
  check('passkey refused: a used challenge (one-use) → 401 challenge', f.status === 401 && f.data.why === 'challenge', f);
  const su = await api('POST', '/t/auth/passkey/begin', { intent: 'step-up' });
  f = await api('POST', '/t/auth/passkey/finish', { intent: 'login', challenge: su.data.challenge, credential: forge(su.data.options.publicKey.challenge, { counter: ++counter }) }, elsewhere());
  check('passkey refused: a step-up challenge used to sign in → 401 challenge', su.status === 200 && f.status === 401 && f.data.why === 'challenge', [su.status, f]);
  r = await tryForge({ counter: ++counter, type: 'webauthn.create' }, 'login', elsewhere());
  check('passkey refused: client data of type webauthn.create → 401', r.f && r.f.status === 401, r.f);
  // a ceremony begun before the counter moved: webauthn-rs checks the copy sealed at begin, the
  // trunk checks the stored counter too (a clone that began early cannot reuse a counter value)
  const early = await api('POST', '/t/auth/passkey/begin', { intent: 'login' }, elsewhere());
  r = await tryForge({ counter: ++counter });
  f = await api('POST', '/t/auth/passkey/finish', { intent: 'login', challenge: early.data.challenge, credential: forge(early.data.options.publicKey.challenge, { counter }) }, elsewhere());
  let w0 = await whyOf();
  check('passkey refused: a counter value already used, from a ceremony begun before it moved → 401 (counter)', r.f.status === 200 && f.status === 401 && w0 === 'counter', [r.f.status, f, w0]);
  // anonymous refusals never lock the owner's second factor (they count per network only)
  for (let i = 0; i < 6; i++) {
    const b = await api('POST', '/t/auth/passkey/begin', { intent: 'login' }, elsewhere());
    await api('POST', '/t/auth/passkey/finish', { intent: 'login', challenge: b.data.challenge, credential: { id: 'x' } }, elsewhere());
  }
  const lg = await api('POST', '/t/auth/login', { email: P.email, password: P.password });
  const mf = await api('POST', '/t/auth/mfa', { mfa_ticket: lg.data.mfa_ticket, totp: await totp() });
  rows = await audit(12);
  check('6 anonymous refused passkey sign-ins do not lock TOTP (no lockout.mfa; password + TOTP still works)', mf.status === 200 && !rows.some((e) => e.action === 'lockout.mfa'), [mf, rows.map((e) => e.action)]);
  // lockout: 5 refused passkeys as the second factor (the password was right) → 429, the TOTP lock, audited
  const lt = await api('POST', '/t/auth/login', { email: P.email, password: P.password });
  let last = null;
  for (let i = 0; i < 5; i++) last = (await tryForge({ counter: ++counter, badSig: true }, 'mfa', null, { mfa_ticket: lt.data.mfa_ticket })).f;
  rows = await audit(4);
  check('passkey lockout: 5 refused second-factor passkeys → 429 + lockout.mfa (shared with TOTP)', last && last.status === 429 && rows.some((e) => e.action === 'lockout.mfa'), [last, rows.map((e) => e.action)]);
  const locked = await api('POST', '/t/auth/passkey/begin', { intent: 'mfa', mfa_ticket: lt.data.mfa_ticket });
  const tl = await api('POST', '/t/auth/mfa', { mfa_ticket: lt.data.mfa_ticket, totp: '000000' });
  check('passkey lockout: no new second-factor prompt and no TOTP while locked', locked.status === 429 && tl.status === 429, [locked, tl]);
  // the open-redirect guard of /login's ?next= (browsers drop tabs: "/\t/x" → "//x")
  const nx = await page.evaluate(() => { const u = location.href; history.replaceState(null, '', '/login?next=' + encodeURIComponent('/\t/evil.example')); const v = nextPath(); history.replaceState(null, '', u); return v; });
  check('?next= with a tab is not followed (→ /)', nx === '/', nx);
  await sleep(16000); // TRUNK_TEST_FAST: 15 min → 15 s

  // 6 · a cloned authenticator: put the credential back with an old counter → refused
  creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
  const live = creds[0];
  await cdp.send('WebAuthn.removeCredential', { authenticatorId, credentialId: live.credentialId });
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: Object.assign({}, live, { signCount: 1 }) });
  await page.goto(url + '/account');
  await Promise.all([page.waitForURL(/\/login/), page.click('#a-logout')]);
  await page.waitForSelector('#l-passkey:not([hidden])');
  await page.click('#l-passkey');
  await page.waitForSelector('#l-err:not([hidden])');
  const errText = await page.textContent('#l-err');
  await cdp.send('WebAuthn.removeCredential', { authenticatorId, credentialId: live.credentialId });
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: Object.assign({}, live, { signCount: counter + 100 }) });

  // 7 · step-up with the passkey (2FA no longer fresh), then delete the passkey
  await page.fill('#l-email', P.email);
  await page.fill('#l-password', P.password);
  await page.fill('#l-code', await totp());
  await Promise.all([page.waitForURL(url + '/'), page.click('#l-btn')]);
  const cw = await whyOf();
  check('cloned authenticator (old counter) → the sign-in page refuses it, audited (counter)', /not accepted/.test(errText) && cw === 'counter', [errText, cw]);
  await sleep(11000); // fresh: 600 s → 10 s
  m = await me();
  check('step-up: 2FA is no longer fresh', m.data.device.fresh === false, m.data.device);
  await page.goto(url + '/account');
  await page.waitForSelector('.pk-row button');
  await page.click('.pk-row button');
  await page.click('.pk-row button');
  await page.waitForSelector('#a-stepup-passkey:not([hidden])');
  check('step-up: removing a passkey asks for a fresh 2FA, and offers the passkey for it', await page.isVisible('#a-stepup:not([hidden])'));
  await page.click('#a-stepup-passkey');
  await page.waitForSelector('#a-pk-none:not([hidden])', { timeout: 10000 });
  a = await api('GET', '/t/account');
  rows = await audit(6);
  check('step-up by passkey → fresh, then the passkey is removed (the action ran again after the step-up)',
    a.data.passkeys.length === 0 && a.data.device.fresh === true && rows.some((e) => e.action === 'auth.step_up' && e.detail.second === 'passkey') && rows.some((e) => e.action === 'passkey.remove'),
    [a.data.passkeys, rows.map((e) => [e.action, e.detail])]);
  const gone = await api('POST', '/t/auth/passkey/begin', { intent: 'login' });
  check('a removed passkey no longer signs in (no passkey left → 409)', gone.status === 409 && gone.data.why === 'no-passkey', gone);
  const mem = await api('DELETE', '/t/account/passkeys/pk_nope');
  check('deleting an unknown passkey → 404', mem.status === 404, mem);

  check('no console error or CSP refusal on the pages', problems.length === 0, problems);
  await browser.close();
  emit({ done: true, last_step: lastStep });
})().catch((e) => { emit({ check: 'passkeys.cjs ran to the end', ok: false, detail: String(e && e.stack || e) }); emit({ done: true, last_step: lastStep }); process.exit(1); });

// ---- v1.1 ------------------------------------------------------------------------------------------
// params: {mode:"v11", phase:"a-recover"|"bc", ctl:[bin, "trunk-ctl", "--sock", sock], old_code?}
//   a-recover  a password + authenticator account (claimed by the sim): `account recover` → a new
//              passkey (M3.1 for that kind), the link works once (M3.2), no ticket in the audit (M3.5)
//   bc         an unclaimed trunk: kind B (passkey only) — the claim's refusals (M1.2, M1.3, M1.5), the
//              race (M1.4), the claim (M1.1, M1.6, M1.7, M4.2 on), sign-in, step-up, the recovery code
//              (M2.1, M2.3), the console's recovery (M3.1–M3.3), unclaim behind a passkey step-up (U1);
//              then kind C (both) — a device-bound passkey (M4.2 off), a password added (M5.2, M5.3, M2.5),
//              recovery, the console's unclaim (U1.8). Leaves the trunk unclaimed.
async function v11() {
  const { execFileSync } = require('child_process');
  const host = new URL(url).host;
  const rpId = new URL(url).hostname;
  const ctl = (...args) => {
    try {
      return { ok: true, out: execFileSync(P.ctl[0], P.ctl.slice(1).concat(args), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
    } catch (e) {
      return { ok: false, out: String((e.stdout || '') + (e.stderr || '')).trim() };
    }
  };
  // a software authenticator for registrations the virtual one cannot make (no UV, chosen BE/BS)
  const cborHead = (major, n) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
  };
  const cInt = (i) => (i >= 0 ? cborHead(0, i) : cborHead(1, -1 - i));
  const cBytes = (b) => Buffer.concat([cborHead(2, b.length), b]);
  const cText = (s) => Buffer.concat([cborHead(3, Buffer.byteLength(s)), Buffer.from(s)]);
  const rpHash = crypto.createHash('sha256').update(rpId).digest();
  const softKey = (o) => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' });
    const credId = crypto.randomBytes(16);
    const id = b64u(credId);
    const k = { uv: o.uv !== false, be: !!o.be, bs: !!o.bs, counter: 0, userHandle: null };
    const flags = (att) => 0x01 | (k.uv ? 0x04 : 0) | (k.be ? 0x08 : 0) | (k.bs ? 0x10 : 0) | (att ? 0x40 : 0);
    const cd = (type, ch) => Buffer.from(JSON.stringify({ type, challenge: b64u(unb64u(ch)), origin: url, crossOrigin: false }));
    const ctr = () => { const b = Buffer.alloc(4); b.writeUInt32BE(k.counter >>> 0); return b; };
    k.register = (options) => {
      const pk = options.publicKey;
      k.userHandle = pk.user.id;
      const cose = Buffer.concat([cborHead(5, 5), cInt(1), cInt(2), cInt(3), cInt(-7), cInt(-1), cInt(1), cInt(-2), cBytes(unb64u(jwk.x)), cInt(-3), cBytes(unb64u(jwk.y))]);
      const idLen = Buffer.alloc(2); idLen.writeUInt16BE(credId.length);
      const ad = Buffer.concat([rpHash, Buffer.from([flags(true)]), ctr(), Buffer.alloc(16), idLen, credId, cose]);
      const ao = Buffer.concat([cborHead(5, 3), cText('fmt'), cText('none'), cText('attStmt'), cborHead(5, 0), cText('authData'), cBytes(ad)]);
      return { id, rawId: id, type: 'public-key', extensions: {}, response: { attestationObject: b64u(ao), clientDataJSON: b64u(cd('webauthn.create', pk.challenge)), transports: ['internal'] } };
    };
    k.assert = (options) => {
      k.counter++;
      const ad = Buffer.concat([rpHash, Buffer.from([flags(false)]), ctr()]);
      const c = cd('webauthn.get', options.publicKey.challenge);
      const sig = crypto.sign('sha256', Buffer.concat([ad, crypto.createHash('sha256').update(c).digest()]), privateKey);
      return { id, rawId: id, type: 'public-key', extensions: {}, response: { authenticatorData: b64u(ad), clientDataJSON: b64u(c), signature: b64u(sig), userHandle: k.userHandle } };
    };
    return k;
  };

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const authenticator = async (synced) => (await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
               defaultBackupEligibility: synced, defaultBackupState: synced },
  })).authenticatorId;
  let auth = await authenticator(true);
  // the page's own fetch (same origin, cookies, Origin); an expired access token is refreshed once
  const api = (method, path, body, xff) => page.evaluate(async ([m, p, b, x]) => {
    const go = async () => {
      const init = { method: m, credentials: 'same-origin', headers: x ? { 'x-forwarded-for': x } : {} };
      if (b !== null) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(b); }
      const r = await fetch(p, init);
      let d = null;
      try { d = await r.json(); } catch (e) { /* not json */ }
      return { status: r.status, data: d };
    };
    let r = await go();
    if (r.status === 401 && r.data && r.data.reauth === 'refresh') {
      const f = await fetch('/t/auth/refresh', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (f.status === 200) r = await go();
    }
    return r;
  }, [method, path, body === undefined ? null : body, xff || null]);
  // navigator.credentials.create/get with the server's options JSON → the JSON the server reads
  const webauthn = (kind, options) => page.evaluate(async ([kind, o]) => {
    const d = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const e = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const pk = o.publicKey;
    try {
      if (kind === 'create') {
        const opts = Object.assign({}, pk, { challenge: d(pk.challenge), user: Object.assign({}, pk.user, { id: d(pk.user.id) }),
          excludeCredentials: (pk.excludeCredentials || []).map((c) => Object.assign({}, c, { id: d(c.id) })) });
        const c = await navigator.credentials.create({ publicKey: opts });
        return { ok: true, cred: { id: c.id, rawId: e(c.rawId), type: c.type, extensions: c.getClientExtensionResults(),
          response: { attestationObject: e(c.response.attestationObject), clientDataJSON: e(c.response.clientDataJSON), transports: c.response.getTransports() } } };
      }
      const opts = Object.assign({}, pk, { challenge: d(pk.challenge), allowCredentials: (pk.allowCredentials || []).map((c) => Object.assign({}, c, { id: d(c.id) })) });
      const c = await navigator.credentials.get({ publicKey: opts });
      return { ok: true, cred: { id: c.id, rawId: e(c.rawId), type: c.type, extensions: c.getClientExtensionResults(),
        response: { authenticatorData: e(c.response.authenticatorData), clientDataJSON: e(c.response.clientDataJSON), signature: e(c.response.signature),
                    userHandle: c.response.userHandle ? e(c.response.userHandle) : null } } };
    } catch (err) { return { ok: false, error: String(err) }; }
  }, [kind, options]);
  const me = () => api('GET', '/t/me');
  const state = async () => (await api('GET', '/t/state')).data || {};
  const audit = async (n) => ((await api('GET', '/t/audit?limit=' + (n || 10))).data || {}).entries || [];
  let netN = 10;
  const elsewhere = () => '100.71.' + (netN++) + '.1';
  const codesOk = (codes, len) => Array.isArray(codes) && codes.length === 10 && new Set(codes).size === 10 && codes.every((c) => c.length === len && c.split('-').every((g) => g.length === 4));
  const newTicket = () => {
    const c = ctl('claim-code', '--json');
    if (!c.ok) return { error: c.out };
    return api('POST', '/t/claim/begin', { code: JSON.parse(c.out).code }).then((r) => r.data.ticket);
  };
  const claimLink = () => { const c = ctl('claim-link'); return c.ok ? c.out.split('#t=')[1] : null; };
  // a ceremony from begin to finish: `via` = 'browser' (the virtual authenticator) or a softKey
  const register = async (beginPath, finishPath, extra, via) => {
    const b = await api('POST', beginPath, extra);
    if (b.status !== 200) return { begin: b };
    const cred = via === 'browser' ? await webauthn('create', b.data.options) : { ok: true, cred: via.register(b.data.options) };
    if (!cred.ok) return { begin: b, create: cred };
    const f = await api('POST', finishPath, Object.assign({}, extra, { challenge: b.data.challenge, credential: cred.cred }));
    return { b, f };
  };
  const signin = async (intent, via, extra) => {
    const b = await api('POST', '/t/auth/passkey/begin', Object.assign({ intent }, extra || {}));
    if (b.status !== 200) return { begin: b };
    const cred = via === 'browser' ? await webauthn('get', b.data.options) : { ok: true, cred: via.assert(b.data.options) };
    if (!cred.ok) return { begin: b, get: cred };
    return { f: await api('POST', '/t/auth/passkey/finish', Object.assign({ intent, challenge: b.data.challenge, credential: cred.cred }, extra || {})) };
  };
  const logout = () => api('POST', '/t/auth/logout', {});
  const unclaimWeb = async () => {
    const r = await api('POST', '/t/unclaim', { confirm: host });
    return r;
  };

  await page.goto(url + '/login');

  if (P.phase === 'a-recover') {
    // M3 on a password + authenticator account: the console's link → a new passkey
    let m = await me();
    check('a-recover: the browser is not signed in yet', m.status === 401, m);
    const l1 = ctl('account', 'recover');
    const l2 = ctl('account', 'recover', '--qr');
    const t1 = l1.ok && l1.out.split('#recover=')[1].split('\n')[0];
    const t2 = l2.ok && l2.out.split('#recover=')[1].split('\n')[0];
    check('a-recover: trunk-ctl account recover prints <origin>/login#recover=<ticket> (--qr adds the terminal QR)',
      l1.ok && l1.out.startsWith(url + '/login#recover=') && l2.ok && /[▀▄█]/.test(l2.out) && t1 !== t2, [l1, l2.out.slice(0, 200)]);
    let r = await api('POST', '/t/auth/recover/passkey/begin', { ticket: t1 }, elsewhere());
    check('a-recover: a second account recover kills the first link (401 ticket) (M3.3)', r.status === 401 && r.data.why === 'ticket', r);
    const qa = await api('POST', '/t/auth/recover/ticket', { ticket: t2 });
    const qb = await api('POST', '/t/auth/recover/ticket', { ticket: t2 });
    check('a-recover: POST /t/auth/recover/ticket → the link as a QR + expires_in, twice (it never burns the link)',
      qa.status === 200 && /^<\?xml|^<svg/.test(qa.data.qr_svg || '') && qa.data.expires_in > 0 && qb.status === 200, [qa.status, qa.data && qa.data.expires_in, qb.status]);
    r = await register('/t/auth/recover/passkey/begin', '/t/auth/recover/passkey/finish', { ticket: t2 }, 'browser');
    const sel = r.b && r.b.data.options.publicKey.authenticatorSelection;
    check('a-recover: the options prefer a discoverable credential, UV required (M4.1)', sel && sel.residentKey === 'preferred' && sel.userVerification === 'required' && sel.requireResidentKey === false, sel);
    check('a-recover: new passkey → 200, next /account#passkeys, 10 new codes of 8 characters (a password account keeps 8) (M3.1)',
      r.f && r.f.status === 200 && r.f.data.next === '/account#passkeys' && codesOk(r.f.data.recovery_codes, 9), r.f || r);
    m = await me();
    check('a-recover: the device is admin and fresh (M3.1)', m.status === 200 && m.data.device.role === 'admin' && m.data.device.fresh === true, m);
    const add = await api('POST', '/t/account/passkeys/begin', {});
    check('a-recover: fresh = it may add a passkey at once', add.status === 200, add);
    r = await api('POST', '/t/auth/step-up', { recovery: P.old_code });
    check('a-recover: the old recovery codes died', r.status === 401, r);
    r = await api('POST', '/t/auth/recover/passkey/begin', { ticket: t2 }, elsewhere());
    check('a-recover: the link works once (second use → 401 ticket) (M3.2)', r.status === 401 && r.data.why === 'ticket', r);
    r = await api('POST', '/t/auth/recover/ticket', { ticket: t2 }, elsewhere());
    check('a-recover: the QR route refuses the used link (401 ticket)', r.status === 401 && r.data.why === 'ticket', r);
    await logout();
    r = await signin('login', 'browser');
    check('a-recover: the new passkey signs in alone (admin)', r.f && r.f.status === 200 && (await me()).data.device.role === 'admin', r);
    const rows = await audit(40);
    const all = JSON.stringify(rows);
    check('a-recover: audited passkey.add {via:recover}, auth.login {first:console, second:passkey}, account.recover_link — never the ticket (M3.5)',
      rows.some((e) => e.action === 'passkey.add' && e.detail.via === 'recover') && rows.some((e) => e.action === 'auth.login' && e.detail.first === 'console' && e.detail.second === 'passkey')
      && rows.some((e) => e.action === 'account.recover_link') && !all.includes(t1) && !all.includes(t2), rows.map((e) => [e.action, e.detail]));
    check('a-recover: no page error', problems.length === 0, problems);
    await browser.close();
    emit({ done: true, last_step: lastStep });
    return;
  }

  // ================= kind B: passkey only =================
  let m;
  let st0 = await state();
  check('B: the trunk starts unclaimed, no methods key (B1.1)', st0.claimed === false && !('methods' in st0) && !('recovery_signin' in st0), st0);
  let T1 = await newTicket();
  let r = await api('POST', '/t/claim/passkey/begin', { ticket: T1 });
  let r2 = await api('POST', '/t/claim/passkey/finish', { ticket: T1, challenge: 'x', credential: {} });
  check('B: begin and finish with a ticket not approved yet → 409 state (M1.2)', r.status === 409 && r.data.why === 'state' && r2.status === 409, [r, r2]);
  r = await api('POST', '/t/claim/passkey/begin', { ticket: 'not-a-ticket' }, elsewhere());
  r2 = await api('POST', '/t/claim/passkey/finish', { ticket: 'not-a-ticket', challenge: 'x', credential: {} }, elsewhere());
  check('B: a wrong ticket → 401 ticket (M1.2)', r.status === 401 && r.data.why === 'ticket' && r2.status === 401 && r2.data.why === 'ticket', [r, r2]);
  await api('POST', '/t/claim/approve', { ticket: T1 });
  const qr = await api('POST', '/t/claim/ticket', { ticket: T1 });
  check('B: /t/claim/ticket carries the claim link as qr_svg (no inline style)', qr.status === 200 && /^<\?xml|^<svg/.test(qr.data.qr_svg || '') && !qr.data.qr_svg.includes('style='), qr.data && (qr.data.qr_svg || '').slice(0, 40));
  // M1.3: a ceremony begun under another ticket
  const b1 = await api('POST', '/t/claim/passkey/begin', { ticket: T1 });
  const T2 = claimLink();
  await api('POST', '/t/claim/approve', { ticket: T2 });
  r = await api('POST', '/t/claim/passkey/finish', { ticket: T2, challenge: b1.data.challenge, credential: softKey({ be: true, bs: true }).register(b1.data.options) });
  let accounts = ctl('account', 'list');
  check('B: finish with a challenge begun under another ticket → refused (401 challenge), nothing created (M1.3)',
    b1.status === 200 && r.status === 401 && r.data.why === 'challenge' && accounts.ok && accounts.out === '' && (await state()).claimed === false, [r, accounts]);
  // M1.5: no user verification
  r = await register('/t/claim/passkey/begin', '/t/claim/passkey/finish', { ticket: T2 }, softKey({ uv: false }));
  accounts = ctl('account', 'list');
  check('B: a registration without user verification → 400 passkey, no account row (M1.5)', r.f && r.f.status === 400 && r.f.data.why === 'passkey' && accounts.out === '', [r.f, accounts]);
  // M1.4: two finishes race (two ceremonies of the same ticket, sent at once)
  const legs = [];
  for (let i = 0; i < 2; i++) {
    const b = await api('POST', '/t/claim/passkey/begin', { ticket: T2 });
    legs.push({ challenge: b.data.challenge, credential: softKey({ be: true, bs: true }).register(b.data.options) });
  }
  const race = await page.evaluate(async ([t, legs]) => Promise.all(legs.map(async (l) => {
    const res = await fetch('/t/claim/passkey/finish', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ ticket: t }, l)) });
    return res.status;
  })), [T2, legs]);
  accounts = ctl('account', 'list');
  const nAcc = accounts.out ? accounts.out.split('\n').length : 0;
  const pks = await api('GET', '/t/account/passkeys');
  check('B: two racing finishes → one 200, the other refused; one account, one passkey (M1.4)',
    race.filter((s) => s === 200).length === 1 && race.some((s) => s === 410 || s === 401) && nAcc === 1 && pks.status === 200 && pks.data.passkeys.length === 1, [race, accounts.out, pks]);
  const un0 = ctl('unclaim', '--yes');
  check('B: (reset for the real claim) trunk-ctl unclaim --yes', un0.ok && (await state()).claimed === false, un0);
  // M1.1 with the browser's own authenticator (synced: BE + BS)
  const T3 = await newTicket();
  await api('POST', '/t/claim/approve', { ticket: T3 });
  r = await register('/t/claim/passkey/begin', '/t/claim/passkey/finish', { ticket: T3, name: 'Pixel 7 (virtual)' }, 'browser');
  const claimB = r.f && r.f.data;
  st0 = await state();
  m = await me();
  const cc = ctl('claim-code', '--json');
  check('B: claim with a passkey → 200, 10 codes of 16 characters, signed in, claimed, methods [passkey], the claim code gone (M1.1, M2.6)',
    r.f && r.f.status === 200 && codesOk(claimB.recovery_codes, 19) && claimB.next === '/' && m.status === 200 && st0.claimed === true
    && JSON.stringify(st0.methods) === '["passkey"]' && st0.recovery_signin === true && !cc.ok, [r, st0, cc]);
  check('B: the claim\'s device is admin, created by the claim, fresh (M1.7)', m.data && m.data.device.role === 'admin' && m.data.device.created_via === 'claim' && m.data.device.fresh === true, m.data);
  r = await api('POST', '/t/account/passkeys/begin', {});
  check('B: POST /t/account/passkeys/begin answers 200 at once (M1.7)', r.status === 200, r);
  check('B: a synced passkey (BE + BS) → backed_up true, no single-device warning (M4.2 on)', claimB.passkey && claimB.passkey.backed_up === true && claimB.single_device === false, claimB);
  let acct = await api('GET', '/t/account');
  check('B: /t/account: methods [passkey], recovery_signin, passkeys[].backed_up true, no password', acct.data && JSON.stringify(acct.data.methods) === '["passkey"]' && acct.data.recovery_signin === true && acct.data.passkeys[0].backed_up === true && acct.data.password === false, acct.data);
  r = await api('POST', '/t/auth/signup', { ticket: T3, email: 'x@example.org', password: 'correct horse battery staple 7' });
  check('B: signup with the old ticket after the passkey claim → 403 claimed (M1.6)', r.status === 403 && r.data.why === 'claimed', r);
  let rows = await audit(20);
  check('B: audited account.create {via:claim, method:passkey}, passkey.add, recovery.issue, auth.login {via:claim, second:passkey}',
    rows.some((e) => e.action === 'account.create' && e.detail.method === 'passkey' && e.detail.via === 'claim') && rows.some((e) => e.action === 'passkey.add')
    && rows.some((e) => e.action === 'recovery.issue') && rows.some((e) => e.action === 'auth.login' && e.detail.via === 'claim' && e.detail.second === 'passkey'), rows.map((e) => e.action));
  // sign out, sign in with the passkey alone, step up with it
  await logout();
  r = await signin('login', 'browser');
  m = await me();
  check('B: sign out → the passkey signs in alone (admin, fresh)', r.f && r.f.status === 200 && m.data.device.role === 'admin' && m.data.device.fresh === true, [r, m]);
  // the backup state changes on the authenticator → the next sign-in stores it
  let creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId: auth })).credentials;
  await cdp.send('WebAuthn.setCredentialProperties', { authenticatorId: auth, credentialId: creds[0].credentialId, backupEligibility: true, backupState: false });
  await logout();
  r = await signin('login', 'browser');
  acct = await api('GET', '/t/account');
  check('B: a sign-in reporting "not backed up" → backed_up false, the warning applies (M4.2)', r.f && r.f.status === 200 && acct.data.passkeys[0].backed_up === false, [r.f, acct.data && acct.data.passkeys]);
  await cdp.send('WebAuthn.setCredentialProperties', { authenticatorId: auth, credentialId: creds[0].credentialId, backupEligibility: true, backupState: true });
  r = await signin('step-up', 'browser');
  check('B: step-up with the passkey → fresh, backed_up true again', r.f && r.f.status === 200 && r.f.data.fresh_until > 0 && (await api('GET', '/t/account')).data.passkeys[0].backed_up === true, r);
  // lost factor: a recovery code signs in alone
  const codesB = claimB.recovery_codes;
  await logout();
  r = await api('POST', '/t/auth/recovery', { code: codesB[0].toLowerCase() });
  m = await me();
  check('B: lost passkey → a recovery code signs in alone: 200, admin, fresh, 9 left, next /account#passkeys (M2.1)',
    r.status === 200 && r.data.recovery_left === 9 && r.data.next === '/account#passkeys' && m.data.device.role === 'admin' && m.data.device.fresh === true, [r, m]);
  r = await api('POST', '/t/auth/recovery', { code: codesB[0] }, elsewhere());
  check('B: the same code again → 401 code (M2.1)', r.status === 401 && r.data.why === 'code', r);
  rows = await audit(5);
  check('B: audited auth.login {first:recovery, second:recovery}', rows.some((e) => e.action === 'auth.login' && e.detail.first === 'recovery' && e.detail.second === 'recovery'), rows.map((e) => [e.action, e.detail]));
  // M2.3: a network flood never sets the account's second-factor lock
  const flood = elsewhere();
  let last = null;
  for (let i = 0; i < 21; i++) last = await api('POST', '/t/auth/recovery', { code: 'WRNG-WRNG-WRNG-' + String(1000 + i) }, flood);
  r = await signin('step-up', 'browser');
  rows = await audit(30);
  check('B: 21 wrong codes from one network → 429; no lockout.mfa, a passkey step-up still works (M2.3)',
    last.status === 429 && r.f && r.f.status === 200 && !rows.some((e) => e.action === 'lockout.mfa') && rows.some((e) => e.action === 'lockout.net'), [last, r.f, rows.map((e) => e.action)]);
  // M3 on a passkey-only account: everything "lost" (the credential leaves the authenticator)
  creds = (await cdp.send('WebAuthn.getCredentials', { authenticatorId: auth })).credentials;
  for (const c of creds) await cdp.send('WebAuthn.removeCredential', { authenticatorId: auth, credentialId: c.credentialId });
  await logout();
  const rl = ctl('account', 'recover');
  const tB = rl.ok && rl.out.split('#recover=')[1].split('\n')[0];
  r = await register('/t/auth/recover/passkey/begin', '/t/auth/recover/passkey/finish', { ticket: tB, name: 'new phone' }, 'browser');
  m = await me();
  const recB = r.f && r.f.data;
  check('B: console recovery → a new passkey, signed in admin + fresh, 10 new codes of 16 characters (M3.1)',
    r.f && r.f.status === 200 && codesOk(recB.recovery_codes, 19) && m.data.device.role === 'admin' && m.data.device.fresh === true, [r, m.data]);
  await logout();
  r = await signin('login', 'browser');
  check('B: the new passkey signs in (M3.1)', r.f && r.f.status === 200, r);
  await logout();
  r = await api('POST', '/t/auth/recovery', { code: codesB[1] }, elsewhere());
  r2 = await api('POST', '/t/auth/recovery', { code: recB.recovery_codes[0] });
  check('B: the old codes died, the new ones sign in per M2 (M3.1)', r.status === 401 && r2.status === 200, [r, r2]);
  acct = await api('GET', '/t/account');
  check('B: the lost passkey stays listed beside the new one', acct.data.passkeys.length === 2, acct.data.passkeys);
  r = await api('POST', '/t/auth/recover/passkey/begin', { ticket: tB }, elsewhere());
  check('B: the recovery link works once (M3.2)', r.status === 401 && r.data.why === 'ticket', r);
  // U1 behind a passkey step-up: the second factor must be ≤ max_age_s old
  const passkeysAfter = acct.data.passkeys.length;
  await sleep(6000); // TRUNK_TEST_FAST: the unclaim's 120 s window is 5 s
  r = await unclaimWeb();
  check('B: unclaim with a second factor older than the window → 403 {step_up, max_age_s} (U1.6)', r.status === 403 && r.data.step_up === true && r.data.why === 'step-up' && r.data.max_age_s === 5, r);
  r2 = await signin('step-up', 'browser');
  r = await api('POST', '/t/unclaim', { confirm: 'not-' + host });
  check('B: a passkey step-up, then a wrong name → 400 confirm, still claimed (U1.6)', r2.f && r2.f.status === 200 && r.status === 400 && r.data.why === 'confirm' && (await state()).claimed === true, [r2, r]);
  r = await api('POST', '/t/unclaim', { confirm: host.toUpperCase() });
  st0 = await state();
  m = await me();
  check('B: unclaim (passkey step-up, the host typed) → 200 {roots_revoked, devices_revoked, next:/claim}; unclaimed; this browser signed out (U1.1, U1.2)',
    r.status === 200 && r.data.next === '/claim' && r.data.roots_revoked === 0 && r.data.devices_revoked >= 1 && st0.claimed === false && st0.has_roots === false && m.status === 401, [r, st0, m]);
  const cc2 = ctl('claim-code', '--json');
  check('B: a new claim code with 5 tries left; /claim answers 200 (U1.1)', cc2.ok && JSON.parse(cc2.out).attempts_left === 5 && (await page.request.get(url + '/claim')).status() === 200, cc2);
  check('B: the old passkeys are gone with the account', passkeysAfter === 2 && (await api('POST', '/t/auth/passkey/begin', { intent: 'login' })).status === 409, passkeysAfter);

  // ================= kind C: both =================
  const devKey = softKey({ be: false, bs: false }); // a device-bound passkey (a security key, or GPM non-discoverable)
  const T4 = await newTicket();
  await api('POST', '/t/claim/approve', { ticket: T4 });
  r = await register('/t/claim/passkey/begin', '/t/claim/passkey/finish', { ticket: T4 }, devKey);
  const claimC = r.f && r.f.data;
  check('C: claim with a device-bound passkey (no BE, no BS) → backed_up false + single_device: the warning shows (M4.2 off)',
    r.f && r.f.status === 200 && claimC.passkey.backed_up === false && claimC.single_device === true, r.f);
  await sleep(11000); // fresh: 600 s → 10 s
  r = await api('POST', '/t/account/password/add', { email: 'owner@example.org', new: 'correct horse battery staple 7' });
  check('C: password/add when not fresh → the step-up answer (M5.3)', r.status === 403 && r.data.why === 'step-up', r);
  r2 = await signin('step-up', devKey);
  r = await api('POST', '/t/account/password/add', { email: 'Owner@Example.org', new: 'correct horse battery staple 7' });
  st0 = await state();
  check('C: step-up, then add email + password → 200, methods [password, passkey], no recovery sign-in (M5.2)',
    r2.f && r2.f.status === 200 && r.status === 200 && JSON.stringify(r.data.methods) === '["password","passkey"]' && JSON.stringify(st0.methods) === '["password","passkey"]' && st0.recovery_signin === false, [r2, r, st0]);
  r = await api('POST', '/t/account/password/add', { email: 'owner@example.org', new: 'another horse battery staple 8' });
  check('C: password/add when a password exists → 409 (M5.3)', r.status === 409, r);
  acct = await api('GET', '/t/account');
  check('C: /t/account methods both, password true', JSON.stringify(acct.data.methods) === '["password","passkey"]' && acct.data.password === true && acct.data.account.email === 'owner@example.org', acct.data);
  await logout();
  const codesC = claimC.recovery_codes;
  r = await api('POST', '/t/auth/recovery', { code: codesC[0] }, elsewhere());
  check('C: with a password the recovery code no longer signs in alone (401, like a wrong code) (M2.5)', r.status === 401 && r.data.why === 'code', r);
  let lg = await api('POST', '/t/auth/login', { email: 'owner@example.org', password: 'correct horse battery staple 7' });
  check('C: the password sign-in offers the passkey and the codes as the second factor — no authenticator on the spot',
    lg.status === 200 && JSON.stringify(lg.data.mfa) === '["passkey","recovery"]' && !lg.data.enroll, lg);
  r = await signin('mfa', devKey, { mfa_ticket: lg.data.mfa_ticket });
  rows = await audit(3);
  check('C: password + passkey → signed in, audited first=password second=passkey (M5.2)', r.f && r.f.status === 200 && rows.some((e) => e.action === 'auth.login' && e.detail.first === 'password' && e.detail.second === 'passkey'), [r, rows.map((e) => e.detail)]);
  await logout();
  lg = await api('POST', '/t/auth/login', { email: 'owner@example.org', password: 'correct horse battery staple 7' });
  r = await api('POST', '/t/auth/mfa', { mfa_ticket: lg.data.mfa_ticket, recovery: codesC[0] });
  check('C: password + the same recovery code as the second factor → signed in (M2.5: unused by the refused sign-in)', r.status === 200 && r.data.recovery_left === 9, r);
  r = await api('POST', '/t/auth/step-up', { recovery: codesC[1] });
  check('C: a recovery code steps up a both-kind admin (M5.4)', r.status === 200, r);
  // console recovery on a both-kind account: the browser's authenticator gets the new passkey
  const rc = ctl('account', 'recover');
  r = await register('/t/auth/recover/passkey/begin', '/t/auth/recover/passkey/finish', { ticket: rc.out.split('#recover=')[1].split('\n')[0] }, 'browser');
  check('C: console recovery → a new passkey, 10 new codes (8 characters: the account has a password now) (M3.1)', r.f && r.f.status === 200 && codesOk(r.f.data.recovery_codes, 9) && r.f.data.passkey.backed_up === true, r.f);
  acct = await api('GET', '/t/account');
  check('C: a synced passkey beside the device-bound one', acct.data.passkeys.map((p) => p.backed_up).sort().join() === 'false,true', acct.data.passkeys);
  // the console's unclaim: a dry run first
  const dry = ctl('unclaim');
  check('C: trunk-ctl unclaim (no --yes) says what would go and changes nothing (U1.8)', dry.ok && /owner@example\.org/.test(dry.out) && /--yes/.test(dry.out) && (await state()).claimed === true && (await me()).status === 200, dry);
  const yes = ctl('unclaim', '--yes');
  st0 = await state();
  check('C: trunk-ctl unclaim --yes → unclaimed; this browser\'s session is dead (U1.8, U1.2)', yes.ok && st0.claimed === false && (await me()).status === 401, [yes, st0]);
  rows = JSON.parse('[' + ctl('audit', 'tail', '1').out.split('\n').join(',') + ']');
  check('C: the last audit entry is trunk.unclaim {via:console} (U1.4)', rows[0] && rows[0].action === 'trunk.unclaim' && rows[0].detail.via === 'console', rows);
  check('v11: no page error', problems.length === 0, problems);
  await browser.close();
  emit({ done: true, last_step: lastStep });
}
