# fix-ljoolq-ports: proof (2026-12-02, 22:02–22:37 CET)

Goal, in the owner's words (21:53): "the not allowed on the new vps is fixed (a reset with new claim must work)".
Sanitized: there are no tickets, passwords, TOTP secrets or cookies here. The test accounts were
`proof-<6 hex>@example.org` (password + TOTP) and are gone after the final unclaim. The secret dir was deleted.

## 1. Root cause (confirmed)

`root/install/root.sh` (v1.1.0 = ljoolq-obs, no diff under root/install):

- `APP_PORT=$(next_free 4182)` gives 4182 (root.sh:442 at 9a916c8f).
- `LIB_PORT=$((BRAIN_PORT + 1)); CCLIVE_PORT=$((BRAIN_PORT + 2))` gives 4181 and **4182** (root.sh:615). Neither value is written to root.conf.
- The bridge relays the trunk's door to `upstream = 127.0.0.1:$APP_PORT`.
- cc-live is python and binds first, so the app (node) cannot start. cc-live then answers every door request with `cc_live.py:733 _send(401, {"error": "not allowed"})`.
- A second bug: when 4182 is already taken, `next_free` puts both the brain and the app on 4184.

The bug was reproduced three ways:

- In the unit rig: the v1.1.0 root.sh gives `door :4182 → HTTP 401 {"error": "not allowed"}`.
- In the own-trunk e2e (h2b): `401 application/json {"error": "not allowed"}`.
- On the real VPS (§4, A1 and C1): the owner's install screen exactly ("app not answering yet", then "This computer is a root of your tree"), and the signed-in browser gets `GET / → 401 {"error": "not allowed"}`.

## 2. Fix (branch `fix-ljoolq-ports`, product commit 47e532a2 = tag v1.1.1)

- **Ports.** Each piece gets its own port: the brain, the app, the librarian, cc-live, and the bridge's block of five (+0…+4).
  - The planner takes ports in this order: ports given on the command line (two on one port is exit 64), then root.conf, then the first free port from the defaults (4180 brain, 4181 librarian, 4182 app, 4183 cc-live, 4190 bridge).
  - `LIB_PORT` and `CCLIVE_PORT` are now kept in root.conf.
  - brain.env, app.env and the run scripts all read the same plan.
- **Heal.** On a v1.1.0 root, a plain re-run or `--rejoin` keeps the app's port and moves cc-live and the librarian. It prints `ports: one per piece … (moved: librarian, cc-live)`, stops the old services, then starts everything again.
- **brain.env.** A changed managed line now counts as a change, so the brain restarts.
- **Health check.** It asks the app itself: `GET :APP_PORT/api/build` must return this install's BUILD_ID.
  - If anything else answers on the app's port, the installer exits 1. It names the HTTP answer and whoever holds the port, and prints no success banner.
  - If nothing answers within 60 s, it also exits 1.
- tree-next's installers don't have this bug. `join.sh` only pairs brain/peer on 4180/4181 and installs no app or cc-live. `install.sh` uses fixed, distinct ports and checks them with `check_port`.

## 3. Tests

| what | result |
|---|---|
| `sim/root-ports-unit.sh` (netns rig, real cc-live + librarian), new root.sh | 16 ok, 0 FAIL (fresh, heal by re-run, heal by --rejoin, 4180+4182 busy, foreign program on --app-port) |
| same, `ROOT_SH=` v1.1.0 root.sh | 4 ok, **12 FAIL**: door → cc-live 401; brain=app=4184 when 4182 busy; exit 0 despite foreign app port |
| `cd trunk && cargo test --release` | 174 passed, 0 failed |
| `OT_DIST=dist/1.1.1 OT_STAGES=a,j sim/own-trunk-e2e.sh` (the signed release, fake GitHub, Debian 12 box) | **31 PASS, 0 FAIL**, 8 SKIP (need a throwaway signing key; the dist is real-signed). New: h1w, h1x, h2b, h2p, h5w |
| `sim/trunk-v1-roots-e2e.py` (1.1.1 dist binaries) | 101 ok, GREEN 0 failures |

Door lines in the e2e (`log/checks.log`):

