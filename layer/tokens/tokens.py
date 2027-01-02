#!/usr/bin/env python3
"""Tokens per computer and per root, for the Yggdrasil layer. Run every 15 to 30 minutes; see README.md.

Reads the config's computers, runs scan.py on each (over ssh, or here), and writes
  - tokens.json, the contract's `tokens` object,
  - one Omarchy sync snapshot per OTHER computer (this computer's snapshot is Omarchy's own).
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
import types
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ID = re.compile(r"[A-Za-z0-9._-]{1,80}")


def xdg(name, fallback):
  return Path(os.environ.get(name) or Path.home() / fallback)


def omarchy_path():
  return Path(os.environ.get("OMARCHY_PATH") or "/usr/share/omarchy")


def read_json(path, fallback=None):
  try:
    return json.loads(Path(path).read_text())
  except (OSError, ValueError):
    return fallback


def write_json(path, data):
  path.parent.mkdir(parents=True, exist_ok=True)
  temp = path.with_name(path.name + ".tmp")
  temp.touch(mode=0o600)
  temp.write_text(json.dumps(data, separators=(",", ":")))
  temp.replace(path)


def load_collectors():
  source = (omarchy_path() / "shell" / "plugins" / "agents" / "collectors.py").read_text()
  module = sys.modules["collectors"] = types.ModuleType("collectors")
  exec(compile(source, "collectors", "exec"), module.__dict__)
  return module


def program(options):
  """What `python3 -I -` reads: Omarchy's collectors as a module, then scan.py."""
  collectors = (omarchy_path() / "shell" / "plugins" / "agents" / "collectors.py").read_text()
  return ("import sys, types\n"
          "sys.dont_write_bytecode = True\n"
          "sys.modules.setdefault('tomllib', types.ModuleType('tomllib'))\n"  # Python < 3.11
          "module = sys.modules['collectors'] = types.ModuleType('collectors')\n"
          f"exec(compile({collectors!r}, 'collectors', 'exec'), module.__dict__)\n"
          f"{(HERE / 'scan.py').read_text()}\n"
          f"main({options!r})\n")


def zone():
  return os.environ.get("TZ") or os.path.realpath("/etc/localtime").partition("zoneinfo/")[2]


def valid(answer):
  """The shape scan.py prints (and token-rows keeps); anything else is not counted."""
  if not isinstance(answer, dict) or not isinstance(answer.get("rows"), list):
    return False
  if not all(isinstance(answer.get(key), list) and all(isinstance(x, str) for x in answer[key]) for key in ("read", "failed")):
    return False
  return all(isinstance(row, list) and len(row) == 10 and all(isinstance(x, str) for x in row[:5])
             and all(type(n) is int and n >= 0 for n in row[5:]) for row in answer["rows"])


def account_of(entry):
  """A config entry's ssh name, root and folders, whatever else was put there."""
  folders = entry.get("folders")
  return {"ssh": entry.get("ssh") if isinstance(entry.get("ssh"), str) else None,
          "root": entry.get("root") if isinstance(entry.get("root"), str) else None,
          "folders": {k: v for k, v in (folders if isinstance(folders, dict) else {}).items()
                      if isinstance(k, str) and isinstance(v, str)}}


def scan(account, here):
  """One account's counts, or the reason there are none."""
  # No "tz" here: Omarchy's shared index remembers TZ, and setting it would throw the index away.
  options = {"folders": account.get("folders") or {}, "root": account.get("root"), "cache": here,
             "tz": None if here else zone()}
  if here:
    command = [sys.executable, "-I", "-"]
  elif account.get("ssh"):
    command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", account["ssh"], "python3 -I -"]
  else:
    return {"error": "no ssh name in the config"}
  try:
    done = subprocess.run(command, input=program(options), capture_output=True, text=True,
                          timeout=300 if here else 45,  # here the first run builds the index
                          env={**os.environ, "OMARCHY_PATH": str(omarchy_path())})
    if done.returncode == 0:
      try:
        answer = json.loads(done.stdout)
      except ValueError:
        answer = None
      return answer if valid(answer) else {"error": "its answer could not be read"}
    return {"error": "not reached" if done.returncode == 255 else "its logs could not be counted"}
  except subprocess.TimeoutExpired:
    return {"error": "no answer in time"}
  except (OSError, ValueError):
    return {"error": "its logs could not be counted"}


def omarchy_records(problems):
  """This computer as Omarchy's own panel counts it: {agent: (name, {day: tokens})}."""
  records = {}
  for path in (xdg("XDG_STATE_HOME", ".local/state") / "omarchy" / "agents" / "usage").glob("*.json"):
    record = read_json(path)
    # An account-wide bill is the same on every computer: not this computer's work.
    if isinstance(record, dict) and record.get("scope", "device") != "account":
      try:
        days = {d.get("date"): int(d.get("messageCount") or 0) for d in record.get("recentDays") or []}
      except (TypeError, ValueError, AttributeError):
        problems.append(f"An Agents record of this computer could not be read ({path.name[:40]})")
        continue
      records[str(record.get("id") or path.stem)] = (str(record.get("name") or path.stem), days)
  return records


