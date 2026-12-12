# Changelog

For releases before v0.8.0 (`v0.1.0`–`v0.7.0`), see the git tag history.

## Unreleased (v1.0.0)

The v1 trunk: an account on the trunk (claim, sign-in, devices, roots by enrollment), proto 2 on /t/root,
per-root credentials, installers `trunk.sh` v1 + `/install/root.sh` + `root.exe`.

Adds the end-design trunk, voice fixes, two-way terminal sessions, and `claude` / `agy` agents on top of `v0.8.1`.

### End-design trunk (`trunk/`, `branch/`, `root/install/`, `sim/`)
- **WebRTC `root` ↔ `branch` over TCP 443:** After QR pairing, `/api/*` app traffic (outside `/api/pair/*`) and `/rtc` LiveKit signaling ride a DTLS-pinned WebRTC data channel (`tun`) straight to the home bridge; voice media rides ICE over TCP on port 443 (`livekit-ice`) with end-to-end DTLS-SRTP and spoken TTS audio streamed over the voice room.
- **Pin persistence across restarts & MITM fail-closed:** A pinned session that loses its channel enters `reconnecting` instead of falling back to the VPS's TLS; DTLS fingerprint mismatches abort before any app byte is sent.
- **WireGuard `root` ↔ `root` (`bifrost-net wg`):** Brain-to-brain calls between roots run inside a userspace WireGuard tunnel (`boringtun` + `smoltcp`, no TUN device or root privileges) whose public keys are pinned when approved on the phone.
- **Lightweight root build (`--no-default-features`):** Joined roots can build `bifrost-net` without `str0m`/`libopus`/`cmake` (`cargo build --release --no-default-features`).
- **Live directory & ~1 s revocation:** The hub's WireGuard node pushes directory updates into active root tunnels and drops revoked devices/roots in about a second; `install.sh --trunk` and `join.sh` wire `bifrost-wg` / `yggdrasil-root-wg` automatically.
- **VPS port 443 sharing kit (`trunk/deploy/vps-443/`) & end-to-end sims:** Added `sni-443.py` config templates for sharing port 443 with an existing site plus ICE-TCP, verified by `sim/trunk-e2e.sh` and `sim/trunk-rtc-e2e.sh`.
- **Binary renamed `bifrost-net` → `trunk`:** Renamed the `trunk/` crate, binary, release assets (`trunk[-root]-<ver>-linux-<arch>`), installer paths, and env vars (`TRUNK_BIN`, `TRUNK_WG_PUB_FILE`) to `trunk`; systemd unit filenames (`bifrost-bridge.service`, `bifrost-wg.service`, `hub-bridge`, `hub-wg`) stay unchanged.

