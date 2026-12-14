import { type ChildProcess, execFileSync, spawn } from 'child_process';
import { createHmac } from 'crypto';
import { mkdirSync, openSync, writeFileSync } from 'fs';
import { join } from 'path';
import { type BrowserContext, type Page, devices, expect, test } from '@playwright/test';

/**
 * The trunk page's device + computer cards at phone widths (owner report 12-09: on a fresh trunk the
 * rename input, "Save" and "Sign out" sat on top of each other). One own trunk (PW_TRUNK_BIN, TRUNK_TEST_FAST),
 * claimed (password + 2FA) — then /trunk is opened with the real page, CSS and
 * script; only the two lists it reads (/t/devices, /t/roots) are widened with long-named devices and
 * computers (member view and admin view), and a computer's rename is opened.
 *
 * `body { overflow-x: hidden }` hides an overflow, so each card is measured box by box: no two controls
 * (inputs, buttons, the name and its role line) overlap, and none leaves its card or the screen.
 *
 *   PW_TRUNK_BIN=trunk/target/release/trunk npx playwright test -c playwright.trunk-card.config.ts
 *   (PW_TRUNK_CARD_SHOTS=dir: where the 360 px screenshots go; PW_TRUNK_CARD_PORT: the trunk's port)
 */
const BIN = process.env.PW_TRUNK_BIN || '';
const PORT = Number(process.env.PW_TRUNK_CARD_PORT || 18930);
const URL_ = `http://localhost:${PORT}`;
const SHOTS =
  process.env.PW_TRUNK_CARD_SHOTS || join(process.env.HOME || '.', '.cache', 'trunk-card', 'shots');
const WIDTHS = [320, 360, 412, 600, 800];

test.skip(!BIN, 'needs PW_TRUNK_BIN (a built trunk)');

// 40 characters = the inputs' maxLength; W is the widest glyph, the unbroken one is the worst case
const LONG = 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW';
const LONG_WORDS = "Grandma's very long Samsung Galaxy S24 U";

function widen(
  devs: { self_id: string; role: string; devices: Array<Record<string, unknown>> },
  role: 'admin' | 'member'
) {
  const now = Date.now();
  const self = devs.devices.find((d) => d.id === devs.self_id)!;
  const extra = (id: string, name: string, r: string) => ({
    ...self,
    id,
    name,
    role: r,
    created_via: 'qr',
    last_seen: now - 3_600_000,
    door: 'ljoolq.example.org',
  });
  return {
    ...devs,
    role,
    devices: [
      { ...self, role, name: LONG_WORDS },
      extra('dev_card_a', LONG, 'admin'),
      extra('dev_card_b', 'Pixel 7', 'member'),
      extra('dev_card_c', LONG_WORDS, 'member'),
    ],
  };
}

function roots() {
  const now = Date.now();
  const base = {
    os: 'linux',
    arch: 'x86_64',
    version: '1.1.9',
    wg_addr: '10.77.0.2',
    has_app: true,
    has_voice: false,
    enrolled_at: now - 86_400_000,
    revoked_at: null,
    revoked_why: null,
  };
  return [
    {
      ...base,
      id: 'rt_card_a',
      name: LONG,
      hostname: 'omarchy-workstation-long-hostname',
      online: true,
      last_seen: now,
      door: true,
    },
    {
      ...base,
      id: 'rt_card_b',
      name: LONG_WORDS,
      hostname: LONG_WORDS,
      online: false,
      last_seen: now - 7_200_000,
    },
    { ...base, id: 'rt_card_c', name: 'raspi1', hostname: 'raspi1', online: true, last_seen: now },
  ];
}

