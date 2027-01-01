# Security model & threat statement

yggdrasil is built around **per-device credentials and pinned cryptographic keys**, not shared network membership. When you run your own trunk on a rented VPS, your home computer never opens an inbound internet port—it dials out to the VPS, and your phone and extra computers authenticate directly against keys and hashes held at home.

## Trust boundaries & what the VPS can and cannot see

| Component | Holds | Network exposure |
|---|---|---|
| **Home hub** (`yggdrasil`, `bifrost`, `trunk`) | LLM API keys, sessions, files, `devices.json`, `roots.json`, `hub-wg.key`, `bridge-dtls.json` | Dials out to VPS (`wss://<trunk>/ap`); `yggdrasil` binds `127.0.0.1:4100` (unauthenticated); in trunk mode `bifrost-app` binds `127.0.0.1` |
| **Rented VPS** (`trunk trunk`, v1) | Own TLS key and cert; the key that signs access tokens and the list of roots; accounts (password hashes, second factors), devices, roles | Public TCP 443 (and port 80 for Let's Encrypt ACME); forwards bytes, holds no model keys, sessions or files. What it signs is not enough at a home that keeps its own list (below) |
| **Rented VPS** (`trunk ap`, v0.9) | Own TLS key (`key.pem`), TLS cert, `bridge_token_sha256` | The same ports; forwards bytes, holds no user/model secrets |
| **Joined root** (`yggdrasil`, `trunk wg`) | Own `wg.key`, `root_secret`, 6 h link tokens, upstream LLM key | Dials out to `wss://<trunk>/rootlink`; brain binds loopback only |
| **Phone / browser** (`branch/`) | `bifrost_device` + `bifrost_refresh` cookies, `localStorage` bridge pin (`fp`) | Talks to `https://<trunk>` and WebRTC ICE-TCP `<vps>:443` |

### What the VPS cannot see (after pairing, with pinned channel active)
- **App data (`/api/*` except `/api/pair/*`, and `/rtc` LiveKit signaling):** Once paired, the phone's service worker and `branch/lib/pinned.ts` open a WebRTC data channel (`tun`) directly to the bridge at home. The phone verifies the bridge's DTLS fingerprint against the QR-pinned fingerprint **before** `RTCPeerConnection.setRemoteDescription`; a mismatch aborts before any app byte is sent (`"box key mismatch — nothing sent"`). The VPS relays encrypted WebRTC packets it cannot decrypt. **Not covered:** a page on which the channel has never opened sends this data over the trunk's TLS until it does, and the VPS can read it; the screen says so (`"via the trunk's TLS"`). A VPS that blocks the channel can therefore keep a page in that state. A channel that was up and dropped sends nothing until it is back.
- **Voice media:** Audio rides ICE over TCP on port 443 (`livekit-ice`) to LiveKit at home using end-to-end DTLS-SRTP between phone and home LiveKit. The VPS forwards STUN/DTLS/SRTP bytes without keys.
- **Root-to-root brain traffic:** Brain calls between roots ride WireGuard (`trunk wg`, `boringtun` Noise_IKpsk2 + `smoltcp` userspace TCP) inside binary WebSocket relay frames. Neither the VPS nor the hub's bridge holds root WireGuard private keys.
- **Secrets and files at rest:** Model API keys, sessions, project files, and credential registries stay at home.

### What one root may ask of another

Every root's brain checks each call from another root itself, against rules the owner sets from the phone (`root/src/perms.rs`: looking, adding, changing and deleting, for artifacts and sessions). The tunnels carry the calls; they decide nothing.

- **Defaults.** Another root looks and adds, and changes only its own work; the home root may change everything there is but delete artifacts; deleting artifacts is off for everybody, the phone included, until the owner turns it on. A call that no rule names (prompts, roles, engines, providers, restarts) is home's and the owner's alone.
- **Incognito** closes a root to every other root, home's agents, search and librarian included. The owner's phone still reaches it, and work it was already given still reports.
- **No go-between.** Serving one root, a brain asks no third root anything and hands out nothing of a third root's words: not their lists, and not the copies of their files it knows it holds (`root/src/artifact_owners.rs`; a copy made since it last read that root's list is not known yet).
- **The brain says who wrote a message, never the message itself** (`root/src/sender.rs`): another root by the tunnel it came in, a local session by this brain's own list. An approval of yours relayed by another root is refused; you give it on this root.
- **Which root is home:** a joined root trusts `local` (the v0.9 hub tunnel), `YGG_HOME_ROOT`, or else the first root that said `is_home` in its `GET /root`, kept in `<data>/home-root`; it lets that one go only when it says itself it is not home, or leaves the tree (`root/src/peers.rs`, `learn_home`). The trunk's signed directory goes before all of these claims: its first enrolled root with an app is home (`home` in the node's `/_wg/_roots`, `trunk/src/wg.rs`), unless that root says itself that it is not. A joined root whose node is older than that has only the claims: with no `YGG_HOME_ROOT`, another root that claims it before the real home ever answers is believed, and when two claim it before either was kept, neither is taken: every call of the real home is refused, the phone's included.

