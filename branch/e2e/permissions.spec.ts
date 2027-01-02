import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';

/** Permissions between roots + incognito, in the app: every screen and state, against a fake brain
 *  that follows the contract (e2e/perms-brain.mjs). Each test reads what the brain was TOLD, not only
 *  what the page shows, where a change is involved. Stack: playwright.permissions.config.ts */

// one app and one fake brain per worker: each on ports of its own, a hundred apart
const SLOT = 100 * Number(process.env.TEST_PARALLEL_INDEX || 0);
const APP = Number(process.env.E2E_PERMS_PORT || 8291) + SLOT;
const BRAIN = Number(process.env.E2E_PERMS_BRAIN_PORT || 4291) + SLOT;
const APP_DIR = path.resolve(process.env.E2E_PERMS_APP_DIR || path.join(__dirname, '..'));
const SHOTS = process.env.PERMS_SHOTS || '';
const DOOR = 'e2e-door-word';
const BASE = `http://127.0.0.1:${APP}`;

let brain: http.Server;
let app: ChildProcess;
let state = '';
const files = () => path.join(state, 'artifacts');

type Write = { method: string; path: string; body: any; owner: boolean };
const ctl = async (body: unknown) => {
  const r = await fetch(`http://127.0.0.1:${BRAIN}/_ctl`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  expect(r.ok).toBe(true);
};
const writes = async (): Promise<Write[]> => (await fetch(`http://127.0.0.1:${BRAIN}/_log`)).json();
/** the changes of rules and files the brain was told, in order */
const changes = async () => (await writes()).filter((w) => /permissions|artifacts/.test(w.path));

const PAGE = (t: string) =>
  `<!doctype html><meta charset="utf-8"><title>${t}</title><body style="margin:0;font:28px/1.4 sans-serif;padding:40px;background:#f4f1ea;color:#322"><h1>${t}</h1><p>A page made on this computer.</p></body>`;
function homeFiles() {
  rmSync(files(), { recursive: true, force: true });
  mkdirSync(files(), { recursive: true });
  ['hub-plan.html', 'hub-report.html'].forEach((name, i) => {
    const f = path.join(files(), name);
    writeFileSync(f, PAGE(name));
    const at = new Date(Date.now() - (i + 1) * 600_000);
    utimesSync(f, at, at);
  });
}

test.beforeAll(async () => {
  state = mkdtempSync(path.join(os.tmpdir(), 'perms-'));
  homeFiles();
  const { start } = await import('./perms-brain.mjs');
  brain = await start(BRAIN, DOOR, files());
  const log = openSync(path.join(state, 'app.log'), 'a');
  app = spawn(process.execPath, ['server.mjs'], {
    cwd: APP_DIR,
    env: {
      PATH: process.env.PATH || '',
      HOME: state,
      NODE_ENV: 'production',
      PORT: String(APP),
      HOST: '127.0.0.1',
      OPENCODE_URL: `http://127.0.0.1:${BRAIN}`,
      BIFROST_AUTH: 'tailnet',
      BIFROST_OBS: 'off',
      ARTIFACTS_DIR: files(),
      YGG_DOOR_TOKEN: DOOR,
    },
    stdio: ['ignore', log, log],
  });
  await expect
    .poll(
      () =>
        fetch(`${BASE}/api/build`).then(
          (r) => r.ok,
          () => false
        ),
      { timeout: 25_000 }
    )
    .toBe(true);
  expect(app.exitCode).toBeNull(); // the one that answers is ours
});

test.afterAll(async () => {
  // gone before the next one takes the port
  if (app && app.exitCode === null && app.signalCode === null) {
    const gone = new Promise((done) => app.once('exit', done));
    app.kill('SIGKILL');
    await gone;
  }
  brain?.closeAllConnections();
  brain?.close();
  if (state) rmSync(state, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await ctl({ reset: true });
  homeFiles();
  await page.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
  });
});

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) {
    console.log(
      `the app's log:\n${readFileSync(path.join(state, 'app.log'), 'utf8').slice(-3000)}`
    );
  }
});

const open = (page: Page, url: string) => page.goto(`${BASE}${url}`);
const byId = (page: Page, id: string) => page.getByTestId(id);
const cell = (page: Page, kind: string, verb: string) => byId(page, `cell-${kind}-${verb}`);
/** the key lives in the ⋮ bar */
async function bar(page: Page) {
  const key = byId(page, 'incognito-key');
  if (!(await key.isVisible())) await page.getByRole('button', { name: /more/i }).first().click();
  await expect(key).toBeVisible();
  return key;
}

/* ---------------- the settings row and the page ---------------- */

for (const [url, slug, label] of [
  ['/settings', 'hub', 'hub'],
  ['/roots/loki/settings', 'loki', 'loki'],
] as const) {
  test(`settings ${url}: "permissions ›" says the rule in force and opens the page`, async ({
    page,
  }) => {
    await open(page, url);
    await expect(byId(page, 'permissions-rule')).toHaveText('its own');
    await byId(page, 'permissions-link').click();
    await expect(page).toHaveURL(`${BASE}/roots/${slug}/permissions`);
    await expect(byId(page, 'permissions-page')).toHaveAttribute('data-root', slug);
    await expect(byId(page, 'settings-title')).toContainText(label);
  });
}

