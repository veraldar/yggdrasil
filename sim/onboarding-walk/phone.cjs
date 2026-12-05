// phone.cjs — the onboarding walk's hands: a phone (and a second browser) that only taps the real pages.
//
//   node phone.cjs <command> <who> [args…]      (inside the ow-phone container; the walk runs it)
//
//   who:  phone    Chromium, Pixel 7 — the phone that claims the trunk and approves the computer
//         phone-c  Chromium, Pixel 7 — the phone's browser after the hand-off (a fresh profile: it signs in)
//         phone-f  Firefox at phone size, shipped prefs (ICE loopback off) — a fresh profile: it signs in
//         laptop   Chromium, desktop size — the SECOND browser of step 9 (signs in, removes, unclaims)
//   commands:
//         open      <url>               open a page, report where it landed and what it says (dead claim links)
//         claim     <link>              the claim: Approve → account (email + password) → authenticator → codes
//         approve   <url>               the computer's approval page → Connect root (→ "confirm it's you")
//         login     <url>               open the url; on /login: email + password + authenticator code
//         line                          the tree on this phone: the pinned channel opens, the door's loadBox() answers
//         use       <word> [ms]         /api/build over the channel is the app's own; a typed message is answered
//         add-provider <n> <t> <u> <k> <m>  from MAIN → settings → roles → add provider (real UI taps only)
//         pick-model <provider> <model> from MAIN → settings → runs on → tap provider's model chip → back
//         devices                       the devices page: the computers listed (name, id, online)
//         remove    <root id>           devices page → Remove → the sheet → confirm (→ a fresh code when asked)
//         unclaim                       devices page → danger zone → unclaim: host name typed + a fresh code → /claim
//
// Each browser is a persistent profile under $WALK_STATE/browsers/<who> (cookies, service worker, storage: a real
// phone keeps them between taps). Screenshots: $WALK_STATE/shots/<WALK_TAG>-<who>-<n>-<what>.png. The account's
// secrets live in $WALK_STATE/secret (mode 700). stdout: log lines, then one `RESULT {json}` line. Exit 0 = done.
'use strict';
const { chromium, firefox, devices } = require('playwright');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ST = process.env.WALK_STATE || '/walk/state';
const ORIGIN = (process.env.WALK_ORIGIN || '').replace(/\/$/, '');
const TAG = process.env.WALK_TAG || 'x';
const [cmd, who, ...args] = process.argv.slice(2);
const SHOTS = path.join(ST, 'shots');
const SECRET = path.join(ST, 'secret');
const CREDS = path.join(SECRET, 'creds.json');
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(SECRET, { recursive: true, mode: 0o700 });

const t0 = Date.now();
const log = (...m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${who} ${cmd}:`, ...m);
const first = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const result = { cmd, who, ok: false, shots: [] };
let shotN = 0;

const PIXEL = (() => { const d = { ...devices['Pixel 7'] }; delete d.defaultBrowserType; return d; })();
const WHO = {
  phone: { engine: 'chromium', opts: PIXEL },
  'phone-c': { engine: 'chromium', opts: PIXEL },
  'phone-f': {
    engine: 'firefox',
    // Firefox has no mobile emulation in Playwright: the phone's size and touch, Firefox's own UA. The shipped
    // pref that mattered on 3 Dec: ICE never uses loopback candidates (Firefox's default; Playwright keeps it).
    opts: { viewport: { width: 412, height: 839 }, deviceScaleFactor: 2.625, hasTouch: true },
    prefs: { 'media.peerconnection.ice.loopback': false },
  },
  desktop: { engine: 'chromium', opts: { viewport: { width: 1280, height: 800 } } },
  'phone-h': { engine: 'chromium', opts: PIXEL },
  'phone-h2': { engine: 'chromium', opts: PIXEL },
  'phone-p': { engine: 'chromium', opts: PIXEL },
  'phone-p2': { engine: 'chromium', opts: PIXEL },
  'phone-p3': { engine: 'chromium', opts: PIXEL },
  'phone-rp': { engine: 'chromium', opts: PIXEL },
  'phone-hf': {
    engine: 'firefox',
    opts: { viewport: { width: 412, height: 839 }, deviceScaleFactor: 2.625, hasTouch: true },
    prefs: { 'media.peerconnection.ice.loopback': false },
  },
  laptop: { engine: 'chromium', opts: { viewport: { width: 1280, height: 800 } } },
};

// ---------------------------------------------------------------------------------------------- the account
const readCreds = () => JSON.parse(fs.readFileSync(CREDS, 'utf8'));
const writeCreds = (c) => { fs.writeFileSync(CREDS, JSON.stringify(c, null, 1), { mode: 0o600 }); fs.chmodSync(CREDS, 0o600); };
function b32decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const out = [];
  for (const ch of s.replace(/[\s=]/g, '').toUpperCase()) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const codeAt = (secret, step) => {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', b32decode(secret)).update(buf).digest();
  const off = mac[19] & 15;
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1000000).padStart(6, '0');
};
// The authenticator: the trunk takes each 30 s step's code ONCE, from one step back to one step ahead of its clock
// (idp/totp.rs verify: now ±1, newer than the last used). The walk signs in more often than a person does, so it takes the
// oldest step still free — the previous one only with ≥ 3 s of this window left (never a code that expires in flight) —
// and waits for a new window when none is free. The trunk's check itself is untouched.
async function nextCode() {
  const c = readCreds();
  for (;;) {
    const ms = Date.now(), now = Math.floor(ms / 30000), left = 30000 - (ms % 30000);
    const floor = left >= 3000 ? now - 1 : now;
    const step = Math.max((c.last_step || 0) + 1, floor);
    if (step <= now + 1) {
      c.last_step = step; writeCreds(c);
      if (step !== now) log(`authenticator: the code of step ${step - now > 0 ? 'now+1' : 'now-1'} (the trunk takes each step once, ±1)`);
      return codeAt(c.totp_secret, step);
    }
    log('authenticator: waiting for a new 30 s step'); await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---------------------------------------------------------------------------------------------- the browser
async function open() {
  const w = WHO[who];
  if (!w) throw new Error(`who: ${Object.keys(WHO).join('|')}`);
  const dir = path.join(ST, 'browsers', who);
  fs.mkdirSync(dir, { recursive: true });
  const engine = w.engine === 'firefox' ? firefox : chromium;
  const opts = { ...w.opts, ignoreHTTPSErrors: false, acceptDownloads: false };
  // the microphone: a fake device (no hardware in a container) that plays a short test WAV, and no browser prompt —
  // the page's own "allow the mic" step still runs (permissions.query stays 'prompt'). Firefox's fake device is a
  // sine tone, not a file: it can open the mic but never say words (what cannot be simulated).
  if (w.engine === 'chromium') opts.args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${path.join(__dirname, 'voice-hello.wav')}`];
  if (w.prefs) opts.firefoxUserPrefs = { ...w.prefs, 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true };
  return engine.launchPersistentContext(dir, opts);
}
async function shot(page, what) {
  shotN += 1;
  const f = path.join(SHOTS, `${TAG}-${who}-${shotN}-${what}.png`);
  await page.screenshot({ path: f, fullPage: false }).catch(() => {});
  result.shots.push(path.relative(ST, f));
  return f;
}
const visible = (page, sel, ms = 15000) => page.waitForSelector(sel, { state: 'visible', timeout: ms }).then(() => true, () => false);
const textOf = async (page) => first(await page.locator('body').innerText().catch(() => ''), 2000);
// the first of several selectors to become visible (or null)
async function firstVisible(page, sels, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    for (const s of sels) if (await page.locator(s).first().isVisible().catch(() => false)) return s;
    await page.waitForTimeout(200);
  }
  return null;
}
// the merged app may land on /roots until a computer is picked: pick ours
async function pickRoot(page) {
  await page.waitForTimeout(800);
  if (new URL(page.url()).pathname === '/roots') {
    const name = process.env.WALK_ROOT_NAME || '';
    const b = name ? page.getByRole('button', { name: new RegExp(name) }).first() : page.getByRole('button').first();
    if (await b.isVisible().catch(() => false)) { log(`on /roots: picking "${name}"`); await b.click(); await page.waitForTimeout(800); }
  }
}