- h1w: `200 application/json {"id":"HK8ocXiDbsXR9WBMmY0hW",…,"auth":"trunk"}`, ports brain 4180, app 4182, librarian 4181, cc-live 4183, bridge 4190.
- h2b, the 1.1.0 layout: `401 application/json {"error": "not allowed"}`.
- h2p, after a plain re-run: `200 … "auth":"trunk"`, app stays on 4182 (4182 → 4182).
- h5w, after `--rejoin -y`: `200 … "auth":"trunk"`.

## 4. Release v1.1.1 and ljoolq

- `scripts/release.sh 1.1.1`: tag v1.1.1 → 47e532a2. The release has 11 assets, the same set as 1.1.0, with no macOS build (no v1.x release has had one):
  - bifrost-net-1.1.1-linux-x86_64, bifrost-net-root-1.1.1-linux-x86_64
  - install.sh, join.sh, root.sh, trunk.sh, sni-443.py
  - SHA256SUMS, SHA256SUMS.sig
  - Veraldar-Setup-1.1.1.exe, yggdrasil-1.1.1-linux-x86_64.tar.gz
- Published as a draft first, then I downloaded the draft and checked it:
  - `Good "yggdrasil-release" signature … SHA256:7/JzlofVt6Tm2PAm1Urdpi/y1JMwxpqc2UHkIBw9BO8`
  - `sha256sum -c`: all OK.
- Then un-drafted and marked latest (21:30:42Z). `releases/latest/download/SHA256SUMS` now names 1.1.1.
- ljoolq **before** the update:
  - binary sha256 `aec9586084f34016…` (1.1.0+obs.ce45e7f7), claimed:true, has_roots:true
  - backup `trunk-20261202T213115Z.db.enc`, snapshot `pre-1.1.1-20261202` (expires 12-09)
- Update: `trunk.sh --binary /tmp/bifrost-net-1.1.1-linux-x86_64 -y` exited 0: "trunk: https://ljoolq.veraldar.org answering", same pin `3E:96:…:93`.
- ljoolq **after** the update:
  - binary sha256 `4b4a3489e6f9f7c4…` = dist 1.1.1; /t/state unchanged
  - `GET /install/root.sh` → 200. It is the dist 1.1.1 root.sh with only the baked lines changed (`YGG_RELEASE=''`, `TRUNK_URL_BAKED='https://ljoolq.veraldar.org'`), so it resolves to latest = 1.1.1.
  - The previous trunk.sh is kept as `/root/ljoolq-install/trunk.sh.pre-1.1.1`.
- ap.veraldar.org `/` → 200 before, after the update, and at the end. No hub-* unit was touched.

## 5. Proof on the real VPS (status codes + first bytes; root ids from the trunk's own flow log)

Each install is the served `curl -fsSL https://ljoolq.veraldar.org/install/root.sh | bash -s -- …`, run as user `ana` in a throwaway `debian:12` container (12.15, glibc 2.36) on omarchy. The model is a mock.

