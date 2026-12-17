import { type APIRequestContext, type Page, expect, test } from '@playwright/test';
import { OC } from './brain';

/** Settings v2 (12-17): the role editor is /roots/<home>/roles/[name] (/agents/[name] forwards there),
 *  its calls are /api/roots/<root>/agent/<name>, its save button is `role-save`, and the tool chips sit
 *  in the closed `more` fold (`block-more`) — each flow opens it after a load. Assertions unchanged.
 *
 *  DIAGNOSIS (owner report, live release 20261211-1627-edde215a): on /agents/[name], after a
 *  model pick through the new searchable picker, the role's TOOLS selection does not persist —
 *  a bash tick + a 200 PUT never lands, and a save from the research page wrote marketer.
 *  Server is exonerated (profiles.rs upsert is field-wise; live GETs return tools:true). The
 *  suspect is client state/navigation staleness in app/agents/[name]/page.tsx.
 *  This spec reproduces the owner's flows on the twin rig and records exactly where the tick
 *  dies. EVERY /api/agents/* exchange is captured as a timeline event: {url, requestBody,
 *  responseBody.tools, responseBody.model, status, pageUrl (the page's own visible state —
 *  which role's editor was on screen when the answer landed)}. The role a save used is read
 *  from the captured request's own URL. GET responses' tools are captured in the same array.
 *  Each test resets marketer/research tools through the brain first (serial-safe, rig stays up). */
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

type Ev = {
  at: number;
  kind: 'PUT' | 'GET';
  role: string;
  status: number;
  url: string;
  /** the page's own visible state when this exchange landed */
  pageUrl: string;
  requestBody: string | null;
  respTools: unknown;
  respModel: unknown;
};