// ---------------------------------------------------------------------------------------------- the commands
const C = {};

C.open = async (page, url) => {
  const r = await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1500);
  result.status = r && r.status();
  result.landed = page.url().replace(ORIGIN, '');
  result.text = await textOf(page);
  result.approve_visible = await page.locator('#c-approve').isVisible().catch(() => false);
  result.err_text = first(await page.locator('#c-wait-err').innerText().catch(() => ''), 600);
  await shot(page, 'open');
  log(`→ ${result.status} ${result.landed} · "${first(result.err_text || result.text, 200)}"`);
  result.ok = true;
};

C.claim = async (page, link) => {
  const origin = new URL(link).origin;
  const email = `owner-${crypto.randomBytes(3).toString('hex')}@walk.test`;
  const password = 'walk ' + crypto.randomBytes(12).toString('base64url') + ' 7';
  const r0 = await page.goto(link, { waitUntil: 'domcontentloaded' });
  log('opened the claim link →', r0 && r0.status());
  if (!(await visible(page, '#c-approve'))) { await shot(page, 'no-approve'); throw new Error(`no Approve step: "${first(await textOf(page), 300)}"`); }
  await shot(page, 'approve');
  await page.click('#c-approve-btn');
  if (!(await visible(page, '#c-signup'))) { await shot(page, 'no-signup'); throw new Error(`no account step: "${first(await textOf(page), 300)}"`); }
  await page.fill('#c-email', email);
  await page.fill('#c-password', password);
  await shot(page, 'account');
  await page.click('#c-signup-btn');
  if (!(await visible(page, '#c-totp'))) { await shot(page, 'no-totp'); throw new Error(`no authenticator step: "${first(await textOf(page), 300)}"`); }
  await page.click('details.manual summary').catch(() => {});
  const secret = ((await page.textContent('#c-secret')) || '').replace(/\s/g, '');
  if (!/^[A-Z2-7]{16,}$/i.test(secret)) throw new Error('no authenticator secret on the page');
  writeCreds({ origin, email, password, totp_secret: secret, last_step: 0 });
  log('account made (email + password) → authenticator');
  await page.fill('#c-code', await nextCode());
  await shot(page, 'authenticator');
  await page.click('#c-totp-btn');
  if (!(await visible(page, '#c-codes'))) { await shot(page, 'no-codes'); throw new Error(`authenticator not accepted: "${first(await textOf(page), 300)}"`); }
  const codes = (((await page.textContent('#c-codes-grid').catch(() => '')) || (await page.textContent('#c-codes')) || '').trim())
    .split(/\s+/).filter((w) => /\d/.test(w) && w.length >= 8);
  writeCreds({ ...readCreds(), recovery_codes: codes, claimed_at: Date.now() });
  await shot(page, 'codes');
  await page.click('#c-done');
  await page.waitForURL((u) => u.origin === origin && !u.pathname.startsWith('/claim'), { timeout: 15000 });
  const st = await page.evaluate(async () => (await fetch('/t/state', { cache: 'no-store' })).json());
  result.state = st; result.landed = page.url().replace(origin, '');
  await shot(page, 'claimed');
  log(`claimed: landed on ${result.landed}; /t/state ${JSON.stringify(st)}`);
  result.ok = st.claimed === true;
};

C.approve = async (page, url) => {
  const r0 = await page.goto(url, { waitUntil: 'domcontentloaded' });
  log('opened the approval link →', r0 && r0.status());
  const s = await firstVisible(page, ['#r-card', '#r-over', '#r-find', '#l-form'], 15000);
  if (s !== '#r-card') { await shot(page, 'no-card'); throw new Error(`no "connect this computer?" card (${s || 'nothing'}): "${first(await textOf(page), 300)}"`); }
  result.card = {
    host: first(await page.textContent('#r-host')), system: first(await page.textContent('#r-sys')),
    needs_code: await page.locator('#r-code-field').isVisible().catch(() => false),
  };
  await shot(page, 'card');
  log(`card: ${JSON.stringify(result.card)}`);
  if (result.card.needs_code) throw new Error('the card asks for the code on the computer\'s screen');
  await page.click('#r-connect');
  let s2 = await firstVisible(page, ['#r-done', '#r-stepup', '#r-err', '#r-over'], 15000);
  if (s2 === '#r-stepup') {
    result.step_up = true;
    log('"confirm it\'s you" → the authenticator code');
    await page.fill('#r-stepup-code', await nextCode());
    await shot(page, 'stepup');
    await page.locator('#r-stepup-form button[type=submit]').click();
    s2 = await firstVisible(page, ['#r-done', '#r-err', '#r-stepup-err', '#r-over'], 15000);
  }
  if (s2 !== '#r-done') { await shot(page, 'after'); throw new Error(`not connected (${s2 || 'nothing'}): "${first(await textOf(page), 300)}"`); }
  result.name = first(await page.textContent('#r-done-name'));
  const hasPairQr = await visible(page, '#r-pair-qr svg', 10000);
  result.pair_qr_visible = hasPairQr;
  if (hasPairQr) {
    const qrPath = path.join(SHOTS, `${TAG}-approve-pair-qr.png`);
    await page.locator('#r-pair-qr').screenshot({ path: qrPath });
    result.pair_qr_png = path.relative(ST, qrPath);
    log(`#r-done add-your-phone QR visible · saved ${result.pair_qr_png}`);
  }
  await shot(page, 'after');
  log(`connected: ${result.name} · pair_qr=${hasPairQr}`);
  result.ok = true;
};

C.login = async (page, url) => {
  const r0 = await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  result.first_landed = page.url().replace(ORIGIN, '');
  log(`opened ${url.replace(ORIGIN, '') || '/'} → ${r0 && r0.status()} · landed on ${result.first_landed}`);
  await shot(page, 'landed');
  if (!new URL(page.url()).pathname.startsWith('/login')) {
    result.signed_in_before = true; result.ok = true; log('already signed in'); return;
  }
  const c = readCreds();
  if (!(await visible(page, '#l-email'))) throw new Error('no sign-in form');
  await page.fill('#l-email', c.email);
  await page.fill('#l-password', c.password);
  await page.fill('#l-code', await nextCode());
  await shot(page, 'signin');
  await page.click('#l-btn');
  const ok = await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }).then(() => true, () => false);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  result.landed = page.url().replace(ORIGIN, '');
  await shot(page, 'signed-in');
  if (!ok) throw new Error(`still on /login: "${first(await page.locator('#l-err').innerText().catch(() => ''), 200)}"`);
  log(`signed in (email + password + authenticator code) → ${result.landed}`);
  result.ok = true;
};

