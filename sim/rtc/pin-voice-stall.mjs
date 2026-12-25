#!/usr/bin/env node
/** pin-voice-stall.mjs: voice over a pinned channel that stalls (live 12-01 21:22:55).
 *
 * On 12-01 the phone's pinned channel carried nothing for ~20 s. Fetches took the service
 * worker's 4 s detour to the trunk's TLS. The MAIN page's voice warm-up signal sat on the dead
 * channel, timed out at 12 s and showed "voice connect failed: signal timeout (12s)". The page
 * found the channel lost 3 s later and had it pinned again 4 s after that, and voice never
 * connected again.
 *
 * Here, in the trunk-rtc world (sim/trunk-rtc-e2e.sh --scenario pinstall), the phone pairs
 * through the VPS and opens MAIN. Then each step reloads MAIN with the channel set to stall the
 * moment the voice signal goes out: from then on nothing crosses the channel either way (the
 * page's sends and the box's answers are dropped). After `hold` ms the data channel is closed,
 * the way Chrome finally declares it lost; the page may find the stall itself sooner
 * (lib/pinned.ts stall watch). The page then opens a new channel by itself.
 *
 *   V0  a healthy channel: MAIN's voice is ready (the rig works)
 *   V1  the 12-01 case: the loss is reported at 15 s, after the signal's 12 s
 *   V2  the loss is reported at 5 s: the signal's stream is closed under it
 *   V3  nothing ever reports the loss: the page has to find the stall itself
 *   V4  the 12-25 case: a slow channel that is never lost. The signal's 101 comes, then its
 *       answers are held 9 s while the channel still trickles: LiveKit gives up by itself after
 *       5 s ("timed out while waiting for the first message")
 * V1–V4 pass when voice ends up ready on the new channel and no "voice connect failed" ever
 * shows.
 *
 *   node sim/rtc/pin-voice-stall.mjs        exit 0 = PASS   (PINSTALL_ONLY=V0,V4: those steps)
 */
import { appendFileSync, writeFileSync } from "fs";
import { join } from "path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PW_REQUIRE || "playwright");

const AP = process.env.PW_AP_URL || "";
const BASE = process.env.PW_BASE_URL || "";
const STATE = process.env.PW_STATE || "";
const PHONE_CHROME = process.env.PW_PHONE_CHROME || "";
if (!AP || !BASE || !STATE || !PHONE_CHROME) {
  console.error("run by sim/trunk-rtc-e2e.sh --scenario pinstall (the namespaced world)");
  process.exit(2);
}

const ALL = ["V0", "V1", "V2", "V3", "V4"];
const only = (process.env.PINSTALL_ONLY || ALL.join(",")).split(",");
const steps = [];
const step = (name, what, ok, extra = "") => {
  steps.push({ name, what, ok, extra });
  console.log(`${name} ${ok ? "PASS" : "FAIL"} ${what}${extra ? ` · ${extra}` : ""}`);
  try {
    appendFileSync(join(STATE, "steps.tsv"), `${name}\t${ok ? "PASS" : "FAIL"}\t${what}\t${extra}\n`);
  } catch {
    /* bare run */
  }
};

/** in the phone's page, before the app: the stall switch on the "tun" data channel, and a
 *  watch for the error line (kept across reloads) */
