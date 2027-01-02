# The Omarchy layer — spec v1

Status: design approved by the owner on 25 Dec 2026. This file is the one spec; the contract beside it
(`layer/contract/`) is what the parts share. The look is the approved storyboard and mockup.
This repository is public: no host names, addresses, account names or question texts from a real system in
code, fixtures, tests or docs. Those live in the local config file only.

## 1. What it is

A small service of its own between two systems that change at their own pace:

    roots (brain, app)  →  ygg-layer  →  Omarchy (bar, panel, menu, notifications, Agents total)
                                      →  browser page /layer

Changing the desktop side never rebuilds or restarts a root. A root release never edits the desktop side.
Only the layer knows both, and only through the contract.

**Version 1 is read-only.** It shows, links and notifies. It never posts to a session, answers a question,
approves anything or changes a root. No part of it holds an owner credential.

## 2. Parts

| Part | Where | Reads | Gives |
|---|---|---|---|
| Service `ygg-layer` | `layer/service/`, Python 3 standard library only | brain and app of the root on this computer | the snapshot file, `/layer` page, `/v1.json`, menu rows, notifications, health |
| Contract | `layer/contract/v1.schema.json`, `fixtures/` | — | the shape both sides are tested against |
| Omarchy plugin `yggdrasil.roots` | `layer/omarchy/plugin/` | the snapshot file only | bar mark and panel |
| Token collector | `layer/tokens/` | usage logs of each computer, read-only | Omarchy sync snapshots, split per root |
| App door | `branch/app/layer/` | the service on loopback | `/layer` behind the app's normal sign-in |
| Installer | `layer/install.sh` | — | install, update, roll back, uninstall |
| Release | `layer/package.sh`, `layer/omarchy-layer.sh` | a clean commit; the signed release | the package; one command that verifies and installs it |

## 3. Contract v1

- File `$XDG_STATE_HOME/yggdrasil/layer/v1.json`, mode 600, replaced by rename. The same JSON is `GET /v1.json`
  on `127.0.0.1:4330`.
- `contract` is the integer 1. New optional fields may be added. Removing or changing a field makes v2, and the
  service then writes both files until every reader has moved.
- A reader that meets another `contract` number shows the `⚠ v1` state and draws no list.
- Every string is plain text, cut to the schema's length, control and
  bidirectional override characters removed. Readers must never treat
  one as markup, a path or a command. Ids match `^[A-Za-z0-9._-]{1,80}$`; links are built by the service from the
  configured door and an id, never copied from data. No door configured: the user's trunk, whose address the app
  gives (`/api/build`); the app itself when there is no trunk.
- `counts.asking` counts the roots known to ask, not questions. It is `null` when no root is known to ask and some
  answering root's questions are not known; `counts.asking_unknown` counts those roots. While anything is unknown the
  mark is never dim and gets no amber dot for it; tooltip, row, browser page and menu say "questions not known".
- Written when the content changes, and at least every 15 s so a reader can tell "quiet" from "service gone".
  Older than 45 s = stale: readers grey the list and say how old it is.

### Truth rules (each one has a test)

1. **Asks you** = a session that is not archived, `card.status == "blocked"`, `card.needs` not empty, no
   `card.deferred`, no `card.answered_without_owner`. Nothing else lights a dot: not `stalled`, not `failed`, not an
   old `needs` on a session that is done.
2. **Working** = the root's own `running` count from the roots overview, which includes sub-sessions. Never derived
   from titles or headlines.
3. A question keeps its age. The root row shows the oldest age; nothing hides because it is old.
4. An error text in a session is never shown as a report and never changes a root's state.
5. **Off** = the brain has said not reachable for 30 s without a break (a root on a bad line stays in its last known
   state that long); a root not heard answering since the service started is off at once. The row stays, greyed, with
   the true `last seen` time and the reason the brain gives (`off_reason`); no reason known = the words "no reason
   given", never a guess.
