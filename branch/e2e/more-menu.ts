import { type Page } from '@playwright/test';

/** rev 2.7 header (addendum 15): a session's details / context / search / settings keys live behind ⋮, closed by default.
 *  These open it (if it is closed) and tap one of them. */
export async function openMore(page: Page) {
  if (!(await page.getByTestId('more-menu').count())) await page.getByTestId('more-key').tap();
  await page.getByTestId('more-menu').waitFor();
}
export async function tapMore(
  page: Page,
  testId: 'head-toggle' | 'ctx-key' | 'search-key' | 'settings-key'
) {
  await openMore(page);
  await page.getByTestId(testId).tap();
}
