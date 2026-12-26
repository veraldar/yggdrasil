#!/usr/bin/env python3
"""roots-slow-bench.py --brain URL --app URL [--secs 10] [--arms idle,write,...] — how long the root
list waits while the home brain is busy with its biggest session (12-26 07:00Z: /roots showed "…").

Never point it at the live brain: the `write` arm renames the biggest session to its own title.
Arms (each alone, then all): what else asks the brain meanwhile
  idle   nothing
  write  the biggest session is written every 2.5 s (a PATCH of its title: with_session → persist);
         live on 12-26: 9 writes in 25 s
  read   its whole transcript is read every 10 s (what the librarian does after it changed)
  list   the app's GET /api/session every second, whether or not the last one is answered (a few
         pages open), its cache emptied each time as the brain's run events do
  all    the three together
Probes: GET <brain>/root every 100 ms and GET <app>/api/roots every 250 ms, each on its own thread
(a stalled answer never hides the next one). Prints one line per arm and probe."""
import argparse, json, threading, time, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument('--brain', required=True)
ap.add_argument('--app', default='')
ap.add_argument('--secs', type=float, default=10)
ap.add_argument('--arms', default='idle,write,read,list,all')
a = ap.parse_args()
assert ':4101' not in a.brain, 'never the live brain'


def get(url, method='GET', body=None, timeout=60):
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={'content-type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


sessions = [s for s in json.loads(get(f'{a.brain}/session')) if not s.get('remote')]
main = next((s for s in sessions if s.get('title') in ('main', '[MAIN]', 'MAIN')), None)
if not main:
    main = max(sessions, key=lambda s: len(get(f"{a.brain}/session/{s['id']}/message")))
small = next(s for s in sessions if s['id'] != main['id'])
print(f"biggest: {main['id']} {len(get(a.brain + '/session/' + main['id'] + '/message')) / 1e6:.1f} MB, {len(sessions)} sessions")


def rename(s):
    get(f"{a.brain}/session/{s['id']}", 'PATCH', {'title': s['title']})


def app_list():
    get(f"{a.app}/api/session/{small['id']}", 'PATCH', {'title': small['title']})
    return get(f'{a.app}/api/session')


# (every, what, on its own thread: the next one does not wait for this one)
LOAD = {'write': (2.5, lambda: rename(main), False),
        'read': (10, lambda: get(f"{a.brain}/session/{main['id']}/message?internal=1"), False),
        'list': (1, app_list, True)}


def every(gap, f, stop, out, each_own):
    ts = []
    def one():
        t = time.time()
        try:
            n = len(f() or b'')
        except Exception as e:  # noqa: BLE001 — a failed call is a result of the bench
            n = f'{type(e).__name__}'
        out.append((time.time() - t, n))
    while not stop.is_set():
        t = time.time()
        if each_own:
            ts.append(threading.Thread(target=one)); ts[-1].start()
        else:
            one()
        stop.wait(max(0.01, gap - (time.time() - t)))
    [x.join() for x in ts]


def line(name, v):
    d = sorted(x for x, _ in v)
    q = lambda p: d[min(len(d) - 1, int(len(d) * p))] * 1e3
    bad = sum(1 for _, n in v if isinstance(n, str))
    small_ = f" sizes={sorted({n for _, n in v if not isinstance(n, str)})[:3]}" if name.startswith('/') else ''
    return f'  {name:<11} n={len(d):<4} p50={q(.5):<6.0f} p90={q(.9):<6.0f} p99={q(.99):<6.0f} max={d[-1] * 1e3:<6.0f} ms failed={bad}{small_}'


for arm in a.arms.split(','):
    loads = [] if arm == 'idle' else list(LOAD) if arm == 'all' else [arm]
    if not a.app:
        loads = [x for x in loads if x != 'list']
    stop, outs, th = threading.Event(), {}, []
    probes = [('/root', .1, lambda: get(f'{a.brain}/root'))]
    if a.app:
        probes.append(('/api/roots', .25, lambda: get(f'{a.app}/api/roots')))
    for name, gap, f, own in [(p[0], p[1], p[2], True) for p in probes] + [(x, *LOAD[x]) for x in loads]:
        outs[name] = []
        th.append(threading.Thread(target=every, args=(gap, f, stop, outs[name], own)))
    [t.start() for t in th]
    time.sleep(a.secs)
    stop.set()
    [t.join() for t in th]
    print(f"{arm} (host load {open('/proc/loadavg').read().split()[0]})")
    for k, v in outs.items():
        if v:
            print(line(k, v), flush=True)
