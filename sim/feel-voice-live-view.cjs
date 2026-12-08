// The live-after check for sim/feel-voice-e2e.sh (fix/feel-sanitize, 12-08). Probe of the LIVE door, read-only.
// READ-ONLY look at MAIN's newest spoken reply on the live door, at 360 px, in the owner's world (utopia):
// the stored reply (app GET), the bubble (screenshot), and — only with --play — the card while it speaks
// (that plays the reply through the live speech door; no sound leaves the headless browser).
// Nothing is written: every non-GET request from the page is aborted (except, with --play, the TTS POST).
//   PW_MOD=<worktree>/branch/node_modules/playwright node live-view.cjs <door> <outdir> [--play] [--since <ms epoch>]
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require(process.env.PW_MOD);
const args = process.argv.slice(2);
const DOOR = args[0] || 'https://omarchy.tail5435b1.ts.net:8447';
const OUT = args[1] || path.join(process.env.HOME, '.cache/ffs-live-view/out');
const PLAY = args.includes('--play');
const SINCE = Number(args[args.indexOf('--since') + 1]) || 0;
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => { const l = `[${new Date().toISOString().slice(11, 19)}] ${a.join(' ')}`; console.log(l); fs.appendFileSync(path.join(OUT, 'view.log'), l + '\n'); };

(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({ ...devices['Pixel 7'], viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    localStorage.setItem('bifrost-door', 'v2');
    localStorage.setItem('bifrost-first-turn', '1');
    localStorage.setItem('theme', 'utopia');
  });
  // read-only: no POST/PUT/PATCH/DELETE leaves this browser (the TTS stream only with --play)
  await ctx.route('**/*', (r) => {
    const q = r.request();
    if (q.method() === 'GET' || q.method() === 'HEAD') return r.continue();
    if (PLAY && q.url().includes('/api/tts/stream')) return r.continue();
    return r.abort();
  });
  const page = await ctx.newPage();
  const out = { door: DOOR, play: PLAY };
  try {
    await page.goto(DOOR + '/session/main', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    // MAIN's newest assistant reply to a voice turn (after --since)
    const r = await page.evaluate(async (since) => {
      const list = await (await fetch('/api/session')).json();
      const main = (Array.isArray(list) ? list : list.sessions || []).find((s) => /^\[MAIN\]/.test(s.title || '') && !(s.root && s.root !== 'omarchy'));
      if (!main) return { error: 'no MAIN' };
      const msgs = await (await fetch(`/api/session/${main.id}/messages?limit=40`)).json();
      const arr = Array.isArray(msgs) ? msgs : msgs.messages || [];
      let pick = null;
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        const prev = [...arr.slice(0, i)].reverse().find((x) => x.role === 'user');
        if (m.role === 'assistant' && prev?.modality === 'voice' && (m.time || 0) >= since) pick = { at: m.time, text: m.text };
      }
      return { main: main.id, pick };
    }, SINCE);
    if (r.error || !r.pick) throw new Error(r.error || 'no spoken MAIN reply yet' + (SINCE ? ' since --since' : ''));
    out.main = r.main;
    out.at = new Date(r.pick.at).toISOString();
    out.text = r.pick.text;
    out.planKept = /\n<feel>\n[\s\S]*<\/feel>/.test(r.pick.text);
    out.flattened = /\bfeel \w+ "[^"]+":/.test(r.pick.text) && !r.pick.text.includes('<feel>');
    fs.writeFileSync(path.join(OUT, 'reply.txt'), r.pick.text);
    log('MAIN', r.main, 'reply at', out.at, 'plan kept:', out.planKept, 'flattened:', out.flattened);
    // the bubble: scroll it into view and shoot it (--show <text>: the bubble holding that text instead)
    const SHOW = args.includes('--show') ? args[args.indexOf('--show') + 1] : '';
    const tail = SHOW || r.pick.text.replace(/\n\n<feel>[\s\S]*$/, '').trim().split(/\s+/).slice(-6).join(' ');
    const bubble = page.getByText(tail, { exact: false }).last();
    await bubble.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUT, 'bubble.png') });
    const shown = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    // the bubble that was shot (the reply's own text in the DOM), not the whole page
    const own = (await bubble.evaluate((el) => (el.closest('[data-mid]') || el.parentElement || el).textContent || '').catch(() => shown)).replace(/\s+/g, ' ');
    out.bubbleShowsPlan = /feel (calm|curious|focused|determined|frustrated|proud|happy)\b|\/feel|<feel>/.test(SHOW ? own : own);
    log('bubble shows the plan:', out.bubbleShowsPlan);
    if (PLAY) {
      await page.getByTestId('listen-chip').click();
      const seen = [];
      const t1 = Date.now();
      let n = 0;
      while (Date.now() - t1 < 90_000) {
        const s = await page.evaluate(() => {
          const d = document.querySelector('.oz-deck');
          const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
          const l1 = document.querySelector('.oz-deck .l1');
          return d ? { emo: d.getAttribute('data-emo'), stance: d.getAttribute('data-stance'), l1: (l1?.textContent || '').split(' · ')[0], word: m?.textContent || '', color: m ? getComputedStyle(m).color : '' } : null;
        });
        if (!s) { if (seen.length) break; await page.waitForTimeout(200); continue; }
        if (s.word && (!seen.length || seen[seen.length - 1].emo !== s.emo || seen[seen.length - 1].stance !== s.stance)) {
          seen.push(s);
          await page.locator('.oz-deck:has(.oz-dk1)').screenshot({ path: path.join(OUT, `card-${n++}-${s.l1}.png`) }).catch(() => {});
        }
        await page.waitForTimeout(120);
      }
      await page.evaluate(() => document.querySelector('[aria-label="stop speaking"]')?.click()).catch(() => {});
      out.feelings = seen.map((x) => `${x.l1}@${x.word}`);
      out.colours = [...new Set(seen.map((x) => x.color))];
      log('feelings:', out.feelings.join(' → '), '| colours:', out.colours.length);
    }
  } catch (e) {
    out.error = String(e);
    log('ERROR', String(e));
  } finally {
    fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(out, null, 1));
    await b.close();
  }
})();