function totpNow(secretB32: string): string {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let val = 0;
  const key: number[] = [];
  for (const ch of secretB32.replace(/[\s=-]+/g, '').toUpperCase()) {
    const i = alpha.indexOf(ch);
    if (i < 0) continue;
    val = (val << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key.push((val >> bits) & 0xff);
    }
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac('sha1', Buffer.from(key)).update(buf).digest();
  const off = mac[19] & 0x0f;
  return String((mac.readUInt32BE(off) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function measure(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const bad: string[] = [];
    let rows = 0;
    let controls = 0;
    const label = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ').join('.') : ''}("${el instanceof HTMLInputElement ? el.value : el.textContent?.trim()}")`.slice(
        0,
        80
      );
    for (const row of document.querySelectorAll('.dev-row')) {
      const rr = row.getBoundingClientRect();
      if (!rr.width) continue;
      rows++;
      const els = Array.from(row.querySelectorAll('input, button, .head .n, .head .role')).filter(
        (el) => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.height > 0;
        }
      );
      controls += els.length;
      if (rr.right > vw + 0.5 || rr.left < -0.5)
        bad.push(
          `card ${row.getAttribute('data-id')} leaves the screen (${Math.round(rr.left)}..${Math.round(rr.right)} of ${vw})`
        );
      for (let i = 0; i < els.length; i++) {
        const a = els[i].getBoundingClientRect();
        if (a.right > rr.right + 0.5 || a.left < rr.left - 0.5)
          bad.push(
            `${label(els[i])} leaves card ${row.getAttribute('data-id')} (${Math.round(a.left)}..${Math.round(a.right)} vs ${Math.round(rr.left)}..${Math.round(rr.right)})`
          );
        // a box inside its own scroll (an input's text) is fine; a box wider than its element is not
        if (els[i].scrollWidth > els[i].clientWidth + 1 && els[i].tagName !== 'INPUT')
          bad.push(
            `${label(els[i])} clips its text (${els[i].scrollWidth} > ${els[i].clientWidth})`
          );
        for (let j = i + 1; j < els.length; j++) {
          if (els[j].contains(els[i]) || els[i].contains(els[j])) continue;
          const b = els[j].getBoundingClientRect();
          const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ox > 0.5 && oy > 0.5)
            bad.push(
              `${label(els[i])} ↔ ${label(els[j])} overlap ${Math.round(ox)}x${Math.round(oy)} in ${row.getAttribute('data-id')}`
            );
        }
      }
    }
    return { rows, controls, bad, sw: document.documentElement.scrollWidth, vw };
  });
}

let trunk: ChildProcess | undefined;

test.afterAll(() => {
  if (trunk?.pid && trunk.exitCode === null) process.kill(trunk.pid, 'SIGTERM');
});

