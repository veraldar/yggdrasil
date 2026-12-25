"""Made-up computers behind a fake ssh. Needs Omarchy installed (its collectors and Main.qml) and node.

    python3 -m pytest layer/tokens/tests -q
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

TOKENS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(TOKENS))
import tokens  # noqa: E402

OMARCHY = tokens.omarchy_path()
AGENTS = OMARCHY / "shell" / "plugins" / "agents"
pytestmark = pytest.mark.skipif(not AGENTS.is_dir(), reason="Omarchy is not installed")

SCHEMA = json.loads((TOKENS.parent / "contract" / "v1.schema.json").read_text())["properties"]["tokens"]
SECRET = "SECRET-PROMPT-TEXT"
NOW = datetime.now(timezone.utc)


def at(days=0):
  return (NOW - timedelta(days=days)).isoformat()


def reply(mid, total, cwd, session, days=0, model="claude-opus-9", output=None):
  """A Claude Code reply of `total` tokens: a tenth input, a tenth output, the rest cache read."""
  part = total // 10
  return {"type": "assistant", "cwd": str(cwd), "sessionId": session, "timestamp": at(days), "requestId": "r" + mid,
          "message": {"id": mid, "model": model, "content": [{"type": "text", "text": SECRET}],
                      "usage": {"input_tokens": part, "output_tokens": part if output is None else output,
                                "cache_read_input_tokens": total - 2 * part}}}


def prompt(uid, cwd, session, days=0):
  return {"type": "user", "uuid": uid, "cwd": str(cwd), "sessionId": session, "timestamp": at(days),
          "message": {"role": "user", "content": SECRET}}


def jsonl(path, *lines):
  path.parent.mkdir(parents=True, exist_ok=True)
  path.write_text("".join(json.dumps(line) + "\n" for line in lines))


def claude(home, session, *lines):
  jsonl(home / ".claude" / "projects" / "-made-up" / f"{session}.jsonl", *lines)


@pytest.fixture
def world(tmp_path, monkeypatch):
  homes = tmp_path / "hosts"
  here = tmp_path / "here"
  for name in ("CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTHROPIC_BASE_URL", "AGY_DIR", "OPENCODE_DB", "TZ"):
    monkeypatch.delenv(name, raising=False)
  for name, folder in (("HOME", here), ("XDG_STATE_HOME", tmp_path / "state"), ("XDG_CACHE_HOME", tmp_path / "cache"),
                       ("XDG_CONFIG_HOME", tmp_path / "config"), ("XDG_DATA_HOME", tmp_path / "data")):
    folder.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv(name, str(folder))

  # A fake ssh: the host's own home, none of this computer's environment, its own name.
  fake = tmp_path / "bin" / "ssh"
  fake.parent.mkdir()
  fake.write_text(f"""#!/bin/sh