// what the page's own fetch gets for an /api path: in trunk mode lib/pinned.ts carries it over the pinned channel
const pageGet = (page, p, ms = 8000, maxBytes = 400) => page.evaluate(async ([p, ms, maxBytes]) => {
  const t = performance.now();
  try {
    const r = await fetch(p, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
    const body = await r.text();
    return { s: r.status, ct: r.headers.get('content-type') || '', via: r.headers.get('x-bifrost-via') || '', ms: Math.round(performance.now() - t), body: body.slice(0, maxBytes) };
  } catch (e) { return { s: 0, ct: '', via: String((e && e.name) || e), ms: Math.round(performance.now() - t), body: '' }; }
}, [p, ms, maxBytes]);

// the door served the APP's page (not cc-live's JSON "not allowed" — 1.1.0): an HTML document with the pin indicator
// (a 304 from the cache is the app's page too)
const doorIsApp = (page) => page.waitForFunction(() => document.contentType === 'text/html' && !!document.querySelector('[data-testid="pin-state"]'),
  null, { timeout: 8000 }).then(() => true, () => false);

C.line = async (page) => {
  const r0 = await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  result.door = { status: r0 && r0.status(), ct: r0 && r0.headers()['content-type'] };
  await pickRoot(page);
  result.door_app = await doorIsApp(page);
  const tPin = Date.now();
  const pinned = await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 20000 }).then(() => true, () => false);
  result.pin_ms = Date.now() - tPin;
  result.pin_state = await page.getAttribute('[data-testid="pin-state"]', 'data-state', { timeout: 1000 }).catch(() => '(no indicator)');
  result.onboard = await pageGet(page, '/api/onboard');
  delete result.onboard.body;
  await shot(page, pinned ? 'pinned' : 'not-pinned');
  log(`GET / → ${result.door.status} ${result.door.ct} · pin-state ${result.pin_state} (${pinned ? `pinned in ${(result.pin_ms / 1000).toFixed(1)} s` : 'never pinned in 20 s'}) · loadBox() GET /api/onboard → ${result.onboard.s} in ${result.onboard.ms} ms`);
  result.ok = pinned && result.onboard.s === 200;
};

