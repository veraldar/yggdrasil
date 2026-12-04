import { execFileSync, spawn } from 'child_process';
import { createHmac } from 'crypto';
import { chmodSync, mkdirSync, openSync, writeFileSync } from 'fs';
import { join } from 'path';
import { devices, expect, test } from '@playwright/test';

/**
 * Door QR one-scan session hand-off e2e (real bifrost-net trunk + real bridge + real Next.js app).
 * Proves:
 *  1. First-claim security untouched (/pair redirects to /claim, redeem → 409 unclaimed).
 *  2. Desktop admin walks door → QR encodes /pair#v=2&t=bfnp-…&door=v1.en.short (decoded from PNG).
 *  3. Fresh phone scans QR → NO /login prompt, lands on /#door=v1.en.short, live `member` session,
 *     cannot mint hand-off or approve a root (403), carried door skips straight to brain → MAIN.
 *  4. Second scan of same QR → 410 used, #p-burned visible, no session cookie.
 *  5. Already-signed-in admin phone scans a fresh door QR → NO /login prompt, already_signed_in=true,
 *     keeps admin role and device ID, token consumed (second scan → 410 used).
 *  6. Desktop clicking "continue here" burns any unconsumed hand-off QR → 410 burned.
 */
const STATE = process.env.PW_DOOR_HANDOFF_STATE || '';
const BASE = process.env.PW_BASE_URL || '';
const BIN = process.env.PW_TRUNK_BIN || '';
const YGG_BIN = process.env.PW_YGG_BIN || '';
const MOCK_PORT = process.env.PW_MOCK_PORT || '';
const APP_DIR = process.env.PW_APP_DIR || '';

test.skip(!STATE || !BASE || !BIN || !YGG_BIN || !MOCK_PORT || !APP_DIR, 'needs sim/door-handoff-e2e.sh');
test.use({ storageState: undefined });

