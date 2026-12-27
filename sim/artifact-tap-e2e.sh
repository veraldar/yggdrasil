#!/usr/bin/env bash
# artifact-tap-e2e.sh — a chat artifact link tapped on the phone, through the TRUNK's edge (owner
# 12-02 18:17: the tap opened a page reading {"error":"device token required","reauth":"pair",
# "why":"missing"}). The whole path in a private network namespace (unshare -rn: loopback + a
# dummy "LAN" 192.168.77.2/24 — no host port, no live service is touched):
#
#   phone (Playwright Chromium, Pixel 7) ──https──▶ the trunk ap  (LAN:$AP, its own TLS cert)
#                                                    ▲ dial-OUT wss (pinned, token)
#                                     bridge (home) ─┘ → the edge gate (trunk/src/ap.rs) → the app
#   the app: node server.mjs, BIFROST_AUTH=devices, BIFROST_TRUST_PROXY=1 on 127.0.0.1 — how hub-app
#            runs behind ap.veraldar.org; brain: yggdrasil on root/mock/mock_upstream.py
#
#   sim/artifact-tap-e2e.sh [spec...]     default: e2e/artifact-tap.spec.ts
#   AT_CONFIG=playwright.config.ts AT_ARTIFACTS=$PWD/artifacts sim/artifact-tap-e2e.sh e2e/artifacts.spec.ts …
#       the general suite's artifact specs on the same box (PW_BASE_URL = the console on loopback,
#       E2E_ARTIFACTS_DIR / E2E_OC_URL = the rig's): every session they seed runs on the mock — the
#       rig pins the build role to the root (agents.json), as only MAIN would otherwise.
#
# Env: TRUNK_BIN (default trunk/target/release/trunk), YGG_BIN (default root/target/release/yggdrasil),
# APP_DIR (a built app; default this tree's branch/), AT_STATE (state + logs; default a fresh dir under
# ~/.cache — /tmp is a small tmpfs), AT_ARTIFACTS (the app's artifacts folder; default $AT_STATE/artifacts),
# AT_CONFIG (playwright config; default playwright.artifact-tap.config.ts). Exit = playwright's.
set -euo pipefail
[ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$(readlink -f "$0")")/../scripts/heavy.sh" -n "${0##*/}" bash "$0" "$@" # alone, in a memory limit
ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "${AT_NETNS:-}" ]; then
  exec unshare -rn env AT_NETNS=1 "$0" "$@"
fi

BIN=${TRUNK_BIN:-$ROOT/trunk/target/release/trunk}
YGG_BIN=${YGG_BIN:-$ROOT/root/target/release/yggdrasil}
APP_DIR=${APP_DIR:-$ROOT/branch}
B=$ROOT/branch
[ -x "$BIN" ] || { echo "build the trunk first: (cd trunk && cargo build --release), or set TRUNK_BIN"; exit 2; }
[ -x "$YGG_BIN" ] || { echo "build the brain first: (cd root && cargo build --release), or set YGG_BIN"; exit 2; }
[ -f "$APP_DIR/.next/BUILD_ID" ] || { echo "build the app first: (cd branch && npm run build), or set APP_DIR"; exit 2; }

ip link set lo up
ip link add d0 type dummy
ip addr add 192.168.77.2/24 dev d0
ip link set d0 up
LAN=192.168.77.2
APP=18395 YGG=18396 MOCK=18397 BR=18398 MEDIA=18399 AP=18393
STATE=${AT_STATE:-$(mktemp -d "$HOME/.cache/artifact-tap.XXXXXX")}
mkdir -p "$STATE"/{ygg,proj,artifacts,ap} && chmod 700 "$STATE"
rm -f "$STATE"/devices.json*
ART=${AT_ARTIFACTS:-$STATE/artifacts}
mkdir -p "$ART"
# seeded sessions answer from the mock: build (the role a plain session gets) runs on the root here
echo '{"agent":{"build":{"harness":"root","model":"mock"}}}' >"$STATE/agents.json"
ADMIN="admin-$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"

pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT

python3 "$ROOT/root/mock/mock_upstream.py" "$MOCK" >"$STATE/mock.log" 2>&1 &
pids+=($!)
env -i PATH="$PATH" HOME="$STATE" YGG_UPSTREAM_BASE_URL="http://127.0.0.1:$MOCK/v1" \
  YGG_UPSTREAM_MODEL=mock YGG_UPSTREAM_API_KEY=mock-key YGG_CATALOG="$ROOT/root/fixtures/catalog.json" \
  YGG_PROVIDERS="$STATE/none.json" YGG_DATA_DIR="$STATE/ygg" YGG_PROJECT_DIR="$STATE/proj" \
  YGG_ARTIFACTS_DIR="$STATE/artifacts" YGG_LISTEN="127.0.0.1:$YGG" YGG_ROOT_NAME=home \
  YGG_PROFILES="$STATE/agents.json" \
  "$YGG_BIN" >"$STATE/ygg.log" 2>&1 &
pids+=($!)