C.use = async (page, word, timeoutMs) => {
  const replyWait = Number(timeoutMs) || 30000;
  const r0 = await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  result.door = { status: r0 && r0.status(), ct: r0 && r0.headers()['content-type'] };
  await pickRoot(page);
  result.door_app = await doorIsApp(page);
  result.pinned = await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 12000 }).then(() => true, () => false);
  // break #1 (1.1.0): the door must reach the APP, never cc-live ({"error": "not allowed"} on the app's port)
  const b = await pageGet(page, '/api/build');
  let j = null; try { j = JSON.parse(b.body); } catch (e) { /* not json */ }
  result.build = { s: b.s, ct: b.ct, via: b.via, ms: b.ms, id: j && j.id, auth: j && j.auth, first: first(b.body, 120) };
  result.app_answers = b.s === 200 && !!j && j.auth === 'trunk' && !!j.id && b.via === 'pinned';   // over the pinned channel, as the spec says
  log(`/api/build → ${b.s} ${b.ct} via ${b.via || '(not the pinned channel)'} · ${result.app_answers ? `the app (build ${j.id})` : `NOT the app over the channel: ${first(b.body, 120)}`}`);
  result.turn = false;
  if (!result.pinned) {
    result.turn_error = 'not tried: the pinned channel never opened (the door carries no /api without it)';
    log(result.turn_error); await shot(page, 'no-channel'); result.ok = false; return;
  }
  try {
    // a person's way in: the door (hold the tree → language → style → the brain → enter) → MAIN's first-turn card
    const tree = page.getByTestId('tree-first');
    if (await tree.isVisible().catch(() => false)) {
      const b = await tree.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
      await page.getByTestId('door-lang-en').click({ timeout: 10000 });
      await page.getByTestId('door-style-short').click({ timeout: 10000 });
      await page.waitForSelector('[data-testid="door"][data-step="brain"]', { timeout: 15000 });
      result.door_brain = first(await page.getByTestId('door-brain').innerText().catch(() => ''), 160);
      await shot(page, 'door-brain');
      await page.getByTestId('door-enter').click({ timeout: 15000 });
      log(`the door: held the tree → english → short → "${first(result.door_brain, 80)}" → enter`);
    } else {
      await page.goto(ORIGIN + '/session/main', { waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL(/\/session\//, { timeout: 20000 });
    const card = page.getByTestId('first-turn');
    // what the first card says about voice (the owner's 4 Dec: a struck mic and "type instead", no way out)
    await page.waitForFunction(() => !!document.querySelector('[data-testid="first-voice-na"], [data-testid="first-allow-mic"], [data-testid="first-ways"]'),
      null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1500);   // the voice probe (GET /api/token) lands a moment after the card
    result.voice_note = first(await page.getByTestId('first-voice-na').innerText({ timeout: 1000 }).catch(() => ''), 200);
    result.voice_lead = first(await page.getByTestId('voice-fix-lead').innerText({ timeout: 1000 }).catch(() => ''), 200);
    result.voice_fix = first(await page.getByTestId('voice-fix-cmd').innerText({ timeout: 1000 }).catch(() => ''), 300);
    result.card_state = await card.getAttribute('data-state', { timeout: 1000 }).catch(() => '');
    if (result.voice_note) await shot(page, 'voice-note');
    if (await card.isVisible().catch(() => false) && (await card.getAttribute('data-state')) === 'mic') {
      await page.getByTestId('first-allow-mic').click().catch(() => {});
    }
    const box = page.locator('textarea').first();
    const tIn = Date.now();
    await box.waitFor({ state: 'visible', timeout: 15000 });
    result.input_ms = Date.now() - tIn;   // the composer is usable this long after the card settled (voice never in its way)
    log(`the composer is usable ${result.input_ms} ms after the card`);
    await box.fill(`Reply with exactly: ${word}`);
    await shot(page, 'typed');
    const tSend = Date.now();
    await page.getByRole('button', { name: 'send', exact: true }).click();   // the composer's → (aria-label send)
    await page.getByText(word, { exact: true }).first().waitFor({ state: 'visible', timeout: replyWait });
    result.reply_ms = Date.now() - tSend;
    result.turn = true;
    log(`typed "Reply with exactly: ${word}" → the computer answered "${word}" in ${(result.reply_ms / 1000).toFixed(1)} s`);
  } catch (e) {
    result.turn_error = first(e.message.split('\n')[0], 200);
    // what the phone shows instead of an answer (the latest "no reply — …" line on the page)
    const said = (await page.locator('body').innerText().catch(() => '')).split('\n').filter((l) => /no reply|failed|error/i.test(l)).pop();
    if (said) result.turn_error = `the phone shows: "${first(said, 260)}"`;
    log('no answer:', result.turn_error);
  }
  await shot(page, result.turn ? 'answered' : 'no-answer');
  result.ok = result.app_answers && result.turn;
};

// the voice steps of the walk: the mic, hold to talk, the computer's answer, the reply's audio.
//   voice <who>   (Chromium: a fake mic plays voice-hello.wav "good morning everyone"; Firefox: a sine tone only)
C.voice = async (page) => {
  const words = who === 'phone-f' ? null : /morning/i;      // Firefox's fake mic cannot say words
  const vlog = [];
  page.on('console', (m) => { if (vlog.length < 40 && /voice|livekit|token|rtc|ptt|mic|err|fail|warn/i.test(m.text())) vlog.push(`${m.type()}: ${first(m.text(), 180)}`); });
  page.on('pageerror', (e) => { if (vlog.length < 40) vlog.push(`pageerror: ${first(String(e), 180)}`); });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pickRoot(page);
  result.pinned = await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 20000 }).then(() => true, () => false);
  if (!result.pinned) { result.error = 'the pinned channel never opened'; return; }
  const enter = page.getByTestId('door-enter');
  const tree = page.getByTestId('tree-first');
  if (await tree.isVisible().catch(() => false)) {      // a profile that never walked the door
    const b = await tree.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
    await page.getByTestId('door-lang-en').click({ timeout: 10000 }); await page.getByTestId('door-style-short').click({ timeout: 10000 });
    await enter.click({ timeout: 15000 });
  } else await page.goto(ORIGIN + '/session/main', { waitUntil: 'domcontentloaded' });
  await page.waitForURL(/\/session\//, { timeout: 20000 });
  // 1. is voice on for this computer? (the mic is not dimmed, and the page says nothing about "set up")
  const mic = page.getByTestId('composer-mic');
  await mic.waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(2500);                      // the voice probe lands
  result.voice_off = (await page.getByTestId('first-voice-na').count()) > 0 || (await mic.getAttribute('data-voice')) === 'unavailable';
  const tok = await pageGet(page, '/api/token', 8000, 300);
  result.token = { s: tok.s, body: first(tok.body, 160) };
  // the card's own mic step, when this profile has not walked it: the browser's one question, one tap
  const card = page.getByTestId('first-turn');
  if (await card.isVisible().catch(() => false) && (await card.getAttribute('data-state')) === 'mic') {
    result.mic_moment = true; await page.getByTestId('first-allow-mic').click().catch(() => {});
  }
  await shot(page, result.voice_off ? 'voice-off' : 'voice-on');
  if (result.voice_off) { result.error = `voice is off on this computer: /api/token ${tok.s} ${first(tok.body, 120)}`; return; }
  // 2. hold to talk: the mic connects, glows amber (.heard), the fake device speaks, the computer hears, answers, and speaks back
  const autoHttp = []; const diagSeen = [];
  page.on('request', (rq) => { try { if (rq.url().includes('/api/diag')) diagSeen.push(first(rq.postData() || '', 220)); } catch { /* ignore */ } });
  page.on('response', (r) => {
    try {
      if (new URL(r.url()).pathname === '/api/tts/stream' && r.request().method() === 'POST') {
        autoHttp.push({ s: r.status(), rate: r.headers()['x-sample-rate'] || '' });
      }
    } catch { /* ignore */ }
  });
  await page.evaluate(() => {
    window.__walkTts = { bytes: 0, nonzero: 0, rate: 0, chunks: 0 };
    window.__bifrostTtsTap = (chunk, rate) => {
      window.__walkTts.bytes += chunk.byteLength;
      window.__walkTts.rate = rate || window.__walkTts.rate;
      window.__walkTts.chunks += 1;
      for (let i = 0; i < chunk.byteLength; i += 97) if (chunk[i] !== 0) window.__walkTts.nonzero += 1;
    };
  });
  const bb = await mic.boundingBox();
  const tHold = Date.now();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  // Wait for the held mic to connect and glow amber (.heard = "you are heard"), then speak one full WAV pass
  const heardGlow = await page.waitForSelector('[data-testid="composer-mic"].heard', { timeout: 20000 }).then(() => true, () => false);
  result.mic_live = heardGlow;
  await page.waitForTimeout(words ? 4500 : 3000);
  await page.mouse.up();
  result.hold_ms = Date.now() - tHold;
  await shot(page, 'released');
  if (words) {
    result.transcript = await page.waitForFunction(() => {
      const m = document.body.innerText.match(/[^\n]*morning[^\n]*/ig); return m ? m[m.length - 1] : false;
    }, null, { timeout: 20000 }).then((h) => h.jsonValue(), () => '');
    result.transcript = first(result.transcript, 200);
    result.reply = await page.waitForFunction(() => {
      const m = document.body.innerText.match(/MOCK-REPLY:[^\n]*morning[^\n]*/i); return m ? m[0] : false;
    }, null, { timeout: 45000 }).then((h) => h.jsonValue(), () => '');
    result.reply = first(result.reply, 240);
    result.reply_ms = Date.now() - tHold;
    result.heard = !!result.transcript;
    result.answered = /morning/i.test(result.reply);
    // Wait briefly for the real UI's auto-spoken reply (LiveKit DTLS byte stream via __bifrostTtsTap, or /api/tts/stream fallback)
    await page.waitForFunction(() => window.__walkTts && window.__walkTts.bytes > 20000, null, { timeout: 30000 }).catch(() => {});
    const autoRoom = await page.evaluate(() => window.__walkTts || { bytes: 0, nonzero: 0, rate: 0, chunks: 0 }).catch(() => ({ bytes: 0, nonzero: 0, rate: 0, chunks: 0 }));
    result.auto_tts = autoRoom.bytes > 0
      ? { via: 'room', ...autoRoom }
      : autoHttp.length
        ? { via: 'http', s: autoHttp[0].s, rate: autoHttp[0].rate, bytes: 0, nonzero: 0, chunks: 0 }
        : { via: 'none', bytes: 0, nonzero: 0, rate: 0, chunks: 0 };
    result.auto_tts_ok = (autoRoom.bytes > 20000 && autoRoom.nonzero > 100) || autoHttp.some((x) => x.s === 200);
    result.listen_chip = (await page.getByTestId('listen-chip').count()) > 0;
    result.diag = diagSeen.filter((x) => /voice|held|tts|speech/i.test(x)).slice(-12);
    await shot(page, 'after-reply');
  } else {
    // Firefox: a tone is not speech — what can be seen is that the mic opened and the room carried it
    result.heard = false; result.answered = false;
    result.mic_opened = await page.evaluate(() => navigator.mediaDevices.enumerateDevices().then((d) => d.some((x) => x.kind === 'audioinput'))).catch(() => false);
  }
  // 3. the reply's audio: the speech server's bytes, over the pinned channel, as the page asks for them
  result.tts = await page.evaluate(async () => {
    const t = performance.now();
    try {
      const r = await fetch('/api/tts/stream', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Good morning. This is the computer speaking.', lang: 'en' }), signal: AbortSignal.timeout(60000) });
      const buf = new Uint8Array(await r.arrayBuffer());
      let nz = 0; for (let i = 0; i < buf.length; i += 97) if (buf[i] !== 0) nz++;
      return { s: r.status, ct: r.headers.get('content-type') || '', rate: r.headers.get('x-sample-rate') || '', bytes: buf.length, nonzero: nz, ms: Math.round(performance.now() - t) };
    } catch (e) { return { s: 0, ct: '', rate: '', bytes: 0, nonzero: 0, ms: Math.round(performance.now() - t), err: String(e && e.name) }; }
  });
  result.tts_ok = result.tts.s === 200 && result.tts.bytes > 20000 && result.tts.nonzero > 100;
  result.tts_failed_note = (await page.getByTestId('tts-failed').count()) > 0;
  if (vlog.length) result.vlog = vlog;
  log(`mic: ${result.mic_moment ? 'asked once' : 'already allowed'} · live=${result.mic_live} · held ${(result.hold_ms / 1000).toFixed(1)} s · heard "${result.transcript || '-'}" · answer "${result.reply || '-'}" · auto_tts=${result.auto_tts ? `${result.auto_tts.via}:${result.auto_tts.bytes}B` : '-'} · tts ${result.tts.s} ${result.tts.bytes} B ${result.tts.ct}`);
  result.ok = words ? (result.mic_live && result.heard && result.answered && result.auto_tts_ok && result.tts_ok) : (result.mic_opened && result.tts_ok);
};

// Desktop door hand-off: walk the tree door on a desktop browser (fine pointer, no touch), wait for
// the "continue here" QR image to paint, and save its PNG pixels so the host decodes it with zbarimg.
C['door-qr'] = async (page) => {
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pickRoot(page);
  result.door_app = await doorIsApp(page);
  result.pinned = await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 20000 }).then(() => true, () => false);
  const tree = page.getByTestId('tree-first');
  if (!(await tree.isVisible().catch(() => false))) {
    await page.evaluate(() => { localStorage.removeItem('bifrost-door'); });
    await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 20000 }).catch(() => {});
  }
  await tree.waitFor({ state: 'visible', timeout: 15000 });
  const b = await tree.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
  await page.getByTestId('door-lang-en').click({ timeout: 10000 });
  await page.getByTestId('door-style-short').click({ timeout: 10000 });
  await page.waitForSelector('[data-testid="door"][data-step="brain"]', { timeout: 15000 });
  const img = page.locator('[data-testid="door-qr"] img');
  await img.waitFor({ state: 'visible', timeout: 15000 });
  const src = await img.getAttribute('src');
  if (!src || !src.startsWith('data:image/png;base64,')) throw new Error(`unexpected door-qr img src: ${first(src, 80)}`);
  const qrPath = path.join(SHOTS, `${TAG}-door-qr.png`);
  fs.writeFileSync(qrPath, Buffer.from(src.slice('data:image/png;base64,'.length), 'base64'));
  result.qr_png = path.relative(ST, qrPath);
  result.qr_mode = await page.locator('[data-testid="door-qr"]').getAttribute('data-qr-mode').catch(() => null);
  await shot(page, 'door-qr');
  log(`desktop door reached brain step · saved QR PNG ${result.qr_png} (mode=${result.qr_mode || 'none'})`);
  result.ok = true;
};

