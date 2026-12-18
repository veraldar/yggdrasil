#!/usr/bin/env bash
# `hub-units.sh release` packs the app of the tree it is cut from — never a build that merely exists.
# 12-15: every release since 0037 carried the 00:33 `.next` (same BUILD_ID, same chunk bytes) while the app
# commits piled up in its history. This rig cuts releases from a throwaway git tree with a REAL tiny Next
# app (next from tree-next's node_modules; stubs for cargo) and asserts:
#   1 first release carries a stamp (app_input) and verify-app agrees
#   2 an app-source change that alters a chunk, over an existing stamped build → the next release's chunk
#     bytes differ (the old script reuses the old .next: red there)
#   3 no source change → the build is reused (same BUILD_ID), no pointless rebuild
#   4 an unstamped stale .next (what the incident was) is never packed: rebuilt
#   5 a dirty branch/ builds the dirty source
#   6 verify-app refuses a tampered BUILD, a missing stamp (legacy release), a stamp of another tree
# Touches nothing of the live hub: its own HUB_HOME under a temp dir, PATH-stub cargo.
#   sim/release-fresh-build.sh                 the real script
#   UNITS_SH=/path/old-hub-units.sh sim/…      another script (to see it fail)
# Needs node + a Next install: NEXT_MODULES (default ~/Work/tree-next/branch/node_modules).
set -euo pipefail
SRC=$(cd "$(dirname "$0")/.." && pwd)
UNITS_SH=${UNITS_SH:-$SRC/scripts/hub-units.sh}
NEXT_MODULES=${NEXT_MODULES:-$HOME/Work/tree-next/branch/node_modules}
[ -x "$NEXT_MODULES/.bin/next" ] || { echo "SKIP: no next in $NEXT_MODULES (set NEXT_MODULES)"; exit 77; }
T=${KEEP:-$(mktemp -d /tmp/release-fresh-build.XXXXXX)}; [ -n "${KEEP:-}" ] || trap 'chmod -R u+w "$T" 2>/dev/null; rm -rf "$T"' EXIT
NODE=${NODE:-$(command -v node)}; export NODE
export HUB_TEST_SKIP_DOOR_GATE=1   # its brain is a stub (sim/door-gate-e2e.sh covers the gate)
mkdir -p "$T/bin" "$T/tree/scripts" "$T/tree/root/extensions/librarian" "$T/tree/root/cc-live" "$T/tree/trunk" "$T/tree/root" \
  "$T/tree/branch/app" "$T/tree/branch/lib" "$T/tree/branch/voice" "$T/tree/branch/public" "$T/tree/branch/artifacts-builtin"
