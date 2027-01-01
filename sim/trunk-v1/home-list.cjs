// The browser half of sim/trunk-v1-home-list.py: two phones, the real app behind the rig's trunk.
// BASE, QR (a fresh sign-in link), COOKIES (the owner's), SHOTS (a folder). One JSON line per check.
const { chromium } = require('playwright');
const { BASE, QR, SHOTS } = process.env;
const say = (name, ok, detail) => console.log(JSON.stringify({ name, ok: !!ok, detail: String(detail ?? '').slice(0, 300) }));
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: 'allow' };

(async () => {
  const browser = await chromium.launch();
  const mine = await browser.newContext(phone);
  const other = await browser.newContext(phone);
  try {
    await mine.addCookies(
      Object.entries(JSON.parse(process.env.COOKIES)).map(([name, value]) => ({
        name, value, domain: 'localhost', path: name === 'bifrost_refresh' ? '/t/auth' : '/', httpOnly: true, secure: true, sameSite: 'Strict',
      }))
    );
    const a = await mine.newPage();
    await a.goto(`${BASE}/settings`);
    await a.getByTestId('home-trust').waitFor({ timeout: 20000 });
    say('the first phone comes in by itself and sees the list in settings', /this one/.test(await a.getByTestId('home-trust').innerText()));

    const b = await other.newPage();
    await b.goto(QR);
    await b.waitForURL((u) => !u.pathname.startsWith('/pair'), { timeout: 20000 });
    // the landing may still be on its way to the waiting page itself: that load wins, then once more
    await b.goto(`${BASE}/settings`).catch(() => b.goto(`${BASE}/settings`));
    const head = b.getByText('This device is new');
    await head.waitFor({ timeout: 20000 });
    const code = (await b.locator('#code').innerText()).trim();
    await b.screenshot({ path: `${SHOTS}/home-list-new-phone.png` });
    say('the new phone shows a number and waits', /^\d{4}$/.test(code), code);

    await a.getByTestId('home-ask').waitFor({ timeout: 20000 });
    const asked = (await a.getByTestId('home-ask-code').innerText()).trim();
    await a.screenshot({ path: `${SHOTS}/home-list-ask.png` });
    say('the first phone asks with the same number', asked === code, `${asked} / ${code}`);
    const fit = await a.getByTestId('home-ask').boundingBox();
    say('the question fits the phone', fit && fit.x >= 0 && fit.x + fit.width <= 390 && fit.y + fit.height <= 844, JSON.stringify(fit));

    await a.getByTestId('home-ask-yes').click();
    await a.getByTestId('home-ask').waitFor({ state: 'detached', timeout: 10000 });
    await b.waitForURL((u) => u.pathname === '/settings', { timeout: 20000 });
    await b.getByTestId('home-trust').waitFor({ timeout: 20000 });
    say('after the yes the new phone goes on to the page it wanted', true);

    // a link tapped open while the pass is gone: proved in place, the same address again
    await other.clearCookies({ name: 'bifrost_home' });
    await b.goto(`${BASE}/api/home/door?next=%2Fsettings`);
    await b.waitForURL((u) => u.pathname === '/settings', { timeout: 20000 });
    say('a known phone whose pass ran out passes the door by itself', true);
    await b.getByTestId('home-trust').waitFor({ timeout: 20000 }); // the app is up: its own fetch answers a refusal
    await other.clearCookies({ name: 'bifrost_home' });
    const back = await b.evaluate(async () => (await fetch('/api/home/list')).status);
    say('…and a call in the open app proves the key and goes through', back === 200, back);

    await a.reload();
    const rm = a.locator('[data-testid^=home-forget-]').first();
    await rm.waitFor({ timeout: 20000 });
    await a.getByTestId('home-trust').scrollIntoViewIfNeeded();
    await a.screenshot({ path: `${SHOTS}/home-list-settings.png` });
    const at = await rm.boundingBox();
    say('"remove" stands at the right edge', at && at.x + at.width > 340, JSON.stringify(at));
    await rm.click();
    await rm.click();
    await a.locator('[data-testid^=home-forget-]').waitFor({ state: 'detached', timeout: 10000 });
    // the removed phone's own open app leaves for the waiting page by itself, at its first refused call. When that
    // comes after our load has started it interrupts it: its own way there counts too
    const gone = b.getByText('This device is new');
    await b.goto(`${BASE}/settings`).catch(() => {});
    await gone.waitFor({ timeout: 10000 }).catch(() => b.goto(`${BASE}/settings`));
    await gone.waitFor({ timeout: 20000 });
    say('a removed phone is out and has to ask again', true);
    await a.getByTestId('home-ask-no').click({ timeout: 20000 });
    await b.getByText('Not let in').waitFor({ timeout: 10000 });
    say('a no is told to the new phone', true);
  } catch (e) {
    let i = 0;
    for (const c of browser.contexts())
      for (const p of c.pages()) {
        console.error(p.url(), (await p.evaluate(() => document.body.innerText).catch(String)).slice(0, 300));
        await p.screenshot({ path: `${SHOTS}/failed-${i++}.png` }).catch(() => {});
      }
    throw e;
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
