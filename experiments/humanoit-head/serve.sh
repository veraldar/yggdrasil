#!/usr/bin/env bash
# serve.sh — the Humanoit dev editor in "petite" mode on 127.0.0.1:5848 (window.humanoit with ?qa=1).
# Long-lived: start it with ~/Work/tree-next/scripts/detach-job.sh so a brain restart does not kill it.
set -euo pipefail
SRC=${HUMANOIT_DIR:-$HOME/.local/share/humanoit/src}
export HUMANOIT_HOME=${HUMANOIT_HOME:-$HOME/.local/share/humanoit-private}
cd "$SRC" && exec npx vite --mode petite
