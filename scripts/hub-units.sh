#!/usr/bin/env bash
# hub-units.sh — the home root's services on omarchy as persistent user units (plan AP-1), run from a
# FROZEN release folder (~/.local/share/yggdrasil/hub/current → releases/<id>), never a git worktree:
# a dev build can never swap what serves ap.veraldar.org or :8447.
#
#   hub-units.sh release            build this tree into releases/<id> (brain, trunk, app, librarian,
#                                   cc-live, voice agent source); prints the id. `current` is not moved.
#                                   It BUILDS: cargo for brain and trunk, the app too unless the build's stamp
#                                   (.next/APP_INPUT = branch/ tree hash) is this tree's. The release carries
#                                   app_input= in BUILD and is removed if the packed app is not its commit's.
#                                   Then the door gate (12-18, sim/door-gate.py, ~5 s): the PACKED app over the PACKED brain —
#                                   an owner send through the app must be stored owner-marked; the release is removed if not.
#                                   health also fails when the brain counts an owner send that arrived with no door header.
#   hub-units.sh hold-check [id]    exit 0 unless the coordinator HELD this session (or the one that cut release <id>);
#                                   release and deploy ask the same first: GET /holds?session=, else holds.json
#   hub-units.sh verify-app <id>    does release <id>'s app come from the branch/ tree of its commit? (exit 0 = yes;
#                                   a release cut before 12-15 has no stamp and answers no)
#   hub-units.sh render             write the unit files into ~/.config/systemd/user (nothing started)
#   hub-units.sh public-up          stage A: the public door (hub-app :4502 + hub-bridge) from `current`,
#                                   pointed at the :4101 brain; the old trunk-preview-{app,bridge} stopped
#                                   first (the access point keeps ONE bridge link)
#   hub-units.sh public-back        the way back: hub units stopped, the old hub-up.sh stack started
#   hub-units.sh tailnet-up         the tailnet app (:8101) from `current` instead of rc-preview-pwa
#   hub-units.sh tailnet-back       rc-preview-pwa again
#   hub-units.sh deploy <id> [unit…] `current` → releases/<id>, running hub units restarted (the brain drains
#                                   first), back to the previous release if the health check fails. With
#                                   units named (e.g. hub-voice-agent) only those restart: no turn is cut
#   hub-units.sh switch             STAGE B: brain, librarian, live helper, voice agent and both apps become
#                                   these units (enabled, linger on); the transient rootsim-preview /
#                                   rc-preview-* stop; root renamed `omarchy`. Health check after; on a
#                                   failure the old transient units are put back by themselves
#   hub-units.sh stageb-back        the same way back, by hand
#   hub-units.sh health             the check switch/deploy run (exit 0 = all well)
#   hub-units.sh wg-on              the root ↔ root leg (AP-10): the home root's own WireGuard node
#                                   (hub-wg, a NEW key made here), the bridge relays its frames, the brain
#                                   learns and reaches roots inside the tunnel, the app pins a joining
#                                   machine's key. Needed before any computer joins. Restarts bridge, brain
#                                   and both apps; health check after, the old settings back by itself on a
#                                   failure. `wg-on --dry` shows what it would change, changes nothing
#   hub-units.sh wg-off             the way back by hand (the newest backup of the four files)
#   hub-units.sh rollback <id> <backup>  the way back later: releases/<id>, the brain's sessions and agents
#                                   file restored from <backup> (the folder a deploy prints), health
#   hub-units.sh memory             who may be killed when memory runs out: each hub unit's slice, use and limit, and the
#                                   speech container's (exit 1: a running hub unit is still in app.slice, or speech has no limit)
#   hub-units.sh speech-up          the speech container (deploy-speaches-1) made again from trunk/deploy/docker-compose.yml,
#                                   with its memory limit; frees what the old one held in swap. Speech on :8000 is away ~10 s
#   hub-units.sh status
#
# Memory (R1227-7/8): the desktop lets systemd-oomd kill inside app.slice only, and only what holds over 5% of the swap —
# with every unit there, that was the brain, each time (12-25 17:05, 12-26 18:05). The hub's units live in $P.slice, beside
# app.slice: never a candidate. In return the brain has a limit of its own (HUB_BRAIN_MEM 20G + HUB_BRAIN_SWAP 4G; the most
# seen is 14.7G, half of it file cache): what its sessions start is killed inside it, first (root/src/oom.rs), and OOMPolicy=continue keeps the
# brain up when that happens. A unit moves to the slice when it is next restarted.
#
# trunk v1 (spec §11; each refuses without a green gate file — trunk/deploy/gate-check.sh, R2):
#   hub-units.sh switch-v1 --prepare <v1-release>
#                                   omarchy's v1 root key ($CONF/v1/root.key, made once) and the trunk-ctl
#                                   import-v0 inputs it needs. Nothing rendered, nothing live changes
#   hub-units.sh switch-v1 --prepare <v1-release> --trunk-url URL --trunk-key KEY --root-id ID
#                                   (the line import-v0 prints) the v1 config rendered into $CONF/v1/
#                                   (app-public.env BIFROST_AUTH=trunk, bridge [trunk], wg-hub.toml) from
#                                   today's; prints what changes (names only). Nothing live changes
#   hub-units.sh switch-v1 <v1-release>   $CONF/* + state/* → $CONF/backup-v0-<ts> (0700), the data backed up,
#                                   $CONF/v1/* in place, `current` → the release, all 8 units restarted, the v1
#                                   health profile; on a failure conf, state, data and release go back by
#                                   themselves
#   hub-units.sh rollback-v0 <v0.9-release> <backup-v0 dir> [--skip-route-check] [--sha SHA]
#                                   refuses while ap. still answers like v1 (the route moves first); conf and
#                                   state/ from the backup (what v1 left kept beside: undone-v1-<ts>), `current`
#                                   → the release, all 8 units, today's health. The brain's data is left as it
#                                   is (W8: v1 changes no data format)
# health picks its profile from app-public.env: BIFROST_AUTH=trunk → v1 ($PUBLIC_URL/t/state 200 claimed,
# $PUBLIC_URL/ → 302 /login, trunk-state.json link up and < 30 s old, instead of ap. / → 200); HUB_HEALTH=v0|v1
# forces one; PUBLIC_URL = HUB_PUBLIC_URL or the app's BIFROST_TRUNK_URL.
# Rehearsal overrides (G4.4): HUB_HOME HUB_CONF HUB_UNITS HUB_PREFIX (units HUB_PREFIX-*), HUB_*_PORT, HUB_SIM,
# HUB_BACKUP, HUB_AP_URL, HUB_RESOLVE, HUB_PV, HUB_ART; unset = today's values, byte for byte. HUB_TEST_SKIP_GATE=1 skips only
# the gate check, and only for a rehearsal prefix with its own HUB_HOME and HUB_CONF. HUB_BRIDGE_BINDS (a rig
# only): "SRC:DST …" becomes BindReadOnlyPaths on the $P-bridge unit alone, so a rehearsal bridge can resolve
# its trunk's name on 127.0.0.1; unset = no line, byte for byte.
# switch / deploy / stageb-back restart the brain: run from inside it (a session's shell), they go on in
# a unit of their own (log: ~/.local/share/yggdrasil/hub/logs/switch.log).
#
# Config (mode 600, made once by hand from the old stack's state — see NOTES.md):
#   ~/.config/yggdrasil/hub/{app-public.env,app-tailnet.env,brain.env,bridge-public.toml,voice-agent.env,
#                            admin-token,peer-token}   (brain.env: the preview's, YGG_ROOT_NAME=omarchy,
#                            YGG_PEERS_FROM=http://127.0.0.1:4503/_roots, YGG_PEER_TOKEN)
#   data: ~/.cache/root-sim/preview/{data,librarian.db} (where they always were)
#   the voice agent's venv: state/voice-venv (uv sync --frozen in current/voice, UV_PROJECT_ENVIRONMENT)
#   ~/.local/share/yggdrasil/hub/state/{devices.json,bridge-dtls.json}
# Never run a plain install.sh on omarchy (AP-31): it would take the daily stack's files and ports.
set -euo pipefail
TREE=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
# rehearsal overrides (trunk v1, G4.4 sim/hub-switch-rehearsal.sh): unset, every one is today's value. A
# rehearsal runs throwaway units HUB_PREFIX-* (never hub-*) from its own HUB_HOME / HUB_CONF on its own ports.
HUB=${HUB_HOME:-$HOME/.local/share/yggdrasil/hub}
CONF=${HUB_CONF:-$HOME/.config/yggdrasil/hub}
UNITS=${HUB_UNITS:-$HOME/.config/systemd/user}
P=${HUB_PREFIX:-hub}
case $P in *[!a-z0-9]* | '' | [0-9]*) echo "hub-units: HUB_PREFIX: lower-case letters and digits" >&2; exit 1 ;; esac
NODE=${NODE:-$HOME/.local/share/mise/installs/node/26.8.1/bin/node}
OLD=$HOME/.local/state/trunk-preview
LOGS=$HUB/logs
PV=${HUB_PV:-$HOME/.cache/root-sim/preview}
ART=${HUB_ART:-$HOME/Work/root-coord-pwa/artifacts}   # the librarian's and the trunk meter's (a rehearsal: its own)
BRAIN=http://127.0.0.1:${HUB_BRAIN_PORT:-4101}
LIB_PORT=${HUB_LIBRARIAN_PORT:-4310} CCLIVE_PORT=${HUB_CCLIVE_PORT:-4320} TAILNET_PORT=${HUB_TAILNET_PORT:-8101}
PUBLIC_PORT=${HUB_PUBLIC_PORT:-4502} VOICE_PORT=${HUB_VOICE_PORT:-18084}
SIM=${HUB_SIM:-$HOME/.cache/root-sim}                                # cc-live's token and log
BACKUP_SH=${HUB_BACKUP:-$HOME/Work/tree-next/scripts/preview-backup.sh}
AP_URL=${HUB_AP_URL:-https://ap.veraldar.org}                         # the v0.9 public check
RESOLVE=()                                                            # curl --resolve for the public checks (rehearsal):
for r in ${HUB_RESOLVE:-}; do RESOLVE+=(--resolve "$r"); done          #   HUB_RESOLVE="name:port:addr …"

die() { echo "hub-units: $*" >&2; exit 1; }

# 12-17 (friction "status read as a go") + 12-18 (friction "a HOLD could not stop a deploy"): a session the
# coordinator HELD (`session_hold`, root/src/holds.rs) may not build a release or deploy — and a release
# cut by a held family is never deployed, by whoever runs the deploy (a sibling integrator included).
# Who is asking: the session this shell belongs to — YGGDRASIL_SESSION_ID, else (a shell that lost its
# env: sudo, env -i) the nearest ancestor process that carries it. A release remembers who cut it: BUILD
# `session=`. The brain says whether a hold covers a session (the session or any above it); a brain that
# does not answer (down, or older than the route) is not the end: <data>/holds.json and the session files
# are read directly. Nothing known = no hold: the owner's own shell, a recovery, an old release.
# A copy of this script from before the check cannot be refused — the hold stops its caller's TURN instead
# (tree.rs hold(), the abort path); `systemd-run` drops the env, so scripts/detach-job.sh passes it on.
session_id() {
  local p=$$ env_id
  if [ -n "${YGGDRASIL_SESSION_ID:-}" ]; then echo "$YGGDRASIL_SESSION_ID"; return 0; fi
  while [ "${p:-0}" -gt 1 ]; do
    env_id=$(tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | sed -n 's/^YGGDRASIL_SESSION_ID=//p' | head -n 1) || env_id=""
    if [ -n "$env_id" ]; then echo "$env_id"; return 0; fi
    p=$(sed 's/^.*) //' "/proc/$p/stat" 2>/dev/null | cut -d' ' -f2) || p=0
  done
  return 0
}

# the hold on a session (itself or any above it), straight from the brain's files
hold_on_disk() {
  python3 - "$PV/data" "$1" <<'PY' 2>/dev/null
import json, os, sys, time
d, sid = sys.argv[1:3]
try:
    by = {h["id"]: h for h in json.load(open(os.path.join(d, "holds.json")))["holds"]}
except Exception:
    sys.exit(0)
seen = set()
while sid and sid not in seen:
    if sid in by:
        h = by[sid]
        print("HELD by %s at %s: %s" % (h.get("by", "MAIN"), time.strftime("%H:%M", time.localtime(h.get("at", 0) / 1000)), h.get("reason", "")))
        break
    seen.add(sid)
    try:
        sid = json.load(open(os.path.join(d, "session", sid + ".json")))["info"].get("parentID")
    except Exception:
        break
PY
}

# hold_refuse WHAT SESSION… — dies when a hold covers any of the sessions
hold_refuse() {
  local what=$1 sid out msg
  shift
  for sid in "$@"; do
    [ -n "$sid" ] || continue
    msg=""
    if out=$(curl -s -m 5 "$BRAIN/holds?session=$sid" 2>/dev/null); then
      msg=$(printf '%s' "$out" | python3 -c 'import json,sys
d = json.load(sys.stdin)
print("-" if "holds" in d and not d.get("held") else (d.get("message") or "HELD") if d.get("held") else "")' 2>/dev/null) || msg=""
    else
      echo "hub-units: the brain did not answer the hold check — reading holds.json" >&2
    fi
    # no usable answer (down, or a brain without the route): the file the brain keeps
    [ -n "$msg" ] || msg=$(hold_on_disk "$sid")
    [ "$msg" != "-" ] || msg=""
    [ -z "$msg" ] || die "$msg ($what) — nothing was built or deployed. Only the owner's go lifts it (the coordinator: session_hold release)"
  done
}

# the session that cuts a release is written into its BUILD (`session=`); nothing known = no line
stamp_session() {
  local cutter
  cutter=$(session_id)
  if [ -n "$cutter" ]; then printf 'session=%s\n' "$cutter" >>"$1/BUILD"; fi
}

# hold_check [RELEASE-ID] — this session, and the session that cut the release (BUILD `session=`)
hold_check() {
  local rel=${1:-} cut=""
  [ -z "$rel" ] || cut=$(sed -n 's/^session=//p' "$HUB/releases/$rel/BUILD" 2>/dev/null | head -n 1) || true
  hold_refuse "this session" "$(session_id)"
  [ -z "$cut" ] || hold_refuse "release $rel was cut by a held session" "$cut"
  return 0
}

# What the app is built from, as one string: HEAD's branch/ tree (a content hash, not a date), plus a hash
# of anything dirty in branch/ (changes, untracked files), plus the node and the build mode. The stamp
# written beside a build (.next/APP_INPUT) and the one a release carries are this string.
app_input() {
  local t dirty=""
  t=$(git -C "$TREE" rev-parse HEAD:branch) || die "no branch/ tree in $TREE's HEAD"
  if [ -n "$(git -C "$TREE" status --porcelain=v1 -uall -- branch)" ]; then
    dirty=+dirty-$({
      git -C "$TREE" diff HEAD -- branch
      git -C "$TREE" ls-files -o --exclude-standard -z -- branch | (cd "$TREE" && xargs -0 -r sha256sum)
    } | sha256sum | cut -c1-12)
  fi
  printf '%s%s node=%s standalone' "$t" "$dirty" "$("$NODE" -v 2>/dev/null || echo ?)"
}

# The app, built from this tree. 2026-12-15: every release since 0037 packed the 00:33 `.next` that sat
# in the worktree, because `release` only checked that a build EXISTED — app fixes shipped "in history"
# and never reached a phone. A build is reused only when its stamp equals what the tree is now (content,
# never mtime); an unstamped or older build is thrown away and made again.
build_app() {
  local b="$TREE/branch" want have
  want=$(app_input)
  have=$(cat "$b/.next/APP_INPUT" 2>/dev/null || true)
  if [ "$have" = "$want" ] && [ -f "$b/.next/standalone/server.js" ]; then
    echo "hub-units: app build is current ($want)" >&2
    return 0
  fi
  echo "hub-units: building the app (${have:+was $have, }now $want)" >&2
  # all of .next goes, its cache too: webpack's persistent cache trusts file mtimes, and an edit made in the
  # second after an earlier build came back as the OLD module (rig sim/release-fresh-build.sh, step 1)
  rm -rf "$b/.next"
  (
    cd "$b"
    export PATH="$(dirname "$NODE"):$PATH"
    if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then npm ci; fi
    NEXT_OUTPUT=standalone npx next build
  ) >&2 || die "the app build failed (cd $b && NEXT_OUTPUT=standalone npx next build)"
  [ -f "$b/.next/standalone/server.js" ] || die "the app build left no .next/standalone/server.js"
  printf '%s\n' "$want" >"$b/.next/APP_INPUT"
}

# brain and trunk: cargo knows its own inputs (sources, build.rs's git stamp) — ask it every release,
# a build that is current costs seconds. Never pack a binary only because one exists.
build_bins() {
  (cd "$TREE/root" && cargo build --release) >&2 || die "the brain build failed (cd $TREE/root && cargo build --release)"
  (cd "$TREE/trunk" && cargo build --release) >&2 || die "the trunk build failed (cd $TREE/trunk && cargo build --release)"
  [ -x "$TREE/root/target/release/yggdrasil" ] || die "cargo left no root/target/release/yggdrasil"
  [ -x "$TREE/trunk/target/release/trunk" ] || die "cargo left no trunk/target/release/trunk"
}

# verify-app <release dir>: the app a release carries was built from the branch/ tree of the commit the
# release names (BUILD: commit=, app_input=). Exit 0 = yes. A release cut before 12-15 has no stamp: no.
verify_app() {
  local r=$1 commit want got packed
  [ -f "$r/BUILD" ] || { echo "verify-app: $r has no BUILD file" >&2; return 1; }
  commit=$(sed -n 's/^commit=//p' "$r/BUILD")
  want=$(sed -n 's/^app_input=//p' "$r/BUILD")
  packed=$(cat "$r/app/.next/APP_INPUT" 2>/dev/null || true)
  [ -n "$want" ] && [ -n "$packed" ] || { echo "verify-app: $r carries no app stamp (cut before the fresh-build rule): its app build is unproven" >&2; return 1; }
  [ "$want" = "$packed" ] || { echo "verify-app: $r BUILD says app_input '$want' but the packed app was built from '$packed'" >&2; return 1; }
  got=$(git -C "$TREE" rev-parse "$commit:branch" 2>/dev/null || true)
  case $want in
    "$got"*) [ -n "$got" ] || { echo "verify-app: commit $commit is unknown in $TREE" >&2; return 1; } ;;
    *) echo "verify-app: the packed app was built from branch/ tree ${want%% *}, but $commit has ${got:-none}" >&2; return 1 ;;
  esac
  case $want in *+dirty-*) echo "verify-app: note — the app was built with uncommitted changes in branch/ ($want)" >&2 ;; esac
  return 0
}

