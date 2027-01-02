#!/usr/bin/env bash
# install.sh — yggdrasil on your home computer: the brain, the app, the bridge, voice — systemd user services,
# no docker, no admin rights. Idempotent: safe to re-run.
#
#   bash install.sh                  FULL STACK (default): brain + app + bridge + voice + livekit + agent,
#                                    then enable, (re)start what changed, and health-check every piece
#   bash install.sh --trunk          connect to YOUR trunk: paste the line trunk.sh printed when it asks (not
#                                    shown, never on a command line). Phones and your other computers then reach
#                                    this box at https://<your trunk>, from anywhere. --trunk off removes it.
#   bash install.sh pair [NAME]      a one-time pairing QR for a phone, in this terminal (pair --help: list, revoke)
#   bash install.sh --update         the newest signed release, if newer — then the same install
#   bash install.sh --uninstall      remove it all from this computer (lists what goes, asks first; -y: no question)
#
#   --model-provider P    the model the brain thinks with: zai | openrouter | anthropic | openai (the provider's
#                         address is filled in; its key comes from YGG_UPSTREAM_API_KEY in the environment, never
#                         the command line) | other (with --upstream-env). --model M: not the provider's default.
#                         Without it, the first run asks in the terminal (the key is not shown).
#   --upstream-env FILE   the model as YGG_UPSTREAM_BASE_URL / _API_KEY / _MODEL / _STYLE lines (or those variables
#                         from the environment). Kept in ~/.config/yggdrasil/yggdrasil.env (mode 600).
#   --no-start            install, but enable/start nothing
#   --direct              no systemd user session here (containers, WSL): run each piece with nohup;
#                         logs in ~/.local/state/bifrost/log/
#   --skip voice,agent    leave components out: brain app bridge voice livekit agent
#   --brain-only [--now]  the brain alone (it starts only with --now)
#   --version vX.Y.Z      another release than this script's own
#   --from-source         developers, in a git checkout: build what is missing (cargo, npm, Node 24)
#
# The script you download is small: it fetches the release it belongs to, checks it — SHA256SUMS must be
# signed by the yggdrasil release key embedded below (YGG_SIGNER, never fetched), the archive must match
# SHA256SUMS — and only then unpacks it (~/.local/share/yggdrasil/release/<version>) and runs it. The
# release brings everything prebuilt: no git, cargo, npm or Node needed here.
# Needs: Linux x86_64 with a systemd user session, curl, ssh-keygen (openssh-client), libopus0, python3 + venv
# (voice). Debian/Ubuntu: sudo apt install curl ca-certificates openssh-client libopus0 python3-venv
#
# Config, created once (mode 600) and never overwritten — install.sh re-reads them on every run:
#   ~/.config/bifrost/bifrost.env       the stack: ports, LAN IP, pairing, voice, LIVEKIT_MODE=binary|cloud
#   ~/.config/yggdrasil/yggdrasil.env   the brain: your OpenAI/Anthropic-compatible upstream + key
# Every file, unit, env key NAME and network call is listed in ~/.config/bifrost/install-manifest.txt.
# Paths: BIN_DIR (~/.local/bin), XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, BIFROST_ROOT (the repo).
set -eEuo pipefail
trap 'printf "\033[1;31mxx\033[0m  install.sh stopped at line %s: %s\n" "$LINENO" "$BASH_COMMAND" >&2' ERR

# ------------------------------------------------------------------------------ the release key
# scripts/release.sh stamps YGG_RELEASE with the release this file belongs to ('' = a source checkout).
# YGG_SIGNER is the release key's allowed_signers line (RELEASE-KEY.pub in the repo).
YGG_RELEASE=''
YGG_RELEASE_TEST=''
YGG_SIGNER='release@yggdrasil namespaces="yggdrasil-release" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJyKwTSmRf3Cy1cHpzKHl3teRvCQtgK8/dcFRvlNCDJg'
# A test release (signed by a throwaway key) is marked YGG_RELEASE_TEST=1 by scripts/release.sh: only it, or an
# unstamped script from a checkout, may be pointed at other signers. A real release's script refuses, loudly.
if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ] && [ -n "$YGG_RELEASE" ] && [ "$YGG_RELEASE_TEST" != 1 ]; then
  printf '\033[1;31mxx\033[0m  %s\n' "YGG_RELEASE_TEST_SIGNERS is set, but this is the v$YGG_RELEASE release's installer: it trusts only the yggdrasil release key. Unset it — it is for tests, from a checkout." >&2
  exit 64
fi

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m  %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m  %s\n' "$1" >&2; exit "${2:-1}"; }

MODE=full NOW=0 START=1 DIRECT=0 SKIP=, TRUNK_ARG='' ASK_TRUNK=0 PAIR=0 UPDATE=0 UNINSTALL=0 YES=0
WANT_VERSION='' FROM_SOURCE=0 UPSTREAM_FILE='' MODEL_PROVIDER_ARG='' MODEL_ARG=''
PASS=()   # the arguments a release's own install.sh gets (all but --update / --version)
while [ $# -gt 0 ]; do
  case $1 in
    pair) PAIR=1; PAIR_ARGS=("${@:2}"); PASS+=("$@"); break ;;
    --brain-only) MODE=brain ;;
    --now) NOW=1 ;;
    --no-start) START=0 ;;
    --direct) DIRECT=1 ;;
    --skip) PASS+=("$1"); shift; SKIP="$SKIP${1:-},," ;;
    --skip=*) SKIP="$SKIP${1#--skip=}," ;;
    --trunk) # the line itself is pasted when asked; a value here (old style) still works, and says why not
      case ${2:-} in ''|-*) ASK_TRUNK=1 ;; *) PASS+=("$1"); shift; TRUNK_ARG=$1 ;; esac ;;
    --trunk=*) TRUNK_ARG=${1#--trunk=} ;;
    --upstream-env) [ -n "${2:-}" ] || die "--upstream-env needs a FILE" 64; PASS+=("$1"); shift; UPSTREAM_FILE=$1 ;;
    --model-provider) [ -n "${2:-}" ] || die "--model-provider needs a name" 64; PASS+=("$1"); shift; MODEL_PROVIDER_ARG=$1 ;;
    --model) [ -n "${2:-}" ] || die "--model needs a name" 64; PASS+=("$1"); shift; MODEL_ARG=$1 ;;
    --update) UPDATE=1; shift; continue ;;
    --version) [ -n "${2:-}" ] || die "--version needs vX.Y.Z" 64; WANT_VERSION=${2#v}; shift 2; continue ;;
    --from-source) FROM_SOURCE=1 ;;
    --uninstall) UNINSTALL=1 ;;
    -y|--yes) YES=1 ;;
    -h|--help) sed -n '2,39p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (see --help)" 64 ;;
  esac
  PASS+=("$1")
  shift