#### A joined root that took the wrong home, or none

On that root's computer, write home's root id (the `id` in the list at its `YGG_PEERS_FROM`, not the name the phone shows) into `<data>/home-root`, then restart that brain. `<data>` is `YGG_DATA_DIR` in its `brain.env`. A `YGG_HOME_ROOT` line there does the same and wins over the file.

#### A program on the home computer, through the app

The brain takes a program on its own computer for an agent. The app does not: the private-network app asks nobody who they are, and the signed-in app lets a loopback call without a cookie through as this computer's console. Both then call the brain as your phone. So such a program **counts as your phone**: it reads what an incognito root shows the phone alone. On the private-network app it can also change permissions and files; the signed-in app refuses those two without a signed-in device.

#### Recovering the phone when home is rolled back

A home root from before these rules does not mark the owner's calls, so to a joined root that is **incognito** the phone looks like home's agents and is shut out. On that root's computer, set `"incognito": false` in `<data>/permissions.json` (`<data>` is `YGG_DATA_DIR` in its `brain.env`); the brain reads the file at every call, so no restart. Bringing home forward again also restores the phone, with incognito still on.

### Who says yes to a new device or root

A v1 trunk signs the devices' access tokens and the list of roots, on a rented server. Home can keep its own list beside it, so that a token or a directory the server signs is not enough by itself (`trunk home-list on`, then a restart of the bridge; the file is `home-list.json` beside its `state_file`; `trunk/src/v1/home.rs`).

**It is off, and switching it on is not advised yet.** A review on 2027-01-01 found that a server somebody took over can still get a lasting way in once you open the app through it. What the list does stop is a server that only signs itself a token while you stay away.

- **A device** has a P-256 key its browser made and cannot export. Home's bridge, the one way in from outside, lets a device through to `/api`, `/layer`, voice and the pinned channel's `/offer` only when it is on the list and has proved that key in the last 15 minutes. That proof is asked when a channel opens, not again while it lives. The trunk's own checks stay as they are, in front of this one.
- **A root** that is not on the list, or that comes back with another WireGuard key, is no peer of home's node, whatever the directory says.
- **A yes** (and a removal) is signed with the key of an admin device already on the list; which device is an admin is the trunk's word. At the computer itself: `trunk home-list`, then `trunk home-list yes <code>`; this is also the way back in when every phone is lost.
- **At the start** the list takes over the roots of the directory it holds and the devices that passed its gate in the last 14 days (as long as its meter keeps its lines); each of these brings its key at its next visit, within 14 days. A list with no device takes the first one that comes. Until a device has brought its key, the trunk's word is enough for it. So a server that was taken over by that day, or while a device has not brought its key, is not found out by this.

What it does not stop: the trunk still delivers the app's pages and the new device's waiting page, and carries the 15-minute pass. So a server that was taken over can use your device's key while the app is open, show you a number of its own, and that way get a device or a root of its own onto the list, for good. It can also keep a channel open that it opened with your pass. Joined roots that are opened directly keep no list yet and still take the trunk's word.

### What the VPS can see
- **The web app shell:** HTML, JS, CSS, and the service worker are served through the VPS's TLS endpoint.
- **Initial pairing and signaling:** `/pair`, `/api/pair/*` claims, and WebRTC `POST /offer` signaling pass through the VPS's TLS termination (though the QR's `#v=1&code=…&fp=…` fragment stays client-side and is stripped from browser history before claiming).
- **Connection metadata:** Source IP addresses, timestamps, connection volumes, and root-link control ops (`root-link`, `ping`, `pong`).
- **First-contact fallback:** If a network blocks WebRTC on initial page load before the pinned channel comes up, traffic falls back to the trunk's TLS (`via the trunk's TLS`), which the VPS terminates. Once a page has pinned, losing the channel enters `reconnecting` (returning `503` instead of falling back to TLS).

## Pairing & the QR pin

1. **Admin-only minting:** Pairing codes can only be minted from the home console (`127.0.0.1`, behind `branch/server.mjs`), via `install.sh pair` / `pair.sh`, or using `BIFROST_ADMIN_TOKEN`. A paired phone can view devices, revoke devices, or trigger the kill-switch, but cannot mint a new device.
2. **Fragment-carried secret:** The QR URL puts the one-time pairing code (`bfnp-…`) and the bridge's persistent DTLS certificate SHA-256 fingerprint (`fp`) in the URL fragment (`#v=1&code=…&fp=…`), so they do not appear in HTTP request paths or server logs. `/pair` strips the fragment via `history.replaceState` before calling `/api/pair/claim`.
3. **Trust on first scan:** `bfnp-` codes expire in 5 minutes and are single-use (`410 used` on replay). Re-pairing from a browser holding a previous `bifrost_refresh` cookie automatically retires the prior device entry.

