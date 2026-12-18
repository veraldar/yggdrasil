// A fake hub brain for the root-names e2e (e2e/root-names.spec.ts): home `omarchy` and three roots
// the trunk names differently from their ids — thor-2 is "thor", rt_mNHY_KilD2NGfq0F is "sigyn",
// loki is "Loki". Like the real brain it keys rows by id, carries `label` (the trunk's name) and
// answers /root/<x>/… to the id or the name. Run: `node e2e/root-names-brain.mjs <port>`.
import http from 'node:http';

export const ROOTS = [
  { id: 'thor-2', label: 'thor' },
  { id: 'rt_mNHY_KilD2NGfq0F', label: 'sigyn' },
  { id: 'loki', label: 'Loki' },
];
const resolve = (x) => {
  const hit =
    ROOTS.find((r) => r.id === x) ||
    ROOTS.find((r) => r.label.toLowerCase() === String(x).toLowerCase());
  return hit?.id ?? null;
};
const log = [];
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const ENGINES = [
  { name: 'root', label: 'root', model: 'glm-5.3-flash', models: ['glm-5.3-flash'] },
];

http
  .createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    log.push(`${req.method} ${p}`);
    if (p === '/__log') return json(res, 200, log);
    if (p === '/root') {
      return json(res, 200, {
        name: 'omarchy',
        label: 'omarchy',
        hardware: { os: 'linux', arch: 'x86_64', cpus: 8, mem_gb: 16 },
        load: { running: 0 },
        models: ['glm-5.3-flash'],
        theme: 'utopia',
        theme_rev: 1,
        roots: ROOTS.map((r) => ({
          name: r.id,
          ...(r.label !== r.id ? { label: r.label } : {}),
          reachable: true,
          seen: Date.now() / 1000,
          running: 0,
          models: [],
          theme: 'drift',
          theme_rev: 1,
        })),
      });
    }
    if (p === '/session' || p === '/tree') return json(res, 200, []);
    const m = /^\/root\/([^/]+)\/(.*)$/.exec(p);
    if (!m) return json(res, 404, { error: `no route ${p}` });
    const id = resolve(decodeURIComponent(m[1]));
    if (!id) return json(res, 404, { error: `unknown root ${m[1]}` });
    const label = ROOTS.find((r) => r.id === id).label;
    if (m[2] === 'settings') {
      return json(res, 200, {
        root: id,
        label,
        home: false,
        reachable: true,
        seen: Date.now(),
        theme: 'drift',
        theme_rev: 1,
        hardware: { os: 'linux', arch: 'x86_64', cpus: 4, mem_gb: 8 },
        models: ['glm-5.3-flash'],
        roles: [],
        engines: ENGINES,
      });
    }
    if (m[2] === 'sessions')
      return json(res, 200, { root: id, label, reachable: true, main: null, sessions: [] });
    if (m[2] === 'artifacts')
      return json(res, 200, { root: id, label, reachable: true, artifacts: [] });
    if (m[2] === 'harness') return json(res, 200, []);
    return json(res, 404, { error: `no route ${p}` });
  })
  .listen(Number(process.argv[2] || 18612), '127.0.0.1');