release() {
  local b="$TREE/branch" id r
  hold_check
  build_bins
  build_app
  id=$(date +%Y%m%d-%H%M)-$(git -C "$TREE" rev-parse --short=8 HEAD)
  r=$HUB/releases/$id
  [ -e "$r" ] && die "$r exists"
  mkdir -p "$r/bin" "$r/app/.next"
  install -m755 "$TREE/root/target/release/yggdrasil" "$TREE/trunk/target/release/trunk" "$r/bin/"
  cp -a "$b/.next/standalone/." "$r/app/"
  cp -a "$b/.next/static" "$r/app/.next/static"
  cp -a "$b/.next/APP_INPUT" "$r/app/.next/APP_INPUT"
  cp -a "$b/public" "$b/artifacts-builtin" "$b/server.mjs" "$r/app/"
  rm -f "$r/app/server.js" # Next's own entry: ours is server.mjs (it stamps the peer address)
  cp -a "$TREE/root/extensions/librarian" "$r/librarian"
  cp -a "$TREE/root/cc-live" "$r/cc-live"
  (cd "$TREE" && git ls-files -z branch/voice | tar --null -cf - -T -) | tar -xf - -C "$r" && mv "$r/branch/voice" "$r/voice" && rmdir "$r/branch"
  # the trunk meter's reader (morning page, alerts, release check): run from the release
  install -D -m755 "$TREE/scripts/trunk-report.py" "$r/scripts/trunk-report.py"
  # the release plan (hub-release-plan.timer) and what it is made of
  install -D -m755 -t "$r/scripts" "$TREE/scripts/release-plan.py" "$TREE/scripts/release-note.py" "$TREE/scripts/routes-live.py"
  # heavy jobs of any repo on this machine (board routing) run through the release's copy
  install -D -m755 "$TREE/scripts/heavy.sh" "$r/scripts/heavy.sh"
  # a symlink copied from the build tree that resolves outside the release dangles there: a worktree
  # that borrows another worktree's node_modules (`ln -sfn ../other/branch/node_modules
  # branch/node_modules`) passes the link through Next's standalone output and `cp -a` keeps it a
  # link — the release's app then cannot find 'next', hub-app dies at every start, the deploy fails
  # its health check and rolls back, and the rollback restarts the brain (2026-12-13 10:18 and
  # 10:20: two turn-cutting restarts from one symlink). Refuse the build and take the half release
  # with it. A link that stays inside the release is fine.
  local badlink=() t p
  while IFS= read -r -d '' p; do
    t=$(readlink -f "$p" || true)
    if [ -z "$t" ] || [ "${t#"$r"}" = "$t" ]; then badlink+=("  $p -> $(readlink "$p")"); fi
  done < <(find "$r" -type l -print0)
  if [ ${#badlink[@]} -gt 0 ]; then
    rm -rf "$r"
    die "release would embed a symlink pointing outside itself (it would dangle there):
$(printf '%s\n' "${badlink[@]}")
  build the app's modules for real, no link into another worktree:
  (cd $b && rm -f node_modules && npm ci && NEXT_OUTPUT=standalone npx next build)"
  fi
  printf 'id=%s\ncommit=%s\nbuilt=%s\napp_build_id=%s\napp_input=%s\n' "$id" "$(git -C "$TREE" rev-parse HEAD)" "$(date -Is)" "$(cat "$b/.next/BUILD_ID")" "$(cat "$b/.next/APP_INPUT")" >"$r/BUILD"
  # who cut it (12-18): a hold on that session's family refuses this release's deploy, whoever runs it
  stamp_session "$r"
  # the guard: what was just packed must be the app of the commit this release names — never a release
  # whose history has the app fix and whose chunks do not
  if ! verify_app "$r"; then rm -rf "$r"; die "the packed app is not the app of $(git -C "$TREE" rev-parse --short=8 HEAD): release removed"; fi
  door_gate "$r" || { rm -rf "$r"; die "the door gate failed: release $id removed (a typed message from this app would not reach the brain as the owner's)"; }
  chmod -R go-w "$r"
  echo "$id"
}

# 12-18 (friction dropped_turn:7089): the PACKED app over the PACKED brain — an owner send through the app
# must come out owner-marked. 12-15's releases 0826/0902 paired a brain that requires the door's secret
# with an app that never sent it; the gates (cargo tests, tree-e2e) add the header themselves and stayed
# green, and for 5 hours the owner's messages were stored as "a local script". sim/door-gate.py boots the
# release's own brain and app copy on free ports (~5 s), sends through the app, checks the stored turn, and
# runs a negative control (an app with no secret must land as a script) so a green means the check can fail.
# HUB_TEST_SKIP_DOOR_GATE=1 is for the rehearsal rigs whose "releases" are stubs; it is printed when used.
door_gate() {
  local r=$1 t0
  if [ "${HUB_TEST_SKIP_DOOR_GATE:-}" = 1 ]; then echo "hub-units: door gate SKIPPED (HUB_TEST_SKIP_DOOR_GATE=1, a rehearsal)" >&2; return 0; fi
  [ -f "$TREE/sim/door-gate.py" ] || { echo "hub-units: no $TREE/sim/door-gate.py" >&2; return 1; }
  t0=$(date +%s)
  python3 "$TREE/sim/door-gate.py" --bin "$r/bin/yggdrasil" --app "$r/app" >&2 || return 1
  echo "hub-units: door gate green ($(( $(date +%s) - t0 )) s)" >&2
}

# CPUWeight (12-27): builds and test rigs on this box run in units of their own at the default 100, as many as there
# are sessions, and the live units had the same: at load 70 the owner's voice agent waited 11-14 % of its time and
# heard slower than he spoke ("VAD inference is slower than realtime"). A weight counts only when the box is full.
# The voice first, then what carries it, then the brain (its unit also holds the sessions' own commands).
# MemorySwapMax=0 for the voice agent (12-27): two thirds of it lay in swap (543 of 809 MB), so each room first read its
# helper back from disk. Squeezed on a rig, the first use took 0.43 s from swap and 0.22 s without. It holds ~0.3 GB.
render() {
  mkdir -p "$UNITS" "$LOGS"
  local bridge_binds=""
  for b in ${HUB_BRIDGE_BINDS:-}; do bridge_binds+=$'\nBindReadOnlyPaths='"$b"; done
  # beside app.slice, not under it: systemd-oomd kills inside app.slice only (see "Memory" above)
  cat >"$UNITS/$P.slice" <<EOF
[Unit]
Description=yggdrasil home root: the hub's services, out of systemd-oomd's reach (it kills in app.slice)

[Slice]
# the units' own CPUWeights count against each other only; this one is the hub against everything in app.slice (100: all
# builds and rigs together), level with the desktop's own session.slice
CPUWeight=500
EOF
  # YGG_ENV_FILE (R1231-49): a model set for the home root is saved to the file the brain starts from. Unnamed,
  # it went to ~/.config/yggdrasil/yggdrasil.env, which the brain's unit never loads. The apps name the same file
  # (they read the model server's address in it). A line in a unit's own env file still wins: EnvironmentFile=
  # beats Environment=.
  local model_file="Environment=\"YGG_ENV_FILE=$CONF/brain.env\""
  cat >"$UNITS/$P-app.service" <<EOF
[Unit]
Description=yggdrasil home root: the public app (ap.veraldar.org, devices mode) → brain :4101
After=network-online.target

[Service]
Slice=$P.slice
WorkingDirectory=$HUB/current/app
EnvironmentFile=$CONF/app-public.env
$model_file
CPUWeight=500
ExecStart=$NODE server.mjs
Restart=on-failure
RestartSec=3
StandardOutput=append:$LOGS/app.log
StandardError=append:$LOGS/app.log

[Install]
WantedBy=default.target
EOF
  cat >"$UNITS/$P-bridge.service" <<EOF
[Unit]
Description=yggdrasil home root: the bridge to the trunk (ap.veraldar.org) — app, voice, root links
After=network-online.target $P-app.service

[Service]$bridge_binds
Slice=$P.slice
CPUWeight=500
ExecStart=$HUB/current/bin/trunk bridge -c $CONF/bridge-public.toml
Restart=on-failure
RestartSec=3
StandardOutput=append:$LOGS/bridge.log
StandardError=append:$LOGS/bridge.log

[Install]
WantedBy=default.target
EOF
  # the home root's WireGuard node (root ↔ root, trunk/src/wg.rs): started and enabled by `wg-on`
  cat >"$UNITS/$P-wg.service" <<EOF
[Unit]
Description=yggdrasil home root: its WireGuard node (brain-to-brain calls between roots, end to end)
After=$P-bridge.service

[Service]
Slice=$P.slice
CPUWeight=500
ExecStart=$HUB/current/bin/trunk wg -c $CONF/wg-hub.toml
Restart=on-failure
RestartSec=3
StandardOutput=append:$LOGS/wg.log
StandardError=append:$LOGS/wg.log

[Install]
WantedBy=default.target
EOF
  # the voice agent (LiveKit worker → the brain). AGENT_LOAD=off in its env: the load LiveKit is told
  # is the whole login's cpu, so a busy box (sessions building) read as a full worker and no call was
  # answered (11-19: load 26 on 16 cores, the mic dead on both doors)
  cat >"$UNITS/$P-voice-agent.service" <<EOF
[Unit]
Description=yggdrasil home root: the voice agent (hold to talk) → brain :4101
After=network-online.target

[Service]
Slice=$P.slice
WorkingDirectory=$HUB/current/voice
EnvironmentFile=$CONF/voice-agent.env
CPUWeight=1000
MemorySwapMax=0
ExecStart=$HUB/state/voice-venv/bin/python agent.py start
Restart=on-failure
RestartSec=3
StandardOutput=append:$LOGS/voice-agent.log
StandardError=append:$LOGS/voice-agent.log

[Install]
WantedBy=default.target
EOF
  # the tailnet door (:8447 → :8101): the same release, BIFROST_AUTH=tailnet; replaces the transient
  # rc-preview-pwa that served the git worktree itself
  cat >"$UNITS/$P-app-tailnet.service" <<EOF
[Unit]
Description=yggdrasil home root: the tailnet app (:8447 → :8101) → brain :4101
After=network-online.target

[Service]
Slice=$P.slice
WorkingDirectory=$HUB/current/app
EnvironmentFile=$CONF/app-tailnet.env
$model_file
CPUWeight=500
ExecStart=$NODE server.mjs
Restart=on-failure
RestartSec=3
StandardOutput=append:$LOGS/app-tailnet.log
StandardError=append:$LOGS/app-tailnet.log

[Install]
WantedBy=default.target
EOF
  # the brain: the preview's data where it always was; a stop drains first (short turns finish, the
  # rest is sent again once by the next start — C5)
  cat >"$UNITS/$P-brain.service" <<EOF
[Unit]
Description=yggdrasil home root: the brain (root omarchy, :4101) — MAIN and the sessions
After=network-online.target

[Service]
Slice=$P.slice
WorkingDirectory=%h
EnvironmentFile=$CONF/brain.env
$model_file
CPUWeight=300
ExecStart=$HUB/current/bin/yggdrasil
OOMPolicy=continue
OOMScoreAdjust=100
MemoryMax=${HUB_BRAIN_MEM:-20G}
MemorySwapMax=${HUB_BRAIN_SWAP:-4G}
ExecStop=-/usr/bin/curl -s --connect-timeout 2 -m 70 -X POST $BRAIN/admin/drain -H 'Content-Type: application/json' -d '{"max_s": 60}'
TimeoutStopSec=90
Restart=always
RestartSec=2
StandardOutput=append:$PV/brain.log
StandardError=append:$PV/brain.log

[Install]
WantedBy=default.target
EOF
  cat >"$UNITS/$P-librarian.service" <<EOF
[Unit]
Description=yggdrasil home root: the librarian (search and memory, :4310)
After=$P-brain.service

[Service]
Slice=$P.slice
ExecStart=/usr/bin/python3 $HUB/current/librarian/librarian.py --root $BRAIN --port $LIB_PORT --db $PV/librarian.db --artifacts $ART
Restart=on-failure
RestartSec=3
StandardOutput=append:$PV/librarian.log
StandardError=append:$PV/librarian.log

[Install]
WantedBy=default.target
EOF
  cat >"$UNITS/$P-cclive.service" <<EOF
[Unit]
Description=yggdrasil home root: the live helper (the owner's terminal sessions, :4320)

[Service]
Slice=$P.slice
WorkingDirectory=%h
Environment=HOME=%h PATH=%h/.local/share/mise/shims:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/python3 $HUB/current/cc-live/cc_live.py --port $CCLIVE_PORT --token-file $SIM/cc-live.token --claude $HOME/.local/share/mise/shims/claude --live-file $PV/harness-live.json
Restart=on-failure
RestartSec=3
StandardOutput=append:$SIM/cc-live-preview.log
StandardError=append:$SIM/cc-live-preview.log

[Install]
WantedBy=default.target
EOF
  # the trunk meter's reader (trunk observability, proposal v2): the morning page at 07:00 (filed in
  # MAIN's inbox as one line + the link) and a watcher every 5 min (an outage, a theft signal, a slow
  # revoke -> one line in MAIN's inbox, each incident once). Read-only on the meter's files. A post is
  # never a transcript turn, but each costs one digest call on the brain's model and may wake MAIN.
  local t cmd when
  for t in report watch; do
    cmd="day --post"; when="OnCalendar=*-*-* 07:00:00"
    [ "$t" = watch ] && cmd="watch --post" && when="OnCalendar=*:0/5"
    cat >"$UNITS/$P-trunk-$t.service" <<EOF
[Unit]
Description=yggdrasil home root: the trunk meter's $t (scripts/trunk-report.py $cmd)
# a release without the reader (a way back to an older one) skips cleanly, it never fails
ConditionPathExists=$HUB/current/scripts/trunk-report.py

[Service]
Type=oneshot
Environment=TRUNK_REPORT_ART=$ART
ExecStart=/usr/bin/python3 $HUB/current/scripts/trunk-report.py $cmd
StandardOutput=append:$LOGS/trunk-report.log
StandardError=append:$LOGS/trunk-report.log
EOF
    cat >"$UNITS/$P-trunk-$t.timer" <<EOF
[Unit]
Description=yggdrasil home root: the trunk meter's $t

[Timer]
$when

[Install]
WantedBy=timers.target
EOF
  done
  # the release plan: one look a minute. It writes <data>/release-plan/view.json (the `releases` app) and wakes the
  # integrator when a repair is ready or the night begins
  cat >"$UNITS/$P-release-plan.service" <<EOF
[Unit]
Description=yggdrasil home root: the release plan's look (scripts/release-plan.py scan)
ConditionPathExists=$HUB/current/scripts/release-plan.py

[Service]
Type=oneshot
Environment=HUB_HOME=$HUB RELEASE_PLAN_DATA=$PV/data RELEASE_PLAN_ART=$ART YGG_BRAIN_URL=$BRAIN RELEASE_PLAN_APP=http://127.0.0.1:$TAILNET_PORT
ExecStart=/usr/bin/python3 -B $HUB/current/scripts/release-plan.py scan
TimeoutStartSec=120
Nice=10
StandardOutput=append:$LOGS/release-plan.log
StandardError=append:$LOGS/release-plan.log
EOF
  cat >"$UNITS/$P-release-plan.timer" <<EOF
[Unit]
Description=yggdrasil home root: the release plan's look, every minute

[Timer]
OnCalendar=*:0/1
AccuracySec=1s

[Install]
WantedBy=timers.target
EOF
  systemctl --user daemon-reload
  # only the live hub keeps a plan: a rehearsal has no owner and no integrator to wake
  if [ "$P" = hub ] && [ -f "$HUB/current/scripts/release-plan.py" ]; then
    systemctl --user enable -q --now $P-release-plan.timer || true
  else
    systemctl --user disable -q --now $P-release-plan.timer 2>/dev/null || true
  fi
  if [ -f "$HUB/current/scripts/trunk-report.py" ]; then
    systemctl --user enable -q --now $P-trunk-report.timer $P-trunk-watch.timer || true
  else
    systemctl --user disable -q --now $P-trunk-report.timer $P-trunk-watch.timer 2>/dev/null || true
  fi
  echo "rendered: $P-brain $P-librarian $P-cclive $P-voice-agent $P-app $P-app-tailnet $P-bridge $P-trunk-{report,watch}.timer"
}

wait_http() { for _ in $(seq 1 60); do curl -sf -m 2 -o /dev/null "$1" && return 0; sleep 0.5; done; return 1; }

public_up() {
  [ -L "$HUB/current" ] || die "no $HUB/current (hub-units.sh release, then ln -sfn releases/<id> current)"
  render
  # the access point keeps one bridge link: the old one goes first (its files stay: public-back)
  for u in trunk-preview-bridge trunk-preview-app; do systemctl --user stop "$u" 2>/dev/null || true; done
  systemctl --user restart $P-voice-agent
  systemctl --user restart $P-app
  wait_http http://127.0.0.1:$PUBLIC_PORT/api/build || die "$P-app did not answer on :$PUBLIC_PORT (log: $LOGS/app.log)"
  systemctl --user restart $P-bridge
  sleep 3
  status
}

ALL="$P-brain $P-librarian $P-cclive $P-voice-agent $P-app $P-app-tailnet $P-bridge"
# the root ↔ root leg (AP-10), beside the bridge's ports (4503 http, 4504 root-link, 4505 media): the
# node's front door (the brain's only way to other roots), its udp, the bridge's relay socket — loopback
WG_HTTP=${HUB_WG_HTTP:-4506} WG_UDP=${HUB_WG_UDP:-4507} WG_RELAY=${HUB_WG_RELAY:-4508}
WG_FILES="bridge-public.toml brain.env app-public.env app-tailnet.env"

# run from a session inside the brain, stopping the brain would kill this script half-way: go on in
# a unit of its own (the same rule as preview-up.sh)
detach() {
  if [ -z "${HUB_UNITS_DETACHED:-}" ] && grep -qE "/($P-brain|rootsim-preview)\.service" /proc/self/cgroup 2>/dev/null; then
    mkdir -p "$LOGS"
    local pass=() v
    for v in HUB_HOME HUB_CONF HUB_UNITS HUB_PREFIX HUB_PUBLIC_URL HUB_AP_URL HUB_RESOLVE HUB_HEALTH HUB_BACKUP HUB_SIM \
             HUB_BRIDGE_BINDS HUB_BRAIN_PORT HUB_LIBRARIAN_PORT HUB_CCLIVE_PORT HUB_TAILNET_PORT HUB_PUBLIC_PORT \
             HUB_VOICE_PORT HUB_WG_HTTP HUB_WG_UDP HUB_WG_RELAY HUB_TRUNK_STATE HUB_PV HUB_ART HUB_BRAIN_MEM HUB_BRAIN_SWAP \
             YGGDRASIL_SESSION_ID; do
      if [ -n "${!v:-}" ]; then pass+=("--setenv=$v=${!v}"); fi
    done
    systemd-run --user --unit "$P-units-$1-$(date +%s)-$$" --collect -q -p "StandardOutput=append:$LOGS/switch.log" \
      -p "StandardError=append:$LOGS/switch.log" --setenv=HUB_UNITS_DETACHED=1 "${pass[@]}" bash "$(readlink -f "$0")" "$@"
    echo "goes on outside this session (the brain restarts; this turn ends with it) — log: $LOGS/switch.log"
    exit 0
  fi
  echo "== $(date -Is) hub-units $*"
}

# door_claims_ok <GET /root body>: 0 when the brain counts no owner send without the door header since
# it started, or when it does not report the counter; 1 when it counts any (the deploy rolls back)
door_claims_ok() {
  printf '%s' "$1" | python3 -c 'import json,sys
d = json.load(sys.stdin)
sys.exit(1 if (d.get("door") or {}).get("owner_claims_without_header") else 0)'
}

# every door answers: the brain (its name, MAIN), the librarian, the live helper, both apps (voice on
# the tailnet one), the public door end to end (access point → bridge → app), the voice agent
health() {
  local ok=0 tok out code
  # chk "what" command…  — a failing check never aborts the script (set -e), it is counted
  chk() { local what=$1; shift; if "$@" >/dev/null 2>&1; then echo "  ok   $what"; else echo "  FAIL $what"; ok=1; fi; }
  has() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }
  for _ in $(seq 1 60); do curl -sf -m 2 -o /dev/null "$BRAIN/root" && break; sleep 1; done
  out=$(curl -sf -m 5 "$BRAIN/root" || true)
  chk "brain :${BRAIN##*:} is root omarchy" has "$out" '"name":"omarchy"'
  # 12-18: an owner-marked send that reached the brain with no door header = a stale app in front of it
  # (the counter is per brain process, so it counts what happened since THIS start). A brain without
  # the field (the release before this check, on a rollback) is not a failure.
  chk "no owner send reached the brain without the door header (GET /root door)" door_claims_ok "$out"
  # …and the app that is to speak for the owner carries the header at all (no live turn needed)
  if [ -d "$HUB/current/app/.next/server" ]; then
    chk "the app in current/ sends the door header (x-ygg-door in its server code)" grep -rqF x-ygg-door "$HUB/current/app/.next/server"
  fi
  out=$(curl -sf -m 10 "$BRAIN/session" || true)
  chk "brain: MAIN is there" has "$out" '[MAIN]'
  for _ in $(seq 1 30); do out=$(curl -sf -m 3 "$BRAIN/extensions" || true); has "$out" '"up":true' && break; sleep 1; done
  chk "librarian :$LIB_PORT up (as the brain sees it)" has "$out" '"up":true'
  tok=$(cat "$SIM/cc-live.token" 2>/dev/null || true)
  for _ in $(seq 1 20); do curl -sf -m 3 -o /dev/null -H "x-cc-live-token: $tok" http://127.0.0.1:$CCLIVE_PORT/sessions && break; sleep 1; done
  chk "live helper :$CCLIVE_PORT" curl -sf -m 5 -o /dev/null -H "x-cc-live-token: $tok" http://127.0.0.1:$CCLIVE_PORT/sessions
  for _ in $(seq 1 30); do curl -sf -m 2 -o /dev/null http://127.0.0.1:$TAILNET_PORT/api/build && curl -sf -m 2 -o /dev/null http://127.0.0.1:$PUBLIC_PORT/api/build && break; sleep 1; done
  chk "app :$TAILNET_PORT (tailnet)" curl -sf -m 5 -o /dev/null http://127.0.0.1:$TAILNET_PORT/api/build
  out=$(curl -sf -m 5 http://127.0.0.1:$TAILNET_PORT/api/token || true)
  chk "app :$TAILNET_PORT voice available" has "$out" available
  chk "app :$PUBLIC_PORT (public)" curl -sf -m 5 -o /dev/null http://127.0.0.1:$PUBLIC_PORT/api/build
  if [ "$(health_profile)" = v1 ]; then health_public_v1; else
  # 200 from outside = access point → the bridge's channel → the public app (503 = no bridge link)
  code=000
  for _ in $(seq 1 40); do code=$(curl "${RESOLVE[@]}" -s -o /dev/null -w '%{http_code}' -m 8 "$AP_URL/" || true); [ "$code" = 200 ] && break; sleep 1; done
  chk "ap.veraldar.org answers through the bridge ($code)" test "$code" = 200
  fi
  for _ in $(seq 1 60); do curl -sf -m 2 -o /dev/null http://127.0.0.1:$VOICE_PORT/ && break; sleep 1; done
  chk "voice agent up (its worker answers on :$VOICE_PORT)" curl -sf -m 5 -o /dev/null http://127.0.0.1:$VOICE_PORT/
  if systemctl --user is-enabled -q $P-wg 2>/dev/null; then
    for _ in $(seq 1 20); do curl -sf -m 2 -o /dev/null "http://127.0.0.1:$WG_HTTP/_wg" && break; sleep 1; done
    chk "WireGuard node :$WG_HTTP (root ↔ root)" curl -sf -m 5 -o /dev/null "http://127.0.0.1:$WG_HTTP/_wg"
    chk "…and it lists the roots for the brain" curl -sf -m 5 -o /dev/null "http://127.0.0.1:$WG_HTTP/_wg/_roots"
  fi
  return $ok
}

# the transient units as they ran before stage B (11-20), put back
stageb_back() {
  echo "-- back to the transient units"
  local u rc=0
  for u in $P-brain $P-librarian $P-cclive; do systemctl --user disable --now "$u" 2>/dev/null || true; done
  # the tailnet app talks to the preview's voice agent again
  sed -i 's/^AGENT_NAME=.*/AGENT_NAME=bifrost-preview/' "$CONF/app-tailnet.env" || true
  systemctl --user restart $P-app-tailnet || true
  # brain + librarian + live helper the old way (its env from the saved brain.env: the unit is gone)
  PREVIEW_UP_DETACHED=1 DRAIN_S=1 "$HOME/Work/tree-next/scripts/preview-up.sh" "$PV/bin/yggdrasil" || rc=1
  if ! systemctl --user is-active -q rc-preview-agent; then
    systemctl --user reset-failed rc-preview-agent 2>/dev/null || true
    systemd-run --user --unit rc-preview-agent --collect -q -p WorkingDirectory="$HOME/.cache/root-sim/preview-agent-code" \
      -p EnvironmentFile="$HOME/.cache/root-sim/preview-agent.env" -p "StandardOutput=append:$HOME/.cache/root-sim/preview-agent.log" \
      -p "StandardError=append:$HOME/.cache/root-sim/preview-agent.log" "$HOME/.local/share/mise/installs/uv/latest/.mise-bins/uv" run agent.py start || rc=1
  fi
  if [ "$rc" != 0 ] || ! curl -sf -m 5 -o /dev/null "$BRAIN/root"; then
    echo "!! THE WAY BACK FAILED: no brain on :4101. By hand: systemctl --user disable --now hub-brain; ~/Work/tree-next/scripts/preview-up.sh $PV/bin/yggdrasil"
  fi
  status || true
}

switch() {
  detach switch
  local f resp
  # everything it needs, checked BEFORE anything stops
  [ -L "$HUB/current" ] || die "no release (current)"
  for f in "$CONF/brain.env" "$CONF/app-tailnet.env" "$CONF/app-public.env" "$CONF/voice-agent.env" "$CONF/bridge-public.toml" \
           "$HUB/current/bin/yggdrasil" "$HUB/current/librarian/librarian.py" "$HUB/current/cc-live/cc_live.py" \
           "$HUB/state/voice-venv/bin/python" "$PV/bin/yggdrasil" "$PV/brain.env" "$HOME/Work/tree-next/scripts/preview-up.sh"; do
    [ -s "$f" ] || die "missing $f — nothing was touched"
  done
  curl -sf -m 5 -o /dev/null "$BRAIN/root" || die "the brain does not answer now — nothing was touched"
  render
  "$BACKUP_SH" || echo "backup failed — going on"
  resp=$(curl -s -m 70 -X POST "$BRAIN/admin/drain" -H 'Content-Type: application/json' -d '{"max_s": 60}' || true)
  echo "-- drain: ${resp:0:300}"
  systemctl --user stop rootsim-preview rc-preview-librarian rc-preview-cclive rc-preview-agent 2>/dev/null || true
  # from here on no brain runs: every failure goes the way back
  if ! switch_on; then
    echo "== STAGE B: a step failed — putting the old units back"
    stageb_back
    exit 1
  fi
  echo "-- health"
  if health; then
    loginctl enable-linger "$(id -un)" && echo "-- linger: $(loginctl show-user "$(id -un)" -p Linger)" || echo "-- linger NOT set (loginctl enable-linger $(id -un))"
    echo "== STAGE B: switched, healthy"
    status || true
  else
    echo "== STAGE B: health check failed — putting the old units back"
    stageb_back
    exit 1
  fi
}

# the hub units on (called with the old brain stopped; any failed step = false)
switch_on() {
  local u
  # one voice agent for both doors (AGENT_LOAD=off: a busy box no longer refuses calls)
  sed -i 's/^AGENT_NAME=.*/AGENT_NAME=bifrost-hub/' "$CONF/app-tailnet.env" || return 1
  systemctl --user enable -q $ALL || return 1
  systemctl --user restart $P-brain || return 1
  systemctl --user restart $P-librarian $P-cclive || return 1
  systemctl --user restart $P-app-tailnet || return 1
  for u in $P-voice-agent $P-app $P-bridge; do
    systemctl --user is-active -q "$u" || systemctl --user start "$u" || return 1
  done
  return 0
}

# the tailnet app onto the release (rc-preview-pwa stopped; its way back: tailnet-back)
tailnet_up() {
  render
  systemctl --user stop rc-preview-pwa 2>/dev/null || true
  systemctl --user restart $P-app-tailnet
  wait_http http://127.0.0.1:$TAILNET_PORT/api/build || { echo "$P-app-tailnet did not answer: back to rc-preview-pwa" >&2; tailnet_back; exit 1; }
  status
}

# rc-preview-pwa is transient (gone once stopped): recreated exactly as it ran on 11-20
tailnet_back() {
  systemctl --user stop $P-app-tailnet 2>/dev/null || true
  systemctl --user reset-failed rc-preview-pwa 2>/dev/null || true
  systemctl --user is-active -q rc-preview-pwa || systemd-run --user --unit rc-preview-pwa --collect -q \
    -p WorkingDirectory="$HOME/Work/tree-next/branch" -p EnvironmentFile="$HOME/.cache/root-sim/preview.env" \
    --setenv=NODE_ENV=production --setenv=ARTIFACTS_DIR="$HOME/Work/root-coord-pwa/artifacts" \
    "$NODE" node_modules/next/dist/bin/next start -p 8101 -H 127.0.0.1
  wait_http http://127.0.0.1:8101/api/build && echo "rc-preview-pwa back on :8101"
}

# one line per switch in $LOGS/deploys.jsonl: when `current` moved (switch_ms) and when the units
# answered the health check again (up_ms, now). The release check (trunk-report.py) cuts every
# switch→up out of the hours it compares: requests refused while units restart are no regression.
deploy_record() {
  local id=$1 switch_ms=$2 ok=$3 what=$4
  mkdir -p "$LOGS" 2>/dev/null || true
  printf '{"id":"%s","switch_ms":%s,"up_ms":%s,"ok":%s,"what":"%s"}\n' "$id" "$switch_ms" "$(date +%s%3N)" "$ok" "$what" >>"$LOGS/deploys.jsonl" || true
}

# a new release behind every hub unit that is running: `current` moves, the units restart, and if
# an app does not answer `current` goes back (the brain is preview-up.sh's, until stage B)
# door_token_file — ~/.config/yggdrasil/door-token (0600), made when missing: the one secret the
# brain counts an owner's mark by (x-ygg-door). Same file the brain, the app and the voice agent
# read by default; never printed, never rotated here.
door_token_file() {
  local f="${YGG_DOOR_TOKEN_FILE:-$HOME/.config/yggdrasil/door-token}"
  [ -s "$f" ] && return 0
  mkdir -p "$(dirname "$f")"
  (umask 077; head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' | sed 's/^/door-/' > "$f.tmp.$$" && echo >> "$f.tmp.$$" && mv -n "$f.tmp.$$" "$f"; rm -f "$f.tmp.$$")
  echo "-- the door's secret: $f"
}

# plan_check ID — the owner's rule: nothing ships with a red, unfinished or missing check, and nothing that is on hold in
# the `releases` app. scripts/release-plan.py says so; without a plan on this root (a rehearsal) there is nothing to ask
plan_check() {
  local sha out
  [ -d "$PV/data/release-plan" ] && [ -f "$TREE/scripts/release-plan.py" ] || return 0
  sha=$(rel_commit "$1")
  [ -n "$sha" ] || die "release $1 names no commit — nothing was deployed"
  out=$(HUB_HOME="$HUB" RELEASE_PLAN_DATA="$PV/data" RELEASE_PLAN_TREE="${HUB_PLAN_TREE:-$TREE}" python3 -B "$TREE/scripts/release-plan.py" may-ship "$sha" 2>&1) ||
    die "${out:-the release plan did not answer} — nothing was deployed"
}

deploy() {
  local id=${1:?release id} prev u brain=0 bad=0 only
  hold_check "$id"
  shift
  only=" $* "
  [ -d "$HUB/releases/$id" ] || die "no release $id"
  [ -x "$HUB/releases/$id/bin/yggdrasil" ] || die "release $id has no brain"
  for u in "$@"; do case " $ALL $P-wg " in *" $u "*) ;; *) die "unknown unit $u (one of: $ALL $P-wg)" ;; esac; done
  plan_check "$id"
  # only named units (e.g. `deploy <id> hub-voice-agent`): the brain keeps running, no turn is cut
  case "$only" in "  " | *" $P-brain "*) detach deploy "$id" "$@" ;; *) echo "== $(date -Is) hub-units deploy $id $*" ;; esac
  prev=$(readlink "$HUB/current" || true)
  local running=""
  for u in $ALL $P-wg; do
    systemctl --user is-active -q "$u" || continue
    case "$only" in "  " | *" $u "*) running="$running $u" ;; esac
  done
  case " $running " in *" $P-brain "*) brain=1 ;; esac
  local bk=""
  if [ "$brain" = 1 ]; then
    bk=$(backup_data)
    # a release may change the data when it starts (11-22): no way back without a backup — no deploy
    [ -n "$bk" ] || die "the backup failed — nothing was deployed"
    echo "-- the way back for the data: $bk"
  fi
  # 12-15: the door's secret (root/src/door.rs) exists before the first unit restarts, so the app
  # and the voice agent send it from their first call and the brain's first start reads it
  door_token_file
  # 12-18: from the switch to the end of the health check (and the rollback) a hold does not cut a turn: the
  # deploy's own rollback stays in charge (root/src/holds.rs `deploying`)
  if [ -d "$PV/data" ]; then
    printf '%s\n' "$id" >"$PV/data/deploying"
    trap 'rm -f "$PV/data/deploying"' EXIT
  fi
  ln -sfn "$HUB/releases/$id" "$HUB/current"
  local t_deploy
  t_deploy=$(date +%s%3N)
  render
  # the brain drains in its ExecStop; the others restart at once
  for u in $running; do systemctl --user restart "$u" || bad=1; done
  if [ "$bad" = 0 ]; then health || bad=1; fi
  if [ "$bad" = 1 ]; then
    echo "== deploy $id: failed — back to $prev"
    ln -sfn "$prev" "$HUB/current"
    render >/dev/null # the previous release's units (its trunk-meter timers, or none)
    systemctl --user stop "$P-trunk-release-check-*.timer" 2>/dev/null || true
    if [ "$brain" = 1 ]; then
      # the new release may have changed the sessions when it started: the old one gets them back as
      # it left them
      systemctl --user stop $P-brain || true
      restore_data "$bk" || echo "!! data NOT restored — the old release starts on what the new one left"
    fi
    for u in $running; do systemctl --user restart "$u" || true; done
    health || echo "!! the previous release does not pass the health check either"
    deploy_record "$id" "$t_deploy" false "deploy failed, back to ${prev##*/}:$running"
    exit 1
  fi
  deploy_record "$id" "$t_deploy" true "deploy:$running"
  # R1226-21: the brain keeps a route item open until its fix is live: tell it which are (report only)
  if [ -d "$PV/data" ]; then
    python3 "$TREE/scripts/routes-live.py" "$HUB" "$TREE" "$PV/data/routes-live.json" || echo "!! route items not marked live — run scripts/routes-live.py by hand"
  fi
  echo "== deploy $id: done"
  # the release check (report only): its first hour after the units answered again against the
  # hour before the switch, into MAIN's inbox
  if [ -f "$HUB/current/scripts/trunk-report.py" ]; then release_check_later "$id" "$t_deploy" || true; fi
  status || true
}

