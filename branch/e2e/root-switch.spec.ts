import { type Page, expect, test } from '@playwright/test';
import {
  type Agent,
  HOME,
  type Home,
  PROXY,
  standInHome,
  switchAgent,
} from './fixtures/root-switch-rig';
import { privateLiveKit, serveApp, touchTap } from './fixtures/visibility-rig';

/**
 * SWITCH ROOTS BY VOICE — the phone (build B3; spec root-switch-spec.md rev 4 S1–S6, plan
 * PLAN-root-switch.md "The phone's flow"). The built app, a stand-in home brain (home + thor, hub,
 * loki-off MAIN proxies, C3 scripted per session), a private LiveKit and a stand-in voice agent per
 * room that sends C1 the way the real one will and records C2. Phone size, no service worker.
 *   RS-1  switch → the URL moves, NO reload, hands-free still on, a new room, the line asked at once
 *         and said once (mood tag never spoken), old replies not read, C2 then:"send" after it
 *   RS-2  C3 slow (3 s) → nothing said before it, then its own line — no fallback first
 *   RS-3  C3 refused by an older root (502 root_status:404) → the fallback at once
 *   RS-4  already there → "You're already with Thor.", no jump, no C3
 *   RS-5  a root that is off → the notice, no jump, hands-free goes on
 *   RS-6  switch_dropped → the notice + C2 then:"switch" back home
 *   RS-7  root → root: home's page never shows in between
 *   RS-8  the roots bar (front page) → the root's page opens, hands-free carried
 *   RS-9  back to main: home's line with the waiting count; the waiting replies are not read until
 *         "catch up"
 *   RS-10 the root is mid-job on arrival (S2a): its line first; "working…" stays; its answer is said
 *         when it lands
 *   RS-11 the reconnect is slow: a line that lands at 1.7 s (before the room) is said at once
 *   RS-12 held mic, keyboard mode (B1: C1 after commit_turn "ok"): an off root → the notice and the
 *         held turn's "working…" undone at once; thor → the jump, the line said, no C2
 *   RS-13 C3 says the root is dead (502 without root_status — home's flag lagged): back to MAIN's
 *         page, "Thor isn't answering — you're still on omarchy." said there, hands-free on
 *   RS-14 the same from the roots bar: back to the home screen, the notice said there
 *   RS-15 a HUNG root (B4 step 11): C3 → home's 504 at ~3.05 s, its transcript poll hangs → back to
 *         MAIN and only the notice, within ~3.5 s of C1 (never held behind the poll, no fallback)
 *   RS-16 no answer at all → the phone's fallback at 4.0 s
 *   RS-17 a live root whose transcript poll hangs: its line is said at once, not behind the poll
 * C5 (phone_mode): every fresh room's agent hears the mode (RS-1, RS-8: free; RS-12: text).
 * Needs SV_LK_* (sim/acceptance/root-switch-app-e2e.sh starts the private LiveKit); else skipped.
 */
const LK = privateLiveKit();
test.skip(
  !LK,
  'needs the private LiveKit (SV_LK_URL/KEY/SECRET — sim/acceptance/root-switch-app-e2e.sh)'
);
test.describe.configure({ mode: 'default' });
test.use({
  viewport: { width: 360, height: 780 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  serviceWorkers: 'block',
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

let home: Home;
let app: Awaited<ReturnType<typeof serveApp>>;
const agents: Record<string, Agent> = {};
const THOR_LINE = '[calm] Thor here — two jobs running, both quiet. Want a summary?';
const HUB_LINE = '[curious] Hub here — mirror in sync, Mac awake. Back to the build?';
const HOME_LINE = '[happy] Omarchy again — two replies waiting. Do you want to catch up?';
const sw = (root: string, heard: string, o: Record<string, unknown> = {}) => ({
  cmd: 'switch',
  root,
  home: false,
  reachable: true,
  heard,
  lang: 'en',
  ...o,
});

test.beforeAll(async ({ browser }) => {
  home = await standInHome();
  app = await serveApp(home.url, LK!.appEnv);
  for (const room of ['main', 'main-thor', 'main-hub', 'main-loki'])
    agents[room] = await switchAgent(browser, LK!, room);
});
test.afterAll(async () => {
  for (const a of Object.values(agents)) await a.close();
  app?.close();
  home?.close();
});
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  const d = await page
    .evaluate(() =>
      (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { kind: string; msg: string }[]).map(
        (e) => `${e.kind} ${e.msg}`
      )
    )
    .catch(() => [] as string[]);
  console.log(`--- diag of the failed ${info.title}\n${d.slice(-60).join('\n')}`);
});
test.beforeEach(() => {
  for (const k of Object.keys(home.lines)) delete home.lines[k];
  for (const k of Object.keys(home.hang)) delete home.hang[k];
  home.asked.length = 0;
});

/** `root`: who says it (left out = home) */
type Said = { text: string; at: number; root?: string };
/** every TTS request the deck makes (its text, when), answered with 0.4 s of silence */
async function recordSpeech(page: Page) {
  const said: Said[] = [];
  await page.route('**/api/tts/stream', async (route) => {
    let text = '?';
    let root: string | undefined;
    try {
      const b = JSON.parse(route.request().postData() || '{}');
      text = String(b.text || '');
      root = b.root;
    } catch {
      /* recorded as ? */
    }
    said.push({ text, at: Date.now(), root });
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '24000' },
      body: Buffer.alloc(24_000 * 2 * 0.4),
    });
  });
  return said;
}

