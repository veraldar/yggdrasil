import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';

/** The app half against REAL brains (mock model, fake harnesses, no live unit): home and lab, and
 *  between them doors like the trunk's, which pass only content-type and x-ygg-peer — so the phone's
 *  door header is lost on the way and home's owner mark has to do its work. What the screen says is
 *  checked against what the brains then allow. Stack: playwright.permissions-real.config.ts
 *    E2E_PERMS_BRAIN_BIN  the brain with permissions (required)
 *    E2E_PERMS_OLD_BIN    a brain from before them: the "needs an update" test */

const BIN = process.env.E2E_PERMS_BRAIN_BIN || '';
const OLD = process.env.E2E_PERMS_OLD_BIN || '';
const P = Number(process.env.E2E_PERMS_REAL_PORT || 18740);
const PORT = { mock: P, home: P + 1, lab: P + 2, toLab: P + 3, toHome: P + 4, app: P + 9 };
const APP_DIR = path.resolve(process.env.E2E_PERMS_APP_DIR || path.join(__dirname, '..'));
const TREE = path.join(__dirname, '..', '..');
const DOOR = 'e2e-door-word';
const PEER = 'e2e-peer-token';
const BASE = `http://127.0.0.1:${PORT.app}`;

let tmp = '';
const procs = new Map<string, ChildProcess>();
const doors: http.Server[] = [];

function run(name: string, cmd: string, args: string[], env: Record<string, string>, cwd: string) {
  const log = openSync(path.join(tmp, `${name}.log`), 'a');
  procs.set(
    name,
    spawn(cmd, args, { cwd, env: env as NodeJS.ProcessEnv, stdio: ['ignore', log, log] })
  );
}
async function stop(name: string) {
  const p = procs.get(name);
  if (!p) return;
  procs.delete(name);
  const gone = new Promise((ok) => p.once('exit', ok));
  p.kill('SIGKILL'); // our own child, by handle
  await gone;
}

/** one direction of the trunk */
/** what the way to lab does with the next rule or file change: lose its `answer`, or lose it and
 *  stay `down` (lab has done the work both times) */
const way = { lose: '' as '' | 'answer' | 'link', down: false };
function door(port: number, from: string, to: number) {
  const s = http.createServer((req, res) => {
    const toLab = from === 'home';
    if (toLab && way.down) return void req.socket.destroy();
    const lose =
      toLab && req.method !== 'GET' && /\/(permissions|artifacts)/.test(req.url || '')
        ? way.lose
        : '';
    const headers: Record<string, string> = {
      host: `127.0.0.1:${to}`,
      'x-ygg-via': 'wg',
      'x-ygg-from': from,
      connection: 'close',
    };
    for (const k of ['content-type', 'content-length', 'x-ygg-peer']) {
      const v = req.headers[k];
      if (typeof v === 'string') headers[k] = v;
    }
    const up = http.request(
      { host: '127.0.0.1', port: to, path: req.url, method: req.method, headers },
      (r) => {
        if (lose) {
          r.resume();
          r.on('end', () => {
            way.down = lose === 'link';
            way.lose = '';
            res.socket?.destroy();
          });
          return;
        }
        res.writeHead(r.statusCode || 502, r.headers);
        r.pipe(res);
      }
    );
    up.on('error', () => {
      res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  doors.push(s);
  return new Promise<void>((ok, no) => {
    s.once('error', no);
    s.listen(port, '127.0.0.1', () => ok());
  });
}

async function call(port: number, method: string, url: string, body?: unknown, h: object = {}) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...h },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await r.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: r.status, body: json };
  } catch (e) {
    return { status: 0, body: { error: String(e) } as any };
  }
}
/** the owner's phone, at home */
const phone = (method: string, url: string, body?: unknown) =>
  call(PORT.home, method, url, body, { 'x-ygg-door': DOOR });
/** what home's brain sends lab for one of home's agents (no owner mark) */
const homeAgentOnLab = (method: string, url: string) =>
  call(PORT.toLab, method, url, undefined, { 'x-ygg-peer': PEER });
/** what lab's brain sends home */
const labOnHome = (method: string, url: string) =>
  call(PORT.toHome, method, url, undefined, { 'x-ygg-peer': PEER });

const dirOf = (name: string) => path.join(tmp, name);
const artifact = (root: string, name: string) => path.join(dirOf(root), 'work', 'artifacts', name);
const page_ = (t: string) =>
  `<!doctype html><meta charset="utf-8"><title>${t}</title><h1>${t}</h1>`;

