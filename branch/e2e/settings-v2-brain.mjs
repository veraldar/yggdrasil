// A fake hub brain for the Settings v2 e2e (e2e/settings-v2.spec.ts): the routes the contract
// names, with five roots — omarchy (home), omarchy-lab (same host: shares Claude Code's sign-in),
// hub (Claude Code only), thor-old (an old brain: no /harness, no GET /agent, no provider route),
// loki (off). Run: `node e2e/settings-v2-brain.mjs <port>`. Nothing here is the real brain.
import http from 'node:http';

const ROLE_NAMES = [
  'coordinator', 'lead', 'integrator', 'build', 'fix', 'review',
  'research', 'marketer', 'architect', 'designer', 'oracle', 'scout',
];
const DEF_ROLE = {
  coordinator: { harness: 'root', model: 'glm-5.3-flash', fallback: 'none', pinned: true },
  lead: { harness: 'claude', model: 'opus-think-high' },
  integrator: { harness: 'claude', model: 'opus' },
  build: { harness: 'claude', model: 'sonnet-think-high', fallback: ['agy/gemini-4-neon-medium'] },
  fix: { harness: 'claude', model: 'sonnet' },
  review: { harness: 'claude', model: 'opus' },
  research: { harness: 'root', model: 'glm-5.3-flash' },
  marketer: { harness: 'claude', model: 'sonnet' },
  architect: { harness: 'claude', model: 'fable' },
  designer: { harness: 'claude', model: 'sonnet' },
  oracle: { harness: 'codex', model: 'gpt-6.3-astra' },
  scout: { harness: 'root', model: 'glm-5.3-flash' },
};
const mkRole = (n) => ({
  name: n,
  description: `${n} role`,
  builtin: true,
  removable: !['coordinator', 'build'].includes(n),
  harness: 'root',
  model: null,
  variant: null,
  prompt: `You are ${n}.`,
  fallback: null,
  steps: null,
  sessions: false,
  tools: { read: true, glob: true, grep: true, bash: false, write: false, edit: false, webfetch: false, todowrite: false },
  rules: null,
  pinned: false,
  ...DEF_ROLE[n],
});