## Revoking a phone & the kill-switch

- **Revoke one device:** Run `./install.sh pair --revoke <name-or-id>` on the home machine, or click **revoke** in `/devices` from any paired phone or the home console.
  - `devices.json` is re-read without caching on every `/api/*` request (`branch/middleware.ts`), every 500 ms by `trunk` bridge, and every 1 s by `bifrost-wg`.
  - The device's next HTTP request fails with `401`; its WebRTC data channel receives `{"op":"severed"}` and closes within ~1 s; its LiveKit voice participant is removed within ~1 s; and WireGuard tunnels to any roots that device approved are cut within ~1–2 s (the hub node pushes an empty directory update and drops the peer).
- **Kill-switch ("sever all bridges"):** Run `./install.sh pair --kill` or click **sever all bridges** in `/devices` (`POST /api/pair/kill`). Every device is marked revoked, every unused pairing code is deleted, `killEpoch` increments, and all live phone channels, voice rooms, and joined root tunnels are dropped. Recovery requires scanning a new QR code at home.

## WireGuard keys approved on the phone

When a new machine runs `join.sh`:
1. It generates its WireGuard keypair locally (`wg.key`, mode `600`; private key never leaves that machine) and sends `wg_pub` in `POST /api/roots/join`.
2. It displays a QR code, an 8-character comparison code (`XXXX-XXXX`), and the 48-bit key fingerprint (`xxxx-xxxx-xxxx`).
3. Opening that QR on an already-paired phone (`/join`) displays the machine metadata, comparison code, and key fingerprint. Tapping **Add to my tree** pins `wg_pub` and its assigned tunnel IP in `roots.json` on the home hub and adds that root to the approving device's `roots` allowlist in `devices.json`.
4. The bridge stamps every relayed frame with the authenticated link it arrived on; the hub node drops any datagram whose WireGuard key arrives on a different link (`wrong_link`), preventing key-copy spoofing across links.

## Tokens & where they live

All stored tokens in `devices.json` and `roots.json` are **SHA-256 hashes only** (128–256 bit CSPRNG values compared with `timingSafeEqual`); raw tokens leave the server once on mint/refresh.

| Location | Mode | Contents |
|---|---|---|
| `~/.local/state/bifrost/devices.json` | `600` | SHA-256 hashes of `bfnp-` pairing codes (5 min, 1-use), `bfnd-` access tokens (15 min, bound to network region), and `bfnr-` refresh tokens (30 d, rotated on every refresh with >30 s reuse theft revocation), plus `killEpoch` and per-device `roots` allowlists |
| Phone browser cookies (`HttpOnly; SameSite=Strict`) | — | `bifrost_device` (`bfnd-`) and path-scoped `/api/pair` `bifrost_refresh` (`bfnr-`); `localStorage` holds the pinned bridge DTLS fingerprint (`bifrost.pin`) and JS access token copy for WebRTC auth |
| `~/.local/state/bifrost/roots.json` | `600` | Joined root metadata, `sha256(root_secret)`, approving device ID (`dev`), pinned `wg_pub`, tunnel IP |
| `~/.local/state/bifrost/bridge-dtls.json` & `hub-wg.key` | `600` | Home bridge DTLS identity keypair and hub WireGuard private key |
| `~/.config/yggdrasil/yggdrasil.env` | `600` | LLM upstream URL, `YGG_UPSTREAM_API_KEY`, `YGG_PEER_TOKEN` |
| `~/.config/bifrost/{bifrost,app,agent,voice}.env`, `bridge.toml`, `livekit.yaml` | `600` | `BIFROST_ADMIN_TOKEN`, `BIFROST_TRUNK` (AP token + pin), `BIFROST_ROOTLINK_SECRET`, LiveKit API key/secret |
| `~/.config/yggdrasil/door-token` (or `YGG_DOOR_TOKEN` / `YGG_DOOR_TOKEN_FILE`) | `600` | The door's secret: the brain counts a send key, a voice mark or `meta.person` as the owner's only on a loopback call that carries it (`x-ygg-door`). The app proxy and the voice agent send it; a script, a timer or a session's own `curl` does not, and its post is stored as a local script's (`root/src/door.rs`) |
| Joined root `~/.local/share/yggdrasil-root/` | dir `700` | `wg.key`, `link-tokens` (20 single-use 6 h tokens), `brain.env` (`600`), `root.json` (`root_secret`, `hub_name`) |
| VPS `/etc/yggdrasil-trunk/key.pem` & `ap.toml` | `600` / `644` | VPS TLS private key (`root`-owned, copied into private systemd tmpfs `/run`) and `bridge_token_sha256` (no raw hub token on the VPS) |