### Signed releases and installers (`scripts/release.sh`, `root/install/`, `trunk/install/`, `RELEASE-KEY.pub`)
- **Signed releases:** `scripts/release.sh VERSION` builds everything prebuilt (binaries on Debian 11: glibc 2.31+, the app, its own Node 24, `livekit-server`) into `yggdrasil-VERSION-linux-x86_64.tar.gz` plus the standalone `install.sh` / `join.sh` / `trunk.sh`, and signs `SHA256SUMS` with the release key (`ssh-keygen -Y sign -n yggdrasil-release`). The public half is `RELEASE-KEY.pub` / `allowed_signers`; every installer embeds it and refuses an unsigned, re-signed or changed release, and a downloaded script that is not the one the release signed. Check a download by hand: `ssh-keygen -Y verify -f allowed_signers -I release@yggdrasil -n yggdrasil-release -s SHA256SUMS.sig < SHA256SUMS && sha256sum --ignore-missing -c SHA256SUMS`. Test releases are signed with a throwaway key only (marked `YGG_RELEASE_TEST=1`); the release key refuses `--dirty` builds and `-tag` versions.
- **Nothing to build at home:** `bash install.sh` / `bash join.sh` fetch the signed archive and install prebuilt — no git, cargo, npm or system Node; they check glibc, libopus, Python venv and free disk before downloading anything. `--from-source` (a checkout) is for developers.
- **Secrets are pasted, never typed into a command:** `install.sh --trunk` asks for the connect line (not shown) and the first run asks for the model key (not shown); `trunk.sh` prints the line with "paste it when asked", never a ready-made command.
- **`--update` / `--uninstall` everywhere:** `install.sh --update` and `trunk.sh --update` install only a newer signed release (a pre-release counts as older than its release); `--uninstall` on home, joined root and VPS lists what goes and asks first. `install.sh` turns on lingering so the services survive logout.
- **A safer VPS by default:** `trunk.sh` turns ufw on (ssh, 443, 80 for Let's Encrypt), enables unattended security updates and a weekly signed update that rolls back to the previous trunk when the new one does not answer; `--no-firewall`, `--no-auto-updates` opt out.

### Voice fixes & simulation (`branch/voice/`, `branch/`, `sim/voice/`)
- **Barge-in & echo handling:** Filtered TTS playback echo while preserving user speech that starts over playback and finishes after; tuned Silero VAD activation (`0.35`) for softer voices.
- **Hands-free & TTS reliability:** `MAIN` inbox reports are read aloud in hands-free mode, TTS language is pinned to the session rather than guessed from short replies, paused browser TTS playback recovers cleanly, and spoken session names match existing names safely without extra upstream calls before dispatch.
- **What MAIN says out loud:** a stray `(quiet)` marker beside a real answer is dropped (it was read aloud as "Quiet"); in a voice turn, a word that makes no sense where it stands is taken as misheard (`delight a note` → delete) and MAIN says which word it understood.
- **Voice persona simulation (`sim/voice/`):** Automated multi-turn voice test suite (`suite.py`, `vsim.py`) measuring WER, barge-in cut latency, echo bleed, and first-audio timing.

### Terminal sessions both ways (`root/cc-live/`, `branch/app/cc/[id]/`)
- **Live view & continuation across harnesses:** Browse and stream active or recent Claude Code, Antigravity (`agy`), and `opencode` terminal sessions from the phone with single-writer safety: watch-only when open in a plain terminal, interactive typing and prompt answers when running inside `tmux` or Claude Code background mode, or continued through `yggdrasil` when not open elsewhere.
- **One writer, no gap:** the live helper tells the brain the moment a conversation opens in a terminal, so a message sent from the phone right then is refused instead of run twice.
- **Continue in a new session:** a terminal session's page has the same header and footer as any session, with a copy icon on the right to continue it in a new bifrost session.

### The phone app (`branch/`)
- **Every session row carries a three-letter tag** (`[MAI]` for MAIN, `[CLA]` `[AGY]` `[OPE]` for a terminal's conversation, else the agent's) and **the list is ordered by the newest message**.
- **One terminal key on the session list** opens every terminal session (Claude Code, Antigravity, opencode) in one place.
- **Type while it works:** a message typed while a session is busy waits its turn (`queued`) and is delivered when the turn ends.
- **Notifications per session:** off by default, on for MAIN; each session's settings has the switch, and both the push and the in-app notification follow it.

### `claude` and `agy` agents (`root/`, `branch/`)
- **Built-in `claude` and `agy` agents:** Replaced `agi` with built-in `claude` (Claude Code) and `agy` (Antigravity) agents in `yggdrasil` and the app's agent picker/editor.
- **Cross-root reporting fix:** Sessions started by another root now report back to the root that dispatched them.

---

## v0.8.1 (2026-11-14)

- **Your own trunk (`docs/own-trunk.md`):** Added `trunk/install/trunk.sh` for Debian/Ubuntu VPS setup (Let's Encrypt with pinned SPKI key, systemd unit, `--behind-proxy` + `sni-443.py` sharing on port 443, `--rotate-token`), `install.sh --trunk` at home, and `install.sh pair` (`--list`, `--revoke`, `--kill`) for terminal QR pairing; fixed `install.sh` app/voice unit paths after the `branch/` rename; added Docker simulation `sim/own-trunk-e2e.sh`.
- **Continue terminal Claude Code sessions:** Added `GET /harness/claude/sessions` and fork-based continuation from the phone (`claude -p --resume <id> --fork-session --permission-mode auto`) so terminal transcripts stay untouched and permission guards stay active.
- **Antigravity CLI (`agy`) harness:** Replaced Gemini CLI with `agy` as Google's harness, with live model discovery via `agy models` (refreshed every 10 minutes) and fallback floor models.
- **Pairing & UI fixes:** QR pairing now lands cleanly on the tree door for first-time devices or the session list for returning phones; voice over the trunk reports unavailable as a calm state rather than an error; artifact and Claude Code session lists show timestamps for earlier days.

---

## v0.8.0 (2026-11-13) — The tree (`root` · `trunk` · `branch`)

- **Repository reshaped around the tree:** Organized into `root/` (`yggdrasil` brain, `root-coord` session coordinator + `librarian` extension), `trunk/` (`bifrost-net`), `branch/` (PWA + `branch/voice/`), and `sim/`.
- **Device-token pairing & merged `bifrost-net`:** Added `BIFROST_AUTH=devices` (QR pairing with DTLS pinning, short-lived region-bound access tokens, rotating refresh tokens with theft detection, `/devices` revocation, and kill-switch) alongside the access point (`bifrost-net ap`) and root-link switchboard.
- **Multi-machine join by QR (`join.sh` & Windows installer):** Join Linux, macOS, and Windows (WSL2 / `win/Veraldar-Setup.exe`) roots via phone approval at `/join`; the hub brain discovers linked roots automatically via `/_roots` (`YGG_PEERS_FROM`), and joined roots report back using the hub's root name.
- **End-to-end simulations:** Added `sim/trunk-full-e2e.sh` (namespace-isolated phone → AP → hub → joined root) and `sim/tree-e2e.py`.