# release_check_later ID SWITCH_MS — the release check of ID, 62 minutes from now, at a fixed clock time.
# R1226-27: it was `--on-active=62min`, and systemd starts such a wait again at every `daemon-reload`,
# which every deploy runs (render): 12-25 evening's nine checks all came at 01:00:24, 62 min after the
# last reload. A calendar time survives a reload (sim/release-check-timer-e2e.sh).
release_check_later() {
  local id=$1 switch_ms=$2 now
  now=$(date +%s)
  systemd-run --user -q --on-calendar="@$((now + ${HUB_RELEASE_CHECK_S:-3720}))" --timer-property=AccuracySec=1s \
    --unit="$P-trunk-release-check-$now" \
    /usr/bin/python3 "$HUB/current/scripts/trunk-report.py" release-check "$id" "$switch_ms" --post
}

# the brain's data backed up; prints the backup's folder on its last line (empty: it failed)
backup_data() {
  local out
  out=$("$BACKUP_SH" 2>&1) || { echo "$out" >&2; echo; return 0; }
  echo "$out" >&2
  sed -n 's/^backup: \([^ ]*\) (.*/\1/p' <<<"$out" | tail -n 1
}

# the brain's sessions and its agents file put back from a backup (hub-brain must be stopped): a
# release may change them when it starts (11-22: roles + engines), and the release before it must
# find them as it left them. What was there is kept beside them (…undone-<time>), never deleted.
restore_data() {
  local bk=$1 t
  [ -n "$bk" ] && [ -s "$bk/sessions.tgz" ] || { echo "!! no backup to restore from (${bk:-none})"; return 1; }
  if [ -z "${HUB_PV:-}" ] && systemctl --user is-active -q $P-brain; then echo "!! $P-brain still runs: not restoring under it"; return 1; fi
  tar -tzf "$bk/sessions.tgz" >/dev/null 2>&1 || { echo "!! $bk/sessions.tgz is unreadable"; return 1; }
  t=$(date +%Y%m%d-%H%M%S)
  if [ -d "$PV/data/session" ]; then mv "$PV/data/session" "$PV/data/session.undone-$t" || return 1; fi
  if ! tar -C "$PV" -xzf "$bk/sessions.tgz"; then
    echo "!! restoring the sessions failed: the copy before is $PV/data/session.undone-$t"
    return 1
  fi
  if [ -f "$bk/agents.json" ]; then
    [ -f "$PV/agents.json" ] && cp -p "$PV/agents.json" "$PV/agents.json.undone-$t"
    cp -p "$bk/agents.json" "$PV/agents.json" || return 1
  fi
  echo "-- sessions and agents file restored from $bk (what was there: data/session.undone-$t, agents.json.undone-$t)"
}