async function brain(name: 'home' | 'lab', bin = BIN) {
  await stop(name);
  const d = dirOf(name);
  for (const sub of ['work/artifacts', 'data', 'home', 'claude']) {
    mkdirSync(path.join(d, sub), { recursive: true });
  }
  const roles = Object.fromEntries(
    ['lead', 'build', 'fix', 'review', 'research'].map((r) => [
      r,
      { harness: 'claude', model: 'opus' },
    ])
  );
  writeFileSync(path.join(d, 'agents.json'), JSON.stringify({ agent: roles }));
  const other =
    name === 'home' ? `lab=http://127.0.0.1:${PORT.toLab}` : `home=http://127.0.0.1:${PORT.toHome}`;
  run(
    name,
    bin,
    [],
    {
      HOME: path.join(d, 'home'),
      PATH: `${path.join(TREE, 'sim/fake-harness')}:${process.env.PATH}`,
      LANG: 'C.UTF-8',
      YGG_UPSTREAM_BASE_URL: `http://127.0.0.1:${PORT.mock}`,
      YGG_UPSTREAM_STYLE: 'anthropic',
      YGG_UPSTREAM_API_KEY: 'mock',
      YGG_UPSTREAM_MODEL: 'mock',
      YGG_WAKE_DEBOUNCE_MS: '400',
      YGG_PEER_TOKEN: PEER,
      YGG_DOOR_TOKEN: DOOR,
      YGG_LISTEN: `127.0.0.1:${PORT[name]}`,
      YGG_DATA_DIR: path.join(d, 'data'),
      YGG_PROFILES: path.join(d, 'agents.json'),
      YGG_PROJECT_DIR: path.join(d, 'work'),
      CLAUDE_CONFIG_DIR: path.join(d, 'claude'),
      YGG_ROOT_NAME: name,
      YGG_PEERS: other,
      ...(name === 'lab' ? { YGG_ROOT_MAIN: '1', YGG_HOME_ROOT: 'home' } : {}),
    },
    tmp
  );
  await expect
    .poll(async () => (await call(PORT[name], 'GET', '/root')).status, { timeout: 30_000 })
    .toBe(200);
}

// E2E_PERMS_EACH: every test on its own (a failure gets a fresh pair of roots), for the red arm
test.describe.configure({ mode: process.env.E2E_PERMS_EACH ? 'default' : 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  expect(BIN && existsSync(BIN), 'E2E_PERMS_BRAIN_BIN').toBeTruthy();
  tmp = mkdtempSync(path.join(os.tmpdir(), 'perms-real-'));
  run(
    'mock',
    'python3',
    [path.join(TREE, 'root/mock/mock_upstream.py'), String(PORT.mock)],
    { PATH: process.env.PATH || '' },
    tmp
  );
  await door(PORT.toLab, 'home', PORT.lab);
  await door(PORT.toHome, 'lab', PORT.home);
  await brain('home');
  await brain('lab');
  for (const [root, name] of [
    ['home', 'home-plan.html'],
    ['lab', 'lab-notes.html'],
    ['lab', 'lab-bench.html'],
  ]) {
    writeFileSync(artifact(root, name), page_(name));
  }
  const made = await phone('POST', '/session', { title: 'bench run', root: 'lab' });
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  run(
    'app',
    process.execPath,
    ['server.mjs'],
    {
      PATH: process.env.PATH || '',
      HOME: path.join(tmp, 'app'),
      NODE_ENV: 'production',
      PORT: String(PORT.app),
      HOST: '127.0.0.1',
      OPENCODE_URL: `http://127.0.0.1:${PORT.home}`,
      BIFROST_AUTH: 'tailnet',
      BIFROST_OBS: 'off',
      ARTIFACTS_DIR: path.join(dirOf('home'), 'work', 'artifacts'),
      YGG_DOOR_TOKEN: DOOR,
    },
    APP_DIR
  );
  await expect
    .poll(async () => (await call(PORT.app, 'GET', '/api/build')).status, { timeout: 30_000 })
    .toBe(200);
});

