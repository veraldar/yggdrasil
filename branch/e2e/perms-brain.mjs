// A fake hub brain for the permissions + incognito e2e (e2e/permissions.spec.ts): the routes of
// the contract (GET|PATCH /permissions, /root/<name>/permissions, rename and delete of artifacts),
// answered as root/src/perms.rs and artifact_edit.rs do, plus the little the app's pages ask for
// besides. Four roots: hub (home), loki, thor (off), odin (a brain from before permissions).
// Faults are set over POST /_ctl; every write it got is at GET /_log. Nothing here is a real brain.
//   node e2e/perms-brain.mjs <port> <door-token> <artifacts-dir>
import { createHash } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VERBS = ['get', 'post', 'patch', 'delete'];
const KINDS = ['artifacts', 'sessions'];
const row = (get, post, patch, del) => ({ get, post, patch, delete: del });
const table = (artifacts, sessions) => ({ artifacts, sessions });
const PRESETS = {
  closed: table(row('none', 'none', 'none', 'none'), row('none', 'none', 'none', 'none')),
  look: table(row('all', 'none', 'none', 'none'), row('all', 'none', 'none', 'none')),
  own: table(row('all', 'yes', 'own', 'none'), row('all', 'own', 'own', 'own')),
  open: table(row('all', 'yes', 'all', 'none'), row('all', 'all', 'all', 'all')),
};
const copy = (v) => JSON.parse(JSON.stringify(v));
const presetOf = (cells) =>
  Object.keys(PRESETS).find((p) => JSON.stringify(PRESETS[p]) === JSON.stringify(cells)) ?? null;
const over = (base, partial) => {
  const out = copy(base);
  for (const k of KINDS) Object.assign(out[k], partial?.[k] ?? {});
  return out;
};

const rules = () => ({
  incognito: false,
  delete_artifacts: false,
  every: copy(PRESETS.own),
  roots: {},
});

