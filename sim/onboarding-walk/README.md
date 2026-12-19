# The onboarding walk

One command walks the owner's onboarding from a fresh server to a phone that uses the computer, on the files we
ship, with no hands. Spec: `artifacts/onboarding-simulator.md` rev 2 (root-coord-pwa). Driver: `sim/onboarding-walk.sh`.

    bash sim/onboarding-walk/images/build.sh                 # once: ow-server:12 (+ Caddy 2.11), ow-home:12, ow-phone:1
    sim/onboarding-walk.sh --release v1.1.2                  # a published release (real signatures)
    sim/onboarding-walk.sh --dist DIR --signers FILE         # a test-signed candidate (or --dist-key KEY)
    sim/onboarding-walk.sh --dist DIR --from v1.1.1          # upgrade mode: computer on v1.1.1 → A (phone-only) + B (--update)
    sim/onboarding-walk.sh --dist DIR --from v1.1.1 --upgrade-path update   # upgrade mode: only B (--update)
    sim/onboarding-walk.sh --release v1.1.2 --keep           # keep the world; then:
    sim/onboarding-walk.sh --step 7                          #   re-check one step on it (seconds)
    sim/onboarding-walk.sh --replay                          # old releases / old router: each break check seen red
    scripts/publish.sh 1.1.3 --dry-run                       # the gate: refuses a dist without a green walk-result.json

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
| `pty-run.py` | runs `root.sh --update` on a real pty (so `/dev/tty` key prompts work) and checks the key never echoes |
| `images/` | the boxes: a systemd Debian 12 server, a clean Debian 12 computer with a recorded "screen", the phone |

## The default walk: the rev 6 journey (since v1.1.7)

`sim/onboarding-walk.sh --dist DIR` walks `artifacts/onboarding-target-spec.md` rev 6 (`journey.sh` + `journey.cjs`);
`--legacy` keeps the phone-claim walk below (also used by `--from`, the replays and `--until`). Every check names where it
acts: `[trunk]` the server's terminal, `[pc-browser]` the home PC's browser (desktop Chromium), `[pc-terminal]` the home PC's
terminal (a pty), `[phone]` Chromium Pixel 7 and Firefox at phone size.

| step | checks | where |
|---|---|---|
| S1 trunk | `S1.install`, `S1.link` | trunk |
| S2 claim | `S2.claim` (TOTP computed = the phone's authenticator app, S2d) | pc-browser |
| S3 install line | `S3.line`, `S3.no-phone` (observe, D3) | pc-browser |
| S4 install + model | `S4.model` (provider list, key never shown, model; on a pty) | pc-terminal |
| S5 voice | hook `journey_voice_s5` (voice branch) | pc-terminal |
| S6 approve | `S6.opened` (the installer opens the PC's browser), `S6.approve` (one click), `S6.pair-qr` (D4) | pc-browser |
| S8 the phone joins | `S8.joined` (D4), `S8.d13` (scan at once; the app held starting until 20 s after link-up: never a bare 502) | phone |
| S7 honest status | `S7.honest`, `S7.agree` (#3), `S7.phone-words` (observe, D2) | pc-terminal |
| S9 the door | `S9.line.chromium`, `S9.line.firefox` (Firefox joins by /trunk → Pair a phone) | phone |
| S10 a typed message | `S10.app.*`, `S10.turn.*` | phone |
| S11 voice | hook `journey_voice_s11` (voice branch) | phone |
| S12 manage | `S12.trunk-nav` (phone), `S12.remove-device`, `S12.kill`, `S12.kill-after`, `S12.pair` (D7–D11) | phone, pc-browser |
| S13 leave and return | `S13.remove`, `S13.rerun` (#2), `S13.rejoin`, `S13.unclaim`, `S2y.replaced`, `S2x.expired` (#5) | pc-browser, pc-terminal |

Run it under the shared world lock (the voice build uses the same `ow-*` world):
`flock -w 2400 ~/.cache/onboarding-walk/world.lock env -u YGG_UPSTREAM_API_KEY -u YGG_UPSTREAM_BASE_URL sim/onboarding-walk.sh …`

## The world

Docker, prefix `ow-`. "The internet" is 203.0.113.0/24 (TEST-NET-3): the server must look public — Chromium drops a
remote ICE-TCP candidate on a private address below port 1024, 443 included. The server's private bridge (like
`ljoolqbr0`) is 172.31.247.0/24. The server copies the owner's ljoolq: sni-443 (the dist's file) on :443 with the
`ice_owner` line, Caddy with the `ljoolq-phase1.caddy` block and a Pebble certificate, the trunk in its own box installed
by `curl … trunk.sh | bash` with ljoolq-provision's arguments. The phone reaches the server's :443 and nothing else.

## The gate

A complete run with `--dist DIR` (all nine steps, no replay knob) writes `DIR/walk-result.json`. `scripts/publish.sh
VERSION` is the only way a v1.x release reaches GitHub: it refuses unless that result is green apart from the owner's
known gaps, its sha256s are exactly the dist's signed `SHA256SUMS`, the signature is the REAL key's and the tag is on
origin; then draft → download back and check → Latest → `releases/latest` redirects. Its refusals are proven by
`scripts/publish-test.sh REAL_DIST TEST_DIST` (dry-run only).

**The simulator is the second gate (transition: both are required).** In the simulator's checkout (veraldar/yggdrasil-simulator, at a
commit that is on its origin/main), `scripts/sim-gate.sh DIR` walks the same files: `scenarios/journey.sim` (journey rev 6, in the same world:
the dist's sni-443 → Caddy with a Pebble certificate → `trunk.sh --behind-proxy` with the default line on a box of its own) →
`DIR/sim-result.json`, and every other scenario → `DIR/sim-suite.json` (~45 min, under `~/.cache/sim/suite.lock`). publish.sh refuses unless both
exist and: the sha256s are exactly SHA256SUMS, the simulator was clean and GitHub has its commit on main, its copies of the walk's code
(`phone.cjs`, `journey.cjs`, `pty-run.py`, `model.py`, `qr-decode.py`, `voice-hello.wav`) equal this directory's at the release commit
("re-vendor the walk into the simulator" otherwise), every check of `walk-result.json` exists in the simulator's journey, the journey is green but for
the owner's known gaps, and every suite scenario is green or skipped (`# needs:`). A red scenario passes only if known-gaps.txt has a line
`sim:SCENARIO<TAB>why` — the owner's line, like a break number. Refusals are proven by publish-test.sh (17 cases, synthetic fixtures).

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
| 10 | `8.turn.*` (step 8): a typed message is answered — found by the walk: root.sh:433 unsets the model key before :618 writes brain.env | 1.1.0, 1.1.1, 1.1.2 (replays; on 1.1.0 the door itself is #1, the evidence line shows brain.env without a key) |
| 10b | `B.turn.*` (`--from v1.1.1`): after `root.sh --update` on a box with a base URL and no key, brain.env still has no key (root.sh:441 skips the model step) | 1.1.3 (`--from v1.1.1`) |

`--hand-ice` (replays only) applies the 3 Dec hand edit of ljoolq after trunk.sh (`listen_ice`, `ice_owner_from`), so
the older breaks are seen behind a working line. A gating run never edits what the installers wrote.
