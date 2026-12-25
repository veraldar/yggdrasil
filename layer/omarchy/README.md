# `yggdrasil.roots` — the Omarchy bar mark and panel

`plugin/` is the Omarchy shell plugin (spec sections 3 and 4). It reads one file, the layer's snapshot, and
opens links. It writes nothing and holds no credential.

## For the installer

Copy `plugin/` to `~/.config/omarchy/plugins/yggdrasil.roots/` (no symlinks) and put it on the bar. Settings in
its `shell.json` entry, both optional:

| Key | Meaning | Empty |
|---|---|---|
| `markPath` | the brand mark, an SVG; `currentColor` follows the bar | the word `ygg` |
| `snapshotPath` | the snapshot file | `$XDG_STATE_HOME/yggdrasil/layer/v1.json` |

Summon: `omarchy-shell shell toggle yggdrasil.roots`, or IPC target `yggdrasil.roots`
(`open`, `close`, `toggle`, `refresh`, `show`, `hide`).

## Tests

    omarchy plugin validate layer/omarchy/plugin
    node --test layer/omarchy/tests/model.test.mjs           # logic, on every fixture
    python3 -m pytest layer/omarchy/tests/test_panel.py      # the real plugin on a hidden desktop
    python3 layer/omarchy/tests/shots.py <dir> --mark <svg>  # pictures of every state

The last two start a headless sway with its own quickshell and scratch home (`tests/desk.py`); nothing shows on,
or talks to, the running desktop. They need `sway`, `grim`, `wtype`, `magick` and Omarchy's shell kit.