## Releases & the release key

- **Who holds the release key:** the maintainer; see `RELEASE-KEY.pub` (and `allowed_signers`) in the repository. Every installer (`install.sh`, `join.sh`, `trunk.sh`, `rootjoin.py`) embeds that public key and refuses a release whose `SHA256SUMS` it did not sign, then checks every file against that list. Test releases are signed with throwaway keys and are trusted only by scripts marked as test releases.
- **Sessions and the key:** the brain's file tools and `bash`, and the Claude Code sessions it starts, refuse `~/.config/yggdrasil-release` (`root/src/secrets.rs`, `root/src/killguard.rs`); `scripts/release.sh` reads the key by itself. That stops a session that opens the folder, not a program written to get around it, and Codex, OpenCode and Antigravity sessions have no such rule: they run as the same user. Only a passphrase on the key (`ssh-keygen -p`; `release.sh` then signs through ssh-agent) closes that.
- **Revocation:** there is no automatic revocation yet. If the release key leaked, a new key means new installers: everything signed by the old key must be treated as suspect, and the scripts already installed (the trunk's weekly `--update`, a saved `install.sh`) keep trusting the old key until they are replaced by hand.
- **The first download:** the first `install.sh` / `join.sh` / `trunk.sh` you fetch is only as trustworthy as HTTPS to GitHub; check it by hand against `allowed_signers` (`docs/own-trunk.md`) if that matters to you.

## Honest limits

- **An untrusted or compromised VPS can serve malicious frontend code:** Because the VPS hosts the web origin (`https://<trunk>`), a malicious operator could alter the HTML/JS sent to your phone before requests reach the pinned WebRTC channel. Always run your own VPS under your own account, never someone else's.
- **Pairing and `/offer` traverse VPS TLS:** The initial pairing code claim and WebRTC SDP exchange pass through the VPS; first-contact WebRTC failure falls back to trunk TLS (never after pinning succeeds in that session).
- **Direct `/branch` phone turns:** Turns sent from the phone directly naming a joined root via `/branch` (`root.job`) ride the root-link as frames readable by the hub bridge, unlike root-to-root brain traffic which rides WireGuard.
- **Root-link token replay after bridge restart & active links on revoke:** Spent single-use link tokens are tracked in bridge memory (`trunk/src/rootlink.rs`). Restarting the home bridge allows an already-spent link token to be replayed within its 6-hour lifetime. Revoking an approving device blocks new root dials and cuts the root's WireGuard tunnel in ~1–2 s, though an already-open WebSocket root-link stays connected until dropped.
- **No individual root revocation UI or expiring `root_secret` yet:** Removing a single root without revoking its approving phone requires removing it or setting `"revoked": true` in `roots.json` (`docs/spec-join.md`).
- **Root-link mint secret in process args:** `trunk rootlink mint --secret` briefly passes the secret in argv when minting tokens on the hub (visible in `/proc/<pid>/cmdline` on multi-user hosts unless `/proc` uses `hidepid=2`).
- **Running Next.js without `branch/server.mjs`:** In `BIFROST_AUTH=devices` mode, plain `next start` lacks the trusted `x-bifrost-peer` header stamped by `server.mjs` (or `BIFROST_TRUST_PROXY=1` behind a trusted proxy), collapsing client regions. `install.sh` always serves via `server.mjs`.
- **Legacy `BIFROST_AUTH=tailnet` mode:** Setting `BIFROST_AUTH=tailnet` disables `/api/*` device authentication and relies entirely on Tailscale isolation. Do not expose `tailnet` mode outside a private tailnet.
- **The door's secret is a file, not a boundary:** a process running as your user can read `~/.config/yggdrasil/door-token` and speak as the owner's door on purpose. The mark stops the accidental and casual forgery (a script posting `meta.key`); it does not stop a deliberate same-user attacker. Closing loopback with a per-call credential for every route is a larger change.
- **Shell access on the home hub:** `yggdrasil` (and harnesses like Claude Code and Antigravity) executes commands as your user on the home machine. Keep `YGG_LISTEN` on `127.0.0.1`.

## Reporting a vulnerability

If you find a security issue, please email **security@veraldar.org** with the affected component (`root/`, `trunk/`, `branch/`, or installers), steps to reproduce, and impact. Please do not disclose exploitable details publicly until a fix is available.
