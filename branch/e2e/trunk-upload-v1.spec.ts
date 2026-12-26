import { execFileSync } from 'child_process';
import { createHash, createHmac, randomBytes } from 'crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { type Page, chromium, devices, expect, test } from '@playwright/test';
import { rootsLanding } from './home';

/**
 * A BIG FILE FROM THE PHONE, over the v1 trunk — run by `sim/trunk-rtc-v1-e2e.sh --scenario upload`
 * (owner 12-26: "I have a 60mb file want to upload to session, takes forever and I don't see how far
 * it's at"; live 11:53-11:57Z: 45 of 59 MB in 3 min 45 s). The phone is a real Chromium in its own
 * network namespace, paired by QR; its only road is tcp <vps>:443, with the rig's netem distance.
 *
 *  F0 the phone is paired and rides the pinned channel
 *  F1 the file picked in the composer reaches the brain whole (its sha256), at PW_UPLOAD_MIN_KBS or more
 *  F2 while it uploads the chip says how far it is: MB done of MB, a percentage that only grows; then done
 *  F3 the app stays usable meanwhile: a small request answers in ≤ PW_SMALL_MS (p95), over the pinned channel
 *  F4 the VPS never saw a byte of it: no upload request, none of the file's marks (docs/own-trunk.md)
 */
const AP = process.env.PW_AP_URL || '';
const AP_IP = process.env.PW_AP_IP || '';
const STATE = process.env.PW_STATE || '';
const HOME = process.env.PW_HOME || '';
const PHONE_CHROME = process.env.PW_PHONE_CHROME || '';
const EYE = process.env.PW_EYE || '';
const HOST = new URL(AP || 'https://x.invalid').hostname;
const MB = Number(process.env.PW_UPLOAD_MB || 60);
const MIN_KBS = Number(process.env.PW_UPLOAD_MIN_KBS || 1000);
const SMALL_MS = Number(process.env.PW_SMALL_MS || 1500);

test.skip(!AP || !STATE || !PHONE_CHROME, 'run by sim/trunk-rtc-v1-e2e.sh --scenario upload');

const line = (n: string, ok: boolean, what: string, detail = '') =>
  appendFileSync(
    join(STATE, 'steps.tsv'),
    `${n}\t${ok ? 'PASS' : 'FAIL'}\t${what}\t${detail
      .replace(/\x1b\[[0-9;]*m/g, '')
      .replace(/\s+/g, ' ')
      .slice(0, 600)}\n`
  );
async function step(n: string, what: string, fn: () => Promise<string>) {
  try {
    line(n, true, what, await test.step(`${n} ${what}`, fn));
  } catch (e) {
    line(n, false, what, String(e instanceof Error ? e.message : e));
  }
}