while [ "$1" != -- ]; do shift; done
host=$2
[ -d {homes}/$host ] || exit 255
[ -f {homes}/$host.answer ] && {{ cat > /dev/null; cat {homes}/$host.answer; exit 0; }}
name="import socket, pwd; socket.gethostname = lambda: '$host'; pwd.getpwall = lambda: []"
[ -f {homes}/$host.users ] && name="$name; $(cat {homes}/$host.users)"
case $host in mirror) name= ;; esac
{{ echo "$name"; cat; }} | env -i HOME={homes}/$host PATH=/usr/bin:/bin {sys.executable} -I -
""")
  fake.chmod(0o755)
  monkeypatch.setenv("PATH", f"{fake.parent}:{os.environ['PATH']}")

  # This computer: the home root oak, a folder beside it that only looks like it, and Omarchy's record.
  claude(here, "h1", prompt("p1", here / "oak", "h1"), reply("h-1", 700, here / "oak", "h1"),
         reply("h-2", 1000, here / "oak", "h1", days=2))
  claude(here, "h2", reply("h-3", 100, here / "oak-twin", "h2"))
  record = {"id": "claude", "name": "Claude", "recentDays": [
    {"date": str((datetime.now() - timedelta(days=n)).date()), "messageCount": t} for n, t in ((2, 1000), (0, 1000))]}
  usage = tmp_path / "state" / "omarchy" / "agents" / "usage"
  usage.mkdir(parents=True)
  (usage / "claude.json").write_text(json.dumps({**record, "todayTotalTokens": 1000,
                                                  "todayTokensByModel": {"claude-opus-9": 1000},
                                                  "modelUsage": {"claude-opus-9": {"inputTokens": 2000}}}))

  # The studio computer: two accounts, two roots.
  ash, elm = homes / "studio-ash", homes / "studio-elm"
  first = [prompt("p2", ash / "w", "a1"), reply("a-1", 200, ash / "w", "a1", output=1),
           reply("a-1", 200, ash / "w", "a1")]  # a streamed reply: two lines, one message
  claude(ash, "a1", *first)
  claude(ash, "a2", *first, reply("a-2", 50, ash / "w", "a2"))  # resumed: repeats a1
  jsonl(ash / ".claude" / "projects" / "-made-up" / "a2" / "subagents" / "agent-x.jsonl",
        reply("a-3", 30, ash / "w" / "tree", "a2"))
  claude(ash, "a4", reply("a-4", 5000, ash / "w", "a4", days=40))  # old: lifetime only
  claude(ash, "h1", reply("h-1", 700, here / "oak", "h1"))  # a copy of this computer's session
  claude(elm, "a1", *first)  # a copy of the other account's session
  claude(elm, "e1", reply("e-1", 70, elm / "lab", "e1"), reply("e-2", 90, elm, "e1", days=1))
  claude(elm, "e2", reply("e-3", 40, elm / "birch", "e2", model="qwen-local"))
  (elm / ".claude" / "settings.json").write_text(json.dumps({"env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:9"}}))
  usage_line = {"input_tokens": 25, "cached_input_tokens": 5, "output_tokens": 5}
  jsonl(ash / ".codex" / "sessions" / "r.jsonl",
        {"type": "session_meta", "timestamp": at(), "payload": {"id": "c1", "cwd": str(ash / "w"), "originator": "codex_exec"}},
        {"type": "event_msg", "timestamp": at(), "payload": {"type": "token_count", "info": {
          "last_token_usage": usage_line, "total_token_usage": usage_line}}})

  (homes / "shelf").mkdir()  # a computer with no agent logs
  claude(homes / "mirror", "m1", reply("m-1", 999999, here, "m1"))  # an ssh name that is this computer

  config = {"sync_dir": str(tmp_path / "sync"), "computers": [
    {"id": "desk", "here": True, "folders": {str(here / "oak"): "oak"}},
    {"id": "studio", "name": "Studio", "accounts": [
      {"ssh": "studio-ash", "root": "ash"},
      {"ssh": "studio-elm", "root": "elm", "folders": {"~/birch": "birch"}}]},
    {"id": "shelf", "ssh": "shelf", "root": "pine"},
    {"id": "gone", "ssh": "nowhere", "root": "yew"},
    {"id": "again", "ssh": "mirror"}]}
  return Made(config=config, homes=homes, tmp=tmp_path, record=usage / "claude.json")


class Made:
  def __init__(self, **kw):
    self.__dict__.update(kw)


def by_id(result, key):
  return {item["id"]: item for item in result[key]}


def check(value, schema, where="tokens"):
  """The part of JSON Schema the contract uses."""
  if "anyOf" in schema:
    errors = []
    for option in schema["anyOf"]:
      try:
        return check(value, option, where)
      except AssertionError as e:
        errors.append(str(e))
    raise AssertionError("; ".join(errors))
  kind = {"object": dict, "array": list, "string": str, "integer": int, "null": type(None)}[schema["type"]]
  assert isinstance(value, kind), f"{where}: {value!r} is not {schema['type']}"
  if kind is dict:
    assert not set(schema.get("required", [])) - set(value), f"{where}: missing fields"
    for key, sub in schema.get("properties", {}).items():
      if key in value:
        check(value[key], sub, f"{where}.{key}")
  if kind is list:
    for item in value:
      check(item, schema["items"], where + "[]")
  if kind is str:
    assert len(value) <= schema.get("maxLength", 10 ** 9), f"{where}: too long"
    assert re.search(schema.get("pattern", ""), value), f"{where}: {value}"
  if kind is int:
    assert value >= schema.get("minimum", value), where


def adds_up(result):
  for day in ("today", "week"):
    total = sum(c[day] or 0 for c in result["computers"])
    assert result[day] == total == sum(r[day] or 0 for r in result["roots"]), day
  assert result["week"] == sum(m["week"] for m in result["models"])


def test_counts(world):
  result = tokens.run(world.config)
  check(result, SCHEMA)
  adds_up(result)
  computers, roots = by_id(result, "computers"), by_id(result, "roots")
  # Here: Omarchy says 1000 today and 1000 two days ago; the oak folder explains 700 and 1000.
  assert (computers["desk"]["today"], computers["desk"]["week"]) == (1000, 2000)
  assert (roots["oak"]["today"], roots["oak"]["week"]) == (700, 1700)
  assert (roots["other:desk"]["today"], roots["other:desk"]["week"]) == (300, 300)
  # ash: a-1 200 once, a-2 50, its subagent 30, codex 30 (the cached 5 are inside the 25 input).
  assert (roots["ash"]["today"], roots["ash"]["week"]) == (310, 310)
  assert (roots["elm"]["today"], roots["elm"]["week"]) == (70, 160)
  assert (roots["birch"]["today"], roots["birch"]["week"]) == (40, 40)
  assert (computers["studio"]["today"], computers["studio"]["week"]) == (420, 510)
  # No logs, and never reached: not known, never 0.
  for cid in ("shelf", "gone"):
    assert computers[cid]["today"] is None and computers[cid]["week"] is None
  assert computers["gone"]["at"] is None
  assert roots["pine"] == {"id": "pine", "today": None, "week": None}
  assert roots["yew"]["week"] is None
  text = "\n".join(result["not_counted"])
  assert "gone: not reached; its tokens are not in the total" in text
  assert "shelf: no agent logs there" in text and "own engine" in text
  assert "again: one ssh name points at this computer" in text
  saved = json.loads((world.tmp / "state" / "yggdrasil" / "layer" / "tokens.json").read_text())
  assert saved == result
  assert sorted(p.name for p in (world.tmp / "sync").iterdir()) == ["yggdrasil-studio.json"]


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads everything")
@pytest.mark.parametrize("case", ["own logs", "a root's folder", "another user's home"])
def test_logs_that_may_not_be_read_are_not_called_missing(world, case):
  shelf = world.homes / "shelf"
  if case == "own logs":
    claude(shelf, "s1", reply("s-1", 500, shelf, "s1"))
    locked = shelf / ".claude"
  elif case == "a root's folder":
    locked = shelf / "pine-data"
    locked.mkdir()
    world.config["computers"][2]["folders"] = {str(locked): "pine"}
  else:
    locked = world.tmp / "other-user"
    (locked / ".claude" / "projects").mkdir(parents=True)
    (world.homes / "shelf.users").write_text(
      f"import os; pwd.getpwall = lambda: [type('U', (), {{'pw_uid': os.getuid() + 1, 'pw_dir': {str(locked)!r}}})]")
  locked.chmod(0)
  try:
    result = tokens.run(world.config)
  finally:
    locked.chmod(0o700)
  assert "shelf: its logs could not be read" in result["not_counted"]
  assert "shelf: no agent logs there" not in result["not_counted"]
  shelf_total = by_id(result, "computers")["shelf"]
  assert (shelf_total["today"], shelf_total["week"]) == (None, None)  # not known, never 0


def test_only_counts_leave_a_computer(world):
  out = subprocess.run(["ssh", "--", "studio-ash", "python3 -I -"], input=tokens.program({"root": "ash"}),
                       capture_output=True, text=True, check=True).stdout
  assert json.loads(out)["rows"]
  for leak in (SECRET, str(world.homes), "-made-up", ".jsonl", "a1", "a2"):
    assert leak not in re.sub(r'"[0-9a-f]{16}"', '""', out), leak
  # and nothing was written there
  assert sorted(p.name for p in (world.homes / "studio-ash").iterdir()) == [".claude", ".codex"]


def test_same_rule_as_omarchy(world, monkeypatch):
  """The remote count is what Omarchy's own Claude collector says about the same home."""
  home = world.homes / "studio-ash"
  code = ("import sys, os\nsys.dont_write_bytecode = True\nsys.path.insert(0, %r)\nimport collectors as C\n"
          "m = {'__name__': 'x'}\nexec(open(%r).read(), m)\n"
          "s = m['scan_projects'](C.claude_code_dir() / 'projects')\nprint(s.snapshot()['todayTotalTokens'])"
          % (str(AGENTS), str(OMARCHY / "bin" / "omarchy-agent-usage-claude")))
  theirs = int(subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True,
                              env={"HOME": str(home), "OMARCHY_PATH": str(OMARCHY), "PATH": "/usr/bin:/bin"}).stdout)
  out = subprocess.run(["ssh", "--", "studio-ash", "python3 -I -"], input=tokens.program({}),
                       capture_output=True, text=True, check=True).stdout
  today = str(datetime.now().date())
  assert theirs == sum(sum(r[5:9]) for r in json.loads(out)["rows"] if r[0] == "claude" and r[1] == today) == 980


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_omarchy_merges_the_snapshots(world):
  tokens.run(world.config)
  merged = json.loads(subprocess.run(
    ["node", str(TOKENS / "tests" / "merge.js"), str(AGENTS / "Main.qml"), str(world.tmp / "sync"), str(world.record)],
    capture_output=True, text=True, check=True).stdout)
  assert merged["devices"] == ["this-computer", "yggdrasil-studio"]
  claude_ = merged["providers"]["claude"]
  # this computer 1000 once; studio: ash 980 less its copy of h1 (700) = 280, elm 70
  assert claude_["todayTotalTokens"] == 1000 + 280 + 70
  assert merged["providers"]["codex"]["todayTotalTokens"] == 30
  assert merged["providers"]["local"]["todayTotalTokens"] == 40
  assert claude_["todayPrompts"] == 1  # the one prompt typed on the studio, once
  # lifetime keeps the 40-day-old reply
  assert claude_["modelUsage"]["claude-opus-9"]["inputTokens"] == 2000 + 28 + 500 + 7 + 9