test('device + computer cards: no overlap, no overflow at 320–800 px (member and admin)', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const dir = join(process.env.HOME || '.', '.cache', 'trunk-card', `t-${process.pid}`);
  mkdirSync(join(dir, 'cred'), { recursive: true, mode: 0o700 });
  const sock = join(dir, 'ctl.sock');
  execFileSync(BIN, ['trunk-kek', join(dir, 'cred', 'trunk-kek')]);
  writeFileSync(
    join(dir, 'trunk.toml'),
    [
      `public_url = "${URL_}"`,
      `listen_http = "127.0.0.1:${PORT}"`,
      `listen_ice = "127.0.0.1:${PORT + 1}"`,
      'trusted_proxies = []',
      `db = "${dir}/trunk.db"`,
      `state_dir = "${dir}"`,
      `cred_dir = "${dir}/cred"`,
      `ctl_socket = "${sock}"`,
      'rp_id = "localhost"',
      `origins = ["${URL_}"]`,
      'ice_owner_from = ["127.0.0.1/32"]',
      '',
    ].join('\n'),
    { mode: 0o600 }
  );
  trunk = spawn(BIN, ['trunk', '-c', join(dir, 'trunk.toml')], {
    env: { ...process.env, TRUNK_TEST_FAST: '1' },
    stdio: ['ignore', openSync(join(dir, 'trunk.log'), 'a'), openSync(join(dir, 'trunk.log'), 'a')],
  });
  await expect
    .poll(async () => (await request.get(`${URL_}/t/state`).catch(() => null))?.ok() ?? false, {
      timeout: 30_000,
    })
    .toBe(true);

  // claim it: the owner's phone is the trunk's admin device
  const { code } = JSON.parse(
    execFileSync(BIN, ['trunk-ctl', '--sock', sock, 'claim-code', '--json'], { encoding: 'utf8' })
  ) as { code: string };
  const begin = await request.post(`${URL_}/t/claim/begin`, {
    headers: { origin: URL_ },
    data: { code },
  });
  expect(begin.status()).toBe(200);
  const claimUrl = ((await begin.json()) as { url: string }).url;
  const ctx: BrowserContext = await browser.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 2,
    serviceWorkers: 'block',
    baseURL: URL_,
  });
  const page = await ctx.newPage();
  await page.goto(claimUrl);
  await page.waitForFunction(
    () =>
      ['c-approve', 'c-signup'].some((i) => {
        const e = document.getElementById(i);
        return !!e && !e.hidden;
      }),
    undefined,
    { timeout: 15_000 }
  );
  if (await page.locator('#c-approve-btn').isVisible())
    await page.locator('#c-approve-btn').click();
  await expect(page.locator('#c-email')).toBeVisible({ timeout: 15_000 });
  await page.locator('#c-email').fill('owner@card.test');
  await page.locator('#c-password').fill('correct-horse-battery-staple-99');
  await page.locator('#c-signup-btn').click();
  await expect(page.locator('#c-totp')).toBeVisible({ timeout: 15_000 });
  const secret = ((await page.locator('#c-secret').textContent()) || '').trim();
  await page.locator('#c-code').fill(totpNow(secret));
  await page.locator('#c-totp-btn').click();
  await expect(page.locator('#c-codes')).toBeVisible({ timeout: 15_000 });

  mkdirSync(SHOTS, { recursive: true });
  const report: string[] = [];
  for (const role of ['member', 'admin'] as const) {
    await page.unroute('**/t/devices');
    await page.unroute('**/t/roots');
    await page.route('**/t/devices', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      await route.fulfill({ response: res, json: widen(await res.json(), role) });
    });
    await page.route('**/t/roots', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: roots() }) : route.continue()
    );
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 780 });
      await page.goto('/trunk');
      await expect(page.locator('#d-list .dev-row')).toHaveCount(4, { timeout: 15_000 });
      await expect(page.locator('#d-roots-list .dev-row')).toHaveCount(3);
      if (role === 'admin') {
        await expect(page.locator('#d-list .dev-row button', { hasText: 'Remove' })).toHaveCount(4);
        // a computer's rename: tap the long name → input + Save + Cancel beside its Remove
        await page.locator('.root-row[data-id="rt_card_a"] .link-name').click();
        await expect(
          page.locator('.root-row[data-id="rt_card_a"] .head .rename input')
        ).toBeVisible();
      } else {
        await expect(page.locator('#d-list .dev-row button', { hasText: 'Sign out' })).toHaveCount(
          1
        );
        await expect(page.locator('#d-list .dev-row button', { hasText: 'Remove' })).toHaveCount(0);
      }
      await page.waitForTimeout(150);
      const m = await measure(page);
      report.push(
        `${role} ${w}px: ${m.rows} cards, ${m.controls} boxes, ${m.bad.length} problems, scrollWidth ${m.sw}/${m.vw}`
      );
      expect.soft(m.bad, `${role} at ${w}px`).toEqual([]);
      expect.soft(m.sw, `${role} at ${w}px: no horizontal scroll`).toBeLessThanOrEqual(m.vw);
      if (w === 360) {
        await page.locator('#d-list').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(SHOTS, `trunk-device-card-opus-${role}-360.png`),
          fullPage: true,
        });
      }
    }
  }
  console.log(report.join('\n'));
  await ctx.close();
});