const roleOf = (url: string) =>
  /\/api\/roots\/[^/]+\/agent\/([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? '?';

/** the home root's roles page, e.g. /roots/omarchy/roles (the twin's own name — read, never assumed) */
let ROLES = '';
test.beforeAll(async ({ request }) => {
  const t = (await (await request.get('/api/roots')).json()) as { home?: { name?: string } };
  expect(t.home?.name, 'the twin names its home root').toBeTruthy();
  ROLES = `/roots/${encodeURIComponent(t.home!.name!)}/roles`;
});
/** the tools live in the closed "more" fold: open it (after every load) */
const openMore = async (page: Page) => {
  const more = page.getByTestId('block-more');
  await more.waitFor();
  if (!(await more.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await more.locator('summary').tap();
  }
};
/** the role page, loaded, with its tools open */
const openRole = async (page: Page, role: string) => {
  await page.goto(`${ROLES}/${role}`);
  await page.getByTestId('model-pick').waitFor();
  await openMore(page);
};

const recorder = (page: Page) => {
  const events: Ev[] = [];
  page.on('response', async (r) => {
    const req = r.request();
    const url = req.url();
    if (!/\/api\/roots\/[^/]+\/agent\/[A-Za-z0-9_-]+$/.test(url.split('?')[0])) return;
    const method = req.method();
    if (method !== 'PUT' && method !== 'GET') return;
    const body = (await r.json().catch(() => null)) as
      { tools?: unknown; model?: unknown } | unknown[] | null;
    const isList = Array.isArray(body);
    events.push({
      at: Date.now(),
      kind: method === 'PUT' ? 'PUT' : 'GET',
      role: roleOf(url),
      status: r.status(),
      url,
      pageUrl: page.url(),
      requestBody: method === 'PUT' ? (req.postData() ?? null) : null,
      respTools:
        body === null ? null : isList ? `<list of ${(body as unknown[]).length}>` : body.tools,
      respModel: body === null || isList ? null : body.model,
    });
  });
  return events;
};

const dumpEvents = (label: string, events: Ev[]) => {
  const lines = events.map(
    (e, i) =>
      `[${label}] #${i + 1} ${e.kind} ${e.status} role=${e.role} ${e.url}\n` +
      `    page-showing: ${e.pageUrl}\n` +
      `    request: ${e.requestBody ?? '—'}\n` +
      `    response.tools: ${JSON.stringify(e.respTools)}\n` +
      `    response.model: ${JSON.stringify(e.respModel)}`
  );
  console.log(lines.join('\n') || `[${label}] no role traffic captured`);
};

const chip = (page: Page, tool: string) =>
  page.getByTestId('block-more').getByRole('button', { name: tool, exact: true });

/** await the PUT (the app relays to the brain; the brain answers the full detail) */
const putDone = (page: Page, role: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === 'PUT' &&
      new URL(r.url()).pathname.endsWith(`/agent/${role}`) &&
      r.status() === 200
  );

/** tools as the twin brain has them right now */
const brainTools = async (request: APIRequestContext, role: string) =>
  (await (await request.get(`${OC}/agent/${role}`)).json()).tools;

/** restore the snapshot tools of a role the flows may have dirtied (brain PUT, rig untouched;
 *  tools-only — upsert is field-wise, and the snapshot's omlx model is not servable here).
 *  `overrides` let a flow start from a deliberate state (flow E needs bash AND write off). */
const resetRole = async (
  request: APIRequestContext,
  role: 'marketer' | 'research',
  overrides?: Record<string, boolean>
) => {
  const tools: Record<string, boolean> =
    role === 'marketer'
      ? {
          bash: false,
          edit: true,
          glob: true,
          grep: true,
          read: true,
          todowrite: true,
          webfetch: true,
          write: true,
        }
      : {
          bash: false,
          edit: true,
          glob: true,
          grep: true,
          read: true,
          todowrite: true,
          webfetch: true,
          write: false,
        };
  Object.assign(tools, overrides ?? {});
  const r = await request.put(`${OC}/agent/${role}`, { data: { tools } });
  expect(r.ok(), `reset ${role}`).toBeTruthy();
};

/** save from the editor, let the timeline record the answer, print it */
async function tapSave(page: Page, label: string, events: Ev[], role: string) {
  const respP = putDone(page, role);
  await page.getByTestId('role-save').tap();
  await respP;
  await page.waitForTimeout(250); // let the response listener file the answer
  dumpEvents(label, events);
}

/** seed a same-origin back history (a fresh context has none): roles -> marketer */
async function seedBackHistory(page: Page) {
  await page.goto(ROLES);
  await page.locator('[data-testid="role-row"][data-role="marketer"]').tap();
  await page.waitForURL(`**${ROLES}/marketer`);
  await page.getByTestId('model-pick').waitFor();
  await openMore(page);
}

/** the model row's own text (whose detail is on screen right now) */
const modelRow = (page: Page) => page.getByTestId('model-pick').textContent();

test('flow A: same-page model change keeps the ticked tools', async ({ page, request }) => {
  await resetRole(request, 'marketer');
  const events = recorder(page);

  console.log(
    '[A] brain BEFORE marketer.tools =',
    JSON.stringify(await brainTools(request, 'marketer'))
  );

  await openRole(page, 'marketer');
  await expect(chip(page, 'read')).toHaveAttribute('aria-pressed', 'true');

  // pick a model that is guaranteed DIFFERENT from the current one (a re-run may start
  // on a glm already; the diff-based save omits an unchanged model by design)
  const cur = (await (await request.get(`${OC}/agent/marketer`)).json()).model || 'default';
  const pickTo = cur.includes('glm-5.3-flash') ? 'glm-5.3' : 'glm-5.3-flash';
  console.log('[A] current model =', cur, '· picking', pickTo);

  // tick bash (off in the snapshot)
  await chip(page, 'bash').tap();
  await expect(chip(page, 'bash')).toHaveAttribute('aria-pressed', 'true');

  // model picker: filter and pick it (assert one row tap)
  await page.getByTestId('model-pick').tap();
  await page.getByLabel('filter models').fill(pickTo);
  await page
    .getByTestId('picker-list')
    .getByRole('button', { name: new RegExp(pickTo.replace('.', '\\.')) })
    .first()
    .tap();

  await tapSave(page, 'A', events, 'marketer');

  const put = events.find((e) => e.kind === 'PUT');
  const body = put ? (JSON.parse(put.requestBody!) as Record<string, unknown>) : null;
  console.log('[A] captured request =', put?.requestBody);

  // reload: does the chip survive?
  await page.reload();
  await page.getByTestId('model-pick').waitFor();
  await openMore(page);
  const afterReload = await chip(page, 'bash').getAttribute('aria-pressed');
  console.log('[A] after reload bash aria-pressed =', afterReload);

  const after = await brainTools(request, 'marketer');
  console.log('[A] brain AFTER marketer.tools =', JSON.stringify(after));

  expect(put, 'a PUT was captured').toBeTruthy();
  expect(
    (body as { tools?: Record<string, boolean> })?.tools?.bash,
    '(a) PUT body tools.bash'
  ).toBe(true);
  expect((body as { model?: string })?.model, '(a) PUT body model is the picked model').toBe(
    pickTo
  );
  expect(put?.respTools, '(a2) PUT response.tools').toEqual((body as { tools?: unknown }).tools);
  expect(put?.respModel, '(a2) PUT response.model').toBe(pickTo);
  expect(put?.pageUrl, '(a3) the editor page was on screen').toContain(`${ROLES}/marketer`);
  expect(afterReload, '(b) bash chip aria-pressed after reload').toBe('true');
  expect(after?.bash, '(c) brain GET tools.bash').toBe(true);
});

test('flow B: back to the list, open research, tick bash, save hits research', async ({
  page,
  request,
}) => {
  await resetRole(request, 'research');
  await resetRole(request, 'marketer');
  const events = recorder(page);

  console.log(
    '[B] brain BEFORE research.tools =',
    JSON.stringify(await brainTools(request, 'research'))
  );

  await seedBackHistory(page);

  // owner's path: header back to the roles list, then tap the research row
  await page.getByRole('link', { name: 'roles', exact: true }).tap();
  await page.waitForURL(`**${ROLES}`);
  await page.locator('[data-testid="role-row"][data-role="research"]').tap();
  await page.waitForURL(`**${ROLES}/research`);
  await page.getByTestId('model-pick').waitFor();
  await openMore(page);

  await expect(chip(page, 'bash')).toHaveAttribute('aria-pressed', 'false');
  await chip(page, 'bash').tap();
  await expect(chip(page, 'bash')).toHaveAttribute('aria-pressed', 'true');

  await tapSave(page, 'B', events, 'research');

  const puts = events.filter((e) => e.kind === 'PUT');
  const hit = puts[0]?.url ?? 'NONE';
  console.log('[B] PUT url =', hit);
  console.log('[B] PUT request =', puts[0]?.requestBody);

  await page.reload();
  await page.getByTestId('model-pick').waitFor();
  await openMore(page);
  const afterReload = await chip(page, 'bash').getAttribute('aria-pressed');
  console.log('[B] after reload research bash aria-pressed =', afterReload);
  const after = await brainTools(request, 'research');
  console.log('[B] brain AFTER research.tools =', JSON.stringify(after));

  expect(hit, 'the PUT went to research').toContain('/agent/research');
  expect(puts[0]?.role, 'the save used research').toBe('research');
  expect(afterReload, '(b) research bash chip after reload').toBe('true');
  expect(after?.bash, '(c) brain GET research tools.bash').toBe(true);
});

test("flow C: the owner's odd flow — save in flight (phone latency), back, row tap mid-save", async ({
  page,
  request,
}) => {
  await resetRole(request, 'marketer');
  await resetRole(request, 'research');
  const events = recorder(page);
  // the phone's network: the FIRST marketer PUT's answer is held ~1.2s in the browser
  // (the brain persists immediately) — the owner navigated before his save finished
  let delayed = false;
  await page.route('**/api/roots/*/agent/marketer', async (route) => {
    if (route.request().method() === 'PUT' && !delayed) {
      delayed = true;
      await new Promise((r) => setTimeout(r, 1200));
    }
    await route.continue();
  });

  console.log(
    '[C] brain BEFORE marketer.tools =',
    JSON.stringify(await brainTools(request, 'marketer'))
  );
  console.log(
    '[C] brain BEFORE research.tools =',
    JSON.stringify(await brainTools(request, 'research'))
  );

  await seedBackHistory(page);

  // pick glm-5.3, tap save, and navigate away while the save is still in flight
  await page.getByTestId('model-pick').tap();
  await page.getByLabel('filter models').fill('glm-5.3');
  await page
    .getByTestId('picker-list')
    .getByRole('button', { name: /glm-5\.3/ })
    .first()
    .tap();
  await page.getByTestId('role-save').tap();
  await page.getByRole('link', { name: 'roles', exact: true }).tap(); // mid-save
  await page.waitForURL(`**${ROLES}`);
  await page.locator('[data-testid="role-row"][data-role="research"]').tap(); // client-side Link nav
  await page.waitForURL(`**${ROLES}/research`);
  await page.waitForTimeout(1500); // let the transition + the late PUT answer land
  await page.getByTestId('model-pick').waitFor();
  await openMore(page);

  await chip(page, 'bash').tap();
  await expect(chip(page, 'bash')).toHaveAttribute('aria-pressed', 'true');
  await tapSave(page, 'C', events, 'research');

  // the C guard: the marketer save's answer landed while the research page was showing —
  // it must NOT have painted its draft here (research keeps its own model on the row)
  const onScreen = await modelRow(page);
  console.log('[C] research model row after the late answer =', onScreen);
  expect(onScreen, 'the late marketer answer must not repaint the research page').not.toContain(
    'glm-5.3'
  );

  console.log('[C] FULL role timeline (requests, answers, page state):');
  dumpEvents('C', events);

  const puts = events.filter((e) => e.kind === 'PUT');
  const m = await brainTools(request, 'marketer');
  const r = await brainTools(request, 'research');
  console.log('[C] brain AFTER marketer.tools =', JSON.stringify(m));
  console.log('[C] brain AFTER research.tools =', JSON.stringify(r));

  // the owner's symptom, asserted: a save made on the research page must not write marketer
  const afterFirst = puts.slice(1); // PUT#1 is the (delayed) marketer model save
  for (const p of afterFirst)
    expect(p.role, 'a save on the research page must not PUT to marketer').not.toBe('marketer');
  const resPut = afterFirst.find((p) => p.role === 'research');
  expect(resPut, 'the research save produced a PUT').toBeTruthy();
  expect(JSON.parse(resPut!.requestBody!).tools?.bash, 'research PUT body tools.bash').toBe(true);
  expect(r?.bash, 'research tools.bash persisted').toBe(true);
});

test('flow D: rapid tick+save same page, five repetitions (fast-tap stale-closure race)', async ({
  page,
  request,
}) => {
  const events = recorder(page);
  let lost = 0;
  const bodies: string[] = [];
  for (let i = 1; i <= 5; i++) {
    await resetRole(request, 'marketer');
    await openRole(page, 'marketer');
    await chip(page, 'bash').tap();
    await page.getByTestId('role-save').tap(); // immediately — no waits
    const resp = await page.waitForResponse(
      (r) =>
        r.request().method() === 'PUT' &&
        new URL(r.url()).pathname.endsWith('/agent/marketer') &&
        r.status() === 200
    );
    const d = await resp.json();
    const carried = d.tools?.bash === true;
    const lastPut = [...events].reverse().find((e) => e.kind === 'PUT');
    bodies.push(
      `rep${i}: body.tools.bash=${JSON.parse(lastPut!.requestBody!).tools?.bash} · response.tools.bash=${(lastPut!.respTools as Record<string, boolean>)?.bash} · persisted=${d.tools?.bash}`
    );
    if (!carried) lost++;
  }
  console.log('[D] five rapid tick+save reps:\n' + bodies.join('\n'));
  console.log(`[D] tick lost in ${lost}/5 reps`);
  expect(lost, 'a tick followed immediately by save must persist').toBe(0);
});

test('flow E (fix asserted): a tick made while a save is in flight SURVIVES the answer landing', async ({
  page,
  request,
}) => {
  // two tools OFF so both taps below are real on->on ticks (the snapshot has write ON for
  // marketer — a "tick write" there would UN-tick it, which is what bit the first run)
  await resetRole(request, 'marketer', { write: false });
  const events = recorder(page);
  // the phone's latency: the FIRST PUT's ANSWER is held 1.2s in the browser — the tick
  // below happens while that save is in flight (the owner's window)
  let delayed = false;
  await page.route('**/api/roots/*/agent/marketer', async (route) => {
    if (route.request().method() === 'PUT' && !delayed) {
      delayed = true;
      await new Promise((r) => setTimeout(r, 1200));
    }
    await route.continue();
  });

  await openRole(page, 'marketer');

  // save #1: the bash tick
  await chip(page, 'bash').tap();
  await expect(chip(page, 'bash')).toHaveAttribute('aria-pressed', 'true');
  const p1 = putDone(page, 'marketer');
  await page.getByTestId('role-save').tap();

  // while that save flies: tick another tool
  await chip(page, 'write').tap();
  await expect(chip(page, 'write')).toHaveAttribute('aria-pressed', 'true');

  // the answer lands — the chips must NOT flip back (the old code wiped the draft here)
  await p1;
  await page.waitForTimeout(300);
  const bashAfter = await chip(page, 'bash').getAttribute('aria-pressed');
  const writeAfter = await chip(page, 'write').getAttribute('aria-pressed');
  console.log(
    '[E] chips after the in-flight answer landed: bash =',
    bashAfter,
    '· write =',
    writeAfter
  );
  expect(bashAfter, 'the bash tick survives the answer landing').toBe('true');
  expect(writeAfter, 'the write tick survives the answer landing').toBe('true');

  // save #2: its body must carry BOTH ticks
  const p2 = putDone(page, 'marketer');
  await page.getByTestId('role-save').tap();
  await p2;
  await page.waitForTimeout(250);
  console.log('[E] FULL role timeline:');
  dumpEvents('E', events);

  const puts = events.filter((e) => e.kind === 'PUT');
  expect(puts.length, 'two saves happened').toBe(2);
  const body2 = JSON.parse(puts[1].requestBody!) as { tools?: Record<string, boolean> };
  console.log('[E] PUT#2 request =', puts[1].requestBody);
  expect(body2.tools?.bash, 'PUT#2 carries the bash tick').toBe(true);
  expect(body2.tools?.write, 'PUT#2 carries the write tick made mid-flight').toBe(true);
  expect(puts[1].respTools, 'PUT#2 answer echoes both').toEqual(body2.tools);

  const after = await brainTools(request, 'marketer');
  console.log('[E] brain AFTER marketer.tools =', JSON.stringify(after));
  expect(after?.bash, 'brain persisted bash').toBe(true);
  expect(after?.write, 'brain persisted write (the mid-flight tick)').toBe(true);
});

test("flow S (coordinator check 3): session stamping — the role's model, not a brain default", async ({
  request,
}) => {
  const stamped = async (body: object) => {
    const post = await request.post(`${OC}/session`, {
      data: { title: 'e2e-tools-stamp', ...body },
    });
    const created = (await post.json().catch(() => null)) as {
      id?: string;
      model?: { id?: string };
      agent?: string;
    } | null;
    return { status: post.status(), created };
  };
  const stampInfo = async (id: string) => {
    const got = (await (await request.get(`${OC}/session/${id}`)).json()) as {
      info?: { model?: { id?: string }; agent?: string; engine?: string };
    };
    return (got.info ?? (got as unknown)) as {
      model?: { id?: string };
      agent?: string;
      engine?: string;
    };
  };

  // PART 1 — pristine snapshot: marketer's own model is omlx/qwen4-35b-uncensored, which this
  // twin's upstream does NOT serve (live's does). Documented rule (root/src/main.rs engine_model,
  // "else the engine's default"): role model when the root serves it, else the brain default.
  const before = await (await request.get(`${OC}/agent/marketer`)).json();
  console.log('[S] marketer model at stamp time =', before.model);
  const p1 = await stamped({ agent: 'marketer' });
  console.log('[S] POST /session status =', p1.status, '· id =', p1.created?.id);
  const i1 = p1.created?.id ? await stampInfo(p1.created.id) : null;
  console.log('[S] PART1 info.model  =', JSON.stringify(i1?.model));
  console.log('[S] PART1 info.agent  =', JSON.stringify(i1?.agent));
  console.log('[S] PART1 info.engine =', JSON.stringify(i1?.engine));
  const m1 = i1?.model?.id;
  const roleModel = before.model as string;
  console.log(
    m1 === roleModel
      ? `[S] PART1: role model stamped verbatim (${JSON.stringify(m1)})`
      : `[S] PART1 verdict: role model ${JSON.stringify(roleModel)} is NOT served by this twin -> documented fallback stamped the brain default. Stamped model verbatim: ${JSON.stringify(i1?.model)} — on LIVE (which serves the snapshot models) the same code path stamps the role model; PART 2 proves that lane.`
  );
  expect(i1?.agent, 'the session belongs to marketer').toBe('marketer');
  expect(m1, 'the stamp is a real model, never "default"').toBeTruthy();
  expect(m1, 'PART1 must NOT stamp an arbitrary non-default model').not.toBe('default');

  // PART 2 — the servable lane: give marketer a role model this twin SERVES but that is NOT the
  // brain default (glm-5.3 vs glm-5.3-flash); the stamp must carry the ROLE model.
  const put = await request.put(`${OC}/agent/marketer`, { data: { model: 'glm-5.3' } });
  expect(put.ok(), `set a served role model (${put.status()})`).toBeTruthy();
  const p2 = await stamped({ agent: 'marketer' });
  const i2 = p2.created?.id ? await stampInfo(p2.created.id) : null;
  console.log(
    '[S] PART2 marketer role model = glm-5.3 · stamped info.model =',
    JSON.stringify(i2?.model)
  );
  expect(
    i2?.model?.id,
    'PART2: the session stamped the ROLE model (glm-5.3), NOT the brain default glm-5.3-flash'
  ).toBe('glm-5.3');

  // cleanup — the twin stays clean (sessions deleted through the app, brain as fallback)
  for (const id of [p1.created?.id, p2.created?.id].filter(Boolean) as string[]) {
    const del = await request.delete(`http://127.0.0.1:8250/api/session/${id}`);
    let via = 'app DELETE /api/session';
    if (!del.ok()) {
      const d2 = await request.delete(`${OC}/session/${id}`);
      via = 'brain DELETE /session';
      expect(d2.ok(), `cleanup via brain (${d2.status()})`).toBeTruthy();
    }
    console.log(`[S] session ${id} deleted via ${via} (status ${del.status()})`);
  }
  // note: PART 2 left marketer's role model on glm-5.3 (a PUT to the unservable omlx model is
  // refused by model validation) — the runner restores the snapshot file + brain afterwards.
});
