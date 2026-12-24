#!/usr/bin/env bash
# launch-unit.sh UNIT OUTDIR SCRIPT [args…] — a sim/voice acceptance as its own user unit, run from THIS worktree
# (a brain restart never kills it; the foreground would die with exit 137): launch-unit.sh dx-1 ~/.cache/rs-accept/runs/dx sim/voice/duplex-accept.py --runs 3
set -eu
U=$1; OUT=$2; SCRIPT=$3; shift 3
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$OUT"
systemctl --user reset-failed "$U" 2>/dev/null || true
systemd-run --user --unit="$U" --collect -q -p WorkingDirectory="$ROOT" \
  -p StandardOutput="file:$OUT/runner.log" -p StandardError="file:$OUT/runner.log" \
  --setenv=HOME="$HOME" --setenv=PATH="$PATH" --setenv=USER="$USER" --setenv=LANG=C.UTF-8 \
  --setenv=XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" --setenv=DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  ${VSIM_BRAIN_BIN:+--setenv=VSIM_BRAIN_BIN="$VSIM_BRAIN_BIN"} \
  ${VSIM_EARLY_SPEECH:+--setenv=VSIM_EARLY_SPEECH="$VSIM_EARLY_SPEECH"} \
  bash -c "python3 '$SCRIPT' --out '$OUT' $* ; echo RUNNER-EXIT \$?"
echo "unit $U → $OUT/runner.log"