// Phone scans the decoded desktop door QR URL.
// mode = 'fresh' (no cookies on this trunk → lands signed in as member, no /login, carried door → MAIN, no escalation)
//      | 'existing' (already signed in as admin → no /login, keeps admin role, already_signed_in=true)
//      | 'reuse' (second scan of a consumed QR → 410 used, #p-burned, no cookie issued)
C['scan-handoff'] = async (page, url, mode = 'fresh') => {
  let hitLogin = false;
  const visited = [];
  let redeemInfo = null;
  page.on('framenavigated', (f) => {
    if (f !== page.mainFrame()) return;
    const p = f.url().replace(ORIGIN, '');
    visited.push(p);
    if (p.startsWith('/login')) hitLogin = true;
  });
  page.on('response', async (r) => {
    try {
      if (new URL(r.url()).pathname === '/t/pair/redeem') {
        const j = await r.json().catch(() => null);
        redeemInfo = { status: r.status(), body: j };
      }
    } catch { /* ignore */ }
  });

  // Record existing device id if already signed in
  let prevMe = null;
  if (mode === 'existing') {
    await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded', timeout: 20000 });
    prevMe = await page.evaluate(async () => {
      const r = await fetch('/t/me', { cache: 'no-store' });
      return r.ok ? r.json() : null;
    });
  }

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

  if (mode === 'reuse') {
    const burned = await visible(page, '#p-burned', 10000);
    await page.waitForTimeout(500);
    const cookies = await page.context().cookies();
    const hasDev = cookies.some((c) => c.name === 'bifrost_device' && c.value);
    result.burned = burned;
    result.redeem = redeemInfo;
    result.has_device_cookie = hasDev;
    result.landed = page.url().replace(ORIGIN, '');
    await shot(page, 'reuse');
    log(`reuse scan → redeem=${redeemInfo && redeemInfo.status} (${redeemInfo && redeemInfo.body && redeemInfo.body.why}) · burned=${burned} · cookie=${hasDev}`);
    result.ok = burned && !!redeemInfo && redeemInfo.status === 410 && redeemInfo.body?.why === 'used' && !hasDev;
    return;
  }

  // Wait for /pair (if visited) to finish redeeming and redirect to /#door=...
  const settled = await page.waitForURL((u) => {
    if (u.origin !== ORIGIN) return false;
    return !u.pathname.startsWith('/pair');
  }, { timeout: 15000 }).then(() => true, () => false);
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(800);
  if (new URL(page.url()).pathname.startsWith('/login')) hitLogin = true;

  result.settled = settled;
  result.hit_login = hitLogin;
  result.visited = visited;
  result.redeem = redeemInfo;
  result.landed = page.url().replace(ORIGIN, '');
  await shot(page, hitLogin ? 'hit-login' : 'landed');

  if (hitLogin) {
    result.error = `phone hit /login after scanning the door QR (visited: ${visited.join(' → ')})`;
    log('FAIL:', result.error);
    result.ok = false;
    return;
  }

  const me = await page.evaluate(async () => {
    const r = await fetch('/t/me', { cache: 'no-store' });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  result.me = { status: me.status, device: me.body?.device ? { id: me.body.device.id, role: me.body.device.role, created_via: me.body.device.created_via } : null };

  if (mode === 'existing') {
    const sameId = !!prevMe?.device?.id && me.body?.device?.id === prevMe.device.id;
    const stillAdmin = me.body?.device?.role === 'admin';
    const already = redeemInfo?.status === 200 && redeemInfo?.body?.already_signed_in === true;
    result.prev_device_id = prevMe?.device?.id || null;
    result.same_device = sameId;
    result.still_admin = stillAdmin;
    result.already_signed_in = already;
    log(`existing-admin scan → landed=${result.landed} · role=${me.body?.device?.role} · same_device=${sameId} · already=${already} · hit_login=${hitLogin}`);
    result.ok = !hitLogin && me.status === 200 && sameId && stillAdmin && already;
    return;
  }

  // mode === 'fresh': must be member, cannot escalate (cannot mint handoff or approve a root),
  // must pin over WebRTC, and must skip straight to brain via carried #door=v1.en.short → MAIN
  const esc = await page.evaluate(async () => {
    const h = await fetch('/t/pair/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const a = await fetch('/t/roots/enroll/enr_fake/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return { handoff: h.status, approve: a.status };
  });
  result.escalation = esc;

  await pickRoot(page);
  result.door_app = await doorIsApp(page);
  result.pinned = await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 20000 }).then(() => true, () => false);
  result.onboard = await pageGet(page, '/api/onboard');
  delete result.onboard.body;

  // Verify carried answers (#door=v1.en.short) skip lang & style straight to brain → enter → MAIN
  let skippedToBrain = false;
  let reachedMain = false;
  if (result.pinned) {
    const tree = page.getByTestId('tree-first');
    if (await tree.isVisible().catch(() => false)) {
      const b = await tree.boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down(); await page.waitForTimeout(400); await page.mouse.up();
      skippedToBrain = await page.waitForSelector('[data-testid="door"][data-step="brain"]', { timeout: 10000 }).then(() => true, () => false);
      if (skippedToBrain) {
        await page.getByTestId('door-enter').click({ timeout: 10000 });
        reachedMain = await page.waitForURL(/\/session\/main/, { timeout: 15000 }).then(() => true, () => false);
      }
    }
  }
  result.skipped_to_brain = skippedToBrain;
  result.reached_main = reachedMain;
  await shot(page, reachedMain ? 'main' : 'not-main');
  log(`fresh scan → landed=${result.landed} · role=${me.body?.device?.role} · esc=${JSON.stringify(esc)} · pinned=${result.pinned} · skipped=${skippedToBrain} · main=${reachedMain}`);
  result.ok = !hitLogin
    && me.status === 200
    && me.body?.device?.role === 'member'
    && esc.handoff === 403
    && esc.approve === 403
    && result.pinned
    && result.onboard.s === 200
    && skippedToBrain
    && reachedMain;
};

// Phone-only repair (morning path A): add a model provider ONLY by tapping the real app from MAIN.
C['add-provider'] = async (page, name, ptype, baseURL, apiKey, model) => {
  const taps = [];
  await page.goto(ORIGIN + '/session/main', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pickRoot(page);
  await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 15000 });
  await page.locator('textarea').first().waitFor({ state: 'visible', timeout: 15000 });

  // 1. tap MAIN in the chat header → /session/main/settings
  const hdr = page.getByRole('link', { name: 'session settings' });
  await hdr.waitFor({ state: 'visible', timeout: 10000 });
  await hdr.click(); taps.push('tap MAIN (header) → /session/main/settings');
  await page.waitForURL(/\/session\/main\/settings/, { timeout: 15000 });

  // 2. tap "roles ›" → /agents (where ProvidersBlock lives)
  const rolesLink = page.getByRole('link', { name: /roles/i });
  await rolesLink.waitFor({ state: 'visible', timeout: 15000 });
  await rolesLink.click(); taps.push('tap "roles ›" → /agents');
  await page.waitForURL(/\/agents$/, { timeout: 15000 });
  await page.waitForSelector('[data-testid="providers-block"]', { timeout: 15000 });
  await page.waitForSelector('[data-testid="add-provider-btn"]', { timeout: 15000 });
  result.before_providers = await page.locator('[data-testid="provider-row"]').evaluateAll(
    (els) => els.map((e) => e.getAttribute('data-provider'))
  ).catch(() => []);
  await shot(page, 'agents-before');

  // 3. tap "+ add provider", fill the form (manual model id: z.ai has no /v1/models discovery)
  await page.getByTestId('add-provider-btn').click(); taps.push('tap "+ add provider"');
  await page.waitForSelector('[data-testid="provider-form"]', { timeout: 10000 });
  await page.getByLabel('provider name').fill(name);
  await page.getByLabel('provider type').selectOption(ptype);
  await page.getByLabel('provider base URL').fill(baseURL);
  await page.getByLabel('provider API key').fill(apiKey);
  await page.locator('[data-testid="provider-form"]').getByRole('button', { name: 'manual', exact: true }).click();
  await page.getByLabel('manual model list').fill(model);
  taps.push(`fill name=${name}, type=${ptype}, baseURL=${baseURL}, key, models=manual (${model})`);
  await shot(page, 'provider-form');

  // 4. tap "save" → PUT /api/provider
  await page.getByTestId('provider-save').click(); taps.push('tap "save"');
  const outcome = await firstVisible(page, ['[data-testid="provider-saved"]', '[data-testid="provider-error"]'], 15000);
  await shot(page, outcome === '[data-testid="provider-saved"]' ? 'provider-saved' : 'provider-error');
  if (outcome !== '[data-testid="provider-saved"]') {
    const errText = first(await page.locator('[data-testid="provider-error"]').innerText().catch(() => ''), 260);
    throw new Error(`save provider failed: ${errText || 'no confirmation'}`);
  }
  result.saved_msg = first(await page.getByTestId('provider-saved').innerText(), 120);

  // Check GET /api/provider over the pinned channel: provider listed, key resolved, raw key NEVER echoed
  const pg = await pageGet(page, '/api/provider', 8000, 65536);
  result.provider_get = { s: pg.s, via: pg.via, key_echoed: pg.body.includes(apiKey) };
  try {
    const pd = JSON.parse(pg.body);
    const hit = (pd.providers || []).find((p) => p.id === name);
    result.provider_row = hit ? { id: hit.id, type: hit.type, models: hit.models, key: hit.key, reachable: hit.reachable } : null;
  } catch (e) { result.provider_row = null; }

  // 5. Check whether tapping "← back" from /agents refreshes /session/main/settings with the new provider group
  await page.getByRole('button', { name: /back/i }).click(); taps.push('tap "← back" → /session/main/settings');
  await page.waitForURL(/\/session\/main\/settings/, { timeout: 15000 });
  result.back_shows_group = await visible(page, `[data-testid="runs-on-group-${name}"]`, 8000);
  await shot(page, 'back-to-settings');

  result.taps = taps;
  log(`added provider "${name}" (${ptype}, model ${model}) → ${result.saved_msg}; back_shows_group=${result.back_shows_group}; key_echoed=${result.provider_get.key_echoed}`);
  result.ok = !!result.provider_row && result.provider_get.s === 200 && !result.provider_get.key_echoed;
};

