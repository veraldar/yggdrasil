#!/usr/bin/env python3
"""think-level-e2e.py — the coordinator's thinking level, from the setting to the wire, on a real brain.

A fake oMLX (it says which levels a model takes, and keeps every body it is sent) and one brain on scratch ports with
its own HOME and data. Nothing live is asked. About 10 seconds.

    think-level-e2e.py [--bin PATH] [--expect-old]      exit 0 = green

--expect-old: the red arm. A brain from before 12-28 must FAIL the wire checks (it stored the level and sent nothing);
run it with `--bin ~/.local/share/yggdrasil/hub/releases/<older>/bin/yggdrasil`.
"""
import argparse, http.server, json, os, shutil, signal, socket, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument('--bin', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '../root/target/release/yggdrasil'))
ap.add_argument('--expect-old', action='store_true')
A = ap.parse_args()
BODIES, LEVELS, ok, bad = [], {'m': ['off', 'low', 'high'], 'n': ['off', 'low', 'high'], 'plain': []}, 0, []


class Omlx(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def out(self, v):
        b = json.dumps(v).encode()
        self.send_response(200); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.endswith('/models/status'):
            return self.out({'models': [{'id': k, 'loaded': True, 'reasoning_levels': v} for k, v in LEVELS.items()]})
        self.out({'data': [{'id': k} for k in LEVELS]})
    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers['content-length'])))
        BODIES.append(b)
        self.out({'choices': [{'message': {'role': 'assistant', 'content': 'ok'}, 'finish_reason': 'stop'}]})


def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); return s.getsockname()[1]


def check(name, got, want):
    global ok
    if got == want: ok += 1; print('  ok  ', name)
    else: bad.append(name); print('  FAIL', name, '\n        got ', got, '\n        want', want)


up = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Omlx)
threading.Thread(target=up.serve_forever, daemon=True).start()
D, P = tempfile.mkdtemp(prefix='think-level-', dir=os.path.expanduser('~/.cache')), port()
os.makedirs(f'{D}/data'); os.makedirs(f'{D}/work')
with open(f'{D}/agents.json', 'w') as f: json.dump({'agent': {'coordinator': {'harness': 'root', 'model': 'm', 'variant': 'high'}}}, f)
door = f'{D}/door-token'
with open(door, 'w') as f: f.write('door-rig')
env = {'HOME': D, 'PATH': '/usr/bin', 'YGG_UPSTREAM_BASE_URL': f'http://127.0.0.1:{up.server_port}/v1', 'YGG_UPSTREAM_STYLE': 'openai', 'YGG_UPSTREAM_MODEL': 'm', 'YGG_MODELS': 'm,n,plain',
       'YGG_LISTEN': f'127.0.0.1:{P}', 'YGG_DATA_DIR': f'{D}/data', 'YGG_PROJECT_DIR': f'{D}/work', 'YGG_PROFILES': f'{D}/agents.json', 'YGG_ROOT_NAME': 'rig', 'YGG_DOOR_TOKEN_FILE': door}
log = open(f'{D}/brain.log', 'w')
brain = subprocess.Popen([A.bin], env=env, stdout=log, stderr=subprocess.STDOUT)


def call(method, path, body=None, timeout=20):
    r = urllib.request.Request(f'http://127.0.0.1:{P}{path}', method=method, data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json', 'x-ygg-door': 'door-rig'})
    with urllib.request.urlopen(r, timeout=timeout) as x:
        t = x.read(); return json.loads(t) if t.strip() else {}


def level(v, **more): call('PUT', '/root/rig/agent/coordinator', {'variant': v, **more})


def ask():
    """One message to MAIN; the bodies its turn sent, without title and digest calls (they carry no tools)."""
    n = len(BODIES)
    call('POST', f'/session/{main}/message', {'parts': [{'type': 'text', 'text': 'where is it at?'}]})
    b = [x for x in BODIES[n:] if x.get('tools')]
    return [(x['model'], x.get('thinking_budget'), x.get('reasoning_effort')) for x in b][-1:]


try:
    for _ in range(100):
        try: call('GET', '/session/status', timeout=1); break
        except (urllib.error.URLError, OSError): time.sleep(.1)
    main = call('POST', '/session', {'title': '[MAIN]'})['id']
    check('high sends nothing: as before', ask(), [('m', None, None)])
    level('low'); check('low: 300 tokens', ask(), [('m', 300, None)])
    level('medium'); check('medium: 1,024 tokens', ask(), [('m', 1024, None)])
    call('PUT', '/root/rig/agent/coordinator', {'model': 'n'}); check('another model keeps the level', ask(), [('n', 1024, None)])
    level('off'); check('off', ask(), [('n', None, 'off')])
    call('PUT', '/root/rig/agent/coordinator', {'model': 'plain'}); check('a model that takes no level gets none', ask(), [('plain', None, None)])
    t = call('GET', '/root/rig/models').get('thinking') or {}
    check('the models page is told so', (t.get('level'), t.get('settable')), ('off', False))
    level('low', model='m')
    t = call('GET', '/root/rig/models').get('thinking') or {}
    check('the models page: level, settable, tokens', (t.get('level'), t.get('settable'), [(x['id'], x['tokens']) for x in t.get('levels', [])]), ('low', True, [('high', None), ('medium', 1024), ('low', 300), ('off', None), ('auto', None)]))
    if not A.expect_old:  # a brain without it refuses the word
        level('auto'); check('auto, a message that is not the phone\'s: medium, and no first pass', ask(), [('m', 1024, None)])
    level('low')
    brain.send_signal(signal.SIGTERM); brain.wait(20)
    brain = subprocess.Popen([A.bin], env=env, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(100):
        try: call('GET', '/session/status', timeout=1); break
        except (urllib.error.URLError, OSError): time.sleep(.1)
    check('a restart keeps it', ask(), [('m', 300, None)])
finally:
    brain.terminate(); brain.wait(20); up.shutdown()
    if not bad or A.expect_old:
        for _ in range(3): shutil.rmtree(D, ignore_errors=True); time.sleep(.7)  # the brain's `opencode` probe still writes its log
    else: print('kept', D)
print(f'{ok} ok, {len(bad)} failed')
if A.expect_old:
    want = {'low: 300 tokens', 'medium: 1,024 tokens', 'off', 'a restart keeps it'}
    print('red arm: the old brain fails what it should' if want <= set(bad) else f'RED ARM DID NOT GO RED: {want - set(bad)}')
    sys.exit(0 if want <= set(bad) else 1)
sys.exit(1 if bad else 0)
