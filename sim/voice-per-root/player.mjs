// The phone's player (the REAL lib/speech.ts in headless Chromium, sim/voice-marks/server.mjs) says who speaks:
//   node player.mjs      starts its own page host on :27760 (BRANCH_DIR=<another branch/> = a red arm)
//   P1 a session on thor sends root; home's sends none (V1: its request has no new word)
//   P2 (V3) asked ahead on thor, then said on home: two requests; asked ahead and said on thor: one
//   P3 a line may name its own root (a switch's arrival), '' = home
//   P4 (V10) a reply in a chosen voice teaches `en@thor`, home's `en` stays; one in today's voice forgets `en@thor`
//   P5 "hear it" names its voice and takes no worn look's
import './guard.cjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const here = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(here, '../../branch/package.json'));
const { chromium } = require('playwright-core');
const PORT = Number(process.env.PORT || 27760);
const host = spawn(process.execPath, [path.join(here, '../voice-marks/server.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, bad) => (host.stdout.once('data', ok), host.once('exit', () => bad(new Error('no page host')))));
const URL0 = `http://127.0.0.1:${PORT}`;
let fails = 0;
const check = (name, ok, detail) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(detail)}`}`);
};
const browser = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 200)));
// the header the app's route adds when a chosen voice speaks (the page host is the door itself)
let chosen = '';
await page.route('**/api/tts/stream', async (r) => {
  if (!chosen) return r.continue();
  const a = await r.fetch();
  await r.fulfill({ response: a, headers: { ...a.headers(), 'x-tts-voice': chosen } });
});
await page.goto(URL0);
await page.waitForFunction(() => window.__ready === true, null, { timeout: 15_000 });
const { SESSION_ROOTS_KEY } = await import(path.join(here, '../../branch/lib/world-seed.ts'));
await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ 'on-thor': 'thor-2' })), SESSION_ROOTS_KEY);
await fetch(`${URL0}/mode`, { method: 'POST', body: JSON.stringify({ speed: 200 }) });
const reqs = async () => (await fetch(`${URL0}/reqs`)).json();
/** speak, wait until all of it is in; the requests this made */
const said = async (f, arg) => {
  const n = (await reqs()).length;
  await page.evaluate(f, arg);
  await page.waitForFunction(() => window.__sp.getSpeech().phase !== 'loading', null, { timeout: 10_000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__sp.stopSpeech());
  return (await reqs()).slice(n);
};
const say = (text, slug, opts) => said(([t, s, o]) => window.__sp.startSpeech(t, s, o), [text, slug, opts]);

let r = await say('All tests pass.', 'on-thor');
check('P1 a session on thor names its root', r.length === 1 && r[0].root === 'thor-2', r);
r = await say('All tests pass.', 'at-home');
check('P1 home names none, and sends no new word', JSON.stringify(Object.keys(r[0])) === '["text","lang","frames"]', r);
const ahead = async ([a, b]) => {
  window.__sp.prefetchSpeech('The build is green.', a);
  await new Promise((ok) => setTimeout(ok, 300));
  window.__sp.startSpeech('The build is green.', b);
};
r = await said(ahead, ['on-thor', 'at-home']);
check('P2 asked ahead on thor, said at home: two requests, home\'s own', r.length === 2 && r[0].root === 'thor-2' && r[1].root === undefined, r);
r = await said(ahead, ['on-thor', 'on-thor']);
check('P2 asked ahead and said on thor: one request', r.length === 1 && r[0].root === 'thor-2', r);
r = await say('Thor here.', 'at-home', { root: 'thor-2' });
check('P3 the line\'s own root wins over the page\'s', r[0].root === 'thor-2', r);
r = await say('Home again.', 'on-thor', { root: '' });
check('P3 and so does home', r[0].root === undefined, r);

const LONG = 'The nightly run finished and every suite is green, so the branch can go out as soon as the last review is in and nobody has more to say about it.';
const pace = () => page.evaluate(() => JSON.parse(localStorage.getItem('oz-tts-spc') || '{}'));
await say(LONG, 'at-home');
const p0 = await pace();
chosen = 'bf_emma';
await say(LONG, 'on-thor');
const p1 = await pace();
check('P4 thor\'s chosen voice is learned as thor\'s, home\'s pace stays', p0.en > 0 && p1.en === p0.en && p1['en@thor-2'] > 0, [p0, p1]);
chosen = '';
await say(LONG, 'on-thor');
const p2 = await pace();
check('P4 thor back in today\'s voice: his pace is forgotten', p2.en > 0 && !('en@thor-2' in p2), p2);
r = await say('This is how thor sounds.', '', { root: '', sample: { voice: 'bf_emma', lang: 'en' } });
check('P5 hear it names its voice', r[0].sample === 'bf_emma' && !('voice' in r[0]) && !('root' in r[0]), r);
await browser.close();
host.kill();
console.log(`== PLAYER: ${fails ? `RED (${fails})` : 'GREEN'}`);
process.exit(fails ? 1 : 0);
