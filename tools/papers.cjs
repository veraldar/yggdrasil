// every <details> opened, in the phone's sandboxed frame at 360 px: overflow check + one crop per "published papers" fold. usage: node papers.cjs <url> <out-prefix>
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [url, pre] = process.argv.slice(2);
  const b = await chromium.launch();
  const kill = setTimeout(() => { console.log('TIMEOUT'); b.close().finally(() => process.exit(2)) }, 120000);
  try {
    const p = await b.newPage({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 1 });
    await p.setContent(`<body style="margin:0"><iframe sandbox="" src="${url}" style="border:0;width:360px;height:800px"></iframe></body>`);
    await p.waitForTimeout(2000);
    const f = p.frames()[1];
    const n = await f.locator('summary').count();
    for (let i = 0; i < n; i++) { await f.locator('summary').nth(i).click(); }
    await f.waitForTimeout(200);
    const r = await f.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll('body *')].filter(e => { const q = e.getBoundingClientRect(); return q.width && (q.right > vw + .5 || q.left < -.5) })
        .map(e => e.tagName + '.' + (e.getAttribute('class') || '') + ' ' + Math.round(e.getBoundingClientRect().left) + '..' + Math.round(e.getBoundingClientRect().right) + ' ' + (e.textContent || '').slice(0, 50)).slice(0, 20);
      const folds = [...document.querySelectorAll('details')].filter(d => d.querySelector('summary').textContent.startsWith('published papers'));
      const marks = [...document.querySelectorAll('.pa li')].reduce((a, l) => { a[l.className] = (a[l.className] || 0) + 1; return a }, {});
      return { vw, sw: document.documentElement.scrollWidth, open: document.querySelectorAll('details[open]').length, details: document.querySelectorAll('details').length, wide,
        folds: folds.map(d => d.querySelector('summary').textContent + ' · ' + d.querySelectorAll('.pa a').length + ' links · h ' + Math.round(d.getBoundingClientRect().height)), marks,
        paLinks: document.querySelectorAll('.pa a[href^="http"]').length, allExt: document.querySelectorAll('a[href^="http"]').length };
    });
    console.log(JSON.stringify(r, null, 1));
    if (pre) {
      const q = await b.newPage({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
      await q.goto(url, { waitUntil: 'load' });
      await q.evaluate(() => { document.querySelectorAll('.rail').forEach(e => e.style.position = 'static'); document.querySelectorAll('details').forEach(d => d.open = true) });
      const folds = q.locator('details', { has: q.locator('summary', { hasText: 'published papers' }) });
      const k = await folds.count();
      for (let i = 0; i < k; i++) { await folds.nth(i).scrollIntoViewIfNeeded(); await folds.nth(i).screenshot({ path: `${pre}-fold${i + 1}.png` }); }
      console.log('fold crops', k);
    }
  } catch (e) { console.log('ERROR', String(e).slice(0, 600)) } finally { clearTimeout(kill); await b.close() }
})();
