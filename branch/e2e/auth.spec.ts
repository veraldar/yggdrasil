import { expect, test } from '@playwright/test';

/**
 * S1 seam (v0.9): device tokens at the seam — mint, gate, revoke.
 *
 * Runs against PW_BASE_URL (a lab server — never the live :8080: the first
 * two tests mint into the target's device registry). The server must run
 * with BIFROST_AUTH=devices for the gating half; the first two also hold in
 * tailnet mode (the zero-change default — the trusted network mints).
 */

const ADMIN = process.env.BIFROST_ADMIN_TOKEN || '';
const authHeaders = (token?: string) => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  'Content-Type': 'application/json',
});

test('pair mints a device token that opens /api and revocation closes it', async ({ request }) => {
  // mint through the pairing surface (admin/tailnet-gated)
  const mint = await request.post('/api/pair', {
    data: { name: 'e2e-device' },
    headers: authHeaders(ADMIN),
  });
  expect(mint.status()).toBe(200);
  const { id, token } = await mint.json();
  expect(token).toMatch(/^bfnd-/);

  // the token validates and lists devices
  const list = await request.get('/api/pair', { headers: authHeaders(token) });
  expect(list.status()).toBe(200);
  const devices = (await list.json()).devices as Array<{ id: string; revoked: boolean }>;
  expect(devices.some((d) => d.id === id && !d.revoked)).toBeTruthy();

  // a garbage token must NOT list devices (mint route fail-closed)
  const bad = await request.get('/api/pair', {
    headers: authHeaders('bfnd-not-a-real-token-value'),
  });
  expect(bad.status()).toBe(401);

  // revoke
  const rev = await request.delete('/api/pair/devices', {
    data: { id },
    headers: authHeaders(ADMIN),
  });
  expect(rev.status()).toBe(200);

  // revoked token can no longer list…
  const after = await request.get('/api/pair', { headers: authHeaders(token) });
  expect(after.status()).toBe(401);
  // …and is gone from the admin view
  const adminList = await request.get('/api/pair', { headers: authHeaders(ADMIN) });
  const rest = (await adminList.json()).devices as Array<{ id: string; revoked: boolean }>;
  expect(rest.find((d) => d.id === id)?.revoked).toBe(true);
});

test('pairing refuses garbage admin credentials (fail closed)', async ({ request }) => {
  // when an admin token IS configured, a wrong one must 403; without one the
  // route rides the declared auth layer — assert the route never leaks a
  // token to an unauthenticated caller in devices mode is covered by the
  // middleware spec; here we assert the shape stays honest in tailnet mode.
  const mint = await request.post('/api/pair', {
    data: { name: 'fail-closed-probe' },
    headers: authHeaders(ADMIN ? 'bfnd-wrong-admin-token' : undefined),
  });
  if (ADMIN) {
    expect([401, 403]).toContain(mint.status());
  } else {
    // tailnet mode: trusted network mints — but the response must be a token
    expect((await mint.json()).token).toMatch(/^bfnd-/);
  }
});

/**
 * S1 FULL semantics (v0.9): short-lived region-bound access tokens, rotating
 * refresh with theft detection, one-time pairing codes, per-device rate
 * limits, spoof-proof box console. Needs the devices-mode server (server.mjs,
 * BIFROST_AUTH=devices) — scripts/v09-ladder.sh runs the whole box isolated:
 *   PW_DEVICES_MODE=1 PW_LAN_URL=http://<lan-ip>:<port>
 * Server env the timings below assume: BIFROST_ACCESS_TTL_S=30
 * BIFROST_PAIR_TTL_S=20 BIFROST_ROTATE_GRACE_S=2 BIFROST_RATE_BURST=120
 * BIFROST_RATE_PER_SEC=2.
 */
