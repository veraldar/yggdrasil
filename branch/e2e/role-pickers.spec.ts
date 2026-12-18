import { type Page, expect, test } from '@playwright/test';

/** The role page's two pickers (settings v2: /roots/<home>/roles/[name]; /agents/[name] forwards there) as UI: the model picker and the "add fallback"
 *  picker — both the session-settings picker idiom (components/app/oz-picker.tsx): an `oz-pick`
 *  row (value + ▲/› caret) that opens an `oz-field` ("/ filter…") over a scrolling `oz-mlist`,
 *  a case-insensitive substring filter, and the empty state "no model matches …". A root role's
 *  lists aggregate ALL providers: every /api/models catalog row (base + think entries) plus
 *  provider-only models (GET /api/provider entries the catalog does not carry) — owner rule,
 *  12-11 14:42.
 *
 *  Fully hermetic: every API call the page makes is route-mocked here — no brain, no seeded
 *  sessions (e2e/GUARD.md). Run it through its own config (playwright.role-pickers.config.ts,
 *  android-360 project; the service worker is blocked and the door keys are seeded there, so the
 *  spec itself sets no test.use):
 *
 *  Playwright tries routes newest-first, so the four specific answers below win over the
 *  catch-all registered before them, and anything unexpected gets an empty 200. */

// GET /api/agents/build — the role detail (the shape lib/agents.ts calls AgentDetail)
const AGENT = {
  name: 'build',
  harness: 'root',
  model: null,
  variant: null,
  description: '',
  prompt: '',
  steps: null,
  sessions: false,
  tools: { read: true },
  customizable: [
    'model',
    'variant',
    'description',
    'prompt',
    'tools',
    'steps',
    'sessions',
    'fallback',
  ],
  locked: [],
  models: ['glm-5.3-flash', 'glm-5.3'],
  models_by_harness: {
    root: ['glm-5.3-flash', 'glm-5.3'],
    claude: ['opus', 'sonnet'],
    antigravity: ['gemini-4-neon-high'],
  },
  model_labels: {},
  fallback: [],
  fallback_effective: null,
  removable: true,
  pinned: false,
};