test.afterAll(async () => {
  for (const name of [...procs.keys()]) await stop(name);
  for (const s of doors) {
    s.closeAllConnections();
    s.close();
  }
  if (tmp && !process.env.E2E_PERMS_KEEP) rmSync(tmp, { recursive: true, force: true });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
  });
});

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) {
    for (const n of ['app', 'home', 'lab']) {
      console.log(`${n}.log:\n${readFileSync(path.join(tmp, `${n}.log`), 'utf8').slice(-2000)}`);
    }
  }
});

const open = (page: Page, url: string) => page.goto(`${BASE}${url}`);
const byId = (page: Page, id: string) => page.getByTestId(id);
const cell = (page: Page, kind: string, verb: string) => byId(page, `cell-${kind}-${verb}`);
const fileKey = (page: Page, name: string) => page.getByRole('button', { name: `keys of ${name}` });
async function bar(page: Page) {
  const key = byId(page, 'incognito-key');
  if (!(await key.isVisible())) await page.getByRole('button', { name: /more/i }).first().click();
  await expect(key).toBeVisible();
  return key;
}

test('a joined root’s rule set from the phone is the rule that root enforces', async ({ page }) => {
  await open(page, '/roots/lab/settings');
  await expect(byId(page, 'permissions-rule')).toHaveText('its own', { timeout: 30_000 });
  await byId(page, 'permissions-link').click();
  await expect(byId(page, 'preset-own')).toHaveAttribute('aria-pressed', 'true');
  expect((await homeAgentOnLab('GET', '/file/artifacts')).status).toBe(200);

  await byId(page, 'phone-row').click(); // the screen is live
  await expect(byId(page, 'phone-open')).toBeVisible();
  const home = page.locator('[data-testid="pair-row"][data-pair="home"]');
  await expect(home).toContainText('open · deletes no artifacts');
  await home.click();
  await byId(page, 'preset-closed').click();
  await expect(byId(page, 'preset-closed')).toHaveAttribute('aria-pressed', 'true');
  const refused = await homeAgentOnLab('GET', '/file/artifacts');
  expect(refused.status, JSON.stringify(refused.body)).toBe(403);

  await byId(page, 'pair-default').click();
  await expect(byId(page, 'preset-open')).toHaveAttribute('aria-pressed', 'true');
  expect((await homeAgentOnLab('GET', '/file/artifacts')).status).toBe(200);
});

test('one cell of the home root’s own table', async ({ page }) => {
  await open(page, '/roots/home/permissions');
  await expect(cell(page, 'sessions', 'get')).toHaveText('all', { timeout: 30_000 });
  await cell(page, 'artifacts', 'get').click();
  await byId(page, 'choice-none').click();
  await expect(cell(page, 'artifacts', 'get')).toHaveText('none');
  expect((await labOnHome('GET', '/file/artifacts')).status).toBe(403);
  await byId(page, 'preset-own').click();
  await expect(cell(page, 'artifacts', 'get')).toHaveText('all');
  expect((await labOnHome('GET', '/file/artifacts')).status).toBe(200);
});

test('incognito from the ⋮ bar closes home; the phone still sees everything', async ({ page }) => {
  await open(page, '/session/main');
  const key = await bar(page);
  await expect(key).toHaveAttribute('data-state', 'off', { timeout: 30_000 });
  await key.click();
  await expect(key).toHaveAttribute('data-state', 'on');
  await expect(byId(page, 'incognito-mark')).toBeVisible();
  expect((await labOnHome('GET', '/file/artifacts')).status).toBe(403);
  // an agent on this computer may not read or change the rules
  expect((await call(PORT.home, 'GET', '/permissions')).status).toBe(403);
  expect((await call(PORT.home, 'PATCH', '/permissions', { incognito: false })).status).toBe(403);
  await byId(page, 'incognito-mark').click();
  await expect(byId(page, 'incognito-mark')).toHaveCount(0);
  expect((await labOnHome('GET', '/file/artifacts')).status).toBe(200);
});