test.describe('S1 full semantics', () => {
  const LAN = process.env.PW_LAN_URL || '';
  test.skip(
    process.env.PW_DEVICES_MODE !== '1' || !LAN,
    'needs the devices-mode server + PW_LAN_URL (scripts/v09-ladder.sh)'
  );

  test('access token is bound to its network region; re-auth = refresh, which rebinds', async ({
    playwright,
    request,
  }) => {
    const lan = await playwright.request.newContext({ baseURL: LAN });
    const mint = await lan.post('/api/pair', {
      data: { name: 'region-probe' },
      headers: authHeaders(ADMIN),
    });
    expect(mint.status()).toBe(200);
    const { id, accessToken, refreshToken } = await mint.json();
    expect((await lan.get('/api/ping', { headers: authHeaders(accessToken) })).status()).toBe(200);

    // same token, another network → refused with the way back
    const moved = await request.get('/api/ping', { headers: authHeaders(accessToken) });
    expect(moved.status()).toBe(401);
    expect(await moved.json()).toMatchObject({ why: 'region', reauth: 'refresh' });

    // the refresh credential re-authenticates from the new region
    const ref = await request.post('/api/pair/refresh', { data: { refreshToken } });
    expect(ref.status()).toBe(200);
    const fresh = await ref.json();
    expect(fresh.regionChanged).toBe(true);
    expect(
      (await request.get('/api/ping', { headers: authHeaders(fresh.accessToken) })).status()
    ).toBe(200);
    const list = await (await request.get('/api/pair', { headers: authHeaders(ADMIN) })).json();
    expect(list.devices.find((d: { id: string }) => d.id === id)).toMatchObject({
      region: expect.stringMatching(/^lan:/),
      lastRegion: 'loopback',
      regionChanges: 1,
    });
    await lan.dispose();
  });

  test('refresh rotates; a replayed refresh token revokes the device (theft signal)', async ({
    request,
  }) => {
    const { accessToken, refreshToken: r1 } = await (
      await request.post('/api/pair', {
        data: { name: 'theft-probe' },
        headers: authHeaders(ADMIN),
      })
    ).json();
    const rot = await (
      await request.post('/api/pair/refresh', { data: { refreshToken: r1 } })
    ).json();
    expect(rot.refreshToken).not.toBe(r1);
    expect(rot.accessToken).not.toBe(accessToken);
    await new Promise((r) => setTimeout(r, 2500)); // past the race grace
    const replay = await request.post('/api/pair/refresh', { data: { refreshToken: r1 } });
    expect(replay.status()).toBe(401);
    expect((await replay.json()).why).toBe('reuse');
    // the whole lineage is dead, including the legitimately rotated tokens
    const after = await request.get('/api/ping', { headers: authHeaders(rot.accessToken) });
    expect((await after.json()).why).toBe('revoked');
    const r2 = await request.post('/api/pair/refresh', {
      data: { refreshToken: rot.refreshToken },
    });
    expect(r2.status()).toBe(401);
  });

  test('a refresh replayed inside the race grace re-rotates (not theft)', async ({ request }) => {
    const mint = await (
      await request.post('/api/pair', {
        data: { name: 'grace-probe' },
        headers: authHeaders(ADMIN),
      })
    ).json();
    const rot = await (
      await request.post('/api/pair/refresh', { data: { refreshToken: mint.refreshToken } })
    ).json();
    // inside the grace (2 s here, 10 min live): a second surface presenting
    // the token the first one just rotated away is a race, not a thief
    await new Promise((r) => setTimeout(r, 300));
    const replay = await request.post('/api/pair/refresh', {
      data: { refreshToken: mint.refreshToken },
    });
    expect(replay.status()).toBe(200);
    // the lineage lives on: the token the first rotation minted still works
    expect((await request.get('/api/ping', { headers: authHeaders(rot.accessToken) })).status()).toBe(
      200
    );
  });

  test('several 401s on one page fire ONE refresh, and the rotated cookie keeps working', async ({
    page,
    request,
  }) => {
    const mint = await (
      await request.post('/api/pair', {
        data: { name: 'single-flight-probe' },
        headers: authHeaders(ADMIN),
      })
    ).json();
    const LAN = process.env.PW_LAN_URL || '';
    await page.context().addCookies([
      { name: 'bifrost_device', value: mint.accessToken, domain: '192.168.77.2', path: '/' },
      {
        name: 'bifrost_refresh',
        value: mint.refreshToken,
        domain: '192.168.77.2',
        path: '/api/pair',
      },
    ]);
    let refreshes = 0;
    await page.route('**/api/pair/refresh', async (route) => {
      refreshes += 1;
      await route.continue();
    });
    await page.goto(`${LAN}/settings`);
    await page.waitForTimeout(500);
    refreshes = 0; // the page load's own region re-auth has settled; count only the storm
    // three stale endpoints at once — the shape that killed devices live
    // (four rotations in 1.8 s): one page, many 401s, ONE refresh POST
    await page.evaluate(async () => {
      await Promise.all([
        fetch('/api/ping', { headers: { authorization: 'Bearer bfnd-stale-token-not-real' } }),
        fetch('/api/build', { headers: { authorization: 'Bearer bfnd-stale-token-not-real' } }),
        fetch('/api/session', { headers: { authorization: 'Bearer bfnd-stale-token-not-real' } }),
      ]);
    });
    await page.waitForTimeout(300);
    expect(refreshes).toBe(1);
    // the rotation landed in order: the cookie the page now holds is the
    // registry's newest hash, and plain (cookie-carried) calls work
    const ok = await page.evaluate(async () => (await fetch('/api/ping')).status);
    expect(ok).toBe(200);
  });

  test('two surfaces refreshing together leave the newest cookie in the jar (no theft)', async ({
    context,
    request,
  }) => {
    test.setTimeout(60_000);
    const mint = await (
      await request.post('/api/pair', {
        data: { name: 'two-surface-probe' },
        headers: authHeaders(ADMIN),
      })
    ).json();
    const LAN = process.env.PW_LAN_URL || '';
    const cookie = (name: string, value: string, path: string) => ({
      name,
      value,
      domain: '192.168.77.2',
      path,
    });
    // two same-origin surfaces: one browser — one cookie jar, one lock table
    const pages = await Promise.all([
      context.newPage(),
      context.newPage(),
      context.newPage(),
    ]);
    await context.addCookies([
      cookie('bifrost_device', mint.accessToken, '/'),
      cookie('bifrost_refresh', mint.refreshToken, '/api/pair'),
    ]);
    // each surface storms several stale endpoints at once
    await Promise.all(
      pages.map(async (page) => {
        await page.goto(`${LAN}/settings`);
        return page.evaluate(async () => {
          await Promise.all([
            fetch('/api/ping', { headers: { authorization: 'Bearer bfnd-stale-token-not-real' } }),
            fetch('/api/build', { headers: { authorization: 'Bearer bfnd-stale-token-not-real' } }),
          ]);
        });
      })
    );
    // past the lab grace (2 s): a surface still holding a rotated-away cookie
    // now reads as theft. With rotations serialized (Web Lock), the jar's
    // last-applied Set-Cookie is always the registry's newest hash — nobody is
    // stale. Unordered, this exact sequence revoked devices live (12-12).
    await new Promise((r) => setTimeout(r, 2_300));
    const late = await pages[0].evaluate(async () => (await fetch('/api/ping')).status);
    expect(late).toBe(200);
    const list = await (await request.get('/api/pair', { headers: authHeaders(ADMIN) })).json();
    expect(list.devices.find((d: { id: string }) => d.id === mint.id)).toMatchObject({
      revoked: false,
    });
    await Promise.all(pages.map((p) => p.close()));
  });

  test('access tokens are short-lived: expiry answers reauth=refresh', async ({ request }) => {
    test.setTimeout(90_000);
    const { accessToken, refreshToken } = await (
      await request.post('/api/pair', { data: { name: 'ttl-probe' }, headers: authHeaders(ADMIN) })
    ).json();
    expect((await request.get('/api/ping', { headers: authHeaders(accessToken) })).status()).toBe(
      200
    );
    await new Promise((r) => setTimeout(r, 31_000));
    const late = await request.get('/api/ping', { headers: authHeaders(accessToken) });
    expect(late.status()).toBe(401);
    expect(await late.json()).toMatchObject({ why: 'expired', reauth: 'refresh' });
    const ref = await request.post('/api/pair/refresh', { data: { refreshToken } });
    expect(ref.status()).toBe(200);
  });

  test('pairing codes: one use, expiring, revoke-on-repair; spoofed console refused', async ({
    playwright,
    request,
  }) => {
    test.setTimeout(90_000);
    const lan = await playwright.request.newContext({ baseURL: LAN });
    // a LAN client claiming to be the box console (loopback) is not
    const spoof = await lan.post('/api/pair/code', {
      headers: { 'x-bifrost-peer': '127.0.0.1', 'x-forwarded-for': '127.0.0.1' },
    });
    expect(spoof.status()).toBe(403);

    const codeOf = async () => {
      const r = await request.post('/api/pair/code'); // loopback = the box console
      expect(r.status()).toBe(200);
      return new URLSearchParams((await r.json()).url.split('#')[1]).get('code')!;
    };
    const c1 = await codeOf();
    const first = await lan.post('/api/pair/claim', { data: { code: c1, name: 'claim-probe' } });
    expect(first.status()).toBe(200);
    const devA = (await first.json()).id;
    const replay = await lan.post('/api/pair/claim', { data: { code: c1 } });
    expect(replay.status()).toBe(410);
    expect((await replay.json()).why).toBe('used');

    // re-pair from the same browser (it still holds A's refresh cookie) retires A
    const second = await lan.post('/api/pair/claim', {
      data: { code: await codeOf(), name: 'claim-probe' },
    });
    const devB = (await second.json()).id;
    const reg = await (await request.get('/api/pair', { headers: authHeaders(ADMIN) })).json();
    const byId = (x: string) => reg.devices.find((d: { id: string }) => d.id === x);
    expect(byId(devA)).toMatchObject({ revoked: true, revokedWhy: 're-paired' });
    expect(byId(devB).revoked).toBe(false);

    const stale = await codeOf();
    await new Promise((r) => setTimeout(r, 21_000));
    const late = await lan.post('/api/pair/claim', { data: { code: stale } });
    expect(late.status()).toBe(410);
    expect((await late.json()).why).toBe('expired');
    await lan.dispose();
  });

  test('rate limit is per device credential', async ({ request }) => {
    const mint = async (name: string) =>
      (
        await (
          await request.post('/api/pair', { data: { name }, headers: authHeaders(ADMIN) })
        ).json()
      ).accessToken as string;
    const noisy = await mint('rate-noisy');
    const calm = await mint('rate-calm');
    const codes = await Promise.all(
      Array.from({ length: 160 }, () =>
        request.get('/api/ping', { headers: authHeaders(noisy) }).then((r) => r.status())
      )
    );
    expect(codes.filter((c) => c === 429).length).toBeGreaterThan(0);
    expect(codes.filter((c) => c === 200).length).toBeGreaterThanOrEqual(100);
    // another device's bucket is untouched
    expect((await request.get('/api/ping', { headers: authHeaders(calm) })).status()).toBe(200);
  });
});