// GET /api/provider — two catalog providers plus mac-studio, whose model only lives here
// (models as bare strings is the shape the page's provider-only extras loop reads)
const PROVIDERS = {
  providers: [
    {
      id: 'zai',
      name: 'z.ai',
      models: [
        { id: 'glm-5.3', name: 'GLM 5.3', variants: ['high', 'low'] },
        { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', variants: [] },
      ],
      lan: false,
      noQuota: false,
      reachable: true,
    },
    {
      id: 'omlx',
      name: 'omlx',
      models: [{ id: 'qwen4-35b-uncensored', name: 'Qwen 35B', variants: [] }],
      lan: false,
      noQuota: false,
      reachable: true,
    },
    {
      id: 'mac-studio',
      name: 'Mac Studio',
      models: ['qwen3.8-27b'],
      reachable: true,
      lan: true,
      noQuota: true,
    },
  ],
};

// GET /api/usage — no quota numbers at all (the normalizer reads byEngine / engines / the map)
const USAGE = { byEngine: {} };

// GET /api/models — the root's served catalog, the same projection the session picker reads.
// Note qwen3.8-27b is NOT here: only the provider list carries it.
const CATALOG = [
  {
    id: 'zai',
    models: [
      { id: 'glm-5.3', name: 'GLM 5.3', variants: ['high', 'low'] },
      { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', variants: [] },
    ],
  },
  { id: 'omlx', models: [{ id: 'qwen4-35b-uncensored', name: 'Qwen 35B', variants: [] }] },
];

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

/** the page's world: the four answers it fetches on load, plus a catch-all */
async function mockApi(page: Page) {
  await page.route('**/api/**', (route) => route.fulfill(json({})));
  // settings v2: every root call goes through /api/roots/<root>/…; the home root here is `omarchy`
  await page.route('**/api/roots/omarchy/settings', (route) =>
    route.fulfill(
      json({ root: 'omarchy', home: true, reachable: true, roles: [AGENT], engines: [] })
    )
  );
  await page.route('**/api/roots/omarchy/harness', (route) =>
    route.fulfill(
      json({
        harnesses: [
          {
            name: 'claude',
            installed: true,
            signed_in: true,
            may_use: true,
            models: ['opus', 'sonnet'],
          },
          {
            name: 'antigravity',
            installed: true,
            signed_in: true,
            may_use: true,
            models: ['gemini-4-neon-high'],
          },
        ],
      })
    )
  );
  await page.route('**/api/defaults/roles', (route) => route.fulfill(json({ roles: {} })));
  await page.route('**/api/roots/omarchy/agent/build', (route) => route.fulfill(json(AGENT)));
  await page.route('**/api/roots/omarchy/provider', (route) => route.fulfill(json(PROVIDERS)));
  await page.route('**/api/usage', (route) => route.fulfill(json(USAGE)));
  await page.route('**/api/models', (route) => route.fulfill(json(CATALOG)));
}

const modelBlock = (page: Page) => page.getByTestId('block-model');

test('model picker: the row, the filter field, cross-provider narrowing, the empty state', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/roots/omarchy/roles/build');

  const block = modelBlock(page);
  const row = page.getByTestId('model-pick'); // the oz-pick closed row keeps its prop testId
  await expect(row).toContainText('default'); // no model set — the closed row reads "default"

  await row.click();
  const field = block.getByLabel('filter models');
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('placeholder', '/ filter…');

  const list = block.getByTestId('picker-list');
  const rows = list.locator('li:has(button)');
  // the aggregated list: default (nothing saved), zai's base + both think entries + flash,
  // omlx's model — and mac-studio's provider-only extra. Bare ids on the default env.
  await expect(rows).toHaveCount(7);
  await expect(list).toContainText('glm-5.3-think-high');
  await expect(list).toContainText('omlx/qwen4-35b-uncensored');
  await expect(list).toContainText('mac-studio/qwen3.8-27b');
  await expect(list.locator('button[aria-pressed=true]')).toContainText('default');

  await field.fill('qwen'); // the filter runs over the full aggregated list: omlx + mac-studio
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'omlx/qwen4-35b-uncensored' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'mac-studio/qwen3.8-27b' })).toHaveCount(1);

  await field.fill('sonnet'); // a claude alias must never leak into a root role's list
  const empty = list.getByTestId('picker-empty');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('sonnet');

  await field.fill('think'); // zai's think entries — both levels remain
  await expect(rows).toHaveCount(2);
  await field.fill('think-high'); // narrowing goes all the way down to one row
  await expect(rows).toHaveCount(1);
  await expect(list).toContainText('glm-5.3-think-high');
});

test('add fallback: a searchable picker that lands the picked model in the chain', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto('/roots/omarchy/roles/build');

  const add = page.getByTestId('fallback-add-btn');
  await expect(add).toContainText('add fallback'); // "add fallback · 0 of 3"
  await expect(add).toContainText('0 of 3');
  await add.click();

  const picker = page.getByTestId('fallback-picker');
  await expect(picker).toBeVisible();
  const field = picker.locator('input.oz-field');
  await expect(field).toBeVisible(); // same oz-field + oz-mlist idiom — never free text

  const list = picker.getByTestId('picker-list');
  const rows = list.locator('li:has(button)');
  await expect(rows.first()).toBeVisible();

  // owner 12-14: no glm behind a role — the picker offers engine models only, never the root's
  await field.fill('glm');
  await expect(rows).toHaveCount(0);
  await field.fill('omlx');
  await expect(rows).toHaveCount(0);
  await field.fill('neon'); // an Antigravity model lands in the chain
  const neonRow = rows.filter({ hasText: /neon/i }).first();
  await expect(neonRow).toBeVisible();

  await neonRow.click(); // a pick closes the picker and adds the step
  await expect(picker).toBeHidden();

  const chain = page.getByTestId('fallback-row').first();
  await expect(chain).toBeVisible();
  await expect(chain).toHaveAttribute('data-step', /agy\/gemini-4-neon-high/);
});