# the way back, later and by hand: `current` → releases/<id>, the brain stopped, its data restored
# from <backup> (the folder the deploy printed), everything restarted, health
rollback() {
  local id=${1:?release id} bk=${2:?backup folder (~/.cache/root-sim/backups/<time>)} u
  [ -x "$HUB/releases/$id/bin/yggdrasil" ] || die "no release $id"
  [ -s "$bk/sessions.tgz" ] || die "no sessions.tgz in $bk"
  detach rollback "$id" "$bk"
  ln -sfn "$HUB/releases/$id" "$HUB/current"
  render
  systemctl --user stop "$P-trunk-release-check-*.timer" 2>/dev/null || true
  systemctl --user stop $P-brain
  restore_data "$bk" || { echo "!! data not restored: $P-brain stays stopped — look at $PV/data"; exit 1; }
  for u in $ALL $P-wg; do systemctl --user is-enabled -q "$u" 2>/dev/null && systemctl --user restart "$u"; done
  health || echo "!! the health check fails on $id too"
  echo "== rollback to $id: done"
  status || true
}

# ── the root ↔ root leg (AP-10) ──────────────────────────────────────────────────────────────────
# setenv FILE KEY VALUE — the line is replaced, or added; nothing else in the file moves
setenv() {
  local f=$1 k=$2 v=$3
  if grep -q "^$k=" "$f"; then
    grep -qxF "$k=$v" "$f" && return 0
    grep -v "^$k=" "$f" >"$f.tmp"; echo "$k=$v" >>"$f.tmp"; chmod 600 "$f.tmp"; mv "$f.tmp" "$f"
  else
    echo "$k=$v" >>"$f"
  fi
}