test('an incognito joined root: its sessions and files stay on the phone', async ({ page }) => {
  await open(page, '/roots/lab/permissions');
  await expect(byId(page, 'preset-own')).toBeVisible({ timeout: 30_000 });
  const set = await phone('PATCH', '/root/lab/permissions', { incognito: true });
  expect(set.status, JSON.stringify(set.body)).toBe(200);
  await expect(byId(page, 'perms-incognito')).toBeVisible({ timeout: 20_000 });
  // home's agents are shut out, by name and by list
  expect((await homeAgentOnLab('GET', '/file/artifacts')).status).toBe(403);
  expect((await homeAgentOnLab('GET', '/session')).status).toBe(403);
  const agents = await call(PORT.home, 'GET', '/session');
  expect(JSON.stringify(agents.body)).not.toContain('bench run');
  // the phone's list has its sessions: asked for one made after the switch, which no list the app
  // kept from before it can hold (with 'bench run' alone this passed without the door too)
  const late = await phone('POST', '/session', { title: 'night run', root: 'lab' });
  expect(late.status, JSON.stringify(late.body)).toBeLessThan(300);
  await expect
    .poll(async () => (await page.request.get(`${BASE}/api/session`)).text(), { timeout: 20_000 })
    .toContain('night run');

  await open(page, '/artifacts');
  await byId(page, 'artifacts-all-roots').click();
  await expect(byId(page, 'incognito-files')).toContainText('lab is incognito · 2 files', {
    timeout: 20_000,
  });
  await expect(fileKey(page, 'lab-notes.html')).toHaveCount(0);
  await byId(page, 'incognito-files').click();
  await expect(fileKey(page, 'lab-notes.html')).toBeVisible();
});

test('a joined root’s file: renamed there, deleted only once that is turned on', async ({
  page,
}) => {
  await open(page, '/roots/lab/artifacts');
  await fileKey(page, 'lab-notes.html').click();
  await expect(byId(page, 'file-delete')).toHaveCount(0);
  await byId(page, 'file-rename').click();
  await byId(page, 'file-name').fill('lab-bench.html');
  await byId(page, 'file-save').click();
  await expect(byId(page, 'file-error')).toContainText('taken');
  await byId(page, 'file-name').fill('lab-results.html');
  await byId(page, 'file-save').click();
  await expect.poll(() => existsSync(artifact('lab', 'lab-results.html'))).toBe(true);
  expect(existsSync(artifact('lab', 'lab-notes.html'))).toBe(false);
  await expect(byId(page, 'file-title')).toContainText('lab-results.html');

  await open(page, '/roots/lab/permissions');
  await byId(page, 'phone-row').click();
  await byId(page, 'phone-delete-on').click();
  await expect(byId(page, 'phone-row')).toContainText('delete artifacts: on');
  await open(page, '/roots/lab/artifacts');
  await fileKey(page, 'lab-results.html').click();
  await byId(page, 'file-delete').click();
  await byId(page, 'file-delete-yes').click();
  await expect.poll(() => existsSync(artifact('lab', 'lab-results.html'))).toBe(false);
  await expect(fileKey(page, 'lab-results.html')).toHaveCount(0);
  await expect(fileKey(page, 'lab-bench.html')).toBeVisible();
});

test('a home file: renamed and deleted by the home brain', async ({ page }) => {
  await open(page, '/artifacts');
  await byId(page, 'artifacts-this-root').click();
  await fileKey(page, 'home-plan.html').click();
  await byId(page, 'file-rename').click();
  await byId(page, 'file-name').fill('home-plan-2.html');
  await byId(page, 'file-save').click();
  await expect.poll(() => existsSync(artifact('home', 'home-plan-2.html'))).toBe(true);
  expect((await phone('PATCH', '/permissions', { phone: { delete_artifacts: true } })).status).toBe(
    200
  );
  await page.reload();
  await fileKey(page, 'home-plan-2.html').click();
  await byId(page, 'file-delete').click();
  await byId(page, 'file-delete-yes').click();
  await expect.poll(() => existsSync(artifact('home', 'home-plan-2.html'))).toBe(false);
});

test('an unreadable rules file on a joined root, and setting it again', async ({ page }) => {
  writeFileSync(path.join(dirOf('lab'), 'data', 'permissions.json'), '{ not json');
  await open(page, '/roots/lab/permissions');
  await expect(byId(page, 'perms-unreadable')).toBeVisible({ timeout: 30_000 });
  await expect(cell(page, 'artifacts', 'get')).toHaveText('none');
  expect((await homeAgentOnLab('GET', '/file/artifacts')).status).toBe(403);
  await byId(page, 'preset-own').click();
  await expect(byId(page, 'perms-unreadable')).toHaveCount(0);
  await expect(cell(page, 'artifacts', 'get')).toHaveText('all');
  expect((await homeAgentOnLab('GET', '/file/artifacts')).status).toBe(200);
});

