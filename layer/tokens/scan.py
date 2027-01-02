"""Counts the agent usage of the computer it runs on and prints counts only.

tokens.py sends this over `python3 -I -`, after Omarchy's own collectors.py (as the module
`collectors`), so what counts as a reply, a prompt or a copy is Omarchy's rule. Python 3.9+.
It installs nothing and, without "cache", writes nothing.

Out: {"host", "read": [agent logs found], "failed": [...],
      "rows": [[agent, day, session hash, model, root or "other", in, out, cache read, cache write, prompts]]}
"""
import hashlib
import json
import os
import re
import socket
import stat
import sys
import time
from pathlib import Path

CWD = re.compile(rb'"cwd":\s*("(?:[^"\\]|\\.)*")')
# opencode's provider ids, and the Omarchy record that counts each
PROVIDERS = {"anthropic": "claude", "openai": "codex", "google": "agy", "opencode": "opencode",
             "opencode-go": "opencode", "ollama-cloud": "ollama", "openrouter": "openrouter",
             "synthetic": "synthetic", "deepseek": "deepseek", "minimax": "minimax",
             "moonshot": "kimi", "moonshotai": "kimi", "kimi-code": "kimi"}


def digest(text):
  return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()[:16]


def host_id():
  try:
    machine = Path("/etc/machine-id").read_text()
  except OSError:
    machine = ""
  return digest(socket.gethostname() + machine)


class Rows:
  def __init__(self, folders, default):
    real = {os.path.realpath(os.path.expanduser(f)): root for f, root in folders.items()}
    self.folders = sorted(real.items(), key=lambda item: -len(item[0]))
    self.default = default or "other"
    self.rows = {}

  def root(self, cwd):
    for folder, root in self.folders:
      if cwd and (cwd == folder or cwd.startswith(folder.rstrip("/") + "/")):
        return root
    return self.default

  def add(self, agent, day, session, model, cwd, counts):
    # A model name can be a file path on a local server: keep the last part only.
    model = "".join(c for c in str(model or "").rstrip("/").split("/")[-1] if c.isprintable())[:80]
    key = (agent, day, digest(str(session)), model, self.root(cwd))
    held = self.rows.setdefault(key, [0, 0, 0, 0, 0])
    for i, n in enumerate(counts):
      held[i] += n


def launch_folder(files):
  """The folder a session was started in: the first `cwd` in its first lines."""
  for path in files:
    with path.open("rb") as handle:
      for _, line in zip(range(50), handle):
        found = CWD.search(line)
        if found:
          return json.loads(found.group(1))
  return None


def claude(C, rows, cache):
  projects = C.claude_code_dir() / "projects"
  if not projects.is_dir():
    return None
  # Each session's files: its own transcript first, its subagents' under its own folder.
  files = {}
  for path in sorted(projects.rglob("*.jsonl"), key=lambda p: len(p.parts)):
    parts = path.relative_to(projects).parts
    files.setdefault(parts[1] if len(parts) > 2 else path.stem, []).append(path)
  base = C.claude_code_base_url(projects.parent)
  owner = C.claude_code_owner
  # Omarchy reads one provider's replies at a time; take all it would count in one pass.
  C.claude_code_owner = lambda model, url="": "all" if owner(model, url) else None
  try:
    extra = {} if cache else {"index_file": None}
    usage, complete = C.claude_code_usage("all", projects, base_url=base, **extra)
  finally:
    C.claude_code_owner = owner
  # A reply is a row, a hundred thousand of them: added up per model, day and session first.
  sums = {}
  for r in usage:
    key = (r.model, r.day, r.session)
    held = sums.get(key)
    if held is None:
      sums[key] = [r.input_tokens, r.output_tokens, r.cache_read, r.cache_write, r.prompts]
    else:
      held[0] += r.input_tokens
      held[1] += r.output_tokens
      held[2] += r.cache_read
      held[3] += r.cache_write
      held[4] += r.prompts
  # The split by root is used for the last week alone. On this computer (`cache`), where the count
  # runs all day and nothing is handed on, older sessions' files are not opened for their folder.
  since = time.strftime("%Y-%m-%d", time.localtime(time.time() - 9 * 86400)) if cache else ""
  folders = {s: launch_folder(files.get(s, ())) for s in {key[2] for key in sums if str(key[1]) >= since}}
  owners = {}
  for (model, day, session), counts in sums.items():
    if model not in owners:
      owners[model] = owner(model or None, base)
    rows.add(owners[model], day, session, model, folders.get(session), counts)
  return complete


def codex(C, rows, cache):
  home = C.codex_home()
  if not ((home / "sessions").is_dir() or (home / "archived_sessions").is_dir()):
    return None
  records, complete = C.codex_rollouts(C.codex_rollout_cache() if cache else None, native=True)
  try:
    urls = C.codex_config_urls()
  except Exception:  # Python below 3.11 has no tomllib
    urls = {}
  for path, record in records.items():
    cwd = None
    if not path.endswith(".zst"):
      with open(path, "rb") as handle:
        found = CWD.search(handle.readline())
        cwd = json.loads(found.group(1)) if found else None
    native = record["provider"] in ("", "openai")
    for day, models in record["days"].items():
      for model, counts in models.items():
        agent = C.codex_route_owner(record["provider"], model, urls) or (None if native else "local")
        if agent:
          rows.add(agent, day, record["session"], model, cwd, counts)
  return complete


