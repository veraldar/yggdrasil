import { chromium } from '@playwright/test';
import { writeFileSync } from 'fs';
import { createHmac } from 'crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const unb32 = (s) => {
  let bits = '';
  for (const ch of s.toUpperCase().replace(/=+$/, '').replace(/\s/g, '')) {
    const v = B32.indexOf(ch);
    if (v < 0) continue;
    bits += v.toString(2).padStart(5, '0');
  }
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
};
const totp = (secret, t = Math.floor(Date.now() / 1000 / 30)) => {
  const key = unb32(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(t));
  const h = createHmac('sha1', key).update(msg).digest();
  const o = h[19] & 0xf;
  return (String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000))).padStart(6, '0');
};

const URL = process.env.CLAIM_URL;
const LINK = process.env.CLAIM_LINK;
const EMAIL = 'owner@claim.test';
const PASSWORD = 'claim-rig-password-1';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 780 } });
const p = await ctx.newPage();
const log = (...a) => console.log('[drive]', ...a);

// the person opens the box console's claim link
await p.goto(LINK, { waitUntil: 'domcontentloaded', timeout: 20000 });
await p.waitForTimeout(1500);
log('landed', p.url());

// approve this trunk (nothing to type)
await p.waitForSelector('#c-approve', { state: 'visible', timeout: 15000 });
log('approve section visible; via =', (await p.locator('#c-via').innerText().catch(() => '?')).trim());
await p.click('#c-approve-btn');
log('clicked Approve & create admin');

// create the admin account
await p.waitForSelector('#c-signup', { state: 'visible', timeout: 15000 });
await p.fill('#c-email', EMAIL);
await p.fill('#c-password', PASSWORD);
await p.click('#c-signup-btn');
log('signed up');

// enroll the authenticator: the secret is ON the face (type-the-key) — enter the code
await p.waitForSelector('#c-totp', { state: 'visible', timeout: 15000 });
await p.click('#c-otp-copy').catch(() => {});   // any face-side reveal first
const secret = (await p.locator('#c-secret').textContent()).trim();
if (!secret) throw new Error('the face showed no TOTP secret');
log('totp secret shown on the face:', secret.slice(0, 4) + '…');
await p.fill('#c-code', totp(secret));
await p.click('#c-totp-btn');

// done: the recovery codes, shown once — on failure, show what the face said
try {
  await p.waitForSelector('#c-codes', { state: 'visible', timeout: 15000 });
} catch {
  const err = await p.locator('#c-totp-err').innerText().catch(() => '(no err text)');
  const body = (await p.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 220);
  console.log('[drive] TOTP STEP DID NOT COMPLETE — face err:', err, '| body:', body);
  await p.screenshot({ path: process.env.CLAIM_STATE + '/totp-stuck-360.png', fullPage: true });
  throw new Error('totp step failed: ' + err);
}
const codes = await p.locator('#c-codes').innerText();
log('CLAIM COMPLETED — recovery codes shown once:', codes.replace(/\s+/g, ' ').slice(0, 60) + '…');
await p.screenshot({ path: process.env.CLAIM_STATE + '/claim-completed-360.png', fullPage: true });

const cookies = {};
for (const c of await ctx.cookies()) if (c.name.startsWith('bifrost_')) cookies[c.name] = c.value;
writeFileSync(process.env.CLAIM_STATE + '/claim-drive.json',
  JSON.stringify({ url: URL, email: EMAIL, password: PASSWORD, totp_secret: secret, cookies }, null, 1));
await b.close();
console.log('DRIVE OK');
