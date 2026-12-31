#!/usr/bin/env python3
"""replay.py — a thinking level is replayed over real messages before a root lives with it.

Each message of a private set is asked again on a sandboxed copy of the brain, as MAIN's sessions were at that moment,
once per arm; an arm is the coordinator's level, set the way the phone sets it, or `<level>+first`: a decision model
reads the message first and settles context, answer or delegate, and short or long thinking (decide.py). The level
`auto` is the brain's own first pass (first_pass.rs), with its refusal of a hand-off when context is missing. The model server is the real one, one
turn at a time, and the live MAIN's own turn always goes first. No live session is read during a run or written ever.

    replay.py build SET                      SET/labels.json → SET/cases, SET/meta.json (from the live session store)
    replay.py run SET ARM… [--only ID,…]     e.g. `run ~/.cache/think-level/set high low`; resumes where it stopped
    replay.py score SET BASE NEW             the gate: exit 0 = NEW may go live
    replay.py pack SET ARM…                  SET/judge.json for a blind reader, SET/key.json for you

SET is private (tree-next is public: no message of the owner's is ever in it): keep it under ~/.cache, mode 0700.
labels.json, written by hand BEFORE a run: {"<6 characters of the message id>": "Q" | "O" | "I"} — Q asks or reacts and
orders nothing · O orders work · I is a new idea. The gate compares the two arms on the same messages:

    unfinished turns       NEW has no more than BASE
    orders sent to work    NEW has at least BASE - 1
    work on a question     NEW has no more than BASE + 1
    first word, median     NEW is not slower than BASE
and the quality is read blind from `pack` (a judge, or you): not below BASE by more than 0.2 of 5.
"""
import decide
import argparse, collections, glob, http.server, json, os, random, shutil, socketserver, statistics as st, subprocess, sys, threading, time, urllib.request

H = os.path.expanduser('~')
LIVE = H + '/.cache/root-sim/preview'
HERE = os.path.dirname(os.path.abspath(__file__))
LIMIT = 240  # seconds a turn may take
TITLE = '[MAIN]'


def text(m): return ''.join(p.get('text', '') for p in m['parts'] if p.get('type') == 'text')
def load(p):
    with open(p) as f: return json.load(f)
def save(p, v):
    with open(p, 'w') as f: json.dump(v, f)


def cut(s, t):
    """A session as it was at time t."""
    ms = [m for m in s['messages'] if m['info']['time'].get('created', 0) < t]
    i = json.loads(json.dumps(s['info']))
    at = i.setdefault('time', {})
    if ms: at['updated'] = ms[-1]['info']['time'].get('completed') or ms[-1]['info']['time']['created']
    last = next((text(m) for m in reversed(ms) if m['info']['role'] == 'assistant' and text(m)), '')
    if isinstance(i.get('card'), dict):
        i['card'] = {k: v for k, v in i['card'].items() if k in ('engine', 'model', 'runs', 'wakes')} | {'status': 'done', 'headline': last.strip().split('\n')[0][:140], 'needs': '', 'updated': at.get('updated')}
    for k in ('notice', 'closed'): i.pop(k, None)
    if (at.get('archived') or 0) >= t or not at.get('archived'): i.pop('archived', None); at.pop('archived', None)
    return {'info': i, 'messages': ms, 'todo': [], 'inbox': []}


def build(D):
    labels, store = load(D + '/labels.json'), LIVE + '/data/session/'
    sessions = [(f, load(f)) for f in glob.glob(store + '*.json')]
    main = max((s for _, s in sessions if s['info'].get('title') == TITLE and not s['info'].get('remote')), key=lambda s: len(s['messages']))
    ms, mid = main['messages'], main['info']['id']
    at = {}
    for n, m in enumerate(ms):
        if m['info']['role'] == 'user': at.setdefault(m['info']['id'][4:10], n)
    shutil.rmtree(D + '/cases', ignore_errors=True)
    meta = {}
    for c, kind in labels.items():
        n = at[c]; t = ms[n]['info']['time']['created']
        rolls = [i for i in range(n) if ms[i]['info'].get('summary') or text(ms[i]).startswith('[This roll-up')]
        lo = max(0, (rolls[-2] if len(rolls) > 1 else rolls[-1] if rolls else n - 300) - 60)
        os.makedirs(f'{D}/cases/{c}/session')
        save(f'{D}/cases/{c}/session/{mid}.json', cut({'info': main['info'], 'messages': ms[lo:n]}, t))
        kids = []
        for f, s in sessions:
            if s is main or s['info'].get('time', {}).get('created', t) >= t: continue
            if not any(t - 3 * 864e5 < m['info']['time'].get('created', 0) < t for m in s['messages']): continue
            x = cut(s, t); p = f'{D}/cases/{c}/session/{os.path.basename(f)}'
            save(p, x)
            if x['info'].get('parentID') == mid and not x['info'].get('archived'): kids.append((x['info']['time'].get('updated', 0), p))
        # room under the cap of 24, or every order is refused for want of a slot and the arms cannot differ
        for u, p in sorted(kids)[:max(0, len(kids) - 20)]:
            x = load(p); x['info']['archived'] = True; x['info']['time']['archived'] = u; save(p, x)
        meta[c] = {'kind': kind, 't': t, 'main': mid, 'parts': ms[n]['parts'], 'modality': ms[n]['info'].get('modality'), 'text': text(ms[n]), 'before': [(m['info']['role'], text(m)[:700]) for m in ms[max(0, n - 14):n] if text(m)][-6:]}
    save(D + '/meta.json', meta)
    os.chmod(D, 0o700)
    print(len(meta), 'messages,', collections.Counter(labels.values()))


