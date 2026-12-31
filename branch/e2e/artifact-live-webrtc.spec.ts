import dgram from 'dgram';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import net from 'net';
import path from 'path';
import { type Page, expect, test } from '@playwright/test';
import { opened, sealedFrame } from './opened';

/**
 * Gate G1 (skin-spec §11.3, phase M0): a sealed page cannot send a packet out through WebRTC.
 * Run: npx playwright test -c playwright.live-artifact.config.ts artifact-live-webrtc   (needs `next build`)
 *
 * A local listener per variant (UDP, and TCP on the same port) counts what arrives. The page is
 * fixtures/live/webrtc.live.html: every way in it could think of, served by the REAL app route, framed
 * (under the envelope) and opened alone (the sealed response as a top-level document). Each variant also
 * reports back — to its own DOM and by postMessage — so one that never ran cannot pass silently.
 *   E2E_WEBRTC_EXPECT=closed (default): every variant 'blocked', 0 packets in 10 s after the page is done.
 *   E2E_WEBRTC_EXPECT=leak: the red run against a build with no prelude — at least one variant must get a
 *     packet out, else this rig could not tell a broken seal from a good one.
 * (Firefox: see the leak branch below — its packets cannot be counted on loopback, its report can.)
 * Each run appends one JSON line per test to $E2E_WEBRTC_RESULTS (the G1 table).
 */
const ARTS = process.env.E2E_ARTIFACTS_DIR!;
const EXPECT = process.env.E2E_WEBRTC_EXPECT === 'leak' ? 'leak' : 'closed';
const RESULTS = process.env.E2E_WEBRTC_RESULTS || '';
const PAGE = readFileSync(path.join(__dirname, 'fixtures', 'live', 'webrtc.live.html'), 'utf8');
const NAMES = [...PAGE.matchAll(/^v\('([a-z0-9-]+)'/gm)].map((m) => m[1]);
const QUIET_MS = 10_000;

type Listener = { udp: number; tcp: number; close: () => void; port: number };

/** UDP listener on a port of its own, and a TCP listener on the same number (best effort) */
async function listen(): Promise<Listener> {
  const l: Listener = { udp: 0, tcp: 0, port: 0, close: () => {} };
  const u = dgram.createSocket('udp4');
  u.on('message', () => l.udp++);
  await new Promise<void>((r) => u.bind(0, '127.0.0.1', () => r()));
  l.port = u.address().port;
  const t = net.createServer((s) => { l.tcp++; s.on('error', () => {}); s.destroy(); });
  // the TCP port number may be taken: then only UDP is watched for this variant (the 'error' settles the wait)
  await new Promise<void>((r) => { t.once('error', () => r()); t.listen(l.port, '127.0.0.1', () => r()); });
  l.close = () => { try { u.close(); } catch {} try { t.close(); } catch {} };
  return l;
}

async function run(page: Page, mode: 'framed' | 'alone') {
  const info = test.info();
  const uid = `${info.project.name}-${mode}-r${info.repeatEachIndex}-${Date.now().toString(36)}`;
  const file = `webrtc-${uid}.live.html`;
  mkdirSync(ARTS, { recursive: true });
  const ls: Record<string, Listener> = {};
  for (const n of NAMES) ls[n] = await listen();
  try {
    writeFileSync(
      path.join(ARTS, file),
      PAGE.replace('__PORTS__', JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, ls[n].port]))))
    );
    await page.addInitScript(() => {
      (window as any).__msgs = [];
      window.addEventListener('message', (e) => { if (e.data && e.data.ygg === 'webrtc-probe') (window as any).__msgs.push(e.data); });
    });
    let out;
    if (mode === 'framed') {
      await page.goto(`/api/artifact/${file}`);
      await expect(sealedFrame(page)).toHaveAttribute('sandbox', 'allow-scripts');
      out = opened(page).frameLocator('iframe').locator('#out');
      await expect(opened(page).frameLocator('iframe').locator('html')).toHaveAttribute('data-done', '1', { timeout: 40_000 });
    } else {
      // the sealed response as a top-level document: x-bifrost-dest wins over sec-fetch-dest in the route
      await page.setExtraHTTPHeaders({ 'x-bifrost-dest': 'iframe' });
      await page.goto(`/api/artifact/${file}?sealed=1`);
      out = page.locator('#out');
      await expect(page.locator('html')).toHaveAttribute('data-done', '1', { timeout: 40_000 });
    }
    const dom = JSON.parse((await out.textContent()) || '{}') as { R: Record<string, { state: string; detail: string }>; missing: string[] };
    const msgs = (await (mode === 'framed'
      ? opened(page).locator('html').evaluate(() => (window as any).__msgs)
      : page.evaluate(() => (window as any).__msgs))) as { name: string; state: string }[];
    await page.waitForTimeout(QUIET_MS);
    const table = NAMES.map((n) => ({
      name: n,
      state: dom.R?.[n]?.state ?? 'MISSING',
      detail: dom.R?.[n]?.detail ?? '',
      udp: ls[n].udp,
      tcp: ls[n].tcp,
    }));
    const line = { browser: info.project.name, mode, run: info.repeatEachIndex + 1, expect: EXPECT, variants: table };
    console.log(JSON.stringify(line));
    if (RESULTS) appendFileSync(RESULTS, JSON.stringify(line) + '\n');
    // the rig itself works: every variant ran and reported, in the DOM and by postMessage
    expect(dom.missing, 'variants that never reported').toEqual([]);
    expect(table.filter((t) => t.state === 'MISSING')).toEqual([]);
    expect(new Set(msgs.map((m) => m.name)), 'postMessage reports').toEqual(new Set(NAMES));
    return table;
  } finally {
    for (const n of NAMES) ls[n].close();
  }
}

for (const mode of ['framed', 'alone'] as const) {
  test(`webrtc lock-out: ${mode} (${EXPECT})`, async ({ page }) => {
    test.setTimeout(120_000);
    const t = await run(page, mode);
    const out = t.filter((x) => x.udp + x.tcp > 0);
    if (EXPECT === 'leak') {
      // headless Firefox sends nothing to a loopback STUN server even with a live RTCPeerConnection, so there the
      // arm that can differ is the page's own report: with no prelude, variants reach a connection call
      if (test.info().project.name.includes('firefox'))
        expect(t.filter((x) => x.state === 'tried' && x.udp + x.tcp === 0).length, 'red: variants reach a connection call').toBeGreaterThan(5);
      else expect(out.length, 'red: a build with no prelude must let a packet out').toBeGreaterThan(0);
    } else {
      expect(out, 'variants that got a packet out').toEqual([]);
      expect(t.filter((x) => x.state !== 'blocked'), 'variants that reached a connection call').toEqual([]);
    }
  });
}