# the ap = the public door (ap.veraldar.org's role): TLS on the LAN address, the bridge dials it
KEY=$("$BIN" keygen | sed -n 's/^private_key = "\(.*\)"/\1/p')
APLINE=$("$BIN" ap-token 2>/dev/null)
APRAW=$(sed -n 's/^token = "\(.*\)".*/\1/p' <<<"$APLINE")
APSHA=$(sed -n 's/^bridge_token_sha256 = "\(.*\)".*/\1/p' <<<"$APLINE")
"$BIN" ap-cert "$STATE/ap" "$LAN" >/dev/null 2>&1
APPIN=$("$BIN" ap-pin "$STATE/ap/cert.pem" 2>/dev/null | sed -n 's/^pin = "\(.*\)"/\1/p')
[ -f "$STATE/ap/cert.pem" ] && [ -n "$APRAW" ] && [ -n "$APSHA" ] && [ -n "$APPIN" ] || {
  echo "cannot build the ap (ap-token / ap-cert / ap-pin failed)"; exit 2; }
cat >"$STATE/ap/ap.toml" <<TOML
[ap]
listen = "$LAN:$AP"
cert_path = "$STATE/ap/cert.pem"
key_path = "$STATE/ap/key.pem"
bridge_token_sha256 = "$APSHA"
TOML
cat >"$STATE/bridge.toml" <<TOML
[node]
name = "tap-box"
private_key = "$KEY"

[bridge]
http = "127.0.0.1:$BR"
media = "$LAN:$MEDIA"
tokens_file = "$STATE/devices.json"
opencode_url = "http://127.0.0.1:$YGG"
candidates = ["$LAN"]
dtls_cert_file = "$STATE/bridge-dtls.json"
public_url = "https://$LAN:$AP"

[ap]
url = "wss://$LAN:$AP/ap"
pin = "$APPIN"
token = "$APRAW"
upstream = "127.0.0.1:$APP"
TOML
chmod 600 "$STATE/bridge.toml"
BIFROST_OBS_DIR="$STATE/obs" "$BIN" ap -c "$STATE/ap/ap.toml" >"$STATE/ap.log" 2>&1 &
pids+=($!)
BIFROST_OBS_DIR="$STATE/obs" "$BIN" bridge -c "$STATE/bridge.toml" >"$STATE/bridge.log" 2>&1 &
pids+=($!)

# the app as hub-app runs it (app-public.env): devices mode, behind the trunk, trusting its hop, and with
# the rig brain's own door secret (its HOME is $STATE), never the owner's
(
  cd "$APP_DIR"
  exec env -i PATH="$PATH" HOME="$HOME" NODE_ENV=production \
    BIFROST_AUTH=devices BIFROST_DEVICES_FILE="$STATE/devices.json" BIFROST_TRUST_PROXY=1 \
    BIFROST_ADMIN_TOKEN="$ADMIN" BIFROST_PUBLIC_URL="https://$LAN:$AP" \
    BIFROST_BRIDGE_URL="http://127.0.0.1:$BR" BIFROST_MAIN_TITLE="[MAIN]" \
    OPENCODE_URL="http://127.0.0.1:$YGG" ARTIFACTS_DIR="$ART" ARTIFACTS_MAIN_DIR= \
    YGG_DOOR_TOKEN_FILE="$STATE/.config/yggdrasil/door-token" \
    BIFROST_OBS_DIR="$STATE/obs" PORT="$APP" HOST=127.0.0.1 \
    node server.mjs
) >"$STATE/app.log" 2>&1 &
pids+=($!)

up=0
for _ in $(seq 90); do
  if curl -sf -o /dev/null "http://127.0.0.1:$APP/pair" && curl -sf -o /dev/null "http://127.0.0.1:$YGG/session" &&
    curl -sfk -o /dev/null "https://$LAN:$AP/pair"; then up=1; break; fi
  sleep 1
done
[ "$up" = 1 ] || { echo "rig did not come up — logs in $STATE"; tail -5 "$STATE"/{ap,bridge,app,ygg}.log; exit 2; }
echo "rig up: door https://$LAN:$AP (trunk ap → bridge edge gate → app :$APP) · console http://127.0.0.1:$APP · brain :$YGG"

cd "$B"
SPECS=("$@")
[ ${#SPECS[@]} -gt 0 ] || SPECS=(e2e/artifact-tap.spec.ts)
set +e
AT_DOOR="https://$LAN:$AP" AT_BASE="http://127.0.0.1:$APP" AT_STATE="$STATE" AT_ARTIFACTS="$ART" AT_APP_DIR="$APP_DIR" \
  E2E_OC_URL="http://127.0.0.1:$YGG" PW_BASE_URL="http://127.0.0.1:$APP" E2E_ARTIFACTS_DIR="$ART" \
  npx playwright test -c "${AT_CONFIG:-playwright.artifact-tap.config.ts}" "${SPECS[@]}" 2>&1 | tee "$STATE/e2e.log"
rc=${PIPESTATUS[0]}
echo "edge rows (bridge meter): $(grep -c '"route":"api.artifact"' "$STATE"/obs/bridge-events-*.jsonl 2>/dev/null || echo 0)"
echo "state + logs: $STATE"
exit "$rc"