def sync_dir(config):
  """The folder Omarchy merges: the config's, else the one Omarchy's shell already uses."""
  found = config.get("sync_dir")
  if not isinstance(found, str) or not found:
    found = None
    stack = [read_json(xdg("XDG_CONFIG_HOME", ".config") / "omarchy" / "shell.json")]
    while stack and not found:
      item = stack.pop()
      if isinstance(item, dict):
        if item.get("id") == "omarchy.agents":
          found = item.get("syncDir")
        stack.extend(item.values())
      elif isinstance(item, list):
        stack.extend(item)
  if not found:
    return xdg("XDG_STATE_HOME", ".local/state") / "yggdrasil" / "layer" / "agents-sync"
  path = Path(os.path.expandvars(os.path.expanduser(found)))
  return path if path.is_absolute() else Path.home() / path


def once(rows, seen):
  """One account's rows without what another account or computer already counted: a copied
  session. Within the account, a session in two folders is two parts of it, both counted."""
  kept, mine = [], {}
  for agent, day, session, model, root, *counts in rows:
    key = (agent, day, session, model)
    held = seen.get(key)
    before = mine.get(key, [0] * 5)
    mine[key] = [n + m for n, m in zip(before, counts)]
    extra = [max(0, after - max(h, b)) for after, b, h in zip(mine[key], before, held or [0] * 5)]
    if held is None or any(extra):
      kept.append([agent, day, session, model, root, *extra])
  for key, total in mine.items():
    seen[key] = [max(n, m) for n, m in zip(total, seen.get(key, [0] * 5))]
  return kept


def ours(path):
  """One of the collector's snapshot files: the name alone could be the user's own."""
  data = read_json(path)
  return isinstance(data, dict) and str(data.get("deviceId", "")).startswith("yggdrasil-")


def snapshot(C, computer, rows, at, names):
  """The same shape as Main.qml's localSnapshot(), counted by Omarchy's own Stats."""
  stats = {}
  for agent, day, session, model, _, inp, out, read, write, prompts in rows:
    s = stats.setdefault(agent, C.Stats())
    if inp or out or read or write:
      s.add(day, session, model, inp, out, read, write, prompts=0)
    s.add_prompts(day, session, prompts)
  return {
    "schemaVersion": 1,
    "deviceId": f"yggdrasil-{computer}",
    "updatedAt": datetime.fromtimestamp(at / 1000, timezone.utc).isoformat(),
    "providers": {agent: {"providerId": agent, "providerName": names.get(agent, agent.title()), "ready": True,
                          "hasLocalStats": True, "hasPromptStats": True, "scope": "device", **s.snapshot()}
                  for agent, s in stats.items()},
  }