6. When the service cannot read something, the field is `null` and the reader says "not known". No zero, no old
   value without its age. A list that was read is held for 45 s, the home root's too; a sleep of the computer counts.

### Reading

- The home root: every 5 s, and at once after an event on the brain's event stream. Other roots: every 15 s, in
  parallel, 6 s timeout each; one slow root never delays the rest.
- A root the brain calls off is not asked again until the brain says it answers. The service stays under 1 % of one core and 60 MB on average:
  of the home root's `/tree` only the rows that changed are parsed, and a token count that cost much CPU waits longer
  for the next one (15 to 30 minutes).

## 4. Bar mark and panel

- Mark: the brand mark `fork` (single colour: from the user's brand folder at install, else the one the package
  carries from `docs/brand`) + `answering/all`, `· n` when n sessions work.
  Calm = dim. Asking = amber dot. Stale or contract mismatch = `⚠ v1`.
- Left click opens the panel. Right click opens the home root's MAIN in the browser. Middle click refreshes.
- Panel, top to bottom: the whole Yggdrasil tree (the drawing in `branch/components/ygg.tsx`), the pill
  "n sessions working · time", then the roots as a plain list grouped by computer, this computer first. No header
  row, no switch, no root chips: the owner had them removed.
- A row: name, amber dot if it asks you, state word, one line. Click or Space opens its details: computer, release,
  network, world, models, the questions waiting (count and age), and the button "open <root> in browser", which opens that root's own MAIN
  (its page while the home root knows no MAIN of it).
- Footer: tokens today for all computers, `layer fresh n s · x/y checks`, and two links: browser page, trunk.
- Keys: arrows and j/k move, Space details, Enter opens in the browser, 1–9 picks a root, r refreshes, Tab goes to
  the next panel, Esc closes. IPC: open, close, toggle, refresh, as Omarchy's own panels have.
- Colours, fonts, motion and language come from the Omarchy theme. All text is PlainText. While the
  panel is closed nothing runs but the file watch and one single-shot timer that turns the mark stale; only while there
  is no fresh data does the plugin read the file again every 5 s. Amber falls back to a fixed colour when the theme's
  own yellow is not one.

## 5. Browser page `/layer`

Four views as in the mockup: Roots, Network, Tokens, Trunk. Rendered by the service, complete without JavaScript.
A script of at most 3 KB may refresh the numbers in place without closing an open row. Works from 320 px up,
groups side by side from 700 px. The app passes it through at `/layer` behind its normal sign-in.
On the public door this page travels over ordinary TLS, which the relay ends, not over the phone's own pinned channel.
So it carries no question text and no session title, only how many wait and since when. The full snapshot (`/v1.json`)
never leaves loopback. The service itself
listens on loopback only and refuses a `Host` that is not loopback or the configured one.

## 6. Menu, notifications, Agents total

- **Menu:** the service owns the ids `yggdrasil` and `yggdrasil.*` in the user's `omarchy-menu.jsonc` and nothing
  else. Comments and foreign entries stay byte for byte. If the file does not parse, it is left alone and the check
  fails.
- **Notification:** one per new question, never at start-up for questions that already waited, never twice for the
  same question, at most 3 at once and then one summary. A click opens that session. Text goes as an argument, never
  through a shell.
- **Agents total:** Omarchy's own `syncMode`/`syncDir`. The token collector (section 7) adds one snapshot per OTHER computer. This
  computer's snapshot is Omarchy's own. No Yggdrasil line in that panel.

## 7. Tokens

- Tokens count on the computer where the session ran, never also at the model server.
- Only counts leave a computer: day, model, tokens, root. Never prompts, replies, file names or keys. The reading rule
  is Omarchy's own (`collectors.py`), so both totals agree. Nothing is installed on another computer: the collector runs over the existing ssh access and ends.
