/** A link in an artifact page leaves the comment view: opened inside the frame, the next page got this page's
 *  boxes and name, and an answer on it went to this page's session. Run with e2e/artifact-comments.spec.ts, on the
 *  same twin (playwright.artifact-comments.config.ts). */
import { rmSync, writeFileSync } from 'fs';
import path from 'path';
import { type Page, expect, test } from '@playwright/test';
import { opened, openedUrl } from './opened';

const ART = process.env.AC_ARTIFACTS || '';
const RUN = Date.now().toString(36);
const ONE = `ac-link1-${RUN}.html`;
const TWO = `ac-link2-${RUN}.html`;
const WHOLE = `ac-link3-${RUN}.html`;
const PIC = `ac-link-${RUN}.svg`;

const radio = (p: string, v: string) =>
  `<label><input type="radio" name="${p}" data-answer="${p}" value="${v}">${v}</label>`;
const page1 = (to: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${to && `<meta name="ygg-comments" content="${to}">`}<title>Links</title><style>a,svg{display:block;margin:12px 0}</style></head><body>${body}</body></html>`;
const LINKS = `<a id="next" href="/api/artifact/${TWO}"><b>next</b></a>
<a id="bare" href="${TWO}#far">by its bare name, at a place</a>
<a id="blank" href="/api/artifact/${TWO}" target="_blank">in a new tab</a>
<a id="session" href="/session/main">a session</a>
<a id="pic" href="/api/artifact/${PIC}">a picture</a>
<svg width="200" height="40"><a id="drawn" xlink:href="/api/artifact/${TWO}" xmlns:xlink="http://www.w3.org/1999/xlink"><rect width="200" height="40" fill="#22c55e"/></a></svg>
<a id="here" href="#end">further down</a>`;
const FAR = `<p style="height:2000px">tall</p>`;
// both mark the same points, so nothing but the page's name and session tells the answers apart
const FILES: Record<string, string> = {
  [ONE]: page1(
    'main',
    `<section data-comment="A1">${radio('A1', 'yes')}${radio('A1', 'no')}</section><section data-comment="2">typed</section>
${LINKS}${FAR}<p id="end">the end</p>`
  ),
  [TWO]: page1(
    'ses_acpagemaker',
    `<h1>Two</h1><section data-comment="A1">${radio('A1', 'yes')}${radio('A1', 'no')}</section><section data-comment="2">typed</section>
${FAR}<p id="far">far</p>${FAR}`
  ),
  [WHOLE]: page1('', `<h1>No points</h1>${LINKS}${FAR}<p id="end">the end</p>`),
  [PIC]:
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#22c55e"/></svg>',
};
test.beforeAll(() => {
  expect(ART, 'AC_ARTIFACTS = the twin artifacts dir').not.toBe('');
  for (const [n, text] of Object.entries(FILES)) writeFileSync(path.join(ART, n), text);
});
test.afterAll(() => {
  for (const n of Object.keys(FILES)) {
    rmSync(path.join(ART, n), { force: true });
    rmSync(path.join(ART, 'comments', `${n}.json`), { force: true });
  }
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bifrost-door', 'done'));
});

const tap = (page: Page, v: string) =>
  opened(page).locator(`input[data-answer="A1"][value="${v}"]`);
const typed = (page: Page) => opened(page).locator('textarea[data-point="2"]');
const send = (page: Page) => page.getByTestId('comments-send');
const said = (page: Page) => page.getByTestId('comments-said');
/** the owner's messages in a session that hold `mark` */
async function inSession(page: Page, id: string, mark: string): Promise<string[]> {
  const r = await page.request.get(`/api/session/${id}/messages`);
  expect(r.ok()).toBeTruthy();
  const d = await r.json();
  const list: Array<{ role: string; text: string }> = Array.isArray(d) ? d : d.messages;
  return list.filter((m) => m.role === 'user' && m.text.includes(mark)).map((m) => m.text);
}

test('the answer on a linked page goes to that page’s session, under its name; back keeps the draft', async ({
  page,
}) => {
  await page.goto('/artifacts');
  await page.goto(`/api/artifact/${ONE}`);
  await tap(page, 'no').check();
  await typed(page).fill('a draft on one');
  // at once: the view looks at the boxes four times a second, the link must not be quicker than the words
  await opened(page).locator('#next b').click();
  await expect(opened(page).locator('h1')).toHaveText('Two');
  await expect(tap(page, 'yes')).toBeVisible();
  // what page one holds is not page two's
  await expect.soft(tap(page, 'no')).not.toBeChecked();
  await tap(page, 'yes').check();
  await expect(said(page)).toHaveText('A1 yes');
  await send(page).click();
  await expect(said(page)).toContainText('sent to');
  // first who got it: nothing under page one's name, and page two's own session has the answer
  await page.waitForTimeout(700);
  expect(await inSession(page, 'main', ONE), 'MAIN, under the name of page one').toEqual([]);
  await expect
    .poll(() => inSession(page, 'ses_acpagemaker', TWO), { timeout: 30_000 })
    .toEqual([`Comments on /api/artifact/${TWO}\n\nPoint A1: yes`]);
  await expect(page).toHaveURL(openedUrl(TWO));

  await page.goBack();
  await expect(page).toHaveURL(openedUrl(ONE));
  await expect(tap(page, 'no')).toBeChecked();
  await expect(typed(page)).toHaveValue('a draft on one');
  await expect(send(page)).toBeEnabled();
  await send(page).click();
  await expect(said(page)).toContainText('sent to MAIN');
  await expect
    .poll(() => inSession(page, 'main', ONE), { timeout: 30_000 })
    .toEqual([`Comments on /api/artifact/${ONE}\n\nPoint A1: no\n\nPoint 2: a draft on one`]);
});

for (const [kind, name] of [
  ['points', ONE],
  ['one field', WHOLE],
]) {
  test(`every kind of link, from a page with ${kind}`, async ({ page, context }) => {
    await page.goto('/artifacts');
    const open = async () => {
      await page.goto(`/api/artifact/${name}`);
      await expect(opened(page).locator('#here')).toBeVisible();
      await expect(send(page)).toBeVisible();
      if (name === ONE) await expect(typed(page)).toBeVisible();
      else await expect(page.getByTestId('comment-whole')).toBeVisible();
    };
    await open();
    // a place in the page: it scrolls there and stays
    await opened(page).locator('#here').click();
    await expect(opened(page).locator('#end')).toBeInViewport();
    await expect(page).toHaveURL(openedUrl(name));
    expect(
      await page
        .getByTestId('comments-page')
        .evaluate((f: HTMLIFrameElement) => f.contentDocument!.URL)
    ).toContain(`/api/artifact/${name}?plain=1`);
    // a new tab: page two there, this one still here
    const [tab] = await Promise.all([
      context.waitForEvent('page'),
      opened(page).locator('#blank').click(),
    ]);
    await expect(tab).toHaveURL(openedUrl(TWO));
    await tab.close();
    await expect(page).toHaveURL(openedUrl(name));
    // a place in the next page
    await open();
    await opened(page).locator('#bare').click();
    await expect(page).toHaveURL(new RegExp(`name=${TWO}#far$`));
    await expect(typed(page)).toBeVisible();
    await expect(opened(page).locator('#far')).toBeInViewport();
    // a link in a drawing
    await open();
    await opened(page).locator('#drawn').click();
    await expect(page).toHaveURL(openedUrl(TWO));
    // a file that is no page
    await open();
    await opened(page).locator('#pic').click();
    await expect(page).toHaveURL(new RegExp(`name=${PIC}`));
    await expect(page.locator('img[data-testid=comments-page]')).toBeVisible();
    // a session
    await open();
    await opened(page).locator('#session').click();
    await expect(page).toHaveURL(/\/session\/main$/);
  });

  test(`a frame that gets to another page all the same, from a page with ${kind}: the view goes there`, async ({
    page,
  }) => {
    await page.goto('/artifacts');
    await page.goto(`/api/artifact/${name}`);
    await expect(opened(page).locator('#here')).toBeVisible();
    if (name === ONE) await expect(typed(page)).toBeVisible();
    else await expect(page.getByTestId('comment-whole')).toBeVisible();
    // as a tap before the view has seen the page would
    await page
      .getByTestId('comments-page')
      .evaluate(
        (f: HTMLIFrameElement, to) => f.contentWindow!.location.assign(to),
        `/api/artifact/${TWO}`
      );
    await expect(page).toHaveURL(openedUrl(TWO));
    await expect(typed(page)).toBeVisible();
  });
}