test('a joined root that is off: last known rules, read-only; an incognito key that says why', async ({
  page,
}) => {
  await open(page, '/roots/lab/permissions');
  await expect(byId(page, 'preset-own')).toBeEnabled({ timeout: 30_000 });
  await stop('lab');
  await expect(byId(page, 'perms-off')).toContainText('lab is off · last seen', {
    timeout: 40_000,
  });
  await expect(cell(page, 'artifacts', 'get')).toHaveText('all');
  await expect(byId(page, 'preset-closed')).toBeDisabled();
  // the stand-in door takes the call and cannot pass it on: to home it left and got no answer, so
  // it says nobody can tell, not “off, nothing was changed”
  const patch = await phone('PATCH', '/root/lab/permissions', { incognito: true });
  expect(patch.status, JSON.stringify(patch.body)).toBe(502);
  expect(patch.body.unknown).toBe(true);
  await brain('lab');
  await expect(byId(page, 'preset-closed')).toBeEnabled({ timeout: 40_000 });
  // nothing had been waiting for it
  await expect(byId(page, 'preset-own')).toHaveAttribute('aria-pressed', 'true');
  await expect(byId(page, 'perms-incognito')).toHaveCount(0);
});

test('lab saves, the answer is lost on the way: home and the app say “cannot tell”', async ({
  page,
}) => {
  const closed = await phone('PATCH', '/root/lab/permissions', { incognito: true });
  expect(closed.status, JSON.stringify(closed.body)).toBe(200);
  await open(page, '/roots/lab/permissions');
  const mark = byId(page, 'incognito-mark');
  await expect(mark).toHaveAttribute('data-state', 'on', { timeout: 30_000 });
  way.lose = 'link';
  await mark.click();
  await expect(byId(page, 'perms-error')).toHaveText(
    'lab did not answer — cannot tell if it was saved.',
    { timeout: 30_000 }
  );
  await expect(mark).toHaveAttribute('data-state', 'unsure');
  // it did save it: “nothing was saved” would have been false, and lab open
  expect((await call(PORT.lab, 'GET', '/root')).body.incognito).toBe(false);
  way.down = false;
  await expect(mark).toHaveCount(0, { timeout: 40_000 });
  await expect(byId(page, 'perms-error')).toHaveCount(0);
});

test('a lost answer to a delete, and a copy that stays on home', async ({ page }) => {
  const on = await phone('PATCH', '/root/lab/permissions', { phone: { delete_artifacts: true } });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  for (const name of ['lab-gone.html', 'lab-both.html']) {
    writeFileSync(artifact('lab', name), page_(name));
  }
  await open(page, '/roots/lab/artifacts');
  await expect(fileKey(page, 'lab-gone.html')).toBeVisible({ timeout: 30_000 });
  // home now holds a copy of one of them
  writeFileSync(artifact('home', 'lab-both.html'), page_('lab-both.html'));

  await fileKey(page, 'lab-gone.html').click();
  await byId(page, 'file-delete').click();
  await expect(byId(page, 'file-confirm')).toContainText('It is gone for good.');
  way.lose = 'answer';
  await byId(page, 'file-delete-yes').click();
  await expect(byId(page, 'file-lost')).toHaveText(
    'lab did not answer, but lab-gone.html is no longer in its list.',
    { timeout: 40_000 }
  );
  expect(existsSync(artifact('lab', 'lab-gone.html'))).toBe(false);
  await byId(page, 'file-lost').click();

  await fileKey(page, 'lab-both.html').click();
  await byId(page, 'file-delete').click();
  await expect(byId(page, 'file-confirm')).toContainText(
    'It goes from lab; a copy stays on home.',
    {
      timeout: 20_000,
    }
  );
  await byId(page, 'file-delete-yes').click();
  await expect(byId(page, 'file-panel')).toHaveCount(0);
  // and that is what happens
  expect(existsSync(artifact('lab', 'lab-both.html'))).toBe(false);
  expect(existsSync(artifact('home', 'lab-both.html'))).toBe(true);
});

test('a joined root older than permissions says it needs an update', async ({ page }) => {
  test.skip(!OLD, 'E2E_PERMS_OLD_BIN');
  await brain('lab', OLD);
  await open(page, '/roots/lab/permissions');
  await expect(byId(page, 'perms-unsupported')).toContainText('lab needs an update', {
    timeout: 40_000,
  });
  await expect(byId(page, 'perms-table')).toHaveCount(0);
});
