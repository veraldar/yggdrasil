# The onboarding walk

One command walks the owner's onboarding from a fresh server to a phone that uses the computer, on the files we
ship, with no hands. Spec: `artifacts/onboarding-simulator.md` rev 2 (root-coord-pwa). Driver: `sim/onboarding-walk.sh`.

    bash sim/onboarding-walk/images/build.sh                 # once: ow-server:12 (+ Caddy 2.11), ow-home:12, ow-phone:1
    sim/onboarding-walk.sh --release v1.1.2                  # a published release (real signatures)
    sim/onboarding-walk.sh --dist DIR --signers FILE         # a test-signed candidate (or --dist-key KEY)
    sim/onboarding-walk.sh --release v1.1.2 --keep           # keep the world; then:
    sim/onboarding-walk.sh --step 7                          #   re-check one step on it (seconds)
    sim/onboarding-walk.sh --replay                          # old releases / old router: each break check seen red

Needs docker, gh, zbarimg, Playwright 1.63 browsers (`~/.cache/ms-playwright`) and `~/Work/tree-next/branch/node_modules`
(`WALK_NODE_MODULES` to change). State, logs, screenshots and `result.json`: `~/.cache/onboarding-walk/run-*`.

## Files

| file | what |
|---|---|
| `../onboarding-walk.sh` | the world, the nine steps, the break checks, the self-timeout (9 min) |
| `phone.cjs` | the hands: Chromium (Pixel 7), Firefox (phone size), a second browser — real pages only |
| `result.py` | checks and steps → `result.json`; exit 0 only when every gating check is green |
| `known-gaps.txt` | reds that do not fail the walk. **Only the owner adds a line** (today: #7) |
| `qr-decode.py` | a terminal QR → zbarimg (copy of `sim/own-trunk/qr-decode.py`) |
| `model.py` | the scripted model (`root/mock/mock_upstream.py`, unchanged) served outside the computer |
| `images/` | the boxes: a systemd Debian 12 server, a clean Debian 12 computer with a recorded "screen", the phone |

## The world

Docker, prefix `ow-`. "The internet" is 203.0.113.0/24 (TEST-NET-3): the server must look public — Chromium drops a
remote ICE-TCP candidate on a private address below port 1024, 443 included. The server's private bridge (like
`ljoolqbr0`) is 172.31.247.0/24. The server copies the owner's ljoolq: sni-443 (the dist's file) on :443 with the
`ice_owner` line, Caddy with the `ljoolq-phase1.caddy` block and a Pebble certificate, the trunk in its own box installed
by `curl … trunk.sh | bash` with ljoolq-provision's arguments. The phone reaches the server's :443 and nothing else.

## Breaks and where they are checked

| # | check | red on |
|---|---|---|
| 1 | `8.app`: `/api/build` over the pinned channel is the app's | v1.1.0 (replay, `--hand-ice`) |
| 2 | `9.rerun`: a removed computer's re-run stops (non-zero, no banner, `--rejoin`) | v1.1.2 |
| 3 | `4.honest`, `4.agree`: with the root link held back ~3 s the installer's last word is true | v1.1.2 |
| 4 | `7.chromium`, `7.firefox`: the pinned channel through :443 | v1.1.2 (installer); sni-443 v1 (replay) |
| 5 | `9.link-replaced`, `9.link-expired`: a dead claim link says which and what to do | v1.1.2 |
| 6 | `7.firefox` | v1.1.1 (replay, `--hand-ice`) |
| 7 | `3.qr`, `5.qr`: a QR from the computer to the phone — **known gap** | every release |
| 9 | `6.obs9`: observe only | — |
| 10 | `8.turn.*`: a typed message is answered — found by the walk: root.sh:433 drops the model key | every v1 release |

`--hand-ice` (replays only) applies the 3 Dec hand edit of ljoolq after trunk.sh (`listen_ice`, `ice_owner_from`), so
the older breaks are seen behind a working line. A gating run never edits what the installers wrote.
