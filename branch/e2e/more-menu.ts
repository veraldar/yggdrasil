import { type Page } from '@playwright/test';

/** rev 3.0: ⋮ opens the session bar (incognito · log · context: icon keys, aria-labels, no text), the header row's next sibling.
 *  These open it (if it is closed) and press one of its keys (click: works with and without touch); a key folds the bar.
 *  Search is a key of the header row (addendum 22 C1), not of the bar. */
export async function openMore(page: Page) {
  if (!(await page.getByRole('navigation', { name: 'session keys' }).count()))
    await page.getByTestId('more-key').click();
  await page.getByRole('navigation', { name: 'session keys' }).waitFor();
}
export async function tapMore(
  page: Page,
  testId: 'head-toggle' | 'ctx-key'
) {
  await openMore(page);
  await page.getByTestId(testId).click();
}

/** a session's settings (rev 3.0, as on tree-next): the name in its header is the link — on MAIN too, whose header names its root */
export async function openSessionSettings(page: Page) {
  await page.getByRole('link', { name: 'session settings', exact: true }).click();
}
/** MAIN's own session settings: the same tap */
export const openMainSessionSettings = openSessionSettings;