- Per root: by the root's data folder or user. What cannot be tied to a root is shown as "other on <computer>".
- What a root does not record today (its own engine's turns) is shown as "not counted yet", never as 0.
- The totals of the split add up to the total shown, and one session is counted once.

## 8. Health

Five checks, run at install, after every Omarchy update (`post-update.d`) and every 10 minutes: roots data fresh,
panel valid for the installed Omarchy, menu rows parse, Agents records and sync folder valid, `/layer` answers.
If the panel check fails, only the panel is paused (the mark shows `⚠ v1`), the owner gets one notification saying
which piece and why, and everything else goes on. The result is in the contract under `health`.
A `layer.json` that cannot be read fails the roots check; the service goes on with the last good one and never switches
the desktop part off for it. The Agents check also fails when no token count has succeeded for two hours.

## 9. Install, update, undo

- Releases in `$XDG_DATA_HOME/yggdrasil/layer/releases/<id>`, link `current`, user unit `ygg-layer.service`. It is not
  one of the `hub-*` units and never restarts them.
- The record of what was changed, and a copy of the program that undoes it, are in
  `$XDG_STATE_HOME/yggdrasil/layer-install/`: a root's own `--uninstall` deletes the data and config folders, and
  the layer's uninstall still works. The unit rests when its program is gone (`ExecCondition`) and when its port
  is taken (exit 78, `RestartPreventExitStatus`); the installer waits until the service answers and says it when not.
- `~/.local/bin/ygg-layer` links to the command while installed.
- Config `$XDG_CONFIG_HOME/yggdrasil/layer.json` (mode 600): doors, computers, ssh names, brand folder.
- **Finding the root.** What `layer.json` or `--brain`/`--app` say is kept. Otherwise the env files a root's install
  writes (an app bound to one address is asked there), then the usual loopback ports. Only a home root is taken. After three failed reads the layer looks again
  and takes only its own root: the same MAIN session id
  (`main` in `/root`), or, where none is known or it changed, the same address under the same name. Name, address and
  MAIN id are kept over restarts (`root.json` in the state folder) until the installer is run again. While that root
  does not answer, the roots health check and `ygg-layer status` say so and what to do. When the layer becomes
  another root's, the old snapshot and everything read of the old root go first; the snapshot says whose it is (`of`)
  and the page server shows no other. A first install without a root changes nothing.
- **Older roots.** v1.2.2 is the oldest. An app that gives `/api/roots` to paired devices only is replaced by the
  brain's own `/root`; what is then missing (host names, key prints) is "not known".
- **Links** go to `door` if set, else the trunk's address the app says, else the `https` address its config names,
  else the app on this computer. A trunk link exists only with a trunk: the app says its address, its config joins
  it to one, or `trunk` is set. A `page` that is the app's `/layer` is used only while the app's answer carries the
  page's own mark (`data-layer`).
- **A second root** on the computer: every page says whose it is (`Ygg-Layer-Brain`); another root's app does not
  pass it on, and no app passes on a page that does not say. So the desktop's layer is updated before an app with
  this door is released.
- **Release.** `omarchy-layer-v<version>`, its own GitHub release, never "Latest". `omarchy-layer.sh` installs the
  package of its own version after `SHA256SUMS` verifies against the release key it carries.
- Every user file touched is backed up first with a date. `uninstall` puts back exactly what was there; a test
  compares the bytes. It never loses a later change of the user's: a file changed since keeps the changes and loses
  only what is ours, also after an install that was broken off, and when the backups have been deleted.
- The installer takes `--root <dir>` to install into a scratch home, so every test runs without the real desktop.

## 10. Done means

- Contract tests, truth-rule tests, menu byte test, install/uninstall byte test: green.
- Plugin: `omarchy plugin validate`, preview pictures of the states calm, running, asking, off, stale; markup-shaped
  names shown as text.
- `/layer` clicked through at 320, 360, 390, 420 and 1280 px, nothing cut off.
- Both ends changed separately once in a test: a fake Omarchy change pauses only the panel; a root restart leaves the
  panel up and "stale", then fresh again by itself.
- No test pairs a device on a live door, posts to a live session or notifies through the real desktop.

## Later, not in v1

Answering a question from the panel. Token records written by the roots themselves. Other Omarchy computers.