# what wg-on writes: the node's key and config, and its lines in the four files. Idempotent; it never
# prints a value
wg_files() {
  local roots=$HUB/state/roots.json
  umask 077 # brain.env holds the model key: its rewritten copy is never readable by others, not for a moment
  [ -f "$CONF/wg-hub.key" ] || "$HUB/current/bin/trunk" wg-key "$CONF/wg-hub.key" >/dev/null || return 1
  chmod 600 "$CONF/wg-hub.key"
  [ -s "$CONF/wg-hub.key.pub" ] || return 1
  cat >"$CONF/wg-hub.toml" <<EOF
# the home root's WireGuard node (hub-wg). Its key never leaves the file beside this one; its peers are
# the roots a paired phone approved (roots.json: pinned key, not removed, the approving phone still paired).
[wg]
key_file = "$CONF/wg-hub.key"
udp = "127.0.0.1:$WG_UDP"
relay = "127.0.0.1:$WG_RELAY"
http = "127.0.0.1:$WG_HTTP"
brain = "$BRAIN"
roots_file = "$roots"
devices_file = "$HUB/state/devices.json"
EOF
  chmod 600 "$CONF/wg-hub.toml"
  # the bridge relays the node's frames (ciphertext only) to and from the root links
  grep -q '^wg_relay' "$CONF/bridge-public.toml" ||
    sed -i "/^\[bridge\.root-link\]/a wg_relay = \"127.0.0.1:$WG_RELAY\"\nwg_local = \"127.0.0.1:$WG_UDP\"" "$CONF/bridge-public.toml"
  grep -q '^wg_relay' "$CONF/bridge-public.toml" || return 1
  # the brain learns the approved roots from the node and reaches each one inside its tunnel
  setenv "$CONF/brain.env" YGG_PEERS_FROM "http://127.0.0.1:$WG_HTTP/_wg/_roots"
  setenv "$CONF/brain.env" YGG_PEERS_VIA "http://127.0.0.1:$WG_HTTP/_wg/{id}"
  # the app pins a joining machine's key at approval and hands it the home node's; both doors share one
  # registry of roots (the roots sheet on :8447 removes from the same file)
  setenv "$CONF/app-public.env" BIFROST_WG_PUB_FILE "$CONF/wg-hub.key.pub"
  setenv "$CONF/app-public.env" BIFROST_ROOTS_FILE "$roots"
  setenv "$CONF/app-tailnet.env" BIFROST_ROOTS_FILE "$roots"
}

