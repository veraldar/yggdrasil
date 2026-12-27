// Is Vanta still there when the owner comes back? The app takes a live figure off the screen when it says nothing for 10 s, and she says
// nothing while the page is hidden (another app, the screen off). Two arms: hidden for a moment, hidden for 14 s; both must keep her.
//   node hidden-page.cjs    env: PW · APP=<the rig's app> · home wears Vanta already (emotions.cjs or a PUT)
const { chromium, devices } = require(process.env.PW || "playwright");
const APP = process.env.APP;
let bad = 0;
(async () => {
  const b = await chromium.launch({
    args: [
      "--use-gl=angle",
      "--use-angle=gl-egl",
      "--ignore-gpu-blocklist",
      "--enable-gpu",
    ],
  });
  for (const SECS of [0, 14]) {
    const c = await b.newContext({
      ...devices["Pixel 7"],
      viewport: { width: 360, height: 640 },
      deviceScaleFactor: 1,
      serviceWorkers: "block",
    });
    await c.addInitScript(() => {
      try {
        localStorage.setItem("bifrost-door", "v2");
        localStorage.setItem("bifrost-first-turn", "1");
      } catch {}
      window.__hid = false;
      for (const k of ["hidden", "visibilityState"])
        Object.defineProperty(document, k, {
          get: () =>
            k === "hidden" ? window.__hid : window.__hid ? "hidden" : "visible",
          configurable: true,
        });
      if (window === top)
        addEventListener(
          "message",
          (e) => {
            const d = e.data;
            if (d?.ygg === "skin/1" && d.kind === "perf" && !d.kept) {
              window.__n = (window.__n || 0) + 1;
              if (d.fps < 20) {
                e.stopImmediatePropagation();
                dispatchEvent(
                  new MessageEvent("message", {
                    data: { ...d, fps: 20, kept: true },
                    source: e.source,
                    origin: e.origin,
                  }),
                );
              }
            }
          },
          true,
        );
    });
    const p = await c.newPage();
    const off = [];
    p.on("request", (r) => {
      if (/diag/.test(r.url()) && /stage off/.test(r.postData() || ""))
        off.push((r.postData().match(/vanta main stage off[^"]*/) || [])[0]);
    });
    await p.goto(APP + "/session/main");
    await p.waitForSelector('[data-testid="skin-main"][data-state="ready"]', {
      timeout: 40000,
    });
    await p.waitForTimeout(3000);
    const flip = async (h) => {
      for (const f of p.frames())
        await f
          .evaluate((h) => {
            window.__hid = h;
            document.dispatchEvent(new Event("visibilitychange"));
          }, h)
          .catch(() => {});
    };
    const n = () => p.evaluate(() => window.__n);
    const n0 = await n();
    await flip(true);
    await p.waitForTimeout((SECS || 14) * 1000 * (SECS ? 1 : 0) + 500);
    const n1 = await n();
    await flip(false);
    await p.waitForTimeout(3000);
    console.log(
      `hidden ${SECS} s: perf words while hidden ${n1 - n0}; figure after: ${(await p.locator('[data-testid="skin-main"]').count()) ? await p.locator('[data-testid="skin-main"]').first().getAttribute("data-state") : "GONE"}; ${off}`,
    );
    if (
      !(await p
        .locator('[data-testid="skin-main"][data-state="ready"]')
        .count())
    )
      bad++;
    await c.close();
  }
  await b.close();
  console.log(bad ? "FAIL she is gone" : "PASS she is there");
  process.exit(bad ? 1 : 0);
})();