done
if [ -n "$UPSTREAM_FILE" ]; then
  case $UPSTREAM_FILE in /*) ;; *) UPSTREAM_FILE=$PWD/$UPSTREAM_FILE ;; esac
  [ -r "$UPSTREAM_FILE" ] || die "--upstream-env $UPSTREAM_FILE: not readable" 64
  for i in "${!PASS[@]}"; do [ "${PASS[$i]}" = --upstream-env ] && PASS[i+1]=$UPSTREAM_FILE; done
fi

HERE=$(cd "$(dirname "$0")" && pwd)
SELF_PATH=$HERE/$(basename "$0")
CRATE=$(dirname "$HERE")
BIN_DIR=${BIN_DIR:-$HOME/.local/bin}
CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
STATE_HOME=${XDG_STATE_HOME:-$HOME/.local/state}
CONF_DIR=$CONFIG_HOME/yggdrasil
UNIT_DIR=$CONFIG_HOME/systemd/user
DATA_DIR=$DATA_HOME/yggdrasil
ENV_FILE=$CONF_DIR/yggdrasil.env
UNIT=$UNIT_DIR/yggdrasil.service
REL_HOME=$DATA_DIR/release   # unpacked releases: <version>/ each, the newest two kept
RELEASES=${YGG_RELEASES:-https://github.com/veraldar/yggdrasil/releases}
LAUNCHER=${YGG_LAUNCHER:-$SELF_PATH}   # what the user runs again (the downloaded install.sh), for the messages

# same FILE FILE: identical content (cmp is not on every minimal box)
same() { [ -f "$1" ] && [ -f "$2" ] && [ "$(sha256sum <"$1")" = "$(sha256sum <"$2")" ]; }
# envset FILE KEY VALUE: replace the first uncommented KEY= line, or append it (values pass through ENVIRON: no escapes)
envset() {
  local tmp; tmp=$(mktemp "$1.XXXXXX")
  K=$2 V=$3 awk 'BEGIN{k=ENVIRON["K"]; v=ENVIRON["V"]} index($0, k"=")==1 {if(!d){print k"="v; d=1}; next} {print} END{if(!d) print k"="v}' "$1" >"$tmp"
  chmod 600 "$tmp"; mv -f "$tmp" "$1"
}
envget() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -1 || true; }

# The user manager reads only the REAL home's ~/.config/systemd/user, whatever $HOME/XDG say here.
REAL_HOME=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f6 || true); REAL_HOME=${REAL_HOME:-$HOME}
SYSTEMD_SEES=0
if [ "$UNIT_DIR" = "$REAL_HOME/.config/systemd/user" ] && systemctl --user show-environment >/dev/null 2>&1; then
  SYSTEMD_SEES=1
fi

# ---------------------------------------------------------------------------------- --uninstall
# Before anything else, and offline: whatever this or any earlier install.sh put on this computer.
if [ $UNINSTALL = 1 ]; then
  BF_STATE=$STATE_HOME/bifrost
  UN=() UNITS_GONE=()
  for u in "$UNIT_DIR"/yggdrasil.service "$UNIT_DIR"/bifrost-*.service; do [ -e "$u" ] && UNITS_GONE+=("$(basename "$u")") && UN+=("$u  (unit)"); done
  for f in "$BIN_DIR/yggdrasil" "$BIN_DIR/trunk" "$BIN_DIR/livekit-server"; do [ -e "$f" ] && UN+=("$f"); done
  for d in "$CONFIG_HOME/bifrost:config, keys, admin token" "$CONF_DIR:the brain's config and your model key" \
           "$DATA_DIR:your chats (sessions)" "$REL_HOME:the unpacked release — the app, its Node, these scripts — goes too" \
           "$DATA_HOME/bifrost:voice models, the agent's venv" "$BF_STATE:paired phones, the bridge + WireGuard keys, logs"; do
    [ -e "${d%%:*}" ] && UN+=("${d%%:*}/  (${d#*:})")
  done
  if [ ${#UN[@]} = 0 ]; then say "nothing of yggdrasil's here — nothing to remove"; exit 0; fi
  echo "This removes yggdrasil from this host:"
  printf '    %s\n' "${UN[@]}"
  [ -d "$DATA_HOME/yggdrasil-root" ] && echo "    (not this root's join to another tree, $DATA_HOME/yggdrasil-root: join.sh --uninstall)"
  if [ $YES = 0 ]; then
    [ -t 0 ] || die "--uninstall asks first: add -y to remove without a question" 64
    read -r -p "remove all of this — including your chats and paired phones? [y/N] " a
    case $a in y|Y|yes|YES) ;; *) die "nothing removed" ;; esac
  fi
  if [ $SYSTEMD_SEES = 1 ] && [ ${#UNITS_GONE[@]} -gt 0 ]; then systemctl --user disable --now "${UNITS_GONE[@]}" >/dev/null 2>&1 || true; fi
  for p in "$BF_STATE"/run/*.pid; do [ -f "$p" ] && { kill -- "-$(cat "$p")" 2>/dev/null || kill "$(cat "$p")" 2>/dev/null || true; }; done
  for u in "${UNITS_GONE[@]}"; do rm -f "$UNIT_DIR/$u"; done
  [ $SYSTEMD_SEES = 1 ] && { systemctl --user daemon-reload; systemctl --user reset-failed >/dev/null 2>&1 || true; }
  rm -f "$BIN_DIR/yggdrasil" "$BIN_DIR/trunk" "$BIN_DIR/livekit-server"
  rm -rf "$CONFIG_HOME/bifrost" "$CONF_DIR" "$DATA_DIR" "$DATA_HOME/bifrost" "$BF_STATE"
  say "removed. On your trunk (if you had one): sudo bash trunk.sh --uninstall"
  exit 0
fi

# ------------------------------------------------------------------ the release: signed, checked
fetch() { curl -fsSL --retry 3 --proto '=https,http' -o "$2" "$1"; }
REL_DIR=''
release_sums() { # BASE — BASE/SHA256SUMS into $REL_DIR, verified: signed by YGG_SIGNER, else stop here
  local base=$1 signers
  [ -n "$REL_DIR" ] || { REL_DIR=$(mktemp -d); trap 'rm -rf "$REL_DIR"' EXIT; }
  say "release: $base/SHA256SUMS (+ its signature)"
  fetch "$base/SHA256SUMS" "$REL_DIR/SHA256SUMS" || die "cannot download $base/SHA256SUMS — check the network and that the release exists"
  fetch "$base/SHA256SUMS.sig" "$REL_DIR/SHA256SUMS.sig" || die "the release at $base has no signature (SHA256SUMS.sig) — refusing it"
  signers=$REL_DIR/allowed_signers
  printf '%s\n' "$YGG_SIGNER" >"$signers"
  if [ -n "${YGG_RELEASE_TEST_SIGNERS:-}" ]; then # tests only: their own throwaway release key
    warn "TEST ONLY: trusting the release signers in $YGG_RELEASE_TEST_SIGNERS (YGG_RELEASE_TEST_SIGNERS), not the built-in key"
    cat "$YGG_RELEASE_TEST_SIGNERS" >"$signers"
  fi
  ssh-keygen -Y verify -f "$signers" -I release@yggdrasil -n yggdrasil-release -s "$REL_DIR/SHA256SUMS.sig" \
    <"$REL_DIR/SHA256SUMS" >/dev/null 2>&1 \
    || die "the SHA256SUMS at $base is NOT signed by the yggdrasil release key — refusing it (a tampered or foreign release)"
  say "release: signature OK (the yggdrasil release key)"
}
sum_of() { sed -n "s/^\([0-9a-f]\{64\}\)  $1\$/\1/p" "$REL_DIR/SHA256SUMS" | head -1; }   # ASSET → its sha256
release_get() { # BASE ASSET OUT — download ASSET, check it against the verified SHA256SUMS
  local want; want=$(sum_of "$2")
  [ -n "$want" ] || die "the release has no $2"
  fetch "$1/$2" "$3" || die "cannot download $1/$2"
  [ "$(sha256sum <"$3" | cut -c1-64)" = "$want" ] || { rm -f "$3"; die "$2 does not match SHA256SUMS — refusing to install it"; }
}
release_base() { if [ -n "$1" ]; then echo "$RELEASES/download/v${1#v}"; else echo "$RELEASES/latest/download"; fi; }
newer() { # A B — is version A newer than B? A pre-release is OLDER than its release: 0.9.1-rc.1 < 0.9.1
  [ "$1" = "$2" ] && return 1
  local a=${1%%-*} b=${2%%-*}
  if [ "$a" != "$b" ]; then [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -1)" = "$a" ]; return; fi
  case $1/$2 in
    *-*/*-*) [ "$(printf '%s\n%s\n' "${1#*-}" "${2#*-}" | sort -V | tail -1)" = "${1#*-}" ] ;;
    *-*/*) return 1 ;;
    *) return 0 ;;
  esac
}
unpacked() { # the release versions unpacked here (checked when they were), oldest first
  local d; for d in "$REL_HOME"/*/.verified; do if [ -f "$d" ]; then basename "$(dirname "$d")"; fi; done | sort -V
}
run_release() { # VERSION — hand over to that release's own install.sh, with our arguments
  [ -n "$REL_DIR" ] && rm -rf "$REL_DIR"
  YGG_LAUNCHER=$LAUNCHER exec bash "$REL_HOME/$1/root/install/install.sh" ${PASS[@]+"${PASS[@]}"}
}
MIN_GLIBC=2.31   # the release's binaries are built on Debian 11 (bullseye): Debian 11+, Ubuntu 20.04+
VOICE_MB=2500    # free disk the install with voice wants: it takes ~1.9 GB (sim/own-trunk-e2e.sh stage v measures it)
pkg_line() { # Debian package names → the line that installs them here
  local p out=()
  if command -v apt-get >/dev/null; then echo "sudo apt-get install -y $*"; return; fi
  for p in "$@"; do
    case $p in
      libopus0) p=opus ;; python3-venv) p=python3 ;; openssh-client) p=$(command -v dnf >/dev/null && echo openssh-clients || echo openssh) ;;
    esac
    out+=("$p")
  done
  if command -v pacman >/dev/null; then echo "sudo pacman -S --needed ${out[*]}"
  elif command -v dnf >/dev/null; then echo "sudo dnf install -y ${out[*]}"
  else echo "install: ${out[*]}"; fi
}
glibc_of() { ldd --version 2>&1 | head -1 | grep -o '[0-9][0-9]*\.[0-9][0-9]*$' || true; }
preflight() { # what this host needs for the release, all checked BEFORE anything is downloaded
  local need=() why=() g free_mb want_mb d py
  case $(uname -s)/$(uname -m) in
    Linux/x86_64|Linux/amd64) ;;
    *) die "no prebuilt release for $(uname -s) $(uname -m) yet — developers: a git checkout and ./install.sh --from-source" ;;
  esac
  g=$(glibc_of)
  if [ -z "$g" ]; then die "this Linux has no glibc (musl? Alpine?): the release needs glibc $MIN_GLIBC or newer (Debian 11+, Ubuntu 20.04+, Fedora, Arch)"; fi
  if [ "$(printf '%s\n%s\n' "$MIN_GLIBC" "$g" | sort -V | head -1)" != "$MIN_GLIBC" ]; then
    die "this Linux's C library is glibc $g; the release needs $MIN_GLIBC or newer (Debian 11+, Ubuntu 20.04+). Nothing was downloaded."
  fi
  command -v curl >/dev/null || need+=(curl ca-certificates)
  command -v ssh-keygen >/dev/null || need+=(openssh-client)
  command -v sha256sum >/dev/null && command -v tar >/dev/null || need+=(coreutils tar)
  if [ $MODE = full ] && on bridge; then
    case "$(ldconfig -p 2>/dev/null || /sbin/ldconfig -p 2>/dev/null || true)" in *libopus.so.0*) ;; *) need+=(libopus0) ;; esac
  fi
  want_mb=700   # the archive (~100 MB) while it unpacks (~310 MB), the binaries, the brain's data
  if [ $MODE = full ] && { on voice || on agent; }; then
    want_mb=$VOICE_MB
    py=$(command -v python3 || true)
    if [ -z "$py" ] || ! "$py" -c 'import sys, venv, ensurepip; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
      need+=(python3-venv); why+=("voice needs python >= 3.10 with venv (or leave it out: --skip voice,agent)")
    fi
    command -v bzip2 >/dev/null || need+=(bzip2)   # the speech models come as .tar.bz2
  fi
  if [ ${#need[@]} -gt 0 ]; then
    die "first install what is missing, then run it again — nothing was downloaded:
      $(pkg_line "${need[@]}")${why[0]:+
    (${why[*]})}"
  fi
  d=$DATA_HOME; while [ ! -d "$d" ]; do d=$(dirname "$d"); done
  free_mb=$(( $(df -Pk "$d" | awk 'NR==2 {print $4}') / 1024 ))
  if [ "$free_mb" -lt "$want_mb" ]; then
    die "only $free_mb MB free in $d: the install needs about $want_mb MB$( [ "$want_mb" = "$VOICE_MB" ] && echo ' with voice (--skip voice,agent needs about 700 MB)'). Nothing was downloaded."
  fi
}
on() { case ,$SKIP, in *,"$1",*) return 1 ;; esac; return 0; }
bootstrap() { # the signed release (--version, else max(this script's, the newest unpacked); --update: the newest)
  local want base tgz newest
  newest=$(unpacked | tail -1)
  want=$WANT_VERSION
  if [ -z "$want" ] && [ $UPDATE = 0 ]; then
    want=$YGG_RELEASE
    if [ -n "$newest" ] && { [ -z "$want" ] || newer "$newest" "$want"; }; then want=$newest; fi
  fi
  if [ -n "$want" ] && [ -f "$REL_HOME/$want/.verified" ]; then run_release "$want"; fi
  preflight   # a download is next: everything this host needs is checked first
  base=$(release_base "$want")
  release_sums "$base"
  [ -n "$want" ] || want=$(sed -n 's/^[0-9a-f]\{64\}  yggdrasil-\([0-9][0-9A-Za-z.+-]*\)-linux-x86_64\.tar\.gz$/\1/p' "$REL_DIR/SHA256SUMS" | head -1)
  # this very script, when it belongs to that release: the one the release signed, or stop here
  if [ -n "$YGG_RELEASE" ] && [ "$want" = "$YGG_RELEASE" ] && [ -f "$SELF_PATH" ] && [ -n "$(sum_of install.sh)" ] &&
     [ "$(sha256sum <"$SELF_PATH" | cut -c1-64)" != "$(sum_of install.sh)" ]; then
    die "this install.sh is not the one release v$YGG_RELEASE signed (its sha256 is not in SHA256SUMS) — download it again: $base/install.sh"
  fi
  tgz=yggdrasil-$want-linux-x86_64.tar.gz
  [ -n "$want" ] && [ -n "$(sum_of "$tgz")" ] || die "the release${want:+ v$want} has no $tgz (signed SHA256SUMS)"
  if [ $UPDATE = 1 ] && [ -n "$newest" ] && ! newer "$want" "$newest"; then
    if [ "$want" = "$newest" ]; then say "update: $newest is the newest release"
    else warn "update: the release offered ($want) is OLDER than yours ($newest) — keeping $newest"; fi
    run_release "$newest"
  fi
  if [ ! -f "$REL_HOME/$want/.verified" ]; then
    say "release: $base/$tgz"
    release_get "$base" "$tgz" "$REL_DIR/$tgz"
    mkdir -p "$REL_HOME"; chmod 700 "$DATA_DIR"
    rm -rf "$REL_HOME/.$want.new"; mkdir -p "$REL_HOME/.$want.new"
    tar -xzf "$REL_DIR/$tgz" -C "$REL_HOME/.$want.new" --strip-components=1 --no-same-owner || die "could not unpack $tgz"
    grep -qx "yggdrasil $want" "$REL_HOME/.$want.new/RELEASE" 2>/dev/null || die "$tgz holds another release than $want — refusing it"
    sum_of "$tgz" >"$REL_HOME/.$want.new/.verified"
    rm -rf "${REL_HOME:?}/$want"; mv "$REL_HOME/.$want.new" "$REL_HOME/$want"
    say "release: $want unpacked in $REL_HOME/$want (signature + sha256 checked)"
  fi
  run_release "$want"
}