wg_restart() {
  local u bad=0
  systemctl --user daemon-reload
  # the bridge first (its relay socket), then the node, then the brain (it drains) and the apps
  systemctl --user restart $P-bridge || bad=1
  if [ "$1" = on ]; then
    systemctl --user enable -q $P-wg || bad=1
    systemctl --user restart $P-wg || bad=1
  else
    systemctl --user disable -q --now $P-wg 2>/dev/null || true
  fi
  for u in $P-brain $P-app $P-app-tailnet; do systemctl --user restart "$u" || bad=1; done
  return $bad
}

wg_restore() {
  local b=$1 f
  for f in $WG_FILES; do cp -p "$b/$f" "$CONF/$f" || return 1; done
}

wg_on() {
  local b f p bad=0
  [ -x "$HUB/current/bin/trunk" ] || die "no release in $HUB/current"
  for f in $WG_FILES; do [ -f "$CONF/$f" ] || die "no $CONF/$f"; done
  grep -q '^\[bridge\.root-link\]' "$CONF/bridge-public.toml" || die "bridge-public.toml has no [bridge.root-link]"
  if ! systemctl --user is-active -q $P-wg; then
    for p in $WG_HTTP $WG_UDP $WG_RELAY; do
      if ss -Hltnu 2>/dev/null | awk '{print $5}' | grep -q ":$p\$"; then die "port $p is taken"; fi
    done
  fi
  if [ "${1:-}" = --dry ]; then
    echo "would: make $CONF/wg-hub.key (if missing) and wg-hub.toml (node :$WG_HTTP, udp :$WG_UDP, relay :$WG_RELAY)"
    if grep -q '^wg_relay' "$CONF/bridge-public.toml"; then echo "bridge-public.toml: wg_relay is already there"
    else echo "bridge-public.toml [bridge.root-link]: + wg_relay, wg_local"; fi
    echo "brain.env: YGG_PEERS_FROM → the node's /_wg/_roots, + YGG_PEERS_VIA"
    echo "app-public.env: + BIFROST_WG_PUB_FILE, BIFROST_ROOTS_FILE · app-tailnet.env: + BIFROST_ROOTS_FILE"
    echo "restart: $P-bridge, $P-wg (new), $P-brain (drains), $P-app, $P-app-tailnet · then the health check"
    return 0
  fi
  detach wg-on
  b=$CONF/backup-wg-$(date +%Y%m%d-%H%M%S)
  mkdir -p "$b" && chmod 700 "$b"
  for f in $WG_FILES; do cp -p "$CONF/$f" "$b/$f"; done
  "$BACKUP_SH" || echo "backup failed — going on"
  wg_files || bad=1
  render
  if [ "$bad" = 0 ]; then wg_restart on || bad=1; fi
  if [ "$bad" = 0 ]; then health || bad=1; fi
  if [ "$bad" = 1 ]; then
    echo "== wg-on: failed — the settings from $b go back"
    wg_restore "$b" && wg_restart off
    health || echo "!! the old settings do not pass the health check either"
    exit 1
  fi
  echo "== wg-on: done — the home node's key: $(sed -n 's/^fingerprint = "\(.*\)"/\1/p' <<<"$("$HUB/current/bin/trunk" wg-key "$CONF/wg-hub.key" 2>/dev/null)")"
  status || true
}

wg_off() {
  local b
  b=$(ls -d "$CONF"/backup-wg-* 2>/dev/null | tail -n 1)
  [ -n "$b" ] || die "no backup-wg-* in $CONF"
  detach wg-off
  wg_restore "$b" && wg_restart off
  health
}

# ── trunk v1 (spec §11): the switchover, its way back, the v1 health profile ────────────────────────────
V1_FILES="app-public.env bridge-public.toml wg-hub.toml"   # what v1 changes in $CONF (rendered into $CONF/v1/)

# the v1 profile once the public app checks the trunk's tokens (HUB_HEALTH=v0|v1 forces one)
health_profile() {
  case "${HUB_HEALTH:-}" in v0 | v1) echo "$HUB_HEALTH"; return ;; esac
  if grep -qx 'BIFROST_AUTH=trunk' "$CONF/app-public.env" 2>/dev/null; then echo v1; else echo v0; fi
}
public_url() { echo "${HUB_PUBLIC_URL:-$(sed -n 's/^BIFROST_TRUNK_URL=//p' "$CONF/app-public.env" 2>/dev/null | tail -n 1)}"; }
trunk_state_file() { # the bridge's [trunk] state_file (C5), else state/trunk-state.json
  local f
  f=$(sed -n '/^\[trunk\]/,/^\[/s/^state_file *= *"\(.*\)"/\1/p' "$CONF/bridge-public.toml" 2>/dev/null | head -n 1)
  echo "${HUB_TRUNK_STATE:-${f:-$HUB/state/trunk-state.json}}"
}
link_up() { # FILE — trunk-state.json (C5): version 1, link up, written less than 30 s ago
  python3 -c 'import json, sys, time
d = json.load(open(sys.argv[1])); l = d.get("link") or {}
sys.exit(0 if d.get("version") == 1 and l.get("state") == "up" and 0 <= time.time() * 1000 - l.get("written", 0) < 30000 else 1)' "$1" 2>/dev/null
}
login_redirect() { # CODE REDIRECT_URL PUBLIC_URL — a 302 to the trunk's /login
  [ "$1" = 302 ] || return 1
  case $2 in "$3/login" | "$3/login?"*) return 0 ;; *) return 1 ;; esac
}
# v1's public door (spec §11 step 4), inside health(): its chk, has and ok
# A FRESH TRUNK IS HEALTHY TOO (the owner's 12-13 ruling: a fresh claim completes itself, no
# manual step): before anyone claims it, the real trunk answers /t/state 200 with claimed:false
# and / → 302 /claim (shell::page, mod.rs). Demand reachability + the door + the link — the
# CLAIMED law (claimed:true + 302 /login) applies only once the trunk answers claimed:true, so
# switch-v1's health no longer deadlocks a fresh install (its claim can only complete THROUGH
# the switched door; the old law failed health first and auto-restored v0 — the manual step).
health_public_v1() {
  local url st code=000 loc='' out='' claimed=0
  url=$(public_url)
  st=$(trunk_state_file)
  if [ -z "$url" ]; then echo "  FAIL v1: no public url (BIFROST_TRUNK_URL in app-public.env, or HUB_PUBLIC_URL)"; ok=1; return 0; fi
  for _ in $(seq 1 40); do out=$(curl "${RESOLVE[@]}" -sf -m 8 "$url/t/state" || true); has "$out" '"claimed"' && break; sleep 1; done
  if has "$out" '"claimed":true'; then claimed=1; fi
  if [ "$claimed" = 1 ]; then
    chk "$url/t/state → 200, claimed" has "$out" '"claimed":true'
  else
    chk "$url/t/state → 200 (claimed or fresh)" has "$out" '"claimed"'
  fi
  for _ in $(seq 1 20); do
    read -r code loc < <(curl "${RESOLVE[@]}" -s -o /dev/null -H 'Accept: text/html' -w '%{http_code} %{redirect_url}\n' -m 8 "$url/" || echo "000 -")
    [ "$code" = 302 ] && break
    sleep 1
  done
  if [ "$claimed" = 1 ]; then
    chk "$url/ → 302 /login ($code)" login_redirect "$code" "$loc" "$url"
  else
    case $loc in "$url/claim" | "$url/claim"?) chk "$url/ → 302 /claim, fresh ($code)" true ;; *) chk "$url/ → 302 /claim, fresh ($code)" false ;; esac
  fi
  for _ in $(seq 1 40); do link_up "$st" && break; sleep 1; done
  chk "the bridge's trunk link is up ($(basename "$st") written < 30 s ago)" link_up "$st"
}

