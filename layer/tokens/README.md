# Token collector

Counts the tokens of every computer that runs a root and splits them by root (spec section 7).
Python 3.9+ standard library only; it needs Omarchy on the computer that runs it.

    python3 layer/tokens/tokens.py [--config FILE]      # the service runs this every 15 to 30 minutes

Writes, under `$XDG_STATE_HOME/yggdrasil/layer/` (mode 600):

- `tokens.json` — the contract's `tokens` object, ready to put into the snapshot.
- `token-rows/` — the last counts of each account, used when a computer does not answer.

and one `yggdrasil-<computer>.json` per **other** computer into Omarchy's sync folder, so the Agents
panel adds them to its own total. This computer's snapshot is Omarchy's own; none is written for it.

## Config

The `computers` list of `$XDG_CONFIG_HOME/yggdrasil/layer.json`. All names here are made up.

```json
{
  "sync_dir": "~/.local/share/yggdrasil/agents-sync",
  "computers": [
    {"id": "desk", "here": true,
     "folders": {"~/roots/oak-data": "oak", "~/.local/share/oak-lab": "lab"}},
    {"id": "studio", "name": "Studio",
     "accounts": [
       {"ssh": "studio-ash", "root": "ash"},
       {"ssh": "studio-elm", "root": "elm", "folders": {"~/birch": "birch"}}
     ]},
    {"id": "shelf", "ssh": "shelf", "root": "pine"}
  ]
}
```

| Key | Meaning |
|---|---|
| `computers[].id` | The computer's id, as in the contract. |
| `name` | Used in the `not_counted` lines. Default: the id. |
| `here` | This computer: counted locally, no ssh, no snapshot. |
| `accounts` | Several users on one computer. Without it the computer itself is the one account. |
| `ssh` | A name from `~/.ssh/config`, with key sign-in. |
| `root` | The root that gets this account's sessions that no folder matches. Without it: `other:<computer>`. |
| `folders` | Folder → root id. A session belongs to the folder it was started in; the longest match wins. |
| `sync_dir` | Default: the `syncDir` of `omarchy.agents` in `shell.json`, else `$XDG_STATE_HOME/yggdrasil/layer/agents-sync`. |

The installer still has to switch Omarchy's `syncMode` on and point `syncDir` at the same folder.
The panel reads the folder at its own next refresh. The collector's snapshots there are named
`yggdrasil-<computer>.json` and carry the same word as their `deviceId`; it removes those of computers
that are no longer in the config, and never removes or writes over a file with another `deviceId`.

## How it counts

`scan.py` is sent to `python3 -I -` over ssh (on this computer: run the same way), after this
computer's copy of Omarchy's `collectors.py`. So a reply, a prompt and a repeated copy are counted
by Omarchy's own code. Nothing is installed or written on the other computer, and only counts come
back: agent, day, a hash of the session, model, root id, token numbers, prompts.

| Agent | Log it reads |
|---|---|
| Claude Code | `~/.claude/projects` (also the models Omarchy files under z.ai, Ollama, local …) |
| Codex | `~/.codex/sessions`, `archived_sessions` (last 30 days, as Omarchy) |
| opencode | `~/.local/share/opencode/opencode.db` |
| Antigravity | `~/.gemini/antigravity-cli`, only where Omarchy's `agy` collector is installed |

- **This computer's total** is Omarchy's own record, per agent and day. The folders give the split;
  what they do not explain is `other:<computer>`.
- **A session copied** to another account or computer is counted once (same session, day, model).
- **A local model's** tokens count where the session ran. Model servers' logs are never read.
- **Days** are this computer's local days, on every computer.
- **Today and week** are `null` when they are not known: a computer never reached, one without any
  of the logs above, or (today only) one whose last answer is from an earlier day.

## Not counted

- Turns run by a root's own engine: the roots do not record tokens. A root with nothing else shows
  `null`, never 0.
- pi, omp and OpenClaw logs on other computers, and their split by root here (their tokens are in
  this computer's total as `other`).
- Accounts the ssh name cannot read (another user's home).
  A computer where nothing could be counted, and such logs may exist, says `its logs could not be read`;
  only one with nothing to read at all says `no agent logs there`.

## Cost

Here the Claude transcripts are read through Omarchy's shared index, so only new lines are read:
about 3 seconds and 150 MB for a few seconds. The first run without an index takes about a minute.
Other computers are read in full each time, because nothing is kept there: under a second for a
few hundred MB of logs, and it grows with them.

## Tests

    python3 -m pytest layer/tokens/tests -q

Made-up computers behind a fake `ssh`; Omarchy's real folder scan and merge from `Main.qml` run in
node. Needs Omarchy installed. Nothing outside a temporary folder is written.
