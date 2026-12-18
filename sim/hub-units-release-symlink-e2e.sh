#!/usr/bin/env bash
# sim/hub-units-release-symlink-e2e.sh — regression for the 2026-12-13 10:18/10:20 restarts: release
# 20261213-1017-653a9206 shipped app/node_modules as a SYMLINK into another worktree (a build that
# borrowed another tree's modules to dodge a tool timeout), `cp -a` kept the link, the relative target
# dangled inside releases/<id>, hub-app died at every start ("Cannot find package 'next'"), the deploy
# failed its health check and rolled back — and each rollback restarts the brain, cutting a running
# turn (twice, same session). The fix: scripts/hub-units.sh release() refuses (and removes) a release
# that would embed a symlink resolving outside itself.
#
#   sim/hub-units-release-symlink-e2e.sh
#
# Three builds against a throwaway tree (a real git repo, no service started, no real release touched —
# every path lives under a temp HUB_HOME via the script's rehearsal overrides):
#   1. the incident shape: branch/.next/standalone/node_modules -> ../../node_modules, the target a REAL
#      dir in the worktree — expect exit 1, the message, and releases/<id> gone;
#   2. the same but the link resolves INSIDE the release — expect success (a link that stays inside is fine);
#   3. a plain build, no links — expect success and a real node_modules dir in the release.
# exit 0 = all three as expected.
set -uo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
SCRIPT=$ROOT/scripts/hub-units.sh
SB=$(mktemp -d /tmp/hub-rel-sym.XXXXXX)
H=$SB/home
export HUB_HOME=$H/.local/share/yggdrasil/hub
export HUB_CONF=$H/.config/yggdrasil/hub
export HUB_UNITS=$H/.config/systemd/user
export HUB_SIM=$H/.cache/root-sim
export HUB_BACKUP=$SB/no-backup.sh
export HUB_TEST_SKIP_DOOR_GATE=1   # its releases are stubs (sim/door-gate-e2e.sh covers the gate)
mkdir -p "$HUB_HOME" "$HUB_CONF" "$HUB_UNITS" "$HUB_SIM"

# ── a throwaway tree with everything release() wants (real git so rev-parse/ls-files answer) ────────────
TR=$SB/tree
SCRIPT=$TR/scripts/hub-units.sh   # release() anchors TREE at its own path: run the copy inside the tree
install -D -m755 "$ROOT/scripts/hub-units.sh" "$SCRIPT"
git init -q "$TR" && git -C "$TR" config user.email t@t && git -C "$TR" config user.name t
mk() { mkdir -p "$(dirname "$1")"; printf '# %s\n' "$1" >"$1"; }
mk "$TR/root/target/release/yggdrasil"; mk "$TR/trunk/target/release/trunk"
mk "$TR/branch/.next/standalone/server.js"; mk "$TR/branch/.next/static/chunk.js"
mk "$TR/branch/.next/BUILD_ID"
mk "$TR/branch/public/sw.js"; mk "$TR/branch/artifacts-builtin/a.html"; mk "$TR/branch/server.mjs"
mk "$TR/root/extensions/librarian/librarian.py"; mk "$TR/root/cc-live/cc_live.py"
mk "$TR/scripts/trunk-report.py"; mk "$TR/branch/voice/agent.py"; mk "$TR/branch/voice/pyproject.toml"
chmod +x "$TR/root/target/release/yggdrasil" "$TR/trunk/target/release/trunk"
# state files the script reads (release() touches none of them; render() is not called here)
mkdir -p "$HUB_HOME/state/voice-venv/bin" "$HUB_HOME/releases"
mk "$HUB_HOME/state/voice-venv/bin/python"
# the conf the header sources for render/health defaults (release() does not read them; kept for safety)
: >"$HUB_CONF/app-public.env"