# where this script runs: alone (downloaded: fetch the release), in an unpacked release, or in a git checkout
ROOT=${BIFROST_ROOT:-}
if [ -z "$ROOT" ] && [ -f "$HERE/yggdrasil.service" ]; then
  d=$HERE; while [ "$d" != / ]; do [ -f "$d/branch/package.json" ] && { ROOT=$d; break; }; d=$(dirname "$d"); done
fi
IN_RELEASE=0; [ -n "$ROOT" ] && [ -f "$ROOT/RELEASE" ] && IN_RELEASE=1
if [ -z "$ROOT" ] || [ $UPDATE = 1 ] || { [ -n "$WANT_VERSION" ] && [ "$(sed -n '1s/^yggdrasil //p' "$ROOT/RELEASE" 2>/dev/null)" != "$WANT_VERSION" ]; }; then
  [ $FROM_SOURCE = 0 ] || die "--from-source needs a git checkout of the repository (this is the release installer)" 64
  bootstrap
fi
if [ $IN_RELEASE = 1 ] && [ $FROM_SOURCE = 1 ]; then die "--from-source: this is a release, not a git checkout" 64; fi
[ $PAIR = 1 ] && { exec bash "$HERE/pair.sh" ${PAIR_ARGS[@]+"${PAIR_ARGS[@]}"}; }