test('the settings row follows the root: closed, incognito, needs an update, off', async ({
  page,
}) => {
  await ctl({ roots: { loki: { rules: { every: { preset: 'closed' } } } } });
  await open(page, '/roots/loki/settings');
  await expect(byId(page, 'permissions-rule')).toHaveText('closed');
  await ctl({ roots: { loki: { rules: { incognito: true } } } });
  await page.reload();
  await expect(byId(page, 'permissions-rule')).toHaveText('incognito');
  await ctl({ roots: { loki: { old: true } } });
  await page.reload();
  await expect(byId(page, 'permissions-rule')).toHaveText('needs an update');
});

test('presets fill the table; a cell opens its choices in place and saves one cell', async ({
  page,
}) => {
  await open(page, '/roots/loki/permissions');
  await expect(byId(page, 'preset-own')).toHaveAttribute('aria-pressed', 'true');
  const own: [string, string, string][] = [
    ['artifacts', 'get', 'all'],
    ['artifacts', 'post', 'yes'],
    ['artifacts', 'patch', 'own'],
    ['artifacts', 'delete', 'none'],
    ['sessions', 'get', 'all'],
    ['sessions', 'post', 'own'],
    ['sessions', 'patch', 'own'],
    ['sessions', 'delete', 'own'],
  ];
  for (const [k, v, value] of own) await expect(cell(page, k, v)).toHaveText(value);

  await byId(page, 'preset-closed').click();
  await expect(byId(page, 'preset-closed')).toHaveAttribute('aria-pressed', 'true');
  for (const [k, v] of own) await expect(cell(page, k, v)).toHaveText('none');

  await byId(page, 'preset-open').click();
  await expect(cell(page, 'sessions', 'delete')).toHaveText('all');
  // no preset turns deleting files on
  await expect(cell(page, 'artifacts', 'delete')).toHaveText('none');

  await cell(page, 'artifacts', 'delete').click();
  await expect(byId(page, 'cell-open')).toContainText('DELETE · artifacts');
  await expect(byId(page, 'cell-note')).toContainText('cannot delete any of loki’s files');
  await byId(page, 'choice-all').click();
  await expect(cell(page, 'artifacts', 'delete')).toHaveText('all');
  await expect(byId(page, 'cell-note')).toContainText('for good');
  await expect(byId(page, 'preset-open')).toHaveAttribute('aria-pressed', 'false');
  // artifacts · post is only none or yes
  await cell(page, 'artifacts', 'post').click();
  await expect(byId(page, 'choice-yes')).toBeVisible();
  await expect(byId(page, 'choice-own')).toHaveCount(0);

  const told = await changes();
  expect(told.map((w) => [w.method, w.path, w.owner])).toEqual(
    Array(3).fill(['PATCH', '/root/loki/permissions', true])
  );
  expect(told.map((w) => w.body)).toEqual([
    { every: { preset: 'closed' } },
    { every: { preset: 'open' } },
    { every: { cells: { artifacts: { delete: 'all' } } } },
  ]);
});

test('home’s own rules go to the brain’s /permissions', async ({ page }) => {
  await open(page, '/roots/hub/permissions');
  await byId(page, 'preset-look').click();
  await expect(byId(page, 'preset-look')).toHaveAttribute('aria-pressed', 'true');
  expect((await changes()).map((w) => w.path)).toEqual(['/permissions']);
});

test('your phone: deleting files is off until turned on for this root', async ({ page }) => {
  await open(page, '/roots/loki/permissions');
  await expect(byId(page, 'phone-row')).toContainText('delete artifacts: off');
  await byId(page, 'phone-row').click();
  await expect(byId(page, 'phone-delete-off')).toHaveAttribute('aria-pressed', 'true');
  await byId(page, 'phone-delete-on').click();
  await expect(byId(page, 'phone-row')).toContainText('delete artifacts: on');
  expect((await changes()).map((w) => w.body)).toEqual([{ phone: { delete_artifacts: true } }]);
});

