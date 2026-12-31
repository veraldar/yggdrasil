import type { Page } from '@playwright/test';

/** An artifact opened on its own: always the app's view of it, the file in a frame over the comment field
 *  and "send back" (lib/artifact-comments, opensOnItsOwn). */
export const openedUrl = (name: string) =>
  new RegExp(`/artifacts/comments\\?name=${name.replace(/\./g, '\\.')}(&|$)`);
/** the page itself, inside the view */
export const opened = (page: Page) => page.frameLocator('iframe[data-testid=comments-page]');
/** the sealed frame of a live page: the view → the app's envelope → the page */
export const sealedFrame = (page: Page) => opened(page).locator('iframe');
/** the headers the view's frame asks with */
export const FRAME = { 'sec-fetch-dest': 'iframe', accept: 'text/html' };
