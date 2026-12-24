// Skins phase 0 — flag off = today's page. Baseline app (the branch point, BASE) and the candidate (CAND) over
// the SAME rig brain, loaded one after the other with Pixel 7 emulation at 360x640:
//   compares the page's structure (every element's tag, classes, test id, aria-label — scripts/styles left out)
//   and its visible text, plus a pixel diff of the screenshots; and checks the fallbacks: an unknown skin,
//   ?skin=off over the device key, and a skin whose stage is missing (no stage, the page as today).
//   node flag-off.cjs <outdir>     env: BASE CAND PW
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');
const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const BASE = process.env.BASE || 'http://127.0.0.1:8291';
const CAND = process.env.CAND || 'http://127.0.0.1:8290';

async function look(b, url, key) {
  const ctx = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 640 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
  if (key) await ctx.addInitScript((k) => localStorage.setItem('oz-skin', k), key);
  const p = await ctx.newPage();
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('textarea', { timeout: 30000 });
  await p.waitForTimeout(5000); // past the stage's own fallbacks for a drawn stage, settled polls
  const r = await p.evaluate(() => {
    const sig = [];
    const walk = (el, d) => {
      if (['SCRIPT', 'STYLE', 'LINK', 'NEXT-ROUTE-ANNOUNCER', 'NOSCRIPT'].includes(el.tagName)) return;
      const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') || '';
      sig.push(`${' '.repeat(d)}${el.tagName.toLowerCase()}.${cls}${el.dataset?.testid ? '#' + el.dataset.testid : ''}${el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label') + ']' : ''}`);
      for (const c of el.children) walk(c, d + 1);
    };
    walk(document.body, 0);
    return {
      sig: sig.join('\n'),
      text: document.body.innerText.replace(/\b\d+\s?(s|m|h) ago\b/g, 'N ago'),
      iframes: document.querySelectorAll('iframe').length,
      stage: !!document.querySelector('[data-testid="skin-stage"]'),
      htmlClass: document.documentElement.className,
    };
  });
  const png = path.join(OUT, `${key || 'nokey'}-${new URL(url).port}-${(new URL(url).search || 'plain').replace(/\W+/g, '')}.png`);
  await p.screenshot({ path: png });
  await ctx.close();
  return { ...r, png };
}

function pixDiff(a, b) {
  const { PNG } = (() => {
    try {
      return require(process.env.PW.replace(/playwright$/, 'pngjs'));
    } catch {
      return { PNG: null };
    }
  })();
  if (!PNG) return null;
  const A = PNG.sync.read(fs.readFileSync(a));
  const B = PNG.sync.read(fs.readFileSync(b));
  if (A.width !== B.width || A.height !== B.height) return 1;
  let n = 0;
  for (let i = 0; i < A.data.length; i += 4) if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2]) n++;
  return n / (A.width * A.height);
}

(async () => {
  const b = await chromium.launch();
  const cases = [
    ['flag off (no key, no query)', `/session/main`, null],
    ['unknown skin', `/session/main?skin=bogus`, null],
    ['?skin=off over the device key', `/session/main?skin=off`, 'mochi'],
    ['missing stage (vanta file absent)', `/session/main?skin=vanta`, null],
    ['CONTROL ?skin=mochi (must differ)', `/session/main?skin=mochi`, null],
  ];
  const res = [];
  for (const [name, p, key] of cases) {
    if (name.startsWith('missing') && process.env.SKIP_MISSING) continue;
    if (process.env.ONLY && !name.startsWith(process.env.ONLY)) continue;
    const base = await look(b, BASE + '/session/main', null);
    const cand = await look(b, CAND + p, key);
    const same = base.sig === cand.sig;
    const sameText = base.text === cand.text;
    const px = pixDiff(base.png, cand.png);
    res.push({ name, sameStructure: same, sameText, pixelsDiffering: px, candStage: cand.stage, candIframes: cand.iframes, baseIframes: base.iframes });
    console.log(`${same && sameText && !cand.stage ? 'SAME' : 'DIFF'}  ${name.padEnd(36)} structure ${same} text ${sameText} pixels-differing ${px == null ? '?' : (px * 100).toFixed(3) + '%'} stage ${cand.stage} iframes ${base.iframes}/${cand.iframes}`);
    if (!same) {
      const A = base.sig.split('\n');
      const B = cand.sig.split('\n');
      for (let i = 0; i < Math.max(A.length, B.length); i++)
        if (A[i] !== B[i]) {
          console.log('  first structural difference at line', i, '\n   base:', A[i], '\n   cand:', B[i]);
          break;
        }
    }
    if (!sameText) fs.writeFileSync(path.join(OUT, `text-${res.length}.txt`), `BASE\n${base.text}\n\nCAND\n${cand.text}`);
  }
  fs.writeFileSync(path.join(OUT, 'flag-off.json'), JSON.stringify(res, null, 1));
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