| step | result |
|---|---|
| reset 1: `trunk-ctl unclaim --yes` | "the account <email> is gone, 1 computer(s) and 2 device(s) revoked"; /t/state claimed:false has_roots:false |
| `trunk-ctl claim-link` minted 22:31:56, consumed by headless Chromium 22:31:57 | /claim#t=… 200 → approve → email+password → TOTP → signed in; claimed:true |
| A1: box A, `--version v1.1.0` → approved (rt_UfX4c1hjUKZUJKVv) | installer: "brain → 200", "!! app not answering yet", "This computer is a root of your tree"; run-cclive `--port 4182` = APP_PORT |
| A1 door (signed-in browser) | `GET / → 401 application/json {"error": "not allowed"}`, `/api/build → 401 {"error": "not allowed"}` (**the owner's bug, reproduced**) |
| A2: box A, plain re-run (resolves to 1.1.1) | "ports: one per piece — brain :4180 · app :4182 · librarian :4183 · cc-live :4184 (moved: librarian, cc-live)", "app http://127.0.0.1:4182/api/build → 200, build HK8ocXiDbsXR9WBMmY0hW", rc 0 |
| A2 door | `GET / → 200 text/html <!DOCTYPE html><!--HK8ocXiDbsXR9WBMmY0hW-->…` title "Bifrost"; `/api/build → 200 {"id":"HK8ocXiDbsXR9WBMmY0hW","ttsVoice":"serena","auth":"trunk"}` |
| B: box B, fresh 1.1.1 install → approved (rt_CcJmjKcd3awkz7Di); A stopped | ports 4180/4182/4181/4183/4190; health app 200; door `GET / → 200 text/html`, `/api/build → 200 …"auth":"trunk"` |
| C1: box C, `--version v1.1.0` → approved (rt_FinfQJwNXm0Y4qhC) | door `401 {"error": "not allowed"}` (the owner's evening state) |
| reset 2: `unclaim --yes` | "3 computer(s) and 1 device(s) revoked"; box C's trunk-state: link revoked |
| claim 2: new mint 22:36:18, claimed 22:36:19 (second test account) | claimed:true |
| C2: box C, the owner's morning command `curl … | bash -s -- --rejoin -y` → approved (rt_mwIZW549ljndLAhd) | resolves to 1.1.1; "removed: root.key wg.key root.json pending.json / kept: bridge-dtls.json, data, model key"; "ports: … (moved: librarian, cc-live)"; app 4182/api/build → 200; rc 0 |
| C2 door | `GET / → 200 text/html <!DOCTYPE html><!--HK8ocXiDbsXR9WBMmY0hW-->…`; `/api/build → 200 {"id":"HK8ocXiDbsXR9WBMmY0hW",…,"auth":"trunk"}` |

The trunk's flow log (`obs/ap-events-2026-12-02.jsonl`, `door` lines from 9a916c8f) confirms which root served each request:

```
21:33:09Z rt_UfX4c1hjUKZUJKVv GET /          401 203
21:33:10Z rt_UfX4c1hjUKZUJKVv GET /api/build 401 203
21:33:48Z rt_UfX4c1hjUKZUJKVv GET /          200 5747
21:33:48Z rt_UfX4c1hjUKZUJKVv GET /api/build 200 298
21:34:20Z rt_CcJmjKcd3awkz7Di GET /          200 5747
21:34:20Z rt_CcJmjKcd3awkz7Di GET /api/build 200 298
21:36:07Z rt_FinfQJwNXm0Y4qhC GET /          401 203
21:36:07Z rt_FinfQJwNXm0Y4qhC GET /api/build 401 203
21:36:56Z rt_mwIZW549ljndLAhd GET /          200 5747
21:36:57Z rt_mwIZW549ljndLAhd GET /api/build 200 298
```

## 6. Final state of ljoolq (22:37 CET)

- `trunk-ctl unclaim --yes` (3rd): "1 computer(s) and 1 device(s) revoked".
- /t/state `{"claimed":false,"has_roots":false,"lockdown":false,"providers":[]}`. Every root is revoked, including the owner's `rt_x3dq6Knpe4WH4Hys` (revoked by reset 1, as asked). There are 0 devices and 0 accounts.
- `audit verify`: chain ok, 86 entries.
- The two links I minted were consumed by my own claims, so no claim link is live.
- `/claim` → 200 (waiting for a claim). Containers fixports-proof-a/b/c are removed.
- ap.veraldar.org → 200.

## Commands

```
sim/root-ports-unit.sh                                   # new: 0 failed
ROOT_SH=<v1.1.0 root.sh> sim/root-ports-unit.sh          # old: 12 failed
cd trunk && cargo test --release                         # 174/0
OT_DIST=dist/1.1.1 OT_STAGES=a,j sim/own-trunk-e2e.sh    # 31 PASS / 0 FAIL / 8 SKIP
python3 sim/trunk-v1-roots-e2e.py --bin-root … --bin-trunk …   # GREEN
scripts/release.sh 1.1.1 ; gh release create v1.1.1 --draft --verify-tag dist/1.1.1/* ; (verify) ; gh release edit v1.1.1 --draft=false --latest
proof/root-box.sh up|install|sh|down  ·  proof/vps-browser.cjs claim|approve|door  ·  proof/local-claim-test.py (dry run on a local trunk)
```