def opencode(C, rows, cache):
  db = C.opencode_db()
  if not db.is_file():
    return None
  import sqlite3
  folders, newest = {}, 0
  conn = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
  try:
    for table in ("session", "session_v2"):
      try:
        for session, directory, updated in conn.execute(f"SELECT id, directory, time_updated FROM {table}"):
          folders[session], newest = directory, max(newest, updated or 0)
      except sqlite3.Error:
        pass
  finally:
    conn.close()
  if cache and newest < (time.time() - 9 * 86400) * 1000:
    return True  # this computer only needs the last week, and nothing was said in it
  usage, complete = C.scan_opencode([""], lambda provider, model, entry: True)
  for r in usage:
    if r.provider.startswith(("zai", "zhipu")):
      agent = "zai"
    elif r.provider == "ollama":
      agent = "ollama" if C.cloud_model(r.model) else "local"
    else:
      agent = PROVIDERS.get(r.provider, "local")
    rows.add(agent, r.day, r.session, r.model, folders.get(r.session.removeprefix("opencode:")),
             (r.input_tokens, r.output_tokens, r.cache_read, r.cache_write, r.prompts))
  return complete


def agy(C, rows, cache):
  """Antigravity is read by Omarchy's agy command, not by collectors.py: borrow its token reader."""
  root = Path(os.environ.get("AGY_DIR") or (Path.home() / ".gemini" / "antigravity-cli"))
  if not (root / "brain").is_dir():
    return None
  script = Path(os.environ["OMARCHY_PATH"]) / "bin" / "omarchy-agent-usage-agy"
  module = {"__name__": "agy"}
  exec(compile(script.read_text(), str(script), "exec"), module)  # fails where Omarchy is not installed
  problems = []
  summaries = module["conversation_summaries"](root, problems)
  parents = {str(c): str(p) for c, _, p in summaries if c and p}
  folders = {}
  import sqlite3
  try:
    conn = sqlite3.connect((root / "conversation_summaries.db").resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    try:
      for conversation, uris in conn.execute("SELECT conversation_id, workspace_uris FROM conversation_summaries"):
        first = (json.loads(uris or "[]") or [""])[0]
        folders[str(conversation)] = first[7:] if first.startswith("file://") else None
    finally:
      conn.close()
  except (sqlite3.Error, ValueError):
    problems.append("folders")
  for transcript in (root / "brain").glob("*/.system_generated/logs/transcript.jsonl"):
    if cache and transcript.stat().st_mtime < time.time() - 9 * 86400:
      continue
    conversation, seen = transcript.parts[-4], set()
    while conversation in parents and conversation not in seen:
      seen.add(conversation)
      conversation = parents[conversation]
    model = ""
    for line in transcript.read_text(encoding="utf-8", errors="ignore").splitlines():
      try:
        step = json.loads(line)
      except ValueError:
        continue
      if not isinstance(step, dict):
        continue
      model = module["step_model"](step) or module["selected_model"](step) or model
      tokens = module["step_tokens"](step)
      if tokens and any(tokens):
        day = C.local_day(step.get("created_at") or step.get("timestamp"))
        rows.add("agy", day, conversation, model or "unknown", folders.get(conversation), (*tokens, 0))
  return not problems


LOGS = (".claude/projects", ".codex/sessions", ".local/share/opencode/opencode.db", ".gemini/antigravity-cli/brain")


def blocked(folders):
  """Could there be logs this account may not read: its own, a root's folder, another user's?
  Only asked when nothing could be counted, so that "no agent logs" is never said wrongly."""
  homes = [Path.home()]
  try:
    import pwd
    first = 500 if sys.platform == "darwin" else 1000  # below it: system accounts
    homes += [Path(u.pw_dir) for u in pwd.getpwall() if first <= u.pw_uid < 60000 and u.pw_uid != os.getuid()]
  except (ImportError, KeyError, OSError):
    pass
  for place in [h / log for h in homes for log in LOGS] + [Path(os.path.expanduser(f)) for f in folders]:
    try:
      need = os.R_OK | os.X_OK if stat.S_ISDIR(os.stat(place).st_mode) else os.R_OK
    except PermissionError:
      return True
    except OSError:
      continue
    if not os.access(place, need):
      return True
  return False


def main(options):
  if options.get("tz"):  # count in the days of the computer that shows the totals
    os.environ["TZ"] = options["tz"]
    time.tzset()
  import collectors as C
  rows = Rows(options.get("folders") or {}, options.get("root"))
  read, failed = [], []
  for agent in (claude, codex, opencode, agy):
    try:
      complete = agent(C, rows, options.get("cache", False))
    except Exception as exc:  # one agent's logs failing costs only its counts
      print(f"{agent.__name__}: {type(exc).__name__}", file=sys.stderr)
      complete = False
    if complete is not None:
      read.append(agent.__name__)
      if not complete:
        failed.append(agent.__name__)
  nothing = not set(read) - set(failed)
  json.dump({"host": host_id(), "read": read, "failed": failed,
             "blocked": nothing and blocked(options.get("folders") or {}),
             "rows": [[*key, *counts] for key, counts in rows.rows.items()]}, sys.stdout, separators=(",", ":"))
