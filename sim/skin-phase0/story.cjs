// Skins phase 0 — the twin story, one skin per run, recorded at 360x640 with Pixel 7 emulation (Android
// Chrome UA, touch, mobile) — EMULATED in headless Chromium, not a real phone.
//   node story.cjs <skin> <outdir>      env: APP BRAIN SID ART PW
// It drives the rig's real MAIN (sim brain + mock model) through: idle → working → done → delegating →
// done → file in → file out → error → needs you → speaking, and records what the stage showed.
const { chromium, devices } = require(process.env.PW || 'playwright');
const fs = require('fs');
const path = require('path');

const [skin, OUT] = process.argv.slice(2);
const APP = process.env.APP || 'http://127.0.0.1:8290';
const BRAIN = process.env.BRAIN || 'http://127.0.0.1:4290';
const SID = process.env.SID;
if (!SID || !process.env.ART || !process.env.RIG) throw new Error('SID, ART and RIG are required');
const ART = process.env.ART;
fs.mkdirSync(OUT, { recursive: true });

const j = async (url, opts = {}) => {
  const r = await fetch(url, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};
const say = (id, text) =>
  j(`${BRAIN}/session/${id}/message?async=1`, { method: 'POST', body: JSON.stringify({ parts: [{ type: 'text', text }] }) });

const REPLY =
  "[mood:happy] Good news, the voice path is fixed and it sounds right again.\n" +
  "[mood:proud] Three files changed and every test is green, so I shipped it to the twin.\n" +
  "[mood:curious] Want me to try the next skin on the phone tonight?\n" +
  "[mood:calm] Either way, nothing changes for you until you pick it on the look page.";

(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext({
    ...devices['Pixel 7'],
    viewport: { width: 360, height: 640 },
    screen: { width: 360, height: 640 },
    deviceScaleFactor: 2,
    serviceWorkers: 'block',
    recordVideo: { dir: OUT, size: { width: 360, height: 640 } },
  });
  const page = await ctx.newPage();
  const t0 = Date.now();
  const rows = [];
  const diag = [];
  page.on('console', (m) => /skin/i.test(m.text()) && diag.push(m.text()));
  const label = (txt) =>
    page
      .evaluate((txt) => {
        let d = document.getElementById('rig-label');
        if (!d) {
          d = document.createElement('div');
          d.id = 'rig-label';
          d.style.cssText =
            'position:fixed;left:50%;bottom:74px;transform:translateX(-50%);z-index:99999;pointer-events:none;' +
            'font:600 11px/1.2 ui-monospace,monospace;letter-spacing:.04em;padding:4px 9px;border-radius:999px;' +
            'background:rgba(20,20,30,.82);color:#fff;white-space:nowrap';
          document.body.appendChild(d);
        }
        d.textContent = 'twin · ' + txt;
      }, txt)
      .catch(() => {});
  const stage = page.getByTestId('skin-stage');
  async function expectPose(name, want, timeout = 15000) {
    const at = (Date.now() - t0) / 1000;
    await label(name);
    let ok = true;
    try {
      await page.waitForFunction(
        (w) => document.querySelector('[data-testid="skin-stage"]')?.getAttribute('data-pose') === w,
        want,
        { timeout, polling: 100 }
      );
    } catch {
      ok = false;
    }
    const seen = await stage.getAttribute('data-pose').catch(() => null);
    const t = (Date.now() - t0) / 1000;
    await page.waitForTimeout(500); // stills are cut from the video afterwards: a screenshot now leaves grey frames in it
    const box = await stage.boundingBox().catch(() => null);
    rows.push({ step: name, want, seen, ok, box, at: +at.toFixed(1), shown: +t.toFixed(1), lag: +(t - at).toFixed(1) });
    console.log(`${ok ? 'ok ' : 'NO '} ${name.padEnd(12)} want ${want.padEnd(10)} seen ${seen}  +${(t - at).toFixed(1)}s`);
    return ok;
  }

  // 0. open MAIN with the skin on
  const tOpen = Date.now();
  await page.goto(`${APP}/session/main?skin=${skin}${process.env.SKINWAIT ? `&skinwait=${process.env.SKINWAIT}` : ''}`, { waitUntil: 'domcontentloaded' });
  let ready = null;
  let mounted = null;
  try {
    await page.waitForSelector('[data-testid="skin-stage"]', { timeout: 15000, state: 'attached' });
    mounted = Date.now() - tOpen;
    await page.waitForSelector('[data-testid="skin-stage"][data-state="ready"]', { timeout: 30000 });
    ready = Date.now() - tOpen;
  } catch {
    /* fell back: no stage */
  }
  // the rig's LiveKit settings are dummies (the listen chip needs voice "configured"): MAIN's voice pre-connect
  // fails at load with a "voice connect failed" box — the owner taps it away, as on a phone without voice
  const banner = page.locator('button', { hasText: /^dismiss$/ }).first();
  await banner.waitFor({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
  await banner.click({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(600);
  const stageBox = await stage.boundingBox().catch(() => null);
  console.log(`stage mounted ${mounted} ms after page open, ready ${ready} ms (stage's own wait ${ready && mounted ? ready - mounted : '-'} ms)`);
  await expectPose('idle', 'idle');
  await page.waitForTimeout(2500);

  // 1. working → done: the owner types a turn (the mock answers after 5 s)
  const box = page.locator('textarea').last();
  await box.fill('sleep 5 reply with exactly: done.');
  await page.getByRole('button', { name: 'send', exact: true }).click();
  await expectPose('working', 'working');
  await expectPose('done', 'done', 20000);
  await page.waitForTimeout(2600);

  // 2. delegating: MAIN's sub-session works for 9 s
  const sub = await j(`${BRAIN}/session`, {
    method: 'POST',
    body: JSON.stringify({ title: `skin proof ${skin}`, parentID: SID, agent: 'build', engine: 'root' }),
  });
  await say(sub.id, 'sleep 9 reply with exactly: ok');
  await expectPose('delegating', 'delegating');
  await expectPose('done (subs)', 'done', 25000);
  await page.waitForTimeout(2600);

  // 3. file in: a file picked in the composer (an attachment chip)
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('skin proof\n') });
  await expectPose('file in', 'in', 8000);
  await page.waitForTimeout(2500);
  await page.getByRole('button', { name: /^remove / }).first().click().catch(() => {});

  // 4. file out: an artifact lands in the home's artifacts (as an agent's file does)
  await page.waitForTimeout(800);
  fs.writeFileSync(path.join(ART, `skin-proof-${skin}-${Date.now()}.html`), '<!doctype html><p>made by the twin story</p>');
  await expectPose('file out', 'out', 8000);
  await page.waitForTimeout(3500);

  // 5. error: the model goes away (the rig stops its own mock unit), the owner's turn fails
  const { execFileSync } = require('child_process');
  execFileSync('systemctl', ['--user', 'stop', 'skin0-mock']);
  await box.fill('reply with exactly: never');
  await page.getByRole('button', { name: 'send', exact: true }).click();
  await expectPose('error', 'error', 20000);
  await page.waitForTimeout(2500);
  const T = process.env.RIG;
  execFileSync('systemd-run', ['--user', '--unit', 'skin0-mock', '--collect', '-q', '-p', `StandardOutput=append:${T}/mock.log`,
    '-p', `StandardError=append:${T}/mock.log`, 'python3', `${process.env.HOME}/Work/skin-phase0/root/mock/mock_upstream.py`, '4291']);
  // the owner taps the error away; the error holds 4 s more, then the work state is back
  for (let k = 0; k < 6; k++) {
    const d = page.locator('button', { hasText: /^dismiss$/ });
    if (!(await d.count())) break;
    await d.first().click({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
  }
  await expectPose('error gone', 'idle', 30000);

  // 6. needs you: the sub-session ends its turn with a QUESTION for the owner
  await say(sub.id, 'reply verbatim: QUESTION: ship the blue skin or the green one? I suggest blue.');
  await expectPose('needs you', 'needs', 15000);
  await page.waitForTimeout(3000);

  // 7. speaking: the owner asks, MAIN answers with feelings, the owner taps "listen" (fake speech door)
  await box.fill(`reply b64: ${Buffer.from(REPLY).toString('base64')}`);
  await page.getByRole('button', { name: 'send', exact: true }).click();
  await page.getByTestId('listen-chip').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
  await label('speaking');
  await page.getByTestId('listen-chip').click();
  await expectPose('speaking', 'speaking', 20000);
  const moods = [];
  const sample = () =>
    page.evaluate(() => ({
      recede: !!document.querySelector('main[data-skin-recede]'),
      list: getComputedStyle(document.querySelector('.oz-transcript')).opacity,
      emo: document.documentElement.style.getPropertyValue('--emo'),
      v: document.querySelector('[data-testid="skin-stage"] iframe')?.contentDocument?.documentElement.style.getPropertyValue('--v') ?? 'live',
      mouth: document.querySelector('[data-testid="skin-stage"]')?.getAttribute('data-mouth'),
      pose: document.querySelector('[data-testid="skin-stage"]')?.getAttribute('data-pose'),
      deck: !!document.querySelector('.oz-deck:not([data-st])'),
    }));
  // A · the whole reply receded: her lips on the audio's level (time = video time)
  for (let k = 0; k < 60; k++) {
    await page.waitForTimeout(150);
    const m = { t: +((Date.now() - t0) / 1000).toFixed(2), ...(await sample()) };
    moods.push(m);
    if (!m.deck && k > 2) break;
  }
  // B · rev 2.2: play it again; 1 s in, a tap on her brings the UI back and does NOT stop the voice
  let tap = null;
  const chip = page.getByTestId('listen-chip');
  if (await chip.waitFor({ timeout: 20000 }).then(() => true, () => false)) {
    await chip.click();
    const rec = await page.waitForSelector('main[data-skin-recede]', { timeout: 30000 }).then(() => true, () => false);
    await label('tap: UI back');
    const pos = () => page.evaluate(() => {
      const m = /(\d+)s \/ ~(\d+)s/.exec(document.querySelector('.oz-deck:not([data-st])')?.textContent || '');
      return m ? [+m[1], +m[2]] : null;
    });
    const p0 = await pos();
    const tapAt = +((Date.now() - t0) / 1000).toFixed(2);
    await page.touchscreen.tap(180, 200);
    await page.waitForTimeout(1200);
    const after = await sample();
    const head = await page.evaluate(() => getComputedStyle(document.querySelector('.oz-head')).opacity);
    await page.waitForTimeout(1500);
    const later = await sample();
    const p1 = await pos();
    const ok = rec && !after.recede && after.list === '1' && head === '1' && !later.recede && after.deck && !!p0 && !!p1 && p1[0] > p0[0];
    tap = { at: tapAt, p0, p1, head, after, later, ok };
    console.log(`tap on her at ${p0 && p0[0]}s/${p0 && p0[1]}s: UI ${after.recede ? 'still hidden' : 'back'} (list ${after.list}, header ${head}), ${later.recede ? 'hidden again' : 'stays back'} · voice ${p1 ? `still speaking at ${p1[0]}s` : 'STOPPED'} -> ${ok ? 'ok' : 'NO'}`);
    rows.push({ step: 'tap: UI back, voice on', want: 'UI back + still speaking', seen: `${after.recede ? 'hidden' : 'back'}/${p1 ? 'speaking' : 'stopped'}`, ok, at: tapAt, shown: tapAt + 0.7, lag: 0.7 });
  }
  console.log('speaking samples:', moods.map((m) => `${m.pose}/${m.emo || '-'}/${m.mouth ?? m.v}/${m.recede ? 'R' : 'ui'}${m.list}`).join(' '));
  // the reply over: the UI is back (owner 12-20 20:04)
  const back = await page
    .waitForFunction(() => !document.querySelector('main[data-skin-recede]') && getComputedStyle(document.querySelector('.oz-transcript')).opacity === '1', null, { timeout: 30000 })
    .then(() => true, () => false);
  const receded = moods.some((m) => m.recede && m.list === '0');
  console.log(`recede: ${receded ? 'seen' : 'NOT seen'} while speaking · UI ${back ? 'back' : 'NOT back'} after the reply`);
  rows.push({ step: 'ui back', want: 'list back after the reply', seen: back ? 'back' : 'hidden', ok: back, receded });
  await j(`${BRAIN}/session/${sub.id}`, { method: 'DELETE' }).catch(() => {});
  await label('end');
  await page.waitForTimeout(1500);
  const video = await page.video().path();
  await ctx.close();
  await b.close();
  fs.writeFileSync(path.join(OUT, `${skin}-rows.json`), JSON.stringify({ skin, ready, mounted, box: stageBox, rows, moods, tap, diag, video }, null, 1));
  console.log('video', video);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