def test_a_silent_computer_keeps_its_last_counts_with_their_age(world):
  tokens.run(world.config)
  away = world.homes.parent / "away"
  away.mkdir()
  for name in ("studio-ash", "studio-elm"):
    (world.homes / name).rename(away / name)
  result = tokens.run(world.config)
  studio = by_id(result, "computers")["studio"]
  assert (studio["today"], studio["week"]) == (420, 510) and studio["at"] < result["at"]
  assert any(line.startswith("Studio: not reached; last counted") for line in result["not_counted"])
  adds_up(result)

  # The same, but the last answer is from yesterday: today is not known, and the snapshot adds nothing to today.
  for path in (world.tmp / "state" / "yggdrasil" / "layer" / "token-rows").glob("studio--*"):
    saved = json.loads(path.read_text())
    saved["at"] -= 86400_000
    for row in saved["rows"]:
      row[1] = str(datetime.fromisoformat(row[1]).date() - timedelta(days=1))
    path.write_text(json.dumps(saved))
  result = tokens.run(world.config)
  assert by_id(result, "computers")["studio"]["today"] is None
  adds_up(result)
  snapshot = json.loads((world.tmp / "sync" / "yggdrasil-studio.json").read_text())
  assert snapshot["providers"]["claude"]["todayTotalTokens"] == 0

  # Taken out of the config: its snapshot goes too.
  world.config["computers"] = world.config["computers"][:1]
  tokens.run(world.config)
  assert not list((world.tmp / "sync").glob("yggdrasil-*"))


