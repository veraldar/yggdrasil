#!/usr/bin/env bash
# twin.sh — the thinking level on a twin: tapped on the phone's page, read in what the brain asks of the real model.
# Needs the release brain (root/target/release) and the app's build (branch/.next). It takes its twin down again.
set -euo pipefail
[ -n "${YGG_HEAVY:-}" ] || exec "$(dirname "$0")/../../scripts/heavy.sh" -n think-twin bash "$0" "$@"
R=$(cd "$(dirname "$0")/../.." && pwd)
export TWIN_DIR=$HOME/.cache/root-sim/acc-think
[ ! -e "$TWIN_DIR" ] || { echo "$TWIN_DIR is there already: another run's twin; look at it, then remove it"; exit 1; }
mkdir -p "$TWIN_DIR"
echo '{"agent":{"coordinator":{"harness":"root","model":"qwen4-35b-uncensored","variant":"high"}}}' >"$TWIN_DIR/agents.json"
down() { bash "$R/sim/acceptance/twin-up.sh" think down; rm -rf "$TWIN_DIR"; }
trap down EXIT
YGG_ROOT_NAME=twin SIM_PROFILES="$TWIN_DIR/agents.json" TWIN_HARNESS=0 bash "$R/sim/acceptance/twin-up.sh" think
cd "$R/branch" && npx playwright test -c playwright.think-twin.config.ts