function phoneInit() {
  const ARM = "stall-rtc"; // "<hold ms>": the next signal open stalls the channel
  const SLOW = "slow-rtc"; // "<hold ms>": what follows the next signal's 101 comes that much later
  const dec = new TextDecoder();
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...a) {
    const dc = create.apply(this, a);
    if (a[0] !== "tun") return dc;
    const send = dc.send.bind(dc);
    let stalled = false;
    // a real stall carries nothing either way: what the box sends is dropped too
    let onmsg = null;
    Object.defineProperty(dc, "onmessage", {
      configurable: true,
      get: () => onmsg,
      set: (f) => (onmsg = f),
    });
    // V4: everything the box sends after the signal's 101 waits in order, then comes at once
    let slowId = 0; // the signal's stream, until its 101 is in
    let slowMs = 0;
    let held = null;
    dc.addEventListener("message", (e) => {
      if (held) return void held.push(e);
      if (!stalled && onmsg) onmsg.call(dc, e);
      if (!slowId || new DataView(e.data).getUint32(1) !== slowId) return;
      slowId = 0;
      held = [];
      localStorage.setItem("stall-at", String(Date.now()));
      console.log(`[stall] the 101 is in; the rest comes in ${slowMs} ms`);
      // a stream nobody knows: the channel moves, so it is never taken for a stall
      const drip = setInterval(() => {
        const f = new Uint8Array(6);
        f[0] = 2;
        new DataView(f.buffer).setUint32(1, 0xfffffff0);
        onmsg?.call(dc, { data: f.buffer });
      }, 500);
      setTimeout(() => {
        clearInterval(drip);
        const late = held;
        held = null;
        console.log(`[stall] ${late.length} held frames come in`);
        for (const x of late) onmsg?.call(dc, x);
      }, slowMs);
    });
    dc.send = (b) => {
      if (!stalled) {
        try {
          const u = b instanceof Uint8Array ? b : new Uint8Array(b);
          // OPEN (kind 1) of a stream whose head is the signal's upgrade: GET /rtc…
          if (u[0] === 1 && dec.decode(u.subarray(5, 13)).startsWith("GET /rtc")) {
            slowMs = Number(localStorage.getItem(SLOW) || 0);
            localStorage.removeItem(SLOW);
            if (slowMs > 0) slowId = new DataView(u.buffer, u.byteOffset).getUint32(1);
            const hold = Number(localStorage.getItem(ARM) || 0);
            if (hold > 0) {
              localStorage.removeItem(ARM);
              stalled = true;
              localStorage.setItem("stall-at", String(Date.now()));
              console.log(`[stall] the channel carries nothing from now on (lost in ${hold} ms)`);
              setTimeout(() => {
                console.log("[stall] the channel is found lost");
                dc.close();
              }, hold);
            }
          }
        } catch {
          /* not a frame of ours */
        }
      }
      if (stalled) return undefined; // dropped: the box never hears it
      return send(b);
    };
    return dc;
  };
  // the page's reconnects, traced (a reconnect that never comes back is the channel's story)
  const t0 = Date.now();
  const trace = (m) => console.log(`[pin] +${Date.now() - t0}ms ${m}`);
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const u = String(typeof input === "string" ? input : input?.url || input);
    if (!u.endsWith("/offer")) return realFetch(input, init);
    trace("offer →");
    try {
      const r = await realFetch(input, init);
      trace(`offer ← ${r.status}`);
      return r;
    } catch (e) {
      trace(`offer ✕ ${e}`);
      throw e;
    }
  };
  const RealPC = window.RTCPeerConnection;
  let pcs = 0;
  window.RTCPeerConnection = function (...a) {
    const pc = new RealPC(...a);
    const n = ++pcs;
    trace(`pc#${n} new`);
    pc.addEventListener("connectionstatechange", () => trace(`pc#${n} ${pc.connectionState}`));
    pc.addEventListener("iceconnectionstatechange", () => trace(`pc#${n} ice ${pc.iceConnectionState}`));
    const close = pc.close.bind(pc);
    pc.close = () => {
      trace(`pc#${n} close()`);
      return close();
    };
    return pc;
  };
  window.RTCPeerConnection.prototype = RealPC.prototype;
  setInterval(() => {
    const t = document.body ? document.body.innerText : "";
    const m = t.match(/voice connect failed[^\n]*/);
    if (m) {
      const seen = JSON.parse(localStorage.getItem("stall-errs") || "[]");
      if (!seen.some((x) => x.msg === m[0] && Date.now() - x.t < 60_000)) {
        seen.push({ t: Date.now(), msg: m[0] });
        localStorage.setItem("stall-errs", JSON.stringify(seen));
      }
    }
  }, 200);
}

const box = await chromium.launch();
const boxPage = await box.newPage();
const AP_IP = process.env.PW_AP_IP || "";
const phone = await chromium.launch({
  executablePath: PHONE_CHROME,
  args: [
    `--host-resolver-rules=MAP ${new URL(AP).hostname} ${AP_IP}`,
    "--ignore-certificate-errors",
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
  ],
});
const phoneCtx = await phone.newContext({
  ...devices["Pixel 7"],
  locale: "en-US",
  ignoreHTTPSErrors: true,
  storageState: {
    cookies: [],
    origins: [
      {
        origin: AP,
        localStorage: [
          { name: "bifrost-door", value: "v2" },
          { name: "bifrost-first-turn", value: "1" },
        ],
      },
    ],
  },
});
await phoneCtx.addInitScript(phoneInit);
const page = await phoneCtx.newPage();
const lines = [];
page.on("console", (m) => {
  const t = m.text();
  if (t.startsWith("[stall]") || t.startsWith("[pin]"))
    lines.push(`${new Date().toISOString().slice(11, 23)} ${t}`);
});
page.on("pageerror", (e) => console.log("PAGEERROR:", String(e).slice(0, 200)));

/** the page's own diag ring (lib/diag.ts): voice events since `since` */
async function voiceSince(since) {
  return page.evaluate((t0) => {
    const ev = JSON.parse(localStorage.getItem("oz-diag") || "[]");
    return ev
      .filter((e) => e.t >= t0 && (e.kind === "voice" || e.kind === "voice-fail"))
      .map((e) => ({ t: e.t - t0, kind: e.kind, msg: e.msg }));
  }, since);
}
const errsSince = (since) =>
  page.evaluate(
    (t0) => JSON.parse(localStorage.getItem("stall-errs") || "[]").filter((e) => e.t >= t0),
    since,
  );

/** reload MAIN (a fresh voice warm-up); `hold` > 0 stalls the channel at its signal, `slow` > 0
 *  holds back what follows the signal's 101 */