const HARNESS_META = {
  claude: { label: 'Claude Code', account: 'Claude account', hint: 'claude → /login', models: ['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'opus-think-high', 'sonnet-think-high'] },
  antigravity: { label: 'Antigravity', account: 'Google account', hint: 'agy login', models: ['gemini-4-neon-medium', 'gemini-4-neon-high'] },
  copilot: { label: 'Copilot', account: 'GitHub account', hint: 'copilot login', models: ['default', 'gpt-6-astra', 'claude-haiku-4.5'] },
  codex: { label: 'Codex', account: 'ChatGPT account', hint: 'codex login', models: ['gpt-6.3-astra'] },
  opencode: { label: 'opencode', account: 'its own keys', hint: null, models: ['default'] },
};

function mkRoot(name, o) {
  const roles = {};
  for (const n of ROLE_NAMES) roles[n] = mkRole(n);
  const harness = {};
  for (const h of Object.keys(HARNESS_META)) {
    const here = o.programs[h];
    harness[h] = {
      installed: !!here,
      signed_in: here ? here.signed_in : null,
      may_use: here ? !here.off : true,
      model: null,
    };
  }
  return {
    name,
    home: !!o.home,
    reachable: o.reachable !== false,
    host: o.host,
    old: !!o.old,
    theme: o.theme || 'utopia',
    roles,
    harness,
    providers: o.providers,
    seen: Date.now() / 1000,
  };
}

const prov = (id, name, type, dialect, baseURL, extra = {}) => ({
  id, name, type, dialect, baseURL,
  key: { source: extra.env ? 'env:ZAI_API_KEY' : 'inline', resolved: true },
  models: [], auto: true, env: !!extra.env, reach: extra.reach ?? 42,
  ...extra,
});

// GET /root/models (root/src/models.rs): the Mac's oMLX, a hosted service, a server that is off
const G = 2 ** 30;
const MAC = {
  kind: 'omlx', host: '192.168.50.1:8000', place: 'lan', names: ['upstream', 'Mac oMLX'], default: true, error: null,
  memory: { used: 34 * G, max: 78 * G },
  speed: { read_tps: 912.4, write_tps: 43.2, requests: 120, since_s: 7200, loads: 3 },
  busy: { active: 1, waiting: 0 },
  models: [
    { id: 'mlx-community--qwen4-35b-a3b-uncensored-heretic-4bit-dwq', alias: 'qwen4-35b-uncensored', loaded: true, used: true, size: 21 * G, type: 'llm', context: 262144, load_s: 10.2, fits: null },
    { id: 'Kokoro-82M-bf16', loaded: true, used: false, size: 0.3 * G, type: 'tts', load_s: 0.2, fits: null },
    { id: '0x36--elephant-1-9B-MLX-4bit', loaded: false, used: false, size: 6 * G, type: 'llm', context: 131072, load_s: 3.1, fits: 'now' },
    { id: 'mlx-community--a-model-with-a-very-long-name-that-must-not-push-the-page-wide-60B-8bit', loaded: false, size: 60 * G, type: 'llm', load_s: 31, fits: 'room' },
    { id: 'big-120b', loaded: false, size: 90 * G, type: 'llm', load_s: 46, fits: 'no' },
  ],
};
// how long the coordinator's model may think (root/src/think.rs); hub runs on a service that takes no level
const thinkingOf = (name, root) => ({
  level: root.roles.coordinator.variant || 'high', settable: name !== 'hub',
  levels: [{ id: 'high', tokens: null }, { id: 'medium', tokens: 1024 }, { id: 'low', tokens: 300 }, { id: 'off', tokens: null }, ...(name !== 'hub' ? [{ id: 'auto', tokens: null }] : [])],
});
const HOSTED = { kind: 'hosted', host: 'api.z.ai', place: 'remote', names: ['z.ai'], error: null, models: [{ id: 'glm-5.3-flash', used: true, loaded: null, listed: false }] };
const OFF = { kind: null, host: '10.0.0.9:11434', place: 'lan', names: ['old box'], error: 'is not answering', models: [{ id: 'qwen3.8:27b', used: true, loaded: null, listed: false }] };

export function makeState() {
  const roots = {
    omarchy: mkRoot('omarchy', {
      home: true,
      host: 'h-omarchy',
      programs: {
        claude: { signed_in: true },
        antigravity: { signed_in: true },
        copilot: { signed_in: true },
        codex: { signed_in: false },
        opencode: { signed_in: true },
      },
      providers: [
        prov('zai', 'z.ai', 'zai', 'anthropic', 'https://api.z.ai/api/anthropic', { env: true }),
        prov('mac-omlx', 'Mac oMLX', 'openai-compatible', 'openai', 'http://192.168.50.1:8000/v1'),
      ],
    }),
    'omarchy-lab': mkRoot('omarchy-lab', {
      host: 'h-omarchy',
      theme: 'control',
      programs: {
        claude: { signed_in: true },
        antigravity: { signed_in: true },
        codex: { signed_in: true, off: true },
        opencode: { signed_in: true, off: true },
      },
      providers: [prov('zai', 'z.ai', 'zai', 'anthropic', 'https://api.z.ai/api/anthropic', { env: true })],
    }),
    hub: mkRoot('hub', {
      host: 'h-hub',
      theme: 'divergence',
      programs: { claude: { signed_in: true } },
      providers: [prov('zai', 'z.ai', 'zai', 'anthropic', 'https://api.z.ai/api/anthropic', { env: true })],
    }),
    'thor-old': mkRoot('thor-old', {
      host: 'h-thor',
      old: true,
      theme: 'drift',
      programs: { claude: { signed_in: true } },
      providers: [],
    }),
    loki: mkRoot('loki', { host: 'h-loki', reachable: false, old: true, programs: {}, providers: [] }),
  };
  // omarchy-lab lacks the scout role (the roles page offers "add"); its build model is its own
  delete roots['omarchy-lab'].roles.scout;
  // the labelled opus on lab: a role that says "set here"
  roots['omarchy-lab'].roles.build.model = 'opus';
  const defaults = {};
  for (const n of ROLE_NAMES) {
    const r = roots.omarchy.roles[n];
    defaults[n] = { harness: r.harness, model: r.model, variant: r.variant, fallback: r.fallback ?? [], prompt: r.prompt };
  }
  return { roots, defaults, log: [] };
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(body === undefined ? '' : JSON.stringify(body));
};
const bare404 = (res) => {
  res.writeHead(404);
  res.end();
};

function describeProvider(p) {
  return {
    id: p.id, name: p.name, type: p.type, dialect: p.dialect, baseURL: p.baseURL,
    key: p.key, models: p.models, auto: p.auto, env: p.env,
    reachable: { ok: p.reach != null, ms: p.reach },
  };
}

function detailOf(root, role) {
  const r = root.roles[role];
  const harness = r.harness || 'root';
  const custom = {
    root: ['description', 'model', 'variant', 'prompt', 'tools', 'steps', 'sessions'],
    claude: ['description', 'model', 'prompt'],
    antigravity: ['description', 'model'],
    copilot: ['description', 'model'],
    codex: ['description', 'model'],
    opencode: ['description', 'model'],
  }[harness];
  const byH = { root: ['glm-5.3-flash', 'glm-5.3'] };
  for (const [h, m] of Object.entries(HARNESS_META)) byH[h] = m.models;
  return {
    ...r,
    fallback: r.fallback ?? null,
    locked: r.name === 'coordinator' ? ['harness', 'fallback'] : [],
    customizable: custom,
    models: byH[harness] || [],
    models_by_harness: byH,
    model_labels: {},
    fallback_effective: ['agy/gemini-4-neon-medium'],
    system: [],
  };
}

// the brain's policy (profiles::check_chain): never the root, and within the family
const chainBad = (f) => {
  const items = Array.isArray(f) ? f : [];
  return items.find((s) => /^(root|glm|codex)/i.test(String(s)));
};

export function startBrain(port) {
  const st = makeState();
  const log = (m) => st.log.push(m);
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        /* none */
      }
      route(req.method, p, body, res);
    });
  });

  function route(method, p, body, res) {
    log(`${method} ${p}${body ? ` ${JSON.stringify(body).slice(0, 160)}` : ''}`);
    if (p === '/__log') return json(res, 200, st.log);
    if (p === '/__state') return json(res, 200, st);
    if (p === '/__reset') {
      Object.assign(st, makeState());
      return json(res, 200, { ok: true });
    }
    if (p === '/root' && method === 'GET') {
      return json(res, 200, {
        name: 'omarchy',
        hardware: { os: 'linux', arch: 'x86_64', cpus: 16, mem_gb: 64 },
        load: { running: 0 },
        models: ['glm-5.3-flash'],
        theme: 'utopia',
        theme_rev: 1,
        roots: ['omarchy-lab', 'hub', 'thor-old', 'loki'].map((n) => ({
          name: n,
          reachable: st.roots[n].reachable,
          seen: st.roots[n].reachable ? Date.now() / 1000 : null,
          running: 0,
          models: [],
          theme: st.roots[n].theme,
          theme_rev: 1,
        })),
      });
    }
    if (p === '/defaults/roles' && method === 'GET') return json(res, 200, { roles: st.defaults, seeded_from: 'omarchy' });
    let m = /^\/defaults\/role\/([^/]+)$/.exec(p);
    if (m && method === 'PUT') {
      const role = m[1];
      const old = st.defaults[role] || {};
      const next = { ...old, ...body };
      delete next.apply;
      st.defaults[role] = next;
      const applied = {};
      if (body?.apply) {
        for (const [name, root] of Object.entries(st.roots)) {
          if (!root.reachable) {
            applied[name] = `root ${name}: unreachable`;
            continue;
          }
          if (root.old) {
            applied[name] = `root ${name}: 404 Not Found`;
            continue;
          }
          const r = root.roles[role];
          if (!r) continue;
          let did = false;
          let kept = false;
          for (const f of ['harness', 'model', 'variant', 'fallback', 'prompt']) {
            if (!(f in next) || JSON.stringify(next[f]) === JSON.stringify(old[f])) continue;
            const cur = f === 'fallback' ? (r.fallback ?? []) : r[f];
            if (JSON.stringify(cur ?? null) === JSON.stringify(old[f] ?? null)) {
              r[f] = next[f];
              did = true;
            } else kept = true;
          }
          applied[name] = kept && !did ? 'set here' : 'ok';
        }
      }
      return json(res, 200, { role, default: next, applied });
    }
    m = /^\/root\/([^/]+)\/(.*)$/.exec(p);
    if (!m) return json(res, 404, { error: 'no such route' });
    const [, name, rest] = m;
    const root = st.roots[name];
    if (!root) return json(res, 404, { error: `no root ${name}` });
    if (!root.reachable && rest !== 'settings') return json(res, 502, { error: `root ${name}: unreachable` });
    const oldPeer = () => json(res, 502, { error: `root ${name}: 404 Not Found ` });
    if (rest === 'settings' && method === 'GET') {
      return json(res, 200, {
        root: name,
        home: root.home,
        reachable: root.reachable,
        seen: root.seen,
        theme: root.theme,
        theme_rev: 1,
        hardware: { os: 'linux', arch: 'x86_64', cpus: 8, mem_gb: 16 },
        models: ['glm-5.3-flash'],
        has_model: true,
        roles: Object.keys(root.roles).map((n) => {
          const r = root.roles[n];
          return { name: n, description: r.description, harness: r.harness === 'root' ? null : r.harness, model: r.model, fallback: r.fallback, pinned: !!r.pinned };
        }),
        engines: [
          { name: 'root', label: 'root', model: 'glm-5.3-flash', models: ['glm-5.3-flash', 'glm-5.3'] },
          ...Object.entries(HARNESS_META)
            .filter(([h]) => root.harness[h].installed)
            .map(([h, mm]) => ({ name: h, label: mm.label, model: root.harness[h].model, models: mm.models })),
        ],
      });
    }
    if (rest === 'models' && method === 'GET') {
      if (root.old) return oldPeer();
      return json(res, 200, { root: name, model: 'qwen4-35b-uncensored', servers: name === 'hub' ? [HOSTED] : [MAC, HOSTED, OFF], thinking: thinkingOf(name, root) });
    }
    if (rest === 'harness' && method === 'GET') {
      if (root.old) return oldPeer();
      const rows = [
        { name: 'root', label: 'root', installed: true, signed_in: null, account: null, sign_in_hint: null, models: ['glm-5.3-flash', 'glm-5.3'], default_model: 'glm-5.3-flash', may_use: true, roles: Object.keys(root.roles).filter((n) => root.roles[n].harness === 'root'), host: null, providers: root.providers.length },
      ];
      for (const [h, mm] of Object.entries(HARNESS_META)) {
        const s = root.harness[h];
        rows.push({
          name: h, label: mm.label, installed: s.installed,
          signed_in: s.installed ? s.signed_in : null,
          account: s.installed ? mm.account : null,
          sign_in_hint: s.installed ? mm.hint : null,
          models: s.installed ? mm.models : [],
          default_model: s.model, may_use: s.may_use,
          runs: h === 'claude' && [null, 'opus'].includes(s.model) ? 'claude-opus-5-6' : s.model,
          roles: Object.keys(root.roles).filter((n) => root.roles[n].harness === h),
          host: s.installed ? root.host : null, providers: null,
        });
      }
      return json(res, 200, rows);
    }
    m = /^harness\/([^/]+)\/may-use$/.exec(rest);
    if (m && method === 'PUT') {
      if (root.old) return oldPeer();
      if (m[1] === 'root') return json(res, 400, { error: 'root cannot be turned off' });
      root.harness[m[1]].may_use = !!body?.on;
      return json(res, 200, { ok: true });
    }
    m = /^engine\/([^/]+)$/.exec(rest);
    if (m && method === 'PUT') {
      root.harness[m[1]].model = body?.model ?? null;
      return json(res, 200, { name: m[1], model: body?.model ?? null });
    }
    if (rest === 'provider') {
      if (root.old) return oldPeer();
      if (method === 'GET' || method === 'PUT') {
        if (method === 'PUT') {
          const id = String(body?.name || '');
          let e = root.providers.find((x) => x.id === id);
          if (e?.env) return json(res, 400, { error: 'the install provider is set by the start file' });
          if (!e) {
            e = prov(id, id, body.type, body.type === 'zai' ? 'anthropic' : 'openai', body.baseURL, { reach: body.baseURL.includes('down') ? null : 42 });
            root.providers.push(e);
          }
          if (body.type) {
            e.type = body.type;
            e.dialect = body.type === 'zai' ? 'anthropic' : 'openai';
          }
          if (body.baseURL) e.baseURL = body.baseURL;
          if (body.apiKey) e.key = { source: 'inline', resolved: true, last: body.apiKey.slice(-2) };
          e.reach = e.baseURL.includes('down') ? null : 42;
        }
        return json(res, 200, { providers: root.providers.map(describeProvider), model: 'glm-5.3-flash' });
      }
    }
    m = /^provider\/([^/]+)$/.exec(rest);
    if (m && method === 'DELETE') {
      if (root.old) return oldPeer();
      root.providers = root.providers.filter((x) => x.id !== m[1]);
      return json(res, 200, { providers: root.providers.map(describeProvider) });
    }
    m = /^agent\/([^/]+)$/.exec(rest);
    if (m) {
      const role = m[1];
      if (method === 'GET') {
        if (root.old) return oldPeer();
        if (!root.roles[role]) return json(res, 404, { error: `no agent ${role}` });
        return json(res, 200, detailOf(root, role));
      }
      if (method === 'PUT') {
        if (!root.roles[role]) {
          root.roles[role] = mkRole(role);
          root.roles[role].builtin = false;
        }
        const bad = chainBad(body?.fallback);
        if (bad) return json(res, 400, { error: `engine policy: ${bad} cannot sit in this role's fallback (never the root, and within its family)` });
        for (const [k, v] of Object.entries(body || {})) {
          if (k === 'harness' && v !== 'root') {
            const hh = root.harness[v];
            if (!hh?.installed) return json(res, 400, { error: `${v} is not on ${name}` });
          }
          root.roles[role][k] = v;
        }
        return json(res, 200, detailOf(root, role));
      }
    }
    return json(res, 404, { error: `no route ${method} ${p}` });
  }

  return new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok({ srv, st })));
}

if (process.argv[1] && process.argv[1].endsWith('settings-v2-brain.mjs')) {
  const port = Number(process.argv[2] || 18602);
  startBrain(port).then(() => console.log(`fake brain on :${port}`));
}
