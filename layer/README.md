# The Omarchy layer

Your Yggdrasil roots on the Omarchy desktop: a mark and panel on the bar, menu rows, a notification for a new
question, the token total in Omarchy's Agents panel, and a browser page. It is **read-only**: it shows, links
and notifies, and never posts to a session or changes a root. The full description is
[`docs/spec-omarchy-layer.md`](../docs/spec-omarchy-layer.md).

| Folder | What it is |
|---|---|
| `service/` | `ygg-layer`: reads the home brain and app, writes the snapshot, serves the page (Python, standard library) |
| `contract/` | the shape of the snapshot, and made-up examples of it |
| `omarchy/` | the bar plugin ([README](omarchy/README.md)) |
| `tokens/` | the token collector, run by the service every 15 minutes ([README](tokens/README.md)) |
| `install.sh` | install, update, roll back, uninstall |

## Install

    layer/install.sh [install] --brand <folder with the brand mark>
    layer/install.sh rollback      # back to the release before
    layer/install.sh uninstall     # the desktop as it was

| Option | Meaning |
|---|---|
| `--door` | the address of the app; every link is built from it. Default: your trunk's address, which the app knows; the app itself when there is no trunk |
| `--page` | the address of the browser page, for example `<door>/layer`. Default: the service itself |
| `--brand` | the folder with `fork-16-mono.svg`; without it the bar says `ygg` |
| `--no-panel` | no bar widget |
| `--root <dir>` | install into a scratch home: nothing outside it is touched, nothing is started |

Running `install` again updates. Before a file of yours is changed it is copied to
`~/.local/state/yggdrasil/layer-backups/<date>/`. The installer:

- copies a release to `~/.local/share/yggdrasil/layer/releases/<id>` and points `current` at it;
- writes `desktop: true` (and your options) into `~/.config/yggdrasil/layer.json`;
- copies the plugin, after `omarchy-plugin-validate` accepts it, and puts it on the bar beside Agents;
- turns Omarchy's own Agents sync on (your sync folder if you have one);
- adds its own block to `omarchy-menu.jsonc`, and leaves every other byte alone;
- adds the user unit `ygg-layer.service` and a `post-update` hook. It never touches a `hub-*` unit.

**Uninstall never loses a later change of yours.** A file you have not changed since gets the very bytes from
before. One you have changed keeps your changes and loses only what the layer put there; a panel folder that is
not the one installed stays. An install that was broken off is undone the same way. A `layer.json` that cannot be
read stops the install before anything is touched.

## Commands

    ygg-layer serve      # what the unit runs
    ygg-layer check      # the five health checks (also run after every Omarchy update)
    ygg-layer status     # one line: roots answering, working, asking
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
| `brain`, `app` | where the home brain and app answer, on loopback | `:4101`, `:8101` |
| `door`, `page` | as the installer options | |
| `trunk`, `relay` | the trunk pages | `<door>/trunk`, none |
| `port` | the service's own port, loopback only | 4330 |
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

Reads, GET only: `<app>/api/roots`, `<app>/api/build` (the trunk's address, when no `door` is set), `<brain>/tree` (the home root's sessions), `<brain>/root/<id>/sessions`,
`<brain>/usage`, `<brain>/root` and the event stream `<brain>/event`.

Writes, under `~/.local/state/yggdrasil/layer/`: `v1.json` (the snapshot, also `GET /v1.json`), `tokens.json`,
`health.json`, `notified.json`, and `config.last.json` (the last `layer.json` that could be read).

The page is `/layer`, `/layer/network`, `/layer/tokens` and `/layer/trunk` on `127.0.0.1:4330`. The app passes
it through behind its sign-in. On a public door the relay could read it, so it carries **no question text and no
session title**: per root only how many wait, since when, and the link to the root's MAIN. Texts stay in the snapshot, which
never leaves this computer, and in the panel, menu and notifications. The page refreshes by fetching itself; when the
sign-in has ended it reloads, at most once a minute.

## What "not known" and "off" mean

- A list of questions is held for 45 s after it was read; then the root says "questions not known", and the mark
  is not dim while that is so. A sleep of the computer counts into the 45 s.
- A root is shown off once the brain has called it unreachable for 30 s without a break (a root on Wi-Fi drops
  out for about 10 s now and then); one not heard answering since the service started is off at once.
- A token count says its age once it is over an hour old, and is never "today" on another day. The `agents`
  health check fails when no count has succeeded for two hours.

## Limits

- A joined root's session list holds 60 rows at most, so a very old question there can be missed.
- The brain gives no reason for a root that is off: the row says "no reason given".
- A question on a joined root whose session this home has never opened links to the root's page.

## Tests

Nothing touches the real desktop, a live brain or a live session. One at a time; the browser and desktop tests
are heavy.

    uv run --with pytest --with jsonschema pytest -q layer/tests                       # skips the browser tests
    uv run --with pytest --with jsonschema --with playwright pytest -q layer/tests/test_page_browser.py
    uv run --with pytest --with jsonschema pytest -q layer/tests/test_chain.py        # about two minutes

`test_chain.py` runs the whole thing on the plugin's hidden test desktop: fake brain, the installed service and
collector, the real plugin, uninstall. It needs `sway`, `grim`, `wtype` and Omarchy. `YGG_SHOTS=<folder>` keeps
pictures.
