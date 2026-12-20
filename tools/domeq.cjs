// Parse two builds in Chromium and compare the resulting DOM, byte for byte. Usage: node domeq.cjs <urlA> <urlB>
const { chromium } = require(process.env.HOME + '/.cache/wt-dry/pw/node_modules/playwright');
(async () => {
  const [a, b] = process.argv.slice(2);
  const br = await chromium.launch();
  const out = [];
  for (const u of [a, b]) {
    const pg = await br.newPage({ viewport: { width: 360, height: 800 }, javaScriptEnabled: true });
    await pg.goto(u, { waitUntil: 'load' });
    out.push(await pg.evaluate(() => document.documentElement.outerHTML));
    await pg.close();
  }
  await br.close();
  if (out[0] === out[1]) { console.log(`DOM identical · ${out[0].length} chars serialized`); return; }
  let i = 0; while (i < out[0].length && out[0][i] === out[1][i]) i++;
  console.log(`DOM DIFFERS at ${i}\nA: ${JSON.stringify(out[0].slice(Math.max(0, i - 120), i + 160))}\nB: ${JSON.stringify(out[1].slice(Math.max(0, i - 120), i + 160))}`);
  process.exit(1);
})();