def run(config):
  state = xdg("XDG_STATE_HOME", ".local/state") / "yggdrasil" / "layer"
  now = int(time.time() * 1000)
  today = datetime.now().date()
  week = {(today - timedelta(days=n)).isoformat() for n in range(7)}
  day_of = lambda ms: datetime.fromtimestamp(ms / 1000).date()

  entries = lambda value: [e for e in value if isinstance(e, dict)] if isinstance(value, list) else []
  computers = [c for c in entries(config.get("computers")) if ID.fullmatch(str(c.get("id", "")))]
  computers.sort(key=lambda c: not c.get("here"))  # this computer's copy of a session wins
  jobs = [(c, account_of(a), bool(c.get("here"))) for c in computers for a in entries(c.get("accounts")) or [c]]
  try:
    C = load_collectors()
  except Exception:  # an Omarchy update moved or changed it
    C = None
  with ThreadPoolExecutor(8) as pool:
    results = list(pool.map(lambda job: scan(job[1], job[2]) if C else {"error": "no collectors.py"}, jobs))

  problems = []
  records = omarchy_records(problems)
  names = {agent: name for agent, (name, _) in records.items()}
  my_host = next((r.get("host") for (_, _, here), r in zip(jobs, results) if here and "host" in r), None)
  seen, not_counted = {}, ["Turns run by a root's own engine are not counted yet", *problems]
  if not C:
    not_counted.append("Omarchy's collectors.py could not be loaded: only this computer's total is new")
  split, models, per_computer, configured = {}, {}, [], []
  folder = sync_dir(config)
  written = set()

  def add(table, key, day, tokens):
    held = table.setdefault(key, [0, 0])
    held[0] += tokens if day == today.isoformat() else 0
    held[1] += tokens

  for computer in computers:
    cid, here = computer["id"], bool(computer.get("here"))
    label = str(computer.get("name") or cid)
    rows, ats, logs, unreadable = [], [], set(), False
    for (c, account, _), result in zip(jobs, results):
      if c is not computer:
        continue
      configured += [r for r in [account.get("root"), *(account.get("folders") or {}).values()] if r]
      if not here and my_host and result.get("host") == my_host:
        not_counted.append(f"{label}: one ssh name points at this computer and was skipped")
        continue
      cached = state / "token-rows" / (re.sub(r"[^A-Za-z0-9._-]", "-", f"{cid}--{account.get('ssh') or 'here'}") + ".json")
      if "error" not in result:
        result = {"at": now, "rows": result["rows"], "read": result["read"], "failed": result["failed"],
                  "blocked": result.get("blocked", False)}
        write_json(cached, result)
        if result["failed"]:
          not_counted.append(f"{label}: some {', '.join(result['failed'])} logs could not be read")
      elif here:  # Omarchy's records still give the total
        not_counted.append(f"{label}: the split by root could not be read")
        last = read_json(cached)
        if valid(last):  # what was seen here before still counts only once elsewhere
          once(last["rows"], seen)
        continue
      else:
        reason = result["error"]
        result = read_json(cached)
        if valid(result) and type(result.get("at")) is int:
          since = datetime.fromtimestamp(result["at"] / 1000).strftime("%d %b %H:%M")
          not_counted.append(f"{label}: {reason}; last counted {since}")
        else:
          not_counted.append(f"{label}: {reason}; its tokens are not in the total")
          continue
      ats.append(result["at"])
      logs.update(set(result["read"]) - set(result["failed"]))
      unreadable = unreadable or bool(result["failed"]) or result.get("blocked", False)
      rows += once(result["rows"], seen)

    totals = {}  # this computer's tokens in the week: {(agent, day, root, model): tokens}
    for agent, day, _, model, root, inp, out, read, write, _ in rows:
      if day in week and (tokens := inp + out + read + write):
        key = (agent, day, root, model)
        totals[key] = totals.get(key, 0) + tokens
    at = min(ats) if ats else None
    if here:
      # Omarchy's record is the total; what the folders do not explain is "other".
      counted = {}
      for (agent, day, _, _), tokens in totals.items():
        counted[agent, day] = counted.get((agent, day), 0) + tokens
      for agent, (name, days) in records.items():
        for day, tokens in days.items():
          if day in week and tokens > counted.get((agent, day), 0):
            key = (agent, day, "other", f"{name} (model not known)")
            totals[key] = totals.get(key, 0) + tokens - counted.get((agent, day), 0)
            at = at or now

    nothing = at is None or (not logs and not totals)
    if nothing and at is not None:
      not_counted.append(f"{label}: {'its logs could not be read' if unreadable else 'no agent logs there'}")
    mine = [0, 0]
    for (agent, day, root, model), tokens in totals.items():
      root_id = f"other:{cid}" if root == "other" else root
      add(split, root_id[:90], day, tokens)
      add(models, model or "model not known", day, tokens)
      mine = [mine[0] + (tokens if day == today.isoformat() else 0), mine[1] + tokens]
    per_computer.append({
      "id": cid,
      "today": None if nothing or day_of(at) != today else mine[0],
      "week": None if nothing or (today - day_of(at)).days > 6 else mine[1],
      "at": at,
    })

    # A computer that did not answer keeps its last counts, with today's date applied.
    if not here and rows and C:
      path = folder / f"yggdrasil-{cid}.json"
      if path.exists() and not ours(path):
        not_counted.append(f"{label}: {path.name} is not the collector's and is left alone")
        continue
      try:
        write_json(path, snapshot(C, cid, rows, at, names))
        written.add(path.name)
      except Exception:
        not_counted.append(f"{label}: its Agents snapshot could not be written")

  if C and folder.is_dir():  # a computer removed from the config, or one that is this computer
    for path in folder.glob("yggdrasil-*.json"):
      if path.name not in written and ours(path):
        path.unlink()

  known = lambda key: [c[key] for c in per_computer if c[key] is not None]
  roots = [{"id": root, "today": counts[0], "week": counts[1]} for root, counts in split.items()]
  roots += [{"id": root, "today": None, "week": None} for root in dict.fromkeys(configured) if root not in split]
  result = {
    "at": now,
    "today": sum(known("today")) if known("today") else None,
    "week": sum(known("week")) if known("week") else None,
    "computers": per_computer,
    "roots": roots,
    "models": [{"name": name[:80], "week": counts[1]} for name, counts in sorted(models.items(), key=lambda m: -m[1][1])],
    "not_counted": [line[:160] for line in not_counted],
  }
  write_json(state / "tokens.json", result)
  return result


def main():
  parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
  parser.add_argument("--config", default=xdg("XDG_CONFIG_HOME", ".config") / "yggdrasil" / "layer.json")
  args = parser.parse_args()
  config = read_json(args.config)
  if not isinstance(config, dict):
    sys.exit(f"tokens: no readable config at {args.config}")
  print(json.dumps(run(config), indent=1))
  try:
    load_collectors()
  except Exception:
    sys.exit("tokens: Omarchy's collectors.py could not be loaded")  # not a success: the health check notices


if __name__ == "__main__":
  main()
