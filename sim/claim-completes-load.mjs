import { chromium } from '@playwright/test';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 780 } });
const p = await ctx.newPage();
await p.goto(process.env.CLAIM_URL + '/', { waitUntil: 'domcontentloaded', timeout: 20000 });
await p.waitForTimeout(3000);
const url = p.url();
const text = (await p.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 140);
console.log('[load] final url:', url);
console.log('[load] face:', text);
await p.screenshot({ path: process.env.CLAIM_STATE + '/person-page-360.png', fullPage: true });
await b.close();
// completion, as a person sees it: the trunk's door forwarded them to the APP's own face —
// its device gate's redirect (the 302 the shell law produces for a fresh device)
if (!/\/(login|pair|trunk|claim)(\?|$)/.test(url)) throw new Error('not on the app face: ' + url);
console.log('LOAD OK');
