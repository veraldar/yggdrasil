import {
  type APIRequestContext,
  type Locator,
  type Page,
  type Response,
  expect,
} from '@playwright/test';
import { homePathOf } from '../lib/home-path-of';

/** The home screen's address on the rig under test: `/<home root's name>` (`/` is the door's
 *  address and, once the door was walked, forwards to the roots list — owner 11-26).
 *  `base` = the origin when the request context has no baseURL of its own. */
export async function homePath(request: APIRequestContext, base = ''): Promise<string> {
  const res = await request.get(`${base}/api/roots`);
  if (!res.ok()) throw new Error("home root's name unknown");
  const tree = (await res.json()) as { home?: { name?: string | null } | null };
  if (!tree.home?.name) throw new Error("home root's name unknown");
  return homePathOf(tree.home.name);
}

/** Open the home screen (what `page.goto('/')` meant before the roots page existed). */
export async function gotoHome(
  page: Page,
  base = '',
  options?: Parameters<Page['goto']>[1]
): Promise<Response | null> {
  return page.goto(`${base}${await homePath(page.request, base)}`, options);
}

/** the home root's name as the app on this device stored it — no request of the test's own */
export async function gotoHomeOnDevice(page: Page, base = ''): Promise<void> {
  // a tab that has not loaded the app yet: the bare address first — a walked device lands on the
  // roots list, which stores the home root's name
  if (!/^https?:/.test(page.url())) {
    await page.goto(`${base}/`);
    await page.waitForURL((u) => u.pathname.replace(/\/$/, '') === '/roots');
  }
  let name = '';
  await expect
    .poll(
      async () =>
        (name =
          (await page.evaluate(() => localStorage.getItem('oz-home-root')).catch(() => null)) ||
          ''),
      { timeout: 30_000 }
    )
    .not.toBe('');
  await page.goto(`${base}${homePathOf(name)}`);
}

/** The landing of a pairing on a device that walked the door: `<base>/` forwards to the roots
 *  list (`/roots`, the server drops the trailing slash). `waitForURL(rootsLanding(AP))`. */
export const rootsLanding =
  (base: string) =>
  (u: URL): boolean =>
    u.href.replace(/\/$/, '') === `${base}/roots`;

/** The home screen is up: its header names the home root (it said BIFROST until the header became
 *  trunk · name · artifacts …, 12-24). The name is the one in the address, so a rig may call it anything. */
export async function expectHomeTitle(page: Page, options?: { timeout?: number }): Promise<void> {
  const path = new URL(page.url()).pathname.replace(/\/$/, '');
  const title = page.getByTestId('home-title');
  await expect(title).toBeVisible(options);
  await expect
    .poll(async () => homePathOf(((await title.textContent()) || '').trim()), {
      timeout: options?.timeout ?? 20_000,
    })
    .toBe(path);
}

/** A row that stands still: on /settings the skin and voice blocks load above the rows and push them
 *  down, so a tap aimed at the first place lands on something else. (Name the link as `a[…]`: until the home root's
 *  name is known the row is a <span> with the same id, and a tap on it does nothing.) Waits until it has not moved for 1 s. */
export async function settled(row: Locator): Promise<Locator> {
  let last = '';
  let since = Date.now();
  await expect
    .poll(
      async () => {
        const b = await row.boundingBox();
        const now = b ? `${b.x},${b.y},${b.width},${b.height}` : '';
        if (!now || now !== last) {
          last = now;
          since = Date.now();
        }
        return Date.now() - since;
      },
      { timeout: 20_000, intervals: [100] }
    )
    .toBeGreaterThan(1000);
  return row;
}