// Phone-only repair (morning path A): pick the added provider's model on MAIN by tapping the real UI.
C['pick-model'] = async (page, providerId, modelId) => {
  const taps = [];
  await page.goto(ORIGIN + '/session/main', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pickRoot(page);
  await page.waitForSelector('[data-testid="pin-state"][data-state="pinned"]', { timeout: 15000 });
  await page.locator('textarea').first().waitFor({ state: 'visible', timeout: 15000 });

  // 1. tap MAIN in the chat header → /session/main/settings
  const hdr = page.getByRole('link', { name: 'session settings' });
  await hdr.waitFor({ state: 'visible', timeout: 10000 });
  await hdr.click(); taps.push('tap MAIN (header) → /session/main/settings');
  await page.waitForURL(/\/session\/main\/settings/, { timeout: 15000 });

  const grpSel = `[data-testid="runs-on-group-${providerId}"]`;
  if (!(await visible(page, grpSel, 15000))) {
    await shot(page, 'no-provider-group');
    throw new Error(`no runs-on group for provider "${providerId}" on /session/main/settings`);
  }
  const grp = page.locator(grpSel);
  result.reachable = await grp.getAttribute('data-reachable');
  await shot(page, 'settings-before');

  // 2. under "runs on" → <provider> → tap the model chip
  const chip = grp.getByRole('button', { name: new RegExp(`^${modelId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|$)`) }).first();
  await chip.waitFor({ state: 'visible', timeout: 10000 });
  const disabled = await chip.isDisabled();
  if (disabled) {
    await shot(page, 'chip-disabled');
    throw new Error(`model chip "${modelId}" under ${providerId} is disabled (reachable=${result.reachable})`);
  }
  await chip.click(); taps.push(`under "runs on" → ${providerId} → tap "${modelId}"`);

  // Wait for the model picker label to reflect the new provider (proves PATCH /api/session/main settled in UI)
  const pressed = await page.waitForFunction(
    ([pid]) => {
      const el = document.querySelector('.oz-pick');
      return !!el && (el.textContent || '').includes(`${pid}/`);
    },
    [providerId],
    { timeout: 10000 }
  ).then(() => true, () => false);
  const refusal = first(await page.locator('[role="alert"]').first().innerText().catch(() => ''), 200);
  result.pressed = pressed;
  result.refusal = refusal || null;
  result.model_label = first(await page.locator('.oz-pick').first().innerText().catch(() => ''), 120);
  await shot(page, pressed ? 'model-picked' : 'model-not-picked');
  if (!pressed) throw new Error(`picking ${providerId}/${modelId} did not stick${refusal ? `: ${refusal}` : ''}`);

  // Verify the session record on the brain reflects the picked model
  const sg = await pageGet(page, '/api/session/main', 8000, 65536);
  try { result.session_model = JSON.parse(sg.body).model; } catch (e) { result.session_model = null; }

  // 3. system back → /session/main
  await page.goBack({ waitUntil: 'domcontentloaded' }); taps.push('back → /session/main');
  await page.waitForURL(/\/session\/main$/, { timeout: 15000 });
  result.taps = taps;
  log(`picked ${providerId}/${modelId} on MAIN (reachable=${result.reachable}, label="${result.model_label}")`);
  result.ok = pressed && !refusal && result.session_model && result.session_model.providerID === providerId;
};

async function rows(page) {
  return page.$$eval('.root-row', (rs) => rs.map((r) => ({ id: r.getAttribute('data-id'), text: (r.innerText || '').replace(/\s+/g, ' ').trim() })));
}
C.devices = async (page) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded' });
  await visible(page, '.root-row', 15000);
  result.roots = (await rows(page)).map((r) => ({ ...r, online: /\bonline\b/i.test(r.text) && !/\boffline\b/i.test(r.text) }));
  await shot(page, 'trunk');
  log(`trunk page: ${result.roots.map((r) => `${r.id} "${first(r.text, 60)}"`).join(' · ') || 'no computers'}`);
  result.ok = true;
};