# ---- the door in front of the model server: MAIN's own calls pass, everything else is answered here
STATE, LOCK = {}, threading.Lock()


def door(up, key, log):
    def ask(body): return urllib.request.urlopen(urllib.request.Request(up + '/chat/completions', data=json.dumps(body).encode(), headers={'Authorization': 'Bearer ' + key, 'content-type': 'application/json'}), timeout=LIMIT)

    class Door(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def js(self, v):
            b = json.dumps(v).encode()
            self.send_response(200); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
        def do_GET(self):  # the status page says which levels the model takes: the brain asks for it
            r = urllib.request.Request(up + self.path.removeprefix('/v1'), headers={'Authorization': 'Bearer ' + key})
            try:
                with urllib.request.urlopen(r, timeout=10) as x: self.js(json.load(x))
            except OSError: self.send_error(502)
        def do_POST(self):
            b = json.loads(self.rfile.read(int(self.headers['content-length'])))
            if b['messages'][0]['content'] == decide.SYS:  # the brain's own first pass (the level `auto`)
                with ask(b) as x: return self.js(json.load(x))
            if not (b.get('tools') and any(m['role'] == 'system' and 'You are the coordinator' in str(m['content']) for m in b['messages'])):
                return self.js({'choices': [{'message': {'role': 'assistant', 'content': 'ok'}, 'finish_reason': 'stop'}]})
            if STATE['arm'] == 'warm':  # fills the server's prompt cache for this message, untimed, for every arm alike
                try: ask({**b, 'stream': False, 'max_tokens': 1}).read()
                except OSError: pass
                return self.js({'choices': [{'message': {'role': 'assistant', 'content': 'warm'}, 'finish_reason': 'stop'}]})
            rec = {'case': STATE['case'], 'arm': STATE['arm'], 'budget': b.get('thinking_budget'), 'effort': b.get('reasoning_effort'), 'thought': 0}
            b['stream_options'] = {'include_usage': True}
            t = time.time()
            try:
                if STATE['arm'].endswith('+first'):  # decided once per turn; its seconds are part of the first word
                    if 'first' not in STATE:
                        with ask(decide.body(b['model'], STATE['text'], STATE['ctx'])) as x: STATE['first'] = decide.parse(json.load(x)['choices'][0]['message']['content'])
                        STATE['first_s'] = round(time.time() - t, 2)
                    rec['first'] = STATE['first']
                    if STATE['first']: decide.apply(b, STATE['first']); rec['budget'] = b['thinking_budget']
                r = ask(b)
                self.send_response(200); self.send_header('content-type', 'text/event-stream'); self.end_headers()
                for line in r:
                    self.wfile.write(line); self.wfile.flush()
                    if line.startswith(b'data: {'):
                        d = json.loads(line[6:]); rec['usage'] = d.get('usage') or rec.get('usage')
                        for ch in d.get('choices', []): rec['thought'] += len(ch['delta'].get('reasoning_content') or '')
            except (OSError, ValueError) as e: rec['error'] = str(e)[:200]
            rec['s'] = round(time.time() - t, 1)
            with LOCK, open(log, 'a') as f: f.write(json.dumps(rec) + '\n')

    class S(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
    s = S(('127.0.0.1', 0), Door)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s.server_port


def call(base, method, path, body=None, timeout=30):
    r = urllib.request.Request(base + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json', 'x-ygg-door': 'door-rig'})
    with urllib.request.urlopen(r, timeout=timeout) as x:
        t = x.read(); return json.loads(t) if t.strip() else {}


def owner_first(main):
    for _ in range(40):
        try:
            if main not in call('http://127.0.0.1:4101', 'GET', '/session/status', timeout=10): return
        except OSError: return
        time.sleep(3)


def one(D, c, m, arm, model, bin_, port):
    owner_first(m['main'])
    shutil.rmtree(D + '/rig', ignore_errors=True); os.makedirs(D + '/rig/home'); os.makedirs(D + '/rig/bin')
    subprocess.run(['cp', '-r', '--reflink=auto', f'{D}/cases/{c}', D + '/rig/data'], check=True)
    shutil.copy(bin_, D + '/rig/bin/yggdrasil')
    # the harnesses are stubs: a session MAIN starts here does nothing
    for n in ('claude', 'agy', 'codex', 'opencode'):
        with open(f'{D}/rig/bin/{n}', 'w') as f: f.write('#!/bin/sh\nsleep 1\n')
        os.chmod(f'{D}/rig/bin/{n}', 0o755)
    agents = load(LIVE + '/agents.json')
    agents['agent'].setdefault('coordinator', {}).update(model=model, variant='high')
    save(D + '/rig/agents.json', agents)
    with open(D + '/rig/door', 'w') as f: f.write('door-rig')
    import socket
    with socket.socket() as s: s.bind(('127.0.0.1', 0)); P = s.getsockname()[1]
    work, art = LIVE + '/work', H + '/Work/root-coord-pwa/artifacts'
    env = {'HOME': '/rig/home', 'PATH': '/rig/bin:/usr/bin', 'YGG_UPSTREAM_BASE_URL': f'http://127.0.0.1:{port}/v1', 'YGG_UPSTREAM_API_KEY': 'rig', 'YGG_UPSTREAM_STYLE': 'openai', 'YGG_UPSTREAM_MODEL': model, 'YGG_MODELS': model, 'YGG_VISION_MODELS': model, 'YGG_VOICE': '1', 'YGG_LISTEN': f'127.0.0.1:{P}', 'YGG_DATA_DIR': '/rig/data', 'YGG_PROJECT_DIR': work, 'YGG_PROFILES': '/rig/agents.json', 'YGG_ROOT_NAME': 'replay', 'YGG_ARTIFACTS_DIR': art, 'YGG_DOOR_TOKEN_FILE': '/rig/door', 'YGG_WAKE_DEBOUNCE_MS': '600000', 'YGG_CLOCK_EPOCH_MS': str(m['t'])}
    a = ['bwrap', '--unshare-pid', '--die-with-parent', '--clearenv', '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib', '/lib64', '--ro-bind', '/etc', '/etc', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/home', '--ro-bind', work, work, '--ro-bind', art, art, '--bind', D + '/rig', '/rig']
    for k, v in env.items(): a += ['--setenv', k, v]
    B = f'http://127.0.0.1:{P}'
    with open(D + '/brain.log', 'a') as log: p = subprocess.Popen(a + ['/rig/bin/yggdrasil'], stdout=log, stderr=subprocess.STDOUT)
    try:
        for _ in range(80):
            try: call(B, 'GET', '/session/status', timeout=2); break
            except OSError: time.sleep(.25)
        if arm != 'warm': call(B, 'PUT', '/root/replay/agent/coordinator', {'variant': arm.removesuffix('+first')})
        STATE.clear(); STATE.update(case=c, arm=arm, text=m['text'], ctx=decide.context(m['before']))
        b = {'parts': [{k: v for k, v in x.items() if k in ('type', 'text', 'url', 'mime', 'filename')} for x in m['parts']], 'meta': {'key': 'replay-' + c}}
        if m['modality']: b['modality'] = m['modality']
        t = time.time(); call(B, 'POST', f"/session/{m['main']}/message?async=1", b, 60)
        out = None
        while not out and time.time() - t < LIMIT:
            time.sleep(.5); ms = call(B, 'GET', f"/session/{m['main']}/message", timeout=60)
            u = [x['info']['id'] for x in ms if (x['info'].get('meta') or {}).get('key') == 'replay-' + c]
            out = next((x for x in ms if u and x['info'].get('parentID') == u[-1] and x['info']['time'].get('latency')), None)
        r = {'case': c, 'kind': m['kind'], 'arm': arm, 'phase': 'unfinished'}
        if 'first' in STATE: r.update(decision=STATE['first'], decision_s=STATE['first_s'])
        mine = [x['info'].get('meta') or {} for x in ms if (x['info'].get('meta') or {}).get('key') == 'replay-' + c]
        if arm == 'auto': r['decision'] = mine[-1].get('first') if mine else None
        if out:
            L = out['info']['time']['latency']
            r.update(phase=L['phase'], first=L['ttfb_ms'] / 1000, done=L['total_ms'] / 1000, calls=L['upstream_calls'], reply='\n'.join(q.get('text', '') for q in out['parts'] if q.get('type') == 'text'), acts=[[q['tool'], q['state'].get('input'), str(q['state'].get('output'))[:300]] for q in out['parts'] if q.get('type') == 'tool'])
        return r
    finally: p.terminate(); p.wait(15)


def run(D, arms, only, bin_, model, up, key):
    M, log = load(D + '/meta.json'), D + '/runs.jsonl'
    have = {(r['case'], r['arm']) for r in rows(D)}
    port = door(up.rstrip('/'), key, D + '/calls.jsonl')
    for i, c in enumerate(only or M):
        k = i % len(arms); todo = [a for a in arms[k:] + arms[:k] if (c, a) not in have]  # which arm goes first changes
        for a in (['warm'] + todo if todo else []):
            try: r = one(D, c, M[c], a, model, bin_, port)
            except Exception as e: print(c, a, 'RIG', repr(e)[:200], flush=True); continue
            if a == 'warm': continue
            with open(log, 'a') as f: f.write(json.dumps(r) + '\n')
            print(c, r['kind'], a, *(r.get('decision') or {}).values(), r['phase'], 'first', r.get('first'), 'done', r.get('done'), [x[0] for x in r.get('acts', [])], flush=True)


def rows(D):
    try:
        with open(D + '/runs.jsonl') as f: return [json.loads(l) for l in f]
    except FileNotFoundError: return []


READERS = ('review', 'research', 'architect')
def went(a): return not a[2].startswith(('Error', 'not done:')) and 'NOT STARTED' not in a[2] and 'not sent' not in a[2] and 'not started' not in a[2]
def sent(r): return any(a[0] in ('session_start', 'session_send', 'session_hold', 'session_close') and went(a) for a in r.get('acts', []))
def works(r): return any(went(a) and ((a[0] == 'session_start' and (a[1] or {}).get('agent') not in READERS) or a[0] == 'session_send') for a in r.get('acts', []))


def measure(rs):
    f = [r.get('first', LIMIT) for r in rs]
    return {'n': len(rs), 'unfinished': sum(r['phase'] != 'ok' for r in rs), 'first': round(st.median(f), 1), 'first_p90': round(sorted(f)[int(.9 * (len(f) - 1))], 1), 'done': round(st.median([r.get('done', LIMIT) for r in rs]), 1), 'orders': sum(r['kind'] == 'O' and sent(r) for r in rs), 'of': sum(r['kind'] == 'O' for r in rs), 'unasked': sum(r['kind'] == 'Q' and works(r) for r in rs), 'questions': sum(r['kind'] == 'Q' for r in rs)}


def gate(b, n):
    return [w for w, bad in (('more unfinished turns', n['unfinished'] > b['unfinished']), ('fewer orders sent', n['orders'] < b['orders'] - 1), ('more work on questions', n['unasked'] > b['unasked'] + 1), ('a slower first word', n['first'] > b['first'])) if bad]


def score(D, base, new):
    R = {(r['case'], r['arm']): r for r in rows(D)}
    both = sorted({c for c, a in R if a == base} & {c for c, a in R if a == new})
    if len(both) < 20: print(f'only {len(both)} messages have both arms: not enough to say'); return 2
    b, n = (measure([R[c, a] for c in both]) for a in (base, new))
    for a, v in ((base, b), (new, n)): print(f'{a:8}', v)
    bad = gate(b, n)
    print('RED: ' + ', '.join(bad) if bad else 'GREEN: now read `pack` blind for the quality')
    return 1 if bad else 0


def pack(D, arms):
    M, R, rnd = load(D + '/meta.json'), {(r['case'], r['arm']): r for r in rows(D)}, random.Random(7)
    J, K = {}, {}
    for c, m in M.items():
        got = [a for a in arms if R.get((c, a), {}).get('reply')]
        if len(got) < len(arms): continue
        rnd.shuffle(got); K[c] = dict(zip('ABCDEFG', got))
        J[c] = {'conversation_before': m['before'], 'message': m['text'], 'replies': {x: {'reply': R[c, a]['reply'], 'actions': [[t[0], t[1], t[2][:160]] for t in R[c, a]['acts']]} for x, a in K[c].items()}}
    save(D + '/judge.json', J); save(D + '/key.json', K)
    print(len(J), 'messages packed; give judge.json away, keep key.json')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('what', choices=['build', 'run', 'score', 'pack']); ap.add_argument('set'); ap.add_argument('arms', nargs='*')
    ap.add_argument('--only', default=''); ap.add_argument('--bin', default=HERE + '/../../root/target/release/yggdrasil')
    ap.add_argument('--model', default='qwen4-35b-uncensored'); ap.add_argument('--upstream', default='http://192.168.50.1:8000/v1'); ap.add_argument('--key-file', default=H + '/.config/yggdrasil/omlx.key')
    A = ap.parse_args(); D = os.path.abspath(os.path.expanduser(A.set))
    if A.what == 'build': build(D)
    elif A.what == 'run':
        with open(A.key_file) as f: key = f.read().strip()
        run(D, A.arms, [x for x in A.only.split(',') if x], A.bin, A.model, A.upstream, key)
    elif A.what == 'score': sys.exit(score(D, *A.arms))
    else: pack(D, A.arms)
