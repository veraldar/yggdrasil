import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { join } from 'path';
import { type Page, expect, test } from '@playwright/test';
import { opened, openedUrl } from './opened';

/** R1227-33 on sim/roots-page-e2e.sh (two real brains, home and lab), 360 px: each root's list has its own files only,
 *  every file names its root, "all roots" has them all, and a copy's old link still opens. */
const TOKEN = process.env.PW_DEVICE_TOKEN || '';
const STATE = process.env.PW_RIG_STATE || '';
const OUT = process.env.PW_SHOTS || '';
test.skip(!TOKEN || !STATE, 'needs the roots-page rig');

const tag = Date.now().toString(36);
const N = {
  plan: `plan-${tag}.html`, // home's own
  faces: `faces-${tag}.html`, // home's, copied to the lab
  arm: `arm-${tag}.html`, // the lab's, copied to home (the publish script)
  bench: `bench-${tag}.html`, // the lab's own
};
const put = (root: 'home' | 'lab', name: string, ago: number) => {
  const dir = join(STATE, root, 'artifacts');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `<!doctype html><h1>${name}</h1>`);
  const at = Date.now() / 1000 - ago;
  utimesSync(join(dir, name), at, at);
};

// the specs after this one count the files of these two roots
test.afterAll(() => {
  if (!STATE) return;
  for (const root of ['home', 'lab'])
    for (const n of Object.values(N)) rmSync(join(STATE, root, 'artifacts', n), { force: true });
});

const cards = (page: Page) =>
  page.getByTestId('artifact-card').evaluateAll(
    (els, t) =>
      els
        .map((e) => [
          e.getAttribute('data-name') || '',
          e.querySelector('[data-testid=artifact-root]')?.textContent || '',
        ])
        .filter(([n]) => n.includes(t))
        .map((x) => x.join(' @ '))
        .sort(),
    tag
  );
const shot = (page: Page, name: string) =>
  OUT && page.screenshot({ path: join(OUT, `${name}.png`) });
const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test('each root lists its own artifacts, all roots lists every one with its root', async ({
  page,
}) => {
  test.setTimeout(90_000);
  put('home', N.plan, 30);
  put('home', N.faces, 300);
  put('lab', N.faces, 60);
  put('lab', N.arm, 21);
  put('home', N.arm, 20);
  put('lab', N.bench, 40);
  const base = new URL(test.info().project.use.baseURL || 'http://127.0.0.1:18620');
  await page
    .context()
    .addCookies([
      { name: 'bifrost_device', value: TOKEN, domain: base.hostname, path: '/', httpOnly: true },
    ]);

  const home = [`${N.faces} @ home`, `${N.plan} @ home`];
  const lab = [`${N.arm} @ lab`, `${N.bench} @ lab`];
  await page.goto('/artifacts');
  await expect.poll(() => cards(page), { timeout: 20_000 }).toEqual(home);
  await fits(page);
  await shot(page, 'owners-1-home');

  await page.getByTestId('artifacts-all-roots').click();
  // in the first answer, not at the next look 8 s later: the lab stood there as "off" until it was polled
  await expect.poll(() => cards(page), { timeout: 6_000 }).toEqual([...home, ...lab].sort());
  await fits(page);
  await shot(page, 'owners-2-all');
  // as rows too
  await page.getByRole('button', { name: /^all( \d+)?$/ }).click();
  await expect(page.locator(`[data-name="${N.arm}"]`).getByTestId('artifact-root')).toHaveText(
    'lab'
  );
  await fits(page);
  await shot(page, 'owners-3-all-rows');
  // a lab page opens from the lab, and back is the view it was opened from
  await page.locator(`[data-name="${N.bench}"]`).click();
  await expect(page).toHaveURL(openedUrl(N.bench));
  expect(new URL(page.url()).searchParams.get('root')).toBe('lab');
  await expect(opened(page).getByRole('heading', { name: N.bench })).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('artifacts-all-roots')).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/roots/lab/artifacts');
  await expect.poll(() => cards(page), { timeout: 20_000 }).toEqual(lab);
  await fits(page);
  await shot(page, 'owners-4-lab');

  // the copy at home is not in home's list, its link opens all the same
  const r = await page.request.get(`/api/artifact/${N.arm}`);
  expect(r.status()).toBe(200);
  expect(await r.text()).toContain(N.arm);
});