fails=0
IDPAT='^[0-9]{8}-[0-9]{4}-[0-9a-f]{8}$'   # release() prints the bare id on success
check() { # NAME WANT_EXIT WANT_PATTERN…
  local name=$1 want_rc=$2 want=$3 rc=$4 out=$5
  if [ "$rc" = "$want_rc" ] && grep -qE "$want" <<<"$out"; then
    echo "PASS $name"
  else
    fails=$((fails + 1)); echo "FAIL $name: exit $rc (want $want_rc), pattern '$want' in:"; sed -n '1,6p' <<<"$out"
  fi
}

# ── 1. the incident: a symlink inside standalone pointing at a real dir OUTSIDE the future release ──────
mkdir -p "$TR/branch/node_modules/next"
printf '{"name":"next"}\n' >"$TR/branch/node_modules/next/package.json"
ln -sfn ../../node_modules "$TR/branch/.next/standalone/node_modules"
printf '1\n' >"$TR/branch/variant"
git -C "$TR" add -A && git -C "$TR" commit -qm incident
out=$(bash "$SCRIPT" release 2>&1); rc=$?
check "symlink-outside refused" 1 "symlink pointing outside" "$rc" "$out"
id=$(sed -n 's/^id=//p' <<<"$out" | tail -1)
if [ -z "$id" ] || [ ! -e "$HUB_HOME/releases/$id" ] && [ ! -e "$HUB_HOME/releases/$(date +%Y%m%d-%H%M)-$(git -C "$TR" rev-parse --short=8 HEAD)" ]; then
  echo "PASS half release removed"
else
  fails=$((fails + 1)); echo "FAIL half release removed: still there: $(ls "$HUB_HOME/releases" 2>/dev/null)"
fi
leftover=$(find "$HUB_HOME/releases" -type l 2>/dev/null | wc -l)
[ "$leftover" = 0 ] && echo "PASS no dangling link left behind" || { fails=$((fails + 1)); echo "FAIL no dangling link left behind: $leftover"; }

# ── 2. a link that stays inside the release is fine ─────────────────────────────────────────────────────
rm -rf "$TR/branch/.next/standalone/node_modules"
mkdir -p "$TR/branch/.next/standalone/node_modules/next" "$TR/branch/.next/standalone/node_modules/.bin"
printf '{"name":"next"}\n' >"$TR/branch/.next/standalone/node_modules/next/package.json"
ln -sfn ../node_modules "$TR/branch/.next/standalone/node_modules/.bin/next" # inside → allowed
inside_links=$(find "$TR/branch/.next/standalone" -type l | wc -l)
[ "$inside_links" -ge 1 ] || { echo "test bug: no inside link created"; exit 3; }
printf '2\n' >"$TR/branch/variant"
git -C "$TR" add -A >/dev/null 2>&1; git -C "$TR" commit -qm inside >/dev/null
out=$(bash "$SCRIPT" release 2>&1); rc=$?
check "symlink-inside allowed" 0 "$IDPAT" "$rc" "$out"
id2=$(tail -1 <<<"$out")
[ -n "$id2" ] && [ -d "$HUB_HOME/releases/$id2/app/node_modules/next" ] && echo "PASS release has real node_modules" || { fails=$((fails + 1)); echo "FAIL release has real node_modules (id=$id2): $(ls "$HUB_HOME/releases/$id2/app" 2>/dev/null)"; }

# ── 3. the plain build: no links anywhere ───────────────────────────────────────────────────────────────
rm -rf "$TR/branch/.next/standalone/node_modules"
mkdir -p "$TR/branch/node_modules/next"
printf '{"name":"next"}\n' >"$TR/branch/node_modules/next/package.json"
cp -a "$TR/branch/node_modules" "$TR/branch/.next/standalone/node_modules"
printf '3\n' >"$TR/branch/variant"
git -C "$TR" add -A >/dev/null 2>&1; git -C "$TR" commit -qm plain >/dev/null
out=$(bash "$SCRIPT" release 2>&1); rc=$?
check "plain build ok" 0 "$IDPAT" "$rc" "$out"
if [ "$fails" = 0 ]; then
  echo "== all green"
else
  echo "== $fails FAILED"; exit 1
fi
