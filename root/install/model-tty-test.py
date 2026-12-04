#!/usr/bin/env python3
"""model-tty-test.py — the model step under `curl … | bash`: stdin is a pipe, the person is at a terminal.
Drives root.sh / model-step.sh through a pty (stdin = a pipe, the pty is only the controlling terminal) and
through no terminal at all. Made-up keys only. Run: python3 -I root/install/model-tty-test.py  (exit 0 = all pass)
"""
import http.server, json, os, pty, re, select, subprocess, sys, tempfile, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
STEP = os.environ.get("MODEL_STEP_SH") or os.path.join(HERE, "model-step.sh")
ROOT = os.environ.get("ROOT_SH") or os.path.join(HERE, "root.sh")
KEY = "sk-test-FAKEKEY-123456"
ENV = {k: v for k, v in os.environ.items() if not k.startswith("YGG_")}

# what a root.sh run does with the model step, minus the rest of the install: ask, then write the env file (600)
HARNESS = r'''
. "$1"
model_need_terminal "bash <(curl -fsSL https://trunk.example/install/root.sh)" || exit 64
model_step ${2:-home} ${3:-} || exit 64
umask 077
{ echo "YGG_UPSTREAM_BASE_URL=$YGG_UPSTREAM_BASE_URL"; echo "YGG_UPSTREAM_STYLE=$YGG_UPSTREAM_STYLE"
  echo "YGG_UPSTREAM_MODEL=$YGG_UPSTREAM_MODEL"; echo "YGG_UPSTREAM_API_KEY=$YGG_UPSTREAM_API_KEY"; } >"$4"
echo "provider=${MODEL_PROVIDER}"
'''

def strip(b):
    return re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", b.decode(errors="replace")).replace("\r", "")

def run_pty(argv, answers, env=None, timeout=30):
    """argv runs under a pty; its stdin is replaced by an (empty) pipe, as with `curl … | bash`."""
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe("bash", ["bash", "-c", 'printf "" | exec "$@"', "x"] + argv, env or ENV)
    buf, i, t = b"", 0, time.time()
    while time.time() - t < timeout:
        r, _, _ = select.select([fd], [], [], 0.5)
        if r:
            try: d = os.read(fd, 4096)
            except OSError: break
            if not d: break
            buf += d
            if i < len(answers) and re.search(answers[i][0], strip(buf)[-300:]):
                time.sleep(0.15); os.write(fd, answers[i][1].encode()); i += 1
    _, st = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(st), strip(buf), i

fails = 0
def check(name, ok, detail=""):
    global fails
    print(("  PASS  " if ok else "  FAIL  ") + name + ("" if ok else "  — " + detail))
    fails += 0 if ok else 1

def envfile(path):
    d = {}
    for l in open(path):
        k, _, v = l.rstrip("\n").partition("="); d[k] = v
    return d

tmp = tempfile.mkdtemp()

# 1. piped stdin + a terminal: the menu shows, the default (Z AI) works, the key is not echoed, the file is 600
out = os.path.join(tmp, "a.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "home", "", out],
                     [(r"Choose \[1\]: $", "\n"), (r"API key \(not shown\): $", KEY + "\n"), (r"Model \[glm-5.3-flash\].*: $", "\n")])
e = envfile(out) if os.path.exists(out) else {}
check("piped stdin: the provider menu is shown", "Model provider" in txt and "1  Z AI" in txt, txt[-300:])
check("home install: no 'Same as the home root' in the menu", "Same as the home root" not in txt)
check("piped stdin: three answers taken from the terminal, exit 0", rc == 0 and n == 3, f"rc={rc} answers={n}")
check("Z AI preset + key written", e.get("YGG_UPSTREAM_BASE_URL") == "https://api.z.ai/api/anthropic" and e.get("YGG_UPSTREAM_STYLE") == "anthropic"
      and e.get("YGG_UPSTREAM_MODEL") == "glm-5.3-flash" and e.get("YGG_UPSTREAM_API_KEY") == KEY, str(e))
check("the key is not echoed to the terminal", KEY not in txt)
check("env file is mode 600", os.path.exists(out) and oct(os.stat(out).st_mode & 0o777) == "0o600")