test('one by one: one root set apart, marked, and back to the default', async ({ page }) => {
  await open(page, '/roots/loki/permissions');
  const rows = byId(page, 'pair-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('hub');
  await expect(rows.first()).toContainText('open · deletes no artifacts');
  const thor = page.locator('[data-testid="pair-row"][data-pair="thor"]');
  await expect(thor).toContainText('as above');
  await thor.click();
  await expect(page).toHaveURL(`${BASE}/roots/loki/permissions/thor`);
  await expect(byId(page, 'pair-default')).toBeDisabled();
  await cell(page, 'sessions', 'get').click();
  await expect(byId(page, 'cell-note')).toContainText('all is the default for every other root');
  await byId(page, 'choice-none').click();
  await expect(cell(page, 'sessions', 'get')).toHaveAttribute('data-changed', '');
  await expect(cell(page, 'artifacts', 'get')).not.toHaveAttribute('data-changed', '');
  await expect(byId(page, 'cell-note')).toContainText('● set here.');
  await byId(page, 'pair-default').click();
  await expect(cell(page, 'sessions', 'get')).toHaveText('all');
  await expect(byId(page, 'pair-default')).toBeDisabled();
  expect((await changes()).map((w) => w.body)).toEqual([
    { roots: { thor: { cells: { sessions: { get: 'none' } } } } },
    { roots: { thor: null } },
  ]);
});

test('a root that is off: last known, read-only, nothing sent', async ({ page }) => {
  await open(page, '/roots/thor/permissions');
  await expect(byId(page, 'perms-off')).toContainText(
    'thor is off · last seen 2 h ago · read-only'
  );
  await expect(cell(page, 'artifacts', 'get')).toHaveText('all');
  for (const id of ['preset-closed', 'cell-artifacts-get', 'phone-row']) {
    await expect(byId(page, id)).toBeDisabled();
  }
  await byId(page, 'preset-closed').click({ force: true });
  await page.waitForTimeout(500);
  expect(await changes()).toEqual([]);
});

test('off and never read, too old, unreadable: each says so', async ({ page }) => {
  await ctl({ roots: { thor: { read_before: false } } });
  await open(page, '/roots/thor/permissions');
  await expect(byId(page, 'perms-off')).toContainText('its rules were never read here');
  await expect(byId(page, 'perms-table')).toHaveCount(0);

  await open(page, '/roots/odin/permissions');
  await expect(byId(page, 'perms-unsupported')).toContainText('odin needs an update');
  await expect(byId(page, 'perms-table')).toHaveCount(0);

  await ctl({ roots: { loki: { unreadable: true } } });
  await open(page, '/roots/loki/permissions');
  await expect(byId(page, 'perms-unreadable')).toContainText('closed to other roots');
  await expect(cell(page, 'artifacts', 'get')).toHaveText('none');
  await byId(page, 'preset-own').click();
  await expect(byId(page, 'perms-unreadable')).toHaveCount(0);
  await expect(cell(page, 'artifacts', 'get')).toHaveText('all');
});

test('a root knows no such pair', async ({ page }) => {
  await open(page, '/roots/loki/permissions/nobody');
  await expect(byId(page, 'perms-no-pair')).toContainText('knows no root');
});

/* ---------------- a save that does not happen ---------------- */

test('the screen never shows a change the root did not make', async ({ page }) => {
  await open(page, '/roots/loki/permissions');
  await expect(byId(page, 'preset-own')).toHaveAttribute('aria-pressed', 'true');

  // it answers 200 and nothing changed
  await ctl({ roots: { loki: { save: 'ignore' } } });
  await byId(page, 'preset-closed').click();
  await expect(byId(page, 'perms-error')).toContainText('loki did not save it.');
  await expect(byId(page, 'preset-own')).toHaveAttribute('aria-pressed', 'true');
  await expect(byId(page, 'preset-closed')).toHaveAttribute('aria-pressed', 'false');

  // it refuses, and says why
  await ctl({ roots: { loki: { save: 'refuse' } } });
  await byId(page, 'preset-closed').click();
  await expect(byId(page, 'perms-error')).toContainText('disk full');
  await expect(cell(page, 'artifacts', 'get')).toHaveText('all');

  // it refuses and cannot be read either: unknown, and nothing to tap
  await ctl({ roots: { loki: { save: 'refuse', read: 'fail' } } });
  await byId(page, 'preset-closed').click();
  await expect(byId(page, 'perms-error')).toContainText('cannot tell if it was saved');
  await expect(byId(page, 'preset-closed')).toBeDisabled();
  // readable again: the page reads it by itself and unlocks
  await ctl({ roots: { loki: { save: 'ok', read: 'ok' } } });
  await expect(byId(page, 'preset-closed')).toBeEnabled({ timeout: 25_000 });
});

/** the new writes are the app's own pages' alone: a website open in a browser must not reach them
 *  (middleware.ts, lib/gate fromOtherSite) */
test('another website cannot change rules, rename or delete', async ({ page }) => {
  await ctl({ roots: { loki: { rules: { phone: { delete_artifacts: true } } } } });
  const file = `${BASE}/api/roots/loki/artifacts/loki-notes.html`;
  const writes: [string, string, unknown][] = [
    ['PATCH', `${BASE}/api/roots/loki/permissions`, { incognito: true }],
    ['PATCH', file, { name: 'taken-over.html' }],
    ['DELETE', file, undefined],
  ];
  const other = { origin: 'http://evil.test', 'sec-fetch-site': 'cross-site' };
  for (const [method, url, data] of writes) {
    const r = await page.request.fetch(url, { method, data, headers: other });
    expect(r.status(), `${method} ${url}`).toBe(403);
  }
  expect(await changes()).toEqual([]);
  // the same three from the app's own origin do arrive
  const own = { origin: BASE, 'sec-fetch-site': 'same-origin' };
  for (const [method, url, data] of writes) {
    const r = await page.request.fetch(url, { method, data, headers: own });
    expect(r.status(), `${method} ${url}`).toBeLessThan(500);
  }
  expect((await changes()).map((w) => w.method)).toEqual(['PATCH', 'PATCH', 'DELETE']);
});

/* ---------------- the incognito key ---------------- */

test('the header’s first row has no incognito key: it lives in the ⋮ bar', async ({ page }) => {
  await open(page, '/session/main');
  await expect(page.getByTestId('session-title').first()).toBeVisible();
  await expect(byId(page, 'incognito-key')).toBeHidden();
  await bar(page);
});

for (const [url, root, path_] of [
  ['/session/main', 'hub', '/permissions'],
  ['/session/probe-run', 'loki', '/root/loki/permissions'],
] as const) {
  test(`incognito on ${url}: one tap on, the mark beside the name, one tap off`, async ({
    page,
  }) => {
    await open(page, url);
    const key = await bar(page);
    await expect(key).toHaveAttribute('data-state', 'off');
    await expect(byId(page, 'incognito-mark')).toHaveCount(0);
    await key.click();
    await expect(key).toHaveAttribute('data-state', 'on');
    await expect(key).toHaveAttribute('aria-pressed', 'true');
    const mark = byId(page, 'incognito-mark');
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute('aria-label', `${root} is incognito — turn it off`);
    await mark.click();
    await expect(mark).toHaveCount(0);
    await expect(key).toHaveAttribute('data-state', 'off');
    expect(await changes()).toEqual([
      { method: 'PATCH', path: path_, body: { incognito: true }, owner: true },
      { method: 'PATCH', path: path_, body: { incognito: false }, owner: true },
    ]);
  });
}

test('the key never says incognito when the save failed', async ({ page }) => {
  await ctl({ roots: { loki: { save: 'ignore' } } });
  await open(page, '/session/probe-run');
  const key = await bar(page);
  await key.click();
  await expect(byId(page, 'perms-note')).toContainText(
    'Not saved: loki is NOT incognito, other roots can still see it.'
  );
  await expect(key).toHaveAttribute('data-state', 'off');
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await expect(byId(page, 'incognito-mark')).toHaveCount(0);
  await byId(page, 'perms-note').click();
  await expect(byId(page, 'perms-note')).toHaveCount(0);

  // no answer at all, and nothing to read: mixed, not "off" and not "on"
  await ctl({ roots: { loki: { save: 'refuse', read: 'fail' } } });
  await key.click();
  await expect(byId(page, 'perms-note')).toContainText('cannot tell if it is incognito');
  await expect(key).toHaveAttribute('data-state', 'unsure');
  await expect(key).toHaveAttribute('aria-pressed', 'mixed');
});

test('a refused incognito says why in the root’s own words and stays off', async ({ page }) => {
  await ctl({ roots: { loki: { save: 'unmarked' } } });
  await open(page, '/session/probe-run');
  const key = await bar(page);
  await key.click();
  await expect(byId(page, 'perms-note')).toContainText(
    'so incognito would shut your phone out of this root: update home first'
  );
  await expect(key).toHaveAttribute('data-state', 'off');
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await expect(byId(page, 'incognito-mark')).toHaveCount(0);
});

test('the key shows "saving" and has not switched until the root answered', async ({ page }) => {
  await open(page, '/session/main');
  const key = await bar(page);
  await expect(key).toHaveAttribute('data-state', 'off');
  await ctl({ roots: { hub: { save: 'hang' } } });
  await key.click();
  await expect(key).toHaveAttribute('data-state', 'saving');
  await expect(key).toHaveAttribute('aria-pressed', 'false');
  await expect(byId(page, 'incognito-mark')).toHaveCount(0);
  // the app gave up waiting: nobody can say whether it was saved, and what was read back is said
  await expect(byId(page, 'perms-note')).toHaveText(
    'hub did not answer — cannot tell if it was saved. Read just now: it is NOT incognito, other roots can still see it.',
    { timeout: 30_000 }
  );
});

test('on a root that is off, or too old, the key says why and sends nothing', async ({ page }) => {
  for (const [root, why] of [
    ['thor', 'thor is off'],
    ['odin', 'odin needs an update'],
  ]) {
    await open(page, `/roots/${root}/settings`);
    const title = byId(page, 'settings-title');
    await expect(title).toBeVisible();
    await open(page, `/roots/${root}/permissions`);
    await expect(byId(page, root === 'thor' ? 'perms-off' : 'perms-unsupported')).toContainText(
      why
    );
  }
  expect(await changes()).toEqual([]);
});

test('the phone still reads an incognito root’s sessions (the door goes with them)', async ({
  page,
}) => {
  await ctl({ roots: { loki: { rules: { incognito: true } } } });
  await open(page, '/session/probe-run');
  await expect(page.getByText('Green. Nothing is waiting on you.')).toBeVisible();
  await expect(byId(page, 'incognito-mark')).toBeVisible();
  // and the session list: a call without the door is a local agent to the brain, and gets none
  const list = await page.request.get(`${BASE}/api/session`);
  expect(JSON.stringify(await list.json())).toContain('probe run');
});

/* ---------------- tiles ---------------- */

const SHA = 'a'.repeat(64);
/** every root wears a bare skin of this UI set (the set is a skin's to choose) */
async function wear(page: Page, ui: 'plain' | 'soft' | 'edge') {
  if (ui === 'plain') return;
  const skin = { id: `rig-${ui}`, sha256: SHA, look: '', theme: '' };
  await page.route('**/api/roots', async (route) => {
    const res = await route.fetch();
    const tree = await res.json();
    if (tree.home) tree.home.skin = skin;
    for (const r of tree.roots ?? []) r.skin = skin;
    await route.fulfill({ response: res, json: tree });
  });
  await page.route(`**/api/skin/${SHA}/**`, (route) =>
    route.request().url().endsWith('/skin.json')
      ? route.fulfill({
          json: {
            id: `rig-${ui}`,
            name: ui,
            kind: 'plain',
            slots: [],
            looks: [],
            themes: [],
            ui,
          },
        })
      : route.fulfill({ status: 404, json: {} })
  );
}

for (const ui of ['plain', 'soft', 'edge'] as const) {
  test(`roots page, ${ui}: an incognito root's tile says so, and does not switch it`, async ({
    page,
  }) => {
    await wear(page, ui);
    await ctl({ roots: { loki: { rules: { incognito: true } } } });
    await open(page, '/roots');
    const tile = page.locator('button, a, [role="button"]').filter({ hasText: /loki/i }).first();
    await expect(tile).toBeVisible();
    await expect(byId(page, 'incognito-sign')).toHaveCount(1);
    if (ui !== 'plain') await expect(tile).toContainText('incognito');
    // the sign is inside the tile, and the tile is the root's door, not a switch
    await byId(page, 'incognito-sign').click();
    await page.waitForTimeout(500);
    expect(await changes()).toEqual([]);
    // the tap went through the tile into the root, whose page reads the tree again, and every check is
    // done: what the handlers in `wear` still say is no finding. Waiting for them is not enough: when
    // the skin's route ends during the wait, Playwright stops intercepting, the browser answers the
    // tree's read itself, and the handler's late fulfill fails the test
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
}

/* ---------------- artifacts ---------------- */

const names = (page: Page) =>
  page
    .getByTestId('artifact-file-key')
    .evaluateAll((els) =>
      els.map((e) => (e.getAttribute('aria-label') || '').replace('keys of ', '')).sort()
    );
const fileKey = (page: Page, name: string) => page.getByRole('button', { name: `keys of ${name}` });
async function allRoots(page: Page) {
  await open(page, '/artifacts');
  const all = page
    .getByRole('tab', { name: /all roots/i })
    .or(page.getByRole('button', { name: /all roots/i }));
  await all.first().click();
}

test('all roots: an incognito root’s files wait behind one line', async ({ page }) => {
  await allRoots(page);
  await expect(fileKey(page, 'loki-notes.html')).toBeVisible();
  await expect(byId(page, 'incognito-files')).toHaveCount(0);

  await ctl({ roots: { loki: { rules: { incognito: true } } } });
  await page.reload();
  const line = byId(page, 'incognito-files');
  await expect(line).toContainText('loki is incognito · 2 files');
  await expect(fileKey(page, 'hub-plan.html')).toBeVisible();
  expect((await names(page)).filter((n) => /loki|probe/.test(n))).toEqual([]);
  await line.click();
  await expect(page).toHaveURL(/\/roots\/loki\/artifacts/);
  await expect(fileKey(page, 'loki-notes.html')).toBeVisible();
  await expect(byId(page, 'incognito-mark')).toBeVisible();
});

test('a file: rename it; delete only once it is turned on, and only after "yes"', async ({
  page,
}) => {
  await open(page, '/artifacts');
  await fileKey(page, 'hub-plan.html').click();
  const panel = byId(page, 'file-panel');
  await expect(panel).toContainText('hub');
  await expect(byId(page, 'file-others')).toContainText('Other roots: look.');
  await expect(byId(page, 'file-delete')).toHaveCount(0);
  await expect(byId(page, 'file-delete-off')).toContainText('delete is off on hub');

  await byId(page, 'file-rename').click();
  await byId(page, 'file-name').fill('hub-report.html');
  await byId(page, 'file-save').click();
  await expect(byId(page, 'file-error')).toContainText('hub-report.html is taken');
  await byId(page, 'file-name').fill('plan.txt');
  await byId(page, 'file-save').click();
  await expect(byId(page, 'file-error')).toContainText('Keep the .html ending.');
  await byId(page, 'file-name').fill('hub-plan-2.html');
  await byId(page, 'file-save').click();
  await expect(fileKey(page, 'hub-plan-2.html').or(byId(page, 'file-panel'))).toBeVisible();
  await expect.poll(() => existsSync(path.join(files(), 'hub-plan-2.html'))).toBe(true);
  expect(existsSync(path.join(files(), 'hub-plan.html'))).toBe(false);

  await ctl({ roots: { hub: { rules: { phone: { delete_artifacts: true } } } } });
  await page.reload();
  await fileKey(page, 'hub-plan-2.html').click();
  await byId(page, 'file-delete').click();
  await expect(byId(page, 'file-confirm')).toContainText('hub-plan-2.html');
  await byId(page, 'file-keep').click();
  expect(existsSync(path.join(files(), 'hub-plan-2.html'))).toBe(true);
  expect((await changes()).filter((w) => w.method === 'DELETE')).toEqual([]);
  await byId(page, 'file-delete').click();
  await byId(page, 'file-delete-yes').click();
  // the keys close only once the root answered; the list is not on screen before that
  await expect(byId(page, 'file-panel')).toHaveCount(0);
  await expect(fileKey(page, 'hub-plan-2.html')).toHaveCount(0);
  expect(existsSync(path.join(files(), 'hub-plan-2.html'))).toBe(false);
  expect((await changes()).filter((w) => w.method === 'DELETE')).toEqual([
    { method: 'DELETE', path: '/artifacts/hub-plan-2.html', body: null, owner: true },
  ]);
});

test('a joined root’s file is changed by that root', async ({ page }) => {
  await open(page, '/roots/loki/artifacts');
  await fileKey(page, 'loki-notes.html').click();
  await byId(page, 'file-rename').click();
  await byId(page, 'file-name').fill('notes.html');
  await byId(page, 'file-save').click();
  await expect(fileKey(page, 'notes.html').or(byId(page, 'file-panel'))).toBeVisible();
  await expect.poll(async () => (await changes()).length).toBe(1);
  expect(await changes()).toEqual([
    {
      method: 'PATCH',
      path: '/root/loki/artifacts/loki-notes.html',
      body: { name: 'notes.html' },
      owner: true,
    },
  ]);
});

test('a file of a root that is off is read-only; of an old root, it says so', async ({ page }) => {
  await open(page, '/roots/thor/artifacts');
  await fileKey(page, 'thor-bench.html').click();
  await expect(byId(page, 'file-panel')).toHaveAttribute('data-off', /.*/);
  await expect(byId(page, 'file-rename')).toBeDisabled();
  await expect(byId(page, 'file-delete')).toHaveCount(0);

  await open(page, '/roots/odin/artifacts');
  await fileKey(page, 'odin-old.html').click();
  await expect(byId(page, 'file-old')).toContainText('needs an update');
  await expect(byId(page, 'file-rename')).toBeDisabled();
  expect(await changes()).toEqual([]);
});

/* ---------------- what it looks like ---------------- */

test.describe('screenshots', () => {
  // six settings, each a test with a limit of its own; side by side where there are workers
  test.describe.configure({ mode: 'parallel' });
  for (const ui of ['plain', 'soft', 'edge'] as const) {
    for (const [size, viewport] of [
      ['390', { width: 390, height: 844 }],
      ['desk', { width: 1280, height: 860 }],
    ] as const) {
      test(`${ui} ${size}`, async ({ browser }) => {
        test.skip(!SHOTS, 'PERMS_SHOTS=<dir> writes them');
        test.setTimeout(4 * 60_000);
        mkdirSync(SHOTS, { recursive: true });
        const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
        const page = await context.newPage();
        await page.addInitScript(() => {
          localStorage.setItem('bifrost-door', 'v2');
          localStorage.setItem('bifrost-first-turn', '1');
        });
        await wear(page, ui);
        await ctl({ reset: true });
        homeFiles();
        const shot = async (name: string) => {
          await page.waitForTimeout(900);
          await page.screenshot({ path: path.join(SHOTS, `${ui}-${size}-${name}.png`) });
        };
        const settle = () => page.waitForTimeout(600);

        await open(page, '/roots/loki/settings');
        await expect(byId(page, 'permissions-rule')).toHaveText('its own');
        // a reachable root: nothing around the row is greyed
        await expect(byId(page, 'root-settings')).toHaveAttribute('data-reachable', 'on');
        await settle();
        await shot('01-settings');
        await open(page, '/roots/loki/permissions');
        await expect(byId(page, 'perms-table')).toBeVisible();
        await shot('02-permissions');
        await cell(page, 'artifacts', 'delete').click();
        await shot('03-cell-open');
        await byId(page, 'phone-row').click();
        await byId(page, 'phone-row').scrollIntoViewIfNeeded();
        await shot('04-phone');
        await open(page, '/roots/loki/permissions/thor');
        await cell(page, 'sessions', 'get').click();
        await byId(page, 'choice-none').click();
        await expect(byId(page, 'pair-default')).toBeEnabled();
        await shot('05-pair');
        await open(page, '/roots/thor/permissions');
        await expect(byId(page, 'perms-off')).toBeVisible();
        await shot('06-off');
        await open(page, '/session/probe-run');
        await bar(page);
        await shot('07-bar-off');
        await byId(page, 'incognito-key').click();
        await expect(byId(page, 'incognito-mark')).toBeVisible();
        await shot('08-bar-on');
        await ctl({ roots: { loki: { save: 'ignore' } } });
        await byId(page, 'incognito-mark').click();
        await expect(byId(page, 'perms-note')).toBeVisible();
        await shot('09-save-failed');
        await ctl({ roots: { loki: { save: 'ok' } } });
        await open(page, '/roots/loki/permissions');
        await expect(byId(page, 'perms-incognito')).toBeVisible();
        await shot('10-incognito-page');
        await open(page, '/roots');
        await expect(byId(page, 'incognito-sign')).toBeVisible();
        await shot('11-tiles');
        await allRoots(page);
        await expect(byId(page, 'incognito-files')).toBeVisible();
        await shot('12-all-roots');
        await fileKey(page, 'hub-plan.html').click();
        await expect(byId(page, 'file-panel')).toBeVisible();
        await shot('13-file');
        await byId(page, 'file-rename').click();
        await shot('14-rename');
        await ctl({ roots: { hub: { rules: { phone: { delete_artifacts: true } } } } });
        await open(page, '/artifacts');
        await fileKey(page, 'hub-plan.html').click();
        await byId(page, 'file-delete').click();
        await shot('15-confirm');
        await open(page, '/roots/thor/artifacts');
        await fileKey(page, 'thor-bench.html').click();
        await shot('16-file-off');
        // a save whose answer is lost: the mark and the key are not sure
        await ctl({ roots: { loki: { rules: { incognito: true }, save: 'dropped' } } });
        await open(page, '/session/probe-run');
        // a tap before the root's rules are read only reads them: nothing is saved
        await expect(await bar(page)).toHaveAttribute('data-state', 'on');
        await byId(page, 'incognito-key').click();
        await expect(byId(page, 'incognito-mark')).toHaveAttribute('data-state', 'unsure');
        await shot('17-unsure');
        await ctl({ reset: true });
        homeFiles();
        await ctl({
          roots: {
            loki: { rules: { phone: { delete_artifacts: true } }, held: ['loki-notes.html'] },
          },
        });
        await open(page, '/roots/loki/artifacts');
        await fileKey(page, 'loki-notes.html').click();
        await byId(page, 'file-delete').click();
        await expect(byId(page, 'file-confirm')).toContainText('a copy stays on');
        await shot('18-copy');
        await byId(page, 'file-keep').click();
        await ctl({ roots: { loki: { write: 'never' } } });
        await byId(page, 'file-delete').click();
        await byId(page, 'file-delete-yes').click();
        await expect(byId(page, 'file-lost')).toBeVisible();
        await shot('19-lost');
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await context.close();
      });
    }
  }
});

/* ---------------- a lost answer is never "nothing was changed" ---------------- */

/** read a root's rules now, as coming back to the page does */
async function readAgain(page: Page, root: string) {
  const answered = page.waitForResponse((r) => r.url().includes(`/api/roots/${root}/permissions`));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await (await answered).finished();
  await page.waitForTimeout(300);
}

test('incognito turned off, the answer lost: never “nothing was saved”, the mark is not sure', async ({
  page,
}) => {
  await ctl({ roots: { loki: { rules: { incognito: true }, save: 'dropped' } } });
  await open(page, '/session/probe-run');
  const key = await bar(page);
  await expect(key).toHaveAttribute('data-state', 'on');
  await key.click();
  const note = byId(page, 'perms-note');
  await expect(note).toHaveText('loki did not answer — cannot tell if it was saved.');
  await expect(key).toHaveAttribute('data-state', 'unsure');
  await expect(key).toHaveAttribute('aria-pressed', 'mixed');
  const mark = byId(page, 'incognito-mark');
  await expect(mark).toHaveAttribute('aria-pressed', 'mixed');
  await expect(mark).not.toHaveClass(/\blit\b/);
  // home's copy of it (still "incognito") settles nothing
  await readAgain(page, 'loki');
  await expect(key).toHaveAttribute('data-state', 'unsure');
  // the root itself does: it saved it, and the line is gone
  await ctl({ roots: { loki: { offline: false, save: 'ok' } } });
  await readAgain(page, 'loki');
  await expect(key).toHaveAttribute('data-state', 'off');
  await expect(mark).toHaveCount(0);
  await expect(note).toHaveCount(0);
});

test('a lost rule change is read again: shown if it landed, “cannot tell” if not', async ({
  page,
}) => {
  await open(page, '/roots/loki/permissions');
  const error = byId(page, 'perms-error');
  const pressed = (name: string) =>
    expect(byId(page, `preset-${name}`)).toHaveAttribute('aria-pressed', 'true');
  await pressed('own');
  // done, answer lost (marked unknown) / done, connection closed (a plain 502): both read back
  for (const [save, preset] of [
    ['lost', 'closed'],
    ['cut', 'look'],
  ]) {
    await ctl({ roots: { loki: { save } } });
    await byId(page, `preset-${preset}`).click();
    await pressed(preset);
    await expect(byId(page, 'permissions-page')).not.toHaveAttribute('data-saving', '');
    await expect(error).toHaveCount(0);
  }
  await ctl({ roots: { loki: { save: 'never' } } });
  await byId(page, 'preset-open').click();
  await expect(error).toHaveText('loki did not answer — cannot tell if it was saved.');
  await pressed('look');
  await error.click();
  // the gateway gave up, or the request never came back: the same words
  for (const fail of ['504', 'abort']) {
    await page.route('**/api/roots/loki/permissions', (route) => {
      if (route.request().method() !== 'PATCH') return route.continue();
      return fail === 'abort' ? route.abort() : route.fulfill({ status: 504, body: 'timeout' });
    });
    await byId(page, 'preset-open').click();
    await expect(error).toHaveText('loki did not answer — cannot tell if it was saved.');
    await error.click();
    await page.unroute('**/api/roots/loki/permissions');
  }
  // only “it is off, nothing was sent” says nothing was saved
  await ctl({ roots: { loki: { save: 'ok' } } });
  await page.route('**/api/roots/loki/permissions', (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 503, json: { offline: true, error: 'loki is off' } })
      : route.continue()
  );
  await byId(page, 'preset-open').click();
  await expect(error).toHaveText('loki is off — nothing was saved.');
});

test('a lost rename or delete: the list is read again and says what is there', async ({ page }) => {
  await ctl({ roots: { loki: { rules: { phone: { delete_artifacts: true } } } } });
  await open(page, '/roots/loki/artifacts');
  const note = byId(page, 'file-lost');
  const del = async (name: string) => {
    await fileKey(page, name).click();
    await byId(page, 'file-delete').click();
    await byId(page, 'file-delete-yes').click();
  };
  // not done: it cannot tell, and the file is still there
  await ctl({ roots: { loki: { write: 'never' } } });
  await del('loki-notes.html');
  await expect(note).toHaveText(
    'loki did not answer — cannot tell if loki-notes.html was deleted.'
  );
  await expect(byId(page, 'file-error')).toHaveCount(0);
  await note.click();

  // renamed, answer lost: the panel goes with the old name, the line stays
  await ctl({ roots: { loki: { write: 'lost' } } });
  await byId(page, 'file-rename').click();
  await byId(page, 'file-name').fill('notes.html');
  await byId(page, 'file-save').click();
  await expect(note).toHaveText('loki did not answer, but its list now shows notes.html.');
  await expect(fileKey(page, 'notes.html')).toBeVisible();
  await note.click();

  // deleted, connection closed
  await ctl({ roots: { loki: { write: 'cut' } } });
  await del('notes.html');
  await expect(note).toHaveText('loki did not answer, but notes.html is no longer in its list.');
  await expect(fileKey(page, 'notes.html')).toHaveCount(0);
  await note.click();

  // the request never came back at all
  await page.route('**/api/roots/loki/artifacts/**', (route) =>
    route.request().method() === 'DELETE' ? route.abort() : route.continue()
  );
  await del('probe-results.html');
  await expect(note).toHaveText(
    'loki did not answer — cannot tell if probe-results.html was deleted.'
  );
});

test('a root found off before anything was sent: “nothing was renamed”', async ({ page }) => {
  await open(page, '/roots/loki/artifacts');
  await fileKey(page, 'loki-notes.html').click();
  await byId(page, 'file-rename').click();
  await byId(page, 'file-name').fill('notes.html');
  await ctl({ roots: { loki: { offline: true } } });
  await byId(page, 'file-save').click();
  await expect(byId(page, 'file-error')).toHaveText('loki is off — nothing was renamed.');
});

/* ---------------- a copy on home stays ---------------- */

test('delete and rename say that a copy stays on home, under home’s own name', async ({ page }) => {
  await ctl({
    homeLabel: 'workshop',
    roots: { loki: { rules: { phone: { delete_artifacts: true } }, held: ['loki-notes.html'] } },
  });
  await open(page, '/roots/loki/artifacts');
  await fileKey(page, 'loki-notes.html').click();
  await byId(page, 'file-delete').click();
  const confirm = byId(page, 'file-confirm');
  await expect(confirm).toContainText(
    'Delete loki-notes.html? It goes from loki; a copy stays on workshop.'
  );
  await expect(confirm).not.toContainText('for good');
  await byId(page, 'file-keep').click();
  await byId(page, 'file-rename').click();
  await expect(byId(page, 'file-copy')).toHaveText('A copy stays on workshop under the old name.');
  await byId(page, 'file-cancel').click();

  // home says it holds none: gone for good, and nothing about copies
  await ctl({ roots: { loki: { held: [] } } });
  await byId(page, 'file-delete').click();
  await expect(confirm).toContainText('Delete loki-notes.html? It is gone for good.');
  await byId(page, 'file-keep').click();

  // home cannot say: no promise beyond the root itself
  await page.route('**/api/roots/loki/artifacts/**', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.continue()
  );
  await byId(page, 'file-delete').click();
  await expect(confirm).toContainText('It is gone from loki for good.');
});

/* ---------------- reads that keep failing ---------------- */

test('three failed reads in a row: the incognito mark says it is not sure', async ({ page }) => {
  await ctl({ roots: { loki: { rules: { incognito: true } } } });
  // only the reads this test asks for
  await page.addInitScript(() => {
    window.setInterval = (() => 0) as unknown as typeof window.setInterval;
  });
  await open(page, '/session/probe-run');
  const mark = byId(page, 'incognito-mark');
  await expect(mark).toHaveAttribute('data-state', 'on');
  await ctl({ roots: { loki: { read: 'fail' } } });
  await readAgain(page, 'loki');
  await readAgain(page, 'loki');
  await expect(mark).toHaveAttribute('data-state', 'on');
  await readAgain(page, 'loki');
  await expect(mark).toHaveAttribute('data-state', 'unsure');
  await expect(mark).toHaveAttribute('aria-pressed', 'mixed');
  await expect(mark).not.toHaveClass(/\blit\b/);
  await ctl({ roots: { loki: { read: 'ok' } } });
  await readAgain(page, 'loki');
  await expect(mark).toHaveAttribute('data-state', 'on');
  await expect(mark).toHaveClass(/\blit\b/);
});

for (const ui of ['plain', 'soft', 'edge'] as const) {
  test(`not sure looks not sure, on the mark and on the key (${ui})`, async ({ page }) => {
    await wear(page, ui);
    await ctl({ roots: { loki: { rules: { incognito: true }, save: 'dropped' } } });
    await open(page, '/session/probe-run');
    const key = await bar(page);
    await expect(key).toHaveAttribute('data-state', 'on');
    await key.click();
    await expect(key).toHaveAttribute('data-state', 'unsure');
    for (const el of [key, byId(page, 'incognito-mark')]) {
      await expect(el).toHaveCSS('border-top-style', 'dashed');
      await expect(el).toHaveCSS('border-top-width', '1px');
    }
  });
}