function b32decode(s: string): Buffer {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = s.replace(/[\s=-]+/g, '').toUpperCase();
  let bits = 0;
  let val = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = alpha.indexOf(ch);
    if (idx < 0) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((val >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

function totpNow(secretB32: string): string {
  const step = BigInt(Math.floor(Date.now() / 1000 / 30));
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(step);
  const mac = createHmac('sha1', b32decode(secretB32)).update(buf).digest();
  const off = mac[19] & 0x0f;
  const code = (mac.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

function kvPub(out: string): string {
  return out.match(/public_key = "([^"]+)"/)![1];
}
function kvPriv(out: string): string {
  return out.match(/private_key = "([^"]+)"/)![1];
}

function bg(name: string, cmd: string, args: string[], env: Record<string, string>, cwd?: string) {
  const out = openSync(join(STATE, `${name}.log`), 'a');
  const p = spawn(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', out, out],
    detached: false,
  });
  writeFileSync(join(STATE, `${name}.pid`), String(p.pid));
  return p;
}

async function waitFor(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function decodeQrDataUrl(dataUrl: string, name: string): string {
  expect(dataUrl).toMatch(/^data:image\/png;base64,/);
  const pngPath = join(STATE, `${name}.png`);
  writeFileSync(pngPath, Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64'));
  return execFileSync('zbarimg', ['--raw', '-q', pngPath], { encoding: 'utf8' }).trim();
}

test('desktop door QR hands off live session to phone with no login prompt', async ({ browser, request }) => {
  test.setTimeout(120_000);

  // 1. Unclaimed trunk: first-claim security untouched
  const unclaimedRedeem = await request.post(`${BASE}/t/pair/redeem`, {
    headers: { origin: BASE },
    data: { token: 'bfnp-0123456789abcdef0123456789' },
  });
  expect(unclaimedRedeem.status()).toBe(409);
  expect((await unclaimedRedeem.json()).why).toBe('unclaimed');
  const unclaimedPair = await request.get(`${BASE}/pair`, { maxRedirects: 0 });
  expect(unclaimedPair.status()).toBe(302);
  expect(unclaimedPair.headers()['location']).toBe('/claim');

  // 2. Desktop admin claims the trunk (email + password + TOTP)
  const ctlOut = execFileSync(BIN, ['trunk-ctl', '--sock', join(STATE, 'trunk/ctl.sock'), 'claim-code', '--json'], { encoding: 'utf8' });
  const claimCode = (JSON.parse(ctlOut.trim().split('\n').pop()!) as { code: string }).code;
  expect(claimCode.length).toBeGreaterThanOrEqual(6);
  const beginRes = await request.post(`${BASE}/t/claim/begin`, { headers: { origin: BASE }, data: { code: claimCode } });
  expect(beginRes.status()).toBe(200);
  const claimUrl = (await beginRes.json()).url as string;

  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    serviceWorkers: 'block',
    baseURL: BASE,
    storageState: { cookies: [], origins: [] },
  });
  const desktop = await desktopCtx.newPage();
  await desktop.goto(claimUrl);
  await desktop.locator('#c-approve-btn').click();
  await desktop.locator('#c-email').fill('owner@handoff.test');
  await desktop.locator('#c-password').fill('correct horse battery staple 7');
  await desktop.locator('#c-signup-btn').click();
  await expect(desktop.locator('#c-totp')).toBeVisible({ timeout: 15_000 });
  const secret = (await desktop.locator('#c-secret').textContent())?.trim() || '';
  await desktop.locator('#c-code').fill(totpNow(secret));
  await desktop.locator('#c-totp-btn').click();
  await expect(desktop.locator('#c-codes')).toBeVisible({ timeout: 15_000 });
  await desktop.locator('#c-done').click();
  await desktop.waitForURL((u) => u.pathname === '/', { timeout: 15_000 });

  const adminCookie = (await desktopCtx.cookies()).find((c) => c.name === 'bifrost_device')?.value || '';
  expect(adminCookie).toMatch(/^v4\.public\./);
  const adminHdr = { cookie: `bifrost_device=${adminCookie}`, origin: BASE };

  // 3. Enroll + start one root (bridge + brain + Next.js app in trunk mode)
  const rootDir = join(STATE, 'home');
  mkdirSync(join(rootDir, 'data'), { recursive: true });
  mkdirSync(join(rootDir, 'work'), { recursive: true });
  const rk = kvPub(execFileSync(BIN, ['root-key', join(rootDir, 'root.key')], { encoding: 'utf8' }));
  const wk = kvPub(execFileSync(BIN, ['wg-key', join(rootDir, 'wg.key')], { encoding: 'utf8' }));
  const enr = await request.post(`${BASE}/t/roots/enroll`, {
    data: { hostname: 'home-box', os: 'linux', arch: 'x86_64', root_pub: rk, wg_pub: wk, has_app: true, has_voice: false },
  });
  expect(enr.status()).toBe(200);
  const enrData = await enr.json();
  const ap = await request.post(`${BASE}/t/roots/enroll/${enrData.id}/approve`, { headers: adminHdr, data: { name: 'home' } });
  expect(ap.status()).toBe(200);
  const poll = await request.post(`${BASE}/t/roots/enroll/${enrData.id}/poll`, { data: { secret: enrData.poll_secret } });
  const rInfo = await poll.json();
  expect(rInfo.status).toBe('approved');

  const priv = kvPriv(execFileSync(BIN, ['keygen'], { encoding: 'utf8' }));
  const p = { brain: 18885, bridge: 18886, media: 18887, wgHttp: 18888, wgUdp: 18889, relay: 18890, app: 18891 };
  writeFileSync(
    join(rootDir, 'bridge.toml'),
    `[node]\nname = "home"\nprivate_key = "${priv}"\n\n[bridge]\nhttp = "127.0.0.1:${p.bridge}"\nmedia = "127.0.0.1:${p.media}"\ntokens_file = "${rootDir}/devices.json"\nopencode_url = "http://127.0.0.1:${p.brain}"\n\n[trunk]\nurl = "${BASE}"\ntrunk_key = "${rInfo.trunk.trunk_key}"\nroot_key_file = "${rootDir}/root.key"\nroot_id = "${rInfo.root_id}"\nstate_file = "${rootDir}/trunk-state.json"\nupstream = "127.0.0.1:${p.app}"\nice_tcp = []\nwg_relay = "127.0.0.1:${p.relay}"\nwg_local = "127.0.0.1:${p.wgUdp}"\n`
  );
  chmodSync(join(rootDir, 'bridge.toml'), 0o600);
  bg('bridge-home', BIN, ['bridge', '-c', join(rootDir, 'bridge.toml')], {});
  bg('brain-home', YGG_BIN, [], {
    HOME: rootDir,
    YGG_UPSTREAM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
    YGG_UPSTREAM_STYLE: 'anthropic',
    YGG_UPSTREAM_API_KEY: 'mock',
    YGG_UPSTREAM_MODEL: 'mock',
    YGG_PROVIDERS: join(rootDir, 'none.json'),
    YGG_PROFILES: join(rootDir, 'agents.json'),
    YGG_ARTIFACTS_DIR: join(rootDir, 'artifacts'),
    YGG_DATA_DIR: join(rootDir, 'data'),
    YGG_PROJECT_DIR: join(rootDir, 'work'),
    YGG_LISTEN: `127.0.0.1:${p.brain}`,
    YGG_ROOT_NAME: rInfo.root_id,
    YGG_PEER_TOKEN: rInfo.peer_token,
  });
  bg(
    'app-home',
    'node',
    ['server.mjs'],
    {
      NODE_ENV: 'production',
      PORT: String(p.app),
      HOST: '127.0.0.1',
      BIFROST_AUTH: 'trunk',
      BIFROST_TRUNK_STATE: join(rootDir, 'trunk-state.json'),
      BIFROST_TRUNK_URL: BASE,
      BIFROST_TRUST_PROXY: '1',
      OPENCODE_URL: `http://127.0.0.1:${p.brain}`,
      BIFROST_BRIDGE_URL: `http://127.0.0.1:${p.bridge}`,
      BIFROST_ROOT_NAME: rInfo.root_id,
    },
    APP_DIR
  );

  const online = await waitFor(async () => {
    const r = await request.get(`${BASE}/t/me/roots`, { headers: adminHdr });
    if (!r.ok()) return false;
    const list = (await r.json()) as Array<{ online: boolean }>;
    return list.length === 1 && list[0].online;
  }, 25_000);
  expect(online).toBe(true);
  const appUp = await waitFor(async () => {
    const r = await request.get(`${BASE}/api/build`, { headers: adminHdr });
    if (!r.ok()) return false;
    return (await r.json()).auth === 'trunk';
  }, 25_000);
  expect(appUp).toBe(true);

  async function walkDesktopDoor(tag: string): Promise<string> {
    await desktop.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    await desktop.evaluate(() => localStorage.removeItem('bifrost-door'));
    await desktop.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
    const tree = desktop.getByTestId('tree-first');
    await expect(tree).toBeVisible({ timeout: 15_000 });
    const box = (await tree.boundingBox())!;
    await desktop.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await desktop.mouse.down();
    await desktop.waitForTimeout(300);
    await desktop.mouse.up();
    await desktop.getByTestId('door-lang-en').click();
    await desktop.getByTestId('door-style-short').click();
    await expect(desktop.getByTestId('door')).toHaveAttribute('data-step', 'brain', { timeout: 15_000 });
    const fig = desktop.getByTestId('door-qr');
    await expect(fig).toHaveAttribute('data-qr-mode', 'handoff', { timeout: 15_000 });
    const src = (await fig.locator('img').getAttribute('src')) || '';
    return decodeQrDataUrl(src, tag);
  }

  // 4. Desktop walks door → QR decodes to /pair#v=2&t=bfnp-…&door=v1.en.short
  const qr1 = await walkDesktopDoor('door-qr-1');
  expect(qr1).toMatch(new RegExp(`^${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pair#v=2&t=bfnp-[^&]+&door=v1\\.en\\.short$`));

  // 5. Fresh phone scans QR1 → NO /login, lands on /#door=v1.en.short, member role, no escalation
  const phoneCtx = await browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block', baseURL: BASE, storageState: { cookies: [], origins: [] } });
  const phone = await phoneCtx.newPage();
  let phoneHitLogin = false;
  phone.on('framenavigated', (f) => {
    if (f === phone.mainFrame() && new URL(f.url()).pathname.startsWith('/login')) phoneHitLogin = true;
  });
  await phone.goto(qr1, { waitUntil: 'domcontentloaded' });
  await phone.waitForURL((u) => !u.pathname.startsWith('/pair'), { timeout: 15_000 });
  expect(phoneHitLogin, 'phone must never hit /login').toBe(false);
  expect(new URL(phone.url()).pathname).toBe('/');
  expect(new URL(phone.url()).hash).toBe('#door=v1.en.short');

  const phoneMe = await phone.evaluate(async () => (await fetch('/t/me')).json());
  expect(phoneMe.device.role).toBe('member');
  const esc = await phone.evaluate(async () => ({
    handoff: (await fetch('/t/pair/handoff', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status,
    approve: (await fetch('/t/roots/enroll/enr_fake/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status,
  }));
  expect(esc).toEqual({ handoff: 403, approve: 403 });

  // Carried door skips lang + style straight to brain → MAIN
  const pTree = phone.getByTestId('tree-first');
  await expect(pTree).toBeVisible({ timeout: 15_000 });
  const pb = (await pTree.boundingBox())!;
  await phone.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await phone.mouse.down();
  await phone.waitForTimeout(300);
  await phone.mouse.up();
  await expect(phone.getByTestId('door')).toHaveAttribute('data-step', 'brain', { timeout: 15_000 });
  await phone.getByTestId('door-enter').click();
  await phone.waitForURL(/\/session\/main/, { timeout: 15_000 });

  // 6. Second scan of QR1 → 410 used, #p-burned, no session cookie
  const phone2Ctx = await browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block', baseURL: BASE, storageState: { cookies: [], origins: [] } });
  const phone2 = await phone2Ctx.newPage();
  const reuseResp = phone2.waitForResponse((r) => new URL(r.url()).pathname === '/t/pair/redeem');
  await phone2.goto(qr1, { waitUntil: 'domcontentloaded' });
  const r2 = await reuseResp;
  expect(r2.status()).toBe(410);
  expect((await r2.json()).why).toBe('used');
  await expect(phone2.locator('#p-burned')).toBeVisible({ timeout: 10_000 });
  expect((await phone2Ctx.cookies()).some((c) => c.name === 'bifrost_device' && c.value)).toBe(false);

  // 7. Already-signed-in admin phone scans a fresh QR2 → no /login, keeps admin role, consumes token
  const qr2 = await walkDesktopDoor('door-qr-2');
  const adminPhoneCtx = await browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block', baseURL: BASE, storageState: { cookies: [], origins: [] } });
  await adminPhoneCtx.addCookies([{ name: 'bifrost_device', value: adminCookie, url: BASE }]);
  const adminPhone = await adminPhoneCtx.newPage();
  await adminPhone.goto(`${BASE}/devices`, { waitUntil: 'domcontentloaded' });
  const beforeAdmin = await adminPhone.evaluate(async () => (await fetch('/t/me')).json());
  expect(beforeAdmin.device.role).toBe('admin');

  let adminHitLogin = false;
  adminPhone.on('framenavigated', (f) => {
    if (f === adminPhone.mainFrame() && new URL(f.url()).pathname.startsWith('/login')) adminHitLogin = true;
  });
  const exResp = adminPhone.waitForResponse((r) => new URL(r.url()).pathname === '/t/pair/redeem');
  await adminPhone.goto(qr2, { waitUntil: 'domcontentloaded' });
  const ex = await exResp;
  expect(ex.status()).toBe(200);
  const exBody = await ex.json();
  expect(exBody.already_signed_in).toBe(true);
  await adminPhone.waitForURL((u) => !u.pathname.startsWith('/pair'), { timeout: 15_000 });
  expect(adminHitLogin).toBe(false);
  const afterAdmin = await adminPhone.evaluate(async () => (await fetch('/t/me')).json());
  expect(afterAdmin.device.id).toBe(beforeAdmin.device.id);
  expect(afterAdmin.device.role).toBe('admin');

  // QR2 is now consumed → 410 used
  const qr2Tok = new URLSearchParams(qr2.split('#')[1]).get('t')!;
  const qr2Again = await request.post(`${BASE}/t/pair/redeem`, { headers: { origin: BASE }, data: { token: qr2Tok } });
  expect(qr2Again.status()).toBe(410);
  expect((await qr2Again.json()).why).toBe('used');

  // 8. Desktop clicking "continue here" burns the unconsumed QR3 → 410 burned
  const qr3 = await walkDesktopDoor('door-qr-3');
  const burnReq = desktop.waitForResponse((r) => r.request().method() === 'DELETE' && new URL(r.url()).pathname.startsWith('/t/pair/qr/hd_'));
  await desktop.getByTestId('door-enter').click();
  expect((await burnReq).status()).toBe(200);
  const qr3Tok = new URLSearchParams(qr3.split('#')[1]).get('t')!;
  const qr3After = await request.post(`${BASE}/t/pair/redeem`, { headers: { origin: BASE }, data: { token: qr3Tok } });
  expect(qr3After.status()).toBe(410);
  expect((await qr3After.json()).why).toBe('burned');

  await desktopCtx.close();
  await phoneCtx.close();
  await phone2Ctx.close();
  await adminPhoneCtx.close();
});