// Verify /devices -> 302 /trunk and /roots -> [data-testid="trunk-link"] -> /trunk (#4)
C['trunk-nav'] = async (page) => {
  let redir = null;
  const onResp = (r) => {
    try {
      if (new URL(r.url()).pathname === '/devices' && !redir) {
        redir = { status: r.status(), location: r.headers()['location'] || '' };
      }
    } catch { /* ignore */ }
  };
  page.on('response', onResp);
  await page.goto(ORIGIN + '/devices', { waitUntil: 'domcontentloaded', timeout: 20000 });
  page.off('response', onResp);
  result.devices_redirect = redir;
  result.devices_landed = page.url().replace(ORIGIN, '');

  // a returning user has walked the door; a fresh browser context has not, and /roots would bounce it to /
  await page.evaluate(() => { try { localStorage.setItem('bifrost-door', '1'); } catch { /* ignore */ } });
  await page.goto(ORIGIN + '/roots', { waitUntil: 'domcontentloaded', timeout: 20000 });
  const link = page.getByTestId('trunk-link');
  const linkVis = await link.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false);
  const href = linkVis ? await link.getAttribute('href') : null;
  result.roots_link_visible = linkVis;
  result.roots_link_href = href;
  await shot(page, 'roots');
  let landedTrunk = false;
  let hasList = false;
  if (linkVis) {
    await link.click();
    landedTrunk = await page.waitForURL((u) => u.origin === ORIGIN && u.pathname === '/trunk', { timeout: 15000 }).then(() => true, () => false);
    hasList = await visible(page, '#d-list .dev-row', 15000);
    await shot(page, 'trunk-from-roots');
  }
  result.landed_trunk = landedTrunk;
  result.has_list = hasList;
  log(`/devices -> ${redir && redir.status} ${redir && redir.location} (landed ${result.devices_landed}) · /roots trunk-link=${linkVis} href=${href} -> trunk=${landedTrunk} list=${hasList}`);
  result.ok = !!redir && redir.status === 302 && redir.location === '/trunk'
    && result.devices_landed === '/trunk' && linkVis && href === '/trunk' && landedTrunk && hasList;
};

// Admin clicks "Pair a phone" from /trunk -> /pair (with inline step-up if asked) -> screenshots QR PNG
C['pair-mint'] = async (page) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded', timeout: 20000 });
  if (!(await visible(page, '#d-pair', 15000))) throw new Error('no #d-pair link on /trunk');
  await page.click('#d-pair');
  await page.waitForURL((u) => u.origin === ORIGIN && u.pathname === '/pair', { timeout: 15000 });
  const s = await firstVisible(page, ['#p-qr-img svg', '#p-stepup', '#p-msg'], 15000);
  if (s === '#p-stepup') {
    result.step_up = true;
    log('/pair asked for inline step-up -> authenticator code');
    await page.fill('#p-stepup-code', await nextCode());
    await shot(page, 'pair-stepup');
    await page.locator('#p-stepup-form button[type=submit]').click();
  }
  const hasQr = await visible(page, '#p-qr-img svg', 15000);
  result.landed = page.url().replace(ORIGIN, '');
  result.qr_visible = hasQr;
  if (!hasQr) { await shot(page, 'no-pair-qr'); throw new Error(`no QR on /pair (landed ${result.landed})`); }
  const qrPath = path.join(SHOTS, `${TAG}-pair-qr.png`);
  await page.locator('#p-qr-img').screenshot({ path: qrPath });
  result.qr_png = path.relative(ST, qrPath);
  await shot(page, 'pair-qr');
  log(`/pair minted QR -> saved ${result.qr_png} (step_up=${!!result.step_up})`);
  result.ok = true;
};