# ------------------------------------------------------------------------- what is here, prebuilt
brain_src() { # the yggdrasil binary to install: given, next to this script, the release's, a checkout's build
  local c
  for c in "${YGG_BINARY:-}" "$HERE/yggdrasil" "$ROOT/bin/yggdrasil" "$CRATE/target/release/yggdrasil"; do
    [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return; }
  done; return 0
}
net_src() { # the trunk binary (bridge + WireGuard node), the same way
  local c
  for c in "${BRIDGE_BINARY:-}" "$HERE/trunk" "$ROOT/bin/trunk" "$ROOT/trunk/target/release/trunk"; do
    [ -n "$c" ] && [ -x "$c" ] && { echo "$c"; return; }
  done; return 0
}
app_built() { # the app is built and current: a release always is; a checkout when nothing changed since its build
  local pwa=$ROOT/branch
  [ -f "$pwa/.next/BUILD_ID" ] && [ -d "$pwa/node_modules" ] || return 1
  [ $IN_RELEASE = 1 ] && return 0
  [ "${BIFROST_REBUILD:-0}" = 1 ] && return 1
  [ -z "$(cd "$pwa" && find app components hooks lib styles public middleware.ts next.config.ts package.json package-lock.json server.mjs -newer .next/BUILD_ID -print -quit 2>/dev/null)" ]
}
if [ $IN_RELEASE = 0 ] && [ $FROM_SOURCE = 0 ]; then
  # a git checkout: what is built is used; building is for developers (--from-source). Nothing built →
  # the signed release, so a plain clone installs without Rust or npm.
  MISSING=()
  [ -n "$(brain_src)" ] || MISSING+=(yggdrasil)
  if [ $MODE = full ]; then
    on bridge && [ -z "$(net_src)" ] && MISSING+=(trunk)
    on app && ! app_built && MISSING+=("the app")
  fi
  if [ ${#MISSING[@]} -gt 0 ]; then
    warn "this checkout has no current build of: ${MISSING[*]} — installing the signed release instead"
    warn "  (developers: ./install.sh --from-source builds them here with cargo + npm)"
    bootstrap
  fi
fi

# ------------------------------------------------------------------------------------- the model
# Asked once, in the terminal, when the brain has none yet: the key is read without echo and written only to
# yggdrasil.env (600) — never a command line. --upstream-env FILE or the YGG_UPSTREAM_* variables instead.
UP_KEYS=(YGG_UPSTREAM_BASE_URL YGG_UPSTREAM_API_KEY YGG_UPSTREAM_MODEL YGG_UPSTREAM_STYLE YGG_MAX_TOKENS YGG_LISTEN)
if [ -n "$UPSTREAM_FILE" ]; then
  while IFS= read -r l || [ -n "$l" ]; do # KEY=value lines, "export " and surrounding quotes allowed; nothing expanded
    l=${l%$'\r'}; l=${l#export }
    case $l in YGG_UPSTREAM_*=*|YGG_MAX_TOKENS=*) ;; *) continue ;; esac
    k=${l%%=*} v=${l#*=}
    case $v in \"*\") v=${v#\"}; v=${v%\"} ;; \'*\') v=${v#\'}; v=${v%\'} ;; esac
    printf -v "$k" '%s' "$v"
  done <"$UPSTREAM_FILE"
fi
# The model step (model-step.sh: the same choices and words as join.sh and the Windows installer; on the home
# computer there is no "Same as the home root", and Z AI comes first).
# shellcheck source=root/install/model-step.sh
. "$HERE/model-step.sh"
if [ "$MODEL_PROVIDER_ARG" = same ]; then
  die "--model-provider same is for a root that joins (join.sh): this is the home root — zai, openrouter, anthropic, openai or other" 64
elif [ -n "$MODEL_PROVIDER_ARG" ]; then
  model_from_provider "$MODEL_PROVIDER_ARG" "$MODEL_ARG" || die "$MODEL_ERR" 64
elif [ -n "$MODEL_ARG" ]; then
  die "--model goes with --model-provider" 64
elif [ -z "${YGG_UPSTREAM_BASE_URL:-}" ] && ! grep -q '^YGG_UPSTREAM_BASE_URL=.' "$ENV_FILE" 2>/dev/null; then
  # Asked at the terminal — also when stdin is a pipe (answers come from /dev/tty); with no terminal at all:
  # say what to run instead and stop, before anything is written.
  if [ -n "${YGG_UPSTREAM_API_KEY:-}" ] && ! model_input; then # a key with no provider to send it to would be written beside an empty address
    die "YGG_UPSTREAM_API_KEY is set, but not whose it is: add --model-provider zai|openrouter|anthropic|openai (or --upstream-env FILE)" 64
  fi
  model_need_terminal "bash install.sh" || exit 64
  model_step home || die "no model chosen" 64
fi

# ---------------------------------------------------------------------------- your trunk's line
# Pasted when asked (not shown) or read from stdin when not a terminal: the token in it never lands in a
# command line, the shell's history or ps. The old way (--trunk '<line>') still works, with a warning.
if [ $ASK_TRUNK = 1 ]; then
  if [ -t 0 ]; then
    echo "Paste the connect line your trunk printed (wss://…#pin=…,token=…) and press Enter."
    read -r -s -p "  connect line (not shown): " TRUNK_ARG; echo
  else
    IFS= read -r TRUNK_ARG || true
  fi
  # whatever came around it: spaces, quotes, a copied "./install.sh --trunk '…'" — the wss://… part counts
  TRUNK_ARG=$(printf '%s' "$TRUNK_ARG" | tr -d '\r' | grep -o "wss://[^' \"]*" | head -1 || true)
  [ -n "$TRUNK_ARG" ] || die "no connect line (wss://…#pin=…,token=…) — copy the line trunk.sh printed, run install.sh --trunk again, paste it" 64
elif [ -n "$TRUNK_ARG" ] && [ "$TRUNK_ARG" != off ] && [ "$TRUNK_ARG" != none ]; then
  warn "the connect line was on the command line: it is now in your shell history. Next time: install.sh --trunk, then paste it"
fi

# ---------------------------------------------------------------------------------------- brain
install_brain() {
  local SRC
  SRC=$(brain_src)
  if [ -z "$SRC" ]; then
    [ $FROM_SOURCE = 1 ] || die "no prebuilt yggdrasil here — use the release installer, or --from-source in a checkout"
    if ! command -v cargo >/dev/null; then
      # shellcheck disable=SC1091
      [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
    fi
    command -v cargo >/dev/null || die "--from-source: no cargo (install Rust with your package manager, e.g. pacman -S rust) and re-run"
    say "building release binary (cargo build --release --locked)"
    cargo build --release --locked --manifest-path "$CRATE/Cargo.toml"
    SRC=$CRATE/target/release/yggdrasil
    NET+=("crates.io (cargo build of yggdrasil)")
  fi
  [ -x "$SRC" ] || die "binary not found or not executable: $SRC"

  mkdir -p "$BIN_DIR" "$CONF_DIR" "$UNIT_DIR" "$DATA_DIR/session"
  chmod 700 "$CONF_DIR" "$DATA_DIR"
  install_bin "$SRC" yggdrasil yggdrasil.service

  # env file: create once. Your upstream URL and key survive re-runs. The model asked above (or --upstream-env,
  # or YGG_* in the environment) seeds it — and fills it in later when it still has no upstream.
  if [ -e "$ENV_FILE" ]; then
    if { ! grep -q '^YGG_UPSTREAM_BASE_URL=.' "$ENV_FILE" || [ -n "$MODEL_PROVIDER_ARG" ]; } && [ -n "${YGG_UPSTREAM_BASE_URL:-}" ]; then   # (--model-provider: a change asked for)
      for k in "${UP_KEYS[@]}"; do if [ -n "${!k:-}" ]; then envset "$ENV_FILE" "$k" "${!k}"; fi; done
      # a model without a key (your own network) takes the old provider's key out
      [ -n "${YGG_UPSTREAM_API_KEY:-}" ] || envset "$ENV_FILE" YGG_UPSTREAM_API_KEY ''
      say "config  $ENV_FILE (the model set)"; CHANGED="${CHANGED}yggdrasil.service "
    else say "config  $ENV_FILE (kept)"; fi
  else
    sed "s|@DATA@|$DATA_DIR|" "$HERE/yggdrasil.env.example" >"$ENV_FILE.new"
    chmod 600 "$ENV_FILE.new"
    for k in "${UP_KEYS[@]}"; do
      if [ -n "${!k:-}" ]; then envset "$ENV_FILE.new" "$k" "${!k}"; fi
    done
    mv "$ENV_FILE.new" "$ENV_FILE"
    say "config  $ENV_FILE (new$(grep -q '^YGG_UPSTREAM_BASE_URL=.' "$ENV_FILE" || echo '; set YGG_UPSTREAM_BASE_URL'))"
  fi
  # the key lives in $ENV_FILE (600) from here on: nothing this script starts later inherits it
  unset YGG_UPSTREAM_API_KEY
  FILES+=("$BIN_DIR/yggdrasil  755  brain binary" "$ENV_FILE  600  brain config (upstream URL + key)" "$DATA_DIR/  700  brain session store")

  # unit: regenerated from the template, replaced only if the content changed.
  sed -e "s|@BIN@|$BIN_DIR/yggdrasil|" -e "s|@ENV@|$ENV_FILE|" "$HERE/yggdrasil.service" >"$UNIT.new"
  place_unit "$UNIT.new" "$UNIT"
  say "data    $DATA_DIR"
}

# ------------------------------------------------------------------------- brain-only (as before)
if [ $MODE = brain ]; then
  NET=() FILES=() CHANGED=" "
  install_bin() { # src name — copy then rename, so a running binary is replaced atomically
    if same "$1" "$BIN_DIR/$2"; then say "binary  $BIN_DIR/$2 (unchanged)"
    else install -m 755 "$1" "$BIN_DIR/.$2.new"; mv -f "$BIN_DIR/.$2.new" "$BIN_DIR/$2"
      say "binary  $BIN_DIR/$2 ($(du -h "$BIN_DIR/$2" | cut -f1)) — restart the service to pick it up"; fi
  }
  place_unit() { if same "$1" "$2"; then rm -f "$1"; say "unit    $2 (unchanged)"; else mv -f "$1" "$2"; say "unit    $2"; fi; }
  install_brain
  [ $SYSTEMD_SEES = 1 ] && systemctl --user daemon-reload
  if [ $NOW = 1 ]; then
    grep -q '^YGG_UPSTREAM_BASE_URL=.' "$ENV_FILE" || { echo "--now: set YGG_UPSTREAM_BASE_URL in $ENV_FILE first" >&2; exit 1; }
    [ $SYSTEMD_SEES = 1 ] || { echo "--now: the user manager does not read $UNIT_DIR (or has no session bus); not starting" >&2; exit 1; }
    systemctl --user enable yggdrasil.service
    systemctl --user restart yggdrasil.service
    say "service enabled and (re)started"
  fi
  LISTEN=$(envget "$ENV_FILE" YGG_LISTEN); LISTEN=${LISTEN:-127.0.0.1:4096}
  case :$PATH: in *:"$BIN_DIR":*) ;; *) echo "note: $BIN_DIR is not on your PATH (the service doesn't need it)";; esac
  cat <<EOF

Next steps:
  1. Set your upstream:   \$EDITOR $ENV_FILE
       YGG_UPSTREAM_BASE_URL=https://api.openai.com/v1   (any OpenAI-compatible /v1)
       YGG_UPSTREAM_API_KEY=sk-...                       YGG_UPSTREAM_MODEL=gpt-4o-mini
  2. Start it:            systemctl --user enable --now yggdrasil
                          (already running? systemctl --user restart yggdrasil)
  3. Check it:            curl -s http://$LISTEN/session
  4. Point bifrost at it: set OPENCODE_URL=http://$LISTEN in BOTH
                            bifrost/branch/.env.local   (phone UI proxy)
                            bifrost/branch/voice/.env       (voice agent)
                          then: systemctl --user restart lk-pwa lk-agent
  (or run ./install.sh without --brain-only: it installs and wires the whole stack)
  Logs: journalctl --user -u yggdrasil -f
EOF
  exit 0
fi

# ==================================================================================== FULL STACK
LIVEKIT_VERSION=${LIVEKIT_VERSION:-1.13.7}
BF_CONF=$CONFIG_HOME/bifrost
BF_DATA=$DATA_HOME/bifrost
BF_STATE=$STATE_HOME/bifrost
BF_ENV=$BF_CONF/bifrost.env
MANIFEST=$BF_CONF/install-manifest.txt
RUN_DIR=$BF_STATE/run
LOG_DIR=$BF_STATE/log
NET=() FILES=() UNITS=() OFF=() SOFT=() CHANGED=" "

[ -n "$ROOT" ] && [ -f "$ROOT/branch/package.json" ] || die "no app found above $HERE (set BIFROST_ROOT=/path/to/yggdrasil)"
need_libs() { # binary — every shared library it links must be on this box (a clean Arch lacks libopus)
  local miss; miss=$(ldd "$1" 2>/dev/null | sed -n 's/^[[:space:]]*\([^ ]*\) => not found.*/\1/p' | tr '\n' ' ' || true)
  [ -z "$miss" ] && return 0
  case $miss in *libopus*) die "$(basename "$1") needs libopus — Arch: sudo pacman -S opus · Debian/Ubuntu: sudo apt install libopus0 · Fedora: sudo dnf install opus — then re-run" ;; esac
  die "$(basename "$1") needs shared libraries this box lacks: $miss— install them, then re-run"
}
rand() { head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
install_bin() { # src name unit — copy then rename, so a running binary is replaced atomically
  if same "$1" "$BIN_DIR/$2"; then say "binary  $BIN_DIR/$2 (unchanged)"
  else install -m 755 "$1" "$BIN_DIR/.$2.new"; mv -f "$BIN_DIR/.$2.new" "$BIN_DIR/$2"
    say "binary  $BIN_DIR/$2 ($(du -h "$BIN_DIR/$2" | cut -f1))"; CHANGED="$CHANGED$3 "; fi
}
place_unit() { # new target — units are 644 and hold no secrets
  local u; u=$(basename "$2"); chmod 644 "$1"
  if same "$1" "$2"; then rm -f "$1"; say "unit    $2 (unchanged)"; else mv -f "$1" "$2"; say "unit    $2"; CHANGED="$CHANGED$u "; fi
  UNITS+=("$u")
}
place_secret() { # new target unit what — generated config, mode 600, restart the unit when it changed
  chmod 600 "$1"
  if same "$1" "$2"; then rm -f "$1"; say "config  $2 (unchanged)"; else mv -f "$1" "$2"; say "config  $2"; CHANGED="$CHANGED$3 "; fi
  FILES+=("$2  600  $4")
}
unit_from() { # template unit — fill the @…@ placeholders
  sed -e "s|@BIN@|$BIN_DIR|g" -e "s|@CONF@|$BF_CONF|g" -e "s|@STATE@|$BF_STATE|g" -e "s|@PWA@|$ROOT/branch|g" \
      -e "s|@NODE@|${NODE:-node}|g" -e "s|@VOICE@|$BF_DATA/voice|g" -e "s|@AGENT@|$ROOT/branch/voice|g" \
      -e "s|@AGENTVENV@|$BF_DATA/agent/venv|g" -e "s|@LAN@|$LAN|g" "$HERE/$1" >"$UNIT_DIR/$1.new"
  place_unit "$UNIT_DIR/$1.new" "$UNIT_DIR/$1"
}
soft() { SOFT+=("$1: $2"); warn "$1 skipped — $2"; OFF+=("bifrost-$1.service"); }
need_python() { # sets PY, or fails soft for component $1
  PY=$(command -v python3 || true)
  if [ -z "$PY" ] || ! "$PY" -c 'import sys, venv, ensurepip; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    soft "$1" "needs python ≥ 3.10 with venv (Arch: sudo pacman -S python · Debian/Ubuntu: sudo apt install python3-venv), then re-run"
    return 1
  fi
}

say "bifrost full stack from $ROOT"
mkdir -p "$BIN_DIR" "$UNIT_DIR" "$BF_CONF" "$BF_DATA" "$BF_STATE" "$RUN_DIR" "$LOG_DIR"
chmod 700 "$BF_CONF" "$BF_STATE"

# ---------------------------------------------------------------------- stack config (bifrost.env)
if [ -e "$BF_ENV" ]; then say "config  $BF_ENV (kept)"
else install -m 600 "$HERE/bifrost.env.example" "$BF_ENV.new"; mv "$BF_ENV.new" "$BF_ENV"; say "config  $BF_ENV (new)"; fi
chmod 600 "$BF_ENV"
for k in $(sed -n 's/^#\{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\1/p' "$HERE/bifrost.env.example" | sort -u); do
  [ -n "${!k:-}" ] && [ "$(envget "$BF_ENV" "$k")" != "${!k}" ] && { envset "$BF_ENV" "$k" "${!k}"; say "config  $k from the environment → bifrost.env"; }
done
cfg() { local v; v=$(envget "$BF_ENV" "$1"); printf '%s' "${v:-${2:-}}"; }
[ -n "$(cfg BIFROST_ADMIN_TOKEN)" ] || envset "$BF_ENV" BIFROST_ADMIN_TOKEN "admin-$(rand 32)"

# ------------------------------------------------------------------- your trunk (BIFROST_TRUNK)
# The connect line trunk.sh printed on your VPS: wss://NAME[:PORT]/ap#pin=AA:BB:…,token=HEX.
# With it, the bridge dials OUT to the trunk (pinned key, the token), the app is served through it
# at https://NAME (devices mode, loopback only), other roots join through it, and the brain learns them.
case $TRUNK_ARG in
  '') ;;
  off|none) [ -n "$(cfg BIFROST_TRUNK)" ] && { envset "$BF_ENV" BIFROST_TRUNK ""; say "trunk   off (BIFROST_TRUNK cleared)"; } ;;
  *) if [ "$(cfg BIFROST_TRUNK)" != "$TRUNK_ARG" ]; then envset "$BF_ENV" BIFROST_TRUNK "$TRUNK_ARG"; say "config  BIFROST_TRUNK from --trunk → bifrost.env"; fi ;;
