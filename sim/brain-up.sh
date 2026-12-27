#!/usr/bin/env bash
# brain-up.sh NAME PORT [BIN] — a scratch yggdrasil brain for the human sim: real upstream
# (the live env's key), its own data dir + workspace under ~/.cache/root-sim/NAME, sandboxed
# (ProtectHome=tmpfs: only the workspace and the binary are visible under /home).
# brain-up.sh NAME down — stop it.   State: ~/.cache/root-sim/NAME/{data,work,brain.log}
# No SIM_UPSTREAM_BASE_URL = the real upstream = THIS root's own model, the Mac's oMLX qwen4-35b-uncensored
#   (openai dialect, key ~/.config/yggdrasil/omlx.key). z.ai is not the default any more (12-21: the plan is gone,
#   1210 errors). A sim that names its own SIM_UPSTREAM_BASE_URL (a mock, the tap) keeps the old defaults
#   (anthropic dialect, yggdrasil.env's key, glm-5.3-flash names) unless it sets SIM_UPSTREAM_STYLE / SIM_MODEL itself.
# SIM_DRY=1: print the resolved upstream (base, style, model, models, vision) and exit — nothing is started
# SIM_UPSTREAM_BASE_URL: another door to the same upstream (sim/voice/upstream_tap.py measures it)
# SIM_UPSTREAM_STYLE / SIM_UPSTREAM_KEY_FILE: another upstream's dialect and key file (e.g. the Mac's oMLX:
#   openai + ~/.config/yggdrasil/omlx.key, with SIM_UPSTREAM_BASE_URL and SIM_MODEL)
# SIM_VOICE_MAX_WORDS: the spoken-reply word cap (YGG_VOICE_MAX_WORDS; live 60, the brain's default 300)
# The door's secret (root/src/door.rs) is ~/.cache/root-sim/NAME/door-token (the brain makes it at its
#   start; its own HOME is a tmpfs or the workspace): an app or voice agent in front of this brain, or a
#   rig posting the owner's turns (sim/door.py), names it with YGG_DOOR_TOKEN_FILE
set -euo pipefail
NAME=${1:?name}; PORT=${2:?port|down}
ROOT="$HOME/.cache/root-sim/$NAME"; UNIT="rootsim-$NAME"
if [ "$PORT" = down ]; then for u in "$UNIT" "$UNIT-secrets"; do systemctl --user stop "$u" 2>/dev/null || true; done; exit 0; fi  # one stop per unit: a missing one aborts a multi-unit stop
BIN=${3:-$(cd "$(dirname "$0")/../root" && pwd)/target/release/yggdrasil}
mkdir -p "$ROOT/data/session" "$ROOT/work/artifacts" "$ROOT/bin"
cp -f "$BIN" "$ROOT/bin/yggdrasil"           # frozen copy: a rebuild never swaps a running sim
[ -f "$ROOT/work/AGENTS.md" ] || cat > "$ROOT/work/AGENTS.md" <<MD
# Workspace