// Fresh phone scans a pairing QR (/pair#v=2&t=bfnp-...) -> joins as member -> returns device id
C['pair-scan'] = async (page, url) => {
  let hitLogin = false;
  let redeemInfo = null;
  page.on('framenavigated', (f) => {
    if (f !== page.mainFrame()) return;
    if (f.url().replace(ORIGIN, '').startsWith('/login')) hitLogin = true;
  });
  page.on('response', async (r) => {
    try {
      if (new URL(r.url()).pathname === '/t/pair/redeem') {
        redeemInfo = { status: r.status(), body: await r.json().catch(() => null) };
      }
    } catch { /* ignore */ }
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const joined = await visible(page, '#p-joined', 10000);
  await page.waitForURL((u) => u.origin === ORIGIN && !u.pathname.startsWith('/pair'), { timeout: 15000 }).catch(() => {});
  if (new URL(page.url()).pathname.startsWith('/login')) hitLogin = true;
  const me = await page.evaluate(async () => {
    const r = await fetch('/t/me', { cache: 'no-store' });
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  result.hit_login = hitLogin;
  result.joined_banner = joined;
  result.redeem = redeemInfo;
  result.me_status = me.status;
  result.device_id = me.body?.device?.id || '';
  result.device_name = me.body?.device?.name || '';
  result.role = me.body?.device?.role || '';
  result.landed = page.url().replace(ORIGIN, '');
  await shot(page, 'pair-scanned');
  log(`pair-scan -> redeem=${redeemInfo && redeemInfo.status} · me=${me.status} id=${result.device_id} role=${result.role} hit_login=${hitLogin}`);
  result.ok = !hitLogin && redeemInfo?.status === 200 && me.status === 200 && result.role === 'member' && !!result.device_id;
};

// Direct GET /t/me navigation using this browser's cookies (no /login JS clearing them)
C['check-me'] = async (page) => {
  const r = await page.goto(ORIGIN + '/t/me', { waitUntil: 'domcontentloaded', timeout: 15000 });
  result.status = r ? r.status() : 0;
  let j = null;
  try { j = await r.json(); } catch { /* not json */ }
  result.body = j;
  result.why = j?.why || '';
  log(`GET /t/me -> ${result.status} ${JSON.stringify(j)}`);
  result.ok = true;
};

// Admin removes a paired device on /trunk (#1): immediate detach, visible #d-msg, count decrement, stays gone after reload
C['remove-device'] = async (page, targetId) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded', timeout: 20000 });
  const rowSel = `.dev-row[data-id="${targetId}"]:not([data-self="1"])`;
  if (!(await visible(page, rowSel, 15000))) throw new Error(`device ${targetId} not listed as non-self on /trunk`);
  const beforeCount = await page.locator('#d-list .dev-row').count();
  result.before_count = beforeCount;
  await page.locator(`${rowSel} button.danger`).click();
  if (!(await visible(page, '#d-sheet', 5000))) throw new Error('no remove confirm sheet');
  await shot(page, 'remove-dev-sheet');
  await page.click('#d-sheet-yes');
  result.step_up = await stepUpIfAsked(page, 2000);
  const detached = await page.locator(rowSel).waitFor({ state: 'detached', timeout: 10000 }).then(() => true, () => false);
  const msgVis = await visible(page, '#d-msg', 5000);
  const msgText = msgVis ? first(await page.locator('#d-msg').innerText(), 200) : '';
  const countAfter = first(await page.locator('#d-count').innerText().catch(() => ''), 20);
  await shot(page, 'remove-dev-after');
  // Fresh reload of /trunk: removed device must STAY gone
  await page.reload({ waitUntil: 'domcontentloaded' });
  await visible(page, '#d-list .dev-row', 15000);
  const stillThere = await page.locator(`.dev-row[data-id="${targetId}"]`).count();
  const reloadCount = await page.locator('#d-list .dev-row').count();
  await shot(page, 'remove-dev-reload');
  result.detached = detached;
  result.msg = msgText;
  result.count_after = countAfter;
  result.reload_still_there = stillThere;
  result.reload_count = reloadCount;
  log(`remove-device ${targetId}: detached=${detached} · msg="${msgText}" · count ${beforeCount}->${countAfter} · after reload still_there=${stillThere} total=${reloadCount}`);
  result.ok = detached && msgVis && /removed/i.test(msgText) && Number(countAfter) === beforeCount - 1 && stillThere === 0 && reloadCount === beforeCount - 1;
};

// Admin pulls "Kill every device" on /trunk (#2) -> redirected to /login with killed banner
C.kill = async (page) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded', timeout: 20000 });
  if (!(await visible(page, '#d-kill-open', 15000))) throw new Error('no #d-kill-open on /trunk');
  await visible(page, '#d-list .dev-row', 10000);
  const beforeCount = await page.locator('#d-list .dev-row').count();
  result.before_count = beforeCount;
  await page.click('#d-kill-open');
  result.step_up = await stepUpIfAsked(page, 2500);
  if (!(await visible(page, '#d-kill-sheet', 10000))) throw new Error('no #d-kill-sheet');
  await shot(page, 'kill-sheet');
  await page.click('#d-kill-yes');
  const landedLogin = await page.waitForURL(/\/login/, { timeout: 15000 }).then(() => true, () => false);
  const bannerVis = await visible(page, '#l-info', 8000);
  const banner = bannerVis ? first(await page.locator('#l-info').innerText(), 200) : '';
  result.landed = page.url().replace(ORIGIN, '');
  result.banner = banner;
  await shot(page, 'kill-after');
  log(`kill (before=${beforeCount}): landed=${result.landed} · banner="${banner}"`);
  result.ok = beforeCount >= 2 && landedLogin && bannerVis && /every device was signed out/i.test(banner);
};

// After signing back in post-kill (#2): /trunk lists ONLY the newly signed-in admin device (count = 1)
C['verify-only-self'] = async (page) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await visible(page, '#d-list .dev-row', 15000);
  const devs = await page.$$eval('#d-list .dev-row', (rs) => rs.map((r) => ({
    id: r.getAttribute('data-id'), self: r.getAttribute('data-self'), text: (r.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
  })));
  const countText = first(await page.locator('#d-count').innerText().catch(() => ''), 20);
  result.devices = devs;
  result.count_text = countText;
  await shot(page, 'only-self');
  log(`verify-only-self: count=${devs.length} (#d-count="${countText}") · ${JSON.stringify(devs)}`);
  result.ok = devs.length === 1 && devs[0].self === '1' && countText === '1';
};

async function stepUpIfAsked(page, ms) {
  const s = await firstVisible(page, ['#d-stepup'], ms);
  if (!s) return false;
  log('"needs a fresh code" → the authenticator code');
  await page.fill('#d-stepup-code', await nextCode());
  await shot(page, 'fresh-code');
  await page.locator('#d-stepup-form button[type=submit]').click();
  return true;
}
C.remove = async (page, id) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded' });
  const row = `.root-row[data-id="${id}"]`;
  if (!(await visible(page, row, 15000))) throw new Error(`the trunk page does not list ${id}`);
  result.row = first(await page.locator(row).innerText());
  await page.locator(`${row} button.danger`).click();
  if (!(await visible(page, '#d-sheet', 5000))) throw new Error('no Remove sheet');
  result.sheet = first(await page.locator('#d-sheet').innerText(), 400);
  await shot(page, 'sheet');
  await page.click('#d-sheet-yes');
  result.step_up = await stepUpIfAsked(page, 2500);
  const gone = await page.locator(row).waitFor({ state: 'detached', timeout: 10000 }).then(() => true, () => false);
  await shot(page, gone ? 'removed' : 'still-there');
  log(`Remove "${first(result.row, 60)}" → ${gone ? 'the row is gone' : 'the row is STILL there'}`);
  result.ok = gone;
};

C.unclaim = async (page) => {
  await page.goto(ORIGIN + '/trunk', { waitUntil: 'domcontentloaded' });
  if (!(await visible(page, '#d-unclaim-open', 15000))) throw new Error('no unclaim button (danger zone)');
  await page.click('#d-unclaim-open');
  if (!(await visible(page, '#d-unclaim-sheet', 5000))) throw new Error('no unclaim sheet');
  const host = first(await page.textContent('#d-uc-host'));
  await page.fill('#d-uc-name', host);
  await page.fill('#d-uc-code', await nextCode());
  result.sheet = first(await page.locator('#d-unclaim-sheet').innerText(), 400);
  await shot(page, 'unclaim');
  await page.click('#d-uc-yes');
  const ok = await page.waitForURL(/\/claim/, { timeout: 20000 }).then(() => true, () => false);
  const st = await page.evaluate(async () => (await fetch('/t/state', { cache: 'no-store' })).json()).catch(() => null);
  result.state = st; result.landed = page.url().replace(ORIGIN, '');
  await shot(page, 'after');
  log(`unclaim (host "${host}" typed + a fresh code) → ${result.landed}; /t/state ${JSON.stringify(st)}`);
  if (!ok) result.err = first(await page.locator('#d-uc-err').innerText().catch(() => ''), 200);
  result.ok = ok && st && st.claimed === false;
};

// ---------------------------------------------------------------------------------------------- run
(async () => {
  if (!C[cmd]) { console.error('commands: ' + Object.keys(C).join(' ')); process.exit(64); }
  let ctx = null, rc = 1;
  try {
    ctx = await open();
    const page = ctx.pages()[0] || (await ctx.newPage());
    const problems = [];
    page.on('pageerror', (e) => problems.push(first(e.message, 160)));
    await C[cmd](page, ...args);
    if (problems.length) result.page_errors = problems.slice(0, 5);
    rc = result.ok ? 0 : 1;
  } catch (e) {
    result.error = first(String(e && e.message).split('\n')[0], 300);
    log('ERROR', result.error);
    try { const p = ctx && ctx.pages()[0]; if (p) await shot(p, 'error'); } catch (x) { /* best effort */ }
  }
  result.ms = Date.now() - t0;
  console.log('RESULT ' + JSON.stringify(result));
  if (ctx) await ctx.close().catch(() => {});
  process.exit(rc);
})();