esac
TRUNK=$(cfg BIFROST_TRUNK)
if [ -n "$TRUNK" ]; then
  T_URL=${TRUNK%%#*} T_FRAG=${TRUNK#*#}
  [ "$T_FRAG" != "$TRUNK" ] || die "BIFROST_TRUNK: no #pin=…,token=… part — copy the WHOLE line trunk.sh printed (in single quotes)"
  T_FRAG=$(printf '%s' "$T_FRAG" | sed 's/%20/ /g; s/%3[Aa]/:/g; s/[&;]/,/g')
  T_PIN=$(printf '%s\n' "$T_FRAG" | tr ',' '\n' | sed -n 's/^pin=//p' | head -1 | sed 's/^sha-256[ :]*//I' | tr '[:lower:]' '[:upper:]')
  T_TOKEN=$(printf '%s\n' "$T_FRAG" | tr ',' '\n' | sed -n 's/^token=//p' | head -1)
  printf '%s' "$T_PIN" | grep -Eqx '([0-9A-F]{2}:){31}[0-9A-F]{2}' || die "BIFROST_TRUNK: the pin is not 32 hex bytes (AA:BB:…) — copy the whole line trunk.sh printed"
  printf '%s' "$T_TOKEN" | grep -Eqx '[0-9a-f]{32,128}' || die "BIFROST_TRUNK: no token=… (hex) in the line — copy the whole line trunk.sh printed"
  T_HOSTPORT=$(printf '%s' "$T_URL" | sed -n 's|^wss://\([A-Za-z0-9.-]*\(:[0-9]*\)\{0,1\}\)/[A-Za-z0-9/_-]*$|\1|p')
  [ -n "$T_HOSTPORT" ] || die "BIFROST_TRUNK: '$T_URL' is not wss://NAME[:PORT]/ap"
  T_HOSTPORT=${T_HOSTPORT%:443}
  T_PIN="sha-256 $T_PIN"
  T_PUBLIC=https://$T_HOSTPORT
  [ "$(cfg BIFROST_AUTH devices)" = devices ] || die "a trunk needs BIFROST_AUTH=devices (pairing) — tailnet mode would let anyone on the internet in. Fix $BF_ENV and re-run"
  [ -n "$(cfg BIFROST_ROOTLINK_SECRET)" ] || envset "$BF_ENV" BIFROST_ROOTLINK_SECRET "$(rand 64)"
  say "trunk   $T_PUBLIC (pinned $(printf '%s' "$T_PIN" | cut -c1-24)…)"
fi
FILES+=("$BF_ENV  600  stack config (edit this, then re-run install.sh)")

LAN=$(cfg BIFROST_LAN_IP)
[ -n "$LAN" ] || LAN=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1)
[ -n "$LAN" ] || LAN=$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)
[ -n "$LAN" ] || { warn "no LAN address found — phones cannot reach this box; set BIFROST_LAN_IP"; LAN=127.0.0.1; }
APP_HOST=$(cfg BIFROST_APP_HOST 0.0.0.0) APP_PORT=$(cfg BIFROST_APP_PORT 8082)
# behind the trunk the app trusts X-Forwarded-For from the bridge: it must not be reachable from the LAN
[ -n "$TRUNK" ] && APP_HOST=127.0.0.1
ROOTLINK_PORT=$(cfg BIFROST_ROOTLINK_PORT 7892)
# the root <-> root leg (with a trunk): the hub's WireGuard node — its loopback door (the brain calls
# the other roots through it), its udp (the bridge's wg_local) and the bridge's relay socket (wg_relay)
WG_PORT=$(cfg BIFROST_WG_PORT 7893) WG_UDP=$(cfg BIFROST_WG_UDP_PORT 7894) WG_RELAY=$(cfg BIFROST_WG_RELAY_PORT 7895)
BRIDGE_PORT=$(cfg BIFROST_BRIDGE_PORT 7890) MEDIA_PORT=$(cfg BIFROST_MEDIA_PORT 7891)
VOICE_PORT=$(cfg BIFROST_VOICE_PORT 8000) AGENT_PORT=$(cfg AGENT_HTTP_PORT 8081)
LK_MODE=$(cfg LIVEKIT_MODE binary) LK_PORT=$(cfg LIVEKIT_PORT 7880)
LK_TCP=$(cfg LIVEKIT_TCP_PORT 7881) LK_UDP=$(cfg LIVEKIT_UDP_PORT 7882)
SPEACHES=$(cfg SPEACHES_URL "http://127.0.0.1:$VOICE_PORT/v1")
case $SPEACHES in http://127.0.0.1:*|http://localhost:*) VOICE_LOCAL=1 ;; *) VOICE_LOCAL=0 ;; esac
case $LK_MODE in
  binary)
    [ -n "$(cfg LIVEKIT_API_KEY)" ] || envset "$BF_ENV" LIVEKIT_API_KEY "API$(rand 12)"
    [ -n "$(cfg LIVEKIT_API_SECRET)" ] || envset "$BF_ENV" LIVEKIT_API_SECRET "$(rand 48)"
    # behind the trunk the phone reaches LiveKit through it: signaling = wss://<trunk>/rtc (the
    # bridge routes /rtc, device-gated), media = ICE over TCP via <trunk>:443 (BIFROST_TRUNK_ICE)
    if [ -n "$TRUNK" ]; then LK_DEF=wss://$T_HOSTPORT; else LK_DEF=ws://$LAN:$LK_PORT; fi
    LK_PHONE=$(cfg LIVEKIT_URL "$LK_DEF") LK_LOCAL=ws://127.0.0.1:$LK_PORT LK_API=http://127.0.0.1:$LK_PORT ;;
  cloud)
    LK_PHONE=$(cfg LIVEKIT_URL) LK_LOCAL=$LK_PHONE LK_API=$(printf '%s' "$LK_PHONE" | sed 's|^ws|http|') ;;
  *) die "LIVEKIT_MODE=$LK_MODE in $BF_ENV — use binary or cloud" ;;
esac
LK_KEY=$(cfg LIVEKIT_API_KEY) LK_SECRET=$(cfg LIVEKIT_API_SECRET)
if [ "$LK_MODE" = cloud ] && { [ -z "$LK_PHONE" ] || [ -z "$LK_KEY" ] || [ -z "$LK_SECRET" ]; }; then
  warn "LIVEKIT_MODE=cloud needs LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET in $BF_ENV — voice stays off until set"
fi