rel_commit() { sed -n 's/^commit=//p' "$HUB/releases/$1/BUILD" 2>/dev/null | head -n 1; }
# R2: no switch and no way back without a green gate file for the commit (trunk/deploy/gate-check.sh, the LADDER
# stream's; until it is in this tree a stand-in that refuses)
gate() {
  if [ "${HUB_TEST_SKIP_GATE:-0}" = 1 ]; then
    if [ "$P" = hub ] || [ -z "${HUB_HOME:-}" ] || [ -z "${HUB_CONF:-}" ] || [ "$HUB" = "$HOME/.local/share/yggdrasil/hub" ] || [ "$CONF" = "$HOME/.config/yggdrasil/hub" ]; then
      die "HUB_TEST_SKIP_GATE=1 is for a rehearsal (its own HUB_PREFIX, HUB_HOME and HUB_CONF), never the live hub — nothing was changed"
    fi
    echo "-- TEST OVERRIDE: the gate check is SKIPPED (HUB_TEST_SKIP_GATE=1, rehearsal units $P-*) — every other step runs"
    return 0
  fi
  [ -n "${1:-}" ] || die "no commit to check (the release's BUILD has no commit=) — nothing was changed"
  if [ -f "$TREE/trunk/deploy/gate-check.sh" ]; then
    # shellcheck source=/dev/null
    . "$TREE/trunk/deploy/gate-check.sh"
  else
    gate_check() { echo "gate check: trunk/deploy/gate-check.sh (LADDER) is not in this tree yet — refusing" >&2; return 1; }
  fi
  gate_check "$1" "$TREE" || die "the gate check refused $1 — nothing was changed"
  echo "-- gate check: $1 is green"
}

unit_known() { systemctl --user is-enabled -q "$1" 2>/dev/null || systemctl --user is-active -q "$1"; }

changed_keys() { # OLD NEW — the keys and tables that differ, as names (a value is never printed)
  python3 -c 'import hashlib, re, sys
def kv(p):
    out, sec = {}, ""
    for line in open(p):
        t = line.strip()
        m = re.match(r"^\[([^\]]+)\]$", t)
        if m:
            sec = m.group(1) + "."
            continue
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$", t)
        if m:
            out[sec + m.group(1)] = hashlib.sha256(m.group(2).encode()).hexdigest()
    return out
a, b = kv(sys.argv[1]), kv(sys.argv[2])
for k in sorted(set(a) | set(b)):
    print(("- " if k not in b else "+ " if k not in a else "~ ") + k) if a.get(k) != b.get(k) else None' "$1" "$2"
}

switch_v1_prepare() {
  local id=${1:?switch-v1 --prepare <v1-release> --trunk-url URL --trunk-key KEY --root-id ID} url='' key='' rid='' rel f st
  shift
  while [ $# -gt 0 ]; do
    case $1 in --trunk-url) url=$2; shift ;; --trunk-key) key=$2; shift ;; --root-id) rid=$2; shift ;; *) die "switch-v1 --prepare: unknown $1" ;; esac
    shift
  done
  rel=$HUB/releases/$id
  [ -x "$rel/bin/trunk" ] || die "no release $id"
  # two phases (12-14: the import needs this root key, and only the import tells the trunk's key):
  #   --prepare <rel>                 omarchy's root key + the trunk-ctl import-v0 line, nothing rendered
  #   --prepare <rel> --trunk-url … --trunk-key … --root-id …   (the line import-v0 printed) renders $CONF/v1
  if [ -n "$url$key$rid" ]; then
    [ -n "$url" ] && [ -n "$key" ] && [ -n "$rid" ] || die "switch-v1 --prepare $id --trunk-url URL --trunk-key KEY --root-id ID: all three (trunk-ctl import-v0 prints the line)"
    case $url in https://?*) ;; *) die "--trunk-url: https://…" ;; esac
    case $key$rid in *[!A-Za-z0-9_-]*) die "--trunk-key / --root-id: b64url and rt_… only" ;; esac
  fi
  for f in $V1_FILES; do [ -f "$CONF/$f" ] || die "no $CONF/$f"; done
  [ "$(health_profile)" = v0 ] || die "the hub already runs v1"
  gate "$(rel_commit "$id")"
  umask 077
  mkdir -p "$CONF/v1" && chmod 700 "$CONF/v1"
  # omarchy's v1 root key (spec §11 step 2): made once, kept. bifrost-net root-key FILE makes FILE if missing and
  # PRINTS the public half (no FILE.pub, unlike wg-key): written here, every run, from the key itself
  "$rel/bin/trunk" root-key "$CONF/v1/root.key" | sed -n 's/^public_key = "\([A-Za-z0-9_-]*\)"$/\1/p' >"$CONF/v1/root.key.pub.new" &&
    [ -s "$CONF/v1/root.key.pub.new" ] && mv "$CONF/v1/root.key.pub.new" "$CONF/v1/root.key.pub" || die "bifrost-net root-key failed"
  chmod 600 "$CONF/v1/root.key" "$CONF/v1/root.key.pub"
  if [ -z "$url" ]; then
    echo "-- omarchy's v1 root key: $CONF/v1/root.key (nothing rendered, nothing live changed)"
    import_line
    echo "-- then the line import-v0 prints: hub-units.sh switch-v1 --prepare $id --trunk-url … --trunk-key … --root-id …"
    return 0
  fi
  st=$HUB/state/trunk-state.json
  # the public app checks the trunk's tokens (C6); the tailnet app is untouched (W2)
  cp -p "$CONF/app-public.env" "$CONF/v1/app-public.env"
  setenv "$CONF/v1/app-public.env" BIFROST_AUTH trunk
  setenv "$CONF/v1/app-public.env" BIFROST_TRUNK_STATE "$st"
  setenv "$CONF/v1/app-public.env" BIFROST_TRUNK_URL "$url"
  setenv "$CONF/v1/app-public.env" BIFROST_TRUST_PROXY 1
  # the bridge: [ap] and the root-link switchboard out, [trunk] in (C5 + A4, spec §5.5)
  python3 -c 'import re, sys
src, dst, url, key, keyfile, rid, st = sys.argv[1:]
out, cur, keep, ap_tcp = [], "", [], []
carry = {"ap": ("upstream", "livekit", "tcp", "ice_tcp"), "bridge.root-link": ("wg_relay", "wg_local")}
for line in open(src):
    m = re.match(r"^\s*\[([^\]]+)\]\s*$", line)
    if m:
        cur = m.group(1).strip()
        if cur in ("ap", "ap.tcp", "bridge.root-link", "trunk", "trunk.tcp"):
            continue
    if cur in ("ap", "bridge.root-link"):
        km = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if km and km.group(1) in carry[cur]:
            keep.append(line)
        continue
    if cur == "ap.tcp":
        if line.strip() and not line.lstrip().startswith("#"):
            ap_tcp.append(line)
        continue
    if cur in ("trunk", "trunk.tcp"):
        continue
    out.append(line)
while out and not out[-1].strip():
    out.pop()
out.append(f"\n[trunk]\nurl = \"{url}\"\ntrunk_key = \"{key}\"\nroot_key_file = \"{keyfile}\"\nroot_id = \"{rid}\"\nstate_file = \"{st}\"\n")
out.extend(keep)
if ap_tcp:
    out.append("\n[trunk.tcp]\n")
    out.extend(ap_tcp)
open(dst, "w").write("".join(out))' "$CONF/bridge-public.toml" "$CONF/v1/bridge-public.toml" "$url" "$key" "$CONF/v1/root.key" "$rid" "$st" ||
    die "bridge-public.toml: not rendered"
  # the WireGuard node: peers from the signed directory in trunk-state.json, not roots.json + devices.json (C5 + A4)
  sed -e '/^roots_file *=/d' -e '/^devices_file *=/d' "$CONF/wg-hub.toml" >"$CONF/v1/wg-hub.toml"
  printf 'trunk_state = "%s"\n' "$st" >>"$CONF/v1/wg-hub.toml"
  chmod 600 "$CONF/v1/"*
  echo "-- prepared $CONF/v1 for $id (nothing live changed); switch-v1 $id puts in place (names only):"
  for f in $V1_FILES; do changed_keys "$CONF/$f" "$CONF/v1/$f" | sed "s/^/   $f  /"; done
}

import_line() {
  echo "-- trunk-ctl import-v0 on the trunk's console (spec §7) reads: --roots $HUB/state/roots.json --dtls $HUB/state/bridge-dtls.json"
  echo "   --hub-name omarchy --hub-wg-pub $(cat "$CONF/wg-hub.key.pub" 2>/dev/null || echo '?') --hub-root-pub $(cat "$CONF/v1/root.key.pub" 2>/dev/null || echo '?') \\"
  # the brain keeps its YGG_PEER_TOKEN across the switch: only its hash goes to the trunk (the joined roots share it)
  echo "   --hub-peer-token-sha256 $(sed -n 's/^YGG_PEER_TOKEN=//p' "$CONF/brain.env" | tail -1 | tr -d '\n' | sha256sum | cut -d' ' -f1)"
}

# $CONF/* and state/* (files; never a folder such as the voice venv) → $CONF/backup-v0-<time> (0700) + MANIFEST
backup_v0() {
  local b f
  b=$CONF/backup-v0-$(date +%Y%m%d-%H%M%S)
  mkdir -p "$b/state" || return 1
  chmod 700 "$b" || return 1
  for f in "$CONF"/*; do if [ -f "$f" ]; then cp -p "$f" "$b/" || return 1; fi; done
  for f in "$HUB"/state/*; do if [ -f "$f" ]; then cp -p "$f" "$b/state/" || return 1; fi; done
  echo "${1##*/}" >"$b/release"
  (cd "$b" && find . -type f ! -name MANIFEST -printf '%P\n' | LC_ALL=C sort | xargs -d '\n' sha256sum >MANIFEST) || return 1
  echo "$b"
}

