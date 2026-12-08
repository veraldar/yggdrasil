// The live-after check for sim/feel-voice-e2e.sh (fix/feel-sanitize, 12-08). Probe of the LIVE door, read-only.
// READ-ONLY look at MAIN's newest spoken reply on the live door, at 360 px, in the owner's world (utopia):
// the stored reply (app GET), the bubble (screenshot), and — only with --play — the card while it speaks
// (that plays the reply through the live speech door; no sound leaves the headless browser).
// Nothing is written: every non-GET request from the page is aborted (except, with --play, the TTS POST).
//   PW_MOD=<worktree>/branch/node_modules/playwright node live-view.cjs <door> <outdir> [--play] [--since <ms epoch>]
//          [--id <message id>]   that message instead (any turn, typed or spoken; fix/mood-tag-forms 12-08).
//                                Not the newest one: this browser's copy of MAIN's list ends at it (the GET
//                                answers are cut, nothing is sent), so the page is as it was when it arrived
//                                and the listen chip plays it — the owner's own view and path
// summary.json: the stored text, planKept/flattened, tagsInText (inline [mood:x]-like tags in the stored text),
// bubbleShowsPlan, bubbleShowsTags; with --play: spokenText (what went to the voice), spokenHasTags,
// captionShowsTags, feelings (feeling@word, in order) and colours.
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require(process.env.PW_MOD);
const args = process.argv.slice(2);
const DOOR = args[0] || 'https://omarchy.tail5435b1.ts.net:8447';
const OUT = args[1] || path.join(process.env.HOME, '.cache/ffs-live-view/out');
const PLAY = args.includes('--play');
const SINCE = Number(args[args.indexOf('--since') + 1]) || 0;
const ID = args.includes('--id') ? args[args.indexOf('--id') + 1] : '';
// a tag as the phone must hide it (spec rev 6): [emo], [mood:x], [mood: x], [mood=x], [emotion:x], [feel:x], or a
// keyed one whose brackets were taken off ("mood:happy"); backticked code mentions are not counted
const TAGS = /\[(?:mood|emotion|feel)\s*[:=][^\]]*\]|\[(?:calm|curious|focused|determined|frustrated|proud|happy)\]|(?<![\w`[])(?:mood|emotion|feel)[:=]\w/i;
const shows = (t) => TAGS.test(String(t || '').replace(/`[^`]*`/g, ''));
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
  let cutAfter = ''; // --id of an older message: MAIN's list, as this browser sees it, ends there
  // read-only: no POST/PUT/PATCH/DELETE leaves this browser (the TTS stream only with --play)
  await ctx.route('**/*', (r) => {
    const q = r.request();
    if (cutAfter && q.method() === 'GET' && /\/api\/session\/[^/]+\/messages/.test(q.url())) {
      return r.fetch().then(async (res) => {
        const body = await res.json().catch(() => null);
        const arr = Array.isArray(body) ? body : body?.messages;
        const k = Array.isArray(arr) ? arr.findIndex((m) => m.id === cutAfter) : -1;
        if (k < 0) return r.fulfill({ response: res });
        const cut = arr.slice(0, k + 1);
        return r.fulfill({ response: res, json: Array.isArray(body) ? cut : { ...body, messages: cut } });
      });
    }
    if (q.method() === 'GET' || q.method() === 'HEAD') return r.continue();
    if (PLAY && q.url().includes('/api/tts/stream')) {
      try {
        const b = JSON.parse(q.postData() || '{}');
        spoken.push(String(b.input ?? b.text ?? ''));
      } catch {
        spoken.push('?');
      }
      return r.continue();
    }
    return r.abort();
  });
  const spoken = [];
  const page = await ctx.newPage();
  const out = { door: DOOR, play: PLAY };
  try {
    await page.goto(DOOR + '/session/main', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    // MAIN's newest assistant reply to a voice turn (after --since), or the message --id
    const r = await page.evaluate(async ({ since, id }) => {
      const list = await (await fetch('/api/session')).json();
      const main = (Array.isArray(list) ? list : list.sessions || []).find((s) => /^\[MAIN\]/.test(s.title || '') && !(s.root && s.root !== 'omarchy'));
      if (!main) return { error: 'no MAIN' };
      const msgs = await (await fetch(`/api/session/${main.id}/messages?limit=${id ? 200 : 40}`)).json();
      const arr = Array.isArray(msgs) ? msgs : msgs.messages || [];
      let pick = null;
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        const prev = [...arr.slice(0, i)].reverse().find((x) => x.role === 'user');
        if (id ? m.id === id : m.role === 'assistant' && prev?.modality === 'voice' && (m.time || 0) >= since)
          pick = { id: m.id, at: m.time, text: m.text, turn: prev?.modality || 'typed', last: i === arr.length - 1 };
      }
      return { main: main.id, pick };
    }, { since: SINCE, id: ID });
    if (r.error || !r.pick) throw new Error(r.error || (ID ? `no message ${ID} in MAIN's last 200` : 'no spoken MAIN reply yet' + (SINCE ? ' since --since' : '')));
    out.main = r.main;
    out.id = r.pick.id;
    out.turn = r.pick.turn;
    out.at = new Date(r.pick.at).toISOString();
    out.tagsInText = shows(r.pick.text);
    out.text = r.pick.text;
    out.planKept = /\n<feel>\n[\s\S]*<\/feel>/.test(r.pick.text);
    out.flattened = /\bfeel \w+ "[^"]+":/.test(r.pick.text) && !r.pick.text.includes('<feel>');
    fs.writeFileSync(path.join(OUT, 'reply.txt'), r.pick.text);
    if (ID && !r.pick.last) {
      cutAfter = r.pick.id;
      out.listCutAfter = r.pick.id;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(5000);
    }
    log('MAIN', r.main, 'reply', out.id, `(${out.turn} turn) at`, out.at, 'plan kept:', out.planKept, 'flattened:', out.flattened, 'tags in text:', out.tagsInText);
    // the bubble: scroll it into view and shoot it (--show <text>: the bubble holding that text instead)
    const SHOW = args.includes('--show') ? args[args.indexOf('--show') + 1] : '';
    const tail = SHOW || r.pick.text.replace(/\n\n<feel>[\s\S]*$/, '').trim().split(/\s+/).slice(-6).join(' ');
    // the read-only browser cannot open a voice room (its POSTs are aborted): close that notice
    await page.getByText('dismiss', { exact: true }).first().click({ timeout: 2000 }).catch(() => {});
    const byId = page.locator(`[data-mid="${r.pick.id}"]`);
    const bubble = !SHOW && (await byId.count()) ? byId.first() : page.getByText(tail, { exact: false }).last();
    await bubble.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUT, 'bubble.png') });
    const shown = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    // the bubble that was shot (the reply's own text in the DOM), not the whole page
    const own = (await bubble.evaluate((el) => (el.closest('[data-mid]') || el.parentElement || el).textContent || '').catch(() => shown)).replace(/\s+/g, ' ');
    out.bubbleShowsPlan = /feel (calm|curious|focused|determined|frustrated|proud|happy)\b|\/feel|<feel>/.test(SHOW ? own : own);
    out.bubbleText = own;
    out.bubbleShowsTags = shows(own);
    await bubble.screenshot({ path: path.join(OUT, 'bubble-only.png') }).catch(() => {});
    log('bubble shows the plan:', out.bubbleShowsPlan, '| bubble shows tags:', out.bubbleShowsTags);
    if (PLAY) {
      await page.getByTestId('listen-chip').click();
      const seen = [];
      const captions = new Set();
      const t1 = Date.now();
      let n = 0;
      while (Date.now() - t1 < 90_000) {
        const s = await page.evaluate(() => {
          const d = document.querySelector('.oz-deck');
          const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
          const l1 = document.querySelector('.oz-deck .l1');
          const cap = document.querySelector('[data-testid="speech-caption"]');
          return d ? { emo: d.getAttribute('data-emo'), stance: d.getAttribute('data-stance'), l1: (l1?.textContent || '').split(' · ')[0], word: m?.textContent || '', color: m ? getComputedStyle(m).color : '', cap: cap?.textContent || '' } : null;
        });
        // each new caption window (its two lines), shot once: the card, and the page beside it
        if (s?.cap && !captions.has(s.cap) && captions.size < 10) {
          out.captionShowsTags = out.captionShowsTags || shows(s.cap);
          await page.locator('.oz-deck:has(.oz-dk1)').screenshot({ path: path.join(OUT, `caption-${captions.size}.png`) }).catch(() => {});
          await page.screenshot({ path: path.join(OUT, `page-${captions.size}.png`) }).catch(() => {});
          captions.add(s.cap);
        }
        if (!s) { if (seen.length) break; await page.waitForTimeout(200); continue; }
        if (s.word && (!seen.length || seen[seen.length - 1].emo !== s.emo || seen[seen.length - 1].stance !== s.stance)) {
          // the card fades to a new colour in 250 ms: read the lit word's colour once it has settled
          await page.waitForTimeout(300);
          const c = await page.evaluate(() => {
            const m = document.querySelector('[data-testid="speech-caption"] .oz-mark');
            return m ? getComputedStyle(m).color : '';
          });
          if (c) s.color = c;
          seen.push(s);
          await page.locator('.oz-deck:has(.oz-dk1)').screenshot({ path: path.join(OUT, `card-${n++}-${s.l1}.png`) }).catch(() => {});
        }
        await page.waitForTimeout(120);
      }
      await page.evaluate(() => document.querySelector('[aria-label="stop speaking"]')?.click()).catch(() => {});
      out.feelings = seen.map((x) => `${x.l1}@${x.word}`);
      out.colours = [...new Set(seen.map((x) => x.color))];
      out.captionShowsTags = !!out.captionShowsTags;
      out.captions = [...captions];
      out.spokenText = spoken;
      out.spokenHasTags = spoken.some((t) => shows(t) || /\bmood\b/i.test(t.replace(/\bmoods\b/gi, '')));
      log('feelings:', out.feelings.join(' → '), '| colours:', out.colours.length, '| caption shows tags:', out.captionShowsTags, '| spoken has tags:', out.spokenHasTags);
    }
  } catch (e) {
    out.error = String(e);
    log('ERROR', String(e));
  } finally {
    fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(out, null, 1));
    await b.close();
  }
})();