# cargo stub: makes the binary the package builds, counts the calls
cat >"$T/bin/cargo" <<'S'
#!/bin/sh
echo "$(basename "$PWD") $*" >>"$CARGO_LOG"
mkdir -p target/release
case $(basename "$PWD") in root) n=yggdrasil ;; *) n=trunk ;; esac
printf '#!/bin/sh\n' >"target/release/$n"; chmod +x "target/release/$n"
S
chmod +x "$T/bin/cargo"; export CARGO_LOG=$T/cargo.log PATH="$T/bin:$PATH"
cd "$T/tree"
cp "$UNITS_SH" scripts/hub-units.sh
echo x >root/extensions/librarian/a; echo x >root/cc-live/a; echo x >scripts/trunk-report.py
echo x >branch/voice/a.py; echo x >branch/server.mjs; echo x >branch/public/a; echo x >branch/artifacts-builtin/a
cat >branch/package.json <<'J'
{ "name": "tiny", "private": true, "scripts": { "build": "next build" } }
J
cp "$SRC/branch/next.config.ts" branch/next.config.ts
cat >branch/tsconfig.json <<'J'
{ "compilerOptions": { "target": "es2017", "lib": ["dom", "esnext"], "jsx": "preserve", "module": "esnext", "moduleResolution": "bundler", "strict": false, "skipLibCheck": true, "noEmit": true, "esModuleInterop": true, "resolveJsonModule": true, "isolatedModules": true, "incremental": true, "plugins": [{ "name": "next" }] }, "include": ["**/*.ts", "**/*.tsx"], "exclude": ["node_modules"] }
J
cat >branch/app/layout.tsx <<'J'
export default function L({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }
J
cat >branch/app/page.tsx <<'J'
'use client';
import { MSG } from '../lib/msg';
export default function P() { return <button onClick={() => alert(MSG)}>{MSG}</button>; }
J
printf 'export const MSG = "marker-v0";\n' >branch/lib/msg.ts
printf 'node_modules\n.next/\nnext-env.d.ts\n*.tsbuildinfo\n' >.gitignore
ln -s "$NEXT_MODULES" branch/node_modules
git init -q . && git add -A . && git -c user.name=t -c user.email=t@t commit -qm init
commit() { git -c user.name=t -c user.email=t@t commit -qam "$1"; }
n=0
cutrel() { n=$((n+1)); export HUB_HOME="$T/hub$n"; bash scripts/hub-units.sh release 2>"$T/rel$n.err" || { cat "$T/rel$n.err" >&2; return 1; }; }
rid() { ls "$T/hub$n/releases"; }
has() { grep -rlF "$1" "$T/hub$n/releases/$(rid)/app/.next/static" >/dev/null 2>&1; }
fail() { echo "FAIL: $*"; exit 1; }
bid() { cat "$T/hub$n/releases/$(rid)/app/.next/BUILD_ID"; }

# 0 the incident itself: a worktree holds an `.next` somebody built earlier (no stamp), the app source
# moves on by a commit, a release is cut. It must carry the NEW source (the old script packs the old build).
(cd root && cargo build --release); (cd trunk && cargo build --release)   # binaries exist, as in the incident
(cd branch && NEXT_OUTPUT=standalone npx next build >/dev/null 2>&1) || fail "hand build failed"
printf 'export const MSG = "marker-v1";\n' >branch/lib/msg.ts; commit "app commit after the hand build"
# 1
cutrel || fail "first release did not build"; id1=$(rid)
has marker-v1 || fail "release 1 (cut after an app commit, over an older hand-built .next) carries the OLD chunk — a stale app build was packed"
has marker-v0 && fail "release 1 carries the old marker-v0"
grep -q '^app_input=' "$T/hub1/releases/$id1/BUILD" || fail "release 1 BUILD has no app_input"
bash scripts/hub-units.sh verify-app "$T/hub1/releases/$id1" 2>/dev/null || fail "verify-app refused a fresh release"
b1=$(bid)
echo "ok 1 first release stamped, BUILD_ID $b1"
# 2 the incident: an app-source change over an existing build
printf 'export const MSG = "marker-v2";\n' >branch/lib/msg.ts; commit "app change"
cutrel || fail "release 2 failed"; id2=$(rid)
has marker-v2 || fail "release 2 (after an app-source commit) still carries the old chunk — the stale build was packed"
has marker-v1 && fail "release 2 carries the old marker"
[ "$(bid)" != "$b1" ] || fail "release 2 has the same BUILD_ID as release 1"
c1=$(cd "$T/hub1/releases/$id1/app/.next/static/chunks/app" && sha256sum page-*.js | cut -d' ' -f1)
c2=$(cd "$T/hub2/releases/$id2/app/.next/static/chunks/app" && sha256sum page-*.js | cut -d' ' -f1)
[ "$c1" != "$c2" ] || fail "page chunk bytes identical across the two releases"
echo "ok 2 chunk bytes differ ($c1 → $c2)"
# 3 same tree again: reuse
b2=$(bid)
cutrel || fail "release 3 failed"; id3=$(rid)
[ "$(bid)" = "$b2" ] || fail "an unchanged tree rebuilt the app (BUILD_ID moved)"
grep -q 'app build is current' "$T/rel3.err" || fail "no 'current' line for an unchanged tree"
echo "ok 3 unchanged tree reuses the build"
# 4 an unstamped stale build (what the incident was) is never packed
printf 'export const MSG = "marker-v3";\n' >branch/lib/msg.ts; commit "app change 3"
rm -f branch/.next/APP_INPUT   # a build made by hand, no stamp, of the OLD source
cutrel || fail "release 4 failed"; id4=$(rid)
has marker-v3 || fail "release 4 packed an unstamped stale build"
echo "ok 4 unstamped build rebuilt"
# 5 dirty branch/
printf 'export const MSG = "marker-dirty";\n' >branch/lib/msg.ts
cutrel || fail "release 5 failed"; id5=$(rid)
has marker-dirty || fail "dirty source not built"
grep -q '^app_input=.*+dirty-' "$T/hub5/releases/$id5/BUILD" || fail "dirty build not marked in BUILD"
git checkout -q branch/lib/msg.ts
echo "ok 5 dirty tree built and marked"
# 6 verify-app refuses
cp -a "$T/hub4/releases/$id4" "$T/r4"; chmod -R u+w "$T/r4"
sed -i 's/^app_input=.*/app_input=0000000000000000000000000000000000000000 node=x standalone/' "$T/r4/BUILD"
bash scripts/hub-units.sh verify-app "$T/r4" 2>/dev/null && fail "verify-app passed a tampered BUILD"
cp -a "$T/hub4/releases/$id4/BUILD" "$T/r4/BUILD"; rm -f "$T/r4/app/.next/APP_INPUT"
bash scripts/hub-units.sh verify-app "$T/r4" 2>"$T/v.err" && fail "verify-app passed a release with no packed stamp"
grep -q unproven "$T/v.err" || grep -q 'no app stamp' "$T/v.err" || fail "legacy refusal says nothing: $(cat "$T/v.err")"
# a release whose packed app is from an older tree than its commit
cp -a "$T/hub1/releases/$id1/app/.next/APP_INPUT" "$T/r4/app/.next/APP_INPUT"
sed -i "s/^app_input=.*/app_input=$(cat "$T/r4/app/.next/APP_INPUT")/" "$T/r4/BUILD"
bash scripts/hub-units.sh verify-app "$T/r4" 2>/dev/null && fail "verify-app passed a release whose app is older than its commit"
echo "ok 6 verify-app refuses tampered / legacy / older-tree releases"
grep -c . "$T/cargo.log" | sed 's/^/cargo calls: /'
echo "release-fresh-build: PASS"
