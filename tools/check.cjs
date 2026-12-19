// the artifact as the phone opens it: a sandbox="" iframe at 360 px. usage: node check.cjs <url> [shots-prefix]
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [url, pre] = process.argv.slice(2);
  const b = await chromium.launch();
  const kill = setTimeout(() => { console.log('TIMEOUT: giving up'); b.close().finally(() => process.exit(2)) }, 90000);
  try {
  const p = await b.newPage({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 1 });
  p.setDefaultTimeout(8000);
  const bad = [], reqs = [];
  p.on('response', r => { if (r.status() >= 400) bad.push(r.status() + ' ' + r.url()) });
  p.on('request', r => reqs.push(r.url()));
  await p.setContent(`<body style="margin:0"><iframe sandbox="" src="${url}" style="border:0;width:360px;height:800px"></iframe></body>`);
  await p.waitForTimeout(2500);
  const f = p.frames()[1];
  if (!f) throw new Error('no child frame');
  console.log('frame url', f.url());
  const r = await f.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll('body *')].filter(e => { const q = e.getBoundingClientRect(); return q.right > vw + .5 || q.left < -.5 })
      .map(e => e.tagName + '.' + (e.getAttribute('class') || '') + ' ' + Math.round(e.getBoundingClientRect().left) + '..' + Math.round(e.getBoundingClientRect().right) + ' ' + (e.textContent || '').slice(0, 40)).slice(0, 25);
    const ids = new Set([...document.querySelectorAll('[id]')].map(e => e.id));
    const dead = [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href').slice(1)).filter(h => !ids.has(h));
    const dup = [...document.querySelectorAll('[id]')].map(e => e.id).filter((x, i, a) => a.indexOf(x) !== i);
    return { vw, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, scripts: document.scripts.length, svg: document.querySelectorAll('svg').length,
      ext: document.querySelectorAll('a[href^="http"]').length, anchors: document.querySelectorAll('a[href^="#"]').length, dead, dup, wide,
      imgs: document.querySelectorAll('img,link[rel=stylesheet],iframe,object,embed').length, details: document.querySelectorAll('details').length, title: document.title };
  });
  console.log(JSON.stringify(r, null, 1));
  // the working controls: x-axis switch, a decision chip, a details block
  const d0 = await f.evaluate(() => [getComputedStyle(document.querySelector('.pm')).display, getComputedStyle(document.querySelector('.py')).display].join('/'));
  await f.click('label[for=xy]'); await f.waitForTimeout(150);
  const d1 = await f.evaluate(() => [getComputedStyle(document.querySelector('.pm')).display, getComputedStyle(document.querySelector('.py')).display].join('/'));
  await f.click('label[for=xm]'); await f.waitForTimeout(150);
  const d2 = await f.evaluate(() => [getComputedStyle(document.querySelector('.pm')).display, getComputedStyle(document.querySelector('.py')).display].join('/'));
  await f.click('label[for=q0y]'); await f.waitForTimeout(100);
  const chip = await f.evaluate(() => document.querySelector('#q0y').checked + ' ' + getComputedStyle(document.querySelector('label[for=q0y]')).backgroundColor);
  await f.click('#c3 summary'); await f.waitForTimeout(150);
  const det = await f.evaluate(() => document.querySelector('#c3 details').open + ' sw ' + document.documentElement.scrollWidth);
  await f.click('.rail a[href="#c5"]'); await f.waitForTimeout(400);
  const jump = await f.evaluate(() => Math.round(document.querySelector('#c5').getBoundingClientRect().top));
  console.log('x-switch months/years display', d0, '→ tap years', d1, '→ tap months', d2, '| chip', chip, '| details', det, '| rail jump to #c5 top =', jump);
  console.log('requests', reqs.filter(u => !u.startsWith('about:')).length, JSON.stringify([...new Set(reqs.filter(u => !u.startsWith('about:')))]), 'bad', JSON.stringify(bad));
  if (pre) {
    const q = await b.newPage({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
    await q.goto(url, { waitUntil: 'load' }); await q.waitForTimeout(800);
    await q.evaluate(() => document.querySelectorAll('.rail').forEach(e => e.style.position = 'static'));
    const H = await q.evaluate(() => document.documentElement.scrollHeight);
    const step = 1500; let i = 0;
    for (let y = 0; y < H; y += step) { await q.screenshot({ path: `${pre}-${String(i).padStart(2, '0')}.png`, clip: { x: 0, y, width: 360, height: Math.min(step, H - y) }, fullPage: true }); i++ }
    console.log('shots', i, 'height', H);
  }
  } catch (e) { console.log('ERROR', String(e).slice(0, 600)) } finally { clearTimeout(kill); await b.close() }
})();