def test_the_shared_index_is_not_thrown_away(world):
  """Omarchy's transcript index remembers TZ: a run here must not set it."""
  tokens.run(world.config)
  index = next((world.tmp / "cache" / "omarchy" / "agent-usage").glob("claude-index-*.json"))
  assert json.loads(index.read_text())["zone"][0] == os.environ.get("TZ")


def test_omarchys_sync_folder_is_used(world):
  shell = world.tmp / "config" / "omarchy" / "shell.json"
  shell.parent.mkdir(parents=True)
  shell.write_text(json.dumps({"bar": {"right": [{"id": "omarchy.agents", "syncDir": "~/shared"}]}}))
  assert tokens.sync_dir({}) == world.tmp / "here" / "shared"


def test_opencode_and_antigravity_go_to_their_folder(world):
  here = world.tmp / "here"
  now_ms = int(time.time() * 1000)
  data = world.tmp / "data" / "opencode"
  data.mkdir(parents=True)
  db = sqlite3.connect(data / "opencode.db")
  db.execute("CREATE TABLE session (id TEXT, parent_id TEXT, directory TEXT, time_updated INTEGER)")
  db.execute("CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)")
  db.execute("INSERT INTO session VALUES ('o1', NULL, ?, ?)", (str(here / "oak"), now_ms))
  message = {"role": "assistant", "providerID": "zai-coding-plan", "modelID": "glm-x", "time": {"created": now_ms},
             "tokens": {"input": 4, "output": 3, "reasoning": 0, "cache": {"read": 2, "write": 0}}}
  db.execute("INSERT INTO message VALUES ('m1', 'o1', ?, ?, ?)", (now_ms, now_ms, json.dumps(message)))
  db.commit()
  db.close()

  app = here / ".gemini" / "antigravity-cli"
  jsonl(app / "brain" / "c1" / ".system_generated" / "logs" / "transcript.jsonl",
        {"created_at": at(), "model": "gemini-x", "input_tokens": 50, "output_tokens": 5})
  db = sqlite3.connect(app / "conversation_summaries.db")
  db.execute("CREATE TABLE conversation_summaries (conversation_id TEXT, last_modified_time TEXT, workspace_uris TEXT)")
  db.execute("INSERT INTO conversation_summaries VALUES ('c1', ?, ?)", (at(), json.dumps([f"file://{here / 'oak'}"])))
  db.commit()
  db.close()

  result = tokens.run({"sync_dir": str(world.tmp / "sync"), "computers": world.config["computers"][:1]})
  adds_up(result)
  assert by_id(result, "roots")["oak"]["today"] == 700 + 9 + 55
  assert {"glm-x", "gemini-x"} <= {m["name"] for m in result["models"]}


