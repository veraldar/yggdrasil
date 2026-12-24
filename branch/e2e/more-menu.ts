import { type Page } from '@playwright/test';

/** rev 2.9 (addendum 17): ⋮ opens the session bar (icon keys, aria-labels, no text), the header row's next sibling.
 *  These open it (if it is closed) and press one of its keys (click: works with and without touch); a key folds the bar. */
export async function openMore(page: Page) {
  if (!(await page.getByRole('navigation', { name: 'session keys' }).count()))
    await page.getByTestId('more-key').click();
  await page.getByRole('navigation', { name: 'session keys' }).waitFor();
}
export async function tapMore(
  page: Page,
  testId: 'head-toggle' | 'ctx-key' | 'search-key' | 'settings-key'
) {
  await openMore(page);
  await page.getByTestId(testId).click();
}

/** MAIN's own session settings (rev 2.9, addendum 17): MAIN's bar key 4 opens the root's settings, whose "MAIN's session ›" row leads there */
export async function openMainSessionSettings(page: Page) {
  await tapMore(page, 'settings-key');
  await page.getByTestId('main-session-link').click();
}