# ---------------------------------------------------------------------------- preflight: ports
# A port held by our own running unit is fine (re-run); anything else is failure mode #1.
ours() { # unit — is it ours and running?
  [ $SYSTEMD_SEES = 1 ] && systemctl --user is-active --quiet "$1" && return 0
  [ -f "$RUN_DIR/$1.pid" ] && kill -0 "$(cat "$RUN_DIR/$1.pid")" 2>/dev/null
}
BUSY=()
check_port() { # proto port unit
  command -v ss >/dev/null || return 0
  ours "$3" && return 0
  local who; who=$(ss -Hln"$1"p "sport = :$2" 2>/dev/null | head -1 | grep -o 'users:.*' || true)
  if [ -n "$(ss -Hln"$1" "sport = :$2" 2>/dev/null | head -1)" ]; then BUSY+=("$1/$2 (wanted by $3) is taken ${who:-(owner hidden: another user)}"); fi
}
BRAIN_LISTEN=$(envget "$ENV_FILE" YGG_LISTEN); BRAIN_LISTEN=${BRAIN_LISTEN:-${YGG_LISTEN:-127.0.0.1:4100}}
on brain && check_port t "${BRAIN_LISTEN##*:}" yggdrasil.service
on app && check_port t "$APP_PORT" bifrost-app.service
on bridge && { check_port t "$BRIDGE_PORT" bifrost-bridge.service; check_port u "$MEDIA_PORT" bifrost-bridge.service; }
on bridge && [ -n "$TRUNK" ] && check_port t "$ROOTLINK_PORT" bifrost-bridge.service
on bridge && [ -n "$TRUNK" ] && { check_port t "$WG_PORT" bifrost-wg.service; check_port u "$WG_UDP" bifrost-wg.service; check_port u "$WG_RELAY" bifrost-bridge.service; }
on voice && [ $VOICE_LOCAL = 1 ] && check_port t "$VOICE_PORT" bifrost-voice.service
on livekit && [ "$LK_MODE" = binary ] && { check_port t "$LK_PORT" bifrost-livekit.service; check_port t "$LK_TCP" bifrost-livekit.service; check_port u "$LK_UDP" bifrost-livekit.service; }
on agent && check_port t "$AGENT_PORT" bifrost-agent.service
if [ ${#BUSY[@]} -gt 0 ]; then
  for b in "${BUSY[@]}"; do warn "port $b"; done
  die "pick free ports in $BF_ENV (BIFROST_APP_PORT, BIFROST_BRIDGE_PORT, BIFROST_MEDIA_PORT, BIFROST_ROOTLINK_PORT, BIFROST_WG_PORT, BIFROST_WG_UDP_PORT, BIFROST_WG_RELAY_PORT, BIFROST_VOICE_PORT, LIVEKIT_*_PORT, AGENT_HTTP_PORT; the brain's is YGG_LISTEN in $ENV_FILE), then re-run. Nothing was installed."
fi

# ------------------------------------------------------------------------------------- 1. brain
if on brain; then install_brain; fi
BRAIN_LISTEN=$(envget "$ENV_FILE" YGG_LISTEN); BRAIN_LISTEN=${BRAIN_LISTEN:-127.0.0.1:4100}
BRAIN_URL=http://$BRAIN_LISTEN
# the trunk: the brain has a name in the tree, learns every root that links (the bridge's /_roots, no
# restart) and shares the peer token with the app (handed to joining roots). Set once; yours win.
ROOT_NAME='' PEER_TOKEN=''
if [ -n "$TRUNK" ] && [ -f "$ENV_FILE" ]; then
  brain_set() { # KEY VALUE — only when different; the brain restarts
    [ "$(envget "$ENV_FILE" "$1")" = "$2" ] && return 0
    envset "$ENV_FILE" "$1" "$2"; say "brain   $1 → $ENV_FILE"; CHANGED="${CHANGED}yggdrasil.service "
  }
  ROOT_NAME=$(envget "$ENV_FILE" YGG_ROOT_NAME)
  if [ -z "$ROOT_NAME" ]; then
    ROOT_NAME=$(uname -n | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9-]/-/g; s/^-*//; s/-*$//' | cut -c1-40)
    case $ROOT_NAME in ''|local|join|localhost) ROOT_NAME=home ;; esac
    brain_set YGG_ROOT_NAME "$ROOT_NAME"
  fi
  PEER_TOKEN=$(envget "$ENV_FILE" YGG_PEER_TOKEN)
  [ -n "$PEER_TOKEN" ] || { PEER_TOKEN="peer-$(rand 40)"; brain_set YGG_PEER_TOKEN "$PEER_TOKEN"; }
  # the roots whose keys your phone approved, from the hub's WireGuard node; their brains inside the tunnel
  if on bridge; then
    brain_set YGG_PEERS_FROM "http://127.0.0.1:$WG_PORT/_wg/_roots"
    brain_set YGG_PEERS_VIA "http://127.0.0.1:$WG_PORT/_wg/{id}"
  else
    brain_set YGG_PEERS_FROM "http://127.0.0.1:$BRIDGE_PORT/_roots"
  fi
fi

# ------------------------------------------------------------------------------------ 2. bridge
if on bridge; then
  SRC=$(net_src)
  if [ -z "$SRC" ]; then
    [ $FROM_SOURCE = 1 ] || die "no prebuilt trunk here — use the release installer, or --from-source in a checkout"
    # shellcheck disable=SC1091
    command -v cargo >/dev/null || { [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"; }
    command -v cargo >/dev/null || die "--from-source: no cargo (install Rust with your package manager, e.g. pacman -S rust) and re-run"
    say "building the bridge (cargo build --release --locked)"
    cargo build --release --locked --manifest-path "$ROOT/trunk/Cargo.toml"
    SRC=$ROOT/trunk/target/release/trunk
    NET+=("crates.io (cargo build of trunk)")
  fi
  need_libs "$SRC"
  install_bin "$SRC" trunk bifrost-bridge.service
  FILES+=("$BIN_DIR/trunk  755  bridge binary")
  KEY=$(sed -n 's/^private_key = "\(.*\)"/\1/p' "$BF_CONF/bridge.toml" 2>/dev/null | head -1 || true)
  [ -n "$KEY" ] || KEY=$("$BIN_DIR/trunk" keygen | sed -n 's/^private_key = "\(.*\)"/\1/p')
  [ -n "$KEY" ] || die "trunk keygen produced no key"
  cat >"$BF_CONF/bridge.toml.new" <<TOML
# GENERATED by install.sh from bifrost.env (the private key is kept across runs). Mode 600.
[node]
name = "$(uname -n)"
private_key = "$KEY"

[bridge]
http = "0.0.0.0:$BRIDGE_PORT"
media = "$LAN:$MEDIA_PORT"
tokens_file = "$BF_STATE/devices.json"
candidates = ["$LAN"]
dtls_cert_file = "$BF_STATE/bridge-dtls.json"
public_url = "http://$LAN:$BRIDGE_PORT"
TOML
  if [ -n "$TRUNK" ]; then
    cat >>"$BF_CONF/bridge.toml.new" <<TOML
# the trunk (BIFROST_TRUNK): the switchboard's "local" is the hub brain; other roots link in through it
opencode_url = "$BRAIN_URL"
root_link_secret = "$(cfg BIFROST_ROOTLINK_SECRET)"

[bridge.root-link]
enabled = true
listen = "127.0.0.1:$ROOTLINK_PORT"
result_secs = 300
# root <-> root brain calls ride WireGuard (bifrost-wg.service); the bridge relays ciphertext only
wg_relay = "127.0.0.1:$WG_RELAY"
wg_local = "127.0.0.1:$WG_UDP"

# dial OUT to your trunk (pinned key + token); phones and roots reach this box through it
[ap]
url = "$T_URL"
pin = "$T_PIN"
token = "$T_TOKEN"
upstream = "127.0.0.1:$APP_PORT"
TOML
    # voice through the trunk (LIVEKIT_MODE=binary): LiveKit's signaling and its ICE-TCP port. The
    # ICE target is the box's own address, never loopback: LiveKit's TCP mux files a connection
    # under the interface address it arrived on, and loopback is not one of its candidates.
    if [ "$LK_MODE" = binary ] && on livekit; then
      printf 'livekit = "127.0.0.1:%s"\ntcp = { livekit-ice = "%s:%s" }\n' "$LK_PORT" "$LAN" "$LK_TCP" >>"$BF_CONF/bridge.toml.new"
    fi
  fi
  place_secret "$BF_CONF/bridge.toml.new" "$BF_CONF/bridge.toml" bifrost-bridge.service "bridge config (node private key)"
  unit_from bifrost-bridge.service
  FILES+=("$BF_STATE/devices.json  600  paired devices (app + bridge share it; created on first pair)"
          "$BF_STATE/bridge-dtls.json  600  bridge DTLS identity (created on first start)")
  if [ -n "$TRUNK" ]; then
    # the hub's WireGuard node (docs/spec-join.md, "The hub's node"): its key never leaves this box;
    # its peers are the roots whose keys your phone approved (roots.json), while their approver is
    # paired (devices.json) — revoking the phone cuts their tunnels
    WG_KEY=$BF_STATE/hub-wg.key
    [ -s "$WG_KEY" ] && [ -s "$WG_KEY.pub" ] || say "wg      new key $WG_KEY"
    WG_FP=$("$BIN_DIR/trunk" wg-key "$WG_KEY" | sed -n 's/^fingerprint = "\(.*\)"$/\1/p')
    [ -n "$WG_FP" ] || die "trunk wg-key made no key ($WG_KEY)"
    cat >"$BF_CONF/wg-hub.toml.new" <<TOML
# GENERATED by install.sh — the hub's WireGuard node. No secret inside (the key is $WG_KEY, mode 600).
[wg]
key_file = "$WG_KEY"
udp = "127.0.0.1:$WG_UDP"
relay = "127.0.0.1:$WG_RELAY"
http = "127.0.0.1:$WG_PORT"
brain = "$BRAIN_URL"
roots_file = "$BF_STATE/roots.json"
devices_file = "$BF_STATE/devices.json"
TOML
    place_secret "$BF_CONF/wg-hub.toml.new" "$BF_CONF/wg-hub.toml" bifrost-wg.service "the hub's WireGuard node config"
    unit_from bifrost-wg.service
    FILES+=("$WG_KEY  600  the hub's WireGuard key (fingerprint $WG_FP; .pub is handed to joining roots)")
  fi
fi

# ------------------------------------------------------------------------------------- 3. app
if on app; then
  PWA=$ROOT/branch
  if [ -x "$ROOT/bin/node" ]; then NODE=$ROOT/bin/node   # the release's own Node 24
  else
    NODE=$(command -v node || true)
    [ -n "$NODE" ] || die "node not found — install Node.js 24 (Arch: sudo pacman -S nodejs npm) and re-run"
  fi
  if [ $IN_RELEASE = 1 ]; then
    [ -f "$PWA/.next/BUILD_ID" ] || die "the release has no built app ($PWA/.next) — download it again (bash install.sh --update)"
    say "app     $PWA (prebuilt, $(sed -n '1p' "$ROOT/RELEASE"), node $("$NODE" --version))"
    # what the app keeps in its own folder (web-push subscriptions, a queued message) moves along on an update
    for f in .push-subs.json .oc-queue.json; do
      [ -e "$PWA/$f" ] && continue
      for o in $(unpacked | sort -rV); do [ -f "$REL_HOME/$o/branch/$f" ] && { cp -p "$REL_HOME/$o/branch/$f" "$PWA/$f"; break; }; done
    done
  elif ! app_built; then
    [ $FROM_SOURCE = 1 ] || die "the app in $PWA is not built (or older than its sources) — --from-source builds it (npm, Node 24)"
    command -v npm >/dev/null || die "--from-source: npm not found (Arch: sudo pacman -S nodejs npm)"
    say "app     npm install + npm run build in $PWA (takes a few minutes)"
    (cd "$PWA" && npm install --no-audit --no-fund && npm run build) || die "app build failed (output above)"
    NET+=("registry.npmjs.org (npm install for the app)")
    CHANGED="${CHANGED}bifrost-app.service "
  else
    say "app     $PWA/.next is current (BIFROST_REBUILD=1 forces a rebuild)"
  fi
  {
    echo "# GENERATED by install.sh from bifrost.env — edit that file and re-run install.sh. Mode 600."
    echo "PORT=$APP_PORT"
    echo "HOST=$APP_HOST"
    echo "NODE_ENV=production"
    echo "OPENCODE_URL=$BRAIN_URL"
    echo "BIFROST_AUTH=$(cfg BIFROST_AUTH devices)"
    echo "BIFROST_ADMIN_TOKEN=$(cfg BIFROST_ADMIN_TOKEN)"
    echo "BIFROST_DEVICES_FILE=$BF_STATE/devices.json"
    echo "BIFROST_BRIDGE_URL=http://127.0.0.1:$BRIDGE_PORT"
    if [ -n "$TRUNK" ]; then
      echo "BIFROST_PUBLIC_URL=$T_PUBLIC"
      echo "BIFROST_TRUST_PROXY=1"
      echo "TRUNK_BIN=$BIN_DIR/trunk"
      echo "BIFROST_BRIDGE_CONFIG=$BF_CONF/bridge.toml"
      echo "BIFROST_ROOTLINK_URL=wss://$T_HOSTPORT/rootlink"
      # approvals hand joining roots the hub's WireGuard key (their tunnel's one peer)
      on bridge && echo "TRUNK_WG_PUB_FILE=$BF_STATE/hub-wg.key.pub"
      echo "YGG_PEER_TOKEN=$PEER_TOKEN"
      [ -n "$ROOT_NAME" ] && echo "YGG_ROOT_NAME=$ROOT_NAME"
      # the phone lands on the brain's coordinator: only a session titled [MAIN] may start work on other roots
      echo "BIFROST_MAIN_TITLE=$(cfg BIFROST_MAIN_TITLE '[MAIN]')"
      # voice over the trunk: the phone adds the trunk's :443 as its ICE-TCP candidate (resolved here)
      if [ "$LK_MODE" = binary ] && on livekit; then echo "BIFROST_TRUNK_ICE=$(cfg BIFROST_TRUNK_ICE auto)"; fi
    else
      echo "BIFROST_PUBLIC_URL=http://$LAN:$APP_PORT"
    fi
    echo "SPEACHES_URL=$SPEACHES"
    # only a LiveKit that runs: the app mints voice tokens for paired phones whenever these are set,
    # so a box without one (--skip livekit) leaves them out and says "voice isn't set up" instead
    if [ "$LK_MODE" = cloud ] || on livekit; then
      echo "LIVEKIT_URL=$LK_PHONE"
      echo "LIVEKIT_API_URL=$LK_API"
      echo "LIVEKIT_API_KEY=$LK_KEY"
      echo "LIVEKIT_API_SECRET=$LK_SECRET"
    fi
    # STT_MODEL(_ROOMS): the voice agent's, repeated here so the settings page can say what voice to text runs on
    for k in STT_MODEL STT_MODEL_ROOMS TTS_MODEL TTS_MODEL_EN TTS_VOICE_EN TTS_MODEL_FR TTS_VOICE_FR VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY; do
      v=$(cfg "$k"); [ -n "$v" ] && echo "$k=$v"
    done
  } >"$BF_CONF/app.env.new"
  place_secret "$BF_CONF/app.env.new" "$BF_CONF/app.env" bifrost-app.service "app env (generated: admin token, LiveKit secret)"
  unit_from bifrost-app.service
fi

# ------------------------------------------------------------------------------------- 4. voice
if on voice; then
  if [ $VOICE_LOCAL = 0 ]; then
    say "voice   SPEACHES_URL=$SPEACHES is a remote speech server — the local one is not installed"
    curl -sf -m 4 "$SPEACHES/models" >/dev/null || warn "voice: $SPEACHES/models does not answer from here (yet)"
    NET+=("$SPEACHES/models (reachability probe)")
    OFF+=("bifrost-voice.service")
  elif need_python voice; then
    V=$BF_DATA/voice
    mkdir -p "$V"
    for f in voice_server.py get_models.sh requirements.txt; do
      install -m 644 "$ROOT/edge/$f" "$V/.$f.new"
      if same "$V/.$f.new" "$V/$f"; then rm -f "$V/.$f.new"; else mv -f "$V/.$f.new" "$V/$f"; CHANGED="${CHANGED}bifrost-voice.service "; fi
    done
    chmod 755 "$V/get_models.sh"
    [ -x "$V/venv/bin/python" ] || "$PY" -m venv "$V/venv"
    VOICE_OK=1
    if ! same "$V/requirements.txt" "$V/venv/.installed-requirements"; then
      say "voice   pip install sherpa-onnx + server deps into $V/venv"
      NET+=("pypi.org (pip: voice server deps — sherpa-onnx, fastapi, uvicorn, numpy)")
      if "$V/venv/bin/pip" install --disable-pip-version-check -q -r "$V/requirements.txt"; then
        cp "$V/requirements.txt" "$V/venv/.installed-requirements"
      else VOICE_OK=0; soft voice "pip could not install its deps (output above) — fix and re-run"; fi
    else say "voice   venv deps current"; fi
  fi
  if [ $VOICE_LOCAL = 1 ] && [ "${VOICE_OK:-0}" = 1 ]; then
    printf '# GENERATED by install.sh from bifrost.env.\nEDGE_PORT=%s\nEDGE_MODELS=%s\n' "$VOICE_PORT" "$V/models" >"$BF_CONF/voice.env.new"
    place_secret "$BF_CONF/voice.env.new" "$BF_CONF/voice.env" bifrost-voice.service "voice env (generated)"
    unit_from bifrost-voice.service
    FILES+=("$V/  755  voice server + venv; models/ fills on first start (~200 MB)")
    NET+=("github.com/k2-fsa/sherpa-onnx/releases (bifrost-voice FIRST START: whisper-tiny.en, silero VAD, piper fr+en voices)")
  fi
fi

# ----------------------------------------------------------------------------------- 5. livekit
if on livekit && [ "$LK_MODE" = binary ]; then
  case $(uname -m) in x86_64|amd64) LK_ARCH=amd64 ;; aarch64|arm64) LK_ARCH=arm64 ;; *) LK_ARCH= ;; esac
  if [ -n "${LIVEKIT_BINARY:-}" ]; then LK_SRC=$LIVEKIT_BINARY
  elif [ -x "$HERE/livekit-server" ]; then LK_SRC=$HERE/livekit-server
  elif [ -x "$ROOT/bin/livekit-server" ] && "$ROOT/bin/livekit-server" --version 2>/dev/null | grep -q " $LIVEKIT_VERSION\$"; then
    LK_SRC=$ROOT/bin/livekit-server   # the release's (sha256-checked when the release was built)
  elif [ -x "$BIN_DIR/livekit-server" ] && "$BIN_DIR/livekit-server" --version 2>/dev/null | grep -q " $LIVEKIT_VERSION\$"; then LK_SRC=$BIN_DIR/livekit-server
  elif [ -z "$LK_ARCH" ]; then die "no livekit-server build for $(uname -m) — set LIVEKIT_MODE=cloud in $BF_ENV"
  else
    T=$(mktemp -d); REL=https://github.com/livekit/livekit/releases/download/v$LIVEKIT_VERSION
    TGZ=livekit_${LIVEKIT_VERSION}_linux_$LK_ARCH.tar.gz
    say "livekit download $REL/$TGZ"
    curl -fsSL --retry 3 -o "$T/$TGZ" "$REL/$TGZ" && curl -fsSL --retry 3 -o "$T/checksums.txt" "$REL/checksums.txt" ||
      die "livekit-server download failed — check the network, or set LIVEKIT_MODE=cloud in $BF_ENV"
    (cd "$T" && grep " $TGZ\$" checksums.txt | sha256sum -c --quiet -) || die "livekit-server checksum mismatch — refusing to install"
    tar -xzf "$T/$TGZ" -C "$T" livekit-server
    LK_SRC=$T/livekit-server
    NET+=("github.com/livekit/livekit/releases v$LIVEKIT_VERSION (livekit-server $LK_ARCH, sha256 checked against checksums.txt)")
  fi
  install_bin "$LK_SRC" livekit-server bifrost-livekit.service
  [ -n "${T:-}" ] && rm -rf "$T"
  FILES+=("$BIN_DIR/livekit-server  755  LiveKit server v$LIVEKIT_VERSION")
  cat >"$BF_CONF/livekit.yaml.new" <<YAML