GOOD_ROW = ["claude", "2000-01-01", "s", "m", "shelf", 1, 1, 1, 1, 0]


@pytest.mark.parametrize("answer", [
    "not json", "null", "[]", "{}", '{"host": "x"}',
    json.dumps({"host": "x", "read": ["claude"], "failed": [], "rows": 5}),
    json.dumps({"host": "x", "read": ["claude"], "failed": [], "rows": [["claude"]]}),
    json.dumps({"host": "x", "read": ["claude"], "failed": [], "rows": [GOOD_ROW[:5] + ["1", 1, 1, 1, 0]]}),
    json.dumps({"host": "x", "read": ["claude"], "failed": [], "rows": [[["claude"]] + GOOD_ROW[1:]]}),
    json.dumps({"host": "x", "read": 5, "failed": [], "rows": []}),
    json.dumps({"host": "x", "read": ["claude"], "failed": [5], "rows": []}),
    json.dumps({"host": "x", "read": ["claude"], "failed": [], "rows": [GOOD_ROW[:6] + [-1, 1, 1, 0]]}),
])
def test_a_bad_answer_costs_only_that_computer(world, answer):
    (world.homes / "shelf.answer").write_text(answer)
    result = tokens.run(world.config)
    check(result, SCHEMA)
    assert by_id(result, "computers")["studio"]["today"] == 420
    assert by_id(result, "computers")["shelf"] == {"id": "shelf", "today": None, "week": None, "at": None}
    assert any(line.startswith("shelf: its answer could not be read") for line in result["not_counted"]), result["not_counted"]


def test_without_omarchys_collectors_the_rest_is_still_counted(world, monkeypatch, capsys):
    tokens.run(world.config)
    before = sorted(p.name for p in (world.tmp / "sync").iterdir())
    monkeypatch.setenv("OMARCHY_PATH", str(world.tmp / "moved"))
    config = world.tmp / "layer.json"
    config.write_text(json.dumps(world.config))
    monkeypatch.setattr(sys, "argv", ["tokens.py", "--config", str(config)])
    with pytest.raises(SystemExit) as ended:  # not a success: the health check notices
        tokens.main()
    assert ended.value.code
    result = json.loads((world.tmp / "state" / "yggdrasil" / "layer" / "tokens.json").read_text())
    check(result, SCHEMA)
    assert by_id(result, "computers")["desk"]["today"] == 1000  # Omarchy's own record
    assert by_id(result, "computers")["studio"]["today"] == 420  # the last count of it
    assert any("collectors.py" in line for line in result["not_counted"])
    assert sorted(p.name for p in (world.tmp / "sync").iterdir()) == before  # nothing taken out of the merge


