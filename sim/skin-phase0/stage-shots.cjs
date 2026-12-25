// Drawn stages under every pose class, framed like the app would (sandbox allow-same-origin + CSP header).
const { chromium } = require(process.env.PW || 'playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const DIR = process.argv[2], OUT = process.argv[3];
const CSP = "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
const srv = http.createServer((q, r) => {
  if (q.url === '/') { r.setHeader('content-type', 'text/html'); return r.end('<body style="margin:0;background:#111"><iframe id=f sandbox="allow-same-origin" style="width:360px;height:200px;border:0;display:block"></iframe>'); }
  const f = path.join(DIR, path.basename(q.url));
  r.setHeader('content-type', 'text/html'); r.setHeader('content-security-policy', CSP); r.end(fs.readFileSync(f));
}).listen(0, async () => {
  const port = srv.address().port, b = await chromium.launch(), p = await b.newPage({ viewport: { width: 360, height: 200 } });
  const reqs = []; p.on('request', (x) => reqs.push(x.url()));
  for (const skin of ['mochi', 'deep']) {
    await p.goto(`http://127.0.0.1:${port}/`);
    await p.evaluate((s) => new Promise((ok) => { const f = document.getElementById('f'); f.onload = ok; f.src = '/' + s + '.html'; }), skin);
    for (const pose of ['idle', 'work', 'deleg', 'done', 'err', 'in', 'out', 'needs', 'listen', 'speak']) {
      await p.evaluate((pose) => { const h = document.getElementById('f').contentDocument.documentElement; h.className = 's-' + pose + (pose === 'speak' ? ' e-happy' : ''); h.style.setProperty('--v', pose === 'speak' ? '.8' : '0'); h.style.setProperty('--m', pose === 'listen' ? '.7' : '0'); }, pose);
      await p.waitForTimeout(900);
      await p.screenshot({ path: `${OUT}/${skin}-${pose}.png` });
    }
  }
  console.log('requests', reqs.filter((u) => !/\/(|mochi|deep)\.html$/.test(new URL(u).pathname)));
  await b.close(); srv.close();
});
