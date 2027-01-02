# The Omarchy layer

Your Yggdrasil roots on the [Omarchy](https://omarchy.org) desktop, for anyone who runs their own
[Yggdrasil root](https://github.com/veraldar/yggdrasil#quick-start). It is **read-only**: it shows, links and
notifies. It never posts to a session, answers a question or changes a root.

It is a separate download from Yggdrasil itself, released as `omarchy-layer-v<version>`.

## What it shows

- **Bar:** a mark with how many roots answer and how many sessions work; an amber dot when something asks you.
- **Panel:** your tree, the roots by computer, and for each what runs and how many questions wait.
- **Menu and notifications:** rows to open a root or a waiting question, and one notification per new question.
- **Agents panel:** the token total, split by root (Omarchy's own panel, with its sync switched on).
- **Browser page** `/layer`: roots, network, tokens, trunk. It carries no question text and no session title.

## What you need

- **Omarchy 4 or newer**, with its shell (tested on 4.6.3).
- **A Yggdrasil root on this computer**, v1.2.2 or newer, installed and running
  ([quick start](https://github.com/veraldar/yggdrasil#quick-start)).
- `python3` (3.11 or newer; Omarchy's own `/usr/bin/python3` is used), `curl`, `ssh-keygen`, `sha256sum`, `tar`. No `sudo`: run it as your own user.

## Install

    curl -fsSLO https://github.com/veraldar/yggdrasil/releases/download/omarchy-layer-v1.0.0/omarchy-layer.sh
    bash omarchy-layer.sh

The service listens on port 4330 of this computer only. If another program has that port, the installer says so:
set another `port` in `~/.config/yggdrasil/layer.json` and run the script again.

The script downloads the package of its own version, refuses it unless `SHA256SUMS` is signed by the Yggdrasil
release key ([`RELEASE-KEY.pub`](../RELEASE-KEY.pub), built into the script) and the package matches it, and only
then installs. Without Omarchy, as root, on an Omarchy whose plugin check rejects the panel, or when no root
answers, it says why in one sentence and changes nothing.

It finds your root by itself: first from the files the root's installer wrote, then on the usual loopback ports.
`ygg-layer where` shows what it found.

The layer belongs to one root. It knows it by its MAIN session, not by its name (two roots often share the
computer's name), so a second root on the computer is never shown in its place. A root that is renamed or moves is
followed. If yours does not answer, `ygg-layer status` says so; to give the layer to another root, run the script
again with `--brain <its address>`.

| To | Run |
|---|---|
| update | download the newer release's `omarchy-layer.sh` and run it. Nothing updates by itself; an older one over a newer one says so |
| repair | run the same script again |
| go back one release | `bash omarchy-layer.sh rollback` |
| remove it | `bash omarchy-layer.sh uninstall`: the desktop as it was; works offline |

Removed your root first (`install.sh --uninstall`)? Run `bash omarchy-layer.sh uninstall` too: it still takes all
of the layer off, although the root's uninstall deleted the layer's release.

| Option of install | Meaning | Default |
|---|---|---|
| `--brain`, `--app` | where your root answers, for example `http://127.0.0.1:4100` and `http://127.0.0.1:8082` | found |
| `--door` | the address links open | your trunk's address as the app says it; else the app's `https` address from its config; else the app here |
| `--page` | the address of the browser page, for example `<door>/layer` | the page on this computer |
| `--brand` | a folder with another mark, `fork-16-mono.svg` | Yggdrasil's |
| `--no-panel` | no bar widget | |

## With a v1.2.2 root

v1.2.2 is the oldest root this works with. It does not give everything:

- **`/layer` on the phone comes with a later root release.** Until then the page is only on this computer:
  `http://127.0.0.1:4330/layer`. A `--page <door>/layer` is kept but not used while the app has no such page.
- With phone pairing on (the default of a public install), the app gives its list of roots to a paired device only.
  The layer then reads the brain's own list, which has **no host names and no WireGuard key prints**: joined roots
  are shown as "connected, key print not reported" under "Other computer", unless you list your computers in
  the config.
- Links open your root's app. A browser that is not paired may be asked to pair before it shows a page, and other
  roots' pages need a paired browser.
- What a root does not say is shown as "not known", never as zero. A root without a trunk gets no "Open trunk"
  row, button or link.

## What it installs and changes

- a release in `~/.local/share/yggdrasil/layer/releases/<id>`, with `current` pointing at it;
- the user unit `ygg-layer.service` and an Omarchy `post-update` hook;
- the bar plugin `~/.config/omarchy/plugins/yggdrasil.roots/`, placed beside Agents in `shell.json`;
- Omarchy's Agents sync, switched on (your own sync folder if you have one);
- its own block in `omarchy-menu.jsonc`; every other byte is left alone;
- `~/.config/yggdrasil/layer.json` (its settings);
- `~/.local/bin/ygg-layer`, a link to its command (a file of yours by that name stays);
- `~/.local/state/yggdrasil/layer-install/`: the record of all this and a copy of what undoes it, kept apart
  from the folders the root's uninstall deletes.

Before a file of yours is changed it is copied to `~/.local/state/yggdrasil/layer-backups/<date>/`. **Uninstall
never loses a later change of yours.** A file you have not changed since gets the very bytes from before. One you
have changed keeps your changes and loses only what the layer put there (the running Omarchy shell rewrites
`shell.json` itself, so that one usually counts as changed); a panel folder that is not the one installed stays.
An install that was broken off is undone the same way. A `layer.json` that cannot be read stops the install before
anything is touched. The backups stay; if you delete them, uninstall takes out only what is the layer's. An
uninstall stopped by a full disk says so, and running it again finishes it.

## Commands

    ygg-layer where     # the brain, app and link address it found
    ygg-layer status    # one line: roots answering, working, asking
    ygg-layer check     # the five health checks (also run after every Omarchy update)
    journalctl --user -u ygg-layer

## Config

`~/.config/yggdrasil/layer.json`, mode 600, one file for the service and the token collector. Every key is
optional. Real host names and addresses belong here and nowhere else. All names below are made up.

```json
{
  "door": "https://home.example",
  "page": "https://home.example/layer",
  "computers": [
    {"id": "desk", "here": true, "folders": {"~/oak-data": "oak"}},
    {"id": "studio", "name": "Studio", "hosts": ["studio-box"],
     "accounts": [{"ssh": "studio-ash", "root": "ash"}, {"ssh": "studio-elm", "root": "elm"}]}
  ]
}
```

| Key | Meaning | Default |
|---|---|---|
| `brain`, `app` | where the home brain and app answer | found, and found again when they stop answering |
| `door`, `page` | as the installer options | |
| `trunk`, `relay` | the trunk pages | `<door>/trunk`, none |
| `port` | the service's own port, loopback only. A root's app looks for the page on 4330 | 4330 |
| `hosts` | more `Host` names the page may be asked for | none |
| `brand`, `mark` | the brand folder and mark name | none, `fork` |
| `computers` | how roots are grouped, and whose logs are counted | by host name |
| `sync_dir` | the collector's folder; normally leave it out | Omarchy's own |

If `layer.json` cannot be read while the layer is installed, the service keeps the last good settings and the
`roots` health check says so.

A computer: `id`, `name`, `link`, `roots` (root ids, as the brain names them) or `hosts`, and `here: true` on
this one. The keys for counting (`ssh`, `accounts`, `root`, `folders`) are in the
[collector's README](tokens/README.md). A root is put on a computer by `roots`/`hosts` first, then `here`
for this computer's roots, then the `root` of an account.

## What it reads and writes

Of your root, `GET` only: `<app>/api/roots`, `<app>/api/build`, `<brain>/root`, `<brain>/tree` (this root's
sessions), `<brain>/root/<id>/sessions`, `<brain>/usage` and the event stream `<brain>/event`; `<app>/layer` when
your `page` is the app's.

Files it reads:

- to find the root: `~/.config/bifrost/app.env`, `~/.config/bifrost/bifrost.env`,
  `~/.config/yggdrasil/yggdrasil.env` and `~/.config/yggdrasil/hub/app-tailnet.env`, and of these only the keys
  `YGG_LISTEN`, `PORT`, `HOST`, `OPENCODE_URL`, `BIFROST_PUBLIC_URL`, `BIFROST_APP_PORT`, `BIFROST_APP_HOST`, and whether there is a
  `BIFROST_TRUNK_URL` or `BIFROST_ROOTLINK_URL`;
- for the token count: the agent logs of this computer (Claude Code, Codex, opencode and the others Omarchy's
  Agents panel counts), and over ssh those of the computers you list. Only counts are kept: day, model, tokens,
  root.

Writes, under `~/.local/state/yggdrasil/layer/`: `v1.json` (the snapshot, also `GET /v1.json`), `tokens.json`,
`health.json`, `notified.json`, and `config.last.json` (the last `layer.json` that could be read); and the token
snapshots in Omarchy's Agents sync folder.

The page is `/layer`, `/layer/network`, `/layer/tokens` and `/layer/trunk` on `127.0.0.1:4330`. A root app that
has the layer's door passes it through behind its sign-in, and only for the root the page is of. On a public door
the relay could read it, so it carries **no question text and no session title**: per root only how many wait,
since when, and the link to the root's MAIN. Texts stay in the snapshot, which never leaves this computer, and in
the panel, menu and notifications. Other programs on this computer can read the page and the snapshot on loopback.
The page refreshes by fetching itself; when the sign-in has ended it reloads, at most once a minute.

## What it never does

- posts to a session, answers, approves, or changes anything in a root;
- restarts, edits or configures a root, or touches its services;
- runs as root, or opens a port beyond `127.0.0.1`;
- sends your data anywhere: it talks to your root's addresses, and by ssh to the computers you list;
- puts a question's text or a session's title on the browser page;
- keeps or shows the keys in your root's env files.

## What "not known" and "off" mean

- A list of questions is held for 45 s after it was read; then the root says "questions not known", and the mark
  is not dim while that is so. A sleep of the computer counts into the 45 s.
- A root is shown off once the brain has called it unreachable for 30 s without a break (a root on Wi-Fi drops
  out for about 10 s now and then); one not heard answering since the service started is off at once.
- A token count says its age once it is over an hour old, and is never "today" on another day. The `agents`
  health check fails when no count has succeeded for two hours.

## Limits

- One layer per computer, for one root: the home root. The layer keeps that root over restarts; to change it (or
  after renaming it), run the installer again, with `--brain` for another one. A computer whose root is joined to another's tree is not set
  up by itself (`--brain` and `--door` by hand show that root alone).
- Turns run by a root's own engine are not counted in the tokens yet.
- A joined root's session list holds 60 rows at most, so a very old question there can be missed.
- The brain gives no reason for a root that is off: the row says "no reason given".
- A question on a joined root whose session this home has never opened links to the root's page.

## For developers

| Folder | What it is |
|---|---|
| `service/` | `ygg-layer`: finds the root, reads brain and app, writes the snapshot, serves the page (Python, standard library) |
| `contract/` | the shape of the snapshot, and made-up examples of it |
| `omarchy/` | the bar plugin ([README](omarchy/README.md)) |
| `tokens/` | the token collector, run by the service every 15 to 30 minutes ([README](tokens/README.md)) |
| `install.sh` | install, update, roll back, uninstall, from a checkout or an unpacked package |
| `omarchy-layer.sh`, `package.sh` | the one command, and what builds its release |

The full description is [`docs/spec-omarchy-layer.md`](../docs/spec-omarchy-layer.md). From a checkout,
`layer/install.sh` installs what is there (`--root <dir>`: into a scratch home; nothing is started).

To release: from a clean commit run `layer/package.sh`, sign `SHA256SUMS`
(`ssh-keygen -Y sign -f <release key> -n yggdrasil-release SHA256SUMS`), and upload the package,
`omarchy-layer.sh`, `SHA256SUMS` and `SHA256SUMS.sig` as `omarchy-layer-v<version>`, never marked "Latest": the
root's installers take the latest release. The version is `VERSION` in `service/ygglayer/__init__.py`.

## Tests

Nothing touches the real desktop, a live brain or a live session. One at a time; the browser and desktop tests
are heavy.

    uv run --with pytest --with jsonschema pytest -q layer/tests                       # skips the browser tests
    uv run --with pytest --with jsonschema --with playwright pytest -q layer/tests/test_page_browser.py
    uv run --with pytest --with jsonschema pytest -q layer/tests/test_chain.py        # about two minutes

`test_chain.py` runs the whole thing on the plugin's hidden test desktop: fake brain, the installed service and
collector, the real plugin, uninstall. It needs `sway`, `grim`, `wtype` and Omarchy. `YGG_SHOTS=<folder>` keeps
pictures.