def stub(monkeypatch, *accounts, record=None):
    """run() on made-up answers: accounts are lists of rows, one computer each account."""
    answers = {f"a{i}": rows for i, rows in enumerate(accounts)}
    monkeypatch.setattr(tokens, "scan", lambda account, here: {
        "host": "h" + account.get("ssh", ""), "read": ["claude"], "failed": [], "rows": answers.get(account.get("ssh"), [])})
    return {"computers": [{"id": "studio", "accounts": [{"ssh": name, "root": "ash"} for name in answers]}]}


def row(tokens_, root="ash", session="s", days=0):
    return ["claude", str(datetime.now().date() - timedelta(days=days)), session, "m", root, tokens_, 0, 0, 0, 0]


def test_one_session_in_two_folders_of_one_account_is_all_counted(world, monkeypatch):
    result = tokens.run(stub(monkeypatch, [row(100, "ash"), row(80, "birch")]))
    assert by_id(result, "computers")["studio"]["today"] == 180
    assert (by_id(result, "roots")["ash"]["today"], by_id(result, "roots")["birch"]["today"]) == (100, 80)


def test_a_copy_of_a_session_counts_once_and_what_it_grew_by_is_kept(world, monkeypatch):
    result = tokens.run(stub(monkeypatch, [row(100, "ash"), row(80, "birch")], [row(180)]))
    assert by_id(result, "computers")["studio"]["today"] == 180  # the same session, copied
    result = tokens.run(stub(monkeypatch, [row(100)], [row(150)]))
    assert by_id(result, "computers")["studio"]["today"] == 150  # and continued there


def test_the_week_is_seven_days(world, monkeypatch):
    result = tokens.run(stub(monkeypatch, [row(1, session="a"), row(10, session="b", days=6), row(100, session="c", days=7)]))
    assert by_id(result, "computers")["studio"]["week"] == 11


def test_ssh_never_asks_for_a_password(world, monkeypatch):
    seen = []
    real = subprocess.run

    def run(command, **kw):
        seen.append(command)
        return real(command, **kw)

    monkeypatch.setattr(tokens.subprocess, "run", run)
    tokens.run(world.config)
    calls = [c for c in seen if c[0] == "ssh"]
    assert calls and all("BatchMode=yes" in c and c[c.index("BatchMode=yes") - 1] == "-o" for c in calls)


def test_a_snapshot_of_the_users_own_is_neither_removed_nor_written_over(world):
    sync = world.tmp / "sync"
    sync.mkdir()
    for name in ("yggdrasil-mine.json", "yggdrasil-studio.json"):
        (sync / name).write_text('{"deviceId": "my-laptop", "providers": {}}')
    (sync / "yggdrasil-old.json").write_text('{"deviceId": "yggdrasil-old", "providers": {}}')
    result = tokens.run(world.config)
    assert sorted(p.name for p in sync.iterdir()) == ["yggdrasil-mine.json", "yggdrasil-studio.json"]
    assert "my-laptop" in (sync / "yggdrasil-studio.json").read_text()
    assert any("yggdrasil-studio.json is not the collector's" in line for line in result["not_counted"])


@pytest.mark.parametrize("odd", [{"accounts": None}, {"accounts": 5}, {"accounts": [None, 5]}, {"folders": 5}, {"root": 5},
                                 {"ssh": 5}, {"accounts": [{"ssh": "studio-ash", "folders": []}]}])
def test_an_odd_entry_in_the_config_does_not_end_the_run(world, odd):
    world.config["computers"].append({"id": "odd", **odd})
    result = tokens.run(world.config)
    check(result, SCHEMA)
    assert by_id(result, "computers")["studio"]["today"] == 420