/** the admin's second factor (claim-admin.py's JSON) */
function totp(secret: string, at: number): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secret.replace(/[\s=]/g, '').toUpperCase())
    bits += A.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(at));
  const mac = createHmac('sha1', key).update(msg).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** what the VPS could read (it holds the trunk's TLS key), as one text per connection */
function eyeText(from: number): string {
  if (!existsSync(EYE)) return '';
  const by = new Map<number, Buffer[]>();
  for (const l of readFileSync(EYE, 'utf8').split('\n')) {
    if (!l) continue;
    const r = JSON.parse(l) as { t: number; conn: number; who: string; dir: string; b64: string };
    if (r.t < from || r.who !== 'phone' || r.dir !== 'c2s') continue;
    by.set(r.conn, [...(by.get(r.conn) || []), Buffer.from(r.b64, 'base64')]);
  }
  return [...by.values()].map((b) => Buffer.concat(b).toString('latin1')).join('\n');
}

async function pairByQr(phone: Page) {
  const admin = JSON.parse(readFileSync(process.env.PW_ADMIN || '', 'utf8')) as {
    cookies: { bifrost_device: string };
    totp_secret: string;
    last_step?: number;
  };
  const deskBrowser = await chromium.launch({
    args: [`--host-resolver-rules=MAP ${HOST} ${AP_IP}`, '--ignore-certificate-errors'],
  });
  try {
    const desk = await deskBrowser.newContext({
      viewport: { width: 1280, height: 900 },
      ignoreHTTPSErrors: true,
    });
    await desk.addCookies([
      {
        name: 'bifrost_device',
        value: admin.cookies.bifrost_device,
        domain: HOST,
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    const box = await desk.newPage();
    await box.goto(`${AP}/devices`);
    // the trunk takes a TOTP step once: the one after the claim's
    const now = () => Math.floor(Date.now() / 30_000);
    const at = Math.max(now() - 1, (admin.last_step ?? 0) + 1);
    while (at > now() + 1) await box.waitForTimeout(500);
    const status = await box.evaluate(
      async (code) =>
        (
          await fetch('/t/auth/step-up', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ totp: code }),
          })
        ).status,
      totp(admin.totp_secret, at)
    );
    expect(status, 'the admin step-up').toBe(200);
    await box.goto(`${AP}/pair`);
    const qr = box.locator('#p-qr-img');
    await expect(qr.locator('svg')).toBeVisible({ timeout: 20_000 });
    const png = join(STATE, 'pair-qr.png');
    writeFileSync(png, await qr.screenshot());
    await phone.goto(execFileSync('zbarimg', ['--raw', '-q', png]).toString().trim());
    await phone.waitForURL(rootsLanding(AP), { timeout: 30_000 });
  } finally {
    await deskBrowser.close();
  }
}

test('a big file from the phone: fast, visible, once, and never in the VPS’s sight', async () => {
  test.setTimeout(12 * 60_000);
  writeFileSync(join(STATE, 'steps.tsv'), '');
  // bytes no compression helps, with a mark in every 4 KB the VPS's eye can be searched for
  const MARK = `up-mark-${randomBytes(6).toString('hex')}`;
  const bytes = randomBytes(MB * 1_000_000);
  for (let o = 0; o + 64 < bytes.length; o += 4096) bytes.write(MARK, o, 'latin1');
  const want = createHash('sha256').update(bytes).digest('hex');
  const file = join(STATE, 'big.bin');
  writeFileSync(file, bytes);

  const browser = await chromium.launch({
    executablePath: PHONE_CHROME,
    args: [`--host-resolver-rules=MAP ${HOST} ${AP_IP}`, '--ignore-certificate-errors'],
  });
  const ctx = await browser.newContext({
    ...devices['Pixel 7'],
    ignoreHTTPSErrors: true,
    storageState: {
      cookies: [],
      origins: [
        {
          origin: AP,
          localStorage: [
            { name: 'bifrost-door', value: 'v2' },
            { name: 'bifrost-first-turn', value: '1' },
            { name: 'oz-mode', value: 'text' },
          ],
        },
      ],
    },
  });
  const phone = await ctx.newPage();
  try {
    let ready = false;
    await step('F0', 'the phone is paired by QR and rides the pinned channel', async () => {
      await pairByQr(phone);
      await phone.goto(`${AP}/session/main`);
      await expect
        .poll(
          () =>
            phone.evaluate(async () => {
              const r = await fetch('/api/build', { cache: 'no-store' });
              return `${r.status} ${r.headers.get('x-bifrost-via')}`;
            }),
          { timeout: 40_000 }
        )
        .toBe('200 pinned');
      await phone.waitForTimeout(1_500);
      ready = true;
      return '';
    });
    expect(ready, 'the phone is paired and pinned').toBe(true);

    const from = Date.now();
    const chip = phone.getByTestId('attachment');
    // a small request every second meanwhile: is the app still usable?
    const small = phone.evaluate(async () => {
      const w = window as unknown as { __stopSmall?: boolean };
      const out: { ms: number; via: string }[] = [];
      while (!w.__stopSmall) {
        const t = performance.now();
        const r = await fetch('/api/build', { cache: 'no-store' });
        await r.text();
        out.push({ ms: performance.now() - t, via: r.headers.get('x-bifrost-via') || 'edge' });
        await new Promise((ok) => setTimeout(ok, 1000));
      }
      return out;
    });
    const seen: { t: number; text: string; pct: number }[] = [];
    await phone.locator('input[type="file"]').first().setInputFiles(file);
    const t0 = Date.now();
    let secs = 0;
    let shot = false;
    let state = '';
    while (Date.now() - t0 < 8 * 60_000) {
      const now = await chip
        .first()
        .evaluate((el) => ({
          state: el.getAttribute('data-state'),
          text: (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
          pct: Number(
            el.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') ?? -1
          ),
        }))
        .catch(() => null);
      if (now) {
        state = String(now.state);
        if (now.text !== seen.at(-1)?.text)
          seen.push({ t: Date.now() - t0, text: now.text, pct: now.pct });
        if (!shot && now.pct >= 30) {
          shot = true;
          await phone.screenshot({ path: join(STATE, 'uploading.png') });
        }
        if (state === 'ready' || state === 'failed') break;
      }
      await phone.waitForTimeout(150);
    }
    secs = (Date.now() - t0) / 1000;
    await phone.screenshot({ path: join(STATE, 'uploaded.png') });
    const asks = await phone
      .evaluate(() => {
        (window as unknown as { __stopSmall?: boolean }).__stopSmall = true;
      })
      .then(() => small);
    const kbs = (MB * 1000) / secs;

    await step(
      'F1',
      `${MB} MB from the composer to the brain, whole, at ${MIN_KBS} KB/s or more`,
      async () => {
        expect(state).toBe('ready');
        const got = await fetch(`${HOME}/file/${want}`);
        expect(got.status, 'the brain has the file by its hash').toBe(200);
        const h = createHash('sha256')
          .update(Buffer.from(await got.arrayBuffer()))
          .digest('hex');
        expect(h).toBe(want);
        expect(kbs, `${secs.toFixed(1)} s = ${Math.round(kbs)} KB/s`).toBeGreaterThan(MIN_KBS);
        return `${secs.toFixed(1)} s = ${Math.round(kbs)} KB/s`;
      }
    );
    await step(
      'F2',
      'the chip says how far it is: MB of MB and a percentage that only grows, then done',
      async () => {
        const steps = seen.filter((s) => s.pct >= 0);
        const some = `${seen.length} texts: ${[0, 0.3, 0.6, 0.99].map((f) => JSON.stringify(seen[Math.floor(f * seen.length)]?.text)).join(' → ')}`;
        expect(steps.length, some).toBeGreaterThan(8);
        expect(
          steps.every((s) => /\d+(\.\d)? ?\/ ?\d+(\.\d)? MB/.test(s.text) && /\d+ ?%/.test(s.text)),
          some
        ).toBe(true);
        expect(
          steps.every((s, i) => !i || s.pct >= steps[i - 1].pct),
          'never backwards'
        ).toBe(true);
        return some;
      }
    );
    await step(
      'F3',
      `a small request meanwhile: p95 ≤ ${SMALL_MS} ms, all over the pinned channel`,
      async () => {
        const ms = asks.map((a) => a.ms).sort((a, b) => a - b);
        const p = (q: number) =>
          Math.round(ms[Math.min(ms.length - 1, Math.floor(q * ms.length))] ?? -1);
        const off = asks.filter((a) => a.via !== 'pinned').length;
        const what = `${asks.length} asks: p50 ${p(0.5)} ms, p95 ${p(0.95)} ms, max ${p(1)} ms, ${off} not over the pinned channel`;
        expect(asks.length, what).toBeGreaterThan(3);
        expect(p(0.95), what).toBeLessThanOrEqual(SMALL_MS);
        expect(off, what).toBe(0);
        return what;
      }
    );
    await step(
      'F4',
      'the VPS saw no byte of the file: no upload request, none of its marks',
      async () => {
        const text = eyeText(from);
        const puts = (text.match(/(PUT|POST|GET) \/api\/file\/upload/g) || []).length;
        const marks = text.split(MARK).length - 1;
        const what = `${puts} upload requests and ~${Math.round((marks * 4096) / 1e6)} MB of the file in the VPS's sight`;
        expect(`${puts} ${marks}`, what).toBe('0 0');
        return what;
      }
    );
  } finally {
    await browser.close();
  }
  const rows = readFileSync(join(STATE, 'steps.tsv'), 'utf8');
  expect(rows, rows).not.toContain('\tFAIL\t');
});