# GENERATED by install.sh (LIVEKIT_MODE=binary) from bifrost.env. Mode 600: holds the API secret.
port: $LK_PORT
bind_addresses:
  - 0.0.0.0
rtc:
  tcp_port: $LK_TCP
  udp_port: $LK_UDP
  use_external_ip: false
keys:
  $LK_KEY: $LK_SECRET
logging:
  level: info
YAML
  place_secret "$BF_CONF/livekit.yaml.new" "$BF_CONF/livekit.yaml" bifrost-livekit.service "LiveKit config (API key + secret)"
  unit_from bifrost-livekit.service
else
  OFF+=("bifrost-livekit.service")
fi

# ------------------------------------------------------------------------------------- 6. agent
AGENT_GO=0
if on agent; then
  if [ -z "$LK_PHONE" ] || [ -z "$LK_KEY" ]; then soft agent "LiveKit is not configured (LIVEKIT_MODE=cloud without URL/key)"
  elif need_python agent; then
    AGENT_GO=1
    AV=$BF_DATA/agent/venv
    mkdir -p "$BF_DATA/agent"
    [ -x "$AV/bin/python" ] || "$PY" -m venv "$AV"
    if ! same "$ROOT/branch/voice/pyproject.toml" "$AV/.installed-pyproject"; then
      say "agent   installing livekit-agents into $AV (a few minutes)"
      NET+=("pypi.org (pip/uv: livekit-agents + plugins)")
      AGENT_DEPS=0
      if command -v uv >/dev/null; then
        (cd "$ROOT/branch/voice" && UV_PROJECT_ENVIRONMENT=$AV uv sync --frozen --no-dev) && AGENT_DEPS=1
      else
        mapfile -t DEPS < <(sed -n '/^dependencies = \[/,/^\]/p' "$ROOT/branch/voice/pyproject.toml" | sed -n 's/^ *"\(.*\)",\{0,1\}$/\1/p')
        [ ${#DEPS[@]} -gt 0 ] && "$AV/bin/pip" install --disable-pip-version-check -q "${DEPS[@]}" && AGENT_DEPS=1
      fi
      if [ $AGENT_DEPS = 1 ]; then
        NET+=("huggingface.co + github (agent.py download-files: silero VAD, turn-detector)")
        (cd "$ROOT/branch/voice" && "$AV/bin/python" agent.py download-files) || warn "agent: model pre-download failed — it retries on start"
        cp "$ROOT/branch/voice/pyproject.toml" "$AV/.installed-pyproject"
        CHANGED="${CHANGED}bifrost-agent.service "
      fi
      [ $AGENT_DEPS = 1 ] || { AGENT_GO=0; soft agent "pip could not install livekit-agents (output above) — fix and re-run"; }
    else say "agent   venv deps current"; fi
  fi
  if [ $AGENT_GO = 1 ]; then
    {
      echo "# GENERATED by install.sh from bifrost.env — edit that file and re-run install.sh. Mode 600."
      echo "LIVEKIT_URL=$LK_LOCAL"
      echo "LIVEKIT_API_KEY=$LK_KEY"
      echo "LIVEKIT_API_SECRET=$LK_SECRET"
      echo "OPENCODE_URL=$BRAIN_URL"
      echo "SPEACHES_URL=$SPEACHES"
      echo "AGENT_HTTP_PORT=$AGENT_PORT"
      # the phone's TTS over the voice room (through the trunk): the app's /api/tts/stream on loopback
      echo "APP_URL=http://127.0.0.1:$APP_PORT"
      for k in STT_MODEL STT_MODEL_ROOMS TTS_MODEL TTS_VOICE VOICE_MODEL; do v=$(cfg "$k"); [ -n "$v" ] && echo "$k=$v"; done
    } >"$BF_CONF/agent.env.new"
    place_secret "$BF_CONF/agent.env.new" "$BF_CONF/agent.env" bifrost-agent.service "agent env (generated: LiveKit secret)"
    unit_from bifrost-agent.service
    FILES+=("$AV/  755  voice agent venv")
  fi
fi

# ----------------------------------------------------------------------------- start everything
BRAIN_READY=0; grep -q '^YGG_UPSTREAM_BASE_URL=.' "$ENV_FILE" 2>/dev/null && BRAIN_READY=1
STARTED=()
run_direct() { # unit — run the unit's own ExecStartPre/ExecStart with its environment, under nohup
  local u=$1 f=$UNIT_DIR/$1 wd=$HOME cmd='' line k v
  local -a envs=() files=() pre=()
  while IFS= read -r line; do
    case $line in
      WorkingDirectory=*) wd=${line#*=} ;; Environment=*) envs+=("${line#*=}") ;;
      EnvironmentFile=*) files+=("${line#*=}") ;; ExecStartPre=*) pre+=("${line#*=}") ;; ExecStart=*) cmd=${line#*=} ;;
    esac
  done <"$f"
  [ -f "$RUN_DIR/$u.pid" ] && kill -- "-$(cat "$RUN_DIR/$u.pid")" 2>/dev/null && sleep 1
  (
    for e in "${envs[@]}"; do export "${e?}"; done
    for ef in "${files[@]}"; do
      while IFS= read -r line; do
        case $line in ''|\#*) continue ;; esac
        k=${line%%=*} v=${line#*=}
        [[ $k =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && export "$k=$v"
      done <"$ef"
    done
    cd "$wd"
    local full=
    for p in "${pre[@]}"; do full="$full$p && "; done
    setsid nohup sh -c "${full}exec $cmd" >>"$LOG_DIR/$u.log" 2>&1 </dev/null &
    echo $! >"$RUN_DIR/$u.pid"
  )
}
if [ $START = 1 ]; then
  if [ $SYSTEMD_SEES = 1 ] && [ $DIRECT = 0 ]; then
    # lingering: the user services keep running after you log out, and start at boot (best effort, like join.sh)
    if command -v loginctl >/dev/null && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" != yes ]; then
      if loginctl enable-linger "$(id -un)" 2>/dev/null; then say "linger  on: yggdrasil keeps running when you log out, and starts at boot"
      else warn "could not turn on lingering: yggdrasil runs only while you are logged in — to keep it running: sudo loginctl enable-linger $(id -un)"; fi
    fi
    systemctl --user daemon-reload
    for u in "${OFF[@]}"; do
      [ -f "$UNIT_DIR/$u" ] && { systemctl --user disable --now "$u" >/dev/null 2>&1 || true; say "stopped $u (not part of this install)"; }
    done
    for u in "${UNITS[@]}"; do
      [ "$u" = yggdrasil.service ] && [ $BRAIN_READY = 0 ] && { warn "brain not started: set YGG_UPSTREAM_BASE_URL (+ YGG_UPSTREAM_API_KEY) in $ENV_FILE, then: systemctl --user restart yggdrasil"; systemctl --user enable -q "$u"; continue; }
      systemctl --user enable -q "$u"
      if ! systemctl --user is-active --quiet "$u" || [[ $CHANGED == *" $u "* ]]; then
        systemctl --user restart --no-block "$u"; say "start   $u"; STARTED+=("$u")
      else say "running $u (unchanged)"; fi
    done
  elif [ $DIRECT = 1 ]; then
    for u in "${OFF[@]}"; do [ -f "$RUN_DIR/$u.pid" ] && kill -- "-$(cat "$RUN_DIR/$u.pid")" 2>/dev/null; rm -f "$RUN_DIR/$u.pid"; done
    for u in "${UNITS[@]}"; do
      [ "$u" = yggdrasil.service ] && [ $BRAIN_READY = 0 ] && { warn "brain not started: set YGG_UPSTREAM_BASE_URL in $ENV_FILE and re-run"; continue; }
      if ours "$u" && [[ $CHANGED != *" $u "* ]]; then say "running $u (unchanged, pid $(cat "$RUN_DIR/$u.pid"))"
      else run_direct "$u"; say "start   $u (nohup, pid $(cat "$RUN_DIR/$u.pid"), log $LOG_DIR/$u.log)"; STARTED+=("$u"); fi
    done
  else
    warn "no systemd user session here (failure mode #2 in README.md) — the units are written but nothing was started."
    warn "fix: log in normally (or: sudo loginctl enable-linger $(id -un)), then re-run; or run them without systemd: ./install.sh --direct"
    START=0
  fi
fi

# ------------------------------------------------------------------------------- health checks
wait_http() { # url seconds → prints the http status (000 = nothing answered)
  local c=000; for _ in $(seq "$2"); do c=$(curl -s -o /dev/null -m 3 -w '%{http_code}' "$1" || true); [ "$c" = 200 ] && break; sleep 1; done; echo "$c"
}
HEALTH=()
if [ $START = 1 ]; then
  say "health checks"
  APP_LOCAL=127.0.0.1; [ "$APP_HOST" = 0.0.0.0 ] || [ "$APP_HOST" = 127.0.0.1 ] || APP_LOCAL=$APP_HOST
  on brain && [ $BRAIN_READY = 1 ] && HEALTH+=("brain   $BRAIN_URL/session → $(wait_http "$BRAIN_URL/session" 20)")
  on bridge && HEALTH+=("bridge  http://127.0.0.1:$BRIDGE_PORT/identity → $(wait_http "http://127.0.0.1:$BRIDGE_PORT/identity" 20)")
  on bridge && [ -n "$TRUNK" ] && HEALTH+=("wg      http://127.0.0.1:$WG_PORT/_wg → $(wait_http "http://127.0.0.1:$WG_PORT/_wg" 20)")
  on app && HEALTH+=("app     http://$APP_LOCAL:$APP_PORT/pair → $(wait_http "http://$APP_LOCAL:$APP_PORT/pair" 60)")
  on livekit && [ "$LK_MODE" = binary ] && HEALTH+=("livekit http://127.0.0.1:$LK_PORT/ → $(wait_http "http://127.0.0.1:$LK_PORT/" 20)")
  if [ -n "$TRUNK" ] && on bridge && on app; then
    # the phone's way in, end to end: DNS → your VPS → the access point (its pinned key) → the bridge's
    # dial-out → the app. 503 = the trunk answers but this box is not connected (token or pin wrong?)
    B64PIN=$(printf '%s' "${T_PIN#sha-256 }" | tr -d ':' | basenc --base16 -d | base64)
    c=000; for _ in $(seq 30); do c=$(curl -sk -o /dev/null -m 5 -w '%{http_code}' --pinnedpubkey "sha256//$B64PIN" "$T_PUBLIC/pair" || true); [ "$c" = 200 ] && break; sleep 1; done
    case $c in 200) ;; 503) c="503 (the trunk answers, this box is not connected: run trunk.sh --rotate-token on the VPS and --trunk again with the new line)" ;;
      000) c="000 (no answer from $T_PUBLIC: DNS name, VPS firewall, trunk running? — or a different key than the pin)" ;; esac
    HEALTH+=("trunk   $T_PUBLIC/pair → $c")
  fi
  if on voice && [ $VOICE_LOCAL = 1 ] && [ -f "$UNIT_DIR/bifrost-voice.service" ]; then
    c=$(wait_http "http://127.0.0.1:$VOICE_PORT/healthz" 5)
    [ "$c" = 200 ] || c="$c (first start downloads ~200 MB of models — check again in a few minutes)"
    HEALTH+=("voice   http://127.0.0.1:$VOICE_PORT/healthz → $c")
  fi
  for h in "${HEALTH[@]}"; do printf '    %s\n' "$h"; done
fi

# ---------------------------------------------------------------------------------- manifest
{
  echo "# bifrost install manifest — written by install.sh $(date -u +%FT%TZ). Re-written on every run."
  echo "# from: $ROOT ($( [ $IN_RELEASE = 1 ] && sed -n '1p' "$ROOT/RELEASE" || echo 'a git checkout'))   mode: full stack   skipped: ${SKIP//,/ }"
  echo
  echo "[files]  (path  mode  what)"
  for f in "${FILES[@]}"; do echo "  $f"; done
  echo
  echo "[units]  ($UNIT_DIR, mode 644, no secrets inside)"
  for u in "${UNITS[@]}"; do echo "  $u"; done
  echo
  echo "[env key names]  (values live only in the 600 files above)"
  for f in "$ENV_FILE" "$BF_ENV" "$BF_CONF/app.env" "$BF_CONF/agent.env" "$BF_CONF/voice.env"; do
    [ -f "$f" ] && echo "  $f: $(sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' "$f" | sort -u | tr '\n' ' ')"
  done
  echo
  echo "[network calls install.sh can make]  (each only when needed; nothing else is contacted)"
  echo "  github.com/veraldar/yggdrasil/releases  the release: SHA256SUMS + its signature, then the archive (checked)"
  echo "  registry.npmjs.org                      npm install for the app (--from-source in a checkout only)"
  echo "  github.com/livekit/livekit/releases     livekit-server v$LIVEKIT_VERSION + checksums.txt (only when no release brought it)"
  echo "  pypi.org                                voice server deps (sherpa-onnx, fastapi, uvicorn, numpy) and the agent's (livekit-agents)"
  echo "  huggingface.co, github.com              agent.py download-files: silero VAD + turn-detector models (with the agent deps)"
  echo "  crates.io                               cargo build (--from-source in a checkout only)"
  echo "  \$SPEACHES_URL/models                    reachability probe, only when SPEACHES_URL points at a remote speech server"
  echo
  echo "[network calls made by this run]"
  if [ ${#NET[@]} -eq 0 ]; then echo "  none (everything was already current)"; else for n in "${NET[@]}"; do echo "  $n"; done; fi
  echo
  echo "[network at runtime]"
  echo "  brain → your YGG_UPSTREAM_BASE_URL (the only outbound call in normal use)"
  [ -n "$TRUNK" ] && echo "  bridge → $T_URL (your trunk: dial-out, pinned key; phones + roots come back through it)"
  echo "  bifrost-voice first start → github.com/k2-fsa/sherpa-onnx/releases (models, once)"
  [ "$LK_MODE" = cloud ] && echo "  app + agent → $LK_PHONE (LiveKit Cloud)"
  echo "  listening: app $APP_HOST:$APP_PORT · bridge 0.0.0.0:$BRIDGE_PORT + udp $LAN:$MEDIA_PORT · brain $BRAIN_LISTEN · voice 127.0.0.1:$VOICE_PORT$([ "$LK_MODE" = binary ] && echo " · livekit 0.0.0.0:$LK_PORT + tcp $LK_TCP + udp $LK_UDP") · agent :$AGENT_PORT$([ -n "$TRUNK" ] && echo " · wg node 127.0.0.1:$WG_PORT + udp $WG_UDP (relay $WG_RELAY)")"
  if [ ${#SOFT[@]} -gt 0 ]; then echo; echo "[skipped]"; for s in "${SOFT[@]}"; do echo "  $s"; done; fi
} >"$MANIFEST"
chmod 600 "$MANIFEST"
say "manifest $MANIFEST"
if [ $IN_RELEASE = 1 ] && [ "$ROOT" = "$REL_HOME/$(basename "$ROOT")" ]; then
  KEPT=''
  for o in $(unpacked | sort -rV); do
    [ "$o" = "$(basename "$ROOT")" ] && continue
    if [ -z "$KEPT" ]; then KEPT=$o; continue; fi
    rm -rf "${REL_HOME:?}/$o"; say "release $o removed (older than the two kept)"
  done
fi

# ----------------------------------------------------------------------------------- next steps
if [ -n "$TRUNK" ]; then cat <<EOF

bifrost is installed, connected to your trunk $T_PUBLIC.  Config: $BF_ENV  ·  brain: $ENV_FILE
$( [ $BRAIN_READY = 1 ] || printf '\n  FIRST: the model — run %s again in a terminal (it asks; the key is not shown),\n         or set YGG_UPSTREAM_BASE_URL + YGG_UPSTREAM_API_KEY in %s\n' "bash $LAUNCHER" "$ENV_FILE")
  1. Pair your phone:   bash $LAUNCHER pair      (a QR code appears right here)
  2. Scan it with the phone's camera — Wi-Fi or mobile data, from anywhere. The phone opens
     $T_PUBLIC and pairs itself: the first time it walks you through the first-run walk-through, then your sessions.
     Add it to the home screen. Hold the tree to talk: voice rides the trunk's port 443 too.
  3. More roots:        on each, download join.sh from the same release, then: bash join.sh --hub $T_PUBLIC
  Lost a phone?         bash $LAUNCHER pair --list   ·   bash $LAUNCHER pair --revoke NAME
  Update / remove:      bash $LAUNCHER --update   ·   bash $LAUNCHER --uninstall
EOF
else cat <<EOF

bifrost is installed.  Config: $BF_ENV  ·  brain: $ENV_FILE
$( [ $BRAIN_READY = 1 ] || printf '\n  FIRST: the model — run %s again in a terminal (it asks; the key is not shown),\n         or set YGG_UPSTREAM_BASE_URL + YGG_UPSTREAM_API_KEY in %s\n' "bash $LAUNCHER" "$ENV_FILE")
  1. On THIS box, open   http://127.0.0.1:$APP_PORT/pair      (a QR code appears)
     headless box? from your laptop: ssh -L $APP_PORT:127.0.0.1:$APP_PORT <box>, then open the same URL
  2. Scan the QR with your phone's camera (same Wi-Fi). The phone opens
     http://$LAN:$APP_PORT and pairs itself — no typing. The first time it walks you through
     the first-run walk-through, then your sessions.
  3. Add it to the home screen from the browser menu.
  Update / remove:      bash $LAUNCHER --update   ·   bash $LAUNCHER --uninstall
EOF
fi
if [ ${#SOFT[@]} -gt 0 ]; then echo; for s in "${SOFT[@]}"; do warn "skipped $s"; done; fi
if [ $SYSTEMD_SEES = 1 ] && [ $DIRECT = 0 ]; then
  echo "  Logs: journalctl --user -u 'bifrost-*' -u yggdrasil -f        Status: systemctl --user status 'bifrost-*' yggdrasil"
elif [ $DIRECT = 1 ]; then
  echo "  Logs: $LOG_DIR/<unit>.log    (direct mode: re-run ./install.sh --direct after a reboot)"
fi
for h in "${HEALTH[@]}"; do case $h in *"→ 200"*) ;; *voice*) ;; *) warn "not healthy yet: $h — see README.md 'When it fails'"; exit 1 ;; esac; done
exit 0