# 2. "other" through the pipe: address, kind, model, key
out = os.path.join(tmp, "b.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "home", "", out],
                     [(r"Choose \[1\]: $", "5\n"), (r"Address: $", "http://127.0.0.1:8080\n"), (r"Kind openai\|anthropic \[openai\]: $", "\n"),
                      (r"Model: $", "my-model\n"), (r"Key \(not shown.*: $", KEY + "\n")])
e = envfile(out) if os.path.exists(out) else {}
check("other: address, kind, model, key", rc == 0 and e.get("YGG_UPSTREAM_BASE_URL") == "http://127.0.0.1:8080" and e.get("YGG_UPSTREAM_STYLE") == "openai"
      and e.get("YGG_UPSTREAM_MODEL") == "my-model" and e.get("YGG_UPSTREAM_API_KEY") == KEY and KEY not in txt, f"rc={rc} {e}")

# 3. joining, a home root model to copy: 'Same as the home root' is offered and is the default; 'nohome' leaves it out
out = os.path.join(tmp, "c.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "join", "", out], [(r"Choose \[1\]: $", "\n")])
check("join: 'Same as the home root' is choice 1 and the default", "1  Same as the home root" in txt and "provider=same" in txt, txt[-200:])
out = os.path.join(tmp, "d.env")
rc, txt, n = run_pty(["bash", "-c", HARNESS, "x", STEP, "join", "nohome", out], [(r"Choose \[1\]: $", "\n"), (r"API key \(not shown\): $", KEY + "\n"), (r"Model \[", "\n")])
check("join, no home model: 'Same' omitted, Z AI is first and the default", "Same as the home root" not in txt and "1  Z AI" in txt and rc == 0, txt[-200:])

# 4. no terminal at all (no controlling tty, stdin a pipe): the command to run instead, exit nonzero, nothing written
out = os.path.join(tmp, "e.env")
p = subprocess.run(["setsid", "-w", "bash", "-c", 'printf "" | bash -c "$0" x "$1" home "" "$2"', HARNESS, STEP, out],
                   capture_output=True, text=True, env=ENV, timeout=30)
check("no terminal: exit nonzero", p.returncode != 0, f"rc={p.returncode}")
check("no terminal: names the interactive command", "bash <(curl -fsSL https://trunk.example/install/root.sh)" in p.stderr, p.stderr)
check("no terminal: nothing written", not os.path.exists(out))

# 5. the real root.sh, no terminal, nothing given: stops (64) before it writes anything
d = os.path.join(tmp, "root-dir")
p = subprocess.run(["setsid", "-w", "bash", "-c", 'printf "" | bash "$0" --trunk https://trunk.example --dir "$1" --no-start', ROOT, d],
                   capture_output=True, text=True, env={**ENV, "XDG_DATA_HOME": tmp + "/xdg", "HOME": tmp}, timeout=60)
check("root.sh, no terminal: exit 64 + the command (bash <(curl -fsSL https://trunk.example/install/root.sh))",
      p.returncode == 64 and "bash <(curl -fsSL https://trunk.example/install/root.sh)" in p.stderr, f"rc={p.returncode} {p.stderr[-300:]}")
files = [f for _, _, fs in os.walk(d) for f in fs]
check("root.sh, no terminal: no file written (no brain.env, no root.conf)", files == [], str(files))

# 6. break #12: typing [glm-5.3-flash] (the shown default with brackets) normalizes to glm-5.3-flash;
#    spaces or inner brackets are refused and asked again; quotes/backticks are stripped
out = os.path.join(tmp, "f.env")
rc, txt, n = run_pty(
    ["bash", "-c", HARNESS, "x", STEP, "home", "", out],
    [
        (r"Choose \[1\]: $", "\n"),
        (r"API key \(not shown\): $", KEY + "\n"),
        (r"Model \[glm-5.3-flash\].*: $", "bad model\n"),
        (r"Model \[glm-5.3-flash\].*: $", "[[glm-5.3-flash]]\n"),
        (r"Model \[glm-5.3-flash\].*: $", "  [glm-5.3-flash]  \n"),
    ],
)
e = envfile(out) if os.path.exists(out) else {}
check("typed [glm-5.3-flash] after invalid names: normalized to glm-5.3-flash",
      rc == 0 and n == 5 and e.get("YGG_UPSTREAM_MODEL") == "glm-5.3-flash" and KEY not in txt,
      f"rc={rc} n={n} model={e.get('YGG_UPSTREAM_MODEL')!r}")

for label, raw, want in [
    ("double-quoted model", '"glm-5.3"', "glm-5.3"),
    ("single-quoted model", "'glm-5.2'", "glm-5.2"),
    ("backticked model", "`glm-5.3-flash`", "glm-5.3-flash"),
]:
    out = os.path.join(tmp, f"q-{label.replace(' ', '_')}.env")
    rc, txt, n = run_pty(
        ["bash", "-c", HARNESS, "x", STEP, "home", "", out],
        [(r"Choose \[1\]: $", "\n"), (r"API key \(not shown\): $", KEY + "\n"), (r"Model \[glm-5.3-flash\].*: $", raw + "\n")],
    )
    e = envfile(out) if os.path.exists(out) else {}
    check(f"{label}: {raw} -> {want}", rc == 0 and e.get("YGG_UPSTREAM_MODEL") == want, f"rc={rc} got={e.get('YGG_UPSTREAM_MODEL')!r}")

# 7. break #12: model_probe against a local validating mock (Anthropic 1211 / not_found_error, OpenAI model_not_found, 401, network error)
probe_seen = []
class ProbeH(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        key = self.headers.get("x-api-key") or (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip()
        probe_seen.append((self.path, key, body.get("model")))
        if key == "bad-key":
            self.reply(401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid api key"}})
            return
        if key == "zai-1113":
            self.reply(429, {"type": "error", "error": {"type": "rate_limit_error", "code": "1113", "message": "[Insufficient balance or no resource package. Please recharge.]"}})
            return
        if key == "ant-credit":
            self.reply(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}})
            return
        if key == "ant-billing":
            self.reply(400, {"type": "error", "error": {"type": "billing_error", "message": "Account suspended"}})
            return
        if key == "oai-quota":
            self.reply(429, {"error": {"message": "You exceeded your current quota, please check your plan and billing details.", "type": "insufficient_quota", "param": None, "code": "insufficient_quota"}})
            return
        if key == "or-402":
            self.reply(402, {"error": {"code": 402, "message": "Insufficient credits"}})
            return
        if key == "zai-rate":
            self.reply(429, {"type": "error", "error": {"type": "rate_limit_error", "code": "1302", "message": "High concurrency"}})
            return
        if key == "ant-rate":
            self.reply(429, {"type": "error", "error": {"type": "rate_limit_error", "message": "Number of request tokens has exceeded your per-minute rate limit"}})
            return
        if key == "oai-rate":
            self.reply(429, {"error": {"type": "requests", "code": "rate_limit_exceeded", "message": "Rate limit reached for gpt-4o-mini. Please try again in 20s."}})
            return
        m = body.get("model")
        if self.path.endswith("/v1/messages"):
            if m == "glm-5.3-flash":
                self.reply(200, {"id": "msg_1", "type": "message", "content": [{"type": "text", "text": "ok"}]})
            elif m == "ant-missing":
                self.reply(404, {"type": "error", "error": {"type": "not_found_error", "message": "model: ant-missing"}})
            else:
                self.reply(400, {"type": "error", "error": {"type": "invalid_request_error", "code": "1211", "message": "[Unknown Model]"}})
        elif self.path.endswith("/chat/completions"):
            if m == "gpt-ok":
                self.reply(200, {"choices": [{"message": {"role": "assistant", "content": "ok"}}]})
            else:
                self.reply(404, {"error": {"code": "model_not_found", "type": "invalid_request_error", "message": f"The model `{m}` does not exist"}})
        else:
            self.reply(404, {"error": "not found"})
    def reply(self, code, obj):
        raw = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def log_message(self, *a): pass

srv = http.server.HTTPServer(("127.0.0.1", 0), ProbeH)
pport = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
def run_probe(url, style, model, key):
    p = subprocess.run(["bash", "-c", '. "$1" && model_probe "$2" "$3" "$4" "$5"', "x", STEP, url, style, model, key],
                       capture_output=True, text=True, env=ENV, timeout=15)
    return p.returncode, p.stdout + p.stderr

u_mock = f"http://127.0.0.1:{pport}"
rc, out_s = run_probe(u_mock, "anthropic", "glm-5.3-flash", KEY)
check("model_probe: anthropic ok -> 0, key not printed", rc == 0 and KEY not in out_s, f"rc={rc} out={out_s!r}")
rc, out_s = run_probe(u_mock, "anthropic", "[glm-5.3-flash]", KEY)
check("model_probe: z.ai 400 code 1211 -> 2 (unknown model)", rc == 2 and KEY not in out_s, f"rc={rc} out={out_s!r}")
rc, out_s = run_probe(u_mock, "anthropic", "ant-missing", KEY)
check("model_probe: anthropic 404 not_found_error on model -> 2", rc == 2, f"rc={rc}")
rc, out_s = run_probe(u_mock, "anthropic", "glm-5.3-flash", "bad-key")
check("model_probe: 401 auth -> 3 (key refused)", rc == 3, f"rc={rc}")
rc, out_s = run_probe(u_mock, "openai", "gpt-ok", KEY)
check("model_probe: openai ok -> 0", rc == 0, f"rc={rc}")
rc, out_s = run_probe(u_mock, "openai", "gpt-missing", KEY)
check("model_probe: openai model_not_found -> 2", rc == 2, f"rc={rc}")
rc, out_s = run_probe("http://127.0.0.1:9", "anthropic", "glm-5.3-flash", KEY)
check("model_probe: unreachable network -> 4 (warn & continue)", rc == 4, f"rc={rc}")

# 8. break #14: key refused for money/plan (5) vs genuine rate limit (4)
for label, style, model, key, want in [
    ("z.ai 429 code 1113 -> 5 (no balance/plan)", "anthropic", "glm-5.3-flash", "zai-1113", 5),
    ("anthropic 400 credit balance -> 5 (no balance/plan)", "anthropic", "glm-5.3-flash", "ant-credit", 5),
    ("anthropic 400 billing_error -> 5 (no balance/plan)", "anthropic", "glm-5.3-flash", "ant-billing", 5),
    ("openai 429 insufficient_quota -> 5 (no balance/plan)", "openai", "gpt-ok", "oai-quota", 5),
    ("openrouter 402 insufficient credits -> 5 (no balance/plan)", "openai", "gpt-ok", "or-402", 5),
    ("z.ai 429 code 1302 rate limit -> 4 (transient, not balance)", "anthropic", "glm-5.3-flash", "zai-rate", 4),
    ("anthropic 429 per-minute rate limit -> 4 (transient, not balance)", "anthropic", "glm-5.3-flash", "ant-rate", 4),
    ("openai 429 rate_limit_exceeded -> 4 (transient, not balance)", "openai", "gpt-ok", "oai-rate", 4),
]:
    rc, out_s = run_probe(u_mock, style, model, key)
    check(f"model_probe: {label}", rc == want and key not in out_s, f"rc={rc} want={want} out={out_s!r}")

# shell fallback (no python3): same classification for 1113, billing, insufficient_quota, rate limit
def run_probe_nopy(url, style, model, key):
    p = subprocess.run(
        ["bash", "-c", 'command() { [ "$1" = -v ] && [ "$2" = python3 ] && return 1; builtin command "$@"; }; . "$1" && model_probe "$2" "$3" "$4" "$5"',
         "x", STEP, url, style, model, key],
        capture_output=True, text=True, env=ENV, timeout=15,
    )
    return p.returncode, p.stdout + p.stderr

for label, style, model, key, want in [
    ("nopy z.ai 429/1113 -> 5", "anthropic", "glm-5.3-flash", "zai-1113", 5),
    ("nopy anthropic credit balance -> 5", "anthropic", "glm-5.3-flash", "ant-credit", 5),
    ("nopy openai insufficient_quota -> 5", "openai", "gpt-ok", "oai-quota", 5),
    ("nopy z.ai 1302 rate limit -> 4", "anthropic", "glm-5.3-flash", "zai-rate", 4),
]:
    rc, out_s = run_probe_nopy(u_mock, style, model, key)
    check(f"model_probe: {label}", rc == want and key not in out_s, f"rc={rc} want={want} out={out_s!r}")
srv.shutdown()

print("\nin step" if fails == 0 else f"\n{fails} failed")
sys.exit(1 if fails else 0)