async function warmUp(name, what, hold, budgetMs, slow = 0) {
  if (!only.includes(name)) return;
  const t0 = Date.now();
  await page.evaluate(
    ([h, s]) => {
      if (h > 0) localStorage.setItem("stall-rtc", String(h));
      else localStorage.removeItem("stall-rtc");
      if (s > 0) localStorage.setItem("slow-rtc", String(s));
    },
    [hold, slow],
  );
  await page.reload({ timeout: 60_000 });
  let ready = null;
  // the channel's own story (the indicator): when it was found lost, when it was back
  let lostAt = 0;
  let backAt = 0;
  for (;;) {
    const ev = await voiceSince(t0).catch(() => []);
    ready = ev.find((e) => e.kind === "voice" && e.msg === "ready");
    const pin = await page
      .evaluate(() => document.querySelector('[data-testid="pin-state"]')?.getAttribute("data-state"))
      .catch(() => null);
    if (pin === "reconnecting" && !lostAt) {
      lostAt = Date.now() - t0;
      const why = await page
        .evaluate(() => document.querySelector('[data-testid="pin-state"]')?.getAttribute("title"))
        .catch(() => "");
      lines.push(`${new Date().toISOString().slice(11, 23)} [pin] ${name} lost: ${why}`);
    }
    if (pin === "pinned" && lostAt && !backAt) backAt = Date.now() - t0;
    if (ready || Date.now() - t0 > budgetMs) break;
    await page.waitForTimeout(500);
  }
  // a second look after it is ready: an error must not land late either
  await page.waitForTimeout(2_000);
  const ev = await voiceSince(t0).catch(() => []);
  const errs = await errsSince(t0).catch(() => []);
  const stallAt = Number((await page.evaluate(() => localStorage.getItem("stall-at"))) || 0);
  const stalled = hold > 0 || slow > 0 ? stallAt >= t0 : true;
  const story = ev.map((e) => `${(e.t / 1000).toFixed(1)}s ${e.kind} ${e.msg}`).join(" | ");
  console.log(`${name} voice events: ${story}`);
  if (errs.length) console.log(`${name} error lines: ${JSON.stringify(errs)}`);
  const ok = !!ready && errs.length === 0 && stalled;
  step(
    name,
    what,
    ok,
    `${ready ? `ready at ${(ready.t / 1000).toFixed(1)} s` : `not ready in ${budgetMs / 1000} s`}` +
      ` · error lines: ${errs.length ? errs.map((e) => e.msg).join(" / ") : "none"}` +
      (hold > 0 || slow > 0 ? ` · stall ${stalled ? "applied" : "NOT applied"}` : "") +
      (lostAt ? ` · channel lost ~${(lostAt / 1000).toFixed(1)} s, back ${backAt ? `~${(backAt / 1000).toFixed(1)} s` : "never"}` : ""),
  );
}

try {
  // ---------------------------------------------------------------- pair, as the owner does
  await boxPage.goto(`${BASE}/pair`);
  const qr = boxPage.getByTestId("pair-qr");
  await qr.waitFor({ state: "visible", timeout: 30_000 });
  const png = join(STATE, "pair-qr.png");
  await qr.screenshot({ path: png });
  const { execFileSync } = await import("child_process");
  const qrUrl = execFileSync("zbarimg", ["-q", "--raw", png]).toString().trim();
  await page.goto(qrUrl);
  // the landing walks the door → the roots list (e2e/trunk-rtc.spec.ts R1); a pin is stored
  await page.waitForURL((u) => !u.pathname.startsWith("/pair"), { timeout: 60_000 });
  await page.waitForFunction(() => !!JSON.parse(localStorage.getItem("bifrost.pin") || "null")?.deviceId, null, {
    timeout: 60_000,
  });
  await page.goto(`${AP}/session/main`, { timeout: 60_000 });
  const pinned = () =>
    page.waitForFunction(
      () => document.querySelector('[data-testid="pin-state"]')?.getAttribute("data-state") === "pinned",
      null,
      { timeout: 60_000 },
    );
  await pinned();
  console.log("paired, MAIN open, channel pinned");

  await warmUp("V0", "healthy pinned channel: MAIN's voice warm-up is ready", 0, 30_000);
  await warmUp(
    "V1",
    "the 12-01 stall, its loss reported at 15 s (after the signal's 12 s) → voice ready, no error line",
    15_000,
    90_000,
  );
  await warmUp(
    "V2",
    "a stall whose loss is reported at 5 s: the signal's stream closes under it → voice ready, no error line",
    5_000,
    90_000,
  );
  await warmUp(
    "V3",
    "the stall is never reported by WebRTC: the page must find it itself → voice ready, no error line",
    600_000,
    60_000,
  );
  await warmUp(
    "V4",
    "the 12-25 silence: LiveKit gives up by itself on a slow channel that is never lost → voice ready, no error line",
    0,
    60_000,
    9_000,
  );
  if (lines.length) console.log(lines.join("\n"));
} finally {
  writeFileSync(
    join(STATE, "pin-voice-stall.json"),
    JSON.stringify({ steps, exit: steps.every((s) => s.ok) ? 0 : 1 }, null, 1),
  );
  await phone.close().catch(() => {});
  await box.close().catch(() => {});
}
process.exit(steps.length === only.length && steps.every((s) => s.ok) ? 0 : 1);