/** a phone that talks already (first turn done), keyboard by default, `heard` marks preset */
async function phone(page: Page, heard: Record<string, number> = {}) {
  await page.addInitScript(
    ({ heard }) => {
      // init scripts run on every DOCUMENT: a reload would bump this — a client-side jump does not
      // Chromium's fake mic beeps all the time: to the quiet gate that is him talking on (it would wait its 15 s cap)
      (window as unknown as { __ozQuietIgnoreMic?: boolean }).__ozQuietIgnoreMic = true;
      const w = window as unknown as { __docs?: number };
      w.__docs = Number(sessionStorage.getItem('rs-docs') || 0) + 1;
      sessionStorage.setItem('rs-docs', String(w.__docs));
      if (sessionStorage.getItem('rs-init')) return;
      sessionStorage.setItem('rs-init', '1');
      localStorage.setItem('bifrost-first-turn', '1');
      localStorage.setItem('bifrost-door', '1'); // the door was walked: the front page shows the roots
      localStorage.setItem('oz-mode', 'text');
      localStorage.setItem('oz-heard', JSON.stringify(heard));
    },
    { heard }
  );
  return recordSpeech(page);
}

/** open a MAIN page, let its room settle, one tap: hands-free on, the mic published to its agent */
async function enterHandsFree(page: Page, path: string, sid: string, room: string) {
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}${path}`);
  const newest = home.msgs[sid].filter((m) => !m.info.meta?.switch_line).at(-1)!;
  await expect(page.locator(`[data-mid="${newest.info.id}"]`)).toBeVisible({ timeout: 20_000 });
  const mic = page.getByRole('button', { name: 'push to talk' });
  await token;
  await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
  await page.waitForTimeout(800);
  await touchTap(page, mic);
  await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => agents[room].phoneMic(), { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => ((window as unknown as { __rsMarker: string }).__rsMarker = 'kept'));
}

const marker = (page: Page) =>
  page.evaluate(() => ({
    marker: (window as unknown as { __rsMarker?: string }).__rsMarker,
    docs: (window as unknown as { __docs?: number }).__docs,
  }));

async function diag(page: Page, tag: string) {
  const d = await page
    .evaluate(() =>
      (JSON.parse(localStorage.getItem('oz-diag') || '[]') as { kind: string; msg: string }[])
        .filter((e) => e.kind === 'voice' || e.kind === 'roots')
        .map((e) => `${e.kind} ${e.msg}`)
    )
    .catch(() => [] as string[]);
  console.log(
    `--- ${tag}\n${d.filter((l) => /switch|expect_yes|room|hands-free|catch up|arrived/.test(l)).join('\n')}`
  );
}

const spoken = (said: Said[], part: string) => said.filter((s) => s.text.includes(part));

test('RS-1: switch to thor — the page moves without a reload, hands-free on, the line said once', async ({
  page,
}) => {
  home.lines[PROXY.thor] = { delay: 300, status: 200, line: THOR_LINE };
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const before = await marker(page);
  const t0 = Date.now();
  expect(await agents.main.command(sw('thor', 'switch to tour'))).toBe('ok');
  // S1c: what was heard and where it leads, under the dock
  await expect(page.getByTestId('switch-note')).toHaveText('“switch to tour” · thor', {
    timeout: 3_000,
  });
  await page.waitForURL(/\/session\/main-thor\?id=ses_rs0+thor$/, { timeout: 5_000 });
  const jumpMs = Date.now() - t0;
  // NO reload: the window and the document are the same
  expect(await marker(page)).toEqual(before);
  // C3 asked at once, of thor's MAIN proxy, with this device's watermark (never heard there: null)
  expect(home.asked).toHaveLength(1);
  expect(home.asked[0].sid).toBe(PROXY.thor);
  expect(home.asked[0].body).toEqual({
    heard_after: null,
    lang: 'en',
    from: 'omarchy',
    heard: 'switch to tour',
    budget_ms: 2300,
  });
  expect(home.asked[0].at - t0).toBeLessThan(1_000);
  // the line, spoken (the tag sets the tone, never said)
  await expect.poll(() => spoken(said, 'Want a summary').length, { timeout: 8_000 }).toBe(1);
  const line = spoken(said, 'Want a summary')[0];
  expect(line.text).not.toContain('[calm]');
  expect(line.root).toBe('thor'); // said by the root you arrive on, in its voice
  // hands-free carried: the strip, the mic published in thor's room; the old room left
  await expect(page.getByTestId('free-phase')).toBeVisible();
  await expect.poll(() => agents['main-thor'].phoneMic(), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => agents.main.phoneIn(), { timeout: 15_000 }).toBe(false);
  // the transcript: the line is spoken, never a chat bubble (owner 12-09 07:27: "said at the switch"
  // greetings flooded MAIN) — it stays in the record and only the full log shows it
  await expect(page.locator('[data-mid]').first()).toBeVisible({ timeout: 10_000 }); // thor's history is there
  await page.waitForTimeout(1_500);
  await expect(page.locator(`[data-mid="${home.asked[0].id}"]`)).toHaveCount(0);
  await expect(page.locator('[data-testid="switch-line"]')).toHaveCount(0);
  // C5: thor's agent knows hands-free is on (a fresh room)
  await expect
    .poll(
      async () => (await agents['main-thor'].calls('phone_mode')).map((c) => JSON.parse(c.payload)),
      {
        timeout: 10_000,
      }
    )
    .toContainEqual({ mode: 'free' });
  // after the line, a bare yes/no goes to thor's MAIN (C2)
  await expect
    .poll(
      async () => (await agents['main-thor'].calls('expect_yes')).map((c) => JSON.parse(c.payload)),
      { timeout: 10_000 }
    )
    .toContainEqual({ then: 'send', ttl_ms: 20_000 });
  // the line stays in the transcript and polls keep coming: it is never said again; thor's old
  // replies are counted, not read
  await page.waitForTimeout(6_000);
  expect(spoken(said, 'Want a summary')).toHaveLength(1);
  expect(spoken(said, 'thor answer')).toHaveLength(0);
  expect(await marker(page)).toEqual(before);
  console.log(
    `RS-1: jump ${jumpMs} ms, C3 asked +${home.asked[0].at - t0} ms, line said +${line.at - t0} ms`
  );
  await diag(page, 'RS-1');
});

test('RS-2: C3 slow (3 s, a slow hop) → nothing said before it, then its own line — no fallback first', async ({
  page,
}) => {
  home.lines[PROXY.hub] = { delay: 3_000, status: 200, line: HUB_LINE };
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const t0 = Date.now();
  expect(await agents.main.command(sw('hub', 'switch to hub'))).toBe('ok');
  await page.waitForURL(/\/session\/main-hub\?id=/, { timeout: 5_000 });
  await expect.poll(() => said.length, { timeout: 8_000 }).toBeGreaterThan(0);
  const first = said[0];
  const ms = first.at - t0;
  console.log(`RS-2: line said +${ms} ms: ${first.text}`);
  expect(first.text).toContain('Back to the build');
  expect(ms).toBeGreaterThanOrEqual(2_900);
  expect(ms).toBeLessThan(3_500);
  await page.waitForTimeout(3_000);
  expect(said.map((s) => s.text)).toHaveLength(1); // said once; the fallback never
  await diag(page, 'RS-2');
});

test('RS-3: C3 refused by an older root → the fallback, without waiting out the budget', async ({
  page,
}) => {
  // B2: an older root's 404 comes back from home as 502 {root_status: 404} — the root answered
  home.lines[PROXY.thor] = {
    delay: 20,
    status: 502,
    line: '',
    body: { error: 'root thor: 404 Not Found', root_status: 404 },
  };
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const t0 = Date.now();
  expect(await agents.main.command(sw('thor', 'switch to thor', { lang: 'fr' }))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 5_000 });
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 8_000 })
    .toEqual(['Thor ici. Quelque chose pour moi ?']);
  console.log(`RS-3: fallback said +${said[0].at - t0} ms (C3 502 root_status 404)`);
  expect(page.url()).toContain('/session/main-thor'); // an older root is alive: no way back
  await expect(page.getByTestId('free-phase')).toBeVisible();
  await diag(page, 'RS-3');
});

test('RS-4: already there → "You\'re already with Thor.", no jump, no line asked', async ({
  page,
}) => {
  const said = await phone(page);
  await enterHandsFree(page, `/session/main-thor?id=${PROXY.thor}`, PROXY.thor, 'main-thor');
  const url = page.url();
  expect(await agents['main-thor'].command(sw('thor', 'switch to thor'))).toBe('ok');
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 5_000 })
    .toEqual(["You're already with Thor."]);
  await expect(page.getByTestId('switch-note')).toHaveText(
    '“switch to thor” · thor · already here'
  );
  await page.waitForTimeout(1_500);
  expect(page.url()).toBe(url);
  expect(home.asked).toHaveLength(0);
  await expect(page.getByTestId('free-phase')).toBeVisible();
});

test('RS-5: a root that is off → the notice, no jump, hands-free goes on here', async ({
  page,
}) => {
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const url = page.url();
  // C1 says reachable (its cache), the app's fresh roots data says off: no jump either way
  expect(await agents.main.command(sw('loki', 'switch to low key'))).toBe('ok');
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 5_000 })
    .toEqual(["Loki isn't answering — you're still on omarchy."]);
  await expect(page.getByTestId('switch-note')).toHaveText("loki isn't answering · still here");
  // C1's own flag
  expect(await agents.main.command(sw('hub', 'switch to hub', { reachable: false }))).toBe('ok');
  await expect.poll(() => said.length, { timeout: 5_000 }).toBe(2);
  expect(said[1].text).toBe("Hub isn't answering — you're still on omarchy.");
  await page.waitForTimeout(1_500);
  expect(page.url()).toBe(url);
  expect(home.asked).toHaveLength(0);
  await expect(page.getByTestId('free-phase')).toBeVisible();
  expect(await agents.main.phoneMic()).toBe(true);
});

test('RS-6: switch_dropped → "Thor stopped answering…", then a yes/no may take you home (C2)', async ({
  page,
}) => {
  const said = await phone(page);
  await enterHandsFree(page, `/session/main-thor?id=${PROXY.thor}`, PROXY.thor, 'main-thor');
  const t0 = Date.now();
  expect(
    await agents['main-thor'].command({ cmd: 'switch_dropped', root: 'thor', lang: 'en' })
  ).toBe('ok');
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 5_000 })
    .toEqual(['Thor stopped answering; that was not sent. Back to omarchy?']);
  await expect(page.getByTestId('switch-note')).toHaveText('thor stopped answering · not sent');
  const yes = async () =>
    (await agents['main-thor'].calls('expect_yes'))
      .filter((c) => c.at >= t0)
      .map((c) => JSON.parse(c.payload));
  await expect
    .poll(yes, { timeout: 10_000 })
    .toEqual([{ then: 'switch', root: 'omarchy', ttl_ms: 20_000 }]);
  // asked after the notice was said, never over it
  const armed = (await agents['main-thor'].calls('expect_yes')).find((c) => c.at >= t0)!;
  expect(armed.at).toBeGreaterThan(said[0].at);
  expect(page.url()).toContain('/session/main-thor');
});

test("RS-7: root → root: thor to hub, home's page never in between", async ({ page }) => {
  home.lines[PROXY.hub] = { delay: 200, status: 200, line: HUB_LINE };
  const said = await phone(page);
  await enterHandsFree(page, `/session/main-thor?id=${PROXY.thor}`, PROXY.thor, 'main-thor');
  const urls: string[] = [];
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) urls.push(new URL(f.url()).pathname);
  });
  const before = await marker(page);
  expect(await agents['main-thor'].command(sw('hub', 'switch to hub'))).toBe('ok');
  await page.waitForURL(/\/session\/main-hub\?id=ses_rs0+hub$/, { timeout: 5_000 });
  expect(urls.filter((u) => u === '/session/main')).toHaveLength(0);
  expect(home.asked.map((a) => [a.sid, a.body.from])).toEqual([[PROXY.hub, 'thor']]);
  await expect.poll(() => spoken(said, 'Back to the build').length, { timeout: 8_000 }).toBe(1);
  await expect.poll(() => agents['main-hub'].phoneMic(), { timeout: 15_000 }).toBe(true);
  expect(await marker(page)).toEqual(before);
});

test("RS-8: the roots bar (front page) → thor's page opens, still hands-free", async ({ page }) => {
  home.lines[PROXY.thor] = { delay: 200, status: 200, line: THOR_LINE };
  const said = await phone(page);
  // the home screen: home's own root page, its MAIN bar (the roots) at the bottom
  await page.goto(`${app.base}/roots/omarchy`);
  await expect(page.getByTestId('root-main')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('roots-hit')).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __rsMarker: string }).__rsMarker = 'kept'));
  const before = await marker(page);
  const t8 = Date.now();
  // hold the roots: hands-free with MAIN on the spot
  const b = (await page.getByTestId('roots-hit').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.55);
  await page.mouse.down();
  await expect(page.getByTestId('root-main')).toHaveAttribute('data-phase', 'talk', {
    timeout: 25_000,
  });
  await page.mouse.up(); // a held mic: the agent acts on release (B1) — it turns the words into C1
  await expect
    .poll(async () => (await agents.main.calls('commit_turn')).length, { timeout: 10_000 })
    .toBeGreaterThan(0);
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await expect(page.getByTestId('roots-say'))
    .toContainText('“switch to thor” · thor', { timeout: 3_000 })
    .catch(() => {});
  await page.waitForURL(/\/session\/main-thor\?id=ses_rs0+thor$/, { timeout: 8_000 });
  expect(await marker(page)).toEqual(before);
  await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => agents['main-thor'].phoneMic(), { timeout: 15_000 }).toBe(true);
  await expect.poll(() => spoken(said, 'Want a summary').length, { timeout: 10_000 }).toBe(1);
  expect(home.asked.map((a) => [a.sid, a.body.from])).toEqual([[PROXY.thor, 'omarchy']]);
  // C5: the roots told MAIN's agent "free" at the hold; thor's fresh room hears "free" too
  const modes = async (room: string) =>
    (await agents[room].calls('phone_mode'))
      .filter((c) => c.at >= t8)
      .map((c) => JSON.parse(c.payload));
  expect(await modes('main')).toContainEqual({ mode: 'free' });
  await expect.poll(() => modes('main-thor'), { timeout: 10_000 }).toContainEqual({ mode: 'free' });
  await diag(page, 'RS-8');
});

test('RS-9: back to main — home\'s line counts what waits; "catch up" reads it, nothing before', async ({
  page,
}) => {
  home.lines[HOME] = { delay: 250, status: 200, line: HOME_LINE };
  // this phone heard home's MAIN up to now; two replies land after
  const mark = Math.max(...home.msgs[HOME].map((m) => m.info.time.created));
  const said = await phone(page, { main: mark });
  home.reply(HOME, 'The build is green. Shipping now.');
  await new Promise((r) => setTimeout(r, 5));
  home.reply(HOME, 'Shipped. One thing for you to look at.');
  await enterHandsFree(page, `/session/main-thor?id=${PROXY.thor}`, PROXY.thor, 'main-thor');
  const before = await marker(page);
  expect(await agents['main-thor'].command(sw('omarchy', 'switch to main', { home: true }))).toBe(
    'ok'
  );
  await page.waitForURL(/\/session\/main$/, { timeout: 5_000 });
  expect(await marker(page)).toEqual(before);
  expect(home.asked).toHaveLength(1);
  expect(home.asked[0].sid).toBe(HOME);
  expect(home.asked[0].body).toMatchObject({
    heard_after: mark,
    from: 'thor',
    heard: 'switch to main',
  });
  await expect
    .poll(() => spoken(said, 'Do you want to catch up').length, { timeout: 8_000 })
    .toBe(1);
  await page.waitForTimeout(4_000);
  expect(spoken(said, 'Shipping now')).toHaveLength(0);
  expect(spoken(said, 'One thing for you')).toHaveLength(0);
  await expect.poll(() => agents.main.phoneMic(), { timeout: 15_000 }).toBe(true);
  // "catch up" (the existing command) reads them, oldest first
  expect(await agents.main.command({ cmd: 'catchup' })).toBe('ok');
  await expect.poll(() => said.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  await expect
    .poll(() => said.map((s) => s.text).slice(1), { timeout: 15_000 })
    .toEqual(['The build is green. Shipping now.', 'Shipped. One thing for you to look at.']);
  await diag(page, 'RS-9');
});

test('RS-10: thor mid-job on arrival — its line first, then its answer when the run ends', async ({
  page,
}) => {
  home.lines[PROXY.thor] = {
    delay: 200,
    status: 200,
    line: '[focused] Thor here, mid-job. Can it wait a minute?',
  };
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const run = home.startRun(PROXY.thor, 'working on the shadow report');
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 5_000 });
  await expect.poll(() => spoken(said, 'Can it wait a minute').length, { timeout: 8_000 }).toBe(1);
  await expect(page.getByText(/working…/)).toBeVisible({ timeout: 10_000 });
  // the line is the newest message now, completed — no turn: the run still reads as running
  // (lib/run-step.ts + the page's quiet polls skip it; two polls = 5 s would have cleared it)
  await page.waitForTimeout(6_000);
  await expect(page.getByText(/working…/)).toBeVisible();
  expect(said).toHaveLength(1); // nothing else while the run goes
  home.endRun(PROXY.thor, run, 'Shadow run: no trades, P&L flat.');
  await expect.poll(() => spoken(said, 'Shadow run').length, { timeout: 15_000 }).toBe(1);
  await page.waitForTimeout(3_000);
  expect(spoken(said, 'Shadow run')).toHaveLength(1);
  expect(spoken(said, 'thor answer')).toHaveLength(0);
  await diag(page, 'RS-10');
});

test('RS-11: a slow reconnect never holds the line — it lands at 1.7 s and is said then', async ({
  page,
}) => {
  home.lines[PROXY.thor] = { delay: 1_700, status: 200, line: THOR_LINE };
  const said = await phone(page);
  // thor's room takes 1.9 s to come back (its token is slow)
  await page.route('**/api/token', async (route) => {
    const body = route.request().postData() || '';
    if (route.request().method() === 'POST' && body.includes('main-thor'))
      await new Promise((r) => setTimeout(r, 1_900));
    await route.continue();
  });
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const t0 = Date.now();
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 5_000 });
  await expect.poll(() => said.length, { timeout: 10_000 }).toBeGreaterThan(0);
  console.log(`RS-11: said +${said[0].at - t0} ms: ${said[0].text}`);
  expect(said[0].text).toContain('Want a summary');
  expect(spoken(said, 'Anything for me')).toHaveLength(0);
});

test('RS-12: held mic, keyboard mode — an off root undoes the held turn at once; thor jumps', async ({
  page,
}) => {
  home.lines[PROXY.thor] = { delay: 200, status: 200, line: THOR_LINE };
  const said = await phone(page);
  const token = page.waitForResponse('**/api/token');
  await page.goto(`${app.base}/session/main`);
  const newest = home.msgs[HOME].filter((m) => !m.info.meta?.switch_line).at(-1)!;
  await expect(page.locator(`[data-mid="${newest.info.id}"]`)).toBeVisible({ timeout: 20_000 });
  const mic = page.getByRole('button', { name: 'push to talk' });
  await token;
  await expect(mic).not.toHaveClass(/opacity-50/, { timeout: 30_000 });
  await expect.poll(() => agents.main.phoneIn(), { timeout: 15_000 }).toBe(true);
  const commits = async () => (await agents.main.calls('commit_turn')).length;
  // a hold: the agent hears "switch to low key", answers commit_turn "ok", then sends C1
  let before = await commits();
  await touchTap(page, mic, 1_500);
  await expect.poll(commits, { timeout: 10_000 }).toBeGreaterThan(before);
  await expect(page.getByText(/working…/)).toBeVisible({ timeout: 3_000 });
  expect(await agents.main.command(sw('loki', 'switch to low key'))).toBe('ok');
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 5_000 })
    .toEqual(["Loki isn't answering — you're still on omarchy."]);
  // no turn lands, no reply comes: the wait is undone at once (a poll pair would take ≥ 5 s)
  await expect(page.getByText(/working…/)).toHaveCount(0, { timeout: 2_000 });
  expect(page.url()).toMatch(/\/session\/main$/);
  await expect(page.getByTestId('free-phase')).toHaveCount(0); // still the keyboard
  // a second hold: "switch to thor" — the jump, the line said in keyboard mode, no C2 (no hands-free)
  before = await commits();
  const t0 = Date.now();
  await touchTap(page, mic, 1_500);
  await expect.poll(commits, { timeout: 10_000 }).toBeGreaterThan(before);
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 5_000 });
  await expect.poll(() => spoken(said, 'Want a summary').length, { timeout: 8_000 }).toBe(1);
  await page.waitForTimeout(2_000);
  expect((await agents['main-thor'].calls('expect_yes')).filter((c) => c.at >= t0)).toHaveLength(0);
  await expect(page.getByTestId('free-phase')).toHaveCount(0);
  // C5: thor's fresh room hears "text" — a held mic, not hands-free
  const modes = (await agents['main-thor'].calls('phone_mode'))
    .filter((c) => c.at >= t0)
    .map((c) => JSON.parse(c.payload));
  expect(modes).toContainEqual({ mode: 'text' });
  expect(modes).not.toContainEqual({ mode: 'free' });
  await diag(page, 'RS-12');
});

test("RS-13: C3 says thor is dead — back to MAIN's page, the notice said there, hands-free on", async ({
  page,
}) => {
  // home's /root still says reachable (its flag lags ~30 s); C3: 502 WITHOUT root_status
  home.lines[PROXY.thor] = {
    delay: 300,
    status: 502,
    line: '',
    body: { error: 'thor is not answering' },
  };
  const said = await phone(page);
  // MAIN's newest reply was never heard on this phone (hands-free was just tapped on): going back
  // is "still on omarchy", not a fresh open — it is not read out over the notice
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const before = await marker(page);
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 5_000 });
  await page.waitForURL(/\/session\/main$/, { timeout: 5_000 }); // back where the owner was
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 8_000 })
    .toEqual(["Thor isn't answering — you're still on omarchy."]);
  await expect(page.getByTestId('switch-note')).toHaveText("thor isn't answering · still here");
  expect(await marker(page)).toEqual(before); // still no reload
  await expect(page.getByTestId('free-phase')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => agents.main.phoneMic(), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(2_000);
  expect(spoken(said, 'Anything for me')).toHaveLength(0); // no fallback for a dead root
  expect(said).toHaveLength(1);
  await diag(page, 'RS-13');
});

test('RS-14: a dead root from the roots bar — back to the home screen, the notice said there', async ({
  page,
}) => {
  home.lines[PROXY.thor] = {
    delay: 300,
    status: 503,
    line: '',
    body: { error: 'thor is not answering' },
  };
  const said = await phone(page);
  await page.goto(`${app.base}/roots/omarchy`);
  await expect(page.getByTestId('roots-hit')).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => ((window as unknown as { __rsMarker: string }).__rsMarker = 'kept'));
  const before = await marker(page);
  const b = (await page.getByTestId('roots-hit').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.55);
  await page.mouse.down();
  await expect(page.getByTestId('root-main')).toHaveAttribute('data-phase', 'talk', {
    timeout: 25_000,
  });
  await page.mouse.up();
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 8_000 });
  await page.waitForURL(/\/roots\/omarchy$/, { timeout: 8_000 });
  await expect
    .poll(() => said.map((s) => s.text), { timeout: 8_000 })
    .toEqual(["Thor isn't answering — you're still on omarchy."]);
  await expect(page.getByTestId('roots-say')).toContainText("thor isn't answering · still here");
  expect(await marker(page)).toEqual(before);
});

test('RS-15: a hung root — home 504s at ~3.05 s, its poll hangs: back + only the notice within ~3.5 s', async ({
  page,
}) => {
  // a SIGSTOP'd root (a sleeping Mac): reachable:true still, C3 → 504 at home's own deadline, and
  // every transcript poll of its MAIN hangs (it goes through home to the root)
  home.lines[PROXY.thor] = {
    delay: 3_050,
    status: 504,
    line: '',
    body: { error: 'thor did not answer in time' },
  };
  home.hang[PROXY.thor] = 8_000;
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const before = await marker(page);
  const t0 = Date.now();
  expect(await agents.main.command(sw('thor', 'switch to thor'))).toBe('ok');
  await page.waitForURL(/\/session\/main-thor\?id=/, { timeout: 5_000 });
  await page.waitForURL(/\/session\/main$/, { timeout: 6_000 });
  await expect.poll(() => said.length, { timeout: 6_000 }).toBeGreaterThan(0);
  const ms = said[0].at - t0;
  console.log(`RS-15: notice asked +${ms} ms after C1: ${said[0].text}`);
  expect(said[0].text).toBe("Thor isn't answering — you're still on omarchy.");
  expect(ms).toBeLessThan(3_600);
  await page.waitForTimeout(3_000); // anything said after it (a late line, a fallback) counts too
  expect(said.map((s) => s.text)).toEqual(["Thor isn't answering — you're still on omarchy."]);
  expect(await marker(page)).toEqual(before);
  await expect(page.getByTestId('free-phase')).toBeVisible();
  await expect.poll(() => agents.main.phoneMic(), { timeout: 15_000 }).toBe(true);
  await diag(page, 'RS-15');
});

test('RS-16: no answer at all (C3 holds past 4.0 s) → the phone says its fallback at 4.0 s', async ({
  page,
}) => {
  home.lines[PROXY.hub] = { delay: 5_000, status: 200, line: HUB_LINE };
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const t0 = Date.now();
  expect(await agents.main.command(sw('hub', 'switch to hub'))).toBe('ok');
  await page.waitForURL(/\/session\/main-hub\?id=/, { timeout: 5_000 });
  await expect.poll(() => said.length, { timeout: 8_000 }).toBeGreaterThan(0);
  const ms = said[0].at - t0;
  console.log(`RS-16: fallback said +${ms} ms`);
  expect(said[0].text).toBe('Hub here. Anything for me?');
  expect(ms).toBeGreaterThanOrEqual(3_900);
  expect(ms).toBeLessThan(4_500);
  await page.waitForTimeout(3_000);
  expect(spoken(said, 'Back to the build')).toHaveLength(0); // the late line is never said
  expect(page.url()).toContain('/session/main-hub'); // no verdict: the owner stays
});

test('RS-17: a live root whose transcript poll hangs — its line is said at once, not behind the poll', async ({
  page,
}) => {
  home.lines[PROXY.hub] = { delay: 300, status: 200, line: HUB_LINE };
  home.hang[PROXY.hub] = 8_000;
  const said = await phone(page);
  await enterHandsFree(page, '/session/main', HOME, 'main');
  const t0 = Date.now();
  expect(await agents.main.command(sw('hub', 'switch to hub'))).toBe('ok');
  await page.waitForURL(/\/session\/main-hub\?id=/, { timeout: 5_000 });
  await expect.poll(() => spoken(said, 'Back to the build').length, { timeout: 5_000 }).toBe(1);
  const ms = spoken(said, 'Back to the build')[0].at - t0;
  console.log(`RS-17: line said +${ms} ms with the poll hung`);
  expect(ms).toBeLessThan(1_500);
  // the waiting replies are settled when the poll lands (hung here): nothing old is read meanwhile
  await page.waitForTimeout(2_000);
  expect(said).toHaveLength(1);
  await diag(page, 'RS-17');
});