const PAGE = (title) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="margin:0;font:28px/1.4 sans-serif;padding:40px;background:#eef0f4;color:#223">
<h1>${title}</h1><p>A page made on this computer.</p></body>`;

function mkState() {
  const t = Date.now() - 3_600_000;
  const file = (name, i, text = PAGE(name)) => ({
    name,
    mtime: t - i * 60_000,
    size: Buffer.byteLength(text),
    ext: name.split('.').pop(),
    type: 'text/html; charset=utf-8',
    source: 'local',
    text,
  });
  const root = (id, o = {}) => ({
    id,
    label: id,
    offline: false,
    old: false,
    unreadable: false,
    /** false: home never read its rules */
    read_before: true,
    seen: Date.now(),
    /** what a PATCH of its rules does: ok | refuse | hang | ignore | unmarked, or a lost answer:
     *  lost (done, 502 unknown) · never (not done, 502 unknown) · dropped (done, the root then
     *  out of reach, home still holding the old rules) · cut (done, the connection closes) */
    save: 'ok',
    /** what a GET of its rules does: ok | fail | hang */
    read: 'ok',
    /** what a rename or delete does: ok | lost | never | cut */
    write: 'ok',
    /** files of this root that home holds a copy of */
    held: [],
    rules: rules(),
    files: [],
    ...o,
  });
  return {
    roots: {
      hub: root('hub'),
      loki: root('loki', { files: [file('loki-notes.html', 3), file('probe-results.html', 4)] }),
      thor: root('thor', {
        offline: true,
        seen: Date.now() - 2 * 3_600_000,
        files: [file('thor-bench.html', 5)],
      }),
      odin: root('odin', { old: true, files: [file('odin-old.html', 6)] }),
    },
    log: [],
  };
}

export function start(port, door, artifactsDir) {
  let state = mkState();
  const home = () => state.roots.hub;

  const others = (r) => Object.values(state.roots).filter((x) => x.id !== r.id);
  function view(r) {
    const bad = r.unreadable;
    const every = bad ? PRESETS.closed : r.rules.every;
    const isHomeRoot = r.id === 'hub';
    return {
      root: r.id,
      label: r.label,
      home: isHomeRoot,
      state: bad ? 'unreadable' : 'ok',
      incognito: !bad && r.rules.incognito,
      phone: { delete_artifacts: !bad && r.rules.delete_artifacts },
      every: { preset: presetOf(every), cells: copy(every) },
      roots: others(r)
        .sort((a, b) => (b.id === 'hub') - (a.id === 'hub') || a.label.localeCompare(b.label))
        .map((o) => {
          const isHome = o.id === 'hub' && !isHomeRoot;
          const base = bad ? PRESETS.closed : isHome ? PRESETS.open : r.rules.every;
          const set = !bad && r.rules.roots[o.id] !== undefined;
          const cells = set ? over(base, r.rules.roots[o.id]) : copy(base);
          return {
            id: o.id,
            label: o.label,
            home: isHome,
            set,
            preset: presetOf(cells),
            cells,
            changed: KINDS.flatMap((k) =>
              VERBS.filter((v) => cells[k][v] !== base[k][v]).map((v) => `${k}.${v}`)
            ),
          };
        }),
    };
  }

  /** applies a PATCH body; a string = why not */
  function apply(r, body) {
    if (r.unreadable) {
      if (typeof body?.every?.preset !== 'string')
        return 'the permissions file cannot be read: choose the rule for every other root first';
      r.unreadable = false;
      r.rules = rules();
    }
    if (body.incognito !== undefined) r.rules.incognito = body.incognito === true;
    if (body.phone) r.rules.delete_artifacts = body.phone.delete_artifacts === true;
    if (body.every) {
      const base = body.every.preset ? PRESETS[body.every.preset] : r.rules.every;
      r.rules.every = over(base, body.every.cells);
    }
    for (const [id, rule] of Object.entries(body.roots ?? {})) {
      if (rule === null) {
        delete r.rules.roots[id];
        continue;
      }
      const had = rule.preset ? PRESETS[rule.preset] : (r.rules.roots[id] ?? {});
      const next = {};
      for (const k of KINDS) {
        const cells = { ...(had[k] ?? {}), ...(rule.cells?.[k] ?? {}) };
        if (Object.keys(cells).length) next[k] = cells;
      }
      if (Object.keys(next).length) r.rules.roots[id] = next;
      else delete r.rules.roots[id];
    }
    return null;
  }

  const homeDir = (name) => path.join(artifactsDir, name);
  /** home's answer for a call that left and got none back */
  const gone = (r) => ({
    unknown: true,
    error: `${r.label} did not answer: the change may or may not have been made`,
  });
  const artifactRow = ({ text: _text, ...rest }) => rest;
  const shelf = (r, owner) => ({
    root: r.id,
    label: r.label,
    reachable: !r.offline,
    incognito: r.rules.incognito && !r.unreadable,
    artifacts: r.id === 'hub' || (!owner && r.rules.incognito) ? [] : r.files.map(artifactRow),
  });

  const sessions = (owner) =>
    [
      { id: 'ses_main', title: 'main', slug: 'main', time: { created: 1, updated: Date.now() } },
      {
        id: 'ses_hub',
        title: 'notes',
        slug: 'notes',
        time: { created: 2, updated: Date.now() - 1000 },
      },
      {
        id: 'ses_loki',
        title: 'probe run',
        slug: 'probe-run',
        time: { created: 3, updated: Date.now() - 2000 },
        remote: { root: 'loki', id: 'ses_far' },
      },
    ].filter((s) => owner || !s.remote || !state.roots[s.remote.root].rules.incognito);

  const talk = (sid) => [
    {
      info: { id: `msg_u_${sid}`, role: 'user', time: { created: Date.now() - 60_000 } },
      parts: [{ type: 'text', text: 'How is the build?' }],
    },
    {
      info: { id: `msg_a_${sid}`, role: 'assistant', time: { created: Date.now() - 50_000 } },
      parts: [{ type: 'text', text: 'Green. Nothing is waiting on you.' }],
    },
  ];

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        handle(req, res, raw);
      } catch (e) {
        console.error('[perms-brain]', req.method, req.url, e);
        send(res, 500, { error: String(e) });
      }
    });
  });

  function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  function handle(req, res, raw) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const method = req.method;
    const owner = req.headers['x-ygg-door'] === door;
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      return send(res, 400, { error: 'not JSON' });
    }

    if (p === '/_log') return send(res, 200, state.log);
    if (p === '/_ctl') {
      if (body?.reset) state = mkState();
      if (body?.homeLabel) state.homeLabel = body.homeLabel;
      for (const [id, patch] of Object.entries(body?.roots ?? {})) {
        const r = state.roots[id];
        const { rules: ruled, files, ...rest } = patch;
        Object.assign(r, rest);
        if (ruled) apply(r, ruled);
        if (files)
          r.files = files.map((f) => ({ ext: f.name.split('.').pop(), source: 'local', ...f }));
      }
      return send(res, 200, { ok: true });
    }
    if (method !== 'GET') state.log.push({ method, path: p, body, owner });

    if (p === '/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write(': open\n\n');
    }
    // a root's settings page: reachable or not (its other blocks are not this rig's)
    const settingsOf = /^\/root\/([^/]+)\/settings$/.exec(p);
    if (settingsOf && method === 'GET') {
      const r = state.roots[decodeURIComponent(settingsOf[1])];
      if (!r) return send(res, 404, { error: 'no such root' });
      return send(res, 200, {
        root: r.id,
        home: r.id === 'hub',
        reachable: !r.offline,
        seen: r.seen,
        hardware: { os: 'linux', arch: 'x86_64', cpus: 8, mem_gb: 32 },
        models: ['sonnet'],
        has_model: true,
      });
    }
    if (p === '/root' && method === 'GET') {
      return send(res, 200, {
        name: 'hub',
        label: 'hub',
        incognito: home().rules.incognito,
        hardware: { os: 'linux', arch: 'x86_64', cpus: 16, mem_gb: 64 },
        load: { running: 0 },
        models: ['sonnet'],
        main: 'ses_main',
        roots: others(home()).map((r) => ({
          name: r.id,
          label: r.label,
          reachable: !r.offline,
          seen: r.seen,
          running: 0,
          models: ['sonnet'],
          main: `ses_main_${r.id}`,
          incognito: r.rules.incognito,
        })),
      });
    }

    // permissions: home's own, and a joined root's through it
    const perm = p.match(/^\/(?:root\/([^/]+)\/)?permissions$/);
    if (perm) {
      const r = state.roots[perm[1] ?? 'hub'];
      if (!r) return send(res, 404, { error: 'unknown root' });
      if (method === 'PATCH') {
        if (!owner) return send(res, 403, { error: 'only you can change the permissions' });
        if (r.offline)
          return send(res, 503, {
            offline: true,
            error: `${r.label} is off: nothing was changed, and nothing waits to be`,
          });
        if (r.old)
          return send(res, 404, {
            unsupported: true,
            error: `${r.label} needs an update for permissions`,
          });
        if (r.save === 'hang') return;
        // a joined root whose home cannot mark its calls yet refuses incognito, in its own words
        if (r.save === 'unmarked' && body?.incognito === true)
          return send(res, 409, {
            error:
              'the home root cannot mark your calls yet, so incognito would shut your phone out of this root: update home first',
          });
        if (r.save === 'refuse')
          return send(res, 500, { error: 'the permissions were not saved: disk full' });
        if (r.save === 'never') return send(res, 502, gone(r));
        const before = view(r);
        if (r.save !== 'ignore') {
          const why = apply(r, body ?? {});
          if (why) return send(res, 409, { error: why });
        }
        if (r.save === 'cut') return res.socket.destroy();
        if (r.save === 'dropped') {
          r.offline = true;
          r.stale = before;
        }
        if (r.save === 'lost' || r.save === 'dropped') return send(res, 502, gone(r));
        return send(res, 200, view(r));
      }
      if (r.read === 'hang') return;
      if (r.read === 'fail') return send(res, 500, { error: 'the brain tripped' });
      if (r.old) return send(res, 200, { unsupported: true, root: r.id, label: r.label });
      if (r.offline) {
        if (!r.read_before)
          return send(res, 503, {
            offline: true,
            root: r.id,
            label: r.label,
            error: `${r.label} is off, and its permissions were never read here`,
          });
        return send(res, 200, { ...(r.stale ?? view(r)), offline: true, seen_ms: r.seen });
      }
      return send(res, 200, view(r));
    }

    // artifacts
    if (p === '/artifacts' && method === 'GET') {
      return send(res, 200, {
        root: 'hub',
        roots: Object.values(state.roots).map((r) => shelf(r, owner)),
        copies: {},
      });
    }
    if (p === '/artifacts/copies') {
      const copies = Object.fromEntries(
        Object.values(state.roots).flatMap((r) => r.held.map((n) => [n, r.id]))
      );
      // the home root's own word for itself, which need not be its id
      return send(res, 200, { root: 'hub', label: state.homeLabel ?? 'hub', copies });
    }
    const list = p.match(/^\/root\/([^/]+)\/artifacts$/);
    if (list && method === 'GET') {
      const r = state.roots[list[1]];
      if (!r) return send(res, 404, { error: 'unknown root' });
      return send(res, 200, shelf(r, owner));
    }
    const change = p.match(/^(?:\/root\/([^/]+))?\/artifacts\/([^/]+)$/);
    if (change && (method === 'PATCH' || method === 'DELETE')) {
      const r = state.roots[change[1] ?? 'hub'];
      const name = decodeURIComponent(change[2]);
      if (!owner) return send(res, 403, { error: 'only you can change this here' });
      if (r.offline)
        return send(res, 503, {
          offline: true,
          error: `${r.label} is off: nothing was changed, and nothing waits to be`,
        });
      if (r.old)
        return send(res, 404, {
          unsupported: true,
          error: `${r.label} needs an update to change its files`,
        });
      if (method === 'DELETE' && !r.rules.delete_artifacts)
        return send(res, 403, { error: `deleting artifacts is off on ${r.label}` });
      const mine = r.id === 'hub';
      const i = r.files.findIndex((f) => f.name === name);
      if (mine ? !existsSync(homeDir(name)) : i < 0)
        return send(res, 404, { error: `no artifact ${name}` });
      if (r.write === 'never') return send(res, 502, gone(r));
      /** done as asked; the answer may still be lost on the way back */
      const answer = (ok) => {
        if (r.write === 'cut') return res.socket.destroy();
        return r.write === 'lost' ? send(res, 502, gone(r)) : send(res, 200, ok);
      };
      if (method === 'DELETE') {
        if (mine) rmSync(homeDir(name));
        else r.files.splice(i, 1);
        return answer({ deleted: name });
      }
      const to = String(body?.name ?? '');
      if (mine ? existsSync(homeDir(to)) : r.files.some((f) => f.name === to))
        return send(res, 409, { error: `${to} is taken` });
      if (mine) renameSync(homeDir(name), homeDir(to));
      else r.files[i] = { ...r.files[i], name: to };
      return answer({ name: to });
    }

    // a joined root's file, fetched through home
    if (p === '/file/artifact' && method === 'POST') {
      const f = state.roots[body?.root]?.files.find((x) => x.name === body?.name);
      if (!f) return send(res, 404, { error: 'no such file' });
      return send(res, 200, {
        hash: createHash('sha256')
          .update(f.text ?? '')
          .digest('hex'),
      });
    }
    const blob = p.match(/^\/file\/([a-f0-9]{64})$/);
    if (blob) {
      const f = Object.values(state.roots)
        .flatMap((r) => r.files)
        .find(
          (x) =>
            createHash('sha256')
              .update(x.text ?? '')
              .digest('hex') === blob[1]
        );
      if (!f) return send(res, 404, { error: 'no such file' });
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(f.text);
    }

    // sessions: enough for MAIN, a session here and one on loki
    if (p === '/session' && method === 'GET') return send(res, 200, sessions(owner));
    if (p === '/session/status') return send(res, 200, {});
    const one = p.match(/^\/session\/([^/]+)(\/message)?$/);
    if (one && method === 'GET') {
      const s = sessions(owner).find((x) => x.id === one[1]);
      if (!s) return send(res, 404, { error: 'no such session' });
      return send(res, 200, one[2] ? talk(s.id) : s);
    }
    if (p === '/config/providers') return send(res, 200, { providers: [], default: {} });
    if (p === '/config') return send(res, 200, {});
    if (p === '/provider') return send(res, 200, { all: [], connected: [], default: {} });
    if (p === '/agent') return send(res, 200, []);
    // the session page learns a session's root from its card here
    if (p === '/tree') {
      return send(
        res,
        200,
        sessions(owner).map((x) => ({
          id: x.id,
          title: x.title,
          agent: 'build',
          card: x.remote ? { root: x.remote.root } : null,
          busy: false,
          depth: 0,
          inbox: 0,
          updated: x.time.updated,
        }))
      );
    }
    send(res, 404, { error: `no route ${method} ${p}` });
  }

  return new Promise((ok, no) => {
    server.once('error', no); // a taken port is a failure, never somebody else's server
    server.listen(port, '127.0.0.1', () => ok(server));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [port, door, dir] = process.argv.slice(2);
  await start(Number(port), door, dir);
  console.log(`perms-brain on ${port}`);
}