This computer's work area is \`$ROOT/work\`. Every project lives in its own folder here
(e.g. \`$ROOT/work/<project-name>\`); never write outside it. Tools available: bash, python3, node, git. Prefer the standard
library (python3 here is a venv with pytest: run tests with \`python3 -m pytest\`). The user talks from a phone and only sees chat text: report results in words, with
the commands you ran and what they printed.
MD
set -a; . "$HOME/.config/yggdrasil/yggdrasil.env"; set +a
# an agents file inside the root stays writable (the agent editor saves there); outside it, read-only
UPKEY=$YGG_UPSTREAM_API_KEY
if [ -z "${SIM_UPSTREAM_BASE_URL:-}" ]; then   # the real upstream: this root's own oMLX, never z.ai
  SIM_UPSTREAM_BASE_URL=${SIM_OMLX_URL:-http://192.168.50.1:8000/v1}; SIM_UPSTREAM_STYLE=${SIM_UPSTREAM_STYLE:-openai}
  : "${SIM_UPSTREAM_KEY_FILE:=$HOME/.config/yggdrasil/omlx.key}"
  : "${SIM_MODEL:=qwen4-35b-uncensored}" "${SIM_MODELS:=$SIM_MODEL}" "${SIM_VISION:=$SIM_MODEL}"
fi
[ -n "${SIM_UPSTREAM_KEY_FILE:-}" ] && UPKEY=$(cat "$SIM_UPSTREAM_KEY_FILE")
if [ "${SIM_DRY:-0}" = 1 ]; then
  echo "base=${SIM_UPSTREAM_BASE_URL:-$YGG_UPSTREAM_BASE_URL}"; echo "style=${SIM_UPSTREAM_STYLE:-${YGG_UPSTREAM_STYLE:-anthropic}}"
  echo "model=${SIM_MODEL:-glm-5.3-flash}"; echo "models=${SIM_MODELS:-glm-5.3-flash,glm-5.3,glm-5.2}"; echo "vision=${SIM_VISION:-glm-5.3-flash}"; exit 0
fi
RO_PROFILES=""; case "${SIM_PROFILES:-}" in "") ;; "$ROOT"/*) ;; *) RO_PROFILES=" $SIM_PROFILES" ;; esac
# SIM_HARNESS=1: harness sessions (claude/opencode/codex/antigravity) need their logins + binaries
# inside the sandbox; opencode gets its own data dir (never the live opencode.db), auth copied in;
# agy (~/.local/bin) keeps its conversations in ~/.gemini, its Google sign-in in the keyring (D-Bus).
HARNESS_PROPS=(); HPATH=""; SIMHOME="$ROOT/work"
if [ "${SIM_HARNESS:-0}" = 1 ]; then
  mkdir -p "$ROOT/xdg/opencode" "$ROOT/xdgc" "$ROOT/xdg-cache" "$ROOT/xdg-state"
  install -m600 "$HOME/.local/share/opencode/auth.json" "$ROOT/xdg/opencode/auth.json" 2>/dev/null || true
  rsync -a --exclude node_modules "$HOME/.config/opencode/" "$ROOT/xdgc/opencode/" 2>/dev/null || true
  mkdir -p "$HOME/.gemini"
  HARNESS_PROPS=(-p "BindPaths=$HOME/.claude $HOME/.claude.json $HOME/.gemini" -p "BindReadOnlyPaths=$HOME/.local/share/mise"
    -p "BindReadOnlyPaths=-$HOME/.local/bin/agy"
    --setenv=XDG_CONFIG_HOME="$ROOT/xdgc" --setenv=XDG_CACHE_HOME="$ROOT/xdg-cache" --setenv=XDG_STATE_HOME="$ROOT/xdg-state")
  SIMHOME="$HOME"
  # agy's Google sign-in: a filtered D-Bus proxy that reads THAT keyring item only (as preview-up.sh)
  SS=org.freedesktop.secrets SP=/org/freedesktop/secrets SBUS="$ROOT/secrets.bus"
  systemctl --user stop "$UNIT-secrets" 2>/dev/null || true; systemctl --user reset-failed "$UNIT-secrets" 2>/dev/null || true
  rm -f "$SBUS"
  AGY_ITEM=$(busctl --user --json=short call "$SS" "$SP/aliases/default" org.freedesktop.Secret.Collection SearchItems 'a{ss}' 2 service gemini username antigravity 2>/dev/null |
    python3 -c 'import json,sys; d=json.load(sys.stdin)["data"][0]; print(d[0] if d else "")' 2>/dev/null || true)
  if [ -n "$AGY_ITEM" ]; then
    mkdir -p "$ROOT"
    systemd-run --user --unit "$UNIT-secrets" --collect -q \
      xdg-dbus-proxy "${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}" "$SBUS" --filter \
      --call="$SS=org.freedesktop.DBus.Properties.Get@$SP" --call="$SS=org.freedesktop.Secret.Service.OpenSession@$SP" \
      --call="$SS=org.freedesktop.Secret.Service.Unlock@$SP" --call="$SS=org.freedesktop.Secret.Collection.SearchItems@$SP/aliases/default" \
      --call="$SS=org.freedesktop.Secret.Item.GetSecret@$AGY_ITEM" --call="$SS=org.freedesktop.Secret.Session.Close@$SP/session/*"
    for _ in $(seq 1 40); do [ -S "$SBUS" ] && break; sleep 0.1; done
    HARNESS_PROPS+=(--setenv=DBUS_SESSION_BUS_ADDRESS="unix:path=$SBUS" --setenv=AGY_CLI_DISABLE_AUTO_UPDATE=1)
  fi
  # SIM_BINDS="dir …": the owner's folders a sim's harness sessions continue in (read-write)
  for b in ${SIM_BINDS:-}; do HARNESS_PROPS+=(-p "BindPaths=$b"); done
  HPATH="$HOME/.local/share/mise/installs/claude/latest:$HOME/.local/share/mise/installs/opencode/latest:$HOME/.local/share/mise/installs/codex/latest/bin:$HOME/.local/bin:"
fi
systemctl --user stop "$UNIT" 2>/dev/null || true
systemctl --user reset-failed "$UNIT" 2>/dev/null || true
. "$(cd "$(dirname "$0")" && pwd)/rig-limits.sh"
systemd-run --user "${RIG_LIMITS[@]}" --unit="$UNIT" --collect -q \
  -p Restart=on-failure -p RestartSec=0.3 \
  -p ProtectHome=tmpfs -p "BindPaths=$ROOT" -p "BindReadOnlyPaths=$HOME/.cache/root-sim/_venv$RO_PROFILES" "${HARNESS_PROPS[@]}" \
  --setenv=XDG_DATA_HOME="$ROOT/xdg" \
  --setenv=YGG_ENV_FILE="$ROOT/yggdrasil.env" \
  -p StandardOutput="append:$ROOT/brain.log" -p StandardError="append:$ROOT/brain.log" \
  --setenv=YGG_UPSTREAM_BASE_URL="${SIM_UPSTREAM_BASE_URL:-$YGG_UPSTREAM_BASE_URL}" --setenv=YGG_UPSTREAM_API_KEY="$UPKEY" \
  --setenv=YGG_UPSTREAM_STYLE="${SIM_UPSTREAM_STYLE:-${YGG_UPSTREAM_STYLE:-anthropic}}" --setenv=YGG_UPSTREAM_MODEL="${SIM_MODEL:-glm-5.3-flash}" \
  --setenv=YGG_MODELS="${SIM_MODELS:-glm-5.3-flash,glm-5.3,glm-5.2}" --setenv=YGG_VISION_MODELS="${SIM_VISION:-glm-5.3-flash}" --setenv=YGG_ARTIFACTS_DIR="$ROOT/work/artifacts" \
  --setenv=YGG_MAX_TOKENS="${YGG_MAX_TOKENS:-16384}" --setenv=YGG_THINK_HIGH="${YGG_THINK_HIGH:-8192}" \
  --setenv=YGG_DEFAULT_VARIANT="${SIM_VARIANT:-high}" --setenv=YGG_VOICE=1 \
  --setenv=YGG_LISTEN="127.0.0.1:$PORT" --setenv=YGG_DATA_DIR="$ROOT/data" --setenv=YGG_PROJECT_DIR="$ROOT/work" \
  --setenv=YGG_DOOR_TOKEN_FILE="$ROOT/door-token" \
  --setenv=YGG_MAX_INFLIGHT="${SIM_INFLIGHT:-5}" --setenv=YGG_WAKE_DEBOUNCE_MS="${SIM_DEBOUNCE:-4000}" \
  ${SIM_PROFILES:+--setenv=YGG_PROFILES=$SIM_PROFILES} ${SIM_EXTENSIONS:+--setenv=YGG_EXTENSIONS=$SIM_EXTENSIONS} \
  ${YGG_ROOT_NAME:+--setenv=YGG_ROOT_NAME=$YGG_ROOT_NAME} ${YGG_PEERS:+--setenv=YGG_PEERS=$YGG_PEERS} ${YGG_ROOT_MAIN:+--setenv=YGG_ROOT_MAIN=$YGG_ROOT_MAIN} \
  ${YGG_PEER_TOKEN:+--setenv=YGG_PEER_TOKEN=$YGG_PEER_TOKEN} ${YGG_ROOT_NOTE:+"--setenv=YGG_ROOT_NOTE=$YGG_ROOT_NOTE"} \
  ${YGG_HARNESS_HELPER:+--setenv=YGG_HARNESS_HELPER=$YGG_HARNESS_HELPER} ${YGG_HARNESS_HELPER_TOKEN:+--setenv=YGG_HARNESS_HELPER_TOKEN=$YGG_HARNESS_HELPER_TOKEN} \
  ${YGG_HARNESS_LIVE:+--setenv=YGG_HARNESS_LIVE=$YGG_HARNESS_LIVE} ${SIM_VOICE_MAX_WORDS:+--setenv=YGG_VOICE_MAX_WORDS=$SIM_VOICE_MAX_WORDS} \
  --setenv=HOME="$SIMHOME" --setenv=PATH="$HPATH$HOME/.cache/root-sim/_venv/bin:/usr/local/bin:/usr/bin:/bin" --setenv=VIRTUAL_ENV="$HOME/.cache/root-sim/_venv" \
  "$ROOT/bin/yggdrasil"
for i in $(seq 1 40); do curl -sf -m 1 "http://127.0.0.1:$PORT/session" >/dev/null && { echo "brain $NAME up on :$PORT ($ROOT)"; exit 0; }; sleep 0.25; done
echo "brain $NAME did not come up"; tail -20 "$ROOT/brain.log"; exit 1