# $CONF's files and state/'s files exactly as the backup has them; what is there now is kept beside (undone-v1-<time>)
restore_v0() {
  local b=$1 a f n
  [ -s "$b/MANIFEST" ] || { echo "!! $b has no MANIFEST"; return 1; }
  (cd "$b" && sha256sum --quiet -c MANIFEST) || { echo "!! $b does not match its MANIFEST"; return 1; }
  a=$CONF/undone-v1-$(date +%Y%m%d-%H%M%S)
  mkdir -p "$a/state" && chmod 700 "$a" || return 1
  for f in "$CONF"/*; do
    if [ -f "$f" ]; then
      n=${f##*/}
      cp -p "$f" "$a/" || return 1
      if [ ! -f "$b/$n" ] || [ "$n" = MANIFEST ] || [ "$n" = release ]; then rm -f "$f"; fi
    fi
  done
  for f in "$HUB"/state/*; do if [ -f "$f" ]; then mv "$f" "$a/state/" || return 1; fi; done
  for f in "$b"/*; do
    n=${f##*/}
    if [ -f "$f" ] && [ "$n" != MANIFEST ] && [ "$n" != release ]; then cp -p "$f" "$CONF/$n" || return 1; fi
  done
  for f in "$b"/state/*; do if [ -f "$f" ]; then cp -p "$f" "$HUB/state/" || return 1; fi; done
  echo "-- $CONF and state/ restored from $b (what was there: $a)"
}

switch_v1() {
  if [ "${1:-}" = --prepare ]; then shift; switch_v1_prepare "$@"; return; fi
  local id=${1:?switch-v1 <v1-release> (after switch-v1 --prepare)} prev rel bk dbk f u bad=0
  rel=$HUB/releases/$id
  [ -x "$rel/bin/yggdrasil" ] && [ -x "$rel/bin/trunk" ] || die "no release $id"
  for f in $V1_FILES; do [ -s "$CONF/v1/$f" ] || die "no $CONF/v1/$f — switch-v1 --prepare $id … first"; done
  grep -qx 'BIFROST_AUTH=trunk' "$CONF/v1/app-public.env" || die "$CONF/v1/app-public.env is not v1's (BIFROST_AUTH=trunk)"
  [ "$(health_profile)" = v0 ] || die "the hub already runs v1"
  prev=$(readlink "$HUB/current" || true)
  [ -n "$prev" ] || die "no current release"
  gate "$(rel_commit "$id")"
  detach switch-v1 "$id"
  # 1. the way back first (spec §11 step 1, the wg-on pattern)
  bk=$(backup_v0 "$prev") || die "the backup of $CONF and state/ failed — nothing was changed"
  echo "-- the way back for the config: $bk"
  dbk=$(backup_data)
  [ -n "$dbk" ] || die "the data backup failed — nothing was changed (config backup: $bk)"
  echo "-- the way back for the data: $dbk"
  # 2. v1's config, the release, every unit (the brain drains in its ExecStop), the v1 health profile
  for f in $V1_FILES; do install -m 600 "$CONF/v1/$f" "$CONF/$f" || bad=1; done
  ln -sfn "$HUB/releases/$id" "$HUB/current"
  render
  if [ "$bad" = 0 ]; then for u in $ALL $P-wg; do if unit_known "$u"; then systemctl --user restart "$u" || bad=1; fi; done; fi
  if [ "$bad" = 0 ]; then HUB_HEALTH=v1 health || bad=1; fi
  if [ "$bad" = 1 ]; then
    echo "== switch-v1 $id: failed — back to ${prev##*/}: config and state/ from $bk, data from $dbk"
    systemctl --user stop "$P-trunk-release-check-*.timer" 2>/dev/null || true
    systemctl --user stop $P-bridge $P-wg $P-brain 2>/dev/null || true
    restore_v0 "$bk" || echo "!! config / state/ NOT restored from $bk — look before anything else"
    ln -sfn "$prev" "$HUB/current"
    render >/dev/null
    restore_data "$dbk" || echo "!! data NOT restored — the old release starts on what the new one left"
    for u in $ALL $P-wg; do if unit_known "$u"; then systemctl --user restart "$u" || true; fi; done
    HUB_HEALTH=v0 health || echo "!! the previous release does not pass today's health check either"
    exit 1
  fi
  echo "== switch-v1 $id: done (v1 health) — the way back: hub-units.sh rollback-v0 ${prev##*/} $bk"
  status || true
}

rollback_v0() {
  local id=${1:?rollback-v0 <v0.9-release> <backup-v0 dir>} bk=${2:?rollback-v0 <v0.9-release> <backup-v0 dir>} skip=0 sha='' u code=000 loc='' more=()
  shift 2
  while [ $# -gt 0 ]; do
    case $1 in --skip-route-check) skip=1; more+=(--skip-route-check) ;; --sha) sha=$2; more+=(--sha "$2"); shift ;; *) die "rollback-v0: unknown $1" ;; esac
    shift
  done
  bk=${bk%/}
  [ -x "$HUB/releases/$id/bin/yggdrasil" ] || die "no release $id"
  [ -s "$bk/MANIFEST" ] || die "no MANIFEST in $bk (a backup-v0-* folder that switch-v1 made)"
  [ "$(stat -c %a "$bk")" = 700 ] || die "$bk is not mode 0700"
  (cd "$bk" && sha256sum --quiet -c MANIFEST) || die "$bk does not match its MANIFEST — nothing was changed"
  if grep -qx 'BIFROST_AUTH=trunk' "$bk/app-public.env" 2>/dev/null; then die "$bk holds a v1 config, not v0.9's"; fi
  gate "${sha:-$(rel_commit "$(basename "$(readlink "$HUB/current" || echo none)")")}"
  # the route moves first (spec §11, rollback 1): ap. must be trunk-ap again, which answers 503 until the bridge links
  if [ "$skip" = 0 ]; then
    read -r code loc < <(curl "${RESOLVE[@]}" -s -o /dev/null -H 'Accept: text/html' -w '%{http_code} %{redirect_url}\n' -m 8 "$AP_URL/" || echo "000 -")
    # v1 answers 302 /login once claimed, 302 /claim while fresh (shell::page) — either means the
    # route still serves the trunk and the rollback must refuse
    still_v1=0
    if login_redirect "$code" "$loc" "$AP_URL"; then still_v1=1
    elif [ "$code" = 302 ]; then case $loc in "$AP_URL/claim" | "$AP_URL/claim"?*) still_v1=1 ;; esac
    fi
    if [ "$still_v1" = 1 ]; then
      die "$AP_URL/ still answers like v1 (302 /login): move the route first (sni-443.conf: route ap.veraldar.org 127.0.0.1:4443 proxy · ice 127.0.0.1:4479, then systemctl reload yggdrasil-sni-443) — nothing was changed"
    fi
    echo "-- the route: $AP_URL/ → $code (not v1's 302 /login)"
  else
    echo "-- the route check skipped (--skip-route-check)"
  fi
  detach rollback-v0 "$id" "$bk" "${more[@]}"
  systemctl --user stop "$P-trunk-release-check-*.timer" 2>/dev/null || true
  systemctl --user stop $P-bridge $P-wg 2>/dev/null || true
  restore_v0 "$bk" || { echo "!! config / state/ not restored from $bk"; exit 1; }
  ln -sfn "$HUB/releases/$id" "$HUB/current"
  render
  for u in $ALL $P-wg; do if unit_known "$u"; then systemctl --user restart "$u" || true; fi; done
  if HUB_HEALTH=v0 health; then
    echo "== rollback-v0 to $id: done — today's health check passes (the brain's data was left as it is)"
    status || true
  else
    echo "!! rollback-v0: today's health check fails on $id"
    status || true
    exit 1
  fi
}

# the stage-B commands touch the old transient units (rootsim-preview, rc-preview-*): the live hub's alone
live_only() {
  if [ "$P" != hub ] || [ -n "${HUB_HOME:-}" ] || [ -n "${HUB_CONF:-}" ]; then die "$1 is a stage-B command of the live hub — not with HUB_PREFIX / HUB_HOME / HUB_CONF"; fi
}

public_back() {
  systemctl --user stop $P-bridge $P-app $P-voice-agent 2>/dev/null || true
  [ -x "$OLD/hub-up.sh" ] || die "no $OLD/hub-up.sh"
  bash "$OLD/hub-up.sh"
}

status() {
  for u in $ALL $P-wg; do printf '%-16s %-9s %s\n' "$u" "$(systemctl --user is-active "$u" 2>/dev/null || true)" "$(systemctl --user is-enabled "$u" 2>/dev/null || true)"; done
  echo "release: $(readlink "$HUB/current" 2>/dev/null || echo none)"
  printf 'app :%s /api/build → %s\n' "$PUBLIC_PORT" "$(curl -s -m 3 http://127.0.0.1:$PUBLIC_PORT/api/build || echo down)"
  printf 'app :%s /api/build → %s\n' "$TAILNET_PORT" "$(curl -s -m 3 http://127.0.0.1:$TAILNET_PORT/api/build || echo down)"
  tail -n 3 "$LOGS/bridge.log" 2>/dev/null | sed 's/^/bridge: /' || true
}

# the speech container: compose project `deploy` whatever folder this tree is in, so its name and its volume of models stay
SPEECH=${HUB_SPEECH:-deploy-speaches-1}
speech_scope() { # its unit as systemd sees it: docker-<id>.scope (system.slice)
  local id
  id=$(docker inspect -f '{{if .State.Running}}{{.Id}}{{end}}' "$SPEECH" 2>/dev/null) || return 1
  [ -n "$id" ] && echo "docker-$id.scope"
}
speech_up() {
  docker compose -p "${SPEECH%-speaches-1}" -f "$TREE/trunk/deploy/docker-compose.yml" up -d --no-deps speaches || die "the speech container did not start"
  local port
  port=$(docker port "$SPEECH" 8000/tcp | head -n 1)
  wait_http "http://$port/health" || die "$SPEECH is up but does not answer on $port (docker logs $SPEECH)"
  { memory || true; } | grep "$SPEECH" # (its exit code is about the hub units too)
}

memory() {
  local u v bad=0 scope Slice MemoryCurrent MemorySwapCurrent MemoryMax MemorySwapMax
  gb() { case $1 in infinity | '[not set]' | '') echo none ;; *) awk -v b="$1" 'BEGIN{printf "%.1fG", b/1073741824}' ;; esac; }
  line() { printf '%-18s %-13s uses %s + %s swap, limit %s + %s swap%s\n' "$1" "$2" "$(gb "$3")" "$(gb "$4")" "$(gb "$5")" "$(gb "$6")" "$7"; }
  for u in $ALL $P-wg; do
    systemctl --user is-active -q "$u" || continue
    # the cgroup it RUNS in: a unit rendered into the slice stays where it is until it is restarted
    v=$(systemctl --user show "$u" -p ControlGroup --value)
    Slice=$(basename "$(dirname "$v")")
    v=""
    [ "$Slice" = "$P.slice" ] || { bad=1 v="  <- systemd-oomd may kill it: restart it"; }
    eval "$(systemctl --user show "$u" -p MemoryCurrent,MemorySwapCurrent,MemoryMax,MemorySwapMax | sed 's/=\(.*\)/="\1"/')"
    line "$u" "$Slice" "$MemoryCurrent" "$MemorySwapCurrent" "$MemoryMax" "$MemorySwapMax" "$v"
  done
  if scope=$(speech_scope); then
    eval "$(systemctl show "$scope" -p MemoryCurrent,MemorySwapCurrent,MemoryMax,MemorySwapMax | sed 's/=\(.*\)/="\1"/')"
    v=""
    [ "$MemoryMax" != infinity ] || { bad=1 v="  <- no limit: hub-units.sh speech-up"; }
    line "$SPEECH" system.slice "$MemoryCurrent" "$MemorySwapCurrent" "$MemoryMax" "$MemorySwapMax" "$v"
  fi
  return $bad
}

case "${1:-status}" in
  release) release ;;
  hold-check) hold_check "${2:-}" ;;
  stamp-session) stamp_session "${2:?release dir}" ;; # internal: the rig's check of what `release` writes
  verify-app) shift; r=${1:?usage: hub-units.sh verify-app <release id or dir>}; [ -d "$r" ] || r=$HUB/releases/$r; verify_app "$r" ;;
  render) render ;;
  public-up) live_only public-up; public_up ;;
  public-back) live_only public-back; public_back ;;
  tailnet-up) live_only tailnet-up; tailnet_up ;;
  tailnet-back) live_only tailnet-back; tailnet_back ;;
  deploy) shift; deploy "$@" ;;
  rollback) shift; rollback "$@" ;;
  switch) live_only switch; switch ;;
  stageb-back) live_only stageb-back; detach stageb-back; stageb_back ;;
  switch-v1) shift; switch_v1 "$@" ;;
  rollback-v0) shift; rollback_v0 "$@" ;;
  health) health ;;
  wg-on) shift; wg_on "$@" ;;
  wg-off) wg_off ;;
  memory) memory ;;
  speech-up) speech_up ;;
  status) status ;;
  *) die "usage: hub-units.sh release|verify-app <id>|render|deploy <id>|rollback <id> <backup>|switch|stageb-back|health|public-up|public-back|tailnet-up|tailnet-back|memory|speech-up|status" ;;
esac
